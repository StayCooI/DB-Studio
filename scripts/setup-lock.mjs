import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getProcessIdentity } from '../server/src/sandbox/instanceLock.ts';
import {
  ensurePrivateDir,
  resolveSetupLockPath,
  resolveSetupSessionDir,
  resolveSetupSessionsRoot,
  resolveSetupTempDir,
} from './user-data-paths.mjs';

const INCOMPLETE_LOCK_GRACE_MS = 10_000;
const DIR_GUARD_STALE_MS = 15_000;
const GUARD_TIMEOUT_MS = 8_000;

function sleepSync(ms) {
  const arr = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(arr, 0, 0, ms);
}

function isSetupCapableProcess(command) {
  if (!command) return true;
  return /\b(node|tsx|bash|sh|zsh|powershell|pwsh|vitest)\b/i.test(command);
}

function safeReadJson(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function inspectSetupLockFile(lockPath) {
  let stat;
  try {
    stat = fs.lstatSync(lockPath);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { exists: false, meta: null, stat: null, corrupt: false, nonRegularFile: false };
    }
    throw err;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return { exists: true, meta: null, stat, corrupt: true, nonRegularFile: true };
  }
  const parsed = safeReadJson(lockPath);
  if (!parsed || typeof parsed.pid !== 'number' || !Number.isFinite(parsed.pid) || parsed.pid <= 0) {
    return { exists: true, meta: null, stat, corrupt: true, nonRegularFile: false };
  }
  return { exists: true, meta: parsed, stat, corrupt: false, nonRegularFile: false };
}

function isHolderAlive(meta, { isProcessAlive } = {}) {
  if (typeof isProcessAlive === 'function') {
    return Boolean(isProcessAlive(meta.pid, meta));
  }
  const id = getProcessIdentity(meta.pid);
  if (id.definitelyDead || !id.alive) return false;

  if (meta.processStartTime && id.startTime && meta.processStartTime !== id.startTime) {
    return false;
  }
  if (id.command && !isSetupCapableProcess(id.command)) {
    if (meta.processCommand && meta.processCommand !== id.command) {
      return false;
    }
    if (!meta.processStartTime) {
      return false;
    }
  }
  return true;
}

function safeRemoveOwnedSessionDir(userDataHome, sessionDir, { platform = process.platform } = {}) {
  if (!sessionDir || typeof sessionDir !== 'string') return;
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;
  const sessionsRoot = pathImpl.resolve(resolveSetupSessionsRoot(userDataHome, { platform }));
  const resolved = pathImpl.resolve(sessionDir);
  if (!resolved.startsWith(`${sessionsRoot}${pathImpl.sep}`)) {
    return;
  }
  fs.rmSync(resolved, { recursive: true, force: true });
  try {
    fs.rmdirSync(sessionsRoot);
  } catch {
    // Keep sessionsRoot if sibling setup sessions still exist
  }
}

export function withSetupLockGuard(userDataHome, fn, { platform = process.platform, lockPath } = {}) {
  const resolvedLockPath = lockPath || resolveSetupLockPath(userDataHome, { platform });
  const tmpBase = path.dirname(resolvedLockPath);
  ensurePrivateDir(userDataHome, { platform });
  ensurePrivateDir(tmpBase, { platform });

  const guardDir = `${resolvedLockPath}.guard.d`;
  const ownerFile = path.join(guardDir, 'owner.json');
  const deadline = Date.now() + GUARD_TIMEOUT_MS;

  while (true) {
    try {
      fs.mkdirSync(guardDir, { mode: 0o700 });
      try {
        fs.writeFileSync(ownerFile, JSON.stringify({ pid: process.pid, at: Date.now() }), { mode: 0o600 });
      } catch {
        // Secondary owner hint only
      }
      try {
        return fn(resolvedLockPath);
      } finally {
        fs.rmSync(guardDir, { recursive: true, force: true });
      }
    } catch (err) {
      if (err?.code === 'EACCES' || err?.code === 'EPERM' || err?.code === 'EROFS') {
        throw err;
      }
      if (err?.code !== 'EEXIST') throw err;
      try {
        const st = fs.lstatSync(guardDir);
        if (Date.now() - st.mtimeMs > DIR_GUARD_STALE_MS) {
          const owner = safeReadJson(ownerFile);
          const ownerDead = !owner?.pid || getProcessIdentity(owner.pid).definitelyDead;
          if (ownerDead) {
            fs.rmSync(guardDir, { recursive: true, force: true });
            continue;
          }
        }
      } catch {
        // Ignore guard stat race
      }
      if (Date.now() >= deadline) {
        const timeoutErr = new Error(
          `Một tiến trình thiết lập DB Studio khác đang giữ khóa tại "${userDataHome}". Vui lòng chờ và thử lại.`,
        );
        timeoutErr.code = 'ERR_SETUP_IN_PROGRESS';
        throw timeoutErr;
      }
      sleepSync(5);
    }
  }
}

