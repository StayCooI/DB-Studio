import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { makeBootstrap, windowsBootstrapSql, windowsMysqlFlags } from '../scripts/mysql-bootstrap.mjs';
import {
  formatPortConflictMessage,
  formatProfileConflictMessage,
} from '../scripts/release-launcher.mjs';
import {
  TerminalLauncherError,
  normalizeWindowsEnv,
  sanitizeLauncherOutput,
  startAndWaitForReady,
} from '../scripts/verify-unpacked-runtime.mjs';

const projectRoot = path.resolve(import.meta.dirname, '..');

test('Windows provisions the same 24 restricted slots without an administrative client connection', () => {
  const plan = makeBootstrap('dbstudio_prov');
  const statements = windowsBootstrapSql(plan, 'test-secret').trim().split('\n');
  assert.equal(plan.slots.length, 24);
  assert.match(statements[0], /ALTER USER 'root'@'localhost' ACCOUNT LOCK/);
  assert.match(statements.at(-1), /^GRANT SHUTDOWN ON \*\.\* TO 'dbstudio_shutdown'@'127\.0\.0\.1';$/);
  for (const statement of statements) {
    assert.doesNotMatch(statement, /GRANT (?:ALL|FILE|PROCESS)|WITH GRANT OPTION/);
    assert.ok(statement.endsWith(';'));
  }
  const slotGrants = statements.filter((statement) => statement.includes(" TO 'dbs_stu_"));
  assert.equal(slotGrants.length, 24);
  for (const [index, grant] of slotGrants.entries()) {
    const number = String(index + 1).padStart(2, '0');
    assert.ok(grant.endsWith("`dbstudio_sbx_" + number + "`.* TO 'dbs_stu_" + number + "'@'127.0.0.1';"));
  }
});

test('Windows explicitly disables alternate transports and preserves a Unicode init-file path', () => {
  const initFile = 'C:\\Học SQL\\init.sql';
  assert.deepEqual(windowsMysqlFlags(initFile), [
    '--no-monitor', '--named-pipe=OFF', '--shared-memory=OFF', '--require-secure-transport=ON', '--init-file=' + initFile,
  ]);
  assert.equal(windowsMysqlFlags().some((flag) => flag.startsWith('--init-file')), false);
});

test('Windows listener checks distinguish wildcard and loopback owners independently of state language', async () => {
  const { parseWindowsListeners } = await import('../server/src/platform/windows.ts');
  assert.deepEqual(parseWindowsListeners([
    '  TCP    127.0.0.1:33070    0.0.0.0:0        LISTENING       1234',
    '  TCP    [::]:3100         [::]:0           ABHÖREN         997',
    '  TCP    127.0.0.1:33070    127.0.0.1:52344  ESTABLISHED     1234',
    '  UDP    0.0.0.0:33070      *:*                              567',
  ].join('\r\n')), [
    { address: '127.0.0.1', port: 33070, pid: 1234 },
    { address: '[::]', port: 3100, pid: 997 },
  ]);
});

test('Windows conflict messages instruct START-DB-STUDIO.cmd and DBSTUDIO_PREVIEW=1 (never .command or .sh)', () => {
  const portMsg = formatPortConflictMessage(
    'Cổng 4273 đang bận.',
    { version: '1.0.0', url: 'http://127.0.0.1:4273/#/' },
    'win32',
  );
  assert.match(portMsg, /START-DB-STUDIO\.cmd/);
  assert.match(portMsg, /set DBSTUDIO_PREVIEW=1/);
  assert.doesNotMatch(portMsg, /\.command|\.sh\b/);

  const lockMsg = formatProfileConflictMessage(
    { version: '1.0.0', pid: 4321, url: 'http://127.0.0.1:4273/#/' },
    'win32',
  );
  assert.match(lockMsg, /START-DB-STUDIO\.cmd/);
  assert.match(lockMsg, /set DBSTUDIO_PREVIEW=1/);
  assert.doesNotMatch(lockMsg, /\.command|\.sh\b/);
});

