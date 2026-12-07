#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { setTimeout as delay } from 'node:timers/promises';
import { loadDotEnvFile, validateDbPort, validateProvisionerUser } from '../server/src/config.ts';
import { InstanceLock, getProcessIdentity } from '../server/src/sandbox/instanceLock.ts';
import {
  IDENTITY_QUERY, assertMysqlIdentity, assertSafeMysqlDir, canonicalLocalDir, readDataUuid, readMysqlInstance,
  readMysqlRuntime, statWithoutLink, validateMysqlProcess,
} from '../server/src/mysql/instanceIdentity.ts';
import { makeBootstrap, randomSecret, windowsBootstrapSql, windowsMysqlFlags, WINDOWS_SHUTDOWN_USER } from './mysql-bootstrap.mjs';
import { assertWindowsListener, assertWindowsPortsFree } from '../server/src/platform/windows.ts';
import { assertPortFree } from './release-ports.mjs';
import { checkMysqlDataDirCompatibility, parseMysqlVersionOutput } from './runtime-manager.mjs';
import { resolveMysqlBasedirAndBin, resolveUserDataHome } from './user-data-paths.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const envPath = path.join(REPO_ROOT, '.env');
const release = process.env.DBSTUDIO_RELEASE === '1';
const dotEnv = release ? {} : loadDotEnvFile(envPath);
const windows = process.platform === 'win32';
const realpath = windows ? fs.realpathSync.native : fs.realpathSync;
const effectiveEnv = { ...dotEnv, ...process.env, MYSQL_BASEDIR: process.env.MYSQL_BASEDIR || dotEnv.MYSQL_BASEDIR };
let detectedUserDataHome;
try {
  detectedUserDataHome = effectiveEnv.DBSTUDIO_USER_DATA_HOME || resolveUserDataHome({ env: effectiveEnv });
} catch {
  detectedUserDataHome = undefined;
}
const resolvedMysql = resolveMysqlBasedirAndBin({
  env: effectiveEnv,
  platform: process.platform,
  userDataHome: detectedUserDataHome,
  realpath,
});
const MYSQL_BASEDIR = resolvedMysql.basedir;
const MYSQLD_BIN = resolvedMysql.mysqldBin;
const DB_HOST = '127.0.0.1';
const DB_PORT = validateDbPort(process.env.DB_PORT || dotEnv.DB_PORT);
const LOCAL_DIR = canonicalLocalDir(path.resolve(REPO_ROOT, process.env.DB_LOCAL_DIR || dotEnv.DB_LOCAL_DIR || '.local-mysql'));
const MYSQL_BASE_PATH = windows ? process.env.DBSTUDIO_MYSQL_BASE_PATH : MYSQL_BASEDIR;
const MYSQL_LOCAL_PATH = windows ? process.env.DBSTUDIO_MYSQL_LOCAL_PATH : LOCAL_DIR;
const mysqlPath = (file) => path.join(MYSQL_LOCAL_PATH, path.basename(file));
const DATA_DIR = path.join(LOCAL_DIR, 'data');
const PID_FILE = path.join(LOCAL_DIR, 'mysqld.pid');
const ERR_LOG = path.join(LOCAL_DIR, 'mysqld.err.log');
const INSTANCE_FILE = path.join(LOCAL_DIR, 'instance.json');
const SLOTS_FILE = path.join(LOCAL_DIR, 'sandbox-slots.json');
const ROOT_SECRET_FILE = path.join(LOCAL_DIR, 'root.secret');
const SHUTDOWN_SECRET_FILE = path.join(LOCAL_DIR, 'shutdown.secret');
const INITIALIZE_LOG = path.join(LOCAL_DIR, 'mysql-initialize.log');
const INIT_FILE = path.join(LOCAL_DIR, 'bootstrap.sql');
const RUNNER_ENV = path.join(LOCAL_DIR, 'provisioner.env');
const RUNTIME_FILE = path.join(LOCAL_DIR, 'mysqld-runtime.json');
const OUT_LOG = path.join(LOCAL_DIR, 'mysqld.stdout.log');

