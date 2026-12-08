import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import mysql from 'mysql2/promise';
import { makeBootstrap, windowsBootstrapSql, windowsMysqlFlags } from '../scripts/mysql-bootstrap.mjs';
import { ProfileLock } from '../scripts/profile-lock.mjs';
import { WINDOWS_HELPER_TIMEOUT_MS } from '../server/src/platform/windows.ts';
import {
  InstanceLock,
  InstanceLockError,
  POSIX_KERNEL_GUARD_TIMEOUT_MS,
  WINDOWS_KERNEL_GUARD_TIMEOUT_MS,
  getProcessIdentity,
  removeGuardMarkerSafe,
  runWithKernelGuardLock,
  sanitizeGuardStderr,
} from '../server/src/sandbox/instanceLock.ts';
import { classifyRuntimeError } from '../scripts/runtime-manager.mjs';
import {
  assertBootstrapFileAbsentBeforeReady,
  cleanupOwnedBootstrapInitFile,
  executeWindowsStartupLifecycle,
  finalizeFailedStartupCleanup,
  isRetryableStartupConnectionError,
  waitForConnection,
  writeOwnedBootstrapInitFile,
} from '../scripts/mysql-sandbox.mjs';
import {
  formatPortConflictMessage,
  formatProfileConflictMessage,
  resolveServiceReadyTimeoutMs,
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
  assert.match(psBoot, /\[IO\.Compression\.ZipFile\]::ExtractToDirectory/);
  assert.doesNotMatch(psBoot, /\bExpand-Archive\b/);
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
    assert.ok(Date.now() - t0 < 5000, 'Premature exit must fail fast');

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
    assert.ok(Date.now() - t1 < 5000, 'Spawn error must fail fast');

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
        failReady(new Error('Child process did not emit READY within 10000ms'));
      }, 10_000);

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
      assert.ok(Date.now() - tKill < 5000, 'Parent SIGKILL must fail fast');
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

// ---------------------------------------------------------------------------
// Round 8B Production Regression Tests (RC1 + RC2) — calls scripts/mysql-sandbox.mjs directly
// ---------------------------------------------------------------------------

function makeReadinessState() {
  return {
    attempted: false,
    deadlineMs: 20_000,
    connectTimeoutMs: 1000,
    identityQueryTimeoutMs: 1500,
    elapsedMs: null,
    attemptCount: 0,
    retryCount: 0,
    errorCountsByCode: {},
    lastAttemptStage: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    succeeded: false,
  };
}

async function createIdentityFixture(prefix) {
  const realpathFn = process.platform === 'win32' ? fsSync.realpathSync.native : fsSync.realpathSync;
  const rawDir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const rootDir = realpathFn(rawDir);
  const dataDir = path.join(rootDir, 'data');
  const pidFile = path.join(rootDir, 'mysqld.pid');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(pidFile, `${process.pid}\n`, 'utf8');
  const uuid = '11111111-2222-3333-4444-555555555555';
  const port = 57149;
  const identity = { uuid, dataDir, pidFile, port, socket: null, pid: process.pid };
  const validRow = { uuid, datadir: dataDir, pidFile, socket: '', port, socketOnly: 0 };
  return { rootDir, dataDir, pidFile, identity, validRow, realpathFn };
}

function makeFakeConn(row, { onQuery = null, onDestroy = null } = {}) {
  const state = { destroyed: false, ended: false, queryTimeouts: [] };
  return {
    state,
    conn: {
      async query(queryOpts) {
        state.queryTimeouts.push(queryOpts?.timeout ?? null);
        if (onQuery) return onQuery(queryOpts);
        return [[row]];
      },
      destroy() {
        state.destroyed = true;
        onDestroy?.();
      },
      async end() {
        state.ended = true;
      },
    },
  };
}

test('Round 8B RC1 [PRODUCTION]: ECONNREFUSED -> ETIMEDOUT -> success and exact Round 8A retry sequence (10x ECONNREFUSED + ETIMEDOUT)', async () => {
  const fx = await createIdentityFixture('dbstudio-r8b-rc1-seq-');
  try {
    // 1. Minimal ECONNREFUSED -> ETIMEDOUT -> success
    let clock = 0;
    let calls = 0;
    const okConn1 = makeFakeConn(fx.validRow);
    const readiness1 = makeReadinessState();
    const got1 = await waitForConnection(
      { host: '127.0.0.1', port: fx.identity.port },
      fx.identity,
      {
        windowsStartup: true,
        deadlineMs: 20_000,
        connectTimeoutMs: 1000,
        retryDelayMs: 150,
        now: () => clock,
        sleep: async (ms) => { clock += ms; },
        assertContinuingFn: () => {},
        isAbortingFn: () => false,
        abortWakePromise: null,
        readinessState: readiness1,
        onConnected: () => {},
        createConnection: async () => {
          calls += 1;
          if (calls === 1) {
            clock += 10;
            throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:57149'), { code: 'ECONNREFUSED' });
          }
          if (calls === 2) {
            clock += 1000;
            throw Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' });
          }
          clock += 40;
          return okConn1.conn;
        },
      },
    );
    assert.equal(got1, okConn1.conn);
    assert.equal(okConn1.state.destroyed, false);
    assert.equal(readiness1.succeeded, true);
    assert.equal(readiness1.attemptCount, 3);
    assert.equal(readiness1.retryCount, 2);
    assert.deepEqual(readiness1.errorCountsByCode, { ECONNREFUSED: 1, ETIMEDOUT: 1 });

    // 2. Exact Round 8A sequence: 10x ECONNREFUSED (~1597ms) + 1x ETIMEDOUT (1000ms -> ~2597ms) -> success on attempt 12
    clock = 0;
    calls = 0;
    const okConn2 = makeFakeConn(fx.validRow);
    const readiness2 = makeReadinessState();
    const got2 = await waitForConnection(
      () => ({ host: '127.0.0.1', port: fx.identity.port }),
      fx.identity,
      {
        windowsStartup: true,
        deadlineMs: 20_000,
        connectTimeoutMs: 1000,
        retryDelayMs: 150,
        now: () => clock,
        sleep: async (ms) => { clock += ms; },
        assertContinuingFn: () => {},
        isAbortingFn: () => false,
        abortWakePromise: null,
        readinessState: readiness2,
        onConnected: () => {},
        createConnection: async (opts) => {
          calls += 1;
          assert.ok(opts.connectTimeout > 0 && opts.connectTimeout <= 1000);
          if (calls <= 10) {
            clock += 10;
            throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:57149'), { code: 'ECONNREFUSED' });
          }
          if (calls === 11) {
            clock += 1000;
            throw Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' });
          }
          clock += 25;
          return okConn2.conn;
        },
      },
    );
    assert.equal(got2, okConn2.conn);
    assert.equal(readiness2.succeeded, true);
    assert.equal(readiness2.attemptCount, 12);
    assert.equal(readiness2.retryCount, 11);
    assert.deepEqual(readiness2.errorCountsByCode, { ECONNREFUSED: 10, ETIMEDOUT: 1 });
    assert.ok(readiness2.elapsedMs > 2500 && readiness2.elapsedMs < 20_000);

    // 3. Transient PROTOCOL_SEQUENCE_TIMEOUT retried on Windows startup (handshake & identity_query), rejected when windowsStartup=false
    assert.equal(
      isRetryableStartupConnectionError({ code: 'PROTOCOL_SEQUENCE_TIMEOUT' }, { stage: 'create_connection', windowsStartup: true }),
      true,
    );
    assert.equal(
      isRetryableStartupConnectionError({ code: 'PROTOCOL_SEQUENCE_TIMEOUT' }, { stage: 'identity_query', windowsStartup: true }),
      true,
    );
    assert.equal(
      isRetryableStartupConnectionError({ code: 'PROTOCOL_SEQUENCE_TIMEOUT' }, { stage: 'create_connection', windowsStartup: false }),
      false,
    );
    assert.equal(
      isRetryableStartupConnectionError({ code: 'ETIMEDOUT' }, { stage: 'create_connection', windowsStartup: false }),
      false,
    );
    assert.equal(
      isRetryableStartupConnectionError({ code: 'ETIMEDOUT' }, { stage: 'identity_query', windowsStartup: true }),
      false,
    );
    assert.equal(
      isRetryableStartupConnectionError({ code: 'ENOENT' }, { stage: 'prepare_options', windowsStartup: true }),
      false,
    );

    clock = 0;
    calls = 0;
    const destroyedQueryConns = [];
    const okConn3 = makeFakeConn(fx.validRow);
    const readiness3 = makeReadinessState();
    const got3 = await waitForConnection(
      { host: '127.0.0.1', port: fx.identity.port },
      fx.identity,
      {
        windowsStartup: true,
        deadlineMs: 20_000,
        connectTimeoutMs: 1000,
        retryDelayMs: 100,
        now: () => clock,
        sleep: async (ms) => { clock += ms; },
        assertContinuingFn: () => {},
        isAbortingFn: () => false,
        abortWakePromise: null,
        readinessState: readiness3,
        onConnected: () => {},
        createConnection: async () => {
          calls += 1;
          if (calls === 1) {
            clock += 400;
            throw Object.assign(new Error('Handshake inactivity timeout'), { code: 'PROTOCOL_SEQUENCE_TIMEOUT' });
          }
          if (calls === 2) {
            const slowQuery = makeFakeConn(fx.validRow, {
              onQuery: async () => {
                clock += 500;
                throw Object.assign(new Error('Query inactivity timeout'), { code: 'PROTOCOL_SEQUENCE_TIMEOUT' });
              },
              onDestroy: () => destroyedQueryConns.push(2),
            });
            return slowQuery.conn;
          }
          clock += 20;
          return okConn3.conn;
        },
      },
    );
    assert.equal(got3, okConn3.conn);
    assert.deepEqual(destroyedQueryConns, [2], 'Failed identity_query connection must be destroyed');
    assert.equal(readiness3.errorCountsByCode.PROTOCOL_SEQUENCE_TIMEOUT, 2);
    assert.equal(readiness3.attemptCount, 3);
  } finally {
    await fs.rm(fx.rootDir, { recursive: true, force: true });
  }
});

test('Round 8B RC1 [PRODUCTION]: repeated timeouts bound per-attempt connectTimeout to remaining budget and stop at deadline', async () => {
  const fx = await createIdentityFixture('dbstudio-r8b-rc1-budget-');
  try {
    let clock = 0;
    const deadlineMs = 2600;
    const seen = [];
    const readiness = makeReadinessState();
    await assert.rejects(
      () => waitForConnection(
        { host: '127.0.0.1', port: fx.identity.port },
        fx.identity,
        {
          windowsStartup: true,
          deadlineMs,
          connectTimeoutMs: 1000,
          retryDelayMs: 150,
          now: () => clock,
          sleep: async (ms) => {
            assert.ok(clock + ms <= deadlineMs, `Sleep ${ms}ms at ${clock}ms exceeded deadline ${deadlineMs}ms`);
            clock += ms;
          },
          assertContinuingFn: () => {},
          isAbortingFn: () => false,
          abortWakePromise: null,
          readinessState: readiness,
          createConnection: async (opts) => {
            const remaining = deadlineMs - clock;
            assert.ok(remaining > 0, `Attempt started at ${clock}ms >= deadline ${deadlineMs}ms`);
            assert.ok(
              opts.connectTimeout <= remaining,
              `connectTimeout ${opts.connectTimeout}ms exceeded remaining budget ${remaining}ms`,
            );
            seen.push({ startedAt: clock, remaining, connectTimeout: opts.connectTimeout });
            clock += opts.connectTimeout;
            throw Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' });
          },
        },
      ),
      (err) => err.code === 'ETIMEDOUT' && /MySQL chưa sẵn sàng/.test(err.message),
    );
    assert.deepEqual(
      seen.map((item) => item.connectTimeout),
      [1000, 1000, 300],
      'Final attempt timeout must clamp strictly to remaining 300ms budget (1000 + 150 + 1000 + 150 + 300 = 2600)',
    );
    assert.equal(readiness.attemptCount, 3);
    assert.equal(readiness.retryCount, 2);
    assert.equal(readiness.succeeded, false);
    assert.equal(clock, deadlineMs);
  } finally {
    await fs.rm(fx.rootDir, { recursive: true, force: true });
  }
});

