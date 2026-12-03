import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

export const RELEASE_VERSION = '0.1.0';
export const EDITION_NAME = 'DB Studio — GK2 Edition';
export const NODE_VERSION = '24.22.3';

export const NODE_TARGETS = [
  {
    id: 'windows-x64',
    os: 'win32',
    arch: 'x64',
    archiveName: `node-v${NODE_VERSION}-win-x64.zip`,
    archiveFormat: 'zip',
    archiveUrl: `https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-win-x64.zip`,
    sha256: 'e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f',
    innerDir: `node-v${NODE_VERSION}-win-x64`,
    innerNodePath: 'node.exe',
    innerLicensePath: 'LICENSE',
    targetNodeRel: 'runtime/node.exe',
    launcherSrc: 'Start-DB-Studio.bat',
    launcherDest: 'Start-DB-Studio.bat',
    isPosixExec: false,
  },
  {
    id: 'macos-arm64',
    os: 'darwin',
    arch: 'arm64',
    archiveName: `node-v${NODE_VERSION}-darwin-arm64.tar.gz`,
    archiveFormat: 'tar.gz',
    archiveUrl: `https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-darwin-arm64.tar.gz`,
    sha256: 'ff6e17d4874b76d272212b908cc020d6e815fba5a6c7eaaa06add725840307fd',
    innerDir: `node-v${NODE_VERSION}-darwin-arm64`,
    innerNodePath: 'bin/node',
    innerLicensePath: 'LICENSE',
    targetNodeRel: 'runtime/node',
    launcherSrc: 'Start-DB-Studio.command',
    launcherDest: 'Start-DB-Studio.command',
    isPosixExec: true,
  },
  {
    id: 'macos-x64',
    os: 'darwin',
    arch: 'x64',
    archiveName: `node-v${NODE_VERSION}-darwin-x64.tar.gz`,
    archiveFormat: 'tar.gz',
    archiveUrl: `https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-darwin-x64.tar.gz`,
    sha256: '977614af0504c81045e7fd85596dbca0e5f951b96681516dadafedcca8c447f7',
    innerDir: `node-v${NODE_VERSION}-darwin-x64`,
    innerNodePath: 'bin/node',
    innerLicensePath: 'LICENSE',
    targetNodeRel: 'runtime/node',
    launcherSrc: 'Start-DB-Studio.command',
    launcherDest: 'Start-DB-Studio.command',
    isPosixExec: true,
  },
  {
    id: 'linux-x64',
    os: 'linux',
    arch: 'x64',
    archiveName: `node-v${NODE_VERSION}-linux-x64.tar.xz`,
    archiveFormat: 'tar.xz',
    archiveUrl: `https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz`,
    sha256: '4f2b175a6d53a5c617a80dba2676238a0688cef28c6da4eba35c7d844e66fcfb',
    innerDir: `node-v${NODE_VERSION}-linux-x64`,
    innerNodePath: 'bin/node',
    innerLicensePath: 'LICENSE',
    targetNodeRel: 'runtime/node',
    launcherSrc: 'Start-DB-Studio.sh',
    launcherDest: 'Start-DB-Studio.sh',
    isPosixExec: true,
  },
];

