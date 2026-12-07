import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MYSQL_RELEASE_MIN_PORT = 33074;
export const MYSQL_RELEASE_MAX_PORT = 33089;

function pickPathImpl(targetPath, platform = process.platform) {
  if (platform === 'win32' || (typeof targetPath === 'string' && /^[A-Za-z]:[\\/]/.test(targetPath))) {
    return path.win32;
  }
  return path.posix;
}

/**
 * Resolve the OS-standard, version-independent DB Studio user data home.
 * Keeps user progress and MySQL data outside any extracted release bundle directory.
 * Preview mode (`DBSTUDIO_PREVIEW=1`) resolves an isolated side-by-side preview directory
 * unless an explicit `DBSTUDIO_DATA_HOME` override is given.
 */
export function resolveUserDataHome({
  env = process.env,
  platform = process.platform,
  homeDir = os.homedir(),
} = {}) {
  const customHome = typeof env?.DBSTUDIO_DATA_HOME === 'string' ? env.DBSTUDIO_DATA_HOME.trim() : '';
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;

  if (customHome) {
    return pathImpl.resolve(customHome);
  }

  if (!homeDir || !String(homeDir).trim()) {
    throw new Error('Không xác định được thư mục người dùng để lưu dữ liệu DB Studio.');
  }

  const isPreview = env?.DBSTUDIO_PREVIEW === '1';

  if (platform === 'win32') {
    const localAppData = typeof env?.LOCALAPPDATA === 'string' ? env.LOCALAPPDATA.trim() : '';
    const baseDir = localAppData || pathImpl.join(homeDir, 'AppData', 'Local');
    return pathImpl.join(baseDir, isPreview ? 'DB Studio Preview' : 'DB Studio');
  }

  if (platform === 'darwin') {
    return pathImpl.join(
      homeDir,
      'Library',
      'Application Support',
      isPreview ? 'DB Studio Preview' : 'DB Studio',
    );
  }

  const xdgDataHome = typeof env?.XDG_DATA_HOME === 'string' ? env.XDG_DATA_HOME.trim() : '';
  const linuxBase = xdgDataHome ? pathImpl.resolve(xdgDataHome) : pathImpl.join(homeDir, '.local', 'share');
  return pathImpl.join(linuxBase, isPreview ? 'db-studio-preview' : 'db-studio');
}

export function resolveProgressDir(userDataHome, { platform = process.platform } = {}) {
  const pathImpl = pickPathImpl(userDataHome, platform);
  return pathImpl.join(userDataHome, 'progress');
}

export function resolvePersonalDocsDir(userDataHome, { platform = process.platform } = {}) {
  const pathImpl = pickPathImpl(userDataHome, platform);
  return pathImpl.join(userDataHome, 'personal-docs');
}

export function resolveProfileLockPath(userDataHome, { platform = process.platform } = {}) {
  const pathImpl = pickPathImpl(userDataHome, platform);
  return pathImpl.join(userDataHome, 'profile.lock.json');
}

export function resolveRuntimeDir(userDataHome, { platform = process.platform } = {}) {
  const pathImpl = pickPathImpl(userDataHome, platform);
  return pathImpl.join(userDataHome, 'runtime');
}

export function resolveManagedNodeDir(userDataHome, { platform = process.platform } = {}) {
  const pathImpl = pickPathImpl(userDataHome, platform);
  return pathImpl.join(userDataHome, 'runtime', 'node');
}

export function resolveManagedMysqlDir(userDataHome, { platform = process.platform } = {}) {
  const pathImpl = pickPathImpl(userDataHome, platform);
  return pathImpl.join(userDataHome, 'runtime', 'mysql');
}

export function resolveSetupTempDir(userDataHome, { platform = process.platform } = {}) {
  const pathImpl = pickPathImpl(userDataHome, platform);
  return pathImpl.join(userDataHome, 'tmp-setup');
}

export function resolveSetupLockPath(userDataHome, { platform = process.platform } = {}) {
  const pathImpl = pickPathImpl(userDataHome, platform);
  return pathImpl.join(resolveSetupTempDir(userDataHome, { platform }), 'setup.lock.json');
}

export function resolveSetupSessionsRoot(userDataHome, { platform = process.platform } = {}) {
  const pathImpl = pickPathImpl(userDataHome, platform);
  return pathImpl.join(resolveSetupTempDir(userDataHome, { platform }), 'sessions');
}

