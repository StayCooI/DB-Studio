import { spawnSync } from 'node:child_process';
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
    const pathEntries = String(env?.PATH || '').split(path.delimiter).filter(Boolean);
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

async function downloadFileWithResume(
  url,
  destFile,
  expectedSize,
  { onProgress, signal, timeoutMs = 30_000, allowLoopback = Boolean(process.env.DBSTUDIO_MANIFEST_OVERRIDE) } = {},
) {
  let attempt = 0;
  let lastErr;
  while (attempt < 3) {
    attempt += 1;
    if (signal?.aborted) {
      throw Object.assign(new Error('Người dùng đã hủy quá trình tải runtime.'), { code: 'ERR_SETUP_CANCELLED' });
    }
    const existingBytes = fs.existsSync(destFile) ? fs.statSync(destFile).size : 0;
    if (expectedSize && existingBytes === expectedSize) {
      onProgress?.({ downloadedBytes: existingBytes, totalBytes: expectedSize });
      return;
    }
    const headers = {};
    if (existingBytes > 0 && (!expectedSize || existingBytes < expectedSize)) {
      headers.Range = `bytes=${existingBytes}-`;
    } else if (existingBytes > 0) {
      fs.rmSync(destFile, { force: true });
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

    try {
      const response = await fetch(url, { headers, signal: reqController.signal });
      if (response.url) {
        const finalUrl = new URL(response.url);
        const isLoopback = finalUrl.hostname === '127.0.0.1' || finalUrl.hostname === 'localhost';
        if (finalUrl.protocol !== 'https:' && !(allowLoopback && isLoopback)) {
          const redirErr = new Error(`Từ chối chuyển hướng không phải HTTPS tới "${response.url}".`);
          redirErr.code = 'ERR_INSECURE_REDIRECT';
          throw redirErr;
        }
      }
      if (!response.ok && response.status !== 206) {
        const httpErr = new Error(`Máy chủ tải về trả về HTTP ${response.status} khi tải ${url}.`);
        httpErr.code = 'ERR_DOWNLOAD_HTTP';
        throw httpErr;
      }

      let appending = false;
      if (response.status === 206 && existingBytes > 0) {
        const contentRange = response.headers.get('content-range') || '';
        const rangeMatch = contentRange.match(/^bytes\s+(\d+)-(\d+|\*)\/(\d+|\*)/i);
        if (rangeMatch && Number(rangeMatch[1]) === existingBytes) {
          appending = true;
        } else {
          fs.rmSync(destFile, { force: true });
        }
      }
      const startOffset = appending ? existingBytes : 0;
      const contentLenHeader = Number(response.headers.get('content-length') || 0);
      const totalBytes = expectedSize || (appending ? startOffset + contentLenHeader : contentLenHeader) || null;
      let downloadedBytes = startOffset;
      if (!response.body) {
        throw new Error('Phản hồi tải tệp không có nội dung.');
      }
      const writer = fs.createWriteStream(destFile, { flags: appending ? 'a' : 'w', mode: 0o600 });
      try {
        for await (const chunk of response.body) {
          clearTimeout(reqTimer);
          reqTimer = setTimeout(() => {
            timedOut = true;
            reqController.abort(new Error(`Stream idle timeout after ${timeoutMs}ms`));
          }, timeoutMs);
          downloadedBytes += chunk.length;
          const ok = writer.write(chunk);
          if (!ok) await new Promise((resolve) => writer.once('drain', resolve));
          onProgress?.({ downloadedBytes, totalBytes });
        }
        await pipeline(async function* () {}, writer);
      } finally {
        writer.destroy();
      }
      if (expectedSize && downloadedBytes < expectedSize) {
        const truncErr = new Error(
          `Kết nối bị ngắt trước khi nhận đủ dung lượng (${downloadedBytes} / ${expectedSize} bytes).`,
        );
        truncErr.code = 'ERR_INCOMPLETE_DOWNLOAD';
        throw truncErr;
      }
      return;
    } catch (err) {
      if (signal?.aborted) {
        throw Object.assign(new Error('Người dùng đã hủy quá trình tải runtime.'), { code: 'ERR_SETUP_CANCELLED' });
      }
      if (err?.code === 'ERR_INSECURE_REDIRECT') {
        throw err;
      }
      if (timedOut) {
        lastErr = Object.assign(new Error(`Quá thời gian chờ phản hồi khi tải "${url}".`), {
          code: 'ERR_DOWNLOAD_TIMEOUT',
        });
      } else {
        lastErr = err;
      }
      if (attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
      }
    } finally {
      clearTimeout(reqTimer);
      if (signal) {
        signal.removeEventListener('abort', onParentAbort);
      }
    }
  }
  throw Object.assign(
    new Error(`Không thể tải runtime từ "${url}" sau ${attempt} lần thử (${lastErr?.message ?? 'lỗi mạng'}).`),
    { code: lastErr?.code || 'ERR_NETWORK_DOWNLOAD' },
  );
}

function validateArchiveSafety(archivePath, archiveType) {
  let listing = [];
  if (archiveType === 'tar.gz' || archiveType === 'tar.xz') {
    const flag = archiveType === 'tar.xz' ? '-tJf' : '-tzf';
    const res = spawnSync('tar', [flag, archivePath], { encoding: 'utf8', timeout: 25_000 });
    if (res.status !== 0) {
      throw Object.assign(new Error(`Không đọc được cấu trúc archive ${path.basename(archivePath)}.`), {
        code: 'ERR_ARCHIVE_CORRUPT',
      });
    }
    listing = String(res.stdout).split(/\r?\n/).filter(Boolean);
  } else if (archiveType === 'zip') {
    if (process.platform === 'win32') {
      const psCmd = `Add-Type -AssemblyName System.IO.Compression.FileSystem; $z = [IO.Compression.ZipFile]::OpenRead('${archivePath.replace(/'/g, "''")}'); try { $z.Entries | ForEach-Object { $_.FullName } } finally { $z.Dispose() }`;
      const res = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', psCmd], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 25_000,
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
  const realRoot = fs.realpathSync(stagingDir);
  const stack = [stagingDir];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      const st = fs.lstatSync(fullPath);
      if (st.isSymbolicLink()) {
        const linkTarget = fs.readlinkSync(fullPath);
        const resolved = path.resolve(path.dirname(fullPath), linkTarget);
        const resolvedReal = fs.existsSync(resolved) ? fs.realpathSync(resolved) : resolved;
        if (resolvedReal !== realRoot && !resolvedReal.startsWith(`${realRoot}${path.sep}`)) {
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
    const args = [flag, archivePath, '-C', stagingDir];
    if (stripComponents > 0) args.push(`--strip-components=${stripComponents}`);
    if (process.platform === 'linux') args.push('--no-same-owner');
    const res = spawnSync('tar', args, { encoding: 'utf8', timeout: 120_000 });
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
      const cmd = `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${stagingDir.replace(/'/g, "''")}' -Force`;
      const res = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', cmd], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 120_000,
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

  try {
    const dlOpts = { onProgress, signal, timeoutMs };
    try {
      await downloadFileWithResume(spec.url, archivePartPath, spec.sizeBytes, dlOpts);
    } catch (primaryErr) {
      const retryableFallbackCodes = new Set([
        'ERR_NETWORK_DOWNLOAD',
        'ERR_DOWNLOAD_HTTP',
        'ERR_DOWNLOAD_TIMEOUT',
        'ERR_INCOMPLETE_DOWNLOAD',
      ]);
      if (
        typeof spec.fallbackUrl === 'string' &&
        spec.fallbackUrl.trim() &&
        retryableFallbackCodes.has(primaryErr?.code) &&
        !signal?.aborted
      ) {
        fs.rmSync(archivePartPath, { force: true });
        await downloadFileWithResume(spec.fallbackUrl, archivePartPath, spec.sizeBytes, dlOpts);
      } else {
        throw primaryErr;
      }
    }
    if (signal?.aborted) {
      throw Object.assign(new Error('Người dùng đã hủy quá trình tải runtime.'), { code: 'ERR_SETUP_CANCELLED' });
    }

    const hashes = await computeFileHashes(archivePartPath);
    if (typeof spec.sizeBytes === 'number' && hashes.sizeBytes !== spec.sizeBytes) {
      throw Object.assign(
        new Error(`Kích thước tệp ${spec.fileName} không đầy đủ (${hashes.sizeBytes} != ${spec.sizeBytes} bytes).`),
        { code: 'ERR_INCOMPLETE_DOWNLOAD' },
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
      fs.renameSync(stagingDir, altDir);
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
      return { basedir: altDir, binaryPath: finalBinary, version: spec.version, sha256: hashes.sha256, libaioCompat };
    }

    fs.renameSync(stagingDir, versionDir);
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
    return { basedir: versionDir, binaryPath: finalBinary, version: spec.version, sha256: hashes.sha256, libaioCompat };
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
