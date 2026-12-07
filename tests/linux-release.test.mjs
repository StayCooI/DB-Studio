import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import {
  resolveMysqlBasedirAndBin,
  resolveUserDataHome,
} from '../scripts/user-data-paths.mjs';
import {
  formatPortConflictMessage,
  formatProfileConflictMessage,
} from '../scripts/release-launcher.mjs';

const run = promisify(execFile);
const projectRoot = path.resolve(import.meta.dirname, '..');

test('START-DB-STUDIO.sh and setup-bootstrap.sh exist with executable permissions, valid bash syntax, zero-Node hook, and no sudo usage', async () => {
  const launcherPath = path.join(projectRoot, 'START-DB-STUDIO.sh');
  const bootstrapPath = path.join(projectRoot, 'scripts/setup-bootstrap.sh');
  for (const scriptPath of [launcherPath, bootstrapPath]) {
    const stat = await fs.stat(scriptPath);
    assert.ok((stat.mode & 0o111) !== 0, `${path.basename(scriptPath)} must be executable`);
    await run('bash', ['-n', scriptPath]);
    const content = await fs.readFile(scriptPath, 'utf8');
    assert.doesNotMatch(content, /(?:^|[;&|]\s*)sudo\b/m);
  }

  const launcherContent = await fs.readFile(launcherPath, 'utf8');
  assert.match(launcherContent, /^#!\/usr\/bin\/env bash/m);
  assert.match(launcherContent, /Linux/);
  assert.match(launcherContent, /x86_64/);
  assert.match(launcherContent, /setup-bootstrap\.sh/);
  assert.match(launcherContent, /exec "\$DBSTUDIO_NODE_BIN" "\$APP_DIR\/scripts\/release-launcher\.mjs"/);

  const bootContent = await fs.readFile(bootstrapPath, 'utf8');
  assert.match(bootContent, /runtime-manifest\.env/);
  assert.match(bootContent, /sha256/);
  assert.match(bootContent, /setup-wizard\.mjs/);
  assert.match(bootContent, /8\.4\./);
});

test('resolveUserDataHome follows XDG_DATA_HOME and ~/.local/share/db-studio on Linux', () => {
  assert.equal(
    resolveUserDataHome({ platform: 'linux', homeDir: '/home/student', env: {} }),
    '/home/student/.local/share/db-studio',
  );
  assert.equal(
    resolveUserDataHome({
      platform: 'linux',
      homeDir: '/home/student',
      env: { XDG_DATA_HOME: '/home/student/.data' },
    }),
    '/home/student/.data/db-studio',
  );
});

test('resolveMysqlBasedirAndBin supports /usr/local/mysql, /usr/sbin/mysqld distro fallback, and MYSQL_BASEDIR on Linux', async () => {
  const onlySbin = resolveMysqlBasedirAndBin({
    platform: 'linux',
    env: {},
    exists: (p) => p === '/usr/sbin/mysqld',
    realpath: (p) => p,
  });
  assert.deepEqual(onlySbin, {
    basedir: '/usr',
    mysqldBin: '/usr/sbin/mysqld',
  });

  const optInstall = resolveMysqlBasedirAndBin({
    platform: 'linux',
    env: {},
    exists: (p) => p === '/usr/local/mysql/bin/mysqld' || p === '/usr/sbin/mysqld',
    realpath: (p) => p,
  });
  assert.deepEqual(optInstall, {
    basedir: '/usr/local/mysql',
    mysqldBin: '/usr/local/mysql/bin/mysqld',
  });

  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-linux-mysql-'));
  try {
    await fs.mkdir(path.join(tmpBase, 'sbin'), { recursive: true });
    await fs.writeFile(path.join(tmpBase, 'sbin', 'mysqld'), '');
    const custom = resolveMysqlBasedirAndBin({
      platform: 'linux',
      env: { MYSQL_BASEDIR: tmpBase },
    });
    assert.equal(custom.basedir, await fs.realpath(tmpBase));
    assert.equal(custom.mysqldBin, path.join(await fs.realpath(tmpBase), 'sbin', 'mysqld'));
  } finally {
    await fs.rm(tmpBase, { recursive: true, force: true });
  }
});

test('Linux conflict messages instruct ./START-DB-STUDIO.sh and DBSTUDIO_PREVIEW=1 (never .command or .cmd)', () => {
  const portMsg = formatPortConflictMessage(
    'Cổng 4273 đang bận.',
    { version: '1.0.0', url: 'http://127.0.0.1:4273/#/' },
    'linux',
  );
  assert.match(portMsg, /\.\/START-DB-STUDIO\.sh/);
  assert.match(portMsg, /DBSTUDIO_PREVIEW=1/);
  assert.doesNotMatch(portMsg, /\.command|\.cmd/);

  const lockMsg = formatProfileConflictMessage(
    { version: '1.0.0', pid: 4321, url: 'http://127.0.0.1:4273/#/' },
    'linux',
  );
  assert.match(lockMsg, /\.\/START-DB-STUDIO\.sh/);
  assert.match(lockMsg, /DBSTUDIO_PREVIEW=1/);
  assert.doesNotMatch(lockMsg, /\.command|\.cmd/);
});
