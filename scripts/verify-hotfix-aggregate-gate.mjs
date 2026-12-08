import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const ORIGINAL_V100_RUNTIME_SHA = '1c2c0a71eb42980d3815443bfdcf4f60fc10f8cb';

export const ORIGINAL_V100_ARCHIVE_SHA256 = Object.freeze({
  'macos-arm64': '0e48dc18d7188bd627caf8cbe4b4907dca3e0fb174f2693331be566cf8146fc5',
  'windows-x64': 'c2b2804a80230fe8b26fc1fb05c37b1c02b7e3593d95f05ec711a8fb1d850aa8',
  'linux-x64': '1242806d73492819616f09ca53d887ee41e15c9f4abe70c8ce595b8c7134cd33',
});

const TARGET_PLATFORM_META = Object.freeze({
  'macos-arm64': {
    platform: 'darwin',
    arch: 'arm64',
    archiveName: 'DB-Studio-v1.0.0-Complete-Exam-Edition-macos-arm64-RC.zip',
    publicFilename: 'DB-Studio-v1.0.0-Complete-Exam-Edition-macos-arm64.zip',
    expectedOfflineMode: 'macos-sandbox-exec',
  },
  'windows-x64': {
    platform: 'win32',
    arch: 'x64',
    archiveName: 'DB-Studio-v1.0.0-Complete-Exam-Edition-windows-x64-RC.zip',
    publicFilename: 'DB-Studio-v1.0.0-Complete-Exam-Edition-windows-x64.zip',
    expectedOfflineMode: 'win-already-blocked',
  },
  'linux-x64': {
    platform: 'linux',
    arch: 'x64',
    archiveName: 'DB-Studio-v1.0.0-Complete-Exam-Edition-linux-x64-RC.tar.gz',
    publicFilename: 'DB-Studio-v1.0.0-Complete-Exam-Edition-linux-x64.tar.gz',
    expectedOfflineMode: 'linux-unshare-net',
  },
});

const REQUIRED_UPGRADE_CHECKS = [
  'runtime_reuse_and_no_download',
  'persisted_data_api_before_ui',
  'same_origin_browser_state',
  'post_upgrade_sql_and_h1_ux',
  'fresh_browser_disk_autorestore',
  'hotfix_clean_shutdown_and_restart',
  'safe_rollback_to_original_v100',
];

function readJsonStrict(filePath) {
  try {
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile()) {
      return { ok: false, exists: true, error: 'not a regular file', data: null };
    }
    return { ok: true, exists: true, error: null, data: JSON.parse(fs.readFileSync(filePath, 'utf8')) };
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { ok: false, exists: false, error: 'missing', data: null };
    }
    return { ok: false, exists: true, error: err?.message || String(err), data: null };
  }
}

function sha256RegularFile(filePath) {
  const st = fs.lstatSync(filePath);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`Archive is not a regular file: ${filePath}`);
  }
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.alloc(1024 * 1024);
  try {
    let n = 0;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return { sizeBytes: st.size, sha256: hash.digest('hex') };
}

