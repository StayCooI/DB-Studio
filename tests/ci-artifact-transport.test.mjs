import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  expandTargetMatrix,
  expectedArchiveName,
  stageArtifact,
  verifyDownloadedArtifact,
  verifyUnpackedArtifact,
} from '../scripts/verify-ci-artifact.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERIFY_SCRIPT = path.join(REPO_ROOT, 'scripts', 'verify-ci-artifact.mjs');
const WORKFLOW_PATH = path.join(REPO_ROOT, '.github', 'workflows', 'release-matrix-ci.yml');

async function createSampleRcFixture(tmpDir, { target = 'linux-x64', sha = 'a'.repeat(40), version = '1.0.0' } = {}) {
  const archiveName = expectedArchiveName(target, version);
  const archivePath = path.join(tmpDir, archiveName);
  const unpackedDir = path.join(tmpDir, `unpacked-${target}`);
  await fs.mkdir(path.join(unpackedDir, 'scripts'), { recursive: true });
  await fs.writeFile(archivePath, Buffer.from(`fake-rc-archive-${target}-${sha}`, 'utf8'));

  const buildMeta = {
    app: 'db-studio',
    version,
    buildSha: sha,
    candidateId: `ci-${target}`,
    target,
    contentVersion: 'real-exam-mastery-278',
    storageSchemaVersion: 8,
    backupSchemaVersion: 2,
    builtAt: '2026-12-06T12:00:00.000Z',
  };
  await fs.writeFile(path.join(unpackedDir, 'build-meta.json'), JSON.stringify(buildMeta, null, 2) + '\n');
  await fs.writeFile(path.join(unpackedDir, 'scripts', 'setup-lock.mjs'), '// lock\n');
  await fs.writeFile(path.join(unpackedDir, 'scripts', 'runtime-manager.mjs'), '// mgr\n');
  await fs.writeFile(path.join(unpackedDir, 'scripts', 'runtime-manifest.json'), '{}\n');
  await fs.writeFile(path.join(unpackedDir, 'THIRD-PARTY-NOTICES.txt'), 'notices\n');

  return { archiveName, archivePath, unpackedDir, buildMeta };
}

test('P0 §3: dynamic matrix expansion covers all targets, single targets, and fails closed on unknown input', () => {
  const all = expandTargetMatrix('all');
  assert.equal(all.include.length, 3);
  assert.deepEqual(
    all.include.map((e) => e.target),
    ['macos-arm64', 'windows-x64', 'linux-x64'],
  );

  for (const [target, expectedOs, expectedExt] of [
    ['macos-arm64', 'macos-15', 'zip'],
    ['windows-x64', 'windows-latest', 'zip'],
    ['linux-x64', 'ubuntu-24.04', 'tar.gz'],
  ]) {
    const single = expandTargetMatrix(target);
    assert.equal(single.include.length, 1);
    assert.equal(single.include[0].os, expectedOs);
    assert.equal(single.include[0].target, target);
    assert.equal(single.include[0].archive_ext, expectedExt);
  }

  assert.throws(() => expandTargetMatrix('freebsd-amd64'), /Invalid target_filter/);
});

test('P0 §5: stage -> verify-downloaded -> verify-unpacked happy path across targets', async () => {
  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-ci-art-ok-'));
  try {
    const fullSha = crypto.randomBytes(20).toString('hex');
    const fx = await createSampleRcFixture(tmpBase, { target: 'macos-arm64', sha: fullSha });
    const stageDir = path.join(tmpBase, 'rc-stage-macos-arm64');

    const staged = await stageArtifact({
      archivePath: fx.archivePath,
      unpackedDir: fx.unpackedDir,
      stageDir,
      expectedSha: fullSha,
      expectedTarget: 'macos-arm64',
    });
    assert.equal(staged.ok, true);
    assert.deepEqual(staged.files, [
      'DB-Studio-v1.0.0-Complete-Exam-Edition-macos-arm64-RC.zip',
      'SHA256SUMS.txt',
      'build-meta.json',
    ]);

    const verified = await verifyDownloadedArtifact({
      downloadDir: stageDir,
      expectedSha: fullSha,
      expectedTarget: 'macos-arm64',
    });
    assert.equal(verified.ok, true);
    assert.equal(verified.sha256, staged.sha256);

    const unpackedOk = verifyUnpackedArtifact({
      downloadDir: stageDir,
      unpackedAppDir: fx.unpackedDir,
      expectedSha: fullSha,
      expectedTarget: 'macos-arm64',
    });
    assert.equal(unpackedOk.ok, true);
    assert.equal(unpackedOk.buildSha, fullSha);

    const cliOut = JSON.parse(
      execFileSync(
        process.execPath,
        [
          VERIFY_SCRIPT,
          'verify-downloaded',
          '--download-dir',
          stageDir,
          '--expected-sha',
          fullSha,
          '--expected-target',
          'macos-arm64',
        ],
        { encoding: 'utf8' },
      ),
    );
    assert.equal(cliOut.ok, true);
  } finally {
    await fs.rm(tmpBase, { recursive: true, force: true });
  }
});

