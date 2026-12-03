import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const RELEASE_VERSION = '0.1.0';

function parseArgs(argv) {
  let dir = path.join(os.homedir(), 'Desktop', `DB-Studio-v${RELEASE_VERSION}-Release`);
  for (const arg of argv) {
    if (arg.startsWith('--dir=')) {
      dir = path.resolve(arg.slice('--dir='.length));
    }
  }
  return { dir };
}

function findPythonBinary() {
  for (const bin of [
    process.env.DBSTUDIO_PYTHON,
    '/opt/miniconda3/bin/python3',
    '/opt/anaconda3/bin/python3',
    'python3',
    'python',
  ].filter(Boolean)) {
    try {
      execFileSync(bin, ['-c', 'import zipfile'], { stdio: 'ignore' });
      return bin;
    } catch {
      // Next
    }
  }
  throw new Error('Python 3 with zipfile is required for release artifact audit.');
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.allocUnsafe(1024 * 1024);
  try {
    let n = 0;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function inspectZip(pythonBin, zipPath) {
  const pyCode = `
import json, re, sys, zipfile
zip_path = sys.argv[1]
forbidden_path_re = re.compile(r'(^|/)(?:\\.git|node_modules|materials|_extracted|src|server|tests|docs)(?:/|$)|\\.(?:pdf|docx?|xlsx?|sqlite|dbstudio|log|env|pem|key)$|\\.(?:png|jpe?g)$', re.I)
forbidden_text_re = re.compile(r'/Users/huy|ghp_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|AIza[A-Za-z0-9_-]{10,}|sk-[A-Za-z0-9]{16,}')
entries = []
forbidden_hits = []
secret_hits = []
with zipfile.ZipFile(zip_path, "r") as zf:
    bad = zf.testzip()
    if bad is not None:
        raise RuntimeError(f"Corrupt ZIP entry: {bad}")
    for info in zf.infolist():
        name = info.filename
        perm = (info.external_attr >> 16) & 0o777
        entries.append({"name": name, "size": info.file_size, "perm": oct(perm)})
        if forbidden_path_re.search(name):
            forbidden_hits.append(name)
        # Scan text files for personal paths or tokens
        if not info.is_dir() and name.endswith((".html", ".js", ".mjs", ".css", ".json", ".md", ".txt", ".bat", ".command", ".sh")):
            data = zf.read(name).decode("utf-8", errors="ignore")
            if forbidden_text_re.search(data):
                secret_hits.append(name)
print(json.dumps({"entries": entries, "forbidden": forbidden_hits, "secrets": secret_hits}))
`;
  const raw = execFileSync(pythonBin, ['-c', pyCode, zipPath], {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  return JSON.parse(raw);
}

function main() {
  const { dir } = parseArgs(process.argv.slice(2));
  const manifestPath = path.join(dir, 'release-manifest.json');
  const shasumsPath = path.join(dir, 'SHA256SUMS.txt');

  if (!fs.existsSync(manifestPath) || !fs.existsSync(shasumsPath)) {
    throw new Error(`Missing release-manifest.json or SHA256SUMS.txt in ${dir}`);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const shasumLines = fs
    .readFileSync(shasumsPath, 'utf8')
    .trim()
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  const shasumMap = new Map();
  for (const line of shasumLines) {
    const m = /^([a-f0-9]{64})\s+(.+)$/.exec(line);
    if (!m) throw new Error(`Malformed SHA256SUMS line: ${line}`);
    shasumMap.set(m[2], m[1]);
  }

  const pythonBin = findPythonBinary();
  const auditReport = [];

  for (const art of manifest.artifacts) {
    const zipPath = path.join(dir, art.fileName);
    if (!fs.existsSync(zipPath)) {
      throw new Error(`Missing ZIP artifact: ${zipPath}`);
    }
    const actualSha = sha256File(zipPath);
    if (actualSha !== art.sha256 || shasumMap.get(art.fileName) !== actualSha) {
      throw new Error(`SHA-256 mismatch for ${art.fileName}`);
    }

    const inspection = inspectZip(pythonBin, zipPath);
    if (inspection.forbidden.length > 0) {
      throw new Error(
        `Forbidden paths in ${art.fileName}: ${inspection.forbidden.join(', ')}`,
      );
    }
    if (inspection.secrets.length > 0) {
      throw new Error(
        `Sensitive paths or secret patterns in ${art.fileName}: ${inspection.secrets.join(', ')}`,
      );
    }

    const entryNames = inspection.entries.map((e) => e.name);
    const prefix = `DB-Studio-v${RELEASE_VERSION}-${art.target}/`;
    const required = [
      `${prefix}VERSION`,
      `${prefix}README.md`,
      `${prefix}RELEASE_NOTES.md`,
      `${prefix}THIRD_PARTY_NOTICES.txt`,
      `${prefix}runtime/NODE_LICENSE.txt`,
      `${prefix}app/data-service.mjs`,
      `${prefix}app/serve-web.mjs`,
      `${prefix}app/launcher.mjs`,
      `${prefix}app/known-content-ids.json`,
      `${prefix}app/release.json`,
      `${prefix}dist/index.html`,
      art.target === 'windows-x64'
        ? `${prefix}Start-DB-Studio.bat`
        : art.target.startsWith('macos-')
          ? `${prefix}Start-DB-Studio.command`
          : `${prefix}Start-DB-Studio.sh`,
      art.target === 'windows-x64'
        ? `${prefix}runtime/node.exe`
        : `${prefix}runtime/node`,
    ];

    for (const reqPath of required) {
      if (!entryNames.includes(reqPath)) {
        throw new Error(`Missing required file in ${art.fileName}: ${reqPath}`);
      }
    }

    // Verify POSIX executable bits inside macOS and Linux ZIPs
    if (art.target !== 'windows-x64') {
      const execTargets = [
        `${prefix}runtime/node`,
        art.target.startsWith('macos-')
          ? `${prefix}Start-DB-Studio.command`
          : `${prefix}Start-DB-Studio.sh`,
      ];
      for (const execName of execTargets) {
        const found = inspection.entries.find((e) => e.name === execName);
        if (!found || found.perm !== '0o755') {
          throw new Error(
            `Expected 0o755 permission for ${execName} in ${art.fileName}, got ${found?.perm}`,
          );
        }
      }
    }

    auditReport.push({
      fileName: art.fileName,
      sizeBytes: art.sizeBytes,
      sizeMiB: art.sizeMiB,
      sha256: actualSha,
      entryCount: inspection.entries.length,
      forbiddenCount: 0,
      secretHitCount: 0,
    });
    console.log(
      `[Audit] PASS ${art.fileName}: ${inspection.entries.length} entries, ${art.sizeMiB} MiB, sha256=${actualSha.slice(0, 12)}...`,
    );
  }

  fs.writeFileSync(
    path.join(dir, 'artifact-audit.json'),
    JSON.stringify({ auditedAt: new Date().toISOString(), results: auditReport }, null, 2),
    'utf8',
  );
  console.log('[Audit] All release artifacts passed security & integrity audit.');
}

main();
