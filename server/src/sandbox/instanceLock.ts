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

export type GuardFailureReason =
  | 'helper_unavailable'
  | 'spawn_failed'
  | 'premature_exit'
  | 'mutex_timeout'
  | 'startup_timeout';

export type GuardMutexResult =
  | 'unknown'
  | 'created'
  | 'acquired'
  | 'abandoned'
  | 'timeout'
  | 'error';

export interface GuardCleanupSummary {
  readyRemoved: boolean;
  releasedRemoved: boolean;
  statusRemoved: boolean;
  stderrRemoved: boolean;
}

export interface GuardReleaseSummary {
  signaled: boolean;
  releasedMarkerSeen: boolean;
  killed: boolean;
  elapsedMs: number;
}

export interface GuardEnvContext {
  platform: string;
  systemRootSet: boolean;
  tempSet: boolean;
  userProfileSet: boolean;
  disableSystemDiscovery: boolean;
  windowsJob: boolean;
  lockDirHasNonAscii: boolean;
  nodeVersion: string;
  helperBasename: string;
}

export interface GuardDiagnostics {
  kind: 'instance' | 'profile';
  reason: GuardFailureReason;
  phase: string;
  phaseTrail: string[];
  mutexResult: GuardMutexResult;
  readyWritten: boolean;
  childPid: number | null;
  prematureExit: boolean;
  exitCode: number | null;
  elapsedMs: number;
  timeoutMs: number;
  stderr: string;
  release: GuardReleaseSummary;
  cleanup: GuardCleanupSummary;
  envContext: GuardEnvContext;
}

export class InstanceLockError extends Error {
  readonly code: string;
  readonly holderPid: number | null;
  readonly guardDiagnostics: GuardDiagnostics | null;

  constructor(
    code: string,
    message: string,
    holderPid: number | null = null,
    guardDiagnostics: GuardDiagnostics | null = null,
  ) {
    super(message);
    this.code = code;
    this.holderPid = holderPid;
    this.guardDiagnostics = guardDiagnostics;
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
use Fcntl qw(:flock O_RDWR O_WRONLY O_CREAT O_TRUNC O_NOFOLLOW);
use POSIX qw(SIGTERM SIGINT SIGHUP sigaction);
my ($guard_path, $ready_path, $released_path, $status_path) = @ARGV;
my @phases = ();
my $write_status = sub {
  my ($p) = @_;
  return if !defined($status_path) || $status_path eq '';
  push @phases, $p if scalar(@phases) < 16;
  my $trail = join('>', @phases);
  if (length($trail) > 240) {
    $trail = substr($trail, length($trail) - 240);
  }
  # Parent pre-creates $status_path exclusively; omit O_CREAT so a deleted status file can never be recreated.
  if (sysopen(my $sf, $status_path, O_WRONLY | O_TRUNC | O_NOFOLLOW)) {
    syswrite($sf, $trail);
    close($sf);
  }
};
$write_status->('started');
sysopen(my $fh, $guard_path, O_RDWR | O_CREAT | O_NOFOLLOW, 0600) or do { $write_status->('error:open_guard'); die "open_guard: $!"; };
$write_status->('mutex_created');
flock($fh, LOCK_EX) or do { $write_status->('error:flock_guard'); die "flock_guard: $!"; };
$write_status->('wait_acquired');
my $closing = 0;
my $cleanup = sub {
  return if $closing;
  $closing = 1;
  $write_status->('releasing');
  flock($fh, LOCK_UN);
  close($fh);
  # Flush final status strictly BEFORE signaling completion via $released_path.
  $write_status->('released');
  if (sysopen(my $rel, $released_path, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0600)) {
    syswrite($rel, "1\\n");
    close($rel);
  }
};
my $sig_handler = POSIX::SigAction->new(sub {
  return if $closing;
  $cleanup->();
  exit(0);
});
sigaction(SIGTERM, $sig_handler);
sigaction(SIGINT,  $sig_handler);
sigaction(SIGHUP,  $sig_handler);
sysopen(my $rf, $ready_path, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0600) or do { $write_status->('error:open_ready'); die "open_ready: $!"; };
print {$rf} "1\\n";
close($rf);
$write_status->('ready_written');
my $buf = '';
sysread(STDIN, $buf, 1);
$cleanup->();
exit(0);
`;

function isRunnerProcessCommand(command: string | null): boolean {
  if (!command) return false;
  return /\b(node|vitest|tsx)\b/i.test(command);
}

export const WINDOWS_KERNEL_GUARD_TIMEOUT_MS = 40_000;
export const POSIX_KERNEL_GUARD_TIMEOUT_MS = 5000;

let cachedSelfProcessIdentity: { pid: number; info: ProcessIdentityInfo } | null = null;

function rememberVerifiedSelfIdentity(pid: number, info: ProcessIdentityInfo): ProcessIdentityInfo {
  if (
    pid === process.pid &&
    info.alive &&
    !info.definitelyDead &&
    typeof info.startTime === 'string' &&
    info.startTime.length > 0 &&
    typeof info.command === 'string' &&
    info.command.length > 0
  ) {
    cachedSelfProcessIdentity = { pid, info: { ...info } };
  }
  return info;
}

export function getProcessIdentity(pid: number): ProcessIdentityInfo {
  if (!Number.isInteger(pid) || pid <= 0) {
    return { alive: false, definitelyDead: true, startTime: null, command: null };
  }

  if (pid === process.pid && cachedSelfProcessIdentity?.pid === process.pid) {
    return { ...cachedSelfProcessIdentity.info };
  }

  if (process.platform === 'win32') {
    return rememberVerifiedSelfIdentity(pid, getWindowsProcessIdentity(pid));
  }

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
    return rememberVerifiedSelfIdentity(pid, { alive: true, definitelyDead: false, startTime, command });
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

export function sanitizeGuardStderr(raw: string, maxLen = 400): string {
  if (!raw || typeof raw !== 'string') return '';
  let text = raw
    .split('\0')
    .join('')
    .replace(/\r?\n+/g, ' ')
    .replace(/(https?:\/\/)([^/\s@]+)@/gi, '$1***@')
    .replace(/\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer ***')
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9]{16,})\b/g, '***')
    .replace(
      /\b([A-Za-z0-9_]*(?:token|secret|password|passwd|apikey|api_key|_authToken))\s*([=:])\s*["']?([^\s;,&"'`]+)["']?/gi,
      '$1$2***',
    )
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length > maxLen) {
    text = `${text.slice(0, Math.max(0, maxLen - 3))}...`;
  }
  return text;
}