export function resolveSetupSessionDir(userDataHome, sessionId, { platform = process.platform } = {}) {
  const safeId = String(sessionId ?? '').trim();
  if (!safeId || safeId.includes('/') || safeId.includes('\\') || safeId.includes('..')) {
    throw new Error(`Invalid setup session identifier "${sessionId}".`);
  }
  const pathImpl = pickPathImpl(userDataHome, platform);
  return pathImpl.join(resolveSetupSessionsRoot(userDataHome, { platform }), safeId);
}

export function resolveSetupReceiptPath(userDataHome, { platform = process.platform } = {}) {
  const pathImpl = pickPathImpl(userDataHome, platform);
  return pathImpl.join(userDataHome, 'runtime', 'setup-verified.json');
}

export function readManagedComponentPointer(componentDir) {
  if (!componentDir) return null;
  try {
    const raw = fs.readFileSync(path.join(componentDir, 'current.json'), 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (typeof parsed.basedir !== 'string' || typeof parsed.binaryPath !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function resolveManagedMysqlBasedir(userDataHome, { platform = process.platform, exists = fs.existsSync } = {}) {
  if (!userDataHome) return null;
  const pointer = readManagedComponentPointer(resolveManagedMysqlDir(userDataHome, { platform }));
  if (!pointer) return null;
  if (!exists(pointer.binaryPath)) return null;
  return {
    version: typeof pointer.version === 'string' ? pointer.version : null,
    basedir: pointer.basedir,
    binaryPath: pointer.binaryPath,
  };
}

export function resolveMysqlDir(userDataHome, dbPort, { platform = process.platform } = {}) {
  const portNum = Number(dbPort);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    throw new Error(`Invalid MySQL port for data directory: ${dbPort}`);
  }
  const pathImpl = pickPathImpl(userDataHome, platform);
  return pathImpl.join(userDataHome, `mysql-p${portNum}`);
}

function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function isMysqlLockBusy(mysqlDir) {
  const lockPath = path.join(mysqlDir, 'launcher.lock.json');
  try {
    if (!fs.existsSync(lockPath)) return false;
    const raw = fs.readFileSync(lockPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.pid === 'number') {
      return isPidAlive(parsed.pid);
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Scan userDataHome for existing per-port MySQL directories (`mysql-p<port>`) in the
 * release port range (`33074..33089`) that have initialized data/instance metadata and are
 * not currently held by another live launcher process.
 */
export function readExistingMysqlPortHint(
  userDataHome,
  { minPort = MYSQL_RELEASE_MIN_PORT, maxPort = MYSQL_RELEASE_MAX_PORT } = {},
) {
  if (!userDataHome) return null;
  let entries;
  try {
    entries = fs.readdirSync(userDataHome, { withFileTypes: true });
  } catch {
    return null;
  }

  const candidates = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const match = /^mysql-p(\d+)$/.exec(entry.name);
    if (!match) continue;
    const port = Number(match[1]);
    if (!Number.isInteger(port) || port < minPort || port > maxPort) continue;

    const candidateDir = path.join(userDataHome, entry.name);
    const hasInstance = fs.existsSync(path.join(candidateDir, 'instance.json'));
    const hasData = fs.existsSync(path.join(candidateDir, 'data'));
    if (!hasInstance && !hasData) continue;
    if (isMysqlLockBusy(candidateDir)) continue;

    let mtimeMs = 0;
    try {
      mtimeMs = fs.statSync(candidateDir).mtimeMs;
    } catch {
      mtimeMs = 0;
    }
    candidates.push({ port, mtimeMs });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => (b.mtimeMs - a.mtimeMs) || (a.port - b.port));
  return candidates[0].port;
}

/**
 * Create a private user-owned directory (`0o700` on POSIX) and refuse symlinks.
 */
export function ensurePrivateDir(dirPath, { platform = process.platform } = {}) {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(dirPath);
  if (stat.isSymbolicLink()) {
    throw new Error(`Không chấp nhận thư mục dạng symlink: ${dirPath}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`Đường dẫn không phải thư mục hợp lệ: ${dirPath}`);
  }
  if (platform !== 'win32') {
    const mode = stat.mode & 0o777;
    if (mode !== 0o700) {
      fs.chmodSync(dirPath, 0o700);
    }
  }
  return dirPath;
}

function tryRealpath(targetPath, realpathFn = fs.realpathSync) {
  try {
    return realpathFn(targetPath);
  } catch {
    return targetPath;
  }
}

/**
 * Resolve MySQL 8.4 installation base directory and `mysqld` binary path across macOS,
 * Windows, and Linux (`MYSQL_BASEDIR` override -> managed DB Studio runtime -> system paths).
 */
export function resolveMysqlBasedirAndBin({
  env = process.env,
  platform = process.platform,
  userDataHome,
  exists = fs.existsSync,
  realpath = fs.realpathSync,
} = {}) {
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;
  const customBase = typeof env?.MYSQL_BASEDIR === 'string' ? env.MYSQL_BASEDIR.trim() : '';
  const resolvedHome =
    userDataHome ??
    (env?.DBSTUDIO_USER_DATA_HOME && env.DBSTUDIO_USER_DATA_HOME.trim()
      ? env.DBSTUDIO_USER_DATA_HOME.trim()
      : undefined);

  if (customBase) {
    const basedir = tryRealpath(customBase, realpath);
    if (platform === 'win32') {
      return { basedir, mysqldBin: pathImpl.join(basedir, 'bin', 'mysqld.exe') };
    }
    if (platform === 'linux') {
      const binCand = pathImpl.join(basedir, 'bin', 'mysqld');
      const sbinCand = pathImpl.join(basedir, 'sbin', 'mysqld');
      return { basedir, mysqldBin: exists(binCand) ? binCand : (exists(sbinCand) ? sbinCand : binCand) };
    }
    return { basedir, mysqldBin: pathImpl.join(basedir, 'bin', 'mysqld') };
  }

  if (resolvedHome) {
    const managed = resolveManagedMysqlBasedir(resolvedHome, { platform, exists });
    if (managed) {
      const basedir = tryRealpath(managed.basedir, realpath);
      const binName = platform === 'win32' ? 'mysqld.exe' : 'mysqld';
      const cand = pathImpl.join(basedir, 'bin', binName);
      return { basedir, mysqldBin: exists(cand) ? cand : tryRealpath(managed.binaryPath, realpath) };
    }
  }

  const disableSystemDiscovery =
    env?.DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY === '1' ||
    env?.DBSTUDIO_DISABLE_SYSTEM_MYSQL_DISCOVERY === '1';

  if (platform === 'win32') {
    const prog = env?.ProgramW6432 || env?.ProgramFiles || '';
    const baseRaw = disableSystemDiscovery
      ? ''
      : (prog ? pathImpl.join(prog, 'MySQL', 'MySQL Server 8.4') : 'C:\\Program Files\\MySQL\\MySQL Server 8.4');
    const basedir = baseRaw ? tryRealpath(baseRaw, realpath) : '';
    return {
      basedir,
      mysqldBin: basedir ? pathImpl.join(basedir, 'bin', 'mysqld.exe') : '',
    };
  }

  if (platform === 'linux') {
    if (!disableSystemDiscovery) {
      if (exists('/usr/local/mysql/bin/mysqld')) {
        const basedir = tryRealpath('/usr/local/mysql', realpath);
        return { basedir, mysqldBin: pathImpl.join(basedir, 'bin', 'mysqld') };
      }
      if (exists('/usr/sbin/mysqld')) {
        const basedir = tryRealpath('/usr', realpath);
        return { basedir, mysqldBin: pathImpl.join(basedir, 'sbin', 'mysqld') };
      }
      if (exists('/usr/bin/mysqld')) {
        const basedir = tryRealpath('/usr', realpath);
        return { basedir, mysqldBin: pathImpl.join(basedir, 'bin', 'mysqld') };
      }
    }
    const basedir = disableSystemDiscovery ? '' : tryRealpath('/usr/local/mysql', realpath);
    return {
      basedir,
      mysqldBin: basedir ? pathImpl.join(basedir, 'bin', 'mysqld') : '',
    };
  }

  const baseRaw = disableSystemDiscovery ? '' : '/usr/local/mysql';
  const basedir = baseRaw ? tryRealpath(baseRaw, realpath) : '';
  return {
    basedir,
    mysqldBin: basedir ? pathImpl.join(basedir, 'bin', 'mysqld') : '',
  };
}
