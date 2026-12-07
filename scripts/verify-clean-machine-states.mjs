import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function parseArgs(argv) {
  const out = {
    releaseDir: null,
    reportJson: null,
    fullBootstrap: false,
    offlineVerifyMode: 'none',
    skipForeignMysql: false,
    skipRestart: false,
    persistProfileDir: null,
    existingProfileDir: null,
    winUserProfileDir: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--release-dir') out.releaseDir = path.resolve(argv[++i]);
    else if (a === '--report-json') out.reportJson = path.resolve(argv[++i]);
    else if (a === '--full-bootstrap') out.fullBootstrap = true;
    else if (a === '--offline-verify-mode') out.offlineVerifyMode = argv[++i];
    else if (a === '--skip-foreign-mysql') out.skipForeignMysql = true;
    else if (a === '--skip-restart') out.skipRestart = true;
    else if (a === '--persist-profile') out.persistProfileDir = path.resolve(argv[++i]);
    else if (a === '--existing-profile') out.existingProfileDir = path.resolve(argv[++i]);
    else if (a === '--win-user-profile') {
      const next = argv[++i];
      if (!next) throw new Error('Missing value for --win-user-profile');
      out.winUserProfileDir = path.resolve(next);
    }
  }
  if (!out.releaseDir) {
    throw new Error('Usage: node scripts/verify-clean-machine-states.mjs --release-dir <dir> [--report-json <path>] [--full-bootstrap] [--skip-restart] [--persist-profile <dir>] [--existing-profile <dir>] [--win-user-profile <dir>] [--offline-verify-mode <none|macos-sandbox-exec|linux-unshare-net|win-already-blocked>]');
  }
  return out;
}

async function getFreePort() {
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const p = srv.address().port;
  await new Promise((r) => srv.close(r));
  return p;
}

async function findAvailableMysqlPort(candidates = [33084, 33085, 33086, 33087, 33088, 33089, 33074, 33075, 33076], exclude = new Set()) {
  for (const candidate of candidates) {
    if (exclude.has(candidate)) continue;
    const free = await new Promise((resolve) => {
      const srv = net.createServer();
      srv.once('error', () => resolve(false));
      srv.listen(candidate, '127.0.0.1', () => {
        srv.close(() => resolve(true));
      });
    });
    if (free) return candidate;
  }
  return getFreePort();
}

function attachPipeDrain(child) {
  const chunks = [];
  let total = 0;
  const push = (chunk) => {
    const text = chunk.toString('utf8');
    chunks.push(text);
    total += text.length;
    while (total > 16384 && chunks.length > 1) {
      total -= chunks.shift().length;
    }
  };
  child.stdout?.on('data', push);
  child.stderr?.on('data', push);
  return () => chunks.join('');
}

async function waitForMysqlClientReady(
  mysqlClient,
  port,
  childProc,
  timeoutMs = process.platform === 'win32' ? 45000 : 20000,
) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = '';
  while (Date.now() < deadline) {
    if (childProc && childProc.exitCode !== null) {
      throw new Error(`Foreign mysqld exited prematurely with code ${childProc.exitCode} (${lastErr})`);
    }
    try {
      execFileSync(mysqlClient, ['-h', '127.0.0.1', '-P', String(port), '-u', 'root', '-e', 'SELECT 1;'], {
        stdio: 'pipe',
        timeout: 3000,
      });
      return true;
    } catch (err) {
      lastErr = err?.stderr?.toString('utf8')?.trim() || err?.message || 'connect failed';
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for MySQL client readiness on port ${port}: ${lastErr}`);
}

async function waitForPortFree(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const open = await new Promise((resolve) => {
      const s = net.connect(port, '127.0.0.1', () => { s.destroy(); resolve(true); });
      s.on('error', () => resolve(false));
    });
    if (!open) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function waitForJson(url, timeoutMs = 360000, predicate = () => true, shouldAbort = null) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = '';
  while (Date.now() < deadline) {
    if (typeof shouldAbort === 'function' && shouldAbort()) {
      throw new Error(`Launcher exited before ${url} became ready (${lastErr || 'process exited'})`);
    }
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (predicate(data)) return data;
      } else {
        lastErr = `HTTP ${res.status}`;
      }
    } catch (e) {
      lastErr = e.message;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timed out waiting for ${url} (${lastErr})`);
}

async function stopLauncher(child, pid = child?.pid) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch {}
  } else {
    child.kill('SIGINT');
  }
  const done = await new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), 15000);
    child.once('exit', () => { clearTimeout(t); resolve(true); });
  });
  if (!done) {
    try { child.kill('SIGKILL'); } catch {}
  }
}

function buildPlatformLauncherSpec(releaseDir, env, offlineVerifyMode) {
  // Permit setuid /bin/ps only for read-only process identity verification while blocking all external outbound IP sockets.
  const seatBeltProfile =
    '(version 1)(allow default)(allow process-exec (literal "/bin/ps") (with no-sandbox))(deny network-outbound (remote ip "*:*"))(allow network-outbound (remote ip "localhost:*"))';

  if (process.platform === 'win32') {
    return {
      command: 'powershell.exe',
      args: [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', path.join(releaseDir, 'scripts', 'windows-platform.ps1'), 'Launch',
      ],
      env,
      offlineMode: offlineVerifyMode,
    };
  }
  const baseScript = process.platform === 'darwin' ? './START-DB-STUDIO.command' : './START-DB-STUDIO.sh';
  if (offlineVerifyMode === 'macos-sandbox-exec' && process.platform === 'darwin') {
    return {
      command: '/usr/bin/sandbox-exec',
      args: ['-p', seatBeltProfile, '/bin/bash', path.join(releaseDir, baseScript)],
      env,
      offlineMode: offlineVerifyMode,
      seatBeltProfile,
    };
  }
  return {
    command: '/bin/bash',
    args: [path.join(releaseDir, baseScript)],
    env,
    offlineMode: offlineVerifyMode,
  };
}

