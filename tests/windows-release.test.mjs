import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { makeBootstrap, windowsBootstrapSql, windowsMysqlFlags } from '../scripts/mysql-bootstrap.mjs';
import {
  formatPortConflictMessage,
  formatProfileConflictMessage,
} from '../scripts/release-launcher.mjs';

const projectRoot = path.resolve(import.meta.dirname, '..');

test('Windows provisions the same 24 restricted slots without an administrative client connection', () => {
  const plan = makeBootstrap('dbstudio_prov');
  const statements = windowsBootstrapSql(plan, 'test-secret').trim().split('\n');
  assert.equal(plan.slots.length, 24);
  assert.match(statements[0], /ALTER USER 'root'@'localhost' ACCOUNT LOCK/);
  assert.match(statements.at(-1), /^GRANT SHUTDOWN ON \*\.\* TO 'dbstudio_shutdown'@'127\.0\.0\.1';$/);
  for (const statement of statements) {
    assert.doesNotMatch(statement, /GRANT (?:ALL|FILE|PROCESS)|WITH GRANT OPTION/);
    assert.ok(statement.endsWith(';'));
  }
  const slotGrants = statements.filter((statement) => statement.includes(" TO 'dbs_stu_"));
  assert.equal(slotGrants.length, 24);
  for (const [index, grant] of slotGrants.entries()) {
    const number = String(index + 1).padStart(2, '0');
    assert.ok(grant.endsWith("`dbstudio_sbx_" + number + "`.* TO 'dbs_stu_" + number + "'@'127.0.0.1';"));
  }
});

test('Windows explicitly disables alternate transports and preserves a Unicode init-file path', () => {
  const initFile = 'C:\\Học SQL\\init.sql';
  assert.deepEqual(windowsMysqlFlags(initFile), [
    '--no-monitor', '--named-pipe=OFF', '--shared-memory=OFF', '--require-secure-transport=ON', '--init-file=' + initFile,
  ]);
  assert.equal(windowsMysqlFlags().some((flag) => flag.startsWith('--init-file')), false);
});

test('Windows listener checks distinguish wildcard and loopback owners independently of state language', async () => {
  const { parseWindowsListeners } = await import('../server/src/platform/windows.ts');
  assert.deepEqual(parseWindowsListeners([
    '  TCP    127.0.0.1:33070    0.0.0.0:0        LISTENING       1234',
    '  TCP    [::]:3100         [::]:0           ABHÖREN         997',
    '  TCP    127.0.0.1:33070    127.0.0.1:52344  ESTABLISHED     1234',
    '  UDP    0.0.0.0:33070      *:*                              567',
  ].join('\r\n')), [
    { address: '127.0.0.1', port: 33070, pid: 1234 },
    { address: '[::]', port: 3100, pid: 997 },
  ]);
});

test('Windows conflict messages instruct START-DB-STUDIO.cmd and DBSTUDIO_PREVIEW=1 (never .command or .sh)', () => {
  const portMsg = formatPortConflictMessage(
    'Cổng 4273 đang bận.',
    { version: '1.0.0', url: 'http://127.0.0.1:4273/#/' },
    'win32',
  );
  assert.match(portMsg, /START-DB-STUDIO\.cmd/);
  assert.match(portMsg, /set DBSTUDIO_PREVIEW=1/);
  assert.doesNotMatch(portMsg, /\.command|\.sh\b/);

  const lockMsg = formatProfileConflictMessage(
    { version: '1.0.0', pid: 4321, url: 'http://127.0.0.1:4273/#/' },
    'win32',
  );
  assert.match(lockMsg, /START-DB-STUDIO\.cmd/);
  assert.match(lockMsg, /set DBSTUDIO_PREVIEW=1/);
  assert.doesNotMatch(lockMsg, /\.command|\.sh\b/);
});

