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
import { assertWindowsListener, assertWindowsPortsFree, parseWindowsListeners } from '../server/src/platform/windows.ts';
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
const LOGS_DIR = path.join(LOCAL_DIR, 'logs');
const DIAG_FILE = path.join(LOGS_DIR, 'mysql-startup-diagnostics.json');
const EXPLICIT_DIAG_FILE = process.env.DBSTUDIO_MYSQL_DIAG_JSON
  ? path.resolve(process.env.DBSTUDIO_MYSQL_DIAG_JSON)
  : '';
const MAX_DIAG_PHASES = 64;

function redactSandboxDiagText(value) {
  if (value == null) return null;
  const scrubbed = String(value)
    .replace(/(https?:\/\/)([^:@\s/]+:[^@\s/]+)@/gi, '$1[REDACTED]@')
    .replace(
      /([?&](?:token|sig|signature|X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token|X-Goog-Signature|X-Goog-Credential|access_token|api_key|key|secret|password|auth|code)=)[^&\s"'#]+/gi,
      '$1[REDACTED_URL_PARAM]',
    )
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]')
    .replace(
      /\b(X-DBStudio-Instance-Token|X-DBStudio-Session|X-Sandbox-Token|Authorization)\s*[:=]\s*[^\r\n"',;]+/gi,
      '$1: [REDACTED]',
    )
    .replace(/(temporary password is generated for\s+\S+:\s*)\S+/gi, '$1[REDACTED_TEMP_PASSWORD]')
    .replace(
      /\b(IDENTIFIED(?:\s+WITH\s+\S+)?\s+BY(?:\s+PASSWORD)?)\s+('[^']*'|"[^"]*"|\S+)/gi,
      "$1 '[REDACTED_SQL_SECRET]'",
    )
    .replace(/--password(?:=|\s+)\S+/gi, '--password=[REDACTED]')
    .replace(/--owner=[0-9a-f]{24,64}/gi, '--owner=[REDACTED_OWNER]')
    .replace(
      /("(?:password|passwd|secret|rootPassword|provisionerPassword|shutdownSecret|instanceToken|sessionToken|sandboxToken|launchOwner|_authToken|_auth|token|authorization)"\s*:\s*)"[^"]*"/gi,
      '$1"[REDACTED]"',
    )
    .replace(
      /\b(_authToken|_auth|DB_PROVISIONER_PASSWORD|MYSQL_PWD|password|passwd|secret|rootPassword|provisionerPassword|shutdownSecret|instanceToken|sessionToken|sandboxToken|launchOwner|token|authorization)\s*([:=])\s*('[^']*'|"[^"]*"|[^\s"',;]+)/gi,
      '$1$2[REDACTED]',
    )
    .replace(/\b(npm_[A-Za-z0-9]{10,}|gh[a-z]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]{16,})\b/g, '[REDACTED_TOKEN]');
  return scrubbed.length > 512 ? `${scrubbed.slice(0, 512)}...[TRUNCATED]` : scrubbed;
}

function safeErrorDetail(err) {
  if (!err) return null;
  const raw = err.sql ? (err.code || 'Lỗi MySQL') : (err.message || String(err));
  return redactSandboxDiagText(raw);
}

const diagStartMs = Date.now();
const diagState = {
  schemaVersion: 1,
  outcome: 'initializing',
  platform: process.platform,
  arch: process.arch,
  nodeVersion: process.version,
  dbPort: DB_PORT,
  managed: process.argv[2] === 'serve',
  release,
  initializedPreExisting: null,
  detectedMysqlBinaryVersion: null,
  startedAt: new Date(diagStartMs).toISOString(),
  updatedAt: new Date(diagStartMs).toISOString(),
  totalElapsedMs: 0,
  currentPhase: 'bootstrap',
  phases: [],
  initializeResult: {
    attempted: false,
    elapsedMs: null,
    status: null,
    signal: null,
    errorCode: null,
  },
  mysqlChild: {
    spawned: false,
    pid: null,
    spawnedAtOffsetMs: null,
    spawnError: null,
    spontaneousExitBeforeCleanup: {
      exited: false,
      code: null,
      signal: null,
      atPhase: null,
      elapsedSinceSpawnMs: null,
    },
    lastObservedExit: null,
    cleanupTermination: {
      attempted: false,
      method: null,
      elapsedMs: null,
      finalCode: null,
      finalSignal: null,
      cleanupError: null,
    },
  },
  processIdentityVerification: {
    attempted: false,
    elapsedMs: null,
    alive: null,
    definitelyDead: null,
    hasStartTime: false,
    hasCommand: false,
    commandBasename: null,
    executableMatched: null,
    validateElapsedMs: null,
    validateProcessOk: null,
    errorMessage: null,
  },
  connectionReadiness: {
    attempted: false,
    deadlineMs: 20_000,
    connectTimeoutMs: 1000,
    identityQueryTimeoutMs: IDENTITY_QUERY.timeout ?? 1500,
    elapsedMs: null,
    attemptCount: 0,
    retryCount: 0,
    errorCountsByCode: {},
    lastAttemptStage: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    succeeded: false,
  },
  shutdownAdminConnect: {
    attempted: false,
    elapsedMs: null,
    succeeded: false,
    errorCode: null,
    errorMessage: null,
  },
  pidFileVerification: null,
  listenerVerification: {
    attempted: false,
    checkedAtPhase: null,
    port: DB_PORT,
    expectedPid: null,
    matchingPortListeners: [],
    loopbackPidMatched: null,
    verifiedOk: null,
    errorMessage: null,
  },
  initFileCleanupErrorCode: null,
  originalFailure: null,
};