function mysqlExecutable() {
  return windows ? path.join(MYSQL_BASE_PATH, 'bin', 'mysqld.exe') : MYSQLD_BIN;
}
function detectMysqlBinaryVersion() {
  try {
    const out = spawnSync(mysqlExecutable(), ['--no-defaults', '--version'], {
      encoding: 'utf8',
      windowsHide: windows,
      timeout: 5000,
    });
    return out.status === 0 ? parseMysqlVersionOutput(out.stdout)?.version ?? null : null;
  } catch {
    return null;
  }
}
const managed = process.argv[2] === 'serve';
const ownerArg = process.argv[3];
const launchOwner = ownerArg?.match(/^--owner=([0-9a-f]{48})$/)?.[1];
let child;
let childDone;
let childFailure;
let stopping = false;
let stoppingChild;
let windowsShutdown;

function assertSafePaths() {
  assertSafeMysqlDir(LOCAL_DIR, path.join(MYSQL_BASEDIR, 'data'));
  if (windows && (!MYSQL_BASE_PATH || !MYSQL_LOCAL_PATH ||
      realpath(MYSQL_BASE_PATH) !== MYSQL_BASEDIR || realpath(MYSQL_LOCAL_PATH) !== LOCAL_DIR)) {
    throw new Error('Đường dẫn riêng của MySQL Windows không khớp với cấu hình launcher.');
  }
  const data = statWithoutLink(DATA_DIR);
  if (data && !data.isDirectory()) throw new Error('Thư mục dữ liệu DB Studio không hợp lệ.');
  for (const file of [PID_FILE, ERR_LOG, INSTANCE_FILE, SLOTS_FILE, ROOT_SECRET_FILE, RUNNER_ENV, RUNTIME_FILE, OUT_LOG, SHUTDOWN_SECRET_FILE, INIT_FILE, INITIALIZE_LOG]) {
    const stat = statWithoutLink(file);
    if (stat && (!stat.isFile() || (!windows && stat.uid !== process.getuid()) || stat.nlink !== 1)) {
      throw new Error(`Tệp MySQL DB Studio không hợp lệ: ${file}`);
    }
  }
}

function writeSecretFile(file, content) {
  const tmp = `${file}.${randomSecret(8)}.tmp`;
  fs.writeFileSync(tmp, content, { flag: 'wx', mode: 0o600 });
  try {
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function mysqldArgs(socket, socketOnly, initFile) {
  return [
    '--no-defaults',
    '--persisted-globals-load=OFF',
    ...(socketOnly ? ['--skip-networking'] : []),
    `--basedir=${MYSQL_BASE_PATH}`,
    `--datadir=${mysqlPath(DATA_DIR)}`,
    `--port=${DB_PORT}`,
    `--bind-address=${DB_HOST}`,
    ...(windows ? windowsMysqlFlags(initFile && mysqlPath(initFile)) : [`--socket=${socket}`]),
    `--pid-file=${mysqlPath(PID_FILE)}`,
    `--log-error=${mysqlPath(ERR_LOG)}`,
    '--mysqlx=0',
    '--local-infile=0',
    '--secure-file-priv=NULL',
    '--skip-symbolic-links',
    '--skip-log-bin',
    '--log-bin-trust-function-creators=1',
    '--innodb-lock-wait-timeout=3',
    '--lock-wait-timeout=3',
    '--innodb-buffer-pool-size=128M',
    '--max-connections=64',
    '--character-set-server=utf8mb4',
    '--collation-server=utf8mb4_unicode_ci',
  ];
}

function assertContinuing() {
  if (stopping) throw new Error('Đã hủy khởi động MySQL.');
  if (childFailure) throw childFailure;
}

async function connectVerified(options, identity) {
  const conn = await mysql.createConnection({ ...options, connectTimeout: 1000 });
  try {
    const [rows] = await conn.query(IDENTITY_QUERY);
    assertMysqlIdentity(rows, identity);
    return conn;
  } catch (err) {
    conn.destroy();
    throw err;
  }
}

async function waitForConnection(options, identity) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    assertContinuing();
    try {
      const conn = await connectVerified(typeof options === 'function' ? options() : options, identity);
      try {
        assertContinuing();
        return conn;
      } catch (err) {
        conn.destroy();
        throw err;
      }
    } catch (err) {
      if (!['ECONNREFUSED', 'ENOENT', 'ECONNRESET', 'PROTOCOL_CONNECTION_LOST'].includes(err.code)) throw err;
    }
    await delay(150);
  }
  throw new Error('MySQL chưa sẵn sàng sau 20 giây.');
}

