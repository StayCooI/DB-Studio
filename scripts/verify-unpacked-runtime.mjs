import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { resolveUserDataHome } from './user-data-paths.mjs';

function isModuleEntrypoint() {
  try {
    if (!process.argv[1]) return false;
    return fsSync.realpathSync(process.argv[1]) === fsSync.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

export class TerminalLauncherError extends Error {
  constructor(message, { code = null, exitCode = null, signal = null, launcherOutput = '' } = {}) {
    super(message);
    this.name = 'TerminalLauncherError';
    this.terminal = true;
    this.code = code;
    this.exitCode = exitCode;
    this.signal = signal;
    this.launcherOutput = launcherOutput;
  }
}

export const DIAGNOSTIC_MAX_FILE_BYTES = 65_536;
export const DIAGNOSTIC_MAX_TOTAL_BYTES = 262_144;
export const DIAGNOSTIC_ALLOWED_MYSQL_FILES = Object.freeze([
  'logs/mysql-startup.log',
  'logs/mysql-startup-diagnostics.json',
  'mysqld.err.log',
  'mysqld.stdout.log',
  'logs/sql-runner.log',
  'logs/frontend.log',
]);
export const DIAGNOSTIC_FORBIDDEN_FILE_PATTERNS = Object.freeze([
  'root.secret',
  'shutdown.secret',
  'provisioner.env',
  '*.env',
  '*.env.*',
  'bootstrap.sql',
  '*.sql',
  'mysql-initialize.log',
  'sandbox-slots.json',
  'user-progress.json',
  'progress/**',
  'personal-docs/**',
  'data/**',
  'runtime/**',
  'tmp-setup/**',
  '*.secret',
  '*.pem',
  '*.key',
]);

const DIAGNOSTIC_FORBIDDEN_DIRS = new Set([
  'progress',
  'personal-docs',
  'data',
  'runtime',
  'tmp-setup',
]);

const DIAGNOSTIC_FORBIDDEN_EXACT_FILES = new Set([
  'root.secret',
  'shutdown.secret',
  'provisioner.env',
  'bootstrap.sql',
  'mysql-initialize.log',
  'sandbox-slots.json',
  'user-progress.json',
]);

const DIAGNOSTIC_FORBIDDEN_FILE_REGEXES = [
  /^.*\.env$/i,
  /^.*\.env\..+$/i,
  /^.*\.sql$/i,
  /^.*\.secret$/i,
  /^.*\.pem$/i,
  /^.*\.key$/i,
];

const ALREADY_REDACTED_RE = /^\[REDACTED(?:_[A-Z0-9_]+)?\]$/;
const ALREADY_REDACTED_AUTH_RE = /^(?:Bearer|Basic)\s+\[REDACTED(?:_[A-Z0-9_]+)?\]$/i;
const VALUE_TOKEN_SOURCE = '(?:\\[REDACTED(?:_[A-Z0-9_]+)?\\]|[^\\s\'",;}\\])&#])+';
const HEADER_TOKEN_SOURCE = '(?:\\[REDACTED(?:_[A-Z0-9_]+)?\\]|[^"\'\\r\\n,;\\s}\\]])+';

const SECRET_FIELD_NAMES_GROUP =
  'password|passwd|secret|rootPassword|provisionerPassword|shutdownSecret|instanceToken|sessionToken|sandboxToken|launchOwner|_authToken|_auth|DB_PROVISIONER_PASSWORD|MYSQL_PWD|token|authorization';

const SECRET_OBJECT_KEY_SET = new Set([
  'password',
  'passwd',
  'secret',
  'rootpassword',
  'provisionerpassword',
  'shutdownsecret',
  'instancetoken',
  'sessiontoken',
  'sandboxtoken',
  'launchowner',
  '_authtoken',
  '_auth',
  'db_provisioner_password',
  'mysql_pwd',
  'token',
  'authorization',
]);

const URL_SENSITIVE_PARAM_RE =
  /([?&](?:token|sig|signature|X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token|X-Goog-Signature|X-Goog-Credential|access_token|api_key|key|secret|password|auth|code)=)([^&#\s'"`<>\\]+)/gi;

const HEADER_TOKEN_RE = new RegExp(
  `(["']?(?:X-DBStudio-Instance-Token|X-DBStudio-Session|X-Sandbox-Token)["']?\\s*[:=]\\s*)(["']?)(${HEADER_TOKEN_SOURCE})\\2`,
  'gi',
);

const AUTH_HEADER_RE = new RegExp(
  `(["']?Authorization["']?\\s*[:=]\\s*)(["']?)(?:((?:Bearer|Basic)\\s+)(${HEADER_TOKEN_SOURCE})|(${HEADER_TOKEN_SOURCE}(?:\\s+${HEADER_TOKEN_SOURCE})?))\\2`,
  'gi',
);

const BEARER_TOKEN_RE = new RegExp(`\\b(Bearer\\s+)(${VALUE_TOKEN_SOURCE})`, 'gi');
const BASIC_TOKEN_RE = new RegExp(`\\b(Basic\\s+)(${VALUE_TOKEN_SOURCE})`, 'g');

const JSON_SECRET_FIELD_RE = new RegExp(
  `("(?:${SECRET_FIELD_NAMES_GROUP})"\\s*:\\s*)(?:"((?:\\\\.|[^"\\\\])*)"|([0-9]+(?:\\.[0-9]+)?))`,
  'gi',
);

const ESCAPED_JSON_SECRET_FIELD_RE = new RegExp(
  `(\\\\"(?:${SECRET_FIELD_NAMES_GROUP})\\\\"\\s*:\\s*\\\\")((?:\\\\\\\\.|[^"\\\\])*)(\\\\")`,
  'gi',
);

const KV_SECRET_FIELD_RE = new RegExp(
  `\\b(${SECRET_FIELD_NAMES_GROUP})(\\s*[:=]\\s*)((?:Bearer|Basic)\\s+${VALUE_TOKEN_SOURCE}|'(?:\\\\.|[^'])*'|"(?:\\\\.|[^"])*"|${VALUE_TOKEN_SOURCE})`,
  'gi',
);

const MYSQL_STARTUP_DIAG_FIELDS = Object.freeze([
  'outcome',
  'mysqlChild',
  'spawnError',
  'startupPhase',
  'connectionReadiness',
  'shutdownAdminConnect',
  'processIdentityVerification',
  'pidFileVerification',
  'listenerVerification',
  'initFileCleanupErrorCode',
  'originalFailure',
  'initializeResult',
]);

function isAlreadyRedactedValue(value) {
  const trimmed = String(value ?? '').trim();
  return ALREADY_REDACTED_RE.test(trimmed) || ALREADY_REDACTED_AUTH_RE.test(trimmed);
}

function normalizeKnownSecrets(knownSecrets) {
  if (!knownSecrets) return [];
  const unique = new Set();
  for (const item of knownSecrets) {
    if (typeof item !== 'string' || item.length < 8) continue;
    unique.add(item);
    try {
      const encoded = encodeURIComponent(item);
      if (encoded !== item && encoded.length >= 8) {
        unique.add(encoded);
      }
    } catch {
      // Ignore malformed surrogate pairs
    }
  }
  return Array.from(unique).sort((a, b) => b.length - a.length);
}

export function redactDiagnosticText(text, { knownSecrets = [] } = {}) {
  if (text == null) return '';
  let out = String(text);

  // 1. Replace runtime-collected secrets (length >= 8, longest first)
  for (const secret of normalizeKnownSecrets(knownSecrets)) {
    if (out.includes(secret)) {
      out = out.replaceAll(secret, '[REDACTED_RUNTIME_TOKEN]');
    }
  }

  // 2. Embedded URL credentials: https?://user:pass@host -> $1[REDACTED]@
  out = out.replace(/(https?:\/\/)([^:@\s/]+:[^@\s/]+)@/gi, '$1[REDACTED]@');

  // 3. Signed URL & sensitive query params
  out = out.replace(URL_SENSITIVE_PARAM_RE, (full, prefix, val) => {
    if (ALREADY_REDACTED_RE.test(val)) return full;
    return `${prefix}[REDACTED_URL_PARAM]`;
  });

  // 4. Sensitive headers and Bearer/Basic auth tokens
  out = out.replace(HEADER_TOKEN_RE, (full, prefix, quote, val) => {
    if (ALREADY_REDACTED_RE.test(val)) return full;
    const isJsonUnquoted = !quote && /^"[^"]+"\s*:\s*$/.test(prefix);
    if (isJsonUnquoted) {
      if (val === 'null') return full;
      return `${prefix}"[REDACTED]"`;
    }
    return `${prefix}${quote}[REDACTED]${quote}`;
  });
  out = out.replace(AUTH_HEADER_RE, (full, prefix, quote, scheme, schemeVal, rawVal) => {
    if (scheme) {
      if (ALREADY_REDACTED_RE.test(schemeVal)) return full;
      return `${prefix}${quote}${scheme}[REDACTED]${quote}`;
    }
    if (isAlreadyRedactedValue(rawVal)) return full;
    const isJsonUnquoted = !quote && /^"[^"]+"\s*:\s*$/.test(prefix);
    if (isJsonUnquoted) {
      if (rawVal === 'null') return full;
      return `${prefix}"[REDACTED]"`;
    }
    return `${prefix}${quote}[REDACTED]${quote}`;
  });
  out = out.replace(BEARER_TOKEN_RE, (full, prefix, val) => {
    if (ALREADY_REDACTED_RE.test(val)) return full;
    return `${prefix}[REDACTED]`;
  });
  out = out.replace(BASIC_TOKEN_RE, (full, prefix, val) => {
    if (ALREADY_REDACTED_RE.test(val)) return full;
    if (/^(?:\[REDACTED(?:_[A-Z0-9_]+)?\]|[A-Za-z0-9._~+/=-])+$/.test(val) && (val.length >= 8 || /[0-9+/=]/.test(val))) {
      return `${prefix}[REDACTED]`;
    }
    return full;
  });

  // 5. MySQL temporary password lines
  out = out.replace(/(temporary password is generated for\s+\S+:\s*)(\S+)/gi, (full, prefix, val) => {
    if (ALREADY_REDACTED_RE.test(val)) return full;
    const jsonTail = val.match(/("[,}\]]*)$/);
    if (jsonTail && val.length > jsonTail[1].length && !val.startsWith('"')) {
      return `${prefix}[REDACTED_TEMP_PASSWORD]${jsonTail[1]}`;
    }
    return `${prefix}[REDACTED_TEMP_PASSWORD]`;
  });

  // 6. SQL DCL & CLI --password flags
  out = out.replace(
    /\b(IDENTIFIED(?:\s+WITH\s+\S+)?\s+BY(?:\s+PASSWORD)?)\s+(\\"(?:\\\\.|[^"\\])*\\"|'(?:\\.|''|[^'])*'|"(?:\\.|""|[^"])*"|\S+)/gi,
    (full, clause, secretExpr) => {
      if (secretExpr === "'[REDACTED_SQL_SECRET]'") return full;
      return `${clause} '[REDACTED_SQL_SECRET]'`;
    },
  );
  out = out.replace(
    /--password(?:=|\s+)('[^']*'|"[^"]*"|\S+)/gi,
    (full, val) => {
      const unwrapped = val.replace(/^['"]|['"]$/g, '');
      if (ALREADY_REDACTED_RE.test(unwrapped)) return `--password=${unwrapped}`;
      return '--password=[REDACTED]';
    },
  );

  // 7. JSON fields (preserving valid JSON quotes), escaped JSON, and key=value pairs
  out = out.replace(JSON_SECRET_FIELD_RE, (full, prefix, strVal) => {
    if (strVal !== undefined && isAlreadyRedactedValue(strVal)) return full;
    return `${prefix}"[REDACTED]"`;
  });
  out = out.replace(ESCAPED_JSON_SECRET_FIELD_RE, (full, open, inner, close) => {
    if (isAlreadyRedactedValue(inner)) return full;
    return `${open}[REDACTED]${close}`;
  });
  out = out.replace(KV_SECRET_FIELD_RE, (full, key, sep, rawVal) => {
    const isDouble = rawVal.length >= 2 && rawVal.startsWith('"') && rawVal.endsWith('"');
    const isSingle = rawVal.length >= 2 && rawVal.startsWith("'") && rawVal.endsWith("'");
    const inner = isDouble || isSingle ? rawVal.slice(1, -1) : rawVal;
    if (isAlreadyRedactedValue(inner)) return full;
    if (isDouble) return `${key}${sep}"[REDACTED]"`;
    if (isSingle) return `${key}${sep}'[REDACTED]'`;
    return `${key}${sep}[REDACTED]`;
  });

  // 8. Launcher ownership argument
  out = out.replace(/--owner=[0-9a-f]{24,64}\b/gi, '--owner=[REDACTED_OWNER]');

  // 9. Well-known platform token prefixes
  out = out.replace(/\b(?:npm_[A-Za-z0-9]{8,}|gh[a-z]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,})\b/g, '[REDACTED]');

  return out;
}

export function sanitizeLauncherOutput(text, opts) {
  return redactDiagnosticText(text, opts);
}

function deepRedactValue(value, { knownSecrets = [], stripSecretKeys = false, depth = 0 } = {}) {
  if (depth > 16) return '[TRUNCATED_DEPTH]';
  if (value == null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') return redactDiagnosticText(value, { knownSecrets });
  if (Array.isArray(value)) {
    return value.map((item) => deepRedactValue(item, { knownSecrets, stripSecretKeys, depth: depth + 1 }));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (stripSecretKeys && SECRET_OBJECT_KEY_SET.has(k.toLowerCase())) {
        continue;
      }
      if (SECRET_OBJECT_KEY_SET.has(k.toLowerCase())) {
        out[k] = v == null ? null : '[REDACTED]';
      } else {
        out[k] = deepRedactValue(v, { knownSecrets, stripSecretKeys, depth: depth + 1 });
      }
    }
    return out;
  }
  return redactDiagnosticText(String(value), { knownSecrets });
}

export function normalizeWindowsEnv(baseEnv, extraEnv = {}, platform = process.platform) {
  if (platform !== 'win32') {
    return { ...baseEnv, ...extraEnv };
  }
  const result = {};
  const keyMap = new Map();
  for (const source of [baseEnv, extraEnv]) {
    if (!source) continue;
    for (const [rawKey, value] of Object.entries(source)) {
      const lower = rawKey.toLowerCase();
      const targetKey = lower === 'path' ? 'Path' : rawKey;
      const prevKey = keyMap.get(lower);
      if (prevKey && prevKey !== targetKey) {
        delete result[prevKey];
      }
      keyMap.set(lower, targetKey);
      result[targetKey] = value;
    }
  }
  return result;
}

function parseStartupIterationsValue(raw) {
  const str = String(raw ?? '').trim();
  if (!/^\d+$/.test(str)) {
    throw new Error(`Giá trị --startup-iterations không hợp lệ: "${raw}". Chỉ chấp nhận số nguyên trong khoảng 1..3.`);
  }
  const value = Number(str);
  if (!Number.isSafeInteger(value) || value < 1 || value > 3) {
    throw new Error(`Giá trị --startup-iterations không hợp lệ: "${raw}". Chỉ chấp nhận số nguyên trong khoảng 1..3.`);
  }
  return value;
}

export function parseArgs(argv, env = process.env) {
  let releaseDir = env?.DBSTUDIO_TEST_RELEASE_DIR || '';
  let reportJson = '';
  let diagnosticsDir = '';
  let diagnosticsDirSpecified = false;
  let startupIterationsRaw =
    env?.DBSTUDIO_STARTUP_ITERATIONS !== undefined && env.DBSTUDIO_STARTUP_ITERATIONS !== ''
      ? env.DBSTUDIO_STARTUP_ITERATIONS
      : '1';

  const readFlagValue = (flag, inlineValue, idx) => {
    if (inlineValue !== undefined) {
      return { value: inlineValue, nextIndex: idx };
    }
    if (idx + 1 >= argv.length) {
      throw new Error(`Thiếu giá trị cho tham số ${flag}.`);
    }
    return { value: argv[idx + 1], nextIndex: idx + 1 };
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const eqIdx = arg.indexOf('=');
    const flag = eqIdx > 0 ? arg.slice(0, eqIdx) : arg;
    const inlineValue = eqIdx > 0 ? arg.slice(eqIdx + 1) : undefined;

    if (flag === '--release-dir') {
      const res = readFlagValue(flag, inlineValue, i);
      releaseDir = res.value;
      i = res.nextIndex;
    } else if (flag === '--report-json') {
      const res = readFlagValue(flag, inlineValue, i);
      reportJson = res.value;
      i = res.nextIndex;
    } else if (flag === '--diagnostics-dir') {
      const res = readFlagValue(flag, inlineValue, i);
      diagnosticsDir = res.value;
      diagnosticsDirSpecified = true;
      i = res.nextIndex;
    } else if (flag === '--startup-iterations') {
      const res = readFlagValue(flag, inlineValue, i);
      startupIterationsRaw = res.value;
      i = res.nextIndex;
    }
  }

  if (!releaseDir || !String(releaseDir).trim()) {
    throw new Error(
      'Cách dùng: node scripts/verify-unpacked-runtime.mjs --release-dir <path> [--report-json <path>] [--diagnostics-dir <path>] [--startup-iterations <1..3>]',
    );
  }

  const startupIterations = parseStartupIterationsValue(startupIterationsRaw);
  const resolvedReleaseDir = path.resolve(releaseDir);
  const resolvedReportJson = reportJson && String(reportJson).trim() ? path.resolve(reportJson) : '';
  const envDiagDir = typeof env?.DBSTUDIO_DIAGNOSTICS_DIR === 'string' ? env.DBSTUDIO_DIAGNOSTICS_DIR.trim() : '';

  let resolvedDiagnosticsDir = '';
  if (diagnosticsDirSpecified) {
    if (!String(diagnosticsDir).trim()) {
      throw new Error('Giá trị --diagnostics-dir không được để trống.');
    }
    resolvedDiagnosticsDir = path.resolve(diagnosticsDir);
  } else if (envDiagDir) {
    resolvedDiagnosticsDir = path.resolve(envDiagDir);
  } else if (resolvedReportJson) {
    resolvedDiagnosticsDir = path.join(path.dirname(resolvedReportJson), 'runtime-diagnostics');
  }

  return {
    releaseDir: resolvedReleaseDir,
    reportJson: resolvedReportJson,
    diagnosticsDir: resolvedDiagnosticsDir,
    startupIterations,
  };
}

function nativeRealpathSync(targetPath) {
  if (process.platform === 'win32' && typeof fsSync.realpathSync.native === 'function') {
    return fsSync.realpathSync.native(targetPath);
  }
  return fsSync.realpathSync(targetPath);
}

function stripWindowsExtendedPrefix(p) {
  if (p.startsWith('\\\\?\\UNC\\')) return `\\\\${p.slice(8)}`;
  if (p.startsWith('\\\\?\\')) return p.slice(4);
  return p;
}

function normalizeForPathCompare(targetPath, platform = process.platform) {
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;
  let normalized = pathImpl.resolve(String(targetPath ?? ''));
  if (platform === 'win32') {
    normalized = stripWindowsExtendedPrefix(normalized);
  }
  const root = pathImpl.parse(normalized).root;
  while (normalized.length > root.length && (normalized.endsWith('/') || normalized.endsWith('\\'))) {
    normalized = normalized.slice(0, -1);
  }
  return platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function isPathInsideRoot(candidatePath, rootDir, platform = process.platform) {
  if (typeof candidatePath !== 'string' || !candidatePath || typeof rootDir !== 'string' || !rootDir) {
    return false;
  }
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;
  const normRoot = normalizeForPathCompare(rootDir, platform);
  const normCandidate = normalizeForPathCompare(candidatePath, platform);
  const rel = pathImpl.relative(normRoot, normCandidate);
  if (rel === '') return true;
  if (rel === '..') return false;
  if (rel.startsWith(`..${pathImpl.sep}`) || rel.startsWith('../') || rel.startsWith('..\\')) return false;
  if (pathImpl.isAbsolute(rel)) return false;
  return true;
}

export function isDiagnosticPathForbidden(relPath) {
  if (typeof relPath !== 'string') return true;
  const posixRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!posixRel) return false;
  const segments = posixRel.split('/').filter(Boolean);
  for (const seg of segments) {
    if (seg === '..') return true;
    if (DIAGNOSTIC_FORBIDDEN_DIRS.has(seg.toLowerCase())) {
      return true;
    }
  }
  const base = segments[segments.length - 1]?.toLowerCase() ?? '';
  if (!base) return false;
  if (DIAGNOSTIC_FORBIDDEN_EXACT_FILES.has(base)) return true;
  return DIAGNOSTIC_FORBIDDEN_FILE_REGEXES.some((re) => re.test(base));
}

function validatePathSegmentsWithinRoot(targetPath, rootDir, { expectType = 'any' } = {}) {
  if (typeof targetPath !== 'string' || !targetPath || typeof rootDir !== 'string' || !rootDir) {
    return { ok: false, reason: 'invalid_path', path: targetPath };
  }
  const rootAbs = path.resolve(rootDir);
  const targetAbs = path.resolve(targetPath);

  let rootLstat;
  try {
    rootLstat = fsSync.lstatSync(rootAbs);
  } catch (err) {
    return { ok: false, reason: err?.code === 'ENOENT' ? 'root_not_found' : 'root_stat_error', path: targetPath };
  }
  if (rootLstat.isSymbolicLink()) {
    return { ok: false, reason: 'symlink_rejected', path: targetPath, rejectedSegment: rootAbs };
  }
  if (!rootLstat.isDirectory()) {
    return { ok: false, reason: 'root_not_directory', path: targetPath };
  }

  let rootReal;
  try {
    rootReal = nativeRealpathSync(rootAbs);
  } catch {
    return { ok: false, reason: 'root_realpath_error', path: targetPath };
  }

  let relFromRoot = null;
  if (isPathInsideRoot(targetAbs, rootAbs)) {
    relFromRoot = path.relative(rootAbs, targetAbs);
  } else if (isPathInsideRoot(targetAbs, rootReal)) {
    relFromRoot = path.relative(rootReal, targetAbs);
  } else {
    return { ok: false, reason: 'outside_root', path: targetPath };
  }

  const segments = relFromRoot ? relFromRoot.split(/[\\/]+/).filter(Boolean) : [];
  let current = rootReal;
  let lastStat = rootLstat;
  let lastReal = rootReal;

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (seg === '.' || seg === '..') {
      return { ok: false, reason: 'outside_root', path: targetPath };
    }
    current = path.join(current, seg);
    let stat;
    try {
      stat = fsSync.lstatSync(current);
    } catch (err) {
      return {
        ok: false,
        reason: err?.code === 'ENOENT' ? 'not_found' : 'stat_error',
        path: targetPath,
      };
    }
    if (stat.isSymbolicLink()) {
      return { ok: false, reason: 'symlink_rejected', path: targetPath, rejectedSegment: current };
    }

    let segReal;
    try {
      segReal = nativeRealpathSync(current);
    } catch (err) {
      return {
        ok: false,
        reason: err?.code === 'ENOENT' ? 'not_found' : 'realpath_error',
        path: targetPath,
        rejectedSegment: current,
      };
    }
    if (!isPathInsideRoot(segReal, rootReal)) {
      return { ok: false, reason: 'realpath_escape', path: targetPath, rejectedSegment: current };
    }
    if (normalizeForPathCompare(segReal) !== normalizeForPathCompare(current)) {
      return { ok: false, reason: 'junction_or_mount_rejected', path: targetPath, rejectedSegment: current };
    }

    const isLast = i === segments.length - 1;
    if (!isLast && !stat.isDirectory()) {
      return { ok: false, reason: 'not_a_directory', path: targetPath, rejectedSegment: current };
    }
    lastStat = stat;
    lastReal = segReal;
  }

  if (expectType === 'file' && !lastStat.isFile()) {
    return { ok: false, reason: 'non_regular_file', path: targetPath };
  }
  if (expectType === 'directory' && !lastStat.isDirectory()) {
    return { ok: false, reason: 'not_a_directory', path: targetPath };
  }

  return {
    ok: true,
    resolvedPath: current,
    realPath: lastReal,
    rootReal,
    stat: lastStat,
    relPath: segments.join('/'),
  };
}

function readRangeSync(fd, offset, length) {
  if (length <= 0) return Buffer.alloc(0);
  const buf = Buffer.alloc(length);
  let total = 0;
  while (total < length) {
    const n = fsSync.readSync(fd, buf, total, length - total, offset + total);
    if (n <= 0) break;
    total += n;
  }
  return total === length ? buf : buf.subarray(0, total);
}

function sliceUtf8ToMaxBytes(str, maxBytes) {
  if (maxBytes <= 0) return '';
  const buf = Buffer.from(str, 'utf8');
  if (buf.length <= maxBytes) return str;
  let end = maxBytes;
  // Walk back past UTF-8 continuation bytes (10xxxxxx) to avoid invalid trailing sequences
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  return buf.subarray(0, end).toString('utf8');
}

function sliceUtf8TailToMaxBytes(str, maxBytes) {
  if (maxBytes <= 0) return '';
  const buf = Buffer.from(str, 'utf8');
  if (buf.length <= maxBytes) return str;
  let start = buf.length - maxBytes;
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) {
    start += 1;
  }
  return buf.subarray(start).toString('utf8');
}

function fitRedactedTextToBudget(text, maxBytes, originalBytes, { knownSecrets = [] } = {}) {
  if (maxBytes <= 0) return '';
  const currentBytes = Buffer.byteLength(text, 'utf8');
  if (currentBytes <= maxBytes) return text;
  const marker = `\n...[TRUNCATED ${Math.max(1, originalBytes - maxBytes)} BYTES]...\n`;
  const markerBytes = Buffer.byteLength(marker, 'utf8');
  if (maxBytes <= markerBytes + 8) {
    return sliceUtf8ToMaxBytes(marker.trim(), maxBytes);
  }
  const available = maxBytes - markerBytes;
  const headBudget = Math.floor(available / 4);
  const tailBudget = available - headBudget;
  const head = sliceUtf8ToMaxBytes(text, headBudget);
  const tail = sliceUtf8TailToMaxBytes(text, tailBudget);
  const combined = `${redactDiagnosticText(head, { knownSecrets })}${marker}${redactDiagnosticText(tail, { knownSecrets })}`;
  if (Buffer.byteLength(combined, 'utf8') <= maxBytes) {
    return combined;
  }
  return sliceUtf8ToMaxBytes(combined, maxBytes);
}

export function readBoundedRedactedFile(
  filePath,
  { rootDir, maxBytes = DIAGNOSTIC_MAX_FILE_BYTES, knownSecrets = [] } = {},
) {
  if (typeof filePath !== 'string' || !filePath || typeof rootDir !== 'string' || !rootDir) {
    return { ok: false, reason: 'invalid_arguments', path: filePath };
  }
  const rootAbs = path.resolve(rootDir);
  const targetAbs = path.resolve(filePath);
  let preRel = null;
  if (isPathInsideRoot(targetAbs, rootAbs)) {
    preRel = path.relative(rootAbs, targetAbs);
  } else {
    try {
      const rootReal = nativeRealpathSync(rootAbs);
      if (isPathInsideRoot(targetAbs, rootReal)) {
        preRel = path.relative(rootReal, targetAbs);
      }
    } catch {
      // Handled by validatePathSegmentsWithinRoot below
    }
  }
  if (preRel === null) {
    return { ok: false, reason: 'outside_root', path: filePath };
  }
  if (isDiagnosticPathForbidden(preRel)) {
    return { ok: false, reason: 'forbidden_file', path: filePath };
  }

  const verified = validatePathSegmentsWithinRoot(filePath, rootDir, { expectType: 'file' });
  if (!verified.ok) {
    return { ok: false, reason: verified.reason, path: filePath };
  }
  if (isDiagnosticPathForbidden(verified.relPath)) {
    return { ok: false, reason: 'forbidden_file', path: filePath };
  }

  const parsedLimit = Number(maxBytes);
  const limit = Number.isFinite(parsedLimit) && parsedLimit >= 0 ? Math.floor(parsedLimit) : DIAGNOSTIC_MAX_FILE_BYTES;

  let openFlags = fsSync.constants.O_RDONLY;
  if (process.platform !== 'win32') {
    if (typeof fsSync.constants.O_NOFOLLOW === 'number') {
      openFlags |= fsSync.constants.O_NOFOLLOW;
    }
    if (typeof fsSync.constants.O_NONBLOCK === 'number') {
      openFlags |= fsSync.constants.O_NONBLOCK;
    }
  }

  let fd;
  try {
    fd = fsSync.openSync(verified.resolvedPath, openFlags);
  } catch (err) {
    const reason = err?.code === 'ELOOP'
      ? 'symlink_rejected'
      : err?.code === 'ENOENT'
        ? 'not_found'
        : 'open_error';
    return { ok: false, reason, path: filePath };
  }

  try {
    const fstat = fsSync.fstatSync(fd);
    if (!fstat.isFile()) {
      return { ok: false, reason: 'non_regular_file', path: filePath };
    }
    if (process.platform !== 'win32' && (fstat.dev !== verified.stat.dev || fstat.ino !== verified.stat.ino)) {
      return { ok: false, reason: 'toctou_mismatch', path: filePath };
    }

    const originalBytes = fstat.size;
    if (originalBytes <= limit) {
      const rawBuf = readRangeSync(fd, 0, originalBytes);
      const content = redactDiagnosticText(rawBuf.toString('utf8'), { knownSecrets });
      return {
        ok: true,
        content,
        originalBytes,
        truncated: false,
        writtenBytes: Buffer.byteLength(content, 'utf8'),
      };
    }

    const headBytes = Math.floor(limit / 4);
    const tailBytes = limit - headBytes;
    const headBuf = readRangeSync(fd, 0, headBytes);
    const tailOffset = Math.max(headBuf.length, originalBytes - tailBytes);
    const tailBuf = readRangeSync(fd, tailOffset, Math.min(tailBytes, originalBytes - tailOffset));
    const skippedBytes = Math.max(0, originalBytes - headBuf.length - tailBuf.length);
    const marker = `\n...[TRUNCATED ${skippedBytes} BYTES]...\n`;
    const headText = redactDiagnosticText(headBuf.toString('utf8'), { knownSecrets });
    const tailText = redactDiagnosticText(tailBuf.toString('utf8'), { knownSecrets });
    const content = `${headText}${marker}${tailText}`;

    return {
      ok: true,
      content,
      originalBytes,
      truncated: true,
      writtenBytes: Buffer.byteLength(content, 'utf8'),
    };
  } catch {
    return { ok: false, reason: 'read_error', path: filePath };
  } finally {
    try {
      fsSync.closeSync(fd);
    } catch {
      // Ignore close error
    }
  }
}

function isSecurityRejectionReason(reason) {
  return (
    reason === 'symlink_rejected' ||
    reason === 'realpath_escape' ||
    reason === 'junction_or_mount_rejected' ||
    reason === 'outside_root' ||
    reason === 'toctou_mismatch'
  );
}

function sanitizeLabelSegment(label, fallback = 'default') {
  const cleaned = String(label ?? '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^[._]+|[._]+$/g, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  return cleaned.slice(0, 64);
}

function readSafePidMetadata(pidPath, rootDir) {
  const verified = validatePathSegmentsWithinRoot(pidPath, rootDir, { expectType: 'file' });
  if (!verified.ok) {
    if (verified.reason === 'not_found') {
      return { exists: false, isRegularFile: false, sizeBytes: 0, parsedPid: null };
    }
    if (isSecurityRejectionReason(verified.reason)) {
      return {
        exists: true,
        isRegularFile: false,
        sizeBytes: 0,
        parsedPid: null,
        rejected: true,
        reason: verified.reason,
      };
    }
    return {
      exists: true,
      isRegularFile: false,
      sizeBytes: 0,
      parsedPid: null,
      reason: verified.reason,
    };
  }
  const readRes = readBoundedRedactedFile(pidPath, { rootDir, maxBytes: 64 });
  if (!readRes.ok) {
    return {
      exists: true,
      isRegularFile: false,
      sizeBytes: verified.stat.size,
      parsedPid: null,
      ...(isSecurityRejectionReason(readRes.reason) ? { rejected: true } : {}),
      reason: readRes.reason,
    };
  }
  const trimmed = readRes.content.trim();
  const parsedPid = /^\d+$/.test(trimmed) ? Number(trimmed) : null;
  return {
    exists: true,
    isRegularFile: true,
    sizeBytes: readRes.originalBytes,
    parsedPid: Number.isSafeInteger(parsedPid) && parsedPid > 0 ? parsedPid : null,
  };
}

function readSafeInstanceMetadata(instancePath, rootDir, { knownSecrets = [] } = {}) {
  const res = readBoundedRedactedFile(instancePath, { rootDir, maxBytes: 16_384, knownSecrets });
  if (!res.ok) {
    if (res.reason === 'not_found') return { exists: false, metadata: null };
    return {
      exists: true,
      metadata: null,
      ...(isSecurityRejectionReason(res.reason) ? { rejected: true } : {}),
      reason: res.reason,
    };
  }
  try {
    const parsed = JSON.parse(res.content);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { exists: true, metadata: null, reason: 'invalid_json_shape' };
    }
    return {
      exists: true,
      metadata: {
        instanceId: typeof parsed.instanceId === 'string' ? redactDiagnosticText(parsed.instanceId, { knownSecrets }) : null,
        port: typeof parsed.port === 'number' && Number.isInteger(parsed.port) ? parsed.port : null,
        platform: typeof parsed.platform === 'string' ? redactDiagnosticText(parsed.platform, { knownSecrets }) : null,
        mysqlVersion: typeof parsed.mysqlVersion === 'string' ? redactDiagnosticText(parsed.mysqlVersion, { knownSecrets }) : null,
        serverUuid: typeof parsed.serverUuid === 'string' ? redactDiagnosticText(parsed.serverUuid, { knownSecrets }) : null,
        slotCount: typeof parsed.slotCount === 'number' && Number.isInteger(parsed.slotCount) ? parsed.slotCount : null,
        createdAt: typeof parsed.createdAt === 'string' ? redactDiagnosticText(parsed.createdAt, { knownSecrets }) : null,
      },
    };
  } catch {
    return { exists: true, metadata: null, reason: 'invalid_json' };
  }
}

function readSafeMysqlRuntimeMetadata(runtimePath, rootDir, { knownSecrets = [] } = {}) {
  const res = readBoundedRedactedFile(runtimePath, { rootDir, maxBytes: 16_384, knownSecrets });
  if (!res.ok) {
    if (res.reason === 'not_found') return { exists: false, metadata: null };
    return {
      exists: true,
      metadata: null,
      ...(isSecurityRejectionReason(res.reason) ? { rejected: true } : {}),
      reason: res.reason,
    };
  }
  try {
    const parsed = JSON.parse(res.content);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { exists: true, metadata: null, reason: 'invalid_json_shape' };
    }
    const rawCommand = typeof parsed.command === 'string' ? parsed.command.trim() : '';
    const commandBasename = rawCommand
      ? redactDiagnosticText(path.win32.basename(path.posix.basename(rawCommand)), { knownSecrets })
      : null;
    // Strictly omit launchOwner, full command path, and raw socket path.
    return {
      exists: true,
      metadata: {
        pid: typeof parsed.pid === 'number' && Number.isInteger(parsed.pid) ? parsed.pid : null,
        startTime:
          typeof parsed.startTime === 'string' || typeof parsed.startTime === 'number'
            ? redactDiagnosticText(String(parsed.startTime), { knownSecrets })
            : null,
        commandBasename,
        hasSocket: typeof parsed.socket === 'string' ? parsed.socket.trim().length > 0 : Boolean(parsed.socket),
      },
    };
  } catch {
    return { exists: true, metadata: null, reason: 'invalid_json' };
  }
}

function readSafeBuildMeta(releaseDir, { knownSecrets = [] } = {}) {
  if (!releaseDir || typeof releaseDir !== 'string') return null;
  const metaPath = path.join(releaseDir, 'build-meta.json');
  const res = readBoundedRedactedFile(metaPath, { rootDir: releaseDir, maxBytes: 16_384, knownSecrets });
  if (!res.ok) return null;
  try {
    const parsed = JSON.parse(res.content);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const pickStr = (key) => (typeof parsed[key] === 'string' ? redactDiagnosticText(parsed[key], { knownSecrets }) : null);
    const pickNum = (key) => (typeof parsed[key] === 'number' && Number.isFinite(parsed[key]) ? parsed[key] : null);
    return {
      app: pickStr('app'),
      version: pickStr('version'),
      buildSha: pickStr('buildSha'),
      candidateId: pickStr('candidateId'),
      target: pickStr('target'),
      contentVersion: pickStr('contentVersion'),
      storageSchemaVersion: pickNum('storageSchemaVersion'),
      backupSchemaVersion: pickNum('backupSchemaVersion'),
      builtAt: pickStr('builtAt'),
    };
  } catch {
    return null;
  }
}

function extractSandboxStartupDiagnostics(rawJsonText, { knownSecrets = [] } = {}) {
  try {
    const parsed = JSON.parse(rawJsonText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const extracted = {
      schemaVersion: typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : null,
      capturedAt: typeof parsed.capturedAt === 'string' ? redactDiagnosticText(parsed.capturedAt, { knownSecrets }) : null,
      phaseTimingsMs:
        parsed.phaseTimingsMs !== undefined
          ? deepRedactValue(parsed.phaseTimingsMs, { knownSecrets, stripSecretKeys: true })
          : null,
    };
    for (const field of MYSQL_STARTUP_DIAG_FIELDS) {
      extracted[field] =
        parsed[field] !== undefined
          ? deepRedactValue(parsed[field], { knownSecrets, stripSecretKeys: true })
          : null;
    }
    return extracted;
  } catch {
    return null;
  }
}

function checkProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err?.code === 'ESRCH') return false;
    if (err?.code === 'EPERM') return true;
    return null;
  }
}

