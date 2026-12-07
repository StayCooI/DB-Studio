import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { mysqlWindowsPath } from '../server/src/platform/windows.ts';
import { resolveManagedMysqlBasedir, resolveUserDataHome } from './user-data-paths.mjs';

export function resolveWindowsMysql(env = process.env) {
  const userHome = env.DBSTUDIO_USER_DATA_HOME || resolveUserDataHome({ env, platform: 'win32' });
  const managed = resolveManagedMysqlBasedir(userHome, { platform: 'win32' });
  const disableSystemDiscovery =
    env.DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY === '1' ||
    env.DBSTUDIO_DISABLE_SYSTEM_MYSQL_DISCOVERY === '1';
  const programFiles = env.ProgramW6432 || env.ProgramFiles;
  const selected =
    env.MYSQL_BASEDIR ||
    managed?.basedir ||
    (!disableSystemDiscovery && programFiles ? path.win32.join(programFiles, 'MySQL', 'MySQL Server 8.4') : '');
  if (!selected || !path.win32.isAbsolute(selected)) {
    throw new Error('Chưa tìm thấy MySQL Server 8.4 x64 (hãy chạy setup lần đầu qua START-DB-STUDIO.cmd hoặc đặt MYSQL_BASEDIR).');
  }
  let base;
  try {
    base = fs.realpathSync.native(selected);
    const binary = path.win32.join(base, 'bin', 'mysqld.exe');
    const file = fs.openSync(binary, 'r');
    try {
      const dos = Buffer.alloc(64);
      const pe = Buffer.alloc(6);
      if (fs.readSync(file, dos, 0, dos.length, 0) !== dos.length || dos.toString('ascii', 0, 2) !== 'MZ' ||
          fs.readSync(file, pe, 0, pe.length, dos.readUInt32LE(60)) !== pe.length ||
          pe.readUInt32LE(0) !== 0x4550 || pe.readUInt16LE(4) !== 0x8664) {
        throw new Error('Invalid x64 PE header.');
      }
    } finally {
      fs.closeSync(file);
    }
    const argumentPath = mysqlWindowsPath(base);
    const version = spawnSync(path.win32.join(argumentPath, 'bin', 'mysqld.exe'), ['--no-defaults', '--version'], {
      cwd: argumentPath,
      encoding: 'utf8', windowsHide: true, timeout: 8000,
    });
    if (version.status === 0 && /\bVer\s+8\.4\.\d+\s+.+\bMySQL Community Server\b/i.test(version.stdout)) {
      return { base, argumentPath, versionOutput: version.stdout.trim(), source: env.MYSQL_BASEDIR ? 'override' : managed ? 'managed' : 'system' };
    }
  } catch {
    // Report a single prerequisite error without forwarding server output.
  }
  throw new Error(`Cần MySQL Community Server 8.4.x x64 tại ${selected}. Kiểm tra MYSQL_BASEDIR hoặc chạy lại START-DB-STUDIO.cmd.`);
}