async function bootstrap(conn, uuid, user) {
  const plan = makeBootstrap(user);
  for (const statement of plan.statements) await conn.query(statement);

  // Remove anonymous users if created
  const [anonRows] = await conn.query(
    "SELECT User, Host FROM mysql.user WHERE User = ''",
  );
  for (const row of anonRows) {
    await conn.query('DROP USER IF EXISTS ?@?', [row.User, row.Host]);
  }

  const rootPassword = randomSecret();
  // Persist the new secret before applying it. A partial bootstrap fails closed on restart.
  writeSecretFile(ROOT_SECRET_FILE, `${rootPassword}\n`);
  await conn.query("ALTER USER 'root'@'localhost' IDENTIFIED BY ?", [rootPassword]);

  saveBootstrap(plan, uuid);
}

function saveBootstrap({ provisionerUser, provisionerPassword, instanceId, slots }, uuid) {
  writeSecretFile(RUNNER_ENV, `DB_PROVISIONER_USER=${provisionerUser}\nDB_PROVISIONER_PASSWORD=${provisionerPassword}\n`);
  writeSecretFile(SLOTS_FILE, JSON.stringify({ instanceId, slots }, null, 2));
  writeSecretFile(INSTANCE_FILE, JSON.stringify({
    instanceId, host: DB_HOST, port: DB_PORT, datadir: DATA_DIR,
    ...(windows ? { platform: 'win32' } : {}),
    mysqlVersion: detectMysqlBinaryVersion(),
    serverUuid: uuid, slotCount: slots.length, createdAt: new Date().toISOString(),
  }, null, 2));
  console.log(`Đã thiết lập MySQL DB Studio với ${slots.length} sandbox riêng.`);
}

function tcpOptions(user, password) {
  const ca = path.join(DATA_DIR, 'ca.pem');
  if (!statWithoutLink(ca)?.isFile()) {
    throw Object.assign(new Error('Thiếu CA của MySQL DB Studio.'), { code: 'ENOENT' });
  }
  return {
    host: DB_HOST, port: DB_PORT, user, password,
    ssl: { ca: fs.readFileSync(ca, 'utf8'), rejectUnauthorized: true },
  };
}

function provisionerOptions() {
  // Fall back to the original .env for a previously bootstrapped DB Studio directory.
  const env = fs.existsSync(RUNNER_ENV) ? loadDotEnvFile(RUNNER_ENV) : windows ? {} : loadDotEnvFile(envPath);
  const user = validateProvisionerUser(env.DB_PROVISIONER_USER);
  if (!env.DB_PROVISIONER_PASSWORD) throw new Error('Thiếu cấu hình provisioner của MySQL DB Studio.');
  return tcpOptions(user, env.DB_PROVISIONER_PASSWORD);
}

function spawnMysql(socket, socketOnly = false, initFile) {
  childFailure = undefined;
  const fd = fs.openSync(OUT_LOG, 'a', 0o600);
  try {
    child = spawn(mysqlExecutable(), mysqldArgs(socket, socketOnly, initFile), { detached: !windows, windowsHide: windows, cwd: windows ? MYSQL_BASE_PATH : undefined, stdio: ['ignore', fd, fd] });
  } finally {
    fs.closeSync(fd);
  }
  childDone = new Promise((resolve) => {
    child.once('error', (err) => { childFailure = err; resolve(); });
    child.once('exit', (code, signal) => {
      childFailure = new Error(`Tiến trình MySQL đã thoát (${signal ?? code}).`);
      resolve();
    });
  });
}