async function probeLocalPortInUse(port) {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  const server = net.createServer();
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
    return false;
  } catch (err) {
    if (err?.code === 'EADDRINUSE') return true;
    return null;
  } finally {
    try {
      server.close();
    } catch {
      // Ignore close error
    }
  }
}

function lookupListeningPidsBestEffort(port) {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return [];
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('netstat', ['-ano', '-p', 'tcp'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 2_000,
        windowsHide: true,
      });
      const pids = new Set();
      const targetSuffix = `:${port}`;
      for (const line of out.split(/\r?\n/)) {
        if (!/LISTENING/i.test(line)) continue;
        const parts = line.trim().split(/\s+/);
        if (parts.length < 5) continue;
        const localAddr = parts[1];
        if (localAddr === `127.0.0.1${targetSuffix}` || localAddr === `0.0.0.0${targetSuffix}` || localAddr === `[::1]${targetSuffix}` || localAddr === `[::]${targetSuffix}`) {
          const pid = Number(parts[parts.length - 1]);
          if (Number.isInteger(pid) && pid > 0) pids.add(pid);
        }
      }
      return Array.from(pids);
    }
    const out = execFileSync('lsof', ['-nP', `-tiTCP:${port}`, '-sTCP:LISTEN'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 1_500,
    }).trim();
    if (!out) return [];
    return Array.from(
      new Set(
        out
          .split(/\s+/)
          .map((token) => Number(token))
          .filter((n) => Number.isInteger(n) && n > 0),
      ),
    );
  } catch {
    return [];
  }
}

