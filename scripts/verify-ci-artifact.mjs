import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CANONICAL_TARGETS = Object.freeze([
  { name: 'macos-arm64', os: 'macos-15', target: 'macos-arm64', archive_ext: 'zip' },
  { name: 'windows-x64', os: 'windows-latest', target: 'windows-x64', archive_ext: 'zip' },
  { name: 'linux-x64', os: 'ubuntu-24.04', target: 'linux-x64', archive_ext: 'tar.gz' },
]);

const VALID_TARGETS = new Set(CANONICAL_TARGETS.map((entry) => entry.target));

export const WINDOWS_DIAG_BRANCH = 'release/v1.0.0-ci-round8a-win-diag';
export const WINDOWS_QUAL_BRANCH = 'release/v1.0.0-ci-round8b-win-qual';
export const FULL_MATRIX_BRANCH = 'release/v1.0.0-ci-round8';

const WINDOWS_PUSH_BRANCH_RE = /^release\/v1\.0\.0-ci-round[0-9a-z-]*-win-(?:diag|qual)(?:-[0-9a-z-]+)?$/i;
const LINUX_PUSH_BRANCH_RE = /^release\/v1\.0\.0-ci-round[0-9a-z-]*-linux-(?:diag|qual)(?:-[0-9a-z-]+)?$/i;
const MACOS_PUSH_BRANCH_RE = /^release\/v1\.0\.0-ci-round[0-9a-z-]*-macos-(?:diag|qual)(?:-[0-9a-z-]+)?$/i;

export function classifyReleasePushBranch(refName) {
  const normalizedRef = String(refName ?? '').trim();
  if (WINDOWS_PUSH_BRANCH_RE.test(normalizedRef)) {
    return {
      targetFilter: 'windows-x64',
      startupIterations: 3,
      runCleanMachine: true,
      qualificationScope: 'windows-diagnostic-only',
      fullCrossPlatformQualification: false,
    };
  }
  if (LINUX_PUSH_BRANCH_RE.test(normalizedRef)) {
    return {
      targetFilter: 'linux-x64',
      startupIterations: 1,
      runCleanMachine: true,
      qualificationScope: 'targeted-diagnostic-only',
      fullCrossPlatformQualification: false,
    };
  }
  if (MACOS_PUSH_BRANCH_RE.test(normalizedRef)) {
    return {
      targetFilter: 'macos-arm64',
      startupIterations: 1,
      runCleanMachine: true,
      qualificationScope: 'targeted-diagnostic-only',
      fullCrossPlatformQualification: false,
    };
  }
  return {
    targetFilter: 'all',
    startupIterations: 1,
    runCleanMachine: true,
    qualificationScope: 'full-release-matrix',
    fullCrossPlatformQualification: true,
  };
}

const VALID_QUALIFICATION_SCOPES = new Set([
  'full-release-matrix',
  'windows-diagnostic-only',
  'targeted-diagnostic-only',
]);

const REQUIRED_CLEAN_REPORTS = Object.freeze({
  'macos-arm64': ['clean-machine-macos-arm64.json'],
  'linux-x64': ['clean-machine-linux-phase1.json', 'clean-machine-linux-offline.json'],
  'windows-x64': ['clean-machine-win-phase1.json', 'clean-machine-win-offline.json'],
});

export function parseStartupIterations(raw = '1') {
  const text =
    typeof raw === 'number'
      ? Number.isFinite(raw)
        ? String(raw)
        : ''
      : typeof raw === 'string'
        ? raw.trim()
        : '';
  if (!/^[123]$/.test(text)) {
    throw new Error(`Invalid startup_iterations "${raw}". Expected an integer in 1..3 (1, 2, or 3).`);
  }
  return Number(text);
}