function readBoundedPlainFile(filePath: string, maxBytes: number): string {
  try {
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return '';
    const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
    const fd = fs.openSync(filePath, openFlags);
    try {
      const buf = Buffer.alloc(Math.min(maxBytes, Math.max(0, st.size || maxBytes)));
      if (buf.length === 0) return '';
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
      return buf.subarray(0, bytesRead).toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

function createOwnedPrivateDiagFile(filePath: string): number {
  const flags =
    fs.constants.O_CREAT |
    fs.constants.O_EXCL |
    fs.constants.O_WRONLY |
    (fs.constants.O_NOFOLLOW ?? 0);
  return fs.openSync(filePath, flags, 0o600);
}

function parseGuardStatusTrail(raw: string): {
  phase: string;
  phaseTrail: string[];
  mutexResult: GuardMutexResult;
  readyWritten: boolean;
  terminalError: boolean;
  waitTimeout: boolean;
} {
  const cleaned = raw.replace(/[^\x20-\x7e]/g, '').trim();
  if (!cleaned) {
    return {
      phase: 'spawning',
      phaseTrail: [],
      mutexResult: 'unknown',
      readyWritten: false,
      terminalError: false,
      waitTimeout: false,
    };
  }
  const trail = cleaned
    .split('>')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 16);
  const phase = trail[trail.length - 1] ?? 'spawning';
  let mutexResult: GuardMutexResult = 'unknown';
  if (trail.includes('wait_abandoned')) mutexResult = 'abandoned';
  else if (trail.includes('wait_acquired')) mutexResult = 'acquired';
  else if (trail.includes('wait_timeout')) mutexResult = 'timeout';
  else if (trail.some((p) => p.startsWith('error:'))) mutexResult = 'error';
  else if (trail.includes('mutex_created')) mutexResult = 'created';
  return {
    phase,
    phaseTrail: trail,
    mutexResult,
    readyWritten: trail.includes('ready_written'),
    terminalError: trail.some((p) => p.startsWith('error:')),
    waitTimeout: trail.includes('wait_timeout'),
  };
}

export function isChildPidDefinitelyDead(pid: number | undefined): boolean {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'ESRCH';
  }
}

export function formatGuardDiagnosticsSummary(diag: GuardDiagnostics): string {
  const parts = [
    `reason=${diag.reason}`,
    `phase=${diag.phase}`,
    `mutex=${diag.mutexResult}`,
    `elapsed=${diag.elapsedMs}ms/${diag.timeoutMs}ms`,
    `pid=${diag.childPid ?? 'none'}`,
    `prematureExit=${diag.prematureExit}`,
  ];
  if (diag.exitCode !== null) parts.push(`exitCode=${diag.exitCode}`);
  if (diag.phaseTrail.length > 0) parts.push(`trail=${diag.phaseTrail.join('>')}`);
  parts.push(
    `env=sr:${diag.envContext.systemRootSet ? 1 : 0},tmp:${diag.envContext.tempSet ? 1 : 0},up:${diag.envContext.userProfileSet ? 1 : 0},noSys:${diag.envContext.disableSystemDiscovery ? 1 : 0},job:${diag.envContext.windowsJob ? 1 : 0},nonAscii:${diag.envContext.lockDirHasNonAscii ? 1 : 0}`,
  );
  if (diag.stderr) parts.push(`stderr=${diag.stderr}`);
  return `[${parts.join(', ')}]`;
}

export interface KernelGuardRunOptions {
  kind: 'instance' | 'profile';
  lockPath: string;
  mutexPrefix: string;
  platform?: string;
  timeoutMs?: number;
  releaseTimeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  spawnFn?: typeof spawn;
  helperExistsFn?: (helperPath: string) => boolean;
  isPidDeadFn?: (pid: number | undefined) => boolean;
  sleepFn?: (ms: number) => void;
  nowFn?: () => number;
  onGuardError: (code: string, message: string, diagnostics: GuardDiagnostics) => Error;
  onGuardComplete?: (info: {
    phaseTrail: string[];
    mutexResult: GuardMutexResult;
    release: GuardReleaseSummary;
    cleanup: GuardCleanupSummary;
  }) => void;
}

function buildGuardEnvContext(
  lockPath: string,
  platform: string,
  env: NodeJS.ProcessEnv,
  helperBasename: string,
): GuardEnvContext {
  const lockDir = path.dirname(lockPath);
  return {
    platform,
    systemRootSet: Boolean(env.SystemRoot || env.SYSTEMROOT || env.windir),
    tempSet: Boolean(env.TEMP || env.TMP || env.TMPDIR),
    userProfileSet: Boolean(env.USERPROFILE || env.HOME),
    disableSystemDiscovery: env.DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY === '1',
    windowsJob: env.DBSTUDIO_WINDOWS_JOB === '1',
    lockDirHasNonAscii: /[^\x20-\x7e]/.test(lockDir),
    nodeVersion: process.versions.node,
    helperBasename,
  };
}

export function runWithKernelGuardLock<T>(opts: KernelGuardRunOptions, fn: () => T): T {
  const lockDir = path.dirname(opts.lockPath);
  fs.mkdirSync(lockDir, { recursive: true, mode: 0o700 });

  const platform = opts.platform ?? process.platform;
  const windows = platform === 'win32';
  const env = opts.env ?? process.env;
  const spawnFn = opts.spawnFn ?? spawn;
  const helperExistsFn = opts.helperExistsFn ?? fs.existsSync;
  const isPidDeadFn = opts.isPidDeadFn ?? isChildPidDefinitelyDead;
  const sleepFn = opts.sleepFn ?? sleepSync;
  const nowFn = opts.nowFn ?? Date.now;
  const timeoutMs =
    opts.timeoutMs ?? (windows ? WINDOWS_KERNEL_GUARD_TIMEOUT_MS : POSIX_KERNEL_GUARD_TIMEOUT_MS);
  const releaseTimeoutMs = opts.releaseTimeoutMs ?? (windows ? 2500 : 1000);
  const codePrefix = opts.kind === 'profile' ? 'PROFILE_LOCK_GUARD' : 'INSTANCE_LOCK_GUARD';
  const label = opts.kind === 'profile' ? 'hồ sơ dữ liệu' : 'instance MySQL';
  const helperBin = windows ? powershell : PERL_BIN;
  const envContext = buildGuardEnvContext(opts.lockPath, platform, env, path.basename(helperBin));
  const emptyRelease: GuardReleaseSummary = {
    signaled: false,
    releasedMarkerSeen: false,
    killed: false,
    elapsedMs: 0,
  };
  const emptyCleanup: GuardCleanupSummary = {
    readyRemoved: true,
    releasedRemoved: true,
    statusRemoved: true,
    stderrRemoved: true,
  };

  if (!helperExistsFn(helperBin)) {
    const diag: GuardDiagnostics = {
      kind: opts.kind,
      reason: 'helper_unavailable',
      phase: 'preflight',
      phaseTrail: ['preflight'],
      mutexResult: 'unknown',
      readyWritten: false,
      childPid: null,
      prematureExit: false,
      exitCode: null,
      elapsedMs: 0,
      timeoutMs,
      stderr: '',
      release: emptyRelease,
      cleanup: emptyCleanup,
      envContext,
    };
    throw opts.onGuardError(
      `${codePrefix}_UNAVAILABLE`,
      `Không tìm thấy tiến trình hỗ trợ khóa bảo vệ ${label} (${path.basename(helperBin)}) ${formatGuardDiagnosticsSummary(diag)}.`,
      diag,
    );
  }

  const guardPath = `${opts.lockPath}.guard`;
  const nonce = `${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  const readyPath = `${opts.lockPath}.ready.${nonce}`;
  const releasedPath = `${opts.lockPath}.released.${nonce}`;
  const statusPath = `${opts.lockPath}.status.${nonce}`;
  const stderrPath = `${opts.lockPath}.stderr.${nonce}`;

  const startedAt = nowFn();
  let errFd: number | null = null;
  let statusCreated = false;
  let stderrCreated = false;

  const cleanupOpts: GuardMarkerRemoveOptions = windows
    ? { windows, sleepFn, maxAttempts: 20, retryDelayMs: 25 }
    : { windows, sleepFn };

  const cleanupAll = (): GuardCleanupSummary => ({
    readyRemoved: removeGuardMarkerSafe(readyPath, cleanupOpts).removed,
    releasedRemoved: removeGuardMarkerSafe(releasedPath, cleanupOpts).removed,
    statusRemoved: statusCreated
      ? removeGuardMarkerSafe(statusPath, cleanupOpts).removed
      : true,
    stderrRemoved: stderrCreated
      ? removeGuardMarkerSafe(stderrPath, cleanupOpts).removed
      : true,
  });

  try {
    const statusFd = createOwnedPrivateDiagFile(statusPath);
    statusCreated = true;
    fs.closeSync(statusFd);
    errFd = createOwnedPrivateDiagFile(stderrPath);
    stderrCreated = true;
  } catch (err) {
    if (errFd !== null) {
      try { fs.closeSync(errFd); } catch { /* ignore */ }
      errFd = null;
    }
    const cleanup = cleanupAll();
    const diag: GuardDiagnostics = {
      kind: opts.kind,
      reason: 'spawn_failed',
      phase: 'diag_file_init',
      phaseTrail: ['diag_file_init'],
      mutexResult: 'error',
      readyWritten: false,
      childPid: null,
      prematureExit: false,
      exitCode: null,
      elapsedMs: Math.max(0, nowFn() - startedAt),
      timeoutMs,
      stderr: sanitizeGuardStderr(err instanceof Error ? err.message : String(err)),
      release: emptyRelease,
      cleanup,
      envContext,
    };
    throw opts.onGuardError(
      `${codePrefix}_UNAVAILABLE`,
      `Không thể tạo tệp chẩn đoán khóa bảo vệ ${label} ${formatGuardDiagnosticsSummary(diag)}.`,
      diag,
    );
  }

  let child: ReturnType<typeof spawn>;
  let spawnErrText = '';
  try {
    child = windows
      ? spawnFn(powershell, windowsHelperArgs('Guard'), {
          windowsHide: true,
          stdio: ['pipe', 'ignore', errFd],
          env: {
            ...env,
            DBSTUDIO_WIN_MUTEX:
              opts.mutexPrefix +
              crypto.createHash('sha256').update(guardPath.toLowerCase()).digest('hex'),
            DBSTUDIO_WIN_READY: readyPath,
            DBSTUDIO_WIN_RELEASED: releasedPath,
            DBSTUDIO_WIN_GUARD_STATUS: statusPath,
            DBSTUDIO_WIN_GUARD_STATUS_OWNED: '1',
          },
        })
      : spawnFn(PERL_BIN, ['-e', PERL_GUARD_FLOCK_SCRIPT, guardPath, readyPath, releasedPath, statusPath], {
          stdio: ['pipe', 'ignore', errFd],
          env: { ...env, PERL_SIGNALS: 'unsafe' },
        });
  } catch (err) {
    try { fs.closeSync(errFd); } catch { /* ignore */ }
    errFd = null;
    const cleanup = cleanupAll();
    const diag: GuardDiagnostics = {
      kind: opts.kind,
      reason: 'spawn_failed',
      phase: 'spawn',
      phaseTrail: ['spawn'],
      mutexResult: 'error',
      readyWritten: false,
      childPid: null,
      prematureExit: false,
      exitCode: null,
      elapsedMs: Math.max(0, nowFn() - startedAt),
      timeoutMs,
      stderr: sanitizeGuardStderr(err instanceof Error ? err.message : String(err)),
      release: emptyRelease,
      cleanup,
      envContext,
    };
    throw opts.onGuardError(
      `${codePrefix}_UNAVAILABLE`,
      `Không thể khởi chạy khóa bảo vệ ${label} ${formatGuardDiagnosticsSummary(diag)}.`,
      diag,
    );
  } finally {
    if (errFd !== null) {
      try { fs.closeSync(errFd); } catch { /* ignore */ }
      errFd = null;
    }
  }

  child.on('error', (err) => {
    spawnErrText = err?.message || String(err);
  });

  const stopGuardChild = (waitForReleased: boolean): GuardReleaseSummary => {
    const relStart = nowFn();
    let signaled = false;
    let killed = false;
    try {
      child.stdin?.destroy();
      signaled = true;
      if (!windows && waitForReleased) child.kill('SIGTERM');
    } catch {
      // ignore
    }
    if (waitForReleased) {
      const releaseWaitEnd = relStart + releaseTimeoutMs;
      while (!fs.existsSync(releasedPath) && nowFn() < releaseWaitEnd) {
        if (child.exitCode !== null || isPidDeadFn(child.pid)) break;
        sleepFn(1);
      }
    }
    const releasedMarkerSeen = fs.existsSync(releasedPath);
    if (releasedMarkerSeen && windows && child.exitCode === null && !isPidDeadFn(child.pid)) {
      // Bounded synchronous poll (no event-loop callback wait) so powershell.exe releases inherited stderr handle before cleanupAll().
      const exitWaitEnd = nowFn() + Math.min(releaseTimeoutMs, 500);
      while (child.exitCode === null && !isPidDeadFn(child.pid) && nowFn() < exitWaitEnd) {
        sleepFn(5);
      }
    }
    if (!releasedMarkerSeen && child.exitCode === null && !isPidDeadFn(child.pid)) {
      try {
        child.kill('SIGKILL');
        killed = true;
      } catch {
        // ignore
      }
      if (windows) {
        const killWaitEnd = nowFn() + 500;
        while (child.exitCode === null && !isPidDeadFn(child.pid) && nowFn() < killWaitEnd) {
          sleepFn(5);
        }
      }
    }
    return {
      signaled,
      releasedMarkerSeen,
      killed,
      elapsedMs: Math.max(0, nowFn() - relStart),
    };
  };

  if (typeof child.pid !== 'number' || child.pid <= 0) {
    const release = stopGuardChild(false);
    const stderr = sanitizeGuardStderr(spawnErrText || readBoundedPlainFile(stderrPath, 4096));
    const cleanup = cleanupAll();
    const diag: GuardDiagnostics = {
      kind: opts.kind,
      reason: 'spawn_failed',
      phase: 'spawn',
      phaseTrail: ['spawn'],
      mutexResult: 'error',
      readyWritten: false,
      childPid: null,
      prematureExit: true,
      exitCode: child.exitCode ?? null,
      elapsedMs: Math.max(0, nowFn() - startedAt),
      timeoutMs,
      stderr,
      release,
      cleanup,
      envContext,
    };
    throw opts.onGuardError(
      `${codePrefix}_UNAVAILABLE`,
      `Không thể khởi chạy tiến trình khóa bảo vệ ${label} ${formatGuardDiagnosticsSummary(diag)}.`,
      diag,
    );
  }

  const deadlineMs = startedAt + timeoutMs;
  let lastStatusRaw = '';
  let nextStatusCheckAt = startedAt + 20;

  while (!fs.existsSync(readyPath)) {
    const now = nowFn();
    let parsedStatus = parseGuardStatusTrail(lastStatusRaw);
    const shouldPollStatus = now >= nextStatusCheckAt || now >= deadlineMs || child.exitCode !== null;
    if (shouldPollStatus) {
      const fresh = readBoundedPlainFile(statusPath, 512);
      if (fresh) {
        lastStatusRaw = fresh;
        parsedStatus = parseGuardStatusTrail(lastStatusRaw);
      }
      nextStatusCheckAt = now + 25;
    }

    const pidDead = child.exitCode !== null || isPidDeadFn(child.pid);
    const statusFailed = parsedStatus.terminalError || parsedStatus.waitTimeout;
    const timedOut = now >= deadlineMs;

    if (statusFailed || pidDead || timedOut) {
      // Allow a brief flush window for outer PowerShell/Perl catch stderr when status signaled failure first.
      if (statusFailed && !pidDead) {
        const flushEnd = nowFn() + 150;
        while (child.exitCode === null && !isPidDeadFn(child.pid) && nowFn() < flushEnd) {
          sleepFn(5);
        }
      }
      // Double-check readyPath after flush window in case guard succeeded concurrently right at deadline.
      if (!statusFailed && fs.existsSync(readyPath)) {
        break;
      }

      const release = stopGuardChild(false);
      const finalStatusRaw = readBoundedPlainFile(statusPath, 512) || lastStatusRaw;
      const finalStatus = parseGuardStatusTrail(finalStatusRaw);
      const stderr = sanitizeGuardStderr(readBoundedPlainFile(stderrPath, 4096) || spawnErrText);
      const cleanup = cleanupAll();
      const elapsedMs = Math.max(0, nowFn() - startedAt);
      const isPremature = Boolean(finalStatus.terminalError || finalStatus.waitTimeout || pidDead);
      const reason: GuardFailureReason = finalStatus.waitTimeout
        ? 'mutex_timeout'
        : isPremature
          ? 'premature_exit'
          : 'startup_timeout';
      const errCode =
        reason === 'mutex_timeout' || reason === 'startup_timeout'
          ? `${codePrefix}_TIMEOUT`
          : `${codePrefix}_FAILED`;
      const diag: GuardDiagnostics = {
        kind: opts.kind,
        reason,
        phase: finalStatus.phase,
        phaseTrail: finalStatus.phaseTrail,
        mutexResult: finalStatus.mutexResult,
        readyWritten: finalStatus.readyWritten,
        childPid: child.pid ?? null,
        prematureExit: isPremature,
        exitCode: child.exitCode ?? null,
        elapsedMs,
        timeoutMs,
        stderr,
        release,
        cleanup,
        envContext,
      };
      const detail =
        reason === 'mutex_timeout'
          ? `hết thời gian chờ mutex hệ điều hành`
          : reason === 'premature_exit'
            ? `tiến trình bảo vệ thoát sớm trước khi sẵn sàng`
            : `hết thời gian chờ khởi động khóa bảo vệ (${timeoutMs}ms)`;
      throw opts.onGuardError(
        errCode,
        `Không thể giành khóa bảo vệ ${label}: ${detail} ${formatGuardDiagnosticsSummary(diag)}.`,
        diag,
      );
    }
    sleepFn(2);
  }

  try {
    return fn();
  } finally {
    const release = stopGuardChild(true);
    const finalStatus = parseGuardStatusTrail(readBoundedPlainFile(statusPath, 512) || lastStatusRaw);
    const cleanup = cleanupAll();
    opts.onGuardComplete?.({
      phaseTrail: finalStatus.phaseTrail,
      mutexResult: finalStatus.mutexResult,
      release,
      cleanup,
    });
  }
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
    return runWithKernelGuardLock(
      {
        kind: 'instance',
        lockPath: this.lockPath,
        mutexPrefix: 'Global\\DBStudio-',
        onGuardError: (code, message, diagnostics) =>
          new InstanceLockError(code, message, null, diagnostics),
      },
      fn,
    );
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