function parseCliArgs(argv) {
  const args = {
    targets: NODE_TARGETS.map((t) => t.id),
    outDir: path.join(os.homedir(), 'Desktop', `DB-Studio-v${RELEASE_VERSION}-Release`),
    skipFrontendBuild: false,
    updateRepo: 'StayCooI/DB-Studio',
  };
  for (const arg of argv) {
    if (arg.startsWith('--targets=')) {
      args.targets = arg
        .slice('--targets='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg.startsWith('--out-dir=')) {
      args.outDir = path.resolve(arg.slice('--out-dir='.length));
    } else if (arg === '--skip-frontend-build') {
      args.skipFrontendBuild = true;
    } else if (arg.startsWith('--update-repo=')) {
      args.updateRepo = arg.slice('--update-repo='.length).trim() || null;
    }
  }
  return args;
}

function findPythonBinary() {
  const candidates = [
    process.env.DBSTUDIO_PYTHON,
    '/opt/miniconda3/bin/python3',
    '/opt/anaconda3/bin/python3',
    'python3',
    'python',
  ].filter(Boolean);

  for (const bin of candidates) {
    try {
      execFileSync(bin, ['-c', 'import tarfile, zipfile, lzma, hashlib'], {
        stdio: 'ignore',
      });
      return bin;
    } catch {
      // Try next
    }
  }
  throw new Error('Could not find a Python 3 binary with tarfile/zipfile/lzma support.');
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.allocUnsafe(1024 * 1024);
  try {
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

async function downloadFile(url, destPath) {
  const res = await fetch(url, {
    headers: { 'User-Agent': `DB-Studio-Release-Builder/${RELEASE_VERSION}` },
  });
  if (!res.ok) {
    throw new Error(`Download failed (${res.status}) for ${url}`);
  }
  const tmpPath = `${destPath}.part`;
  const arrayBuf = await res.arrayBuffer();
  fs.writeFileSync(tmpPath, Buffer.from(arrayBuf));
  fs.renameSync(tmpPath, destPath);
}

async function ensureVerifiedNodeArchive(target, cacheDir) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const archivePath = path.join(cacheDir, target.archiveName);

  if (fs.existsSync(archivePath)) {
    const existingSha = sha256File(archivePath);
    if (existingSha === target.sha256) {
      console.log(`[Release] Cache hit & SHA-256 verified: ${target.archiveName}`);
      return archivePath;
    }
    console.warn(`[Release] Cached ${target.archiveName} failed SHA-256 check, re-downloading...`);
    fs.unlinkSync(archivePath);
  }

  console.log(`[Release] Downloading ${target.archiveUrl} ...`);
  await downloadFile(target.archiveUrl, archivePath);
  const actualSha = sha256File(archivePath);
  if (actualSha !== target.sha256) {
    fs.unlinkSync(archivePath);
    throw new Error(
      `SHA-256 mismatch for ${target.archiveName}: expected ${target.sha256}, got ${actualSha}`,
    );
  }
  console.log(`[Release] SHA-256 verified: ${target.archiveName} (${actualSha})`);
  return archivePath;
}

function extractNodeBinaryAndLicense(pythonBin, archivePath, target, stageRoot) {
  const pyCode = `
import os, sys, tarfile, zipfile
archive_path, fmt, inner_dir, node_rel, lic_rel, out_node, out_lic = sys.argv[1:]
os.makedirs(os.path.dirname(out_node), exist_ok=True)
node_member = f"{inner_dir}/{node_rel}"
lic_member = f"{inner_dir}/{lic_rel}"
if fmt == "zip":
    with zipfile.ZipFile(archive_path, "r") as zf:
        with zf.open(node_member) as src, open(out_node, "wb") as dst:
            dst.write(src.read())
        with zf.open(lic_member) as src, open(out_lic, "wb") as dst:
            dst.write(src.read())
else:
    mode = "r:gz" if fmt == "tar.gz" else "r:xz"
    with tarfile.open(archive_path, mode) as tf:
        n_f = tf.extractfile(node_member)
        l_f = tf.extractfile(lic_member)
        assert n_f is not None and l_f is not None
        with open(out_node, "wb") as dst:
            dst.write(n_f.read())
        with open(out_lic, "wb") as dst:
            dst.write(l_f.read())
`;
  const outNode = path.join(stageRoot, target.targetNodeRel);
  const outLic = path.join(stageRoot, 'runtime', 'NODE_LICENSE.txt');
  execFileSync(
    pythonBin,
    [
      '-c',
      pyCode,
      archivePath,
      target.archiveFormat,
      target.innerDir,
      target.innerNodePath,
      target.innerLicensePath,
      outNode,
      outLic,
    ],
    { stdio: 'inherit' },
  );
  if (target.isPosixExec) {
    fs.chmodSync(outNode, 0o755);
  }
}

function collectKnownContentIds() {
  const theoryIds = new Set();
  const sqlIds = new Set();
  const lessonIds = new Set();

  const ch4IndexPath = path.join(REPO_ROOT, 'data', 'questions', 'ch4', 'index.json');
  const ch4Idx = JSON.parse(fs.readFileSync(ch4IndexPath, 'utf8'));
  for (const b of ch4Idx.batches ?? []) {
    const batchPath = path.join(REPO_ROOT, 'data', 'questions', 'ch4', b.file);
    const items = JSON.parse(fs.readFileSync(batchPath, 'utf8'));
    for (const item of items) {
      if (item.id && item.verification?.status === 'verified') {
        theoryIds.add(item.id);
      }
    }
  }

  const sqlPath = path.join(REPO_ROOT, 'data', 'sql', 'phase1-demo.json');
  if (fs.existsSync(sqlPath)) {
    const items = JSON.parse(fs.readFileSync(sqlPath, 'utf8'));
    for (const item of items) {
      if (item.id) sqlIds.add(item.id);
    }
  }

  const knIndexPath = path.join(REPO_ROOT, 'data', 'knowledge', 'ch4', 'index.json');
  const knIdx = JSON.parse(fs.readFileSync(knIndexPath, 'utf8'));
  for (const t of knIdx.topics ?? []) {
    if (t.topicId) lessonIds.add(t.topicId);
  }

  return {
    theoryQuestionIds: Array.from(theoryIds).sort(),
    sqlQuestionIds: Array.from(sqlIds).sort(),
    lessonArticleIds: Array.from(lessonIds).sort(),
  };
}

function createZipFromStage(pythonBin, stageParentDir, folderName, zipOutPath) {
  const pyCode = `
import os, sys, zipfile
parent_dir, folder_name, zip_out = sys.argv[1:]
exec_files = {"Start-DB-Studio.command", "Start-DB-Studio.sh", "runtime/node"}
base_dir = os.path.join(parent_dir, folder_name)
os.makedirs(os.path.dirname(zip_out), exist_ok=True)
with zipfile.ZipFile(zip_out, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
    for root, dirs, files in os.walk(base_dir):
        dirs[:] = sorted(d for d in dirs if d != "__pycache__")
        for fname in sorted(files):
            if fname == ".DS_Store":
                continue
            full_path = os.path.join(root, fname)
            rel_inside = os.path.relpath(full_path, base_dir).replace(os.sep, "/")
            arcname = f"{folder_name}/{rel_inside}"
            zi = zipfile.ZipInfo(arcname)
            zi.date_time = (2026, 12, 3, 0, 0, 0)
            zi.create_system = 3  # Unix permissions preserved reliably
            mode = 0o100755 if rel_inside in exec_files else 0o100644
            zi.external_attr = (mode & 0xFFFF) << 16
            with open(full_path, "rb") as f:
                zf.writestr(zi, f.read(), compress_type=zipfile.ZIP_DEFLATED)
`;
  execFileSync(pythonBin, ['-c', pyCode, stageParentDir, folderName, zipOutPath], {
    stdio: 'inherit',
  });
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const selectedTargets = NODE_TARGETS.filter((t) => args.targets.includes(t.id));
  if (selectedTargets.length === 0) {
    throw new Error(`No valid targets selected from: ${args.targets.join(', ')}`);
  }

  const pythonBin = findPythonBinary();
  const buildTempRoot = path.join(REPO_ROOT, '_extracted', 'release-build');
  const nodeCacheDir = path.join(REPO_ROOT, '_extracted', 'node-cache');
  const sharedAppDir = path.join(buildTempRoot, 'shared-app');
  const stageBaseDir = path.join(buildTempRoot, 'stage');

  fs.rmSync(buildTempRoot, { recursive: true, force: true });
  fs.mkdirSync(sharedAppDir, { recursive: true });
  fs.mkdirSync(stageBaseDir, { recursive: true });
  fs.mkdirSync(args.outDir, { recursive: true });

  // 1. Build frontend production bundle cleanly
  if (!args.skipFrontendBuild) {
    console.log('[Release] Building frontend production bundle (tsc -b && vite build)...');
    const tscBin = path.join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
    const viteBin = path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
    execFileSync(process.execPath, [tscBin, '-b'], { cwd: REPO_ROOT, stdio: 'inherit' });
    execFileSync(process.execPath, [viteBin, 'build'], { cwd: REPO_ROOT, stdio: 'inherit' });
  }

  const distDir = path.join(REPO_ROOT, 'dist');
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error('dist/index.html missing after frontend build.');
  }

  // 2. Bundle Local Data Service with esbuild (pure Node built-ins externalized)
  console.log('[Release] Bundling Local Data Service via esbuild...');
  const esbuildEntry = path.join(REPO_ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'esbuild.cmd' : 'esbuild');
  execFileSync(
    esbuildEntry,
    [
      path.join(REPO_ROOT, 'server', 'src', 'index.ts'),
      '--bundle',
      '--platform=node',
      '--format=esm',
      '--target=node24',
      '--packages=external',
      `--outfile=${path.join(sharedAppDir, 'data-service.mjs')}`,
    ],
    { cwd: REPO_ROOT, stdio: 'inherit' },
  );

  // 3. Copy web server & launcher scripts and generate known-content-ids.json + release.json
  fs.copyFileSync(
    path.join(REPO_ROOT, 'scripts', 'serve-web.mjs'),
    path.join(sharedAppDir, 'serve-web.mjs'),
  );
  fs.copyFileSync(
    path.join(REPO_ROOT, 'scripts', 'launcher.mjs'),
    path.join(sharedAppDir, 'launcher.mjs'),
  );

  const knownIds = collectKnownContentIds();
  fs.writeFileSync(
    path.join(sharedAppDir, 'known-content-ids.json'),
    JSON.stringify(knownIds, null, 2),
    'utf8',
  );

  const releaseMeta = {
    editionName: EDITION_NAME,
    version: RELEASE_VERSION,
    nodeVersion: NODE_VERSION,
    profile: 'gk2',
    updateRepo: args.updateRepo,
    builtAt: new Date().toISOString(),
  };
  fs.writeFileSync(
    path.join(sharedAppDir, 'release.json'),
    JSON.stringify(releaseMeta, null, 2),
    'utf8',
  );

  // 4. Download & verify official Node.js runtimes, stage & zip each target
  const artifacts = [];

  for (const target of selectedTargets) {
    console.log(`\n[Release] === Packaging target: ${target.id} ===`);
    const archivePath = await ensureVerifiedNodeArchive(target, nodeCacheDir);

    const folderName = `DB-Studio-v${RELEASE_VERSION}-${target.id}`;
    const targetStageDir = path.join(stageBaseDir, target.id, folderName);
    fs.mkdirSync(targetStageDir, { recursive: true });

    // Extract node binary + Node LICENSE
    extractNodeBinaryAndLicense(pythonBin, archivePath, target, targetStageDir);

    // Copy shared app + dist
    fs.cpSync(sharedAppDir, path.join(targetStageDir, 'app'), { recursive: true });
    fs.cpSync(distDir, path.join(targetStageDir, 'dist'), { recursive: true });

    // Copy launcher + docs + notices + VERSION
    const launcherDestPath = path.join(targetStageDir, target.launcherDest);
    fs.copyFileSync(
      path.join(REPO_ROOT, 'scripts', 'release-assets', target.launcherSrc),
      launcherDestPath,
    );
    if (target.isPosixExec) {
      fs.chmodSync(launcherDestPath, 0o755);
    }

    fs.writeFileSync(path.join(targetStageDir, 'VERSION'), `${RELEASE_VERSION}\n`, 'utf8');
    fs.copyFileSync(
      path.join(REPO_ROOT, 'scripts', 'release-assets', 'README-RELEASE.md'),
      path.join(targetStageDir, 'README.md'),
    );
    fs.copyFileSync(
      path.join(REPO_ROOT, 'scripts', 'release-assets', 'RELEASE_NOTES.md'),
      path.join(targetStageDir, 'RELEASE_NOTES.md'),
    );
    fs.copyFileSync(
      path.join(REPO_ROOT, 'scripts', 'release-assets', 'THIRD_PARTY_NOTICES.txt'),
      path.join(targetStageDir, 'THIRD_PARTY_NOTICES.txt'),
    );

    const zipFileName = `${folderName}.zip`;
    const zipOutPath = path.join(args.outDir, zipFileName);
    createZipFromStage(pythonBin, path.join(stageBaseDir, target.id), folderName, zipOutPath);

    const zipSha = sha256File(zipOutPath);
    const zipSize = fs.statSync(zipOutPath).size;
    artifacts.push({
      target: target.id,
      os: target.os,
      arch: target.arch,
      fileName: zipFileName,
      sizeBytes: zipSize,
      sizeMiB: Number((zipSize / (1024 * 1024)).toFixed(2)),
      sha256: zipSha,
      nodeArchive: target.archiveName,
      nodeArchiveSha256: target.sha256,
    });
    console.log(
      `[Release] Created ${zipFileName} (${(zipSize / (1024 * 1024)).toFixed(2)} MiB, sha256=${zipSha})`,
    );
  }

  // 5. Write SHA256SUMS.txt and release-manifest.json
  const shasumsText =
    artifacts.map((a) => `${a.sha256}  ${a.fileName}`).join('\n') + '\n';
  fs.writeFileSync(path.join(args.outDir, 'SHA256SUMS.txt'), shasumsText, 'utf8');

  const manifest = {
    editionName: EDITION_NAME,
    version: RELEASE_VERSION,
    nodeVersion: NODE_VERSION,
    profile: 'gk2',
    knownContentCounts: {
      theoryQuestions: knownIds.theoryQuestionIds.length,
      lessonArticles: knownIds.lessonArticleIds.length,
      sqlQuestions: knownIds.sqlQuestionIds.length,
    },
    builtAt: releaseMeta.builtAt,
    artifacts,
  };
  fs.writeFileSync(
    path.join(args.outDir, 'release-manifest.json'),
    JSON.stringify(manifest, null, 2),
    'utf8',
  );

  // 6. Run automated artifact audit
  console.log('\n[Release] Running automated artifact audit...');
  execFileSync(
    process.execPath,
    [path.join(REPO_ROOT, 'scripts', 'audit-release.mjs'), `--dir=${args.outDir}`],
    { cwd: REPO_ROOT, stdio: 'inherit' },
  );
}

main().catch((err) => {
  console.error('[Release] Build failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