test('Windows zero-Node PowerShell bootstrapper verifies SHA-256 without UAC/Admin elevation and invokes setup-wizard under JobObject', async () => {
  const cmdContent = await fs.readFile(path.join(projectRoot, 'START-DB-STUDIO.cmd'), 'utf8');
  assert.match(cmdContent, /windows-platform\.ps1" Launch/);
  assert.doesNotMatch(cmdContent, /runas|Verb RunAs/i);

  const psBoot = await fs.readFile(path.join(projectRoot, 'scripts/setup-bootstrap.ps1'), 'utf8');
  assert.match(psBoot, /runtime-manifest\.json/);
  assert.match(psBoot, /Get-FileHash -LiteralPath .* -Algorithm SHA256/);
  assert.match(psBoot, /Expand-Archive/);
  assert.match(psBoot, /8\\\.4\\\./);
  assert.match(psBoot, /setup-wizard\.mjs/);
  assert.doesNotMatch(psBoot, /Start-Process.*-Verb RunAs/i);

  const psPlat = await fs.readFile(path.join(projectRoot, 'scripts/windows-platform.ps1'), 'utf8');
  assert.match(psPlat, /setup-bootstrap\.ps1/);
  assert.match(psPlat, /\[DbStudioJob\]::RunEntry/);
  assert.match(psPlat, /\[DbStudioJob\]::Run/);

  const prereq = await fs.readFile(path.join(projectRoot, 'scripts/windows-prerequisites.mjs'), 'utf8');
  assert.match(prereq, /resolveManagedMysqlBasedir/);
  assert.match(prereq, /8\\\.4\\\./);
});

test('Windows RC packaging resolves npm-cli.js without shell, keeps --no-bin-links, and escapes Compress-Archive paths', async () => {
  const {
    buildWindowsCompressArchiveInvocation,
    getNpmPackagingCommands,
    resolveNpmInvocation,
  } = await import('../scripts/package-release.mjs');

  const nodeExe = "C:\\Program Files\\Học SQL O'Connor\\nodejs\\node.exe";
  const npmCli = "C:\\Program Files\\Học SQL O'Connor\\nodejs\\node_modules\\npm\\bin\\npm-cli.js";
  const npmPkg = "C:\\Program Files\\Học SQL O'Connor\\nodejs\\node_modules\\npm\\package.json";
  const files = new Map([
    [nodeExe.toLowerCase(), 'MZ'],
    [npmCli.toLowerCase(), '/* npm */'],
    [npmPkg.toLowerCase(), JSON.stringify({ name: 'npm', version: '11.19.1' })],
  ]);
  const inv = resolveNpmInvocation({
    platform: 'win32',
    execPath: nodeExe,
    env: {},
    fsImpl: {
      statSync: (p) => {
        const v = files.get(String(p).toLowerCase());
        if (v === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        return { isFile: () => true, size: v.length };
      },
      realpathSync: (p) => p,
      readFileSync: (p) => files.get(String(p).toLowerCase()),
    },
  });
  assert.equal(inv.mode, 'node-npm-cli');
  assert.equal(inv.command, nodeExe);
  assert.deepEqual(inv.prefixArgs, [npmCli]);

  const [installArgs, ciArgs] = getNpmPackagingCommands('windows-x64');
  assert.deepEqual(installArgs, ['install', '--package-lock-only', '--omit=dev', '--ignore-scripts', '--no-audit']);
  assert.deepEqual(ciArgs, ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-bin-links']);

  const src = "D:\\Hồ Sơ O'Connor\\[RC]\\DB-Studio-v1.0.0-Complete-Exam-Edition-windows-x64-RC";
  const dst = `${src}.zip`;
  const ps = buildWindowsCompressArchiveInvocation(src, dst, {});
  assert.equal(ps.command, 'powershell.exe');
  assert.match(ps.args.at(-1), /\$ErrorActionPreference = 'Stop'/);
  assert.match(ps.args.at(-1), /Compress-Archive -LiteralPath \$src -DestinationPath \$dst/);
  assert.equal(/\s-Force\b/.test(ps.args.at(-1)), false);
  assert.equal(ps.env.DBSTUDIO_ARCHIVE_SRC, src);
  assert.equal(ps.env.DBSTUDIO_ARCHIVE_DST, dst);
});