export function resolveCiExecutionPlan({
  eventName = 'push',
  refName = '',
  inputTargetFilter = '',
  inputRunCleanMachine = 'true',
  inputStartupIterations = '',
} = {}) {
  const normalizedEvent = String(eventName || 'push').trim();
  const normalizedRef = String(refName ?? '').trim();

  let targetFilter;
  let startupIterations;
  let runCleanMachine;
  let qualificationScope;
  let fullCrossPlatformQualification;

  if (normalizedEvent === 'push') {
    ({
      targetFilter,
      startupIterations,
      runCleanMachine,
      qualificationScope,
      fullCrossPlatformQualification,
    } = classifyReleasePushBranch(normalizedRef));
  } else if (normalizedEvent === 'workflow_dispatch') {
    const rawTarget = String(inputTargetFilter ?? '').trim();
    targetFilter = rawTarget || 'all';
    expandTargetMatrix(targetFilter);

    const hasExplicitIterations =
      inputStartupIterations !== undefined &&
      inputStartupIterations !== null &&
      String(inputStartupIterations).trim() !== '';
    startupIterations = parseStartupIterations(hasExplicitIterations ? inputStartupIterations : '1');
    runCleanMachine = String(inputRunCleanMachine ?? 'true').trim().toLowerCase() !== 'false';

    if (targetFilter === 'all' && runCleanMachine) {
      qualificationScope = 'full-release-matrix';
      fullCrossPlatformQualification = true;
    } else if (targetFilter === 'windows-x64') {
      qualificationScope = 'windows-diagnostic-only';
      fullCrossPlatformQualification = false;
    } else {
      qualificationScope = 'targeted-diagnostic-only';
      fullCrossPlatformQualification = false;
    }
  } else {
    targetFilter = 'all';
    startupIterations = 1;
    runCleanMachine = true;
    qualificationScope = 'full-release-matrix';
    fullCrossPlatformQualification = true;
  }

  const matrix = expandTargetMatrix(targetFilter);
  const expectedTargets = matrix.include.map((entry) => entry.target);

  return {
    matrix,
    expectedTargets,
    targetFilter,
    startupIterations,
    runCleanMachine,
    qualificationScope,
    fullCrossPlatformQualification,
    eventName: normalizedEvent,
    refName: normalizedRef,
  };
}

function writeJsonFileSafe(filePath, payload) {
  if (!filePath) return;
  const resolved = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  try {
    const st = fs.lstatSync(resolved);
    if (st.isSymbolicLink() || st.isDirectory()) {
      throw new Error(`Refusing to overwrite non-regular destination "${resolved}".`);
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  fs.writeFileSync(resolved, JSON.stringify(payload, null, 2) + '\n', 'utf8');
}

function regularDirExists(dirPath) {
  try {
    const st = fs.lstatSync(dirPath);
    return !st.isSymbolicLink() && st.isDirectory();
  } catch {
    return false;
  }
}

function dirExistsWithEntries(dirPath) {
  if (!regularDirExists(dirPath)) return false;
  return fs.readdirSync(dirPath).length > 0;
}

function readRegularJsonFile(filePath) {
  let st;
  try {
    st = fs.lstatSync(filePath);
  } catch (err) {
    if (err.code === 'ENOENT') {
      return { exists: false, ok: false, data: null, error: 'missing' };
    }
    return { exists: false, ok: false, data: null, error: err.message };
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    return { exists: true, ok: false, data: null, error: 'must be a non-symlink regular file' };
  }
  try {
    const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return { exists: true, ok: true, data, error: null };
  } catch (err) {
    return { exists: true, ok: false, data: null, error: `invalid JSON: ${err.message}` };
  }
}

function parseStrictBoolean(raw, defaultValue, flagName) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return defaultValue;
  }
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  throw new Error(`Invalid boolean value "${raw}" for --${flagName}. Expected "true" or "false".`);
}

export function expandTargetMatrix(targetFilter = 'all') {
  const normalized = (targetFilter || 'all').trim();
  if (normalized === 'all') {
    return { include: CANONICAL_TARGETS.map((entry) => ({ ...entry })) };
  }
  if (!VALID_TARGETS.has(normalized)) {
    throw new Error(`Invalid target_filter "${targetFilter}". Expected one of: all, macos-arm64, windows-x64, linux-x64.`);
  }
  return {
    include: CANONICAL_TARGETS.filter((entry) => entry.target === normalized).map((entry) => ({ ...entry })),
  };
}

export function expectedArchiveName(target, version = '1.0.0') {
  if (!VALID_TARGETS.has(target)) {
    throw new Error(`Unsupported target "${target}".`);
  }
  const ext = target === 'linux-x64' ? 'tar.gz' : 'zip';
  return `DB-Studio-v${version}-Complete-Exam-Edition-${target}-RC.${ext}`;
}

function assertRegularFile(filePath, label) {
  let stat;
  try {
    stat = fs.lstatSync(filePath);
  } catch (err) {
    throw new Error(`${label} missing at "${filePath}": ${err.message}`);
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`${label} at "${filePath}" must be a non-symlink regular file.`);
  }
  return stat;
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function matchesExpectedSha(actualBuildSha, expectedSha, allowShortSha = false) {
  if (typeof actualBuildSha !== 'string' || typeof expectedSha !== 'string') return false;
  const actual = actualBuildSha.trim().toLowerCase();
  const expected = expectedSha.trim().toLowerCase();
  if (!actual || !expected) return false;
  if (actual === expected) return true;
  if (allowShortSha && /^[0-9a-f]{12,40}$/.test(actual) && expected.startsWith(actual)) {
    return true;
  }
  return false;
}

