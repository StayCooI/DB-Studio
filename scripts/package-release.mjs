import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const VALID_TARGETS = Object.freeze(['macos-arm64', 'windows-x64', 'linux-x64']);
const ALL_LAUNCHERS = Object.freeze({
  'macos-arm64': 'START-DB-STUDIO.command',
  'windows-x64': 'START-DB-STUDIO.cmd',
  'linux-x64': 'START-DB-STUDIO.sh',
});
const FORBIDDEN_NODE_MODULE_PACKAGES = Object.freeze([
  'vite',
  'vitest',
  'typescript',
  'eslint',
  '@eslint/js',
  'typescript-eslint',
  '@vitejs/plugin-react',
  'eslint-plugin-react-hooks',
  'fake-indexeddb',
  'playwright',
  '@playwright/test',
  'react',
  'react-dom',
  'monaco-editor',
  '@monaco-editor/react',
  'dexie',
  'dompurify',
  'katex',
  'lucide-react',
  '@fontsource/be-vietnam-pro',
  '@fontsource/jetbrains-mono',
  '@fontsource/lora',
]);
const FORBIDDEN_BINARY_EXT_RE = /\.(?:exe|dll|so|dylib|node|msi|pkg|dmg)$/i;
const FORBIDDEN_RUNTIME_BINARY_NAMES = new Set([
  'node',
  'node.exe',
  'mysqld',
  'mysqld.exe',
  'mysql',
  'mysql.exe',
]);
const SENSITIVE_FILE_RE = /^\.env(?:\..+)?$/i;

