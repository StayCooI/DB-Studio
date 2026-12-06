import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const { version } = manifest;
if (version !== '1.0.0') throw new Error(`Expected package version 1.0.0, found ${version}`);

const [target = 'macos-arm64', ...extra] = process.argv.slice(2);
if (!['macos-arm64', 'windows-x64', 'linux-x64'].includes(target) || extra.length) {
  throw new Error('Cách dùng: node scripts/package-release.mjs [macos-arm64|windows-x64|linux-x64]');
}
const windows = target === 'windows-x64';
const linux = target === 'linux-x64';
const outputRoot = path.resolve(process.env.DBSTUDIO_PACKAGE_OUTPUT || path.join(root, '.release-output'));
const appDir = path.join(outputRoot, `DB-Studio-v${version}-Complete-Exam-Edition-${target}-RC`);
const archive = linux ? `${appDir}.tar.gz` : `${appDir}.zip`;
if (fs.existsSync(archive) || fs.existsSync(appDir)) throw new Error('Đường dẫn RC đã tồn tại. Chọn DBSTUDIO_PACKAGE_OUTPUT mới.');
fs.mkdirSync(outputRoot, { recursive: true });
fs.mkdirSync(appDir);

function copy(source, destination) {
  fs.cpSync(path.join(root, source), path.join(appDir, destination ?? source), {
    recursive: true,
    dereference: false,
    filter: (sourcePath) => path.basename(sourcePath) !== '.DS_Store',
  });
}

copy('dist', 'web');
copy('bundled-docs');
copy('server/src');
copy('shared');
copy('scripts/mysql-sandbox.mjs');
copy('scripts/mysql-bootstrap.mjs');
copy('scripts/runtime-manifest.json');
copy('scripts/runtime-manager.mjs');
copy('scripts/setup-wizard.mjs');
copy('scripts/setup-wizard-server.mjs');
copy('scripts/windows-prerequisites.mjs');
if (windows) {
  copy('scripts/setup-bootstrap.ps1');
  copy('scripts/windows-platform.ps1');
  copy('scripts/windows-job.cs');
} else {
  copy('scripts/runtime-manifest.env');
  copy('scripts/setup-bootstrap.sh');
  fs.chmodSync(path.join(appDir, 'scripts/setup-bootstrap.sh'), 0o755);
}
copy('scripts/release-static-server.mjs');
copy('scripts/bundled-docs-server.mjs');
copy('scripts/release-launcher.mjs');
copy('scripts/release-ports.mjs');
copy('scripts/user-data-paths.mjs');
copy('scripts/user-progress-store.mjs');
copy('scripts/user-personal-docs-store.mjs');
copy('scripts/profile-lock.mjs');
copy('scripts/setup-lock.mjs');
for (const source of [
  'exam-grade-easy.json', 'qlbongda-lab2-3.json', 'qlbongda-lab3c-4.json',
  'qlnhasach-20252.json', 'dangkyhoc-20242.json', 'restaurant-20242.json',
  'club-membership-20261.json', 'ck-20202.json', 'ck-20211.json', 'ck-20212.json',
  'sample-exams.json', 'midterm-exams.json',
]) copy(`data/sql/${source}`);
const runtime = {
  name: manifest.name, version, private: true, type: 'module',
  dependencies: { fastify: manifest.dependencies.fastify, mysql2: manifest.dependencies.mysql2 },
};
fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify(runtime, null, 2) + '\n');
copy('package-lock.json');
copy('README-RELEASE.md');
copy('RELEASE-NOTES-v1.0.0.md');
const launcherScript = windows
  ? 'START-DB-STUDIO.cmd'
  : (linux ? 'START-DB-STUDIO.sh' : 'START-DB-STUDIO.command');
copy(launcherScript);
if (!windows) {
  fs.chmodSync(path.join(appDir, launcherScript), 0o755);
}

let defaultBuildSha = 'dev-local';
try {
  const gitSha = spawnSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: root, encoding: 'utf8' });
  if (gitSha.status === 0 && gitSha.stdout.trim()) {
    defaultBuildSha = gitSha.stdout.trim();
  }
} catch {
  // fallback dev-local
}

const buildMeta = {
  app: 'db-studio',
  version,
  buildSha: process.env.DBSTUDIO_BUILD_SHA || defaultBuildSha,
  candidateId: process.env.DBSTUDIO_CANDIDATE_ID || path.basename(outputRoot),
  target,
  contentVersion: 'real-exam-mastery-278',
  storageSchemaVersion: 8,
  backupSchemaVersion: 2,
  builtAt: new Date().toISOString(),
};
fs.writeFileSync(path.join(appDir, 'build-meta.json'), JSON.stringify(buildMeta, null, 2) + '\n');