export async function capturePreCleanupSnapshot({
  userDataHome = '',
  tmpRoot = '',
  dbPort = null,
  webPort = null,
  runnerPort = null,
  launcherPid = null,
} = {}) {
  const snapshot = {
    captured: true,
    capturedAt: new Date().toISOString(),
    platform: process.platform,
    launcherPid: Number.isInteger(launcherPid) && launcherPid > 0 ? launcherPid : null,
    launcherAlive: checkProcessAlive(launcherPid),
    mysqldPid: null,
    mysqldPidAlive: null,
    ports: {},
  };

  try {
    if (userDataHome && tmpRoot && Number.isInteger(dbPort) && dbPort > 0) {
      const pidPath = path.join(userDataHome, `mysql-p${dbPort}`, 'mysqld.pid');
      const pidMeta = readSafePidMetadata(pidPath, tmpRoot);
      snapshot.mysqldPid = pidMeta;
      snapshot.mysqldPidAlive = pidMeta.parsedPid ? checkProcessAlive(pidMeta.parsedPid) : null;
    }
  } catch {
    snapshot.mysqldPid = { exists: false, isRegularFile: false, sizeBytes: 0, parsedPid: null, reason: 'snapshot_error' };
  }

  for (const [role, port] of [
    ['db', dbPort],
    ['web', webPort],
    ['runner', runnerPort],
  ]) {
    if (!Number.isInteger(port) || port <= 0) continue;
    try {
      const inUse = await probeLocalPortInUse(port);
      const listeningPids = inUse === true ? lookupListeningPidsBestEffort(port) : [];
      snapshot.ports[role] = { port, inUse, listeningPids };
    } catch {
      snapshot.ports[role] = { port, inUse: null, listeningPids: [] };
    }
  }

  return snapshot;
}