async function assertExternalNetworkBlockedIfRequested(mode, seatBeltProfile, { managedNodeBin = null } = {}) {
  if (mode === 'none') {
    return { kernelBlocked: false, networkIsolated: false, probeResult: 'skipped' };
  }
  const probeScript = `
    import net from 'node:net';
    async function probe(host, port) {
      return new Promise((resolve) => {
        const s = net.connect({ host, port });
        s.setTimeout(2500);
        s.on('connect', () => { s.destroy(); resolve('REACHABLE:' + host + ':' + port); });
        s.on('timeout', () => { s.destroy(); resolve('TIMEOUT:' + host + ':' + port); });
        s.on('error', (err) => { resolve('BLOCKED:' + err.code + ':' + host + ':' + port); });
      });
    }
    const srv = net.createServer((sock) => sock.end());
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const loopPort = srv.address().port;
    const loopRes = await probe('127.0.0.1', loopPort);
    await new Promise((r) => srv.close(r));
    const ipv4Res = await probe('1.1.1.1', 443);
    const dnsRes = await probe('8.8.8.8', 53);
    const ipv6Res = await probe('2606:4700:4700::1111', 443);
    if (!loopRes.startsWith('REACHABLE:')) { console.error('LOOPBACK_FAILED:' + loopRes); process.exit(11); }
    for (const r of [ipv4Res, dnsRes, ipv6Res]) {
      if (r.startsWith('REACHABLE:')) { console.error('EXTERNAL_REACHABLE:' + r); process.exit(10); }
    }
    console.log(JSON.stringify({ loopRes, ipv4Res, dnsRes, ipv6Res }));
  `;
  const expectedBlocked = /^(BLOCKED:(EPERM|EACCES|ENETUNREACH|EHOSTUNREACH|EINVAL|EADDRNOTAVAIL|ECONNREFUSED|ETIMEDOUT)|TIMEOUT:)/;

  if (mode === 'macos-sandbox-exec' && process.platform === 'darwin') {
    const out = execFileSync('/usr/bin/sandbox-exec', ['-p', seatBeltProfile, process.execPath, '--input-type=module', '-e', probeScript], {
      encoding: 'utf8',
    }).trim();
    const probes = JSON.parse(out);
    assert.match(probes.ipv4Res, expectedBlocked);
    assert.match(probes.dnsRes, expectedBlocked);
    assert.match(probes.ipv6Res, expectedBlocked);

    let secondaryCurlBlocked = false;
    try {
      execFileSync('/usr/bin/sandbox-exec', ['-p', seatBeltProfile, '/usr/bin/curl', '-fsS', '--connect-timeout', '3', 'https://1.1.1.1'], { stdio: 'pipe' });
    } catch {
      secondaryCurlBlocked = true;
    }
    assert.equal(secondaryCurlBlocked, true, 'Secondary /usr/bin/curl downloader must also be blocked under sandbox-exec');

    let managedNodeBlocked = null;
    if (managedNodeBin) {
      const mOut = execFileSync('/usr/bin/sandbox-exec', ['-p', seatBeltProfile, managedNodeBin, '--input-type=module', '-e', probeScript], {
        encoding: 'utf8',
      }).trim();
      const mProbes = JSON.parse(mOut);
      assert.match(mProbes.ipv4Res, expectedBlocked);
      managedNodeBlocked = mProbes.ipv4Res;
    }

    return {
      kernelBlocked: true,
      networkIsolated: true,
      probeResult: probes.ipv4Res,
      probes,
      secondaryDownloaders: { curlBlocked: secondaryCurlBlocked, managedNodeBlocked },
      note: 'macOS Seatbelt exempts read-only setuid /bin/ps required by process-identity verification; IPv4/IPv6/DNS outbound sockets for node, managed node, curl, and mysqld remain kernel-blocked while loopback succeeds.',
    };
  }
  if (mode === 'linux-unshare-net' || mode === 'win-already-blocked') {
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', probeScript], {
      encoding: 'utf8',
    }).trim();
    const probes = JSON.parse(out);
    assert.match(probes.ipv4Res, expectedBlocked);
    assert.match(probes.dnsRes, expectedBlocked);
    assert.match(probes.ipv6Res, expectedBlocked);

    const secondaryDownloaders = {};
    if (managedNodeBin) {
      const mOut = execFileSync(managedNodeBin, ['--input-type=module', '-e', probeScript], {
        encoding: 'utf8',
      }).trim();
      const mProbes = JSON.parse(mOut);
      assert.match(mProbes.ipv4Res, expectedBlocked);
      secondaryDownloaders.managedNodeBlocked = mProbes.ipv4Res;
    }
    if (mode === 'linux-unshare-net') {
      try {
        execFileSync('/usr/bin/curl', ['-fsS', '--connect-timeout', '3', 'https://1.1.1.1'], { stdio: 'pipe' });
        assert.fail('Secondary /usr/bin/curl succeeded unexpectedly inside linux unshare -n');
      } catch {
        secondaryDownloaders.curlBlocked = true;
      }
    } else if (mode === 'win-already-blocked') {
      let psBlocked = false;
      try {
        execFileSync('powershell.exe', [
          '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
          "$c = New-Object System.Net.Sockets.TcpClient; $c.Connect('1.1.1.1', 443)",
        ], { stdio: 'pipe', timeout: 5000 });
      } catch {
        psBlocked = true;
      }
      assert.equal(psBlocked, true, 'powershell.exe outbound TcpClient must be blocked by CI firewall rule');
      secondaryDownloaders.powershellBlocked = psBlocked;
    }

    return {
      kernelBlocked: true,
      networkIsolated: true,
      probeResult: probes.ipv4Res,
      probes,
      secondaryDownloaders,
      scopeLimitation: mode === 'win-already-blocked'
        ? 'Windows CI uses per-program outbound IPv4+IPv6 firewall rules covering managed node, managed mysqld, harness node, powershell/pwsh, curl, bitsadmin, certutil, and cmd so the GitHub Actions Runner preserves control-plane connectivity.'
        : 'Linux CI runs inside sudo unshare -n with only loopback lo enabled.',
    };
  }
  throw new Error(`Unsupported offlineVerifyMode: ${mode}`);
}

