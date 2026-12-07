import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
export const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const helper = fileURLToPath(new URL('../../../scripts/windows-platform.ps1', import.meta.url));

export function windowsHelperArgs(action: string): string[] {
  return ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, action];
}

export const WINDOWS_HELPER_TIMEOUT_MS = 35_000;

export function runWindowsHelper(action: string, env: Record<string, string>): string {
  try {
    return execFileSync(powershell, windowsHelperArgs(action), {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: WINDOWS_HELPER_TIMEOUT_MS,
      env: { ...process.env, ...env },
    }).trim();
  } catch {
    throw new Error(`Windows không xác nhận được thao tác ${action} của DB Studio.`);
  }
}

export function checkWindowsDirectory(dir: string, create = false): void {
  runWindowsHelper(create ? 'CreateDirectory' : 'CheckDirectory', { DBSTUDIO_WIN_PATH: dir });
}

export function checkWindowsTree(dir: string): void {
  runWindowsHelper('CheckTree', { DBSTUDIO_WIN_PATH: dir });
}

export function mysqlWindowsPath(dir: string): string {
  if (/^[\x20-\x7e]+$/.test(dir)) return dir;
  try {
    const alias = runWindowsHelper('MysqlPath', { DBSTUDIO_WIN_PATH: dir });
    if (fs.realpathSync.native(alias).toLowerCase() === dir.toLowerCase()) return alias;
  } catch {
    // Fail closed before a legacy MySQL code page can reinterpret the path.
  }
  throw new Error('Đường dẫn MySQL cần ký tự ASCII hoặc bí danh NTFS tương ứng trên máy này.');
}

export function getWindowsProcessIdentity(pid: number): {
  alive: boolean;
  definitelyDead: boolean;
  startTime: string | null;
  command: string | null;
} {
  try {
    const info = JSON.parse(runWindowsHelper('Process', { DBSTUDIO_WIN_PID: String(pid) }));
    if (info === null) return { alive: false, definitelyDead: true, startTime: null, command: null };
    if (typeof info.startTime === 'string' && typeof info.command === 'string') {
      return { alive: true, definitelyDead: false, ...info };
    }
  } catch {
    // An unavailable or inaccessible process query is not proof of exit.
  }
  return { alive: true, definitelyDead: false, startTime: null, command: null };
}

export function parseWindowsListeners(output: string): { address: string; port: number; pid: number }[] {
  const listeners = [];
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^\s*TCP\s+(\S+):(\d+)\s+(?:0\.0\.0\.0|\[::\]|\*):0\s+\S.*?\s+(\d+)\s*$/);
    if (match) listeners.push({ address: match[1], port: Number(match[2]), pid: Number(match[3]) });
  }
  return listeners;
}

function readWindowsListeners() {
  const output = execFileSync(path.join(systemRoot, 'System32', 'netstat.exe'), ['-ano'], {
    windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 8000,
  });
  return parseWindowsListeners(output);
}

export function assertWindowsPortsFree(ports: number[]): void {
  const collision = readWindowsListeners().find(({ port }) => ports.includes(port));
  if (collision) throw new Error(`Cổng ${collision.port} đang được sử dụng. DB Studio đã dừng khởi động.`);
}

export function assertWindowsListener(pid: number, port: number): void {
  const listeners = readWindowsListeners().filter((entry) => entry.port === port);
  if (listeners.length !== 1 || listeners[0].address !== '127.0.0.1' || listeners[0].pid !== pid) {
    throw new Error('Không xác minh được tiến trình con đang lắng nghe MySQL trên loopback.');
  }
}
