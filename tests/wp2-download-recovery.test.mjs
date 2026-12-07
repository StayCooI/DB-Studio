import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import {
  downloadFileWithCurl,
  downloadFileWithResume,
  installManagedComponent,
  loadRuntimeManifest,
  resolveCurlBinary,
  resolveCurrentRuntimeTarget,
  resolveSystemTarBinary,
  validateRedirectTarget,
} from '../scripts/runtime-manager.mjs';
import {
  resolveManagedMysqlDir,
  resolveManagedNodeDir,
  resolveProgressDir,
  resolveSetupTempDir,
} from '../scripts/user-data-paths.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const runtimeMgrUrl = pathToFileURL(path.join(ROOT, 'scripts/runtime-manager.mjs')).href;

function buildSingleFileUstarGzip(entryName, content = 'evil') {
  const payload = Buffer.from(content, 'utf8');
  const header = Buffer.alloc(512, 0);
  Buffer.from(entryName, 'utf8').copy(header, 0, 0, 100);
  Buffer.from('0000644\0', 'ascii').copy(header, 100);
  Buffer.from('0000000\0', 'ascii').copy(header, 108);
  Buffer.from('0000000\0', 'ascii').copy(header, 116);
  Buffer.from(`${payload.length.toString(8).padStart(11, '0')}\0`, 'ascii').copy(header, 124);
  Buffer.from('14712345670\0', 'ascii').copy(header, 136);
  Buffer.from('        ', 'ascii').copy(header, 148); // checksum placeholder
  header[156] = 48; // '0' regular file
  Buffer.from('ustar\0', 'ascii').copy(header, 257);
  Buffer.from('00', 'ascii').copy(header, 263);
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += header[i];
  Buffer.from(`${sum.toString(8).padStart(6, '0')}\0 `, 'ascii').copy(header, 148);
  const dataBlock = Buffer.alloc(Math.ceil(payload.length / 512) * 512, 0);
  payload.copy(dataBlock);
  const eofBlocks = Buffer.alloc(1024, 0);
  return zlib.gzipSync(Buffer.concat([header, dataBlock, eofBlocks]));
}

async function buildMockMysqlTarball(baseDir, target, label = 'mysql-8.4.11-mock') {
  const srcRoot = path.join(baseDir, `src-${label}`, label);
  await fs.mkdir(path.join(srcRoot, 'bin'), { recursive: true });
  if (process.platform === 'win32') {
    const outExe = path.join(srcRoot, 'bin/mysqld.exe');
    const csPath = path.join(baseDir, `${label}.cs`);
    await fs.writeFile(
      csPath,
      'using System;\nclass Program { static void Main() { Console.WriteLine("mysqld  Ver 8.4.11 for Win64 on x86_64 (MySQL Community Server - GPL)"); } }\n',
      'utf8',
    );
    execFileSync(
      'powershell.exe',
      [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
        `Add-Type -Path '${csPath.replace(/'/g, "''")}' -OutputType ConsoleApplication -OutputAssembly '${outExe.replace(/'/g, "''")}'`,
      ],
      { windowsHide: true },
    );
    await fs.rm(csPath, { force: true });
  } else {
    const padComment = '#'.repeat(12 * 1024);
    const archStr = target === 'macos-arm64' ? 'macos15 on arm64' : 'Linux on x86_64';
    const script = `#!/bin/sh\n${padComment}\necho "mysqld  Ver 8.4.11 for ${archStr} (MySQL Community Server - GPL)"\n`;
    await fs.writeFile(path.join(srcRoot, 'bin/mysqld'), script, { mode: 0o755 });
  }
  const tarPath = path.join(baseDir, `${label}.tar.gz`);
  execFileSync(
    resolveSystemTarBinary(),
    ['-czf', path.basename(tarPath), '-C', path.resolve(baseDir, `src-${label}`), label],
    { cwd: path.dirname(path.resolve(tarPath)), windowsHide: true },
  );
  const buf = await fs.readFile(tarPath);
  return {
    tarPath,
    buf,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    md5: crypto.createHash('md5').update(buf).digest('hex'),
  };
}

async function buildMockNodeTarball(baseDir, label = 'node-v24.23.0-mock') {
  const nodeBinRel = process.platform === 'win32' ? 'bin/node.exe' : 'bin/node';
  const srcRoot = path.join(baseDir, `src-${label}`, label);
  await fs.mkdir(path.join(srcRoot, 'bin'), { recursive: true });
  await fs.copyFile(process.execPath, path.join(srcRoot, nodeBinRel));
  if (process.platform !== 'win32') await fs.chmod(path.join(srcRoot, nodeBinRel), 0o755);
  const tarPath = path.join(baseDir, `${label}.tar.gz`);
  execFileSync(
    resolveSystemTarBinary(),
    ['-czf', path.basename(tarPath), '-C', path.resolve(baseDir, `src-${label}`), label],
    { cwd: path.dirname(path.resolve(tarPath)), windowsHide: true },
  );
  const buf = await fs.readFile(tarPath);
  return {
    tarPath,
    buf,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    md5: crypto.createHash('md5').update(buf).digest('hex'),
  };
}

test('WP2: manifest validation enforces HTTPS, allowlisted official hosts, and mandatory 64-hex SHA-256 (never MD5-only)', async () => {
  const tmpBase = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'wp2-manifest-policy-'));
  const target = resolveCurrentRuntimeTarget();
  const prevOverride = process.env.DBSTUDIO_MANIFEST_OVERRIDE;

  try {
    const baseManifest = loadRuntimeManifest();

    // 1. Non-HTTPS URL rejected when override disabled
    delete process.env.DBSTUDIO_MANIFEST_OVERRIDE;
    const httpManifest = path.join(tmpBase, 'http.json');
    const m1 = structuredClone(baseManifest);
    m1.targets[target].node.url = 'http://nodejs.org/dist/v24.23.0/node.tar.gz';
    await fs.writeFile(httpManifest, JSON.stringify(m1));
    assert.throws(() => loadRuntimeManifest(httpManifest), /Unsafe non-HTTPS/);

    // 2. Unallowlisted HTTPS host rejected when override disabled
    const evilHostManifest = path.join(tmpBase, 'evil-host.json');
    const m2 = structuredClone(baseManifest);
    m2.targets[target].mysql.url = 'https://evil.example.com/mysql.tar.gz';
    await fs.writeFile(evilHostManifest, JSON.stringify(m2));
    assert.throws(() => loadRuntimeManifest(evilHostManifest), /Untrusted runtime download host/);

    // 3. MD5-only entry without valid 64-hex sha256 rejected strictly
    const md5OnlyManifest = path.join(tmpBase, 'md5-only.json');
    const m3 = structuredClone(baseManifest);
    m3.targets[target].mysql.sha256 = '';
    await fs.writeFile(md5OnlyManifest, JSON.stringify(m3));
    assert.throws(() => loadRuntimeManifest(md5OnlyManifest), /64-hex SHA-256/);
  } finally {
    if (prevOverride === undefined) delete process.env.DBSTUDIO_MANIFEST_OVERRIDE;
    else process.env.DBSTUDIO_MANIFEST_OVERRIDE = prevOverride;
    await fs.rm(tmpBase, { recursive: true, force: true });
  }
});