/**
 * Inspect whether an active or currently initializing setup lock exists.
 * Fails closed on symlinks or fresh truncated/0-byte lock files within the grace window.
 */
export function inspectSetupLockState(
  userDataHome,
  {
    platform = process.platform,
    incompleteGraceMs = INCOMPLETE_LOCK_GRACE_MS,
    isProcessAlive,
    lockPath,
  } = {},
) {
  const resolvedLockPath = lockPath || resolveSetupLockPath(userDataHome, { platform });
  let current;
  try {
    current = inspectSetupLockFile(resolvedLockPath);
  } catch {
    return null;
  }
  if (!current.exists) return null;

  if (current.nonRegularFile) {
    return {
      active: true,
      corrupt: true,
      nonRegularFile: true,
      pid: null,
      component: 'unknown',
      lockPath: resolvedLockPath,
    };
  }

  if (current.corrupt) {
    const ageMs = Math.max(0, Date.now() - (current.stat?.mtimeMs ?? Date.now()));
    if (ageMs < incompleteGraceMs) {
      return {
        active: true,
        initializing: true,
        ageMs,
        pid: null,
        component: 'initializing',
        lockPath: resolvedLockPath,
      };
    }
    return null;
  }

  if (isHolderAlive(current.meta, { isProcessAlive })) {
    return {
      active: true,
      ...current.meta,
      lockPath: resolvedLockPath,
    };
  }

  return null;
}

export function cleanupSetupSession({
  userDataHome,
  lockId,
  sessionDir,
  platform = process.platform,
  isProcessAlive,
} = {}) {
  if (!userDataHome || !lockId || typeof lockId !== 'string') {
    return { cleaned: false, reason: 'UNAUTHORIZED' };
  }
  return withSetupLockGuard(
    userDataHome,
    (resolvedLockPath) => {
      const current = inspectSetupLockFile(resolvedLockPath);
      if (current.exists) {
        if (current.nonRegularFile) {
          return { cleaned: false, reason: 'UNAUTHORIZED' };
        }
        if (current.corrupt) {
          const ageMs = Math.max(0, Date.now() - (current.stat?.mtimeMs ?? Date.now()));
          if (ageMs < INCOMPLETE_LOCK_GRACE_MS) {
            return { cleaned: false, reason: 'UNAUTHORIZED' };
          }
        } else if (
          current.meta?.lockId !== lockId &&
          isHolderAlive(current.meta, { isProcessAlive })
        ) {
          return { cleaned: false, reason: 'UNAUTHORIZED' };
        } else if (current.meta?.lockId && current.meta.lockId !== lockId) {
          return { cleaned: false, reason: 'UNAUTHORIZED' };
        }
      }
      safeRemoveOwnedSessionDir(userDataHome, sessionDir, { platform });
      return { cleaned: true, reason: null };
    },
    { platform },
  );
}

/**
 * Atomic per-user setup lock protecting shared `<USER_DATA_HOME>/runtime` and setup sessions.
 * Uses directory mutex guard + exclusive O_CREAT|O_EXCL temp write + fsync + linkSync publication,
 * verifying `lockId` + `pid` ownership before releasing or cleaning up session directories.
 */