test('P0 §5: fails closed on hidden dirs, missing/tampered archive, leaked .env, wrong SHA, and rebuilt metadata drift', async () => {
  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-ci-art-fail-'));
  try {
    const fullSha = 'b'.repeat(40);
    const fx = await createSampleRcFixture(tmpBase, { target: 'windows-x64', sha: fullSha });

    // Hidden staging dir refused
    await assert.rejects(
      () =>
        stageArtifact({
          archivePath: fx.archivePath,
          unpackedDir: fx.unpackedDir,
          stageDir: path.join(tmpBase, '.hidden-stage'),
          expectedSha: fullSha,
          expectedTarget: 'windows-x64',
        }),
      /must not be hidden/,
    );

    const stageDir = path.join(tmpBase, 'rc-stage-windows-x64');
    await stageArtifact({
      archivePath: fx.archivePath,
      unpackedDir: fx.unpackedDir,
      stageDir,
      expectedSha: fullSha,
      expectedTarget: 'windows-x64',
    });

    // Wrong source SHA fails closed
    await assert.rejects(
      () =>
        verifyDownloadedArtifact({
          downloadDir: stageDir,
          expectedSha: 'c'.repeat(40),
          expectedTarget: 'windows-x64',
        }),
      /does not match expected source SHA/,
    );

    // Wrong target fails closed
    await assert.rejects(
      () =>
        verifyDownloadedArtifact({
          downloadDir: stageDir,
          expectedSha: fullSha,
          expectedTarget: 'linux-x64',
        }),
      /allowlist mismatch/,
    );

    // Stray .env secret file fails closed
    await fs.writeFile(path.join(stageDir, '.env.production'), 'DB_ROOT_PASSWORD=secret\n');
    await assert.rejects(
      () =>
        verifyDownloadedArtifact({
          downloadDir: stageDir,
          expectedSha: fullSha,
          expectedTarget: 'windows-x64',
        }),
      /Forbidden (hidden|sensitive)/,
    );
    await fs.unlink(path.join(stageDir, '.env.production'));

    // Hidden file fails closed
    await fs.writeFile(path.join(stageDir, '.DS_Store'), 'junk');
    await assert.rejects(
      () =>
        verifyDownloadedArtifact({
          downloadDir: stageDir,
          expectedSha: fullSha,
          expectedTarget: 'windows-x64',
        }),
      /Forbidden hidden entry/,
    );
    await fs.unlink(path.join(stageDir, '.DS_Store'));

    // 1-byte archive tampering fails SHA-256 verification before unpack
    const archCopy = path.join(stageDir, fx.archiveName);
    const origBytes = await fs.readFile(archCopy);
    const tamperedBytes = Buffer.from(origBytes);
    tamperedBytes[0] ^= 0xff;
    await fs.writeFile(archCopy, tamperedBytes);
    await assert.rejects(
      () =>
        verifyDownloadedArtifact({
          downloadDir: stageDir,
          expectedSha: fullSha,
          expectedTarget: 'windows-x64',
        }),
      /SHA-256 verification failed/,
    );
    await fs.writeFile(archCopy, origBytes);

    // Unpacked rebuild drift (different builtAt) rejected
    const rebuiltMeta = { ...fx.buildMeta, builtAt: '2099-01-01T00:00:00.000Z' };
    await fs.writeFile(path.join(fx.unpackedDir, 'build-meta.json'), JSON.stringify(rebuiltMeta, null, 2) + '\n');
    assert.throws(
      () =>
        verifyUnpackedArtifact({
          downloadDir: stageDir,
          unpackedAppDir: fx.unpackedDir,
          expectedSha: fullSha,
          expectedTarget: 'windows-x64',
        }),
      /possible rebuild drift/,
    );

    // Missing archive in download dir fails closed
    await fs.unlink(archCopy);
    await assert.rejects(
      () =>
        verifyDownloadedArtifact({
          downloadDir: stageDir,
          expectedSha: fullSha,
          expectedTarget: 'windows-x64',
        }),
      /allowlist mismatch/,
    );
  } finally {
    await fs.rm(tmpBase, { recursive: true, force: true });
  }
});