function validateBuildMeta(metaPath, { expectedVersion, expectedTarget, expectedSha, allowShortSha }) {
  assertRegularFile(metaPath, 'build-meta.json');
  const raw = fs.readFileSync(metaPath, 'utf8');
  const meta = JSON.parse(raw);
  assert.equal(meta.app, 'db-studio', 'build-meta.json app must equal db-studio');
  assert.equal(meta.version, expectedVersion, `build-meta.json version mismatch (${meta.version} != ${expectedVersion})`);
  assert.equal(meta.target, expectedTarget, `build-meta.json target mismatch (${meta.target} != ${expectedTarget})`);
  if (
    expectedSha &&
    !matchesExpectedSha(meta.buildSha, expectedSha, allowShortSha)
  ) {
    throw new Error(
      `build-meta.json buildSha "${meta.buildSha}" does not match expected source SHA "${expectedSha}".`,
    );
  }
  return meta;
}

function scanDirectoryStrictly(dirPath) {
  const dirStat = fs.lstatSync(dirPath);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error(`Artifact directory "${dirPath}" must be a regular directory.`);
  }
  const files = [];
  function walk(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) {
        throw new Error(`Forbidden symlink inside artifact directory: "${full}"`);
      }
      if (entry.name.startsWith('.')) {
        throw new Error(`Forbidden hidden entry inside artifact directory: "${full}"`);
      }
      if (/^\.env/i.test(entry.name) || entry.name === 'user-progress.json') {
        throw new Error(`Forbidden sensitive file inside artifact directory: "${full}"`);
      }
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        files.push(path.relative(dirPath, full).split(path.sep).join('/'));
      } else {
        throw new Error(`Unsupported file type inside artifact directory: "${full}"`);
      }
    }
  }
  walk(dirPath);
  return files.sort();
}

export async function stageArtifact({
  archivePath,
  unpackedDir,
  stageDir,
  expectedSha,
  expectedTarget,
  expectedVersion = '1.0.0',
  allowShortSha = false,
}) {
  const resolvedStage = path.resolve(stageDir);
  if (path.basename(resolvedStage).startsWith('.')) {
    throw new Error(`Staging directory basename must not be hidden: "${resolvedStage}"`);
  }
  const resolvedArchive = path.resolve(archivePath);
  const archiveName = expectedArchiveName(expectedTarget, expectedVersion);
  if (path.basename(resolvedArchive) !== archiveName) {
    throw new Error(`Archive filename "${path.basename(resolvedArchive)}" must equal "${archiveName}".`);
  }
  const archStat = assertRegularFile(resolvedArchive, 'RC archive');
  if (archStat.size <= 0) {
    throw new Error(`RC archive "${resolvedArchive}" is empty.`);
  }

  const metaSrc = path.join(path.resolve(unpackedDir), 'build-meta.json');
  const meta = validateBuildMeta(metaSrc, { expectedVersion, expectedTarget, expectedSha, allowShortSha });

  fs.rmSync(resolvedStage, { recursive: true, force: true });
  fs.mkdirSync(resolvedStage, { recursive: true });

  const stagedArchive = path.join(resolvedStage, archiveName);
  const stagedMeta = path.join(resolvedStage, 'build-meta.json');
  const stagedSums = path.join(resolvedStage, 'SHA256SUMS.txt');

  fs.copyFileSync(resolvedArchive, stagedArchive);
  fs.copyFileSync(metaSrc, stagedMeta);

  const sha256 = await sha256File(stagedArchive);
  fs.writeFileSync(stagedSums, `${sha256}  ${archiveName}\n`, 'utf8');

  const present = scanDirectoryStrictly(resolvedStage);
  const expectedFiles = [archiveName, 'SHA256SUMS.txt', 'build-meta.json'].sort();
  assert.deepEqual(present, expectedFiles, `Staged allowlist mismatch: got ${present.join(', ')}`);

  return {
    ok: true,
    action: 'stage',
    target: expectedTarget,
    version: expectedVersion,
    buildSha: meta.buildSha,
    stageDir: resolvedStage,
    archiveName,
    sizeBytes: archStat.size,
    sha256,
    files: present,
  };
}