test('Windows zero-Node PowerShell bootstrapper verifies SHA-256 without UAC/Admin elevation and invokes setup-wizard under JobObject', async () => {
  const cmdContent = await fs.readFile(path.join(projectRoot, 'START-DB-STUDIO.cmd'), 'utf8');
  assert.match(cmdContent, /windows-platform\.ps1" Launch/);
  assert.doesNotMatch(cmdContent, /runas|Verb RunAs/i);

  const psBoot = await fs.readFile(path.join(projectRoot, 'scripts/setup-bootstrap.ps1'), 'utf8');
  assert.match(psBoot, /runtime-manifest\.json/);
  assert.match(psBoot, /Get-FileHash -LiteralPath .* -Algorithm SHA256/);
  assert.match(psBoot, /Expand-Archive/);
  assert.match(psBoot, /8\\\.4\\\./);
  assert.match(psBoot, /setup-wizard\.mjs/);
  assert.doesNotMatch(psBoot, /Start-Process.*-Verb RunAs/i);

  const psPlat = await fs.readFile(path.join(projectRoot, 'scripts/windows-platform.ps1'), 'utf8');
  assert.match(psPlat, /setup-bootstrap\.ps1/);
  assert.match(psPlat, /\[DbStudioJob\]::RunEntry/);
  assert.match(psPlat, /\[DbStudioJob\]::Run/);

  const prereq = await fs.readFile(path.join(projectRoot, 'scripts/windows-prerequisites.mjs'), 'utf8');
  assert.match(prereq, /resolveManagedMysqlBasedir/);
  assert.match(prereq, /8\\\.4\\\./);
});

test('Windows RC packaging resolves npm-cli.js without shell, keeps --no-bin-links, and escapes Compress-Archive paths', async () => {
  const {
    buildWindowsCompressArchiveInvocation,
    getNpmPackagingCommands,
    resolveNpmInvocation,
  } = await import('../scripts/package-release.mjs');

  const nodeExe = "C:\\Program Files\\Học SQL O'Connor\\nodejs\\node.exe";
  const npmCli = "C:\\Program Files\\Học SQL O'Connor\\nodejs\\node_modules\\npm\\bin\\npm-cli.js";
  const npmPkg = "C:\\Program Files\\Học SQL O'Connor\\nodejs\\node_modules\\npm\\package.json";
  const files = new Map([
    [nodeExe.toLowerCase(), 'MZ'],
    [npmCli.toLowerCase(), '/* npm */'],
    [npmPkg.toLowerCase(), JSON.stringify({ name: 'npm', version: '11.19.1' })],
  ]);
  const inv = resolveNpmInvocation({
    platform: 'win32',
    execPath: nodeExe,
    env: {},
    fsImpl: {
      statSync: (p) => {
        const v = files.get(String(p).toLowerCase());
        if (v === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        return { isFile: () => true, size: v.length };
      },
      realpathSync: (p) => p,
      readFileSync: (p) => files.get(String(p).toLowerCase()),
    },
  });
  assert.equal(inv.mode, 'node-npm-cli');
  assert.equal(inv.command, nodeExe);
  assert.deepEqual(inv.prefixArgs, [npmCli]);

  const [installArgs, ciArgs] = getNpmPackagingCommands('windows-x64');
  assert.deepEqual(installArgs, ['install', '--package-lock-only', '--omit=dev', '--ignore-scripts', '--no-audit']);
  assert.deepEqual(ciArgs, ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-bin-links']);

  const src = "D:\\Hồ Sơ O'Connor\\[RC]\\DB-Studio-v1.0.0-Complete-Exam-Edition-windows-x64-RC";
  const dst = `${src}.zip`;
  const ps = buildWindowsCompressArchiveInvocation(src, dst, {});
  assert.equal(ps.command, 'powershell.exe');
  assert.match(ps.args.at(-1), /\$ErrorActionPreference = 'Stop'/);
  assert.match(ps.args.at(-1), /Compress-Archive -LiteralPath \$src -DestinationPath \$dst/);
  assert.equal(/\s-Force\b/.test(ps.args.at(-1)), false);
  assert.equal(ps.env.DBSTUDIO_ARCHIVE_SRC, src);
  assert.equal(ps.env.DBSTUDIO_ARCHIVE_DST, dst);
});

// ---------------------------------------------------------------------------
// [SIMULATED WIN32 DISCOVERY & CONSENT] Reference Contract Evaluator
// ---------------------------------------------------------------------------

function parseProbeJsonOutput(stdout) {
  const lines = String(stdout ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i].startsWith('{') && lines[i].endsWith('}')) {
      try {
        return JSON.parse(lines[i]);
      } catch {
        // continue
      }
    }
  }
  return null;
}

function evaluateNodeCandidate(candidatePath, probeResult) {
  if (!probeResult || probeResult.spawnError) {
    return { ok: false, reason: `spawn_error:${sanitizeLauncherOutput(probeResult?.spawnError || 'unknown')}` };
  }
  if (probeResult.timedOut) {
    return { ok: false, reason: 'timeout' };
  }
  if (probeResult.exitCode !== 0) {
    return { ok: false, reason: `exit_${probeResult.exitCode}:${sanitizeLauncherOutput(probeResult.stderr || '')}` };
  }
  const parsed = parseProbeJsonOutput(probeResult.stdout);
  if (!parsed || typeof parsed.v !== 'string') {
    return { ok: false, reason: `invalid_json:${sanitizeLauncherOutput(probeResult.stdout || '')}` };
  }
  const major = Number.parseInt(parsed.v.split('.')[0], 10);
  if (parsed.p !== 'win32') {
    return { ok: false, reason: `unsupported_platform:${parsed.p}` };
  }
  if (parsed.a !== 'x64') {
    return { ok: false, reason: `unsupported_arch:${parsed.a}` };
  }
  if (major !== 24) {
    return { ok: false, reason: `unsupported_major:${parsed.v}` };
  }
  return { ok: true, path: candidatePath, version: parsed.v, arch: parsed.a, platform: parsed.p };
}

function resolveNodeDiscovery({ overrideBin, managedBin, systemBins = [], env = {}, probeFn }) {
  const candidates = [];
  if (overrideBin) candidates.push({ source: 'override', path: overrideBin });
  if (managedBin) candidates.push({ source: 'managed', path: managedBin });
  if (env.DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY !== '1') {
    for (const p of systemBins) {
      candidates.push({ source: 'system', path: p });
    }
  }
  const seen = new Set();
  const diagnostics = [];
  for (const item of candidates) {
    const key = item.path.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const res = evaluateNodeCandidate(item.path, probeFn(item.path));
    if (res.ok) {
      return { selected: { ...res, source: item.source }, diagnostics };
    }
    diagnostics.push({ source: item.source, path: item.path, reason: res.reason });
  }
  return { selected: null, diagnostics };
}

function evaluateConsentGate({ hasCompatibleNode, isInteractive, env = {} }) {
  if (hasCompatibleNode) {
    return { action: 'use_existing', prompted: false, downloaded: false };
  }
  if (env.DBSTUDIO_SETUP_ACCEPT === '0') {
    return { action: 'reject', code: 'ERR_SETUP_DECLINED', prompted: false, downloaded: false };
  }
  if (env.DBSTUDIO_SETUP_ACCEPT === '1') {
    return { action: 'download_with_integrity_checks', prompted: false, downloaded: true };
  }
  if (!isInteractive) {
    return { action: 'reject', code: 'ERR_NONINTERACTIVE_CONSENT_REQUIRED', prompted: false, downloaded: false };
  }
  return { action: 'prompt_user', prompted: true, downloaded: false };
}

test('[SIMULATED WIN32 DISCOVERY & CONSENT] 1-5: Node 24 x64 version/arch/dedup/Unicode path rules', () => {
  // 1. Valid Node 24.x x64
  for (const v of ['24.22.3', '24.23.0']) {
    const res = evaluateNodeCandidate('C:\\Program Files\\nodejs\\node.exe', {
      exitCode: 0,
      stdout: JSON.stringify({ v, a: 'x64', p: 'win32' }),
    });
    assert.equal(res.ok, true);
    assert.equal(res.version, v);
  }

  // 2. Node 22.x and 25.x rejected
  for (const v of ['22.12.0', '25.0.0']) {
    const res = evaluateNodeCandidate('C:\\node\\node.exe', {
      exitCode: 0,
      stdout: JSON.stringify({ v, a: 'x64', p: 'win32' }),
    });
    assert.equal(res.ok, false);
    assert.match(res.reason, /unsupported_major/);
  }

  // 3. Wrong architecture rejected
  for (const a of ['ia32', 'x86', 'arm64']) {
    const res = evaluateNodeCandidate('C:\\node\\node.exe', {
      exitCode: 0,
      stdout: JSON.stringify({ v: '24.22.3', a, p: 'win32' }),
    });
    assert.equal(res.ok, false);
    assert.match(res.reason, /unsupported_arch/);
  }

  // 4. First candidate invalid (22.12.0 x64), duplicate rejected once, second (24.22.3 x64) selected
  const probed = [];
  const dedupRes = resolveNodeDiscovery({
    systemBins: ['C:\\Node22\\node.exe', 'c:\\node22\\node.exe', 'C:\\Node24\\node.exe'],
    probeFn: (p) => {
      probed.push(p);
      if (p.toLowerCase().includes('node22')) {
        return { exitCode: 0, stdout: JSON.stringify({ v: '22.12.0', a: 'x64', p: 'win32' }) };
      }
      return { exitCode: 0, stdout: JSON.stringify({ v: '24.22.3', a: 'x64', p: 'win32' }) };
    },
  });
  assert.equal(dedupRes.selected?.path, 'C:\\Node24\\node.exe');
  assert.equal(probed.length, 2);
  assert.equal(dedupRes.diagnostics.length, 1);

  // 5. Vietnamese Unicode path with spaces accepted
  const unicodePath = 'C:\\Hồ Sơ Học Viên\\Node 24 LTS\\node.exe';
  const unicodeRes = resolveNodeDiscovery({
    systemBins: [unicodePath],
    probeFn: () => ({ exitCode: 0, stdout: JSON.stringify({ v: '24.22.3', a: 'x64', p: 'win32' }) }),
  });
  assert.equal(unicodeRes.selected?.path, unicodePath);
});

test('[SIMULATED WIN32 DISCOVERY & CONSENT] 6-8: Probe failures, secret redaction, precedence & discovery disable', () => {
  // 6. Native command failures & multiline warning prefix + secret redaction
  const failCases = [
    { exitCode: 1, stderr: 'Authorization: Bearer secret_tok_123' },
    { spawnError: 'ENOENT https://user:pass@proxy.local' },
    { timedOut: true },
    { exitCode: 0, stdout: 'not-json-output' },
  ];
  for (const fc of failCases) {
    const r = evaluateNodeCandidate('C:\\bad\\node.exe', fc);
    assert.equal(r.ok, false);
    assert.doesNotMatch(r.reason, /secret_tok_123|user:pass/);
  }
  const multilineOk = evaluateNodeCandidate('C:\\warn\\node.exe', {
    exitCode: 0,
    stdout: 'ExperimentalWarning: something\n{"v":"24.22.3","a":"x64","p":"win32"}\n',
  });
  assert.equal(multilineOk.ok, true);

  // 7. Precedence: override > managed > system
  const managedOverSystem = resolveNodeDiscovery({
    managedBin: 'C:\\DBStudio\\runtime\\node\\node.exe',
    systemBins: ['C:\\Program Files\\nodejs\\node.exe'],
    probeFn: () => ({ exitCode: 0, stdout: JSON.stringify({ v: '24.22.3', a: 'x64', p: 'win32' }) }),
  });
  assert.equal(managedOverSystem.selected?.source, 'managed');

  const overrideOverManaged = resolveNodeDiscovery({
    overrideBin: 'D:\\Custom\\node.exe',
    managedBin: 'C:\\DBStudio\\runtime\\node\\node.exe',
    systemBins: ['C:\\Program Files\\nodejs\\node.exe'],
    probeFn: () => ({ exitCode: 0, stdout: JSON.stringify({ v: '24.22.3', a: 'x64', p: 'win32' }) }),
  });
  assert.equal(overrideOverManaged.selected?.source, 'override');

  // 8. DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY=1 skips system PATH
  const disabledRes = resolveNodeDiscovery({
    systemBins: ['C:\\Program Files\\nodejs\\node.exe'],
    env: { DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY: '1' },
    probeFn: () => ({ exitCode: 0, stdout: JSON.stringify({ v: '24.22.3', a: 'x64', p: 'win32' }) }),
  });
  assert.equal(disabledRes.selected, null);
});

test('[SIMULATED WIN32 DISCOVERY & CONSENT] 9-12: Consent gate & existing Node behavior', () => {
  // 9. Non-interactive without DBSTUDIO_SETUP_ACCEPT=1 fails with ERR_NONINTERACTIVE_CONSENT_REQUIRED
  const nonInteractive = evaluateConsentGate({
    hasCompatibleNode: false,
    isInteractive: false,
    env: { DBSTUDIO_NO_BROWSER: '1' },
  });
  assert.equal(nonInteractive.action, 'reject');
  assert.equal(nonInteractive.code, 'ERR_NONINTERACTIVE_CONSENT_REQUIRED');
  assert.equal(nonInteractive.prompted, false);
  assert.equal(nonInteractive.downloaded, false);

  // 10. DBSTUDIO_SETUP_ACCEPT=0 rejects immediately
  const declined = evaluateConsentGate({
    hasCompatibleNode: false,
    isInteractive: true,
    env: { DBSTUDIO_SETUP_ACCEPT: '0' },
  });
  assert.equal(declined.action, 'reject');
  assert.equal(declined.downloaded, false);

  // 11. DBSTUDIO_SETUP_ACCEPT=1 permits download with integrity checks
  const accepted = evaluateConsentGate({
    hasCompatibleNode: false,
    isInteractive: false,
    env: { DBSTUDIO_SETUP_ACCEPT: '1' },
  });
  assert.equal(accepted.action, 'download_with_integrity_checks');
  assert.equal(accepted.downloaded, true);

  // 12. Existing compatible Node 24.x x64 does NOT prompt or download
  const existing = evaluateConsentGate({
    hasCompatibleNode: true,
    isInteractive: false,
    env: {},
  });
  assert.equal(existing.action, 'use_existing');
  assert.equal(existing.prompted, false);
  assert.equal(existing.downloaded, false);
});

// ---------------------------------------------------------------------------
// [STATIC PS5.1 CONTRACT]
// ---------------------------------------------------------------------------

test('[STATIC PS5.1 CONTRACT] setup-bootstrap.ps1 uses PS 5.1-safe native probe, stderr diagnostics, and consent gate', async () => {
  const psBoot = await fs.readFile(path.join(projectRoot, 'scripts/setup-bootstrap.ps1'), 'utf8');
  assert.match(psBoot, /function Invoke-DbStudioNativeProbe/);
  assert.match(psBoot, /ProcessStartInfo/);
  assert.match(psBoot, /function Test-Node24X64/);
  assert.match(psBoot, /function Test-Mysql84X64/);
  assert.match(psBoot, /function Test-IsInteractiveSession/);
  assert.match(psBoot, /Get-Command\s+node\.exe\s+-All/);
  assert.match(psBoot, /HashSet/);
  assert.match(psBoot, /\[Console\]::Error\.WriteLine/);
  assert.match(psBoot, /ERR_NONINTERACTIVE_CONSENT_REQUIRED/);
  assert.match(psBoot, /'scripts\/setup-wizard\.mjs'/);

  // Disallowed PS 7+ / unsafe constructs
  assert.doesNotMatch(psBoot, /ArgumentList\s*=/);
  assert.doesNotMatch(psBoot, /\?\./);
  assert.doesNotMatch(psBoot, /\?\?/);
  assert.doesNotMatch(psBoot, /-AsHashtable/);

  // Single Write-Output contract
  const writeOutputCount = (psBoot.match(/\bWrite-Output\b/g) || []).length;
  assert.equal(writeOutputCount, 1);

  // Integrity & lock checks
  assert.match(psBoot, /Mutex|SetupLock|setup\.lock/i);
  assert.match(psBoot, /Tls12/);
  assert.match(psBoot, /SHA256/);
  assert.match(psBoot, /sizeBytes/);

  // Zero unbraced $Identifier: variable-drive pitfalls inside double-quoted strings (PS 5.1 parse error)
  const psValidScopes = /^(?:global|local|script|private|using|env|function|variable|alias)$/i;
  for (const relPath of ['scripts/setup-bootstrap.ps1', 'scripts/windows-platform.ps1']) {
    const src = await fs.readFile(path.join(projectRoot, relPath), 'utf8');
    const dqStrings = [];
    let i = 0;
    while (i < src.length) {
      const ch = src[i];
      if (ch === '#') {
        while (i < src.length && src[i] !== '\n') i += 1;
        continue;
      }
      if (ch === "'") {
        i += 1;
        while (i < src.length) {
          if (src[i] === "'" && src[i + 1] === "'") { i += 2; continue; }
          if (src[i] === "'") { i += 1; break; }
          i += 1;
        }
        continue;
      }
      if (ch === '"') {
        const line = src.slice(0, i).split('\n').length;
        i += 1;
        let buf = '';
        while (i < src.length) {
          if (src[i] === '`' && i + 1 < src.length) {
            buf += src[i] + src[i + 1];
            i += 2;
            continue;
          }
          if (src[i] === '"' && src[i + 1] === '"') {
            buf += '""';
            i += 2;
            continue;
          }
          if (src[i] === '"') { i += 1; break; }
          buf += src[i];
          i += 1;
        }
        dqStrings.push({ line, text: buf });
        continue;
      }
      i += 1;
    }
    const offenders = [];
    for (const item of dqStrings) {
      for (const m of item.text.matchAll(/(?<!`)\$([A-Za-z_][A-Za-z0-9_]*):/g)) {
        if (!psValidScopes.test(m[1])) {
          offenders.push(`${relPath}:${item.line} $${m[1]}:`);
        }
      }
    }
    assert.deepEqual(offenders, [], `Unbraced PowerShell $var: inside double-quoted strings: ${offenders.join(', ')}`);
  }
});

// ---------------------------------------------------------------------------
// [REAL HOST HARNESS PROCESS]
// ---------------------------------------------------------------------------

async function getFreePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function makeFakeLauncherSpawn(command, args, { onSpawn } = {}) {
  return (releaseDir, extraEnv) => {
    const child = spawn(command, args, {
      cwd: releaseDir,
      env: normalizeWindowsEnv(process.env, extraEnv),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (c) => { stdout += c.toString(); });
    child.stderr?.on('data', (c) => { stderr += c.toString(); });
    let spawnError = null;
    let exitInfo = null;
    const done = new Promise((resolve) => {
      child.once('error', (err) => {
        spawnError = err;
        resolve({ code: 1, signal: null, error: err.message });
      });
      child.once('close', (code, signal) => {
        exitInfo = { code, signal };
        resolve({ code, signal, error: null });
      });
    });
    const proc = {
      child,
      done,
      getTerminalState: () => {
        if (spawnError) return { kind: 'spawn_error', error: spawnError };
        if (exitInfo) {
          if (exitInfo.signal) return { kind: 'signal', signal: exitInfo.signal };
          return { kind: 'exit', code: exitInfo.code };
        }
        if (child.signalCode) return { kind: 'signal', signal: child.signalCode };
        if (child.exitCode !== null) return { kind: 'exit', code: child.exitCode };
        return null;
      },
      output: () => sanitizeLauncherOutput(`${stdout}\n${stderr}`),
    };
    onSpawn?.(proc);
    return proc;
  };
}

test('[REAL HOST HARNESS PROCESS] 13: premature exit, spawn error, and SIGKILL fail fast (<2500ms) with redacted TerminalLauncherError', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-harness-13-'));
  try {
    const ports = { webPort: await getFreePort(), runnerPort: await getFreePort(), dbPort: await getFreePort() };

    // 13a. Premature exit(1) with secret in stdout/stderr
    const t0 = Date.now();
    await assert.rejects(
      () => startAndWaitForReady(tmpDir, {}, {
        ...ports,
        timeoutMs: 55_000,
        spawnImpl: makeFakeLauncherSpawn(process.execPath, [
          '-e',
          'console.log("[Buoc 1] token=ghp_1234567890abcdef"); console.error("https://alice:s3cr3t@example.com"); process.exit(1);',
        ]),
      }),
      (err) => {
        assert.ok(err instanceof TerminalLauncherError);
        assert.equal(err.exitCode, 1);
        assert.match(err.launcherOutput, /\[Buoc 1\]/);
        assert.doesNotMatch(err.launcherOutput, /ghp_1234567890abcdef|alice:s3cr3t/);
        return true;
      },
    );
    assert.ok(Date.now() - t0 < 2500, 'Premature exit must fail fast');

    // 13b. Spawn error (ENOENT)
    const t1 = Date.now();
    await assert.rejects(
      () => startAndWaitForReady(tmpDir, {}, {
        ...ports,
        timeoutMs: 55_000,
        spawnImpl: makeFakeLauncherSpawn(path.join(tmpDir, 'nonexistent-binary-xyz'), []),
      }),
      (err) => {
        assert.ok(err instanceof TerminalLauncherError);
        assert.equal(err.code, 'ENOENT');
        return true;
      },
    );
    assert.ok(Date.now() - t1 < 2500, 'Spawn error must fail fast');

    // 13c. Signal termination via parent-owned ChildProcess.kill('SIGKILL')
    // (on Windows, uv_process_kill sets handle->signum on the parent handle, whereas child self-kill uses uv_kill/TerminateProcess with exit code 1)
    let ownedProc = null;
    let ownedChild = null;
    let readyTimer = null;
    let readySettled = false;
    let readyStdout = '';
    let settleReady = null;
    let failReady = null;
    const readyPromise = new Promise((resolve, reject) => {
      settleReady = () => {
        if (readySettled) return;
        readySettled = true;
        resolve();
      };
      failReady = (err) => {
        if (readySettled) return;
        readySettled = true;
        reject(err);
      };
    });
    let waitPromise = null;
    try {
      readyTimer = setTimeout(() => {
        failReady(new Error('Child process did not emit READY within 5000ms'));
      }, 5_000);

      waitPromise = startAndWaitForReady(tmpDir, {}, {
        ...ports,
        timeoutMs: 55_000,
        intervalMs: 100,
        spawnImpl: makeFakeLauncherSpawn(
          process.execPath,
          ['-e', 'process.stdout.write("READY\\n"); setInterval(() => {}, 1000);'],
          {
            onSpawn: (proc) => {
              ownedProc = proc;
              ownedChild = proc.child;
              proc.child.stdout?.on('data', (chunk) => {
                if (readySettled) return;
                readyStdout += chunk.toString();
                if (readyStdout.includes('READY')) {
                  settleReady();
                }
              });
              proc.child.once('error', (err) => {
                failReady(new Error(`Child emitted error before READY: ${err.message}`));
              });
              proc.child.once('close', (code, signal) => {
                failReady(new Error(`Child closed before READY (code=${code}, signal=${signal})`));
              });
            },
          },
        ),
      });
      waitPromise.catch(() => {});

      await readyPromise;
      clearTimeout(readyTimer);
      readyTimer = null;

      assert.ok(ownedChild, 'Expected spawned child handle');
      assert.equal(ownedChild.exitCode, null);
      assert.equal(ownedChild.signalCode, null);

      const tKill = Date.now();
      const killAccepted = ownedChild.kill('SIGKILL');
      assert.equal(killAccepted, true);

      await assert.rejects(
        () => waitPromise,
        (err) => {
          assert.ok(err instanceof TerminalLauncherError);
          assert.equal(err.terminal, true);
          assert.equal(err.signal, 'SIGKILL');
          assert.equal(err.exitCode, null);
          assert.equal(err.code, null);
          assert.match(err.message, /Launcher terminated prematurely with signal \(SIGKILL\)/);
          assert.equal(ownedChild.signalCode, 'SIGKILL');
          assert.equal(ownedChild.exitCode, null);
          return true;
        },
      );
      assert.ok(Date.now() - tKill < 2500, 'Parent SIGKILL must fail fast');
    } finally {
      if (readyTimer) clearTimeout(readyTimer);
      if (ownedChild && ownedChild.exitCode === null && ownedChild.signalCode === null) {
        try {
          ownedChild.kill('SIGKILL');
        } catch {
          // Already terminated
        }
      }
      if (ownedProc) {
        await ownedProc.done;
      }
      if (waitPromise) {
        await waitPromise.catch(() => {});
      }
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('[REAL HOST HARNESS PROCESS] 14: startup timeout kills child process, closes bound test port, and normalizeWindowsEnv coalesces PATH/Path', async () => {
  // normalizeWindowsEnv check
  const merged = normalizeWindowsEnv(
    { PATH: 'C:\\Windows\\System32', FOO: '1' },
    { Path: 'C:\\Node24;C:\\Windows\\System32', bar: '2' },
    'win32',
  );
  assert.equal(merged.Path, 'C:\\Node24;C:\\Windows\\System32');
  assert.equal('PATH' in merged, false);
  assert.equal(merged.FOO, '1');
  assert.equal(merged.bar, '2');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-harness-14-'));
  try {
    const webPort = await getFreePort();
    const runnerPort = await getFreePort();
    const dbPort = await getFreePort();

    // Child binds webPort on 127.0.0.1 and never serves /__dbstudio_runtime.json
    const script = `
      const http = require('node:http');
      const s = http.createServer((req, res) => { res.statusCode = 503; res.end('not ready'); });
      s.listen(${webPort}, '127.0.0.1', () => { console.log('LISTENING'); });
      setInterval(() => {}, 1000);
    `;

    await assert.rejects(
      () => startAndWaitForReady(tmpDir, {}, {
        webPort,
        runnerPort,
        dbPort,
        timeoutMs: 500,
        intervalMs: 100,
        spawnImpl: makeFakeLauncherSpawn(process.execPath, ['-e', script]),
      }),
      /Timed out waiting for launcher ready/,
    );

    // Verify webPort is closed and reusable immediately after startAndWaitForReady rejects
    const probeServer = net.createServer();
    await new Promise((resolve, reject) => {
      probeServer.once('error', reject);
      probeServer.listen(webPort, '127.0.0.1', resolve);
    });
    await new Promise((resolve) => probeServer.close(resolve));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
