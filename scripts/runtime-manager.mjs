import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { getProcessIdentity } from '../server/src/sandbox/instanceLock.ts';
import { SetupLock, cleanupSetupSession, inspectSetupLockState } from './setup-lock.mjs';
import {
  ensurePrivateDir,
  MYSQL_RELEASE_MAX_PORT,
  MYSQL_RELEASE_MIN_PORT,
  readExistingMysqlPortHint,
  readManagedComponentPointer,
  resolveManagedMysqlDir,
  resolveManagedNodeDir,
  resolveMysqlBasedirAndBin,
  resolveProfileLockPath,
  resolveRuntimeDir,
  resolveSetupReceiptPath,
  resolveSetupTempDir,
  resolveUserDataHome,
} from './user-data-paths.mjs';

export { SetupLock, cleanupSetupSession, inspectSetupLockState };

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const DEFAULT_MANIFEST_PATH = path.join(__dirname, 'runtime-manifest.json');

export const RUNTIME_STATES = Object.freeze({
  READY: 'ready',
  MISSING: 'missing',
  INCOMPATIBLE: 'incompatible',
  BINARY_NOT_FOUND: 'binary_not_found',
  PERMISSION_DENIED: 'permission_denied',
  CORRUPTED: 'corrupted',
  INSTALLING: 'installing',
});

export function resolveCurrentRuntimeTarget({
  platform = process.platform,
  arch = process.arch,
} = {}) {
  if (platform === 'darwin' && arch === 'arm64') return 'macos-arm64';
  if (platform === 'win32' && arch === 'x64') return 'windows-x64';
  if (platform === 'linux' && arch === 'x64') return 'linux-x64';
  return null;
}

const ALLOWED_OFFICIAL_DOWNLOAD_HOSTS = new Set([
  'nodejs.org',
  'downloads.mysql.com',
  'dev.mysql.com',
]);

const ALLOWED_OFFICIAL_REDIRECT_HOSTS = new Set([
  'nodejs.org',
  'downloads.mysql.com',
  'dev.mysql.com',
  'cdn.mysql.com',
]);

const MAX_DOWNLOAD_REDIRECTS = 5;
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

const OFFICIAL_MANUAL_INSTALL_URLS = Object.freeze({
  node: 'https://nodejs.org/en/download',
  mysql: 'https://dev.mysql.com/downloads/mysql/',
});

function sanitizeUrlForLog(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return String(rawUrl || '').split('?')[0].split('#')[0];
  }
}

export function validateRedirectTarget(
  targetUrlStr,
  { sourceProtocol, allowLoopback = false, allowedLoopbackOrigins = null } = {},
) {
  if (typeof targetUrlStr !== 'string' || /[\r\n\0]/.test(targetUrlStr)) {
    const redirErr = new Error('Chuyển hướng tới URL chứa ký tự điều khiển không hợp lệ.');
    redirErr.code = 'ERR_INSECURE_REDIRECT';
    throw redirErr;
  }
  let parsed;
  try {
    parsed = new URL(targetUrlStr);
  } catch {
    const redirErr = new Error(`Chuyển hướng tới URL không hợp lệ: "${sanitizeUrlForLog(targetUrlStr)}".`);
    redirErr.code = 'ERR_INSECURE_REDIRECT';
    throw redirErr;
  }
  const hostname = parsed.hostname.toLowerCase();
  if (parsed.username || parsed.password) {
    const redirErr = new Error(`Từ chối URL chứa thông tin xác thực nhúng "${sanitizeUrlForLog(targetUrlStr)}".`);
    redirErr.code = 'ERR_INSECURE_REDIRECT';
    redirErr.redirectHost = hostname;
    throw redirErr;
  }
  const isLoopback = hostname === '127.0.0.1' || hostname === 'localhost';
  if (parsed.protocol === 'https:') {
    if (allowLoopback && isLoopback) {
      if (allowedLoopbackOrigins && !allowedLoopbackOrigins.has(parsed.origin)) {
        const redirErr = new Error(
          `Từ chối chuyển hướng loopback khác origin tới "${sanitizeUrlForLog(targetUrlStr)}".`,
        );
        redirErr.code = 'ERR_INSECURE_REDIRECT';
        redirErr.redirectHost = hostname;
        throw redirErr;
      }
      return parsed;
    }
    if (!ALLOWED_OFFICIAL_REDIRECT_HOSTS.has(hostname)) {
      const redirErr = new Error(
        `Từ chối chuyển hướng tới host ngoài danh sách chính thức "${hostname}" (${sanitizeUrlForLog(targetUrlStr)}).`,
      );
      redirErr.code = 'ERR_INSECURE_REDIRECT';
      redirErr.redirectHost = hostname;
      throw redirErr;
    }
    return parsed;
  }
  if (allowLoopback && sourceProtocol === 'http:' && parsed.protocol === 'http:' && isLoopback) {
    if (allowedLoopbackOrigins && !allowedLoopbackOrigins.has(parsed.origin)) {
      const redirErr = new Error(
        `Từ chối chuyển hướng loopback khác origin tới "${sanitizeUrlForLog(targetUrlStr)}".`,
      );
      redirErr.code = 'ERR_INSECURE_REDIRECT';
      redirErr.redirectHost = hostname;
      throw redirErr;
    }
    return parsed;
  }
  const redirErr = new Error(`Từ chối chuyển hướng không an toàn tới "${sanitizeUrlForLog(targetUrlStr)}".`);
  redirErr.code = 'ERR_INSECURE_REDIRECT';
  redirErr.redirectHost = hostname;
  throw redirErr;
}

function validateInitialDownloadUrl(rawUrl, allowLoopback = false) {
  if (typeof rawUrl !== 'string' || /[\r\n\0]/.test(rawUrl)) {
    const initErr = new Error('URL tải runtime không hợp lệ hoặc chứa ký tự điều khiển.');
    initErr.code = 'ERR_INSECURE_REDIRECT';
    throw initErr;
  }
  let initialParsed;
  try {
    initialParsed = new URL(rawUrl);
  } catch {
    const initErr = new Error(`URL tải runtime không hợp lệ: "${sanitizeUrlForLog(rawUrl)}".`);
    initErr.code = 'ERR_INSECURE_REDIRECT';
    throw initErr;
  }
  const initialHost = initialParsed.hostname.toLowerCase();
  const isInitialLoopback = initialHost === '127.0.0.1' || initialHost === 'localhost';
  const allowedLoopbackOrigins = allowLoopback && isInitialLoopback ? new Set([initialParsed.origin]) : new Set();
  const validated = validateRedirectTarget(initialParsed.href, {
    sourceProtocol: initialParsed.protocol,
    allowLoopback,
    allowedLoopbackOrigins,
  });
  return { parsed: validated, allowedLoopbackOrigins };
}

function parseLastHttpResponseHeaders(rawHeaders) {
  if (!rawHeaders) {
    return { status: null, locations: [], contentRange: '' };
  }
  const blocks = String(rawHeaders)
    .split(/\r?\n\r?\n/)
    .map((block) => block.trim())
    .filter((block) => /^HTTP\/\d+(?:\.\d+)?\s+\d{3}\b/i.test(block));
  const lastBlock = blocks[blocks.length - 1] || '';
  if (!lastBlock) {
    return { status: null, locations: [], contentRange: '' };
  }
  const lines = lastBlock.split(/\r?\n/);
  const statusMatch = lines[0]?.match(/^HTTP\/\d+(?:\.\d+)?\s+(\d{3})\b/i);
  const status = statusMatch ? Number(statusMatch[1]) : null;
  const locations = [];
  let contentRange = '';
  for (let i = 1; i < lines.length; i += 1) {
    const locMatch = lines[i].match(/^location:\s*(.*)$/i);
    if (locMatch) {
      locations.push(locMatch[1].trim());
      continue;
    }
    const rangeMatch = lines[i].match(/^content-range:\s*(.+)$/i);
    if (rangeMatch?.[1]) {
      contentRange = rangeMatch[1].trim();
    }
  }
  return { status, locations, contentRange };
}

async function appendFileStreaming(srcPath, destPath) {
  await pipeline(
    fs.createReadStream(srcPath),
    fs.createWriteStream(destPath, { flags: 'a', mode: 0o600 }),
  );
}

function classifyDownloadFailure(code, httpStatus = null) {
  if (code === 'ERR_SETUP_CANCELLED') return 'cancelled';
  if (code === 'ERR_INSECURE_REDIRECT') return 'insecure_redirect';
  if (code === 'ERR_TOO_MANY_REDIRECTS') return 'too_many_redirects';
  if (code === 'ERR_TLS_VERIFY_FAILED') return 'tls_error';
  if (code === 'ERR_DOWNLOADER_UNAVAILABLE') return 'downloader_unavailable';
  if (code === 'ERR_DOWNLOAD_TIMEOUT') return 'timeout';
  if (code === 'ERR_INCOMPLETE_DOWNLOAD') return 'incomplete_download';
  if (code === 'ERR_SIZE_MISMATCH') return 'size_mismatch';
  if (code === 'ERR_CHECKSUM_MISMATCH') return 'checksum_mismatch';
  if (code === 'ERR_DOWNLOAD_HTTP') {
    if (httpStatus === 401 || httpStatus === 403) return 'http_access_denied';
    if (httpStatus === 404) return 'http_not_found';
    if (typeof httpStatus === 'number' && httpStatus >= 500) return 'http_server_error';
    return 'http_error';
  }
  return 'network_error';
}

export function resolveCurlBinary({ platform = process.platform, env = process.env, explicitBin } = {}) {
  if (explicitBin === null || explicitBin === '') return null;
  const candidates = typeof explicitBin === 'string'
    ? [explicitBin]
    : platform === 'win32'
      ? [path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'curl.exe'), 'curl.exe']
      : ['/usr/bin/curl', 'curl'];
  for (const bin of candidates) {
    if (!bin) continue;
    try {
      const probe = spawnSync(bin, ['--disable', '--version'], {
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (!probe.error && probe.status === 0) {
        return bin;
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

export function resolveSystemTarBinary({ platform = process.platform, env = process.env, explicitBin, fsImpl = fs } = {}) {
  if (typeof explicitBin === 'string' && explicitBin.trim()) return explicitBin.trim();
  if (platform === 'win32') {
    const sysTar = path.win32.join(env?.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    if (fsImpl.existsSync(sysTar)) return sysTar;
    return 'tar.exe';
  }
  return 'tar';
}

async function renameStagingDirWithRetry(srcDir, destDir, { platform = process.platform, maxAttempts = 6, baseDelayMs = 40 } = {}) {
  const attempts = platform === 'win32' ? Math.max(1, maxAttempts) : 1;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      fs.renameSync(srcDir, destDir);
      return;
    } catch (err) {
      const retryable = platform === 'win32' && (err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES');
      if (!retryable || attempt >= attempts) throw err;
      await new Promise((resolve) => setTimeout(resolve, baseDelayMs * Math.min(attempt, 3)));
    }
  }
}

function terminateChildProcess(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    let settled = false;
    let killTimer = null;
    let hardTimer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (killTimer) clearTimeout(killTimer);
      if (hardTimer) clearTimeout(hardTimer);
      resolve();
    };
    child.once('close', finish);
    try {
      child.kill(process.platform === 'win32' ? undefined : 'SIGTERM');
    } catch {
      finish();
      return;
    }
    killTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    }, 250);
    killTimer.unref?.();
    hardTimer = setTimeout(finish, 1500);
    hardTimer.unref?.();
  });
}

function validateManifestUrl(urlStr, label, allowLoopbackOverride) {
  let parsedUrl;
  try {
    parsedUrl = new URL(urlStr);
  } catch {
    throw new Error(`Invalid runtime download URL for "${label}": ${urlStr}`);
  }
  if (parsedUrl.protocol === 'https:') {
    if (!allowLoopbackOverride && !ALLOWED_OFFICIAL_DOWNLOAD_HOSTS.has(parsedUrl.hostname.toLowerCase())) {
      throw new Error(
        `Untrusted runtime download host rejected for "${label}": ${parsedUrl.hostname} (expected official nodejs.org / mysql.com).`,
      );
    }
    return;
  }
  if (
    allowLoopbackOverride &&
    parsedUrl.protocol === 'http:' &&
    (parsedUrl.hostname === '127.0.0.1' || parsedUrl.hostname === 'localhost')
  ) {
    return;
  }
  throw new Error(`Unsafe non-HTTPS runtime URL rejected for "${label}": ${urlStr}`);
}

export function loadRuntimeManifest(manifestPath = process.env.DBSTUDIO_MANIFEST_OVERRIDE || DEFAULT_MANIFEST_PATH) {
  const resolved = path.resolve(manifestPath);
  const raw = fs.readFileSync(resolved, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || parsed.schemaVersion !== 1 || !parsed.targets) {
    throw new Error(`Invalid runtime manifest at ${resolved}`);
  }
  const allowLoopbackOverride = Boolean(process.env.DBSTUDIO_MANIFEST_OVERRIDE);
  for (const [targetKey, targetSpec] of Object.entries(parsed.targets)) {
    for (const compKey of ['node', 'mysql']) {
      const entry = targetSpec?.[compKey];
      if (!entry || typeof entry.url !== 'string' || typeof entry.sha256 !== 'string') {
        throw new Error(`Runtime manifest target "${targetKey}.${compKey}" is malformed.`);
      }
      if (!/^[a-f0-9]{64}$/i.test(entry.sha256)) {
        throw new Error(`Runtime manifest "${targetKey}.${compKey}" must contain a valid 64-hex SHA-256.`);
      }
      validateManifestUrl(entry.url, `${targetKey}.${compKey}.url`, allowLoopbackOverride);
      if (typeof entry.fallbackUrl === 'string' && entry.fallbackUrl.trim()) {
        validateManifestUrl(entry.fallbackUrl, `${targetKey}.${compKey}.fallbackUrl`, allowLoopbackOverride);
      }
    }
  }
  return parsed;
}

export function parseSemverTuple(rawVersion) {
  if (typeof rawVersion !== 'string') return null;
  const m = rawVersion.match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: m[3] !== undefined ? Number(m[3]) : 0,
    version: `${Number(m[1])}.${Number(m[2])}.${m[3] !== undefined ? Number(m[3]) : 0}`,
  };
}

export function compareSemver(a, b) {
  const ta = parseSemverTuple(a);
  const tb = parseSemverTuple(b);
  if (!ta || !tb) return null;
  if (ta.major !== tb.major) return ta.major - tb.major;
  if (ta.minor !== tb.minor) return ta.minor - tb.minor;
  return ta.patch - tb.patch;
}

export function isNodeVersionCompatible(versionStr, compat = { minMajor: 24, maxMajorExclusive: 25 }) {
  const tuple = parseSemverTuple(versionStr);
  if (!tuple) return false;
  const minMajor = compat?.minMajor ?? 24;
  const maxExcl = compat?.maxMajorExclusive ?? 25;
  return tuple.major >= minMajor && tuple.major < maxExcl;
}

