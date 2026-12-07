import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ProfileLock, detectActiveLegacyProfileUsage } from '../scripts/profile-lock.mjs';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const profileLockModuleUrl = new URL('../scripts/profile-lock.mjs', import.meta.url).href;

function runWorkerAcquire(userDataHome, releaseFile, workerId = 'w0', maxHoldMs = 25_000) {
  const script = `
    import fs from 'node:fs';
    import { ProfileLock } from ${JSON.stringify(profileLockModuleUrl)};
    const lock = new ProfileLock({
      userDataHome: ${JSON.stringify(userDataHome)},
      ownerMeta: { version: '1.0.0', workerId: ${JSON.stringify(workerId)} },
    });
    const releaseFile = ${JSON.stringify(releaseFile)};
    try {
      const meta = lock.acquire();
      process.stdout.write(JSON.stringify({ status: 'ACQUIRED', lockId: meta.lockId, pid: meta.pid }) + '\\n');
      const deadline = Date.now() + ${maxHoldMs};
      while (!fs.existsSync(releaseFile) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      lock.release();
      process.exit(0);
    } catch (err) {
      process.stdout.write(JSON.stringify({ status: 'REJECTED', code: err?.code ?? null, holder: err?.holder ?? null, message: err?.message ?? '' }) + '\\n');
      process.exit(2);
    }
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    cwd: projectRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  let outcomeSettled = false;
  let resolveOutcome;
  const waitForOutcome = new Promise((resolve) => {
    resolveOutcome = (val) => {
      if (outcomeSettled) return;
      outcomeSettled = true;
      resolve(val);
    };
  });
  child.stdout.on('data', (c) => {
    stdout += c.toString();
    if (!outcomeSettled && stdout.includes('\n')) {
      const firstLine = stdout.trim().split('\n').filter(Boolean).pop();
      if (firstLine) {
        try {
          resolveOutcome(JSON.parse(firstLine));
        } catch {}
      }
    }
  });
  child.stderr.on('data', (c) => { stderr += c.toString(); });
  const promise = new Promise((resolve) => {
    child.once('close', (code) => {
      const line = stdout.trim().split('\n').filter(Boolean).pop();
      let parsed = null;
      if (line) {
        try { parsed = JSON.parse(line); } catch {}
      }
      resolveOutcome(parsed);
      resolve({ code, parsed, stdout, stderr });
    });
  });
  return { child, promise, waitForOutcome };
}

test('WP3 — Concurrent multi-process ProfileLock startup yields strictly 1 winner and N-1 clean conflicts', async () => {
  const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'wp3-race-'));
  const releaseFile = path.join(tmpHome, 'release.signal');
  let workers = [];
  try {
    const N = process.platform === 'win32' ? 5 : 8;
    workers = Array.from({ length: N }, (_, idx) => runWorkerAcquire(tmpHome, releaseFile, `worker-${idx}`));
    await Promise.all(workers.map((w) => w.waitForOutcome));
    await fs.writeFile(releaseFile, '1', 'utf8');
    const results = await Promise.all(workers.map((w) => w.promise));
    const acquired = results.filter((r) => r.parsed?.status === 'ACQUIRED');
    const rejected = results.filter((r) => r.parsed?.status === 'REJECTED');

    assert.equal(acquired.length, 1, `Expected strictly 1 lock winner, got ${acquired.length}: ${JSON.stringify(results)}`);
    assert.equal(rejected.length, N - 1);
    for (const rej of rejected) {
      assert.equal(rej.parsed.code, 'PROFILE_LOCK_CONFLICT');
    }
  } finally {
    await fs.writeFile(releaseFile, '1', 'utf8').catch(() => {});
    if (workers.length > 0) {
      await Promise.allSettled(workers.map((w) => w.promise));
    }
    await fs.rm(tmpHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('WP3 — Incomplete/0-byte or partial lock file fails closed within grace window instead of deleting active lock', async () => {
  const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'wp3-incomplete-'));
  const lockPath = path.join(tmpHome, 'profile.lock.json');
  try {
    // 1. Fresh 0-byte file (classic half-written open('wx') crash/race state)
    await fs.writeFile(lockPath, '', { mode: 0o600 });
    const lock = new ProfileLock({ userDataHome: tmpHome, incompleteGraceMs: 10_000 });
    assert.throws(
      () => lock.acquire(),
      (err) => err?.code === 'PROFILE_LOCK_CONFLICT' && err?.holder?.initializing === true,
    );
    // File MUST NOT be unlinked prematurely
    const stat = await fs.lstat(lockPath);
    assert.equal(stat.isFile(), true);

    // 2. Fresh truncated JSON file
    await fs.writeFile(lockPath, '{"lockId":"abc","pid":', { mode: 0o600 });
    assert.throws(
      () => lock.acquire(),
      (err) => err?.code === 'PROFILE_LOCK_CONFLICT' && err?.holder?.initializing === true,
    );

    // 3. Ancient expired corrupt file (> 10s old) can be atomically reclaimed
    const oldTime = new Date(Date.now() - 25_000);
    await fs.utimes(lockPath, oldTime, oldTime);
    const meta = lock.acquire();
    assert.equal(meta.pid, process.pid);
    lock.release();
  } finally {
    await fs.rm(tmpHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('WP3 — Recovers dead stale lock, handles PID reuse cleanly, and rejects live owner + non-owner release', async () => {
  const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'wp3-lifecycle-'));
  const lockPath = path.join(tmpHome, 'profile.lock.json');
  let liveChild = null;
  try {
    // Stale dead PID lock
    await fs.writeFile(
      lockPath,
      JSON.stringify({ lockId: 'dead-lock-id', pid: 999999, version: '1.0.0' }),
    );
    const lockA = new ProfileLock({ userDataHome: tmpHome, ownerMeta: { version: '1.0.0' } });
    const metaA = lockA.acquire();
    assert.equal(metaA.pid, process.pid);

    // Forged non-owner ProfileLock trying to release() MUST NOT unlink lockA's file
    const lockImpostor = new ProfileLock({ userDataHome: tmpHome });
    lockImpostor.acquired = true;
    lockImpostor.release();
    assert.equal(fsSync.existsSync(lockPath), true);

    lockA.release();
    assert.equal(fsSync.existsSync(lockPath), false);

    // Spawn real OS child process and test live lock rejection vs PID-reuse stale recovery
    liveChild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], {
      stdio: 'ignore',
    });
    const childPid = liveChild.pid;
    assert.ok(childPid && childPid > 0);

    // Case 1: PID reuse simulation (same live OS PID, but stale lock had completely different startTime & command)
    await fs.writeFile(
      lockPath,
      JSON.stringify({
        lockId: 'old-crashed-lock',
        pid: childPid,
        processStartTime: 'Mon Jan 01 00:00:00 2020',
        processCommand: '/old/crashed/db-studio-binary',
        version: '0.9.9',
      }),
    );
    const lockAfterReuse = new ProfileLock({ userDataHome: tmpHome });
    const acquiredAfterReuse = lockAfterReuse.acquire();
    assert.equal(acquiredAfterReuse.pid, process.pid);
    lockAfterReuse.release();

    // Case 2: Live active lock on real child PID using same process identity
    await fs.writeFile(
      lockPath,
      JSON.stringify({
        lockId: 'real-live-lock',
        pid: childPid,
        version: '1.0.0',
      }),
    );
    const lockBlocked = new ProfileLock({ userDataHome: tmpHome });
    assert.throws(
      () => lockBlocked.acquire(),
      (err) => err?.code === 'PROFILE_LOCK_CONFLICT',
    );
  } finally {
    liveChild?.kill('SIGKILL');
    await fs.rm(tmpHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('WP3 — Detects active legacy instance via mysql-*/launcher.lock.json and fails on read-only permission error', async () => {
  const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'wp3-legacy-perm-'));
  let legacyChild = null;
  try {
    legacyChild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], {
      stdio: 'ignore',
    });
    const legacyMysqlDir = path.join(tmpHome, 'mysql-p33070');
    await fs.mkdir(legacyMysqlDir, { recursive: true });
    await fs.writeFile(
      path.join(legacyMysqlDir, 'launcher.lock.json'),
      JSON.stringify({ pid: legacyChild.pid, dbPort: 33070, httpPort: 3173 }),
    );

    const detected = detectActiveLegacyProfileUsage(tmpHome);
    assert.ok(detected);
    assert.equal(detected.pid, legacyChild.pid);
    assert.equal(detected.dbPort, 33070);

    const lock = new ProfileLock({ userDataHome: tmpHome });
    assert.throws(
      () => lock.acquire(),
      (err) => err?.code === 'PROFILE_LOCK_CONFLICT' && /DBSTUDIO_PREVIEW=1/.test(err.message),
    );

    // Permission denied check (non-root POSIX)
    if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0) {
      const readonlyRoot = path.join(tmpHome, 'readonly-profile');
      await fs.mkdir(readonlyRoot, { mode: 0o555 });
      const nestedHome = path.join(readonlyRoot, 'sub');
      const lockPerm = new ProfileLock({ userDataHome: nestedHome });
      assert.throws(() => lockPerm.acquire(), (err) => err?.code === 'EACCES' || err?.code === 'EPERM');
      await fs.chmod(readonlyRoot, 0o755);
    }
  } finally {
    legacyChild?.kill('SIGKILL');
    await fs.rm(tmpHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
