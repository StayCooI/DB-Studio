import fs from 'node:fs';
import path from 'node:path';
import type { QueryOptions } from 'mysql2';
import { checkWindowsDirectory } from '../platform/windows.ts';
import { getProcessIdentity } from '../sandbox/instanceLock.ts';

const mysqlRealpath = process.platform === 'win32' ? fs.realpathSync.native : fs.realpathSync;

export const IDENTITY_QUERY: QueryOptions = {
  sql: 'SELECT @@global.server_uuid AS uuid, @@global.datadir AS datadir, @@global.pid_file AS pidFile, @@global.socket AS socket, @@global.port AS port, @@global.skip_networking AS socketOnly',
  timeout: 1500,
};

export interface MysqlIdentity {
  uuid: string;
  dataDir: string;
  pidFile: string;
  port: number;
  socket: string | null;
  pid: number;
  socketOnly?: true;
}

export function statWithoutLink(file: string): fs.Stats | undefined {
  try {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) throw new Error(`Đường dẫn MySQL ${file} là liên kết tượng trưng.`);
    return stat;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

// macOS system temp directories can themselves have aliases such as /var or /tmp.
export function canonicalLocalDir(dir: string): string {
  const stat = statWithoutLink(dir);
  if (stat && !stat.isDirectory()) throw new Error(`Thư mục MySQL không hợp lệ: ${dir}`);
  if (stat) return mysqlRealpath(dir);
  return path.join(canonicalLocalDir(path.dirname(dir)), path.basename(dir));
}

export function assertSafeMysqlDir(localDir: string, installedData?: string): void {
  const windows = process.platform === 'win32';
  const compare = (value: string) => windows ? value.toLowerCase() : value;
  const systemDirs = [...(windows ? [] : ['/usr/local/mysql/data']), ...(installedData ? [installedData] : [])];
  for (const dir of systemDirs) {
    const canonical = compare(fs.existsSync(dir) ? mysqlRealpath(dir) : dir);
    if (compare(localDir) === canonical || compare(localDir).startsWith(canonical + path.sep) ||
        compare(path.join(localDir, 'data')) === canonical) {
      throw new Error('Thư mục DB Studio trùng thư mục dữ liệu MySQL hệ thống.');
    }
  }
  const stat = statWithoutLink(localDir);
  if (windows) {
    if (stat) checkWindowsDirectory(localDir);
  } else if (stat && (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o022))) {
    throw new Error('Thư mục MySQL DB Studio phải thuộc người dùng hiện tại và chỉ chủ sở hữu được ghi.');
  }
}

export function readDataUuid(dataDir: string): string {
  const file = path.join(dataDir, 'auto.cnf');
  if (!statWithoutLink(file)?.isFile()) throw new Error('Không tìm thấy định danh MySQL trong auto.cnf.');
  const uuid = fs.readFileSync(file, 'utf8').match(/^server-uuid\s*=\s*([0-9a-f-]{36})\s*$/mi)?.[1];
  if (!uuid) throw new Error('Định danh MySQL trong auto.cnf không hợp lệ.');
  return uuid;
}

export function readMysqlInstance(localDir: string, port: number) {
  const dataDir = path.join(localDir, 'data');
  const instanceFile = path.join(localDir, 'instance.json');
  if (!statWithoutLink(dataDir)?.isDirectory() || mysqlRealpath(dataDir) !== dataDir ||
      !statWithoutLink(instanceFile)?.isFile()) {
    throw new Error('Thiếu thư mục dữ liệu hoặc định danh MySQL DB Studio.');
  }
  const instance = JSON.parse(fs.readFileSync(instanceFile, 'utf8'));
  const uuid = readDataUuid(dataDir);
  // Earlier DB Studio instances recorded the data path but did not record the server UUID.
  if (!/^dbstudio-inst-[0-9a-f]{24}$/.test(instance.instanceId) ||
      instance.host !== '127.0.0.1' || instance.port !== port ||
      (process.platform === 'win32' && (instance.platform !== 'win32' || instance.serverUuid !== uuid)) ||
      typeof instance.datadir !== 'string' || mysqlRealpath(instance.datadir) !== dataDir ||
      (instance.serverUuid !== undefined && instance.serverUuid !== uuid)) {
    throw new Error('Định danh MySQL DB Studio không khớp với thư mục dữ liệu hoặc cổng.');
  }
  return { uuid, dataDir };
}

export function assertMysqlIdentity(rows: unknown, expected: MysqlIdentity): void {
  const row = Array.isArray(rows) ? rows[0] : undefined;
  if (!row || row.uuid !== expected.uuid ||
      Number(row.socketOnly) !== Number(Boolean(expected.socketOnly)) ||
      (!expected.socketOnly && Number(row.port) !== expected.port) ||
      typeof row.datadir !== 'string' || mysqlRealpath(row.datadir) !== expected.dataDir ||
      (expected.socket === null
        ? typeof row.pidFile !== 'string' || mysqlRealpath(row.pidFile) !== expected.pidFile
        : row.pidFile !== expected.pidFile || row.socket !== expected.socket) ||
      !statWithoutLink(expected.pidFile)?.isFile() ||
      Number(fs.readFileSync(expected.pidFile, 'utf8').trim()) !== expected.pid) {
    throw new Error('MySQL đang kết nối không phải instance DB Studio dự kiến.');
  }
}

export function readMysqlRuntime(localDir: string, port: number) {
  const { dataDir, uuid } = readMysqlInstance(localDir, port);
  const runtimeFile = path.join(localDir, 'mysqld-runtime.json');
  if (!statWithoutLink(runtimeFile)?.isFile()) throw new Error('Thiếu thông tin tiến trình MySQL DB Studio.');
  const runtime = JSON.parse(fs.readFileSync(runtimeFile, 'utf8'));
  return { ...validateMysqlProcess(runtime), dataDir, uuid, port, pidFile: path.join(localDir, 'mysqld.pid') };
}

export function validateMysqlProcess(runtime: { pid: number; startTime: string; command: string; socket: string | null }) {
  if (!Number.isSafeInteger(runtime.pid) || runtime.pid <= 0) {
    throw new Error('PID MySQL DB Studio không hợp lệ.');
  }
  if (process.platform === 'win32') {
    if (runtime.socket !== null || typeof runtime.command !== 'string' ||
        path.basename(runtime.command).toLowerCase() !== 'mysqld.exe') {
      throw new Error('Executable MySQL DB Studio trên Windows không hợp lệ.');
    }
  } else {
    if (typeof runtime.socket !== 'string' || !path.isAbsolute(runtime.socket) ||
        !statWithoutLink(runtime.socket)?.isSocket()) {
      throw new Error('Socket MySQL DB Studio không hợp lệ.');
    }
    const socketDir = statWithoutLink(path.dirname(runtime.socket));
    if (!socketDir?.isDirectory() || socketDir.uid !== process.getuid?.() || (socketDir.mode & 0o077)) {
      throw new Error('Socket MySQL không ở trong thư mục riêng của người dùng hiện tại.');
    }
  }
  const proc = getProcessIdentity(runtime.pid);
  if (!proc.startTime || proc.startTime !== runtime.startTime || !proc.command ||
      proc.command !== runtime.command) {
    throw new Error('Không xác minh được tiến trình MySQL DB Studio.');
  }
  return runtime;
}
