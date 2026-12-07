import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  SetupLock,
  cleanupSetupSession,
  inspectSetupLockState,
  installManagedComponent,
  loadRuntimeManifest,
  resolveCurrentRuntimeTarget,
  resolveSystemTarBinary,
} from '../scripts/runtime-manager.mjs';
import {
  resolveProgressDir,
  resolveSetupLockPath,
  resolveSetupSessionsRoot,
  resolveSetupTempDir,
} from '../scripts/user-data-paths.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const setupLockUrl = pathToFileURL(path.join(ROOT, 'scripts/setup-lock.mjs')).href;
const runtimeMgrUrl = pathToFileURL(path.join(ROOT, 'scripts/runtime-manager.mjs')).href;

function runLockAcquireWorker(userDataHome, releaseFile, workerId = 'w0', maxHoldMs = 25_000) {
  const script = `
      import fs from 'node:fs';
      import { SetupLock } from ${JSON.stringify(setupLockUrl)};
      const lock = new SetupLock({ userDataHome: ${JSON.stringify(userDataHome)}, component: 'node' });
      const releaseFile = ${JSON.stringify(releaseFile)};
      try {
        const meta = lock.acquire();
        process.stdout.write(JSON.stringify({ status: 'ACQUIRED', lockId: meta.lockId, pid: meta.pid, workerId: ${JSON.stringify(workerId)} }) + '\\n');
        const deadline = Date.now() + ${maxHoldMs};
        while (!fs.existsSync(releaseFile) && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 25));
        }
        const rel = lock.release();
        process.stdout.write(JSON.stringify({ status: 'RELEASED', released: rel.released }) + '\\n');
        process.exit(0);
      } catch (err) {
        process.stdout.write(JSON.stringify({ status: 'REJECTED', code: err?.code ?? null, holder: err?.holder ?? null, workerId: ${JSON.stringify(workerId)} }) + '\\n');
        process.exit(2);
      }
    `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    cwd: ROOT,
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
      const firstLine = stdout.trim().split('\n').filter(Boolean)[0];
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
      const lines = stdout.trim().split('\n').filter(Boolean);
      let first = null;
      let last = null;
      try { first = lines[0] ? JSON.parse(lines[0]) : null; } catch {}
      try { last = lines[lines.length - 1] ? JSON.parse(lines[lines.length - 1]) : null; } catch {}
      resolveOutcome(first);
      resolve({ code, first, last, stdout, stderr });
    });
  });
  return { child, promise, waitForOutcome };
}