test('CI workflow static contract enforces valid matrix, read-only permissions, pinned MySQL/Playwright, and safe uploads', async () => {
  const yml = await fs.readFile(WORKFLOW_PATH, 'utf8');

  // Job-level if must never reference matrix context (allow job IDs like prepare-matrix.result)
  for (const line of yml.split(/\r?\n/)) {
    if (/^\s{4}if:/.test(line)) {
      assert.equal(/(?<![A-Za-z0-9_-])matrix\./.test(line), false, `Invalid job-level if referencing matrix: ${line}`);
    }
  }

  // Permission safety & no release publishing
  assert.match(yml, /^permissions:\s*\n\s+contents:\s*read\s*$/m);
  assert.equal(yml.includes('contents: write'), false);
  assert.equal(yml.includes('publish_draft'), false);
  assert.equal(yml.includes('gh release'), false);

  // Scoped push branch & clean workflow_dispatch inputs
  assert.match(yml, /push:\s*\n\s+branches:\s*\n\s+-\s*'?release\/v1\.0\.0-ci-round7'?/);
  assert.match(yml, /target_filter:/);
  assert.match(yml, /run_clean_machine:/);
  assert.equal(yml.includes('retention_days'), false);

  // Windows curl.exe HTTPS downloader (never Invoke-WebRequest) and Linux libaio compatibility helper
  assert.match(yml, /curl\.exe/);
  assert.equal(/Invoke-WebRequest/.test(yml), false);
  assert.match(yml, /'--proto',\s*'=https'/);
  assert.match(yml, /'--proto-redir',\s*'=https'/);
  assert.match(yml, /ensureLinuxMysqlLibaioCompat/);
  assert.match(yml, /mysql --version/);

  // Linux pinned MySQL 8.4.11 instead of apt mysql-server
  assert.equal(/apt-get install[^\n]*mysql-server/.test(yml), false);
  assert.match(yml, /targets\[process\.argv\[1\]\]\.mysql/);
  assert.match(yml, /ldd \/usr\/local\/mysql\/bin\/mysqld/);

  // Non-hidden separate RC and log uploads with fail-on-missing RC
  assert.match(yml, /name:\s*db-studio-rc-\$\{\{\s*matrix\.target\s*\}\}/);
  assert.match(yml, /if-no-files-found:\s*error/);
  assert.match(yml, /include-hidden-files:\s*false/);
  assert.match(yml, /rc-stage-\$\{\{\s*matrix\.target\s*\}\}\//);
  assert.match(yml, /name:\s*db-studio-logs-\$\{\{\s*matrix\.target\s*\}\}/);
  assert.match(yml, /name:\s*db-studio-clean-bootstrap-logs-\$\{\{\s*matrix\.target\s*\}\}/);

  // WP5 Round 4: every test file referenced in the workflow must exist on disk (no phantom progress-storage-migration.test.mjs)
  assert.equal(yml.includes('progress-storage-migration.test.mjs'), false);
  const referencedTests = Array.from(new Set(yml.match(/tests\/[A-Za-z0-9._-]+\.test\.(?:mjs|ts)/g) ?? []));
  assert.ok(referencedTests.length >= 9, 'Expected workflow to reference concrete test files');
  for (const relTestPath of referencedTests) {
    assert.equal(
      fsSync.existsSync(path.join(REPO_ROOT, relTestPath)),
      true,
      `Workflow references missing test file: ${relTestPath}`,
    );
  }

  // Pinned Playwright version
  assert.match(yml, /npm install --no-save playwright@1\.65\.2/);

  // PowerShell Tee-Object exit code guard & IPv4+IPv6 firewall isolation
  assert.equal(yml.includes('Invoke-CheckedNative'), true);
  assert.match(yml, /\$LASTEXITCODE/);
  assert.match(yml, /::2-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff/);

  // Linux unshare drops privileges with explicit node path
  assert.match(yml, /unshare -n/);
  assert.match(yml, /runuser -u/);
});
