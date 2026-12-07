import { fork, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { ProfileLock } from './profile-lock.mjs';
import { SetupLock } from './setup-lock.mjs';
import { validateDbPort } from '../server/src/config.ts';
import { assertSafeMysqlDir, canonicalLocalDir } from '../server/src/mysql/instanceIdentity.ts';
import { checkWindowsDirectory, checkWindowsTree, mysqlWindowsPath } from '../server/src/platform/windows.ts';
import {
  checkMysqlDataDirCompatibility,
  detectEnvironment,
  installManagedComponent,
  loadRuntimeManifest,
  RUNTIME_STATES,
  writeSetupReceipt,
} from './runtime-manager.mjs';
import { startSetupWizardServer } from './setup-wizard-server.mjs';
import {
  ensurePrivateDir,
  MYSQL_RELEASE_MAX_PORT,
  MYSQL_RELEASE_MIN_PORT,
  readExistingMysqlPortHint,
  resolveMysqlDir,
  resolvePersonalDocsDir,
  resolveProgressDir,
  resolveUserDataHome,
} from './user-data-paths.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, '..');

function parseCliArgs(argv) {
  const args = new Set(argv);
  return {
    checkOnly: args.has('--check-only'),
    cliMode: args.has('--cli'),
    uiMode: args.has('--ui'),
    autoYes: args.has('--yes') || process.env.DBSTUDIO_SETUP_ACCEPT === '1',
    autoDecline: process.env.DBSTUDIO_SETUP_ACCEPT === '0',
    alreadyConfirmed: args.has('--already-confirmed'),
    skipLaunch: args.has('--skip-launch'),
    forceSetup: args.has('--force') || process.env.DBSTUDIO_FORCE_SETUP === '1',
  };
}

function getUnusedPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

function buildDownloadPlan(envReport, manifest) {
  const targetSpec = envReport.target ? manifest.targets?.[envReport.target] : null;
  const downloads = [];
  if (envReport.node.state !== RUNTIME_STATES.READY && targetSpec?.node) {
    downloads.push({ component: 'node', label: 'Node.js 24 LTS', ...targetSpec.node });
  }
  if (envReport.mysql.state !== RUNTIME_STATES.READY && targetSpec?.mysql) {
    downloads.push({ component: 'mysql', label: 'MySQL Community Server 8.4 LTS', ...targetSpec.mysql });
  }
  return {
    downloads,
    totalDownloadBytes: downloads.reduce((sum, item) => sum + (item.sizeBytes || 0), 0),
    requiresNetwork: downloads.length > 0,
  };
}

function createInitialSteps(envReport) {
  return [
    { step: 1, title: 'Chào mừng và kiểm tra hệ thống', status: 'done', statusText: 'Hoàn tất', detail: `${envReport.os} (${envReport.arch})` },
    { step: 2, title: 'Xác định các thành phần còn thiếu', status: 'done', statusText: 'Hoàn tất', detail: `Node: ${envReport.node.state} · MySQL: ${envReport.mysql.state}` },
    { step: 3, title: 'Hiển thị nguồn tải, dung lượng & quyền', status: 'done', statusText: 'Hoàn tất', detail: 'Chạy bằng tài khoản người dùng thường (không cần sudo/Admin)' },
    { step: 4, title: 'Xác nhận trước khi tải hoặc cài đặt', status: 'pending', statusText: 'Chờ xác nhận', detail: '' },
    { step: 5, title: 'Thiết lập runtime', status: envReport.mysql.state === RUNTIME_STATES.READY && envReport.node.state === RUNTIME_STATES.READY ? 'done' : 'pending', statusText: envReport.mysql.state === RUNTIME_STATES.READY && envReport.node.state === RUNTIME_STATES.READY ? 'Đã sẵn sàng' : 'Chờ thực hiện', detail: '' },
    { step: 6, title: 'Khởi tạo môi trường MySQL riêng của DB Studio', status: 'pending', statusText: 'Chờ thực hiện', detail: '' },
    { step: 7, title: 'Kiểm tra SQL Runner', status: 'pending', statusText: 'Chờ thực hiện', detail: '' },
    { step: 8, title: 'Thực hiện truy vấn và kiểm tra chấm bài mẫu', status: 'pending', statusText: 'Chờ thực hiện', detail: '' },
    { step: 9, title: 'Hoàn tất và mở ứng dụng', status: 'pending', statusText: 'Chờ thực hiện', detail: '' },
  ];
}

function askUserConsentCli(envReport, plan) {
  console.log('\n=== DB Studio v1.0.0 — Thiết lập lần đầu ===');
  console.log(`[Bước 1] Hệ điều hành: ${envReport.os} (${envReport.arch}) · Hồ sơ: ${envReport.userDataHome}`);
  console.log(`[Bước 2] Node.js: ${envReport.node.reason}`);
  console.log(`         MySQL  : ${envReport.mysql.reason}`);
  if (envReport.systemMysql3306Active) {
    console.log('         Lưu ý  : Phát hiện MySQL hệ thống đang chạy trên cổng 3306 — DB Studio sẽ giữ nguyên và chạy cô lập ở cổng 33074–33089.');
  }
  console.log('[Bước 3] Thành phần cần tải & quyền thực thi:');
  if (plan.downloads.length === 0) {
    console.log('         Không cần tải thêm gói từ internet. Cần khởi tạo/xác minh sandbox MySQL riêng của DB Studio.');
  } else {
    for (const d of plan.downloads) {
      const mb = (d.sizeBytes / (1024 * 1024)).toFixed(1);
      console.log(`         - ${d.label} v${d.version} (~${mb} MB, ${d.license})`);
      console.log(`           Nguồn  : ${d.url}`);
      console.log(`           SHA-256: ${d.sha256}`);
    }
  }
  console.log(`         Thư mục cài đặt: ${envReport.runtimeDir} (user-owned, KHÔNG cần Admin/sudo, KHÔNG sửa hệ thống)`);

  return new Promise((resolve) => {
    let settled = false;
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.once('close', () => {
      if (!settled) {
        settled = true;
        resolve(false);
      }
    });
    rl.question('\n[Bước 4] Bạn đồng ý tiếp tục thiết lập? [Y/n]: ', (ans) => {
      if (settled) return;
      settled = true;
      rl.close();
      const norm = ans.trim().toLowerCase();
      resolve(norm === '' || norm === 'y' || norm === 'yes' || norm === 'c' || norm === 'co');
    });
  });
}

function forkStepService(entry, args, env, label, logPath) {
  const windows = process.platform === 'win32';
  fs.mkdirSync(path.dirname(logPath), { recursive: true, mode: 0o700 });
  const fd = fs.openSync(logPath, 'a', 0o600);
  let child;
  try {
    child = fork(entry, args, {
      cwd: APP_ROOT,
      env,
      detached: false,
      windowsHide: windows,
      stdio: ['ignore', fd, fd, 'ipc'],
    });
  } finally {
    fs.closeSync(fd);
  }
  const done = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
    child.once('error', () => resolve({ code: 1, signal: null }));
  });
  const readyPromise = new Promise((resolve, reject) => {
    const readyTimeoutMs = windows && label === 'MySQL sandbox' ? 75_000 : 45_000;
    const timer = setTimeout(
      () => reject(new Error(`${label} chưa sẵn sàng sau ${Math.round(readyTimeoutMs / 1000)} giây. Xem ${logPath}.`)),
      readyTimeoutMs,
    );
    child.on('message', (msg) => {
      if (msg === 'ready') {
        clearTimeout(timer);
        resolve({ child, done });
      }
    });
    void done.then(({ code, signal }) => {
      clearTimeout(timer);
      reject(new Error(`${label} đã thoát khi khởi động (${signal ?? code}). Xem ${logPath}.`));
    });
  });
  return { child, done, readyPromise };
}

