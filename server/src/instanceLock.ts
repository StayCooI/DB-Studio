import fs from 'node:fs';
import process from 'node:process';
import { ensurePrivatePermissions } from './paths.ts';

export interface ServiceLockPayload {
  pid: number;
  host: string;
  port: number;
  startedAt: string;
  dataDir: string;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as { code?: string }).code;
    return code === 'EPERM';
  }
}

function readExistingLock(lockFilePath: string): ServiceLockPayload | null {
  try {
    const raw = fs.readFileSync(lockFilePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<ServiceLockPayload>;
    if (typeof parsed.pid === 'number') {
      return {
        pid: parsed.pid,
        host: typeof parsed.host === 'string' ? parsed.host : '127.0.0.1',
        port: typeof parsed.port === 'number' ? parsed.port : 3101,
        startedAt: typeof parsed.startedAt === 'string' ? parsed.startedAt : '',
        dataDir: typeof parsed.dataDir === 'string' ? parsed.dataDir : '',
      };
    }
    return null;
  } catch {
    return null;
  }
}

export class ProcessLock {
  private readonly lockFilePath: string;
  private readonly platform: string;
  private acquired = false;

  constructor(lockFilePath: string, platform = process.platform) {
    this.lockFilePath = lockFilePath;
    this.platform = platform;
  }

  acquire(meta: Omit<ServiceLockPayload, 'pid' | 'startedAt'>): void {
    const payload: ServiceLockPayload = {
      pid: process.pid,
      startedAt: new Date().toISOString(),
      ...meta,
    };

    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const fd = fs.openSync(this.lockFilePath, 'wx', 0o600);
        try {
          fs.writeSync(fd, JSON.stringify(payload, null, 2));
        } finally {
          fs.closeSync(fd);
        }
        ensurePrivatePermissions(this.lockFilePath, 0o600, this.platform);
        this.acquired = true;
        return;
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code !== 'EEXIST') {
          throw err;
        }

        const existing = readExistingLock(this.lockFilePath);
        if (existing && existing.pid === process.pid) {
          this.acquired = true;
          return;
        }

        if (existing && isPidAlive(existing.pid)) {
          throw new Error(
            `Local Data Service đã đang chạy (PID ${existing.pid}, ${existing.host}:${existing.port}). Dừng tiến trình cũ trước khi mở tiến trình mới để bảo toàn SQLite.`,
          );
        }

        // Recover stale lock left behind by an abruptly terminated process
        try {
          const stat = fs.statSync(this.lockFilePath);
          if (!existing && Date.now() - stat.mtimeMs < 1500) {
            throw new Error(
              'Phát hiện lock khởi tạo đồng thời khác đang tạo lập. Thử lại sau giây lát.',
            );
          }
          fs.unlinkSync(this.lockFilePath);
        } catch (unlinkErr) {
          const uCode = (unlinkErr as { code?: string }).code;
          if (uCode !== 'ENOENT') {
            throw unlinkErr;
          }
        }
      }
    }

    throw new Error('Không thể chiếm quyền khóa đơn tiến trình cho Local Data Service.');
  }

  release(): void {
    if (!this.acquired) return;
    this.acquired = false;
    try {
      const existing = readExistingLock(this.lockFilePath);
      if (existing && existing.pid !== process.pid) {
        return;
      }
      fs.unlinkSync(this.lockFilePath);
    } catch {
      // Ignore ENOENT during shutdown cleanup
    }
  }
}
