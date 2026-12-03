import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = process.env.DBSTUDIO_APP_ROOT
  ? path.resolve(process.env.DBSTUDIO_APP_ROOT)
  : path.basename(__dirname) === 'app'
    ? path.resolve(__dirname, '..')
    : path.resolve(__dirname, '..', '..');

export const DATA_DIR_FOLDER_NAME = 'DBStudio';
export const SQLITE_FILENAME = 'learning-data.sqlite';
export const BACKUPS_FOLDER_NAME = 'backups';
export const LOGS_FOLDER_NAME = 'logs';
export const LOCK_FILENAME = 'service.lock.json';

export interface DataPaths {
  platform: string;
  dataDir: string;
  dbFilePath: string;
  backupsDir: string;
  logsDir: string;
  lockFilePath: string;
  isOverride: boolean;
}

export interface ResolveDataDirOptions {
  platform?: string;
  env?: Record<string, string | undefined>;
  homeDir?: string;
  explicitOverride?: string;
}

function isInsideForbiddenProjectDirectory(candidate: string, repoRoot: string): boolean {
  const normalizedCandidate = path.resolve(candidate);
  const forbiddenDirs = [
    path.resolve(repoRoot, 'dist'),
    path.resolve(repoRoot, 'public'),
    path.resolve(repoRoot, 'materials'),
    path.resolve(repoRoot, 'src'),
  ];
  return forbiddenDirs.some(
    (dir) =>
      normalizedCandidate === dir || normalizedCandidate.startsWith(`${dir}${path.sep}`),
  );
}

/**
 * Resolves the OS-independent persistent DBStudio data directory:
 * - macOS: ~/Library/Application Support/DBStudio
 * - Windows: %LOCALAPPDATA%\DBStudio (fallback %USERPROFILE%\AppData\Local\DBStudio)
 * - Linux: $XDG_DATA_HOME/DBStudio (fallback ~/.local/share/DBStudio)
 * Supports explicit override / DBSTUDIO_DATA_DIR for dev and automated tests.
 */
export function resolveDataPaths(options: ResolveDataDirOptions = {}): DataPaths {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;

  const override = (options.explicitOverride ?? env.DBSTUDIO_DATA_DIR ?? '').trim();
  let dataDir: string;
  let isOverride = false;

  if (override) {
    isOverride = true;
    dataDir = pathImpl.isAbsolute(override)
      ? pathImpl.resolve(override)
      : pathImpl.resolve(process.cwd(), override);
  } else {
    if (env.VITEST || env.NODE_ENV === 'test') {
      throw new Error(
        'Safety guard: automated tests must provide explicitOverride or DBSTUDIO_DATA_DIR and never touch the real user DBStudio directory.',
      );
    }

    if (platform === 'darwin') {
      dataDir = pathImpl.join(homeDir, 'Library', 'Application Support', DATA_DIR_FOLDER_NAME);
    } else if (platform === 'win32') {
      const localAppData = env.LOCALAPPDATA?.trim();
      const base =
        localAppData && localAppData.length > 0
          ? localAppData
          : pathImpl.join(homeDir, 'AppData', 'Local');
      dataDir = pathImpl.join(base, DATA_DIR_FOLDER_NAME);
    } else {
      const xdgDataHome = env.XDG_DATA_HOME?.trim();
      const base =
        xdgDataHome && xdgDataHome.length > 0
          ? xdgDataHome
          : pathImpl.join(homeDir, '.local', 'share');
      dataDir = pathImpl.join(base, DATA_DIR_FOLDER_NAME);
    }
  }

  if (platform === process.platform && isInsideForbiddenProjectDirectory(dataDir, REPO_ROOT)) {
    throw new Error(
      `Security block: dataDir "${dataDir}" cannot live inside dist/, public/, materials/, or src/.`,
    );
  }

  return {
    platform,
    dataDir,
    dbFilePath: pathImpl.join(dataDir, SQLITE_FILENAME),
    backupsDir: pathImpl.join(dataDir, BACKUPS_FOLDER_NAME),
    logsDir: pathImpl.join(dataDir, LOGS_FOLDER_NAME),
    lockFilePath: pathImpl.join(dataDir, LOCK_FILENAME),
    isOverride,
  };
}

export function ensurePrivatePermissions(targetPath: string, mode: number, platform = process.platform): void {
  if (platform === 'win32') return;
  try {
    fs.chmodSync(targetPath, mode);
  } catch {
    // Best-effort on filesystems without POSIX chmod support
  }
}

export function ensureDataDirectories(paths: DataPaths): void {
  for (const dir of [paths.dataDir, paths.backupsDir, paths.logsDir]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    ensurePrivatePermissions(dir, 0o700, paths.platform);
  }
}
