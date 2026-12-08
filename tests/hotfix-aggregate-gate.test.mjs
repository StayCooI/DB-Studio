import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  evaluateHotfixAggregateGate,
  ORIGINAL_V100_ARCHIVE_SHA256,
  ORIGINAL_V100_RUNTIME_SHA,
} from '../scripts/verify-hotfix-aggregate-gate.mjs';

const SHA = '1234567890abcdef1234567890abcdef12345678';

const TARGETS = [
  { id: 'macos-arm64', platform: 'darwin', arch: 'arm64', ext: 'zip', offlineMode: 'macos-sandbox-exec' },
  { id: 'windows-x64', platform: 'win32', arch: 'x64', ext: 'zip', offlineMode: 'win-already-blocked' },
  { id: 'linux-x64', platform: 'linux', arch: 'x64', ext: 'tar.gz', offlineMode: 'linux-unshare-net' },
];

async function writeJson(filePath, obj) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
}

async function seedValidArtifacts(root, sha = SHA) {
  const baseTargets = [];
  for (const t of TARGETS) {
    const archiveName = `DB-Studio-v1.0.0-Complete-Exam-Edition-${t.id}-RC.${t.ext}`;
    const rcDir = path.join(root, `db-studio-rc-${t.id}`);
    await fs.mkdir(rcDir, { recursive: true });
    const payload = Buffer.from(`synthetic-archive-${t.id}-${sha}`);
    await fs.writeFile(path.join(rcDir, archiveName), payload);
    const rcSha256 = crypto.createHash('sha256').update(payload).digest('hex');
    await writeJson(path.join(rcDir, 'build-meta.json'), {
      version: '1.0.0',
      buildSha: sha,
      target: t.id,
    });
    baseTargets.push({
      target: t.id,
      status: 'QUALIFIED',
      rcVerified: true,
      rcBuildSha: sha,
      rcSha256,
      rcArchiveName: archiveName,
    });

    const logsDir = path.join(root, `db-studio-logs-${t.id}`);
    await writeJson(path.join(logsDir, `browser-smoke-${t.id}.json`), {
      ok: true,
      platform: t.platform,
      arch: t.arch,
      checks: { launcher_runtime_mysql_runner_ready: { passed: true, buildSha: sha } },
      telemetry: { consoleErrors: [], pageErrors: [], httpErrors: [] },
    });
    await writeJson(path.join(logsDir, `h1-ux-regression-${t.id}.json`), {
      ok: true,
      platform: t.platform,
      arch: t.arch,
      buildSha: sha,
      summary: { total: 16, passed: 16, failed: 0 },
      cases: { QLNS_Q7: { status: 'PASS' } },
      consoleErrors: [],
      pageErrors: [],
    });
    if (t.id === 'macos-arm64') {
      await writeJson(path.join(logsDir, 'h1-ux-regression-macos-arm64-webkit.json'), {
        ok: true,
        platform: 'darwin',
        arch: 'arm64',
        buildSha: sha,
        summary: { total: 16, passed: 16, failed: 0 },
      });
    }

    const upgDir = path.join(root, `db-studio-upgrade-logs-${t.id}`);
    await writeJson(path.join(upgDir, `upgrade-compat-${t.id}.json`), {
      ok: true,
      platform: t.platform,
      arch: t.arch,
      ordinaryUserNonRoot: true,
      runtimeMode: 'managed',
      separateAppDirsVerified: true,
      origBuildSha: ORIGINAL_V100_RUNTIME_SHA,
      hotfixBuildSha: sha,
      offlineNetworkProbe: { kernelBlocked: true, networkIsolated: true, mode: t.offlineMode },
      seedSnapshot: { nodeSha256: 'a', mysqlSha256: 'b', mysqlServerUuid: 'u', runtimeFileCount: 5000 },
      checks: {
        runtime_reuse_and_no_download: {
          passed: true,
          elapsedSec: 5.5,
          nodeVersion: '24.23.0',
          mysqlVersion: '8.4.11',
          nodeBinarySha256Match: true,
          mysqlBinarySha256Match: true,
          nodeTreeManifestMatch: true,
          mysqlTreeManifestMatch: true,
          setupAcceptOmittedFailClosed: true,
          zeroPartOrTmpFiles: true,
        },
        persisted_data_api_before_ui: { passed: true },
        same_origin_browser_state: { passed: true },
        post_upgrade_sql_and_h1_ux: { passed: true, questionId: 'qlns-20252-q7' },
        fresh_browser_disk_autorestore: { passed: true },
        hotfix_clean_shutdown_and_restart: { passed: true, elapsedSec: 4.2 },
        safe_rollback_to_original_v100: { passed: true, elapsedSec: 6.1, buildSha: ORIGINAL_V100_RUNTIME_SHA },
      },
      consoleErrors: [],
      pageErrors: [],
    });
  }
  await writeJson(path.join(root, 'db-studio-qualification-summary', 'qualification-summary.json'), {
    ok: true,
    verdict: 'FULL_CROSS_PLATFORM_QUALIFIED',
    expectedSha: sha,
    allTargetsPassed: true,
    fullCrossPlatformQualification: true,
    targets: baseTargets,
  });
}

