import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DIAGNOSTIC_ALLOWED_MYSQL_FILES,
  DIAGNOSTIC_FORBIDDEN_FILE_PATTERNS,
  DIAGNOSTIC_MAX_FILE_BYTES,
  DIAGNOSTIC_MAX_TOTAL_BYTES,
  TerminalLauncherError,
  capturePreCleanupSnapshot,
  collectIsolatedRuntimeDiagnostics,
  isDiagnosticPathForbidden,
  isPathInsideRoot,
  normalizeWindowsEnv,
  parseArgs,
  readBoundedRedactedFile,
  redactDiagnosticText,
  sanitizeLauncherOutput,
  spawnLauncherProcess,
  startAndWaitForReady,
  stopLauncherProcess,
} from '../scripts/verify-unpacked-runtime.mjs';

function nativeRealpath(targetPath) {
  if (process.platform === 'win32' && typeof fsSync.realpathSync.native === 'function') {
    return fsSync.realpathSync.native(targetPath);
  }
  return fsSync.realpathSync(targetPath);
}

async function getFreePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function listAllFilesRecursive(dir) {
  const results = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await listAllFilesRecursive(full)));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

async function readAllDiagnosticTexts(dir) {
  const files = await listAllFilesRecursive(dir);
  const items = [];
  for (const file of files) {
    items.push({ file, content: await fs.readFile(file, 'utf8') });
  }
  return items;
}