export function sanitizeDiagnosticText(text) {
  return String(text ?? '')
    .replace(/\b(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1[REDACTED]@')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(
      /(\b(?:_authToken|_auth|password|passwd|secret|token|authorization)\s*[:=]\s*)([^\s"',;]+)/gi,
      '$1[REDACTED]',
    )
    .replace(/\b(?:npm|gh[pousr])_[A-Za-z0-9]{16,}\b/g, '[REDACTED_TOKEN]');
}

export function classifySpawnResult(result) {
  if (Boolean(result) && !result.error && !result.signal && result.status === 0) {
    return { ok: true };
  }
  if (!result) {
    return {
      ok: false,
      failureKind: 'spawn_error',
      errorCode: 'ERR_EMPTY_SPAWN_RESULT',
      detail: 'Empty spawnSync result',
    };
  }
  if (result.error) {
    const code = result.error.code || 'ERR_SPAWN_FAILED';
    const msg = sanitizeDiagnosticText(result.error.message || String(result.error));
    if (code === 'ETIMEDOUT') {
      return {
        ok: false,
        failureKind: 'timeout',
        errorCode: code,
        detail: `Process timed out [code=${code}${result.signal ? `, signal=${result.signal}` : ''}]: ${msg}`,
      };
    }
    if (code === 'ENOENT') {
      return {
        ok: false,
        failureKind: 'executable_not_found',
        errorCode: code,
        detail: `Executable not found [code=${code}]: ${msg}`,
      };
    }
    return {
      ok: false,
      failureKind: 'spawn_error',
      errorCode: code,
      detail: `Spawn error [code=${code}]: ${msg}`,
    };
  }
  if (result.signal) {
    return {
      ok: false,
      failureKind: 'signal_termination',
      errorCode: `ERR_SIGNAL_${result.signal}`,
      detail: `Terminated by signal ${result.signal}`,
    };
  }
  return {
    ok: false,
    failureKind: 'non_zero_exit',
    errorCode: 'ERR_NON_ZERO_EXIT',
    detail: `Exited with non-zero status ${result.status ?? 'null'}`,
  };
}

export function runCheckedCommand({
  label,
  command,
  args,
  cwd,
  env,
  stdio = 'inherit',
  timeoutMs = 300_000,
  maxBuffer,
  encoding,
  spawnSyncImpl = spawnSync,
  extraDiag = {},
}) {
  const options = {
    cwd,
    env,
    stdio,
    shell: false,
    windowsHide: true,
    timeout: timeoutMs,
    ...(maxBuffer !== undefined ? { maxBuffer } : {}),
    ...(encoding !== undefined ? { encoding } : {}),
  };
  const result = spawnSyncImpl(command, args, options);
  const verdict = classifySpawnResult(result);
  if (!verdict.ok) {
    const safeCmd = sanitizeDiagnosticText(command);
    const safeCwd = sanitizeDiagnosticText(cwd);
    const npmCliSuffix = extraDiag.npmCliPath
      ? `, npmCli="${sanitizeDiagnosticText(extraDiag.npmCliPath)}"`
      : '';
    const err = new Error(
      `${label} failed [${verdict.failureKind}]: ${verdict.detail} (command="${safeCmd}", cwd="${safeCwd}"${npmCliSuffix})`,
    );
    err.code = verdict.errorCode;
    err.failureKind = verdict.failureKind;
    err.exitStatus = result?.status ?? null;
    err.signal = result?.signal ?? null;
    throw err;
  }
  return result;
}

export function isPathInsideRoot(childPath, rootPath, platform = process.platform) {
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  const normRoot = pathMod.resolve(rootPath);
  const normChild = pathMod.resolve(childPath);
  const cmpRoot = platform === 'win32' ? normRoot.toLowerCase() : normRoot;
  const cmpChild = platform === 'win32' ? normChild.toLowerCase() : normChild;
  const rel = pathMod.relative(cmpRoot, cmpChild);
  return rel === '' || (!rel.startsWith('..') && !pathMod.isAbsolute(rel));
}

function safeRealpath(targetPath, fsImpl) {
  if (typeof fsImpl.realpathSync !== 'function') return targetPath;
  try {
    return fsImpl.realpathSync(targetPath);
  } catch {
    return targetPath;
  }
}

function isRegularFile(targetPath, fsImpl, { nonEmpty = false } = {}) {
  try {
    const stat = fsImpl.statSync(targetPath);
    if (!stat || !stat.isFile()) return false;
    if (nonEmpty && !(stat.size > 0)) return false;
    return true;
  } catch {
    return false;
  }
}

export function pathExistsAny(targetPath, fsImpl = fs) {
  try {
    fsImpl.lstatSync(targetPath);
    return true;
  } catch (err) {
    if (err && err.code === 'ENOENT') return false;
    throw err;
  }
}

export function resolveNpmInvocation({
  platform = process.platform,
  execPath = process.execPath,
  env = process.env,
  fsImpl = fs,
  allowPosixPathFallback = platform !== 'win32',
} = {}) {
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  if (typeof execPath !== 'string' || !execPath.trim() || !isRegularFile(execPath, fsImpl)) {
    const err = new Error(
      `Executable not found: Node runtime "${sanitizeDiagnosticText(execPath)}" does not exist or is not a regular file (platform=${platform}).`,
    );
    err.code = 'ERR_NODE_EXEC_NOT_FOUND';
    err.failureKind = 'executable_not_found';
    throw err;
  }

  const realExecPath = safeRealpath(execPath, fsImpl);
  const execVariants = Array.from(new Set([execPath, realExecPath]));
  const trustedRootsSet = new Set();
  const candidatesSet = new Set();

  const addTrustedRoot = (dirPath) => {
    if (!dirPath) return;
    trustedRootsSet.add(dirPath);
    const resolvedDir = safeRealpath(dirPath, fsImpl);
    if (resolvedDir) trustedRootsSet.add(resolvedDir);
  };

  for (const variant of execVariants) {
    const execDir = pathMod.dirname(variant);
    addTrustedRoot(execDir);
    const isBinDir = pathMod.basename(execDir).toLowerCase() === 'bin';
    const prefixDir = isBinDir ? pathMod.dirname(execDir) : null;
    if (prefixDir) addTrustedRoot(prefixDir);

    if (platform === 'win32') {
      candidatesSet.add(pathMod.join(execDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'));
      if (prefixDir) {
        candidatesSet.add(pathMod.join(prefixDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'));
        candidatesSet.add(pathMod.join(prefixDir, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
      }
    } else {
      if (prefixDir) {
        candidatesSet.add(pathMod.join(prefixDir, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
        candidatesSet.add(pathMod.join(prefixDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'));
      }
      candidatesSet.add(pathMod.join(execDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'));
    }
  }

  if (typeof env?.npm_execpath === 'string' && env.npm_execpath.trim()) {
    const rawNpmExec = env.npm_execpath.trim();
    if (pathMod.basename(rawNpmExec).toLowerCase() === 'npm-cli.js') {
      candidatesSet.add(rawNpmExec);
    }
  }

  const trustedRoots = Array.from(trustedRootsSet);
  const candidates = Array.from(candidatesSet);

  for (const cand of candidates) {
    if (!isRegularFile(cand, fsImpl, { nonEmpty: true })) continue;
    const realCand = safeRealpath(cand, fsImpl);
    if (!trustedRoots.some((rootDir) => isPathInsideRoot(realCand, rootDir, platform))) {
      continue;
    }
    const pkgJsonPath = pathMod.join(pathMod.dirname(pathMod.dirname(cand)), 'package.json');
    if (!isRegularFile(pkgJsonPath, fsImpl, { nonEmpty: true })) continue;
    const realPkgJson = safeRealpath(pkgJsonPath, fsImpl);
    if (!trustedRoots.some((rootDir) => isPathInsideRoot(realPkgJson, rootDir, platform))) {
      continue;
    }
    let pkg;
    try {
      pkg = JSON.parse(fsImpl.readFileSync(pkgJsonPath, 'utf8'));
    } catch {
      continue;
    }
    if (pkg?.name !== 'npm' || typeof pkg?.version !== 'string' || !pkg.version.trim()) {
      continue;
    }
    return {
      command: execPath,
      prefixArgs: [cand],
      npmCliPath: cand,
      npmVersion: pkg.version.trim(),
      mode: 'node-npm-cli',
    };
  }

  if (platform !== 'win32' && allowPosixPathFallback) {
    const pathEntries = String(env?.PATH ?? '').split(':').filter(Boolean);
    for (const dir of pathEntries) {
      const npmBin = path.posix.join(dir, 'npm');
      if (!isRegularFile(npmBin, fsImpl)) continue;
      try {
        if (typeof fsImpl.accessSync === 'function') {
          fsImpl.accessSync(npmBin, fs.constants.X_OK);
        }
        return {
          command: npmBin,
          prefixArgs: [],
          npmCliPath: null,
          npmVersion: null,
          mode: 'posix-npm-bin',
        };
      } catch {
        // continue scanning PATH
      }
    }
  }

  const checkedList = candidates.map((c) => sanitizeDiagnosticText(c)).join(', ') || 'none';
  const err = new Error(
    `Executable not found: cannot locate a verified npm-cli.js for Node runtime "${sanitizeDiagnosticText(execPath)}" (platform=${platform}; checked: ${checkedList}).`,
  );
  err.code = 'ERR_NPM_CLI_NOT_FOUND';
  err.failureKind = 'executable_not_found';
  throw err;
}

export function getNpmPackagingCommands(target) {
  if (!VALID_TARGETS.includes(target)) {
    throw new Error(`Unsupported package target "${target}".`);
  }
  const windows = target === 'windows-x64';
  return [
    ['install', '--package-lock-only', '--omit=dev', '--ignore-scripts', '--no-audit'],
    ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', ...(windows ? ['--no-bin-links'] : [])],
  ];
}

export function runNpmCommand(
  args,
  {
    cwd,
    platform = process.platform,
    execPath = process.execPath,
    env = process.env,
    fsImpl = fs,
    spawnSyncImpl = spawnSync,
    stdio = 'inherit',
    timeoutMs = 300_000,
    allowPosixPathFallback = platform !== 'win32',
  } = {},
) {
  if (!Array.isArray(args) || args.length === 0) {
    throw new Error('runNpmCommand requires a non-empty arguments array.');
  }
  const invocation = resolveNpmInvocation({
    platform,
    execPath,
    env,
    fsImpl,
    allowPosixPathFallback,
  });
  runCheckedCommand({
    label: `npm ${args[0]}`,
    command: invocation.command,
    args: [...invocation.prefixArgs, ...args],
    cwd,
    env,
    stdio,
    timeoutMs,
    spawnSyncImpl,
    extraDiag: { npmCliPath: invocation.npmCliPath },
  });
  return { invocation };
}

export function escapePowerShellSingleQuoted(value) {
  return String(value).replace(/'/g, "''");
}

export function buildWindowsCompressArchiveInvocation(appDir, archivePath, env = process.env) {
  if (typeof appDir !== 'string' || !appDir.trim()) {
    throw new Error('appDir is required for Windows archive creation.');
  }
  if (typeof archivePath !== 'string' || !archivePath.trim()) {
    throw new Error('archivePath is required for Windows archive creation.');
  }
  const escapedSrc = escapePowerShellSingleQuoted(appDir);
  const escapedDst = escapePowerShellSingleQuoted(archivePath);
  const psScript = [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    'try {',
    `  $src = if ($env:DBSTUDIO_ARCHIVE_SRC) { $env:DBSTUDIO_ARCHIVE_SRC } else { '${escapedSrc}' }`,
    `  $dst = if ($env:DBSTUDIO_ARCHIVE_DST) { $env:DBSTUDIO_ARCHIVE_DST } else { '${escapedDst}' }`,
    '  if (-not (Test-Path -LiteralPath $src)) { throw "Archive source directory missing: $src" }',
    '  if (Test-Path -LiteralPath $dst) { throw "Archive destination already exists: $dst" }',
    '  Compress-Archive -LiteralPath $src -DestinationPath $dst -CompressionLevel Optimal',
    '  if (-not ((Test-Path -LiteralPath $dst) -and ((Get-Item -LiteralPath $dst).Length -gt 0))) { throw "Compress-Archive did not produce a non-empty archive: $dst" }',
    '} catch {',
    '  [Console]::Error.WriteLine($_.Exception.Message)',
    '  exit 1',
    '}',
  ].join('; ');
  return {
    command: 'powershell.exe',
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', psScript],
    env: {
      ...env,
      DBSTUDIO_ARCHIVE_SRC: appDir,
      DBSTUDIO_ARCHIVE_DST: archivePath,
    },
  };
}

export function listZipEntries(zipPath) {
  const fd = fs.openSync(zipPath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (stat.size < 22) {
      throw new Error(`ZIP archive "${zipPath}" is too small (${stat.size} bytes).`);
    }
    const tailLen = Math.min(stat.size, 65557);
    const tailOffset = stat.size - tailLen;
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, tailOffset);

    let eocdPos = -1;
    for (let i = tail.length - 22; i >= 0; i -= 1) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        const commentLen = tail.readUInt16LE(i + 20);
        if (i + 22 + commentLen === tail.length) {
          eocdPos = i;
          break;
        }
      }
    }
    if (eocdPos < 0) {
      throw new Error(`Invalid ZIP archive "${zipPath}": missing End of Central Directory record.`);
    }

    let cdSize = tail.readUInt32LE(eocdPos + 12);
    let cdOffset = tail.readUInt32LE(eocdPos + 16);

    if (cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      const locatorPos = eocdPos - 20;
      if (locatorPos < 0 || tail.readUInt32LE(locatorPos) !== 0x07064b50) {
        throw new Error(`Invalid Zip64 archive "${zipPath}": missing Zip64 EOCD locator.`);
      }
      const z64Offset = Number(tail.readBigUInt64LE(locatorPos + 8));
      const z64Buf = Buffer.alloc(56);
      fs.readSync(fd, z64Buf, 0, 56, z64Offset);
      if (z64Buf.readUInt32LE(0) !== 0x06064b50) {
        throw new Error(`Invalid Zip64 archive "${zipPath}": bad Zip64 EOCD signature.`);
      }
      cdSize = Number(z64Buf.readBigUInt64LE(40));
      cdOffset = Number(z64Buf.readBigUInt64LE(48));
    }

    if (cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > stat.size) {
      throw new Error(`Corrupt ZIP central directory bounds in "${zipPath}".`);
    }

    const cd = Buffer.alloc(cdSize);
    fs.readSync(fd, cd, 0, cdSize, cdOffset);
    const entries = [];
    let pos = 0;
    while (pos < cd.length) {
      if (pos + 46 > cd.length || cd.readUInt32LE(pos) !== 0x02014b50) {
        throw new Error(`Corrupt ZIP central directory header at offset ${pos} in "${zipPath}".`);
      }
      const nameLen = cd.readUInt16LE(pos + 28);
      const extraLen = cd.readUInt16LE(pos + 30);
      const commentLen = cd.readUInt16LE(pos + 32);
      const nextPos = pos + 46 + nameLen + extraLen + commentLen;
      if (nextPos > cd.length) {
        throw new Error(`Truncated ZIP central directory entry at offset ${pos} in "${zipPath}".`);
      }
      entries.push(cd.subarray(pos + 46, pos + 46 + nameLen).toString('utf8').replace(/\\/g, '/'));
      pos = nextPos;
    }
    return entries;
  } finally {
    fs.closeSync(fd);
  }
}

export function listArchiveEntries(archivePath, target) {
  if (target === 'linux-x64') {
    const resolved = path.resolve(archivePath);
    const res = runCheckedCommand({
      label: 'tar list',
      command: 'tar',
      args: ['-tzf', path.basename(resolved)],
      cwd: path.dirname(resolved),
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    });
    return String(res.stdout ?? '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }
  return listZipEntries(archivePath);
}

export function verifyStagedAppDir(appDir, target) {
  if (!VALID_TARGETS.includes(target)) {
    throw new Error(`Unsupported target "${target}" for staged directory check.`);
  }
  const expectedLauncher = ALL_LAUNCHERS[target];
  const requiredFiles = [
    'build-meta.json',
    'package.json',
    'package-lock.json',
    'THIRD-PARTY-NOTICES.txt',
    'README-RELEASE.md',
    'RELEASE-NOTES-v1.0.0.md',
    expectedLauncher,
    'web/index.html',
    'bundled-docs/manifest.json',
    'server/src/index.ts',
    'scripts/release-launcher.mjs',
    'scripts/runtime-manager.mjs',
    'scripts/runtime-manifest.json',
    'node_modules/fastify/package.json',
    'node_modules/mysql2/package.json',
  ];
  for (const rel of requiredFiles) {
    const full = path.join(appDir, rel);
    if (!isRegularFile(full, fs)) {
      throw new Error(`Staged RC missing required file: ${rel}`);
    }
  }
  for (const [otherTarget, launcherName] of Object.entries(ALL_LAUNCHERS)) {
    if (otherTarget !== target && pathExistsAny(path.join(appDir, launcherName))) {
      throw new Error(`Staged RC for ${target} must not contain foreign launcher ${launcherName}.`);
    }
  }

  if (pathExistsAny(path.join(appDir, 'runtime'))) {
    throw new Error('Staged RC must not bundle a top-level runtime/ directory.');
  }

  for (const pkgName of FORBIDDEN_NODE_MODULE_PACKAGES) {
    const pkgPath = path.join(appDir, 'node_modules', ...pkgName.split('/'));
    if (pathExistsAny(pkgPath)) {
      throw new Error(`Staged RC contains forbidden dev/browser package: node_modules/${pkgName}`);
    }
  }

  if (target === 'windows-x64' && pathExistsAny(path.join(appDir, 'node_modules', '.bin'))) {
    throw new Error('Staged Windows RC must not contain node_modules/.bin (--no-bin-links violated).');
  }

  const lock = JSON.parse(fs.readFileSync(path.join(appDir, 'package-lock.json'), 'utf8'));
  for (const [pkgKey, metadata] of Object.entries(lock.packages ?? {})) {
    if (!pkgKey.startsWith('node_modules/')) continue;
    if (metadata?.dev && pathExistsAny(path.join(appDir, pkgKey))) {
      throw new Error(`Staged RC contains devDependency from lockfile: ${pkgKey}`);
    }
  }

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const name = entry.name;
      const full = path.join(dir, name);
      const rel = path.relative(appDir, full).split(path.sep).join('/');
      if (name === '.DS_Store' || name.startsWith('._')) {
        throw new Error(`Staged RC contains AppleDouble/Finder metadata: ${rel}`);
      }
      if (SENSITIVE_FILE_RE.test(name) || name === 'user-progress.json') {
        throw new Error(`Staged RC contains forbidden sensitive file: ${rel}`);
      }
      if (entry.isDirectory()) {
        if (target === 'windows-x64' && name === '.bin' && /(?:^|\/)node_modules\/\.bin$/.test(rel)) {
          throw new Error(`Staged Windows RC contains nested node_modules/.bin: ${rel}`);
        }
        walk(full);
      } else if (entry.isFile()) {
        if (FORBIDDEN_BINARY_EXT_RE.test(name)) {
          throw new Error(`Staged RC contains unauthorized binary file: ${rel}`);
        }
        if (FORBIDDEN_RUNTIME_BINARY_NAMES.has(name.toLowerCase())) {
          throw new Error(`Staged RC contains unauthorized runtime binary: ${rel}`);
        }
      }
    }
  }
  walk(appDir);
  return { ok: true, target };
}

export function verifyCreatedArchive(archivePath, expectedRootName, target) {
  if (!VALID_TARGETS.includes(target)) {
    throw new Error(`Unsupported target "${target}" for archive check.`);
  }
  let stat;
  try {
    stat = fs.lstatSync(archivePath);
  } catch (err) {
    throw new Error(`Created RC archive missing at "${archivePath}": ${err.message}`);
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`Created RC archive "${archivePath}" must be a non-symlink regular file.`);
  }
  if (!(stat.size > 0)) {
    throw new Error(`Created RC archive "${archivePath}" is empty (0 bytes).`);
  }

  const header = Buffer.alloc(4);
  const fd = fs.openSync(archivePath, 'r');
  try {
    fs.readSync(fd, header, 0, 4, 0);
  } finally {
    fs.closeSync(fd);
  }
  const isTarGz = target === 'linux-x64';
  if (isTarGz) {
    if (header[0] !== 0x1f || header[1] !== 0x8b) {
      throw new Error(`Invalid gzip header in "${archivePath}".`);
    }
  } else if (header[0] !== 0x50 || header[1] !== 0x4b || header[2] !== 0x03 || header[3] !== 0x04) {
    throw new Error(`Invalid ZIP local header in "${archivePath}".`);
  }

  const rawEntries = listArchiveEntries(archivePath, target);
  if (rawEntries.length === 0) {
    throw new Error(`Created RC archive "${archivePath}" has zero entries.`);
  }

  const normalizedSet = new Set();
  for (const raw of rawEntries) {
    const cleaned = raw.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!cleaned) continue;
    if (cleaned.startsWith('/') || /^[A-Za-z]:/.test(cleaned)) {
      throw new Error(`Archive contains absolute path entry: ${raw}`);
    }
    const isDir = cleaned.endsWith('/');
    const trimmed = isDir ? cleaned.slice(0, -1) : cleaned;
    const segments = trimmed.split('/').filter(Boolean);
    if (segments.length === 0) continue;
    if (segments.includes('..')) {
      throw new Error(`Archive contains unsafe path traversal entry: ${raw}`);
    }
    if (segments[0] === '__MACOSX') {
      throw new Error(`Archive contains forbidden __MACOSX entry: ${raw}`);
    }
    if (segments[0] !== expectedRootName) {
      throw new Error(
        `Archive entry "${raw}" has unexpected root "${segments[0]}" (expected "${expectedRootName}").`,
      );
    }
    const base = segments.at(-1);
    if (base === '.DS_Store' || base.startsWith('._')) {
      throw new Error(`Archive contains AppleDouble/Finder metadata: ${raw}`);
    }
    if (SENSITIVE_FILE_RE.test(base) || base === 'user-progress.json') {
      throw new Error(`Archive contains forbidden sensitive file: ${raw}`);
    }
    if (target === 'windows-x64' && segments.includes('.bin') && /(?:^|\/)node_modules\/\.bin(?:\/|$)/.test(trimmed)) {
      throw new Error(`Windows RC archive contains forbidden node_modules/.bin entry: ${raw}`);
    }
    if (!isDir) {
      if (FORBIDDEN_BINARY_EXT_RE.test(base)) {
        throw new Error(`Archive contains unauthorized binary file: ${raw}`);
      }
      if (FORBIDDEN_RUNTIME_BINARY_NAMES.has(base.toLowerCase())) {
        throw new Error(`Archive contains unauthorized runtime binary: ${raw}`);
      }
      normalizedSet.add(trimmed);
    }
  }

  const expectedLauncher = ALL_LAUNCHERS[target];
  for (const rel of [
    'build-meta.json',
    'package.json',
    'THIRD-PARTY-NOTICES.txt',
    expectedLauncher,
    'web/index.html',
    'scripts/release-launcher.mjs',
    'node_modules/fastify/package.json',
    'node_modules/mysql2/package.json',
  ]) {
    const entry = `${expectedRootName}/${rel}`;
    if (!normalizedSet.has(entry)) {
      throw new Error(`Created RC archive missing required entry: ${entry}`);
    }
  }

  return {
    ok: true,
    archivePath,
    sizeBytes: stat.size,
    entryCount: rawEntries.length,
    fileCount: normalizedSet.size,
    rootName: expectedRootName,
  };
}

export function runPackageRelease(argv = process.argv.slice(2), env = process.env) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const { version } = manifest;
  if (version !== '1.0.0') throw new Error(`Expected package version 1.0.0, found ${version}`);

  const [target = 'macos-arm64', ...extra] = argv;
  if (!VALID_TARGETS.includes(target) || extra.length) {
    throw new Error('Cách dùng: node scripts/package-release.mjs [macos-arm64|windows-x64|linux-x64]');
  }
  const windows = target === 'windows-x64';
  const linux = target === 'linux-x64';
  const outputRoot = path.resolve(env.DBSTUDIO_PACKAGE_OUTPUT || path.join(root, '.release-output'));
  const appDirName = `DB-Studio-v${version}-Complete-Exam-Edition-${target}-RC`;
  const appDir = path.join(outputRoot, appDirName);
  const archive = linux ? `${appDir}.tar.gz` : `${appDir}.zip`;
  if (pathExistsAny(archive) || pathExistsAny(appDir)) {
    throw new Error('Đường dẫn RC đã tồn tại. Chọn DBSTUDIO_PACKAGE_OUTPUT mới.');
  }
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
  const launcherScript = ALL_LAUNCHERS[target];
  copy(launcherScript);
  if (!windows) {
    fs.chmodSync(path.join(appDir, launcherScript), 0o755);
  }

  let defaultBuildSha = 'dev-local';
  try {
    const gitSha = spawnSync('git', ['rev-parse', '--short=12', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      shell: false,
      windowsHide: true,
    });
    if (gitSha.status === 0 && gitSha.stdout.trim()) {
      defaultBuildSha = gitSha.stdout.trim();
    }
  } catch {
    // fallback dev-local
  }

  const buildMeta = {
    app: 'db-studio',
    version,
    buildSha: env.DBSTUDIO_BUILD_SHA || defaultBuildSha,
    candidateId: env.DBSTUDIO_CANDIDATE_ID || path.basename(outputRoot),
    target,
    contentVersion: 'real-exam-mastery-278',
    storageSchemaVersion: 8,
    backupSchemaVersion: 2,
    builtAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(appDir, 'build-meta.json'), JSON.stringify(buildMeta, null, 2) + '\n');

  // Preserve locked runner versions while pruning build and browser-only packages.
  for (const npmArgs of getNpmPackagingCommands(target)) {
    runNpmCommand(npmArgs, { cwd: appDir, env });
  }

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

  verifyStagedAppDir(appDir, target);

  if (pathExistsAny(archive)) {
    throw new Error('Đường dẫn archive RC đã tồn tại; từ chối ghi đè.');
  }

  if (linux) {
    runCheckedCommand({
      label: 'archive (tar)',
      command: 'tar',
      args: ['-czf', path.basename(archive), '-C', outputRoot, path.basename(appDir)],
      cwd: outputRoot,
      env: { ...env, COPYFILE_DISABLE: '1' },
      stdio: 'inherit',
    });
  } else if (process.platform === 'darwin') {
    const zipFlags = ['--norsrc', '--noextattr'];
    runCheckedCommand({
      label: 'archive (ditto)',
      command: 'ditto',
      args: ['-c', '-k', ...zipFlags, '--keepParent', appDir, archive],
      cwd: outputRoot,
      env,
      stdio: 'inherit',
    });
  } else if (process.platform === 'win32') {
    const psInv = buildWindowsCompressArchiveInvocation(appDir, archive, env);
    runCheckedCommand({
      label: 'archive (Compress-Archive)',
      command: psInv.command,
      args: psInv.args,
      cwd: outputRoot,
      env: psInv.env,
      stdio: 'inherit',
    });
  } else {
    runCheckedCommand({
      label: 'archive (zip)',
      command: 'zip',
      args: ['-rq', archive, path.basename(appDir)],
      cwd: outputRoot,
      env,
      stdio: 'inherit',
    });
  }

  const archiveSummary = verifyCreatedArchive(archive, appDirName, target);
  console.log(`Release candidate: ${archive} (${archiveSummary.sizeBytes} bytes, ${archiveSummary.entryCount} entries)`);
  return archiveSummary;
}

function isModuleEntrypoint() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isModuleEntrypoint()) {
  runPackageRelease();
}