async function exerciseLiveEndpoints(webPort, runnerPort, sampleQ, { putProgressRevision = false, shouldAbort = null } = {}) {
  const runtimeReadyTimeoutMs = process.platform === 'win32' ? 660000 : 360000;
  const healthReadyTimeoutMs = process.platform === 'win32' ? 120000 : 60000;
  const runtimeInfo = await waitForJson(
    `http://127.0.0.1:${webPort}/__dbstudio_runtime.json`,
    runtimeReadyTimeoutMs,
    (d) => Boolean(d?.instanceToken && d?.runnerUrl),
    shouldAbort,
  );
  const health = await waitForJson(
    `http://127.0.0.1:${runnerPort}/api/v1/health`,
    healthReadyTimeoutMs,
    (d) => d?.status === 'ok' && d?.sandboxReady === true,
    shouldAbort,
  );
  assert.equal(health.instanceToken, runtimeInfo.instanceToken);

  const sessRes = await fetch(`http://127.0.0.1:${runnerPort}/api/v1/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-DBStudio-Client': 'db-studio-web' },
    body: '{}',
  });
  assert.equal(sessRes.status, 200);
  const { sessionToken } = await sessRes.json();
  const auth = { 'Content-Type': 'application/json', 'X-DBStudio-Session': sessionToken };

  const sb = await fetch(`http://127.0.0.1:${runnerPort}/api/v1/sandboxes`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ datasetId: 'fixture-qlbd-v1' }),
  }).then((r) => r.json());
  const execJson = await fetch(`http://127.0.0.1:${runnerPort}/api/v1/sandboxes/${encodeURIComponent(sb.sandboxId)}/execute`, {
    method: 'POST',
    headers: { ...auth, 'X-Sandbox-Token': sb.sandboxToken },
    body: JSON.stringify({ sql: 'SELECT 1 AS ok;', mode: 'single' }),
  }).then((r) => r.json());
  assert.equal(String(execJson?.result?.rows?.[0]?.[0]), '1');
  await fetch(`http://127.0.0.1:${runnerPort}/api/v1/sandboxes/${encodeURIComponent(sb.sandboxId)}`, {
    method: 'DELETE',
    headers: { ...auth, 'X-Sandbox-Token': sb.sandboxToken },
  });

  const correctGrade = await fetch(`http://127.0.0.1:${runnerPort}/api/v1/sql/grade`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ questionId: sampleQ.id, sql: sampleQ.referenceSolution }),
  }).then((r) => r.json());
  assert.equal(correctGrade.passed, true);

  const wrongGrade = await fetch(`http://127.0.0.1:${runnerPort}/api/v1/sql/grade`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ questionId: sampleQ.id, sql: 'SELECT 1 AS wrong_answer;' }),
  }).then((r) => r.json());
  assert.equal(wrongGrade.passed, false);

  const localHeaders = {
    'Content-Type': 'application/json',
    'X-DBStudio-Instance-Token': runtimeInfo.instanceToken,
  };
  let progressRevision = null;
  if (putProgressRevision) {
    const payload1 = {
      schemaVersion: 2,
      contentVersion: 'real-exam-mastery-278',
      exportedAt: Date.now(),
      tables: {
        questionDrafts: [
          {
            questionId: sampleQ.id,
            questionType: 'sql',
            answerText: 'SELECT 1',
            answerContractVersion: 2,
            updatedAt: Date.now(),
          },
        ],
        preferences: [],
      },
    };
    const putResp = await fetch(`http://127.0.0.1:${webPort}/api/local/progress`, {
      method: 'PUT',
      headers: {
        ...localHeaders,
        'X-DBStudio-Expected-Revision': '0',
      },
      body: JSON.stringify(payload1),
    });
    assert.equal(putResp.status, 200, `Expected HTTP 200 from PUT /api/local/progress, got ${putResp.status}`);
    const putRes = await putResp.json();
    assert.equal(putRes.revision, 1, `Expected revision === 1, got ${JSON.stringify(putRes)}`);
    progressRevision = putRes.revision;
  } else {
    const getResp = await fetch(`http://127.0.0.1:${webPort}/api/local/progress`, {
      headers: localHeaders,
    });
    assert.equal(getResp.status, 200, `Expected HTTP 200 from GET /api/local/progress, got ${getResp.status}`);
    const getRes = await getResp.json();
    progressRevision = getRes.revision;
  }

  return { runtimeInfo, health, correctGrade, wrongGrade, progressRevision };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const rtMgr = await import(pathToFileURL(path.join(opts.releaseDir, 'scripts/runtime-manager.mjs')).href);
  const udPaths = await import(pathToFileURL(path.join(opts.releaseDir, 'scripts/user-data-paths.mjs')).href);
  const egeQuestions = JSON.parse(await fs.readFile(path.join(opts.releaseDir, 'data/sql/exam-grade-easy.json'), 'utf8'));
  const sampleQ = egeQuestions.find((q) => q.id === 'lab-ege-a1') ?? egeQuestions[0];

  const tmpBase = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'dbstudio-clean-matrix-'));
  const target = rtMgr.resolveCurrentRuntimeTarget();
  const report = {
    verifiedAt: new Date().toISOString(),
    releaseDir: opts.releaseDir,
    target,
    environmentBoundary: {
      simulatedIsolation: true,
      note: 'Runner hosts may have Node/MySQL preinstalled; clean-machine state is simulated using isolated DBSTUDIO_DATA_HOME, stripped PATH, DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY=1, and kernel/OS network isolation where enabled.',
    },
    checks: {},
  };

  try {
    // 1. Missing Node.js + Missing MySQL detection
    const missingHome = path.join(tmpBase, 'missing');
    await fs.mkdir(missingHome, { recursive: true });
    const envMissingBoth = await rtMgr.detectEnvironment({
      userDataHome: missingHome,
      target,
      env: { ...process.env, DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY: '1', PATH: '', Path: '' },
    });
    assert.equal(envMissingBoth.node.state, 'missing');
    assert.equal(envMissingBoth.mysql.state, 'missing');
    report.checks.missing_both = { passed: true, node: envMissingBoth.node.state, mysql: envMissingBoth.mysql.state };

    // 2. Missing MySQL only (system Node present)
    const missingMysqlHome = path.join(tmpBase, 'missing-mysql');
    await fs.mkdir(missingMysqlHome, { recursive: true });
    const envMissingMysql = await rtMgr.detectEnvironment({
      userDataHome: missingMysqlHome,
      target,
      env: { ...process.env, DBSTUDIO_DISABLE_SYSTEM_MYSQL_DISCOVERY: '1', DBSTUDIO_NODE_BIN: process.execPath },
    });
    assert.equal(envMissingMysql.node.state, 'ready');
    assert.equal(envMissingMysql.mysql.state, 'missing');
    report.checks.missing_mysql_only = { passed: true, nodeSource: envMissingMysql.node.source, mysql: envMissingMysql.mysql.state };

    // 3. Incompatible versions rejected (POSIX shell stubs)
    if (process.platform !== 'win32') {
      const incompatHome = path.join(tmpBase, 'incompat');
      const fakeNode = path.join(incompatHome, 'fake-node');
      const fakeMysql = path.join(incompatHome, 'fake-mysql');
      await fs.mkdir(path.join(fakeMysql, 'bin'), { recursive: true });
      await fs.writeFile(fakeNode, '#!/bin/sh\necho \'{"v":"20.11.0","a":"' + process.arch + '","p":"' + process.platform + '"}\'\n', { mode: 0o755 });
      await fs.writeFile(path.join(fakeMysql, 'bin/mysqld'), '#!/bin/sh\necho "mysqld  Ver 8.0.36 for Linux on x86_64"\n', { mode: 0o755 });
      const badNode = rtMgr.inspectNodeRuntime({ env: { DBSTUDIO_NODE_BIN: fakeNode }, userDataHome: incompatHome, target });
      const badMysql = rtMgr.inspectMysqlRuntime({ env: { MYSQL_BASEDIR: fakeMysql }, userDataHome: incompatHome, target });
      assert.equal(badNode.state, 'incompatible');
      assert.equal(badMysql.state, 'incompatible');
      report.checks.incompatible_versions = { passed: true, node: badNode.state, mysql: badMysql.state };
    } else {
      const badMysql = rtMgr.inspectMysqlRuntime({
        env: { MYSQL_BASEDIR: path.join(tmpBase, 'nonexistent-mysql') },
        userDataHome: missingHome,
        target,
      });
      assert.equal(badMysql.state, 'binary_not_found');
      report.checks.incompatible_versions = { passed: true, windowsMissingDir: badMysql.state };
    }

    // 4. Compatible system runtime detection (if system MySQL 8.4 exists on host)
    const sysMysql = rtMgr.inspectMysqlRuntime({ env: process.env, userDataHome: missingHome, target });
    if (sysMysql.state === 'ready') {
      report.checks.compatible_system_reuse = { passed: true, mysqlSource: sysMysql.source, mysqlVersion: sysMysql.version };

      // 5. Foreign MySQL coexistence on isolated port
      if (!opts.skipForeignMysql) {
        const foreignDir = path.join(tmpBase, 'foreign-mysql');
        const foreignData = path.join(foreignDir, 'data');
        await fs.mkdir(foreignData, { recursive: true });
        let foreignSockDir = null;
        let foreignSockPath = null;
        if (process.platform !== 'win32') {
          foreignSockDir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'fg-'));
          foreignSockPath = path.join(foreignSockDir, 'm.sock');
          if (foreignSockPath.length > 95) {
            await fs.rm(foreignSockDir, { recursive: true, force: true });
            foreignSockDir = await fs.mkdtemp('/tmp/fg-');
            foreignSockPath = path.join(foreignSockDir, 'm.sock');
          }
          await fs.chmod(foreignSockDir, 0o700);
        }
        const foreignPort = await getFreePort();
        const mysqlClient = path.join(sysMysql.basedir, 'bin', process.platform === 'win32' ? 'mysql.exe' : 'mysql');
        execFileSync(sysMysql.binaryPath, [
          '--no-defaults',
          ...(process.platform === 'win32' ? ['--no-monitor'] : []),
          '--initialize-insecure',
          `--basedir=${sysMysql.basedir}`,
          `--datadir=${foreignData}`,
        ], { stdio: 'pipe', windowsHide: true });
        const foreignProc = spawn(sysMysql.binaryPath, [
          '--no-defaults',
          ...(process.platform === 'win32' ? ['--no-monitor', '--console'] : []),
          `--basedir=${sysMysql.basedir}`,
          `--datadir=${foreignData}`,
          `--port=${foreignPort}`,
          '--bind-address=127.0.0.1',
          '--mysqlx=0',
          ...(foreignSockPath ? [`--socket=${foreignSockPath}`] : []),
        ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
        const getForeignTail = attachPipeDrain(foreignProc);
        try {
          try {
            await waitForMysqlClientReady(mysqlClient, foreignPort, foreignProc);
            execFileSync(mysqlClient, ['-h', '127.0.0.1', '-P', String(foreignPort), '-u', 'root', '-e', 'CREATE DATABASE fg_check;'], { stdio: 'pipe' });
            const wPort = await getFreePort();
            const rPort = await getFreePort();
            const dPort = await findAvailableMysqlPort(undefined, new Set([foreignPort]));
            const coexHome = path.join(tmpBase, 'coexist-home');
            await fs.mkdir(coexHome, { recursive: true });
            const spec = buildPlatformLauncherSpec(opts.releaseDir, {
              ...process.env,
              DBSTUDIO_DATA_HOME: coexHome,
              DBSTUDIO_SETUP_ACCEPT: '1',
              DBSTUDIO_NO_BROWSER: '1',
              DBSTUDIO_WEB_PORT: String(wPort),
              DBSTUDIO_RUNNER_PORT: String(rPort),
              DB_PORT: String(dPort),
            }, 'none');
            const launcher = spawn(spec.command, spec.args, { cwd: opts.releaseDir, env: spec.env, stdio: ['ignore', 'pipe', 'pipe'] });
            const getTailCoex = attachPipeDrain(launcher);
            try {
              await exerciseLiveEndpoints(wPort, rPort, sampleQ, { shouldAbort: () => launcher.exitCode !== null });
            } catch (err) {
              err.message = `${err.message}\n--- coexistence launcher tail ---\n${getTailCoex()}`;
              throw err;
            } finally {
              await stopLauncher(launcher);
              await waitForPortFree(wPort);
              await waitForPortFree(rPort);
            }
            assert.equal(foreignProc.exitCode, null, 'Foreign mysqld must remain alive');
            const dbOut = execFileSync(mysqlClient, ['-h', '127.0.0.1', '-P', String(foreignPort), '-u', 'root', '-Nse', "SHOW DATABASES LIKE 'fg_check';"], { encoding: 'utf8' }).trim();
            assert.equal(dbOut, 'fg_check');
            report.checks.foreign_mysql_coexistence = { passed: true, foreignPort };
          } catch (err) {
            err.message = `${err.message}\n--- foreign mysqld stderr tail ---\n${getForeignTail()}`;
            throw err;
          }
        } finally {
          if (process.platform === 'win32') {
            try { execFileSync('taskkill', ['/PID', String(foreignProc.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
          } else {
            foreignProc.kill('SIGTERM');
          }
          await waitForPortFree(foreignPort);
          if (foreignSockDir) {
            await fs.rm(foreignSockDir, { recursive: true, force: true });
          }
        }
      }
    }

    // Offline-only verification phase against an existing persisted profile (e.g. inside Linux unshare -n or Windows Firewall rule)
    if (opts.existingProfileDir) {
      const unicodeHome = opts.existingProfileDir;
      const nodePtr = JSON.parse(await fs.readFile(path.join(udPaths.resolveManagedNodeDir(unicodeHome), 'current.json'), 'utf8'));
      const mysqlPtr = JSON.parse(await fs.readFile(path.join(udPaths.resolveManagedMysqlDir(unicodeHome), 'current.json'), 'utf8'));
      const nodeStatBefore = await fs.stat(nodePtr.binaryPath);
      const mysqlStatBefore = await fs.stat(mysqlPtr.binaryPath);
      const receipt = JSON.parse(await fs.readFile(udPaths.resolveSetupReceiptPath(unicodeHome), 'utf8'));
      assert.equal(receipt.verified, true);

      const wPort2 = await getFreePort();
      const rPort2 = await getFreePort();
      const dPort2 = await findAvailableMysqlPort([33086, 33087, 33088, 33089, 33085, 33084]);
      const winSystemRootOff = process.env.SystemRoot || 'C:\\Windows';
      const strippedPath = process.platform === 'win32'
        ? `${winSystemRootOff}\\System32;${winSystemRootOff}\\System32\\WindowsPowerShell\\v1.0`
        : '/usr/bin:/bin:/usr/sbin:/sbin';
      const winUserOff = opts.winUserProfileDir || path.join(tmpBase, 'win-user-off');
      const winLocalAppDataOff = path.join(winUserOff, 'AppData', 'Local');
      const winAppDataOff = path.join(winUserOff, 'AppData', 'Roaming');
      const offEnv = {
        PATH: strippedPath,
        HOME: path.join(tmpBase, 'home-off'),
        TMPDIR: os.tmpdir(),
        ...(process.platform === 'win32' ? {
          SystemRoot: winSystemRootOff,
          windir: process.env.windir || winSystemRootOff,
          SystemDrive: process.env.SystemDrive || 'C:',
          ComSpec: process.env.ComSpec || `${winSystemRootOff}\\System32\\cmd.exe`,
          PATHEXT: process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD;.VBS;.JS;.WS;.MSC',
          USERPROFILE: winUserOff,
          LOCALAPPDATA: winLocalAppDataOff,
          APPDATA: winAppDataOff,
          ProgramFiles: process.env.ProgramFiles || 'C:\\Program Files',
          ProgramW6432: process.env.ProgramW6432 || 'C:\\Program Files',
          CommonProgramFiles: process.env.CommonProgramFiles || 'C:\\Program Files\\Common Files',
          CommonProgramW6432: process.env.CommonProgramW6432 || 'C:\\Program Files\\Common Files',
          COMPUTERNAME: process.env.COMPUTERNAME || 'DBSTUDIO-CI',
          USERNAME: process.env.USERNAME || 'runner',
          PROCESSOR_ARCHITECTURE: process.env.PROCESSOR_ARCHITECTURE || 'AMD64',
          NUMBER_OF_PROCESSORS: process.env.NUMBER_OF_PROCESSORS || '2',
          TEMP: os.tmpdir(),
          TMP: os.tmpdir(),
        } : {}),
        DBSTUDIO_DATA_HOME: unicodeHome,
        DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY: '1',
        DBSTUDIO_NO_BROWSER: '1',
        DBSTUDIO_WEB_PORT: String(wPort2),
        DBSTUDIO_RUNNER_PORT: String(rPort2),
        DB_PORT: String(dPort2),
      };
      await fs.mkdir(offEnv.HOME, { recursive: true });
      if (process.platform === 'win32') {
        await fs.mkdir(winLocalAppDataOff, { recursive: true });
        await fs.mkdir(winAppDataOff, { recursive: true });
      }
      const launchSpec = buildPlatformLauncherSpec(opts.releaseDir, offEnv, opts.offlineVerifyMode);
      const tNet0 = Date.now();
      const netCheck = await assertExternalNetworkBlockedIfRequested(opts.offlineVerifyMode, launchSpec.seatBeltProfile, {
        managedNodeBin: nodePtr.binaryPath,
      });
      const netProbeElapsedMs = Date.now() - tNet0;
      const tOff0 = Date.now();
      const childOff = spawn(launchSpec.command, launchSpec.args, { cwd: opts.releaseDir, env: launchSpec.env, stdio: ['ignore', 'pipe', 'pipe'] });
      const getTailOff = attachPipeDrain(childOff);
      try {
        const resOff = await exerciseLiveEndpoints(wPort2, rPort2, sampleQ, {
          putProgressRevision: false,
          shouldAbort: () => childOff.exitCode !== null,
        });
        assert.equal(resOff.runtimeInfo.runtime.nodeSource, 'managed');
        assert.equal(resOff.runtimeInfo.runtime.mysqlSource, 'managed');
        assert.ok((resOff.progressRevision ?? 0) >= 1, 'Expected persisted progress revision');
        const nodeStatAfter = await fs.stat(nodePtr.binaryPath);
        const mysqlStatAfter = await fs.stat(mysqlPtr.binaryPath);
        assert.equal(nodeStatAfter.mtimeMs, nodeStatBefore.mtimeMs);
        assert.equal(mysqlStatAfter.mtimeMs, mysqlStatBefore.mtimeMs);
        const checkName = netCheck.kernelBlocked ? 'offline_restart' : 'normal_restart_network_enabled';
        report.checks[checkName] = {
          passed: true,
          elapsedSec: Number(((Date.now() - tOff0) / 1000).toFixed(2)),
          offlineVerifyMode: opts.offlineVerifyMode,
          winUserProfileShared: Boolean(opts.winUserProfileDir),
          networkIsolated: Boolean(netCheck.kernelBlocked),
          networkProbe: netCheck,
          binariesUntouched: true,
          persistedProgressRevision: resOff.progressRevision,
        };
      } catch (err) {
        const lockDiag = {
          netProbeElapsedMs,
          launchElapsedMs: Date.now() - tOff0,
          winUserProfileShared: Boolean(opts.winUserProfileDir),
          childExitCode: childOff.exitCode,
          lockEntries: [],
          profileLock: null,
        };
        try {
          const names = await fs.readdir(unicodeHome);
          lockDiag.lockEntries = names.filter((n) => n.startsWith('profile.lock.json')).sort();
          const pLock = path.join(unicodeHome, 'profile.lock.json');
          const st = await fs.lstat(pLock).catch(() => null);
          if (st) {
            const raw = st.isFile() && !st.isSymbolicLink() ? await fs.readFile(pLock, 'utf8').catch(() => '') : '';
            let parsed = null;
            try { parsed = raw ? JSON.parse(raw) : null; } catch {}
            lockDiag.profileLock = {
              isFile: st.isFile(),
              isSymlink: st.isSymbolicLink(),
              sizeBytes: st.size,
              ageMs: Math.max(0, Date.now() - Math.round(st.mtimeMs)),
              pid: typeof parsed?.pid === 'number' ? parsed.pid : null,
              version: typeof parsed?.version === 'string' ? parsed.version : null,
              hasLockId: typeof parsed?.lockId === 'string',
              hasProcessStartTime: typeof parsed?.processStartTime === 'string',
              acquiredAt: typeof parsed?.acquiredAt === 'string' ? parsed.acquiredAt : null,
            };
          }
        } catch {}
        err.message = `${err.message}\n--- offline lock diagnostics ---\n${JSON.stringify(lockDiag)}\n--- offline launcher tail ---\n${getTailOff()}`;
        throw err;
      } finally {
        await stopLauncher(childOff);
        assert.equal(await waitForPortFree(wPort2), true);
        assert.equal(await waitForPortFree(rPort2), true);
        assert.equal(await waitForPortFree(dPort2), true);
      }
    }

    // 6. Full Zero-Node clean-machine bootstrap on Unicode path + Kernel-enforced Offline Restart
    if (opts.fullBootstrap) {
      const unicodeHome = opts.persistProfileDir || path.join(tmpBase, 'Hồ Sơ Học Viên DB Studio');
      await fs.mkdir(unicodeHome, { recursive: true });
      const wPort1 = await getFreePort();
      const rPort1 = await getFreePort();
      const dPort1 = await findAvailableMysqlPort([33085, 33086, 33087, 33088, 33089, 33084]);
      const winSystemRootBoot = process.env.SystemRoot || 'C:\\Windows';
      const strippedPath = process.platform === 'win32'
        ? `${winSystemRootBoot}\\System32;${winSystemRootBoot}\\System32\\WindowsPowerShell\\v1.0`
        : '/usr/bin:/bin:/usr/sbin:/sbin';
      const winUserBoot = opts.winUserProfileDir || path.join(tmpBase, 'win-user');
      const winLocalAppDataBoot = path.join(winUserBoot, 'AppData', 'Local');
      const winAppDataBoot = path.join(winUserBoot, 'AppData', 'Roaming');

      const bootEnv1 = {
        PATH: strippedPath,
        HOME: path.join(tmpBase, 'home'),
        TMPDIR: os.tmpdir(),
        ...(process.platform === 'win32' ? {
          SystemRoot: winSystemRootBoot,
          windir: process.env.windir || winSystemRootBoot,
          SystemDrive: process.env.SystemDrive || 'C:',
          ComSpec: process.env.ComSpec || `${winSystemRootBoot}\\System32\\cmd.exe`,
          PATHEXT: process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD;.VBS;.JS;.WS;.MSC',
          USERPROFILE: winUserBoot,
          LOCALAPPDATA: winLocalAppDataBoot,
          APPDATA: winAppDataBoot,
          ProgramFiles: process.env.ProgramFiles || 'C:\\Program Files',
          ProgramW6432: process.env.ProgramW6432 || 'C:\\Program Files',
          CommonProgramFiles: process.env.CommonProgramFiles || 'C:\\Program Files\\Common Files',
          CommonProgramW6432: process.env.CommonProgramW6432 || 'C:\\Program Files\\Common Files',
          COMPUTERNAME: process.env.COMPUTERNAME || 'DBSTUDIO-CI',
          USERNAME: process.env.USERNAME || 'runner',
          PROCESSOR_ARCHITECTURE: process.env.PROCESSOR_ARCHITECTURE || 'AMD64',
          NUMBER_OF_PROCESSORS: process.env.NUMBER_OF_PROCESSORS || '2',
          TEMP: os.tmpdir(),
          TMP: os.tmpdir(),
        } : {}),
        DBSTUDIO_DATA_HOME: unicodeHome,
        DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY: '1',
        DBSTUDIO_SETUP_ACCEPT: '1',
        DBSTUDIO_NO_BROWSER: '1',
        DBSTUDIO_WEB_PORT: String(wPort1),
        DBSTUDIO_RUNNER_PORT: String(rPort1),
        DB_PORT: String(dPort1),
      };
      await fs.mkdir(bootEnv1.HOME, { recursive: true });
      if (process.platform === 'win32') {
        await fs.mkdir(winLocalAppDataBoot, { recursive: true });
        await fs.mkdir(winAppDataBoot, { recursive: true });
      }

      const launch1Spec = buildPlatformLauncherSpec(opts.releaseDir, bootEnv1, 'none');
      const tBoot0 = Date.now();
      const child1 = spawn(launch1Spec.command, launch1Spec.args, { cwd: opts.releaseDir, env: launch1Spec.env, stdio: ['ignore', 'pipe', 'pipe'] });
      const getTail1 = attachPipeDrain(child1);
      let savedRev = null;
      try {
        const res1 = await exerciseLiveEndpoints(wPort1, rPort1, sampleQ, {
          putProgressRevision: true,
          shouldAbort: () => child1.exitCode !== null,
        });
        assert.equal(res1.runtimeInfo.runtime.nodeSource, 'managed');
        assert.equal(res1.runtimeInfo.runtime.mysqlSource, 'managed');
        savedRev = res1.progressRevision;
      } catch (err) {
        err.message = `${err.message}\n--- bootstrap launcher tail ---\n${getTail1()}`;
        throw err;
      } finally {
        await stopLauncher(child1);
        assert.equal(await waitForPortFree(wPort1), true);
        assert.equal(await waitForPortFree(rPort1), true);
        assert.equal(await waitForPortFree(dPort1), true);
      }

      const nodePtr = JSON.parse(await fs.readFile(path.join(udPaths.resolveManagedNodeDir(unicodeHome), 'current.json'), 'utf8'));
      const mysqlPtr = JSON.parse(await fs.readFile(path.join(udPaths.resolveManagedMysqlDir(unicodeHome), 'current.json'), 'utf8'));
      const realpathNative = (p) =>
        process.platform === 'win32' && typeof fsSync.realpathSync.native === 'function'
          ? fsSync.realpathSync.native(p)
          : fsSync.realpathSync(p);
      const normCmp = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
      const realUnicodeHome = realpathNative(unicodeHome);
      const realNodeBin = realpathNative(nodePtr.binaryPath);
      const realMysqlBin = realpathNative(mysqlPtr.binaryPath);
      const homePrefix = normCmp(realUnicodeHome.endsWith(path.sep) ? realUnicodeHome : `${realUnicodeHome}${path.sep}`);
      assert.ok(normCmp(realNodeBin).startsWith(homePrefix), `Expected ${realNodeBin} inside ${realUnicodeHome}`);
      assert.ok(normCmp(realMysqlBin).startsWith(homePrefix), `Expected ${realMysqlBin} inside ${realUnicodeHome}`);
      const nodeStatBefore = await fs.stat(nodePtr.binaryPath);
      const mysqlStatBefore = await fs.stat(mysqlPtr.binaryPath);

      report.checks.zero_node_unicode_bootstrap = {
        passed: true,
        elapsedSec: Number(((Date.now() - tBoot0) / 1000).toFixed(2)),
        nodeVersion: nodePtr.version,
        mysqlVersion: mysqlPtr.version,
        savedProgressRevision: savedRev,
      };

      if (opts.skipRestart || (opts.offlineVerifyMode === 'none' && opts.persistProfileDir)) {
        report.checks.restart_phase_deferred = {
          passed: true,
          skippedRestart: true,
          offlineVerifyMode: opts.offlineVerifyMode,
          reason: 'external_offline_isolation_phase',
        };
      } else {
        // Phase 2 restart (verifying network block first if offlineVerifyMode != 'none')
        const wPort2 = await getFreePort();
        const rPort2 = await getFreePort();
        const dPort2 = await findAvailableMysqlPort([33086, 33087, 33088, 33089, 33085, 33084]);
        const bootEnv2 = {
          ...bootEnv1,
          DBSTUDIO_WEB_PORT: String(wPort2),
          DBSTUDIO_RUNNER_PORT: String(rPort2),
          DB_PORT: String(dPort2),
        };
        delete bootEnv2.DBSTUDIO_SETUP_ACCEPT;
        const launch2Spec = buildPlatformLauncherSpec(opts.releaseDir, bootEnv2, opts.offlineVerifyMode);
        const netCheck = await assertExternalNetworkBlockedIfRequested(opts.offlineVerifyMode, launch2Spec.seatBeltProfile, {
          managedNodeBin: nodePtr.binaryPath,
        });

        const tOff0 = Date.now();
        const child2 = spawn(launch2Spec.command, launch2Spec.args, { cwd: opts.releaseDir, env: launch2Spec.env, stdio: ['ignore', 'pipe', 'pipe'] });
        const getTail2 = attachPipeDrain(child2);
        try {
          const res2 = await exerciseLiveEndpoints(wPort2, rPort2, sampleQ, {
            putProgressRevision: false,
            shouldAbort: () => child2.exitCode !== null,
          });
          assert.equal(res2.runtimeInfo.runtime.nodeSource, 'managed');
          assert.equal(res2.runtimeInfo.runtime.mysqlSource, 'managed');
          assert.equal(res2.progressRevision, savedRev);
        } catch (err) {
          err.message = `${err.message}\n--- offline launcher tail ---\n${getTail2()}`;
          throw err;
        } finally {
          await stopLauncher(child2);
          assert.equal(await waitForPortFree(wPort2), true);
          assert.equal(await waitForPortFree(rPort2), true);
          assert.equal(await waitForPortFree(dPort2), true);
        }

        const nodeStatAfter = await fs.stat(nodePtr.binaryPath);
        const mysqlStatAfter = await fs.stat(mysqlPtr.binaryPath);
        assert.equal(nodeStatAfter.mtimeMs, nodeStatBefore.mtimeMs);
        assert.equal(mysqlStatAfter.mtimeMs, mysqlStatBefore.mtimeMs);

        const restartCheckKey = netCheck.kernelBlocked ? 'offline_restart' : 'normal_restart_network_enabled';
        report.checks[restartCheckKey] = {
          passed: true,
          elapsedSec: Number(((Date.now() - tOff0) / 1000).toFixed(2)),
          offlineVerifyMode: opts.offlineVerifyMode,
          networkIsolated: Boolean(netCheck.kernelBlocked),
          networkProbe: netCheck,
          binariesUntouched: true,
          persistedProgressRevision: savedRev,
        };
      }
    }

    report.ok = true;
    const jsonText = JSON.stringify(report, null, 2);
    if (opts.reportJson) {
      await fs.mkdir(path.dirname(opts.reportJson), { recursive: true });
      await fs.writeFile(opts.reportJson, jsonText + '\n');
    }
    console.log(jsonText);
  } finally {
    await fs.rm(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

main().catch((err) => {
  console.error('[verify-clean-machine-states] FAILED:', err);
  process.exit(1);
});