let cleanupKillInitiated = false;
let childSpawnedAtMs = null;

function isInsideDirForDiag(candidatePath, rootDir) {
  try {
    const cmp = (v) => (windows ? v.toLowerCase() : v);
    const normRoot = cmp(realpath(rootDir));
    const normCand = cmp(path.resolve(candidatePath));
    const rel = path.relative(normRoot, normCand);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

function resolveWritableDiagPath() {
  try {
    if (EXPLICIT_DIAG_FILE) {
      const parent = path.dirname(EXPLICIT_DIAG_FILE);
      const parentStat = statWithoutLink(parent);
      if (!parentStat?.isDirectory()) return null;
      const realParent = realpath(parent);
      const resolvedTarget = path.join(realParent, path.basename(EXPLICIT_DIAG_FILE));
      if (!isInsideDirForDiag(resolvedTarget, LOCAL_DIR) && !isInsideDirForDiag(resolvedTarget, os.tmpdir())) {
        return null;
      }
      const existing = statWithoutLink(resolvedTarget);
      if (existing && (!existing.isFile() || (!windows && existing.uid !== process.getuid()) || existing.nlink !== 1)) {
        return null;
      }
      return resolvedTarget;
    }
    if (!managed) return null;
    const logsStat = statWithoutLink(LOGS_DIR);
    if (!logsStat?.isDirectory()) return null;
    const existing = statWithoutLink(DIAG_FILE);
    if (existing && (!existing.isFile() || (!windows && existing.uid !== process.getuid()) || existing.nlink !== 1)) {
      return null;
    }
    return DIAG_FILE;
  } catch {
    return null;
  }
}

function flushStartupDiagnostics(outcomeOverride) {
  try {
    if (outcomeOverride) diagState.outcome = outcomeOverride;
    const now = Date.now();
    const iso = new Date(now).toISOString();
    diagState.updatedAt = iso;
    diagState.capturedAt = iso;
    diagState.totalElapsedMs = now - diagStartMs;
    diagState.startupPhase = diagState.currentPhase;
    diagState.phaseTimingsMs = diagState.phases;
    diagState.spawnError = diagState.mysqlChild.spawnError;
    const target = resolveWritableDiagPath();
    if (!target) return;
    writeSecretFile(target, `${JSON.stringify(diagState, null, 2)}\n`);
  } catch {
    // Purely observational: telemetry write failures must never alter runtime behavior or mask errors.
  }
}

function beginDiagPhase(phase) {
  const startedMs = Date.now();
  diagState.currentPhase = phase;
  return { phase, startedMs, startedOffsetMs: startedMs - diagStartMs };
}

function finishDiagPhase(token, ok, err = null) {
  if (!token) return;
  if (diagState.phases.length >= MAX_DIAG_PHASES) return;
  diagState.phases.push({
    phase: token.phase,
    startedOffsetMs: token.startedOffsetMs,
    elapsedMs: Date.now() - token.startedMs,
    ok,
    errorCode: ok ? null : (typeof err?.code === 'string' ? err.code : null),
    errorMessage: ok ? null : safeErrorDetail(err),
  });
}

function recordOriginalFailure(phase, err) {
  if (diagState.originalFailure !== null || !err) return;
  diagState.originalFailure = {
    phase: phase || diagState.currentPhase,
    code: typeof err.code === 'string' ? err.code : null,
    message: safeErrorDetail(err),
    isSqlError: Boolean(err.sql),
    recordedAtOffsetMs: Date.now() - diagStartMs,
  };
}

function computeIdentityRowSubchecks(rows, expected) {
  const row = Array.isArray(rows) ? rows[0] : undefined;
  if (!row) return { hasRow: false };
  const safeRealpathEq = (raw, target) => {
    if (typeof raw !== 'string') return { matched: false, errorCode: 'NOT_STRING' };
    try {
      return { matched: realpath(raw) === target, errorCode: null };
    } catch (err) {
      return { matched: false, errorCode: typeof err?.code === 'string' ? err.code : 'REALPATH_ERROR' };
    }
  };
  const datadirCheck = safeRealpathEq(row.datadir, expected.dataDir);
  const pidFileVarCheck = expected.socket === null
    ? safeRealpathEq(row.pidFile, expected.pidFile)
    : { matched: row.pidFile === expected.pidFile, errorCode: null };
  return {
    hasRow: true,
    uuidMatched: row.uuid === expected.uuid,
    socketOnlyMatched: Number(row.socketOnly) === Number(Boolean(expected.socketOnly)),
    portMatched: expected.socketOnly ? true : Number(row.port) === expected.port,
    datadirMatched: datadirCheck.matched,
    datadirErrorCode: datadirCheck.errorCode,
    pidFileVarMatched: pidFileVarCheck.matched,
    pidFileVarErrorCode: pidFileVarCheck.errorCode,
    socketMatched: expected.socket === null ? true : row.socket === expected.socket,
  };
}

function inspectPidFileSafe(checkedAtPhase, expectedPid, identityRowChecks = null) {
  const info = {
    checkedAtPhase,
    exists: false,
    isRegularFile: false,
    sizeBytes: null,
    parsedPid: null,
    expectedPid: typeof expectedPid === 'number' ? expectedPid : null,
    pidMatched: false,
    errorCode: null,
    ...(identityRowChecks ? { identityRowChecks } : {}),
  };
  try {
    const st = statWithoutLink(PID_FILE);
    if (!st) {
      diagState.pidFileVerification = info;
      return info;
    }
    info.exists = true;
    info.isRegularFile = st.isFile();
    info.sizeBytes = st.size;
    if (st.isFile() && st.size > 0 && st.size <= 64) {
      const raw = fs.readFileSync(PID_FILE, 'utf8').trim();
      const parsed = Number(raw);
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        info.parsedPid = parsed;
        info.pidMatched = info.expectedPid !== null && parsed === info.expectedPid;
      }
    }
  } catch (err) {
    info.errorCode = typeof err?.code === 'string' ? err.code : 'STAT_OR_READ_ERROR';
  }
  diagState.pidFileVerification = info;
  return info;
}

function captureWindowsListenerSnapshotSafe(checkedAtPhase, expectedPid, verifiedOk = null, errorMessage = null) {
  if (!windows) return;
  const snap = {
    attempted: true,
    checkedAtPhase,
    port: DB_PORT,
    expectedPid: typeof expectedPid === 'number' ? expectedPid : null,
    matchingPortListeners: [],
    loopbackPidMatched: false,
    verifiedOk,
    errorMessage: errorMessage ? redactSandboxDiagText(errorMessage) : null,
  };
  try {
    const netstatBin = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'netstat.exe');
    const out = spawnSync(netstatBin, ['-ano'], {
      windowsHide: true,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 4000,
    });
    if (out.status === 0 && typeof out.stdout === 'string') {
      const matched = parseWindowsListeners(out.stdout)
        .filter((entry) => entry.port === DB_PORT)
        .slice(0, 16)
        .map((entry) => ({ address: entry.address, port: entry.port, pid: entry.pid }));
      snap.matchingPortListeners = matched;
      snap.loopbackPidMatched =
        matched.length === 1 &&
        matched[0].address === '127.0.0.1' &&
        snap.expectedPid !== null &&
        matched[0].pid === snap.expectedPid;
    } else if (!snap.errorMessage) {
      snap.errorMessage = `netstat exited (${out.error?.code ?? out.status ?? 'unknown'})`;
    }
  } catch (err) {
    if (!snap.errorMessage) snap.errorMessage = safeErrorDetail(err);
  }
  diagState.listenerVerification = snap;
}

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
    const parsed = out.status === 0 ? parseMysqlVersionOutput(out.stdout)?.version ?? null : null;
    if (parsed) diagState.detectedMysqlBinaryVersion = parsed;
    return parsed;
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
  for (const file of [PID_FILE, ERR_LOG, INSTANCE_FILE, SLOTS_FILE, ROOT_SECRET_FILE, RUNNER_ENV, RUNTIME_FILE, OUT_LOG, SHUTDOWN_SECRET_FILE, INIT_FILE, INITIALIZE_LOG, DIAG_FILE]) {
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

async function connectVerified(options, identity, stageTracker = null) {
  if (stageTracker) stageTracker.stage = 'create_connection';
  const conn = await mysql.createConnection({ ...options, connectTimeout: 1000 });
  try {
    if (stageTracker) stageTracker.stage = 'identity_query';
    const [rows] = await conn.query(IDENTITY_QUERY);
    if (stageTracker) stageTracker.stage = 'assert_identity';
    try {
      assertMysqlIdentity(rows, identity);
    } catch (idErr) {
      inspectPidFileSafe(
        diagState.currentPhase,
        identity?.pid ?? null,
        computeIdentityRowSubchecks(rows, identity),
      );
      throw idErr;
    }
    if (stageTracker) stageTracker.stage = 'connected';
    return conn;
  } catch (err) {
    conn.destroy();
    throw err;
  }
}

async function waitForConnection(options, identity) {
  const waitStartedMs = Date.now();
  const readiness = diagState.connectionReadiness;
  readiness.attempted = true;
  readiness.attemptCount = 0;
  readiness.retryCount = 0;
  readiness.errorCountsByCode = {};
  readiness.lastAttemptStage = null;
  readiness.lastErrorCode = null;
  readiness.lastErrorMessage = null;
  readiness.succeeded = false;
  readiness.elapsedMs = 0;

  const deadline = waitStartedMs + 20_000;
  while (Date.now() < deadline) {
    assertContinuing();
    const stageTracker = { stage: 'prepare_options' };
    readiness.attemptCount += 1;
    try {
      const resolvedOptions = typeof options === 'function' ? options() : options;
      const conn = await connectVerified(resolvedOptions, identity, stageTracker);
      try {
        assertContinuing();
        readiness.lastAttemptStage = 'connected';
        readiness.succeeded = true;
        readiness.elapsedMs = Date.now() - waitStartedMs;
        inspectPidFileSafe(diagState.currentPhase, identity?.pid ?? null);
        return conn;
      } catch (err) {
        conn.destroy();
        throw err;
      }
    } catch (err) {
      const codeKey = typeof err?.code === 'string' && err.code ? err.code : 'NO_CODE';
      readiness.lastAttemptStage = stageTracker.stage;
      readiness.lastErrorCode = typeof err?.code === 'string' ? err.code : null;
      readiness.lastErrorMessage = safeErrorDetail(err);
      readiness.errorCountsByCode[codeKey] = (readiness.errorCountsByCode[codeKey] ?? 0) + 1;
      readiness.elapsedMs = Date.now() - waitStartedMs;
      if (!['ECONNREFUSED', 'ENOENT', 'ECONNRESET', 'PROTOCOL_CONNECTION_LOST'].includes(err.code)) throw err;
      readiness.retryCount += 1;
    }
    await delay(150);
  }
  readiness.elapsedMs = Date.now() - waitStartedMs;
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
  cleanupKillInitiated = false;
  const fd = fs.openSync(OUT_LOG, 'a', 0o600);
  try {
    child = spawn(mysqlExecutable(), mysqldArgs(socket, socketOnly, initFile), { detached: !windows, windowsHide: windows, cwd: windows ? MYSQL_BASE_PATH : undefined, stdio: ['ignore', fd, fd] });
  } finally {
    fs.closeSync(fd);
  }
  childSpawnedAtMs = Date.now();
  diagState.mysqlChild.spawned = true;
  diagState.mysqlChild.pid = child.pid ?? null;
  diagState.mysqlChild.spawnedAtOffsetMs = childSpawnedAtMs - diagStartMs;
  diagState.mysqlChild.spawnError = null;
  diagState.mysqlChild.spontaneousExitBeforeCleanup = {
    exited: false,
    code: null,
    signal: null,
    atPhase: null,
    elapsedSinceSpawnMs: null,
  };
  diagState.mysqlChild.lastObservedExit = null;
  childDone = new Promise((resolve) => {
    child.once('error', (err) => {
      diagState.mysqlChild.spawnError = {
        code: typeof err?.code === 'string' ? err.code : null,
        message: safeErrorDetail(err),
      };
      childFailure = err;
      resolve();
    });
    child.once('exit', (code, signal) => {
      const elapsedSinceSpawnMs = childSpawnedAtMs !== null ? Date.now() - childSpawnedAtMs : null;
      const duringCleanup = Boolean(cleanupKillInitiated || stopping);
      diagState.mysqlChild.lastObservedExit = {
        code: code ?? null,
        signal: signal ?? null,
        duringCleanup,
        elapsedSinceSpawnMs,
      };
      if (!duringCleanup) {
        diagState.mysqlChild.spontaneousExitBeforeCleanup = {
          exited: true,
          code: code ?? null,
          signal: signal ?? null,
          atPhase: diagState.currentPhase,
          elapsedSinceSpawnMs,
        };
      }
      childFailure = new Error(`Tiến trình MySQL đã thoát (${signal ?? code}).`);
      resolve();
    });
  });
}

async function stopChild() {
  if (!child || childFailure) return;
  cleanupKillInitiated = true;
  const stopStartedMs = Date.now();
  let method = windows && windowsShutdown ? 'windows_sql_shutdown' : 'sigterm';
  let cleanupError = null;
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
    } catch (err) {
      cleanupError = safeErrorDetail(err);
      method = 'windows_child_kill_fallback';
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
    method = `${method}+sigkill`;
    // Only a direct child can reach this fallback.
    child.kill('SIGKILL');
    await childDone;
  }
  diagState.mysqlChild.cleanupTermination = {
    attempted: true,
    method,
    elapsedMs: Date.now() - stopStartedMs,
    finalCode: diagState.mysqlChild.lastObservedExit?.code ?? child.exitCode ?? null,
    finalSignal: diagState.mysqlChild.lastObservedExit?.signal ?? child.signalCode ?? null,
    cleanupError,
  };
}