async function stopServiceClean({ child, done }) {
  if (!child) return;
  if (child.connected) child.disconnect();
  await Promise.race([
    done,
    new Promise((resolve) => setTimeout(resolve, 15_000)),
  ]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGTERM');
    await Promise.race([done, new Promise((resolve) => setTimeout(resolve, 5_000))]);
  }
}

async function verifySqlAndGradingViaRunner(runnerPort, instanceToken) {
  const baseUrl = `http://127.0.0.1:${runnerPort}`;
  const healthRes = await fetch(`${baseUrl}/api/v1/health`, { cache: 'no-store' });
  if (!healthRes.ok) {
    throw new Error(`SQL Runner /api/v1/health trả về HTTP ${healthRes.status}.`);
  }
  const health = await healthRes.json();
  if (health.instanceToken !== instanceToken || health.mysqlAvailable !== true || health.sandboxReady !== true) {
    throw new Error(
      `SQL Runner chưa xác minh đầy đủ (mysqlAvailable=${health.mysqlAvailable}, sandboxReady=${health.sandboxReady}).`,
    );
  }

  const sessRes = await fetch(`${baseUrl}/api/v1/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-DBStudio-Client': 'db-studio-setup' },
    body: '{}',
  });
  const sessJson = await sessRes.json();
  if (!sessRes.ok || !sessJson?.sessionToken) {
    throw new Error(
      `Không khởi tạo được phiên làm việc với SQL Runner (HTTP ${sessRes.status}: ${sessJson?.error?.code ?? 'unknown'}).`,
    );
  }
  const authHeaders = {
    'Content-Type': 'application/json',
    'X-DBStudio-Session': sessJson.sessionToken,
  };

  const capsRes = await fetch(`${baseUrl}/api/v1/capabilities`, { headers: authHeaders });
  const capsJson = await capsRes.json();
  const datasetId = capsJson?.datasets?.[0]?.id;
  if (!capsRes.ok || !datasetId) {
    throw new Error('Không lấy được danh sách dataset sandbox từ SQL Runner.');
  }

  const createRes = await fetch(`${baseUrl}/api/v1/sandboxes`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ datasetId }),
  });
  const createJson = await createRes.json();
  if (!createRes.ok || !createJson?.sandboxId || !createJson?.sandboxToken) {
    throw new Error('Không tạo được MySQL sandbox thử nghiệm.');
  }
  const sbxHeaders = { ...authHeaders, 'X-Sandbox-Token': createJson.sandboxToken };
  try {
    const execRes = await fetch(`${baseUrl}/api/v1/sandboxes/${encodeURIComponent(createJson.sandboxId)}/execute`, {
      method: 'POST',
      headers: sbxHeaders,
      body: JSON.stringify({ sql: 'SELECT 1 AS ok;', mode: 'single' }),
    });
    const execJson = await execRes.json();
    if (!execRes.ok || String(execJson?.result?.rows?.[0]?.[0]) !== '1') {
      throw new Error('Truy vấn kiểm chứng SELECT 1 AS ok không trả về kết quả hợp lệ.');
    }
  } finally {
    await fetch(`${baseUrl}/api/v1/sandboxes/${encodeURIComponent(createJson.sandboxId)}`, {
      method: 'DELETE',
      headers: sbxHeaders,
    }).catch(() => {});
  }

  const egeQuestions = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'data', 'sql', 'exam-grade-easy.json'), 'utf8'));
  const sampleQ = egeQuestions.find((q) => q.id === 'lab-ege-a1') ?? egeQuestions[0];
  const gradeRes = await fetch(`${baseUrl}/api/v1/sql/grade`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ questionId: sampleQ.id, sql: sampleQ.referenceSolution }),
  });
  const gradeJson = await gradeRes.json();
  if (!gradeRes.ok || gradeJson?.passed !== true || !(gradeJson?.earnedPoints > 0)) {
    throw new Error(`Kiểm tra chấm bài mẫu ${sampleQ.id} thất bại.`);
  }

  return {
    mysqlVersion: health.mysqlVersion,
    datasetId,
    gradedQuestionId: sampleQ.id,
    earnedPoints: gradeJson.earnedPoints,
  };
}

export async function runSetupPipeline({
  userDataHome,
  manifest,
  abortController,
  onStepUpdate,
}) {
  let envReport = await detectEnvironment({ userDataHome, manifest });
  if (!envReport.profileWritable) {
    throw Object.assign(new Error(envReport.profileError || `Không thể ghi vào ${userDataHome}`), {
      code: 'EACCES',
    });
  }
  if (!envReport.supportedPlatform) {
    throw new Error(`Nền tảng ${process.platform} ${process.arch} chưa được hỗ trợ thiết lập tự động.`);
  }
  if (envReport.profileLockActive) {
    throw Object.assign(
      new Error(`Một phiên bản DB Studio khác đang khóa hồ sơ dữ liệu tại "${userDataHome}". Hãy đóng bản đang chạy rồi thử lại.`),
      { code: 'PROFILE_LOCK_CONFLICT' },
    );
  }

  onStepUpdate(4, 'done', 'Đã xác nhận', 'Người dùng đã xác nhận thiết lập an toàn');

  // Step 5: Acquire atomic SetupLock protecting shared runtime installation and install missing components
  onStepUpdate(5, 'running', 'Đang thiết lập', 'Giữ khóa thiết lập nguyên tử & chuẩn bị runtime...');
  const setupLock = new SetupLock({ userDataHome, component: 'setup-pipeline' });
  setupLock.acquire();
  try {
    if (envReport.node.state !== RUNTIME_STATES.READY) {
      await installManagedComponent({
        component: 'node',
        target: envReport.target,
        userDataHome,
        manifest,
        setupLock,
        signal: abortController.signal,
        onProgress: ({ downloadedBytes, totalBytes }) => {
          const pct = totalBytes ? `${Math.round((downloadedBytes / totalBytes) * 100)}%` : `${Math.round(downloadedBytes / 1048576)} MB`;
          onStepUpdate(5, 'running', `Tải Node (${pct})`, 'Đang tải & xác minh SHA-256...');
        },
      });
    }
    if (envReport.mysql.state !== RUNTIME_STATES.READY) {
      await installManagedComponent({
        component: 'mysql',
        target: envReport.target,
        userDataHome,
        manifest,
        setupLock,
        signal: abortController.signal,
        onProgress: ({ downloadedBytes, totalBytes }) => {
          const pct = totalBytes ? `${Math.round((downloadedBytes / totalBytes) * 100)}%` : `${Math.round(downloadedBytes / 1048576)} MB`;
          onStepUpdate(5, 'running', `Tải MySQL (${pct})`, 'Đang tải & xác minh SHA-256 / MD5 Oracle...');
        },
      });
    }
  } finally {
    setupLock.release();
  }

  envReport = await detectEnvironment({ userDataHome, manifest });
  if (envReport.node.state !== RUNTIME_STATES.READY || envReport.mysql.state !== RUNTIME_STATES.READY) {
    throw new Error(
      `Runtime chưa sẵn sàng sau bước cài đặt (Node: ${envReport.node.reason}; MySQL: ${envReport.mysql.reason}).`,
    );
  }
  onStepUpdate(5, 'done', 'Hoàn tất', `Node v${envReport.node.version} · MySQL ${envReport.mysql.version}`);

  // Step 6: Acquire ProfileLock and initialize/verify isolated MySQL sandbox
  onStepUpdate(6, 'running', 'Đang khởi tạo', 'Giữ ProfileLock & khởi tạo MySQL riêng...');
  const windows = process.platform === 'win32';
  ensurePrivateDir(userDataHome);
  const progressDir = ensurePrivateDir(resolveProgressDir(userDataHome));
  ensurePrivateDir(resolvePersonalDocsDir(userDataHome));

  const profileLock = new ProfileLock({
    userDataHome,
    ownerMeta: { version: '1.0.0', mode: 'first-time-setup' },
  });
  profileLock.acquire();

  let mysqlSvc = null;
  let runnerSvc = null;
  let verifiedResult = null;
  try {
    let dbPort;
    if (process.env.DB_PORT) {
      dbPort = validateDbPort(process.env.DB_PORT);
    } else {
      const hint = readExistingMysqlPortHint(userDataHome);
      if (hint !== null) {
        dbPort = hint;
      } else {
        dbPort = MYSQL_RELEASE_MIN_PORT;
        for (let p = MYSQL_RELEASE_MIN_PORT; p <= MYSQL_RELEASE_MAX_PORT; p += 1) {
          const probe = new net.Socket();
          const inUse = await new Promise((r) => {
            probe.setTimeout(200);
            probe.once('connect', () => { probe.destroy(); r(true); });
            probe.once('timeout', () => { probe.destroy(); r(false); });
            probe.once('error', () => { probe.destroy(); r(false); });
            probe.connect(p, '127.0.0.1');
          });
          if (!inUse) { dbPort = p; break; }
        }
      }
    }

    const requestedMysqlDir = resolveMysqlDir(userDataHome, dbPort);
    if (windows) checkWindowsDirectory(path.resolve(requestedMysqlDir), true);
    else ensurePrivateDir(requestedMysqlDir);
    const localDir = canonicalLocalDir(path.resolve(requestedMysqlDir));
    const basedir = envReport.mysql.basedir;
    assertSafeMysqlDir(localDir, path.join(basedir, 'data'));

    const compat = checkMysqlDataDirCompatibility(localDir, envReport.mysql.version);
    if (!compat.compatible) {
      throw new Error(compat.message);
    }

    const logsDir = ensurePrivateDir(path.join(localDir, 'logs'));
    const runnerPort = await getUnusedPort();
    const instanceToken = crypto.randomBytes(16).toString('hex');
    const svcEnv = {
      ...process.env,
      DBSTUDIO_RELEASE: '1',
      DBSTUDIO_USER_DATA_HOME: userDataHome,
      DBSTUDIO_PROGRESS_DIR: progressDir,
      MYSQL_BASEDIR: basedir,
      ...(windows ? {
        DBSTUDIO_MYSQL_BASE_PATH: mysqlWindowsPath(basedir),
        DBSTUDIO_MYSQL_LOCAL_PATH: mysqlWindowsPath(localDir),
        DBSTUDIO_WINDOWS_JOB: '1',
      } : {}),
      DB_LOCAL_DIR: localDir,
      DB_PORT: String(dbPort),
      DB_HOST: '127.0.0.1',
      SQL_RUNNER_HOST: '127.0.0.1',
      SQL_RUNNER_PORT: String(runnerPort),
      SQL_RUNNER_ALLOWED_ORIGINS: `http://127.0.0.1:${process.env.DBSTUDIO_WEB_PORT || 4273}`,
      DBSTUDIO_INSTANCE_TOKEN: instanceToken,
    };

    const mysqlHandle = forkStepService(
      path.join(APP_ROOT, 'scripts', 'mysql-sandbox.mjs'),
      ['serve'],
      svcEnv,
      'MySQL sandbox',
      path.join(logsDir, 'setup-mysql.log'),
    );
    mysqlSvc = { child: mysqlHandle.child, done: mysqlHandle.done };
    await mysqlHandle.readyPromise;
    onStepUpdate(6, 'done', 'Hoàn tất', `MySQL riêng sẵn sàng tại 127.0.0.1:${dbPort} (${localDir})`);

    // Step 7: Start & verify SQL Runner
    onStepUpdate(7, 'running', 'Đang kiểm tra', `Khởi chạy SQL Runner tại 127.0.0.1:${runnerPort}...`);
    const runnerHandle = forkStepService(
      path.join(APP_ROOT, 'server', 'src', 'index.ts'),
      [],
      svcEnv,
      'SQL Runner',
      path.join(logsDir, 'setup-runner.log'),
    );
    runnerSvc = { child: runnerHandle.child, done: runnerHandle.done };
    await runnerHandle.readyPromise;
    onStepUpdate(7, 'done', 'Hoàn tất', `SQL Runner lắng nghe trên 127.0.0.1:${runnerPort}`);

    // Step 8: Real query & sample SQL grading
    onStepUpdate(8, 'running', 'Đang kiểm thử', 'Chạy SELECT 1 & chấm thử lab-ege-a1...');
    verifiedResult = await verifySqlAndGradingViaRunner(runnerPort, instanceToken);
    onStepUpdate(
      8,
      'done',
      'Hoàn tất',
      `Truy vấn & chấm mẫu ${verifiedResult.gradedQuestionId} đạt ${verifiedResult.earnedPoints}đ (MySQL ${verifiedResult.mysqlVersion})`,
    );
  } finally {
    if (runnerSvc) await stopServiceClean(runnerSvc);
    if (mysqlSvc) await stopServiceClean(mysqlSvc);
    profileLock.release();
  }

  writeSetupReceipt(userDataHome, {
    target: envReport.target,
    nodeVersion: envReport.node.version,
    nodeSource: envReport.node.source,
    nodeBinaryPath: envReport.node.binaryPath,
    mysqlVersion: envReport.mysql.version,
    mysqlSource: envReport.mysql.source,
    mysqlBasedir: envReport.mysql.basedir,
    mysqlBinaryPath: envReport.mysql.binaryPath,
    verifiedAt: new Date().toISOString(),
    sampleVerification: verifiedResult,
  });

  onStepUpdate(9, 'done', 'Hoàn tất', 'Hệ thống sẵn sàng hoạt động hoàn toàn offline.');
  return { envReport, verifiedResult };
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const userDataHome = resolveUserDataHome({ env: process.env });
  const manifest = loadRuntimeManifest();
  const initialEnv = await detectEnvironment({ userDataHome, manifest });

  if (opts.checkOnly) {
    console.log(JSON.stringify(initialEnv, null, 2));
    process.exitCode = initialEnv.setupVerified ? 0 : 2;
    return;
  }

  if (initialEnv.setupVerified && !opts.forceSetup) {
    console.log('[DB Studio Setup] Hệ thống đã được kiểm tra và sẵn sàng (offline).');
    return;
  }

  const plan = buildDownloadPlan(initialEnv, manifest);
  const steps = createInitialSteps(initialEnv);
  const useCli =
    opts.cliMode ||
    opts.autoYes ||
    opts.autoDecline ||
    opts.alreadyConfirmed ||
    (!opts.uiMode && (process.env.DBSTUDIO_NO_BROWSER === '1' || !process.stdin.isTTY));

  if (useCli) {
    if (opts.autoDecline) {
      console.error('[DB Studio Setup] Người dùng đã hủy thiết lập. Không có dữ liệu hoặc file hệ thống nào bị thay đổi.');
      process.exitCode = 1;
      return;
    }
    const confirmed = opts.autoYes || opts.alreadyConfirmed || (await askUserConsentCli(initialEnv, plan));
    if (!confirmed) {
      console.error('[DB Studio Setup] Đã hủy theo yêu cầu người dùng.');
      process.exitCode = 1;
      return;
    }

    const abortController = new AbortController();
    const onSig = () => abortController.abort();
    process.on('SIGINT', onSig);
    process.on('SIGTERM', onSig);

    try {
      await runSetupPipeline({
        userDataHome,
        manifest,
        abortController,
        onStepUpdate: (stepNum, status, statusText, detail) => {
          const idx = steps.findIndex((s) => s.step === stepNum);
          if (idx >= 0) steps[idx] = { ...steps[idx], status, statusText, detail };
          if (status === 'done' || status === 'error') {
            console.log(`[Bước ${stepNum}] ${steps[idx].title}: ${statusText}${detail ? ` — ${detail}` : ''}`);
          }
        },
      });
    } catch (err) {
      console.error(`[DB Studio Setup] Lỗi: ${err?.message ?? err}`);
      process.exitCode = 1;
      return;
    } finally {
      process.off('SIGINT', onSig);
      process.off('SIGTERM', onSig);
    }
  } else {
    let running = false;
    let completed = false;
    let cancelled = false;
    let errorMsg = null;
    let currentAbort = null;
    let resolveDone;
    const finishedPromise = new Promise((r) => { resolveDone = r; });

    const getSnapshot = () => ({
      env: initialEnv,
      plan,
      steps,
      running,
      completed,
      cancelled,
      error: errorMsg,
    });

    const uiServer = await startSetupWizardServer({
      getSnapshot,
      onRecheck: async () => {
        const refreshed = await detectEnvironment({ userDataHome, manifest });
        initialEnv.node = refreshed.node;
        initialEnv.mysql = refreshed.mysql;
        initialEnv.freeDiskMb = refreshed.freeDiskMb;
        return getSnapshot();
      },
      onStart: async () => {
        if (running || completed) return;
        running = true;
        errorMsg = null;
        currentAbort = new AbortController();
        uiServer.broadcast(getSnapshot());
        try {
          await runSetupPipeline({
            userDataHome,
            manifest,
            abortController: currentAbort,
            onStepUpdate: (stepNum, status, statusText, detail) => {
              const idx = steps.findIndex((s) => s.step === stepNum);
              if (idx >= 0) steps[idx] = { ...steps[idx], status, statusText, detail };
              uiServer.broadcast(getSnapshot());
            },
          });
          running = false;
          completed = true;
          uiServer.broadcast(getSnapshot());
          setTimeout(() => resolveDone(true), 700);
        } catch (err) {
          running = false;
          errorMsg = err?.message ?? String(err);
          const runningStep = steps.find((s) => s.status === 'running');
          if (runningStep) {
            runningStep.status = 'error';
            runningStep.statusText = 'Lỗi';
            runningStep.detail = errorMsg;
          }
          uiServer.broadcast(getSnapshot());
        }
      },
      onCancel: async () => {
        cancelled = true;
        currentAbort?.abort();
        errorMsg = 'Người dùng đã hủy quá trình thiết lập.';
        uiServer.broadcast(getSnapshot());
        setTimeout(() => resolveDone(false), 300);
        return getSnapshot();
      },
    });

    console.log(`[DB Studio Setup] Trình thiết lập đang mở tại ${uiServer.url}`);
    if (process.env.DBSTUDIO_NO_BROWSER !== '1') {
      const opener = process.platform === 'darwin' ? 'open' : (process.platform === 'win32' ? 'cmd' : 'xdg-open');
      const openArgs = process.platform === 'win32' ? ['/c', 'start', '', uiServer.url] : [uiServer.url];
      spawn(opener, openArgs, { stdio: 'ignore' }).on('error', () => {}).unref();
    }

    const ok = await finishedPromise;
    await uiServer.close();
    if (!ok) {
      process.exitCode = 1;
      return;
    }
  }

  if (!opts.skipLaunch) {
    const launcher = spawn(process.execPath, [path.join(APP_ROOT, 'scripts', 'release-launcher.mjs')], {
      cwd: APP_ROOT,
      stdio: 'inherit',
      env: process.env,
    });
    const code = await new Promise((resolve) => launcher.once('close', (c) => resolve(c ?? 1)));
    process.exitCode = code;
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
  await main();
}