async function stopChild() {
  if (!child || childFailure) return;
  if (windows && windowsShutdown) {
    try {
      const { runtime, target, password } = windowsShutdown;
      validateMysqlProcess(runtime);
      assertWindowsListener(runtime.pid, DB_PORT);
      const conn = await connectVerified(tcpOptions(WINDOWS_SHUTDOWN_USER, password), target);
      try {
        await conn.query({ sql: 'SHUTDOWN', timeout: 4000 });
      } finally {
        conn.destroy();
      }
    } catch {
      // If verified shutdown is unavailable, only the actual child handle can be terminated.
      if (!childFailure) child.kill();
    }
  } else {
    child.kill('SIGTERM');
  }
  const timeout = AbortSignal.timeout(20_000);
  await Promise.race([
    childDone,
    new Promise((resolve) => timeout.addEventListener('abort', resolve, { once: true })),
  ]);
  if (!childFailure) {
    // Only a direct child can reach this fallback.
    child.kill('SIGKILL');
    await childDone;
  }
}

async function startWindowsMysql(initialized, target) {
  assertContinuing();
  const plan = initialized ? undefined : makeBootstrap(validateProvisionerUser(undefined));
  const password = initialized
    ? fs.readFileSync(SHUTDOWN_SECRET_FILE, 'utf8').trim()
    : randomSecret();
  if (!initialized) {
    writeSecretFile(SHUTDOWN_SECRET_FILE, password + '\n');
    fs.writeFileSync(INIT_FILE, windowsBootstrapSql(plan, password), { flag: 'wx' });
  }
  try {
    spawnMysql(null, false, initialized ? undefined : INIT_FILE);
    const identity = { ...target, pid: child.pid };
    const { startTime, command } = getProcessIdentity(child.pid);
    if (typeof command !== 'string' || realpath(command).toLowerCase() !== MYSQLD_BIN.toLowerCase()) {
      throw new Error('Executable của tiến trình con MySQL không khớp.');
    }
    const runtime = validateMysqlProcess({ pid: child.pid, startTime, command, socket: null });
    const connect = plan ? () => tcpOptions(plan.provisionerUser, plan.provisionerPassword) : provisionerOptions;
    const conn = await waitForConnection(connect, identity);
    await conn.end();
    assertWindowsListener(child.pid, DB_PORT);
    const admin = await connectVerified(tcpOptions(WINDOWS_SHUTDOWN_USER, password), identity);
    await admin.end();
    windowsShutdown = { runtime, target: identity, password };
    assertContinuing();
    if (plan) saveBootstrap(plan, target.uuid);
    return runtime;
  } finally {
    if (plan) fs.rmSync(INIT_FILE, { force: true });
  }
}

