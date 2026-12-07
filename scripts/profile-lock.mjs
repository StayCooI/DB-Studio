import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getProcessIdentity, runWithKernelGuardLock } from '../server/src/sandbox/instanceLock.ts';
import { ensurePrivateDir, resolveProfileLockPath } from './user-data-paths.mjs';

export const SUPPORTED_STORAGE_SCHEMA_VERSION = 8;
export const SUPPORTED_BACKUP_SCHEMA_VERSION = 2;

const PERL_BIN = '/usr/bin/perl';
const INCOMPLETE_LOCK_GRACE_MS = 10_000;
const DIR_GUARD_STALE_MS = 15_000;

function sleepSync(ms) {
  const arr = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(arr, 0, 0, ms);
}

function isNodeOrStudioCommand(command) {
  if (!command) return false;
  return /\b(node|tsx|vitest|release-launcher)\b/i.test(command);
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

function inspectLockFile(lockPath) {
  let stat;
  try {
    stat = fs.lstatSync(lockPath);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { exists: false, meta: null, stat: null, corrupt: false };
    }
    throw err;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return { exists: true, meta: null, stat, corrupt: true, nonRegularFile: true };
  }
  const parsed = safeReadJson(lockPath);
  if (!parsed || typeof parsed.lockId !== 'string' || typeof parsed.pid !== 'number') {
    return { exists: true, meta: null, stat, corrupt: true, nonRegularFile: false };
  }
  return { exists: true, meta: parsed, stat, corrupt: false };
}

export function detectActiveLegacyProfileUsage(userDataHome, { isProcessAlive } = {}) {
  let entries;
  try {
    entries = fs.readdirSync(userDataHome, { withFileTypes: true });
  } catch {
    return null;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('mysql-')) continue;
    const mysqlDir = path.join(userDataHome, entry.name);
    for (const lockName of ['launcher.lock.json', 'runner.lock.json']) {
      const candidateLock = path.join(mysqlDir, lockName);
      const parsed = safeReadJson(candidateLock);
      if (!parsed || typeof parsed.pid !== 'number') continue;

      let alive = false;
      if (typeof isProcessAlive === 'function') {
        alive = Boolean(isProcessAlive(parsed.pid, parsed));
      } else {
        const id = getProcessIdentity(parsed.pid);
        if (!id.definitelyDead && id.alive) {
          if (parsed.processStartTime && id.startTime && parsed.processStartTime !== id.startTime) {
            alive = false;
          } else if (id.command && !isNodeOrStudioCommand(id.command)) {
            alive = false;
          } else {
            alive = true;
          }
        }
      }

      if (alive) {
        return {
          pid: parsed.pid,
          version: 'legacy (chưa có profile.lock.json)',
          dbPort: typeof parsed.dbPort === 'number' ? parsed.dbPort : null,
          runnerPort: typeof parsed.httpPort === 'number' ? parsed.httpPort : null,
          lockFile: candidateLock,
        };
      }
    }
  }
  return null;
}

export function checkProfileCompatibility(userDataHome, {
  supportedStorageSchemaVersion = SUPPORTED_STORAGE_SCHEMA_VERSION,
  supportedBackupSchemaVersion = SUPPORTED_BACKUP_SCHEMA_VERSION,
} = {}) {
  const progressDir = path.join(userDataHome, 'progress');
  const meta = safeReadJson(path.join(progressDir, 'profile-meta.json'));
  if (meta) {
    if (
      typeof meta.lastStorageSchemaVersion === 'number' &&
      meta.lastStorageSchemaVersion > supportedStorageSchemaVersion
    ) {
      const err = new Error(
        `Hồ sơ dữ liệu này đã được nâng cấp lên schema v${meta.lastStorageSchemaVersion} bởi DB Studio mới hơn (phiên bản hiện tại chỉ hỗ trợ <= v${supportedStorageSchemaVersion}). Không cho phép hạ cấp trực tiếp gây hỏng dữ liệu.`,
      );
      err.code = 'ERR_INCOMPATIBLE_SCHEMA';
      throw err;
    }
    if (
      typeof meta.lastBackupSchemaVersion === 'number' &&
      meta.lastBackupSchemaVersion > supportedBackupSchemaVersion
    ) {
      const err = new Error(
        `Hồ sơ dữ liệu này yêu cầu backup schema v${meta.lastBackupSchemaVersion} (> v${supportedBackupSchemaVersion}). Hãy mở bằng phiên bản DB Studio mới hơn.`,
      );
      err.code = 'ERR_INCOMPATIBLE_SCHEMA';
      throw err;
    }
  }

  const primary = safeReadJson(path.join(progressDir, 'user-progress.json'));
  if (
    primary &&
    typeof primary.schemaVersion === 'number' &&
    primary.schemaVersion > supportedBackupSchemaVersion
  ) {
    const err = new Error(
      `Tệp user-progress.json dùng schema v${primary.schemaVersion} mới hơn phiên bản này (<= v${supportedBackupSchemaVersion}). Không thể mở trực tiếp để tránh ghi đè dữ liệu mới.`,
    );
    err.code = 'ERR_INCOMPATIBLE_SCHEMA';
    throw err;
  }

  return meta;
}