export async function verifyDownloadedArtifact({
  downloadDir,
  expectedSha,
  expectedTarget,
  expectedVersion = '1.0.0',
  allowShortSha = false,
  statusJsonPath = null,
}) {
  const resolvedDownload = path.resolve(downloadDir);
  const archiveName = expectedArchiveName(expectedTarget, expectedVersion);
  const artifactName = `db-studio-rc-${expectedTarget}`;

  let isMissingOrEmpty = false;
  try {
    const dirStat = fs.lstatSync(resolvedDownload);
    if (!dirStat.isSymbolicLink() && dirStat.isDirectory()) {
      const entries = fs.readdirSync(resolvedDownload);
      if (entries.length === 0) {
        isMissingOrEmpty = true;
      }
    }
  } catch (err) {
    if (err.code === 'ENOENT') {
      isMissingOrEmpty = true;
    }
  }

  if (isMissingOrEmpty) {
    const blockedPayload = {
      ok: false,
      status: 'BLOCKED',
      reason: 'UPSTREAM_VERIFIED_RC_MISSING',
      target: expectedTarget,
      expectedSha: expectedSha || null,
      artifactName,
      message: `BLOCKED: Missing verified upstream RC artifact ${artifactName} (upstream build-and-verify failed or was cancelled).`,
    };
    writeJsonFileSafe(statusJsonPath, blockedPayload);
    const err = new Error(
      `[BLOCKED] Missing verified upstream RC artifact ${artifactName} (upstream build-and-verify failed or was cancelled).`,
    );
    err.code = 'ERR_UPSTREAM_ARTIFACT_BLOCKED';
    err.status = 'BLOCKED';
    throw err;
  }

  try {
    const present = scanDirectoryStrictly(resolvedDownload);
    const expectedFiles = [archiveName, 'SHA256SUMS.txt', 'build-meta.json'].sort();
    assert.deepEqual(
      present,
      expectedFiles,
      `Downloaded RC artifact allowlist mismatch in "${resolvedDownload}": expected [${expectedFiles.join(', ')}], got [${present.join(', ')}]`,
    );

    const sumsPath = path.join(resolvedDownload, 'SHA256SUMS.txt');
    const sumsRaw = fs.readFileSync(sumsPath, 'utf8');
    const lines = sumsRaw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    assert.equal(lines.length, 1, `SHA256SUMS.txt must contain exactly 1 entry, found ${lines.length}.`);
    const match = lines[0].match(/^([0-9a-f]{64})\s{2}(.+)$/);
    if (!match) {
      throw new Error(`Malformed SHA256SUMS.txt line: "${lines[0]}"`);
    }
    const [, expectedDigest, sumFilename] = match;
    assert.equal(sumFilename, archiveName, `SHA256SUMS.txt references "${sumFilename}", expected "${archiveName}".`);

    const archivePath = path.join(resolvedDownload, archiveName);
    const archStat = assertRegularFile(archivePath, 'Downloaded RC archive');
    const actualDigest = await sha256File(archivePath);
    if (actualDigest !== expectedDigest) {
      throw new Error(
        `SHA-256 verification failed for "${archiveName}": actual ${actualDigest} != expected ${expectedDigest}`,
      );
    }

    const meta = validateBuildMeta(path.join(resolvedDownload, 'build-meta.json'), {
      expectedVersion,
      expectedTarget,
      expectedSha,
      allowShortSha,
    });

    const result = {
      ok: true,
      action: 'verify-downloaded',
      target: expectedTarget,
      version: expectedVersion,
      buildSha: meta.buildSha,
      archiveName,
      archivePath,
      sizeBytes: archStat.size,
      sha256: actualDigest,
    };
    writeJsonFileSafe(statusJsonPath, { ...result, status: 'VERIFIED' });
    return result;
  } catch (err) {
    writeJsonFileSafe(statusJsonPath, {
      ok: false,
      status: 'FAILED',
      reason: 'ARTIFACT_VERIFICATION_FAILED',
      target: expectedTarget,
      expectedSha: expectedSha || null,
      artifactName,
      message: err.message,
    });
    throw err;
  }
}

