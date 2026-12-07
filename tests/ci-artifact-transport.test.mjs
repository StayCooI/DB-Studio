import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  evaluateQualificationGate,
  expandTargetMatrix,
  expectedArchiveName,
  resolveCiExecutionPlan,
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

  // Permission safety, no continue-on-error masking & no release publishing
  assert.match(yml, /^permissions:\s*\n\s+contents:\s*read\s*$/m);
  assert.equal(yml.includes('contents: write'), false);
  assert.equal(yml.includes('publish_draft'), false);
  assert.equal(yml.includes('gh release'), false);
  assert.equal(/continue-on-error:\s*true/.test(yml), false);

  // Scoped push branches & clean workflow_dispatch inputs
  assert.match(
    yml,
    /push:\s*\n\s+branches:\s*\n\s+-\s*['"]?release\/v1\.0\.0-ci-round\*['"]?\s*$/m,
  );
  assert.equal(yml.includes('release/v1.0.0-ci-round7'), false);
  const pushBranchesBlock = yml.match(/^  push:\s*\n    branches:\s*\n((?:      - [^\n]+\n)+)/m);
  assert.ok(pushBranchesBlock, 'Expected push.branches block');
  assert.equal(/^\s+-\s*['"]?(?:main|feature\/|archive\/)/m.test(pushBranchesBlock[1]), false);
  assert.match(yml, /target_filter:/);
  assert.match(yml, /run_clean_machine:/);
  assert.match(yml, /startup_iterations:/);
  assert.equal(yml.includes('retention_days'), false);

  // Boolean-safe workflow_dispatch forwarding in prepare-matrix
  assert.match(yml, /format\('\{0\}',\s*inputs\.run_clean_machine\)/);
  for (const outName of [
    'expected_targets',
    'startup_iterations',
    'qualification_scope',
    'full_cross_platform',
    'run_clean_machine',
  ]) {
    assert.match(yml, new RegExp(`^\\s{6}${outName}:\\s*\\$\\{\\{\\s*steps\\.expand\\.outputs\\.${outName}\\s*\\}\\}`, 'm'));
  }

  // Runtime verification passes --diagnostics-dir and --startup-iterations + records qualification scope
  assert.match(yml, /ci-logs\/qualification-scope-/);
  assert.match(yml, /--diagnostics-dir\s+"ci-logs\/runtime-diagnostics-\$\{TARGET_OS\}"/);
  assert.match(yml, /--startup-iterations\s+"\$\{STARTUP_ITERATIONS\}"/);

  // Clean-machine-bootstrap handles upstream cancellation without referencing matrix.* in job if
  const cleanIfMatch = yml.match(/^\s{2}clean-machine-bootstrap:\s*\n(?:\s{4}[^\n]+\n)*?\s{4}if:\s*([^\n]+)/m);
  assert.ok(cleanIfMatch, 'Expected clean-machine-bootstrap job-level if');
  assert.match(cleanIfMatch[1], /needs\.build-and-verify\.result\s*==\s*'cancelled'/);
  assert.equal(/(?<![A-Za-z0-9_-])matrix\./.test(cleanIfMatch[1]), false);
  assert.match(yml, /pattern:\s*db-studio-rc-\$\{\{\s*matrix\.target\s*\}\}/);
  assert.match(yml, /merge-multiple:\s*true/);
  assert.match(yml, /--status-json\s+"clean-logs\/downloaded-artifact-\$\{TARGET_OS\}\.json"/);
  assert.equal(/--status-json[^\n]*\|\s*tee\s+"clean-logs\/downloaded-artifact-/.test(yml), false);

  // Expanded secret/SQL sanitization on both ci-logs and clean-logs
  const sanitizeMatches = yml.match(/find (?:ci-logs|clean-logs) \\\( [^\n]+ \\\) -delete/g) ?? [];
  assert.equal(sanitizeMatches.length, 2, 'Expected sanitize find commands for both ci-logs and clean-logs');
  for (const cmd of sanitizeMatches) {
    for (const token of [
      'root.secret',
      'shutdown.secret',
      'provisioner.env',
      'bootstrap.sql',
      '*.sql',
      'mysql-initialize.log',
      'sandbox-slots.json',
      'user-progress.json',
      '*.env',
      '*.env.*',
      '-type l',
    ]) {
      assert.equal(cmd.includes(token), true, `Sanitize command missing "${token}": ${cmd}`);
    }
  }

  // Final fail-closed qualification-gate job
  assert.match(yml, /^\s{2}qualification-gate:\s*$/m);
  assert.match(yml, /needs:\s*\[prepare-matrix,\s*build-and-verify,\s*clean-machine-bootstrap\]/);
  assert.match(yml, /node scripts\/verify-ci-artifact\.mjs gate\b/);
  assert.match(yml, /name:\s*db-studio-qualification-summary/);

  // Only standard free GitHub-hosted runners allowed
  const runsOnMatches = [...yml.matchAll(/^\s{4}runs-on:\s*([^\n]+)$/gm)].map((m) => m[1].trim());
  for (const runner of runsOnMatches) {
    assert.ok(
      ['ubuntu-24.04', 'macos-15', 'windows-latest', '${{ matrix.os }}'].includes(runner),
      `Disallowed runner "${runner}" in workflow`,
    );
  }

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

test('Round 8: resolveCiExecutionPlan resolves diagnostic branch, full matrix branch, workflow_dispatch booleans, and rejects invalid startup iterations', () => {
  const winDiagPush = resolveCiExecutionPlan({
    eventName: 'push',
    refName: 'release/v1.0.0-ci-round8a-win-diag',
  });
  assert.equal(winDiagPush.targetFilter, 'windows-x64');
  assert.deepEqual(winDiagPush.expectedTargets, ['windows-x64']);
  assert.equal(winDiagPush.startupIterations, 3);
  assert.equal(winDiagPush.runCleanMachine, true);
  assert.equal(winDiagPush.qualificationScope, 'windows-diagnostic-only');
  assert.equal(winDiagPush.fullCrossPlatformQualification, false);

  const winQualPush = resolveCiExecutionPlan({
    eventName: 'push',
    refName: 'release/v1.0.0-ci-round8b-win-qual',
  });
  assert.equal(winQualPush.targetFilter, 'windows-x64');
  assert.deepEqual(winQualPush.expectedTargets, ['windows-x64']);
  assert.equal(winQualPush.startupIterations, 3);
  assert.equal(winQualPush.runCleanMachine, true);
  assert.equal(winQualPush.qualificationScope, 'windows-diagnostic-only');
  assert.equal(winQualPush.fullCrossPlatformQualification, false);

  const winQualNextPush = resolveCiExecutionPlan({
    eventName: 'push',
    refName: 'release/v1.0.0-ci-round8c-win-qual-r2',
  });
  assert.equal(winQualNextPush.targetFilter, 'windows-x64');
  assert.equal(winQualNextPush.startupIterations, 3);
  assert.equal(winQualNextPush.fullCrossPlatformQualification, false);

  const linuxDiagPush = resolveCiExecutionPlan({
    eventName: 'push',
    refName: 'release/v1.0.0-ci-round8b-linux-diag',
  });
  assert.equal(linuxDiagPush.targetFilter, 'linux-x64');
  assert.equal(linuxDiagPush.qualificationScope, 'targeted-diagnostic-only');
  assert.equal(linuxDiagPush.fullCrossPlatformQualification, false);

  const macosDiagPush = resolveCiExecutionPlan({
    eventName: 'push',
    refName: 'release/v1.0.0-ci-round8b-macos-diag',
  });
  assert.equal(macosDiagPush.targetFilter, 'macos-arm64');
  assert.equal(macosDiagPush.qualificationScope, 'targeted-diagnostic-only');
  assert.equal(macosDiagPush.fullCrossPlatformQualification, false);

  const fullMatrixPush = resolveCiExecutionPlan({
    eventName: 'push',
    refName: 'release/v1.0.0-ci-round8',
  });
  assert.equal(fullMatrixPush.targetFilter, 'all');
  assert.deepEqual(fullMatrixPush.expectedTargets, ['macos-arm64', 'windows-x64', 'linux-x64']);
  assert.equal(fullMatrixPush.startupIterations, 1);
  assert.equal(fullMatrixPush.runCleanMachine, true);
  assert.equal(fullMatrixPush.qualificationScope, 'full-release-matrix');
  assert.equal(fullMatrixPush.fullCrossPlatformQualification, true);

  const fullFinalPush = resolveCiExecutionPlan({
    eventName: 'push',
    refName: 'release/v1.0.0-ci-round8b-final',
  });
  assert.equal(fullFinalPush.targetFilter, 'all');
  assert.equal(fullFinalPush.qualificationScope, 'full-release-matrix');
  assert.equal(fullFinalPush.fullCrossPlatformQualification, true);

  const prPlan = resolveCiExecutionPlan({ eventName: 'pull_request', refName: 'main' });
  assert.equal(prPlan.qualificationScope, 'full-release-matrix');
  assert.equal(prPlan.fullCrossPlatformQualification, true);
  assert.equal(prPlan.startupIterations, 1);

  const dispatchNoClean = resolveCiExecutionPlan({
    eventName: 'workflow_dispatch',
    refName: 'release/v1.0.0-ci-round8',
    inputTargetFilter: 'all',
    inputRunCleanMachine: 'false',
    inputStartupIterations: '2',
  });
  assert.equal(dispatchNoClean.runCleanMachine, false);
  assert.equal(dispatchNoClean.startupIterations, 2);
  assert.equal(dispatchNoClean.qualificationScope, 'targeted-diagnostic-only');
  assert.equal(dispatchNoClean.fullCrossPlatformQualification, false);

  const dispatchWinDiag = resolveCiExecutionPlan({
    eventName: 'workflow_dispatch',
    refName: 'release/v1.0.0-ci-round8',
    inputTargetFilter: 'windows-x64',
    inputRunCleanMachine: 'true',
    inputStartupIterations: '3',
  });
  assert.equal(dispatchWinDiag.qualificationScope, 'windows-diagnostic-only');
  assert.equal(dispatchWinDiag.fullCrossPlatformQualification, false);
  assert.equal(dispatchWinDiag.startupIterations, 3);

  const dispatchFull = resolveCiExecutionPlan({
    eventName: 'workflow_dispatch',
    refName: 'main',
    inputTargetFilter: 'all',
    inputRunCleanMachine: 'true',
    inputStartupIterations: '1',
  });
  assert.equal(dispatchFull.qualificationScope, 'full-release-matrix');
  assert.equal(dispatchFull.fullCrossPlatformQualification, true);

  for (const badIter of ['0', 0, '4', 4, '-1', '1.5', 'abc', '01']) {
    assert.throws(
      () =>
        resolveCiExecutionPlan({
          eventName: 'workflow_dispatch',
          inputTargetFilter: 'windows-x64',
          inputStartupIterations: badIter,
        }),
      /Invalid startup_iterations/,
      `Expected startupIterations=${String(badIter)} to be rejected`,
    );
  }

  assert.throws(
    () =>
      resolveCiExecutionPlan({
        eventName: 'workflow_dispatch',
        inputTargetFilter: 'solaris-sparc',
      }),
    /Invalid target_filter/,
  );

  // CLI `plan` subcommand roundtrip
  const cliPlan = JSON.parse(
    execFileSync(
      process.execPath,
      [
        VERIFY_SCRIPT,
        'plan',
        '--event-name',
        'push',
        '--ref-name',
        'release/v1.0.0-ci-round8a-win-diag',
        '--target-filter',
        '',
        '--run-clean-machine',
        'true',
        '--startup-iterations',
        '',
      ],
      { encoding: 'utf8' },
    ),
  );
  assert.equal(cliPlan.targetFilter, 'windows-x64');
  assert.equal(cliPlan.startupIterations, 3);
  assert.equal(cliPlan.fullCrossPlatformQualification, false);
});

test('Round 8: verify-downloaded writes BLOCKED status JSON and exits 1 on empty/missing directory without breaking allowlist mismatch', async () => {
  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-ci-blocked-'));
  try {
    const fullSha = 'd'.repeat(40);
    const emptyDir = path.join(tmpBase, 'rc-empty');
    const missingDir = path.join(tmpBase, 'rc-missing');
    await fs.mkdir(emptyDir, { recursive: true });

    const statusEmptyPath = path.join(tmpBase, 'logs', 'downloaded-empty.json');
    await assert.rejects(
      () =>
        verifyDownloadedArtifact({
          downloadDir: emptyDir,
          expectedSha: fullSha,
          expectedTarget: 'macos-arm64',
          statusJsonPath: statusEmptyPath,
        }),
      (err) =>
        err.code === 'ERR_UPSTREAM_ARTIFACT_BLOCKED' &&
        err.status === 'BLOCKED' &&
        /\[BLOCKED\] Missing verified upstream RC artifact db-studio-rc-macos-arm64/.test(err.message),
    );
    const emptyStatus = JSON.parse(await fs.readFile(statusEmptyPath, 'utf8'));
    assert.equal(emptyStatus.ok, false);
    assert.equal(emptyStatus.status, 'BLOCKED');
    assert.equal(emptyStatus.reason, 'UPSTREAM_VERIFIED_RC_MISSING');
    assert.equal(emptyStatus.artifactName, 'db-studio-rc-macos-arm64');
    assert.equal(emptyStatus.expectedSha, fullSha);

    // CLI on empty dir exits 1 and persists status=BLOCKED
    const cliStatusPath = path.join(tmpBase, 'logs', 'downloaded-cli.json');
    const cliRes = spawnSync(
      process.execPath,
      [
        VERIFY_SCRIPT,
        'verify-downloaded',
        '--download-dir',
        emptyDir,
        '--expected-sha',
        fullSha,
        '--expected-target',
        'windows-x64',
        '--status-json',
        cliStatusPath,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(cliRes.status, 1);
    const cliStatus = JSON.parse(await fs.readFile(cliStatusPath, 'utf8'));
    assert.equal(cliStatus.ok, false);
    assert.equal(cliStatus.status, 'BLOCKED');
    assert.equal(cliStatus.target, 'windows-x64');

    // Missing dir also records BLOCKED
    const missingStatusPath = path.join(tmpBase, 'logs', 'downloaded-missing.json');
    await assert.rejects(
      () =>
        verifyDownloadedArtifact({
          downloadDir: missingDir,
          expectedSha: fullSha,
          expectedTarget: 'linux-x64',
          statusJsonPath: missingStatusPath,
        }),
      (err) => err.code === 'ERR_UPSTREAM_ARTIFACT_BLOCKED' && err.status === 'BLOCKED',
    );
    assert.equal(JSON.parse(await fs.readFile(missingStatusPath, 'utf8')).status, 'BLOCKED');

    // Valid staged dir writes VERIFIED; removing archive triggers allowlist mismatch & FAILED status
    const fx = await createSampleRcFixture(tmpBase, { target: 'linux-x64', sha: fullSha });
    const stageDir = path.join(tmpBase, 'rc-stage-linux-x64');
    await stageArtifact({
      archivePath: fx.archivePath,
      unpackedDir: fx.unpackedDir,
      stageDir,
      expectedSha: fullSha,
      expectedTarget: 'linux-x64',
    });
    const okStatusPath = path.join(tmpBase, 'logs', 'downloaded-ok.json');
    await verifyDownloadedArtifact({
      downloadDir: stageDir,
      expectedSha: fullSha,
      expectedTarget: 'linux-x64',
      statusJsonPath: okStatusPath,
    });
    assert.equal(JSON.parse(await fs.readFile(okStatusPath, 'utf8')).status, 'VERIFIED');

    await fs.unlink(path.join(stageDir, fx.archiveName));
    const failedStatusPath = path.join(tmpBase, 'logs', 'downloaded-failed.json');
    await assert.rejects(
      () =>
        verifyDownloadedArtifact({
          downloadDir: stageDir,
          expectedSha: fullSha,
          expectedTarget: 'linux-x64',
          statusJsonPath: failedStatusPath,
        }),
      /allowlist mismatch/,
    );
    const failedStatus = JSON.parse(await fs.readFile(failedStatusPath, 'utf8'));
    assert.equal(failedStatus.ok, false);
    assert.equal(failedStatus.status, 'FAILED');
    assert.equal(failedStatus.reason, 'ARTIFACT_VERIFICATION_FAILED');
  } finally {
    await fs.rm(tmpBase, { recursive: true, force: true });
  }
});

async function populateQualifiedTargetArtifacts(tmpBase, artifactsRoot, target, sha) {
  const fx = await createSampleRcFixture(tmpBase, { target, sha });
  const rcDir = path.join(artifactsRoot, `db-studio-rc-${target}`);
  await stageArtifact({
    archivePath: fx.archivePath,
    unpackedDir: fx.unpackedDir,
    stageDir: rcDir,
    expectedSha: sha,
    expectedTarget: target,
  });

  const buildLogsDir = path.join(artifactsRoot, `db-studio-logs-${target}`);
  await fs.mkdir(buildLogsDir, { recursive: true });
  await fs.writeFile(
    path.join(buildLogsDir, `runtime-verification-${target}.json`),
    JSON.stringify({ ok: true, target }),
  );

  const cleanLogsDir = path.join(artifactsRoot, `db-studio-clean-bootstrap-logs-${target}`);
  await fs.mkdir(cleanLogsDir, { recursive: true });
  await fs.writeFile(
    path.join(cleanLogsDir, `downloaded-artifact-${target}.json`),
    JSON.stringify({ ok: true, status: 'VERIFIED', target }),
  );
  const reportFiles =
    target === 'macos-arm64'
      ? ['clean-machine-macos-arm64.json']
      : target === 'linux-x64'
        ? ['clean-machine-linux-phase1.json', 'clean-machine-linux-offline.json']
        : ['clean-machine-win-phase1.json', 'clean-machine-win-offline.json'];
  for (const fileName of reportFiles) {
    await fs.writeFile(path.join(cleanLogsDir, fileName), JSON.stringify({ ok: true, target }));
  }
}

test('Round 8: evaluateQualificationGate evaluates mixed Round-7-like failure, windows-diagnostic-only pass, full 3-OS pass, and cancelled fail-closed', async () => {
  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-ci-gate-'));
  try {
    const sha = 'e'.repeat(40);

    // (a) Full matrix: linux-x64 QUALIFIED + windows-x64 FAILED + macos-arm64 CANCELLED
    const mixedRoot = path.join(tmpBase, 'mixed');
    await fs.mkdir(mixedRoot, { recursive: true });
    await populateQualifiedTargetArtifacts(tmpBase, mixedRoot, 'linux-x64', sha);
    const winDiagDir = path.join(mixedRoot, 'db-studio-logs-windows-x64', 'runtime-diagnostics-windows-x64');
    await fs.mkdir(winDiagDir, { recursive: true });
    await fs.writeFile(path.join(winDiagDir, 'failure-summary.json'), JSON.stringify({ ok: false }));
    const winCleanDir = path.join(mixedRoot, 'db-studio-clean-bootstrap-logs-windows-x64');
    await fs.mkdir(winCleanDir, { recursive: true });
    await fs.writeFile(
      path.join(winCleanDir, 'downloaded-artifact-windows-x64.json'),
      JSON.stringify({ ok: false, status: 'BLOCKED', reason: 'UPSTREAM_VERIFIED_RC_MISSING' }),
    );
    // macos-arm64 intentionally has neither RC nor build logs (runner-queue cancelled)

    const mixedSummary = await evaluateQualificationGate({
      qualificationScope: 'full-release-matrix',
      expectedTargets: ['macos-arm64', 'windows-x64', 'linux-x64'],
      expectedSha: sha,
      buildResult: 'cancelled',
      cleanMachineResult: 'failure',
      cleanMachineEnabled: true,
      artifactsRoot: mixedRoot,
    });
    assert.equal(mixedSummary.ok, false);
    assert.equal(mixedSummary.fullCrossPlatformQualification, false);
    assert.match(mixedSummary.verdict, /FAILED_OR_BLOCKED_OR_CANCELLED/);
    const byTarget = Object.fromEntries(mixedSummary.targets.map((t) => [t.target, t]));
    assert.equal(byTarget['linux-x64'].status, 'QUALIFIED');
    assert.equal(byTarget['linux-x64'].cleanMachineStatus, 'VERIFIED');
    assert.equal(byTarget['windows-x64'].status, 'FAILED');
    assert.equal(byTarget['windows-x64'].cleanMachineStatus, 'BLOCKED');
    assert.equal(byTarget['windows-x64'].hasFailureSummary, true);
    assert.equal(byTarget['macos-arm64'].status, 'CANCELLED_NOT_QUALIFIED');
    assert.equal(byTarget['macos-arm64'].cleanMachineStatus, 'BLOCKED');

    // CLI gate exits 1 on mixed failure while still writing report JSON and step summary
    const mixedReportPath = path.join(tmpBase, 'mixed-report.json');
    const mixedMdPath = path.join(tmpBase, 'mixed-summary.md');
    const mixedCli = spawnSync(
      process.execPath,
      [
        VERIFY_SCRIPT,
        'gate',
        '--qualification-scope',
        'full-release-matrix',
        '--expected-targets',
        'macos-arm64,windows-x64,linux-x64',
        '--expected-sha',
        sha,
        '--build-result',
        'cancelled',
        '--clean-machine-result',
        'failure',
        '--clean-machine-enabled',
        'true',
        '--artifacts-root',
        mixedRoot,
        '--report-json',
        mixedReportPath,
        '--step-summary',
        mixedMdPath,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(mixedCli.status, 1);
    assert.equal(JSON.parse(await fs.readFile(mixedReportPath, 'utf8')).ok, false);
    const mdText = await fs.readFile(mixedMdPath, 'utf8');
    assert.match(mdText, /QUALIFIED/);
    assert.match(mdText, /CANCELLED_NOT_QUALIFIED/);
    assert.match(mdText, /NOT\*\* establish full 3-OS cross-platform release qualification/);

    // (b) windows-diagnostic-only PASS -> ok=true, but fullCrossPlatformQualification=false
    const winRoot = path.join(tmpBase, 'win-diag');
    await fs.mkdir(winRoot, { recursive: true });
    await populateQualifiedTargetArtifacts(tmpBase, winRoot, 'windows-x64', sha);
    const winSummary = await evaluateQualificationGate({
      qualificationScope: 'windows-diagnostic-only',
      expectedTargets: ['windows-x64'],
      expectedSha: sha,
      buildResult: 'success',
      cleanMachineResult: 'success',
      cleanMachineEnabled: true,
      artifactsRoot: winRoot,
    });
    assert.equal(winSummary.ok, true);
    assert.equal(winSummary.allTargetsPassed, true);
    assert.equal(winSummary.fullCrossPlatformQualification, false);
    assert.equal(winSummary.verdict, 'WINDOWS_DIAGNOSTIC_ONLY_PASS_NOT_FULL_RELEASE');

    // (c) Full matrix PASS when all 3 OSes verified + offline clean-machine reports ok=true
    const fullRoot = path.join(tmpBase, 'full-pass');
    await fs.mkdir(fullRoot, { recursive: true });
    for (const target of ['macos-arm64', 'windows-x64', 'linux-x64']) {
      await populateQualifiedTargetArtifacts(tmpBase, fullRoot, target, sha);
    }
    const fullSummary = await evaluateQualificationGate({
      qualificationScope: 'full-release-matrix',
      expectedTargets: ['macos-arm64', 'windows-x64', 'linux-x64'],
      expectedSha: sha,
      buildResult: 'success',
      cleanMachineResult: 'success',
      cleanMachineEnabled: true,
      artifactsRoot: fullRoot,
    });
    assert.equal(fullSummary.ok, true);
    assert.equal(fullSummary.fullCrossPlatformQualification, true);
    assert.equal(fullSummary.verdict, 'FULL_CROSS_PLATFORM_QUALIFIED');

    // Wrong SHA fails closed even with all 3 OS artifacts present
    const badShaSummary = await evaluateQualificationGate({
      qualificationScope: 'full-release-matrix',
      expectedTargets: ['macos-arm64', 'windows-x64', 'linux-x64'],
      expectedSha: 'f'.repeat(40),
      buildResult: 'success',
      cleanMachineResult: 'success',
      cleanMachineEnabled: true,
      artifactsRoot: fullRoot,
    });
    assert.equal(badShaSummary.ok, false);
    assert.equal(badShaSummary.fullCrossPlatformQualification, false);

    // (d) buildResult='cancelled' is NEVER treated as PASS even when all 3 OS artifacts exist
    const cancelledBuildSummary = await evaluateQualificationGate({
      qualificationScope: 'full-release-matrix',
      expectedTargets: ['macos-arm64', 'windows-x64', 'linux-x64'],
      expectedSha: sha,
      buildResult: 'cancelled',
      cleanMachineResult: 'success',
      cleanMachineEnabled: true,
      artifactsRoot: fullRoot,
    });
    assert.equal(cancelledBuildSummary.ok, false);
    assert.equal(cancelledBuildSummary.allTargetsPassed, false);
    assert.equal(cancelledBuildSummary.fullCrossPlatformQualification, false);
    assert.match(cancelledBuildSummary.verdict, /FAILED_OR_BLOCKED_OR_CANCELLED/);
  } finally {
    await fs.rm(tmpBase, { recursive: true, force: true });
  }
});