export class ProfileLock {
  constructor({
    userDataHome,
    lockPath = resolveProfileLockPath(userDataHome),
    ownerMeta = {},
    platform = process.platform,
    isProcessAlive,
    beforePublishHook,
    incompleteGraceMs = INCOMPLETE_LOCK_GRACE_MS,
  }) {
    this.userDataHome = userDataHome;
    this.lockPath = lockPath;
    this.platform = platform;
    this.isProcessAlive = isProcessAlive;
    this.beforePublishHook = beforePublishHook;
    this.incompleteGraceMs = incompleteGraceMs;
    this.lockId = crypto.randomUUID();
    this.ownerMeta = ownerMeta;
    this.acquired = false;
  }

  #withDirSpinGuard(fn) {
    const guardDir = `${this.lockPath}.guard.d`;
    const ownerFile = path.join(guardDir, 'owner.json');
    const deadlineMs = Date.now() + 8000;
    while (true) {
      try {
        fs.mkdirSync(guardDir, { mode: 0o700 });
        try {
          fs.writeFileSync(ownerFile, JSON.stringify({ pid: process.pid, at: Date.now() }), { mode: 0o600 });
        } catch {
          // ignore secondary metadata write failure
        }
        try {
          return fn();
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
          // ignore stat race
        }
        if (Date.now() >= deadlineMs) {
          const timeoutErr = new Error(
            `Không thể giành khóa bảo vệ thư mục hồ sơ dữ liệu tại "${this.userDataHome}" (dir guard timeout).`,
          );
          timeoutErr.code = 'PROFILE_LOCK_GUARD_TIMEOUT';
          throw timeoutErr;
        }
        sleepSync(5);
      }
    }
  }

  #withKernelGuardLock(fn) {
    ensurePrivateDir(path.dirname(this.lockPath), { platform: this.platform });
    const windows = this.platform === 'win32';

    if (!windows && !fs.existsSync(PERL_BIN)) {
      return this.#withDirSpinGuard(fn);
    }

    return runWithKernelGuardLock(
      {
        kind: 'profile',
        lockPath: this.lockPath,
        mutexPrefix: 'Global\\DBStudio-Profile-',
        platform: this.platform,
        onGuardError: (code, message, diagnostics) => {
          const err = new Error(message);
          err.code = code;
          err.guardDiagnostics = diagnostics;
          return err;
        },
      },
      fn,
    );
  }

  #checkHolderAlive(existingMeta) {
    if (typeof this.isProcessAlive === 'function') {
      return Boolean(this.isProcessAlive(existingMeta.pid, existingMeta));
    }
    const id = getProcessIdentity(existingMeta.pid);
    if (id.definitelyDead || !id.alive) return false;

    // Missing OS startTime cannot prove PID wasn't reused; fail closed.
    if (existingMeta.processStartTime && id.startTime && existingMeta.processStartTime !== id.startTime) {
      // PID was reused by a different process since lock was written (e.g. crash + OS PID wrap)
      return false;
    }
    if (id.command && !isNodeOrStudioCommand(id.command)) {
      // Non-Node/DBStudio process reclaimed same PID without startTime match -> stale lock
      if (existingMeta.processCommand && existingMeta.processCommand !== id.command) {
        return false;
      }
    }
    return true;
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
      // Atomic exclusive hard-link ensures lockPath is never observed half-written or overwritten silently
      fs.linkSync(tmpPath, this.lockPath);
    } finally {
      fs.rmSync(tmpPath, { force: true });
    }
  }

  acquire() {
    ensurePrivateDir(this.userDataHome, { platform: this.platform });
    checkProfileCompatibility(this.userDataHome);

    const selfIdentity = getProcessIdentity(process.pid);
    const payload = {
      lockId: this.lockId,
      pid: process.pid,
      processStartTime: selfIdentity.startTime,
      processCommand: selfIdentity.command,
      acquiredAt: new Date().toISOString(),
      ...this.ownerMeta,
    };

    return this.#withKernelGuardLock(() => {
      const current = inspectLockFile(this.lockPath);
      if (current.exists) {
        if (current.nonRegularFile) {
          const err = new Error(
            `Tệp khóa hồ sơ tại "${this.lockPath}" không phải file thông thường. Từ chối tự động xóa để bảo toàn dữ liệu.`,
          );
          err.code = 'PROFILE_LOCK_CONFLICT';
          err.holder = { corrupt: true, nonRegularFile: true };
          throw err;
        }

        if (current.corrupt) {
          const ageMs = Math.max(0, Date.now() - (current.stat?.mtimeMs ?? Date.now()));
          // NEVER unlink an incomplete/initializing lock file within the grace window
          if (ageMs < this.incompleteGraceMs) {
            const initErr = new Error(
              `Một launcher DB Studio khác đang khởi tạo tệp khóa hồ sơ tại "${this.userDataHome}". Vui lòng chờ và thử lại.`,
            );
            initErr.code = 'PROFILE_LOCK_CONFLICT';
            initErr.holder = { initializing: true, ageMs };
            throw initErr;
          }
        } else if (current.meta && this.#checkHolderAlive(current.meta)) {
          const conflictErr = new Error(
            `Một launcher DB Studio khác (PID ${current.meta.pid}, v${current.meta.version ?? 'unknown'}${current.meta.url ? ` tại ${current.meta.url}` : ''}) đang sử dụng hồ sơ dữ liệu tại "${this.userDataHome}".`,
          );
          conflictErr.code = 'PROFILE_LOCK_CONFLICT';
          conflictErr.holder = current.meta;
          throw conflictErr;
        }

        // Reclaim confirmed stale or expired corrupt lock atomically while holding guard
        const staleBackup = `${this.lockPath}.stale.${crypto.randomBytes(6).toString('hex')}`;
        try {
          fs.renameSync(this.lockPath, staleBackup);
          fs.rmSync(staleBackup, { force: true });
        } catch (err) {
          if (err?.code !== 'ENOENT') throw err;
        }
      }

      const legacyHolder = detectActiveLegacyProfileUsage(this.userDataHome, {
        isProcessAlive: this.isProcessAlive,
      });
      if (legacyHolder) {
        const legacyErr = new Error(
          `Phát hiện phiên bản DB Studio cũ đang chạy (PID ${legacyHolder.pid}, khóa ${legacyHolder.lockFile}) trên cùng hồ sơ dữ liệu "${this.userDataHome}". Hãy đóng bản cũ bằng Ctrl+C trước khi mở bản mới, hoặc chạy bản xem thử cô lập với DBSTUDIO_PREVIEW=1.`,
        );
        legacyErr.code = 'PROFILE_LOCK_CONFLICT';
        legacyErr.holder = legacyHolder;
        throw legacyErr;
      }

      this.#writeLockAtomically(payload);
      this.acquired = true;
      return payload;
    });
  }

  release() {
    if (!this.acquired) return;
    this.acquired = false;
    try {
      this.#withKernelGuardLock(() => {
        const current = inspectLockFile(this.lockPath);
        if (
          current.exists &&
          !current.corrupt &&
          current.meta?.lockId === this.lockId &&
          current.meta?.pid === process.pid
        ) {
          fs.rmSync(this.lockPath, { force: true });
        }
      });
    } catch {
      // Ignore cleanup errors during shutdown
    }
  }
}