export function evaluateHotfixAggregateGate({
  expectedSha,
  expectedTargets = ['macos-arm64', 'windows-x64', 'linux-x64'],
  expectedVersion = '1.0.0',
  buildResult,
  cleanMachineResult,
  upgradeResult,
  baseGateResult,
  artifactsRoot,
  verifyArchiveBytes = true,
}) {
  const sha = String(expectedSha || '').trim();
  const root = path.resolve(String(artifactsRoot || ''));
  const normalizedTargets = Array.isArray(expectedTargets)
    ? expectedTargets.map((t) => String(t).trim()).filter(Boolean)
    : String(expectedTargets || '')
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);

  const reasons = [];
  if (!sha || !/^[0-9a-f]{40}$/i.test(sha)) {
    reasons.push(`Invalid expectedSha: "${sha}"`);
  }
  const requiredSet = ['macos-arm64', 'windows-x64', 'linux-x64'];
  for (const req of requiredSet) {
    if (!normalizedTargets.includes(req)) {
      reasons.push(`Missing mandatory target in expectedTargets: ${req}`);
    }
  }

  const jobResults = {
    buildAndVerify: String(buildResult || '').trim().toLowerCase(),
    cleanMachineBootstrap: String(cleanMachineResult || '').trim().toLowerCase(),
    upgradeCompatibility: String(upgradeResult || '').trim().toLowerCase(),
    baseQualificationGate: String(baseGateResult || '').trim().toLowerCase(),
  };
  for (const [jobKey, res] of Object.entries(jobResults)) {
    if (res !== 'success') {
      reasons.push(`Upstream job ${jobKey} result is "${res || 'missing'}" (must be "success")`);
    }
  }

  const baseGateFile = readJsonStrict(
    path.join(root, 'db-studio-qualification-summary', 'qualification-summary.json'),
  );
  if (!baseGateFile.ok) {
    reasons.push(`Base qualification-summary.json invalid: ${baseGateFile.error}`);
  } else {
    const bg = baseGateFile.data;
    if (bg.ok !== true || bg.verdict !== 'FULL_CROSS_PLATFORM_QUALIFIED') {
      reasons.push(`Base qualification-summary verdict is "${bg.verdict}" (ok=${bg.ok})`);
    }
    if (bg.expectedSha !== sha) {
      reasons.push(`Base qualification-summary expectedSha mismatch: ${bg.expectedSha} !== ${sha}`);
    }
    if (bg.allTargetsPassed !== true || bg.fullCrossPlatformQualification !== true) {
      reasons.push('Base qualification-summary did not confirm allTargetsPassed & fullCrossPlatformQualification');
    }
  }

  const targetReports = {};
  for (const target of normalizedTargets) {
    const meta = TARGET_PLATFORM_META[target];
    const tErrors = [];
    if (!meta) {
      tErrors.push(`Unsupported target: ${target}`);
      targetReports[target] = { qualified: false, errors: tErrors };
      reasons.push(`${target}: unsupported target`);
      continue;
    }

    const baseTarget = baseGateFile.ok
      ? (baseGateFile.data.targets || []).find((x) => x.target === target)
      : null;
    if (!baseTarget || baseTarget.status !== 'QUALIFIED' || baseTarget.rcVerified !== true) {
      tErrors.push(`base gate target status is ${baseTarget?.status ?? 'missing'}`);
    } else if (baseTarget.rcBuildSha !== sha) {
      tErrors.push(`base gate rcBuildSha mismatch: ${baseTarget.rcBuildSha} !== ${sha}`);
    }

    // 1. RC artifact metadata & archive SHA-256 provenance
    const rcDir = path.join(root, `db-studio-rc-${target}`);
    const buildMetaRes = readJsonStrict(path.join(rcDir, 'build-meta.json'));
    let archiveInfo = null;
    if (!buildMetaRes.ok) {
      tErrors.push(`RC build-meta.json ${buildMetaRes.error}`);
    } else {
      const bm = buildMetaRes.data;
      if (bm.version !== expectedVersion) tErrors.push(`build-meta version ${bm.version} !== ${expectedVersion}`);
      if (bm.buildSha !== sha) tErrors.push(`build-meta buildSha ${bm.buildSha} !== ${sha}`);
      if (bm.target !== target) tErrors.push(`build-meta target ${bm.target} !== ${target}`);
    }
    if (verifyArchiveBytes) {
      const archivePath = path.join(rcDir, meta.archiveName);
      if (!fs.existsSync(archivePath)) {
        tErrors.push(`RC archive missing: ${meta.archiveName}`);
      } else {
        archiveInfo = sha256RegularFile(archivePath);
        if (baseTarget?.rcSha256 && archiveInfo.sha256 !== baseTarget.rcSha256) {
          tErrors.push(`RC SHA-256 mismatch vs qualification-summary: ${archiveInfo.sha256} !== ${baseTarget.rcSha256}`);
        }
        if (archiveInfo.sha256 === ORIGINAL_V100_ARCHIVE_SHA256[target]) {
          tErrors.push('RC SHA-256 matches superseded original v1.0.0 archive');
        }
      }
    } else if (baseTarget?.rcSha256) {
      archiveInfo = { sha256: baseTarget.rcSha256, sizeBytes: null };
      if (archiveInfo.sha256 === ORIGINAL_V100_ARCHIVE_SHA256[target]) {
        tErrors.push('RC SHA-256 matches superseded original v1.0.0 archive');
      }
    }

    // 2. Runtime verification & Browser smoke
    const logsDir = path.join(root, `db-studio-logs-${target}`);
    const smokeRes = readJsonStrict(path.join(logsDir, `browser-smoke-${target}.json`));
    if (!smokeRes.ok) {
      tErrors.push(`browser-smoke-${target}.json ${smokeRes.error}`);
    } else {
      const sm = smokeRes.data;
      if (sm.ok !== true) tErrors.push('browser-smoke ok !== true');
      if (sm.platform !== meta.platform || sm.arch !== meta.arch) {
        tErrors.push(`browser-smoke platform/arch mismatch: ${sm.platform}/${sm.arch}`);
      }
      const smSha = sm.checks?.launcher_runtime_mysql_runner_ready?.buildSha;
      if (smSha !== sha) tErrors.push(`browser-smoke buildSha mismatch: ${smSha} !== ${sha}`);
      if ((sm.telemetry?.pageErrors?.length ?? 0) > 0) tErrors.push('browser-smoke has pageErrors');
      if ((sm.telemetry?.consoleErrors?.length ?? 0) > 0) tErrors.push('browser-smoke has consoleErrors');
      if ((sm.telemetry?.httpErrors?.length ?? 0) > 0) tErrors.push('browser-smoke has httpErrors');
    }

    // 3. H1 SQL Lab UX regression (Chromium — 16 cases incl. QLNS_Q7)
    const h1Res = readJsonStrict(path.join(logsDir, `h1-ux-regression-${target}.json`));
    let h1Summary = null;
    if (!h1Res.ok) {
      tErrors.push(`h1-ux-regression-${target}.json ${h1Res.error}`);
    } else {
      const h1 = h1Res.data;
      h1Summary = h1.summary ?? null;
      if (h1.ok !== true) tErrors.push('h1-ux-regression ok !== true');
      if (h1.platform !== meta.platform || h1.arch !== meta.arch) {
        tErrors.push(`h1-ux-regression platform/arch mismatch: ${h1.platform}/${h1.arch}`);
      }
      if (h1.buildSha !== sha) tErrors.push(`h1-ux-regression buildSha mismatch: ${h1.buildSha} !== ${sha}`);
      if (!h1.summary || h1.summary.total < 16 || h1.summary.passed !== h1.summary.total || h1.summary.failed !== 0) {
        tErrors.push(`h1-ux-regression incomplete/failed: ${JSON.stringify(h1.summary)}`);
      }
      if (h1.cases?.QLNS_Q7?.status !== 'PASS') {
        tErrors.push(`h1-ux-regression QLNS_Q7 status is ${h1.cases?.QLNS_Q7?.status ?? 'missing'}`);
      }
      if ((h1.pageErrors?.length ?? 0) > 0) tErrors.push('h1-ux-regression has pageErrors');
      if ((h1.consoleErrors?.length ?? 0) > 0) tErrors.push('h1-ux-regression has consoleErrors');
    }

    // 3b. macOS WebKit compatibility report (supplementary — fails closed on any executed failure, never falsely claims PASS on env crash)
    let webkitStatus = null;
    if (target === 'macos-arm64') {
      const wkRes = readJsonStrict(path.join(logsDir, 'h1-ux-regression-macos-arm64-webkit.json'));
      if (!wkRes.ok) {
        webkitStatus = { present: false, ok: false, error: wkRes.error };
        tErrors.push(`h1-ux-regression-macos-arm64-webkit.json ${wkRes.error}`);
      } else {
        const wk = wkRes.data;
        webkitStatus = {
          present: true,
          ok: wk.ok === true,
          summary: wk.summary ?? null,
          buildSha: wk.buildSha ?? null,
          fatalError: wk.fatalError ?? null,
        };
        if ((wk.summary?.failed ?? 0) > 0) {
          tErrors.push(`macOS WebKit reported ${wk.summary.failed} test failure(s)`);
        }
        if (wk.ok === true && wk.buildSha !== sha) {
          tErrors.push(`macOS WebKit buildSha mismatch: ${wk.buildSha} !== ${sha}`);
        }
      }
    }

    // 4. Mandatory original v1.0.0 -> hotfix v1.0.0 managed offline upgrade + rollback
    const upgDir = path.join(root, `db-studio-upgrade-logs-${target}`);
    const upgRes = readJsonStrict(path.join(upgDir, `upgrade-compat-${target}.json`));
    let upgradeSummary = null;
    if (!upgRes.ok) {
      tErrors.push(`upgrade-compat-${target}.json ${upgRes.error}`);
    } else {
      const u = upgRes.data;
      if (u.ok !== true) tErrors.push('upgrade-compat ok !== true');
      if (u.platform !== meta.platform || u.arch !== meta.arch) {
        tErrors.push(`upgrade-compat platform/arch mismatch: ${u.platform}/${u.arch}`);
      }
      if (u.ordinaryUserNonRoot !== true) tErrors.push('upgrade-compat ordinaryUserNonRoot !== true');
      if (u.runtimeMode !== 'managed') tErrors.push(`upgrade-compat runtimeMode is "${u.runtimeMode}" (must be "managed")`);
      if (u.separateAppDirsVerified !== true) tErrors.push('upgrade-compat separateAppDirsVerified !== true');
      if (u.origBuildSha !== ORIGINAL_V100_RUNTIME_SHA) {
        tErrors.push(`upgrade-compat origBuildSha mismatch: ${u.origBuildSha}`);
      }
      if (u.hotfixBuildSha !== sha) {
        tErrors.push(`upgrade-compat hotfixBuildSha mismatch: ${u.hotfixBuildSha} !== ${sha}`);
      }
      if (u.offlineNetworkProbe?.kernelBlocked !== true || u.offlineNetworkProbe?.networkIsolated !== true) {
        tErrors.push('upgrade-compat offlineNetworkProbe not kernel-blocked');
      }
      if (u.offlineNetworkProbe?.mode !== meta.expectedOfflineMode) {
        tErrors.push(`upgrade-compat offline mode "${u.offlineNetworkProbe?.mode}" !== "${meta.expectedOfflineMode}"`);
      }
      for (const chk of REQUIRED_UPGRADE_CHECKS) {
        if (u.checks?.[chk]?.passed !== true) {
          tErrors.push(`upgrade-compat check.${chk} not passed`);
        }
      }
      const reuse = u.checks?.runtime_reuse_and_no_download;
      if (reuse) {
        for (const flag of [
          'nodeBinarySha256Match',
          'mysqlBinarySha256Match',
          'nodeTreeManifestMatch',
          'mysqlTreeManifestMatch',
          'setupAcceptOmittedFailClosed',
          'zeroPartOrTmpFiles',
        ]) {
          if (reuse[flag] !== true) tErrors.push(`upgrade-compat runtime_reuse.${flag} !== true`);
        }
      }
      if (u.checks?.post_upgrade_sql_and_h1_ux?.questionId !== 'qlns-20252-q7') {
        tErrors.push('upgrade-compat post_upgrade_sql_and_h1_ux did not verify qlns-20252-q7');
      }
      if (u.checks?.safe_rollback_to_original_v100?.buildSha !== ORIGINAL_V100_RUNTIME_SHA) {
        tErrors.push('upgrade-compat rollback buildSha mismatch');
      }
      if ((u.consoleErrors?.length ?? 0) > 0) tErrors.push('upgrade-compat has consoleErrors');
      if ((u.pageErrors?.length ?? 0) > 0) tErrors.push('upgrade-compat has pageErrors');

      upgradeSummary = {
        ok: u.ok === true,
        offlineMode: u.offlineNetworkProbe?.mode ?? null,
        nodeVersion: reuse?.nodeVersion ?? null,
        nodeSha256: u.seedSnapshot?.nodeSha256 ?? null,
        mysqlVersion: reuse?.mysqlVersion ?? null,
        mysqlSha256: u.seedSnapshot?.mysqlSha256 ?? null,
        mysqlServerUuid: u.seedSnapshot?.mysqlServerUuid ?? null,
        runtimeFileCount: u.seedSnapshot?.runtimeFileCount ?? null,
        upgradeElapsedSec: reuse?.elapsedSec ?? null,
        restartElapsedSec: u.checks?.hotfix_clean_shutdown_and_restart?.elapsedSec ?? null,
        rollbackElapsedSec: u.checks?.safe_rollback_to_original_v100?.elapsedSec ?? null,
      };
    }

    const qualified = tErrors.length === 0;
    if (!qualified) {
      for (const e of tErrors) reasons.push(`${target}: ${e}`);
    }
    targetReports[target] = {
      qualified,
      publicFilename: meta.publicFilename,
      archiveName: meta.archiveName,
      sizeBytes: archiveInfo?.sizeBytes ?? null,
      sha256: archiveInfo?.sha256 ?? null,
      buildSha: buildMetaRes.data?.buildSha ?? null,
      h1UxSummary: h1Summary,
      webkitStatus,
      upgradeSummary,
      errors: tErrors,
    };
  }

  const allTargetsQualified =
    requiredSet.every((t) => targetReports[t]?.qualified === true) &&
    normalizedTargets.every((t) => targetReports[t]?.qualified === true);
  const ok = reasons.length === 0 && allTargetsQualified;

  return {
    schemaVersion: 1,
    evaluatedAt: new Date().toISOString(),
    ok,
    verdict: ok ? 'FULL_CROSS_PLATFORM_HOTFIX_QUALIFIED' : 'HOTFIX_AGGREGATE_GATE_FAILED',
    expectedSha: sha,
    expectedVersion,
    expectedTargets: normalizedTargets,
    jobResults,
    allTargetsQualified,
    targets: targetReports,
    reasons,
  };
}

