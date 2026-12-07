import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const targetDir = path.resolve(process.argv[2] || '/private/tmp/dbstudio-v1.0.0-clean-staging-r4');
const candidateBranch = process.argv[3] || 'release/v1.0.0-candidate-r4';
const outDir = path.resolve(
  process.argv[4] || path.join(root, '_extracted', 'handover-v1.0.0-r4'),
);
const publicParent = '2a723e264a9fc76184afbf26f89af119f6e8b5e8';

const ALLOWLIST = [
  '.env.example',
  '.gitattributes',
  '.github/workflows/release-matrix-ci.yml',
  '.gitignore',
  'AGENTS.md',
  'README.md',
  'README-RELEASE.md',
  'RELEASE-NOTES-v0.2.0.md',
  'RELEASE-NOTES-v1.0.0.md',
  'START-DB-STUDIO.cmd',
  'START-DB-STUDIO.command',
  'START-DB-STUDIO.sh',
  'eslint.config.js',
  'index.html',
  'package-lock.json',
  'package.json',
  'tsconfig.json',
  'vite.config.ts',
  'vitest.config.ts',
  'vitest.mysql.config.ts',
  'bundled-docs',
  'data',
  'docs/MATERIAL_INVENTORY.md',
  'docs/PROGRESS.md',
  'docs/SPEC.md',
  'docs/exports/phase3.4b2',
  'scripts',
  'server',
  'shared',
  'src',
  'tests',
];

const headSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
fs.rmSync(targetDir, { recursive: true, force: true });
execFileSync('git', ['clone', '--branch', 'main', '--single-branch', root, targetDir], { stdio: 'inherit' });
const clonedSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: targetDir, encoding: 'utf8' }).trim();
if (clonedSha !== publicParent) {
  throw new Error(`Expected public main ${publicParent}, got ${clonedSha}`);
}
execFileSync('git', ['checkout', '-b', candidateBranch], { cwd: targetDir, stdio: 'inherit' });

// Clean working tree except .git
for (const entry of fs.readdirSync(targetDir)) {
  if (entry !== '.git') fs.rmSync(path.join(targetDir, entry), { recursive: true, force: true });
}

// Extract strictly from committed HEAD via git archive (zero shell expansion)
const tarPath = path.join(targetDir, '.git', 'allowlist.tar');
execFileSync('git', ['archive', '--format=tar', `-o`, tarPath, headSha, '--', ...ALLOWLIST], { cwd: root });
execFileSync('tar', ['-xf', tarPath, '-C', targetDir]);
fs.rmSync(tarPath, { force: true });

execFileSync('git', ['add', '-A'], { cwd: targetDir });
execFileSync(
  'git',
  ['commit', '-m', `release: DB Studio v1.0.0 Complete Exam Edition (deterministic clean snapshot: ${candidateBranch})`],
  {
    cwd: targetDir,
    stdio: 'inherit',
  },
);
const candidateSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: targetDir, encoding: 'utf8' }).trim();

// Verify 0-byte diff on critical trees
for (const tree of ['data/questions', 'data/sql', 'data/knowledge', 'src', 'tests', 'server', 'shared']) {
  const diff = execFileSync('git', ['diff', headSha, '--', tree], { cwd: root, encoding: 'utf8' });
  if (diff.trim()) throw new Error(`Unexpected diff in ${tree}`);
}

const manifest = [];
function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git' || e.name === 'node_modules') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full);
    else {
      const sha256 = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
      manifest.push({ path: path.relative(targetDir, full), sha256 });
    }
  }
}
walk(targetDir);

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'source-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
fs.writeFileSync(
  path.join(outDir, 'build-provenance.json'),
  JSON.stringify(
    {
      devHeadSha: headSha,
      publicParentSha: publicParent,
      candidateSha,
      candidateBranch,
      filesCount: manifest.length,
      diffExplanation:
        'candidateSha is a clean deterministic squashed snapshot branched directly from public main (2a723e2...) containing only the audited ALLOWLIST extracted via git archive from devHeadSha (feature/sql-lab), excluding feature-branch scratch commits and keeping dev tree hashes 0-byte identical.',
    },
    null,
    2,
  ) + '\n',
);
console.log(`Clean snapshot ready: ${candidateBranch} @ ${candidateSha} (${manifest.length} files) -> ${outDir}`);