export function parseMysqlVersionOutput(output) {
  if (typeof output !== 'string' || !output.trim()) return null;
  const verMatch = output.match(/\bVer\s+(\d+\.\d+\.\d+)\b/i) ?? output.match(/\b(\d+\.\d+\.\d+)\b/);
  if (!verMatch) return null;
  const version = verMatch[1];
  const tuple = parseSemverTuple(version);
  if (!tuple) return null;
  const archHint = /\b(arm64|aarch64|x86_64|win64|x64)\b/i.exec(output)?.[1]?.toLowerCase() ?? null;
  const isMariaDb = /mariadb/i.test(output);
  return {
    version,
    tuple,
    archHint,
    isMariaDb,
    raw: output.trim(),
  };
}

export function isMysqlVersionCompatible(versionOutput, targetKey, compat = { major: 8, minor: 4 }) {
  const parsed = typeof versionOutput === 'string' ? parseMysqlVersionOutput(versionOutput) : versionOutput;
  if (!parsed || parsed.isMariaDb) return false;
  const reqMajor = compat?.major ?? 8;
  const reqMinor = compat?.minor ?? 4;
  if (parsed.tuple.major !== reqMajor || parsed.tuple.minor !== reqMinor) {
    return false;
  }
  if (targetKey === 'macos-arm64' && parsed.archHint && !/^(arm64|aarch64)$/.test(parsed.archHint)) {
    return false;
  }
  if (targetKey === 'linux-x64' && parsed.archHint && !/^(x86_64|x64)$/.test(parsed.archHint)) {
    return false;
  }
  return true;
}

export function checkMysqlDataDirCompatibility(mysqlDir, candidateMysqlVersion) {
  const instanceFile = path.join(mysqlDir, 'instance.json');
  if (!fs.existsSync(instanceFile)) {
    return { compatible: true, initialized: false, recordedVersion: null };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(instanceFile, 'utf8'));
    const recorded = typeof parsed?.mysqlVersion === 'string' ? parsed.mysqlVersion : null;
    if (!recorded || !candidateMysqlVersion) {
      return { compatible: true, initialized: true, recordedVersion: recorded };
    }
    const cmp = compareSemver(candidateMysqlVersion, recorded);
    if (cmp !== null && cmp < 0) {
      return {
        compatible: false,
        initialized: true,
        recordedVersion: recorded,
        reason: 'DOWNGRADE_UNSUPPORTED',
        message:
          `Không thể hạ cấp MySQL data directory "${mysqlDir}" từ ${recorded} xuống ${candidateMysqlVersion}. ` +
          `Dữ liệu sandbox cũ được giữ nguyên; hãy dùng MySQL >= ${recorded} hoặc giữ nguyên runtime hiện tại.`,
      };
    }
    return { compatible: true, initialized: true, recordedVersion: recorded };
  } catch (err) {
    return {
      compatible: false,
      initialized: true,
      recordedVersion: null,
      reason: 'INSTANCE_METADATA_CORRUPT',
      message: `Không đọc được instance.json tại "${mysqlDir}": ${err?.message ?? err}`,
    };
  }
}

export function isTcpPortOpen(port, host = '127.0.0.1', timeoutMs = 450) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let settled = false;
    const done = (open) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(open);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
    sock.connect(port, host);
  });
}

export function isPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '127.0.0.1');
  });
}

export function isSetupLockActive(userDataHome, options = {}) {
  return inspectSetupLockState(userDataHome, options);
}

export function checkProfileWritable(userDataHome) {
  try {
    const parent = path.dirname(userDataHome);
    if (fs.existsSync(userDataHome)) {
      const stat = fs.lstatSync(userDataHome);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        return { writable: false, reason: 'invalid_target', message: `Đường dẫn "${userDataHome}" là symlink hoặc không phải thư mục.` };
      }
      fs.accessSync(userDataHome, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK);
    } else if (fs.existsSync(parent)) {
      fs.accessSync(parent, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK);
    }
    return { writable: true, reason: null, message: null };
  } catch (err) {
    return {
      writable: false,
      reason: err?.code === 'EACCES' || err?.code === 'EPERM' || err?.code === 'EROFS' ? 'permission_denied' : 'error',
      message: `Không có quyền ghi vào thư mục dữ liệu "${userDataHome}" (${err?.code ?? err?.message}).`,
    };
  }
}

export function getFreeDiskSpaceMb(targetPath) {
  let probe = targetPath;
  while (probe && !fs.existsSync(probe)) {
    const next = path.dirname(probe);
    if (next === probe) break;
    probe = next;
  }
  try {
    if (typeof fs.statfsSync === 'function') {
      const stats = fs.statfsSync(probe || os.tmpdir());
      const freeBytes = Number(stats.bavail) * Number(stats.bsize);
      if (Number.isFinite(freeBytes)) {
        return Math.floor(freeBytes / (1024 * 1024));
      }
    }
  } catch {
    // Fallback below
  }
  return null;
}

function probeExecutablePermission(filePath, platform = process.platform) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return { exists: true, isFile: false, executable: false, code: 'NOT_FILE' };
    if (platform !== 'win32') {
      fs.accessSync(filePath, fs.constants.X_OK);
    } else {
      fs.accessSync(filePath, fs.constants.R_OK);
    }
    return { exists: true, isFile: true, executable: true, code: null };
  } catch (err) {
    return {
      exists: err?.code !== 'ENOENT',
      isFile: err?.code !== 'ENOENT',
      executable: false,
      code: err?.code ?? 'ERR',
    };
  }
}

export function checkLinuxSharedLibraries(binaryPath, deps = {}) {
  const platform = deps.platform ?? process.platform;
  const spawnSyncImpl = deps.spawnSyncImpl ?? spawnSync;
  if (platform !== 'linux') return { checked: false, missing: [] };
  const res = spawnSyncImpl('ldd', [binaryPath], { encoding: 'utf8', timeout: 5000 });
  if (res.status !== 0 && !res.stdout) return { checked: false, missing: [] };
  const missing = [];
  for (const line of String(res.stdout).split(/\r?\n/)) {
    if (/not found/i.test(line)) {
      const lib = line.split('=>')[0]?.trim();
      if (lib) missing.push(lib);
    }
  }
  return { checked: true, missing };
}

export function parseElfSharedLibraryHeader(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(24);
    const bytesRead = fs.readSync(fd, buf, 0, 24, 0);
    if (bytesRead < 20) {
      return { valid: false, reason: `Tệp quá nhỏ để là ELF (${bytesRead} bytes).` };
    }
    if (buf[0] !== 0x7f || buf[1] !== 0x45 || buf[2] !== 0x4c || buf[3] !== 0x46) {
      return { valid: false, reason: 'Không đúng magic bytes ELF (\\x7fELF).' };
    }
    const elfClass = buf[4];
    const endian = buf[5];
    if (elfClass !== 2 || endian !== 1) {
      return { valid: false, elfClass, endian, reason: `Không phải ELF64 little-endian (class=${elfClass}, endian=${endian}).` };
    }
    const type = buf.readUInt16LE(16);
    const machine = buf.readUInt16LE(18);
    if (type !== 3) {
      return { valid: false, elfClass, endian, type, machine, reason: `Không phải ELF shared object ET_DYN (type=${type}).` };
    }
    return { valid: true, elfClass, endian, type, machine };
  } catch (err) {
    return { valid: false, reason: err instanceof Error ? err.message : String(err) };
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

export function verifySystemLibaioPackageOwner(candidatePath, realPath, deps = {}) {
  const spawnSyncImpl = deps.spawnSyncImpl ?? spawnSync;
  const variants = Array.from(new Set([
    realPath,
    candidatePath,
    realPath.replace(/^\/usr(?=\/lib)/, ''),
    candidatePath.replace(/^\/usr(?=\/lib)/, ''),
    realPath.startsWith('/lib/') ? `/usr${realPath}` : null,
    candidatePath.startsWith('/lib/') ? `/usr${candidatePath}` : null,
  ].filter(Boolean)));

  let dpkgAvailable = true;
  for (const queryPath of variants) {
    const res = spawnSyncImpl('dpkg-query', ['-S', queryPath], { encoding: 'utf8', timeout: 5000 });
    if (res.error?.code === 'ENOENT') {
      dpkgAvailable = false;
      break;
    }
    if (res.status === 0 && typeof res.stdout === 'string') {
      const ownerLine = res.stdout.trim().split(/\r?\n/).find((line) => /^(?:libaio1t64|libaio1)(?::[a-z0-9-]+)?:\s+/i.test(line));
      if (ownerLine) {
        return { verified: true, manager: 'dpkg', owner: ownerLine.trim() };
      }
      return {
        verified: false,
        manager: 'dpkg',
        reason: `Gói sở hữu "${queryPath}" không phải libaio1t64/libaio1 (${res.stdout.trim() || 'empty'}).`,
      };
    }
  }
  if (dpkgAvailable) {
    return { verified: false, manager: 'dpkg', reason: `Không xác minh được gói libaio1t64 sở hữu "${realPath}" qua dpkg-query -S.` };
  }

  const rpmRes = spawnSyncImpl('rpm', ['-qf', realPath], { encoding: 'utf8', timeout: 5000 });
  if (rpmRes.error?.code !== 'ENOENT') {
    const out = String(rpmRes.stdout || '').trim();
    if (rpmRes.status === 0 && /^libaio-/i.test(out)) {
      return { verified: true, manager: 'rpm', owner: out };
    }
    return { verified: false, manager: 'rpm', reason: `rpm -qf không xác nhận gói libaio cho "${realPath}": ${rpmRes.stderr || out}` };
  }

  const ldRes = spawnSyncImpl('ldconfig', ['-p'], { encoding: 'utf8', timeout: 5000 });
  if (ldRes.status === 0 && typeof ldRes.stdout === 'string') {
    for (const line of ldRes.stdout.split(/\r?\n/)) {
      if (line.includes('libaio.so.1t64') && line.includes('x86-64') && (line.includes(candidatePath) || line.includes(realPath))) {
        return { verified: true, manager: 'ldconfig', owner: line.trim() };
      }
    }
  }
  return { verified: false, manager: 'none', reason: `Không tìm thấy công cụ xác minh gói hệ thống cho "${realPath}".` };
}

export function findVerifiedSystemLibaio1t64({
  arch = process.arch,
  trustedRoots = ['/usr/lib/x86_64-linux-gnu', '/lib/x86_64-linux-gnu', '/usr/lib64'],
  candidatePaths = [
    '/usr/lib/x86_64-linux-gnu/libaio.so.1t64',
    '/lib/x86_64-linux-gnu/libaio.so.1t64',
    '/usr/lib64/libaio.so.1t64',
  ],
  spawnSyncImpl = spawnSync,
} = {}) {
  if (arch !== 'x64') {
    return {
      found: false,
      checked: [],
      reason: `Kiến trúc "${arch}" không được hỗ trợ cho cầu nối libaio.so.1t64 -> libaio.so.1 (chỉ hỗ trợ x64 LP64).`,
    };
  }

  const normalizedRoots = [];
  for (const rootDir of trustedRoots) {
    try {
      if (fs.existsSync(rootDir)) {
        normalizedRoots.push(fs.realpathSync(rootDir));
      } else {
        normalizedRoots.push(path.resolve(rootDir));
      }
    } catch {
      normalizedRoots.push(path.resolve(rootDir));
    }
  }

  const reasons = [];
  for (const cand of candidatePaths) {
    if (!fs.existsSync(cand)) continue;
    let realPath;
    try {
      realPath = fs.realpathSync(cand);
    } catch (err) {
      reasons.push(`${cand}: không thể giải mã realpath (${err.message})`);
      continue;
    }
    const inTrustedRoot = normalizedRoots.some(
      (rootDir) => realPath.startsWith(`${rootDir}${path.sep}`),
    );
    if (!inTrustedRoot) {
      reasons.push(`${cand}: đường dẫn thực "${realPath}" nằm ngoài thư mục hệ thống tin cậy.`);
      continue;
    }
    let st;
    try {
      st = fs.statSync(realPath);
    } catch (err) {
      reasons.push(`${realPath}: stat thất bại (${err.message})`);
      continue;
    }
    if (!st.isFile() || (st.mode & 0o002) !== 0) {
      reasons.push(`${realPath}: không phải tệp thường hoặc có quyền ghi công cộng (mode=${(st.mode & 0o777).toString(8)}).`);
      continue;
    }
    const elf = parseElfSharedLibraryHeader(realPath);
    if (!elf.valid || elf.machine !== 62) {
      reasons.push(`${realPath}: ELF header không hợp lệ (${elf.reason || `machine=${elf.machine}`}).`);
      continue;
    }
    const pkg = verifySystemLibaioPackageOwner(cand, realPath, { spawnSyncImpl });
    if (!pkg.verified) {
      reasons.push(`${realPath}: ${pkg.reason}`);
      continue;
    }
    return {
      found: true,
      candidatePath: cand,
      realPath,
      packageOwner: pkg.owner,
      packageManager: pkg.manager,
      elfMachine: elf.machine,
    };
  }

  return {
    found: false,
    checked: candidatePaths,
    reason: reasons.length > 0
      ? reasons.join(' | ')
      : 'Không tìm thấy libaio.so.1t64 hợp lệ trong thư mục hệ thống.',
  };
}

function inspectElfRunpath(binaryPath, spawnSyncImpl = spawnSync) {
  const res = spawnSyncImpl('readelf', ['-d', binaryPath], { encoding: 'utf8', timeout: 5000 });
  if (res.status !== 0 || typeof res.stdout !== 'string') {
    return { checked: false, hasOriginLibPrivate: null, entries: [] };
  }
  const entries = [];
  for (const line of res.stdout.split(/\r?\n/)) {
    if (/RPATH|RUNPATH/i.test(line)) {
      entries.push(line.trim());
    }
  }
  return {
    checked: true,
    hasOriginLibPrivate: entries.some((entry) => /\$ORIGIN\/\.\.\/lib\/private/i.test(entry)),
    entries,
  };
}

function isPathInsideManagedMysqlDir(basedir, userDataHome, platform) {
  if (platform !== 'linux' || !userDataHome || !basedir) return false;
  try {
    const rawRoot = resolveManagedMysqlDir(userDataHome, { platform });
    const managedRoot = fs.existsSync(rawRoot) ? fs.realpathSync(rawRoot) : path.resolve(rawRoot);
    const resolvedBase = fs.existsSync(basedir) ? fs.realpathSync(basedir) : path.resolve(basedir);
    return resolvedBase.startsWith(`${managedRoot}${path.sep}`);
  } catch {
    return false;
  }
}

export function ensureLinuxMysqlLibaioCompat(mysqlDir, {
  platform = process.platform,
  arch = process.arch,
  spawnSyncImpl = spawnSync,
  findLibaio = findVerifiedSystemLibaio1t64,
  checkLibs = checkLinuxSharedLibraries,
  libaioOptions = {},
} = {}) {
  if (platform !== 'linux') {
    return { ok: true, status: 'not_linux', missing: [] };
  }
  const mysqldBin = path.join(mysqlDir, 'bin', 'mysqld');
  const mysqlClientBin = path.join(mysqlDir, 'bin', 'mysql');
  const before = checkLibs(mysqldBin, { platform, spawnSyncImpl });
  const beforeClient = fs.existsSync(mysqlClientBin)
    ? checkLibs(mysqlClientBin, { platform, spawnSyncImpl })
    : { checked: false, missing: [] };
  const needsCompat = before.missing.includes('libaio.so.1') || beforeClient.missing.includes('libaio.so.1');
  if (!needsCompat) {
    return {
      ok: true,
      status: 'not_needed',
      missing: Array.from(new Set([...before.missing, ...beforeClient.missing])),
    };
  }
  if (arch !== 'x64') {
    return {
      ok: false,
      status: 'unsupported_arch',
      code: 'ERR_MISSING_SYSTEM_LIBRARY',
      missing: before.missing,
      reason: `Không thể tạo cầu nối libaio.so.1 trên kiến trúc ${arch}.`,
    };
  }

  const sysLib = findLibaio({ arch, spawnSyncImpl, ...libaioOptions });
  if (!sysLib.found) {
    return {
      ok: false,
      status: 'missing_system_library',
      code: 'ERR_MISSING_SYSTEM_LIBRARY',
      missing: before.missing,
      reason: sysLib.reason,
    };
  }

  const libDir = path.join(mysqlDir, 'lib');
  const libPrivateDir = path.join(libDir, 'private');
  for (const dirPath of [libDir, libPrivateDir]) {
    let st;
    try {
      st = fs.lstatSync(dirPath);
    } catch {
      return {
        ok: false,
        status: 'missing_lib_private_dir',
        code: 'ERR_MISSING_SYSTEM_LIBRARY',
        missing: before.missing,
        reason: `Thiếu thư mục "${dirPath}" để gắn cầu nối libaio.so.1 cục bộ.`,
      };
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      return {
        ok: false,
        status: 'unsafe_lib_private_dir',
        code: 'ERR_UNSAFE_COMPAT_SYMLINK',
        missing: before.missing,
        reason: `Thư mục "${dirPath}" là symlink hoặc không hợp lệ (từ chối ghi đè).`,
      };
    }
  }

  const compatLink = path.join(libPrivateDir, 'libaio.so.1');
  let status = 'created';
  let existingStat = null;
  try {
    existingStat = fs.lstatSync(compatLink);
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      return {
        ok: false,
        status: 'lstat_error',
        code: 'ERR_MISSING_SYSTEM_LIBRARY',
        missing: before.missing,
        reason: `Không kiểm tra được "${compatLink}": ${err.message}`,
      };
    }
  }

  if (existingStat) {
    if (!existingStat.isSymbolicLink()) {
      return {
        ok: false,
        status: 'existing_non_symlink',
        code: 'ERR_MISSING_SYSTEM_LIBRARY',
        missing: before.missing,
        reason: `Tệp "${compatLink}" đã tồn tại và không phải symlink (không ghi đè).`,
      };
    }
    let resolvedExisting = null;
    try {
      resolvedExisting = fs.realpathSync(compatLink);
    } catch {
      resolvedExisting = null;
    }
    if (resolvedExisting !== sysLib.realPath) {
      return {
        ok: false,
        status: 'unsafe_existing_symlink',
        code: 'ERR_UNSAFE_COMPAT_SYMLINK',
        missing: before.missing,
        reason: `Symlink "${compatLink}" đang trỏ tới "${resolvedExisting ?? 'broken'}" thay vì "${sysLib.realPath}".`,
      };
    }
    status = 'already_present';
  } else {
    fs.symlinkSync(sysLib.realPath, compatLink);
  }

  const runpath = inspectElfRunpath(mysqldBin, spawnSyncImpl);
  const after = checkLibs(mysqldBin, { platform, spawnSyncImpl });
  const afterClient = fs.existsSync(mysqlClientBin)
    ? checkLibs(mysqlClientBin, { platform, spawnSyncImpl })
    : { checked: false, missing: [] };
  const remainingMissing = Array.from(new Set([...after.missing, ...afterClient.missing]));
  if (remainingMissing.includes('libaio.so.1')) {
    return {
      ok: false,
      status: 'ldd_still_missing',
      code: 'ERR_MISSING_SYSTEM_LIBRARY',
      linkPath: compatLink,
      targetPath: sysLib.realPath,
      packageOwner: sysLib.packageOwner,
      runpath,
      missing: remainingMissing,
      reason: `Đã tạo "${compatLink}" -> "${sysLib.realPath}" nhưng ldd vẫn báo thiếu libaio.so.1.`,
    };
  }

  return {
    ok: true,
    status,
    linkPath: compatLink,
    targetPath: sysLib.realPath,
    packageOwner: sysLib.packageOwner,
    runpath,
    missing: remainingMissing,
  };
}