function npm(args) {
  const result = spawnSync('npm', args, { cwd: appDir, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`npm ${args[0]} failed (${result.status ?? result.signal})`);
}

// Preserve locked runner versions while pruning build and browser-only packages.
npm(['install', '--package-lock-only', '--omit=dev', '--ignore-scripts', '--no-audit']);
npm(['ci', '--omit=dev', '--ignore-scripts', '--no-audit', ...(windows ? ['--no-bin-links'] : [])]);

const lock = JSON.parse(fs.readFileSync(path.join(appDir, 'package-lock.json'), 'utf8'));
const notices = [`DB Studio v${version} — Third-party notices`, '', 'Node.js runner packages (license files in node_modules):'];
for (const [name, metadata] of Object.entries(lock.packages)) {
  if (!name.startsWith('node_modules/') || !fs.existsSync(path.join(appDir, name))) continue;
  const installed = JSON.parse(fs.readFileSync(path.join(appDir, name, 'package.json'), 'utf8'));
  if (!installed.license || installed.version !== metadata.version) throw new Error(`Review package notice for ${name}.`);
  const shippedLicense = fs.readdirSync(path.join(appDir, name)).some(file => /^(licen[cs]e|copying)(\b|_)/i.test(file));
  let source = '';
  if (!shippedLicense) {
    if (name !== 'node_modules/abstract-logging' || installed.version !== '2.0.1') {
      throw new Error(`Missing runtime license for ${name}.`);
    }
    fs.mkdirSync(path.join(appDir, 'licenses/abstract-logging'), { recursive: true });
    copy('scripts/licenses/abstract-logging-MIT.txt', 'licenses/abstract-logging/LICENSE');
    source = ' (licenses/abstract-logging/LICENSE)';
  }
  notices.push(`- ${name.slice('node_modules/'.length)} ${installed.version} — ${installed.license}${source}`);
}

notices.push('', 'Bundled browser libraries and fonts (license files in licenses/):');
for (const name of [
  '@fontsource/be-vietnam-pro', '@fontsource/jetbrains-mono', '@fontsource/lora',
  '@monaco-editor/loader', '@monaco-editor/react', 'dexie', 'dompurify', 'katex',
  'lucide-react', 'monaco-editor', 'react', 'react-dom', 'scheduler',
]) {
  const packagePath = `node_modules/${name}`;
  const installed = JSON.parse(fs.readFileSync(path.join(root, packagePath, 'package.json'), 'utf8'));
  const files = fs.readdirSync(path.join(root, packagePath)).filter(file =>
    /^(licen[cs]e|copying|(?:thirdparty)?notices?)(?:[-.].*)?$/i.test(file));
  if (!installed.license || !files.length) throw new Error(`Missing browser license for ${name}.`);
  const dest = `licenses/${name}`;
  fs.mkdirSync(path.join(appDir, dest), { recursive: true });
  for (const file of files) copy(`${packagePath}/${file}`, `${dest}/${file}`);
  notices.push(`- ${name} ${installed.version} — ${installed.license} (${dest}/)`);
}

const ofl = fs.readFileSync(path.join(root, 'node_modules/@fontsource/lora/LICENSE'), 'utf8');
const oflStart = ofl.indexOf('SIL OPEN FONT LICENSE Version 1.1');
fs.writeFileSync(path.join(appDir, 'licenses/katex/FONTS-OFL.txt'), [
  'Copyright (c) 2009–2010 Design Science, Inc. (www.mathjax.org)',
  'Copyright (c) 2014–2018 Khan Academy (www.khanacademy.org)',
  'Reserved Font Names: KaTeX_AMS, KaTeX_Caligraphic, KaTeX_Fraktur, KaTeX_Main,',
  'KaTeX_Math, KaTeX_SansSerif, KaTeX_Script, KaTeX_Size1, KaTeX_Size2,',
  'KaTeX_Size3, KaTeX_Size4, KaTeX_Typewriter.',
  '', ofl.slice(oflStart),
].join('\n'));
notices.push('- KaTeX math fonts — OFL-1.1 (licenses/katex/FONTS-OFL.txt)');
notices.push('- Node.js v24 LTS (MIT) and MySQL Community Server 8.4 (GPLv2) are not bundled in this archive;');
notices.push('  on first launch without compatible system runtimes, the guided setup downloads verified unmodified');
notices.push('  official packages directly from nodejs.org and downloads.mysql.com after explicit user consent.');
fs.writeFileSync(path.join(appDir, 'THIRD-PARTY-NOTICES.txt'), `${notices.join('\n')}\n`);

function stripAppleDouble(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.name === '.DS_Store' || entry.name.startsWith('._')) {
      fs.rmSync(full, { recursive: true, force: true });
    } else if (entry.isDirectory()) {
      stripAppleDouble(full);
    }
  }
}
stripAppleDouble(appDir);

let archiver;
if (linux) {
  archiver = spawnSync('tar', ['-czf', archive, '-C', outputRoot, path.basename(appDir)], {
    cwd: outputRoot,
    env: { ...process.env, COPYFILE_DISABLE: '1' },
    stdio: 'inherit',
  });
} else if (process.platform === 'darwin') {
  const zipFlags = ['--norsrc', '--noextattr'];
  archiver = spawnSync('ditto', ['-c', '-k', ...zipFlags, '--keepParent', appDir, archive], {
    cwd: outputRoot,
    stdio: 'inherit',
  });
} else if (process.platform === 'win32') {
  archiver = spawnSync(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-Command', `Compress-Archive -Path '${appDir}' -DestinationPath '${archive}' -Force`],
    { cwd: outputRoot, stdio: 'inherit' },
  );
} else {
  archiver = spawnSync('zip', ['-rq', archive, path.basename(appDir)], {
    cwd: outputRoot,
    stdio: 'inherit',
  });
}
if (archiver.status !== 0) throw new Error(`Could not create archive (${archiver.status ?? archiver.signal})`);
console.log(`Release candidate: ${archive}`);
