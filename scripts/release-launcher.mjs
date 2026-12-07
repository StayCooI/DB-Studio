import { fork, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertSafeMysqlDir, canonicalLocalDir } from '../server/src/mysql/instanceIdentity.ts';
import { assertWindowsPortsFree, checkWindowsDirectory, checkWindowsTree, mysqlWindowsPath } from '../server/src/platform/windows.ts';
import { resolveWindowsMysql } from './windows-prerequisites.mjs';
import { validateDbPort } from '../server/src/config.ts';
import { InstanceLock } from '../server/src/sandbox/instanceLock.ts';
import { ProfileLock } from './profile-lock.mjs';
import { assertPortFree } from './release-ports.mjs';
import {
  checkMysqlDataDirCompatibility,
  classifyRuntimeError,
  inspectMysqlRuntime,
} from './runtime-manager.mjs';
import {
  ensurePrivateDir,
  readExistingMysqlPortHint,
  resolveMysqlBasedirAndBin,
  resolveMysqlDir,
  resolvePersonalDocsDir,
  resolveProgressDir,
  resolveRuntimeDir,
  resolveUserDataHome,
} from './user-data-paths.mjs';
import { readUserProgress } from './user-progress-store.mjs';
import net from 'node:net';

function isPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '127.0.0.1');
  });
}

async function findFreePort(start, end) {
  for (let p = start; p <= end; p += 1) {
    if (await isPortFree(p)) return p;
  }
  throw new Error(`Không tìm thấy cổng MySQL trống trong dải ${start}-${end}.`);
}

