import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ProfileLock } from '../scripts/profile-lock.mjs';
import {
  checkMysqlDataDirCompatibility,
  installManagedComponent,
  loadRuntimeManifest,
  resolveCurrentRuntimeTarget,
  resolveSystemTarBinary,
} from '../scripts/runtime-manager.mjs';
import { runSetupPipeline } from '../scripts/setup-wizard.mjs';
import {
  resolveManagedNodeDir,
  resolvePersonalDocsDir,
  resolveProgressDir,
} from '../scripts/user-data-paths.mjs';

test('WP3: checkMysqlDataDirCompatibility refuses unsafe MySQL datadir downgrade without mutating data/', async () => {
  const tmpBase = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'dbstudio-downgrade-'));
  const mysqlDir = path.join(tmpBase, 'mysql-p33074');
  const dataDir = path.join(mysqlDir, 'data');
  try {
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(path.join(dataDir, 'ibdata1'), 'important-data');
    await fs.writeFile(
      path.join(mysqlDir, 'instance.json'),
      JSON.stringify({ port: 33074, mysqlVersion: '8.4.12' }),
    );

    const blocked = checkMysqlDataDirCompatibility(mysqlDir, '8.4.10');
    assert.equal(blocked.compatible, false);
    assert.equal(blocked.reason, 'DOWNGRADE_UNSUPPORTED');
    assert.match(blocked.message, /hạ cấp MySQL data directory/);
    assert.equal(await fs.readFile(path.join(dataDir, 'ibdata1'), 'utf8'), 'important-data');

    const okEqual = checkMysqlDataDirCompatibility(mysqlDir, '8.4.12');
    assert.equal(okEqual.compatible, true);

    const okUpgrade = checkMysqlDataDirCompatibility(mysqlDir, '8.4.14');
    assert.equal(okUpgrade.compatible, true);
  } finally {
    await fs.rm(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('WP3: upgrading managed runtime writes new version side-by-side and preserves old version + user data', async () => {
  const tmpBase = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'dbstudio-upgrade-rt-'));
  const userDataHome = path.join(tmpBase, 'profile');
  const progressDir = resolveProgressDir(userDataHome);
  const docsBlobsDir = path.join(resolvePersonalDocsDir(userDataHome), 'blobs');
  await fs.mkdir(progressDir, { recursive: true });
  await fs.mkdir(docsBlobsDir, { recursive: true });
  await fs.writeFile(path.join(progressDir, 'user-progress.json'), JSON.stringify({ saved: 'v1' }));
  await fs.writeFile(path.join(docsBlobsDir, 'sample.bin'), 'pdf-bytes');

  const target = resolveCurrentRuntimeTarget();
  const nodeBinRel = process.platform === 'win32' ? 'bin/node.exe' : 'bin/node';
  const srcRoot = path.join(tmpBase, 'pkg-src', 'node-mock');
  await fs.mkdir(path.join(srcRoot, 'bin'), { recursive: true });
  await fs.copyFile(process.execPath, path.join(srcRoot, nodeBinRel));
  if (process.platform !== 'win32') await fs.chmod(path.join(srcRoot, nodeBinRel), 0o755);
  const tarPath = path.join(tmpBase, 'mock.tar.gz');
  execFileSync(
    resolveSystemTarBinary(),
    ['-czf', path.basename(tarPath), '-C', 'pkg-src', 'node-mock'],
    { cwd: path.dirname(path.resolve(tarPath)), windowsHide: true },
  );
  const tarBuf = await fs.readFile(tarPath);
  const sha = crypto.createHash('sha256').update(tarBuf).digest('hex');

  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Length': String(tarBuf.length) });
    res.end(tarBuf);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const baseManifest = loadRuntimeManifest();
  const manifestPath = path.join(tmpBase, 'manifest.json');
  const m1 = structuredClone(baseManifest);
  m1.targets[target].node = {
    ...m1.targets[target].node,
    version: '24.22.0',
    url: `http://127.0.0.1:${port}/mock.tar.gz`,
    sizeBytes: tarBuf.length,
    extractedSizeMb: 5,
    sha256: sha,
    archiveType: 'tar.gz',
    binaryRelativePath: nodeBinRel,
  };
  await fs.writeFile(manifestPath, JSON.stringify(m1));
  const prevOverride = process.env.DBSTUDIO_MANIFEST_OVERRIDE;
  process.env.DBSTUDIO_MANIFEST_OVERRIDE = manifestPath;

  try {
    await installManagedComponent({ component: 'node', target, userDataHome, manifest: loadRuntimeManifest(manifestPath) });

    // Upgrade manifest to 24.23.0
    const m2 = structuredClone(m1);
    m2.targets[target].node.version = '24.23.0';
    await fs.writeFile(manifestPath, JSON.stringify(m2));
    await installManagedComponent({ component: 'node', target, userDataHome, manifest: loadRuntimeManifest(manifestPath) });

    const nodeDir = resolveManagedNodeDir(userDataHome);
    const current = JSON.parse(await fs.readFile(path.join(nodeDir, 'current.json'), 'utf8'));
    assert.equal(current.version, '24.23.0');
    assert.equal(current.previousVersion, '24.22.0');
    // Old version directory preserved for rollback!
    await fs.stat(path.join(nodeDir, '24.22.0', nodeBinRel));
    await fs.stat(path.join(nodeDir, '24.23.0', nodeBinRel));
    // Progress and personal doc blobs completely untouched
    assert.equal(await fs.readFile(path.join(progressDir, 'user-progress.json'), 'utf8'), '{"saved":"v1"}');
    assert.equal(await fs.readFile(path.join(docsBlobsDir, 'sample.bin'), 'utf8'), 'pdf-bytes');
  } finally {
    if (prevOverride === undefined) delete process.env.DBSTUDIO_MANIFEST_OVERRIDE;
    else process.env.DBSTUDIO_MANIFEST_OVERRIDE = prevOverride;
    server.closeAllConnections?.();
    server.close();
    await fs.rm(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('WP3: runSetupPipeline never bypasses an active ProfileLock held by another DB Studio process', async () => {
  const tmpBase = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'dbstudio-setup-lock-'));
  const holderLock = new ProfileLock({
    userDataHome: tmpBase,
    ownerMeta: { version: '1.0.0', mode: 'test-holder' },
  });
  holderLock.acquire();
  try {
    await assert.rejects(
      runSetupPipeline({
        userDataHome: tmpBase,
        manifest: loadRuntimeManifest(),
        abortController: new AbortController(),
        onStepUpdate: () => {},
      }),
      (err) => err?.code === 'PROFILE_LOCK_CONFLICT',
    );
  } finally {
    holderLock.release();
    await fs.rm(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