async function startWindowsMysql(initialized, target) {
  assertContinuing();
  const prepPhase = beginDiagPhase('prepare_windows_bootstrap');
  const plan = initialized ? undefined : makeBootstrap(validateProvisionerUser(undefined));
  const password = initialized
    ? fs.readFileSync(SHUTDOWN_SECRET_FILE, 'utf8').trim()
    : randomSecret();
  if (!initialized) {
    writeSecretFile(SHUTDOWN_SECRET_FILE, password + '\n');
    fs.writeFileSync(INIT_FILE, windowsBootstrapSql(plan, password), { flag: 'wx' });
  }
  finishDiagPhase(prepPhase, true);
  try {
    const spawnPhase = beginDiagPhase('spawn_mysqld');
    spawnMysql(null, false, initialized ? undefined : INIT_FILE);
    finishDiagPhase(spawnPhase, true);
    const identity = { ...target, pid: child.pid };

    const procIdPhase = beginDiagPhase('verify_process_identity');
    const procIdStartedMs = Date.now();
    const procInfo = getProcessIdentity(child.pid);
    const { startTime, command } = procInfo;
    let executableMatched = false;
    if (typeof command === 'string') {
      try {
        executableMatched = realpath(command).toLowerCase() === MYSQLD_BIN.toLowerCase();
      } catch {
        executableMatched = false;
      }
    }
    diagState.processIdentityVerification = {
      attempted: true,
      elapsedMs: Date.now() - procIdStartedMs,
      alive: typeof procInfo.alive === 'boolean' ? procInfo.alive : null,
      definitelyDead: typeof procInfo.definitelyDead === 'boolean' ? procInfo.definitelyDead : null,
      hasStartTime: typeof startTime === 'string' && startTime.length > 0,
      hasCommand: typeof command === 'string' && command.length > 0,
      commandBasename: typeof command === 'string' ? path.basename(command) : null,
      executableMatched,
      validateElapsedMs: null,
      validateProcessOk: null,
      errorMessage: null,
    };
    if (typeof command !== 'string' || realpath(command).toLowerCase() !== MYSQLD_BIN.toLowerCase()) {
      const err = new Error('Executable của tiến trình con MySQL không khớp.');
      diagState.processIdentityVerification.errorMessage = safeErrorDetail(err);
      finishDiagPhase(procIdPhase, false, err);
      throw err;
    }
    finishDiagPhase(procIdPhase, true);

    const validatePhase = beginDiagPhase('validate_mysql_process');
    const validateStartedMs = Date.now();
    let runtime;
    try {
      runtime = validateMysqlProcess({ pid: child.pid, startTime, command, socket: null });
      diagState.processIdentityVerification.validateElapsedMs = Date.now() - validateStartedMs;
      diagState.processIdentityVerification.validateProcessOk = true;
      finishDiagPhase(validatePhase, true);
    } catch (err) {
      diagState.processIdentityVerification.validateElapsedMs = Date.now() - validateStartedMs;
      diagState.processIdentityVerification.validateProcessOk = false;
      diagState.processIdentityVerification.errorMessage = safeErrorDetail(err);
      finishDiagPhase(validatePhase, false, err);
      throw err;
    }

    const waitPhase = beginDiagPhase('wait_for_connection');
    const connect = plan ? () => tcpOptions(plan.provisionerUser, plan.provisionerPassword) : provisionerOptions;
    let conn;
    try {
      conn = await waitForConnection(connect, identity);
      finishDiagPhase(waitPhase, true);
    } catch (err) {
      finishDiagPhase(waitPhase, false, err);
      throw err;
    }
    await conn.end();

    const listenerPhase = beginDiagPhase('verify_windows_listener');
    try {
      assertWindowsListener(child.pid, DB_PORT);
      diagState.listenerVerification = {
        attempted: true,
        checkedAtPhase: 'verify_windows_listener',
        port: DB_PORT,
        expectedPid: child.pid ?? null,
        matchingPortListeners: [{ address: '127.0.0.1', port: DB_PORT, pid: child.pid ?? null }],
        loopbackPidMatched: true,
        verifiedOk: true,
        errorMessage: null,
      };
      finishDiagPhase(listenerPhase, true);
    } catch (err) {
      captureWindowsListenerSnapshotSafe('verify_windows_listener', child.pid ?? null, false, err.message);
      finishDiagPhase(listenerPhase, false, err);
      throw err;
    }

    const shutdownAuthPhase = beginDiagPhase('verify_shutdown_connection');
    const adminStartedMs = Date.now();
    diagState.shutdownAdminConnect.attempted = true;
    try {
      const admin = await connectVerified(tcpOptions(WINDOWS_SHUTDOWN_USER, password), identity);
      await admin.end();
      diagState.shutdownAdminConnect.elapsedMs = Date.now() - adminStartedMs;
      diagState.shutdownAdminConnect.succeeded = true;
      finishDiagPhase(shutdownAuthPhase, true);
    } catch (err) {
      diagState.shutdownAdminConnect.elapsedMs = Date.now() - adminStartedMs;
      diagState.shutdownAdminConnect.succeeded = false;
      diagState.shutdownAdminConnect.errorCode = typeof err?.code === 'string' ? err.code : null;
      diagState.shutdownAdminConnect.errorMessage = safeErrorDetail(err);
      finishDiagPhase(shutdownAuthPhase, false, err);
      throw err;
    }

    windowsShutdown = { runtime, target: identity, password };
    assertContinuing();
    if (plan) {
      const savePhase = beginDiagPhase('save_bootstrap');
      saveBootstrap(plan, target.uuid);
      finishDiagPhase(savePhase, true);
    }
    return runtime;
  } catch (err) {
    recordOriginalFailure(diagState.currentPhase, err);
    if (!diagState.pidFileVerification) {
      inspectPidFileSafe(diagState.currentPhase, child?.pid ?? null);
    }
    if (!diagState.listenerVerification.attempted) {
      captureWindowsListenerSnapshotSafe(diagState.currentPhase, child?.pid ?? null, null, null);
    }
    flushStartupDiagnostics('failed_pre_cleanup');
    throw err;
  } finally {
    if (plan) {
      try {
        fs.rmSync(INIT_FILE, { force: true });
      } catch (rmErr) {
        diagState.initFileCleanupErrorCode = typeof rmErr?.code === 'string' ? rmErr.code : 'RM_ERROR';
        flushStartupDiagnostics('failed_init_file_cleanup');
        throw rmErr;
      }
    }
  }
}

