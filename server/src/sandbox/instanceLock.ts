import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getWindowsProcessIdentity, powershell, windowsHelperArgs } from '../platform/windows.ts';

export interface InstanceLockMetadata {
  lockOwnerId: string;
  pid: number;
  processStartTime: string | null;
  processCommand: string | null;
  dbPort: number;
  httpPort: number;
  acquiredAt: string;
}

export class InstanceLockError extends Error {
  readonly code: string;
  readonly holderPid: number | null;

  constructor(code: string, message: string, holderPid: number | null = null) {
    super(message);
    this.code = code;
    this.holderPid = holderPid;
  }
}

export type PidLivenessChecker = (pid: number) => boolean;

export interface ProcessIdentityInfo {
  alive: boolean;
  definitelyDead: boolean;
  startTime: string | null;
  command: string | null;
}

const PERL_BIN = '/usr/bin/perl';
const PERL_GUARD_FLOCK_SCRIPT = `
use strict;
use warnings;
use Fcntl qw(:flock O_RDWR O_CREAT O_NOFOLLOW);
use POSIX qw(SIGTERM SIGINT SIGHUP sigaction);
my ($guard_path, $ready_path, $released_path) = @ARGV;
sysopen(my $fh, $guard_path, O_RDWR | O_CREAT | O_NOFOLLOW, 0600) or die "open_guard: $!";
flock($fh, LOCK_EX) or die "flock_guard: $!";
my $closing = 0;
my $cleanup = sub {
  return if $closing;
  $closing = 1;
  flock($fh, LOCK_UN);
  close($fh);
  if (open(my $rel, '>', $released_path)) {
    print {$rel} "1\\n";
    close($rel);
  }
};
my $sig_handler = POSIX::SigAction->new(sub { $cleanup->(); exit(0); });
sigaction(SIGTERM, $sig_handler);
sigaction(SIGINT,  $sig_handler);
sigaction(SIGHUP,  $sig_handler);
open(my $rf, '>', $ready_path) or die "open_ready: $!";
print {$rf} "1\\n";
close($rf);
my $buf = '';
sysread(STDIN, $buf, 1);
$cleanup->();
exit(0);
`;

function isRunnerProcessCommand(command: string | null): boolean {
  if (!command) return false;
  return /\b(node|vitest|tsx)\b/i.test(command);
}

export function getProcessIdentity(pid: number): ProcessIdentityInfo {
  if (!Number.isInteger(pid) || pid <= 0) {
    return { alive: false, definitelyDead: true, startTime: null, command: null };
  }

  if (process.platform === 'win32') return getWindowsProcessIdentity(pid);

  let killOkOrEperm = true;
  try {
    process.kill(pid, 0);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') {
      return { alive: false, definitelyDead: true, startTime: null, command: null };
    }
    killOkOrEperm = true;
  }

  if (!killOkOrEperm) {
    return { alive: false, definitelyDead: true, startTime: null, command: null };
  }

  try {
    const startTime = execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], {
      encoding: 'utf8',
    }).trim();
    const command = execFileSync('ps', ['-p', String(pid), '-o', 'command='], {
      encoding: 'utf8',
    }).trim();
    if (!startTime || !command) {
      try {
        process.kill(pid, 0);
        return { alive: true, definitelyDead: false, startTime: null, command: null };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ESRCH') {
          return { alive: false, definitelyDead: true, startTime: null, command: null };
        }
        return { alive: true, definitelyDead: false, startTime: null, command: null };
      }
    }
    return { alive: true, definitelyDead: false, startTime, command };
  } catch {
    try {
      process.kill(pid, 0);
      return { alive: true, definitelyDead: false, startTime: null, command: null };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ESRCH') {
        return { alive: false, definitelyDead: true, startTime: null, command: null };
      }
      return { alive: true, definitelyDead: false, startTime: null, command: null };
    }
  }
}

export function defaultPidAliveCheck(pid: number): boolean {
  const info = getProcessIdentity(pid);
  if (info.definitelyDead) return false;
  return isRunnerProcessCommand(info.command);
}

function sleepSync(ms: number): void {
  const arr = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(arr, 0, 0, ms);
}

export interface GuardMarkerRemoveOptions {
  windows?: boolean;
  maxAttempts?: number;
  retryDelayMs?: number;
  rmSyncFn?: (targetPath: string) => void;
  sleepFn?: (ms: number) => void;
}