export class SetupLock {
  constructor({
    userDataHome,
    component = 'setup',
    lockPath = resolveSetupLockPath(userDataHome),
    platform = process.platform,
    isProcessAlive,
    beforePublishHook,
    incompleteGraceMs = INCOMPLETE_LOCK_GRACE_MS,
  }) {
    this.userDataHome = userDataHome;
    this.component = component;
    this.lockPath = lockPath;
    this.platform = platform;
    this.isProcessAlive = isProcessAlive;
    this.beforePublishHook = beforePublishHook;
    this.incompleteGraceMs = incompleteGraceMs;
    this.lockId = crypto.randomUUID();
    this.sessionId = `${component}-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
    this.sessionDir = resolveSetupSessionDir(userDataHome, this.sessionId, { platform });
    this.acquired = false;
  }

  #writeLockAtomically(payload) {
    const tmpPath = `${this.lockPath}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
    const fd = fs.openSync(tmpPath, 'wx', 0o600);
    try {
      fs.writeSync(fd, `${JSON.stringify(payload, null, 2)}\n`, 0, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }

    if (typeof this.beforePublishHook === 'function') {
      this.beforePublishHook(tmpPath);
    }

    try {
      try {
        fs.linkSync(tmpPath, this.lockPath);
      } catch (err) {
        if (err?.code === 'EEXIST') {
          const dupErr = new Error(
            `Một tiến trình thiết lập DB Studio khác đã chiếm khóa cài đặt tại "${this.userDataHome}".`,
          );
          dupErr.code = 'ERR_SETUP_IN_PROGRESS';
          throw dupErr;
        }
        if (err?.code === 'EXDEV' || err?.code === 'EPERM' || err?.code === 'ENOTSUP') {
          const exFd = fs.openSync(this.lockPath, 'wx', 0o600);
          try {
            fs.writeSync(exFd, `${JSON.stringify(payload, null, 2)}\n`, 0, 'utf8');
            fs.fsyncSync(exFd);
          } finally {
            fs.closeSync(exFd);
          }
        } else {
          throw err;
        }
      }
    } finally {
      fs.rmSync(tmpPath, { force: true });
    }
  }

  acquire() {
    ensurePrivateDir(this.userDataHome, { platform: this.platform });
    ensurePrivateDir(resolveSetupTempDir(this.userDataHome, { platform: this.platform }), {
      platform: this.platform,
    });

    const selfIdentity = getProcessIdentity(process.pid);
    const payload = {
      schemaVersion: 1,
      lockId: this.lockId,
      pid: process.pid,
      processStartTime: selfIdentity.startTime,
      processCommand: selfIdentity.command,
      component: this.component,
      sessionId: this.sessionId,
      sessionDir: this.sessionDir,
      startedAt: Date.now(),
      acquiredAt: new Date().toISOString(),
    };

    return withSetupLockGuard(
      this.userDataHome,
      () => {
        const current = inspectSetupLockFile(this.lockPath);
        if (current.exists) {
          if (current.nonRegularFile) {
            const err = new Error(
              `Tệp khóa thiết lập tại "${this.lockPath}" không phải file thông thường (từ chối ghi đè).`,
            );
            err.code = 'ERR_SETUP_IN_PROGRESS';
            err.holder = { corrupt: true, nonRegularFile: true };
            throw err;
          }

          if (current.corrupt) {
            const ageMs = Math.max(0, Date.now() - (current.stat?.mtimeMs ?? Date.now()));
            if (ageMs < this.incompleteGraceMs) {
              const initErr = new Error(
                `Một tiến trình thiết lập khác đang khởi tạo khóa cài đặt tại "${this.userDataHome}". Vui lòng chờ giây lát rồi thử lại.`,
              );
              initErr.code = 'ERR_SETUP_IN_PROGRESS';
              initErr.holder = { initializing: true, ageMs };
              throw initErr;
            }
          } else if (current.meta && isHolderAlive(current.meta, { isProcessAlive: this.isProcessAlive })) {
            const busyErr = new Error(
              `Tiến trình setup khác (PID ${current.meta.pid}) đang cài đặt ${current.meta.component ?? 'runtime'}.`,
            );
            busyErr.code = 'ERR_SETUP_IN_PROGRESS';
            busyErr.holder = current.meta;
            throw busyErr;
          }

          // Confirmed dead or expired corrupt lock: atomically reclaim lock & dead holder's own sessionDir
          const staleBackup = `${this.lockPath}.stale.${crypto.randomBytes(6).toString('hex')}`;
          try {
            fs.renameSync(this.lockPath, staleBackup);
            fs.rmSync(staleBackup, { force: true });
          } catch (err) {
            if (err?.code !== 'ENOENT') throw err;
          }
          if (current.meta?.sessionDir) {
            safeRemoveOwnedSessionDir(this.userDataHome, current.meta.sessionDir, {
              platform: this.platform,
            });
          }
        }

        ensurePrivateDir(resolveSetupSessionsRoot(this.userDataHome, { platform: this.platform }), {
          platform: this.platform,
        });
        ensurePrivateDir(this.sessionDir, { platform: this.platform });
        try {
          this.#writeLockAtomically(payload);
        } catch (err) {
          safeRemoveOwnedSessionDir(this.userDataHome, this.sessionDir, { platform: this.platform });
          throw err;
        }
        this.acquired = true;
        return payload;
      },
      { platform: this.platform, lockPath: this.lockPath },
    );
  }

  verifyOwnership() {
    if (!this.acquired) return false;
    const current = inspectSetupLockFile(this.lockPath);
    if (!current.exists || current.corrupt || !current.meta) return false;
    return current.meta.lockId === this.lockId && current.meta.pid === process.pid;
  }

  release() {
    if (!this.acquired) return { released: false, reason: 'NOT_ACQUIRED' };
    this.acquired = false;
    try {
      return withSetupLockGuard(
        this.userDataHome,
        () => {
          const current = inspectSetupLockFile(this.lockPath);
          const owned =
            current.exists &&
            !current.corrupt &&
            current.meta?.lockId === this.lockId &&
            current.meta?.pid === process.pid;
          if (!owned) {
            return { released: false, reason: 'OWNERSHIP_MISMATCH' };
          }
          fs.rmSync(this.lockPath, { force: true });
          safeRemoveOwnedSessionDir(this.userDataHome, this.sessionDir, { platform: this.platform });
          return { released: true, reason: null };
        },
        { platform: this.platform, lockPath: this.lockPath },
      );
    } catch {
      return { released: false, reason: 'RELEASE_ERROR' };
    }
  }
}
