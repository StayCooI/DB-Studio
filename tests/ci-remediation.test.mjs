import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  ensureLinuxMysqlLibaioCompat,
  findVerifiedSystemLibaio1t64,
  inspectMysqlRuntime,
  installManagedComponent,
  loadRuntimeManifest,
  parseElfSharedLibraryHeader,
  RUNTIME_STATES,
  verifySystemLibaioPackageOwner,
} from '../scripts/runtime-manager.mjs';
import {
  assertProgressPersistenceContract,
  extractProgressSnapshotSummary,
} from '../scripts/verify-browser-smoke.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const WORKFLOW_PATH = path.join(ROOT, '.github/workflows/release-matrix-ci.yml');
const WIN_BOOTSTRAP_PATH = path.join(ROOT, 'scripts/setup-bootstrap.ps1');

function sha256Hex(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function makeElf64Header({ eiClass = 2, eiData = 1, eType = 3, eMachine = 62 } = {}) {
  const buf = Buffer.alloc(64);
  buf[0] = 0x7f;
  buf[1] = 0x45;
  buf[2] = 0x4c;
  buf[3] = 0x46;
  buf[4] = eiClass;
  buf[5] = eiData;
  buf[6] = 1;
  buf.writeUInt16LE(eType, 16);
  buf.writeUInt16LE(eMachine, 18);
  buf.writeUInt32LE(1, 20);
  return buf;
}

function buildSampleProgressRecord({
  revision = 1,
  examAttemptId = 'attempt-qlns-1',
  submittedSql = 'CREATE TABLE SACH (MASACH VARCHAR(10) PRIMARY KEY);',
  gradingStatus = 'mixed_sql_passed',
  gradePassed = true,
  includeHistory = true,
  includeSubmission = true,
  practiceSql = 'SELECT * FROM DangKy;',
} = {}) {
  const tables = {
    preferences: [
      { key: 'theme', value: 'ivory', updatedAt: 1000 },
      { key: 'layoutPrefs', value: { 'split.sql-mock-exam': 42 }, updatedAt: 1001 },
    ],
    sqlDrafts: practiceSql !== null
      ? [{ questionId: 'dkh-20242-b2', sql: practiceSql, updatedAt: 1002 }]
      : [],
    mistakeRecords: [
      { questionId: 'dkh-20242-b2', reviewStatus: 'practicing', lastWrongAt: 1003 },
    ],
    sqlMockExamSessions: includeHistory
      ? [{
          sessionId: examAttemptId,
          examSetId: 'qlnhasach-20252',
          status: 'submitted',
          startedAt: 1010,
          submittedAt: 1020,
          drafts: { 'qlns-20252-q1': submittedSql },
        }]
      : [],
    sqlExamSubmissions: includeSubmission
      ? [{
          submissionId: examAttemptId,
          sessionId: examAttemptId,
          examSetId: 'qlnhasach-20252',
          questions: [{ questionId: 'qlns-20252-q1', sql: submittedSql }],
        }]
      : [],
    sqlExamGradingResults: includeSubmission && gradingStatus
      ? [{
          submissionId: examAttemptId,
          questions: {
            'qlns-20252-q1': {
              status: gradingStatus,
              grade: { passed: gradePassed, earnedPoints: gradePassed ? 1 : 0 },
            },
          },
        }]
      : [],
  };
  const sha256 = sha256Hex(JSON.stringify({ revision, tables }));
  return {
    ok: true,
    exists: true,
    revision,
    sha256,
    payload: {
      schemaVersion: 2,
      exportedAt: '2026-12-06T14:00:00.000Z',
      tables,
    },
  };
}

// =========================================================================
// WP1 — Windows MySQL Downloader Contract & Partial Cleanup
// =========================================================================

test('WP1: workflow enforces curl.exe HTTPS-only Windows MySQL downloader and keeps setup-bootstrap.ps1 scoped to Node.js', async () => {
  const [yml, psBoot] = await Promise.all([
    fs.readFile(WORKFLOW_PATH, 'utf8'),
    fs.readFile(WIN_BOOTSTRAP_PATH, 'utf8'),
  ]);

  // Scoped push branch without Force/broad wildcard
  assert.match(yml, /branches:\s*\n\s+-\s*release\/v1\.0\.0-ci-round5\b/);
  assert.match(yml, /permissions:\s*\n\s+contents:\s*read\b/);
  assert.equal(/continue-on-error:\s*true/.test(yml), false, 'Workflow must never hide failures with continue-on-error');

  // Verify .gitattributes locks LF for SVG/scripts/JSON and binary for PDF/PNG/JPG
  const gitattrs = await fs.readFile(path.join(ROOT, '.gitattributes'), 'utf8');
  assert.match(gitattrs, /^\*\.svg\s+text\s+eol=lf$/m);
  assert.match(gitattrs, /^\*\.sh\s+text\s+eol=lf$/m);
  assert.match(gitattrs, /^\*\.command\s+text\s+eol=lf$/m);
  assert.match(gitattrs, /^\*\.pdf\s+binary$/m);
  assert.match(gitattrs, /^\*\.png\s+binary$/m);
  assert.match(gitattrs, /^\*\.jpg\s+binary$/m);

  // Windows provisioning: ci-logs initialized first, curl.exe array args, HTTPS strict, exit-code checked, no Invoke-WebRequest / insecure flags
  assert.match(yml, /New-Item -ItemType Directory -Force -Path 'ci-logs'/);
  assert.match(yml, /mysql-download\.log/);
  assert.equal(/Invoke-WebRequest/.test(yml), false, 'Windows MySQL workflow provisioning must not use Invoke-WebRequest');
  assert.match(yml, /curl\.exe\s+@curlArgs/);
  assert.match(yml, /'--proto',\s*'=https'/);
  assert.match(yml, /'--proto-redir',\s*'=https'/);
  assert.match(yml, /Invoke-CheckedNative/);
  assert.equal(/curl[^\n]*\s(?:-k|--insecure)\b/.test(yml), false);
  assert.equal(/User-Agent|Mozilla\/5\.0/i.test(yml), false, 'Must not spoof browser User-Agent in workflow');

  // Verify setup-bootstrap.ps1 still only downloads Node dynamically from manifest URL (nodejs.org), never Oracle MySQL
  assert.match(psBoot, /\$nodeSpec\.url/);
  assert.equal(/mysql/i.test(psBoot.match(/Invoke-WebRequest[^\n]*/)?.[0] ?? ''), false);
  const manifest = loadRuntimeManifest();
  assert.match(manifest.targets['windows-x64'].node.url, /^https:\/\/nodejs\.org\//);
});

test('WP1: runtime manifest rejects non-HTTPS or unapproved mirror hosts', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-wp1-manifest-'));
  const origOverride = process.env.DBSTUDIO_MANIFEST_OVERRIDE;
  try {
    const prodManifest = loadRuntimeManifest();
    assert.equal(prodManifest.targets['windows-x64'].mysql.version, '8.4.11');
    assert.match(prodManifest.targets['windows-x64'].mysql.url, /^https:\/\/downloads\.mysql\.com\//);
    assert.match(prodManifest.targets['windows-x64'].mysql.fallbackUrl, /^https:\/\/dev\.mysql\.com\//);

    const badManifest = structuredClone(prodManifest);
    badManifest.targets['windows-x64'].mysql.fallbackUrl = 'https://evil-mirror.example.com/mysql.zip';
    const badPath = path.join(tmpDir, 'bad-manifest.json');
    await fs.writeFile(badPath, JSON.stringify(badManifest, null, 2));

    // Delete env override so allowLoopbackOverride is false (simulating strict production load)
    delete process.env.DBSTUDIO_MANIFEST_OVERRIDE;
    assert.throws(() => loadRuntimeManifest(badPath), /Untrusted runtime download host rejected/);

    const httpManifest = structuredClone(prodManifest);
    httpManifest.targets['windows-x64'].mysql.url = 'http://downloads.mysql.com/archives/mysql.zip';
    const httpPath = path.join(tmpDir, 'http-manifest.json');
    await fs.writeFile(httpPath, JSON.stringify(httpManifest, null, 2));
    assert.throws(() => loadRuntimeManifest(httpPath), /Unsafe non-HTTPS runtime URL rejected/);
  } finally {
    if (origOverride !== undefined) process.env.DBSTUDIO_MANIFEST_OVERRIDE = origOverride;
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('WP1: fallback download succeeds after primary 403 and checksum mismatch rejects extraction & cleans partial files', async () => {
  const curlCmd = process.platform === 'win32' ? 'curl.exe' : 'curl';
  const curlCheck = spawnSync(curlCmd, ['--version'], { encoding: 'utf8' });
  assert.equal(curlCheck.status, 0, `${curlCmd} must be available`);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-wp1-http-'));
  const srvPort = await new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      if (req.url === '/primary.tar.gz') {
        res.statusCode = 403;
        res.end('Akamai Technical Difficulties');
        return;
      }
      if (req.url === '/ok.tar.gz') {
        res.statusCode = 200;
        res.end(srv._archiveBuf);
        return;
      }
      if (req.url === '/tampered.tar.gz') {
        res.statusCode = 200;
        res.end(Buffer.from('corrupted-payload-bytes'));
        return;
      }
      res.statusCode = 404;
      res.end('not found');
    });
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      srv._port = srv.address().port;
      srv._close = () => {
        srv.closeAllConnections?.();
        return new Promise((r) => srv.close(r));
      };
      resolve(srv);
    });
  });

  try {
    // 1. Verify curl fails closed on HTTP 403 without creating output with -f
    const failPart = path.join(tmpDir, '403.part');
    const failStatus = await new Promise((resolve, reject) => {
      const child = spawn(
        curlCmd,
        ['-fsSL', '--max-time', '10', `http://127.0.0.1:${srvPort._port}/primary.tar.gz`, '-o', failPart],
        { stdio: 'ignore' },
      );
      child.once('error', reject);
      child.once('close', (code) => resolve(code ?? 1));
    });
    assert.notEqual(failStatus, 0, 'curl -f must exit non-zero on HTTP 403');
    assert.equal(await fs.access(failPart).then(() => true).catch(() => false), false, 'curl -f must not leave partial 403 file');

    // 2. Build a real valid Node tarball fixture to verify primary 403 -> fallback 200 & checksum failure behavior
    const srcRoot = path.join(tmpDir, 'fixture-src', 'node-v24.23.0-test');
    const binDir = path.join(srcRoot, 'bin');
    await fs.mkdir(binDir, { recursive: true });
    const fakeNode = path.join(binDir, process.platform === 'win32' ? 'node.exe' : 'node');
    if (process.platform === 'win32') {
      await fs.copyFile(process.execPath, fakeNode);
    } else {
      await fs.writeFile(fakeNode, '#!/bin/sh\necho "v24.23.0"\n', 'utf8');
      await fs.chmod(fakeNode, 0o755);
    }

    const tgzPath = path.join(tmpDir, 'ok.tar.gz');
    execFileSync('tar', ['-czf', tgzPath, '-C', path.join(tmpDir, 'fixture-src'), 'node-v24.23.0-test']);
    srvPort._archiveBuf = await fs.readFile(tgzPath);
    const archiveSha = sha256Hex(srvPort._archiveBuf);

    const userDataHome = path.join(tmpDir, 'profile');
    const manifestPath = path.join(tmpDir, 'manifest.json');
    const baseManifest = loadRuntimeManifest();
    const targetKey = `${process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux'}-${process.arch === 'arm64' ? 'arm64' : 'x64'}`;
    baseManifest.targets[targetKey].node = {
      ...baseManifest.targets[targetKey].node,
      url: `http://127.0.0.1:${srvPort._port}/primary.tar.gz`,
      fallbackUrl: `http://127.0.0.1:${srvPort._port}/ok.tar.gz`,
      sizeBytes: srvPort._archiveBuf.length,
      sha256: archiveSha,
      archiveType: 'tar.gz',
      binaryRelativePath: process.platform === 'win32' ? 'bin/node.exe' : 'bin/node',
    };
    await fs.writeFile(manifestPath, JSON.stringify(baseManifest, null, 2));

    const prevOverride = process.env.DBSTUDIO_MANIFEST_OVERRIDE;
    process.env.DBSTUDIO_MANIFEST_OVERRIDE = manifestPath;
    try {
      const installed = await installManagedComponent({
        component: 'node',
        userDataHome,
        target: targetKey,
        manifest: loadRuntimeManifest(manifestPath),
      });
      assert.equal(installed.sha256, archiveSha);

      // Tampered checksum test -> rejects and never writes node pointer or extracts
      const badManifest = structuredClone(baseManifest);
      badManifest.targets[targetKey].node.url = `http://127.0.0.1:${srvPort._port}/tampered.tar.gz`;
      delete badManifest.targets[targetKey].node.fallbackUrl;
      badManifest.targets[targetKey].node.sizeBytes = Buffer.byteLength('corrupted-payload-bytes');
      const userDataHome2 = path.join(tmpDir, 'profile-bad');
      await assert.rejects(
        () => installManagedComponent({
          component: 'node',
          userDataHome: userDataHome2,
          target: targetKey,
          manifest: badManifest,
        }),
        /SHA-256.*không khớp/,
      );
      const tmpSetupEntries = await fs.readdir(path.join(userDataHome2, 'tmp-setup', 'sessions')).catch(() => []);
      assert.equal(tmpSetupEntries.length, 0, 'Session temp files must be cleaned after checksum rejection');
    } finally {
      if (prevOverride === undefined) delete process.env.DBSTUDIO_MANIFEST_OVERRIDE;
      else process.env.DBSTUDIO_MANIFEST_OVERRIDE = prevOverride;
    }
  } finally {
    await srvPort._close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

// =========================================================================
// WP2 — Ubuntu 24.04 libaio1t64 ABI & Non-Root Compatibility Shim
// =========================================================================

test('WP2: parseElfSharedLibraryHeader validates ELF64 LSB ET_DYN EM_X86_64 and rejects invalid variants', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-wp2-elf-'));
  try {
    const validPath = path.join(tmpDir, 'valid.so');
    const elf32Path = path.join(tmpDir, 'elf32.so');
    const arm64Path = path.join(tmpDir, 'arm64.so');
    const execPath = path.join(tmpDir, 'exec.bin');
    const textPath = path.join(tmpDir, 'plain.txt');

    await fs.writeFile(validPath, makeElf64Header({ eiClass: 2, eiData: 1, eType: 3, eMachine: 62 }));
    await fs.writeFile(elf32Path, makeElf64Header({ eiClass: 1, eiData: 1, eType: 3, eMachine: 3 }));
    await fs.writeFile(arm64Path, makeElf64Header({ eiClass: 2, eiData: 1, eType: 3, eMachine: 183 }));
    await fs.writeFile(execPath, makeElf64Header({ eiClass: 2, eiData: 1, eType: 2, eMachine: 62 }));
    await fs.writeFile(textPath, 'not-an-elf-file-here');

    const ok = parseElfSharedLibraryHeader(validPath);
    assert.equal(ok.valid, true);
    assert.equal(ok.machine, 62);

    assert.equal(parseElfSharedLibraryHeader(elf32Path).valid, false);
    assert.equal(parseElfSharedLibraryHeader(arm64Path).machine, 183);
    assert.equal(parseElfSharedLibraryHeader(execPath).valid, false);
    assert.equal(parseElfSharedLibraryHeader(textPath).valid, false);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('WP2: findVerifiedSystemLibaio1t64 enforces package ownership, trusted root, architecture, and permissions', async (t) => {
  const rawTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-wp2-sys-'));
  const tmpDir = await fs.realpath(rawTmp);
  try {
    const trustedDir = path.join(tmpDir, 'usr-lib');
    const outsideDir = path.join(tmpDir, 'outside');
    await fs.mkdir(trustedDir, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });

    const validLib = path.join(trustedDir, 'libaio.so.1t64.0.4');
    await fs.writeFile(validLib, makeElf64Header());
    if (process.platform !== 'win32') await fs.chmod(validLib, 0o644);

    // 1. Valid ELF + dpkg-query ownership passes
    const mockDpkgOk = (cmd, args) => {
      if (cmd === 'dpkg-query' && args[0] === '-S') {
        return { status: 0, stdout: `libaio1t64:amd64: ${validLib}\n`, stderr: '' };
      }
      return { status: 1, error: { code: 'ENOENT' }, stdout: '', stderr: '' };
    };
    const found = findVerifiedSystemLibaio1t64({
      arch: 'x64',
      trustedRoots: [trustedDir],
      candidatePaths: [validLib],
      spawnSyncImpl: mockDpkgOk,
    });
    assert.equal(found.found, true);
    assert.equal(found.realPath, validLib);
    assert.match(found.packageOwner, /libaio1t64:amd64/);

    // 2. Unowned file fails closed under dpkg-query
    const unowned = findVerifiedSystemLibaio1t64({
      arch: 'x64',
      trustedRoots: [trustedDir],
      candidatePaths: [validLib],
      spawnSyncImpl: () => ({ status: 1, stdout: '', stderr: 'dpkg-query: no path found' }),
    });
    assert.equal(unowned.found, false);
    assert.match(unowned.reason, /dpkg-query/);

    // 3. Wrong arch fails closed
    const badArch = findVerifiedSystemLibaio1t64({
      arch: 'arm64',
      trustedRoots: [trustedDir],
      candidatePaths: [validLib],
      spawnSyncImpl: mockDpkgOk,
    });
    assert.equal(badArch.found, false);

    if (process.platform !== 'win32') {
      // 4. Symlink escaping outside trusted root rejected
      const outsideElf = path.join(outsideDir, 'evil.so');
      await fs.writeFile(outsideElf, makeElf64Header());
      const escapingCand = path.join(trustedDir, 'libaio.so.1t64');
      await fs.symlink(outsideElf, escapingCand);
      const escRes = findVerifiedSystemLibaio1t64({
        arch: 'x64',
        trustedRoots: [trustedDir],
        candidatePaths: [escapingCand],
        spawnSyncImpl: mockDpkgOk,
      });
      assert.equal(escRes.found, false);
      assert.match(escRes.reason, /ngoài thư mục hệ thống tin cậy/);
      await fs.unlink(escapingCand);

      // 5. World-writable file rejected
      const wwLib = path.join(trustedDir, 'libaio.ww.so');
      await fs.writeFile(wwLib, makeElf64Header());
      await fs.chmod(wwLib, 0o666);
      const wwRes = findVerifiedSystemLibaio1t64({
        arch: 'x64',
        trustedRoots: [trustedDir],
        candidatePaths: [wwLib],
        spawnSyncImpl: mockDpkgOk,
      });
      assert.equal(wwRes.found, false);
      assert.match(wwRes.reason, /quyền ghi công cộng/);
    } else {
      t.diagnostic('POSIX symlink/chmod checks skipped on win32');
    }

    // 6. Direct verifySystemLibaioPackageOwner fail-closed if wrong package owns path
    const wrongOwner = verifySystemLibaioPackageOwner(validLib, validLib, {
      spawnSyncImpl: () => ({ status: 0, stdout: `some-other-pkg: ${validLib}\n`, stderr: '' }),
    });
    assert.equal(wrongOwner.verified, false);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('WP2: ensureLinuxMysqlLibaioCompat creates idempotent local compat symlink cleanly and fails closed on unsafe state', async (t) => {
  if (process.platform === 'win32') {
    t.skip('POSIX symlink compatibility test runs on darwin/linux');
    return;
  }
  const rawTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-wp2-compat-'));
  const tmpDir = await fs.realpath(rawTmp);
  try {
    const trustedDir = path.join(tmpDir, 'syslib');
    const sysLibFile = path.join(trustedDir, 'libaio.so.1t64');
    await fs.mkdir(trustedDir, { recursive: true });
    await fs.writeFile(sysLibFile, makeElf64Header());
    await fs.chmod(sysLibFile, 0o644);

    const mysqlDir = path.join(tmpDir, 'mysql-8.4.11');
    await fs.mkdir(path.join(mysqlDir, 'bin'), { recursive: true });
    await fs.mkdir(path.join(mysqlDir, 'lib', 'private'), { recursive: true });
    await fs.writeFile(path.join(mysqlDir, 'bin', 'mysqld'), 'dummy-mysqld');
    await fs.writeFile(path.join(mysqlDir, 'bin', 'mysql'), 'dummy-mysql');

    const compatLink = path.join(mysqlDir, 'lib', 'private', 'libaio.so.1');
    const mockFindLibaio = () => ({
      found: true,
      candidatePath: sysLibFile,
      realPath: sysLibFile,
      packageOwner: `libaio1t64:amd64: ${sysLibFile}`,
    });
    const mockSpawn = (cmd, args) => {
      if (cmd === 'readelf') return { status: 0, stdout: ' 0x000000000000001d (RUNPATH) Library runpath: [$ORIGIN/../lib/private]\n' };
      return { status: 1, error: { code: 'ENOENT' }, stdout: '' };
    };
    // Simulate ldd resolving libaio.so.1 once <mysqlDir>/lib/private/libaio.so.1 exists
    const fsSync = await import('node:fs');
    const mockCheckLibs = (binPath) => {
      let resolved = false;
      try {
        resolved = fsSync.realpathSync(compatLink) === sysLibFile;
      } catch {
        resolved = false;
      }
      return {
        checked: true,
        missing: resolved ? [] : ['libaio.so.1'],
        binPath,
      };
    };

    // 1. Creates symlink and passes re-ldd
    const created = ensureLinuxMysqlLibaioCompat(mysqlDir, {
      platform: 'linux',
      arch: 'x64',
      spawnSyncImpl: mockSpawn,
      findLibaio: mockFindLibaio,
      checkLibs: mockCheckLibs,
    });
    assert.equal(created.ok, true);
    assert.equal(created.status, 'created');
    assert.equal(created.runpath.hasOriginLibPrivate, true);
    assert.equal(fsSync.lstatSync(compatLink).isSymbolicLink(), true);
    assert.equal(fsSync.readlinkSync(compatLink), sysLibFile);

    // 2. If another pre-check calls ensureLinuxMysqlLibaioCompat when ldd already resolved -> not_needed
    const notNeeded = ensureLinuxMysqlLibaioCompat(mysqlDir, {
      platform: 'linux',
      arch: 'x64',
      spawnSyncImpl: mockSpawn,
      findLibaio: mockFindLibaio,
      checkLibs: mockCheckLibs,
    });
    assert.equal(notNeeded.ok, true);
    assert.equal(notNeeded.status, 'not_needed');

    // 3. Even when ldd still ran before symlink check, identical symlink returns already_present
    const alreadyPresent = ensureLinuxMysqlLibaioCompat(mysqlDir, {
      platform: 'linux',
      arch: 'x64',
      spawnSyncImpl: mockSpawn,
      findLibaio: mockFindLibaio,
      checkLibs: (() => {
        let calls = 0;
        return () => ({ checked: true, missing: (calls += 1) <= 2 ? ['libaio.so.1'] : [] });
      })(),
    });
    assert.equal(alreadyPresent.ok, true);
    assert.equal(alreadyPresent.status, 'already_present');

    // 4. Rejects unsafe pre-existing symlink pointing elsewhere
    await fs.unlink(compatLink);
    await fs.symlink('/tmp/some-unrelated-target', compatLink);
    const unsafeRes = ensureLinuxMysqlLibaioCompat(mysqlDir, {
      platform: 'linux',
      arch: 'x64',
      spawnSyncImpl: mockSpawn,
      findLibaio: mockFindLibaio,
      checkLibs: () => ({ checked: true, missing: ['libaio.so.1'] }),
    });
    assert.equal(unsafeRes.ok, false);
    assert.equal(unsafeRes.code, 'ERR_UNSAFE_COMPAT_SYMLINK');

    // 5. Rejects overwriting regular file
    await fs.unlink(compatLink);
    await fs.writeFile(compatLink, 'regular-file-not-symlink');
    const regRes = ensureLinuxMysqlLibaioCompat(mysqlDir, {
      platform: 'linux',
      arch: 'x64',
      spawnSyncImpl: mockSpawn,
      findLibaio: mockFindLibaio,
      checkLibs: () => ({ checked: true, missing: ['libaio.so.1'] }),
    });
    assert.equal(regRes.ok, false);
    assert.equal(regRes.status, 'existing_non_symlink');

    // 6. Fails closed when neither libaio.so.1 nor libaio.so.1t64 exists
    await fs.unlink(compatLink);
    const missingBoth = ensureLinuxMysqlLibaioCompat(mysqlDir, {
      platform: 'linux',
      arch: 'x64',
      spawnSyncImpl: mockSpawn,
      findLibaio: () => ({ found: false, reason: 'Không tìm thấy libaio.so.1t64.' }),
      checkLibs: () => ({ checked: true, missing: ['libaio.so.1'] }),
    });
    assert.equal(missingBoth.ok, false);
    assert.equal(missingBoth.code, 'ERR_MISSING_SYSTEM_LIBRARY');

    // 7. Fails closed if ldd still reports missing after symlink creation
    const lddStillFails = ensureLinuxMysqlLibaioCompat(mysqlDir, {
      platform: 'linux',
      arch: 'x64',
      spawnSyncImpl: mockSpawn,
      findLibaio: mockFindLibaio,
      checkLibs: () => ({ checked: true, missing: ['libaio.so.1'] }),
    });
    assert.equal(lddStillFails.ok, false);
    assert.equal(lddStillFails.status, 'ldd_still_missing');

    // 8. Non-linux short-circuit
    assert.equal(ensureLinuxMysqlLibaioCompat(mysqlDir, { platform: 'darwin' }).status, 'not_linux');

    // 9. inspectMysqlRuntime never modifies external/override MySQL directory
    const extBase = path.join(tmpDir, 'external-mysql');
    await fs.mkdir(path.join(extBase, 'bin'), { recursive: true });
    await fs.mkdir(path.join(extBase, 'lib', 'private'), { recursive: true });
    await fs.writeFile(path.join(extBase, 'bin', 'mysqld'), '#!/bin/sh\necho "mysqld Ver 8.4.11"\n', { mode: 0o755 });
    const inspectedExt = inspectMysqlRuntime({
      env: { MYSQL_BASEDIR: extBase, DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY: '1' },
      userDataHome: path.join(tmpDir, 'user-profile'),
      target: 'macos-arm64',
    });
    assert.equal(inspectedExt.source, 'override');
    assert.deepEqual(await fs.readdir(path.join(extBase, 'lib', 'private')), []);

    // 10. Workflow Linux provisioning invokes ensureLinuxMysqlLibaioCompat cleanly without /usr/lib symlink
    const yml = await fs.readFile(WORKFLOW_PATH, 'utf8');
    assert.match(yml, /ensureLinuxMysqlLibaioCompat\('\/usr\/local\/mysql'\)/);
    assert.equal(/ln -s[^\n]*\/usr\/lib/.test(yml), false, 'Must not mutate /usr/lib with system-wide symlinks');
    assert.notEqual(RUNTIME_STATES.CORRUPTED, undefined);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

// =========================================================================
// WP3 — Progress Persistence Contract (All 6 Required Regression Cases)
// =========================================================================

test('WP3 Case 1: Revision increases across reload (2 -> 3 -> 3 -> 3) passes with identical content', () => {
  const afterExam = buildSampleProgressRecord({ revision: 2 });
  const afterReload = buildSampleProgressRecord({ revision: 3 });
  const beforeStop = buildSampleProgressRecord({ revision: 3 });
  const afterRestart = buildSampleProgressRecord({ revision: 3 });

  const res = assertProgressPersistenceContract({
    afterExam,
    afterReload,
    beforeStop,
    afterRestart,
    expectedSql: 'CREATE TABLE SACH (MASACH VARCHAR(10) PRIMARY KEY);',
  });
  assert.equal(res.passed, true);
  assert.deepEqual(res.revisions, { afterExam: 2, afterReload: 3, beforeStop: 3, afterRestart: 3 });
  assert.equal(res.lateFlushExplanation, null);
});

test('WP3 Case 2: Revision increases after final UI action before stop (3 -> 3 -> 4 -> 4, Run 47656729390 pattern) passes', () => {
  const afterExam = buildSampleProgressRecord({ revision: 3, practiceSql: 'SELECT 1;' });
  const afterReload = buildSampleProgressRecord({ revision: 3, practiceSql: 'SELECT 1;' });
  const beforeStop = buildSampleProgressRecord({ revision: 4, practiceSql: 'SELECT 1;' });
  const afterRestart = buildSampleProgressRecord({ revision: 4, practiceSql: 'SELECT 1;' });

  const res = assertProgressPersistenceContract({
    afterExam,
    afterReload,
    beforeStop,
    afterRestart,
    expectedSql: 'CREATE TABLE SACH (MASACH VARCHAR(10) PRIMARY KEY);',
  });
  assert.equal(res.passed, true);
  assert.deepEqual(res.revisions, { afterExam: 3, afterReload: 3, beforeStop: 4, afterRestart: 4 });
});

test('WP3 Case 3: Late acknowledged mutation during shutdown passes ONLY with HTTP-200 PUT ack and fails if unacknowledged', () => {
  const afterExam = buildSampleProgressRecord({ revision: 3 });
  const afterReload = buildSampleProgressRecord({ revision: 4 });
  const beforeStop = buildSampleProgressRecord({ revision: 4, practiceSql: 'SELECT 1;' });
  const afterRestart = buildSampleProgressRecord({ revision: 5, practiceSql: 'SELECT 1;\n-- flushed' });

  // Without acked PUT -> must fail closed (never blind >=)
  assert.throws(
    () =>
      assertProgressPersistenceContract({
        afterExam,
        afterReload,
        beforeStop,
        afterRestart,
        expectedSql: 'CREATE TABLE SACH (MASACH VARCHAR(10) PRIMARY KEY);',
        ackedPutRevisions: [{ revision: 4, sha256: beforeStop.sha256 }],
      }),
    /Unacknowledged revision jump across restart/,
  );

  // With matching HTTP-200 PUT ack -> passes cleanly with explanation
  const res = assertProgressPersistenceContract({
    afterExam,
    afterReload,
    beforeStop,
    afterRestart,
    expectedSql: 'CREATE TABLE SACH (MASACH VARCHAR(10) PRIMARY KEY);',
    ackedPutRevisions: [
      { revision: 4, sha256: beforeStop.sha256 },
      { revision: 5, sha256: afterRestart.sha256 },
    ],
  });
  assert.equal(res.passed, true);
  assert.match(res.lateFlushExplanation, /late HTTP-200 acknowledged revision 5/);
});

test('WP3 Case 4: Restart preserves attempt ID, submitted SQL, grading result, exam history, and learning progress', () => {
  const rec = buildSampleProgressRecord({
    revision: 6,
    examAttemptId: 'attempt-custom-99',
    submittedSql: 'CREATE TABLE SACH (MASACH VARCHAR(10) PRIMARY KEY);',
    practiceSql: 'SELECT MASV FROM SINHVIEN;',
  });
  const summary = extractProgressSnapshotSummary(rec);
  assert.equal(summary.examAttemptId, 'attempt-custom-99');
  assert.equal(summary.submissionId, 'attempt-custom-99');
  assert.equal(summary.gradingStatus, 'mixed_sql_passed');
  assert.equal(summary.gradePassed, true);
  assert.equal(summary.practiceDraftSql, 'SELECT MASV FROM SINHVIEN;');
  assert.deepEqual(summary.preferenceKeys, ['layoutPrefs', 'theme']);
});

test('WP3 Case 5: Revision regression across reload or restart fails closed', () => {
  const afterExam = buildSampleProgressRecord({ revision: 4 });
  const afterReload = buildSampleProgressRecord({ revision: 4 });
  const beforeStop = buildSampleProgressRecord({ revision: 4 });
  const regressedRestart = buildSampleProgressRecord({ revision: 3 });

  assert.throws(
    () =>
      assertProgressPersistenceContract({
        afterExam,
        afterReload,
        beforeStop,
        afterRestart: regressedRestart,
        expectedSql: 'CREATE TABLE SACH (MASACH VARCHAR(10) PRIMARY KEY);',
      }),
    /Progress revision regressed across restart/,
  );

  assert.throws(
    () =>
      assertProgressPersistenceContract({
        afterExam,
        afterReload: buildSampleProgressRecord({ revision: 3 }),
        beforeStop,
        afterRestart: beforeStop,
        expectedSql: 'CREATE TABLE SACH (MASACH VARCHAR(10) PRIMARY KEY);',
      }),
    /Progress revision regressed across reload/,
  );
});

test('WP3 Case 6: Missing exam history, lost grading status, or mutated SQL fails even if revision equals beforeStop', () => {
  const base = buildSampleProgressRecord({ revision: 4 });
  const missingHistory = buildSampleProgressRecord({ revision: 4, includeHistory: false });
  assert.throws(
    () =>
      assertProgressPersistenceContract({
        afterExam: base,
        afterReload: base,
        beforeStop: base,
        afterRestart: missingHistory,
        expectedSql: 'CREATE TABLE SACH (MASACH VARCHAR(10) PRIMARY KEY);',
      }),
    /tables digest mutated|Missing closed exam attempt ID/,
  );

  // Even if both beforeStop and afterRestart lack history at equal revision, contract rejects missing exam history
  assert.throws(
    () =>
      assertProgressPersistenceContract({
        afterExam: missingHistory,
        afterReload: missingHistory,
        beforeStop: missingHistory,
        afterRestart: missingHistory,
        expectedSql: 'CREATE TABLE SACH (MASACH VARCHAR(10) PRIMARY KEY);',
      }),
    /Missing closed exam attempt ID/,
  );

  // Wrong grading status rejected
  const failedGrade = buildSampleProgressRecord({ revision: 4, gradingStatus: 'mixed_sql_failed', gradePassed: false });
  assert.throws(
    () =>
      assertProgressPersistenceContract({
        afterExam: failedGrade,
        afterReload: failedGrade,
        beforeStop: failedGrade,
        afterRestart: failedGrade,
        expectedSql: 'CREATE TABLE SACH (MASACH VARCHAR(10) PRIMARY KEY);',
      }),
    /Unexpected grading status/,
  );
});

// =========================================================================
// WP1 Round 4 — Portable ESM Imports & Child Inline Script Regression
// =========================================================================

test('WP1 Round 4: child ESM inline scripts use file:// URLs cleanly across spaces, Unicode, and Windows drive semantics', async () => {
  const urlMod = await import('node:url');

  // 1. Static repo scan across tests/ and scripts/: zero raw filesystem path expressions in inline ESM import statements
  for (const relDir of ['tests', 'scripts']) {
    const absDir = path.join(ROOT, relDir);
    const entries = await fs.readdir(absDir, { recursive: true });
    for (const relFile of entries) {
      if (!/\.(?:mjs|ts|mts|js)$/.test(String(relFile))) continue;
      const content = await fs.readFile(path.join(absDir, String(relFile)), 'utf8');
      const badMatches = content.match(/import\s+(?:type\s+)?[\s\S]{0,120}\s+from\s+\$\{JSON\.stringify\(path\.(?:resolve|join)/g);
      assert.equal(
        badMatches,
        null,
        `Found non-URL raw filesystem path inside inline ESM import in ${relDir}/${relFile}: ${badMatches?.[0]}`,
      );
      const manualSlashImport = content.match(/import\s+[\s\S]{0,120}\.replace\(\/\\\\\/g/g);
      assert.equal(
        manualSlashImport,
        null,
        `Found manual backslash replacement instead of pathToFileURL in ${relDir}/${relFile}`,
      );
    }
  }

  // 2. Real child `--input-type=module -e` process importing a temporary module under spaces + Unicode path via pathToFileURL
  const tmpBase = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'DB Studio ESM Tiếng Việt '));
  try {
    const modDir = path.join(tmpBase, 'thư mục con #1');
    await fs.mkdir(modDir, { recursive: true });
    const modPath = path.join(modDir, 'sample-esm.mjs');
    await fs.writeFile(modPath, 'export const okTag = "ESM_UNICODE_SPACE_OK";\n', 'utf8');

    const modUrl = urlMod.pathToFileURL(modPath).href;
    assert.ok(modUrl.startsWith('file:///'));
    assert.ok(!modUrl.includes(' '), 'file URL must percent-encode spaces');

    const childRes = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { okTag } from ${JSON.stringify(modUrl)}; console.log(okTag);`,
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    assert.equal(childRes.status, 0, `Child ESM import failed: ${childRes.stderr}`);
    assert.equal(childRes.stdout.trim(), 'ESM_UNICODE_SPACE_OK');
  } finally {
    await fs.rm(tmpBase, { recursive: true, force: true });
  }
});

// =========================================================================
// WP2 Round 5 — Deterministic Monaco Input & Exact Request Payload Regression
// =========================================================================

function createMockMonacoPage({
  initialSql = '',
  pasteDelayMs = 0,
  domRenderDelayMs = 0,
  shortcutAlwaysDrops = false,
  rogueDuplicateOnce = false,
  platform = 'darwin',
} = {}) {
  const mod = platform === 'darwin' ? 'Meta' : 'Control';
  let modelSql = initialSql;
  let controlledSql = initialSql;
  let domViewText = initialSql;
  let clipboardText = '';
  let selectAll = false;
  let rogueFired = false;
  const timers = new Set();
  const counters = { shortcutPastes: 0, syntheticPastes: 0, insertTextCalls: 0, domCheckCount: 0 };

  const schedule = (ms, fn) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
  };

  const applyEdit = (inserted, mode) => {
    const prev = selectAll ? '' : modelSql;
    const next = prev + inserted;
    selectAll = false;
    modelSql = next;
    controlledSql = next;
    if (domRenderDelayMs > 0) {
      domViewText = '';
      schedule(domRenderDelayMs, () => {
        domViewText = modelSql;
      });
    } else {
      domViewText = modelSql;
    }
    if (rogueDuplicateOnce && !rogueFired && mode === 'shortcut' && inserted.length > 0) {
      rogueFired = true;
      schedule(35, () => {
        modelSql = `${modelSql}${inserted}`;
        controlledSql = modelSql;
        domViewText = modelSql;
      });
    }
  };

  const page = {
    counters,
    getModelSql: () => modelSql,
    getDomViewText: () => domViewText,
    cleanupTimers: () => {
      for (const t of timers) clearTimeout(t);
      timers.clear();
    },
    locator(selector) {
      return {
        first() {
          return {
            async waitFor() {},
            async count() {
              return 1;
            },
            async click() {},
            async focus() {},
            async evaluate(fn) {
              if (selector.includes('view-lines')) {
                counters.domCheckCount += 1;
                return fn({ textContent: domViewText });
              }
              return fn({ scrollIntoView() {} });
            },
          };
        },
      };
    },
    keyboard: {
      async press(combo) {
        if (combo === `${mod}+KeyA`) {
          selectAll = true;
          return;
        }
        if (combo === 'Backspace' || combo === 'Delete') {
          if (selectAll) {
            modelSql = '';
            controlledSql = '';
            domViewText = '';
            selectAll = false;
          } else if (modelSql.length > 0) {
            modelSql = modelSql.slice(0, -1);
            controlledSql = modelSql;
            domViewText = modelSql;
          }
          return;
        }
        if (combo === 'Escape') {
          return;
        }
        if (combo === `${mod}+KeyV`) {
          counters.shortcutPastes += 1;
          const runPaste = () => {
            if (!shortcutAlwaysDrops) {
              applyEdit(clipboardText, 'shortcut');
            }
          };
          if (pasteDelayMs > 0) {
            schedule(pasteDelayMs, runPaste);
          } else {
            runPaste();
          }
          return;
        }
        if (combo === `${mod}+KeyC`) {
          clipboardText = selectAll ? modelSql : clipboardText;
        }
      },
      async insertText(t) {
        counters.insertTextCalls += 1;
        applyEdit(t, 'insert');
      },
    },
    async waitForTimeout(ms) {
      await new Promise((r) => setTimeout(r, ms));
    },
    async evaluate(fn, arg) {
      const fnStr = String(fn);
      // 1. readMonacoEditorValue probe
      if (fnStr.includes('getEditors') || fnStr.includes('__reactFiber$')) {
        return {
          available: true,
          source: 'mock.monaco.model+react.props',
          modelValue: modelSql,
          controlledValue: controlledSql,
          value: modelSql,
        };
      }
      // 2. clipboard write / read
      if (fnStr.includes('navigator.clipboard.writeText')) {
        clipboardText = typeof arg === 'string' ? arg : '';
        return true;
      }
      if (fnStr.includes('navigator.clipboard.readText')) {
        return clipboardText;
      }
      // 3. synthetic ClipboardEvent fallback
      if (fnStr.includes('ClipboardEvent')) {
        counters.syntheticPastes += 1;
        applyEdit(arg, 'event');
        return true;
      }
      // 4. focus check / animation frame / scrollIntoView
      if (fnStr.includes('activeElement')) return true;
      if (fnStr.includes('requestAnimationFrame')) return undefined;
      return undefined;
    },
  };
  return page;
}

test('WP2 Round 5: setMonacoContent replaces SQL cleanly without duplicates across slow render, delayed paste, multiline SQL, and exact payloads', async () => {
  const { setMonacoContent, normalizeEditorSql, assertExactSqlPayload } = await import(
    '../scripts/verify-browser-smoke.mjs'
  );
  const sampleMultilineSql = [
    '-- Truy vấn kiểm tra Unicode & multi-line DDL',
    '/* Block comment */',
    'SELECT hp.MAHP, hp.TENHP,',
    "       'Tiếng Việt chuẩn UTF-8' AS GHI_CHU,",
    '       COUNT(DISTINCT dk.MASV) AS SoSVDangKy',
    'FROM HOCPHAN hp',
    'LEFT JOIN LOPHOCPHAN lhp ON hp.MAHP = lhp.MAHP',
    'GROUP BY hp.MAHP, hp.TENHP;',
  ].join('\r\n');
  const normExpected = normalizeEditorSql(sampleMultilineSql);

  // 1. Replaces existing editor SQL cleanly (no leftover old SQL)
  const p1 = createMockMonacoPage({ initialSql: 'SELECT 999 AS wrong;', platform: 'darwin' });
  try {
    const res1 = await setMonacoContent(p1, sampleMultilineSql, {
      platform: 'darwin',
      strategyTimeoutMs: 600,
      settleMs: 40,
      pollIntervalMs: 15,
    });
    assert.equal(res1.strategy, 'clipboard-shortcut');
    assert.equal(p1.getModelSql(), normExpected);
    assert.equal(p1.getModelSql().includes('SELECT 999'), false);
    assert.equal(p1.counters.shortcutPastes, 1);
    assert.equal(p1.counters.syntheticPastes, 0);
  } finally {
    p1.cleanupTimers();
  }

  // 2. Slow paste + slow .view-lines DOM render (> old 150ms sleep) still uses single Meta+V without double paste
  const p2 = createMockMonacoPage({
    initialSql: 'SELECT 999 AS wrong;',
    pasteDelayMs: 260,
    domRenderDelayMs: 400,
    platform: 'darwin',
  });
  try {
    const res2 = await setMonacoContent(p2, sampleMultilineSql, {
      platform: 'darwin',
      strategyTimeoutMs: 900,
      settleMs: 50,
      pollIntervalMs: 20,
    });
    assert.equal(res2.strategy, 'clipboard-shortcut');
    assert.equal(p2.getModelSql(), normExpected);
    assert.equal(p2.counters.shortcutPastes, 1, 'Slow DOM must NOT trigger second paste');
    assert.equal(p2.counters.syntheticPastes, 0);
    assert.equal(p2.counters.insertTextCalls, 0);
  } finally {
    p2.cleanupTimers();
  }

  // 3a. Delayed Meta+V firing AFTER shortcut timeout cannot append duplicate because clipboard is cleared before fallback
  const p3a = createMockMonacoPage({
    initialSql: 'SELECT 1;',
    pasteDelayMs: 220,
    platform: 'darwin',
  });
  try {
    const res3a = await setMonacoContent(p3a, sampleMultilineSql, {
      platform: 'darwin',
      strategyTimeoutMs: 60,
      settleMs: 260,
      pollIntervalMs: 20,
    });
    assert.equal(res3a.strategy, 'clipboard-event');
    assert.equal(p3a.getModelSql(), normExpected, 'Delayed shortcut paste after clipboard clear must not duplicate SQL');
  } finally {
    p3a.cleanupTimers();
  }

  // 3b. If a duplicate transiently lands during settle, setMonacoContent rejects it and recovers cleanly
  const p3b = createMockMonacoPage({
    initialSql: 'SELECT 1;',
    rogueDuplicateOnce: true,
    platform: 'darwin',
  });
  try {
    const res3b = await setMonacoContent(p3b, sampleMultilineSql, {
      platform: 'darwin',
      strategyTimeoutMs: 400,
      settleMs: 60,
      pollIntervalMs: 15,
    });
    assert.equal(res3b.strategy, 'clipboard-event');
    assert.equal(p3b.getModelSql(), normExpected);
  } finally {
    p3b.cleanupTimers();
  }

  // 4. Shortcut completely dropped -> synthetic event fallback preserves multiline DDL + Unicode verbatim
  const ddlMultiline = "CREATE TABLE SACH (\n  MASACH VARCHAR(10) PRIMARY KEY,\n  TENSACH VARCHAR(120) -- Tiếng Việt\n);";
  const p4 = createMockMonacoPage({ initialSql: 'SELECT 1;', shortcutAlwaysDrops: true, platform: 'linux' });
  try {
    const res4 = await setMonacoContent(p4, ddlMultiline, {
      platform: 'linux',
      strategyTimeoutMs: 100,
      settleMs: 40,
      pollIntervalMs: 15,
    });
    assert.equal(res4.strategy, 'clipboard-event');
    assert.equal(p4.getModelSql(), ddlMultiline);
  } finally {
    p4.cleanupTimers();
  }

  // 5. assertExactSqlPayload validates PASS/FAIL exact payload & blocks policy_rejected disguised as FAIL
  assert.doesNotThrow(() =>
    assertExactSqlPayload(
      { questionId: 'dkh-20242-b2', sql: sampleMultilineSql },
      {
        expectedQuestionId: 'dkh-20242-b2',
        expectedSql: sampleMultilineSql,
        label: 'PASS check',
        responseJson: { passed: true, status: 'passed' },
        expectPassed: true,
      },
    ),
  );
  assert.doesNotThrow(() =>
    assertExactSqlPayload(
      { questionId: 'dkh-20242-b2', sql: 'SELECT 999 AS wrong;' },
      {
        expectedQuestionId: 'dkh-20242-b2',
        expectedSql: 'SELECT 999 AS wrong;',
        label: 'FAIL check',
        responseJson: { passed: false, status: 'failed' },
        expectPassed: false,
      },
    ),
  );
  assert.throws(
    () =>
      assertExactSqlPayload(
        { questionId: 'dkh-20242-b2', sql: `${normExpected}${normExpected}` },
        {
          expectedQuestionId: 'dkh-20242-b2',
          expectedSql: sampleMultilineSql,
          label: 'Duplicate SQL check',
        },
      ),
    /Duplicate SQL sent/,
  );
  assert.throws(
    () =>
      assertExactSqlPayload(
        { questionId: 'dkh-20242-b2', sql: 'SELECT 999 AS wrong;' },
        {
          expectedQuestionId: 'dkh-20242-b2',
          expectedSql: 'SELECT 999 AS wrong;',
          label: 'Policy reject disguised as fail',
          responseJson: { passed: false, status: 'policy_rejected' },
          expectPassed: false,
        },
      ),
    /policy_rejected/,
  );
});