function runInstallWorker(userDataHome, manifestPath, target, { onClose } = {}) {
  return new Promise((resolve) => {
    const script = `
      import { installManagedComponent, loadRuntimeManifest } from ${JSON.stringify(runtimeMgrUrl)};
      try {
        const res = await installManagedComponent({
          component: 'node',
          target: ${JSON.stringify(target)},
          userDataHome: ${JSON.stringify(userDataHome)},
          manifest: loadRuntimeManifest(${JSON.stringify(manifestPath)}),
        });
        process.stdout.write(JSON.stringify({ status: 'INSTALLED', basedir: res.basedir, version: res.version }) + '\\n');
        process.exit(0);
      } catch (err) {
        process.stdout.write(JSON.stringify({ status: 'REJECTED', code: err?.code ?? null, message: err?.message ?? '' }) + '\\n');
        process.exit(2);
      }
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: ROOT,
      env: { ...process.env, DBSTUDIO_MANIFEST_OVERRIDE: manifestPath },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c.toString(); });
    child.stderr.on('data', (c) => { stderr += c.toString(); });
    child.once('close', (code) => {
      const line = stdout.trim().split('\n').filter(Boolean).pop();
      let parsed = null;
      try { parsed = line ? JSON.parse(line) : null; } catch {}
      const result = { code, parsed, stdout, stderr };
      onClose?.(result);
      resolve(result);
    });
  });
}

test('WP1.1: 8 concurrent processes racing SetupLock yield strictly 1 winner and 7 ERR_SETUP_IN_PROGRESS', async () => {
  const tmpHome = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'wp1-setuplock-race-'));
  const releaseFile = path.join(tmpHome, 'release.signal');
  let workers = [];
  try {
    workers = Array.from({ length: 8 }, (_, idx) => runLockAcquireWorker(tmpHome, releaseFile, `w-${idx}`));
    await Promise.all(workers.map((w) => w.waitForOutcome));
    await fs.writeFile(releaseFile, '1', 'utf8');
    const results = await Promise.all(workers.map((w) => w.promise));
    const winners = results.filter((r) => r.first?.status === 'ACQUIRED');
    const rejected = results.filter((r) => r.first?.status === 'REJECTED');

    assert.equal(winners.length, 1, `Expected 1 lock winner, got ${JSON.stringify(results)}`);
    assert.equal(rejected.length, 7);
    for (const r of rejected) {
      assert.equal(r.first.code, 'ERR_SETUP_IN_PROGRESS');
    }
    assert.equal(winners[0].last?.released, true);
    assert.deepEqual(await fs.readdir(resolveSetupTempDir(tmpHome)), []);
  } finally {
    await fs.writeFile(releaseFile, '1', 'utf8').catch(() => {});
    if (workers.length > 0) {
      await Promise.allSettled(workers.map((w) => w.promise));
    }
    await fs.rm(tmpHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('WP1.2: 4 concurrent installManagedComponent launchers allow strictly 1 installer without corrupting runtime', async () => {
  const tmpBase = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'wp1-concurrent-install-'));
  const target = resolveCurrentRuntimeTarget();
  const nodeBinRel = process.platform === 'win32' ? 'bin/node.exe' : 'bin/node';
  const payloadSrc = path.join(tmpBase, 'src', 'node-mock');
  await fs.mkdir(path.join(payloadSrc, 'bin'), { recursive: true });
  await fs.copyFile(process.execPath, path.join(payloadSrc, nodeBinRel));
  if (process.platform !== 'win32') await fs.chmod(path.join(payloadSrc, nodeBinRel), 0o755);
  const tarPath = path.join(tmpBase, 'node.tar.gz');
  execFileSync(
    resolveSystemTarBinary(),
    ['-czf', path.basename(tarPath), '-C', path.resolve(tmpBase, 'src'), 'node-mock'],
    { cwd: path.dirname(path.resolve(tarPath)), windowsHide: true },
  );
  const tarBuf = await fs.readFile(tarPath);
  const sha = crypto.createHash('sha256').update(tarBuf).digest('hex');

  let requestCount = 0;
  let closedWorkers = 0;
  let releaseDownload;
  const contendersDone = new Promise((resolve) => { releaseDownload = resolve; });
  const safetyTimer = setTimeout(() => releaseDownload(), 15_000);
  const server = http.createServer(async (_req, res) => {
    requestCount += 1;
    await contendersDone;
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(200, { 'Content-Length': String(tarBuf.length) });
    res.end(tarBuf);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const manifestPath = path.join(tmpBase, 'manifest.json');
  const m = structuredClone(loadRuntimeManifest());
  m.targets[target].node = {
    ...m.targets[target].node,
    version: '24.23.0',
    url: `http://127.0.0.1:${port}/node.tar.gz`,
    sizeBytes: tarBuf.length,
    extractedSizeMb: 5,
    sha256: sha,
    archiveType: 'tar.gz',
    binaryRelativePath: nodeBinRel,
  };
  await fs.writeFile(manifestPath, JSON.stringify(m));
  const userDataHome = path.join(tmpBase, 'profile');

  try {
    const results = await Promise.all(
      Array.from({ length: 4 }, () => runInstallWorker(userDataHome, manifestPath, target, {
        onClose: () => {
          closedWorkers += 1;
          if (closedWorkers >= 3) releaseDownload();
        },
      })),
    );
    const installed = results.filter((r) => r.parsed?.status === 'INSTALLED');
    const rejected = results.filter((r) => r.parsed?.status === 'REJECTED');
    assert.equal(installed.length, 1, `Expected strictly 1 installer, got ${JSON.stringify(results)}`);
    assert.equal(rejected.length, 3);
    for (const rej of rejected) {
      assert.equal(rej.parsed.code, 'ERR_SETUP_IN_PROGRESS');
    }
    assert.equal(requestCount, 1);
    assert.deepEqual(await fs.readdir(resolveSetupTempDir(userDataHome)), []);
  } finally {
    clearTimeout(safetyTimer);
    releaseDownload();
    server.closeAllConnections?.();
    server.close();
    await fs.rm(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('WP1.3: Incomplete/initializing lock files & symlinks fail closed within grace window without unsafe deletion', async () => {
  const tmpHome = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'wp1-init-delay-'));
  const lockPath = resolveSetupLockPath(tmpHome);
  await fs.mkdir(path.dirname(lockPath), { recursive: true, mode: 0o700 });

  try {
    // 0-byte initializing lock file must NOT be treated as stale within grace window
    await fs.writeFile(lockPath, '', { mode: 0o600 });
    const stateZero = inspectSetupLockState(tmpHome, { incompleteGraceMs: 10_000 });
    assert.equal(stateZero?.active, true);
    assert.equal(stateZero?.initializing, true);

    const contender = new SetupLock({ userDataHome: tmpHome, component: 'node', incompleteGraceMs: 10_000 });
    assert.throws(
      () => contender.acquire(),
      (err) => err?.code === 'ERR_SETUP_IN_PROGRESS' && err?.holder?.initializing === true,
    );
    assert.equal((await fs.lstat(lockPath)).isFile(), true);

    // Truncated JSON initializing file also fails closed
    await fs.writeFile(lockPath, '{"lockId":"init","pid":', { mode: 0o600 });
    assert.throws(
      () => contender.acquire(),
      (err) => err?.code === 'ERR_SETUP_IN_PROGRESS' && err?.holder?.initializing === true,
    );

    // Symlink lock file always fails closed without deleting target
    if (process.platform !== 'win32') {
      const sentinel = path.join(tmpHome, 'do-not-delete.txt');
      await fs.writeFile(sentinel, 'keep');
      await fs.rm(lockPath, { force: true });
      await fs.symlink(sentinel, lockPath);
      const symState = inspectSetupLockState(tmpHome);
      assert.equal(symState?.nonRegularFile, true);
      assert.throws(
        () => contender.acquire(),
        (err) => err?.code === 'ERR_SETUP_IN_PROGRESS' && err?.holder?.nonRegularFile === true,
      );
      assert.equal(await fs.readFile(sentinel, 'utf8'), 'keep');
      await fs.rm(lockPath, { force: true });
    }

    // Lock initialization delay hook during atomic publish verifies valid lock payload survives
    await fs.rm(lockPath, { force: true });
    let hookSeenTmp = false;
    const delayed = new SetupLock({
      userDataHome: tmpHome,
      component: 'mysql',
      beforePublishHook(tmpPath) {
        hookSeenTmp = fsSync.existsSync(tmpPath) && !fsSync.existsSync(lockPath);
      },
    });
    delayed.acquire();
    assert.equal(hookSeenTmp, true);
    assert.equal(delayed.verifyOwnership(), true);
    delayed.release();
  } finally {
    await fs.rm(tmpHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('WP1.4: Crash recovery, PID reuse detection, unauthorized cleanup rejection, and decline isolation', async () => {
  const tmpHome = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'wp1-crash-auth-'));
  const progressDir = resolveProgressDir(tmpHome);
  await fs.mkdir(progressDir, { recursive: true });
  await fs.writeFile(path.join(progressDir, 'user-progress.json'), '{"keep":true}');

  try {
    // 1. Spawn worker holding SetupLock with marker file inside its own sessionDir, then SIGKILL it
    const crashScript = `
      import fs from 'node:fs';
      import path from 'node:path';
      import { SetupLock } from ${JSON.stringify(setupLockUrl)};
      const lock = new SetupLock({ userDataHome: ${JSON.stringify(tmpHome)}, component: 'mysql' });
      const meta = lock.acquire();
      fs.writeFileSync(path.join(meta.sessionDir, 'crashed-part.tmp'), 'partial');
      process.stdout.write(JSON.stringify(meta) + '\\n');
      setInterval(() => {}, 5000);
    `;
    const victim = spawn(process.execPath, ['--input-type=module', '-e', crashScript], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const victimMeta = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('victim timeout')), 15000);
      victim.stdout.once('data', (chunk) => {
        clearTimeout(t);
        resolve(JSON.parse(String(chunk).trim()));
      });
    });
    assert.equal(fsSync.existsSync(victimMeta.sessionDir), true);

    victim.kill('SIGKILL');
    await new Promise((r) => victim.once('close', r));
    assert.equal(fsSync.existsSync(resolveSetupLockPath(tmpHome)), true);

    // Recovery by next setup process reclaims dead lock + cleans crashed sessionDir ONLY
    const recoverer = new SetupLock({ userDataHome: tmpHome, component: 'mysql' });
    const recMeta = recoverer.acquire();
    assert.equal(fsSync.existsSync(victimMeta.sessionDir), false);
    assert.equal(fsSync.existsSync(recMeta.sessionDir), true);

    // 2. Unauthorized cleanup/release attempts must fail cleanly without touching active recoverer lock or session
    const forgedLock = new SetupLock({ userDataHome: tmpHome, component: 'mysql' });
    forgedLock.acquired = true;
    const forgedRelease = forgedLock.release();
    assert.equal(forgedRelease.released, false);
    assert.equal(forgedRelease.reason, 'OWNERSHIP_MISMATCH');
    assert.equal(recoverer.verifyOwnership(), true);

    const badCleanup = cleanupSetupSession({
      userDataHome: tmpHome,
      lockId: 'wrong-lock-id',
      sessionDir: recMeta.sessionDir,
    });
    assert.equal(badCleanup.cleaned, false);
    assert.equal(badCleanup.reason, 'UNAUTHORIZED');
    assert.equal(fsSync.existsSync(recMeta.sessionDir), true);

    // 3. Setup cancellation via DBSTUDIO_SETUP_ACCEPT=0 must NOT wipe tmp-setup of another session
    await fs.writeFile(path.join(recMeta.sessionDir, 'keep-sibling.part'), 'active');
    const wizardCancel = spawn(process.execPath, [path.join(ROOT, 'scripts/setup-wizard.mjs'), '--skip-launch', '--cli'], {
      cwd: ROOT,
      env: {
        ...process.env,
        DBSTUDIO_DATA_HOME: tmpHome,
        DBSTUDIO_DISABLE_SYSTEM_MYSQL_DISCOVERY: '1',
        DBSTUDIO_SETUP_ACCEPT: '0',
        DBSTUDIO_NO_BROWSER: '1',
      },
      stdio: 'pipe',
    });
    const cancelCode = await new Promise((r) => wizardCancel.once('close', r));
    assert.equal(cancelCode, 1);
    assert.equal(await fs.readFile(path.join(recMeta.sessionDir, 'keep-sibling.part'), 'utf8'), 'active');
    assert.equal(recoverer.verifyOwnership(), true);
    recoverer.release();

    // 4. Stale PID reuse (processStartTime mismatch even if PID looks alive) is safely reclaimed
    await fs.writeFile(
      resolveSetupLockPath(tmpHome),
      JSON.stringify({
        schemaVersion: 1,
        lockId: 'reused-pid-lock',
        pid: process.pid,
        processStartTime: 'Thu Jan 01 00:00:00 1970',
        component: 'node',
        startedAt: Date.now(),
      }),
    );
    const reclaimer = new SetupLock({ userDataHome: tmpHome, component: 'node' });
    reclaimer.acquire();
    assert.equal(reclaimer.verifyOwnership(), true);
    reclaimer.release();
    assert.equal(await fs.readFile(path.join(progressDir, 'user-progress.json'), 'utf8'), '{"keep":true}');
  } finally {
    await fs.rm(tmpHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('WP1.5: POSIX setup-bootstrap.sh respects live SetupLock without deleting sibling session temp data', async () => {
  if (process.platform === 'win32') return;
  const tmpHome = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'wp1-sh-lock-'));
  const holderLock = new SetupLock({ userDataHome: tmpHome, component: 'node' });
  try {
    const meta = holderLock.acquire();
    const markerFile = path.join(meta.sessionDir, 'holder-download.part');
    await fs.writeFile(markerFile, 'in-flight-bytes');

    const child = spawn('/bin/bash', [path.join(ROOT, 'scripts/setup-bootstrap.sh')], {
      cwd: ROOT,
      env: {
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        HOME: tmpHome,
        DBSTUDIO_DATA_HOME: tmpHome,
        DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY: '1',
        DBSTUDIO_SETUP_ACCEPT: '1',
      },
      stdio: 'pipe',
    });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    const exitCode = await new Promise((r) => child.once('close', r));

    assert.notEqual(exitCode, 0);
    assert.match(stderr, /Tiến trình setup khác|khóa/i);
    assert.equal(holderLock.verifyOwnership(), true);
    assert.equal(await fs.readFile(markerFile, 'utf8'), 'in-flight-bytes');
    assert.ok((await fs.readdir(resolveSetupSessionsRoot(tmpHome))).includes(meta.sessionId));
  } finally {
    holderLock.release();
    await fs.rm(tmpHome, { recursive: true, force: true });
  }
});