export function verifyUnpackedArtifact({
  downloadDir,
  unpackedAppDir,
  expectedSha,
  expectedTarget,
  expectedVersion = '1.0.0',
  allowShortSha = false,
}) {
  const downloadedMeta = validateBuildMeta(path.join(path.resolve(downloadDir), 'build-meta.json'), {
    expectedVersion,
    expectedTarget,
    expectedSha,
    allowShortSha,
  });
  const unpackedMeta = validateBuildMeta(path.join(path.resolve(unpackedAppDir), 'build-meta.json'), {
    expectedVersion,
    expectedTarget,
    expectedSha,
    allowShortSha,
  });
  assert.deepEqual(
    unpackedMeta,
    downloadedMeta,
    'Unpacked build-meta.json does not match downloaded artifact build-meta.json (possible rebuild drift).',
  );

  for (const relPath of [
    'scripts/setup-lock.mjs',
    'scripts/runtime-manager.mjs',
    'scripts/runtime-manifest.json',
    'THIRD-PARTY-NOTICES.txt',
  ]) {
    assertRegularFile(path.join(path.resolve(unpackedAppDir), relPath), `Unpacked ${relPath}`);
  }

  return {
    ok: true,
    action: 'verify-unpacked',
    target: expectedTarget,
    version: expectedVersion,
    buildSha: unpackedMeta.buildSha,
    candidateId: unpackedMeta.candidateId,
  };
}