test('Round 8B RC1 [PRODUCTION]: never retries auth, TLS, or identity mismatch (UUID/PID/datadir)', async () => {
  const fx = await createIdentityFixture('dbstudio-r8b-rc1-noretry-');
  try {
    const fatalErrors = [
      { label: 'auth', err: Object.assign(new Error('Access denied'), { code: 'ER_ACCESS_DENIED_ERROR', sqlState: '28000' }) },
      { label: 'tls_handshake', err: Object.assign(new Error('SSL required'), { code: 'HANDSHAKE_SSL_ERROR' }) },
      { label: 'tls_self_signed', err: Object.assign(new Error('self-signed cert'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }) },
      { label: 'tls_node', err: Object.assign(new Error('cert altname'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' }) },
    ];
    for (const item of fatalErrors) {
      const readiness = makeReadinessState();
      await assert.rejects(
        () => waitForConnection(
          { host: '127.0.0.1', port: fx.identity.port },
          fx.identity,
          {
            windowsStartup: true,
            deadlineMs: 20_000,
            retryDelayMs: 10,
            assertContinuingFn: () => {},
            isAbortingFn: () => false,
            abortWakePromise: null,
            readinessState: readiness,
            createConnection: async () => { throw item.err; },
          },
        ),
        (err) => err === item.err,
        `${item.label} should rethrow immediately`,
      );
      assert.equal(readiness.attemptCount, 1, `${item.label} must not retry`);
      assert.equal(readiness.retryCount, 0, `${item.label} retryCount must be 0`);
    }

    // Identity mismatch: wrong UUID, wrong PID, wrong datadir — zero retries and conn destroyed
    const otherDataDir = path.join(fx.rootDir, 'other-data');
    await fs.mkdir(otherDataDir, { recursive: true });
    const badRows = [
      { label: 'uuid', row: { ...fx.validRow, uuid: '99999999-2222-3333-4444-555555555555' }, identity: fx.identity },
      { label: 'datadir', row: { ...fx.validRow, datadir: otherDataDir }, identity: fx.identity },
      { label: 'pid', row: fx.validRow, identity: { ...fx.identity, pid: process.pid + 99999 } },
    ];
    for (const bad of badRows) {
      const readiness = makeReadinessState();
      const fake = makeFakeConn(bad.row);
      await assert.rejects(
        () => waitForConnection(
          { host: '127.0.0.1', port: fx.identity.port },
          bad.identity,
          {
            windowsStartup: true,
            deadlineMs: 20_000,
            retryDelayMs: 10,
            assertContinuingFn: () => {},
            isAbortingFn: () => false,
            abortWakePromise: null,
            readinessState: readiness,
            onIdentityMismatch: () => {},
            createConnection: async () => fake.conn,
          },
        ),
        /không phải instance DB Studio dự kiến/,
        `Identity mismatch (${bad.label}) must reject`,
      );
      assert.equal(fake.state.destroyed, true, `Connection on identity mismatch (${bad.label}) must be destroyed`);
      assert.equal(readiness.attemptCount, 1, `Identity mismatch (${bad.label}) must not retry`);
      assert.equal(readiness.retryCount, 0, `Identity mismatch (${bad.label}) retryCount must be 0`);
    }
  } finally {
    await fs.rm(fx.rootDir, { recursive: true, force: true });
  }
});

test('Round 8B RC1 [PRODUCTION]: child exit and cancellation abort immediately and destroy late-resolving connections', async () => {
  const fx = await createIdentityFixture('dbstudio-r8b-rc1-abort-');
  try {
    // 1. Mid-attempt child exit wakes immediately and destroys late connection
    let childErr = null;
    let wakeChildExit;
    const childExitPromise = new Promise((resolve) => { wakeChildExit = resolve; });
    let resolveLateConn;
    const lateFake = makeFakeConn(fx.validRow);
    const readiness = makeReadinessState();

    const startedMs = Date.now();
    const waitPromise = waitForConnection(
      { host: '127.0.0.1', port: fx.identity.port },
      fx.identity,
      {
        windowsStartup: true,
        deadlineMs: 20_000,
        connectTimeoutMs: 5_000,
        retryDelayMs: 150,
        assertContinuingFn: () => { if (childErr) throw childErr; },
        isAbortingFn: () => Boolean(childErr),
        abortWakePromise: childExitPromise,
        readinessState: readiness,
        createConnection: () => new Promise((resolve) => { resolveLateConn = resolve; }),
      },
    );

    setTimeout(() => {
      childErr = new Error('Tiến trình MySQL đã thoát (1).');
      wakeChildExit();
    }, 30);

    await assert.rejects(() => waitPromise, /Tiến trình MySQL đã thoát \(1\)/);
    assert.ok(Date.now() - startedMs < 1500, 'Should abort promptly on child exit without waiting for connectTimeout');
    assert.equal(readiness.attemptCount, 1);

    // Late resolution MUST call destroy() so no connection leaks
    resolveLateConn(lateFake.conn);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(lateFake.state.destroyed, true, 'Late-resolving connection after abort must be destroyed');

    // 2. Cancellation during retry sleep aborts immediately without another attempt
    let cancelled = false;
    let wakeCancel;
    const cancelPromise = new Promise((resolve) => { wakeCancel = resolve; });
    const readinessCancel = makeReadinessState();
    const t0 = Date.now();
    await assert.rejects(
      () => waitForConnection(
        { host: '127.0.0.1', port: fx.identity.port },
        fx.identity,
        {
          windowsStartup: true,
          deadlineMs: 20_000,
          connectTimeoutMs: 1000,
          retryDelayMs: 5_000,
          assertContinuingFn: () => { if (cancelled) throw new Error('Đã hủy khởi động MySQL.'); },
          isAbortingFn: () => cancelled,
          abortWakePromise: cancelPromise,
          readinessState: readinessCancel,
          createConnection: async () => {
            setTimeout(() => {
              cancelled = true;
              wakeCancel();
            }, 25);
            throw Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' });
          },
        },
      ),
      /Đã hủy khởi động MySQL/,
    );
    assert.ok(Date.now() - t0 < 1500, 'Should wake early from retry sleep on cancellation');
    assert.equal(readinessCancel.attemptCount, 1);
  } finally {
    await fs.rm(fx.rootDir, { recursive: true, force: true });
  }
});

test('Round 8B RC1 [REAL HOST MYSQL2 + TCP]: silent loopback listener triggers real mysql2 ETIMEDOUT retries within finite deadline without leaking sockets', async () => {
  const fx = await createIdentityFixture('dbstudio-r8b-rc1-tcp-');
  const acceptedSockets = new Set();
  const silentServer = net.createServer((socket) => {
    acceptedSockets.add(socket);
    socket.on('close', () => acceptedSockets.delete(socket));
    // Intentionally accept TCP 3-way handshake without sending MySQL greeting packet (mimics --init-file busy window)
  });
  try {
    await new Promise((resolve, reject) => {
      silentServer.once('error', reject);
      silentServer.listen(0, '127.0.0.1', resolve);
    });
    const port = silentServer.address().port;
    const readiness = makeReadinessState();
    const t0 = Date.now();
    await assert.rejects(
      () => waitForConnection(
        { host: '127.0.0.1', port, user: 'dbstudio_prov', password: 'not-used-before-greeting' },
        { ...fx.identity, port },
        {
          windowsStartup: true,
          deadlineMs: 900,
          connectTimeoutMs: 220,
          retryDelayMs: 60,
          createConnection: mysql.createConnection,
          assertContinuingFn: () => {},
          isAbortingFn: () => false,
          abortWakePromise: null,
          readinessState: readiness,
        },
      ),
      (err) => err.code === 'ETIMEDOUT' && /MySQL chưa sẵn sàng/.test(err.message),
    );
    const elapsed = Date.now() - t0;
    assert.ok(readiness.attemptCount >= 2, `Expected >=2 real mysql2 retry attempts, got ${readiness.attemptCount}`);
    assert.ok((readiness.errorCountsByCode.ETIMEDOUT ?? 0) >= 2, `Expected >=2 real ETIMEDOUT errors, got ${JSON.stringify(readiness.errorCountsByCode)}`);
    assert.ok(elapsed < 2500, `Bounded deadline should finish promptly, took ${elapsed}ms`);

    // Allow bounded FIN/RST loopback teardown and confirm 0 leaked open server sockets
    const teardownDeadline = Date.now() + 1000;
    while (acceptedSockets.size > 0 && Date.now() < teardownDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(acceptedSockets.size, 0, `Expected 0 leaked TCP sockets, found ${acceptedSockets.size}`);
  } finally {
    for (const sock of acceptedSockets) sock.destroy();
    await new Promise((resolve) => silentServer.close(resolve));
    await fs.rm(fx.rootDir, { recursive: true, force: true });
  }
});

test('Round 8B RC2 [PRODUCTION + REAL CHILD]: cleanup ordering (stop child -> confirm exit -> delete bootstrap.sql), transient EPERM/EBUSY, permanent failure, original error preservation, ready gate & symlink/ownership safety', async () => {
  const realpathFn = process.platform === 'win32' ? fsSync.realpathSync.native : fsSync.realpathSync;
  const rawBase = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-r8b-rc2-'));
  const base = realpathFn(rawBase);
  try {
    // 1. Failure path with REAL child process: stop -> confirm exit -> unlink bootstrap.sql, preserving datadir & original ETIMEDOUT
    const localFail = path.join(base, 'case-fail');
    const dataFail = path.join(localFail, 'data');
    const initFail = path.join(localFail, 'bootstrap.sql');
    await fs.mkdir(dataFail, { recursive: true });
    await fs.writeFile(path.join(dataFail, 'auto.cnf'), '[auto]\nserver-uuid=11111111-2222-3333-4444-555555555555\n');

    const events = [];
    const holderChild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], { stdio: 'ignore' });
    const holderDone = new Promise((resolve) => holderChild.once('exit', () => resolve()));
    const origErr = Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' });
    try {
      await assert.rejects(
        () => executeWindowsStartupLifecycle({
          initFilePath: initFail,
          createBootstrapInitFileFn: () => {
            events.push('write_bootstrap');
            return writeOwnedBootstrapInitFile(initFail, localFail, 'ALTER USER root ACCOUNT LOCK;\n', { realpathFn });
          },
          runStartupFn: async () => {
            events.push('startup_fail');
            throw origErr;
          },
          stopChildFn: async () => {
            assert.equal(fsSync.existsSync(initFail), true, 'bootstrap.sql must NOT be deleted before stopChild()');
            events.push('stop_child');
            holderChild.kill('SIGKILL');
            await holderDone;
          },
          confirmChildExitedFn: () => {
            const exited = holderChild.exitCode !== null || holderChild.signalCode !== null;
            assert.equal(exited, true, 'Child must have exited before cleanup');
            events.push('child_exit_confirmed');
            return exited;
          },
          cleanupInitFileFn: async (token) => {
            assert.ok(holderChild.exitCode !== null || holderChild.signalCode !== null, 'Child must be dead when unlinking bootstrap.sql');
            events.push('cleanup_bootstrap');
            return cleanupOwnedBootstrapInitFile(token, { realpathFn, isWindows: true, retryDelayMs: 5 });
          },
        }),
        (err) => err === origErr,
      );
      assert.deepEqual(events, ['write_bootstrap', 'startup_fail', 'stop_child', 'child_exit_confirmed', 'cleanup_bootstrap']);
      assert.equal(fsSync.existsSync(initFail), false, 'bootstrap.sql must be removed after child exit');
      assert.equal(fsSync.existsSync(path.join(dataFail, 'auto.cnf')), true, 'Existing datadir must NEVER be deleted');
    } finally {
      if (holderChild.exitCode === null && holderChild.signalCode === null) {
        holderChild.kill('SIGKILL');
        await holderDone;
      }
    }

    // 2. Transient EPERM + EBUSY retries and succeeds; non-transient EACCES does NOT retry
    const localRetry = path.join(base, 'case-retry');
    const initRetry = path.join(localRetry, 'bootstrap.sql');
    await fs.mkdir(localRetry, { recursive: true });
    const tokRetry = writeOwnedBootstrapInitFile(initRetry, localRetry, 'SELECT 1;\n', { realpathFn });
    let unlinkCalls = 0;
    const retryRes = await cleanupOwnedBootstrapInitFile(tokRetry, {
      realpathFn,
      isWindows: true,
      maxAttempts: 6,
      retryDelayMs: 5,
      sleep: async () => {},
      fsImpl: {
        lstatSync: fsSync.lstatSync.bind(fsSync),
        unlinkSync: (target) => {
          unlinkCalls += 1;
          if (unlinkCalls === 1) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
          if (unlinkCalls === 2) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
          fsSync.unlinkSync(target);
        },
      },
    });
    assert.equal(retryRes.ok, true);
    assert.equal(retryRes.attempts, 3);
    assert.equal(tokRetry.active, false);
    assert.equal(fsSync.existsSync(initRetry), false);

    // Non-transient EACCES stops on attempt 1
    const initEacces = path.join(localRetry, 'bootstrap-eacces.sql');
    const tokEacces = writeOwnedBootstrapInitFile(initEacces, localRetry, 'SELECT 1;\n', { realpathFn });
    let eaccesCalls = 0;
    await assert.rejects(
      () => cleanupOwnedBootstrapInitFile(tokEacces, {
        realpathFn,
        isWindows: true,
        maxAttempts: 5,
        sleep: async () => {},
        fsImpl: {
          lstatSync: fsSync.lstatSync.bind(fsSync),
          unlinkSync: () => {
            eaccesCalls += 1;
            throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
          },
        },
      }),
      { code: 'EACCES' },
    );
    assert.equal(eaccesCalls, 1);

    // 3. Permanent EPERM on failure path preserves original ETIMEDOUT error without overwriting it
    const localPerm = path.join(base, 'case-perm-fail');
    const initPerm = path.join(localPerm, 'bootstrap.sql');
    await fs.mkdir(localPerm, { recursive: true });
    const origTimeout = Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' });
    let postCleanupDiag = null;
    await assert.rejects(
      () => executeWindowsStartupLifecycle({
        initFilePath: initPerm,
        createBootstrapInitFileFn: () => writeOwnedBootstrapInitFile(initPerm, localPerm, 'SECRET_SQL;\n', { realpathFn }),
        runStartupFn: async () => { throw origTimeout; },
        stopChildFn: async () => {},
        confirmChildExitedFn: () => true,
        cleanupInitFileFn: (token) => cleanupOwnedBootstrapInitFile(token, {
          realpathFn,
          isWindows: true,
          maxAttempts: 3,
          sleep: async () => {},
          fsImpl: {
            lstatSync: fsSync.lstatSync.bind(fsSync),
            unlinkSync: () => { throw Object.assign(new Error('EPERM locked'), { code: 'EPERM' }); },
          },
        }),
        onPostStopCleanupResult: (info) => { postCleanupDiag = info; },
      }),
      (err) => err === origTimeout && err.code === 'ETIMEDOUT' && err.message === 'connect ETIMEDOUT' && err.cleanupError?.code === 'EPERM',
    );
    assert.equal(postCleanupDiag?.ok, false);
    assert.equal(postCleanupDiag?.errorCode, 'EPERM');
    assert.equal(postCleanupDiag?.attempts, 3);

    // Unconfirmed child exit fails closed when no original error exists
    const unconfTok = { owned: true, active: true, initFilePath: initPerm, localDir: localPerm, canonicalLocalDir: localPerm, ino: null };
    await assert.rejects(
      () => finalizeFailedStartupCleanup({
        startupError: null,
        stopChildFn: async () => {},
        confirmChildExitedFn: () => false,
        ownedBootstrap: unconfTok,
      }),
      { code: 'ERR_CHILD_EXIT_NOT_CONFIRMED' },
    );

    // 4. Success path: bootstrap.sql removed BEFORE publishReady; permanent pre-ready EPERM refuses to publish ready
    const localOk = path.join(base, 'case-ok');
    const initOk = path.join(localOk, 'bootstrap.sql');
    await fs.mkdir(localOk, { recursive: true });
    let readyPublished = false;
    let bootstrapExistsAtReady = null;
    await executeWindowsStartupLifecycle({
      initFilePath: initOk,
      createBootstrapInitFileFn: () => writeOwnedBootstrapInitFile(initOk, localOk, 'SELECT 1;\n', { realpathFn }),
      runStartupFn: async () => ({ pid: process.pid }),
      cleanupInitFileFn: (token) => cleanupOwnedBootstrapInitFile(token, { realpathFn, isWindows: true, sleep: async () => {} }),
      onBeforePublishReady: () => {
        assert.equal(fsSync.existsSync(initOk), false, 'bootstrap.sql must be absent before saveBootstrap/runtime write');
      },
      onPublishReady: () => {
        bootstrapExistsAtReady = fsSync.existsSync(initOk);
        readyPublished = true;
      },
      shouldKeepRunningFn: () => true,
    });
    assert.equal(readyPublished, true);
    assert.equal(bootstrapExistsAtReady, false);

    // Permanent failure before ready -> fail-closed, ready NEVER published, child stopped
    const localBlockReady = path.join(base, 'case-block-ready');
    const initBlockReady = path.join(localBlockReady, 'bootstrap.sql');
    await fs.mkdir(localBlockReady, { recursive: true });
    let blockedReadyCalled = false;
    let stoppedOnBlockedReady = false;
    await assert.rejects(
      () => executeWindowsStartupLifecycle({
        initFilePath: initBlockReady,
        createBootstrapInitFileFn: () => writeOwnedBootstrapInitFile(initBlockReady, localBlockReady, 'SECRET;\n', { realpathFn }),
        runStartupFn: async () => ({ pid: process.pid }),
        cleanupInitFileFn: (token) => cleanupOwnedBootstrapInitFile(token, {
          realpathFn,
          isWindows: true,
          maxAttempts: 2,
          sleep: async () => {},
          fsImpl: {
            lstatSync: fsSync.lstatSync.bind(fsSync),
            unlinkSync: () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); },
          },
        }),
        onPublishReady: () => { blockedReadyCalled = true; },
        stopChildFn: async () => { stoppedOnBlockedReady = true; },
        confirmChildExitedFn: () => true,
      }),
      { code: 'EPERM' },
    );
    assert.equal(blockedReadyCalled, false, 'Must NEVER publish ready while bootstrap.sql remains on disk');
    assert.equal(stoppedOnBlockedReady, true, 'Must stop owned child when pre-ready bootstrap cleanup fails');
    assert.throws(() => assertBootstrapFileAbsentBeforeReady(initBlockReady), { code: 'ERR_BOOTSTRAP_PRESENT_BEFORE_READY' });

    // 5. Unowned pre-existing bootstrap.sql & symlink/junction refusal
    const localUnowned = path.join(base, 'case-unowned');
    const initUnowned = path.join(localUnowned, 'bootstrap.sql');
    await fs.mkdir(localUnowned, { recursive: true });
    await fs.writeFile(initUnowned, 'PREEXISTING_FOREIGN_FILE\n', 'utf8');
    assert.throws(
      () => writeOwnedBootstrapInitFile(initUnowned, localUnowned, 'NEW_SQL\n', { realpathFn }),
      { code: 'EEXIST' },
    );
    assert.equal(await fs.readFile(initUnowned, 'utf8'), 'PREEXISTING_FOREIGN_FILE\n', 'Unowned pre-existing file must not be overwritten');

    const foreignTarget = path.join(base, 'outside-secret.txt');
    await fs.writeFile(foreignTarget, 'DO_NOT_DELETE\n', 'utf8');
    const fakeSymlinkTok = {
      owned: true,
      active: true,
      initFilePath: path.join(localUnowned, 'link-bootstrap.sql'),
      localDir: localUnowned,
      canonicalLocalDir: localUnowned,
      ino: null,
    };
    await assert.rejects(
      () => cleanupOwnedBootstrapInitFile(fakeSymlinkTok, {
        realpathFn,
        isWindows: true,
        fsImpl: {
          lstatSync: (p) => {
            if (p === localUnowned) return fsSync.lstatSync(localUnowned);
            return { isSymbolicLink: () => true, isFile: () => false, nlink: 1, ino: 0 };
          },
          unlinkSync: () => { assert.fail('Must NEVER unlink a symlink/junction target'); },
        },
      }),
      { code: 'ERR_BOOTSTRAP_UNSAFE_TARGET' },
    );
    assert.equal(await fs.readFile(foreignTarget, 'utf8'), 'DO_NOT_DELETE\n');

    // Parent directory symlink/junction refusal
    await assert.rejects(
      () => cleanupOwnedBootstrapInitFile(fakeSymlinkTok, {
        realpathFn,
        isWindows: true,
        fsImpl: {
          lstatSync: () => ({ isSymbolicLink: () => true, isDirectory: () => false }),
          unlinkSync: () => { assert.fail('Must NEVER unlink inside a symlink/junction parent dir'); },
        },
      }),
      { code: 'ERR_BOOTSTRAP_SYMLINK_REFUSED' },
    );

    // Also test real filesystem symlink on POSIX (or when platform permits symlinks)
    if (process.platform !== 'win32') {
      const realLinkPath = path.join(localUnowned, 'real-symlink.sql');
      await fs.symlink(foreignTarget, realLinkPath);
      await assert.rejects(
        () => cleanupOwnedBootstrapInitFile(
          { owned: true, active: true, initFilePath: realLinkPath, localDir: localUnowned, canonicalLocalDir: localUnowned, ino: null },
          { realpathFn, isWindows: false },
        ),
        { code: 'ERR_BOOTSTRAP_UNSAFE_TARGET' },
      );
      assert.equal(await fs.readFile(foreignTarget, 'utf8'), 'DO_NOT_DELETE\n');
    }
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('Round 8D [PRODUCTION]: classifyWindowsMysqlSource preserves managed/system source when windows-platform.ps1 exports MYSQL_BASEDIR', async () => {
  const { classifyWindowsMysqlSource } = await import('../scripts/windows-prerequisites.mjs');
  const managedDir = 'C:\\Users\\runneradmin\\AppData\\Local\\Temp\\Hồ Sơ Học Viên DB Studio Win\\runtime\\mysql\\8.4.11';
  const systemDir = 'C:\\Program Files\\MySQL\\MySQL Server 8.4';
  const aliasMap = new Map([
    ['C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\HS~1\\runtime\\mysql\\8.4.11', managedDir],
  ]);
  const fakeRealpath = (p) => aliasMap.get(p) ?? p;

  // 1. Offline restart after first-run setup: setup-bootstrap.ps1 populates MYSQL_BASEDIR with managed dir
  assert.equal(
    classifyWindowsMysqlSource({
      base: managedDir,
      envMysqlBasedir: managedDir,
      managedBasedir: 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\HS~1\\runtime\\mysql\\8.4.11',
      systemDefaultDir: '',
      realpathFn: fakeRealpath,
    }),
    'managed',
  );
  // 2. First-run setup without MYSQL_BASEDIR
  assert.equal(
    classifyWindowsMysqlSource({
      base: managedDir.toUpperCase(),
      envMysqlBasedir: '',
      managedBasedir: `${managedDir}\\`,
      systemDefaultDir: systemDir,
      realpathFn: fakeRealpath,
    }),
    'managed',
  );
  // 3. System MySQL with/without MYSQL_BASEDIR propagated by windows-platform.ps1
  assert.equal(
    classifyWindowsMysqlSource({
      base: systemDir,
      envMysqlBasedir: systemDir,
      managedBasedir: '',
      systemDefaultDir: systemDir,
      realpathFn: fakeRealpath,
    }),
    'system',
  );
  assert.equal(
    classifyWindowsMysqlSource({
      base: systemDir,
      envMysqlBasedir: '',
      managedBasedir: '',
      systemDefaultDir: systemDir,
      realpathFn: fakeRealpath,
    }),
    'system',
  );
  // 4. When system discovery is disabled, explicit system path via MYSQL_BASEDIR is an override
  assert.equal(
    classifyWindowsMysqlSource({
      base: systemDir,
      envMysqlBasedir: systemDir,
      managedBasedir: '',
      systemDefaultDir: '',
      realpathFn: fakeRealpath,
    }),
    'override',
  );
  // 5. Custom user MYSQL_BASEDIR override
  assert.equal(
    classifyWindowsMysqlSource({
      base: 'D:\\CustomMysql84',
      envMysqlBasedir: 'D:\\CustomMysql84',
      managedBasedir: managedDir,
      systemDefaultDir: systemDir,
      realpathFn: fakeRealpath,
    }),
    'override',
  );
});

test('Round 8G [PRODUCTION]: removeGuardMarkerSafe retries transient Windows EPERM/EBUSY/EACCES and never masks PROFILE_LOCK_CONFLICT or InstanceLockError', async () => {
  // 1. Transient EPERM -> EBUSY -> EACCES -> success on attempt 4
  let calls = 0;
  const sleeps = [];
  const resTransient = removeGuardMarkerSafe('C:\\temp\\lock.ready.1', {
    windows: true,
    maxAttempts: 6,
    retryDelayMs: 15,
    sleepFn: (ms) => sleeps.push(ms),
    rmSyncFn: () => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      if (calls === 2) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      if (calls === 3) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
    },
  });
  assert.deepEqual(resTransient, { removed: true, attempts: 4, lastErrorCode: null });
  assert.deepEqual(sleeps, [15, 15, 15]);

  // 2. Non-transient EINVAL and non-Windows EPERM stop after 1 attempt without throwing
  let einvalCalls = 0;
  const resEinval = removeGuardMarkerSafe('C:\\temp\\lock.ready.2', {
    windows: true,
    maxAttempts: 6,
    sleepFn: () => { assert.fail('Must not retry EINVAL'); },
    rmSyncFn: () => {
      einvalCalls += 1;
      throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' });
    },
  });
  assert.deepEqual(resEinval, { removed: false, attempts: 1, lastErrorCode: 'EINVAL' });
  assert.equal(einvalCalls, 1);

  const resPosix = removeGuardMarkerSafe('/tmp/lock.ready.3', {
    windows: false,
    maxAttempts: 6,
    sleepFn: () => { assert.fail('Must not retry EPERM on POSIX'); },
    rmSyncFn: () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); },
  });
  assert.deepEqual(resPosix, { removed: false, attempts: 1, lastErrorCode: 'EPERM' });

  // 3. Permanent EPERM never throws (never masks fn()'s lock-conflict error inside finally)
  let permCalls = 0;
  const resPerm = removeGuardMarkerSafe('C:\\temp\\lock.ready.4', {
    windows: true,
    maxAttempts: 3,
    sleepFn: () => {},
    rmSyncFn: () => {
      permCalls += 1;
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
    },
  });
  assert.deepEqual(resPerm, { removed: false, attempts: 3, lastErrorCode: 'EPERM' });
  assert.equal(permCalls, 3);

  // 4. ENOENT counts as removed immediately on attempt 1
  const resEnoent = removeGuardMarkerSafe('C:\\temp\\lock.ready.5', {
    windows: true,
    rmSyncFn: () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); },
  });
  assert.deepEqual(resEnoent, { removed: true, attempts: 1, lastErrorCode: null });

  // 5. Real ProfileLock conflict preserves PROFILE_LOCK_CONFLICT and leaves 0 stray .ready.*/.released.* markers
  const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-r8g-lock-'));
  const lockA = new ProfileLock({ userDataHome: tmpHome, ownerMeta: { version: '1.0.0' }, isProcessAlive: () => true });
  try {
    lockA.acquire();
    const lockB = new ProfileLock({ userDataHome: tmpHome, ownerMeta: { version: '1.0.0' }, isProcessAlive: () => true });
    assert.throws(
      () => lockB.acquire(),
      (err) => err?.code === 'PROFILE_LOCK_CONFLICT' && /đang sử dụng hồ sơ dữ liệu/.test(err.message),
    );
    lockA.release();
    const remaining = (await fs.readdir(tmpHome)).filter((n) => n.includes('.ready.') || n.includes('.released.'));
    assert.deepEqual(remaining, []);
  } finally {
    lockA.release();
    await fs.rm(tmpHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('Round 8H [STATIC PS5.1 CONTRACT]: setup-bootstrap.ps1 extracts .part ZIP via .NET ZipFile with ZipSlip, -Force unwrap, and non-masking cleanup', async () => {
  const psBoot = await fs.readFile(path.join(projectRoot, 'scripts/setup-bootstrap.ps1'), 'utf8');
  assert.doesNotMatch(psBoot, /\bExpand-Archive\b/);
  assert.match(psBoot, /function Expand-DbStudioVerifiedZipArchive/);
  assert.match(psBoot, /\[IO\.Compression\.ZipFile\]::OpenRead\(\$ZipPath\)/);
  assert.match(psBoot, /\[IO\.Compression\.ZipFile\]::ExtractToDirectory\(\$ZipPath,\s*\$stagingFull\)/);
  assert.match(psBoot, /Get-ChildItem -LiteralPath \$inner\.FullName -Force \| Move-Item -Destination \$stagingFull -Force/);
  assert.match(psBoot, /Expand-DbStudioVerifiedZipArchive -ZipPath \$zipPath -StagingDir \$stagingDir/);
  assert.match(psBoot, /Canh bao cleanup setup\.lock/);
  assert.match(psBoot, /throw \$primaryErr/);
});

test(
  'Round 8H [NATIVE PS5.1 PRODUCTION]: setup-bootstrap.ps1 Expand-DbStudioVerifiedZipArchive extracts valid .part ZIP (Unicode + hidden), rejects ZipSlip, preserves non-empty dir, and cleans staging',
  { skip: process.platform !== 'win32' ? 'Requires Windows PowerShell 5.1 (executed on windows-x64 CI)' : false },
  async () => {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    const ps51 = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const psBootPath = path.join(projectRoot, 'scripts', 'setup-bootstrap.ps1');
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-r8h-part-'));
    const unicodeRoot = path.join(tmpRoot, 'Hồ Sơ Học Viên R8H');
    await fs.mkdir(unicodeRoot, { recursive: true });
    const harnessScript = path.join(tmpRoot, 'verify-r8h.ps1');

    const psHarness = [
      "$ErrorActionPreference = 'Stop'",
      '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
      'Add-Type -AssemblyName System.IO.Compression',
      'Add-Type -AssemblyName System.IO.Compression.FileSystem',
      '',
      '$bootPath = $env:DBSTUDIO_R8H_BOOT',
      '$workRoot = $env:DBSTUDIO_R8H_WORK',
      '$tokens = $null',
      '$parseErrors = $null',
      '$ast = [System.Management.Automation.Language.Parser]::ParseFile($bootPath, [ref]$tokens, [ref]$parseErrors)',
      'if ($parseErrors -and $parseErrors.Count -gt 0) {',
      '    $msgs = ($parseErrors | ForEach-Object { $_.Message }) -join "; "',
      '    throw "PS 5.1 parse error in setup-bootstrap.ps1: $msgs"',
      '}',
      '$fnAst = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq "Expand-DbStudioVerifiedZipArchive" }, $false) | Select-Object -First 1',
      'if (-not $fnAst) { throw "Missing Expand-DbStudioVerifiedZipArchive in setup-bootstrap.ps1" }',
      '. ([scriptblock]::Create($fnAst.Extent.Text))',
      '',
      'function New-TestZipPart([string]$TargetPath, [array]$Entries) {',
      '    $z = [IO.Compression.ZipFile]::Open($TargetPath, [IO.Compression.ZipArchiveMode]::Create)',
      '    try {',
      '        foreach ($item in $Entries) {',
      '            $e = $z.CreateEntry($item.name)',
      '            if ($null -ne $item.content) {',
      '                $sw = New-Object IO.StreamWriter($e.Open(), (New-Object Text.UTF8Encoding($false)))',
      '                try { $sw.Write([string]$item.content) } finally { $sw.Dispose() }',
      '            }',
      '        }',
      '    } finally { $z.Dispose() }',
      '}',
      '',
      '# 1. Valid .part archive with directory entries, nested file, and hidden dotfile in Unicode folder',
      '$validPart = Join-Path $workRoot "node-v24.23.0-win-x64.zip.part"',
      'New-TestZipPart $validPart @(',
      '    @{ name = "node-v24.23.0-win-x64/"; content = $null },',
      '    @{ name = "node-v24.23.0-win-x64/node.exe"; content = "node-bin-ok" },',
      '    @{ name = "node-v24.23.0-win-x64/sub/"; content = $null },',
      '    @{ name = "node-v24.23.0-win-x64/sub/nested.txt"; content = "nested-ok" },',
      '    @{ name = "node-v24.23.0-win-x64/.npmrc"; content = "hidden-dotfile-ok" }',
      ')',
      '$validStage = Join-Path $workRoot ".staging-valid"',
      'New-Item -ItemType Directory -Force -Path $validStage | Out-Null',
      'Expand-DbStudioVerifiedZipArchive -ZipPath $validPart -StagingDir $validStage',
      'if ([IO.File]::ReadAllText((Join-Path $validStage "node.exe")) -ne "node-bin-ok") { throw "node.exe missing after .part extract" }',
      'if ([IO.File]::ReadAllText((Join-Path $validStage "sub\\nested.txt")) -ne "nested-ok") { throw "nested.txt missing" }',
      'if ([IO.File]::ReadAllText((Join-Path $validStage ".npmrc")) -ne "hidden-dotfile-ok") { throw ".npmrc hidden dotfile missing" }',
      'if (Test-Path -LiteralPath (Join-Path $validStage "node-v24.23.0-win-x64")) { throw "inner wrapper dir was not removed" }',
      '',
      '# 2. Unsafe traversal / absolute entries in .part archive are rejected and owned staging dir is cleaned up',
      '$badNames = @("../escape.txt", "node-v24.23.0-win-x64/../../escape.txt", "C:\\evil.txt", "/abs/evil.txt", "\\win\\evil.txt")',
      '$idx = 0',
      'foreach ($badName in $badNames) {',
      '    $idx += 1',
      '    $badPart = Join-Path $workRoot ("bad-$idx.zip.part")',
      '    New-TestZipPart $badPart @(@{ name = $badName; content = "pwn" })',
      '    $badStage = Join-Path $workRoot (".staging-bad-$idx")',
      '    New-Item -ItemType Directory -Force -Path $badStage | Out-Null',
      '    $threw = $false',
      '    try {',
      '        Expand-DbStudioVerifiedZipArchive -ZipPath $badPart -StagingDir $badStage',
      '    } catch {',
      '        if ($_.Exception.Message -match "khong an toan|thoat khoi staging") { $threw = $true }',
      '        else { throw "Unexpected error for unsafe entry ($badName): $($_.Exception.Message)" }',
      '    }',
      '    if (-not $threw) { throw "Unsafe entry was not rejected: $badName" }',
      '    if (Test-Path -LiteralPath $badStage) { throw "Owned staging dir not cleaned after unsafe rejection: $badStage" }',
      '}',
      'if (Test-Path -LiteralPath (Join-Path $workRoot "escape.txt")) { throw "ZipSlip wrote escape.txt in workRoot" }',
      'if (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $workRoot) "escape.txt")) { throw "ZipSlip wrote escape.txt in parent" }',
      '',
      '# 3. Non-empty existing directory is rejected WITHOUT deleting existing files',
      '$existingDir = Join-Path $workRoot "existing-runtime"',
      'New-Item -ItemType Directory -Force -Path $existingDir | Out-Null',
      '$sentinel = Join-Path $existingDir "keep.txt"',
      '[IO.File]::WriteAllText($sentinel, "preserve-me")',
      '$nonEmptyRejected = $false',
      'try {',
      '    Expand-DbStudioVerifiedZipArchive -ZipPath $validPart -StagingDir $existingDir',
      '} catch {',
      '    if ($_.Exception.Message -match "phai rong") { $nonEmptyRejected = $true }',
      '    else { throw "Unexpected error for non-empty dir: $($_.Exception.Message)" }',
      '}',
      'if (-not $nonEmptyRejected) { throw "Non-empty staging dir was not rejected" }',
      'if ([IO.File]::ReadAllText($sentinel) -ne "preserve-me") { throw "Existing file in non-empty dir was altered" }',
      '',
      '# 4. Corrupt .part archive preserves extraction error and cleans owned staging dir',
      '$corruptPart = Join-Path $workRoot "corrupt.zip.part"',
      '[IO.File]::WriteAllText($corruptPart, "not-a-valid-zip")',
      '$corruptStage = Join-Path $workRoot ".staging-corrupt"',
      'New-Item -ItemType Directory -Force -Path $corruptStage | Out-Null',
      '$corruptThrew = $false',
      'try {',
      '    Expand-DbStudioVerifiedZipArchive -ZipPath $corruptPart -StagingDir $corruptStage',
      '} catch {',
      '    $corruptThrew = $true',
      '}',
      'if (-not $corruptThrew) { throw "Corrupt .part archive did not throw" }',
      'if (Test-Path -LiteralPath $corruptStage) { throw "Owned staging dir not cleaned after corrupt .part" }',
      '',
      'Write-Output "R8H_PS51_OK:$($PSVersionTable.PSVersion)"',
    ].join('\r\n');

    try {
      await fs.writeFile(harnessScript, psHarness, 'utf8');
      const out = execFileSync(
        ps51,
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', harnessScript],
        {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 20_000,
          env: {
            ...process.env,
            DBSTUDIO_R8H_BOOT: psBootPath,
            DBSTUDIO_R8H_WORK: unicodeRoot,
          },
        },
      ).trim();
      assert.match(out, /^R8H_PS51_OK:5\.1\./, `Expected Windows PowerShell 5.1 output, got: ${out}`);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);

test('Round 9A WP4 [PRODUCTION]: runWithKernelGuardLock captures spawn failure, premature exit, mutex timeout, startup timeout, sanitized stderr, and cleans all owned diagnostic files', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-r9a-guard-'));
  const lockPath = path.join(tmpDir, 'profile.lock.json');
  const guardArtifacts = async () =>
    (await fs.readdir(tmpDir)).filter((n) => /\.(ready|released|status|stderr)\./.test(n));

  try {
    // 1. Helper unavailable -> PROFILE_LOCK_GUARD_UNAVAILABLE & INSTANCE_LOCK_GUARD_UNAVAILABLE (no fake holder)
    assert.throws(
      () =>
        runWithKernelGuardLock(
          {
            kind: 'profile',
            lockPath,
            mutexPrefix: 'Global\\DBStudio-Profile-',
            helperExistsFn: () => false,
            onGuardError: (code, message, diagnostics) =>
              Object.assign(new Error(message), { code, guardDiagnostics: diagnostics }),
          },
          () => 'never',
        ),
      (err) => {
        assert.equal(err.code, 'PROFILE_LOCK_GUARD_UNAVAILABLE');
        assert.equal(err.holder, undefined);
        assert.equal(err.guardDiagnostics?.reason, 'helper_unavailable');
        assert.equal(err.guardDiagnostics?.phase, 'preflight');
        return true;
      },
    );

    // 2. Synchronous spawn error -> INSTANCE_LOCK_GUARD_UNAVAILABLE + sanitized message + 0 leaked files
    assert.throws(
      () =>
        runWithKernelGuardLock(
          {
            kind: 'instance',
            lockPath: path.join(tmpDir, 'runner.lock.json'),
            mutexPrefix: 'Global\\DBStudio-',
            helperExistsFn: () => true,
            spawnFn: () => {
              throw new Error('spawn ENOENT password=supersecretvalue');
            },
            onGuardError: (code, message, diagnostics) =>
              new InstanceLockError(code, message, null, diagnostics),
          },
          () => 'never',
        ),
      (err) => {
        assert.ok(err instanceof InstanceLockError);
        assert.equal(err.code, 'INSTANCE_LOCK_GUARD_UNAVAILABLE');
        assert.equal(err.holderPid, null);
        assert.equal(err.guardDiagnostics?.reason, 'spawn_failed');
        assert.doesNotMatch(err.message, /supersecretvalue/);
        assert.match(err.guardDiagnostics?.stderr ?? '', /password=\*\*\*/);
        return true;
      },
    );
    assert.deepEqual(await guardArtifacts(), []);

    // 3. Premature child exit with secret-bearing stderr -> fast detection (<4s vs 10s timeout) even under sync Atomics.wait
    const tPrem = Date.now();
    assert.throws(
      () =>
        runWithKernelGuardLock(
          {
            kind: 'profile',
            lockPath,
            mutexPrefix: 'Global\\DBStudio-Profile-',
            timeoutMs: 10_000,
            helperExistsFn: () => true,
            spawnFn: (_cmd, args, spawnOpts) => {
              const statusTarget =
                spawnOpts?.env?.DBSTUDIO_WIN_GUARD_STATUS || (Array.isArray(args) ? args[5] : '');
              return spawn(
                process.execPath,
                [
                  '-e',
                  `const fs=require('fs');` +
                    `fs.writeFileSync(process.argv[1],'started>error:UnauthorizedAccessException');` +
                    `process.stderr.write('Guard failed token=ghp_1234567890abcdef1234 https://alice:s3cr3t@example.com Bearer abcDEF12345\\n');` +
                    `process.exit(1);`,
                  statusTarget,
                ],
                { stdio: spawnOpts?.stdio, windowsHide: true },
              );
            },
            onGuardError: (code, message, diagnostics) =>
              Object.assign(new Error(message), { code, guardDiagnostics: diagnostics }),
          },
          () => 'never',
        ),
      (err) => {
        assert.equal(err.code, 'PROFILE_LOCK_GUARD_FAILED');
        assert.equal(err.holder, undefined);
        assert.equal(err.guardDiagnostics?.reason, 'premature_exit');
        assert.equal(err.guardDiagnostics?.prematureExit, true);
        assert.equal(err.guardDiagnostics?.phase, 'error:UnauthorizedAccessException');
        assert.equal(err.guardDiagnostics?.mutexResult, 'error');
        assert.match(err.guardDiagnostics?.stderr ?? '', /Guard failed/);
        assert.doesNotMatch(err.message, /ghp_1234567890|alice:s3cr3t|abcDEF12345/);
        assert.doesNotMatch(err.guardDiagnostics?.stderr ?? '', /ghp_1234567890|alice:s3cr3t|abcDEF12345/);
        return true;
      },
    );
    assert.ok(Date.now() - tPrem < 4000, 'Premature helper exit must fail fast instead of waiting 10s');
    assert.deepEqual(await guardArtifacts(), []);

    // 4. Mutex wait_timeout -> PROFILE_LOCK_GUARD_TIMEOUT with mutexResult='timeout'
    assert.throws(
      () =>
        runWithKernelGuardLock(
          {
            kind: 'profile',
            lockPath,
            mutexPrefix: 'Global\\DBStudio-Profile-',
            timeoutMs: 10_000,
            helperExistsFn: () => true,
            spawnFn: (_cmd, args, spawnOpts) => {
              const statusTarget =
                spawnOpts?.env?.DBSTUDIO_WIN_GUARD_STATUS || (Array.isArray(args) ? args[5] : '');
              return spawn(
                process.execPath,
                [
                  '-e',
                  `require('fs').writeFileSync(process.argv[1],'started>mutex_created>wait_timeout');` +
                    `process.stderr.write('[DB Studio] Windows Guard: Timed out waiting for DB Studio instance lock.\\n');` +
                    `process.exit(1);`,
                  statusTarget,
                ],
                { stdio: spawnOpts?.stdio, windowsHide: true },
              );
            },
            onGuardError: (code, message, diagnostics) =>
              Object.assign(new Error(message), { code, guardDiagnostics: diagnostics }),
          },
          () => 'never',
        ),
      (err) => {
        assert.equal(err.code, 'PROFILE_LOCK_GUARD_TIMEOUT');
        assert.equal(err.guardDiagnostics?.reason, 'mutex_timeout');
        assert.equal(err.guardDiagnostics?.mutexResult, 'timeout');
        assert.deepEqual(err.guardDiagnostics?.phaseTrail, ['started', 'mutex_created', 'wait_timeout']);
        return true;
      },
    );
    assert.deepEqual(await guardArtifacts(), []);

    // 5. Startup timeout with live hanging helper -> kills child, reports startup_timeout, cleans all files
    assert.throws(
      () =>
        runWithKernelGuardLock(
          {
            kind: 'instance',
            lockPath: path.join(tmpDir, 'hang.lock.json'),
            mutexPrefix: 'Global\\DBStudio-',
            timeoutMs: 250,
            helperExistsFn: () => true,
            spawnFn: (_cmd, _args, spawnOpts) =>
              spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], {
                stdio: spawnOpts?.stdio,
                windowsHide: true,
              }),
            onGuardError: (code, message, diagnostics) =>
              new InstanceLockError(code, message, null, diagnostics),
          },
          () => 'never',
        ),
      (err) => {
        assert.ok(err instanceof InstanceLockError);
        assert.equal(err.code, 'INSTANCE_LOCK_GUARD_TIMEOUT');
        assert.equal(err.guardDiagnostics?.reason, 'startup_timeout');
        assert.equal(err.guardDiagnostics?.readyWritten, false);
        assert.ok((err.guardDiagnostics?.elapsedMs ?? 0) >= 200);
        assert.equal(err.guardDiagnostics?.release.killed, true);
        return true;
      },
    );
    assert.deepEqual(await guardArtifacts(), []);

    // 6. Sanitizer helper redacts credentials & truncates bounded output
    const longDirty = `Bearer secretTok999999999 password=mySecret123 ${'x'.repeat(500)}`;
    const clean = sanitizeGuardStderr(longDirty, 120);
    assert.ok(clean.length <= 120);
    assert.doesNotMatch(clean, /secretTok999999999|mySecret123/);

    // 7. Real ProfileLock stale crash recovery + progress persistence + InstanceLock cleanup
    const progressDir = path.join(tmpDir, 'progress');
    await fs.mkdir(progressDir, { recursive: true });
    const progressFile = path.join(progressDir, 'user-progress.json');
    await fs.writeFile(progressFile, JSON.stringify({ schemaVersion: 2, revision: 3 }), 'utf8');
    await fs.writeFile(
      lockPath,
      JSON.stringify({ lockId: 'crashed-phase1', pid: 999999, version: '1.0.0' }),
      'utf8',
    );
    const pLock = new ProfileLock({
      userDataHome: tmpDir,
      ownerMeta: { version: '1.0.0', dbPort: 33086, webPort: 4286 },
      isProcessAlive: (pid) => pid === process.pid,
    });
    const acquired = pLock.acquire();
    assert.equal(acquired.pid, process.pid);
    assert.deepEqual(JSON.parse(await fs.readFile(progressFile, 'utf8')), { schemaVersion: 2, revision: 3 });
    pLock.release();

    const iLock = new InstanceLock({
      lockPath: path.join(tmpDir, 'launcher.lock.json'),
      dbPort: 33086,
      httpPort: 3186,
    });
    iLock.acquire();
    iLock.release();
    assert.deepEqual(await guardArtifacts(), []);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('Round 9A WP4 [PRODUCTION]: missing holder is never misrepresented as another active launcher and guard codes classify distinctly', () => {
  // Missing / empty holder must NOT claim another active launcher holds the lock
  for (const missing of [undefined, null, {}]) {
    const msg = formatProfileConflictMessage(missing, 'win32');
    assert.doesNotMatch(msg, /Một launcher DB Studio khác .*đang giữ khóa/);
    assert.match(msg, /Không thể xác minh trạng thái khóa hồ sơ dữ liệu/);
    assert.match(msg, /START-DB-STUDIO\.cmd/);
  }

  // Non-regular file holder accurately reports file type refusal
  const nonRegMsg = formatProfileConflictMessage({ corrupt: true, nonRegularFile: true }, 'win32');
  assert.doesNotMatch(nonRegMsg, /Một launcher DB Studio khác .*đang giữ khóa/);
  assert.match(nonRegMsg, /không phải tệp thông thường/);

  // Verified live holder preserves version, PID, port, and URL
  const liveMsg = formatProfileConflictMessage(
    { version: '1.0.0', pid: 4242, dbPort: 33074, url: 'http://127.0.0.1:4273/#/' },
    'win32',
  );
  assert.match(liveMsg, /v1\.0\.0 \(PID 4242\)/);
  assert.match(liveMsg, /33074/);

  // classifyRuntimeError separates guard failures from genuine PROFILE_LOCK_CONFLICT even when message mentions "hồ sơ dữ liệu"
  for (const code of [
    'PROFILE_LOCK_GUARD_TIMEOUT',
    'PROFILE_LOCK_GUARD_FAILED',
    'PROFILE_LOCK_GUARD_UNAVAILABLE',
  ]) {
    const classified = classifyRuntimeError(
      Object.assign(new Error('Không thể giành khóa bảo vệ hồ sơ dữ liệu [reason=startup_timeout]'), { code }),
    );
    assert.equal(classified.category, code);
    assert.notEqual(classified.category, 'PROFILE_LOCK_CONFLICT');
    assert.match(classified.title, /khóa bảo vệ hồ sơ/);
  }
});

test(
  'Round 9A WP4 [NATIVE PS5.1 PRODUCTION]: windows-platform.ps1 Guard parses cleanly, recovers abandoned Global mutex, reports wait_timeout stderr, and cleans status/ready/released',
  { skip: process.platform !== 'win32' ? 'Requires Windows PowerShell 5.1 (executed on windows-x64 CI)' : false },
  async () => {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    const ps51 = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const platPath = path.join(projectRoot, 'scripts', 'windows-platform.ps1');
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-r9a-ps51-'));
    const unicodeDir = path.join(tmpRoot, 'Hồ Sơ Guard R9A');
    await fs.mkdir(unicodeDir, { recursive: true });
    const mutexName = `Global\\DBStudio-R9A-Test-${process.pid}-${Date.now()}`;
    const harnessScript = path.join(tmpRoot, 'verify-guard-r9a.ps1');

    const psHarness = [
      "$ErrorActionPreference = 'Stop'",
      '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
      '$platPath = $env:DBSTUDIO_R9A_PLAT',
      '$workDir = $env:DBSTUDIO_R9A_WORK',
      '$mutexName = $env:DBSTUDIO_R9A_MUTEX',
      '$psExe = $env:DBSTUDIO_R9A_PS51',
      '',
      '# 1. Strict PS 5.1 syntax parse of windows-platform.ps1',
      '$tokens = $null; $parseErrors = $null',
      '[void][System.Management.Automation.Language.Parser]::ParseFile($platPath, [ref]$tokens, [ref]$parseErrors)',
      'if ($parseErrors -and $parseErrors.Count -gt 0) {',
      '    throw ("PS 5.1 parse error: " + (($parseErrors | ForEach-Object { $_.Message }) -join "; "))',
      '}',
      '',
      '$p1 = $null; $p2 = $null; $p3 = $null',
      '# Hold an unowned handle so Windows keeps the Named Mutex alive in abandoned state after $p1.Kill()',
      '$keepAliveMutex = [Threading.Mutex]::new($false, $mutexName)',
      'try {',
      '# 2. Acquire Global mutex in child #1, then Kill() without ReleaseMutex -> abandoned mutex',
      '$ready1 = Join-Path $workDir "r1.ready"',
      '$rel1 = Join-Path $workDir "r1.rel"',
      '$stat1 = Join-Path $workDir "r1.stat"',
      '$psi1 = New-Object Diagnostics.ProcessStartInfo($psExe, "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$platPath`" Guard")',
      '$psi1.UseShellExecute = $false; $psi1.RedirectStandardInput = $true; $psi1.RedirectStandardError = $true; $psi1.CreateNoWindow = $true',
      '$psi1.EnvironmentVariables["DBSTUDIO_WIN_MUTEX"] = $mutexName',
      '$psi1.EnvironmentVariables["DBSTUDIO_WIN_READY"] = $ready1',
      '$psi1.EnvironmentVariables["DBSTUDIO_WIN_RELEASED"] = $rel1',
      '$psi1.EnvironmentVariables["DBSTUDIO_WIN_GUARD_STATUS"] = $stat1',
      '$p1 = [Diagnostics.Process]::Start($psi1)',
      '$dl1 = [DateTime]::UtcNow.AddSeconds(12)',
      'while (-not (Test-Path -LiteralPath $ready1) -and [DateTime]::UtcNow -lt $dl1) { Start-Sleep -Milliseconds 15 }',
      'if (-not (Test-Path -LiteralPath $ready1)) { if (-not $p1.HasExited) { $p1.Kill(); [void]$p1.WaitForExit(2000) }; throw ("Guard #1 not ready: " + $p1.StandardError.ReadToEnd()) }',
      '$p1.Kill(); [void]$p1.WaitForExit(5000); $p1.Dispose(); $p1 = $null',
      '',
      '# 3. Guard #2 must recover AbandonedMutexException cleanly and log wait_abandoned>ready_written',
      '$ready2 = Join-Path $workDir "r2.ready"',
      '$rel2 = Join-Path $workDir "r2.rel"',
      '$stat2 = Join-Path $workDir "r2.stat"',
      '$psi2 = New-Object Diagnostics.ProcessStartInfo($psExe, "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$platPath`" Guard")',
      '$psi2.UseShellExecute = $false; $psi2.RedirectStandardInput = $true; $psi2.RedirectStandardError = $true; $psi2.CreateNoWindow = $true',
      '$psi2.EnvironmentVariables["DBSTUDIO_WIN_MUTEX"] = $mutexName',
      '$psi2.EnvironmentVariables["DBSTUDIO_WIN_READY"] = $ready2',
      '$psi2.EnvironmentVariables["DBSTUDIO_WIN_RELEASED"] = $rel2',
      '$psi2.EnvironmentVariables["DBSTUDIO_WIN_GUARD_STATUS"] = $stat2',
      '$p2 = [Diagnostics.Process]::Start($psi2)',
      '$dl2 = [DateTime]::UtcNow.AddSeconds(12)',
      'while (-not (Test-Path -LiteralPath $ready2) -and [DateTime]::UtcNow -lt $dl2) { Start-Sleep -Milliseconds 15 }',
      'if (-not (Test-Path -LiteralPath $ready2)) { if (-not $p2.HasExited) { $p2.Kill(); [void]$p2.WaitForExit(2000) }; throw ("Guard #2 did not recover abandoned mutex: " + $p2.StandardError.ReadToEnd()) }',
      '$trail2 = ""',
      '$dlStat2 = [DateTime]::UtcNow.AddSeconds(2)',
      'while ([DateTime]::UtcNow -lt $dlStat2) {',
      '    try { if (Test-Path -LiteralPath $stat2) { $trail2 = [IO.File]::ReadAllText($stat2) } } catch { [void]$_.Exception.Message }',
      '    if ($trail2 -match "started>mutex_created>wait_abandoned>ready_written") { break }',
      '    Start-Sleep -Milliseconds 15',
      '}',
      'if ($trail2 -notmatch "started>mutex_created>wait_abandoned>ready_written") { throw "Unexpected abandoned trail: $trail2" }',
      '',
      '# 4. While Guard #2 holds Global mutex alive, Guard #3 must hit wait_timeout and emit stderr diagnostic',
      '$ready3 = Join-Path $workDir "r3.ready"',
      '$rel3 = Join-Path $workDir "r3.rel"',
      '$stat3 = Join-Path $workDir "r3.stat"',
      '$psi3 = New-Object Diagnostics.ProcessStartInfo($psExe, "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$platPath`" Guard")',
      '$psi3.UseShellExecute = $false; $psi3.RedirectStandardInput = $true; $psi3.RedirectStandardError = $true; $psi3.CreateNoWindow = $true',
      '$psi3.EnvironmentVariables["DBSTUDIO_WIN_MUTEX"] = $mutexName',
      '$psi3.EnvironmentVariables["DBSTUDIO_WIN_READY"] = $ready3',
      '$psi3.EnvironmentVariables["DBSTUDIO_WIN_RELEASED"] = $rel3',
      '$psi3.EnvironmentVariables["DBSTUDIO_WIN_GUARD_STATUS"] = $stat3',
      '$p3 = [Diagnostics.Process]::Start($psi3)',
      'if (-not $p3.WaitForExit(12000)) { $p3.Kill(); throw "Guard #3 did not exit after mutex timeout" }',
      '$err3 = $p3.StandardError.ReadToEnd()',
      '$trail3 = [IO.File]::ReadAllText($stat3)',
      'if ($p3.ExitCode -eq 0) { throw "Guard #3 unexpectedly exited 0 while mutex held" }',
      'if ($trail3 -notmatch "wait_timeout") { throw "Expected wait_timeout in trail3: $trail3" }',
      'if ($err3 -notmatch "Timed out waiting for DB Studio instance lock") { throw "Unexpected err3: $err3" }',
      '$p3.Dispose(); $p3 = $null',
      '',
      '# 5. Release Guard #2 cleanly via stdin close',
      '$p2.StandardInput.Close()',
      'if (-not $p2.WaitForExit(5000)) { $p2.Kill(); throw "Guard #2 did not exit cleanly" }',
      'if (-not (Test-Path -LiteralPath $rel2)) { throw "Guard #2 missing released marker" }',
      '$trail2Final = [IO.File]::ReadAllText($stat2)',
      'if ($trail2Final -notmatch "released$") { throw "Guard #2 trail did not end with released: $trail2Final" }',
      '$p2.Dispose(); $p2 = $null',
      '} finally {',
      '    foreach ($proc in @($p1, $p2, $p3)) {',
      '        if ($null -ne $proc) {',
      '            try { if (-not $proc.HasExited) { $proc.Kill(); [void]$proc.WaitForExit(2000) } } catch { [void]$_.Exception.Message }',
      '            try { $proc.Dispose() } catch { [void]$_.Exception.Message }',
      '        }',
      '    }',
      '    if ($null -ne $keepAliveMutex) { try { $keepAliveMutex.Dispose() } catch { [void]$_.Exception.Message } }',
      '}',
      'Write-Output "R9A_GUARD_PS51_OK:$($PSVersionTable.PSVersion)"',
    ].join('\r\n');

    try {
      await fs.writeFile(harnessScript, psHarness, 'utf8');
      const out = execFileSync(
        ps51,
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', harnessScript],
        {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 40_000,
          env: {
            ...process.env,
            DBSTUDIO_R9A_PLAT: platPath,
            DBSTUDIO_R9A_WORK: unicodeDir,
            DBSTUDIO_R9A_MUTEX: mutexName,
            DBSTUDIO_R9A_PS51: ps51,
          },
        },
      ).trim();
      assert.match(out, /^R9A_GUARD_PS51_OK:5\.1\./, `Expected PS 5.1 output, got: ${out}`);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);

test('Round 10 [PRODUCTION]: Windows offline helper/guard/service timeouts are bounded and synced while self process identity cache returns defensive copies', () => {
  // Helper and Guard timeouts cover confirmed ~15-23.6s offline Windows PowerShell 5.1 startup delay without unbounded waits
  assert.equal(WINDOWS_HELPER_TIMEOUT_MS, 35_000);
  assert.equal(WINDOWS_KERNEL_GUARD_TIMEOUT_MS, 40_000);
  assert.equal(POSIX_KERNEL_GUARD_TIMEOUT_MS, 5000);
  assert.ok(WINDOWS_HELPER_TIMEOUT_MS >= 30_000 && WINDOWS_HELPER_TIMEOUT_MS <= 60_000);
  assert.ok(WINDOWS_KERNEL_GUARD_TIMEOUT_MS >= WINDOWS_HELPER_TIMEOUT_MS);

  // Outer service ready timeouts stay strictly aligned on win32 and unchanged (45s) on POSIX
  const winMysqlTimeout = resolveServiceReadyTimeoutMs('scripts/mysql-sandbox.mjs', true);
  const winRunnerTimeout = resolveServiceReadyTimeoutMs('server/src/index.ts', true);
  const winWebTimeout = resolveServiceReadyTimeoutMs('scripts/release-static-server.mjs', true);
  assert.equal(winMysqlTimeout, 240_000);
  assert.equal(winRunnerTimeout, 180_000);
  assert.equal(winWebTimeout, 45_000);
  assert.ok(winMysqlTimeout > 60_000 + WINDOWS_KERNEL_GUARD_TIMEOUT_MS + 2 * WINDOWS_HELPER_TIMEOUT_MS);
  assert.ok(winRunnerTimeout > WINDOWS_KERNEL_GUARD_TIMEOUT_MS + 2 * WINDOWS_HELPER_TIMEOUT_MS);
  assert.equal(resolveServiceReadyTimeoutMs('scripts/mysql-sandbox.mjs', false), 45_000);
  assert.equal(resolveServiceReadyTimeoutMs('server/src/index.ts', false), 45_000);
  assert.equal(resolveServiceReadyTimeoutMs('scripts/release-static-server.mjs', false), 45_000);

  // Self-PID identity memoization returns consistent verified data and never exposes mutable singleton state
  const first = getProcessIdentity(process.pid);
  assert.equal(first.alive, true);
  assert.equal(first.definitelyDead, false);
  assert.ok(typeof first.startTime === 'string' && first.startTime.length > 0);
  assert.ok(typeof first.command === 'string' && first.command.length > 0);
  const savedStart = first.startTime;
  first.startTime = 'tampered';
  const second = getProcessIdentity(process.pid);
  assert.notEqual(second, first);
  assert.equal(second.startTime, savedStart);
  assert.equal(second.command, first.command);

  // Invalid PID never hits self cache
  const invalid = getProcessIdentity(-1);
  assert.equal(invalid.alive, false);
  assert.equal(invalid.definitelyDead, true);
});

test('Hotfix H4-qual [STATIC + PROTOCOL]: Windows and Perl guard helpers release lock -> write released status -> signal completion last, and never recreate deleted status files', async () => {
  const ps1 = await fs.readFile(path.join(projectRoot, 'scripts', 'windows-platform.ps1'), 'utf8');
  const ts = await fs.readFile(path.join(projectRoot, 'server', 'src', 'sandbox', 'instanceLock.ts'), 'utf8');

  // Windows Guard strict release ordering inside finally: ReleaseMutex -> writeStatus 'released' -> writeMarker DBSTUDIO_WIN_RELEASED
  const psGuardStart = ps1.indexOf("'Guard' {");
  const psGuardEnd = ps1.indexOf("'Launch' {", psGuardStart);
  assert.ok(psGuardStart !== -1 && psGuardEnd > psGuardStart, 'Could not locate Guard block in windows-platform.ps1');
  const psGuard = ps1.slice(psGuardStart, psGuardEnd);
  const psFinally = psGuard.slice(psGuard.indexOf('} finally {'));
  const psReleaseMutexIdx = psFinally.indexOf('$mutex.ReleaseMutex()');
  const psStatusReleasedIdx = psFinally.indexOf("& $writeStatus 'released'");
  const psMarkerReleasedIdx = psFinally.indexOf('& $writeMarker $env:DBSTUDIO_WIN_RELEASED');
  assert.ok(psReleaseMutexIdx !== -1 && psStatusReleasedIdx !== -1 && psMarkerReleasedIdx !== -1);
  assert.ok(psReleaseMutexIdx < psStatusReleasedIdx, 'Windows Guard must release mutex before writing released status');
  assert.ok(psStatusReleasedIdx < psMarkerReleasedIdx, 'Windows Guard must flush released status strictly before DBSTUDIO_WIN_RELEASED');

  // Windows Guard non-recreating status semantics + PS 5.1 safe hashtable state + FileShare.Delete + ReparsePoint protection
  assert.match(psGuard, /DBSTUDIO_WIN_GUARD_STATUS_OWNED/);
  assert.match(psGuard, /\$statusState\s*=\s*@\{\s*initialized\s*=\s*\$statusOwnedByParent\s*\}/);
  assert.match(psGuard, /\[IO\.FileMode\]::Open\b/);
  assert.match(psGuard, /\[IO\.FileShare\]\(\[IO\.FileShare\]::ReadWrite\s*-bor\s*\[IO\.FileShare\]::Delete\)/);
  assert.match(psGuard, /ReparsePoint/);
  assert.ok(!psGuard.includes('[IO.File]::WriteAllText($statusPath'), 'Windows Guard must not recreate deleted status files via WriteAllText');
  assert.match(ts, /DBSTUDIO_WIN_GUARD_STATUS_OWNED:\s*'1'/);

  // Embedded Perl Guard strict release ordering + no O_CREAT on status + reentrant signal protection
  const perlMatch = ts.match(/const PERL_GUARD_FLOCK_SCRIPT = `([\s\S]*?)`;/);
  assert.ok(perlMatch, 'Missing PERL_GUARD_FLOCK_SCRIPT');
  const perlSrc = perlMatch[1];
  const perlStatusOpen = perlSrc.match(/sysopen\(my \$sf, \$status_path,([^)]+)\)/);
  assert.ok(perlStatusOpen, 'Missing Perl status sysopen');
  assert.ok(!perlStatusOpen[1].includes('O_CREAT'), 'Perl status update must omit O_CREAT so deleted status files cannot be recreated');
  assert.ok(perlStatusOpen[1].includes('O_NOFOLLOW'), 'Perl status update must preserve O_NOFOLLOW symlink protection');
  assert.ok(perlStatusOpen[1].includes('O_WRONLY') && perlStatusOpen[1].includes('O_TRUNC'));

  const perlFlockUnlockIdx = perlSrc.indexOf('flock($fh, LOCK_UN)');
  const perlStatusReleasedIdx = perlSrc.indexOf("$write_status->('released')");
  const perlMarkerReleasedIdx = perlSrc.indexOf('sysopen(my $rel, $released_path');
  assert.ok(perlFlockUnlockIdx !== -1 && perlStatusReleasedIdx !== -1 && perlMarkerReleasedIdx !== -1);
  assert.ok(perlFlockUnlockIdx < perlStatusReleasedIdx, 'Perl Guard must unlock flock before writing released status');
  assert.ok(perlStatusReleasedIdx < perlMarkerReleasedIdx, 'Perl Guard must write released status strictly before $released_path');
  assert.match(perlSrc, /POSIX::SigAction->new\(sub\s*\{\s*return if \$closing;/);

  if (process.platform !== 'win32' && fsSync.existsSync('/usr/bin/perl')) {
    const unescaped = perlSrc.replace(/\\\\n/g, '\\n');
    execFileSync('/usr/bin/perl', ['-c', '-e', unescaped], { stdio: 'pipe' });
  }
});

test('Hotfix H4-qual [PRODUCTION]: runWithKernelGuardLock observes released status before cleanup, bounds Windows exit wait without event-loop blocking, and preserves unrelated files', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-guard-h4-mock-'));
  const unrelatedFile = path.join(tmpDir, 'keep-me-unrelated.json');
  await fs.writeFile(unrelatedFile, JSON.stringify({ keep: true }), 'utf8');
  const lockPath = path.join(tmpDir, 'profile.lock.json');

  const guardArtifacts = async () =>
    (await fs.readdir(tmpDir)).filter((f) => /\.(ready|released|status|stderr)\./.test(f));

  try {
    // 1. Controlled mock proving released status is visible at onGuardComplete and unrelated files remain intact
    let completed = null;
    const ret = runWithKernelGuardLock(
      {
        kind: 'profile',
        lockPath,
        mutexPrefix: 'Global\\DBStudio-Profile-',
        platform: 'win32',
        releaseTimeoutMs: 1200,
        helperExistsFn: () => true,
        isPidDeadFn: () => true,
        spawnFn: (_cmd, _args, spawnOpts) => {
          assert.equal(spawnOpts?.env?.DBSTUDIO_WIN_GUARD_STATUS_OWNED, '1');
          const ready = spawnOpts.env.DBSTUDIO_WIN_READY;
          const rel = spawnOpts.env.DBSTUDIO_WIN_RELEASED;
          const stat = spawnOpts.env.DBSTUDIO_WIN_GUARD_STATUS;
          // Parent must already have pre-created statusPath before spawning helper
          assert.equal(fsSync.existsSync(stat), true);
          fsSync.writeFileSync(stat, 'started>mutex_created>wait_acquired>ready_written');
          fsSync.writeFileSync(ready, '1');
          return {
            pid: 424242,
            exitCode: null,
            stdin: {
              destroy() {
                fsSync.writeFileSync(stat, 'started>mutex_created>wait_acquired>ready_written>releasing>released');
                fsSync.writeFileSync(rel, '1');
              },
            },
            on() {},
            kill() {},
          };
        },
        onGuardError: (code, message) => Object.assign(new Error(message), { code }),
        onGuardComplete: (info) => { completed = info; },
      },
      () => 'ok-guard',
    );
    assert.equal(ret, 'ok-guard');
    assert.ok(completed?.phaseTrail.includes('released'), `Expected released in phaseTrail: ${JSON.stringify(completed)}`);
    assert.deepEqual(completed?.cleanup, {
      readyRemoved: true,
      releasedRemoved: true,
      statusRemoved: true,
      stderrRemoved: true,
    });
    assert.deepEqual(await guardArtifacts(), []);
    assert.deepEqual(JSON.parse(await fs.readFile(unrelatedFile, 'utf8')), { keep: true });

    // 2. Bounded synchronous Windows post-release child-exit poll caps cleanly if PID stays alive (never hangs on event loop)
    let fakeNow = 1000;
    let sleepCalls = 0;
    let pollCalls = 0;
    runWithKernelGuardLock(
      {
        kind: 'instance',
        lockPath: path.join(tmpDir, 'bounded.lock.json'),
        mutexPrefix: 'Global\\DBStudio-',
        platform: 'win32',
        releaseTimeoutMs: 2500,
        helperExistsFn: () => true,
        nowFn: () => fakeNow,
        sleepFn: (ms) => { sleepCalls += 1; fakeNow += ms; },
        isPidDeadFn: () => { pollCalls += 1; return false; },
        spawnFn: (_cmd, _args, spawnOpts) => {
          fsSync.writeFileSync(spawnOpts.env.DBSTUDIO_WIN_READY, '1');
          return {
            pid: 424243,
            exitCode: null,
            stdin: {
              destroy() {
                fsSync.writeFileSync(spawnOpts.env.DBSTUDIO_WIN_RELEASED, '1');
              },
            },
            on() {},
            kill() {},
          };
        },
        onGuardError: (code, message) => Object.assign(new Error(message), { code }),
      },
      () => 'bounded-ok',
    );
    assert.ok(pollCalls > 0 && sleepCalls <= 105, `Expected bounded exit poll <= 500ms/5ms, got sleeps=${sleepCalls}`);
    assert.equal(fakeNow - 1000, 500, `Expected cap at exactly 500ms, got ${fakeNow - 1000}ms`);
    assert.deepEqual(await guardArtifacts(), []);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('Hotfix H4-qual [POSIX PERL DETERMINISTIC]: no late status recreation, symlink rejected, SIGTERM safe, repeated cycles & contention leave zero artifacts', async (t) => {
  if (process.platform === 'win32' || !fsSync.existsSync('/usr/bin/perl')) {
    t.skip('POSIX Perl flock deterministic test runs on darwin/linux');
    return;
  }
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-guard-h4-perl-'));
  const unrelated = path.join(tmpDir, 'unrelated.txt');
  await fs.writeFile(unrelated, 'preserve-me', 'utf8');
  const guardArtifacts = async () =>
    (await fs.readdir(tmpDir)).filter((f) => /\.(ready|released|status|stderr)\./.test(f));

  try {
    const ts = await fs.readFile(path.join(projectRoot, 'server', 'src', 'sandbox', 'instanceLock.ts'), 'utf8');
    const perlSrc = ts.match(/const PERL_GUARD_FLOCK_SCRIPT = `([\s\S]*?)`;/)[1].replace(/\\\\n/g, '\\n');

    const waitExists = (p, ms = 4000) =>
      new Promise((resolve, reject) => {
        const end = Date.now() + ms;
        const timer = setInterval(() => {
          if (fsSync.existsSync(p)) { clearInterval(timer); resolve(); }
          else if (Date.now() > end) { clearInterval(timer); reject(new Error(`Timeout waiting for ${p}`)); }
        }, 5);
      });
    const waitExit = (child, ms = 4000) => {
      if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timeout waiting for child ${child.pid} exit`)), ms);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    };

    // 1. Mid-flight status deletion cannot be recreated during release (O_CREAT omitted) AND status ends with 'released' before $released_path
    {
      const g = path.join(tmpDir, 'p1.lock.json.guard');
      const rdy = path.join(tmpDir, 'p1.lock.json.ready.1');
      const rel = path.join(tmpDir, 'p1.lock.json.released.1');
      const stat = path.join(tmpDir, 'p1.lock.json.status.1');
      fsSync.writeFileSync(stat, '', { mode: 0o600 });
      const child = spawn('/usr/bin/perl', ['-e', perlSrc, g, rdy, rel, stat], { stdio: ['pipe', 'ignore', 'pipe'] });
      await waitExists(rdy);
      child.stdin.destroy();
      await waitExists(rel);
      // At the exact instant rel appears, status MUST already contain 'released'
      const snap = fsSync.readFileSync(stat, 'utf8');
      assert.match(snap, /releasing>released$/, `Expected releasing>released before rel marker, got: ${snap}`);
      fsSync.rmSync(rdy, { force: true });
      fsSync.rmSync(rel, { force: true });
      fsSync.rmSync(stat, { force: true });
      await waitExit(child);
      assert.equal(fsSync.existsSync(stat), false, 'Status file must NEVER be recreated after cleanup');
    }

    // 2. Delete status file BEFORE release -> releasing/released updates must NOT recreate it
    {
      const g = path.join(tmpDir, 'p2.lock.json.guard');
      const rdy = path.join(tmpDir, 'p2.lock.json.ready.2');
      const rel = path.join(tmpDir, 'p2.lock.json.released.2');
      const stat = path.join(tmpDir, 'p2.lock.json.status.2');
      fsSync.writeFileSync(stat, '', { mode: 0o600 });
      const child = spawn('/usr/bin/perl', ['-e', perlSrc, g, rdy, rel, stat], { stdio: ['pipe', 'ignore', 'pipe'] });
      await waitExists(rdy);
      fsSync.rmSync(stat, { force: true });
      child.stdin.destroy();
      child.kill('SIGTERM'); // Also test simultaneous STDIN EOF + SIGTERM
      await waitExists(rel);
      await waitExit(child);
      assert.equal(fsSync.existsSync(stat), false, 'Deleted status file was recreated during release!');
      fsSync.rmSync(rdy, { force: true });
      fsSync.rmSync(rel, { force: true });
    }

    // 3. Symlink status path rejected by O_NOFOLLOW (target file stays untouched)
    {
      const victim = path.join(tmpDir, 'symlink-victim.txt');
      fsSync.writeFileSync(victim, 'ORIGINAL_SECRET_CONTENT', 'utf8');
      const g = path.join(tmpDir, 'p3.lock.json.guard');
      const rdy = path.join(tmpDir, 'p3.lock.json.ready.3');
      const rel = path.join(tmpDir, 'p3.lock.json.released.3');
      const statLink = path.join(tmpDir, 'p3.lock.json.status.3');
      fsSync.symlinkSync(victim, statLink);
      const child = spawn('/usr/bin/perl', ['-e', perlSrc, g, rdy, rel, statLink], { stdio: ['pipe', 'ignore', 'pipe'] });
      await waitExists(rdy);
      child.stdin.destroy();
      await waitExists(rel);
      await waitExit(child);
      assert.equal(fsSync.readFileSync(victim, 'utf8'), 'ORIGINAL_SECRET_CONTENT');
      fsSync.rmSync(rdy, { force: true });
      fsSync.rmSync(rel, { force: true });
      fsSync.rmSync(statLink, { force: true });
      fsSync.rmSync(victim, { force: true });
    }

    // 4. Unexpected helper SIGKILL during hold releases kernel flock & allows immediate reacquisition
    {
      const g = path.join(tmpDir, 'p4.lock.json.guard');
      const rdy = path.join(tmpDir, 'p4.lock.json.ready.4');
      const rel = path.join(tmpDir, 'p4.lock.json.released.4');
      const stat = path.join(tmpDir, 'p4.lock.json.status.4');
      fsSync.writeFileSync(stat, '', { mode: 0o600 });
      const child = spawn('/usr/bin/perl', ['-e', perlSrc, g, rdy, rel, stat], { stdio: ['pipe', 'ignore', 'pipe'] });
      await waitExists(rdy);
      child.kill('SIGKILL');
      await waitExit(child);
      fsSync.rmSync(rdy, { force: true });
      fsSync.rmSync(rel, { force: true });
      fsSync.rmSync(stat, { force: true });

      const reacquired = runWithKernelGuardLock(
        {
          kind: 'instance',
          lockPath: path.join(tmpDir, 'p4.lock.json'),
          mutexPrefix: 'Global\\DBStudio-',
          onGuardError: (code, msg) => Object.assign(new Error(msg), { code }),
        },
        () => 'reacquired-ok',
      );
      assert.equal(reacquired, 'reacquired-ok');
    }

    // 5. Bounded 20-cycle repeated ProfileLock + InstanceLock acquire/release + immediate reacquisition
    for (let i = 0; i < 20; i += 1) {
      const pLock = new ProfileLock({
        userDataHome: tmpDir,
        ownerMeta: { version: '1.0.0', dbPort: 33086, webPort: 4286 },
        isProcessAlive: (pid) => pid === process.pid,
      });
      pLock.acquire();
      pLock.release();
      const iLock = new InstanceLock({
        lockPath: path.join(tmpDir, 'launcher.lock.json'),
        dbPort: 33086,
        httpPort: 3186,
      });
      iLock.acquire();
      iLock.release();
    }
    assert.deepEqual(await guardArtifacts(), []);
    assert.equal(await fs.readFile(unrelated, 'utf8'), 'preserve-me');

    // 6. Concurrent flock exclusivity across 2 OS processes (no overlapping critical sections, zero leftover files)
    const lockTarget = path.join(tmpDir, 'contention.lock.json');
    const traceFile = path.join(tmpDir, 'trace.log');
    const workerCode = `
      import fs from 'node:fs';
      import { runWithKernelGuardLock } from ${JSON.stringify(pathToFileURL(path.join(projectRoot, 'server', 'src', 'sandbox', 'instanceLock.ts')).href)};
      const [lockPath, traceFile, id] = process.argv.slice(1);
      for (let i = 0; i < 4; i += 1) {
        runWithKernelGuardLock(
          {
            kind: 'profile',
            lockPath,
            mutexPrefix: 'Global\\\\DBStudio-Profile-',
            onGuardError: (code, msg) => Object.assign(new Error(msg), { code }),
          },
          () => {
            fs.appendFileSync(traceFile, 'ENTER:' + id + ':' + i + '\\n');
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
            fs.appendFileSync(traceFile, 'EXIT:' + id + ':' + i + '\\n');
          },
        );
      }
    `;
    const runWorker = (id) =>
      new Promise((resolve, reject) => {
        const w = spawn(process.execPath, ['--input-type=module', '-e', workerCode, lockTarget, traceFile, id], {
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stderr = '';
        w.stderr.on('data', (d) => { stderr += d.toString(); });
        w.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`worker ${id} exit ${code}: ${stderr}`))));
      });
    await Promise.all([runWorker('A'), runWorker('B')]);
    const events = (await fs.readFile(traceFile, 'utf8')).trim().split('\n');
    assert.equal(events.length, 16);
    let depth = 0;
    for (const ev of events) {
      if (ev.startsWith('ENTER:')) depth += 1;
      else if (ev.startsWith('EXIT:')) depth -= 1;
      assert.ok(depth === 0 || depth === 1, `Overlapping critical section detected: ${events.join(', ')}`);
    }
    assert.equal(depth, 0);
    assert.deepEqual(await guardArtifacts(), []);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('Hotfix H4-qual [NATIVE WINDOWS PS 5.1]: strict release ordering, non-recreation of owned/standalone status files, and repeated cycles leave zero artifacts', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('Native Windows PowerShell 5.1 guard release race regression runs on win32');
    return;
  }
  const ps51 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-guard-h4-win-'));
  const unrelated = path.join(tmpRoot, 'unrelated-keep.json');
  await fs.writeFile(unrelated, '{"ok":true}', 'utf8');
  const harnessPath = path.join(tmpRoot, 'verify-guard-h4.ps1');
  const mutexBase = `Global\\DBStudio-H4-Race-${process.pid}-${Date.now()}`;

  const psScript = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
    '$platPath = $env:DBSTUDIO_H4_PLAT',
    '$workDir = $env:DBSTUDIO_H4_WORK',
    '$psExe = $env:DBSTUDIO_H4_PS51',
    '$mutexBase = $env:DBSTUDIO_H4_MUTEX',
    '',
    '# 1. Strict PS 5.1 parse',
    '$tokens = $null; $parseErrors = $null',
    '[void][System.Management.Automation.Language.Parser]::ParseFile($platPath, [ref]$tokens, [ref]$parseErrors)',
    'if ($parseErrors -and $parseErrors.Count -gt 0) { throw ("PS 5.1 parse error: " + (($parseErrors | ForEach-Object { $_.Message }) -join "; ")) }',
    '',
    'function Start-GuardChild([string]$Suffix, [bool]$Owned, [bool]$PrecreateStat) {',
    '  $ready = Join-Path $workDir "$Suffix.ready"',
    '  $rel = Join-Path $workDir "$Suffix.rel"',
    '  $stat = Join-Path $workDir "$Suffix.stat"',
    '  if ($PrecreateStat) { [IO.File]::WriteAllText($stat, "") }',
    '  $psi = New-Object Diagnostics.ProcessStartInfo($psExe, "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$platPath`" Guard")',
    '  $psi.UseShellExecute = $false; $psi.RedirectStandardInput = $true; $psi.RedirectStandardError = $true; $psi.CreateNoWindow = $true',
    '  $psi.EnvironmentVariables["DBSTUDIO_WIN_MUTEX"] = "$mutexBase-$Suffix"',
    '  $psi.EnvironmentVariables["DBSTUDIO_WIN_READY"] = $ready',
    '  $psi.EnvironmentVariables["DBSTUDIO_WIN_RELEASED"] = $rel',
    '  $psi.EnvironmentVariables["DBSTUDIO_WIN_GUARD_STATUS"] = $stat',
    '  if ($Owned) { $psi.EnvironmentVariables["DBSTUDIO_WIN_GUARD_STATUS_OWNED"] = "1" } else { [void]$psi.EnvironmentVariables.Remove("DBSTUDIO_WIN_GUARD_STATUS_OWNED") }',
    '  $proc = [Diagnostics.Process]::Start($psi)',
    '  $dl = [DateTime]::UtcNow.AddSeconds(15)',
    '  while (-not [IO.File]::Exists($ready) -and [DateTime]::UtcNow -lt $dl) { Start-Sleep -Milliseconds 10 }',
    '  if (-not [IO.File]::Exists($ready)) { if (-not $proc.HasExited) { $proc.Kill() }; throw "Guard $Suffix not ready: $($proc.StandardError.ReadToEnd())" }',
    '  return @{ proc = $proc; ready = $ready; rel = $rel; stat = $stat }',
    '}',
    '',
    '# 2. Owned mode with MISSING status file -> must NEVER create it',
    '$g1 = Start-GuardChild "owned-missing" $true $false',
    '$g1.proc.StandardInput.Close()',
    'if (-not $g1.proc.WaitForExit(10000)) { $g1.proc.Kill(); throw "g1 did not exit" }',
    'if (-not [IO.File]::Exists($g1.rel)) { throw "g1 missing rel" }',
    'if ([IO.File]::Exists($g1.stat)) { throw "Owned mode created missing status file!" }',
    '$g1.proc.Dispose()',
    '',
    'function Wait-TrailReady([string]$StatPath) {',
    '  $dl = [DateTime]::UtcNow.AddSeconds(5)',
    '  while ([DateTime]::UtcNow -lt $dl) {',
    '    try { if ([IO.File]::Exists($StatPath) -and ([IO.File]::ReadAllText($StatPath) -match "ready_written")) { return } } catch { [void]$_.Exception.Message }',
    '    Start-Sleep -Milliseconds 10',
    '  }',
    '  throw "Timed out waiting for ready_written in $StatPath"',
    '}',
    'function Remove-FileRetry([string]$FilePath) {',
    '  for ($a = 0; $a -lt 20; $a++) {',
    '    if (-not [IO.File]::Exists($FilePath)) { return }',
    '    try { [IO.File]::Delete($FilePath); return } catch { Start-Sleep -Milliseconds 25 }',
    '  }',
    '  [IO.File]::Delete($FilePath)',
    '}',
    '',
    '# 3. Owned mode with pre-created status -> status ALREADY ends with >released when rel appears, immediate delete NEVER recreated',
    '$g2 = Start-GuardChild "owned-order" $true $true',
    'Wait-TrailReady $g2.stat',
    '$g2.proc.StandardInput.Close()',
    '$dl2 = [DateTime]::UtcNow.AddSeconds(10)',
    'while (-not [IO.File]::Exists($g2.rel) -and [DateTime]::UtcNow -lt $dl2) { Start-Sleep -Milliseconds 1 }',
    'if (-not [IO.File]::Exists($g2.rel)) { $g2.proc.Kill(); throw "g2 missing rel" }',
    '$snap2 = [IO.File]::ReadAllText($g2.stat)',
    'if ($snap2 -notmatch "releasing>released$") { $g2.proc.WaitForExit(5000) | Out-Null; throw "Status missing releasing>released when rel appeared: $snap2" }',
    'Remove-FileRetry $g2.stat',
    'if (-not $g2.proc.WaitForExit(10000)) { $g2.proc.Kill(); throw "g2 did not exit" }',
    'if ([IO.File]::Exists($g2.stat)) { throw "g2 recreated deleted status file after rel!" }',
    '$g2.proc.Dispose()',
    '',
    '# 4. Owned mode with mid-flight delete BEFORE release -> releasing/released must NOT recreate it',
    '$g3 = Start-GuardChild "owned-midflight" $true $true',
    'Wait-TrailReady $g3.stat',
    'Remove-FileRetry $g3.stat',
    '$g3.proc.StandardInput.Close()',
    'if (-not $g3.proc.WaitForExit(10000)) { $g3.proc.Kill(); throw "g3 did not exit" }',
    'if (-not [IO.File]::Exists($g3.rel)) { throw "g3 missing rel" }',
    'if ([IO.File]::Exists($g3.stat)) { throw "g3 recreated status file deleted mid-flight!" }',
    '$g3.proc.Dispose()',
    '',
    '# 5. Standalone mode (no OWNED env): initial write creates file, mid-flight delete NEVER recreated on release',
    '$g4 = Start-GuardChild "standalone-norecreate" $false $false',
    'Wait-TrailReady $g4.stat',
    'Remove-FileRetry $g4.stat',
    '$g4.proc.StandardInput.Close()',
    'if (-not $g4.proc.WaitForExit(10000)) { $g4.proc.Kill(); throw "g4 did not exit" }',
    'if ([IO.File]::Exists($g4.stat)) { throw "g4 standalone recreated deleted status file!" }',
    '$g4.proc.Dispose()',
    'Write-Output "H4_WIN_GUARD_PS51_OK"',
  ].join('\r\n');

  try {
    await fs.writeFile(harnessPath, psScript, 'utf8');
    const out = execFileSync(
      ps51,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', harnessPath],
      {
        encoding: 'utf8',
        timeout: 60_000,
        windowsHide: true,
        env: {
          ...process.env,
          DBSTUDIO_H4_PLAT: path.join(projectRoot, 'scripts', 'windows-platform.ps1'),
          DBSTUDIO_H4_WORK: tmpRoot,
          DBSTUDIO_H4_PS51: ps51,
          DBSTUDIO_H4_MUTEX: mutexBase,
        },
      },
    );
    assert.match(out, /H4_WIN_GUARD_PS51_OK/);

    // 6. Bounded 10-cycle real ProfileLock + InstanceLock stress with immediate reacquisition -> 0 leaked guard artifacts
    const stressDir = path.join(tmpRoot, 'stress');
    await fs.mkdir(stressDir, { recursive: true });
    for (let i = 0; i < 10; i += 1) {
      const pLock = new ProfileLock({
        userDataHome: stressDir,
        ownerMeta: { version: '1.0.0', dbPort: 33086, webPort: 4286 },
        isProcessAlive: (pid) => pid === process.pid,
      });
      pLock.acquire();
      pLock.release();
      const iLock = new InstanceLock({
        lockPath: path.join(stressDir, 'launcher.lock.json'),
        dbPort: 33086,
        httpPort: 3186,
      });
      iLock.acquire();
      iLock.release();
    }
    const leftovers = (await fs.readdir(stressDir)).filter((f) => /\.(ready|released|status|stderr)\./.test(f));
    assert.deepEqual(leftovers, [], `Leaked Windows guard artifacts after 10 cycles: ${JSON.stringify(leftovers)}`);
    assert.equal(await fs.readFile(unrelated, 'utf8'), '{"ok":true}');
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