export async function collectIsolatedRuntimeDiagnostics({
  tmpRoot,
  userDataHomes = [],
  releaseDir = '',
  failurePhase = 'unknown',
  lifecycleStage = 'unknown',
  iteration = 1,
  launcherMeta = null,
  launcherStreams = null,
  preCleanupSnapshot = null,
  error = null,
  diagnosticsDir = '',
  knownSecrets = [],
  phaseTimingsMs = [],
  mysqlVersion = 'unknown',
  checksCompleted = [],
} = {}) {
  const resolvedDiagDir = diagnosticsDir ? path.resolve(diagnosticsDir) : '';
  const filesRootDir = resolvedDiagDir ? path.join(resolvedDiagDir, 'files') : '';
  const savedFiles = [];
  const rejectedPaths = [];
  const rejectedKeySet = new Set();
  const skippedOrDeniedEntries = [];
  const skippedKeySet = new Set();
  const userDataHomesScanned = [];
  const instances = [];

  const recordRejected = (targetPath, label, reason) => {
    const safePath = redactDiagnosticText(String(targetPath ?? ''), { knownSecrets });
    const key = `${label}::${safePath}::${reason}`;
    if (rejectedKeySet.has(key)) return;
    rejectedKeySet.add(key);
    rejectedPaths.push({ path: safePath, label, reason });
  };

  const recordSkipped = (label, instanceDir, entry, reason) => {
    const safeEntry = redactDiagnosticText(String(entry ?? ''), { knownSecrets });
    const key = `${label}::${instanceDir ?? ''}::${safeEntry}::${reason}`;
    if (skippedKeySet.has(key)) return;
    skippedKeySet.add(key);
    skippedOrDeniedEntries.push({ label, instanceDir: instanceDir ?? null, entry: safeEntry, reason });
  };

  const failingDbPort =
    typeof error?.dbPort === 'number' && Number.isInteger(error.dbPort) ? error.dbPort : null;

  let totalSavedBytes = 0;
  let budgetTruncated = false;

  const usedLabels = new Set();
  const normalizedHomes = (Array.isArray(userDataHomes) ? userDataHomes : []).map((entry, idx) => {
    const rawLabel = typeof entry?.label === 'string' && entry.label.trim() ? entry.label.trim() : `home-${idx + 1}`;
    const baseSafe = sanitizeLabelSegment(rawLabel, `home-${idx + 1}`);
    let safeLabel = baseSafe;
    let suffix = 2;
    while (usedLabels.has(safeLabel)) {
      safeLabel = `${baseSafe}-${suffix}`;
      suffix += 1;
    }
    usedLabels.add(safeLabel);
    const dbPort = typeof entry?.dbPort === 'number' && Number.isInteger(entry.dbPort) ? entry.dbPort : null;
    return {
      label: rawLabel,
      safeLabel,
      path: typeof entry?.path === 'string' ? entry.path : '',
      dbPort,
      order: idx,
    };
  });

  // Prioritize the home matching the failing dbPort so byte budget captures the culprit first.
  normalizedHomes.sort((a, b) => {
    const aMatch = failingDbPort !== null && a.dbPort === failingDbPort ? 0 : 1;
    const bMatch = failingDbPort !== null && b.dbPort === failingDbPort ? 0 : 1;
    return aMatch - bMatch || a.order - b.order;
  });

  let selectedSandboxDiag = null;
  let selectedSandboxDiagMatchesPort = false;

  for (const home of normalizedHomes) {
    if (!home.path || !tmpRoot) {
      userDataHomesScanned.push({
        label: home.label,
        safeLabel: home.safeLabel,
        exists: false,
        status: 'invalid_path',
      });
      continue;
    }

    const homeVerified = validatePathSegmentsWithinRoot(home.path, tmpRoot, { expectType: 'directory' });
    if (!homeVerified.ok) {
      if (homeVerified.reason === 'not_found') {
        userDataHomesScanned.push({
          label: home.label,
          safeLabel: home.safeLabel,
          exists: false,
          status: 'not_found',
        });
      } else {
        if (isSecurityRejectionReason(homeVerified.reason)) {
          recordRejected(home.path, home.label, homeVerified.reason);
        }
        userDataHomesScanned.push({
          label: home.label,
          safeLabel: home.safeLabel,
          exists: true,
          status: 'rejected',
          rejectedReason: homeVerified.reason,
        });
      }
      continue;
    }

    userDataHomesScanned.push({
      label: home.label,
      safeLabel: home.safeLabel,
      exists: true,
      status: 'scanned',
    });

    let topEntries = [];
    try {
      topEntries = fsSync.readdirSync(homeVerified.resolvedPath, { withFileTypes: true });
    } catch {
      continue;
    }

    const candidateMysqlDirs = [];
    for (const dirent of topEntries) {
      const name = dirent.name;
      const entryPath = path.join(homeVerified.resolvedPath, name);
      if (DIAGNOSTIC_FORBIDDEN_DIRS.has(name.toLowerCase()) || isDiagnosticPathForbidden(name)) {
        // Never traverse or read forbidden directories/files (progress/, personal-docs/, data/, runtime/, tmp-setup/, ...)
        recordSkipped(home.label, null, name, dirent.isSymbolicLink() ? 'symlink_forbidden_entry' : 'forbidden_entry');
        if (dirent.isSymbolicLink()) {
          recordRejected(entryPath, home.label, 'symlink_rejected');
        }
        continue;
      }
      const portMatch = /^mysql-p(\d+)$/.exec(name);
      if (!portMatch) continue;
      if (dirent.isSymbolicLink()) {
        recordRejected(entryPath, home.label, 'symlink_rejected');
        recordSkipped(home.label, name, name, 'symlink_rejected');
        continue;
      }
      const dirVerified = validatePathSegmentsWithinRoot(entryPath, tmpRoot, { expectType: 'directory' });
      if (!dirVerified.ok) {
        if (isSecurityRejectionReason(dirVerified.reason)) {
          recordRejected(entryPath, home.label, dirVerified.reason);
        }
        recordSkipped(home.label, name, name, dirVerified.reason);
        continue;
      }
      candidateMysqlDirs.push({
        name,
        port: Number(portMatch[1]),
        resolvedPath: dirVerified.resolvedPath,
      });
    }

    candidateMysqlDirs.sort((a, b) => {
      const aMatch = failingDbPort !== null && a.port === failingDbPort ? 0 : 1;
      const bMatch = failingDbPort !== null && b.port === failingDbPort ? 0 : 1;
      return aMatch - bMatch || a.port - b.port;
    });

    for (const mysqlDir of candidateMysqlDirs) {
      const instanceSavedFiles = [];
      const instanceSkipped = [];
      const addInstanceSkip = (entry, reason) => {
        const safeEntry = redactDiagnosticText(String(entry), { knownSecrets });
        if (!instanceSkipped.some((item) => item.entry === safeEntry && item.reason === reason)) {
          instanceSkipped.push({ entry: safeEntry, reason });
        }
        recordSkipped(home.label, mysqlDir.name, safeEntry, reason);
      };

      // Inspect direct entries of mysql-p<port> without reading any forbidden contents or descending into data/
      try {
        const dirEntries = fsSync.readdirSync(mysqlDir.resolvedPath, { withFileTypes: true });
        for (const d of dirEntries) {
          const childPath = path.join(mysqlDir.resolvedPath, d.name);
          if (d.isSymbolicLink()) {
            recordRejected(childPath, home.label, 'symlink_rejected');
            addInstanceSkip(d.name, 'symlink_rejected');
          } else if (isDiagnosticPathForbidden(d.name)) {
            addInstanceSkip(d.name, 'forbidden_entry');
          }
        }
      } catch {
        // Continue to allowlist attempt
      }

      // Inspect direct entries of mysql-p<port>/logs safely (reject symlink/junction)
      const logsPath = path.join(mysqlDir.resolvedPath, 'logs');
      const logsVerified = validatePathSegmentsWithinRoot(logsPath, tmpRoot, { expectType: 'directory' });
      if (logsVerified.ok) {
        try {
          const logEntries = fsSync.readdirSync(logsVerified.resolvedPath, { withFileTypes: true });
          for (const d of logEntries) {
            const rel = `logs/${d.name}`;
            const childPath = path.join(logsVerified.resolvedPath, d.name);
            if (d.isSymbolicLink()) {
              recordRejected(childPath, home.label, 'symlink_rejected');
              addInstanceSkip(rel, 'symlink_rejected');
            } else if (isDiagnosticPathForbidden(rel)) {
              addInstanceSkip(rel, 'forbidden_entry');
            }
          }
        } catch {
          // Ignore readdir failure on logs
        }
      } else if (logsVerified.reason !== 'not_found') {
        if (isSecurityRejectionReason(logsVerified.reason)) {
          recordRejected(logsPath, home.label, logsVerified.reason);
        }
        addInstanceSkip('logs', logsVerified.reason);
      }

      let instanceStartupDiag = null;

      // Read strictly allowlisted files only
      for (const relFile of DIAGNOSTIC_ALLOWED_MYSQL_FILES) {
        const candidatePath = path.join(mysqlDir.resolvedPath, ...relFile.split('/'));
        const remaining = DIAGNOSTIC_MAX_TOTAL_BYTES - totalSavedBytes;
        if (remaining < 64) {
          // Still validate symlink/forbidden without reading content so rejectedPaths stays accurate
          const probe = validatePathSegmentsWithinRoot(candidatePath, tmpRoot, { expectType: 'file' });
          if (probe.ok) {
            budgetTruncated = true;
            addInstanceSkip(relFile, 'total_budget_exceeded');
          } else if (isSecurityRejectionReason(probe.reason)) {
            recordRejected(candidatePath, home.label, probe.reason);
            addInstanceSkip(relFile, probe.reason);
          }
          continue;
        }

        const fileBudget = Math.min(DIAGNOSTIC_MAX_FILE_BYTES, remaining);
        const readRes = readBoundedRedactedFile(candidatePath, {
          rootDir: tmpRoot,
          maxBytes: fileBudget,
          knownSecrets,
        });

        if (!readRes.ok) {
          if (readRes.reason === 'not_found') continue;
          if (isSecurityRejectionReason(readRes.reason)) {
            recordRejected(candidatePath, home.label, readRes.reason);
          }
          addInstanceSkip(relFile, readRes.reason);
          continue;
        }

        let contentToWrite = readRes.content;
        let truncated = readRes.truncated;
        let writtenBytes = readRes.writtenBytes;

        if (relFile === 'logs/mysql-startup-diagnostics.json' && !readRes.truncated) {
          instanceStartupDiag = extractSandboxStartupDiagnostics(readRes.content, { knownSecrets });
        }

        if (writtenBytes > remaining) {
          contentToWrite = fitRedactedTextToBudget(contentToWrite, remaining, readRes.originalBytes, { knownSecrets });
          writtenBytes = Buffer.byteLength(contentToWrite, 'utf8');
          truncated = true;
          budgetTruncated = true;
        }

        const savedRelativePath = path.posix.join('files', home.safeLabel, mysqlDir.name, relFile);
        const savedPath = resolvedDiagDir
          ? path.join(filesRootDir, home.safeLabel, mysqlDir.name, ...relFile.split('/'))
          : null;

        if (savedPath) {
          await fs.mkdir(path.dirname(savedPath), { recursive: true });
          await fs.writeFile(savedPath, contentToWrite, 'utf8');
        }

        totalSavedBytes += writtenBytes;
        const fileRecord = {
          label: home.label,
          safeLabel: home.safeLabel,
          instanceDir: mysqlDir.name,
          relativePath: relFile,
          savedRelativePath,
          savedPath,
          originalBytes: readRes.originalBytes,
          writtenBytes,
          truncated,
        };
        savedFiles.push(fileRecord);
        instanceSavedFiles.push({
          relativePath: relFile,
          savedRelativePath,
          originalBytes: readRes.originalBytes,
          writtenBytes,
          truncated,
        });
      }

      // Extract strictly non-secret disk metadata
      const pidPath = path.join(mysqlDir.resolvedPath, 'mysqld.pid');
      const pidMeta = readSafePidMetadata(pidPath, tmpRoot);
      if (pidMeta.rejected) {
        recordRejected(pidPath, home.label, pidMeta.reason);
        addInstanceSkip('mysqld.pid', pidMeta.reason);
      }

      const instancePath = path.join(mysqlDir.resolvedPath, 'instance.json');
      const instanceMetaRes = readSafeInstanceMetadata(instancePath, tmpRoot, { knownSecrets });
      if (instanceMetaRes.rejected) {
        recordRejected(instancePath, home.label, instanceMetaRes.reason);
        addInstanceSkip('instance.json', instanceMetaRes.reason);
      }

      const runtimePath = path.join(mysqlDir.resolvedPath, 'mysqld-runtime.json');
      const runtimeMetaRes = readSafeMysqlRuntimeMetadata(runtimePath, tmpRoot, { knownSecrets });
      if (runtimeMetaRes.rejected) {
        recordRejected(runtimePath, home.label, runtimeMetaRes.reason);
        addInstanceSkip('mysqld-runtime.json', runtimeMetaRes.reason);
      }

      const matchesFailingPort = failingDbPort !== null && mysqlDir.port === failingDbPort;
      if (instanceStartupDiag && (!selectedSandboxDiag || (matchesFailingPort && !selectedSandboxDiagMatchesPort))) {
        selectedSandboxDiag = instanceStartupDiag;
        selectedSandboxDiagMatchesPort = matchesFailingPort;
      }

      instances.push({
        userDataLabel: home.label,
        safeLabel: home.safeLabel,
        dirName: mysqlDir.name,
        port: mysqlDir.port,
        matchesFailingPort,
        mysqldPid: pidMeta,
        instanceMetadata: instanceMetaRes.metadata,
        mysqldRuntimeMetadata: runtimeMetaRes.metadata,
        startupDiagnosticsPresent: Boolean(instanceStartupDiag),
        startupDiagnostics: instanceStartupDiag,
        savedFiles: instanceSavedFiles,
        skippedOrDeniedEntries: instanceSkipped,
      });
    }
  }

  const buildMeta = readSafeBuildMeta(releaseDir, { knownSecrets });
  const env = process.env;
  const ciMetadata = {
    runId: env.GITHUB_RUN_ID || null,
    runAttempt: env.GITHUB_RUN_ATTEMPT || null,
    job: env.GITHUB_JOB || null,
    sha: env.GITHUB_SHA || null,
    refName: env.GITHUB_REF_NAME || null,
    runnerOs: env.RUNNER_OS || null,
    runnerArch: env.RUNNER_ARCH || null,
  };

  const boundInlineStream = (raw) => {
    if (typeof raw !== 'string' || !raw) return '';
    const redacted = redactDiagnosticText(raw, { knownSecrets });
    return fitRedactedTextToBudget(redacted, 16_384, Buffer.byteLength(redacted, 'utf8'), { knownSecrets });
  };

  const sanitizedLauncherMeta = launcherMeta
    ? deepRedactValue(launcherMeta, { knownSecrets, stripSecretKeys: true })
    : null;
  const sanitizedLauncherStreams = launcherStreams
    ? {
        stdout: boundInlineStream(launcherStreams.stdout ?? ''),
        stderr: boundInlineStream(launcherStreams.stderr ?? ''),
        ...(launcherStreams.fromCombinedOutput ? { fromCombinedOutput: true } : {}),
      }
    : null;
  const sanitizedPreCleanup = preCleanupSnapshot
    ? deepRedactValue(preCleanupSnapshot, { knownSecrets, stripSecretKeys: true })
    : null;

  const hasSandboxDiag = Boolean(selectedSandboxDiag);
  const diagnosticsSource = hasSandboxDiag ? 'mysql_startup_diagnostics' : 'harness_fallback';

  const summaryRaw = {
    schemaVersion: 1,
    capturedAt: new Date().toISOString(),
    diagnosticsSource,
    // Group 1-2: Failure context & error details
    failure: {
      phase: failurePhase,
      lifecycleStage,
      iteration,
      name: error?.name ? String(error.name) : null,
      message: error ? redactDiagnosticText(error?.message ?? String(error), { knownSecrets }) : null,
      code: error?.code ?? null,
      exitCode: error?.exitCode ?? null,
      signal: error?.signal ?? null,
      terminal: Boolean(error?.terminal),
      dbPort: failingDbPort,
      webPort: typeof error?.webPort === 'number' ? error.webPort : null,
      runnerPort: typeof error?.runnerPort === 'number' ? error.runnerPort : null,
      stack: error?.stack ? boundInlineStream(String(error.stack)) : null,
    },
    // Group 3: Launcher process metadata & redacted streams
    launcher: {
      meta: sanitizedLauncherMeta,
      streams: sanitizedLauncherStreams,
    },
    // Group 4: Pre-cleanup snapshot (captured BEFORE stopLauncherProcess)
    preCleanupSnapshot: sanitizedPreCleanup,
    // Group 5: Non-secret release build metadata & source SHA
    buildMeta,
    sourceSha: buildMeta?.buildSha || ciMetadata.sha || null,
    // Group 6: Host runtime environment versions
    runtimeEnvironment: {
      nodeVersion: process.version,
      mysqlVersion: String(mysqlVersion || 'unknown'),
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
    },
    // Group 7: CI metadata (non-secret GitHub Actions identifiers)
    ciMetadata,
    // Group 8: Phase timings (harness + sandbox)
    phaseTimingsMs: {
      harness: Array.isArray(phaseTimingsMs) ? deepRedactValue(phaseTimingsMs, { knownSecrets }) : [],
      sandbox: hasSandboxDiag ? selectedSandboxDiag.phaseTimingsMs : null,
    },
    // Group 9: Completed verification checks before failure
    checksCompleted: Array.isArray(checksCompleted)
      ? deepRedactValue(checksCompleted, { knownSecrets, stripSecretKeys: true })
      : [],
    // Group 10: WP1 internal MySQL startup telemetry fields (direct top-level access)
    mysqlChild: hasSandboxDiag ? selectedSandboxDiag.mysqlChild : null,
    spawnError: hasSandboxDiag ? selectedSandboxDiag.spawnError : null,
    startupPhase: hasSandboxDiag ? selectedSandboxDiag.startupPhase : null,
    connectionReadiness: hasSandboxDiag ? selectedSandboxDiag.connectionReadiness : null,
    processIdentityVerification: hasSandboxDiag ? selectedSandboxDiag.processIdentityVerification : null,
    pidFileVerification: hasSandboxDiag ? selectedSandboxDiag.pidFileVerification : null,
    listenerVerification: hasSandboxDiag ? selectedSandboxDiag.listenerVerification : null,
    originalFailure: hasSandboxDiag ? selectedSandboxDiag.originalFailure : null,
    initializeResult: hasSandboxDiag ? selectedSandboxDiag.initializeResult : null,
    mysqlDiagnostics: hasSandboxDiag ? selectedSandboxDiag : null,
    fallbackDiagnostics: hasSandboxDiag
      ? null
      : {
          reason: 'mysql_startup_diagnostics_unavailable',
          failurePhase,
          lifecycleStage,
          iteration,
          launcherMeta: sanitizedLauncherMeta,
          preCleanupSnapshot: sanitizedPreCleanup,
          diskInstances: instances.map((inst) => ({
            userDataLabel: inst.userDataLabel,
            dirName: inst.dirName,
            port: inst.port,
            mysqldPid: inst.mysqldPid,
            instanceMetadata: inst.instanceMetadata,
            mysqldRuntimeMetadata: inst.mysqldRuntimeMetadata,
          })),
        },
    // Group 11: Discovered mysql-p<port> instances & non-secret metadata
    instances,
    // Group 12: Scanned user data homes
    userDataHomesScanned,
    // Group 13: Saved bounded redacted diagnostic files & budget accounting
    savedFiles: savedFiles.map((f) => ({
      label: f.label,
      safeLabel: f.safeLabel,
      instanceDir: f.instanceDir,
      relativePath: f.relativePath,
      savedRelativePath: f.savedRelativePath,
      originalBytes: f.originalBytes,
      writtenBytes: f.writtenBytes,
      truncated: f.truncated,
    })),
    retentionLimits: {
      maxFileBytes: DIAGNOSTIC_MAX_FILE_BYTES,
      maxTotalBytes: DIAGNOSTIC_MAX_TOTAL_BYTES,
      totalSavedBytes,
      budgetTruncated,
    },
    // Group 14: Rejected symlink/junction/escape paths & skipped/denied entries
    rejectedPaths,
    skippedOrDeniedEntries,
  };

  const summary = deepRedactValue(summaryRaw, { knownSecrets });

  let summaryPath = null;
  if (resolvedDiagDir) {
    await fs.mkdir(resolvedDiagDir, { recursive: true });
    summaryPath = path.join(resolvedDiagDir, 'failure-summary.json');
    await fs.writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  }

  return {
    summaryPath,
    summary,
    savedFiles,
    rejectedPaths,
  };
}