async function startInstance() {
  if (fs.existsSync(RUNTIME_FILE)) {
    const runtime = JSON.parse(fs.readFileSync(RUNTIME_FILE, 'utf8'));
    if (!getProcessIdentity(runtime.pid).definitelyDead) {
      if (managed) throw new Error('MySQL DB Studio đã chạy ngoài launcher này.');
      const identity = readMysqlRuntime(LOCAL_DIR, DB_PORT);
      const conn = await connectVerified(provisionerOptions(), identity);
      await conn.end();
      console.log(`MySQL DB Studio đã chạy (PID ${identity.pid}).`);
      return;
    }
  }
  if (windows) assertWindowsPortsFree([DB_PORT]);
  await assertPortFree(DB_PORT, 'MySQL');
  assertContinuing();
  if (fs.existsSync(PID_FILE)) {
    const pid = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
    if (!Number.isSafeInteger(pid) || pid <= 0 || !getProcessIdentity(pid).definitelyDead) {
      throw new Error('Không xác minh được PID cũ của MySQL DB Studio. Kiểm tra tiến trình trước khi thử lại.');
    }
  }

  const initialized = fs.existsSync(INSTANCE_FILE);
  if (initialized) {
    readMysqlInstance(LOCAL_DIR, DB_PORT);
    const compat = checkMysqlDataDirCompatibility(LOCAL_DIR, detectMysqlBinaryVersion());
    if (!compat.compatible) {
      throw new Error(compat.message);
    }
    if (!fs.existsSync(SLOTS_FILE) || !fs.existsSync(windows ? SHUTDOWN_SECRET_FILE : ROOT_SECRET_FILE) ||
        (windows && (!fs.existsSync(RUNNER_ENV) || fs.existsSync(INIT_FILE)))) {
      throw new Error('MySQL DB Studio thiếu tệp bootstrap.');
    }
  } else {
    if (fs.existsSync(DATA_DIR) && fs.readdirSync(DATA_DIR).length > 0) {
      throw new Error('Thư mục dữ liệu đã có tệp nhưng thiếu định danh DB Studio. Hãy chọn thư mục dữ liệu mới.');
    }
    const result = spawnSync(mysqlExecutable(), [
      '--no-defaults', ...(windows ? ['--no-monitor', '--initialize'] : ['--initialize-insecure']), `--basedir=${MYSQL_BASE_PATH}`,
      `--datadir=${mysqlPath(DATA_DIR)}`, `--log-error=${mysqlPath(windows ? INITIALIZE_LOG : ERR_LOG)}`,
    ], { stdio: 'ignore', windowsHide: windows, cwd: windows ? MYSQL_BASE_PATH : undefined, timeout: windows ? 35_000 : undefined });
    if (result.status !== 0) {
      throw new Error(`Không thể khởi tạo dữ liệu MySQL (${result.error?.code ?? result.status}).`);
    }
    if (windows) fs.rmSync(INITIALIZE_LOG, { force: true });
  }

  // Reject symlinks inside a reused data directory before mysqld can follow them.
  for (const entry of fs.readdirSync(DATA_DIR, { recursive: true, withFileTypes: true })) {
    if (entry.isSymbolicLink()) statWithoutLink(path.join(entry.parentPath, entry.name));
  }
  const uuid = readDataUuid(DATA_DIR);
  const socketDir = windows ? null : fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'dbs-'));
  const socket = socketDir ? path.join(socketDir, 'm.sock') : null;
  let keepRunning = false;
  let wroteRuntime = false;
  try {
    const target = { uuid, dataDir: DATA_DIR, pidFile: PID_FILE, port: DB_PORT, socket };
    assertContinuing();
    let runtime;
    if (windows) {
      await assertPortFree(DB_PORT, 'MySQL');
      runtime = await startWindowsMysql(initialized, target);
    } else {
      runtime = await startUnixMysql(initialized, target);
    }
    writeSecretFile(RUNTIME_FILE, JSON.stringify({ ...runtime, launchOwner }));
    wroteRuntime = true;
    console.log(`MySQL DB Studio sẵn sàng (PID ${child.pid}, cổng ${DB_PORT}).`);
    if (managed) {
      process.send?.('ready');
      await childDone;
      if (!stopping) throw childFailure;
    } else {
      child.unref();
      keepRunning = true;
    }
  } finally {
    if (!keepRunning) {
      await (stoppingChild ??= stopChild());
      if (wroteRuntime) fs.rmSync(RUNTIME_FILE, { force: true });
      if (socketDir) fs.rmSync(socketDir, { recursive: true, force: true });
    }
  }
}

async function startUnixMysql(initialized, target) {
  const { socket, uuid } = target;
  if (Buffer.byteLength(socket) > 96) throw new Error('Đường dẫn socket MySQL tạm quá dài.');
  if (!initialized) {
    spawnMysql(socket, true);
    const identity = { ...target, pid: child.pid, socketOnly: true };
    const root = await waitForConnection({ socketPath: socket, user: 'root' }, identity);
    try {
      const proc = getProcessIdentity(child.pid);
      validateMysqlProcess({ ...identity, ...proc });
      const user = validateProvisionerUser(release ? undefined : process.env.DB_PROVISIONER_USER || dotEnv.DB_PROVISIONER_USER);
      await bootstrap(root, uuid, user);
    } finally {
      await root.end();
    }
    assertContinuing();
    await stopChild();
    child = undefined;
    childFailure = undefined;
  }
  await assertPortFree(DB_PORT, 'MySQL');
  assertContinuing();
  spawnMysql(socket);
  const conn = await waitForConnection(provisionerOptions(), { ...target, pid: child.pid });
  await conn.end();
  assertContinuing();
  const { startTime, command } = getProcessIdentity(child.pid);
  return validateMysqlProcess({ pid: child.pid, startTime, command, socket });
}

