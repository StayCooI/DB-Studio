import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import process from 'node:process';
import { ensurePrivatePermissions } from './paths.ts';

export interface ServiceLockPayload {
  pid: number;
  lockToken: string;
  host: string;
  port: number;
  startedAt: string;
  startedAtMs?: number;
  dataDir: string;
  commandHint?: string;
  processStartTime?: string;
}

export interface ProcessIdentity {
  pid: number;
  processStartTime?: string;
  commandHint?: string;
}

export interface ProcessLockOptions {
  platform?: string;
  lockToken?: string;
  inspectProcess?: (pid: number) => ProcessIdentity | null;
  checkPidAlive?: (pid: number) => boolean;
}

type LockInspectResult =
  | { status: 'missing' }
  | { status: 'malformed'; reason: string }
  | { status: 'valid'; payload: ServiceLockPayload };

const ACTIVE_IN_PROCESS_TOKENS = new Set<string>();
const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms: number): void {
  if (ms <= 0) return;
  Atomics.wait(SLEEP_BUFFER, 0, 0, ms);
}

function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as { code?: string }).code;
    return code === 'EPERM';
  }
}

function defaultInspectProcess(pid: number, platform: string): ProcessIdentity | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    if (platform === 'linux') {
      const statRaw = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const rparen = statRaw.lastIndexOf(')');
      if (rparen === -1) return null;
      const rest = statRaw.slice(rparen + 2).trim().split(/\s+/);
      // Field 22 in /proc/<pid>/stat is index 19 after ') '
      const startTicks = rest[19];
      let cmdHint = '';
      try {
        cmdHint = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0+/g, ' ').trim();
      } catch {
        // Optional cmdline
      }
      return {
        pid,
        processStartTime: startTicks ? `linux:${startTicks}` : undefined,
        commandHint: cmdHint.slice(0, 240) || undefined,
      };
    }

    if (platform === 'darwin') {
      const out = execFileSync('ps', ['-p', String(pid), '-o', 'lstart=,command='], {
        encoding: 'utf8',
        timeout: 1200,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (!out) return null;
      // ps `lstart` outputs 5 whitespace-separated fields: e.g. "Thu Dec  3 02:10:00 2026"
      const match = /^([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s*(.*)$/.exec(
        out,
      );
      if (!match) return null;
      return {
        pid,
        processStartTime: `darwin:${match[1].replace(/\s+/g, ' ').trim()}`,
        commandHint: match[2].trim().slice(0, 240) || undefined,
      };
    }
  } catch {
    return null;
  }
  return null;
}

function inspectExistingLockFile(lockFilePath: string): LockInspectResult {
  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(lockFilePath);
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === 'ENOENT') {
      return { status: 'missing' };
    }
    return { status: 'malformed', reason: `Không thể đọc trạng thái tệp khóa (${code ?? 'ERR'}).` };
  }

  if (lstat.isSymbolicLink() || !lstat.isFile()) {
    return { status: 'malformed', reason: 'Tệp khóa không phải tệp thông thường (symlink hoặc thư mục).' };
  }

  let raw: string;
  try {
    raw = fs.readFileSync(lockFilePath, 'utf8');
  } catch (err) {
    const code = (err as { code?: string }).code;
    return { status: 'malformed', reason: `Không thể đọc nội dung tệp khóa (${code ?? 'ERR'}).` };
  }

  if (!raw.trim()) {
    return { status: 'malformed', reason: 'Tệp khóa rỗng hoặc bị ghi dở dang.' };
  }

  let parsed: Partial<ServiceLockPayload>;
  try {
    parsed = JSON.parse(raw) as Partial<ServiceLockPayload>;
  } catch {
    return { status: 'malformed', reason: 'Tệp khóa bị lỗi định dạng JSON hoặc bị cắt cụt.' };
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    typeof parsed.pid !== 'number' ||
    !Number.isInteger(parsed.pid) ||
    parsed.pid <= 0 ||
    typeof parsed.lockToken !== 'string' ||
    !parsed.lockToken.trim() ||
    typeof parsed.host !== 'string' ||
    typeof parsed.port !== 'number' ||
    !Number.isFinite(parsed.port) ||
    typeof parsed.startedAt !== 'string' ||
    !parsed.startedAt
  ) {
    return {
      status: 'malformed',
      reason: 'Tệp khóa thiếu trường xác minh quyền sở hữu (pid/lockToken/startedAt).',
    };
  }

  return {
    status: 'valid',
    payload: {
      pid: parsed.pid,
      lockToken: parsed.lockToken,
      host: parsed.host,
      port: parsed.port,
      startedAt: parsed.startedAt,
      startedAtMs: typeof parsed.startedAtMs === 'number' ? parsed.startedAtMs : undefined,
      dataDir: typeof parsed.dataDir === 'string' ? parsed.dataDir : '',
      commandHint: typeof parsed.commandHint === 'string' ? parsed.commandHint : undefined,
      processStartTime:
        typeof parsed.processStartTime === 'string' ? parsed.processStartTime : undefined,
    },
  };
}