async function getUnusedPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function arePortsClosed(ports) {
  for (const port of ports) {
    const server = net.createServer();
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', resolve);
      });
    } catch (err) {
      if (err && err.code === 'EADDRINUSE') return false;
      throw err;
    } finally {
      server.close();
    }
  }
  return true;
}

export async function waitFor(checkFn, timeoutMs = 45_000, intervalMs = 200, label = 'condition', { abortPromise } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await checkFn();
      if (value) return value;
    } catch (err) {
      if (err?.terminal === true) {
        throw err;
      }
      lastError = err;
    }
    if (abortPromise) {
      await Promise.race([delay(intervalMs), abortPromise]);
    } else {
      await delay(intervalMs);
    }
  }
  throw new Error(
    `Timed out waiting for ${label} after ${timeoutMs}ms${lastError ? ` (${lastError.message})` : ''}`,
  );
}

export function spawnLauncherProcess(releaseDir, extraEnv, { omitDataHome = false } = {}) {
  const env = normalizeWindowsEnv(process.env, {
    DBSTUDIO_NO_BROWSER: '1',
    ...extraEnv,
  });
  if (omitDataHome) {
    delete env.DBSTUDIO_DATA_HOME;
  }
  let command;
  let args;
  if (process.platform === 'win32') {
    command = 'powershell.exe';
    args = [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      path.join(releaseDir, 'scripts', 'windows-platform.ps1'),
      'Launch',
    ];
  } else if (process.platform === 'darwin') {
    command = './START-DB-STUDIO.command';
    args = [];
  } else {
    command = './START-DB-STUDIO.sh';
    args = [];
  }

  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  const child = spawn(command, args, {
    cwd: releaseDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr?.on('data', (chunk) => {
    stderr += chunk.toString();
  });

  let spawnError = null;
  let exitInfo = null;
  const done = new Promise((resolve) => {
    child.once('error', (err) => {
      spawnError = err;
      resolve({ code: 1, signal: null, error: err.message });
    });
    child.once('close', (code, signal) => {
      exitInfo = { code, signal };
      resolve({ code, signal, error: null });
    });
  });

  const getTerminalState = () => {
    if (spawnError) return { kind: 'spawn_error', error: spawnError };
    if (exitInfo) {
      if (exitInfo.signal) return { kind: 'signal', signal: exitInfo.signal };
      return { kind: 'exit', code: exitInfo.code };
    }
    if (child.signalCode) return { kind: 'signal', signal: child.signalCode };
    if (child.exitCode !== null) return { kind: 'exit', code: child.exitCode };
    return null;
  };

  return {
    child,
    done,
    getTerminalState,
    output: (opts) => sanitizeLauncherOutput(`${stdout}\n${stderr}`, opts),
    getStreams: (opts) => ({
      stdout: redactDiagnosticText(stdout, opts),
      stderr: redactDiagnosticText(stderr, opts),
    }),
    getDiagnosticsMeta: (opts) => {
      const term = getTerminalState();
      const serializableTerminalState = term
        ? term.kind === 'spawn_error'
          ? {
              kind: 'spawn_error',
              code: term.error?.code ?? null,
              message: redactDiagnosticText(term.error?.message ?? '', opts),
            }
          : term
        : null;
      return {
        pid: child.pid ?? null,
        startedAt,
        elapsedMs: Date.now() - startedAtMs,
        terminalState: serializableTerminalState,
        exitCode: child.exitCode,
        signalCode: child.signalCode,
        spawnError: spawnError
          ? {
              code: spawnError.code ?? null,
              message: redactDiagnosticText(spawnError.message, opts),
            }
          : null,
      };
    },
  };
}

export async function stopLauncherProcess(proc, portsToVerify = []) {
  if (!proc) return;
  const raceTimeout = delay(20_000).then(() => 'timeout');
  if (proc.child.exitCode === null && proc.child.signalCode === null) {
    if (process.platform === 'win32') {
      if (proc.child.pid) {
        try {
          execFileSync('taskkill', ['/PID', String(proc.child.pid), '/T', '/F'], {
            stdio: 'ignore',
            timeout: 10_000,
          });
        } catch {
          try {
            proc.child.kill();
          } catch {
            // Best-effort fallback
          }
        }
      } else {
        proc.child.kill();
      }
    } else {
      proc.child.kill('SIGINT');
    }
  }
  const exited = await Promise.race([proc.done, raceTimeout]);
  if (exited === 'timeout' && proc.child.exitCode === null) {
    proc.child.kill('SIGKILL');
    await proc.done;
  }
  if (portsToVerify.length > 0) {
    await waitFor(() => arePortsClosed(portsToVerify), 15_000, 150, `ports ${portsToVerify.join(',')} to close`);
  }
}

export async function startAndWaitForReady(
  releaseDir,
  osEnv,
  {
    webPort,
    runnerPort,
    dbPort,
    preview = false,
    spawnImpl = spawnLauncherProcess,
    timeoutMs = process.platform === 'win32' ? 90_000 : 55_000,
    intervalMs = 250,
    phaseLabel = preview ? 'preview_startup' : 'primary_startup',
    lifecycleStage = preview ? 'preview' : 'primary',
    iteration = 1,
    onBeforeCleanupSnapshot = null,
    knownSecrets = [],
  },
) {
  const proc = spawnImpl(
    releaseDir,
    {
      ...osEnv,
      DBSTUDIO_WEB_PORT: String(webPort),
      DBSTUDIO_RUNNER_PORT: String(runnerPort),
      DB_PORT: String(dbPort),
      ...(preview ? { DBSTUDIO_PREVIEW: '1' } : {}),
    },
    { omitDataHome: true },
  );

  const runtimeUrl = `http://127.0.0.1:${webPort}/__dbstudio_runtime.json`;
  const healthUrl = `http://127.0.0.1:${runnerPort}/api/v1/health`;

  try {
    const ready = await waitFor(
      async () => {
        const term = proc.getTerminalState?.() ?? (
          proc.child.signalCode
            ? { kind: 'signal', signal: proc.child.signalCode }
            : proc.child.exitCode !== null
              ? { kind: 'exit', code: proc.child.exitCode }
              : null
        );
        if (term) {
          const launcherOutput = sanitizeLauncherOutput(proc.output?.({ knownSecrets }) ?? '', { knownSecrets });
          const detail = term.kind === 'spawn_error'
            ? `spawn error (${term.error?.code || term.error?.message || 'unknown'})`
            : term.kind === 'signal'
              ? `signal (${term.signal})`
              : `exit code (${term.code})`;
          throw new TerminalLauncherError(
            `Launcher terminated prematurely with ${detail}:\n${launcherOutput}`,
            {
              code: term.error?.code ?? null,
              exitCode: term.kind === 'exit' ? term.code : null,
              signal: term.kind === 'signal' ? term.signal : null,
              launcherOutput,
            },
          );
        }
        const [rRes, hRes] = await Promise.all([
          fetch(runtimeUrl, { cache: 'no-store' }),
          fetch(healthUrl, { cache: 'no-store' }),
        ]);
        if (!rRes.ok || !hRes.ok) return null;
        const [runtimeJson, healthJson] = await Promise.all([rRes.json(), hRes.json()]);
        if (!runtimeJson?.instanceToken || healthJson?.mysqlAvailable !== true) return null;
        return { runtimeJson, healthJson };
      },
      timeoutMs,
      intervalMs,
      `launcher ready at :${webPort}/:${runnerPort}`,
      { abortPromise: proc.done },
    );

    return { proc, ...ready };
  } catch (err) {
    let preCleanupSnapshot = null;
    if (typeof onBeforeCleanupSnapshot === 'function') {
      try {
        preCleanupSnapshot = await onBeforeCleanupSnapshot({
          proc,
          phaseLabel,
          lifecycleStage,
          iteration,
          webPort,
          runnerPort,
          dbPort,
          error: err,
        });
      } catch (snapErr) {
        preCleanupSnapshot = {
          captured: false,
          error: redactDiagnosticText(snapErr?.message ?? String(snapErr), { knownSecrets }),
        };
      }
    }

    const fallbackTerm = proc.getTerminalState?.() ?? null;
    const launcherMeta = typeof proc.getDiagnosticsMeta === 'function'
      ? proc.getDiagnosticsMeta({ knownSecrets })
      : {
          pid: proc.child?.pid ?? null,
          startedAt: null,
          elapsedMs: null,
          terminalState: fallbackTerm
            ? fallbackTerm.kind === 'spawn_error'
              ? {
                  kind: 'spawn_error',
                  code: fallbackTerm.error?.code ?? null,
                  message: redactDiagnosticText(fallbackTerm.error?.message ?? '', { knownSecrets }),
                }
              : fallbackTerm
            : null,
          exitCode: proc.child?.exitCode ?? null,
          signalCode: proc.child?.signalCode ?? null,
          spawnError:
            fallbackTerm?.kind === 'spawn_error'
              ? {
                  code: fallbackTerm.error?.code ?? null,
                  message: redactDiagnosticText(fallbackTerm.error?.message ?? '', { knownSecrets }),
                }
              : null,
        };

    const launcherStreams = typeof proc.getStreams === 'function'
      ? proc.getStreams({ knownSecrets })
      : {
          stdout: sanitizeLauncherOutput(proc.output?.({ knownSecrets }) ?? '', { knownSecrets }),
          stderr: '',
          fromCombinedOutput: true,
        };

    try {
      await stopLauncherProcess(proc, [webPort, runnerPort, dbPort]);
    } catch {
      // Best-effort cleanup
    }

    if (err && typeof err === 'object') {
      err.failedPhase = phaseLabel;
      err.lifecycleStage = lifecycleStage;
      err.iteration = iteration;
      err.dbPort = dbPort;
      err.webPort = webPort;
      err.runnerPort = runnerPort;
      err.launcherMeta = launcherMeta;
      err.launcherStreams = launcherStreams;
      err.preCleanupSnapshot = preCleanupSnapshot;
    }
    throw err;
  }
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

function getWindowsLauncherVersionCheck(releaseDir) {
  if (process.platform !== 'win32') return null;
  const cmdExists = execFileSync('where.exe', ['node.exe'], { encoding: 'utf8' }).trim();
  assert.ok(cmdExists);
  return fs.stat(path.join(releaseDir, 'START-DB-STUDIO.cmd')).then(() => true);
}

async function main() {
  const { releaseDir, reportJson, diagnosticsDir, startupIterations } = parseArgs(process.argv.slice(2));
  await getWindowsLauncherVersionCheck(releaseDir);

  const tmpBase = nativeRealpathSync(os.tmpdir());
  const tmpRoot = nativeRealpathSync(await fs.mkdtemp(path.join(tmpBase, 'dbstudio-runtime-verify-')));

  const activeLaunchers = [];
  const checks = [];
  const phaseTimingsMs = [];
  const trackedUserDataHomes = [];
  const knownSecrets = new Set();

  let currentPhase = 'setup';
  let currentLifecycleStage = 'primary';
  let currentIteration = 1;
  let mysqlVersion = 'unknown';

  const registerSecret = (value) => {
    if (typeof value === 'string' && value.length >= 8) {
      knownSecrets.add(value);
    }
  };

  const recordCheck = (name, details = {}) => {
    checks.push({ name, passed: true, ...details });
  };

  const removeActiveLauncher = (proc) => {
    const idx = activeLaunchers.findIndex((item) => item.proc === proc);
    if (idx !== -1) activeLaunchers.splice(idx, 1);
  };

  const stopAllActiveLaunchers = async () => {
    while (activeLaunchers.length > 0) {
      const item = activeLaunchers.pop();
      try {
        await stopLauncherProcess(item.proc, item.ports);
      } catch {
        // Best-effort cleanup
      }
    }
  };

  const runPhase = async (phase, lifecycleStage, iteration, fn) => {
    currentPhase = phase;
    currentLifecycleStage = lifecycleStage;
    currentIteration = iteration;
    const t0 = Date.now();
    try {
      const result = await fn();
      phaseTimingsMs.push({
        phase,
        lifecycleStage,
        iteration,
        status: 'passed',
        durationMs: Date.now() - t0,
      });
      return result;
    } catch (err) {
      phaseTimingsMs.push({
        phase,
        lifecycleStage,
        iteration,
        status: 'failed',
        durationMs: Date.now() - t0,
      });
      if (err && typeof err === 'object') {
        if (!err.failedPhase) err.failedPhase = phase;
        if (!err.lifecycleStage) err.lifecycleStage = lifecycleStage;
        if (!err.iteration) err.iteration = iteration;
      }
      throw err;
    }
  };

  const createIsolatedEnv = async (baseDir, labelPrefix) => {
    const fakeOsHome = path.join(baseDir, 'os-home');
    const fakeLocalAppData = path.join(fakeOsHome, 'AppData', 'Local');
    const fakeXdgDataHome = path.join(fakeOsHome, '.local', 'share');
    await fs.mkdir(fakeLocalAppData, { recursive: true });
    await fs.mkdir(fakeXdgDataHome, { recursive: true });

    const osEnv = {
      HOME: fakeOsHome,
      USERPROFILE: fakeOsHome,
      LOCALAPPDATA: fakeLocalAppData,
      XDG_DATA_HOME: fakeXdgDataHome,
    };
    const primaryHome = resolveUserDataHome({ env: osEnv, homeDir: fakeOsHome });
    const previewHome = resolveUserDataHome({
      env: { ...osEnv, DBSTUDIO_PREVIEW: '1' },
      homeDir: fakeOsHome,
    });
    assert.ok(isPathInsideRoot(primaryHome, tmpRoot), `Unsafe path: ${primaryHome}`);
    assert.ok(isPathInsideRoot(previewHome, tmpRoot), `Unsafe path: ${previewHome}`);
    assert.notEqual(primaryHome, previewHome);

    const primaryHomeEntry = { label: `${labelPrefix}-primary`, path: primaryHome, dbPort: null };
    const previewHomeEntry = { label: `${labelPrefix}-preview`, path: previewHome, dbPort: null };
    trackedUserDataHomes.push(primaryHomeEntry, previewHomeEntry);

    return { osEnv, primaryHome, previewHome, primaryHomeEntry, previewHomeEntry };
  };

  const assertPrimaryIdentity = (runtimeJson, healthJson, dbPort) => {
    assert.equal(runtimeJson.version, '1.0.0');
    assert.equal(runtimeJson.contentVersion, 'real-exam-mastery-278');
    assert.equal(runtimeJson.storageSchemaVersion, 8);
    assert.equal(runtimeJson.backupSchemaVersion, 2);
    assert.equal(runtimeJson.previewMode, false);
    assert.ok(typeof runtimeJson.instanceToken === 'string' && runtimeJson.instanceToken.length >= 16);
    assert.equal(healthJson.service, 'db-studio-sql-runner');
    assert.equal(healthJson.mysqlAvailable, true);
    assert.equal(healthJson.sandboxReady, true);
    assert.equal(healthJson.instanceToken, runtimeJson.instanceToken);
    assert.equal(healthJson.buildSha, runtimeJson.buildSha);
    assert.equal(healthJson.dbPort, dbPort);
  };

  const makeSnapshotHook = (userDataHome) => ({ proc, dbPort, webPort, runnerPort }) =>
    capturePreCleanupSnapshot({
      userDataHome,
      tmpRoot,
      dbPort,
      webPort,
      runnerPort,
      launcherPid: proc.child?.pid ?? null,
    });

  try {
    const iter1Env = await createIsolatedEnv(tmpRoot, 'iter-1');
    const { osEnv: isolatedOsEnv, primaryHome, previewHome, primaryHomeEntry, previewHomeEntry } = iter1Env;

    // 1. Launch primary unpacked RC on clean unused ports + isolated OS home
    const webPort = await getUnusedPort();
    const runnerPort = await getUnusedPort();
    const dbPort = await getUnusedPort();
    primaryHomeEntry.dbPort = dbPort;

    const primary = await runPhase('primary_startup', 'primary', 1, () =>
      startAndWaitForReady(releaseDir, isolatedOsEnv, {
        webPort,
        runnerPort,
        dbPort,
        preview: false,
        phaseLabel: 'primary_startup',
        lifecycleStage: 'primary',
        iteration: 1,
        onBeforeCleanupSnapshot: makeSnapshotHook(primaryHome),
        knownSecrets,
      }),
    );
    activeLaunchers.push({
      proc: primary.proc,
      ports: [webPort, runnerPort, dbPort],
      webPort,
      runnerPort,
      dbPort,
      userDataHome: primaryHome,
      lifecycleStage: 'primary',
    });

    const { runtimeJson, healthJson } = primary;
    registerSecret(runtimeJson?.instanceToken);
    registerSecret(healthJson?.instanceToken);
    mysqlVersion = String(healthJson.mysqlVersion || 'unknown');

    await runPhase('runtime_identity', 'primary', 1, async () => {
      assertPrimaryIdentity(runtimeJson, healthJson, dbPort);
      recordCheck('runtime_identity', {
        version: runtimeJson.version,
        buildSha: runtimeJson.buildSha,
        contentVersion: runtimeJson.contentVersion,
        storageSchemaVersion: runtimeJson.storageSchemaVersion,
        dbPort: healthJson.dbPort,
        sandboxReady: healthJson.sandboxReady,
        mysqlVersion,
      });
    });

    const webBase = `http://127.0.0.1:${webPort}`;
    const runnerBase = `http://127.0.0.1:${runnerPort}`;
    const localHeaders = { 'X-DBStudio-Instance-Token': runtimeJson.instanceToken };

    // 2. Web shell, bundled PDFs & visuals
    await runPhase('web_and_bundled_docs', 'primary', 1, async () => {
      const indexRes = await fetch(`${webBase}/`);
      assert.equal(indexRes.status, 200);
      const indexHtml = await indexRes.text();
      assert.match(indexHtml, /<title>.*DB Studio/i);

      const docsManifest = JSON.parse(
        await fs.readFile(path.join(releaseDir, 'bundled-docs', 'manifest.json'), 'utf8'),
      );
      const firstDocId = docsManifest.entries[0]?.materialId || 'exam-khang-gk';
      const docRes = await fetch(`${webBase}/bundled-docs/${encodeURIComponent(firstDocId)}`);
      assert.equal(docRes.status, 200);
      assert.match(docRes.headers.get('content-type') || '', /application\/pdf/);
      const docBuf = Buffer.from(await docRes.arrayBuffer());
      assert.equal(docBuf.subarray(0, 4).toString('ascii'), '%PDF');

      const badDocRes = await fetch(`${webBase}/bundled-docs/does-not-exist-xyz`);
      assert.equal(badDocRes.status, 404);

      const visManifest = JSON.parse(
        await fs.readFile(path.join(releaseDir, 'bundled-docs', 'visuals', 'manifest.json'), 'utf8'),
      );
      const firstVisId = visManifest.entries[0]?.assetId || 'vis-er-khachhang-hoadon';
      const svgRes = await fetch(`${webBase}/bundled-docs/visuals/reconstructed/${encodeURIComponent(firstVisId)}`);
      assert.equal(svgRes.status, 200);
      assert.match(svgRes.headers.get('content-type') || '', /image\/svg\+xml/);
      recordCheck('web_and_bundled_docs', { firstDocId, pdfBytes: docBuf.length, firstVisId });
    });

    // 3. Real MySQL 8.4 runner & grading
    let firstQuestion = null;
    await runPhase('mysql_sandbox_and_grading', 'primary', 1, async () => {
      const sessionRes = await fetchJson(`${runnerBase}/api/v1/session`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-DBStudio-Client': 'db-studio-test',
        },
        body: JSON.stringify({}),
      });
      assert.equal(sessionRes.status, 200);
      const sessionToken = sessionRes.json?.sessionToken;
      assert.ok(typeof sessionToken === 'string' && sessionToken.length > 0);
      registerSecret(sessionToken);

      const sessionHeaders = {
        'X-DBStudio-Session': sessionToken,
      };
      const jsonAuthHeaders = {
        'Content-Type': 'application/json',
        ...sessionHeaders,
      };

      const capsRes = await fetchJson(`${runnerBase}/api/v1/capabilities`, { headers: sessionHeaders });
      assert.equal(capsRes.status, 200);
      const datasetId = capsRes.json?.datasets?.[0]?.id;
      assert.ok(typeof datasetId === 'string' && datasetId.length > 0);

      const createSbxRes = await fetchJson(`${runnerBase}/api/v1/sandboxes`, {
        method: 'POST',
        headers: jsonAuthHeaders,
        body: JSON.stringify({ datasetId }),
      });
      assert.equal(createSbxRes.status, 201);
      const { sandboxId, sandboxToken } = createSbxRes.json;
      assert.ok(sandboxId && sandboxToken);
      registerSecret(sandboxToken);

      const execRes = await fetchJson(`${runnerBase}/api/v1/sandboxes/${encodeURIComponent(sandboxId)}/execute`, {
        method: 'POST',
        headers: { ...jsonAuthHeaders, 'X-Sandbox-Token': sandboxToken },
        body: JSON.stringify({ sql: 'SELECT 1 AS ok;', mode: 'single' }),
      });
      assert.equal(execRes.status, 200);
      assert.equal(execRes.json?.result?.kind, 'result_set');
      assert.equal(String(execRes.json?.result?.rows?.[0]?.[0]), '1');

      const delSbxRes = await fetchJson(`${runnerBase}/api/v1/sandboxes/${encodeURIComponent(sandboxId)}`, {
        method: 'DELETE',
        headers: { ...sessionHeaders, 'X-Sandbox-Token': sandboxToken },
      });
      assert.equal(delSbxRes.status, 200);

      const egeQuestions = JSON.parse(
        await fs.readFile(path.join(releaseDir, 'data', 'sql', 'exam-grade-easy.json'), 'utf8'),
      );
      firstQuestion = egeQuestions.find((q) => q.id === 'lab-ege-a1') || egeQuestions[0];
      assert.ok(firstQuestion?.id && firstQuestion?.referenceSolution);

      const gradeRes = await fetchJson(`${runnerBase}/api/v1/sql/grade`, {
        method: 'POST',
        headers: jsonAuthHeaders,
        body: JSON.stringify({
          questionId: firstQuestion.id,
          sql: firstQuestion.referenceSolution,
        }),
      });
      assert.equal(gradeRes.status, 200);
      assert.equal(gradeRes.json?.passed, true);
      assert.ok(gradeRes.json?.earnedPoints > 0);
      recordCheck('mysql_sandbox_and_grading', {
        datasetId,
        gradedQuestionId: firstQuestion.id,
        passedTestCases: gradeRes.json?.passedTestCases,
        totalTestCases: gradeRes.json?.totalTestCases,
      });
    });

    // 4. Progress revision control & conflict safety
    await runPhase('progress_revision_and_conflict_safety', 'primary', 1, async () => {
      const progInitial = await fetchJson(`${webBase}/api/local/progress`, { headers: localHeaders });
      assert.equal(progInitial.status, 200);
      assert.equal(progInitial.json?.exists, false);

      const payload1 = {
        schemaVersion: 2,
        contentVersion: 'real-exam-mastery-278',
        exportedAt: Date.now(),
        tables: {
          questionDrafts: [
            {
              questionId: 'final-syn-num-01',
              questionType: 'single_choice',
              answerText: 'opt-verified-1',
              answerContractVersion: 2,
              updatedAt: Date.now(),
            },
          ],
          preferences: [],
        },
      };
      const putRev1 = await fetchJson(`${webBase}/api/local/progress`, {
        method: 'PUT',
        headers: {
          ...localHeaders,
          'Content-Type': 'application/json',
          'X-DBStudio-Expected-Revision': '0',
        },
        body: JSON.stringify(payload1),
      });
      assert.equal(putRev1.status, 200);
      assert.equal(putRev1.json?.revision, 1);

      const stalePut = await fetchJson(`${webBase}/api/local/progress`, {
        method: 'PUT',
        headers: {
          ...localHeaders,
          'Content-Type': 'application/json',
          'X-DBStudio-Expected-Revision': '0',
        },
        body: JSON.stringify(payload1),
      });
      assert.equal(stalePut.status, 409);
      assert.equal(stalePut.json?.code, 'ERR_STALE_REVISION');

      const emptyPut = await fetchJson(`${webBase}/api/local/progress`, {
        method: 'PUT',
        headers: {
          ...localHeaders,
          'Content-Type': 'application/json',
          'X-DBStudio-Expected-Revision': '1',
        },
        body: JSON.stringify({
          schemaVersion: 2,
          contentVersion: 'real-exam-mastery-278',
          tables: { questionDrafts: [], preferences: [] },
        }),
      });
      assert.equal(emptyPut.status, 409);
      assert.equal(emptyPut.json?.code, 'ERR_EMPTY_OVERWRITE_REFUSED');

      const payload2 = {
        ...payload1,
        tables: {
          ...payload1.tables,
          questionDrafts: [
            ...payload1.tables.questionDrafts,
            {
              questionId: 'real-ck-20252-q1',
              questionType: 'single_choice',
              answerText: 'opt-b',
              answerContractVersion: 2,
              updatedAt: Date.now(),
            },
          ],
        },
      };
      const putRev2 = await fetchJson(`${webBase}/api/local/progress`, {
        method: 'PUT',
        headers: {
          ...localHeaders,
          'Content-Type': 'application/json',
          'X-DBStudio-Expected-Revision': '1',
        },
        body: JSON.stringify(payload2),
      });
      assert.equal(putRev2.status, 200);
      assert.equal(putRev2.json?.revision, 2);
      recordCheck('progress_revision_and_conflict_safety', { revision: putRev2.json.revision });
    });

    // 5. Personal docs disk blob PUT / HEAD / GET / DELETE & persistent blob
    const samplePdf = Buffer.from('%PDF-1.4\n% DB Studio synthetic runtime test blob\n1 0 obj <<>> endobj\n%%EOF\n', 'utf8');
    const sampleSha = crypto.createHash('sha256').update(samplePdf).digest('hex');
    await runPhase('personal_doc_disk_blobs', 'primary', 1, async () => {
      const blobUrl = `${webBase}/api/local/personal-docs/blobs/${sampleSha}`;

      const putBlob = await fetchJson(blobUrl, {
        method: 'PUT',
        headers: { ...localHeaders, 'Content-Type': 'application/octet-stream' },
        body: samplePdf,
      });
      assert.equal(putBlob.status, 200);
      assert.equal(putBlob.json?.sha256, sampleSha);

      const headBlob = await fetch(blobUrl, { method: 'HEAD', headers: localHeaders });
      assert.equal(headBlob.status, 200);
      assert.equal(Number(headBlob.headers.get('content-length')), samplePdf.length);

      const getBlob = await fetch(blobUrl, { headers: localHeaders });
      assert.equal(getBlob.status, 200);
      const fetchedBuf = Buffer.from(await getBlob.arrayBuffer());
      assert.equal(crypto.createHash('sha256').update(fetchedBuf).digest('hex'), sampleSha);

      const delBlob = await fetchJson(blobUrl, { method: 'DELETE', headers: localHeaders });
      assert.equal(delBlob.status, 200);

      const headAfterDelete = await fetch(blobUrl, { method: 'HEAD', headers: localHeaders });
      assert.equal(headAfterDelete.status, 404);

      // Re-upload persistent test blob for inline PDF view & cross-port verification
      const rePutBlob = await fetchJson(blobUrl, {
        method: 'PUT',
        headers: { ...localHeaders, 'Content-Type': 'application/octet-stream' },
        body: samplePdf,
      });
      assert.equal(rePutBlob.status, 200);

      // Inline HTTP view endpoint check (403 without token; 200 HEAD + 206 Range with token)
      const viewBase = `${webBase}/api/local/personal-docs/view/${sampleSha}`;
      const viewNoToken = await fetch(viewBase);
      assert.equal(viewNoToken.status, 403);

      const viewAuthUrl = `${viewBase}?token=${encodeURIComponent(runtimeJson.instanceToken)}&name=sample.pdf`;
      const viewHead = await fetch(viewAuthUrl, { method: 'HEAD' });
      assert.equal(viewHead.status, 200);
      assert.equal(viewHead.headers.get('content-type'), 'application/pdf');
      assert.match(viewHead.headers.get('content-disposition') || '', /^inline/i);
      assert.equal(viewHead.headers.get('accept-ranges'), 'bytes');

      const viewRange = await fetch(viewAuthUrl, { headers: { Range: 'bytes=0-15' } });
      assert.equal(viewRange.status, 206);
      assert.equal(viewRange.headers.get('content-type'), 'application/pdf');
      assert.equal(viewRange.headers.get('content-range'), `bytes 0-15/${samplePdf.length}`);
      recordCheck('personal_doc_disk_blobs', { sha256: sampleSha, bytes: samplePdf.length, inlinePdfView: true });
    });

    // 5b. Controlled SQL Runner recovery check (POSIX lsof)
    if (process.platform !== 'win32') {
      await runPhase('sql_runner_controlled_recovery', 'primary', 1, async () => {
        let runnerPid = 0;
        try {
          const rawPid = execFileSync('lsof', ['-tiTCP:' + String(runnerPort), '-sTCP:LISTEN'], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
          }).trim();
          const firstPid = Number(rawPid.split(/\s+/)[0]);
          if (Number.isInteger(firstPid) && firstPid > 0 && firstPid !== primary.proc.pid) {
            runnerPid = firstPid;
          }
        } catch {
          runnerPid = 0;
        }
        if (runnerPid > 0) {
          process.kill(runnerPid, 'SIGKILL');
          const recoveryDeadline = Date.now() + 18_000;
          let recoveredHealth = null;
          while (Date.now() < recoveryDeadline) {
            await delay(250);
            try {
              const res = await fetch(`${runnerBase}/api/v1/health`);
              if (res.ok) {
                const body = await res.json();
                if (body?.mysqlAvailable === true && body?.sandboxReady === true) {
                  recoveredHealth = body;
                  break;
                }
              }
            } catch {
              // Keep polling until recovered
            }
          }
          assert.ok(recoveredHealth, 'SQL Runner did not recover within 18s after SIGKILL');
          assert.equal(recoveredHealth.instanceToken, runtimeJson.instanceToken);
          recordCheck('sql_runner_controlled_recovery', { killedPid: runnerPid, recovered: true });
        }
      });
    }

    // 6. Profile lock conflict when 2nd non-preview process uses SAME OS profile on DIFFERENT ports
    await runPhase('profile_lock_conflict', 'primary', 1, async () => {
      const conflictProc = spawnLauncherProcess(
        releaseDir,
        {
          ...isolatedOsEnv,
          DBSTUDIO_WEB_PORT: String(await getUnusedPort()),
          DBSTUDIO_RUNNER_PORT: String(await getUnusedPort()),
          DB_PORT: String(await getUnusedPort()),
        },
        { omitDataHome: true },
      );
      const conflictExit = await Promise.race([
        conflictProc.done,
        delay(20_000).then(() => ({ code: null, timedOut: true })),
      ]);
      if (conflictExit.timedOut) {
        await stopLauncherProcess(conflictProc);
        assert.fail('Second conflicting process did not exit on profile lock');
      }
      assert.notEqual(conflictExit.code, 0);
      assert.match(conflictProc.output({ knownSecrets }), /DBSTUDIO_PREVIEW=1|đang mở hồ sơ dữ liệu/i);
      recordCheck('profile_lock_conflict', { exitCode: conflictExit.code });
    });

    // 7. Preview isolation (DBSTUDIO_PREVIEW=1 with SAME OS env isolates to separate Preview dir)
    const prevWebPort = await getUnusedPort();
    const prevRunnerPort = await getUnusedPort();
    const prevDbPort = await getUnusedPort();
    previewHomeEntry.dbPort = prevDbPort;
    const previewProc = await runPhase('preview_startup', 'preview', 1, () =>
      startAndWaitForReady(releaseDir, isolatedOsEnv, {
        webPort: prevWebPort,
        runnerPort: prevRunnerPort,
        dbPort: prevDbPort,
        preview: true,
        phaseLabel: 'preview_startup',
        lifecycleStage: 'preview',
        iteration: 1,
        onBeforeCleanupSnapshot: makeSnapshotHook(previewHome),
        knownSecrets,
      }),
    );
    activeLaunchers.push({
      proc: previewProc.proc,
      ports: [prevWebPort, prevRunnerPort, prevDbPort],
      webPort: prevWebPort,
      runnerPort: prevRunnerPort,
      dbPort: prevDbPort,
      userDataHome: previewHome,
      lifecycleStage: 'preview',
    });
    registerSecret(previewProc.runtimeJson?.instanceToken);
    registerSecret(previewProc.healthJson?.instanceToken);

    await runPhase('preview_isolation', 'preview', 1, async () => {
      assert.equal(previewProc.runtimeJson.previewMode, true);

      const previewHeaders = { 'X-DBStudio-Instance-Token': previewProc.runtimeJson.instanceToken };
      const prevProgRes = await fetchJson(`http://127.0.0.1:${prevWebPort}/api/local/progress`, {
        headers: previewHeaders,
      });
      assert.equal(prevProgRes.status, 200);
      assert.equal(prevProgRes.json?.exists, false);

      const putPreview = await fetchJson(`http://127.0.0.1:${prevWebPort}/api/local/progress`, {
        method: 'PUT',
        headers: { ...previewHeaders, 'Content-Type': 'application/json', 'X-DBStudio-Expected-Revision': '0' },
        body: JSON.stringify({
          schemaVersion: 2,
          contentVersion: 'real-exam-mastery-278',
          tables: { questionDrafts: [{ questionId: 'preview-only', answerText: 'x', updatedAt: Date.now() }] },
        }),
      });
      assert.equal(putPreview.status, 200);
      await stopLauncherProcess(previewProc.proc, [prevWebPort, prevRunnerPort, prevDbPort]);
      removeActiveLauncher(previewProc.proc);

      // Primary progress must still be exact revision 2
      const primaryStillIntact = await fetchJson(`${webBase}/api/local/progress`, { headers: localHeaders });
      assert.equal(primaryStillIntact.json?.revision, 2);
      recordCheck('preview_isolation', { primaryRevisionAfterPreviewWrite: primaryStillIntact.json?.revision });
    });

    // 8. Clean shutdown + restart on different ports (cross-origin persistence)
    await runPhase('primary_shutdown', 'restart', 1, async () => {
      await stopLauncherProcess(primary.proc, [webPort, runnerPort, dbPort]);
      removeActiveLauncher(primary.proc);
    });

    const webPort2 = await getUnusedPort();
    const runnerPort2 = await getUnusedPort();
    const dbPort2 = await getUnusedPort();
    primaryHomeEntry.dbPort = dbPort2;
    const restarted = await runPhase('restart_startup', 'restart', 1, () =>
      startAndWaitForReady(releaseDir, isolatedOsEnv, {
        webPort: webPort2,
        runnerPort: runnerPort2,
        dbPort: dbPort2,
        preview: false,
        phaseLabel: 'restart_startup',
        lifecycleStage: 'restart',
        iteration: 1,
        onBeforeCleanupSnapshot: makeSnapshotHook(primaryHome),
        knownSecrets,
      }),
    );
    activeLaunchers.push({
      proc: restarted.proc,
      ports: [webPort2, runnerPort2, dbPort2],
      webPort: webPort2,
      runnerPort: runnerPort2,
      dbPort: dbPort2,
      userDataHome: primaryHome,
      lifecycleStage: 'restart',
    });
    registerSecret(restarted.runtimeJson?.instanceToken);
    registerSecret(restarted.healthJson?.instanceToken);

    await runPhase('clean_shutdown_and_cross_port_persistence', 'restart', 1, async () => {
      const restartHeaders = { 'X-DBStudio-Instance-Token': restarted.runtimeJson.instanceToken };
      const afterRestartProg = await fetchJson(`http://127.0.0.1:${webPort2}/api/local/progress`, {
        headers: restartHeaders,
      });
      assert.equal(afterRestartProg.status, 200);
      assert.equal(afterRestartProg.json?.revision, 2);
      assert.equal(afterRestartProg.json?.payload?.tables?.questionDrafts?.length, 2);

      const afterRestartBlob = await fetch(
        `http://127.0.0.1:${webPort2}/api/local/personal-docs/blobs/${sampleSha}`,
        { method: 'HEAD', headers: restartHeaders },
      );
      assert.equal(afterRestartBlob.status, 200);

      await stopLauncherProcess(restarted.proc, [webPort2, runnerPort2, dbPort2]);
      removeActiveLauncher(restarted.proc);
      recordCheck('clean_shutdown_and_cross_port_persistence', {
        restartedPort: webPort2,
        persistedRevision: afterRestartProg.json?.revision,
        blobPersisted: true,
      });
    });

    // Additional clean startup soak iterations (2..startupIterations), strictly fail-fast (NO retries)
    for (let iter = 2; iter <= startupIterations; iter += 1) {
      const iterRoot = path.join(tmpRoot, `iter-${iter}`);
      await fs.mkdir(iterRoot, { recursive: true });
      const {
        osEnv: iterOsEnv,
        primaryHome: iterPrimaryHome,
        previewHome: iterPreviewHome,
        primaryHomeEntry: iterPrimaryEntry,
        previewHomeEntry: iterPreviewEntry,
      } = await createIsolatedEnv(iterRoot, `iter-${iter}`);

      // (a) Fresh primary startup + identity/version/mysqlAvailable/sandboxReady + session + grade lab-ege-a1 PASS
      const iWebPort = await getUnusedPort();
      const iRunnerPort = await getUnusedPort();
      const iDbPort = await getUnusedPort();
      iterPrimaryEntry.dbPort = iDbPort;

      const iPrimary = await runPhase(`iter_${iter}_primary_startup`, 'primary', iter, () =>
        startAndWaitForReady(releaseDir, iterOsEnv, {
          webPort: iWebPort,
          runnerPort: iRunnerPort,
          dbPort: iDbPort,
          preview: false,
          phaseLabel: `iter_${iter}_primary_startup`,
          lifecycleStage: 'primary',
          iteration: iter,
          onBeforeCleanupSnapshot: makeSnapshotHook(iterPrimaryHome),
          knownSecrets,
        }),
      );
      activeLaunchers.push({
        proc: iPrimary.proc,
        ports: [iWebPort, iRunnerPort, iDbPort],
        webPort: iWebPort,
        runnerPort: iRunnerPort,
        dbPort: iDbPort,
        userDataHome: iterPrimaryHome,
        lifecycleStage: 'primary',
      });
      registerSecret(iPrimary.runtimeJson?.instanceToken);
      registerSecret(iPrimary.healthJson?.instanceToken);

      await runPhase(`iter_${iter}_primary_identity_and_grade`, 'primary', iter, async () => {
        assertPrimaryIdentity(iPrimary.runtimeJson, iPrimary.healthJson, iDbPort);
        const iRunnerBase = `http://127.0.0.1:${iRunnerPort}`;
        const sessionRes = await fetchJson(`${iRunnerBase}/api/v1/session`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-DBStudio-Client': 'db-studio-test',
          },
          body: JSON.stringify({}),
        });
        assert.equal(sessionRes.status, 200);
        const sessionToken = sessionRes.json?.sessionToken;
        assert.ok(typeof sessionToken === 'string' && sessionToken.length > 0);
        registerSecret(sessionToken);

        const gradeRes = await fetchJson(`${iRunnerBase}/api/v1/sql/grade`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-DBStudio-Session': sessionToken,
          },
          body: JSON.stringify({
            questionId: firstQuestion.id,
            sql: firstQuestion.referenceSolution,
          }),
        });
        assert.equal(gradeRes.status, 200);
        assert.equal(gradeRes.json?.passed, true);
        assert.ok(gradeRes.json?.earnedPoints > 0);
        recordCheck(`iteration_${iter}_primary_startup_and_grade`, {
          iteration: iter,
          dbPort: iDbPort,
          gradedQuestionId: firstQuestion.id,
          passedTestCases: gradeRes.json?.passedTestCases,
          totalTestCases: gradeRes.json?.totalTestCases,
        });
      });

      // (b) Concurrent primary + preview startup + clean stop preview + verify ports closed
      const iPrevWebPort = await getUnusedPort();
      const iPrevRunnerPort = await getUnusedPort();
      const iPrevDbPort = await getUnusedPort();
      iterPreviewEntry.dbPort = iPrevDbPort;

      const iPreview = await runPhase(`iter_${iter}_preview_startup`, 'preview', iter, () =>
        startAndWaitForReady(releaseDir, iterOsEnv, {
          webPort: iPrevWebPort,
          runnerPort: iPrevRunnerPort,
          dbPort: iPrevDbPort,
          preview: true,
          phaseLabel: `iter_${iter}_preview_startup`,
          lifecycleStage: 'preview',
          iteration: iter,
          onBeforeCleanupSnapshot: makeSnapshotHook(iterPreviewHome),
          knownSecrets,
        }),
      );
      activeLaunchers.push({
        proc: iPreview.proc,
        ports: [iPrevWebPort, iPrevRunnerPort, iPrevDbPort],
        webPort: iPrevWebPort,
        runnerPort: iPrevRunnerPort,
        dbPort: iPrevDbPort,
        userDataHome: iterPreviewHome,
        lifecycleStage: 'preview',
      });
      registerSecret(iPreview.runtimeJson?.instanceToken);
      registerSecret(iPreview.healthJson?.instanceToken);

      await runPhase(`iter_${iter}_preview_verify_and_stop`, 'preview', iter, async () => {
        assert.equal(iPreview.runtimeJson.previewMode, true);
        assert.equal(iPreview.healthJson.mysqlAvailable, true);
        assert.equal(iPreview.healthJson.sandboxReady, true);
        assert.equal(iPreview.healthJson.dbPort, iPrevDbPort);
        await stopLauncherProcess(iPreview.proc, [iPrevWebPort, iPrevRunnerPort, iPrevDbPort]);
        removeActiveLauncher(iPreview.proc);
        recordCheck(`iteration_${iter}_preview_concurrent_startup`, {
          iteration: iter,
          dbPort: iPrevDbPort,
        });
      });

      // (c) Clean stop primary + verify ports closed + restart primary on fresh ports + clean stop
      await runPhase(`iter_${iter}_primary_shutdown`, 'restart', iter, async () => {
        await stopLauncherProcess(iPrimary.proc, [iWebPort, iRunnerPort, iDbPort]);
        removeActiveLauncher(iPrimary.proc);
      });

      const iWebPort2 = await getUnusedPort();
      const iRunnerPort2 = await getUnusedPort();
      const iDbPort2 = await getUnusedPort();
      iterPrimaryEntry.dbPort = iDbPort2;

      const iRestarted = await runPhase(`iter_${iter}_restart_startup`, 'restart', iter, () =>
        startAndWaitForReady(releaseDir, iterOsEnv, {
          webPort: iWebPort2,
          runnerPort: iRunnerPort2,
          dbPort: iDbPort2,
          preview: false,
          phaseLabel: `iter_${iter}_restart_startup`,
          lifecycleStage: 'restart',
          iteration: iter,
          onBeforeCleanupSnapshot: makeSnapshotHook(iterPrimaryHome),
          knownSecrets,
        }),
      );
      activeLaunchers.push({
        proc: iRestarted.proc,
        ports: [iWebPort2, iRunnerPort2, iDbPort2],
        webPort: iWebPort2,
        runnerPort: iRunnerPort2,
        dbPort: iDbPort2,
        userDataHome: iterPrimaryHome,
        lifecycleStage: 'restart',
      });
      registerSecret(iRestarted.runtimeJson?.instanceToken);
      registerSecret(iRestarted.healthJson?.instanceToken);

      await runPhase(`iter_${iter}_restart_verify_and_stop`, 'restart', iter, async () => {
        assert.equal(iRestarted.runtimeJson.previewMode, false);
        assert.equal(iRestarted.healthJson.mysqlAvailable, true);
        assert.equal(iRestarted.healthJson.sandboxReady, true);
        assert.equal(iRestarted.healthJson.dbPort, iDbPort2);
        await stopLauncherProcess(iRestarted.proc, [iWebPort2, iRunnerPort2, iDbPort2]);
        removeActiveLauncher(iRestarted.proc);
        recordCheck(`iteration_${iter}_restart_startup`, {
          iteration: iter,
          dbPort: iDbPort2,
        });
      });
    }

    const summary = {
      ok: true,
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      nodeVersion: process.version,
      mysqlVersion,
      releaseDir,
      startupIterations,
      verifiedAt: new Date().toISOString(),
      checks,
      phaseTimingsMs,
    };

    if (reportJson) {
      await fs.mkdir(path.dirname(reportJson), { recursive: true });
      await fs.writeFile(reportJson, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    }
    console.log(JSON.stringify(summary, null, 2));
  } catch (err) {
    const failedPhase = err?.failedPhase || currentPhase;
    const failedLifecycleStage = err?.lifecycleStage || currentLifecycleStage;
    const failedIteration = err?.iteration || currentIteration;

    let launcherMeta = err?.launcherMeta ?? null;
    let launcherStreams = err?.launcherStreams ?? null;
    let preCleanupSnapshot = err?.preCleanupSnapshot ?? null;

    const topActive = activeLaunchers[activeLaunchers.length - 1] ?? null;
    if (!preCleanupSnapshot && topActive) {
      try {
        preCleanupSnapshot = await capturePreCleanupSnapshot({
          userDataHome: topActive.userDataHome,
          tmpRoot,
          dbPort: topActive.dbPort,
          webPort: topActive.webPort,
          runnerPort: topActive.runnerPort,
          launcherPid: topActive.proc.child?.pid ?? null,
        });
      } catch {
        preCleanupSnapshot = null;
      }
    }
    if (!launcherMeta && topActive) {
      launcherMeta = topActive.proc.getDiagnosticsMeta?.({ knownSecrets }) ?? null;
    }
    if (!launcherStreams && topActive) {
      launcherStreams = topActive.proc.getStreams?.({ knownSecrets }) ?? null;
    }

    await stopAllActiveLaunchers();

    let diagResult = null;
    try {
      diagResult = await collectIsolatedRuntimeDiagnostics({
        tmpRoot,
        userDataHomes: trackedUserDataHomes,
        releaseDir,
        failurePhase: failedPhase,
        lifecycleStage: failedLifecycleStage,
        iteration: failedIteration,
        launcherMeta,
        launcherStreams,
        preCleanupSnapshot,
        error: err,
        diagnosticsDir,
        knownSecrets,
        phaseTimingsMs,
        mysqlVersion,
        checksCompleted: checks,
      });
    } catch (diagErr) {
      console.error(
        `[DB Studio][DIAGNOSTIC_SUMMARY] ${redactDiagnosticText(
          JSON.stringify({
            ok: false,
            failedPhase,
            failedLifecycleStage,
            failedIteration,
            diagnosticsError: diagErr?.message ?? String(diagErr),
          }),
          { knownSecrets },
        )}`,
      );
    }

    const redactedErrMessage = redactDiagnosticText(err?.message ?? String(err), { knownSecrets });
    const failureReport = {
      ok: false,
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      nodeVersion: process.version,
      mysqlVersion,
      releaseDir,
      startupIterations,
      failedPhase,
      failedLifecycleStage,
      failedIteration,
      error: redactedErrMessage,
      diagnosticsSummaryPath: diagResult?.summaryPath ?? null,
      verifiedAt: new Date().toISOString(),
      checks,
      phaseTimingsMs,
    };

    if (reportJson) {
      try {
        await fs.mkdir(path.dirname(reportJson), { recursive: true });
        await fs.writeFile(reportJson, `${JSON.stringify(failureReport, null, 2)}\n`, 'utf8');
      } catch {
        // Best-effort failure report write
      }
    }

    if (diagResult) {
      const compactSummary = {
        ok: false,
        failedPhase,
        failedLifecycleStage,
        failedIteration,
        diagnosticsSource: diagResult.summary.diagnosticsSource,
        diagnosticsSummaryPath: diagResult.summaryPath,
        savedFileCount: diagResult.savedFiles.length,
        totalSavedBytes: diagResult.summary.retentionLimits.totalSavedBytes,
        rejectedPathCount: diagResult.rejectedPaths.length,
        startupPhase: diagResult.summary.startupPhase,
        mysqlChild: diagResult.summary.mysqlChild,
        spawnError: diagResult.summary.spawnError,
        connectionReadiness: diagResult.summary.connectionReadiness,
        error: redactedErrMessage,
      };
      console.error(
        `[DB Studio][DIAGNOSTIC_SUMMARY] ${redactDiagnosticText(JSON.stringify(compactSummary), { knownSecrets })}`,
      );
    }

    if (err && typeof err === 'object' && typeof err.message === 'string') {
      err.message = redactedErrMessage;
    }
    throw err;
  } finally {
    await stopAllActiveLaunchers();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
}

if (isModuleEntrypoint()) {
  await main();
}