function makeFakeLauncherSpawn(command, args, { onSpawn } = {}) {
  return (releaseDir, extraEnv) => {
    const startedAtMs = Date.now();
    const startedAt = new Date(startedAtMs).toISOString();
    const child = spawn(command, args, {
      cwd: releaseDir,
      env: { ...process.env, ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (c) => {
      stdout += c.toString();
    });
    child.stderr?.on('data', (c) => {
      stderr += c.toString();
    });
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
    const getTerminalState = () => {
      if (spawnError) return { kind: 'spawn_error', error: spawnError };
      if (exitInfo) {
        return exitInfo.signal
          ? { kind: 'signal', signal: exitInfo.signal }
          : { kind: 'exit', code: exitInfo.code };
      }
      if (child.signalCode) return { kind: 'signal', signal: child.signalCode };
      if (child.exitCode !== null) return { kind: 'exit', code: child.exitCode };
      return null;
    };
    const proc = {
      child,
      done,
      getTerminalState,
      output: (opts) => sanitizeLauncherOutput(`${stdout}\n${stderr}`, opts),
      getStreams: (opts) => ({
        stdout: redactDiagnosticText(stdout, opts),
        stderr: redactDiagnosticText(stderr, opts),
      }),
      getDiagnosticsMeta: (opts) => ({
        pid: child.pid ?? null,
        startedAt,
        elapsedMs: Date.now() - startedAtMs,
        terminalState: getTerminalState(),
        exitCode: child.exitCode,
        signalCode: child.signalCode,
        spawnError: spawnError
          ? { code: spawnError.code ?? null, message: redactDiagnosticText(spawnError.message, opts) }
          : null,
      }),
    };
    onSpawn?.(proc);
    return proc;
  };
}

// ---------------------------------------------------------------------------
// T1: Capture diagnostics across primary, preview, restart & persist AFTER tmpRoot deletion
// ---------------------------------------------------------------------------
test('T1: captures diagnostics on primary, preview, and restart failures and persists after tmpRoot removal', async () => {
  const outer = nativeRealpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-diag-t1-')));
  try {
    const releaseDir = path.join(outer, 'release');
    await fs.mkdir(releaseDir, { recursive: true });
    await fs.writeFile(
      path.join(releaseDir, 'build-meta.json'),
      JSON.stringify({
        app: 'db-studio',
        version: '1.0.0',
        buildSha: '8c8b2e0b0b9e',
        candidateId: 'rc-round8a',
        target: 'windows-x64',
        contentVersion: 'real-exam-mastery-278',
        storageSchemaVersion: 8,
        backupSchemaVersion: 2,
        builtAt: '2026-12-07T00:00:00.000Z',
        unexpectedExtraSecret: 'should-not-be-copied',
      }),
      'utf8',
    );

    const stages = [
      { stage: 'primary', phase: 'primary_startup', iteration: 1, port: 44101, withSandboxDiag: true },
      { stage: 'preview', phase: 'preview_startup', iteration: 2, port: 44102, withSandboxDiag: false },
      { stage: 'restart', phase: 'restart_startup', iteration: 3, port: 44103, withSandboxDiag: true },
    ];

    for (const scenario of stages) {
      const tmpRoot = nativeRealpath(await fs.mkdtemp(path.join(outer, `tmproot-${scenario.stage}-`)));
      const diagDir = path.join(outer, `diagnostics-${scenario.stage}`);
      const homePath = path.join(tmpRoot, 'os-home', 'AppData', 'Local', scenario.stage === 'preview' ? 'DB Studio Preview' : 'DB Studio');
      const mysqlDir = path.join(homePath, `mysql-p${scenario.port}`);
      const logsDir = path.join(mysqlDir, 'logs');
      await fs.mkdir(logsDir, { recursive: true });

      await fs.writeFile(path.join(mysqlDir, 'mysqld.err.log'), `[ERROR] ${scenario.stage} mysqld failed cleanly\n`, 'utf8');
      await fs.writeFile(path.join(mysqlDir, 'mysqld.stdout.log'), `stdout line for ${scenario.stage}\n`, 'utf8');
      await fs.writeFile(path.join(logsDir, 'mysql-startup.log'), `startup stage=${scenario.stage}\n`, 'utf8');
      await fs.writeFile(path.join(logsDir, 'sql-runner.log'), `runner waiting\n`, 'utf8');
      await fs.writeFile(path.join(logsDir, 'frontend.log'), `frontend waiting\n`, 'utf8');
      await fs.writeFile(path.join(mysqlDir, 'mysqld.pid'), '43210\n', 'utf8');
      await fs.writeFile(
        path.join(mysqlDir, 'instance.json'),
        JSON.stringify({
          instanceId: `inst-${scenario.stage}`,
          host: '127.0.0.1',
          port: scenario.port,
          datadir: 'C:\\secret\\should-omit',
          platform: 'win32',
          mysqlVersion: '8.4.4',
          serverUuid: '11111111-2222-3333-4444-555555555555',
          slotCount: 16,
          createdAt: '2026-12-07T01:00:00.000Z',
        }),
        'utf8',
      );
      await fs.writeFile(
        path.join(mysqlDir, 'mysqld-runtime.json'),
        JSON.stringify({
          pid: 43210,
          startTime: '2026-12-07T01:00:01Z',
          command: 'C:\\DBStudio\\runtime\\mysql\\bin\\mysqld.exe',
          socket: null,
          launchOwner: 'abcdef0123456789abcdef0123456789abcdef0123456789',
        }),
        'utf8',
      );

      if (scenario.withSandboxDiag) {
        await fs.writeFile(
          path.join(logsDir, 'mysql-startup-diagnostics.json'),
          JSON.stringify({
            schemaVersion: 1,
            capturedAt: '2026-12-07T01:00:25.000Z',
            mysqlChild: { pid: 43210, spontaneousExitBeforeCleanup: false, cleanupTermination: { signal: 'SIGTERM', code: 0 } },
            spawnError: null,
            startupPhase: 'wait_for_connection',
            phaseTimingsMs: { initializeMs: 4200, waitForConnectionMs: 20012 },
            connectionReadiness: { attempts: 18, lastErrorCode: 'ETIMEDOUT' },
            processIdentityVerification: { ok: true, commandBasename: 'mysqld.exe' },
            pidFileVerification: { exists: true, matchedPid: true },
            listenerVerification: { checked: true, listening: true, pid: 43210 },
            originalFailure: { code: 'ETIMEDOUT', message: 'connect timeout' },
            initializeResult: { skipped: scenario.stage === 'restart', exitCode: 0 },
          }),
          'utf8',
        );
      }

      const err = new TerminalLauncherError(`Simulated failure at ${scenario.stage}`, {
        exitCode: 1,
        launcherOutput: `[launcher] failed during ${scenario.stage}`,
      });
      err.dbPort = scenario.port;
      err.webPort = scenario.port + 10;
      err.runnerPort = scenario.port + 20;

      const result = await collectIsolatedRuntimeDiagnostics({
        tmpRoot,
        userDataHomes: [{ label: `iter-${scenario.iteration}-${scenario.stage}`, path: homePath, dbPort: scenario.port }],
        releaseDir,
        failurePhase: scenario.phase,
        lifecycleStage: scenario.stage,
        iteration: scenario.iteration,
        launcherMeta: { pid: 9999, exitCode: 1, signalCode: null, elapsedMs: 1234, spawnError: null },
        launcherStreams: { stdout: `out ${scenario.stage}`, stderr: `err ${scenario.stage}` },
        preCleanupSnapshot: { captured: true, mysqldPid: { exists: true, parsedPid: 43210 } },
        error: err,
        diagnosticsDir: diagDir,
        phaseTimingsMs: [{ phase: scenario.phase, lifecycleStage: scenario.stage, iteration: scenario.iteration, status: 'failed', durationMs: 1234 }],
        mysqlVersion: '8.4.4',
        checksCompleted: [{ name: 'prior_check', passed: true }],
      });

      // Immediately delete tmpRoot (simulating verify-unpacked-runtime finally block)
      await fs.rm(tmpRoot, { recursive: true, force: true });
      await assert.rejects(() => fs.stat(tmpRoot), { code: 'ENOENT' });

      // Diagnostics MUST still exist and be valid JSON outside tmpRoot
      const persistedSummary = JSON.parse(await fs.readFile(result.summaryPath, 'utf8'));
      assert.equal(persistedSummary.schemaVersion, 1);
      assert.equal(persistedSummary.failure.phase, scenario.phase);
      assert.equal(persistedSummary.failure.lifecycleStage, scenario.stage);
      assert.equal(persistedSummary.failure.iteration, scenario.iteration);
      assert.equal(persistedSummary.failure.dbPort, scenario.port);
      assert.equal(persistedSummary.sourceSha, '8c8b2e0b0b9e');
      assert.equal(persistedSummary.buildMeta.target, 'windows-x64');
      assert.equal('unexpectedExtraSecret' in persistedSummary.buildMeta, false);
      assert.equal(persistedSummary.runtimeEnvironment.mysqlVersion, '8.4.4');
      assert.equal(persistedSummary.checksCompleted.length, 1);
      assert.equal(persistedSummary.instances.length, 1);
      assert.equal(persistedSummary.instances[0].mysqldPid.parsedPid, 43210);
      assert.equal(persistedSummary.instances[0].instanceMetadata.instanceId, `inst-${scenario.stage}`);
      assert.equal('datadir' in persistedSummary.instances[0].instanceMetadata, false);
      assert.deepEqual(persistedSummary.instances[0].mysqldRuntimeMetadata, {
        pid: 43210,
        startTime: '2026-12-07T01:00:01Z',
        commandBasename: 'mysqld.exe',
        hasSocket: false,
      });

      if (scenario.withSandboxDiag) {
        assert.equal(persistedSummary.diagnosticsSource, 'mysql_startup_diagnostics');
        assert.equal(persistedSummary.startupPhase, 'wait_for_connection');
        assert.equal(persistedSummary.mysqlChild.spontaneousExitBeforeCleanup, false);
        assert.equal(persistedSummary.connectionReadiness.lastErrorCode, 'ETIMEDOUT');
        assert.deepEqual(persistedSummary.phaseTimingsMs.sandbox, { initializeMs: 4200, waitForConnectionMs: 20012 });
        assert.equal(persistedSummary.pidFileVerification.matchedPid, true);
        assert.equal(persistedSummary.listenerVerification.pid, 43210);
        assert.equal(persistedSummary.processIdentityVerification.ok, true);
        assert.equal(persistedSummary.originalFailure.code, 'ETIMEDOUT');
        assert.equal(persistedSummary.initializeResult.skipped, scenario.stage === 'restart');
        assert.equal(persistedSummary.fallbackDiagnostics, null);
      } else {
        assert.equal(persistedSummary.diagnosticsSource, 'harness_fallback');
        assert.equal(persistedSummary.startupPhase, null);
        assert.equal(persistedSummary.phaseTimingsMs.sandbox, null);
        assert.ok(persistedSummary.fallbackDiagnostics);
        assert.equal(persistedSummary.fallbackDiagnostics.preCleanupSnapshot.mysqldPid.parsedPid, 43210);
        assert.equal(persistedSummary.fallbackDiagnostics.diskInstances[0].port, scenario.port);
      }

      const savedErrLog = path.join(diagDir, 'files', `iter-${scenario.iteration}-${scenario.stage}`, `mysql-p${scenario.port}`, 'mysqld.err.log');
      const errLogText = await fs.readFile(savedErrLog, 'utf8');
      assert.match(errLogText, new RegExp(`${scenario.stage} mysqld failed cleanly`));

      const summaryRawText = await fs.readFile(result.summaryPath, 'utf8');
      assert.doesNotMatch(summaryRawText, /abcdef0123456789abcdef0123456789abcdef0123456789/);
      assert.doesNotMatch(summaryRawText, /should-not-be-copied/);
    }
  } finally {
    await fs.rm(outer, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// T2: Comprehensive redaction across tokens, URLs, headers, MySQL temp pw, SQL DCL, owner, env, GH/npm
// ---------------------------------------------------------------------------
test('T2: redactDiagnosticText and sanitizeLauncherOutput redact all sensitive secret forms while preserving valid JSON', () => {
  const instTok = 'INST_SECRET_TOKEN_ALPHA_99887766';
  const sessTok = 'SESS_SECRET_TOKEN_BETA_55443322';
  const sbxTok = 'SBX_SECRET_TOKEN_GAMMA_11223344';
  const ownerHex = '0123456789abcdef0123456789abcdef0123456789abcdef';
  const knownSecrets = [instTok, sessTok, sbxTok, 'short7'];

  const sample = [
    `runtime=${instTok} session=${sessTok} sandbox=${sbxTok} keep=short7`,
    'urlCred=https://alice:SuperSecretPass!@downloads.example.com/mysql.zip',
    'signed=https://cdn.example.com/pkg.zip?token=qtok111&X-Amz-Signature=amzsig222&X-Amz-Credential=amzcred333&X-Amz-Security-Token=amzsec444&X-Goog-Signature=gsig555&X-Goog-Credential=gcred666&sig=s777&signature=s888&access_token=at999&api_key=ak000&key=kv1&secret=sv2&password=pv3&auth=av4&code=cv5&keep=visible',
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload123.sig456',
    'Authorization: Basic dXNlcjpwYXNzd29yZA==',
    'Authorization: CustomScheme customSecretVal',
    'X-DBStudio-Instance-Token: hdrInstTok98765',
    'X-DBStudio-Session: hdrSessTok54321',
    'X-Sandbox-Token: hdrSbxTok13579',
    '2026-12-07T00:00:00.000000Z 6 [Note] [MY-010454] [Server] A temporary password is generated for root@localhost: Abc!999',
    "ALTER USER 'root'@'localhost' IDENTIFIED BY 's3cr3t_sql_pw';",
    "CREATE USER 'p'@'127.0.0.1' IDENTIFIED WITH caching_sha2_password BY 'prov_sql_pw';",
    "SET PASSWORD IDENTIFIED BY PASSWORD '*HASHEDSECRETVALUE';",
    'mysqladmin --user=root --password=cliFlagPassword shutdown',
    'mysqladmin --password cliSpacePassword status',
    `node scripts/mysql-sandbox.mjs start --owner=${ownerHex}`,
    'DB_PROVISIONER_PASSWORD=envProvPassword!42',
    'MYSQL_PWD=envMysqlPwd!99',
    'passwd=inlinePasswd _authToken=npmInlineAuth _auth=basicInlineAuth',
    'tokens: npm_1234567890abcdef ghp_abcdef1234567890 ghs_fedcba0987654321 github_pat_11ABCDEF0123456789_xyz',
    'prose: basic check should stay readable',
  ].join('\n');

  const redacted = redactDiagnosticText(sample, { knownSecrets });
  assert.equal(sanitizeLauncherOutput(sample, { knownSecrets }), redacted);

  const forbiddenSubstrings = [
    instTok,
    sessTok,
    sbxTok,
    'alice:SuperSecretPass!',
    'SuperSecretPass!',
    'qtok111',
    'amzsig222',
    'amzcred333',
    'amzsec444',
    'gsig555',
    'gcred666',
    's777',
    's888',
    'at999',
    'ak000',
    'kv1',
    'sv2',
    'pv3',
    'av4',
    'cv5',
    'eyJhbGciOiJIUzI1NiJ9',
    'payload123',
    'dXNlcjpwYXNzd29yZA==',
    'customSecretVal',
    'hdrInstTok98765',
    'hdrSessTok54321',
    'hdrSbxTok13579',
    'Abc!999',
    's3cr3t_sql_pw',
    'prov_sql_pw',
    '*HASHEDSECRETVALUE',
    'cliFlagPassword',
    'cliSpacePassword',
    ownerHex,
    'envProvPassword!42',
    'envMysqlPwd!99',
    'inlinePasswd',
    'npmInlineAuth',
    'basicInlineAuth',
    'npm_1234567890abcdef',
    'ghp_abcdef1234567890',
    'ghs_fedcba0987654321',
    'github_pat_11ABCDEF0123456789_xyz',
  ];

  for (const secret of forbiddenSubstrings) {
    assert.equal(redacted.includes(secret), false, `Expected secret to be redacted: ${secret}`);
  }

  assert.match(redacted, /runtime=\[REDACTED_RUNTIME_TOKEN\]/);
  assert.match(redacted, /keep=short7/);
  assert.match(redacted, /https:\/\/\[REDACTED\]@downloads\.example\.com\/mysql\.zip/);
  assert.match(redacted, /\?token=\[REDACTED_URL_PARAM\]&X-Amz-Signature=\[REDACTED_URL_PARAM\]/);
  assert.match(redacted, /&keep=visible/);
  assert.match(redacted, /Authorization: Bearer \[REDACTED\]/);
  assert.match(redacted, /Authorization: Basic \[REDACTED\]/);
  assert.match(redacted, /X-DBStudio-Instance-Token: \[REDACTED\]/);
  assert.match(redacted, /root@localhost: \[REDACTED_TEMP_PASSWORD\]/);
  assert.match(redacted, /IDENTIFIED BY '\[REDACTED_SQL_SECRET\]'/);
  assert.match(redacted, /IDENTIFIED WITH caching_sha2_password BY '\[REDACTED_SQL_SECRET\]'/);
  assert.match(redacted, /--password=\[REDACTED\]/);
  assert.match(redacted, /--owner=\[REDACTED_OWNER\]/);
  assert.match(redacted, /prose: basic check should stay readable/);

  // Redacting forged prefix "[REDACTED]leak" still removes trailing secret with zero stray bracket
  const forged = redactDiagnosticText('token=[REDACTED]actualLeak&sig=[REDACTED_URL_PARAM]moreLeak', {});
  assert.doesNotMatch(forged, /actualLeak|moreLeak/);
  assert.doesNotMatch(forged, /\]\]/);

  // Redacting JSON payload preserves JSON parseability
  const rawJson = JSON.stringify({
    password: 'jsonPwValue',
    rootPassword: 'jsonRootPw',
    provisionerPassword: 'jsonProvPw',
    shutdownSecret: 'jsonShutSec',
    instanceToken: instTok,
    sessionToken: 'jsonSessTok',
    sandboxToken: 'jsonSbxTok',
    launchOwner: ownerHex,
    authorization: null,
    'X-DBStudio-Instance-Token': 'jsonHdrTok',
    msg: 'A temporary password is generated for root@localhost: Zyx!777',
    url: 'https://example.com/a?token=urlTok&sig=urlSig',
    sql: 'ALTER USER "root" IDENTIFIED BY "dqSecret"',
  });
  const redactedJson = redactDiagnosticText(rawJson, { knownSecrets });
  const parsed = JSON.parse(redactedJson);
  assert.equal(parsed.password, '[REDACTED]');
  assert.equal(parsed.rootPassword, '[REDACTED]');
  assert.equal(parsed.provisionerPassword, '[REDACTED]');
  assert.equal(parsed.shutdownSecret, '[REDACTED]');
  assert.equal(parsed.instanceToken, '[REDACTED_RUNTIME_TOKEN]');
  assert.equal(parsed.sessionToken, '[REDACTED]');
  assert.equal(parsed.sandboxToken, '[REDACTED]');
  assert.equal(parsed.launchOwner, '[REDACTED]');
  assert.equal(parsed.authorization, null);
  assert.equal(parsed['X-DBStudio-Instance-Token'], '[REDACTED]');
  assert.doesNotMatch(redactedJson, /jsonPwValue|jsonRootPw|jsonProvPw|jsonShutSec|Zyx!777|urlTok|urlSig|dqSecret/);
});

// ---------------------------------------------------------------------------
// T3: Allowlist & hard denylist block all secret/user files with 0 canary leaks
// ---------------------------------------------------------------------------
test('T3: allowlist and hard denylist prevent any forbidden file or launchOwner canary from entering diagnosticsDir', async () => {
  assert.ok(DIAGNOSTIC_ALLOWED_MYSQL_FILES.includes('mysqld.err.log'));
  assert.ok(DIAGNOSTIC_ALLOWED_MYSQL_FILES.includes('logs/mysql-startup-diagnostics.json'));
  assert.ok(DIAGNOSTIC_FORBIDDEN_FILE_PATTERNS.includes('root.secret'));
  assert.ok(DIAGNOSTIC_FORBIDDEN_FILE_PATTERNS.includes('provisioner.env'));
  assert.ok(DIAGNOSTIC_FORBIDDEN_FILE_PATTERNS.includes('mysql-initialize.log'));

  const outer = nativeRealpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-diag-t3-')));
  try {
    const tmpRoot = path.join(outer, 'tmp-root');
    const diagDir = path.join(outer, 'diag-out');
    const homeDir = path.join(tmpRoot, 'home');
    const mysqlDir = path.join(homeDir, 'mysql-p44200');
    const logsDir = path.join(mysqlDir, 'logs');
    await fs.mkdir(logsDir, { recursive: true });
    await fs.mkdir(path.join(mysqlDir, 'data'), { recursive: true });
    await fs.mkdir(path.join(homeDir, 'progress'), { recursive: true });
    await fs.mkdir(path.join(homeDir, 'personal-docs'), { recursive: true });
    await fs.mkdir(path.join(homeDir, 'runtime'), { recursive: true });
    await fs.mkdir(path.join(homeDir, 'tmp-setup'), { recursive: true });

    const canaries = [
      { rel: path.join(mysqlDir, 'root.secret'), canary: 'CANARY_ROOT_SECRET_001' },
      { rel: path.join(mysqlDir, 'shutdown.secret'), canary: 'CANARY_SHUTDOWN_SECRET_002' },
      { rel: path.join(mysqlDir, 'provisioner.env'), canary: 'CANARY_PROVISIONER_ENV_003' },
      { rel: path.join(mysqlDir, 'extra.env.local'), canary: 'CANARY_EXTRA_ENV_004' },
      { rel: path.join(mysqlDir, 'bootstrap.sql'), canary: 'CANARY_BOOTSTRAP_SQL_005' },
      { rel: path.join(mysqlDir, 'dump.sql'), canary: 'CANARY_DUMP_SQL_006' },
      { rel: path.join(mysqlDir, 'mysql-initialize.log'), canary: 'CANARY_INIT_LOG_007' },
      { rel: path.join(mysqlDir, 'sandbox-slots.json'), canary: 'CANARY_SLOTS_JSON_008' },
      { rel: path.join(homeDir, 'progress', 'user-progress.json'), canary: 'CANARY_USER_PROGRESS_009' },
      { rel: path.join(homeDir, 'personal-docs', 'private.pdf'), canary: 'CANARY_PERSONAL_PDF_010' },
      { rel: path.join(mysqlDir, 'data', 'server-key.pem'), canary: 'CANARY_SERVER_KEY_PEM_011' },
      { rel: path.join(homeDir, 'runtime', 'internal.txt'), canary: 'CANARY_RUNTIME_DIR_012' },
      { rel: path.join(homeDir, 'tmp-setup', 'session.json'), canary: 'CANARY_TMP_SETUP_013' },
      { rel: path.join(mysqlDir, 'unlisted-extra.log'), canary: 'CANARY_UNLISTED_LOG_014' },
      { rel: path.join(logsDir, 'custom.env'), canary: 'CANARY_LOGS_ENV_015' },
    ];
    for (const item of canaries) {
      await fs.writeFile(item.rel, `sensitive=${item.canary}\n`, 'utf8');
    }

    const launchOwnerCanary = 'CANARY_LAUNCH_OWNER_99887766554433221100aabbccdd';
    await fs.writeFile(
      path.join(mysqlDir, 'mysqld-runtime.json'),
      JSON.stringify({
        pid: 12345,
        startTime: '2026-12-07T02:00:00Z',
        command: '/opt/mysql/bin/mysqld',
        socket: '/tmp/dbs-abc/m.sock',
        launchOwner: launchOwnerCanary,
      }),
      'utf8',
    );
    await fs.writeFile(path.join(mysqlDir, 'mysqld.err.log'), 'safe mysqld startup error message\n', 'utf8');

    // Direct readBoundedRedactedFile calls on forbidden files MUST reject without reading
    for (const forbidden of [
      path.join(mysqlDir, 'root.secret'),
      path.join(mysqlDir, 'provisioner.env'),
      path.join(mysqlDir, 'extra.env.local'),
      path.join(mysqlDir, 'bootstrap.sql'),
      path.join(mysqlDir, 'mysql-initialize.log'),
      path.join(mysqlDir, 'sandbox-slots.json'),
      path.join(homeDir, 'progress', 'user-progress.json'),
      path.join(homeDir, 'personal-docs', 'private.pdf'),
      path.join(mysqlDir, 'data', 'server-key.pem'),
    ]) {
      const r = readBoundedRedactedFile(forbidden, { rootDir: tmpRoot });
      assert.equal(r.ok, false, `Expected forbidden rejection for ${forbidden}`);
      assert.equal(r.reason, 'forbidden_file');
    }
    assert.equal(isDiagnosticPathForbidden('progress/user-progress.json'), true);
    assert.equal(isDiagnosticPathForbidden('DATA\\server-key.pem'), true);
    assert.equal(isDiagnosticPathForbidden('logs/mysql-startup.log'), false);

    const { summary, savedFiles } = await collectIsolatedRuntimeDiagnostics({
      tmpRoot,
      userDataHomes: [{ label: 'primary', path: homeDir, dbPort: 44200 }],
      failurePhase: 'primary_startup',
      lifecycleStage: 'primary',
      iteration: 1,
      diagnosticsDir: diagDir,
    });

    assert.equal(savedFiles.length, 1);
    assert.equal(savedFiles[0].relativePath, 'mysqld.err.log');
    assert.deepEqual(summary.instances[0].mysqldRuntimeMetadata, {
      pid: 12345,
      startTime: '2026-12-07T02:00:00Z',
      commandBasename: 'mysqld',
      hasSocket: true,
    });
    assert.equal('launchOwner' in summary.instances[0].mysqldRuntimeMetadata, false);

    // Verify ZERO canary strings anywhere inside diagnosticsDir
    const allTexts = await readAllDiagnosticTexts(diagDir);
    assert.ok(allTexts.length >= 2);
    const allCanaryStrings = [...canaries.map((c) => c.canary), launchOwnerCanary, '/tmp/dbs-abc/m.sock'];
    for (const { file, content } of allTexts) {
      for (const canary of allCanaryStrings) {
        assert.equal(content.includes(canary), false, `Canary ${canary} leaked into ${file}`);
      }
    }

    // Forbidden entries are recorded as skipped/denied metadata (names only, no content)
    const deniedNames = summary.skippedOrDeniedEntries.map((e) => e.entry);
    assert.ok(deniedNames.includes('root.secret'));
    assert.ok(deniedNames.includes('provisioner.env'));
    assert.ok(deniedNames.includes('progress'));
    assert.ok(deniedNames.includes('personal-docs'));
    assert.ok(deniedNames.includes('data'));
  } finally {
    await fs.rm(outer, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// T4: Symlink / junction escape protection (file, logs dir, mysql-p<port> dir, outside root)
// ---------------------------------------------------------------------------
test('T4: rejects symlinks escaping tmpRoot (file, logs dir, mysql-p55555 dir) and records rejectedPaths with 0 outside reads', async (t) => {
  const outer = nativeRealpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-diag-t4-')));
  try {
    const outsideDir = path.join(outer, 'outside');
    const outsideLogs = path.join(outsideDir, 'logs');
    const outsideMysql = path.join(outsideDir, 'mysql-outside');
    await fs.mkdir(outsideLogs, { recursive: true });
    await fs.mkdir(path.join(outsideMysql, 'logs'), { recursive: true });

    const outsideFileCanary = 'OUTSIDE_FILE_CANARY_ALPHA_777';
    const outsideLogsCanary = 'OUTSIDE_LOGS_DIR_CANARY_BETA_888';
    const outsideMysqlCanary = 'OUTSIDE_MYSQL_DIR_CANARY_GAMMA_999';
    const outsideFile = path.join(outsideDir, 'secret-outside.log');
    await fs.writeFile(outsideFile, `${outsideFileCanary}\n`, 'utf8');
    await fs.writeFile(path.join(outsideLogs, 'mysql-startup.log'), `${outsideLogsCanary}\n`, 'utf8');
    await fs.writeFile(path.join(outsideMysql, 'mysqld.err.log'), `${outsideMysqlCanary}\n`, 'utf8');
    await fs.writeFile(path.join(outsideMysql, 'logs', 'mysql-startup.log'), `${outsideMysqlCanary}\n`, 'utf8');

    const tmpRoot = path.join(outer, 'tmp-root');
    const diagDir = path.join(outer, 'diag-out');
    const homeDir = path.join(tmpRoot, 'home');
    const mysqlDir = path.join(homeDir, 'mysql-p44300');
    await fs.mkdir(mysqlDir, { recursive: true });
    await fs.writeFile(path.join(mysqlDir, 'mysqld.stdout.log'), 'legit stdout line\n', 'utf8');

    const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir';
    let fileSymlinkCreated = true;
    try {
      await fs.symlink(outsideFile, path.join(mysqlDir, 'mysqld.err.log'), 'file');
    } catch (err) {
      if (process.platform === 'win32' && (err?.code === 'EPERM' || err?.code === 'EACCES')) {
        fileSymlinkCreated = false;
      } else {
        throw err;
      }
    }
    try {
      await fs.symlink(outsideLogs, path.join(mysqlDir, 'logs'), dirLinkType);
      await fs.symlink(outsideMysql, path.join(homeDir, 'mysql-p55555'), dirLinkType);
    } catch (err) {
      if (process.platform === 'win32' && (err?.code === 'EPERM' || err?.code === 'EACCES')) {
        t.skip('Host lacks symlink/junction privilege');
        return;
      }
      throw err;
    }

    // Outside-root direct read rejection
    const outsideDirect = readBoundedRedactedFile(outsideFile, { rootDir: tmpRoot });
    assert.equal(outsideDirect.ok, false);
    assert.equal(outsideDirect.reason, 'outside_root');

    // Non-regular file (directory passed as file) rejection
    const dirAsFile = readBoundedRedactedFile(mysqlDir, { rootDir: tmpRoot });
    assert.equal(dirAsFile.ok, false);
    assert.equal(dirAsFile.reason, 'non_regular_file');

    // Windows path containment semantics check
    assert.equal(isPathInsideRoot('c:\\tmp\\root\\sub\\a.log', 'C:\\Tmp\\Root', 'win32'), true);
    assert.equal(isPathInsideRoot('C:\\Tmp\\RootEvil\\a.log', 'C:\\Tmp\\Root', 'win32'), false);
    assert.equal(isPathInsideRoot('C:\\Tmp\\Root\\..\\Other\\a.log', 'C:\\Tmp\\Root', 'win32'), false);

    if (fileSymlinkCreated) {
      const symFileRead = readBoundedRedactedFile(path.join(mysqlDir, 'mysqld.err.log'), { rootDir: tmpRoot });
      assert.equal(symFileRead.ok, false);
      assert.ok(['symlink_rejected', 'realpath_escape', 'junction_or_mount_rejected'].includes(symFileRead.reason));
    }
    const symDirRead = readBoundedRedactedFile(path.join(mysqlDir, 'logs', 'mysql-startup.log'), { rootDir: tmpRoot });
    assert.equal(symDirRead.ok, false);
    assert.ok(['symlink_rejected', 'realpath_escape', 'junction_or_mount_rejected'].includes(symDirRead.reason));

    const { savedFiles, rejectedPaths } = await collectIsolatedRuntimeDiagnostics({
      tmpRoot,
      userDataHomes: [{ label: 'primary', path: homeDir, dbPort: 44300 }],
      failurePhase: 'primary_startup',
      lifecycleStage: 'primary',
      iteration: 1,
      diagnosticsDir: diagDir,
    });

    // Only the legitimate regular file is saved
    assert.deepEqual(savedFiles.map((f) => f.relativePath), ['mysqld.stdout.log']);

    const rejectedStr = rejectedPaths.map((r) => r.path).join('\n');
    assert.match(rejectedStr, /mysql-p55555/);
    assert.match(rejectedStr, /logs/);
    if (fileSymlinkCreated) {
      assert.match(rejectedStr, /mysqld\.err\.log/);
    }

    const allTexts = await readAllDiagnosticTexts(diagDir);
    for (const { file, content } of allTexts) {
      assert.equal(content.includes(outsideFileCanary), false, `Leaked outside file canary into ${file}`);
      assert.equal(content.includes(outsideLogsCanary), false, `Leaked outside logs canary into ${file}`);
      assert.equal(content.includes(outsideMysqlCanary), false, `Leaked outside mysql canary into ${file}`);
    }
  } finally {
    await fs.rm(outer, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// T5: Bounded log size (single file 16 KiB head + marker + 48 KiB tail & total bundle cap)
// ---------------------------------------------------------------------------
test('T5: bounds single file (>100 KiB) to 16 KiB head + TRUNCATED marker + 48 KiB tail and caps total bundle bytes', async () => {
  const outer = nativeRealpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-diag-t5-')));
  try {
    const tmpRoot = path.join(outer, 'tmp-root');
    const diagDir = path.join(outer, 'diag-out');
    const homeDir = path.join(tmpRoot, 'home');
    const mysqlDir = path.join(homeDir, 'mysql-p44400');
    const logsDir = path.join(mysqlDir, 'logs');
    await fs.mkdir(logsDir, { recursive: true });

    const headSentinel = 'HEAD_SENTINEL_START_0001';
    const middleSentinel = 'MIDDLE_SENTINEL_MUST_BE_SKIPPED';
    const tailSentinel = 'TAIL_SENTINEL_END_9999';
    const totalSize = 120 * 1024; // 120 KiB
    const fillerBeforeMid = 'A'.repeat(40 * 1024);
    const fillerAfterMid = 'B'.repeat(totalSize - headSentinel.length - fillerBeforeMid.length - middleSentinel.length - tailSentinel.length);
    const hugeContent = `${headSentinel}${fillerBeforeMid}${middleSentinel}${fillerAfterMid}${tailSentinel}`;
    assert.equal(Buffer.byteLength(hugeContent, 'utf8'), totalSize);

    const errLogPath = path.join(mysqlDir, 'mysqld.err.log');
    await fs.writeFile(errLogPath, hugeContent, 'utf8');

    const single = readBoundedRedactedFile(errLogPath, { rootDir: tmpRoot });
    assert.equal(single.ok, true);
    assert.equal(single.truncated, true);
    assert.equal(single.originalBytes, totalSize);
    assert.ok(single.content.startsWith(headSentinel));
    assert.ok(single.content.endsWith(tailSentinel));
    assert.equal(single.content.includes(middleSentinel), false);
    const expectedSkipped = totalSize - DIAGNOSTIC_MAX_FILE_BYTES;
    const expectedMarker = `\n...[TRUNCATED ${expectedSkipped} BYTES]...\n`;
    assert.ok(single.content.includes(expectedMarker));
    assert.equal(
      single.writtenBytes,
      DIAGNOSTIC_MAX_FILE_BYTES + Buffer.byteLength(expectedMarker, 'utf8'),
    );

    // Populate all 6 allowlisted files with 110 KiB each (660 KiB raw > 256 KiB total cap)
    const bigPayload = 'X'.repeat(110 * 1024);
    for (const rel of DIAGNOSTIC_ALLOWED_MYSQL_FILES) {
      if (rel === 'mysqld.err.log') continue;
      await fs.writeFile(path.join(mysqlDir, ...rel.split('/')), bigPayload, 'utf8');
    }

    const { summary, savedFiles } = await collectIsolatedRuntimeDiagnostics({
      tmpRoot,
      userDataHomes: [{ label: 'primary', path: homeDir, dbPort: 44400 }],
      failurePhase: 'primary_startup',
      lifecycleStage: 'primary',
      iteration: 1,
      diagnosticsDir: diagDir,
    });

    assert.ok(savedFiles.length >= 4);
    assert.ok(
      summary.retentionLimits.totalSavedBytes <= DIAGNOSTIC_MAX_TOTAL_BYTES,
      `totalSavedBytes ${summary.retentionLimits.totalSavedBytes} exceeded ${DIAGNOSTIC_MAX_TOTAL_BYTES}`,
    );
    assert.equal(summary.retentionLimits.budgetTruncated, true);

    // Verify actual bytes on disk under diagnosticsDir/files/ match and obey DIAGNOSTIC_MAX_TOTAL_BYTES
    const diskFiles = await listAllFilesRecursive(path.join(diagDir, 'files'));
    let actualTotal = 0;
    for (const f of diskFiles) {
      const st = await fs.stat(f);
      assert.ok(
        st.size <= DIAGNOSTIC_MAX_FILE_BYTES + 64,
        `File ${f} size ${st.size} exceeded single-file cap + marker`,
      );
      actualTotal += st.size;
    }
    assert.equal(actualTotal, summary.retentionLimits.totalSavedBytes);
    assert.ok(actualTotal <= DIAGNOSTIC_MAX_TOTAL_BYTES);
  } finally {
    await fs.rm(outer, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// T6: startAndWaitForReady integration — pre-cleanup snapshot runs BEFORE stopLauncherProcess,
//     ports close cleanly, fails fast, attaches failedPhase/lifecycleStage/iteration/launcherStreams
// ---------------------------------------------------------------------------
test('T6: startAndWaitForReady runs onBeforeCleanupSnapshot BEFORE stopping child on premature exit and timeout', async () => {
  const tmpDir = nativeRealpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-diag-t6-')));
  try {
    // 6a. Premature exit fails fast with metadata + redacted streams + snapshot callback invoked
    const portsA = { webPort: await getFreePort(), runnerPort: await getFreePort(), dbPort: await getFreePort() };
    const homeA = path.join(tmpDir, 'home-a');
    await fs.mkdir(path.join(homeA, `mysql-p${portsA.dbPort}`), { recursive: true });
    await fs.writeFile(path.join(homeA, `mysql-p${portsA.dbPort}`, 'mysqld.pid'), `${process.pid}\n`, 'utf8');

    const secretTok = 'RUNTIME_INST_SECRET_9876543210';
    let prematureSnapCalled = false;
    const t0 = Date.now();
    await assert.rejects(
      () =>
        startAndWaitForReady(tmpDir, {}, {
          ...portsA,
          preview: true,
          timeoutMs: 30_000,
          phaseLabel: 'iter_2_preview_startup',
          lifecycleStage: 'preview',
          iteration: 2,
          knownSecrets: [secretTok],
          onBeforeCleanupSnapshot: async ({ proc, dbPort, webPort, runnerPort }) => {
            prematureSnapCalled = true;
            return capturePreCleanupSnapshot({
              userDataHome: homeA,
              tmpRoot: tmpDir,
              dbPort,
              webPort,
              runnerPort,
              launcherPid: proc.child?.pid ?? null,
            });
          },
          spawnImpl: makeFakeLauncherSpawn(process.execPath, [
            '-e',
            `console.log("BOOT_OUT token=${secretTok}"); console.error("BOOT_ERR IDENTIFIED BY 'pw123'"); process.exit(2);`,
          ]),
        }),
      (err) => {
        assert.ok(err instanceof TerminalLauncherError);
        assert.equal(err.exitCode, 2);
        assert.equal(err.failedPhase, 'iter_2_preview_startup');
        assert.equal(err.lifecycleStage, 'preview');
        assert.equal(err.iteration, 2);
        assert.equal(err.dbPort, portsA.dbPort);
        assert.ok(err.launcherMeta && typeof err.launcherMeta.pid === 'number');
        assert.ok(err.launcherStreams);
        assert.match(err.launcherStreams.stdout, /BOOT_OUT/);
        assert.match(err.launcherStreams.stderr, /BOOT_ERR/);
        assert.doesNotMatch(err.launcherStreams.stdout, new RegExp(secretTok));
        assert.doesNotMatch(err.launcherStreams.stderr, /pw123/);
        assert.equal(err.preCleanupSnapshot?.mysqldPid?.parsedPid, process.pid);
        return true;
      },
    );
    assert.equal(prematureSnapCalled, true);
    assert.ok(Date.now() - t0 < 5000, 'Premature exit must remain fail-fast');

    // 6b. Timeout: child is STILL ALIVE and port is STILL IN USE inside onBeforeCleanupSnapshot,
    //     then killed and port released immediately when startAndWaitForReady rejects.
    const webPort = await getFreePort();
    const runnerPort = await getFreePort();
    const dbPort = await getFreePort();
    const script = `
      const http = require('node:http');
      const s = http.createServer((req, res) => { res.statusCode = 503; res.end('starting'); });
      s.listen(${webPort}, '127.0.0.1', () => {
        process.stdout.write('LISTENING_NOW\\n');
        process.stderr.write('STDERR_NOTE password=topsecret\\n');
      });
      setInterval(() => {}, 1000);
    `;

    let childAliveAtSnapshot = null;
    let portInUseAtSnapshot = null;
    await assert.rejects(
      () =>
        startAndWaitForReady(tmpDir, {}, {
          webPort,
          runnerPort,
          dbPort,
          timeoutMs: 800,
          intervalMs: 100,
          phaseLabel: 'restart_startup',
          lifecycleStage: 'restart',
          iteration: 1,
          onBeforeCleanupSnapshot: async ({ proc }) => {
            childAliveAtSnapshot = proc.child.exitCode === null && proc.child.signalCode === null;
            const snap = await capturePreCleanupSnapshot({
              userDataHome: homeA,
              tmpRoot: tmpDir,
              dbPort,
              webPort,
              runnerPort,
              launcherPid: proc.child?.pid ?? null,
            });
            portInUseAtSnapshot = snap.ports.web?.inUse ?? null;
            return snap;
          },
          spawnImpl: makeFakeLauncherSpawn(process.execPath, ['-e', script]),
        }),
      (err) => {
        assert.match(err.message, /Timed out waiting for launcher ready/);
        assert.equal(err.failedPhase, 'restart_startup');
        assert.equal(err.lifecycleStage, 'restart');
        assert.equal(err.iteration, 1);
        assert.match(err.launcherStreams.stdout, /LISTENING_NOW/);
        assert.doesNotMatch(err.launcherStreams.stderr, /topsecret/);
        assert.equal(err.preCleanupSnapshot?.ports?.web?.inUse, true);
        return true;
      },
    );

    assert.equal(childAliveAtSnapshot, true, 'onBeforeCleanupSnapshot MUST execute while child is still alive (before stopLauncherProcess)');
    assert.equal(portInUseAtSnapshot, true, 'webPort MUST still be bound during pre-cleanup snapshot');

    // After reject, webPort MUST be closed and immediately re-bindable
    const probe = net.createServer();
    await new Promise((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(webPort, '127.0.0.1', resolve);
    });
    await new Promise((resolve) => probe.close(resolve));

    // 6c. spawnLauncherProcess exposes getStreams() and getDiagnosticsMeta()
    const missingProc = spawnLauncherProcess(path.join(tmpDir, 'nonexistent-release-dir'), {});
    try {
      await missingProc.done;
      const streams = missingProc.getStreams();
      const meta = missingProc.getDiagnosticsMeta();
      assert.equal(typeof streams.stdout, 'string');
      assert.equal(typeof streams.stderr, 'string');
      assert.equal(typeof meta.startedAt, 'string');
      assert.equal(typeof meta.elapsedMs, 'number');
      assert.ok(meta.terminalState !== null);
    } finally {
      await stopLauncherProcess(missingProc);
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// T7: parseArgs & --startup-iterations validation (1..3 valid; 0, 4, -1, 1.5, abc rejected)
// ---------------------------------------------------------------------------
test('T7: parseArgs validates --startup-iterations (1..3) and resolves --diagnostics-dir defaults', () => {
  for (const valid of ['1', '2', '3']) {
    const parsed = parseArgs(
      ['--release-dir', '/tmp/rc', '--startup-iterations', valid],
      {},
    );
    assert.equal(parsed.startupIterations, Number(valid));
    assert.equal(parsed.releaseDir, path.resolve('/tmp/rc'));
    assert.equal(parsed.diagnosticsDir, '');

    const inline = parseArgs(
      [`--release-dir=/tmp/rc`, `--startup-iterations=${valid}`],
      {},
    );
    assert.equal(inline.startupIterations, Number(valid));
  }

  // Default derives diagnosticsDir from reportJson dirname when omitted
  const fromReport = parseArgs(
    ['--release-dir', '/tmp/rc', '--report-json', '/tmp/ci-logs/report.json'],
    {},
  );
  assert.equal(fromReport.startupIterations, 1);
  assert.equal(fromReport.diagnosticsDir, path.join(path.resolve('/tmp/ci-logs'), 'runtime-diagnostics'));

  // Env overrides reportJson default, and explicit CLI flag overrides env
  const fromEnv = parseArgs(
    ['--release-dir', '/tmp/rc', '--report-json', '/tmp/ci-logs/report.json'],
    { DBSTUDIO_DIAGNOSTICS_DIR: '/tmp/env-diag', DBSTUDIO_STARTUP_ITERATIONS: '3' },
  );
  assert.equal(fromEnv.diagnosticsDir, path.resolve('/tmp/env-diag'));
  assert.equal(fromEnv.startupIterations, 3);

  const fromCli = parseArgs(
    ['--release-dir', '/tmp/rc', '--report-json', '/tmp/ci-logs/report.json', '--diagnostics-dir', '/tmp/cli-diag', '--startup-iterations', '2'],
    { DBSTUDIO_DIAGNOSTICS_DIR: '/tmp/env-diag', DBSTUDIO_STARTUP_ITERATIONS: '3' },
  );
  assert.equal(fromCli.diagnosticsDir, path.resolve('/tmp/cli-diag'));
  assert.equal(fromCli.startupIterations, 2);

  // Invalid --startup-iterations values MUST throw
  for (const invalid of ['0', '4', '-1', 'abc', '1.5', '1e0', '', '   ', 'NaN', '99']) {
    assert.throws(
      () => parseArgs(['--release-dir', '/tmp/rc', '--startup-iterations', invalid], {}),
      /startup-iterations/i,
      `Expected rejection for --startup-iterations "${invalid}"`,
    );
    if (invalid.trim() !== '') {
      assert.throws(
        () => parseArgs(['--release-dir', '/tmp/rc'], { DBSTUDIO_STARTUP_ITERATIONS: invalid }),
        /startup-iterations/i,
        `Expected rejection for DBSTUDIO_STARTUP_ITERATIONS="${invalid}"`,
      );
    }
  }

  // Missing flag value MUST throw
  assert.throws(() => parseArgs(['--release-dir', '/tmp/rc', '--startup-iterations'], {}), /Thiếu giá trị/i);
  assert.throws(() => parseArgs(['--release-dir', '/tmp/rc', '--diagnostics-dir'], {}), /Thiếu giá trị/i);
  assert.throws(() => parseArgs(['--release-dir', '/tmp/rc', '--diagnostics-dir', '   '], {}), /diagnostics-dir/i);
  assert.throws(() => parseArgs([], {}), /--release-dir/i);
});

// ---------------------------------------------------------------------------
// T8: End-to-end CLI failure captures diagnostics, writes ok:false reportJson,
//     prints redacted [DB Studio][DIAGNOSTIC_SUMMARY], and cleans up tmpRoot
// ---------------------------------------------------------------------------
test('T8: CLI end-to-end failure retains redacted diagnostics outside deleted tmpRoot and writes failure report', async () => {
  const outer = nativeRealpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-diag-t8-')));
  const isolatedTmp = path.join(outer, 'sys-tmp');
  await fs.mkdir(isolatedTmp, { recursive: true });
  try {
    const releaseDir = path.join(outer, 'fake-release');
    const outDir = path.join(outer, 'ci-logs');
    const reportPath = path.join(outDir, 'runtime-verification.json');
    const diagDir = path.join(outDir, 'runtime-diagnostics');
    await fs.mkdir(path.join(releaseDir, 'scripts'), { recursive: true });
    await fs.writeFile(
      path.join(releaseDir, 'build-meta.json'),
      JSON.stringify({ app: 'db-studio', version: '1.0.0', buildSha: 'deadbeef1234', target: 'test-target' }),
      'utf8',
    );

    const canarySecret = 'CLI_ROOT_SECRET_CANARY_424242';
    const cliTokenLeak = 'ghp_cliLeakToken1234567890';

    if (process.platform === 'win32') {
      await fs.writeFile(path.join(releaseDir, 'START-DB-STUDIO.cmd'), '@echo off\r\nexit /b 1\r\n', 'utf8');
      await fs.writeFile(
        path.join(releaseDir, 'scripts', 'windows-platform.ps1'),
        [
          '$homeDir = Join-Path $env:LOCALAPPDATA "DB Studio"',
          '$mysqlDir = Join-Path $homeDir ("mysql-p" + $env:DB_PORT)',
          '$logsDir = Join-Path $mysqlDir "logs"',
          'New-Item -ItemType Directory -Force -Path $logsDir | Out-Null',
          'Set-Content -Path (Join-Path $mysqlDir "mysqld.err.log") -Value ("err line token=" + "' + cliTokenLeak + '")',
          'Set-Content -Path (Join-Path $mysqlDir "root.secret") -Value "' + canarySecret + '"',
          'Set-Content -Path (Join-Path $logsDir "mysql-startup-diagnostics.json") -Value \'{"startupPhase":"wait_for_connection","connectionReadiness":{"attempts":5,"lastErrorCode":"ETIMEDOUT"}}\'',
          'Write-Error "Launcher boom DB_PROVISIONER_PASSWORD=cliProvSecret"',
          'exit 1',
        ].join('\r\n'),
        'utf8',
      );
    } else {
      const launcherName = process.platform === 'darwin' ? 'START-DB-STUDIO.command' : 'START-DB-STUDIO.sh';
      const dataHomeExpr =
        process.platform === 'darwin'
          ? '"$HOME/Library/Application Support/DB Studio"'
          : '"$XDG_DATA_HOME/db-studio"';
      const scriptPath = path.join(releaseDir, launcherName);
      await fs.writeFile(
        scriptPath,
        [
          '#!/usr/bin/env sh',
          'set -eu',
          `DATA_HOME=${dataHomeExpr}`,
          'MYSQL_DIR="$DATA_HOME/mysql-p${DB_PORT}"',
          'mkdir -p "$MYSQL_DIR/logs"',
          `printf 'err line token=%s\\n' '${cliTokenLeak}' > "$MYSQL_DIR/mysqld.err.log"`,
          `printf '%s\\n' '${canarySecret}' > "$MYSQL_DIR/root.secret"`,
          'printf \'{"startupPhase":"wait_for_connection","connectionReadiness":{"attempts":5,"lastErrorCode":"ETIMEDOUT"}}\\n\' > "$MYSQL_DIR/logs/mysql-startup-diagnostics.json"',
          'printf \'Launcher boom DB_PROVISIONER_PASSWORD=cliProvSecret\\n\' >&2',
          'exit 1',
        ].join('\n') + '\n',
        { mode: 0o755 },
      );
      await fs.chmod(scriptPath, 0o755);
    }

    const scriptEntry = fileURLToPath(new URL('../scripts/verify-unpacked-runtime.mjs', import.meta.url));
    const child = spawn(
      process.execPath,
      [
        scriptEntry,
        '--release-dir',
        releaseDir,
        '--report-json',
        reportPath,
        '--diagnostics-dir',
        diagDir,
        '--startup-iterations',
        '2',
      ],
      {
        env: normalizeWindowsEnv(process.env, {
          TMPDIR: isolatedTmp,
          TMP: isolatedTmp,
          TEMP: isolatedTmp,
        }),
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    let stderr = '';
    child.stderr.on('data', (c) => { stderr += c.toString(); });
    const exitCode = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code) => resolve(code));
    });

    assert.notEqual(exitCode, 0);
    assert.match(stderr, /\[DB Studio\]\[DIAGNOSTIC_SUMMARY\]/);
    assert.doesNotMatch(stderr, new RegExp(`${cliTokenLeak}|${canarySecret}|cliProvSecret`));

    // Verify tmpRoot inside isolatedTmp was deleted by finally block (ignore transient PS 5.1 AppLocker/WDAC policy probe files)
    const leftoverTmp = (await fs.readdir(isolatedTmp)).filter(
      (name) => !/^__PSScriptPolicyTest_/i.test(name),
    );
    assert.deepEqual(leftoverTmp, []);

    const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
    assert.equal(report.ok, false);
    assert.equal(report.failedPhase, 'primary_startup');
    assert.equal(report.failedIteration, 1);
    assert.equal(report.startupIterations, 2);
    assert.equal(report.diagnosticsSummaryPath, path.join(diagDir, 'failure-summary.json'));

    const summary = JSON.parse(await fs.readFile(path.join(diagDir, 'failure-summary.json'), 'utf8'));
    assert.equal(summary.diagnosticsSource, 'mysql_startup_diagnostics');
    assert.equal(summary.startupPhase, 'wait_for_connection');
    assert.equal(summary.connectionReadiness.lastErrorCode, 'ETIMEDOUT');
    assert.equal(summary.sourceSha, 'deadbeef1234');

    const allTexts = await readAllDiagnosticTexts(diagDir);
    assert.ok(allTexts.some((t) => t.file.endsWith('mysqld.err.log')));
    for (const { file, content } of allTexts) {
      assert.equal(content.includes(canarySecret), false, `Canary leaked into ${file}`);
      assert.equal(content.includes(cliTokenLeak), false, `Token leaked into ${file}`);
      assert.equal(content.includes('cliProvSecret'), false, `Password leaked into ${file}`);
    }
  } finally {
    await fs.rm(outer, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// T9: Real scripts/mysql-sandbox.mjs observational telemetry end-to-end alignment
// ---------------------------------------------------------------------------
test('T9: real mysql-sandbox.mjs emits redacted mysql-startup-diagnostics.json aligned with collectIsolatedRuntimeDiagnostics', async () => {
  const outer = nativeRealpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-diag-t9-')));
  const blocker = net.createServer((sock) => sock.destroy());
  try {
    await new Promise((resolve, reject) => {
      blocker.once('error', reject);
      blocker.listen(0, '127.0.0.1', resolve);
    });
    const busyPort = blocker.address().port;

    const tmpRoot = path.join(outer, 'tmp-root');
    const homeDir = path.join(tmpRoot, 'os-home');
    const mysqlDir = path.join(homeDir, `mysql-p${busyPort}`);
    const logsDir = path.join(mysqlDir, 'logs');
    const diagDir = path.join(outer, 'diag-out');
    await fs.mkdir(logsDir, { recursive: true, mode: 0o700 });

    const sandboxScript = path.resolve(import.meta.dirname, '..', 'scripts', 'mysql-sandbox.mjs');
    const diagJsonPath = path.join(logsDir, 'mysql-startup-diagnostics.json');
    const startupLogPath = path.join(logsDir, 'mysql-startup.log');

    const child = spawn(process.execPath, [sandboxScript, 'start'], {
      cwd: path.resolve(import.meta.dirname, '..'),
      env: {
        ...process.env,
        MYSQL_BASEDIR: outer,
        DB_LOCAL_DIR: mysqlDir,
        DB_PORT: String(busyPort),
        DBSTUDIO_MYSQL_DIAG_JSON: diagJsonPath,
        DB_PROVISIONER_PASSWORD: 't9_super_secret_prov_password_999',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let combined = '';
    child.stdout.on('data', (c) => { combined += c.toString(); });
    child.stderr.on('data', (c) => { combined += c.toString(); });
    const exitCode = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code) => resolve(code));
    });
    assert.equal(exitCode, 1);
    await fs.writeFile(startupLogPath, combined, 'utf8');

    const rawDiag = await fs.readFile(diagJsonPath, 'utf8');
    assert.equal(rawDiag.includes('t9_super_secret_prov_password_999'), false);
    const parsedDiag = JSON.parse(rawDiag);
    assert.equal(parsedDiag.schemaVersion, 1);
    assert.equal(parsedDiag.outcome, 'failed');
    const expectedPhase = process.platform === 'win32' ? 'bootstrap' : 'precheck_ports';
    assert.equal(parsedDiag.startupPhase, expectedPhase);
    if (process.platform === 'win32') {
      assert.ok(Array.isArray(parsedDiag.phaseTimingsMs));
      assert.equal(parsedDiag.originalFailure?.phase, 'bootstrap');
      assert.match(parsedDiag.originalFailure?.message || '', /START-DB-STUDIO\.cmd/);
    } else {
      assert.ok(Array.isArray(parsedDiag.phaseTimingsMs) && parsedDiag.phaseTimingsMs.length >= 2);
      assert.equal(parsedDiag.originalFailure?.phase, 'precheck_ports');
      assert.match(parsedDiag.originalFailure?.message || '', /đang được sử dụng/);
    }
    assert.equal(parsedDiag.mysqlChild?.spawned, false);
    assert.equal(parsedDiag.mysqlChild?.spontaneousExitBeforeCleanup?.exited, false);
    assert.equal(parsedDiag.initializeResult?.attempted, false);

    // Confirm data/ was NOT created on failure
    await assert.rejects(fs.stat(path.join(mysqlDir, 'data')), { code: 'ENOENT' });

    // Confirm collectIsolatedRuntimeDiagnostics ingests the exact schema seamlessly
    const { summaryPath, summary } = await collectIsolatedRuntimeDiagnostics({
      tmpRoot,
      userDataHomes: [{ label: 'primary', path: homeDir, dbPort: busyPort }],
      failurePhase: 'primary_startup',
      lifecycleStage: 'primary',
      iteration: 1,
      diagnosticsDir: diagDir,
      error: new Error(`Port ${busyPort} occupied`),
    });
    await fs.rm(tmpRoot, { recursive: true, force: true });

    const persisted = JSON.parse(await fs.readFile(summaryPath, 'utf8'));
    assert.equal(summary.diagnosticsSource, 'mysql_startup_diagnostics');
    assert.equal(persisted.startupPhase, expectedPhase);
    assert.equal(persisted.originalFailure?.phase, expectedPhase);
    if (process.platform === 'win32') {
      assert.ok(Array.isArray(persisted.phaseTimingsMs?.sandbox));
    } else {
      assert.ok(Array.isArray(persisted.phaseTimingsMs?.sandbox) && persisted.phaseTimingsMs.sandbox.length >= 2);
    }
    assert.equal(persisted.mysqlDiagnostics?.outcome, 'failed');
    assert.equal(persisted.mysqlDiagnostics?.initFileCleanupErrorCode, null);
    assert.equal(JSON.stringify(persisted).includes('t9_super_secret_prov_password_999'), false);
  } finally {
    blocker.close();
    await fs.rm(outer, { recursive: true, force: true });
  }
});