export function removeGuardMarkerSafe(
  markerPath: string,
  opts: GuardMarkerRemoveOptions = {},
): { removed: boolean; attempts: number; lastErrorCode: string | null } {
  const windows = opts.windows ?? process.platform === 'win32';
  const maxAttempts = opts.maxAttempts ?? (windows ? 8 : 1);
  const retryDelayMs = opts.retryDelayMs ?? 15;
  const rmSyncFn = opts.rmSyncFn ?? ((p: string) => fs.rmSync(p, { force: true }));
  const sleepFn = opts.sleepFn ?? sleepSync;

  let attempts = 0;
  let lastErrorCode: string | null = null;
  while (attempts < maxAttempts) {
    attempts += 1;
    try {
      rmSyncFn(markerPath);
      return { removed: true, attempts, lastErrorCode: null };
    } catch (err) {
      const code =
        typeof (err as NodeJS.ErrnoException)?.code === 'string'
          ? ((err as NodeJS.ErrnoException).code ?? null)
          : null;
      if (code === 'ENOENT') {
        return { removed: true, attempts, lastErrorCode: null };
      }
      lastErrorCode = code;
      const retryable = windows && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES');
      if (!retryable || attempts >= maxAttempts) {
        // Non-secret 1-byte ('1') guard marker: never mask fn()'s lock error or abort finally.
        return { removed: false, attempts, lastErrorCode };
      }
      sleepFn(retryDelayMs);
    }
  }
  return { removed: false, attempts, lastErrorCode };
}

function isValidLockMetadata(
  parsed: unknown,
  expectedDbPort: number,
): parsed is InstanceLockMetadata {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const candidate = parsed as Partial<InstanceLockMetadata>;
  if (typeof candidate.lockOwnerId !== 'string' || candidate.lockOwnerId.trim().length < 4) {
    return false;
  }
  if (
    typeof candidate.pid !== 'number' ||
    !Number.isInteger(candidate.pid) ||
    candidate.pid <= 0
  ) {
    return false;
  }
  if (typeof candidate.dbPort !== 'number' || candidate.dbPort !== expectedDbPort) {
    return false;
  }
  if (typeof candidate.acquiredAt !== 'string' || !candidate.acquiredAt.trim()) {
    return false;
  }
  return true;
}

export class InstanceLock {
  readonly lockPath: string;
  readonly ownerId: string;
  private readonly dbPort: number;
  private readonly httpPort: number;
  private readonly isPidAlive?: PidLivenessChecker;
  private readonly beforeReclaimHook?: () => void;
  private acquired = false;

  constructor(opts: {
    lockPath: string;
    dbPort: number;
    httpPort: number;
    isPidAlive?: PidLivenessChecker;
    beforeReclaimHook?: () => void;
  }) {
    this.lockPath = opts.lockPath;
    this.ownerId = crypto.randomBytes(16).toString('hex');
    this.dbPort = opts.dbPort;
    this.httpPort = opts.httpPort;
    this.isPidAlive = opts.isPidAlive;
    this.beforeReclaimHook = opts.beforeReclaimHook;
  }