test('verify-hotfix-aggregate-gate emits FULL_CROSS_PLATFORM_HOTFIX_QUALIFIED only when all 3 targets pass every mandatory check on one SHA', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-agg-gate-'));
  try {
    await seedValidArtifacts(root);
    const pass = evaluateHotfixAggregateGate({
      expectedSha: SHA,
      buildResult: 'success',
      cleanMachineResult: 'success',
      upgradeResult: 'success',
      baseGateResult: 'success',
      artifactsRoot: root,
    });
    assert.equal(pass.ok, true);
    assert.equal(pass.verdict, 'FULL_CROSS_PLATFORM_HOTFIX_QUALIFIED');
    assert.equal(pass.allTargetsQualified, true);
    assert.deepEqual(pass.reasons, []);

    // Fails closed if upgrade-compatibility job failed even when base gate succeeded
    const badJob = evaluateHotfixAggregateGate({
      expectedSha: SHA,
      buildResult: 'success',
      cleanMachineResult: 'success',
      upgradeResult: 'failure',
      baseGateResult: 'success',
      artifactsRoot: root,
    });
    assert.equal(badJob.ok, false);
    assert.equal(badJob.verdict, 'HOTFIX_AGGREGATE_GATE_FAILED');

    // Fails closed on candidate SHA mismatch in Windows upgrade report
    const winUpgPath = path.join(root, 'db-studio-upgrade-logs-windows-x64', 'upgrade-compat-windows-x64.json');
    const winUpg = JSON.parse(await fs.readFile(winUpgPath, 'utf8'));
    winUpg.hotfixBuildSha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    await writeJson(winUpgPath, winUpg);
    const badSha = evaluateHotfixAggregateGate({
      expectedSha: SHA,
      buildResult: 'success',
      cleanMachineResult: 'success',
      upgradeResult: 'success',
      baseGateResult: 'success',
      artifactsRoot: root,
    });
    assert.equal(badSha.ok, false);
    assert.equal(badSha.targets['windows-x64'].qualified, false);
    assert.equal(badSha.targets['macos-arm64'].qualified, true);
    assert.equal(badSha.targets['linux-x64'].qualified, true);

    // Fails closed if RC matches original superseded SHA-256 (skipArchiveBytes mode)
    const bgPath = path.join(root, 'db-studio-qualification-summary', 'qualification-summary.json');
    const bg = JSON.parse(await fs.readFile(bgPath, 'utf8'));
    bg.targets[0].rcSha256 = ORIGINAL_V100_ARCHIVE_SHA256['macos-arm64'];
    await writeJson(bgPath, bg);
    const dupSha = evaluateHotfixAggregateGate({
      expectedSha: SHA,
      buildResult: 'success',
      cleanMachineResult: 'success',
      upgradeResult: 'success',
      baseGateResult: 'success',
      artifactsRoot: root,
      verifyArchiveBytes: false,
    });
    assert.equal(dupSha.ok, false);
    assert.ok(dupSha.targets['macos-arm64'].errors.some((e) => e.includes('superseded')));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