async function startInstance() {
  const existingRuntimePhase = beginDiagPhase('check_existing_runtime');
  if (fs.existsSync(RUNTIME_FILE)) {
    const runtime = JSON.parse(fs.readFileSync(RUNTIME_FILE, 'utf8'));
    if (!getProcessIdentity(runtime.pid).definitelyDead) {
      if (managed) {
        const err = new Error('MySQL DB Studio đã chạy ngoài launcher này.');
        finishDiagPhase(existingRuntimePhase, false, err);
        throw err;
      }
      const identity = readMysqlRuntime(LOCAL_DIR, DB_PORT);
      const conn = await connectVerified(provisionerOptions(), identity);
      await conn.end();
      finishDiagPhase(existingRuntimePhase, true);
      console.log(`MySQL DB Studio đã chạy (PID ${identity.pid}).`);
      return;
    }
  }
  finishDiagPhase(existingRuntimePhase, true);

  const portPrecheckPhase = beginDiagPhase('precheck_ports');
  try {
    if (windows) assertWindowsPortsFree([DB_PORT]);
    await assertPortFree(DB_PORT, 'MySQL');
    finishDiagPhase(portPrecheckPhase, true);
  } catch (err) {
    finishDiagPhase(portPrecheckPhase, false, err);
    throw err;
  }
  assertContinuing();

  const stalePidPhase = beginDiagPhase('check_stale_pid_file');
  if (fs.existsSync(PID_FILE)) {
    const pid = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
    if (!Number.isSafeInteger(pid) || pid <= 0 || !getProcessIdentity(pid).definitelyDead) {
      const err = new Error('Không xác minh được PID cũ của MySQL DB Studio. Kiểm tra tiến trình trước khi thử lại.');
      finishDiagPhase(stalePidPhase, false, err);
      throw err;
    }
  }
  finishDiagPhase(stalePidPhase, true);

  const initialized = fs.existsSync(INSTANCE_FILE);
  diagState.initializedPreExisting = initialized;
  if (initialized) {
    const verifyExistingPhase = beginDiagPhase('verify_existing_instance');
    try {
      readMysqlInstance(LOCAL_DIR, DB_PORT);
      const compat = checkMysqlDataDirCompatibility(LOCAL_DIR, detectMysqlBinaryVersion());
      if (!compat.compatible) {
        throw new Error(compat.message);
      }
      if (!fs.existsSync(SLOTS_FILE) || !fs.existsSync(windows ? SHUTDOWN_SECRET_FILE : ROOT_SECRET_FILE) ||
          (windows && (!fs.existsSync(RUNNER_ENV) || fs.existsSync(INIT_FILE)))) {
        throw new Error('MySQL DB Studio thiếu tệp bootstrap.');
      }
      finishDiagPhase(verifyExistingPhase, true);
    } catch (err) {
      finishDiagPhase(verifyExistingPhase, false, err);
      throw err;
    }
  } else {
    const initPhase = beginDiagPhase('mysqld_initialize');
    if (fs.existsSync(DATA_DIR) && fs.readdirSync(DATA_DIR).length > 0) {
      const err = new Error('Thư mục dữ liệu đã có tệp nhưng thiếu định danh DB Studio. Hãy chọn thư mục dữ liệu mới.');
      finishDiagPhase(initPhase, false, err);
      throw err;
    }
    const initStartedMs = Date.now();
    diagState.initializeResult.attempted = true;
    const result = spawnSync(mysqlExecutable(), [
      '--no-defaults', ...(windows ? ['--no-monitor', '--initialize'] : ['--initialize-insecure']), `--basedir=${MYSQL_BASE_PATH}`,
      `--datadir=${mysqlPath(DATA_DIR)}`, `--log-error=${mysqlPath(windows ? INITIALIZE_LOG : ERR_LOG)}`,
    ], { stdio: 'ignore', windowsHide: windows, cwd: windows ? MYSQL_BASE_PATH : undefined, timeout: windows ? 35_000 : undefined });
    diagState.initializeResult.elapsedMs = Date.now() - initStartedMs;
    diagState.initializeResult.status = result.status ?? null;
    diagState.initializeResult.signal = result.signal ?? null;
    diagState.initializeResult.errorCode = typeof result.error?.code === 'string' ? result.error.code : null;
    if (result.status !== 0) {
      const err = new Error(`Không thể khởi tạo dữ liệu MySQL (${result.error?.code ?? result.status}).`);
      finishDiagPhase(initPhase, false, err);
      throw err;
    }
    if (windows) fs.rmSync(INITIALIZE_LOG, { force: true });
    finishDiagPhase(initPhase, true);
  }

  // Reject symlinks inside a reused data directory before mysqld can follow them.
  const scanPhase = beginDiagPhase('scan_datadir_symlinks');
  try {
    for (const entry of fs.readdirSync(DATA_DIR, { recursive: true, withFileTypes: true })) {
      if (entry.isSymbolicLink()) statWithoutLink(path.join(entry.parentPath, entry.name));
    }
    finishDiagPhase(scanPhase, true);
  } catch (err) {
    finishDiagPhase(scanPhase, false, err);
    throw err;
  }
  const uuidPhase = beginDiagPhase('read_data_uuid');
  const uuid = readDataUuid(DATA_DIR);
  finishDiagPhase(uuidPhase, true);

  const socketDir = windows ? null : fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'dbs-'));
  const socket = socketDir ? path.join(socketDir, 'm.sock') : null;
  let keepRunning = false;
  let wroteRuntime = false;
  try {
    const target = { uuid, dataDir: DATA_DIR, pidFile: PID_FILE, port: DB_PORT, socket };
    assertContinuing();
    let runtime;
    if (windows) {
      const preSpawnPortPhase = beginDiagPhase('pre_spawn_port_check');
      try {
        await assertPortFree(DB_PORT, 'MySQL');
        finishDiagPhase(preSpawnPortPhase, true);
      } catch (err) {
        finishDiagPhase(preSpawnPortPhase, false, err);
        throw err;
      }
      runtime = await startWindowsMysql(initialized, target);
    } else {
      const unixPhase = beginDiagPhase('start_unix_mysql');
      try {
        runtime = await startUnixMysql(initialized, target);
        finishDiagPhase(unixPhase, true);
      } catch (err) {
        finishDiagPhase(unixPhase, false, err);
        throw err;
      }
    }
    const writeRuntimePhase = beginDiagPhase('write_runtime_file');
    writeSecretFile(RUNTIME_FILE, JSON.stringify({ ...runtime, launchOwner }));
    wroteRuntime = true;
    finishDiagPhase(writeRuntimePhase, true);
    diagState.currentPhase = 'ready';
    flushStartupDiagnostics('ready');
    console.log(`MySQL DB Studio sẵn sàng (PID ${child.pid}, cổng ${DB_PORT}).`);
    if (managed) {
      diagState.currentPhase = 'running';
      process.send?.('ready');
      await childDone;
      if (!stopping) throw childFailure;
    } else {
      child.unref();
      keepRunning = true;
    }
  } catch (err) {
    if (!stopping) {
      recordOriginalFailure(diagState.currentPhase, err);
      if (!diagState.pidFileVerification) {
        inspectPidFileSafe(diagState.currentPhase, child?.pid ?? null);
      }
      flushStartupDiagnostics('failed_pre_cleanup');
    }
    throw err;
  } finally {
    if (!keepRunning) {
      await (stoppingChild ??= stopChild());
      if (wroteRuntime) fs.rmSync(RUNTIME_FILE, { force: true });
      if (socketDir) fs.rmSync(socketDir, { recursive: true, force: true });
      if (!stopping && diagState.originalFailure !== null) {
        flushStartupDiagnostics('failed_post_cleanup');
      }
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
  cleanupKillInitiated = true;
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
  const safePathsPhase = beginDiagPhase('assert_safe_paths');
  try {
    assertSafePaths();
    finishDiagPhase(safePathsPhase, true);
  } catch (err) {
    finishDiagPhase(safePathsPhase, false, err);
    throw err;
  }
  if (cmd === 'status') {
    let pid = null;
    try { pid = readMysqlRuntime(LOCAL_DIR, DB_PORT).pid; } catch { /* Unverified instance. */ }
    console.log(JSON.stringify({ running: pid !== null, pid, initialized: fs.existsSync(INSTANCE_FILE), port: DB_PORT, datadir: DATA_DIR }));
  } else if (['init', 'start', 'serve', 'stop'].includes(cmd)) {
    if (managed && !process.connected) throw new Error('Thiếu launcher DB Studio.');
    fs.mkdirSync(LOCAL_DIR, { recursive: true, mode: 0o700 });
    const lockPhase = beginDiagPhase('acquire_lifecycle_lock');
    try {
      lock = new InstanceLock({ lockPath: path.join(LOCAL_DIR, 'mysql-lifecycle.lock.json'), dbPort: DB_PORT, httpPort: 3100 });
      lock.acquire();
      finishDiagPhase(lockPhase, true);
    } catch (err) {
      finishDiagPhase(lockPhase, false, err);
      throw err;
    }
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
    recordOriginalFailure(diagState.currentPhase, err);
    flushStartupDiagnostics('failed');
    const detail = err.sql ? (err.code || 'Lỗi MySQL') : err.message;
    console.error(`${detail}\nLog MySQL: ${ERR_LOG}`);
    process.exitCode = 1;
  }
} finally {
  lock?.release();
  if (process.connected) process.disconnect();
}