test('WP2: covers network drops, cancel, process crash, incomplete file, checksum, extract fail, disk/perm errors, retry & fallbackUrl', async () => {
  const tmpBase = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'wp2-recovery-'));
  const target = resolveCurrentRuntimeTarget();
  const prevOverride = process.env.DBSTUDIO_MANIFEST_OVERRIDE;

  const nodeArchive = await buildMockNodeTarball(tmpBase, 'node-good');
  const mysqlArchive = await buildMockMysqlTarball(tmpBase, target, 'mysql-good');
  // Create valid-SHA corrupt archive, escaping-path archive, and escaping-symlink archive
  const corruptBuf = Buffer.from('NOT_A_VALID_GZIP_TARBALL_BYTES_1234567890');
  const corruptSha = crypto.createHash('sha256').update(corruptBuf).digest('hex');

  const traversalBuf = buildSingleFileUstarGzip('../escape/payload.txt', 'evil');
  const traversalSha = crypto.createHash('sha256').update(traversalBuf).digest('hex');

  const symSrc = path.join(tmpBase, 'sym-src', 'pkg');
  const nodeBinRel = process.platform === 'win32' ? 'bin/node.exe' : 'bin/node';
  const mysqldBinRel = process.platform === 'win32' ? 'bin/mysqld.exe' : 'bin/mysqld';
  await fs.mkdir(path.join(symSrc, 'bin'), { recursive: true });
  await fs.copyFile(process.execPath, path.join(symSrc, nodeBinRel));
  let symTarReady = false;
  let symBuf = Buffer.alloc(0);
  let symSha = '';
  try {
    await fs.symlink('/etc/hosts', path.join(symSrc, 'bin/escape-link'));
    const symTar = path.join(tmpBase, 'sym-escape.tar.gz');
    execFileSync(
      resolveSystemTarBinary(),
      ['-czf', path.basename(symTar), '-C', path.resolve(tmpBase, 'sym-src'), 'pkg'],
      { cwd: path.dirname(path.resolve(symTar)), windowsHide: true },
    );
    symBuf = await fs.readFile(symTar);
    symSha = crypto.createHash('sha256').update(symBuf).digest('hex');
    symTarReady = true;
  } catch (err) {
    if (process.platform !== 'win32' || err?.code !== 'EPERM') throw err;
  }

  // Active route mode controller
  let mode = 'good';
  let slowChunkTimer = null;
  let onSlowAbortStreamStarted = null;
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const activeArchive = reqUrl.pathname === '/mysql.tar.gz' ? mysqlArchive : nodeArchive;
    if (reqUrl.pathname === '/fallback-node.tar.gz') {
      res.writeHead(200, { 'Content-Length': String(nodeArchive.buf.length) });
      res.end(nodeArchive.buf);
      return;
    }
    if (mode === 'always_503') {
      res.writeHead(503);
      res.end('Service Unavailable');
      return;
    }
    if (mode === 'incomplete_short') {
      const shortBuf = activeArchive.buf.subarray(0, Math.max(100, Math.floor(activeArchive.buf.length / 2)));
      res.writeHead(200, { 'Content-Length': String(shortBuf.length) });
      res.end(shortBuf);
      return;
    }
    if (mode === 'drop_persistent') {
      const half = Math.max(100, Math.floor(activeArchive.buf.length / 2));
      res.writeHead(200, { 'Content-Length': String(activeArchive.buf.length) });
      res.write(activeArchive.buf.subarray(0, half));
      setTimeout(() => { try { res.socket?.destroy(); } catch {} }, 20);
      return;
    }
    if (mode === 'drop_once_then_resume') {
      if (!req.headers.range) {
        res.writeHead(200, { 'Content-Length': String(activeArchive.buf.length), 'Accept-Ranges': 'bytes' });
        res.write(activeArchive.buf.subarray(0, Math.floor(activeArchive.buf.length / 2)));
        setTimeout(() => { try { res.socket?.destroy(); } catch {} }, 20);
        return;
      }
      const m = /^bytes=(\d+)-$/.exec(req.headers.range);
      const start = Number(m?.[1] || 0);
      const tail = activeArchive.buf.subarray(start);
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${activeArchive.buf.length - 1}/${activeArchive.buf.length}`,
        'Content-Length': String(tail.length),
      });
      res.end(tail);
      return;
    }
    if (mode === 'slow_abort') {
      const firstSlice = Math.min(256, Math.max(1, activeArchive.buf.length - 1));
      res.writeHead(200, { 'Content-Length': String(activeArchive.buf.length) });
      res.write(activeArchive.buf.subarray(0, firstSlice), () => {
        const cb = onSlowAbortStreamStarted;
        onSlowAbortStreamStarted = null;
        cb?.();
      });
      slowChunkTimer = setTimeout(() => {
        try { res.end(); } catch {}
      }, 30_000);
      req.on('close', () => {
        if (slowChunkTimer) clearTimeout(slowChunkTimer);
      });
      return;
    }
    if (mode === 'tampered') {
      const bad = Buffer.from(nodeArchive.buf);
      bad[Math.floor(bad.length / 2)] ^= 0xff;
      res.writeHead(200, { 'Content-Length': String(bad.length) });
      res.end(bad);
      return;
    }
    if (mode === 'corrupt_archive') {
      res.writeHead(200, { 'Content-Length': String(corruptBuf.length) });
      res.end(corruptBuf);
      return;
    }
    if (mode === 'sym_escape') {
      res.writeHead(200, { 'Content-Length': String(symBuf.length) });
      res.end(symBuf);
      return;
    }
    if (mode === 'traversal') {
      res.writeHead(200, { 'Content-Length': String(traversalBuf.length) });
      res.end(traversalBuf);
      return;
    }
    res.writeHead(200, { 'Content-Length': String(nodeArchive.buf.length), 'Accept-Ranges': 'bytes' });
    res.end(nodeArchive.buf);
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const base = structuredClone(loadRuntimeManifest());
  const manifestPath = path.join(tmpBase, 'mock-manifest.json');
  function writeManifest(mutator) {
    const cloned = structuredClone(base);
    cloned.targets[target].node = {
      ...cloned.targets[target].node,
      version: '24.23.0',
      url: `http://127.0.0.1:${port}/node.tar.gz`,
      fallbackUrl: `http://127.0.0.1:${port}/fallback-node.tar.gz`,
      sizeBytes: nodeArchive.buf.length,
      extractedSizeMb: 5,
      sha256: nodeArchive.sha256,
      archiveType: 'tar.gz',
      binaryRelativePath: nodeBinRel,
    };
    cloned.targets[target].mysql = {
      ...cloned.targets[target].mysql,
      version: '8.4.11',
      url: `http://127.0.0.1:${port}/mysql.tar.gz`,
      fallbackUrl: undefined,
      sizeBytes: mysqlArchive.buf.length,
      extractedSizeMb: 5,
      sha256: mysqlArchive.sha256,
      officialMd5: mysqlArchive.md5,
      archiveType: 'tar.gz',
      binaryRelativePath: mysqldBinRel,
    };
    mutator?.(cloned);
    fsSync.writeFileSync(manifestPath, JSON.stringify(cloned, null, 2));
    return loadRuntimeManifest(manifestPath);
  }
  process.env.DBSTUDIO_MANIFEST_OVERRIDE = manifestPath;

  const userDataHome = path.join(tmpBase, 'student-profile');
  const progressDir = resolveProgressDir(userDataHome);
  await fs.mkdir(progressDir, { recursive: true });
  await fs.writeFile(path.join(progressDir, 'user-progress.json'), JSON.stringify({ examSaved: true }));

  try {
    // 1. Mid-Node download network drop -> automatic HTTP 206 Range resume succeeds
    mode = 'drop_once_then_resume';
    let m = writeManifest((c) => { delete c.targets[target].node.fallbackUrl; });
    const resNode = await installManagedComponent({ component: 'node', target, userDataHome, manifest: m });
    assert.equal(resNode.sha256, nodeArchive.sha256);
    assert.deepEqual(await fs.readdir(resolveSetupTempDir(userDataHome)), []);

    // Save pre-existing valid runtime pointer before intentionally triggering MySQL failure cases
    const existingNodePtr = await fs.readFile(path.join(resolveManagedNodeDir(userDataHome), 'current.json'), 'utf8');

    // 2a. Incomplete file (server closes cleanly with fewer bytes than manifest sizeBytes) -> ERR_INCOMPLETE_DOWNLOAD
    mode = 'incomplete_short';
    m = writeManifest();
    await assert.rejects(
      installManagedComponent({ component: 'mysql', target, userDataHome, manifest: m, timeoutMs: 2000 }),
      (e) => e?.code === 'ERR_INCOMPLETE_DOWNLOAD',
    );
    assert.equal(fsSync.existsSync(path.join(resolveManagedMysqlDir(userDataHome), 'current.json')), false);

    // 2b. Mid-MySQL persistent network drop -> fails safely without activating MySQL or breaking Node
    mode = 'drop_persistent';
    m = writeManifest();
    await assert.rejects(
      installManagedComponent({ component: 'mysql', target, userDataHome, manifest: m, timeoutMs: 2000 }),
      (e) => e?.code === 'ERR_NETWORK_DOWNLOAD' || e?.code === 'ERR_INCOMPLETE_DOWNLOAD',
    );
    assert.equal(fsSync.existsSync(path.join(resolveManagedMysqlDir(userDataHome), 'current.json')), false);
    assert.equal(await fs.readFile(path.join(resolveManagedNodeDir(userDataHome), 'current.json'), 'utf8'), existingNodePtr);

    // 2c. Mid-MySQL drop once -> automatic HTTP 206 Range resume succeeds cleanly
    mode = 'drop_once_then_resume';
    const resMysqlResume = await installManagedComponent({ component: 'mysql', target, userDataHome, manifest: m, timeoutMs: 2000 });
    assert.equal(resMysqlResume.sha256, mysqlArchive.sha256);

    // 3. Fallback URL recovery when primary returns HTTP 503 (Node fallback enforces pinned SHA-256)
    mode = 'always_503';
    m = writeManifest();
    const resFallback = await installManagedComponent({ component: 'node', target, userDataHome, manifest: m, timeoutMs: 2000 });
    assert.equal(resFallback.sha256, nodeArchive.sha256);
    const validNodePtrBeforeTamper = await fs.readFile(path.join(resolveManagedNodeDir(userDataHome), 'current.json'), 'utf8');

    // 4. User cancels setup mid-download stream -> ERR_SETUP_CANCELLED, temp cleaned, progress intact
    mode = 'slow_abort';
    m = writeManifest((c) => { delete c.targets[target].node.fallbackUrl; });
    const ac = new AbortController();
    let slowAbortObserved = false;
    let slowAbortKickTimer = null;
    const abortSafetyTimer = setTimeout(() => ac.abort(), 15_000);
    onSlowAbortStreamStarted = () => {
      slowAbortObserved = true;
      slowAbortKickTimer = setTimeout(() => ac.abort(), 30);
    };
    try {
      await assert.rejects(
        installManagedComponent({ component: 'mysql', target, userDataHome, manifest: m, signal: ac.signal }),
        (e) => e?.code === 'ERR_SETUP_CANCELLED',
      );
    } finally {
      onSlowAbortStreamStarted = null;
      clearTimeout(abortSafetyTimer);
      if (slowAbortKickTimer) clearTimeout(slowAbortKickTimer);
    }
    assert.equal(slowAbortObserved, true, 'Expected active download stream to start before abort');
    assert.deepEqual(await fs.readdir(resolveSetupTempDir(userDataHome)), []);
    assert.equal(await fs.readFile(path.join(progressDir, 'user-progress.json'), 'utf8'), '{"examSaved":true}');

    // 5. Setup process killed unexpectedly mid-download -> retry recovers lock and cleans partial session
    mode = 'slow_abort';
    const killWorkerScript = `
      import { installManagedComponent, loadRuntimeManifest } from ${JSON.stringify(runtimeMgrUrl)};
      await installManagedComponent({
        component: 'mysql',
        target: ${JSON.stringify(target)},
        userDataHome: ${JSON.stringify(userDataHome)},
        manifest: loadRuntimeManifest(${JSON.stringify(manifestPath)}),
      });
    `;
    let workerStartTimer = null;
    let rejectWorkerStart = null;
    const workerDownloadStarted = new Promise((resolve, reject) => {
      rejectWorkerStart = reject;
      workerStartTimer = setTimeout(() => reject(new Error('Killed-worker download did not start within 15000ms')), 15_000);
      onSlowAbortStreamStarted = () => {
        clearTimeout(workerStartTimer);
        workerStartTimer = null;
        rejectWorkerStart = null;
        resolve();
      };
    });
    const worker = spawn(process.execPath, ['--input-type=module', '-e', killWorkerScript], {
      cwd: ROOT,
      env: { ...process.env, DBSTUDIO_MANIFEST_OVERRIDE: manifestPath },
      stdio: 'ignore',
    });
    const workerClosed = new Promise((r) => worker.once('close', (code, signal) => {
      rejectWorkerStart?.(new Error(`Killed-worker exited early before download started (code=${code}, signal=${signal})`));
      r();
    }));
    try {
      await workerDownloadStarted;
    } finally {
      onSlowAbortStreamStarted = null;
      rejectWorkerStart = null;
      if (workerStartTimer) clearTimeout(workerStartTimer);
      if (worker.exitCode === null && worker.signalCode === null) {
        try { worker.kill('SIGKILL'); } catch {}
      }
      await workerClosed;
    }

    // 6. Checksum mismatch -> ERR_CHECKSUM_MISMATCH before extract, existing Node current.json untouched
    mode = 'tampered';
    await assert.rejects(
      installManagedComponent({ component: 'node', target, userDataHome, manifest: m }),
      (e) => e?.code === 'ERR_CHECKSUM_MISMATCH',
    );
    assert.equal(
      await fs.readFile(path.join(resolveManagedNodeDir(userDataHome), 'current.json'), 'utf8'),
      validNodePtrBeforeTamper,
    );

    // 7. Corrupt archive, path traversal (../), and escaping symlink -> rejected before promotion
    mode = 'corrupt_archive';
    const mCorrupt = writeManifest((c) => {
      c.targets[target].node.sizeBytes = corruptBuf.length;
      c.targets[target].node.sha256 = corruptSha;
      delete c.targets[target].node.fallbackUrl;
    });
    await assert.rejects(
      installManagedComponent({ component: 'node', target, userDataHome, manifest: mCorrupt }),
      (e) => e?.code === 'ERR_ARCHIVE_CORRUPT' || e?.code === 'ERR_EXTRACT_FAILED',
    );

    mode = 'traversal';
    const mTraversal = writeManifest((c) => {
      c.targets[target].node.sizeBytes = traversalBuf.length;
      c.targets[target].node.sha256 = traversalSha;
      delete c.targets[target].node.fallbackUrl;
    });
    await assert.rejects(
      installManagedComponent({ component: 'node', target, userDataHome, manifest: mTraversal }),
      (e) => e?.code === 'ERR_ARCHIVE_UNSAFE_PATH',
    );

    if (symTarReady) {
      mode = 'sym_escape';
      const mSym = writeManifest((c) => {
        c.targets[target].node.sizeBytes = symBuf.length;
        c.targets[target].node.sha256 = symSha;
        delete c.targets[target].node.fallbackUrl;
      });
      await assert.rejects(
        installManagedComponent({ component: 'node', target, userDataHome, manifest: mSym }),
        (e) => e?.code === 'ERR_ARCHIVE_UNSAFE_SYMLINK' || (process.platform === 'win32' && e?.code === 'ERR_EXTRACT_FAILED'),
      );
    }

    // 8. Insufficient disk space & permission denied
    const mDisk = writeManifest((c) => { c.targets[target].node.extractedSizeMb = 999_999_999; });
    await assert.rejects(
      installManagedComponent({ component: 'node', target, userDataHome, manifest: mDisk }),
      (e) => e?.code === 'ERR_DISK_FULL',
    );

    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      const roHome = path.join(tmpBase, 'readonly-home');
      await fs.mkdir(roHome, { recursive: true, mode: 0o500 });
      await assert.rejects(
        installManagedComponent({ component: 'node', target, userDataHome: path.join(roHome, 'sub'), manifest: m }),
        (e) => e?.code === 'EACCES',
      );
      await fs.chmod(roHome, 0o700);
    }

    // 9 & 10. Clean retry after failures succeeds, recovers earlier SIGKILL leftovers, leaves tmp-setup empty
    mode = 'good';
    const mRetry = writeManifest((c) => { delete c.targets[target].node.fallbackUrl; });
    const retried = await installManagedComponent({ component: 'node', target, userDataHome, manifest: mRetry });
    assert.equal(retried.sha256, nodeArchive.sha256);
    assert.deepEqual(await fs.readdir(resolveSetupTempDir(userDataHome)), []);
    assert.equal(await fs.readFile(path.join(progressDir, 'user-progress.json'), 'utf8'), '{"examSaved":true}');
  } finally {
    if (slowChunkTimer) clearTimeout(slowChunkTimer);
    if (prevOverride === undefined) delete process.env.DBSTUDIO_MANIFEST_OVERRIDE;
    else process.env.DBSTUDIO_MANIFEST_OVERRIDE = prevOverride;
    server.closeAllConnections?.();
    server.close();
    await fs.rm(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('WP4: preserves primary+fallback diagnostics, curl fallback, redirects, size mismatch, unavailable downloader, and child cleanup', async () => {
  const curlBin = resolveCurlBinary();
  assert.ok(curlBin, 'Expected system curl/curl.exe to be available for WP4 downloader verification');

  const tmpBase = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'dbstudio-wp4-dl-'));
  const target = resolveCurrentRuntimeTarget();
  const nodeBinRel = process.platform === 'win32' ? 'bin/node.exe' : 'bin/node';
  const nodeSrcRoot = path.join(tmpBase, 'src-node', 'node-mock');
  await fs.mkdir(path.join(nodeSrcRoot, 'bin'), { recursive: true });
  await fs.copyFile(process.execPath, path.join(nodeSrcRoot, nodeBinRel));
  if (process.platform !== 'win32') await fs.chmod(path.join(nodeSrcRoot, nodeBinRel), 0o755);
  const tarPath = path.join(tmpBase, 'node-wp4.tar.gz');
  execFileSync(
    resolveSystemTarBinary(),
    ['-czf', path.basename(tarPath), '-C', path.resolve(tmpBase, 'src-node'), 'node-mock'],
    { cwd: path.dirname(path.resolve(tarPath)), windowsHide: true },
  );
  const archiveBuf = await fs.readFile(tarPath);
  const archiveSha = crypto.createHash('sha256').update(archiveBuf).digest('hex');

  let scenario = 'fetch_403_curl_200';
  let slowCurlConnected = false;
  let slowCancelClosed = false;
  let slowTimer = null;
  let onSlowCurlStreamStarted = null;

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const ua = String(req.headers['user-agent'] || '').toLowerCase();

    if (scenario === 'fetch_403_curl_200' && reqUrl.pathname === '/primary.tar.gz') {
      if (ua.includes('node')) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Blocked for node-fetch');
        return;
      }
      res.writeHead(200, { 'Content-Length': String(archiveBuf.length) });
      res.end(archiveBuf);
      return;
    }

    if (scenario === 'primary_403_fallback_200') {
      if (reqUrl.pathname === '/primary.tar.gz') {
        res.writeHead(403);
        res.end('Primary forbidden');
        return;
      }
      if (reqUrl.pathname === '/fallback.tar.gz') {
        res.writeHead(200, { 'Content-Length': String(archiveBuf.length) });
        res.end(archiveBuf);
        return;
      }
    }

    if (scenario === 'primary_403_fallback_503') {
      if (reqUrl.pathname === '/primary.tar.gz') {
        res.writeHead(403);
        res.end('Primary forbidden');
        return;
      }
      res.writeHead(503);
      res.end('Fallback unavailable');
      return;
    }

    if (scenario === 'bad_redirect') {
      res.writeHead(302, { Location: 'https://untrusted.example.test/evil.tar.gz' });
      res.end();
      return;
    }

    if (scenario === 'oversized') {
      const oversizedBuf = Buffer.concat([archiveBuf, Buffer.alloc(1024, 0x41)]);
      res.writeHead(200, { 'Content-Length': String(oversizedBuf.length) });
      res.end(oversizedBuf);
      return;
    }

    if (scenario === 'always_403') {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    if (scenario === 'slow_curl') {
      slowCurlConnected = true;
      slowCancelClosed = false;
      const markSlowClosed = () => {
        slowCancelClosed = true;
        if (slowTimer) clearTimeout(slowTimer);
      };
      res.once('close', () => {
        if (!res.writableEnded) markSlowClosed();
      });
      req.socket?.once('close', markSlowClosed);
      res.writeHead(200, { 'Content-Length': String(archiveBuf.length * 4) });
      res.write(archiveBuf.subarray(0, 1024), () => {
        const cb = onSlowCurlStreamStarted;
        onSlowCurlStreamStarted = null;
        cb?.();
      });
      slowTimer = setTimeout(() => {
        try {
          res.end();
        } catch {
          // ignore
        }
      }, 20_000);
      return;
    }

    res.writeHead(200, { 'Content-Length': String(archiveBuf.length) });
    res.end(archiveBuf);
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const manifestPath = path.join(tmpBase, 'wp4-manifest.json');
  const baseManifest = structuredClone(loadRuntimeManifest());

  function writeWp4Manifest({ fallbackUrl, includeSecretQuery = false } = {}) {
    const cloned = structuredClone(baseManifest);
    const secretSuffix = includeSecretQuery ? '?token=do_not_log_secret' : '';
    cloned.targets[target].node = {
      ...cloned.targets[target].node,
      version: '24.23.0',
      url: `http://127.0.0.1:${port}/primary.tar.gz${secretSuffix}`,
      sizeBytes: archiveBuf.length,
      extractedSizeMb: 5,
      sha256: archiveSha,
      archiveType: 'tar.gz',
      binaryRelativePath: nodeBinRel,
      ...(fallbackUrl ? { fallbackUrl: `${fallbackUrl}${secretSuffix}` } : {}),
    };
    if (!fallbackUrl) delete cloned.targets[target].node.fallbackUrl;
    fsSync.writeFileSync(manifestPath, JSON.stringify(cloned, null, 2));
    return loadRuntimeManifest(manifestPath);
  }

  const prevOverride = process.env.DBSTUDIO_MANIFEST_OVERRIDE;
  process.env.DBSTUDIO_MANIFEST_OVERRIDE = manifestPath;

  try {
    // 1. node-fetch gets HTTP 403 -> automatic curl fallback succeeds on primary official URL
    scenario = 'fetch_403_curl_200';
    let home = path.join(tmpBase, 'p1-curl-recovers');
    let m = writeWp4Manifest();
    const res1 = await installManagedComponent({ component: 'node', target, userDataHome: home, manifest: m });
    assert.equal(res1.sha256, archiveSha);
    assert.equal(res1.download.sourceRole, 'primary');
    assert.equal(res1.download.downloader, 'curl');
    assert.ok(res1.download.attemptsCount >= 2);

    // 2. Primary 403 (both fetch & curl) -> fallbackUrl 200 succeeds cleanly
    scenario = 'primary_403_fallback_200';
    home = path.join(tmpBase, 'p2-fallback-200');
    m = writeWp4Manifest({ fallbackUrl: `http://127.0.0.1:${port}/fallback.tar.gz` });
    const res2 = await installManagedComponent({ component: 'node', target, userDataHome: home, manifest: m });
    assert.equal(res2.sha256, archiveSha);
    assert.equal(res2.download.sourceRole, 'fallback');

    // 3. Primary 403 + Fallback 503 -> preserves both primaryError and fallbackError + full sanitized diagnostics
    scenario = 'primary_403_fallback_503';
    home = path.join(tmpBase, 'p3-both-fail');
    m = writeWp4Manifest({
      fallbackUrl: `http://127.0.0.1:${port}/fallback.tar.gz`,
      includeSecretQuery: true,
    });
    await assert.rejects(
      installManagedComponent({ component: 'node', target, userDataHome: home, manifest: m, timeoutMs: 2500 }),
      (err) => {
        assert.equal(err.code, 'ERR_DOWNLOAD_HTTP');
        assert.equal(err.primaryError?.httpStatus, 403);
        assert.equal(err.fallbackError?.httpStatus, 503);
        assert.ok(err.downloadDiagnostics, 'Expected downloadDiagnostics payload');
        assert.equal(err.downloadDiagnostics.component, 'node');
        assert.equal(err.downloadDiagnostics.primaryError.classification, 'http_access_denied');
        assert.equal(err.downloadDiagnostics.fallbackError.classification, 'http_server_error');
        assert.ok(err.downloadDiagnostics.attempts.some((a) => a.downloader === 'node-fetch' && a.httpStatus === 403));
        assert.ok(err.downloadDiagnostics.attempts.some((a) => a.downloader === 'curl' && a.httpStatus === 403));
        assert.ok(err.downloadDiagnostics.attempts.some((a) => a.sourceRole === 'fallback' && a.httpStatus === 503));
        for (const att of err.downloadDiagnostics.attempts) {
          assert.equal(att.url.includes('do_not_log_secret'), false, 'Sanitized logs must strip query secrets');
        }
        assert.equal(err.message.includes('do_not_log_secret'), false);
        assert.match(err.message, /HTTP 403/);
        assert.match(err.message, /nodejs\.org/);
        return true;
      },
    );

    // 4. Invalid redirect rejected in both fetch and curl downloaders
    scenario = 'bad_redirect';
    home = path.join(tmpBase, 'p4-bad-redirect');
    m = writeWp4Manifest();
    await assert.rejects(
      downloadFileWithResume(m.targets[target].node.url, path.join(tmpBase, 'r1.part'), archiveBuf.length, {
        allowLoopback: true,
        timeoutMs: 2500,
      }),
      (err) => err?.code === 'ERR_INSECURE_REDIRECT',
    );
    await assert.rejects(
      downloadFileWithCurl(m.targets[target].node.url, path.join(tmpBase, 'r2.part'), archiveBuf.length, {
        curlBin,
        allowLoopback: true,
        timeoutMs: 2500,
      }),
      (err) => err?.code === 'ERR_INSECURE_REDIRECT',
    );
    assert.equal(fsSync.existsSync(path.join(tmpBase, 'r2.part')), false);

    // 5. Oversized response (> manifest sizeBytes) -> ERR_SIZE_MISMATCH
    scenario = 'oversized';
    home = path.join(tmpBase, 'p5-oversized');
    m = writeWp4Manifest();
    await assert.rejects(
      installManagedComponent({ component: 'node', target, userDataHome: home, manifest: m, timeoutMs: 2500 }),
      (err) => err?.code === 'ERR_SIZE_MISMATCH',
    );
    assert.equal(fsSync.existsSync(path.join(resolveManagedNodeDir(home), 'current.json')), false);

    // 6. Unavailable curl downloader recorded explicitly without crashing
    scenario = 'always_403';
    home = path.join(tmpBase, 'p6-no-curl');
    m = writeWp4Manifest();
    assert.equal(resolveCurlBinary({ explicitBin: null }), null);
    await assert.rejects(
      installManagedComponent({
        component: 'node',
        target,
        userDataHome: home,
        manifest: m,
        curlBin: null,
        timeoutMs: 2500,
      }),
      (err) => {
        assert.equal(err.code, 'ERR_DOWNLOAD_HTTP');
        assert.ok(err.downloadDiagnostics.attempts.some((a) => a.code === 'ERR_DOWNLOADER_UNAVAILABLE'));
        return true;
      },
    );

    // 7. Cancellation terminates active curl child process and cleans tmp-setup
    scenario = 'slow_curl';
    slowCurlConnected = false;
    slowCancelClosed = false;
    home = path.join(tmpBase, 'p7-curl-cancel');
    m = writeWp4Manifest();
    const ac = new AbortController();
    let curlAbortKickTimer = null;
    const curlAbortSafety = setTimeout(() => ac.abort(), 15_000);
    onSlowCurlStreamStarted = () => {
      curlAbortKickTimer = setTimeout(() => ac.abort(), 40);
    };
    try {
      await assert.rejects(
        installManagedComponent({
          component: 'node',
          target,
          userDataHome: home,
          manifest: m,
          preferDownloader: 'curl',
          curlBin,
          signal: ac.signal,
          timeoutMs: 15_000,
        }),
        (err) => err?.code === 'ERR_SETUP_CANCELLED',
      );
    } finally {
      onSlowCurlStreamStarted = null;
      clearTimeout(curlAbortSafety);
      if (curlAbortKickTimer) clearTimeout(curlAbortKickTimer);
    }
    assert.equal(slowCurlConnected, true, 'Expected curl child to connect before abort');
    const closeDeadline = Date.now() + 3000;
    while (!slowCancelClosed && Date.now() < closeDeadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(slowCancelClosed, true, 'Cancelled curl child process must be terminated cleanly');
    assert.deepEqual(await fs.readdir(resolveSetupTempDir(home)), []);
  } finally {
    if (slowTimer) clearTimeout(slowTimer);
    if (prevOverride === undefined) delete process.env.DBSTUDIO_MANIFEST_OVERRIDE;
    else process.env.DBSTUDIO_MANIFEST_OVERRIDE = prevOverride;
    server.closeAllConnections?.();
    server.close();
    await fs.rm(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('WP4.1: downloadFileWithCurl enforces --disable, validates initial URL & every redirect hop before connecting (0 evil hits)', async () => {
  const curlBin = resolveCurlBinary();
  assert.ok(curlBin, 'Expected system curl/curl.exe to be available for WP4.1 redirect tests');

  const tmpBase = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'dbstudio-wp4-redir-'));
  const target = resolveCurrentRuntimeTarget();
  const nodeBinRel = process.platform === 'win32' ? 'bin/node.exe' : 'bin/node';
  const nodeSrcRoot = path.join(tmpBase, 'src-node', 'node-mock');
  await fs.mkdir(path.join(nodeSrcRoot, 'bin'), { recursive: true });
  await fs.copyFile(process.execPath, path.join(nodeSrcRoot, nodeBinRel));
  if (process.platform !== 'win32') await fs.chmod(path.join(nodeSrcRoot, nodeBinRel), 0o755);
  const tarPath = path.join(tmpBase, 'node-wp4-redir.tar.gz');
  execFileSync(
    resolveSystemTarBinary(),
    ['-czf', path.basename(tarPath), '-C', path.resolve(tmpBase, 'src-node'), 'node-mock'],
    { cwd: path.dirname(path.resolve(tarPath)), windowsHide: true },
  );
  const archiveBuf = await fs.readFile(tarPath);
  const archiveSha = crypto.createHash('sha256').update(archiveBuf).digest('hex');

  let evilHits = 0;
  const evilPaths = [];
  const evilServer = http.createServer((req, res) => {
    evilHits += 1;
    evilPaths.push(req.url || '/');
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ping-ok');
  });
  await new Promise((r) => evilServer.listen(0, '127.0.0.1', r));
  const evilPort = evilServer.address().port;

  let srcHits = 0;
  let loopAHits = 0;
  let loopBHits = 0;
  let max6Hits = 0;
  const multiHopTrace = [];

  const srcServer = http.createServer((req, res) => {
    const rawUrl = req.url || '/';
    const parsedUrl = new URL(rawUrl, 'http://127.0.0.1');
    const pathname = parsedUrl.pathname;
    srcHits += 1;

    if (pathname === '/valid-redirect') {
      res.writeHead(302, { Location: `http://127.0.0.1:${srcPort}/archive.tar.gz`, 'Content-Type': 'text/html' });
      res.end('<html><body>302 Found to official target</body></html>');
      return;
    }

    if (pathname === '/archive.tar.gz') {
      const rangeHdr = String(req.headers.range || '');
      const m = rangeHdr.match(/^bytes=(\d+)-$/i);
      if (m) {
        const offset = Number(m[1]);
        const slice = archiveBuf.subarray(offset);
        res.writeHead(206, {
          'Content-Length': String(slice.length),
          'Content-Range': `bytes ${offset}-${archiveBuf.length - 1}/${archiveBuf.length}`,
        });
        res.end(slice);
        return;
      }
      res.writeHead(200, { 'Content-Length': String(archiveBuf.length) });
      res.end(archiveBuf);
      return;
    }

    if (pathname === '/r/start.tar.gz') {
      multiHopTrace.push(pathname);
      res.writeHead(301, { Location: 'sub/hop1' });
      res.end('hop0');
      return;
    }
    if (pathname === '/r/sub/hop1') {
      multiHopTrace.push(pathname);
      res.writeHead(302, { Location: './nested/hop2' });
      res.end('hop1');
      return;
    }
    if (pathname === '/r/sub/nested/hop2') {
      multiHopTrace.push(pathname);
      res.writeHead(307, { Location: '../hop3?ok=1' });
      res.end('hop2');
      return;
    }
    if (pathname === '/r/sub/hop3') {
      assert.equal(parsedUrl.searchParams.get('ok'), '1');
      multiHopTrace.push(pathname);
      res.writeHead(308, { Location: '/r/hop4' });
      res.end('hop3');
      return;
    }
    if (pathname === '/r/hop4') {
      multiHopTrace.push(pathname);
      res.writeHead(302, { Location: '/archive-multihop.tar.gz' });
      res.end('hop4');
      return;
    }
    if (pathname === '/archive-multihop.tar.gz') {
      multiHopTrace.push(pathname);
      res.writeHead(200, { 'Content-Length': String(archiveBuf.length) });
      res.end(archiveBuf);
      return;
    }

    if (pathname === '/to-evil-port') {
      res.writeHead(302, { Location: `http://127.0.0.1:${evilPort}/evil.tar.gz` });
      res.end('redirecting to evil port');
      return;
    }
    if (pathname === '/to-evil-localhost') {
      res.writeHead(302, { Location: `http://localhost:${evilPort}/evil.tar.gz` });
      res.end('redirecting to evil localhost');
      return;
    }
    if (pathname === '/to-evil-proto-rel') {
      res.writeHead(302, { Location: `//127.0.0.1:${evilPort}/evil.tar.gz` });
      res.end('protocol-relative redirect');
      return;
    }
    if (pathname === '/chain-to-evil') {
      res.writeHead(302, { Location: '/chain-hop2' });
      res.end();
      return;
    }
    if (pathname === '/chain-hop2') {
      res.writeHead(302, { Location: `http://127.0.0.1:${evilPort}/evil.tar.gz` });
      res.end();
      return;
    }
    if (pathname === '/to-http-official') {
      res.writeHead(302, { Location: 'http://cdn.mysql.com/mysql.tar.gz' });
      res.end();
      return;
    }
    if (pathname === '/loop-a') {
      loopAHits += 1;
      res.writeHead(302, { Location: '/loop-b' });
      res.end();
      return;
    }
    if (pathname === '/loop-b') {
      loopBHits += 1;
      res.writeHead(302, { Location: '/loop-a' });
      res.end();
      return;
    }

    const maxMatch = pathname.match(/^\/max\/(\d+)$/);
    if (maxMatch) {
      const step = Number(maxMatch[1]);
      if (step === 6) {
        max6Hits += 1;
        res.writeHead(200, { 'Content-Length': String(archiveBuf.length) });
        res.end(archiveBuf);
        return;
      }
      res.writeHead(302, { Location: `/max/${step + 1}` });
      res.end();
      return;
    }

    res.writeHead(404);
    res.end('not found');
  });
  await new Promise((r) => srcServer.listen(0, '127.0.0.1', r));
  const srcPort = srcServer.address().port;

  const manifestPath = path.join(tmpBase, 'wp4-redir-manifest.json');
  const baseManifest = structuredClone(loadRuntimeManifest());
  function writeRedirManifest({ urlPath = '/valid-redirect', sha256 = archiveSha } = {}) {
    const cloned = structuredClone(baseManifest);
    cloned.targets[target].node = {
      ...cloned.targets[target].node,
      version: '24.23.0',
      url: `http://127.0.0.1:${srcPort}${urlPath}`,
      sizeBytes: archiveBuf.length,
      extractedSizeMb: 5,
      sha256,
      archiveType: 'tar.gz',
      binaryRelativePath: nodeBinRel,
    };
    delete cloned.targets[target].node.fallbackUrl;
    fsSync.writeFileSync(manifestPath, JSON.stringify(cloned, null, 2));
    return loadRuntimeManifest(manifestPath);
  }

  const prevOverride = process.env.DBSTUDIO_MANIFEST_OVERRIDE;
  process.env.DBSTUDIO_MANIFEST_OVERRIDE = manifestPath;

  try {
    // 0. Static check on runtime-manager.mjs curl args (--disable first, no -L/--max-redirs/-k)
    const rmSource = await fs.readFile(path.join(ROOT, 'scripts/runtime-manager.mjs'), 'utf8');
    const curlFnSlice = rmSource.slice(rmSource.indexOf('export async function downloadFileWithCurl('));
    assert.match(curlFnSlice, /const args = \[\s*'--disable'/);
    assert.doesNotMatch(curlFnSlice, /['"]-L['"]|['"]--location['"]|['"]--max-redirs['"]|['"]-k['"]|['"]--insecure['"]/);

    // 1. Valid 302 redirect (with HTML body) succeeds and leaves 0 hop/header temp files
    const dest1 = path.join(tmpBase, 'dl-valid.part');
    const ok1 = await downloadFileWithCurl(`http://127.0.0.1:${srcPort}/valid-redirect`, dest1, archiveBuf.length, {
      curlBin,
      allowLoopback: true,
      timeoutMs: 5000,
    });
    assert.equal(ok1.downloader, 'curl');
    assert.equal(ok1.redirectHost, '127.0.0.1');
    assert.equal(crypto.createHash('sha256').update(await fs.readFile(dest1)).digest('hex'), archiveSha);
    assert.equal(
      fsSync.readdirSync(tmpBase).some((f) => f.includes('.headers.') || f.includes('.hop.')),
      false,
      'Must clean up .headers and .hop temp files',
    );

    // 1b. Resume (HTTP 206) across 302 redirect preserves prefix without appending 302 HTML body
    const splitAt = Math.min(512, Math.floor(archiveBuf.length / 2));
    const destResume = path.join(tmpBase, 'dl-resume-302.part');
    await fs.writeFile(destResume, archiveBuf.subarray(0, splitAt));
    const okResume = await downloadFileWithCurl(
      `http://127.0.0.1:${srcPort}/valid-redirect`,
      destResume,
      archiveBuf.length,
      { curlBin, allowLoopback: true, timeoutMs: 5000 },
    );
    assert.equal(okResume.downloader, 'curl');
    assert.equal(crypto.createHash('sha256').update(await fs.readFile(destResume)).digest('hex'), archiveSha);

    // 1c. End-to-end installManagedComponent via curl + valid 302 redirect succeeds
    const okHome = path.join(tmpBase, 'ok-install-home');
    const okInstall = await installManagedComponent({
      component: 'node',
      target,
      userDataHome: okHome,
      manifest: writeRedirManifest({ urlPath: '/valid-redirect' }),
      preferDownloader: 'curl',
      curlBin,
      timeoutMs: 5000,
    });
    assert.equal(okInstall.sha256, archiveSha);
    assert.equal(okInstall.download.downloader, 'curl');

    // 2 & 3. Initial unsafe URLs + disallowed redirects fail BEFORE contacting destination (evilHits === 0)
    await assert.rejects(
      downloadFileWithCurl(`http://127.0.0.1:${evilPort}/evil.tar.gz`, path.join(tmpBase, 'init-evil.part'), archiveBuf.length, {
        curlBin,
        allowLoopback: false,
        timeoutMs: 3000,
      }),
      (err) => err?.code === 'ERR_INSECURE_REDIRECT',
    );
    assert.equal(evilHits, 0, 'Initial loopback URL with allowLoopback=false must fail before curl connects');

    await assert.rejects(
      downloadFileWithCurl('https://untrusted.example.test/evil.tar.gz', path.join(tmpBase, 'init-untrusted.part'), archiveBuf.length, {
        curlBin,
        allowLoopback: true,
        timeoutMs: 3000,
      }),
      (err) => err?.code === 'ERR_INSECURE_REDIRECT',
    );

    for (const badPath of ['/to-evil-port', '/to-evil-localhost', '/to-evil-proto-rel', '/chain-to-evil']) {
      const hitsBefore = srcHits;
      const curlPart = path.join(tmpBase, `bad-${badPath.replace(/\W+/g, '')}-curl.part`);
      await assert.rejects(
        downloadFileWithCurl(`http://127.0.0.1:${srcPort}${badPath}`, curlPart, archiveBuf.length, {
          curlBin,
          allowLoopback: true,
          timeoutMs: 3000,
        }),
        (err) => err?.code === 'ERR_INSECURE_REDIRECT',
      );
      const expectedSrcHits = badPath === '/chain-to-evil' ? 2 : 1;
      assert.equal(srcHits - hitsBefore, expectedSrcHits, `Insecure redirect must not retry (${badPath})`);
      assert.equal(fsSync.existsSync(curlPart), false, `Must remove partial file on ERR_INSECURE_REDIRECT (${badPath})`);
      assert.equal(evilHits, 0, `Destination evilServer hit count must be 0 after ${badPath} via curl`);

      const fetchPart = path.join(tmpBase, `bad-${badPath.replace(/\W+/g, '')}-fetch.part`);
      await assert.rejects(
        downloadFileWithResume(`http://127.0.0.1:${srcPort}${badPath}`, fetchPart, archiveBuf.length, {
          allowLoopback: true,
          timeoutMs: 3000,
        }),
        (err) => err?.code === 'ERR_INSECURE_REDIRECT',
      );
      assert.equal(evilHits, 0, `Destination evilServer hit count must be 0 after ${badPath} via fetch`);
    }

    // 4. Multi-hop (5 hops) + relative Location resolution (sub/hop1, ./nested/hop2, ../hop3?ok=1, /r/hop4, /archive-multihop.tar.gz)
    const destMulti = path.join(tmpBase, 'dl-multihop.part');
    const okMulti = await downloadFileWithCurl(`http://127.0.0.1:${srcPort}/r/start.tar.gz`, destMulti, archiveBuf.length, {
      curlBin,
      allowLoopback: true,
      timeoutMs: 5000,
    });
    assert.equal(okMulti.downloader, 'curl');
    assert.equal(crypto.createHash('sha256').update(await fs.readFile(destMulti)).digest('hex'), archiveSha);
    assert.deepEqual(multiHopTrace, [
      '/r/start.tar.gz',
      '/r/sub/hop1',
      '/r/sub/nested/hop2',
      '/r/sub/hop3',
      '/r/hop4',
      '/archive-multihop.tar.gz',
    ]);

    // 5. HTTPS downgrade & credential injection rejected
    assert.throws(
      () => validateRedirectTarget('http://cdn.mysql.com/a.tar.gz', { sourceProtocol: 'https:', allowLoopback: false }),
      (err) => err?.code === 'ERR_INSECURE_REDIRECT',
    );
    assert.throws(
      () =>
        validateRedirectTarget('http://127.0.0.1:8443/a.tar.gz', {
          sourceProtocol: 'https:',
          allowLoopback: true,
          allowedLoopbackOrigins: new Set(['https://127.0.0.1:8443']),
        }),
      (err) => err?.code === 'ERR_INSECURE_REDIRECT',
    );
    assert.throws(
      () => validateRedirectTarget('https://user:pass@cdn.mysql.com/a.tar.gz', { sourceProtocol: 'https:', allowLoopback: false }),
      (err) => err?.code === 'ERR_INSECURE_REDIRECT',
    );

    await assert.rejects(
      downloadFileWithCurl(`http://127.0.0.1:${srcPort}/to-http-official`, path.join(tmpBase, 'http-official.part'), archiveBuf.length, {
        curlBin,
        allowLoopback: true,
        timeoutMs: 3000,
      }),
      (err) => err?.code === 'ERR_INSECURE_REDIRECT',
    );

    if (process.platform !== 'win32') {
      const mockDir = path.join(tmpBase, 'mock-curl');
      await fs.mkdir(mockDir, { recursive: true });
      const invokeLog = path.join(mockDir, 'invoked.jsonl');
      const fakeCurlJs = path.join(mockDir, 'fake-curl.mjs');
      const fakeCurlSh = path.join(mockDir, 'fake-curl.sh');
      await fs.writeFile(
        fakeCurlJs,
        `import fs from 'node:fs';
const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('curl 8.0.0 mock\\n');
  process.exit(0);
}
if (args[0] !== '--disable') {
  process.stderr.write('Expected --disable first\\n');
  process.exit(90);
}
if (args.includes('-L') || args.includes('--location') || args.includes('-k') || args.includes('--insecure')) {
  process.stderr.write('Forbidden auto-redirect or insecure flag\\n');
  process.exit(91);
}
const getOpt = (flag) => {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : '';
};
const headerPath = getOpt('--dump-header');
const outPath = getOpt('--output');
const targetUrl = args[args.length - 1];
fs.appendFileSync(${JSON.stringify(invokeLog)}, JSON.stringify({ args, targetUrl }) + '\\n');
const archive = Buffer.from(${JSON.stringify(archiveBuf.toString('base64'))}, 'base64');
if (targetUrl === 'https://downloads.mysql.com/start.tar.gz') {
  fs.writeFileSync(headerPath, 'HTTP/2 302 \\r\\nlocation: https://cdn.mysql.com/final.tar.gz\\r\\n\\r\\n');
  fs.writeFileSync(outPath, 'redirect');
  process.stdout.write('302\\t' + targetUrl + '\\tHTTPS\\t8');
  process.exit(0);
}
if (targetUrl === 'https://cdn.mysql.com/final.tar.gz') {
  fs.writeFileSync(headerPath, 'HTTP/2 200 \\r\\n\\r\\n');
  fs.writeFileSync(outPath, archive);
  process.stdout.write('200\\t' + targetUrl + '\\tHTTPS\\t' + archive.length);
  process.exit(0);
}
if (targetUrl === 'https://downloads.mysql.com/downgrade.tar.gz') {
  fs.writeFileSync(headerPath, 'HTTP/2 302 \\r\\nlocation: http://cdn.mysql.com/final.tar.gz\\r\\n\\r\\n');
  fs.writeFileSync(outPath, '');
  process.stdout.write('302\\t' + targetUrl + '\\tHTTPS\\t0');
  process.exit(0);
}
if (targetUrl === 'https://downloads.mysql.com/to-untrusted.tar.gz') {
  fs.writeFileSync(headerPath, 'HTTP/2 302 \\r\\nlocation: https://evil.example.test/final.tar.gz\\r\\n\\r\\n');
  fs.writeFileSync(outPath, '');
  process.stdout.write('302\\t' + targetUrl + '\\tHTTPS\\t0');
  process.exit(0);
}
if (targetUrl === 'https://downloads.mysql.com/to-loopback.tar.gz') {
  fs.writeFileSync(headerPath, 'HTTP/2 302 \\r\\nlocation: http://127.0.0.1:${evilPort}/evil.tar.gz\\r\\n\\r\\n');
  fs.writeFileSync(outPath, '');
  process.stdout.write('302\\t' + targetUrl + '\\tHTTPS\\t0');
  process.exit(0);
}
process.exit(22);
`,
      );
      await fs.writeFile(
        fakeCurlSh,
        `#!/bin/sh\nexec "${process.execPath}" "${fakeCurlJs}" "$@"\n`,
        'utf8',
      );
      await fs.chmod(fakeCurlSh, 0o755);

      await fs.writeFile(invokeLog, '');
      const officialOk = await downloadFileWithCurl(
        'https://downloads.mysql.com/start.tar.gz',
        path.join(tmpBase, 'mock-ok.part'),
        archiveBuf.length,
        { curlBin: fakeCurlSh, allowLoopback: false, timeoutMs: 3000 },
      );
      assert.equal(officialOk.redirectHost, 'cdn.mysql.com');
      const okCalls = (await fs.readFile(invokeLog, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
      assert.deepEqual(
        okCalls.map((c) => c.targetUrl),
        ['https://downloads.mysql.com/start.tar.gz', 'https://cdn.mysql.com/final.tar.gz'],
      );
      assert.equal(okCalls[0].args[0], '--disable');
      assert.ok(okCalls[0].args.includes('=https'));

      for (const blockedUrl of [
        'https://downloads.mysql.com/downgrade.tar.gz',
        'https://downloads.mysql.com/to-untrusted.tar.gz',
      ]) {
        await fs.writeFile(invokeLog, '');
        await assert.rejects(
          downloadFileWithCurl(blockedUrl, path.join(tmpBase, 'mock-blocked.part'), archiveBuf.length, {
            curlBin: fakeCurlSh,
            allowLoopback: false,
            timeoutMs: 3000,
          }),
          (err) => err?.code === 'ERR_INSECURE_REDIRECT',
        );
        const calls = (await fs.readFile(invokeLog, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
        assert.deepEqual(calls.map((c) => c.targetUrl), [blockedUrl], `Rejected hop for ${blockedUrl} must never be requested`);
      }

      // Official HTTPS redirecting to loopback must ALSO fail even if allowLoopback=true
      await fs.writeFile(invokeLog, '');
      await assert.rejects(
        downloadFileWithCurl(
          'https://downloads.mysql.com/to-loopback.tar.gz',
          path.join(tmpBase, 'mock-https-loopback.part'),
          archiveBuf.length,
          { curlBin: fakeCurlSh, allowLoopback: true, timeoutMs: 3000 },
        ),
        (err) => err?.code === 'ERR_INSECURE_REDIRECT',
      );
      assert.equal(evilHits, 0, 'HTTPS -> loopback redirect must be blocked even when allowLoopback=true');
    }

    // 6. Redirect loop & >5 redirects rejected cleanly before hop 6
    await assert.rejects(
      downloadFileWithCurl(`http://127.0.0.1:${srcPort}/loop-a`, path.join(tmpBase, 'loop.part'), archiveBuf.length, {
        curlBin,
        allowLoopback: true,
        timeoutMs: 3000,
      }),
      (err) => err?.code === 'ERR_TOO_MANY_REDIRECTS',
    );
    assert.equal(loopAHits, 1);
    assert.equal(loopBHits, 1);

    await assert.rejects(
      downloadFileWithCurl(`http://127.0.0.1:${srcPort}/max/0`, path.join(tmpBase, 'max6.part'), archiveBuf.length, {
        curlBin,
        allowLoopback: true,
        timeoutMs: 3000,
      }),
      (err) => err?.code === 'ERR_TOO_MANY_REDIRECTS',
    );
    assert.equal(max6Hits, 0, 'Hop 6 beyond MAX_DOWNLOAD_REDIRECTS=5 must never be requested');

    // 8. Pinned SHA-256 mismatch still blocks extraction on redirected curl download
    const badShaHome = path.join(tmpBase, 'bad-sha-home');
    const badManifest = writeRedirManifest({ urlPath: '/valid-redirect', sha256: '0'.repeat(64) });
    await assert.rejects(
      installManagedComponent({
        component: 'node',
        target,
        userDataHome: badShaHome,
        manifest: badManifest,
        preferDownloader: 'curl',
        curlBin,
        timeoutMs: 5000,
      }),
      (err) => err?.code === 'ERR_CHECKSUM_MISMATCH',
    );
    assert.equal(fsSync.existsSync(path.join(resolveManagedNodeDir(badShaHome), 'current.json')), false);
    assert.deepEqual(await fs.readdir(resolveSetupTempDir(badShaHome)), []);

    // Confirm evilServer was live the entire test and received 0 requests until our direct probe
    assert.equal(evilHits, 0);
    const pingRes = await fetch(`http://127.0.0.1:${evilPort}/ping`);
    assert.equal(pingRes.status, 200);
    assert.equal(evilHits, 1);
    assert.deepEqual(evilPaths, ['/ping']);
  } finally {
    if (prevOverride === undefined) delete process.env.DBSTUDIO_MANIFEST_OVERRIDE;
    else process.env.DBSTUDIO_MANIFEST_OVERRIDE = prevOverride;
    srcServer.closeAllConnections?.();
    srcServer.close();
    evilServer.closeAllConnections?.();
    evilServer.close();
    await fs.rm(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