function resolveCandidateNodeBinaries({ env, userDataHome, platform, disableSystemDiscovery }) {
  const candidates = [];
  if (env?.DBSTUDIO_NODE_BIN && env.DBSTUDIO_NODE_BIN.trim()) {
    candidates.push({ source: 'override', binaryPath: path.resolve(env.DBSTUDIO_NODE_BIN.trim()) });
  }
  const managedPtr = readManagedComponentPointer(resolveManagedNodeDir(userDataHome, { platform }));
  if (managedPtr?.binaryPath) {
    candidates.push({
      source: 'managed',
      binaryPath: managedPtr.binaryPath,
      expectedVersion: typeof managedPtr.version === 'string' ? managedPtr.version : null,
    });
  }
  if (!disableSystemDiscovery) {
    const pathEntries = String(env?.PATH ?? env?.Path ?? '').split(path.delimiter).filter(Boolean);
    const binName = platform === 'win32' ? 'node.exe' : 'node';
    for (const dir of pathEntries) {
      candidates.push({ source: 'system', binaryPath: path.join(dir, binName) });
    }
    if (platform === 'darwin') {
      candidates.push({ source: 'system', binaryPath: '/opt/homebrew/bin/node' });
      candidates.push({ source: 'system', binaryPath: '/usr/local/bin/node' });
    } else if (platform === 'linux') {
      candidates.push({ source: 'system', binaryPath: '/usr/local/bin/node' });
      candidates.push({ source: 'system', binaryPath: '/usr/bin/node' });
    } else if (platform === 'win32') {
      const pf = env?.ProgramW6432 || env?.ProgramFiles || 'C:\\Program Files';
      candidates.push({ source: 'system', binaryPath: path.win32.join(pf, 'nodejs', 'node.exe') });
    }
  }
  const seen = new Set();
  return candidates.filter((item) => {
    const norm = path.normalize(item.binaryPath);
    if (seen.has(norm)) return false;
    seen.add(norm);
    return true;
  });
}

export function inspectNodeRuntime({
  env = process.env,
  userDataHome,
  target = resolveCurrentRuntimeTarget(),
  manifest,
} = {}) {
  const platform = process.platform;
  const activeSetup = isSetupLockActive(userDataHome);
  if (activeSetup?.component === 'node') {
    return {
      state: RUNTIME_STATES.INSTALLING,
      source: 'managed',
      version: null,
      binaryPath: null,
      reason: 'Node.js đang được thiết lập ở tiến trình khác.',
    };
  }
  const compat = manifest?.compatibility?.node ?? { minMajor: 24, maxMajorExclusive: 25 };
  const disableSystemDiscovery = env?.DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY === '1';
  const candidates = resolveCandidateNodeBinaries({ env, userDataHome, platform, disableSystemDiscovery });

  let firstProblem = null;
  for (const cand of candidates) {
    let candProblem = null;
    const perm = probeExecutablePermission(cand.binaryPath, platform);
    if (!perm.exists) {
      if (cand.source === 'managed' || cand.source === 'override') {
        candProblem = {
          state: RUNTIME_STATES.BINARY_NOT_FOUND,
          source: cand.source,
          version: cand.expectedVersion ?? null,
          binaryPath: cand.binaryPath,
          reason: `Không tìm thấy binary Node.js tại ${cand.binaryPath}.`,
        };
      }
      if (cand.source === 'override') return candProblem;
      firstProblem ??= candProblem;
      continue;
    }
    if (!perm.executable) {
      candProblem = {
        state: RUNTIME_STATES.PERMISSION_DENIED,
        source: cand.source,
        version: null,
        binaryPath: cand.binaryPath,
        reason: `Không có quyền thực thi Node.js tại ${cand.binaryPath}.`,
      };
      if (cand.source === 'override') return candProblem;
      firstProblem ??= candProblem;
      continue;
    }
    const check = spawnSync(
      cand.binaryPath,
      ['-e', 'process.stdout.write(JSON.stringify({v:process.versions.node,a:process.arch,p:process.platform}))'],
      { encoding: 'utf8', timeout: 5000, windowsHide: true },
    );
    if (check.status !== 0 || !check.stdout) {
      candProblem = {
        state: RUNTIME_STATES.CORRUPTED,
        source: cand.source,
        version: null,
        binaryPath: cand.binaryPath,
        reason: `Node.js tại ${cand.binaryPath} không khởi chạy được (${check.error?.code ?? check.status}).`,
      };
      if (cand.source === 'override') return candProblem;
      firstProblem ??= candProblem;
      continue;
    }
    let meta;
    try {
      meta = JSON.parse(check.stdout);
    } catch {
      candProblem = {
        state: RUNTIME_STATES.CORRUPTED,
        source: cand.source,
        version: null,
        binaryPath: cand.binaryPath,
        reason: `Node.js tại ${cand.binaryPath} trả về thông tin phiên bản không hợp lệ.`,
      };
      if (cand.source === 'override') return candProblem;
      firstProblem ??= candProblem;
      continue;
    }
    const expectedArch = target === 'macos-arm64' ? 'arm64' : 'x64';
    if (!isNodeVersionCompatible(meta.v, compat) || meta.a !== expectedArch) {
      candProblem = {
        state: RUNTIME_STATES.INCOMPATIBLE,
        source: cand.source,
        version: meta.v,
        binaryPath: cand.binaryPath,
        reason: `Tìm thấy Node.js v${meta.v} (${meta.a}) nhưng DB Studio cần Node.js 24.x (${expectedArch}).`,
      };
      if (cand.source === 'override') return candProblem;
      firstProblem ??= candProblem;
      continue;
    }
    return {
      state: RUNTIME_STATES.READY,
      source: cand.source,
      version: meta.v,
      binaryPath: cand.binaryPath,
      reason: `Node.js v${meta.v} (${cand.source}) sẵn sàng.`,
    };
  }

  return firstProblem ?? {
    state: RUNTIME_STATES.MISSING,
    source: 'none',
    version: null,
    binaryPath: null,
    reason: 'Chưa phát hiện Node.js 24 LTS tương thích trên máy.',
  };
}