async function fetchJsonWithTimeout(targetUrl, timeoutMs = 800) {
  try {
    const res = await fetch(targetUrl, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function detectRunningDbStudio(targetRunnerPort, targetWebPort) {
  const [webInfo, runnerInfo] = await Promise.all([
    fetchJsonWithTimeout(`http://127.0.0.1:${targetWebPort}/__dbstudio_runtime.json`),
    fetchJsonWithTimeout(`http://127.0.0.1:${targetRunnerPort}/api/v1/health`),
  ]);
  const isDbStudio = webInfo?.app === 'db-studio' || runnerInfo?.service === 'db-studio-sql-runner';
  if (!isDbStudio) return null;
  return {
    version: webInfo?.version ?? 'unknown',
    webPort: targetWebPort,
    runnerPort: targetRunnerPort,
    url: `http://127.0.0.1:${targetWebPort}/#/`,
  };
}

export function getPlatformLauncherFile(platform = process.platform) {
  if (platform === 'win32') return 'START-DB-STUDIO.cmd';
  if (platform === 'darwin') return './START-DB-STUDIO.command';
  return './START-DB-STUDIO.sh';
}

export function formatPreviewLaunchCommand(platform = process.platform, { preview = false } = {}) {
  const launcher = getPlatformLauncherFile(platform);
  if (platform === 'win32') {
    const previewPrefix = preview ? 'set DBSTUDIO_PREVIEW=1 && ' : '';
    return `${previewPrefix}set DBSTUDIO_WEB_PORT=4280 && set DBSTUDIO_RUNNER_PORT=3180 && ${launcher}`;
  }
  const previewPrefix = preview ? 'DBSTUDIO_PREVIEW=1 ' : '';
  return `${previewPrefix}DBSTUDIO_WEB_PORT=4280 DBSTUDIO_RUNNER_PORT=3180 ${launcher}`;
}

export function formatPortConflictMessage(baseMessage, runningInfo, platform = process.platform) {
  const previewCmd = formatPreviewLaunchCommand(platform, { preview: true });
  if (runningInfo) {
    return (
      `Phát hiện một phiên bản DB Studio khác (v${runningInfo.version}) đang chạy tại ${runningInfo.url}. ` +
      `Hãy đóng phiên bản đang chạy (Ctrl+C) trước khi nâng cấp/mở bản mới, hoặc chạy bản xem thử tách biệt hồ sơ bằng lệnh: ${previewCmd}`
    );
  }
  return `${baseMessage} Có thể chạy song song trên cổng khác với dữ liệu xem thử tách biệt: ${previewCmd}`;
}

export function formatProfileConflictMessage(holder, platform = process.platform) {
  const previewCmd = formatPreviewLaunchCommand(platform, { preview: true });
  if (holder?.initializing) {
    return (
      `Một launcher DB Studio khác đang khởi tạo khóa hồ sơ dữ liệu dùng chung. ` +
      `Hãy đợi vài giây hoặc chạy bản xem thử cô lập bằng lệnh: ${previewCmd}`
    );
  }
  if (holder?.nonRegularFile) {
    return (
      `Tệp khóa hồ sơ dữ liệu không phải tệp thông thường (từ chối tự động xóa để bảo toàn dữ liệu). ` +
      `Hãy kiểm tra lại thư mục hồ sơ hoặc chạy bản xem thử cô lập bằng lệnh: ${previewCmd}`
    );
  }
  const hasVerifiedHolder = Boolean(
    holder &&
      ((typeof holder.pid === 'number' && Number.isInteger(holder.pid) && holder.pid > 0) ||
        (typeof holder.version === 'string' && holder.version.trim().length > 0)),
  );
  if (!hasVerifiedHolder) {
    return (
      `Không thể xác minh trạng thái khóa hồ sơ dữ liệu dùng chung (chưa xác nhận được tiến trình đang giữ khóa). ` +
      `Hãy kiểm tra lại phiên làm việc trước đó hoặc chạy bản xem thử cô lập bằng lệnh: ${previewCmd}`
    );
  }
  const ver = holder.version ? `v${holder.version}` : 'chưa rõ phiên bản';
  const loc = holder.url ? ` tại ${holder.url}` : '';
  const pidNote = holder.pid ? ` (PID ${holder.pid})` : '';
  const dbNote = holder.dbPort ? ` · cổng MySQL ${holder.dbPort}` : '';
  return (
    `Một launcher DB Studio khác (${ver}${pidNote}${dbNote}${loc}) đang giữ khóa hồ sơ dữ liệu người dùng dùng chung. ` +
    `Không cho phép hai tiến trình ghi đồng thời vào cùng hồ sơ. Hãy tắt phiên bản cũ bằng Ctrl+C rồi mở lại, hoặc chạy bản xem thử cô lập bằng lệnh: ${previewCmd}`
  );
}

export function resolveServiceReadyTimeoutMs(entry, isWindows = process.platform === 'win32') {
  if (!isWindows) return 45_000;
  if (entry === 'scripts/mysql-sandbox.mjs') return 240_000;
  if (entry === 'server/src/index.ts') return 180_000;
  return 45_000;
}

export async function runReleaseLauncher() {
const windows = process.platform === 'win32';
const runnerPort = Number(process.env.DBSTUDIO_RUNNER_PORT || 3173);
const webPort = Number(process.env.DBSTUDIO_WEB_PORT || 4273);
const instanceToken = crypto.randomBytes(16).toString('hex');
const url = `http://127.0.0.1:${webPort}/#/`;
const services = [];
const shutdown = new AbortController();
let lock;
let profileLock;

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => shutdown.abort());
}

function startService(entry, args, env, label, log, { recoverable = false } = {}) {
  shutdown.signal.throwIfAborted();
  const fd = fs.openSync(log, 'a', 0o600);
  let child;
  try {
    child = fork(entry, args, { env, detached: true, windowsHide: windows, stdio: ['ignore', fd, fd, 'ipc'] });
  } finally {
    fs.closeSync(fd);
  }
  const service = { entry, args, env, child, label, log, recoverable, stopped: false };
  const done = new Promise((resolve) => {
    const markDone = (code, signal) => {
      service.stopped = true;
      resolve({ code, signal });
    };
    child.once('exit', markDone);
    child.once('error', markDone);
  });
  service.done = done;
  services.push(service);
  return new Promise((resolve, reject) => {
    const readyTimeoutMs = resolveServiceReadyTimeoutMs(entry, windows);
    const timeout = setTimeout(() => fail(`${label} chưa sẵn sàng`), readyTimeoutMs);
    function clear() {
      clearTimeout(timeout);
      child.off('message', onMessage);
      shutdown.signal.removeEventListener('abort', onAbort);
    }
    function fail(reason) {
      clear();
      reject(new Error(`${reason}. Xem ${log}.`));
    }
    function onAbort() {
      clear();
      reject(shutdown.signal.reason);
    }
    function onMessage(message) {
      if (message !== 'ready') return;
      clear();
      resolve(service);
    }
    child.on('message', onMessage);
    shutdown.signal.addEventListener('abort', onAbort, { once: true });
    void done.then(() => fail(`${label} đã thoát khi khởi động`));
  });
}

async function verifyRuntimeEndpoints() {
  const [webRes, runnerRes] = await Promise.all([
    fetch(`http://127.0.0.1:${webPort}/__dbstudio_runtime.json`, { cache: 'no-store' }),
    fetch(`http://127.0.0.1:${runnerPort}/api/v1/health`, { cache: 'no-store' }),
  ]);
  const webJson = await webRes.json();
  const runnerJson = await runnerRes.json();
  if (
    webJson?.app !== 'db-studio' ||
    webJson?.instanceToken !== instanceToken ||
    runnerJson?.service !== 'db-studio-sql-runner' ||
    runnerJson?.instanceToken !== instanceToken ||
    runnerJson?.mysqlAvailable !== true
  ) {
    throw new Error('Xác minh danh tính tiến trình DB Studio thất bại (cổng có thể bị tiến trình khác chiếm).');
  }
}

async function stopService({ child, done, label, log }) {
  // Disconnect only the IPC channel owned by this launcher. Each child shuts down its own resources.
  if (child.connected) child.disconnect();
  const timeout = AbortSignal.timeout(30_000);
  const stopped = await Promise.race([
    done.then(() => true),
    new Promise((resolve) => timeout.addEventListener('abort', () => resolve(false), { once: true })),
  ]);
  if (stopped) return;
  console.error(`[DB Studio] ${label} chưa xác nhận đã dừng. Xem ${log}.`);
  process.exitCode = 1;
  // Do not kill a MySQL worker that may still be draining its own mysqld child.
  child.unref();
}

try {
  if (windows && (process.arch !== 'x64' || process.versions.node.split('.')[0] !== '24' ||
      process.env.DBSTUDIO_WINDOWS_JOB !== '1')) {
    throw new Error('Mở START-DB-STUDIO.cmd với Node.js 24 x64 trên Windows x64.');
  }
  if (windows && !process.env.DBSTUDIO_DATA_HOME && !process.env.LOCALAPPDATA) {
    throw new Error('Thiếu LOCALAPPDATA. Hãy chạy từ phiên Windows của người dùng.');
  }
  try {
    await assertPortFree(runnerPort, 'SQL Runner');
    await assertPortFree(webPort, 'frontend');
  } catch (err) {
    const runningInfo = await detectRunningDbStudio(runnerPort, webPort);
    throw new Error(formatPortConflictMessage(err.message, runningInfo, process.platform));
  }

  const isPreviewMode = process.env.DBSTUDIO_PREVIEW === '1';
  const userDataHome = ensurePrivateDir(resolveUserDataHome({ env: process.env }));
  const progressDir = ensurePrivateDir(resolveProgressDir(userDataHome));
  const personalDocsDir = ensurePrivateDir(resolvePersonalDocsDir(userDataHome));

  let buildMetaForLock = null;
  try {
    const rawMeta = fs.readFileSync(path.join(process.cwd(), 'build-meta.json'), 'utf8');
    buildMetaForLock = JSON.parse(rawMeta);
  } catch {
    buildMetaForLock = null;
  }

  profileLock = new ProfileLock({
    userDataHome,
    ownerMeta: {
      version: buildMetaForLock?.version ?? '1.0.0',
      buildSha: buildMetaForLock?.buildSha ?? process.env.DBSTUDIO_BUILD_SHA ?? 'dev-local',
      candidateId: buildMetaForLock?.candidateId ?? process.env.DBSTUDIO_CANDIDATE_ID ?? 'local-dev',
      webPort,
      runnerPort,
      url,
      previewMode: isPreviewMode,
    },
  });
  try {
    profileLock.acquire();
  } catch (err) {
    if (err?.code === 'PROFILE_LOCK_CONFLICT' && err?.holder) {
      throw Object.assign(new Error(formatProfileConflictMessage(err.holder, process.platform)), {
        code: err.code,
        holder: err.holder,
      });
    }
    throw err;
  }

  try {
    const existingDisk = readUserProgress(progressDir);
    if (existingDisk.exists) {
      const prevAppVer = existingDisk.payload?.appVersion ?? '1.0.0';
      const prevContentVer = existingDisk.payload?.contentVersion ?? 'legacy';
      console.log(
        `[DB Studio] Đã nhận diện hồ sơ người dùng (${isPreviewMode ? 'Chế độ xem thử cô lập' : 'Chính thức'}): v${prevAppVer} (${prevContentVer}, revision ${existingDisk.revision}).`,
      );
      if (existingDisk.recoveredFromBackup) {
        console.log(`[DB Studio] Đã tự động khôi phục từ bản sao lưu ${existingDisk.recoveredFromBackup}.`);
      }
    } else {
      console.log(
        `[DB Studio] Khởi tạo hồ sơ người dùng ${isPreviewMode ? 'xem thử cô lập' : 'mới'} tại: ${userDataHome}`,
      );
    }
  } catch (err) {
    if (err?.code === 'ERR_INCOMPATIBLE_SCHEMA') {
      throw err;
    }
  }
  const mysql = windows ? resolveWindowsMysql(process.env) : undefined;
  const resolvedBase = windows
    ? undefined
    : resolveMysqlBasedirAndBin({ env: process.env, platform: process.platform, userDataHome }).basedir;
  if (!resolvedBase && !mysql?.base) {
    throw new Error('Chưa tìm thấy MySQL Server 8.4. Hãy chạy lại START-DB-STUDIO để thiết lập tự động.');
  }
  const baseDir = mysql?.base ?? fs.realpathSync(resolvedBase);
  const inspectedMysql = inspectMysqlRuntime({
    env: { ...process.env, MYSQL_BASEDIR: baseDir },
    userDataHome,
  });
  const detectedMysqlVersion = inspectedMysql.version ?? null;
  const detectedMysqlSource = process.env.DBSTUDIO_MYSQL_SOURCE || mysql?.source || inspectedMysql.source || 'system';

  let dbPort;
  if (process.env.DB_PORT) {
    dbPort = validateDbPort(process.env.DB_PORT);
  } else {
    const hintPort = readExistingMysqlPortHint(userDataHome);
    dbPort = hintPort !== null && (await isPortFree(hintPort))
      ? hintPort
      : await findFreePort(33074, 33089);
  }

  const requestedMysqlDir = resolveMysqlDir(userDataHome, dbPort);
  if (windows) {
    // Check the supplied path as well as the canonical path so a junction cannot alias the sandbox.
    checkWindowsDirectory(path.resolve(requestedMysqlDir), true);
  } else {
    ensurePrivateDir(requestedMysqlDir);
  }
  const localDir = canonicalLocalDir(path.resolve(requestedMysqlDir));
  assertSafeMysqlDir(localDir, path.join(baseDir, 'data'));
  const dataCompat = checkMysqlDataDirCompatibility(localDir, detectedMysqlVersion);
  if (!dataCompat.compatible) {
    throw new Error(dataCompat.message);
  }
  const logsDir = ensurePrivateDir(path.join(localDir, 'logs'));
  const env = {
    ...process.env,
    DBSTUDIO_RELEASE: '1',
    DBSTUDIO_USER_DATA_HOME: userDataHome,
    DBSTUDIO_PROGRESS_DIR: progressDir,
    DBSTUDIO_PERSONAL_DOCS_DIR: personalDocsDir,
    DBSTUDIO_RUNTIME_DIR: resolveRuntimeDir(userDataHome),
    DBSTUDIO_NODE_SOURCE: process.env.DBSTUDIO_NODE_SOURCE || 'system',
    DBSTUDIO_MYSQL_SOURCE: detectedMysqlSource,
    ...(detectedMysqlVersion ? { DBSTUDIO_MYSQL_VERSION: detectedMysqlVersion } : {}),
    ...(isPreviewMode ? { DBSTUDIO_PREVIEW: '1' } : {}),
    MYSQL_BASEDIR: baseDir,
    ...(windows ? {
      DBSTUDIO_MYSQL_BASE_PATH: mysql.argumentPath,
      DBSTUDIO_MYSQL_LOCAL_PATH: mysqlWindowsPath(localDir),
    } : {}),
    DB_LOCAL_DIR: localDir,
    DB_PORT: String(dbPort),
    DB_HOST: '127.0.0.1',
    SQL_RUNNER_HOST: '127.0.0.1',
    SQL_RUNNER_PORT: String(runnerPort),
    SQL_RUNNER_ALLOWED_ORIGINS: `http://127.0.0.1:${webPort},http://localhost:${webPort}`,
    WEB_PORT: String(webPort),
    DBSTUDIO_INSTANCE_TOKEN: instanceToken,
    DBSTUDIO_RUNNER_URL: `http://127.0.0.1:${runnerPort}`,
  };

  lock = new InstanceLock({ lockPath: path.join(localDir, 'launcher.lock.json'), dbPort, httpPort: runnerPort });
  try {
    lock.acquire();
  } catch (err) {
    if (err.code === 'BACKEND_ALREADY_RUNNING') throw new Error('Một launcher DB Studio khác đang dùng thư mục dữ liệu này.');
    throw err;
  }
  if (windows) {
    assertWindowsPortsFree([runnerPort, webPort, dbPort]);
    checkWindowsTree(localDir);
  }
  try {
    await assertPortFree(runnerPort, 'SQL Runner');
    await assertPortFree(webPort, 'frontend');
    await assertPortFree(dbPort, 'MySQL');
  } catch (err) {
    const runningInfo = await detectRunningDbStudio(runnerPort, webPort);
    throw new Error(formatPortConflictMessage(err.message, runningInfo, process.platform));
  }
  fs.mkdirSync(logsDir, { recursive: true, mode: 0o700 });

  console.log(`[DB Studio] Đang khởi động MySQL riêng trên cổng ${dbPort}.`);
  try {
    await startService('scripts/mysql-sandbox.mjs', ['serve'], env, 'MySQL sandbox', path.join(logsDir, 'mysql-startup.log'), { recoverable: false });
  } catch (err) {
    throw new Error(`${err.message} Log MySQL: ${path.join(localDir, 'mysqld.err.log')}`);
  }
  await startService('server/src/index.ts', [], env, 'SQL Runner', path.join(logsDir, 'sql-runner.log'), { recoverable: true });
  await startService('scripts/release-static-server.mjs', [], env, 'Frontend', path.join(logsDir, 'frontend.log'), { recoverable: true });
  shutdown.signal.throwIfAborted();
  for (const service of services) {
    if (!service.child.connected || service.child.exitCode !== null || service.child.signalCode !== null ||
        (!windows && !service.child.kill(0))) {
      throw new Error(`${service.label} đã dừng. Xem ${service.log}.`);
    }
  }
  await verifyRuntimeEndpoints();
  console.log(`DB Studio v1.0.0 đã sẵn sàng tại ${url}. Nhấn Ctrl+C để dừng.`);
  if (!windows && process.env.DBSTUDIO_NO_BROWSER !== '1') {
    const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
    spawn(opener, [url], { stdio: 'ignore' }).on('error', () => {}).unref();
  }

  const restartTimestamps = new Map();
  const MAX_RECOVERY_ATTEMPTS = 2;
  const RECOVERY_WINDOW_MS = 60_000;

  while (!shutdown.signal.aborted) {
    const activeServices = services.filter((service) => !service.stopped);
    if (activeServices.length === 0) break;
    const exited = await Promise.race([
      new Promise((resolve) => shutdown.signal.addEventListener('abort', () => resolve(null), { once: true })),
      ...activeServices.map((service) => service.done.then(() => service)),
    ]);
    if (!exited || shutdown.signal.aborted) break;

    const mysqlService = services.find((service) => service.entry === 'scripts/mysql-sandbox.mjs');
    if (!exited.recoverable || !mysqlService || mysqlService.stopped) {
      throw new Error(`${exited.label} đã dừng. Xem ${exited.log}.`);
    }

    const nowMs = Date.now();
    const recentRestarts = (restartTimestamps.get(exited.label) ?? []).filter(
      (ts) => nowMs - ts < RECOVERY_WINDOW_MS,
    );
    if (recentRestarts.length >= MAX_RECOVERY_ATTEMPTS) {
      throw new Error(`${exited.label} đã dừng nhiều lần liên tiếp. Xem ${exited.log}.`);
    }
    recentRestarts.push(nowMs);
    restartTimestamps.set(exited.label, recentRestarts);

    console.error(`[DB Studio] ${exited.label} bị ngắt đột ngột; đang thử khôi phục an toàn (lần ${recentRestarts.length}/${MAX_RECOVERY_ATTEMPTS}).`);
    await new Promise((resolve) => setTimeout(resolve, 600));
    shutdown.signal.throwIfAborted();

    const targetPort = exited.entry === 'server/src/index.ts' ? runnerPort : webPort;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (await isPortFree(targetPort)) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
      shutdown.signal.throwIfAborted();
    }
    await assertPortFree(targetPort, exited.label);

    const idx = services.indexOf(exited);
    if (idx >= 0) services.splice(idx, 1);
    await startService(exited.entry, exited.args, exited.env, exited.label, exited.log, { recoverable: true });
    await verifyRuntimeEndpoints();
    console.log(`[DB Studio] Đã khôi phục ${exited.label} an toàn.`);
  }
} catch (err) {
  if (!shutdown.signal.aborted) {
    const diagnosed = classifyRuntimeError(err);
    console.error(`[DB Studio][${diagnosed.category}] ${diagnosed.title}: ${diagnosed.message}`);
    process.exitCode = 1;
  }
} finally {
  if (services.length) {
    console.log('[DB Studio] Đang dừng các dịch vụ của phiên này.');
    for (const service of services.reverse()) await stopService(service);
    if (!process.exitCode) console.log('[DB Studio] Đã dừng.');
  }
  lock?.release();
  profileLock?.release();
}
}

function isMainEntry() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1]));
  } catch {
    return path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);
  }
}

if (isMainEntry()) {
  await runReleaseLauncher();
}