function publishStagingFileAtomically(
  stagingPath: string,
  targetPath: string,
  jsonContent: string,
  platform: string,
): void {
  const fd = fs.openSync(stagingPath, 'wx', 0o600);
  try {
    fs.writeSync(fd, jsonContent, 0, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }

  try {
    try {
      // Atomic link guarantees readers never observe an empty or half-written lock file
      fs.linkSync(stagingPath, targetPath);
    } catch (linkErr) {
      const code = (linkErr as { code?: string }).code;
      if (code === 'EEXIST') {
        throw linkErr;
      }
      if (code === 'EPERM' || code === 'EXDEV' || code === 'ENOTSUP' || code === 'ENOSYS') {
        const directFd = fs.openSync(targetPath, 'wx', 0o600);
        try {
          fs.writeSync(directFd, jsonContent, 0, 'utf8');
          fs.fsyncSync(directFd);
        } finally {
          fs.closeSync(directFd);
        }
      } else {
        throw linkErr;
      }
    }
    ensurePrivatePermissions(targetPath, 0o600, platform);
  } finally {
    try {
      fs.unlinkSync(stagingPath);
    } catch {
      // Ignore cleanup errors
    }
  }
}

export class ProcessLock {
  private readonly lockFilePath: string;
  private readonly mutexDirPath: string;
  private readonly platform: string;
  readonly lockToken: string;
  private readonly inspectProcessFn: (pid: number) => ProcessIdentity | null;
  private readonly isPidAliveFn: (pid: number) => boolean;
  private acquired = false;

  constructor(lockFilePath: string, platformOrOptions: string | ProcessLockOptions = process.platform) {
    this.lockFilePath = lockFilePath;
    this.mutexDirPath = `${lockFilePath}.mutex`;
    if (typeof platformOrOptions === 'string') {
      this.platform = platformOrOptions;
      this.lockToken = crypto.randomUUID();
      this.inspectProcessFn = (pid) => defaultInspectProcess(pid, this.platform);
      this.isPidAliveFn = defaultIsPidAlive;
    } else {
      this.platform = platformOrOptions.platform ?? process.platform;
      this.lockToken = platformOrOptions.lockToken ?? crypto.randomUUID();
      this.inspectProcessFn =
        platformOrOptions.inspectProcess ?? ((pid) => defaultInspectProcess(pid, this.platform));
      this.isPidAliveFn = platformOrOptions.checkPidAlive ?? defaultIsPidAlive;
    }
  }

  private withAcquireMutex<T>(fn: () => T, timeoutMs = 3000): T {
    const deadline = Date.now() + timeoutMs;
    const ownerFile = `${this.mutexDirPath}/owner.json`;

    while (true) {
      let created = false;
      try {
        fs.mkdirSync(this.mutexDirPath, { recursive: false, mode: 0o700 });
        created = true;
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code !== 'EEXIST') {
          throw err;
        }
      }

      if (created) {
        try {
          const ownerTmp = `${this.mutexDirPath}/owner.${this.lockToken}.tmp`;
          fs.writeFileSync(
            ownerTmp,
            JSON.stringify({
              pid: process.pid,
              token: this.lockToken,
              createdAt: Date.now(),
            }),
            { encoding: 'utf8', mode: 0o600, flag: 'wx' },
          );
          fs.renameSync(ownerTmp, ownerFile);
          return fn();
        } finally {
          try {
            fs.rmSync(this.mutexDirPath, { recursive: true, force: true });
          } catch {
            // Best-effort mutex release
          }
        }
      }

      // Check whether existing mutex holder died mid-critical-section
      try {
        const rawOwner = fs.readFileSync(ownerFile, 'utf8');
        const owner = JSON.parse(rawOwner) as {
          pid?: number;
          token?: string;
          createdAt?: number;
        };
        if (
          typeof owner.pid === 'number' &&
          owner.pid > 0 &&
          typeof owner.token === 'string' &&
          owner.token &&
          !this.isPidAliveFn(owner.pid)
        ) {
          const reapMarker = `${this.mutexDirPath}/reap.${owner.token}.lock`;
          try {
            const fd = fs.openSync(reapMarker, 'wx', 0o600);
            fs.closeSync(fd);
            // Re-verify inside the same directory that owner.json still matches the dead token
            const verifiedOwnerRaw = fs.readFileSync(ownerFile, 'utf8');
            const verifiedOwner = JSON.parse(verifiedOwnerRaw) as { token?: string };
            if (verifiedOwner.token === owner.token) {
              fs.rmSync(this.mutexDirPath, { recursive: true, force: true });
              continue;
            }
          } catch {
            // Another process is reaping or holder replaced the mutex cleanly
          }
        }
      } catch {
        // owner.json may still be initializing or mutex just released
      }

      if (Date.now() >= deadline) {
        throw new Error(
          'Hết thời gian chờ đồng bộ khóa tiến trình Local Data Service (mutex timeout). Hãy kiểm tra các tiến trình đang chạy và thử lại.',
        );
      }
      sleepSync(12);
    }
  }

  private evaluateLockStaleness(existing: ServiceLockPayload): { stale: boolean; reason?: string } {
    if (existing.pid === process.pid) {
      if (ACTIVE_IN_PROCESS_TOKENS.has(existing.lockToken)) {
        return {
          stale: false,
          reason: `Local Data Service đã đang chạy trong tiến trình hiện tại (PID ${existing.pid}, ${existing.host}:${existing.port}).`,
        };
      }
      // Prior dead instance happened to have the same OS PID before our launch
      return { stale: true };
    }

    if (!this.isPidAliveFn(existing.pid)) {
      return { stale: true };
    }

    // PID is alive: verify process identity against recorded processStartTime when available
    const liveInfo = this.inspectProcessFn(existing.pid);
    if (
      liveInfo?.processStartTime &&
      existing.processStartTime &&
      liveInfo.processStartTime !== existing.processStartTime &&
      (!existing.commandHint || liveInfo.commandHint !== existing.commandHint)
    ) {
      return { stale: true };
    }

    const reuseHint =
      liveInfo?.commandHint && existing.commandHint && liveInfo.commandHint !== existing.commandHint
        ? ` Phát hiện khả năng PID ${existing.pid} đang được dùng bởi tiến trình khác ("${liveInfo.commandHint}"), không tự động ghi đè để bảo vệ SQLite.`
        : '';

    return {
      stale: false,
      reason: `Local Data Service đã đang chạy hoặc không thể xác minh quyền sở hữu PID ${existing.pid} (${existing.host}:${existing.port}).${reuseHint} Dừng tiến trình cũ trước khi mở tiến trình mới để bảo toàn SQLite.`,
    };
  }

  acquire(meta: { host: string; port: number; dataDir: string }): void {
    const selfIdentity = this.inspectProcessFn(process.pid);
    const now = Date.now();
    const payload: ServiceLockPayload = {
      pid: process.pid,
      lockToken: this.lockToken,
      startedAt: new Date(now).toISOString(),
      startedAtMs: now,
      commandHint:
        selfIdentity?.commandHint ??
        process.argv.slice(0, 3).join(' ').slice(0, 240),
      processStartTime: selfIdentity?.processStartTime,
      ...meta,
    };
    const jsonText = JSON.stringify(payload, null, 2);

    this.withAcquireMutex(() => {
      const inspected = inspectExistingLockFile(this.lockFilePath);

      if (inspected.status === 'malformed') {
        // Fail closed: never unlink malformed/truncated/unverifiable locks on timeout
        throw new Error(
          `Tệp khóa tiến trình "${this.lockFilePath}" bị hỏng hoặc không thể xác minh quyền sở hữu (${inspected.reason}). Không tự động xóa để tránh ghi đè dữ liệu; hãy đảm bảo không có dịch vụ nào khác đang chạy trước khi xử lý thủ công.`,
        );
      }

      if (inspected.status === 'valid') {
        if (
          inspected.payload.lockToken === this.lockToken &&
          inspected.payload.pid === process.pid
        ) {
          ACTIVE_IN_PROCESS_TOKENS.add(this.lockToken);
          this.acquired = true;
          return;
        }

        const evalResult = this.evaluateLockStaleness(inspected.payload);
        if (!evalResult.stale) {
          throw new Error(evalResult.reason);
        }

        // Safe to reclaim stale lock exclusively inside acquire mutex
        const staleToken = inspected.payload.lockToken;
        const recheck = inspectExistingLockFile(this.lockFilePath);
        if (recheck.status !== 'valid' || recheck.payload.lockToken !== staleToken) {
          throw new Error('Trạng thái tệp khóa thay đổi ngoài ý muốn trong khi thu hồi khóa cũ.');
        }
        fs.unlinkSync(this.lockFilePath);
      }

      const stagingPath = `${this.lockFilePath}.${this.lockToken}.tmp`;
      publishStagingFileAtomically(stagingPath, this.lockFilePath, jsonText, this.platform);

      const verified = inspectExistingLockFile(this.lockFilePath);
      if (
        verified.status !== 'valid' ||
        verified.payload.lockToken !== this.lockToken ||
        verified.payload.pid !== process.pid
      ) {
        throw new Error('Không thể xác minh quyền sở hữu khóa tiến trình sau khi tạo.');
      }

      ACTIVE_IN_PROCESS_TOKENS.add(this.lockToken);
      this.acquired = true;
    });
  }

  release(): void {
    if (!this.acquired) return;
    const tokenToRelease = this.lockToken;
    this.acquired = false;
    ACTIVE_IN_PROCESS_TOKENS.delete(tokenToRelease);
    try {
      this.withAcquireMutex(() => {
        const current = inspectExistingLockFile(this.lockFilePath);
        if (current.status !== 'valid') {
          // Fail closed: never delete missing/malformed/unreadable lock files
          return;
        }
        if (current.payload.lockToken !== tokenToRelease || current.payload.pid !== process.pid) {
          // Never delete a lock owned by a newer holder
          return;
        }
        fs.unlinkSync(this.lockFilePath);
      }, 600);
    } catch {
      // Ignore cleanup contention during shutdown
    }
  }
}