  private withKernelGuardLock<T>(fn: () => T): T {
    fs.mkdirSync(path.dirname(this.lockPath), { recursive: true, mode: 0o700 });

    const windows = process.platform === 'win32';
    if (!windows && !fs.existsSync(PERL_BIN)) {
      throw new InstanceLockError(
        'INSTANCE_LOCK_GUARD_UNAVAILABLE',
        `Không tìm thấy OS flock helper (${PERL_BIN}) để bảo vệ khóa instance an toàn.`,
        null,
      );
    }

    const guardPath = `${this.lockPath}.guard`;
    const nonce = `${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
    const readyPath = `${this.lockPath}.ready.${nonce}`;
    const releasedPath = `${this.lockPath}.released.${nonce}`;

    const child = windows
      ? spawn(powershell, windowsHelperArgs('Guard'), {
        windowsHide: true,
        stdio: ['pipe', 'ignore', 'ignore'],
        env: {
          ...process.env,
          DBSTUDIO_WIN_MUTEX: 'Global\\DBStudio-' + crypto.createHash('sha256').update(guardPath.toLowerCase()).digest('hex'),
          DBSTUDIO_WIN_READY: readyPath,
          DBSTUDIO_WIN_RELEASED: releasedPath,
        },
      })
      : spawn(PERL_BIN, ['-e', PERL_GUARD_FLOCK_SCRIPT, guardPath, readyPath, releasedPath], {
        stdio: ['pipe', 'ignore', 'ignore'],
        env: { ...process.env, PERL_SIGNALS: 'unsafe' },
      });
    child.on('error', () => {});

    const deadlineMs = Date.now() + (windows ? 15000 : 5000);
    while (!fs.existsSync(readyPath)) {
      if (Date.now() >= deadlineMs) {
        try {
          child.stdin?.destroy();
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        removeGuardMarkerSafe(readyPath, { windows });
        removeGuardMarkerSafe(releasedPath, { windows });
        throw new InstanceLockError(
          'INSTANCE_LOCK_GUARD_TIMEOUT',
          'Không thể giành khóa bảo vệ instance MySQL (timeout).',
          null,
        );
      }
      sleepSync(2);
    }

    try {
      return fn();
    } finally {
      try {
        child.stdin?.destroy();
        if (!windows) child.kill('SIGTERM');
      } catch {
        // ignore
      }
      const releaseWaitEnd = Date.now() + (windows ? 2500 : 1000);
      while (!fs.existsSync(releasedPath) && Date.now() < releaseWaitEnd) {
        sleepSync(1);
      }
      if (!fs.existsSync(releasedPath)) {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
      removeGuardMarkerSafe(readyPath, { windows });
      removeGuardMarkerSafe(releasedPath, { windows });
    }
  }

  private readStrictLockFile(): {
    exists: boolean;
    meta: InstanceLockMetadata | null;
    stat: fs.Stats | null;
  } {
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(this.lockPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return { exists: false, meta: null, stat: null };
      }
      throw new InstanceLockError(
        'MALFORMED_INSTANCE_LOCK',
        `Không thể đọc trạng thái file khóa ${this.lockPath}. Hãy kiểm tra không còn backend nào đang chạy rồi xóa file khóa thủ công.`,
        null,
      );
    }

    if (!stat.isFile()) {
      throw new InstanceLockError(
        'MALFORMED_INSTANCE_LOCK',
        `File khóa ${this.lockPath} không phải regular file. Từ chối tự động xóa để bảo toàn an toàn instance.`,
        null,
      );
    }

    let raw = '';
    try {
      raw = fs.readFileSync(this.lockPath, 'utf8').trim();
    } catch {
      throw new InstanceLockError(
        'MALFORMED_INSTANCE_LOCK',
        `Không thể đọc nội dung file khóa ${this.lockPath}. Từ chối khởi động theo chế độ fail-closed.`,
        null,
      );
    }

    if (!raw) {
      throw new InstanceLockError(
        'MALFORMED_INSTANCE_LOCK',
        `File khóa ${this.lockPath} bị rỗng/hỏng. Hãy xác minh không còn SQL Runner đang chạy và xóa file khóa thủ công.`,
        null,
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new InstanceLockError(
        'MALFORMED_INSTANCE_LOCK',
        `File khóa ${this.lockPath} chứa JSON không hợp lệ. Hãy xác minh không còn SQL Runner đang chạy và xóa file khóa thủ công.`,
        null,
      );
    }

    if (!isValidLockMetadata(parsed, this.dbPort)) {
      const maybePid =
        parsed && typeof parsed === 'object' && typeof (parsed as { pid?: unknown }).pid === 'number'
          ? (parsed as { pid: number }).pid
          : null;
      throw new InstanceLockError(
        'MALFORMED_INSTANCE_LOCK',
        `File khóa ${this.lockPath} thiếu trường nhận diện hợp lệ hoặc sai dbPort. Từ chối khởi động theo chế độ fail-closed.`,
        maybePid,
      );
    }

    return { exists: true, meta: parsed, stat };
  }

  private assertCanReclaimStaleLock(existing: InstanceLockMetadata): void {
    if (this.isPidAlive) {
      if (this.isPidAlive(existing.pid)) {
        throw new InstanceLockError(
          'BACKEND_ALREADY_RUNNING',
          `Một backend SQL Runner khác (PID ${existing.pid}) đang quản lý instance MySQL ở port ${this.dbPort}.`,
          existing.pid,
        );
      }
      return;
    }

    const proc = getProcessIdentity(existing.pid);
    if (proc.definitelyDead) {
      return;
    }

    // PID exists on the OS. Verify exact process identity (fail-closed on missing identity or PID reuse).
    if (!existing.processStartTime) {
      throw new InstanceLockError(
        'INSTANCE_LOCK_IDENTITY_UNVERIFIED',
        `PID ${existing.pid} đang tồn tại nhưng file khóa không có processStartTime để xác minh chủ sở hữu. Không tự động thu hồi khóa; hãy kiểm tra tiến trình và xóa ${this.lockPath} thủ công nếu tiến trình cũ đã dừng.`,
        existing.pid,
      );
    }

    if (!proc.startTime) {
      throw new InstanceLockError(
        'INSTANCE_LOCK_IDENTITY_UNVERIFIED',
        `Không thể xác minh thời điểm khởi chạy của PID ${existing.pid} từ hệ điều hành. Từ chối ghi đè khóa theo chế độ fail-closed.`,
        existing.pid,
      );
    }

    if (proc.startTime !== existing.processStartTime || !isRunnerProcessCommand(proc.command)) {
      throw new InstanceLockError(
        'INSTANCE_LOCK_PID_REUSED',
        `PID ${existing.pid} trong file khóa đang thuộc tiến trình khác (PID reuse: "${proc.command ?? 'unknown'}"). Vì an toàn fail-closed, không tự động thu hồi ${this.lockPath}; hãy xác minh không còn SQL Runner cũ và xóa file khóa thủ công.`,
        existing.pid,
      );
    }

    throw new InstanceLockError(
      'BACKEND_ALREADY_RUNNING',
      `Một backend SQL Runner khác (PID ${existing.pid}) đang quản lý instance MySQL ở port ${this.dbPort}.`,
      existing.pid,
    );
  }

  private writeNewLockAtomic(payload: InstanceLockMetadata): void {
    const tmpPath = `${this.lockPath}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
    const fd = fs.openSync(tmpPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(payload, null, 2), 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }

    try {
      // Atomic exclusive hard-link ensures lockPath cannot already exist when newly written
      fs.linkSync(tmpPath, this.lockPath);
    } finally {
      fs.rmSync(tmpPath, { force: true });
    }
  }

