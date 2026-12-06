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
}) {
  const resolvedDownload = path.resolve(downloadDir);
  const archiveName = expectedArchiveName(expectedTarget, expectedVersion);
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

  return {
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
  } else {
    throw new Error('Usage: node scripts/verify-ci-artifact.mjs <matrix|stage|verify-downloaded|verify-unpacked> ...');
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