function resolveCandidateMysqlInstallations({ env, userDataHome, platform, disableSystemDiscovery }) {
  const candidates = [];
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;
  const binRel = platform === 'win32' ? pathImpl.join('bin', 'mysqld.exe') : pathImpl.join('bin', 'mysqld');

  if (env?.MYSQL_BASEDIR && env.MYSQL_BASEDIR.trim()) {
    const base = path.resolve(env.MYSQL_BASEDIR.trim());
    const sbinCand = platform === 'linux' ? pathImpl.join(base, 'sbin', 'mysqld') : '';
    const binCand = pathImpl.join(base, binRel);
    candidates.push({
      source: 'override',
      basedir: base,
      binaryPath: fs.existsSync(binCand) ? binCand : (sbinCand && fs.existsSync(sbinCand) ? sbinCand : binCand),
    });
  }

  const managedPtr = readManagedComponentPointer(resolveManagedMysqlDir(userDataHome, { platform }));
  if (managedPtr?.basedir && managedPtr?.binaryPath) {
    candidates.push({
      source: 'managed',
      basedir: managedPtr.basedir,
      binaryPath: managedPtr.binaryPath,
      expectedVersion: typeof managedPtr.version === 'string' ? managedPtr.version : null,
    });
  }

  if (!disableSystemDiscovery) {
    if (platform === 'darwin') {
      candidates.push({ source: 'system', basedir: '/usr/local/mysql', binaryPath: '/usr/local/mysql/bin/mysqld' });
    } else if (platform === 'linux') {
      candidates.push({ source: 'system', basedir: '/usr/local/mysql', binaryPath: '/usr/local/mysql/bin/mysqld' });
      candidates.push({ source: 'system', basedir: '/usr', binaryPath: '/usr/sbin/mysqld' });
      candidates.push({ source: 'system', basedir: '/usr', binaryPath: '/usr/bin/mysqld' });
    } else if (platform === 'win32') {
      const pf = env?.ProgramW6432 || env?.ProgramFiles || 'C:\\Program Files';
      const base = path.win32.join(pf, 'MySQL', 'MySQL Server 8.4');
      candidates.push({ source: 'system', basedir: base, binaryPath: path.win32.join(base, 'bin', 'mysqld.exe') });
    }
  }

  const seen = new Set();
  return candidates.filter((item) => {
    const key = path.normalize(item.binaryPath);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function inspectMysqlRuntime({
  env = process.env,
  userDataHome,
  target = resolveCurrentRuntimeTarget(),
  manifest,
} = {}) {
  const platform = process.platform;
  const activeSetup = isSetupLockActive(userDataHome);
  if (activeSetup?.component === 'mysql') {
    return {
      state: RUNTIME_STATES.INSTALLING,
      source: 'managed',
      version: null,
      basedir: null,
      binaryPath: null,
      missingLibraries: [],
      reason: 'MySQL 8.4 đang được thiết lập ở tiến trình khác.',
    };
  }
  const compat = manifest?.compatibility?.mysql ?? { major: 8, minor: 4 };
  const disableSystemDiscovery =
    env?.DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY === '1' ||
    env?.DBSTUDIO_DISABLE_SYSTEM_MYSQL_DISCOVERY === '1';
  const candidates = resolveCandidateMysqlInstallations({ env, userDataHome, platform, disableSystemDiscovery });

  let firstProblem = null;
  for (const cand of candidates) {
    let candProblem = null;
    const perm = probeExecutablePermission(cand.binaryPath, platform);
    if (!perm.exists) {
      if (cand.source === 'managed' || cand.source === 'override') {
        candProblem = {
          state: RUNTIME_STATES.BINARY_NOT_FOUND,
          source: cand.source,
          version: cand.expectedVersion ?? null,
          basedir: cand.basedir,
          binaryPath: cand.binaryPath,
          missingLibraries: [],
          reason: `Không tìm thấy binary mysqld tại ${cand.binaryPath}.`,
        };
      }
      if (cand.source === 'override') return candProblem;
      firstProblem ??= candProblem;
      continue;
    }
    if (!perm.executable) {
      candProblem = {
        state: RUNTIME_STATES.PERMISSION_DENIED,
        source: cand.source,
        version: null,
        basedir: cand.basedir,
        binaryPath: cand.binaryPath,
        missingLibraries: [],
        reason: `Không có quyền thực thi mysqld tại ${cand.binaryPath}.`,
      };
      if (cand.source === 'override') return candProblem;
      firstProblem ??= candProblem;
      continue;
    }

    let libs = checkLinuxSharedLibraries(cand.binaryPath);
    if (
      libs.missing.includes('libaio.so.1') &&
      isPathInsideManagedMysqlDir(cand.basedir, userDataHome, platform)
    ) {
      const compat = ensureLinuxMysqlLibaioCompat(cand.basedir, { platform });
      libs = checkLinuxSharedLibraries(cand.binaryPath);
      if (compat.code === 'ERR_UNSAFE_COMPAT_SYMLINK') {
        candProblem = {
          state: RUNTIME_STATES.CORRUPTED,
          source: cand.source,
          version: null,
          basedir: cand.basedir,
          binaryPath: cand.binaryPath,
          missingLibraries: libs.missing,
          reason: compat.reason,
        };
        if (cand.source === 'override') return candProblem;
        firstProblem ??= candProblem;
        continue;
      }
    }
    if (libs.missing.length > 0) {
      candProblem = {
        state: RUNTIME_STATES.CORRUPTED,
        source: cand.source,
        version: null,
        basedir: cand.basedir,
        binaryPath: cand.binaryPath,
        missingLibraries: libs.missing,
        reason:
          `MySQL tại ${cand.binaryPath} thiếu thư viện hệ thống (${libs.missing.join(', ')}). ` +
          `Trên Ubuntu 24.04 LTS x64, cài gói hệ thống rồi chạy lại: sudo apt-get install -y libaio1t64 libnuma1`,
      };
      if (cand.source === 'override') return candProblem;
      firstProblem ??= candProblem;
      continue;
    }

    const verProc = spawnSync(cand.binaryPath, ['--no-defaults', '--version'], {
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
    });
    if (verProc.status !== 0 || !verProc.stdout) {
      candProblem = {
        state: RUNTIME_STATES.CORRUPTED,
        source: cand.source,
        version: null,
        basedir: cand.basedir,
        binaryPath: cand.binaryPath,
        missingLibraries: libs.missing,
        reason: `mysqld tại ${cand.binaryPath} không phản hồi --version (${verProc.error?.code ?? verProc.status}).`,
      };
      if (cand.source === 'override') return candProblem;
      firstProblem ??= candProblem;
      continue;
    }
    const parsedVer = parseMysqlVersionOutput(verProc.stdout);
    if (!parsedVer || !isMysqlVersionCompatible(parsedVer, target, compat)) {
      candProblem = {
        state: RUNTIME_STATES.INCOMPATIBLE,
        source: cand.source,
        version: parsedVer?.version ?? null,
        basedir: cand.basedir,
        binaryPath: cand.binaryPath,
        missingLibraries: libs.missing,
        reason:
          `Tìm thấy MySQL (${parsedVer?.raw ?? verProc.stdout.trim()}) không tương thích; ` +
          `DB Studio cần MySQL Server 8.4 (${target ?? `${platform}-${process.arch}`}).`,
      };
      if (cand.source === 'override') return candProblem;
      firstProblem ??= candProblem;
      continue;
    }
    return {
      state: RUNTIME_STATES.READY,
      source: cand.source,
      version: parsedVer.version,
      basedir: fs.existsSync(cand.basedir) ? fs.realpathSync(cand.basedir) : cand.basedir,
      binaryPath: cand.binaryPath,
      missingLibraries: libs.missing,
      reason: `MySQL ${parsedVer.version} (${cand.source}) sẵn sàng.`,
    };
  }

  return firstProblem ?? {
    state: RUNTIME_STATES.MISSING,
    source: 'none',
    version: null,
    basedir: null,
    binaryPath: null,
    missingLibraries: [],
    reason: 'Chưa phát hiện MySQL Server 8.4 tương thích trên máy.',
  };
}

export async function detectEnvironment({
  target = resolveCurrentRuntimeTarget(),
  env = process.env,
  userDataHome = resolveUserDataHome({ env }),
  manifest = loadRuntimeManifest(),
} = {}) {
  const profileAccess = checkProfileWritable(userDataHome);
  const freeDiskMb = getFreeDiskSpaceMb(userDataHome);
  const nodeInfo = inspectNodeRuntime({ env, userDataHome, target, manifest });
  const mysqlInfo = inspectMysqlRuntime({ env, userDataHome, target, manifest });

  const profileLockPath = resolveProfileLockPath(userDataHome);
  let profileLockActive = false;
  if (fs.existsSync(profileLockPath)) {
    try {
      const lockMeta = JSON.parse(fs.readFileSync(profileLockPath, 'utf8'));
      if (typeof lockMeta?.pid === 'number') {
        const id = getProcessIdentity(lockMeta.pid);
        profileLockActive = !id.definitelyDead && id.alive;
      }
    } catch {
      profileLockActive = false;
    }
  }

  const systemMysql3306Active = await isTcpPortOpen(3306, '127.0.0.1');
  const existingDbPort = readExistingMysqlPortHint(userDataHome);
  let dataDirCompat = { compatible: true, initialized: false, recordedVersion: null };
  if (existingDbPort !== null && mysqlInfo.version) {
    dataDirCompat = checkMysqlDataDirCompatibility(
      path.join(userDataHome, `mysql-p${existingDbPort}`),
      mysqlInfo.version,
    );
  }

  const webPortFree = await isPortFree(Number(env?.DBSTUDIO_WEB_PORT || 4273));
  const runnerPortFree = await isPortFree(Number(env?.DBSTUDIO_RUNNER_PORT || 3173));
  const receipt = readSetupReceipt(userDataHome);
  const setupVerified = isSetupVerified({ node: nodeInfo, mysql: mysqlInfo, dataDirCompat }, receipt, userDataHome);

  return {
    checkedAt: new Date().toISOString(),
    os: process.platform,
    arch: process.arch,
    target,
    supportedPlatform: Boolean(target && manifest.targets[target]),
    userDataHome,
    runtimeDir: resolveRuntimeDir(userDataHome),
    profileWritable: profileAccess.writable,
    profileError: profileAccess.message,
    freeDiskMb,
    node: nodeInfo,
    mysql: mysqlInfo,
    dataDirCompat,
    existingDbPort,
    profileLockActive,
    systemMysql3306Active,
    ports: {
      webPortFree,
      runnerPortFree,
      mysqlRange: [MYSQL_RELEASE_MIN_PORT, MYSQL_RELEASE_MAX_PORT],
    },
    setupVerified,
    receipt,
  };
}

export function readSetupReceipt(userDataHome) {
  const receiptPath = resolveSetupReceiptPath(userDataHome);
  try {
    if (!fs.existsSync(receiptPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    return parsed && typeof parsed === 'object' && parsed.verified === true ? parsed : null;
  } catch {
    return null;
  }
}

export function writeSetupReceipt(userDataHome, receipt) {
  const receiptPath = resolveSetupReceiptPath(userDataHome);
  ensurePrivateDir(path.dirname(receiptPath));
  const tmpPath = `${receiptPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify({ schemaVersion: 1, verified: true, ...receipt }, null, 2)}\n`, {
    mode: 0o600,
  });
  fs.renameSync(tmpPath, receiptPath);
  return receiptPath;
}

export function isSetupVerified(envReport, receipt, userDataHome) {
  if (!envReport || envReport.node?.state !== RUNTIME_STATES.READY || envReport.mysql?.state !== RUNTIME_STATES.READY) {
    return false;
  }
  if (envReport.dataDirCompat && envReport.dataDirCompat.compatible === false) {
    return false;
  }
  if (receipt?.verified === true && receipt?.mysqlBinaryPath === envReport.mysql.binaryPath) {
    return true;
  }
  const existingPort = readExistingMysqlPortHint(userDataHome);
  return existingPort !== null;
}

async function computeFileHashes(filePath) {
  const sha = crypto.createHash('sha256');
  const md5 = crypto.createHash('md5');
  let size = 0;
  const stream = fs.createReadStream(filePath);
  for await (const chunk of stream) {
    size += chunk.length;
    sha.update(chunk);
    md5.update(chunk);
  }
  return {
    sizeBytes: size,
    sha256: sha.digest('hex'),
    md5: md5.digest('hex'),
  };
}

function recordDownloadAttempt(attemptsOut, entry) {
  if (Array.isArray(attemptsOut)) {
    attemptsOut.push(entry);
  }
  return entry;
}

export async function downloadFileWithResume(
  url,
  destFile,
  expectedSize,
  {
    onProgress,
    signal,
    timeoutMs = 30_000,
    allowLoopback = Boolean(process.env.DBSTUDIO_MANIFEST_OVERRIDE),
    component = 'runtime',
    sourceRole = 'primary',
    attemptsOut = null,
  } = {},
) {
  let attempt = 0;
  let lastErr;
  const maxAttempts = 3;
  const safeUrl = sanitizeUrlForLog(url);
  let parsedSource;
  let allowedLoopbackOrigins;
  try {
    const validatedInit = validateInitialDownloadUrl(url, allowLoopback);
    parsedSource = validatedInit.parsed;
    allowedLoopbackOrigins = validatedInit.allowedLoopbackOrigins;
  } catch (initErr) {
    const entry = recordDownloadAttempt(attemptsOut, {
      component,
      sourceRole,
      url: safeUrl,
      downloader: 'node-fetch',
      attempt: 0,
      httpStatus: null,
      redirectHost: initErr?.redirectHost || null,
      partialBytes: fs.existsSync(destFile) ? fs.statSync(destFile).size : 0,
      code: 'ERR_INSECURE_REDIRECT',
      classification: 'insecure_redirect',
      message: initErr.message,
    });
    throw Object.assign(initErr, {
      code: 'ERR_INSECURE_REDIRECT',
      httpStatus: null,
      redirectHost: initErr?.redirectHost || null,
      partialBytes: entry.partialBytes,
      classification: 'insecure_redirect',
      downloader: 'node-fetch',
      attempt: 0,
      diagnostic: entry,
    });
  }

  while (attempt < maxAttempts) {
    attempt += 1;
    if (signal?.aborted) {
      throw Object.assign(new Error('Người dùng đã hủy quá trình tải runtime.'), { code: 'ERR_SETUP_CANCELLED' });
    }
    const existingBytes = fs.existsSync(destFile) ? fs.statSync(destFile).size : 0;
    if (expectedSize && existingBytes === expectedSize) {
      onProgress?.({ downloadedBytes: existingBytes, totalBytes: expectedSize });
      return { downloader: 'node-fetch', redirectHost: parsedSource.hostname.toLowerCase(), attempts: attempt };
    }
    if (expectedSize && existingBytes > expectedSize) {
      fs.rmSync(destFile, { force: true });
    }
    const resumeBytes = fs.existsSync(destFile) ? fs.statSync(destFile).size : 0;
    const headers = { Accept: '*/*' };
    if (resumeBytes > 0 && (!expectedSize || resumeBytes < expectedSize)) {
      headers.Range = `bytes=${resumeBytes}-`;
    }

    const reqController = new AbortController();
    const onParentAbort = () => reqController.abort(signal?.reason);
    if (signal) {
      signal.addEventListener('abort', onParentAbort, { once: true });
    }
    let timedOut = false;
    let reqTimer = setTimeout(() => {
      timedOut = true;
      reqController.abort(new Error(`Download timeout after ${timeoutMs}ms`));
    }, timeoutMs);

    let redirectHost = parsedSource.hostname.toLowerCase();
    let lastHttpStatus = null;

    try {
      let currentParsed = parsedSource;
      let currentUrl = parsedSource.href;
      let hops = 0;
      const visitedUrls = new Set([currentUrl]);
      let response;
      while (true) {
        const hopHeaders = { ...headers };
        response = await fetch(currentUrl, { headers: hopHeaders, signal: reqController.signal, redirect: 'manual' });
        lastHttpStatus = response.status;
        if (REDIRECT_STATUS_CODES.has(response.status)) {
          await response.body?.cancel?.().catch(() => {});
          const rawLocation = response.headers.get('location');
          if (!rawLocation) {
            const missingLocErr = new Error(`Máy chủ trả về redirect HTTP ${response.status} thiếu header Location.`);
            missingLocErr.code = 'ERR_DOWNLOAD_HTTP';
            missingLocErr.httpStatus = response.status;
            throw missingLocErr;
          }
          let nextUrlStr;
          try {
            if (/[\r\n\0]/.test(rawLocation)) {
              throw new Error('Header Location chứa ký tự điều khiển.');
            }
            nextUrlStr = new URL(rawLocation, currentUrl).href;
          } catch {
            const badLocErr = new Error(`Header Location không hợp lệ khi chuyển hướng từ ${safeUrl}.`);
            badLocErr.code = 'ERR_INSECURE_REDIRECT';
            badLocErr.httpStatus = response.status;
            throw badLocErr;
          }
          const validatedTarget = validateRedirectTarget(nextUrlStr, {
            sourceProtocol: currentParsed.protocol,
            allowLoopback,
            allowedLoopbackOrigins,
          });
          hops += 1;
          if (hops > MAX_DOWNLOAD_REDIRECTS) {
            const redirLim = new Error(`Quá số lần chuyển hướng tối đa (${MAX_DOWNLOAD_REDIRECTS}) khi tải ${safeUrl}.`);
            redirLim.code = 'ERR_TOO_MANY_REDIRECTS';
            redirLim.httpStatus = response.status;
            redirLim.redirectHost = validatedTarget.hostname.toLowerCase();
            throw redirLim;
          }
          if (visitedUrls.has(validatedTarget.href)) {
            const loopErr = new Error(
              `Phát hiện vòng lặp chuyển hướng tới "${sanitizeUrlForLog(validatedTarget.href)}" khi tải ${safeUrl}.`,
            );
            loopErr.code = 'ERR_TOO_MANY_REDIRECTS';
            loopErr.httpStatus = response.status;
            loopErr.redirectHost = validatedTarget.hostname.toLowerCase();
            throw loopErr;
          }
          visitedUrls.add(validatedTarget.href);
          redirectHost = validatedTarget.hostname.toLowerCase();
          currentParsed = validatedTarget;
          currentUrl = validatedTarget.href;
          continue;
        }
        break;
      }

      if (response.url) {
        const validatedFinal = validateRedirectTarget(response.url, {
          sourceProtocol: currentParsed.protocol,
          allowLoopback,
          allowedLoopbackOrigins,
        });
        if (validatedFinal.origin !== currentParsed.origin) {
          const driftErr = new Error(
            `Nguồn phản hồi thực tế "${validatedFinal.origin}" không khớp hop đã xác thực "${currentParsed.origin}".`,
          );
          driftErr.code = 'ERR_INSECURE_REDIRECT';
          driftErr.redirectHost = validatedFinal.hostname.toLowerCase();
          throw driftErr;
        }
        redirectHost = validatedFinal.hostname.toLowerCase();
      }
      lastHttpStatus = response.status;

      if (!response.ok && response.status !== 206) {
        if (response.status === 416) {
          fs.rmSync(destFile, { force: true });
        }
        const httpErr = new Error(`Máy chủ tải về trả về HTTP ${response.status} khi tải ${safeUrl}.`);
        httpErr.code = 'ERR_DOWNLOAD_HTTP';
        httpErr.httpStatus = response.status;
        httpErr.redirectHost = redirectHost;
        throw httpErr;
      }

      let appending = false;
      if (response.status === 206 && resumeBytes > 0) {
        const contentRange = response.headers.get('content-range') || '';
        const rangeMatch = contentRange.match(/^bytes\s+(\d+)-(\d+|\*)\/(\d+|\*)/i);
        if (rangeMatch && Number(rangeMatch[1]) === resumeBytes) {
          appending = true;
        } else {
          fs.rmSync(destFile, { force: true });
        }
      }
      const startOffset = appending ? resumeBytes : 0;
      const contentLenHeader = Number(response.headers.get('content-length') || 0);
      const totalBytes = expectedSize || (appending ? startOffset + contentLenHeader : contentLenHeader) || null;
      let downloadedBytes = startOffset;
      if (!response.body) {
        throw new Error('Phản hồi tải tệp không có nội dung.');
      }
      const writer = fs.createWriteStream(destFile, { flags: appending ? 'a' : 'w', mode: 0o600 });
      let oversized = false;
      await pipeline(
        async function* () {
          for await (const chunk of response.body) {
            clearTimeout(reqTimer);
            reqTimer = setTimeout(() => {
              timedOut = true;
              reqController.abort(new Error(`Stream idle timeout after ${timeoutMs}ms`));
            }, timeoutMs);
            downloadedBytes += chunk.length;
            if (expectedSize && downloadedBytes > expectedSize) {
              oversized = true;
              const sizeErr = new Error(
                `Dung lượng nhận được (${downloadedBytes} bytes) vượt kích thước manifest (${expectedSize} bytes) khi tải ${safeUrl}.`,
              );
              sizeErr.code = 'ERR_SIZE_MISMATCH';
              throw sizeErr;
            }
            onProgress?.({ downloadedBytes, totalBytes });
            yield chunk;
          }
        },
        writer,
      );
      if (oversized || (expectedSize && downloadedBytes > expectedSize)) {
        fs.rmSync(destFile, { force: true });
        const sizeErr = new Error(
          `Dung lượng tệp (${downloadedBytes} bytes) vượt kích thước manifest (${expectedSize} bytes) khi tải ${safeUrl}.`,
        );
        sizeErr.code = 'ERR_SIZE_MISMATCH';
        throw sizeErr;
      }
      if (expectedSize && downloadedBytes < expectedSize) {
        const truncErr = new Error(
          `Kết nối bị ngắt trước khi nhận đủ dung lượng (${downloadedBytes} / ${expectedSize} bytes).`,
        );
        truncErr.code = 'ERR_INCOMPLETE_DOWNLOAD';
        truncErr.partialBytes = downloadedBytes;
        throw truncErr;
      }
      recordDownloadAttempt(attemptsOut, {
        component,
        sourceRole,
        url: safeUrl,
        downloader: 'node-fetch',
        attempt,
        httpStatus: response.status,
        redirectHost,
        partialBytes: downloadedBytes,
        code: 'OK',
        classification: 'success',
        message: 'Tải thành công.',
      });
      return { downloader: 'node-fetch', redirectHost, attempts: attempt };
    } catch (err) {
      if (signal?.aborted) {
        const cancelErr = Object.assign(new Error('Người dùng đã hủy quá trình tải runtime.'), {
          code: 'ERR_SETUP_CANCELLED',
        });
        recordDownloadAttempt(attemptsOut, {
          component,
          sourceRole,
          url: safeUrl,
          downloader: 'node-fetch',
          attempt,
          httpStatus: lastHttpStatus,
          redirectHost,
          partialBytes: fs.existsSync(destFile) ? fs.statSync(destFile).size : 0,
          code: cancelErr.code,
          classification: 'cancelled',
          message: cancelErr.message,
        });
        throw cancelErr;
      }
      const causeCode = String(err?.cause?.code || err?.code || '');
      let normalizedErr = err;
      if (err?.code === 'ERR_SIZE_MISMATCH') {
        fs.rmSync(destFile, { force: true });
      } else if (err?.code === 'ERR_INSECURE_REDIRECT') {
        fs.rmSync(destFile, { force: true });
      } else if (
        /CERT_|UNABLE_TO_VERIFY|SELF_SIGNED|DEPTH_ZERO_SELF_SIGNED/i.test(causeCode) ||
        /certificate/i.test(String(err?.cause?.message || ''))
      ) {
        normalizedErr = Object.assign(new Error(`Xác minh TLS thất bại khi tải "${safeUrl}".`), {
          code: 'ERR_TLS_VERIFY_FAILED',
        });
      } else if (timedOut) {
        normalizedErr = Object.assign(new Error(`Quá thời gian chờ phản hồi khi tải "${safeUrl}".`), {
          code: 'ERR_DOWNLOAD_TIMEOUT',
        });
      }

      const partialBytes = fs.existsSync(destFile) ? fs.statSync(destFile).size : 0;
      const errCode = normalizedErr?.code || 'ERR_NETWORK_DOWNLOAD';
      const httpStatus = normalizedErr?.httpStatus ?? lastHttpStatus ?? null;
      const errHost = normalizedErr?.redirectHost || redirectHost;
      const classification = classifyDownloadFailure(errCode, httpStatus);
      const entry = recordDownloadAttempt(attemptsOut, {
        component,
        sourceRole,
        url: safeUrl,
        downloader: 'node-fetch',
        attempt,
        httpStatus,
        redirectHost: errHost,
        partialBytes,
        code: errCode,
        classification,
        message: normalizedErr?.message || String(normalizedErr || 'lỗi mạng'),
      });
      lastErr = Object.assign(normalizedErr instanceof Error ? normalizedErr : new Error(String(normalizedErr)), {
        code: errCode,
        httpStatus,
        redirectHost: errHost,
        partialBytes,
        classification,
        diagnostic: entry,
      });

      if (errCode === 'ERR_INSECURE_REDIRECT' || errCode === 'ERR_TOO_MANY_REDIRECTS' || errCode === 'ERR_SIZE_MISMATCH') {
        throw lastErr;
      }
      // Do not burn 3 retries on deterministic HTTP access/not-found errors so curl/fallback can take over cleanly
      if (errCode === 'ERR_DOWNLOAD_HTTP' && (httpStatus === 401 || httpStatus === 403 || httpStatus === 404) && attempt >= 2) {
        break;
      }
      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
      }
    } finally {
      clearTimeout(reqTimer);
      if (signal) {
        signal.removeEventListener('abort', onParentAbort);
      }
    }
  }

  throw Object.assign(
    new Error(`Không thể tải runtime từ "${safeUrl}" sau ${attempt} lần thử (${lastErr?.message ?? 'lỗi mạng'}).`),
    {
      code: lastErr?.code || 'ERR_NETWORK_DOWNLOAD',
      httpStatus: lastErr?.httpStatus ?? null,
      redirectHost: lastErr?.redirectHost ?? parsedSource.hostname.toLowerCase(),
      partialBytes: lastErr?.partialBytes ?? (fs.existsSync(destFile) ? fs.statSync(destFile).size : 0),
      classification: lastErr?.classification || 'network_error',
      downloader: 'node-fetch',
      attempt,
    },
  );
}

export async function downloadFileWithCurl(
  url,
  destFile,
  expectedSize,
  {
    curlBin = resolveCurlBinary(),
    onProgress,
    signal,
    timeoutMs = 30_000,
    allowLoopback = Boolean(process.env.DBSTUDIO_MANIFEST_OVERRIDE),
    component = 'runtime',
    sourceRole = 'primary',
    attemptsOut = null,
  } = {},
) {
  const safeUrl = sanitizeUrlForLog(url);
  let parsedSource;
  let allowedLoopbackOrigins;
  try {
    const validatedInit = validateInitialDownloadUrl(url, allowLoopback);
    parsedSource = validatedInit.parsed;
    allowedLoopbackOrigins = validatedInit.allowedLoopbackOrigins;
  } catch (initErr) {
    const entry = recordDownloadAttempt(attemptsOut, {
      component,
      sourceRole,
      url: safeUrl,
      downloader: 'curl',
      attempt: 0,
      httpStatus: null,
      redirectHost: initErr?.redirectHost || null,
      partialBytes: fs.existsSync(destFile) ? fs.statSync(destFile).size : 0,
      code: 'ERR_INSECURE_REDIRECT',
      classification: 'insecure_redirect',
      message: initErr.message,
    });
    throw Object.assign(initErr, {
      code: 'ERR_INSECURE_REDIRECT',
      httpStatus: null,
      redirectHost: initErr?.redirectHost || null,
      partialBytes: entry.partialBytes,
      classification: 'insecure_redirect',
      downloader: 'curl',
      attempt: 0,
      diagnostic: entry,
    });
  }

  if (!curlBin) {
    const partialBytes = fs.existsSync(destFile) ? fs.statSync(destFile).size : 0;
    const unavailErr = Object.assign(
      new Error(`Hệ thống không có sẵn curl/curl.exe để tải dự phòng "${safeUrl}".`),
      {
        code: 'ERR_DOWNLOADER_UNAVAILABLE',
        httpStatus: null,
        redirectHost: parsedSource.hostname.toLowerCase(),
        partialBytes,
        classification: 'downloader_unavailable',
        downloader: 'curl',
        attempt: 0,
      },
    );
    recordDownloadAttempt(attemptsOut, {
      component,
      sourceRole,
      url: safeUrl,
      downloader: 'curl',
      attempt: 0,
      httpStatus: null,
      redirectHost: parsedSource.hostname.toLowerCase(),
      partialBytes,
      code: unavailErr.code,
      classification: unavailErr.classification,
      message: unavailErr.message,
    });
    throw unavailErr;
  }

  let attempt = 0;
  let lastErr;
  const maxAttempts = 2;

  while (attempt < maxAttempts) {
    attempt += 1;
    if (signal?.aborted) {
      throw Object.assign(new Error('Người dùng đã hủy quá trình tải runtime.'), { code: 'ERR_SETUP_CANCELLED' });
    }

    const existingBytes = fs.existsSync(destFile) ? fs.statSync(destFile).size : 0;
    if (expectedSize && existingBytes === expectedSize) {
      onProgress?.({ downloadedBytes: existingBytes, totalBytes: expectedSize });
      return { downloader: 'curl', redirectHost: parsedSource.hostname.toLowerCase(), attempts: attempt };
    }
    if (expectedSize && existingBytes > expectedSize) {
      fs.rmSync(destFile, { force: true });
    }

    let currentParsed = parsedSource;
    let currentUrl = parsedSource.href;
    let redirectHost = parsedSource.hostname.toLowerCase();
    let hops = 0;
    const visitedUrls = new Set([currentUrl]);

    while (true) {
      if (signal?.aborted) {
        const cancelErr = Object.assign(new Error('Người dùng đã hủy quá trình tải runtime.'), {
          code: 'ERR_SETUP_CANCELLED',
        });
        recordDownloadAttempt(attemptsOut, {
          component,
          sourceRole,
          url: sanitizeUrlForLog(currentUrl),
          downloader: 'curl',
          attempt,
          httpStatus: null,
          redirectHost,
          partialBytes: fs.existsSync(destFile) ? fs.statSync(destFile).size : 0,
          code: cancelErr.code,
          classification: 'cancelled',
          message: cancelErr.message,
        });
        throw cancelErr;
      }

      const resumeBytes = fs.existsSync(destFile) ? fs.statSync(destFile).size : 0;
      const connectSec = Math.max(5, Math.min(20, Math.ceil(timeoutMs / 1000)));
      const maxSec = Math.max(60, Math.ceil(timeoutMs / 1000) * 10);
      const protoArgs = allowLoopback && currentParsed.protocol === 'http:'
        ? ['--proto', '=http,https', '--proto-redir', '=http,https']
        : ['--proto', '=https', '--proto-redir', '=https'];
      const rangeArgs = resumeBytes > 0 && (!expectedSize || resumeBytes < expectedSize)
        ? ['-H', `Range: bytes=${resumeBytes}-`]
        : [];
      const nonce = `${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
      const headerDumpPath = `${destFile}.headers.${nonce}`;
      const hopOutputPath = `${destFile}.hop.${nonce}`;
      const args = [
        '--disable',
        '-f',
        '-sS',
        '--connect-timeout',
        String(connectSec),
        '--max-time',
        String(maxSec),
        ...protoArgs,
        ...rangeArgs,
        '--dump-header',
        headerDumpPath,
        '--output',
        hopOutputPath,
        '--write-out',
        '%{http_code}\t%{url_effective}\t%{scheme}\t%{size_download}',
        '--',
        currentUrl,
      ];

      try {
        const runResult = await new Promise((resolve) => {
          const child = spawn(curlBin, args, {
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          let stdout = '';
          let stderr = '';
          let lastHopSize = 0;
          let timedOut = false;
          let cancelled = false;
          let oversizedDetected = false;
          let idleTimer = null;

          const resetIdleTimer = () => {
            if (idleTimer) clearTimeout(idleTimer);
            idleTimer = setTimeout(() => {
              timedOut = true;
              void terminateChildProcess(child);
            }, timeoutMs);
          };
          resetIdleTimer();

          const progressTimer = setInterval(() => {
            try {
              const curHopSize = fs.existsSync(hopOutputPath) ? fs.statSync(hopOutputPath).size : 0;
              if (curHopSize > lastHopSize) {
                lastHopSize = curHopSize;
                resetIdleTimer();
                const hdrRaw = fs.existsSync(headerDumpPath) ? fs.readFileSync(headerDumpPath, 'utf8') : '';
                const hdr = parseLastHttpResponseHeaders(hdrRaw);
                if (hdr.status !== null && REDIRECT_STATUS_CODES.has(hdr.status)) {
                  if (curHopSize > 262_144) {
                    void terminateChildProcess(child);
                  }
                } else {
                  const baseBytes = hdr.status === 206 ? resumeBytes : 0;
                  const totalDownloaded = baseBytes + curHopSize;
                  onProgress?.({ downloadedBytes: totalDownloaded, totalBytes: expectedSize || null });
                  if (expectedSize && totalDownloaded > expectedSize) {
                    oversizedDetected = true;
                    void terminateChildProcess(child);
                  }
                }
              }
            } catch {
              // ignore transient stat/header read error during exit
            }
          }, 200);
          progressTimer.unref?.();

          const onAbort = () => {
            cancelled = true;
            void terminateChildProcess(child);
          };
          if (signal) {
            if (signal.aborted) {
              onAbort();
            } else {
              signal.addEventListener('abort', onAbort, { once: true });
            }
          }

          child.stdout?.on('data', (chunk) => {
            stdout += chunk.toString('utf8');
          });
          child.stderr?.on('data', (chunk) => {
            stderr += chunk.toString('utf8');
          });
          child.once('error', (spawnErr) => {
            if (idleTimer) clearTimeout(idleTimer);
            clearInterval(progressTimer);
            if (signal) signal.removeEventListener('abort', onAbort);
            resolve({ exitCode: null, spawnErr, stdout, stderr, timedOut, cancelled, oversizedDetected });
          });
          child.once('close', (exitCode) => {
            if (idleTimer) clearTimeout(idleTimer);
            clearInterval(progressTimer);
            if (signal) signal.removeEventListener('abort', onAbort);
            resolve({ exitCode, spawnErr: null, stdout, stderr, timedOut, cancelled, oversizedDetected });
          });
        });

        if (runResult.cancelled || signal?.aborted) {
          const cancelErr = Object.assign(new Error('Người dùng đã hủy quá trình tải runtime.'), {
            code: 'ERR_SETUP_CANCELLED',
          });
          recordDownloadAttempt(attemptsOut, {
            component,
            sourceRole,
            url: sanitizeUrlForLog(currentUrl),
            downloader: 'curl',
            attempt,
            httpStatus: null,
            redirectHost,
            partialBytes: fs.existsSync(destFile) ? fs.statSync(destFile).size : 0,
            code: cancelErr.code,
            classification: 'cancelled',
            message: cancelErr.message,
          });
          throw cancelErr;
        }

        const dumpedHeaders = fs.existsSync(headerDumpPath) ? fs.readFileSync(headerDumpPath, 'utf8') : '';
        const parsedHeaders = parseLastHttpResponseHeaders(dumpedHeaders);

        const writeOutParts = runResult.stdout.trim().split('\t');
        const parsedStatus = writeOutParts[0] && /^\d{3}$/.test(writeOutParts[0]) ? Number(writeOutParts[0]) : null;
        const effectiveUrl = writeOutParts[1] || '';
        const httpStatus = parsedStatus && parsedStatus > 0 ? parsedStatus : parsedHeaders.status;

        if (runResult.spawnErr) {
          const spErr = Object.assign(
            new Error(`Không thể chạy curl tải "${safeUrl}": ${runResult.spawnErr.message}`),
            {
              code: 'ERR_DOWNLOADER_UNAVAILABLE',
              httpStatus: null,
              redirectHost,
              partialBytes: fs.existsSync(destFile) ? fs.statSync(destFile).size : 0,
              classification: 'downloader_unavailable',
              downloader: 'curl',
              attempt,
            },
          );
          recordDownloadAttempt(attemptsOut, {
            component,
            sourceRole,
            url: sanitizeUrlForLog(currentUrl),
            downloader: 'curl',
            attempt,
            httpStatus: null,
            redirectHost,
            partialBytes: spErr.partialBytes,
            code: spErr.code,
            classification: spErr.classification,
            message: spErr.message,
          });
          throw spErr;
        }

        // Handle 3xx redirects strictly hop-by-hop before issuing next request
        if (runResult.exitCode === 0 && httpStatus !== null && REDIRECT_STATUS_CODES.has(httpStatus)) {
          fs.rmSync(hopOutputPath, { force: true });
          if (parsedHeaders.locations.length === 0) {
            const missingLocErr = Object.assign(
              new Error(`curl nhận HTTP ${httpStatus} thiếu header Location khi tải ${safeUrl}.`),
              {
                code: 'ERR_DOWNLOAD_HTTP',
                httpStatus,
                redirectHost,
                partialBytes: fs.existsSync(destFile) ? fs.statSync(destFile).size : 0,
                classification: 'http_error',
                downloader: 'curl',
                attempt,
              },
            );
            lastErr = missingLocErr;
            recordDownloadAttempt(attemptsOut, {
              component,
              sourceRole,
              url: sanitizeUrlForLog(currentUrl),
              downloader: 'curl',
              attempt,
              httpStatus,
              redirectHost,
              partialBytes: missingLocErr.partialBytes,
              code: missingLocErr.code,
              classification: missingLocErr.classification,
              message: missingLocErr.message,
            });
            break;
          }
          const rawLoc = parsedHeaders.locations[0];
          if (parsedHeaders.locations.length > 1 || !rawLoc || /[\r\n\0]/.test(rawLoc)) {
            fs.rmSync(destFile, { force: true });
            const badHdrErr = Object.assign(
              new Error(`Header Location chuyển hướng không hợp lệ (${parsedHeaders.locations.length} giá trị) khi tải ${safeUrl}.`),
              {
                code: 'ERR_INSECURE_REDIRECT',
                httpStatus,
                redirectHost,
                partialBytes: 0,
                classification: 'insecure_redirect',
                downloader: 'curl',
                attempt,
              },
            );
            const entry = recordDownloadAttempt(attemptsOut, {
              component,
              sourceRole,
              url: sanitizeUrlForLog(currentUrl),
              downloader: 'curl',
              attempt,
              httpStatus,
              redirectHost,
              partialBytes: 0,
              code: 'ERR_INSECURE_REDIRECT',
              classification: 'insecure_redirect',
              message: badHdrErr.message,
            });
            throw Object.assign(badHdrErr, { diagnostic: entry });
          }

          let nextUrlStr;
          try {
            nextUrlStr = new URL(rawLoc, currentUrl).href;
          } catch {
            fs.rmSync(destFile, { force: true });
            const parseLocErr = Object.assign(
              new Error(`Không phân giải được URL chuyển hướng từ "${sanitizeUrlForLog(currentUrl)}".`),
              {
                code: 'ERR_INSECURE_REDIRECT',
                httpStatus,
                redirectHost,
                partialBytes: 0,
                classification: 'insecure_redirect',
                downloader: 'curl',
                attempt,
              },
            );
            const entry = recordDownloadAttempt(attemptsOut, {
              component,
              sourceRole,
              url: sanitizeUrlForLog(currentUrl),
              downloader: 'curl',
              attempt,
              httpStatus,
              redirectHost,
              partialBytes: 0,
              code: 'ERR_INSECURE_REDIRECT',
              classification: 'insecure_redirect',
              message: parseLocErr.message,
            });
            throw Object.assign(parseLocErr, { diagnostic: entry });
          }

          let validatedNext;
          try {
            validatedNext = validateRedirectTarget(nextUrlStr, {
              sourceProtocol: currentParsed.protocol,
              allowLoopback,
              allowedLoopbackOrigins,
            });
          } catch (redirErr) {
            fs.rmSync(destFile, { force: true });
            const entry = recordDownloadAttempt(attemptsOut, {
              component,
              sourceRole,
              url: sanitizeUrlForLog(currentUrl),
              downloader: 'curl',
              attempt,
              httpStatus,
              redirectHost: redirErr?.redirectHost || null,
              partialBytes: 0,
              code: 'ERR_INSECURE_REDIRECT',
              classification: 'insecure_redirect',
              message: redirErr.message,
            });
            throw Object.assign(redirErr, {
              httpStatus,
              partialBytes: 0,
              classification: 'insecure_redirect',
              downloader: 'curl',
              attempt,
              diagnostic: entry,
            });
          }

          hops += 1;
          if (hops > MAX_DOWNLOAD_REDIRECTS) {
            fs.rmSync(destFile, { force: true });
            const limitErr = Object.assign(
              new Error(`Quá số lần chuyển hướng tối đa (${MAX_DOWNLOAD_REDIRECTS}) khi tải ${safeUrl}.`),
              {
                code: 'ERR_TOO_MANY_REDIRECTS',
                httpStatus,
                redirectHost: validatedNext.hostname.toLowerCase(),
                partialBytes: 0,
                classification: 'too_many_redirects',
                downloader: 'curl',
                attempt,
              },
            );
            const entry = recordDownloadAttempt(attemptsOut, {
              component,
              sourceRole,
              url: sanitizeUrlForLog(currentUrl),
              downloader: 'curl',
              attempt,
              httpStatus,
              redirectHost: limitErr.redirectHost,
              partialBytes: 0,
              code: limitErr.code,
              classification: limitErr.classification,
              message: limitErr.message,
            });
            throw Object.assign(limitErr, { diagnostic: entry });
          }

          if (visitedUrls.has(validatedNext.href)) {
            fs.rmSync(destFile, { force: true });
            const loopErr = Object.assign(
              new Error(`Phát hiện vòng lặp chuyển hướng tới "${sanitizeUrlForLog(validatedNext.href)}" khi tải ${safeUrl}.`),
              {
                code: 'ERR_TOO_MANY_REDIRECTS',
                httpStatus,
                redirectHost: validatedNext.hostname.toLowerCase(),
                partialBytes: 0,
                classification: 'too_many_redirects',
                downloader: 'curl',
                attempt,
              },
            );
            const entry = recordDownloadAttempt(attemptsOut, {
              component,
              sourceRole,
              url: sanitizeUrlForLog(currentUrl),
              downloader: 'curl',
              attempt,
              httpStatus,
              redirectHost: loopErr.redirectHost,
              partialBytes: 0,
              code: loopErr.code,
              classification: loopErr.classification,
              message: loopErr.message,
            });
            throw Object.assign(loopErr, { diagnostic: entry });
          }

          visitedUrls.add(validatedNext.href);
          redirectHost = validatedNext.hostname.toLowerCase();
          currentParsed = validatedNext;
          currentUrl = validatedNext.href;
          continue;
        }

        // Defense-in-depth check on effectiveUrl for non-redirect completion
        if (effectiveUrl) {
          let validatedEff;
          try {
            validatedEff = validateRedirectTarget(effectiveUrl, {
              sourceProtocol: currentParsed.protocol,
              allowLoopback,
              allowedLoopbackOrigins,
            });
            if (validatedEff.origin !== currentParsed.origin) {
              const driftErr = new Error(
                `curl phản hồi từ origin "${validatedEff.origin}" khác hop đã xác thực "${currentParsed.origin}".`,
              );
              driftErr.code = 'ERR_INSECURE_REDIRECT';
              driftErr.redirectHost = validatedEff.hostname.toLowerCase();
              throw driftErr;
            }
            redirectHost = validatedEff.hostname.toLowerCase();
          } catch (effErr) {
            fs.rmSync(destFile, { force: true });
            const entry = recordDownloadAttempt(attemptsOut, {
              component,
              sourceRole,
              url: sanitizeUrlForLog(currentUrl),
              downloader: 'curl',
              attempt,
              httpStatus,
              redirectHost: effErr?.redirectHost || null,
              partialBytes: 0,
              code: 'ERR_INSECURE_REDIRECT',
              classification: 'insecure_redirect',
              message: effErr.message,
            });
            throw Object.assign(effErr, {
              httpStatus,
              partialBytes: 0,
              classification: 'insecure_redirect',
              downloader: 'curl',
              attempt,
              diagnostic: entry,
            });
          }
        }

        const hopSize = fs.existsSync(hopOutputPath) ? fs.statSync(hopOutputPath).size : 0;
        const estimatedTotal = parsedHeaders.status === 206 ? resumeBytes + hopSize : hopSize;
        if (runResult.oversizedDetected || (expectedSize && estimatedTotal > expectedSize)) {
          fs.rmSync(destFile, { force: true });
          const sizeErr = Object.assign(
            new Error(`Dung lượng tệp (${estimatedTotal} bytes) vượt kích thước manifest (${expectedSize} bytes) khi tải ${safeUrl}.`),
            {
              code: 'ERR_SIZE_MISMATCH',
              httpStatus,
              redirectHost,
              partialBytes: 0,
              classification: 'size_mismatch',
              downloader: 'curl',
              attempt,
            },
          );
          recordDownloadAttempt(attemptsOut, {
            component,
            sourceRole,
            url: sanitizeUrlForLog(currentUrl),
            downloader: 'curl',
            attempt,
            httpStatus,
            redirectHost,
            partialBytes: 0,
            code: sizeErr.code,
            classification: sizeErr.classification,
            message: sizeErr.message,
          });
          throw sizeErr;
        }

        if (runResult.exitCode === 0) {
          if (httpStatus === 206) {
            const rangeMatch = parsedHeaders.contentRange.match(/^bytes\s+(\d+)-(\d+|\*)\/(\d+|\*)/i);
            if (!(resumeBytes > 0 && rangeMatch && Number(rangeMatch[1]) === resumeBytes)) {
              fs.rmSync(destFile, { force: true });
              const rangeErr = Object.assign(
                new Error(`Phản hồi HTTP 206 Content-Range không khớp vị trí resume (${resumeBytes} bytes).`),
                {
                  code: 'ERR_INCOMPLETE_DOWNLOAD',
                  httpStatus,
                  redirectHost,
                  partialBytes: 0,
                  classification: 'incomplete_download',
                  downloader: 'curl',
                  attempt,
                },
              );
              lastErr = rangeErr;
              recordDownloadAttempt(attemptsOut, {
                component,
                sourceRole,
                url: sanitizeUrlForLog(currentUrl),
                downloader: 'curl',
                attempt,
                httpStatus,
                redirectHost,
                partialBytes: 0,
                code: rangeErr.code,
                classification: rangeErr.classification,
                message: rangeErr.message,
              });
              break;
            }
            if (hopSize > 0) {
              await appendFileStreaming(hopOutputPath, destFile);
            }
          } else if (httpStatus === 200 || httpStatus === null) {
            fs.rmSync(destFile, { force: true });
            if (fs.existsSync(hopOutputPath)) {
              fs.renameSync(hopOutputPath, destFile);
            } else if (expectedSize === 0) {
              fs.writeFileSync(destFile, '', { mode: 0o600 });
            }
          } else {
            const unexpectedErr = Object.assign(
              new Error(`curl nhận HTTP ${httpStatus} không mong đợi khi tải ${safeUrl}.`),
              {
                code: 'ERR_DOWNLOAD_HTTP',
                httpStatus,
                redirectHost,
                partialBytes: fs.existsSync(destFile) ? fs.statSync(destFile).size : 0,
                classification: 'http_error',
                downloader: 'curl',
                attempt,
              },
            );
            lastErr = unexpectedErr;
            recordDownloadAttempt(attemptsOut, {
              component,
              sourceRole,
              url: sanitizeUrlForLog(currentUrl),
              downloader: 'curl',
              attempt,
              httpStatus,
              redirectHost,
              partialBytes: unexpectedErr.partialBytes,
              code: unexpectedErr.code,
              classification: unexpectedErr.classification,
              message: unexpectedErr.message,
            });
            break;
          }

          const actualSize = fs.existsSync(destFile) ? fs.statSync(destFile).size : 0;
          if (expectedSize && actualSize > expectedSize) {
            fs.rmSync(destFile, { force: true });
            const sizeErr = Object.assign(
              new Error(`Dung lượng tệp (${actualSize} bytes) vượt kích thước manifest (${expectedSize} bytes) khi tải ${safeUrl}.`),
              {
                code: 'ERR_SIZE_MISMATCH',
                httpStatus,
                redirectHost,
                partialBytes: 0,
                classification: 'size_mismatch',
                downloader: 'curl',
                attempt,
              },
            );
            recordDownloadAttempt(attemptsOut, {
              component,
              sourceRole,
              url: sanitizeUrlForLog(currentUrl),
              downloader: 'curl',
              attempt,
              httpStatus,
              redirectHost,
              partialBytes: 0,
              code: sizeErr.code,
              classification: sizeErr.classification,
              message: sizeErr.message,
            });
            throw sizeErr;
          }
          if (expectedSize && actualSize < expectedSize) {
            const truncErr = Object.assign(
              new Error(`Kết nối curl kết thúc trước khi nhận đủ dung lượng (${actualSize} / ${expectedSize} bytes).`),
              {
                code: 'ERR_INCOMPLETE_DOWNLOAD',
                httpStatus,
                redirectHost,
                partialBytes: actualSize,
                classification: 'incomplete_download',
                downloader: 'curl',
                attempt,
              },
            );
            lastErr = truncErr;
            recordDownloadAttempt(attemptsOut, {
              component,
              sourceRole,
              url: sanitizeUrlForLog(currentUrl),
              downloader: 'curl',
              attempt,
              httpStatus,
              redirectHost,
              partialBytes: actualSize,
              code: truncErr.code,
              classification: truncErr.classification,
              message: truncErr.message,
            });
            break;
          }

          onProgress?.({ downloadedBytes: actualSize, totalBytes: expectedSize || actualSize });
          recordDownloadAttempt(attemptsOut, {
            component,
            sourceRole,
            url: safeUrl,
            downloader: 'curl',
            attempt,
            httpStatus: httpStatus ?? 200,
            redirectHost,
            partialBytes: actualSize,
            code: 'OK',
            classification: 'success',
            message: 'Tải thành công qua curl.',
          });
          return { downloader: 'curl', redirectHost, attempts: attempt };
        }

        // Preserve valid partial bytes across retryable failures
        let code = 'ERR_NETWORK_DOWNLOAD';
        if (runResult.timedOut || runResult.exitCode === 28) {
          code = 'ERR_DOWNLOAD_TIMEOUT';
        } else if (runResult.exitCode === 1) {
          fs.rmSync(destFile, { force: true });
          code = 'ERR_INSECURE_REDIRECT';
        } else if (runResult.exitCode === 22 || runResult.exitCode === 47) {
          code = 'ERR_DOWNLOAD_HTTP';
        } else if (runResult.exitCode === 18 || runResult.exitCode === 56) {
          code = 'ERR_INCOMPLETE_DOWNLOAD';
        } else if ([35, 51, 60, 77].includes(runResult.exitCode)) {
          code = 'ERR_TLS_VERIFY_FAILED';
        }
        if (httpStatus === 416) {
          fs.rmSync(destFile, { force: true });
        } else if (code !== 'ERR_INSECURE_REDIRECT' && hopSize > 0) {
          if (parsedHeaders.status === 200 && resumeBytes === 0 && (!expectedSize || hopSize <= expectedSize)) {
            fs.rmSync(destFile, { force: true });
            if (fs.existsSync(hopOutputPath)) {
              fs.renameSync(hopOutputPath, destFile);
            }
          } else if (
            parsedHeaders.status === 206 &&
            resumeBytes > 0 &&
            (!expectedSize || resumeBytes + hopSize <= expectedSize)
          ) {
            const rangeMatch = parsedHeaders.contentRange.match(/^bytes\s+(\d+)-(\d+|\*)\/(\d+|\*)/i);
            if (rangeMatch && Number(rangeMatch[1]) === resumeBytes) {
              await appendFileStreaming(hopOutputPath, destFile);
            }
          }
        }

        const partialSize = fs.existsSync(destFile) ? fs.statSync(destFile).size : 0;
        const stderrSummary = runResult.stderr.trim().split(/\r?\n/).slice(-1)[0] || `curl exit ${runResult.exitCode}`;
        const msg =
          code === 'ERR_DOWNLOAD_HTTP' && httpStatus
            ? `curl nhận HTTP ${httpStatus} khi tải ${safeUrl} (${stderrSummary}).`
            : `curl thất bại (exit ${runResult.exitCode}) khi tải ${safeUrl}: ${stderrSummary}`;
        const classification = classifyDownloadFailure(code, httpStatus);
        lastErr = Object.assign(new Error(msg), {
          code,
          httpStatus,
          redirectHost,
          partialBytes: partialSize,
          classification,
          downloader: 'curl',
          attempt,
        });
        recordDownloadAttempt(attemptsOut, {
          component,
          sourceRole,
          url: sanitizeUrlForLog(currentUrl),
          downloader: 'curl',
          attempt,
          httpStatus,
          redirectHost,
          partialBytes: partialSize,
          code,
          classification,
          message: msg,
        });
        if (code === 'ERR_INSECURE_REDIRECT') {
          fs.rmSync(destFile, { force: true });
          throw lastErr;
        }
        if (code === 'ERR_DOWNLOAD_HTTP' && (httpStatus === 401 || httpStatus === 403 || httpStatus === 404)) {
          break;
        }
        break;
      } finally {
        fs.rmSync(headerDumpPath, { force: true });
        fs.rmSync(hopOutputPath, { force: true });
      }
    }

    if (attempt < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
    }
  }

  throw Object.assign(
    new Error(`curl không thể tải runtime từ "${safeUrl}" sau ${attempt} lần thử (${lastErr?.message ?? 'lỗi mạng'}).`),
    {
      code: lastErr?.code || 'ERR_NETWORK_DOWNLOAD',
      httpStatus: lastErr?.httpStatus ?? null,
      redirectHost: lastErr?.redirectHost ?? parsedSource.hostname.toLowerCase(),
      partialBytes: lastErr?.partialBytes ?? (fs.existsSync(destFile) ? fs.statSync(destFile).size : 0),
      classification: lastErr?.classification || 'network_error',
      downloader: 'curl',
      attempt,
    },
  );
}

function validateArchiveSafety(archivePath, archiveType) {
  let listing = [];
  if (archiveType === 'tar.gz' || archiveType === 'tar.xz') {
    const flag = archiveType === 'tar.xz' ? '-tJf' : '-tzf';
    const resolvedArchive = path.resolve(archivePath);
    const res = spawnSync(resolveSystemTarBinary(), [flag, path.basename(resolvedArchive)], {
      cwd: path.dirname(resolvedArchive),
      encoding: 'utf8',
      windowsHide: true,
      timeout: 25_000,
    });
    if (res.status !== 0) {
      throw Object.assign(new Error(`Không đọc được cấu trúc archive ${path.basename(archivePath)}.`), {
        code: 'ERR_ARCHIVE_CORRUPT',
      });
    }
    listing = String(res.stdout).split(/\r?\n/).filter(Boolean);
  } else if (archiveType === 'zip') {
    if (process.platform === 'win32') {
      const psCmd = "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; $z = [IO.Compression.ZipFile]::OpenRead($env:DBSTUDIO_ZIP_SRC); try { $z.Entries | ForEach-Object { $_.FullName } } finally { $z.Dispose() }";
      const res = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', psCmd], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 25_000,
        env: { ...process.env, DBSTUDIO_ZIP_SRC: archivePath },
      });
      if (res.status !== 0) {
        throw Object.assign(new Error(`Không đọc được cấu trúc ZIP ${path.basename(archivePath)}.`), {
          code: 'ERR_ARCHIVE_CORRUPT',
        });
      }
      listing = String(res.stdout).split(/\r?\n/).filter(Boolean);
    } else {
      const res = spawnSync('unzip', ['-Z1', archivePath], { encoding: 'utf8', timeout: 25_000 });
      if (res.status !== 0) {
        throw Object.assign(new Error(`Không đọc được cấu trúc ZIP ${path.basename(archivePath)}.`), {
          code: 'ERR_ARCHIVE_CORRUPT',
        });
      }
      listing = String(res.stdout).split(/\r?\n/).filter(Boolean);
    }
  }
  for (const entry of listing) {
    const normalized = entry.replace(/\\/g, '/');
    if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized) || /(^|\/)\.\.(\/|$)/.test(normalized)) {
      throw Object.assign(new Error(`Archive chứa đường dẫn không an toàn: ${entry}`), {
        code: 'ERR_ARCHIVE_UNSAFE_PATH',
      });
    }
  }
}

function verifyNoEscapingSymlinks(stagingDir) {
  const isWin = process.platform === 'win32';
  const realpathFn = isWin && typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native : fs.realpathSync;
  const cmp = (p) => (isWin ? p.toLowerCase() : p);
  const realRoot = realpathFn(stagingDir);
  const cmpRoot = cmp(realRoot);
  const stack = [stagingDir];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      const st = fs.lstatSync(fullPath);
      if (st.isSymbolicLink()) {
        const linkTarget = fs.readlinkSync(fullPath);
        const resolved = path.resolve(path.dirname(fullPath), linkTarget);
        const resolvedReal = fs.existsSync(resolved) ? realpathFn(resolved) : resolved;
        const cmpResolved = cmp(resolvedReal);
        if (cmpResolved !== cmpRoot && !cmpResolved.startsWith(`${cmpRoot}${path.sep}`)) {
          throw Object.assign(new Error(`Archive chứa symlink trỏ ra ngoài vùng an toàn: ${fullPath} -> ${linkTarget}`), {
            code: 'ERR_ARCHIVE_UNSAFE_SYMLINK',
          });
        }
      } else if (st.isDirectory()) {
        stack.push(fullPath);
      }
    }
  }
}

function extractArchiveSafe(archivePath, stagingDir, archiveType, stripComponents = 1) {
  validateArchiveSafety(archivePath, archiveType);
  if (archiveType === 'tar.gz' || archiveType === 'tar.xz') {
    const flag = archiveType === 'tar.xz' ? '-xJf' : '-xzf';
    const resolvedArchive = path.resolve(archivePath);
    const resolvedStaging = path.resolve(stagingDir);
    const archiveDir = path.dirname(resolvedArchive);
    const relStaging = path.relative(archiveDir, resolvedStaging);
    const targetStagingArg = relStaging === ''
      ? '.'
      : (!path.isAbsolute(relStaging) && !relStaging.startsWith('-') ? relStaging : resolvedStaging);
    const args = [flag, path.basename(resolvedArchive), '-C', targetStagingArg];
    if (stripComponents > 0) args.push(`--strip-components=${stripComponents}`);
    if (process.platform === 'linux') args.push('--no-same-owner');
    const res = spawnSync(resolveSystemTarBinary(), args, {
      cwd: archiveDir,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 120_000,
    });
    if (res.status !== 0) {
      throw Object.assign(new Error(`Giải nén thất bại (${res.stderr || res.status}).`), {
        code: 'ERR_EXTRACT_FAILED',
      });
    }
    verifyNoEscapingSymlinks(stagingDir);
    return;
  }
  if (archiveType === 'zip') {
    if (process.platform === 'win32') {
      const cmd = "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory($env:DBSTUDIO_ZIP_SRC, $env:DBSTUDIO_ZIP_DST)";
      const res = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', cmd], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 120_000,
        env: { ...process.env, DBSTUDIO_ZIP_SRC: archivePath, DBSTUDIO_ZIP_DST: stagingDir },
      });
      if (res.status !== 0) {
        throw Object.assign(new Error(`Giải nén ZIP thất bại: ${res.stderr || res.status}`), {
          code: 'ERR_EXTRACT_FAILED',
        });
      }
      if (stripComponents === 1) {
        const entries = fs.readdirSync(stagingDir, { withFileTypes: true }).filter((e) => e.isDirectory());
        if (entries.length === 1) {
          const inner = path.join(stagingDir, entries[0].name);
          for (const child of fs.readdirSync(inner)) {
            fs.renameSync(path.join(inner, child), path.join(stagingDir, child));
          }
          fs.rmdirSync(inner);
        }
      }
      verifyNoEscapingSymlinks(stagingDir);
      return;
    }
    const rawExtract = `${stagingDir}.zipraw`;
    fs.mkdirSync(rawExtract, { recursive: true, mode: 0o700 });
    try {
      const res = spawnSync('unzip', ['-q', archivePath, '-d', rawExtract], { encoding: 'utf8', timeout: 60_000 });
      if (res.status !== 0) {
        throw Object.assign(new Error(`Giải nén ZIP thất bại (${res.stderr || res.status}).`), {
          code: 'ERR_EXTRACT_FAILED',
        });
      }
      const entries = fs.readdirSync(rawExtract, { withFileTypes: true }).filter((e) => e.isDirectory());
      const srcRoot = stripComponents === 1 && entries.length === 1 ? path.join(rawExtract, entries[0].name) : rawExtract;
      for (const item of fs.readdirSync(srcRoot)) {
        fs.renameSync(path.join(srcRoot, item), path.join(stagingDir, item));
      }
      verifyNoEscapingSymlinks(stagingDir);
    } finally {
      fs.rmSync(rawExtract, { recursive: true, force: true });
    }
    return;
  }
  throw new Error(`Định dạng nén chưa hỗ trợ: ${archiveType}`);
}

export async function installManagedComponent({
  component,
  target = resolveCurrentRuntimeTarget(),
  userDataHome,
  manifest = loadRuntimeManifest(),
  setupLock = null,
  timeoutMs = 30_000,
  onProgress,
  signal,
  curlBin,
  preferDownloader = 'fetch',
} = {}) {
  if (!['node', 'mysql'].includes(component)) {
    throw new Error(`Unsupported component "${component}".`);
  }
  const targetSpec = target ? manifest.targets?.[target] : null;
  const spec = targetSpec?.[component];
  if (!spec) {
    throw Object.assign(new Error(`Nền tảng ${process.platform} ${process.arch} chưa được hỗ trợ thiết lập tự động.`), {
      code: 'ERR_UNSUPPORTED_PLATFORM',
    });
  }

  ensurePrivateDir(userDataHome);
  const compDir = ensurePrivateDir(
    component === 'node' ? resolveManagedNodeDir(userDataHome) : resolveManagedMysqlDir(userDataHome),
  );
  ensurePrivateDir(resolveSetupTempDir(userDataHome));
  const freeMb = getFreeDiskSpaceMb(userDataHome);
  const neededMb = Math.ceil((spec.sizeBytes / (1024 * 1024)) + (spec.extractedSizeMb ?? 250) + 50);
  if (freeMb !== null && freeMb < neededMb) {
    throw Object.assign(
      new Error(`Không đủ dung lượng trống (cần ~${neededMb} MB, hiện còn ${freeMb} MB tại "${userDataHome}").`),
      { code: 'ERR_DISK_FULL' },
    );
  }

  let ownedLock = setupLock;
  let acquiredLocally = false;
  if (ownedLock) {
    if (!ownedLock.verifyOwnership()) {
      throw Object.assign(new Error('Khóa thiết lập của phiên hiện tại không còn hiệu lực.'), {
        code: 'ERR_SETUP_LOCK_LOST',
      });
    }
  } else {
    ownedLock = new SetupLock({ userDataHome, component });
    ownedLock.acquire();
    acquiredLocally = true;
  }

  const sessionWorkDir = ensurePrivateDir(
    path.join(ownedLock.sessionDir, `${component}-${crypto.randomBytes(4).toString('hex')}`),
  );
  const archivePartPath = path.join(sessionWorkDir, `${spec.fileName}.part`);
  const stagingDir = path.join(compDir, `.staging-${spec.version}-${crypto.randomBytes(4).toString('hex')}`);

  const attempts = [];
  let downloadMeta = null;
  let primaryError = null;
  let fallbackError = null;

  const downloadFromOfficialSource = async (url, sourceRole) => {
    const dlOpts = {
      onProgress,
      signal,
      timeoutMs,
      component,
      sourceRole,
      attemptsOut: attempts,
    };
    if (preferDownloader === 'curl') {
      const bin = resolveCurlBinary({ explicitBin: curlBin });
      return {
        sourceRole,
        ...(await downloadFileWithCurl(url, archivePartPath, spec.sizeBytes, { ...dlOpts, curlBin: bin })),
      };
    }
    try {
      return {
        sourceRole,
        ...(await downloadFileWithResume(url, archivePartPath, spec.sizeBytes, dlOpts)),
      };
    } catch (fetchErr) {
      const curlRetryCodes = new Set([
        'ERR_DOWNLOAD_HTTP',
        'ERR_NETWORK_DOWNLOAD',
        'ERR_DOWNLOAD_TIMEOUT',
        'ERR_INCOMPLETE_DOWNLOAD',
        'ERR_TLS_VERIFY_FAILED',
      ]);
      if (!curlRetryCodes.has(fetchErr?.code) || signal?.aborted) {
        throw fetchErr;
      }
      if (fetchErr?.code === 'ERR_DOWNLOAD_HTTP') {
        fs.rmSync(archivePartPath, { force: true });
      }
      const bin = resolveCurlBinary({ explicitBin: curlBin });
      if (!bin) {
        try {
          await downloadFileWithCurl(url, archivePartPath, spec.sizeBytes, { ...dlOpts, curlBin: null });
        } catch {
          // Recorded ERR_DOWNLOADER_UNAVAILABLE in attempts; rethrow original fetch error with full history
        }
        throw fetchErr;
      }
      return {
        sourceRole,
        ...(await downloadFileWithCurl(url, archivePartPath, spec.sizeBytes, { ...dlOpts, curlBin: bin })),
      };
    }
  };

  try {
    try {
      downloadMeta = await downloadFromOfficialSource(spec.url, 'primary');
    } catch (err) {
      primaryError = err;
      const retryableFallbackCodes = new Set([
        'ERR_NETWORK_DOWNLOAD',
        'ERR_DOWNLOAD_HTTP',
        'ERR_DOWNLOAD_TIMEOUT',
        'ERR_INCOMPLETE_DOWNLOAD',
        'ERR_TLS_VERIFY_FAILED',
      ]);
      if (
        typeof spec.fallbackUrl === 'string' &&
        spec.fallbackUrl.trim() &&
        retryableFallbackCodes.has(err?.code) &&
        !signal?.aborted
      ) {
        fs.rmSync(archivePartPath, { force: true });
        try {
          downloadMeta = await downloadFromOfficialSource(spec.fallbackUrl, 'fallback');
        } catch (fbErr) {
          fallbackError = fbErr;
        }
      }
      if (!downloadMeta) {
        const formatSummary = (label, e, sourceUrl) =>
          `${label}[url=${sanitizeUrlForLog(sourceUrl)}, downloader=${e?.downloader ?? 'unknown'}, attempt=${e?.attempt ?? '?'}, httpStatus=${e?.httpStatus ?? 'none'}, redirectHost=${e?.redirectHost ?? 'none'}, partialBytes=${e?.partialBytes ?? 0}, classification=${e?.classification ?? classifyDownloadFailure(e?.code, e?.httpStatus)}, msg=${e?.message ?? ''}]`;
        const summaryParts = [formatSummary('primary', primaryError, spec.url)];
        if (fallbackError) {
          summaryParts.push(formatSummary('fallback', fallbackError, spec.fallbackUrl));
        }
        const manualInstallUrl = OFFICIAL_MANUAL_INSTALL_URLS[component] || 'https://dev.mysql.com/downloads/mysql/';
        const hasAccessDenied =
          primaryError?.httpStatus === 403 ||
          primaryError?.httpStatus === 401 ||
          fallbackError?.httpStatus === 403 ||
          fallbackError?.httpStatus === 401;
        const guidance = hasAccessDenied
          ? ` Máy chủ CDN từ chối truy cập (HTTP 403/401). Bạn có thể tải thủ công từ nguồn chính thức (${manualInstallUrl}) và đặt đúng phiên bản vào hệ thống hoặc chạy lại sau.`
          : '';
        const finalCode = fallbackError?.code || primaryError?.code || 'ERR_NETWORK_DOWNLOAD';
        throw Object.assign(
          new Error(`Tải thành phần "${component}" thất bại: ${summaryParts.join(' ; ')}.${guidance}`),
          {
            code: finalCode,
            primaryError,
            fallbackError,
            downloadDiagnostics: {
              component,
              target,
              version: spec.version,
              fileName: spec.fileName,
              expectedSizeBytes: spec.sizeBytes,
              attempts,
              primaryError: primaryError
                ? {
                    code: primaryError.code,
                    httpStatus: primaryError.httpStatus ?? null,
                    redirectHost: primaryError.redirectHost ?? null,
                    partialBytes: primaryError.partialBytes ?? 0,
                    classification: primaryError.classification ?? classifyDownloadFailure(primaryError.code, primaryError.httpStatus),
                    message: primaryError.message,
                  }
                : null,
              fallbackError: fallbackError
                ? {
                    code: fallbackError.code,
                    httpStatus: fallbackError.httpStatus ?? null,
                    redirectHost: fallbackError.redirectHost ?? null,
                    partialBytes: fallbackError.partialBytes ?? 0,
                    classification: fallbackError.classification ?? classifyDownloadFailure(fallbackError.code, fallbackError.httpStatus),
                    message: fallbackError.message,
                  }
                : null,
              manualInstallUrl,
            },
          },
        );
      }
    }
    if (signal?.aborted) {
      throw Object.assign(new Error('Người dùng đã hủy quá trình tải runtime.'), { code: 'ERR_SETUP_CANCELLED' });
    }

    const hashes = await computeFileHashes(archivePartPath);
    if (typeof spec.sizeBytes === 'number' && hashes.sizeBytes !== spec.sizeBytes) {
      const sizeCode = hashes.sizeBytes > spec.sizeBytes ? 'ERR_SIZE_MISMATCH' : 'ERR_INCOMPLETE_DOWNLOAD';
      throw Object.assign(
        new Error(`Kích thước tệp ${spec.fileName} không khớp manifest (${hashes.sizeBytes} != ${spec.sizeBytes} bytes).`),
        { code: sizeCode },
      );
    }
    if (hashes.sha256.toLowerCase() !== spec.sha256.toLowerCase()) {
      throw Object.assign(
        new Error(`SHA-256 tệp ${spec.fileName} không khớp manifest chính thức (từ chối giải nén).`),
        { code: 'ERR_CHECKSUM_MISMATCH' },
      );
    }
    if (spec.officialMd5 && hashes.md5.toLowerCase() !== spec.officialMd5.toLowerCase()) {
      throw Object.assign(
        new Error(`MD5 tệp ${spec.fileName} không khớp chữ ký Oracle chính thức (từ chối giải nén).`),
        { code: 'ERR_CHECKSUM_MISMATCH' },
      );
    }

    ensurePrivateDir(stagingDir);
    extractArchiveSafe(archivePartPath, stagingDir, spec.archiveType, spec.stripComponents ?? 1);

    const stagedBinary = path.join(stagingDir, spec.binaryRelativePath);
    if (!fs.existsSync(stagedBinary)) {
      throw Object.assign(new Error(`Không tìm thấy binary "${spec.binaryRelativePath}" sau khi giải nén.`), {
        code: 'ERR_BINARY_NOT_FOUND',
      });
    }
    if (process.platform !== 'win32') {
      fs.chmodSync(stagedBinary, 0o755);
    }

    let libaioCompat = null;
    if (component === 'node') {
      const testNode = spawnSync(stagedBinary, ['-v'], { encoding: 'utf8', timeout: 6000, windowsHide: true });
      if (testNode.status !== 0 || !isNodeVersionCompatible(testNode.stdout, manifest.compatibility?.node)) {
        throw Object.assign(new Error(`Node runtime giải nén không hợp lệ: ${testNode.stdout || testNode.stderr}`), {
          code: 'ERR_RUNTIME_VERIFY_FAILED',
        });
      }
    } else {
      const compat = ensureLinuxMysqlLibaioCompat(stagingDir);
      if (!compat.ok && compat.code === 'ERR_UNSAFE_COMPAT_SYMLINK') {
        throw Object.assign(new Error(compat.reason), {
          code: 'ERR_UNSAFE_COMPAT_SYMLINK',
        });
      }
      if (compat.ok && (compat.status === 'created' || compat.status === 'already_present')) {
        libaioCompat = {
          status: compat.status,
          linkPath: path.relative(stagingDir, compat.linkPath),
          targetPath: compat.targetPath,
          packageOwner: compat.packageOwner,
        };
      }
      const libs = checkLinuxSharedLibraries(stagedBinary);
      const stagedMysqlClient = path.join(stagingDir, process.platform === 'win32' ? 'bin/mysql.exe' : 'bin/mysql');
      const clientLibs = fs.existsSync(stagedMysqlClient)
        ? checkLinuxSharedLibraries(stagedMysqlClient)
        : { checked: false, missing: [] };
      const allMissingLibs = Array.from(new Set([...libs.missing, ...clientLibs.missing]));
      if (allMissingLibs.length > 0) {
        const extraReason = compat && !compat.ok && compat.reason ? ` (${compat.reason})` : '';
        throw Object.assign(
          new Error(
            `MySQL thiếu thư viện hệ thống (${allMissingLibs.join(', ')}). ` +
            `Trên Ubuntu 24.04 LTS x64, chạy: sudo apt-get install -y libaio1t64 libnuma1${extraReason}`,
          ),
          { code: 'ERR_MISSING_SYSTEM_LIBRARY' },
        );
      }
      const testMysql = spawnSync(stagedBinary, ['--no-defaults', '--version'], { encoding: 'utf8', timeout: 8000, windowsHide: true });
      if (testMysql.status !== 0 || !isMysqlVersionCompatible(testMysql.stdout, target, manifest.compatibility?.mysql)) {
        throw Object.assign(new Error(`MySQL runtime giải nén không hợp lệ: ${testMysql.stdout || testMysql.stderr}`), {
          code: 'ERR_RUNTIME_VERIFY_FAILED',
        });
      }
      if (fs.existsSync(stagedMysqlClient)) {
        const testClient = spawnSync(stagedMysqlClient, ['--version'], { encoding: 'utf8', timeout: 6000, windowsHide: true });
        if (testClient.status !== 0) {
          throw Object.assign(
            new Error(`MySQL client runtime không khởi chạy được: ${testClient.stderr || testClient.stdout || testClient.status}`),
            { code: 'ERR_RUNTIME_VERIFY_FAILED' },
          );
        }
      }
    }

    const versionDir = path.join(compDir, spec.version);
    const prevPtr = readManagedComponentPointer(compDir);
    const prevVersion = prevPtr?.version && prevPtr.version !== spec.version ? prevPtr.version : null;

    if (fs.existsSync(versionDir)) {
      // Never overwrite an active existing version in place; promote side-by-side install folder if version matches
      const altDir = path.join(compDir, `${spec.version}-${Date.now()}`);
      await renameStagingDirWithRetry(stagingDir, altDir);
      const finalBinary = path.join(altDir, spec.binaryRelativePath);
      writePointerAtomic(compDir, {
        schemaVersion: 1,
        component,
        version: spec.version,
        previousVersion: prevVersion,
        basedir: altDir,
        binaryPath: finalBinary,
        sha256: hashes.sha256,
        ...(libaioCompat ? { libaioCompat } : {}),
        installedAt: new Date().toISOString(),
      });
      return {
        basedir: altDir,
        binaryPath: finalBinary,
        version: spec.version,
        sha256: hashes.sha256,
        libaioCompat,
        download: {
          sourceRole: downloadMeta.sourceRole,
          downloader: downloadMeta.downloader,
          redirectHost: downloadMeta.redirectHost,
          attemptsCount: attempts.length,
        },
      };
    }

    await renameStagingDirWithRetry(stagingDir, versionDir);
    const finalBinary = path.join(versionDir, spec.binaryRelativePath);
    writePointerAtomic(compDir, {
      schemaVersion: 1,
      component,
      version: spec.version,
      previousVersion: prevVersion,
      basedir: versionDir,
      binaryPath: finalBinary,
      sha256: hashes.sha256,
      ...(libaioCompat ? { libaioCompat } : {}),
      installedAt: new Date().toISOString(),
    });
    return {
      basedir: versionDir,
      binaryPath: finalBinary,
      version: spec.version,
      sha256: hashes.sha256,
      libaioCompat,
      download: {
        sourceRole: downloadMeta.sourceRole,
        downloader: downloadMeta.downloader,
        redirectHost: downloadMeta.redirectHost,
        attemptsCount: attempts.length,
      },
    };
  } finally {
    fs.rmSync(sessionWorkDir, { recursive: true, force: true });
    fs.rmSync(stagingDir, { recursive: true, force: true });
    if (acquiredLocally && ownedLock) {
      ownedLock.release();
    }
  }
}

function writePointerAtomic(componentDir, pointer) {
  const target = path.join(componentDir, 'current.json');
  const tmp = `${target}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, `${JSON.stringify(pointer, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, target);
}

export function classifyRuntimeError(err) {
  const code = String(err?.code || '');
  const msg = err instanceof Error ? err.message : String(err || '');

  if (code === 'ERR_SETUP_IN_PROGRESS' || code === 'ERR_SETUP_LOCK_LOST') {
    return {
      category: 'SETUP_IN_PROGRESS',
      title: 'Đang có tiến trình thiết lập runtime khác',
      message: msg,
    };
  }
  if (
    code === 'PROFILE_LOCK_GUARD_TIMEOUT' ||
    code === 'PROFILE_LOCK_GUARD_FAILED' ||
    code === 'PROFILE_LOCK_GUARD_UNAVAILABLE'
  ) {
    return {
      category: code,
      title: 'Không thể khởi tạo khóa bảo vệ hồ sơ',
      message: msg,
    };
  }
  if (code === 'PROFILE_LOCK_CONFLICT' || /hồ sơ dữ liệu|ProfileLock/i.test(msg)) {
    return {
      category: 'PROFILE_LOCK_CONFLICT',
      title: 'Hồ sơ đang được sử dụng bởi tiến trình khác',
      message: msg,
    };
  }
  if (/Cổng .*đang được sử dụng|EADDRINUSE|chiếm cổng/i.test(msg)) {
    return {
      category: 'PORT_CONFLICT',
      title: 'Xung đột cổng cục bộ',
      message: msg,
    };
  }
  if (/khởi tạo dữ liệu MySQL|thiếu tệp bootstrap|MySQL .*đã có tệp|SANDBOX/i.test(msg)) {
    return {
      category: 'SANDBOX_INIT_FAILED',
      title: 'Khởi tạo MySQL sandbox thất bại',
      message: msg,
    };
  }
  if (
    code === 'ERR_MISSING_SYSTEM_LIBRARY' ||
    code === 'ERR_UNSAFE_COMPAT_SYMLINK' ||
    /Cần Node\.js|Cần MySQL|Không tìm thấy MySQL|Chưa tìm thấy MySQL|thiếu dependency/i.test(msg)
  ) {
    return {
      category: 'MISSING_DEPENDENCY',
      title: 'Thiếu thành phần runtime hoặc phiên bản chưa tương thích',
      message: msg,
    };
  }
  if (/MySQL|mysqld|instance\.json|hạ cấp MySQL/i.test(msg)) {
    return {
      category: 'MYSQL_NOT_READY',
      title: 'MySQL 8.4 riêng của DB Studio chưa sẵn sàng',
      message: msg,
    };
  }
  if (/RUNTIME_CONFIG|__dbstudio_runtime\.json|instanceToken|buildSha/i.test(msg)) {
    return {
      category: 'RUNTIME_CONFIG_INVALID',
      title: 'Cấu hình runtime không hợp lệ hoặc lệch danh tính',
      message: msg,
    };
  }
  if (/SQL Runner|RUNNER_/i.test(msg)) {
    return {
      category: 'RUNNER_NOT_READY',
      title: 'SQL Runner chưa sẵn sàng',
      message: msg,
    };
  }
  return {
    category: 'UNKNOWN_RUNTIME_ERROR',
    title: 'Lỗi khởi chạy runtime DB Studio',
    message: msg,
  };
}