  acquire(): InstanceLockMetadata {
    const selfIdentity = getProcessIdentity(process.pid);
    if (process.platform === 'win32' && (!selfIdentity.startTime || !selfIdentity.command)) {
      throw new InstanceLockError('INSTANCE_LOCK_IDENTITY_UNVERIFIED', 'Không xác minh được tiến trình đang xin khóa.');
    }
    const payload: InstanceLockMetadata = {
      lockOwnerId: this.ownerId,
      pid: process.pid,
      processStartTime: selfIdentity.startTime,
      processCommand: selfIdentity.command,
      dbPort: this.dbPort,
      httpPort: this.httpPort,
      acquiredAt: new Date().toISOString(),
    };

    if (this.acquired) {
      return payload;
    }

    return this.withKernelGuardLock(() => {
      const current = this.readStrictLockFile();
      if (current.exists && current.meta && current.stat) {
        this.assertCanReclaimStaleLock(current.meta);

        if (this.beforeReclaimHook) {
          this.beforeReclaimHook();
        }

        // Re-verify exact inode & lockOwnerId immediately before reclaiming stale lock
        const recheck = this.readStrictLockFile();
        if (
          !recheck.exists ||
          !recheck.meta ||
          !recheck.stat ||
          recheck.stat.dev !== current.stat.dev ||
          recheck.stat.ino !== current.stat.ino ||
          recheck.meta.lockOwnerId !== current.meta.lockOwnerId
        ) {
          throw new InstanceLockError(
            'INSTANCE_LOCK_CONTENTION',
            'File khóa đã thay đổi trong lúc kiểm tra thu hồi stale lock; từ chối ghi đè.',
            recheck.meta?.pid ?? null,
          );
        }

        const staleCopy = `${this.lockPath}.stale.${crypto.randomBytes(6).toString('hex')}`;
        fs.renameSync(this.lockPath, staleCopy);
        fs.rmSync(staleCopy, { force: true });
      }

      this.writeNewLockAtomic(payload);
      this.acquired = true;
      return payload;
    });
  }

  isAcquired(): boolean {
    return this.acquired;
  }

  release(): void {
    if (!this.acquired) return;
    this.acquired = false;
    try {
      this.withKernelGuardLock(() => {
        if (!fs.existsSync(this.lockPath)) return;
        const raw = fs.readFileSync(this.lockPath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<InstanceLockMetadata>;
        if (parsed.lockOwnerId === this.ownerId && parsed.pid === process.pid) {
          fs.rmSync(this.lockPath, { force: true });
        }
      });
    } catch {
      // Lock already removed or unreadable
    }
  }
}
