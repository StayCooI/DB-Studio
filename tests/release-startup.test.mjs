import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import mysql from 'mysql2/promise';
import { test } from 'node:test';
import { makeBootstrap, windowsBootstrapSql, WINDOWS_SHUTDOWN_USER } from '../scripts/mysql-bootstrap.mjs';

const run = promisify(execFile);
const project = fileURLToPath(new URL('..', import.meta.url));

async function isolatedScripts(base) {
  for (const dir of ['scripts', 'server/src']) {
    await fs.cp(path.join(project, dir), path.join(base, dir), { recursive: true });
  }
  await fs.copyFile(path.join(project, 'package.json'), path.join(base, 'package.json'));
  await fs.symlink(path.join(project, 'node_modules'), path.join(base, 'node_modules'));
}


test('MySQL start refuses an occupied port before touching the data directory', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-collision-'));
  const local = path.join(base, 'sandbox');
  const server = net.createServer((socket) => socket.destroy());
  try {
    await isolatedScripts(base);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    await assert.rejects(run(process.execPath, ['scripts/mysql-sandbox.mjs', 'start'], {
      cwd: base,
      env: { ...process.env, MYSQL_BASEDIR: base, DB_LOCAL_DIR: local, DB_PORT: String(server.address().port) },
      timeout: 10_000,
    }), /Cổng MySQL .*đang được sử dụng/);
    await assert.rejects(fs.stat(path.join(local, 'data')), { code: 'ENOENT' });
    assert.ok(server.listening);
  } finally {
    server.close();
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('MySQL start refuses a symlinked data directory before calling mysqld', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-symlink-'));
  const local = path.join(base, 'sandbox');
  const foreign = path.join(base, 'foreign');
  try {
    await isolatedScripts(base);
    await fs.mkdir(local, { mode: 0o700 });
    await fs.mkdir(foreign);
    await fs.symlink(foreign, path.join(local, 'data'));
    await assert.rejects(run(process.execPath, ['scripts/mysql-sandbox.mjs', 'start'], {
      cwd: base,
      env: { ...process.env, MYSQL_BASEDIR: base, DB_LOCAL_DIR: local, DB_PORT: '33071' },
      timeout: 10_000,
    }), /Đường dẫn MySQL .*liên kết tượng trưng/);
    assert.deepEqual(await fs.readdir(foreign), []);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

const release = process.env.DBSTUDIO_TEST_RELEASE_DIR;

async function listen(server, port = 0) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return server.address().port;
}

async function unusedPort() {
  const server = net.createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function eventually(check, timeout = 30_000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (await check()) return;
    await delay(100);
  }
  assert.fail('Timed out waiting for the isolated service');
}

async function portsClosed(ports) {
  for (const port of ports) {
    const server = net.createServer();
    try {
      await listen(server, port);
    } catch (error) {
      if (error.code === 'EADDRINUSE') return false;
      throw error;
    } finally {
      server.close();
    }
  }
  return true;
}

function resolveReleaseLauncher(cwd, platform = process.platform) {
  if (platform === 'linux') {
    return { assetName: 'START-DB-STUDIO.sh', command: './START-DB-STUDIO.sh', args: [] };
  }
  if (platform === 'win32') {
    return {
      assetName: 'START-DB-STUDIO.cmd',
      command: 'powershell.exe',
      args: [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        path.join(cwd, 'scripts', 'windows-platform.ps1'),
        'Launch',
      ],
    };
  }
  return { assetName: 'START-DB-STUDIO.command', command: './START-DB-STUDIO.command', args: [] };
}

function resolveMysqldPath() {
  const exe = process.platform === 'win32' ? 'mysqld.exe' : 'mysqld';
  const defaultBase = process.platform === 'win32'
    ? 'C:\\Program Files\\MySQL\\MySQL Server 8.4'
    : '/usr/local/mysql';
  const basedir = process.env.MYSQL_BASEDIR || defaultBase;
  return { basedir, mysqld: path.join(basedir, 'bin', exe) };
}

async function createShortUnixSocketDir(prefix = 'dbs-i-', socketName = 'm.sock') {
  const candidates = process.platform === 'darwin'
    ? ['/private/tmp', '/tmp', os.tmpdir()]
    : ['/tmp', os.tmpdir()];
  const maxBytes = process.platform === 'darwin' ? 104 : 108;
  for (const root of candidates) {
    try {
      const st = await fs.stat(root);
      if (!st.isDirectory()) continue;
      if (Buffer.byteLength(path.join(root, `${prefix}XXXXXX`, socketName), 'utf8') >= maxBytes) continue;
      const socketDir = await fs.mkdtemp(path.join(root, prefix));
      const socketPath = path.join(socketDir, socketName);
      if (Buffer.byteLength(socketPath, 'utf8') < maxBytes) {
        return { socketDir, socketPath };
      }
      await fs.rm(socketDir, { recursive: true, force: true });
    } catch {
      // try next root
    }
  }
  throw new Error(`No short temporary root under ${maxBytes} bytes for Unix socket "${socketName}".`);
}

function launcher(cwd, data, port, runnerPort, webPort) {
  const spec = resolveReleaseLauncher(cwd);
  const child = spawn(spec.command, spec.args, {
    cwd,
    env: {
      ...process.env,
      DBSTUDIO_DATA_HOME: data,
      DB_PORT: String(port),
      DBSTUDIO_NO_BROWSER: '1',
      ...(runnerPort ? { DBSTUDIO_RUNNER_PORT: String(runnerPort) } : {}),
      ...(webPort ? { DBSTUDIO_WEB_PORT: String(webPort) } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk; });
  return { child, done, output: () => output };
}

test('RC refuses foreign HTTP 200s on both HTTP ports', { skip: !release }, async () => {
  const base = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'dbstudio-http-'));
  try {
    const runnerPort = await unusedPort();
    const webPort = await unusedPort();
    for (const port of [runnerPort, webPort]) {
      const server = http.createServer((_request, response) => response.end('foreign service'));
      await listen(server, port);
      try {
        const dbPort = await unusedPort();
        const app = launcher(release, base, dbPort, runnerPort, webPort);
        assert.equal((await app.done).code, 1);
        assert.match(app.output(), new RegExp(`Cổng .* ${port} đang được sử dụng`));
        assert.doesNotMatch(app.output(), /đã sẵn sàng tại/);
        assert.equal(await (await fetch(`http://127.0.0.1:${port}`)).text(), 'foreign service');
        await assert.rejects(fs.stat(path.join(base, 'data')), { code: 'ENOENT' });
        await assert.rejects(fs.stat(path.join(base, `mysql-p${dbPort}`, 'data')), { code: 'ENOENT' });
      } finally {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    }
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('RC leaves a foreign MySQL test instance and its credentials intact', { skip: !release || process.platform === 'win32' }, async () => {
  const base = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'dbstudio-foreign-'));
  const local = path.join(base, 'sandbox');
  const data = path.join(base, 'foreign');
  const { socketDir, socketPath } = await createShortUnixSocketDir('dbs-f-', 'f.sock');
  const { basedir, mysqld } = resolveMysqldPath();
  const port = await unusedPort();
  const runnerPort = await unusedPort();
  const webPort = await unusedPort();
  let child;
  let done;
  try {
    await run(mysqld, ['--no-defaults', '--initialize-insecure', `--basedir=${basedir}`, `--datadir=${data}`]);
    child = spawn(mysqld, [
      '--no-defaults', `--basedir=${basedir}`, `--datadir=${data}`, `--socket=${socketPath}`,
      `--pid-file=${path.join(base, 'foreign.pid')}`, `--port=${port}`, '--bind-address=127.0.0.1', '--mysqlx=0',
    ], { stdio: 'ignore' });
    done = once(child, 'close');
    let conn;
    await eventually(async () => {
      try {
        conn = await mysql.createConnection({ socketPath, user: 'root', connectTimeout: 500 });
        return true;
      } catch (err) {
        if (['ENOENT', 'ECONNREFUSED'].includes(err.code)) return false;
        throw err;
      }
    });
    const rootPassword = randomUUID();
    const userPassword = randomUUID();
    try {
      await conn.query('CREATE DATABASE test');
      await conn.query("CREATE USER 'dbstudio_prov'@'127.0.0.1' IDENTIFIED BY ?", [userPassword]);
      await conn.query("GRANT SELECT ON test.* TO 'dbstudio_prov'@'127.0.0.1'");
      await conn.query("ALTER USER 'root'@'localhost' IDENTIFIED BY ?", [rootPassword]);
    } finally {
      await conn.end();
    }
    const app = launcher(release, local, port, runnerPort, webPort);
    assert.equal((await app.done).code, 1);
    assert.match(app.output(), new RegExp(`Cổng MySQL ${port} đang được sử dụng`));
    await assert.rejects(fs.stat(path.join(local, `mysql-p${port}`, 'data')), { code: 'ENOENT' });

    conn = await mysql.createConnection({ socketPath, user: 'root', password: rootPassword });
    try {
      const [schemas] = await conn.query("SHOW DATABASES LIKE 'test'");
      assert.equal(schemas.length, 1);
      const [users] = await conn.query('SELECT User FROM mysql.user WHERE LEFT(User, 8) = \'dbs_stu_\'');
      assert.equal(users.length, 0);
      const [grants] = await conn.query("SHOW GRANTS FOR 'dbstudio_prov'@'127.0.0.1'");
      assert.ok(grants.some((row) => Object.values(row).some((grant) => grant.includes('GRANT SELECT ON `test`.*'))));
    } finally {
      await conn.end();
    }
    const user = await mysql.createConnection({
      host: '127.0.0.1', port, user: 'dbstudio_prov', password: userPassword, database: 'test',
      ssl: { ca: await fs.readFile(path.join(data, 'ca.pem'), 'utf8'), rejectUnauthorized: true },
    });
    await user.end();
    assert.equal(child.exitCode, null);
  } finally {
    if (child) {
      child.kill('SIGTERM');
      await done;
    }
    await fs.rm(socketDir, { recursive: true, force: true });
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('RC protects the first launcher and restarts after Ctrl+C or a crashed supervisor', { skip: !release }, async () => {
  const data = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'dbstudio-owner-'));
  const dbPort = await unusedPort();
  const runnerPort = await unusedPort();
  const webPort = await unusedPort();
  const runnerPort2 = await unusedPort();
  const webPort2 = await unusedPort();
  const ports = [dbPort, runnerPort, webPort, runnerPort2, webPort2];
  const mysqlDir = path.join(data, `mysql-p${dbPort}`);
  let app;
  try {
    app = launcher(release, data, dbPort, runnerPort, webPort);
    await eventually(() => /đã sẵn sàng tại/.test(app.output()) || app.child.exitCode !== null);
    assert.match(app.output(), /đã sẵn sàng tại/);

    const log = await fs.readFile(path.join(mysqlDir, 'mysqld.err.log'), 'utf8');
    assert.match(log, /ready for connections.*port: 0/);

    // Port conflict (different launcher sharing HTTP/Runner ports) fails with clear guidance
    const portConflict = launcher(release, data, dbPort, runnerPort, webPort);
    assert.equal((await portConflict.done).code, 1);
    assert.match(portConflict.output(), /Phát hiện một phiên bản DB Studio khác/);

    // Lock conflict (alternate HTTP ports targeting same MySQL datadir/port) fails without stealing owner
    const duplicate = launcher(release, data, dbPort, runnerPort2, webPort2);
    assert.equal((await duplicate.done).code, 1);
    assert.match(duplicate.output(), /launcher DB Studio khác/);
    assert.equal((await (await fetch(`http://127.0.0.1:${runnerPort}/api/v1/health`)).json()).status, 'ok');

    const diskManifest = JSON.parse(
      await fs.readFile(path.join(release, 'bundled-docs', 'manifest.json'), 'utf8'),
    );
    assert.equal(diskManifest.totalCount, 56);
    assert.equal(diskManifest.entries.length, 56);

    const manifestHttpRes = await fetch(`http://127.0.0.1:${webPort}/bundled-docs/manifest.json`);
    assert.equal(manifestHttpRes.status, 404);

    const sampleDocHead = await fetch(`http://127.0.0.1:${webPort}/bundled-docs/slide-khang-c4`, { method: 'HEAD' });
    assert.equal(sampleDocHead.status, 200);
    assert.match(sampleDocHead.headers.get('content-type') ?? '', /application\/pdf/);

    const sampleDocRange = await fetch(`http://127.0.0.1:${webPort}/bundled-docs/slide-khang-c4`, {
      headers: { Range: 'bytes=0-15' },
    });
    assert.equal(sampleDocRange.status, 206);
    const pdfPrefix = Buffer.from(await sampleDocRange.arrayBuffer()).subarray(0, 5).toString('utf8');
    assert.equal(pdfPrefix, '%PDF-');

    const visualSvgRes = await fetch(`http://127.0.0.1:${webPort}/bundled-docs/visuals/reconstructed/vis-er-sinhvien-monhoc`);
    assert.equal(visualSvgRes.status, 200);
    assert.match(visualSvgRes.headers.get('content-type') ?? '', /image\/svg\+xml/);

    const visualPdfRes = await fetch(`http://127.0.0.1:${webPort}/bundled-docs/visuals/pdf/vis-er-sinhvien-monhoc`);
    assert.equal(visualPdfRes.status, 200);
    assert.equal(Buffer.from(await visualPdfRes.arrayBuffer()).subarray(0, 5).toString('utf8'), '%PDF-');

    const runtimeRes = await fetch(`http://127.0.0.1:${webPort}/__dbstudio_runtime.json`);
    assert.equal(runtimeRes.status, 200);
    const runtimeJson = await runtimeRes.json();
    assert.equal(runtimeJson.app, 'db-studio');
    assert.equal(runtimeJson.version, '1.0.0');
    assert.equal(runtimeJson.localProgressSync, true);
    assert.equal(runtimeJson.storageSchemaVersion, 8);
    assert.equal(runtimeJson.backupSchemaVersion, 2);
    assert.equal(runtimeJson.contentVersion, 'real-exam-mastery-278');
    assert.ok(typeof runtimeJson.buildSha === 'string' && runtimeJson.buildSha.length > 0);
    assert.ok(typeof runtimeJson.instanceToken === 'string' && runtimeJson.instanceToken.length > 0);

    // Local progress store requires instance token and persists across port change
    const unauthProgress = await fetch(`http://127.0.0.1:${webPort}/api/local/progress`);
    assert.equal(unauthProgress.status, 403);
    const putProgress = await fetch(`http://127.0.0.1:${webPort}/api/local/progress`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-DBStudio-Instance-Token': runtimeJson.instanceToken,
      },
      body: JSON.stringify({
        app: 'db-studio',
        schemaVersion: 2,
        exportedAt: new Date().toISOString(),
        exportedFromOrigin: `http://127.0.0.1:${webPort}`,
        tables: {
          theoryDrafts: [{ questionId: 'real-ck-20252-q1', answerInput: 'A', updatedAt: Date.now() }],
        },
      }),
    });
    assert.equal(putProgress.status, 200);
    assert.ok(await fs.stat(path.join(data, 'progress', 'user-progress.json')));

    const instanceFile = path.join(mysqlDir, 'instance.json');
    const identity = await fs.readFile(instanceFile, 'utf8');
    try {
      await fs.writeFile(instanceFile, JSON.stringify({ ...JSON.parse(identity), serverUuid: randomUUID() }));
      const health = await fetch(`http://127.0.0.1:${runnerPort}/api/v1/health`);
      const result = await health.json();
      assert.equal(result.status, 'degraded');
      assert.equal(result.mysqlAvailable, false);
    } finally {
      await fs.writeFile(instanceFile, identity);
    }

    app.child.kill('SIGINT');
    assert.equal((await app.done).code, 0);
    await eventually(() => portsClosed(ports));
    app = launcher(release, data, dbPort, runnerPort, webPort);
    await eventually(() => /đã sẵn sàng tại/.test(app.output()) || app.child.exitCode !== null);
    assert.match(app.output(), /đã sẵn sàng tại/);
    app.child.kill('SIGKILL');
    assert.equal((await app.done).signal, 'SIGKILL');
    await eventually(() => portsClosed(ports));
    await eventually(async () => {
      for (const lock of ['mysql-lifecycle.lock.json', 'runner.lock.json']) {
        try {
          await fs.stat(path.join(mysqlDir, lock));
          return false;
        } catch (err) {
          if (err.code !== 'ENOENT') throw err;
        }
      }
      return true;
    });

    // Relaunch on new webPort/runnerPort and confirm saved disk progress is readable there
    app = launcher(release, data, dbPort, runnerPort2, webPort2);
    await eventually(() => /đã sẵn sàng tại/.test(app.output()) || app.child.exitCode !== null);
    assert.match(app.output(), /đã sẵn sàng tại/);
    const runtime2 = await (await fetch(`http://127.0.0.1:${webPort2}/__dbstudio_runtime.json`)).json();
    const restoredProgress = await (await fetch(`http://127.0.0.1:${webPort2}/api/local/progress`, {
      headers: { 'X-DBStudio-Instance-Token': runtime2.instanceToken },
    })).json();
    assert.equal(restoredProgress.exists, true);
    assert.equal(restoredProgress.payload.tables.theoryDrafts[0].questionId, 'real-ck-20252-q1');
  } finally {
    if (app) {
      app.child.kill('SIGINT');
      await app.done;
    }
    await eventually(() => portsClosed(ports));
    await fs.rm(data, { recursive: true, force: true });
  }
});

test('RC shuts down its runner and MySQL after frontend startup fails', { skip: !release }, async () => {
  const base = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'dbstudio-fail-'));
  const launcherAsset = resolveReleaseLauncher(release).assetName;
  try {
    for (const file of ['node_modules', 'server', 'shared', 'data', 'package.json', launcherAsset]) {
      await fs.symlink(path.join(release, file), path.join(base, file));
    }
    await fs.cp(path.join(release, 'scripts'), path.join(base, 'scripts'), { recursive: true });
    const dbPort = await unusedPort();
    const runnerPort = await unusedPort();
    const webPort = await unusedPort();
    const app = launcher(base, path.join(base, 'sandbox'), dbPort, runnerPort, webPort);
    try {
      await eventually(() => app.child.exitCode !== null || /đã sẵn sàng tại/.test(app.output()));
      assert.equal(app.child.exitCode, 1);
    } finally {
      if (app.child.exitCode === null) app.child.kill('SIGINT');
      await app.done;
    }
    assert.match(app.output(), /Frontend đã thoát khi khởi động/);
    assert.doesNotMatch(app.output(), /đã sẵn sàng tại/);
    const sandboxMysql = path.join(base, 'sandbox', `mysql-p${dbPort}`);
    assert.match(await fs.readFile(path.join(sandboxMysql, 'logs', 'sql-runner.log'), 'utf8'), /MySQL ready/);
    await eventually(() => portsClosed([dbPort, runnerPort, webPort]));
    await assert.rejects(fs.stat(path.join(sandboxMysql, 'launcher.lock.json')), { code: 'ENOENT' });
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('development cleanup passes the same launch ownership claim across failed startup', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-dev-owner-'));
  try {
    await fs.mkdir(path.join(base, 'scripts'));
    await fs.copyFile(path.join(project, 'scripts/dev-local.sh'), path.join(base, 'scripts/dev-local.sh'));
    await fs.writeFile(path.join(base, 'scripts/mysql-sandbox.mjs'), `
      import fs from 'node:fs';
      fs.appendFileSync('calls.jsonl', JSON.stringify(process.argv.slice(2)) + '\\n');
      if (process.argv[2] === 'start') process.exitCode = 1;
    `);
    await assert.rejects(run('bash', ['scripts/dev-local.sh'], {
      cwd: base, env: { ...process.env, PATH: `${path.dirname(process.execPath)}:${process.env.PATH}` },
      timeout: 10_000,
    }), { code: 1 });
    const [start, stop] = (await fs.readFile(path.join(base, 'calls.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert.match(start[1] ?? '', /^--owner=[a-f0-9]{48}$/);
    assert.deepEqual(stop, ['stop', start[1]]);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('development cleanup cannot stop a real sandbox started by a different owner',
  { skip: !process.env.DBSTUDIO_TEST_RELEASE_DIR, timeout: 40_000 }, async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'dbstudio-dev-real-owner-'));
    const port = await unusedPort();
    const local = path.join(base, 'sandbox');
    const owner = '--owner=' + 'a'.repeat(48);
    const env = { ...process.env, DBSTUDIO_RELEASE: '1', DB_LOCAL_DIR: local, DB_PORT: String(port) };
    const invoke = (...args) => run(process.execPath, ['scripts/mysql-sandbox.mjs', ...args], { cwd: base, env, timeout: 30_000 });
    try {
      await isolatedScripts(base);
      await invoke('start', owner);
      const before = JSON.parse((await invoke('status')).stdout);
      assert.ok(before.running && before.pid > 0);
      await invoke('start', '--owner=' + 'b'.repeat(48));
      await invoke('stop', '--owner=' + 'b'.repeat(48));
      assert.deepEqual(JSON.parse((await invoke('status')).stdout), before);
      await invoke('stop', owner);
      assert.equal(await portsClosed([port]), true);
    } finally {
      await invoke('stop', owner).catch(() => {});
      await fs.rm(base, { recursive: true, force: true });
    }
  });

test('MySQL 8.4 executes the Windows init-file SQL and accepts only the sandbox CA for authenticated TLS',
  { skip: !process.env.DBSTUDIO_TEST_INIT_FILE, timeout: 45_000 }, async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'DB Studio Học SQL '));
    const { basedir, mysqld } = resolveMysqldPath();
    const datadir = path.join(base, 'data');
    const initFile = path.join(base, 'bootstrap.sql');
    const port = await unusedPort();
    const plan = makeBootstrap('dbstudio_prov');
    const shutdownSecret = randomUUID();
    let child;
    let done;
    let conn;
    try {
      const common = ['--no-defaults', `--basedir=${basedir}`, `--datadir=${datadir}`];
      await run(mysqld, [...common, '--initialize', `--log-error=${path.join(base, 'init.log')}`]);
      await fs.writeFile(initFile, windowsBootstrapSql(plan, shutdownSecret), { mode: 0o600 });
      const { socketDir, socketPath } = await createShortUnixSocketDir('dbs-i-', 'm.sock');
      try {
        child = spawn(mysqld, [
          ...common, `--init-file=${initFile}`, '--bind-address=127.0.0.1', `--port=${port}`,
          `--socket=${socketPath}`, `--pid-file=${path.join(base, 'mysqld.pid')}`,
          '--mysqlx=0', '--require-secure-transport=ON', '--skip-log-bin',
        ], { stdio: 'ignore' });
        done = once(child, 'exit');
        const options = { host: '127.0.0.1', port, user: plan.provisionerUser, password: plan.provisionerPassword, connectTimeout: 500 };
        await eventually(async () => {
          try {
            const ca = await fs.readFile(path.join(datadir, 'ca.pem'), 'utf8');
            conn = await mysql.createConnection({ ...options, ssl: { ca, rejectUnauthorized: true } });
            return true;
          } catch (err) {
            if (['ENOENT', 'ECONNREFUSED', 'ECONNRESET', 'PROTOCOL_CONNECTION_LOST'].includes(err.code)) return false;
            throw err;
          }
        });
        await assert.rejects(mysql.createConnection({ ...options, ssl: { rejectUnauthorized: true } }),
          { code: 'HANDSHAKE_SSL_ERROR' });
        const [[row]] = await conn.query("SHOW SESSION STATUS LIKE 'Ssl_cipher'");
        assert.ok(row.Value);
        const shutdown = await mysql.createConnection({
          ...options, user: WINDOWS_SHUTDOWN_USER, password: shutdownSecret,
          ssl: { ca: await fs.readFile(path.join(datadir, 'ca.pem'), 'utf8'), rejectUnauthorized: true },
        });
        try {
          const [grants] = await shutdown.query('SHOW GRANTS FOR CURRENT_USER()');
          assert.deepEqual(grants.map(Object.values).flat(), [
            "GRANT SHUTDOWN ON *.* TO `dbstudio_shutdown`@`127.0.0.1`",
          ]);
          await shutdown.query('SHUTDOWN');
        } finally {
          shutdown.destroy();
        }
        assert.deepEqual(await done, [0, null]);
      } finally {
        conn?.destroy();
        if (child && child.exitCode === null && child.signalCode === null) {
          child.kill('SIGTERM');
          await done?.catch(() => {});
        }
        await fs.rm(socketDir, { recursive: true, force: true });
      }
    } finally {
      await fs.rm(base, { recursive: true, force: true });
    }
  });