function parseArgs(argv) {
  const opts = {
    expectedSha: '',
    expectedTargets: 'macos-arm64,windows-x64,linux-x64',
    expectedVersion: '1.0.0',
    buildResult: '',
    cleanMachineResult: '',
    upgradeResult: '',
    baseGateResult: '',
    artifactsRoot: '',
    reportJson: null,
    stepSummary: null,
    skipArchiveBytes: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--expected-sha') opts.expectedSha = argv[++i];
    else if (a === '--expected-targets') opts.expectedTargets = argv[++i];
    else if (a === '--expected-version') opts.expectedVersion = argv[++i];
    else if (a === '--build-result') opts.buildResult = argv[++i];
    else if (a === '--clean-machine-result') opts.cleanMachineResult = argv[++i];
    else if (a === '--upgrade-result') opts.upgradeResult = argv[++i];
    else if (a === '--base-gate-result') opts.baseGateResult = argv[++i];
    else if (a === '--artifacts-root') opts.artifactsRoot = argv[++i];
    else if (a === '--report-json') opts.reportJson = argv[++i];
    else if (a === '--step-summary') opts.stepSummary = argv[++i];
    else if (a === '--skip-archive-bytes') opts.skipArchiveBytes = true;
    else throw new Error(`Unknown option: ${a}`);
  }
  return opts;
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  const opts = parseArgs(process.argv.slice(2));
  const summary = evaluateHotfixAggregateGate({
    expectedSha: opts.expectedSha,
    expectedTargets: opts.expectedTargets,
    expectedVersion: opts.expectedVersion,
    buildResult: opts.buildResult,
    cleanMachineResult: opts.cleanMachineResult,
    upgradeResult: opts.upgradeResult,
    baseGateResult: opts.baseGateResult,
    artifactsRoot: opts.artifactsRoot,
    verifyArchiveBytes: !opts.skipArchiveBytes,
  });
  if (opts.reportJson) {
    fs.mkdirSync(path.dirname(path.resolve(opts.reportJson)), { recursive: true });
    fs.writeFileSync(opts.reportJson, `${JSON.stringify(summary, null, 2)}\n`);
  }
  if (opts.stepSummary) {
    const lines = [
      `## Hotfix Aggregate Qualification Gate: \`${summary.verdict}\``,
      `- Candidate SHA: \`${summary.expectedSha}\``,
      `- Jobs: build=\`${summary.jobResults.buildAndVerify}\`, clean=\`${summary.jobResults.cleanMachineBootstrap}\`, upgrade=\`${summary.jobResults.upgradeCompatibility}\`, baseGate=\`${summary.jobResults.baseQualificationGate}\``,
      '',
      '| Target | Qualified | H1 UX | Upgrade (Managed Offline + Rollback) | SHA-256 |',
      '| :--- | :--- | :--- | :--- | :--- |',
    ];
    for (const [t, r] of Object.entries(summary.targets)) {
      const h1 = r.h1UxSummary ? `${r.h1UxSummary.passed}/${r.h1UxSummary.total}` : 'missing';
      const upg = r.upgradeSummary?.ok ? `PASS (${r.upgradeSummary.offlineMode})` : 'FAIL/MISSING';
      lines.push(`| \`${t}\` | ${r.qualified ? 'YES' : 'NO'} | ${h1} | ${upg} | \`${r.sha256 ?? 'n/a'}\` |`);
    }
    if (summary.reasons.length > 0) {
      lines.push('', '### Reasons', ...summary.reasons.map((x) => `- ${x}`));
    }
    fs.appendFileSync(opts.stepSummary, `${lines.join('\n')}\n`);
  }
  console.log(JSON.stringify(summary, null, 2));
  process.exit(summary.ok ? 0 : 1);
}
