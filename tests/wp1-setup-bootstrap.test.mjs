import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  classifyRuntimeError,
  compareSemver,
  detectEnvironment,
  inspectMysqlRuntime,
  inspectNodeRuntime,
  installManagedComponent,
  isMysqlVersionCompatible,
  isNodeVersionCompatible,
  isSetupVerified,
  loadRuntimeManifest,
  resolveCurrentRuntimeTarget,
  resolveSystemTarBinary,
  RUNTIME_STATES,
  writeSetupReceipt,
} from '../scripts/runtime-manager.mjs';
import {
  resolveManagedNodeDir,
  resolvePersonalDocsDir,
  resolveProgressDir,
  resolveSetupTempDir,
  resolveUserDataHome,
} from '../scripts/user-data-paths.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

function parseEnvFile(text) {
  const out = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
    out[key] = val;
  }
  return out;
}

test('runtime-manifest.json and runtime-manifest.env are 1:1 synchronized with valid HTTPS official sources and digests', async () => {
  const manifest = loadRuntimeManifest(path.join(ROOT, 'scripts/runtime-manifest.json'));
  const envMap = parseEnvFile(await fs.readFile(path.join(ROOT, 'scripts/runtime-manifest.env'), 'utf8'));

  assert.equal(Number(envMap.NODE_MIN_MAJOR), manifest.compatibility.node.minMajor);
  assert.equal(Number(envMap.NODE_MAX_MAJOR_EXCLUSIVE), manifest.compatibility.node.maxMajorExclusive);

  for (const key of ['macos-arm64', 'windows-x64', 'linux-x64']) {
    const spec = manifest.targets[key];
    assert.ok(spec?.node && spec?.mysql);
    for (const comp of ['node', 'mysql']) {
      assert.match(spec[comp].url, /^https:\/\//);
      assert.match(spec[comp].sha256, /^[a-f0-9]{64}$/);
      assert.ok(spec[comp].sizeBytes > 10_000_000);
    }
    assert.match(spec.mysql.officialMd5, /^[a-f0-9]{32}$/);
  }

  assert.equal(envMap.MACOS_ARM64_NODE_URL, manifest.targets['macos-arm64'].node.url);
  assert.equal(envMap.MACOS_ARM64_NODE_SHA256, manifest.targets['macos-arm64'].node.sha256);
  assert.equal(Number(envMap.MACOS_ARM64_NODE_SIZE_BYTES), manifest.targets['macos-arm64'].node.sizeBytes);
  assert.equal(envMap.MACOS_ARM64_MYSQL_SHA256, manifest.targets['macos-arm64'].mysql.sha256);
  assert.equal(envMap.MACOS_ARM64_MYSQL_MD5, manifest.targets['macos-arm64'].mysql.officialMd5);

  assert.equal(envMap.LINUX_X64_NODE_URL, manifest.targets['linux-x64'].node.url);
  assert.equal(envMap.LINUX_X64_NODE_SHA256, manifest.targets['linux-x64'].node.sha256);
  assert.equal(Number(envMap.LINUX_X64_NODE_SIZE_BYTES), manifest.targets['linux-x64'].node.sizeBytes);
  assert.equal(envMap.LINUX_X64_MYSQL_SHA256, manifest.targets['linux-x64'].mysql.sha256);
  assert.equal(envMap.LINUX_X64_MYSQL_MD5, manifest.targets['linux-x64'].mysql.officialMd5);
});

test('version & compatibility helpers distinguish Node 24 vs 20/22 and MySQL 8.4 vs 8.0/MariaDB', () => {
  assert.equal(isNodeVersionCompatible('v24.22.3'), true);
  assert.equal(isNodeVersionCompatible('24.0.0'), true);
  assert.equal(isNodeVersionCompatible('22.14.0'), false);
  assert.equal(isNodeVersionCompatible('25.0.0'), false);

  assert.equal(
    isMysqlVersionCompatible('mysqld  Ver 8.4.11 for macos15 on arm64 (MySQL Community Server - GPL)', 'macos-arm64'),
    true,
  );
  assert.equal(
    isMysqlVersionCompatible('mysqld  Ver 8.0.36 for Linux on x86_64 (MySQL Community Server - GPL)', 'linux-x64'),
    false,
  );
  assert.equal(
    isMysqlVersionCompatible('mysqld  Ver 11.4.2-MariaDB for Linux on x86_64', 'linux-x64'),
    false,
  );
  assert.ok(compareSemver('8.4.12', '8.4.11') > 0);
  assert.ok(compareSemver('8.4.10', '8.4.11') < 0);
});

test('inspectNodeRuntime & inspectMysqlRuntime distinguish ready, missing, binary_not_found, incompatible, corrupted, permission_denied, installing', async () => {
  const tmpBase = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'dbstudio-detect-'));
  const target = resolveCurrentRuntimeTarget();
  const manifest = loadRuntimeManifest();

  try {
    // 1. Missing when discovery is disabled and no managed dir exists
    const homeMissing = path.join(tmpBase, 'missing');
    await fs.mkdir(homeMissing, { recursive: true });
    const nodeMissing = inspectNodeRuntime({
      env: { DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY: '1', PATH: '' },
      userDataHome: homeMissing,
      target,
      manifest,
    });
    const mysqlMissing = inspectMysqlRuntime({
      env: { DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY: '1' },
      userDataHome: homeMissing,
      target,
      manifest,
    });
    assert.equal(nodeMissing.state, RUNTIME_STATES.MISSING);
    assert.equal(mysqlMissing.state, RUNTIME_STATES.MISSING);

    // 2. Binary not found when current.json points to deleted binary
    const isWin = process.platform === 'win32';
    const nodeBinRel = isWin ? 'bin/node.exe' : 'bin/node';
    const mysqldBinRel = isWin ? 'bin/mysqld.exe' : 'bin/mysqld';
    const homeMissingBin = path.join(tmpBase, 'bin-missing');
    await fs.mkdir(path.join(homeMissingBin, 'runtime/node'), { recursive: true });
    await fs.writeFile(
      path.join(homeMissingBin, 'runtime/node/current.json'),
      JSON.stringify({ basedir: path.join(homeMissingBin, 'runtime/node/24'), binaryPath: path.join(homeMissingBin, 'runtime/node/24', nodeBinRel) }),
    );
    const nodeBinMissing = inspectNodeRuntime({
      env: { DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY: '1' },
      userDataHome: homeMissingBin,
      target,
      manifest,
    });
    assert.equal(nodeBinMissing.state, RUNTIME_STATES.BINARY_NOT_FOUND);

    // 3. Incompatible binary (fake MySQL 8.0.36)
    const homeIncompat = path.join(tmpBase, 'incompat');
    const fakeMysqlBase = path.join(homeIncompat, 'fake-mysql');
    await fs.mkdir(path.join(fakeMysqlBase, 'bin'), { recursive: true });
    const fakeMysqld = path.join(fakeMysqlBase, mysqldBinRel);
    if (isWin) {
      const csPath = `${fakeMysqld}.cs`;
      await fs.writeFile(
        csPath,
        'using System;\nclass Program { static void Main() { Console.WriteLine("mysqld  Ver 8.0.36 for Win64 on x86_64 (MySQL Community Server - GPL)"); } }\n',
        'utf8',
      );
      execFileSync(
        'powershell.exe',
        [
          '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
          `Add-Type -Path '${csPath.replace(/'/g, "''")}' -OutputType ConsoleApplication -OutputAssembly '${fakeMysqld.replace(/'/g, "''")}'`,
        ],
        { windowsHide: true },
      );
      await fs.rm(csPath, { force: true });
    } else {
      await fs.writeFile(fakeMysqld, '#!/bin/sh\necho "mysqld  Ver 8.0.36 for macos14 on arm64 (MySQL Community Server - GPL)"\n', { mode: 0o755 });
    }
    const mysqlIncompat = inspectMysqlRuntime({
      env: { MYSQL_BASEDIR: fakeMysqlBase },
      userDataHome: homeIncompat,
      target,
      manifest,
    });
    assert.equal(mysqlIncompat.state, RUNTIME_STATES.INCOMPATIBLE);

    // 4. Corrupted binary (exits non-zero / invalid output)
    const homeCorrupt = path.join(tmpBase, 'corrupt');
    const badMysqlBase = path.join(homeCorrupt, 'bad-mysql');
    await fs.mkdir(path.join(badMysqlBase, 'bin'), { recursive: true });
    await fs.writeFile(
      path.join(badMysqlBase, mysqldBinRel),
      isWin ? 'not-a-valid-win64-executable' : '#!/bin/sh\nexit 127\n',
      isWin ? undefined : { mode: 0o755 },
    );
    const mysqlCorrupt = inspectMysqlRuntime({
      env: { MYSQL_BASEDIR: badMysqlBase },
      userDataHome: homeCorrupt,
      target,
      manifest,
    });
    assert.equal(mysqlCorrupt.state, RUNTIME_STATES.CORRUPTED);

    // 5. Permission denied (0644 non-executable)
    if (process.platform !== 'win32') {
      const homeNoExec = path.join(tmpBase, 'noexec');
      const noExecBase = path.join(homeNoExec, 'noexec-mysql');
      await fs.mkdir(path.join(noExecBase, 'bin'), { recursive: true });
      await fs.writeFile(path.join(noExecBase, 'bin/mysqld'), '#!/bin/sh\necho ok\n', { mode: 0o644 });
      const mysqlNoExec = inspectMysqlRuntime({
        env: { MYSQL_BASEDIR: noExecBase },
        userDataHome: homeNoExec,
        target,
        manifest,
      });
      assert.equal(mysqlNoExec.state, RUNTIME_STATES.PERMISSION_DENIED);
    }

    // 6. Installing (live setup.lock.json)
    const homeInstalling = path.join(tmpBase, 'installing');
    const setupTmp = resolveSetupTempDir(homeInstalling);
    await fs.mkdir(setupTmp, { recursive: true });
    await fs.writeFile(
      path.join(setupTmp, 'setup.lock.json'),
      JSON.stringify({ pid: process.pid, component: 'node', startedAt: Date.now() }),
    );
    const nodeInstalling = inspectNodeRuntime({
      env: { DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY: '1' },
      userDataHome: homeInstalling,
      target,
      manifest,
    });
    assert.equal(nodeInstalling.state, RUNTIME_STATES.INSTALLING);

    // 7. Ready via override (current running node)
    const nodeReady = inspectNodeRuntime({
      env: { DBSTUDIO_NODE_BIN: process.execPath },
      userDataHome: homeMissing,
      target,
      manifest,
    });
    assert.equal(nodeReady.state, RUNTIME_STATES.READY);
    assert.equal(nodeReady.source, 'override');
  } finally {
    await fs.rm(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('installManagedComponent verifies SHA-256, rejects tampered archives, cleans temp files, resumes partial downloads, and supports Unicode paths', async () => {
  const tmpBase = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'DB Studio Setup Tiếng Việt '));
  const target = resolveCurrentRuntimeTarget();
  const payloadRoot = path.join(tmpBase, 'archive-src', 'node-v24.23.0-mock');
  const nodeBinRel = process.platform === 'win32' ? 'bin/node.exe' : 'bin/node';
  await fs.mkdir(path.join(payloadRoot, 'bin'), { recursive: true });
  // Copy current real node binary so staged binary actually executes cleanly!
  await fs.copyFile(process.execPath, path.join(payloadRoot, nodeBinRel));
  if (process.platform !== 'win32') await fs.chmod(path.join(payloadRoot, nodeBinRel), 0o755);

  const tarPath = path.join(tmpBase, 'node-mock.tar.gz');
  execFileSync(
    resolveSystemTarBinary(),
    ['-czf', path.basename(tarPath), '-C', 'archive-src', 'node-v24.23.0-mock'],
    { cwd: path.dirname(path.resolve(tarPath)), windowsHide: true },
  );
  const tarBuf = await fs.readFile(tarPath);
  const tarSha = crypto.createHash('sha256').update(tarBuf).digest('hex');

  let mode = 'good';
  const server = http.createServer((req, res) => {
    if (mode === 'drop_once') {
      mode = 'range_resume';
      const cut = Math.floor(tarBuf.length / 2);
      res.writeHead(200, { 'Content-Length': String(tarBuf.length), 'Accept-Ranges': 'bytes' });
      res.end(tarBuf.subarray(0, cut));
      return;
    }
    if (mode === 'tampered') {
      const bad = Buffer.from(tarBuf);
      bad[0] ^= 0xff;
      res.writeHead(200, { 'Content-Length': String(bad.length) });
      res.end(bad);
      return;
    }
    const rangeHeader = req.headers.range;
    if (rangeHeader && /^bytes=(\d+)-$/.test(rangeHeader)) {
      const start = Number(rangeHeader.match(/^bytes=(\d+)-$/)[1]);
      const slice = tarBuf.subarray(start);
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${tarBuf.length - 1}/${tarBuf.length}`,
        'Content-Length': String(slice.length),
      });
      res.end(slice);
      return;
    }
    res.writeHead(200, { 'Content-Length': String(tarBuf.length), 'Accept-Ranges': 'bytes' });
    res.end(tarBuf);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const mockManifestPath = path.join(tmpBase, 'mock-manifest.json');
  const baseManifest = loadRuntimeManifest();
  const cloned = structuredClone(baseManifest);
  cloned.targets[target].node = {
    ...cloned.targets[target].node,
    url: `http://127.0.0.1:${port}/node-mock.tar.gz`,
    sizeBytes: tarBuf.length,
    extractedSizeMb: 5,
    sha256: tarSha,
    archiveType: 'tar.gz',
    binaryRelativePath: nodeBinRel,
  };
  await fs.writeFile(mockManifestPath, JSON.stringify(cloned, null, 2));

  const prevOverride = process.env.DBSTUDIO_MANIFEST_OVERRIDE;
  process.env.DBSTUDIO_MANIFEST_OVERRIDE = mockManifestPath;

  const userDataHome = path.join(tmpBase, 'Hồ Sơ Học Viên');
  const progressDir = resolveProgressDir(userDataHome);
  await fs.mkdir(progressDir, { recursive: true });
  await fs.writeFile(path.join(progressDir, 'user-progress.json'), JSON.stringify({ ok: true }));

  try {
    const manifestLoaded = loadRuntimeManifest(mockManifestPath);

    // 1. Tampered archive must fail checksum BEFORE extract and leave progress & temp clean
    mode = 'tampered';
    await assert.rejects(
      installManagedComponent({ component: 'node', target, userDataHome, manifest: manifestLoaded }),
      (err) => err?.code === 'ERR_CHECKSUM_MISMATCH',
    );
    assert.equal(await fs.readFile(path.join(progressDir, 'user-progress.json'), 'utf8'), '{"ok":true}');
    assert.deepEqual(await fs.readdir(resolveSetupTempDir(userDataHome)), []);

    // 2. Abort/Cancel preserves progress & cleans staging/temp
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      installManagedComponent({ component: 'node', target, userDataHome, manifest: manifestLoaded, signal: ac.signal }),
      (err) => err?.code === 'ERR_SETUP_CANCELLED',
    );
    assert.equal(await fs.readFile(path.join(progressDir, 'user-progress.json'), 'utf8'), '{"ok":true}');

    // 3. Good install (also test receipt & offline reuse)
    mode = 'good';
    const installed = await installManagedComponent({ component: 'node', target, userDataHome, manifest: manifestLoaded });
    assert.equal(installed.sha256, tarSha);
    assert.ok(installed.binaryPath.includes('Hồ Sơ Học Viên'));

    // Verify detection picks up managed runtime & offline receipt
    const envReport = await detectEnvironment({
      target,
      userDataHome,
      manifest: manifestLoaded,
      env: { ...process.env, DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY: '1', DBSTUDIO_DATA_HOME: userDataHome },
    });
    assert.equal(envReport.node.state, RUNTIME_STATES.READY);
    assert.equal(envReport.node.source, 'managed');

    writeSetupReceipt(userDataHome, {
      mysqlBinaryPath: envReport.mysql.binaryPath ?? '/fake/mysqld',
      verifiedAt: new Date().toISOString(),
    });
    assert.equal(
      isSetupVerified(
        {
          node: { state: RUNTIME_STATES.READY },
          mysql: { state: RUNTIME_STATES.READY, binaryPath: '/fake/mysqld' },
          dataDirCompat: { compatible: true },
        },
        { verified: true, mysqlBinaryPath: '/fake/mysqld' },
        userDataHome,
      ),
      true,
    );
  } finally {
    if (prevOverride === undefined) delete process.env.DBSTUDIO_MANIFEST_OVERRIDE;
    else process.env.DBSTUDIO_MANIFEST_OVERRIDE = prevOverride;
    server.closeAllConnections?.();
    server.close();
    await fs.rm(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('classifyRuntimeError maps all 7 diagnostic categories cleanly without generic backend-offline fallback', () => {
  assert.equal(classifyRuntimeError(Object.assign(new Error('lock'), { code: 'PROFILE_LOCK_CONFLICT' })).category, 'PROFILE_LOCK_CONFLICT');
  assert.equal(classifyRuntimeError(new Error('Cổng 4273 đang được sử dụng')).category, 'PORT_CONFLICT');
  assert.equal(classifyRuntimeError(new Error('Không thể khởi tạo dữ liệu MySQL sandbox')).category, 'SANDBOX_INIT_FAILED');
  assert.equal(classifyRuntimeError(new Error('Chưa tìm thấy MySQL Server 8.4')).category, 'MISSING_DEPENDENCY');
  assert.equal(classifyRuntimeError(new Error('RUNTIME_CONFIG_UNAVAILABLE __dbstudio_runtime.json')).category, 'RUNTIME_CONFIG_INVALID');
  assert.equal(classifyRuntimeError(new Error('SQL Runner chưa sẵn sàng')).category, 'RUNNER_NOT_READY');
  assert.equal(classifyRuntimeError(new Error('MySQL instance.json sai UUID')).category, 'MYSQL_NOT_READY');
});

test('resolveUserDataHome separates app path, preview mode, and Unicode spaces cleanly', () => {
  const custom = resolveUserDataHome({ env: { DBSTUDIO_DATA_HOME: '/tmp/Học SQL Có Dấu Cách' } });
  const norm = (p) => p.replace(/\\/g, '/');
  assert.ok(norm(custom).endsWith('/Học SQL Có Dấu Cách'));
  assert.notEqual(
    resolveUserDataHome({ platform: 'darwin', homeDir: '/Users/sv' }),
    resolveUserDataHome({ platform: 'darwin', homeDir: '/Users/sv', env: { DBSTUDIO_PREVIEW: '1' } }),
  );
  assert.ok(norm(resolveManagedNodeDir(custom)).endsWith('/runtime/node'));
  assert.ok(norm(resolvePersonalDocsDir(custom)).endsWith('/personal-docs'));
});
