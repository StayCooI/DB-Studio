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
  installManagedComponent,
  loadRuntimeManifest,
  resolveCurrentRuntimeTarget,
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
  execFileSync('tar', ['-czf', tarPath, '-C', path.join(baseDir, `src-${label}`), label]);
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
  execFileSync('tar', ['-czf', tarPath, '-C', path.join(baseDir, `src-${label}`), label]);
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
    execFileSync('tar', ['-czf', symTar, '-C', path.join(tmpBase, 'sym-src'), 'pkg']);
    symBuf = await fs.readFile(symTar);
    symSha = crypto.createHash('sha256').update(symBuf).digest('hex');
    symTarReady = true;
  } catch (err) {
    if (process.platform !== 'win32' || err?.code !== 'EPERM') throw err;
  }

  // Active route mode controller
  let mode = 'good';
  let slowChunkTimer = null;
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
      res.writeHead(200, { 'Content-Length': String(nodeArchive.buf.length) });
      res.write(nodeArchive.buf.subarray(0, 1024));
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
    setTimeout(() => ac.abort(), 150);
    await assert.rejects(
      installManagedComponent({ component: 'mysql', target, userDataHome, manifest: m, signal: ac.signal }),
      (e) => e?.code === 'ERR_SETUP_CANCELLED',
    );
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
    const worker = spawn(process.execPath, ['--input-type=module', '-e', killWorkerScript], {
      cwd: ROOT,
      env: { ...process.env, DBSTUDIO_MANIFEST_OVERRIDE: manifestPath },
      stdio: 'ignore',
    });
    await new Promise((r) => setTimeout(r, 250));
    worker.kill('SIGKILL');
    await new Promise((r) => worker.once('close', r));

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
    await fs.rm(tmpBase, { recursive: true, force: true });
  }
});