export async function evaluateQualificationGate({
  qualificationScope,
  expectedTargets,
  expectedSha,
  buildResult,
  cleanMachineResult,
  cleanMachineEnabled = true,
  artifactsRoot,
  expectedVersion = '1.0.0',
  allowShortSha = false,
}) {
  const normalizedScope = String(qualificationScope ?? '').trim();
  if (!VALID_QUALIFICATION_SCOPES.has(normalizedScope)) {
    throw new Error(
      `Invalid qualificationScope "${qualificationScope}". Expected one of: ${Array.from(VALID_QUALIFICATION_SCOPES).join(', ')}.`,
    );
  }

  const rawTargets = Array.isArray(expectedTargets)
    ? expectedTargets
    : String(expectedTargets ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
  if (rawTargets.length === 0) {
    throw new Error('expectedTargets must contain at least one canonical target.');
  }
  const seenTargets = new Set();
  const normalizedTargets = [];
  for (const target of rawTargets) {
    const clean = String(target).trim();
    if (!VALID_TARGETS.has(clean)) {
      throw new Error(`Unsupported target "${target}" in expectedTargets.`);
    }
    if (seenTargets.has(clean)) {
      throw new Error(`Duplicate target "${clean}" in expectedTargets.`);
    }
    seenTargets.add(clean);
    normalizedTargets.push(clean);
  }

  const normalizedExpectedSha = String(expectedSha ?? '').trim();
  if (!normalizedExpectedSha) {
    throw new Error('expectedSha is required for qualification gate evaluation.');
  }
  if (!artifactsRoot) {
    throw new Error('artifactsRoot is required for qualification gate evaluation.');
  }

  const resolvedRoot = path.resolve(artifactsRoot);
  const normalizedBuildResult = String(buildResult ?? '').trim().toLowerCase();
  const normalizedCleanResult = String(cleanMachineResult ?? '').trim().toLowerCase();
  const cleanEnabled = Boolean(cleanMachineEnabled);

  const targets = [];
  for (const target of normalizedTargets) {
    const rcDir = path.join(resolvedRoot, `db-studio-rc-${target}`);
    const buildLogsDir = path.join(resolvedRoot, `db-studio-logs-${target}`);
    const cleanLogsDir = path.join(resolvedRoot, `db-studio-clean-bootstrap-logs-${target}`);

    const rcPresent = dirExistsWithEntries(rcDir);
    let rcVerified = false;
    let rcVerification = null;
    let rcError = null;
    if (rcPresent) {
      try {
        rcVerification = await verifyDownloadedArtifact({
          downloadDir: rcDir,
          expectedSha: normalizedExpectedSha,
          expectedTarget: target,
          expectedVersion,
          allowShortSha,
        });
        rcVerified = true;
      } catch (err) {
        rcError = err.message;
      }
    } else {
      rcError = `Missing verified upstream RC artifact db-studio-rc-${target}`;
    }

    const hasBuildLogsDir = regularDirExists(buildLogsDir);
    const runtimeReport = readRegularJsonFile(path.join(buildLogsDir, `runtime-verification-${target}.json`));
    const failureSummary = readRegularJsonFile(
      path.join(buildLogsDir, `runtime-diagnostics-${target}`, 'failure-summary.json'),
    );

    const hasCleanLogsDir = regularDirExists(cleanLogsDir);
    const downloadedStatusFile = readRegularJsonFile(
      path.join(cleanLogsDir, `downloaded-artifact-${target}.json`),
    );
    const downloadedArtifactStatus = downloadedStatusFile.ok
      ? (downloadedStatusFile.data?.status ?? null)
      : null;
    const cleanDownloadBlocked = downloadedArtifactStatus === 'BLOCKED';

    const cleanReports = REQUIRED_CLEAN_REPORTS[target].map((fileName) => {
      const parsed = readRegularJsonFile(path.join(cleanLogsDir, fileName));
      return {
        file: fileName,
        exists: parsed.exists,
        ok: Boolean(parsed.ok && parsed.data?.ok === true),
        error: parsed.ok
          ? parsed.data?.ok === true
            ? null
            : 'report ok !== true'
          : parsed.error,
      };
    });
    const cleanVerified = cleanReports.every((report) => report.ok);

    let status;
    let buildStatus;
    let cleanMachineStatus;
    const notes = [];

    if (rcVerified && (!cleanEnabled || cleanVerified)) {
      buildStatus = 'VERIFIED';
      if (cleanEnabled) {
        status = 'QUALIFIED';
        cleanMachineStatus = 'VERIFIED';
      } else {
        status = 'BUILD_ONLY_DIAGNOSTIC_OK';
        cleanMachineStatus = 'SKIPPED_BY_CONFIG';
        notes.push('clean-machine-bootstrap disabled via workflow_dispatch');
      }
    } else if (!rcVerified) {
      cleanMachineStatus = cleanEnabled ? 'BLOCKED' : 'SKIPPED_BY_CONFIG';
      if (rcPresent) {
        status = 'FAILED';
        buildStatus = 'FAILED';
        notes.push(`RC verification failed: ${rcError}`);
      } else if (normalizedBuildResult === 'cancelled' && !hasBuildLogsDir) {
        status = 'CANCELLED_NOT_QUALIFIED';
        buildStatus = 'CANCELLED';
        notes.push('No RC artifact and no build logs (upstream build-and-verify cancelled)');
      } else if (hasBuildLogsDir) {
        status = 'FAILED';
        buildStatus = 'FAILED';
        notes.push(
          failureSummary.exists
            ? 'Build/runtime failed (runtime failure-summary.json captured)'
            : 'Build/verify failed before RC upload',
        );
      } else {
        status = 'CANCELLED_OR_INCOMPLETE';
        buildStatus = 'CANCELLED_OR_INCOMPLETE';
        notes.push('Missing both RC artifact and build logs');
      }
      if (cleanDownloadBlocked) {
        notes.push('clean-machine reported BLOCKED (UPSTREAM_VERIFIED_RC_MISSING)');
      }
    } else {
      buildStatus = 'VERIFIED';
      if (normalizedCleanResult === 'cancelled' && !hasCleanLogsDir) {
        status = 'CANCELLED_NOT_QUALIFIED';
        cleanMachineStatus = 'CANCELLED';
        notes.push('RC verified, but clean-machine-bootstrap cancelled before uploading logs');
      } else {
        status = 'FAILED';
        cleanMachineStatus = cleanDownloadBlocked ? 'BLOCKED' : 'FAILED';
        const failedReports = cleanReports
          .filter((r) => !r.ok)
          .map((r) => `${r.file} (${r.error})`);
        notes.push(`Clean-machine verification incomplete/failed: ${failedReports.join(', ')}`);
      }
    }

    targets.push({
      target,
      status,
      buildStatus,
      cleanMachineStatus,
      rcPresent,
      rcVerified,
      rcBuildSha: rcVerification?.buildSha ?? null,
      rcSha256: rcVerification?.sha256 ?? null,
      rcArchiveName: rcVerification?.archiveName ?? null,
      rcError,
      hasBuildLogsDir,
      hasRuntimeVerificationReport: runtimeReport.exists,
      runtimeVerificationOk: runtimeReport.ok ? Boolean(runtimeReport.data?.ok === true) : null,
      hasFailureSummary: failureSummary.exists,
      hasCleanLogsDir,
      downloadedArtifactStatus,
      cleanDownloadBlocked,
      cleanVerified,
      cleanReports,
      notes,
    });
  }

  const canonicalTargets = CANONICAL_TARGETS.map((entry) => entry.target);
  const hasAllCanonicalTargets =
    normalizedTargets.length === canonicalTargets.length &&
    canonicalTargets.every((target) => seenTargets.has(target));

  const reasons = [];
  if (normalizedScope === 'full-release-matrix' && !hasAllCanonicalTargets) {
    reasons.push(
      `full-release-matrix requires all 3 canonical targets (${canonicalTargets.join(', ')}), got (${normalizedTargets.join(', ')})`,
    );
  }
  if (normalizedScope === 'full-release-matrix' && !cleanEnabled) {
    reasons.push('full-release-matrix requires clean-machine-bootstrap to be enabled');
  }
  if (normalizedBuildResult !== 'success') {
    reasons.push(`build-and-verify result is "${normalizedBuildResult || 'unknown'}" (must be "success")`);
  }
  if (cleanEnabled && normalizedCleanResult !== 'success') {
    reasons.push(
      `clean-machine-bootstrap result is "${normalizedCleanResult || 'unknown'}" (must be "success")`,
    );
  }
  for (const entry of targets) {
    if (cleanEnabled && entry.status !== 'QUALIFIED') {
      reasons.push(`target ${entry.target} is ${entry.status} (clean-machine: ${entry.cleanMachineStatus})`);
    } else if (!cleanEnabled && !entry.rcVerified) {
      reasons.push(`target ${entry.target} RC is not verified (${entry.status})`);
    }
  }

  const allTargetsPassed =
    reasons.length === 0 &&
    normalizedBuildResult === 'success' &&
    (cleanEnabled
      ? normalizedCleanResult === 'success' && targets.every((entry) => entry.status === 'QUALIFIED')
      : normalizedScope !== 'full-release-matrix' && targets.every((entry) => entry.rcVerified));

  const fullCrossPlatformQualification =
    normalizedScope === 'full-release-matrix' && allTargetsPassed && hasAllCanonicalTargets;

  let verdict;
  if (allTargetsPassed) {
    if (fullCrossPlatformQualification) {
      verdict = 'FULL_CROSS_PLATFORM_QUALIFIED';
    } else if (normalizedScope === 'windows-diagnostic-only') {
      verdict = 'WINDOWS_DIAGNOSTIC_ONLY_PASS_NOT_FULL_RELEASE';
    } else {
      verdict = 'TARGETED_DIAGNOSTIC_ONLY_PASS_NOT_FULL_RELEASE';
    }
  } else if (normalizedScope === 'windows-diagnostic-only') {
    verdict = 'WINDOWS_DIAGNOSTIC_FAILED_OR_BLOCKED_OR_CANCELLED';
  } else if (normalizedScope === 'targeted-diagnostic-only') {
    verdict = 'TARGETED_DIAGNOSTIC_FAILED_OR_BLOCKED_OR_CANCELLED';
  } else {
    verdict = 'FULL_MATRIX_FAILED_OR_BLOCKED_OR_CANCELLED';
  }

  return {
    ok: allTargetsPassed,
    action: 'gate',
    verdict,
    qualificationScope: normalizedScope,
    allTargetsPassed,
    fullCrossPlatformQualification,
    expectedTargets: normalizedTargets,
    expectedSha: normalizedExpectedSha,
    expectedVersion,
    buildResult: normalizedBuildResult,
    cleanMachineResult: normalizedCleanResult,
    cleanMachineEnabled: cleanEnabled,
    targets,
    reasons,
  };
}

export function formatQualificationGateMarkdown(summary) {
  const lines = [
    `## DB Studio CI Qualification Gate — \`${summary.verdict}\``,
    '',
    `- **Gate OK**: \`${summary.ok}\``,
    `- **Qualification Scope**: \`${summary.qualificationScope}\``,
    `- **Full Cross-Platform Qualification**: \`${summary.fullCrossPlatformQualification}\``,
    `- **Expected Source SHA**: \`${summary.expectedSha}\``,
    `- **Job Results**: \`build-and-verify=${summary.buildResult || 'unknown'}\`, \`clean-machine-bootstrap=${summary.cleanMachineResult || 'unknown'}\` (enabled: \`${summary.cleanMachineEnabled}\`)`,
  ];
  if (!summary.fullCrossPlatformQualification) {
    lines.push(
      '- **Release Note**: This run does **NOT** establish full 3-OS cross-platform release qualification.',
    );
  }
  lines.push(
    '',
    '| Target | Status | Build / RC | Clean-Machine | Build Logs | Notes |',
    '| --- | --- | --- | --- | --- | --- |',
  );
  for (const t of summary.targets) {
    const logInfo = t.hasBuildLogsDir
      ? t.hasFailureSummary
        ? 'yes (`failure-summary.json`)'
        : t.hasRuntimeVerificationReport
          ? `yes (runtime ok=${t.runtimeVerificationOk})`
          : 'yes'
      : 'no';
    const notesText = (t.notes.length > 0 ? t.notes.join('; ') : 'ok')
      .replace(/\r?\n+/g, ' ')
      .replace(/\|/g, '\\|');
    lines.push(
      `| \`${t.target}\` | \`${t.status}\` | \`${t.buildStatus}\` (rcVerified=${t.rcVerified}) | \`${t.cleanMachineStatus}\` | ${logInfo} | ${notesText} |`,
    );
  }
  if (summary.reasons.length > 0) {
    lines.push('', '### Gate Blockers', '');
    for (const reason of summary.reasons) {
      lines.push(`- ${reason}`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

function parseCliFlags(args) {
  const flags = {};
  for (let i = 0; i < args.length; i += 1) {
    const key = args[i];
    if (!key.startsWith('--')) {
      throw new Error(`Unexpected positional argument "${key}".`);
    }
    const name = key.slice(2);
    if (name === 'allow-short-sha') {
      flags.allowShortSha = true;
      continue;
    }
    const val = args[++i];
    if (val === undefined) {
      throw new Error(`Missing value for flag --${name}.`);
    }
    flags[name] = val;
  }
  return flags;
}

async function main() {
  const [subcommand, ...rest] = process.argv.slice(2);
  const flags = parseCliFlags(rest);
  let output;
  if (subcommand === 'matrix') {
    output = expandTargetMatrix(flags['target-filter'] ?? 'all');
  } else if (subcommand === 'plan') {
    output = resolveCiExecutionPlan({
      eventName: flags['event-name'] ?? 'push',
      refName: flags['ref-name'] ?? '',
      inputTargetFilter: flags['target-filter'] ?? '',
      inputRunCleanMachine: flags['run-clean-machine'] ?? 'true',
      inputStartupIterations: flags['startup-iterations'] ?? '',
    });
  } else if (subcommand === 'stage') {
    output = await stageArtifact({
      archivePath: flags.archive,
      unpackedDir: flags['unpacked-dir'],
      stageDir: flags['stage-dir'],
      expectedSha: flags['expected-sha'],
      expectedTarget: flags['expected-target'],
      expectedVersion: flags['expected-version'] ?? '1.0.0',
      allowShortSha: Boolean(flags.allowShortSha),
    });
  } else if (subcommand === 'verify-downloaded') {
    output = await verifyDownloadedArtifact({
      downloadDir: flags['download-dir'],
      expectedSha: flags['expected-sha'],
      expectedTarget: flags['expected-target'],
      expectedVersion: flags['expected-version'] ?? '1.0.0',
      allowShortSha: Boolean(flags.allowShortSha),
      statusJsonPath: flags['status-json'] ?? null,
    });
  } else if (subcommand === 'verify-unpacked') {
    output = verifyUnpackedArtifact({
      downloadDir: flags['download-dir'],
      unpackedAppDir: flags['unpacked-app-dir'],
      expectedSha: flags['expected-sha'],
      expectedTarget: flags['expected-target'],
      expectedVersion: flags['expected-version'] ?? '1.0.0',
      allowShortSha: Boolean(flags.allowShortSha),
    });
  } else if (subcommand === 'gate') {
    output = await evaluateQualificationGate({
      qualificationScope: flags['qualification-scope'],
      expectedTargets: flags['expected-targets'],
      expectedSha: flags['expected-sha'],
      buildResult: flags['build-result'],
      cleanMachineResult: flags['clean-machine-result'],
      cleanMachineEnabled: parseStrictBoolean(flags['clean-machine-enabled'], true, 'clean-machine-enabled'),
      artifactsRoot: flags['artifacts-root'],
      expectedVersion: flags['expected-version'] ?? '1.0.0',
      allowShortSha: Boolean(flags.allowShortSha),
    });
    if (flags['report-json']) {
      writeJsonFileSafe(flags['report-json'], output);
    }
    if (flags['step-summary']) {
      const summaryPath = path.resolve(flags['step-summary']);
      fs.mkdirSync(path.dirname(summaryPath), { recursive: true });
      fs.appendFileSync(summaryPath, formatQualificationGateMarkdown(output), 'utf8');
    }
    console.log(JSON.stringify(output));
    if (!output.ok) {
      console.error(
        `[verify-ci-artifact] GATE FAILED (${output.verdict}): ${output.reasons.join(' | ')}`,
      );
      process.exit(1);
    }
    return;
  } else {
    throw new Error('Usage: node scripts/verify-ci-artifact.mjs <matrix|plan|stage|verify-downloaded|verify-unpacked|gate> ...');
  }
  console.log(JSON.stringify(output));
}

const isEntrypoint =
  process.argv[1] &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  main().catch((err) => {
    console.error(`[verify-ci-artifact] FAILED: ${err.message}`);
    process.exit(1);
  });
}