async function stopInstance() {
  if (!fs.existsSync(RUNTIME_FILE)) {
    console.log('Không có tiến trình MySQL DB Studio đã được ghi nhận.');
    return;
  }
  const saved = JSON.parse(fs.readFileSync(RUNTIME_FILE, 'utf8'));
  if (launchOwner && saved.launchOwner !== launchOwner) return;
  if (getProcessIdentity(saved.pid).definitelyDead) return;
  const identity = readMysqlRuntime(LOCAL_DIR, DB_PORT);
  const conn = await connectVerified({
    socketPath: identity.socket, user: 'root', password: fs.readFileSync(ROOT_SECRET_FILE, 'utf8').trim(),
  }, identity);
  try {
    await conn.query({ sql: 'SHUTDOWN', timeout: 20_000 });
  } finally {
    conn.destroy();
  }
  const deadline = Date.now() + 20_000;
  while (!getProcessIdentity(identity.pid).definitelyDead && Date.now() < deadline) await delay(200);
  if (!getProcessIdentity(identity.pid).definitelyDead) throw new Error('MySQL chưa xác nhận đã dừng.');
  fs.rmSync(RUNTIME_FILE);
  fs.rmdirSync(path.dirname(identity.socket));
}

function requestStop() {
  stopping = true;
  if (child) stoppingChild ??= stopChild();
}

const cmd = process.argv[2] || 'status';
let lock;
try {
  if (ownerArg !== undefined && (!launchOwner || !['start', 'stop'].includes(cmd) || process.argv.length !== 4)) {
    throw new Error('Tham số ownership của launcher development không hợp lệ.');
  }
  if (windows && (!managed || !release || process.env.DBSTUDIO_WINDOWS_JOB !== '1')) {
    throw new Error('MySQL Windows chỉ khởi chạy qua START-DB-STUDIO.cmd.');
  }
  assertSafePaths();
  if (cmd === 'status') {
    let pid = null;
    try { pid = readMysqlRuntime(LOCAL_DIR, DB_PORT).pid; } catch { /* Unverified instance. */ }
    console.log(JSON.stringify({ running: pid !== null, pid, initialized: fs.existsSync(INSTANCE_FILE), port: DB_PORT, datadir: DATA_DIR }));
  } else if (['init', 'start', 'serve', 'stop'].includes(cmd)) {
    if (managed && !process.connected) throw new Error('Thiếu launcher DB Studio.');
    fs.mkdirSync(LOCAL_DIR, { recursive: true, mode: 0o700 });
    lock = new InstanceLock({ lockPath: path.join(LOCAL_DIR, 'mysql-lifecycle.lock.json'), dbPort: DB_PORT, httpPort: 3100 });
    lock.acquire();
    process.on('SIGINT', requestStop);
    process.on('SIGTERM', requestStop);
    process.on('SIGHUP', requestStop);
    process.on('disconnect', requestStop);
    if (cmd === 'stop') await stopInstance();
    else await startInstance();
  } else {
    throw new Error('Cách dùng: node scripts/mysql-sandbox.mjs <init|start|stop|status>');
  }
} catch (err) {
  if (!stopping) {
    const detail = err.sql ? (err.code || 'Lỗi MySQL') : err.message;
    console.error(`${detail}\nLog MySQL: ${ERR_LOG}`);
    process.exitCode = 1;
  }
} finally {
  lock?.release();
  if (process.connected) process.disconnect();
}
