import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const DEFAULT_ORIG_SHA = '1c2c0a71eb42980d3815443bfdcf4f60fc10f8cb';
const FORBIDDEN_PORTS = new Set([3306, 33060, 3173, 4273, 33070, 33074]);
const SEATBELT_PROFILE =
  '(version 1)(allow default)(allow process-exec (literal "/bin/ps") (with no-sandbox))(deny network-outbound (remote ip "*:*"))(allow network-outbound (remote ip "localhost:*"))';

function parseArgs(argv) {
  const opts = {
    phase: 'all', // 'seed' | 'upgrade-and-rollback' | 'all'
    origDir: null,
    hotfixDir: null,
    profileDir: null,
    browserProfileDir: null,
    winUserProfileDir: null,
    stateFile: null,
    reportJson: null,
    expectedOrigSha: DEFAULT_ORIG_SHA,
    expectedHotfixSha: null,
    offlineVerifyMode: process.platform === 'darwin' ? 'macos-sandbox-exec' : 'none',
    runtimeMode: 'managed', // 'managed' | 'system-override'
    pwModule: process.env.DBSTUDIO_PW_MODULE || 'playwright',
    executablePath: process.env.DBSTUDIO_PW_EXECUTABLE || null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--phase') opts.phase = argv[++i];
    else if (a === '--orig-dir') opts.origDir = path.resolve(argv[++i]);
    else if (a === '--hotfix-dir') opts.hotfixDir = path.resolve(argv[++i]);
    else if (a === '--profile-dir') opts.profileDir = path.resolve(argv[++i]);
    else if (a === '--browser-profile-dir') opts.browserProfileDir = path.resolve(argv[++i]);
    else if (a === '--win-user-profile') opts.winUserProfileDir = path.resolve(argv[++i]);
    else if (a === '--state-file') opts.stateFile = path.resolve(argv[++i]);
    else if (a === '--report-json') opts.reportJson = path.resolve(argv[++i]);
    else if (a === '--expected-orig-sha') opts.expectedOrigSha = argv[++i].trim();
    else if (a === '--expected-hotfix-sha') opts.expectedHotfixSha = argv[++i].trim();
    else if (a === '--offline-verify-mode') opts.offlineVerifyMode = argv[++i].trim();
    else if (a === '--runtime-mode') opts.runtimeMode = argv[++i].trim();
    else if (a === '--pw-module') opts.pwModule = argv[++i];
    else if (a === '--executable-path') opts.executablePath = path.resolve(argv[++i]);
    else throw new Error(`Unknown option: ${a}`);
  }
  if (!['seed', 'upgrade-and-rollback', 'all'].includes(opts.phase)) {
    throw new Error(`Invalid --phase: ${opts.phase}`);
  }
  if (!opts.origDir) throw new Error('Missing --orig-dir <dir>');
  if ((opts.phase === 'upgrade-and-rollback' || opts.phase === 'all') && !opts.hotfixDir) {
    throw new Error('Missing --hotfix-dir <dir>');
  }
  if (!opts.profileDir) throw new Error('Missing --profile-dir <dir>');
  if (!opts.stateFile) opts.stateFile = path.join(path.dirname(opts.profileDir), 'upgrade-state.json');
  if (!opts.browserProfileDir) opts.browserProfileDir = path.join(path.dirname(opts.profileDir), 'browser-profile');
  return opts;
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fsSync.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function realpathSafe(p) {
  try {
    return fsSync.realpathSync.native ? fsSync.realpathSync.native(p) : fsSync.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function getFreePort(exclude = new Set()) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => {
        if (exclude.has(port) || FORBIDDEN_PORTS.has(port)) {
          getFreePort(exclude).then(resolve, reject);
        } else {
          resolve(port);
        }
      });
    });
  });
}

async function waitForPortFree(port, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const free = await new Promise((resolve) => {
      const srv = net.createServer();
      srv.once('error', () => resolve(false));
      srv.once('listening', () => srv.close(() => resolve(true)));
      srv.listen(port, '127.0.0.1');
    });
    if (free) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

async function waitForJson(url, timeoutMs, pred, isDead, headers = {}) {
  const start = Date.now();
  let last = '';
  while (Date.now() - start < timeoutMs) {
    if (isDead?.()) throw new Error(`Launcher exited early while waiting for ${url}`);
    try {
      const res = await fetch(url, { cache: 'no-store', headers });
      if (res.ok) {
        const json = await res.json();
        if (pred(json)) return json;
        last = JSON.stringify(json).slice(0, 140);
      } else {
        last = `HTTP ${res.status}`;
      }
    } catch (err) {
      last = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url}: ${last}`);
}

async function waitForCondition(fn, timeoutMs = 15000, label = 'condition') {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    last = await fn();
    if (last?.ok) return last;
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(last)}`);
}

async function waitRaf(page, count = 3) {
  await page.evaluate(
    (n) =>
      new Promise((resolve) => {
        let left = n;
        const step = () => {
          left -= 1;
          if (left <= 0) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    count,
  );
}

function attachPipeDrain(child, maxChars = 16000) {
  let buf = '';
  const append = (chunk) => {
    buf = (buf + chunk.toString('utf8')).slice(-maxChars);
  };
  child.stdout?.on('data', append);
  child.stderr?.on('data', append);
  return () => buf;
}

async function stopLauncher(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } catch {}
  } else {
    try { child.kill('SIGINT'); } catch {}
  }
  const done = await new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), 20000);
    child.once('exit', () => { clearTimeout(t); resolve(true); });
  });
  if (!done) {
    if (process.platform === 'win32') {
      try {
        execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      } catch {}
    } else {
      try { child.kill('SIGKILL'); } catch {}
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

function buildIsolatedEnv({
  profileDir,
  winUserProfileDir,
  webPort,
  runnerPort,
  dbPort,
  allowSetupDownload,
  runtimeMode,
  homeDir,
}) {
  const winSysRoot = process.env.SystemRoot || 'C:\\Windows';
  const strippedPath =
    process.platform === 'win32'
      ? `${winSysRoot}\\System32;${winSysRoot}\\System32\\WindowsPowerShell\\v1.0`
      : '/usr/bin:/bin:/usr/sbin:/sbin';

  const base =
    runtimeMode === 'managed'
      ? {
          PATH: strippedPath,
          HOME: homeDir,
          TMPDIR: os.tmpdir(),
          ...(process.platform === 'win32'
            ? {
                SystemRoot: winSysRoot,
                windir: process.env.windir || winSysRoot,
                SystemDrive: process.env.SystemDrive || 'C:',
                ComSpec: process.env.ComSpec || `${winSysRoot}\\System32\\cmd.exe`,
                PATHEXT: process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD;.VBS;.JS;.WS;.MSC',
                USERPROFILE: winUserProfileDir,
                LOCALAPPDATA: path.join(winUserProfileDir, 'AppData', 'Local'),
                APPDATA: path.join(winUserProfileDir, 'AppData', 'Roaming'),
                ProgramFiles: process.env.ProgramFiles || 'C:\\Program Files',
                ProgramW6432: process.env.ProgramW6432 || 'C:\\Program Files',
                CommonProgramFiles: process.env.CommonProgramFiles || 'C:\\Program Files\\Common Files',
                CommonProgramW6432: process.env.CommonProgramW6432 || 'C:\\Program Files\\Common Files',
                COMPUTERNAME: process.env.COMPUTERNAME || 'DBSTUDIO-CI',
                USERNAME: process.env.USERNAME || 'runner',
                PROCESSOR_ARCHITECTURE: process.env.PROCESSOR_ARCHITECTURE || 'AMD64',
                NUMBER_OF_PROCESSORS: process.env.NUMBER_OF_PROCESSORS || '2',
                TEMP: os.tmpdir(),
                TMP: os.tmpdir(),
              }
            : {}),
          DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY: '1',
        }
      : {
          ...process.env,
        };

  const env = {
    ...base,
    DBSTUDIO_DATA_HOME: profileDir,
    DBSTUDIO_NO_BROWSER: '1',
    DBSTUDIO_WEB_PORT: String(webPort),
    DBSTUDIO_RUNNER_PORT: String(runnerPort),
    DB_PORT: String(dbPort),
  };
  if (allowSetupDownload) {
    env.DBSTUDIO_SETUP_ACCEPT = '1';
  } else {
    delete env.DBSTUDIO_SETUP_ACCEPT;
  }
  if (process.platform === 'win32') {
    for (const k of Object.keys(env)) {
      if (k.toLowerCase() === 'path' && k !== 'PATH') delete env[k];
    }
  }
  return env;
}

function buildLauncherSpec(releaseDir, env, offlineVerifyMode) {
  if (process.platform === 'win32') {
    return {
      command: 'powershell.exe',
      args: [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', path.join(releaseDir, 'scripts', 'windows-platform.ps1'), 'Launch',
      ],
      env,
    };
  }
  const baseScript = process.platform === 'darwin' ? 'START-DB-STUDIO.command' : 'START-DB-STUDIO.sh';
  const scriptPath = path.join(releaseDir, baseScript);
  if (offlineVerifyMode === 'macos-sandbox-exec' && process.platform === 'darwin') {
    return {
      command: '/usr/bin/sandbox-exec',
      args: ['-p', SEATBELT_PROFILE, '/bin/bash', scriptPath],
      env,
    };
  }
  return {
    command: '/bin/bash',
    args: [scriptPath],
    env,
  };
}

async function assertExternalNetworkBlocked(mode, managedNodeBin = null) {
  if (mode === 'none') {
    return { kernelBlocked: false, networkIsolated: false, mode, probeResult: 'skipped' };
  }
  const probeScript = `
    import net from 'node:net';
    async function probe(host, port) {
      return new Promise((resolve) => {
        const s = net.connect({ host, port });
        s.setTimeout(2500);
        s.on('connect', () => { s.destroy(); resolve('REACHABLE:' + host + ':' + port); });
        s.on('timeout', () => { s.destroy(); resolve('TIMEOUT:' + host + ':' + port); });
        s.on('error', (err) => { resolve('BLOCKED:' + err.code + ':' + host + ':' + port); });
      });
    }
    const srv = net.createServer((sock) => sock.end());
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const loopPort = srv.address().port;
    const loopRes = await probe('127.0.0.1', loopPort);
    await new Promise((r) => srv.close(r));
    const ipv4Res = await probe('1.1.1.1', 443);
    const dnsRes = await probe('8.8.8.8', 53);
    const ipv6Res = await probe('2606:4700:4700::1111', 443);
    if (!loopRes.startsWith('REACHABLE:')) { console.error('LOOPBACK_FAILED:' + loopRes); process.exit(11); }
    for (const r of [ipv4Res, dnsRes, ipv6Res]) {
      if (r.startsWith('REACHABLE:')) { console.error('EXTERNAL_REACHABLE:' + r); process.exit(10); }
    }
    console.log(JSON.stringify({ loopRes, ipv4Res, dnsRes, ipv6Res }));
  `;
  const blockedRe = /^(BLOCKED:(EPERM|EACCES|ENETUNREACH|EHOSTUNREACH|EINVAL|EADDRNOTAVAIL|ECONNREFUSED|ETIMEDOUT)|TIMEOUT:)/;

  if (mode === 'macos-sandbox-exec' && process.platform === 'darwin') {
    const out = execFileSync('/usr/bin/sandbox-exec', ['-p', SEATBELT_PROFILE, process.execPath, '--input-type=module', '-e', probeScript], {
      encoding: 'utf8',
    }).trim();
    const probes = JSON.parse(out);
    assert.match(probes.ipv4Res, blockedRe);
    assert.match(probes.dnsRes, blockedRe);
    assert.match(probes.ipv6Res, blockedRe);
    let curlBlocked = false;
    try {
      execFileSync('/usr/bin/sandbox-exec', ['-p', SEATBELT_PROFILE, '/usr/bin/curl', '-fsS', '--connect-timeout', '3', 'https://1.1.1.1'], { stdio: 'pipe' });
    } catch {
      curlBlocked = true;
    }
    assert.equal(curlBlocked, true, 'curl must be blocked under macOS Seatbelt');
    let managedNodeIpv4 = null;
    if (managedNodeBin && fsSync.existsSync(managedNodeBin)) {
      const mOut = execFileSync('/usr/bin/sandbox-exec', ['-p', SEATBELT_PROFILE, managedNodeBin, '--input-type=module', '-e', probeScript], {
        encoding: 'utf8',
      }).trim();
      const mProbes = JSON.parse(mOut);
      assert.match(mProbes.ipv4Res, blockedRe);
      managedNodeIpv4 = mProbes.ipv4Res;
    }
    return {
      kernelBlocked: true,
      networkIsolated: true,
      mode,
      probes,
      secondaryDownloaders: { curlBlocked, managedNodeIpv4 },
    };
  }

  if (mode === 'linux-unshare-net' || mode === 'win-already-blocked') {
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', probeScript], {
      encoding: 'utf8',
      windowsHide: process.platform === 'win32',
    }).trim();
    const probes = JSON.parse(out);
    assert.match(probes.ipv4Res, blockedRe);
    assert.match(probes.dnsRes, blockedRe);
    assert.match(probes.ipv6Res, blockedRe);
    let managedNodeIpv4 = null;
    if (managedNodeBin && fsSync.existsSync(managedNodeBin)) {
      const mOut = execFileSync(managedNodeBin, ['--input-type=module', '-e', probeScript], {
        encoding: 'utf8',
        windowsHide: process.platform === 'win32',
      }).trim();
      const mProbes = JSON.parse(mOut);
      assert.match(mProbes.ipv4Res, blockedRe);
      managedNodeIpv4 = mProbes.ipv4Res;
    }
    let curlBlocked = null;
    const curlBin = process.platform === 'win32'
      ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'curl.exe')
      : '/usr/bin/curl';
    if (fsSync.existsSync(curlBin)) {
      curlBlocked = false;
      try {
        execFileSync(curlBin, ['-fsS', '--connect-timeout', '3', 'https://1.1.1.1'], {
          stdio: 'pipe',
          windowsHide: process.platform === 'win32',
        });
      } catch {
        curlBlocked = true;
      }
      assert.equal(curlBlocked, true, `${curlBin} must be blocked in ${mode}`);
    }
    let powershellBlocked = null;
    if (mode === 'win-already-blocked' && process.platform === 'win32') {
      powershellBlocked = false;
      try {
        execFileSync('powershell.exe', [
          '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
          "$c = New-Object System.Net.Sockets.TcpClient; $c.Connect('1.1.1.1', 443)",
        ], { stdio: 'pipe', timeout: 5000, windowsHide: true });
      } catch {
        powershellBlocked = true;
      }
      assert.equal(powershellBlocked, true, 'powershell.exe outbound TcpClient must be blocked by CI firewall rule');
    }
    return {
      kernelBlocked: true,
      networkIsolated: true,
      mode,
      probes,
      secondaryDownloaders: { curlBlocked, managedNodeIpv4, powershellBlocked },
    };
  }

  throw new Error(`Unsupported --offline-verify-mode "${mode}" on platform ${process.platform}`);
}

async function fingerprintDirectoryTree(rootDir) {
  if (!fsSync.existsSync(rootDir)) {
    return { exists: false, fileCount: 0, totalBytes: 0, partOrTmpFiles: [], manifestSha256: null };
  }
  const entries = [];
  const partOrTmpFiles = [];
  let totalBytes = 0;
  async function walk(dir) {
    const items = await fs.readdir(dir, { withFileTypes: true });
    items.sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      const full = path.join(dir, item.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      if (/\.(part|tmp|downloading)$/i.test(item.name)) {
        partOrTmpFiles.push(rel);
      }
      const st = await fs.lstat(full);
      if (st.isSymbolicLink()) {
        const target = await fs.readlink(full);
        entries.push(`L:${rel}->${target}`);
      } else if (st.isDirectory()) {
        await walk(full);
      } else if (st.isFile()) {
        totalBytes += st.size;
        entries.push(`F:${rel}:${st.size}:${Math.round(st.mtimeMs)}`);
      }
    }
  }
  await walk(rootDir);
  return {
    exists: true,
    fileCount: entries.length,
    totalBytes,
    partOrTmpFiles,
    manifestSha256: sha256Buffer(Buffer.from(entries.join('\n'), 'utf8')),
  };
}

async function captureRuntimeFingerprints(profileDir, dbPort, runtimeMode) {
  const runtimeDir = path.join(profileDir, 'runtime');
  const nodePtrPath = path.join(runtimeDir, 'node', 'current.json');
  const mysqlPtrPath = path.join(runtimeDir, 'mysql', 'current.json');
  const receiptPath = path.join(runtimeDir, 'setup-verified.json');
  const autoCnfPath = path.join(profileDir, `mysql-p${dbPort}`, 'data', 'auto.cnf');

  let nodeFp = null;
  if (fsSync.existsSync(nodePtrPath)) {
    const ptr = JSON.parse(await fs.readFile(nodePtrPath, 'utf8'));
    const st = await fs.stat(ptr.binaryPath);
    nodeFp = {
      version: ptr.version ?? null,
      binaryPath: ptr.binaryPath,
      realpath: realpathSafe(ptr.binaryPath),
      sizeBytes: st.size,
      mtimeMs: Math.round(st.mtimeMs),
      ino: String(st.ino),
      sha256: await sha256File(ptr.binaryPath),
    };
  } else if (runtimeMode === 'managed') {
    throw new Error(`Expected managed Node pointer missing: ${nodePtrPath}`);
  }

  let mysqlFp = null;
  if (fsSync.existsSync(mysqlPtrPath)) {
    const ptr = JSON.parse(await fs.readFile(mysqlPtrPath, 'utf8'));
    const st = await fs.stat(ptr.binaryPath);
    mysqlFp = {
      version: ptr.version ?? null,
      binaryPath: ptr.binaryPath,
      realpath: realpathSafe(ptr.binaryPath),
      basedir: ptr.basedir ?? null,
      sizeBytes: st.size,
      mtimeMs: Math.round(st.mtimeMs),
      ino: String(st.ino),
      sha256: await sha256File(ptr.binaryPath),
    };
  } else if (runtimeMode === 'managed') {
    throw new Error(`Expected managed MySQL pointer missing: ${mysqlPtrPath}`);
  }

  let mysqlServerUuid = null;
  if (fsSync.existsSync(autoCnfPath)) {
    const raw = await fs.readFile(autoCnfPath, 'utf8');
    mysqlServerUuid = raw.match(/server-uuid\s*=\s*([^\r\n]+)/i)?.[1]?.trim() ?? null;
  }

  let receiptSha256 = null;
  if (fsSync.existsSync(receiptPath)) {
    receiptSha256 = await sha256File(receiptPath);
  }

  const runtimeTree = await fingerprintDirectoryTree(runtimeDir);
  const nodeTree = await fingerprintDirectoryTree(path.join(runtimeDir, 'node'));
  const mysqlTree = await fingerprintDirectoryTree(path.join(runtimeDir, 'mysql'));
  return {
    capturedAt: new Date().toISOString(),
    node: nodeFp,
    mysql: mysqlFp,
    nodeTree,
    mysqlTree,
    runtimeTree,
    receiptSha256,
    mysqlDatadir: {
      dir: path.join(profileDir, `mysql-p${dbPort}`, 'data'),
      autoCnfExists: fsSync.existsSync(autoCnfPath),
      serverUuid: mysqlServerUuid,
      contractNote: 'mysql-p<port>/data holds persistent MySQL instance identity and system tables; per-session SQL sandboxes (sbx_*) are disposable by design.',
    },
  };
}

function summarizeProgressTables(tables = {}) {
  const keys = [
    'preferences',
    'theoryDrafts',
    'sqlDrafts',
    'mistakeRecords',
    'mockExamSessions',
    'finalMockExamSessions',
    'sqlMockExamSessions',
    'sqlExamSubmissions',
    'sqlExamGradingResults',
    'lessonProgress',
    'personalDocumentsMeta',
  ];
  const counts = {};
  for (const k of keys) {
    counts[k] = Array.isArray(tables[k]) ? tables[k].length : 0;
  }
  const theme = (tables.preferences ?? []).find((p) => p?.key === 'theme')?.value ?? null;
  const sidebarPref = (tables.preferences ?? []).find((p) => p?.key === 'sidebarPref')?.value ?? null;
  const cheatColumns = (tables.preferences ?? []).find((p) => p?.key === 'cheatColumns')?.value ?? null;
  const qlnsDraft = (tables.sqlDrafts ?? []).find((d) => d?.questionId === 'qlns-20252-q7') ?? null;
  const dkhDraft = (tables.sqlDrafts ?? []).find((d) => d?.questionId === 'dkh-20242-b2') ?? null;
  const mistake = (tables.mistakeRecords ?? []).find((m) => m?.questionId === 'qlns-20252-q7') ?? null;
  const personalDoc = (tables.personalDocumentsMeta ?? []).find((d) => d?.docId === 'doc-h3-synthetic-pdf') ?? null;
  return {
    counts,
    tablesDigest: sha256Buffer(Buffer.from(JSON.stringify(tables), 'utf8')),
    theme,
    sidebarPref,
    cheatColumns,
    qlnsDraftCode: qlnsDraft?.code ?? null,
    qlnsDraftStatus: qlnsDraft?.lastGradeStatus ?? null,
    dkhDraftCode: dkhDraft?.code ?? null,
    dkhDraftBookmarked: Boolean(dkhDraft?.bookmarked),
    mistakeWrongCount: mistake?.wrongCount ?? null,
    mistakeNote: mistake?.personalNote ?? null,
    personalDocSha256: personalDoc?.sha256 ?? null,
    personalDocFileName: personalDoc?.fileName ?? null,
  };
}

async function loadPlaywright(specifier) {
  if (path.isAbsolute(specifier) || specifier.startsWith('.')) {
    return import(pathToFileURL(path.resolve(specifier)).href);
  }
  try {
    return await import(specifier);
  } catch (err) {
    const npxRoot = path.join(os.homedir(), '.npm', '_npx');
    if (fsSync.existsSync(npxRoot)) {
      for (const entry of fsSync.readdirSync(npxRoot)) {
        const cand = path.join(npxRoot, entry, 'node_modules', 'playwright', 'index.mjs');
        if (fsSync.existsSync(cand)) return import(pathToFileURL(cand).href);
      }
    }
    throw err;
  }
}

async function readDexieSummary(page) {
  return page.evaluate(async () => {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('dbstudio_phase1');
      req.onerror = () => reject(req.error);
      req.onsuccess = async () => {
        const db = req.result;
        const names = Array.from(db.objectStoreNames).sort();
        const readAll = (storeName) =>
          new Promise((res) => {
            if (!db.objectStoreNames.contains(storeName)) return res([]);
            const tx = db.transaction(storeName, 'readonly');
            const g = tx.objectStore(storeName).getAll();
            g.onsuccess = () => res(g.result ?? []);
            g.onerror = () => res([]);
          });
        const [
          preferences,
          theoryDrafts,
          sqlDrafts,
          mistakeRecords,
          mockExamSessions,
          finalMockExamSessions,
          sqlMockExamSessions,
          sqlExamSubmissions,
          sqlExamGradingResults,
          lessonProgress,
          personalDocuments,
        ] = await Promise.all([
          readAll('preferences'),
          readAll('theoryDrafts'),
          readAll('sqlDrafts'),
          readAll('mistakeRecords'),
          readAll('mockExamSessions'),
          readAll('finalMockExamSessions'),
          readAll('sqlMockExamSessions'),
          readAll('sqlExamSubmissions'),
          readAll('sqlExamGradingResults'),
          readAll('lessonProgress'),
          readAll('personalDocuments'),
        ]);
        db.close();
        resolve({
          stores: names,
          counts: {
            preferences: preferences.length,
            theoryDrafts: theoryDrafts.length,
            sqlDrafts: sqlDrafts.length,
            mistakeRecords: mistakeRecords.length,
            mockExamSessions: mockExamSessions.length,
            finalMockExamSessions: finalMockExamSessions.length,
            sqlMockExamSessions: sqlMockExamSessions.length,
            sqlExamSubmissions: sqlExamSubmissions.length,
            sqlExamGradingResults: sqlExamGradingResults.length,
            lessonProgress: lessonProgress.length,
            personalDocuments: personalDocuments.length,
          },
          theme: preferences.find((p) => p?.key === 'theme')?.value ?? null,
          sidebarPref: preferences.find((p) => p?.key === 'sidebarPref')?.value ?? null,
          qlnsCode: sqlDrafts.find((d) => d?.questionId === 'qlns-20252-q7')?.code ?? null,
          qlnsStatus: sqlDrafts.find((d) => d?.questionId === 'qlns-20252-q7')?.lastGradeStatus ?? null,
          dkhCode: sqlDrafts.find((d) => d?.questionId === 'dkh-20242-b2')?.code ?? null,
          mistakeNote: mistakeRecords.find((m) => m?.questionId === 'qlns-20252-q7')?.personalNote ?? null,
          mistakeWrongCount: mistakeRecords.find((m) => m?.questionId === 'qlns-20252-q7')?.wrongCount ?? null,
          personalDocSha: personalDocuments.find((d) => d?.docId === 'doc-h3-synthetic-pdf')?.sha256 ?? null,
          sqlExamSubmissionId: sqlExamSubmissions[0]?.submissionId ?? null,
          sqlExamGradingStatus: sqlExamGradingResults[0]?.questions?.['qlns-20252-q7']?.status ?? null,
        });
      };
    });
  });
}

async function setSqlCode(page, nextSql) {
  await page.evaluate((sql) => {
    const root = document.querySelector('.sql-monaco-editor') || document.querySelector('.monaco-editor');
    if (!root) throw new Error('SqlEditor root not found');
    const fiberKey = Object.keys(root).find((k) => k.startsWith('__reactFiber$'));
    let cur = fiberKey ? root[fiberKey] : null;
    while (cur) {
      const props = cur.memoizedProps;
      if (props && typeof props.onChange === 'function' && typeof props.value === 'string' && 'schemaKey' in props) {
        props.onChange(sql);
        return;
      }
      cur = cur.return;
    }
    throw new Error('Could not find SqlEditor onChange');
  }, nextSql);
  await waitRaf(page, 3);
}

async function readSqlCode(page) {
  return page.evaluate(() => {
    const root = document.querySelector('.sql-monaco-editor') || document.querySelector('.monaco-editor');
    if (!root) return null;
    const fiberKey = Object.keys(root).find((k) => k.startsWith('__reactFiber$'));
    let cur = fiberKey ? root[fiberKey] : null;
    while (cur) {
      const props = cur.memoizedProps;
      if (props && typeof props.value === 'string' && 'schemaKey' in props) {
        return props.value.replace(/\r\n?/g, '\n');
      }
      cur = cur.return;
    }
    return null;
  });
}

async function wheelInRightPane(page, deltaY) {
  const box = await page.locator('.answer-pane-frame__scroll').boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0, 'Missing .answer-pane-frame__scroll box');
  await page.mouse.move(box.x + box.width * 0.92, box.y + box.height * 0.55);
  const steps = Math.max(1, Math.min(8, Math.ceil(Math.abs(deltaY) / 150)));
  for (let i = 0; i < steps; i += 1) {
    await page.mouse.wheel(0, deltaY / steps);
    await waitRaf(page, 2);
  }
  await waitRaf(page, 3);
}

function assertNoRuntimeDownloadInLogs(logText, label) {
  const suspicious = /(downloading\s+(node|mysql)|đang tải\s+(node|mysql)|curl\.exe.*nodejs\.org|downloads\.mysql\.com|ERR_NONINTERACTIVE_CONSENT_REQUIRED)/i;
  assert.equal(suspicious.test(logText), false, `${label}: detected unexpected runtime download/install message in launcher log!`);
}

function loadQlnsQ7() {
  const raw = JSON.parse(fsSync.readFileSync(path.join(REPO_ROOT, 'data', 'sql', 'qlnhasach-20252.json'), 'utf8'));
  const items = Array.isArray(raw) ? raw : (raw.questions ?? raw.items ?? []);
  const q7 = items.find((q) => q.id === 'qlns-20252-q7');
  assert.ok(q7?.referenceSolution, 'Missing qlns-20252-q7 in data/sql/qlnhasach-20252.json');
  return q7;
}

function buildSyntheticSeedData(webPort, pdfBuf, pdfSha) {
  const now = Date.now();
  const qlnsInitialSql = 'SELECT MADG, HOTEN, DCHI, SODT FROM DOCGIA;\n-- Bài làm v1.0.0 Độc giả KHTN';
  const dkhSavedSql = 'SELECT MAHP, TENHP FROM HOCPHAN;\n-- Nháp DangKyHoc v1.0.0';
  return {
    qlnsInitialSql,
    dkhSavedSql,
    payload: {
      app: 'db-studio',
      schemaVersion: 2,
      appVersion: '1.0.0',
      contentVersion: 'real-exam-mastery-278',
      exportedAt: new Date(now).toISOString(),
      exportedFromOrigin: `http://127.0.0.1:${webPort}`,
      tables: {
        preferences: [
          { key: 'theme', value: 'ivory-dark', updatedAt: now },
          { key: 'sidebarPref', value: 'collapsed', updatedAt: now },
          { key: 'cheatColumns', value: 1, updatedAt: now },
          { key: 'activeSqlId', value: 'qlns-20252-q7', updatedAt: now },
          { key: 'studyStartDate', value: '2026-09-01', updatedAt: now },
          {
            key: 'examDates',
            value: { gk2: '2026-11-15', finalSql: '2026-12-20', finalTheory: '2026-12-28' },
            updatedAt: now,
          },
        ],
        lessonProgress: [
          { articleId: 'ch4-closure', openedAt: now - 7200_000, markedReadAt: now - 3600_000, markedReadUpdatedAt: now - 3600_000 },
          { articleId: 'sql-not-exists-division', openedAt: now - 1800_000, markedReadAt: now - 900_000, markedReadUpdatedAt: now - 900_000 },
        ],
        theoryDrafts: [
          {
            questionId: 'ch4-synthetic-h3-seed',
            answerInput: 'AB',
            lastCheckStatus: 'correct',
            lastCheckMessage: 'Bao đóng chính xác.',
            bookmarked: true,
            updatedAt: now - 500_000,
          },
        ],
        sqlDrafts: [
          {
            questionId: 'qlns-20252-q7',
            code: qlnsInitialSql,
            checkedRubricIds: [],
            bookmarked: true,
            bookmarkedUpdatedAt: now - 400_000,
            updatedAt: now - 400_000,
            lastGradePassed: false,
            lastGradeStatus: 'incorrect',
            lastGradedAt: now - 400_000,
          },
          {
            questionId: 'dkh-20242-b2',
            code: dkhSavedSql,
            checkedRubricIds: ['r1'],
            bookmarked: true,
            bookmarkedUpdatedAt: now - 300_000,
            updatedAt: now - 300_000,
          },
        ],
        mistakeRecords: [
          {
            questionId: 'qlns-20252-q7',
            examTrack: 'sql_lab',
            sourceLabel: 'CK 20252 · QLNhaSach · Câu 7',
            topicIds: ['not-exists'],
            questionType: 'sql',
            difficulty: 'exam',
            submittedAnswer: qlnsInitialSql,
            gradingFeedback: 'Chưa lọc độc giả đã mua sách KHTN.',
            sqlErrorCategory: 'wrong_result',
            wrongCount: 2,
            lastWrongAt: now - 400_000,
            wrongHistory: [
              {
                answer: qlnsInitialSql,
                feedback: 'Chưa lọc độc giả đã mua sách KHTN.',
                timestamp: now - 400_000,
                context: 'practice',
              },
            ],
            reviewStatus: 'unresolved',
            personalNote: 'Cần dùng NOT EXISTS với KHTN',
          },
        ],
        mockExamSessions: [
          {
            sessionId: 'gk2-h3-seed-1',
            examId: 'gk2-sample',
            title: 'Đề thi thử GK2 H3',
            status: 'submitted',
            startedAt: now - 10_000_000,
            submittedAt: now - 8_000_000,
            durationMinutes: 45,
            questionIds: ['q1'],
            answers: { q1: 'A' },
            flaggedIds: [],
            score: 8.5,
          },
        ],
        finalMockExamSessions: [
          {
            sessionId: 'ck-theory-h3-seed-1',
            title: 'Đề thi thử CK Lý thuyết H3',
            status: 'submitted',
            startedAt: now - 9_000_000,
            submittedAt: now - 7_000_000,
            durationMinutes: 60,
            orderedQuestionIds: ['ft-1'],
            answers: { 'ft-1': 'opt-a' },
            flaggedIds: [],
          },
        ],
        sqlMockExamSessions: [
          {
            sessionId: 'sql-mock-h3-seed-1',
            examSetId: 'qlnhasach-20252',
            title: 'Đề CK 20252 — QLNhaSach',
            status: 'submitted',
            startedAt: now - 6_000_000,
            submittedAt: now - 4_000_000,
            durationMinutes: 60,
            drafts: { 'qlns-20252-q7': qlnsInitialSql },
            flaggedIds: ['qlns-20252-q7'],
          },
        ],
        sqlExamSubmissions: [
          {
            submissionId: 'sql-mock-h3-seed-1',
            sessionId: 'sql-mock-h3-seed-1',
            examSetId: 'qlnhasach-20252',
            title: 'Đề CK 20252 — QLNhaSach',
            source: 'in_app_exam',
            submittedAt: now - 4_000_000,
            questions: [
              {
                questionId: 'qlns-20252-q7',
                sql: qlnsInitialSql,
                maxPoints: 1,
              },
            ],
          },
        ],
        sqlExamGradingResults: [
          {
            submissionId: 'sql-mock-h3-seed-1',
            examSetId: 'qlnhasach-20252',
            gradedAt: now - 3_900_000,
            questions: {
              'qlns-20252-q7': {
                questionId: 'qlns-20252-q7',
                status: 'graded',
                maxPoints: 1,
                grade: {
                  questionId: 'qlns-20252-q7',
                  gradingMode: 'result_set',
                  status: 'incorrect',
                  passed: false,
                  earnedPoints: 0,
                  maxPoints: 1,
                  passedTestCases: 0,
                  totalTestCases: 2,
                  summaryMessage: 'Seeded historical grading result.',
                  gradedAt: new Date(now - 3_900_000).toISOString(),
                  testCaseResults: [],
                },
              },
            },
          },
        ],
        personalDocumentsMeta: [
          {
            docId: 'doc-h3-synthetic-pdf',
            fileName: 'synthetic-h3-notes.pdf',
            mimeType: 'application/pdf',
            sizeBytes: pdfBuf.length,
            sha256: pdfSha,
            linkedMaterialId: null,
            suggestedMaterialId: null,
            matchConfidence: 'unlinked',
            importedAt: now - 200_000,
            updatedAt: now - 200_000,
          },
        ],
      },
    },
  };
}

async function runPhaseSeed(opts, pwChromium) {
  await fs.mkdir(opts.profileDir, { recursive: true });
  await fs.mkdir(opts.browserProfileDir, { recursive: true });
  const homeDir = path.join(path.dirname(opts.profileDir), 'home-seed');
  await fs.mkdir(homeDir, { recursive: true });
  const winUserDir = opts.winUserProfileDir || path.join(path.dirname(opts.profileDir), 'win-user');
  if (process.platform === 'win32') {
    await fs.mkdir(path.join(winUserDir, 'AppData', 'Local'), { recursive: true });
    await fs.mkdir(path.join(winUserDir, 'AppData', 'Roaming'), { recursive: true });
  }

  const used = new Set();
  const webPort = await getFreePort(used); used.add(webPort);
  const runnerPort = await getFreePort(used); used.add(runnerPort);
  const dbPort = await getFreePort(used); used.add(dbPort);

  const env = buildIsolatedEnv({
    profileDir: opts.profileDir,
    winUserProfileDir: winUserDir,
    webPort,
    runnerPort,
    dbPort,
    allowSetupDownload: true,
    runtimeMode: opts.runtimeMode,
    homeDir,
  });
  const spec = buildLauncherSpec(opts.origDir, env, 'none');
  const t0 = Date.now();
  const child = spawn(spec.command, spec.args, {
    cwd: opts.origDir,
    env: spec.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: process.platform === 'win32',
  });
  const getTail = attachPipeDrain(child);

  const runtimeTimeoutMs = process.platform === 'win32' ? 660_000 : 360_000;
  const healthTimeoutMs = process.platform === 'win32' ? 120_000 : 60_000;
  let browserCtx = null;

  try {
    const rtInfo = await waitForJson(
      `http://127.0.0.1:${webPort}/__dbstudio_runtime.json`,
      runtimeTimeoutMs,
      (j) => Boolean(j?.instanceToken && j?.runnerUrl),
      () => child.exitCode !== null,
    );
    const health = await waitForJson(
      `http://127.0.0.1:${runnerPort}/api/v1/health`,
      healthTimeoutMs,
      (j) => j?.status === 'ok' && j?.sandboxReady === true,
      () => child.exitCode !== null,
    );
    assert.equal(health.instanceToken, rtInfo.instanceToken);
    if (opts.expectedOrigSha) {
      assert.equal(rtInfo.buildSha, opts.expectedOrigSha, `Original v1.0.0 buildSha mismatch: ${rtInfo.buildSha}`);
    }
    if (opts.runtimeMode === 'managed') {
      assert.equal(rtInfo.runtime?.nodeSource, 'managed', `Expected original nodeSource=managed, got ${rtInfo.runtime?.nodeSource}`);
      assert.equal(rtInfo.runtime?.mysqlSource, 'managed', `Expected original mysqlSource=managed, got ${rtInfo.runtime?.mysqlSource}`);
    }

    const localHeaders = { 'X-DBStudio-Instance-Token': rtInfo.instanceToken };
    const webBase = `http://127.0.0.1:${webPort}`;

    // Upload real synthetic %PDF-1.4 personal document
    const pdfBuf = Buffer.from(
      '%PDF-1.4\n% DB Studio H3 Upgrade Verification Synthetic Personal PDF\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n',
      'utf8',
    );
    const pdfSha = sha256Buffer(pdfBuf);
    const putPdf = await fetch(`${webBase}/api/local/personal-docs/blobs/${pdfSha}`, {
      method: 'PUT',
      headers: { ...localHeaders, 'Content-Type': 'application/octet-stream' },
      body: pdfBuf,
    });
    assert.equal(putPdf.status, 200, `Personal PDF upload failed: HTTP ${putPdf.status}`);

    // Seed all representative backup tables on original v1.0.0
    const seed = buildSyntheticSeedData(webPort, pdfBuf, pdfSha);
    const putProg = await fetch(`${webBase}/api/local/progress`, {
      method: 'PUT',
      headers: { ...localHeaders, 'Content-Type': 'application/json', 'X-DBStudio-Expected-Revision': '0' },
      body: JSON.stringify(seed.payload),
    });
    assert.equal(putProg.status, 200, `Seed progress PUT failed: HTTP ${putProg.status}`);

    // Exercise a real disposable SQL sandbox query on original v1.0.0
    const sess = await fetch(`http://127.0.0.1:${runnerPort}/api/v1/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DBStudio-Client': 'db-studio-web' },
      body: '{}',
    }).then((r) => r.json());
    const auth = { 'Content-Type': 'application/json', 'X-DBStudio-Session': sess.sessionToken };
    const sb = await fetch(`http://127.0.0.1:${runnerPort}/api/v1/sandboxes`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ datasetId: 'qlnhasach-full' }),
    }).then((r) => r.json());
    assert.ok(sb?.sandboxId, 'Original v1.0.0 sandbox creation failed');
    const execRes = await fetch(`http://127.0.0.1:${runnerPort}/api/v1/sandboxes/${encodeURIComponent(sb.sandboxId)}/execute`, {
      method: 'POST',
      headers: { ...auth, 'X-Sandbox-Token': sb.sandboxToken },
      body: JSON.stringify({ sql: 'SELECT COUNT(*) AS n FROM DOCGIA;', mode: 'single' }),
    }).then((r) => r.json());
    assert.ok(Number(execRes?.result?.rows?.[0]?.[0]) >= 1, 'Expected DOCGIA rows in qlnhasach-full');
    await fetch(`http://127.0.0.1:${runnerPort}/api/v1/sandboxes/${encodeURIComponent(sb.sandboxId)}`, {
      method: 'DELETE',
      headers: { ...auth, 'X-Sandbox-Token': sb.sandboxToken },
    });

    // Hydrate the real browser origin (same persistent user-data-dir) on original v1.0.0
    const launchOpts = {
      headless: true,
      viewport: { width: 1280, height: 800 },
    };
    if (opts.executablePath) launchOpts.executablePath = opts.executablePath;
    browserCtx = await pwChromium.launchPersistentContext(opts.browserProfileDir, launchOpts);
    const page = browserCtx.pages()[0] || (await browserCtx.newPage());
    await page.goto(`${webBase}/#/sql`, { waitUntil: 'networkidle' });
    await waitForCondition(async () => {
      const theme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
      const dx = await readDexieSummary(page).catch(() => null);
      return {
        ok: theme === 'ivory-dark' && dx?.qlnsCode === seed.qlnsInitialSql && dx?.counts?.sqlExamSubmissions === 1,
        theme,
        qlnsOk: dx?.qlnsCode === seed.qlnsInitialSql,
      };
    }, 20000, 'original v1.0.0 browser hydration from disk snapshot');
    const origDexie = await readDexieSummary(page);
    await page.waitForTimeout(800);
    await browserCtx.close();
    browserCtx = null;

    // Wait briefly and read settled disk snapshot
    await new Promise((r) => setTimeout(r, 600));
    const settled = await fetch(`${webBase}/api/local/progress`, { headers: localHeaders }).then((r) => r.json());
    assert.equal(settled.exists, true);
    const progressSummary = summarizeProgressTables(settled.payload?.tables);
    assert.equal(progressSummary.theme, 'ivory-dark');
    assert.equal(progressSummary.qlnsDraftCode, seed.qlnsInitialSql);
    assert.equal(progressSummary.dkhDraftCode, seed.dkhSavedSql);
    assert.equal(progressSummary.personalDocSha256, pdfSha);

    const runtimeFp = await captureRuntimeFingerprints(opts.profileDir, dbPort, opts.runtimeMode);

    const state = {
      seededAt: new Date().toISOString(),
      platform: process.platform,
      arch: process.arch,
      runtimeMode: opts.runtimeMode,
      origBuildSha: rtInfo.buildSha,
      origVersion: rtInfo.version,
      storageSchemaVersion: rtInfo.storageSchemaVersion,
      backupSchemaVersion: rtInfo.backupSchemaVersion,
      nodeVersion: rtInfo.runtime?.nodeVersion ?? null,
      mysqlVersion: health.mysqlVersion ?? rtInfo.runtime?.mysqlVersion ?? null,
      bootstrapElapsedSec: Number(((Date.now() - t0) / 1000).toFixed(2)),
      ports: { webPort, runnerPort, dbPort },
      origin: webBase,
      profileDir: opts.profileDir,
      browserProfileDir: opts.browserProfileDir,
      winUserProfileDir: process.platform === 'win32' ? winUserDir : null,
      seededSql: { qlnsInitialSql: seed.qlnsInitialSql, dkhSavedSql: seed.dkhSavedSql },
      personalPdf: { sha256: pdfSha, sizeBytes: pdfBuf.length, fileName: 'synthetic-h3-notes.pdf', docId: 'doc-h3-synthetic-pdf' },
      progress: { revision: settled.revision, sha256: settled.sha256 ?? null, summary: progressSummary },
      origDexie,
      runtimeFp,
      disposableSandboxVerified: { sandboxId: sb.sandboxId, docgiaRowCount: Number(execRes?.result?.rows?.[0]?.[0]) },
    };

    await fs.mkdir(path.dirname(opts.stateFile), { recursive: true });
    await fs.writeFile(opts.stateFile, `${JSON.stringify(state, null, 2)}\n`);
    console.log(`[PASS] PHASE_A_SEED origSha=${rtInfo.buildSha.slice(0, 8)} rev=${settled.revision} elapsed=${state.bootstrapElapsedSec}s node=${rtInfo.runtime?.nodeSource} mysql=${rtInfo.runtime?.mysqlSource} uuid=${runtimeFp.mysqlDatadir.serverUuid}`);
    return state;
  } catch (err) {
    err.message = `${err.message}\n--- PHASE A LAUNCHER LOG TAIL ---\n${getTail()}`;
    throw err;
  } finally {
    if (browserCtx) await browserCtx.close().catch(() => {});
    await stopLauncher(child);
    assert.equal(await waitForPortFree(webPort), true, `Port ${webPort} did not free after Phase A shutdown`);
    assert.equal(await waitForPortFree(runnerPort), true, `Port ${runnerPort} did not free after Phase A shutdown`);
    assert.equal(await waitForPortFree(dbPort), true, `Port ${dbPort} did not free after Phase A shutdown`);
  }
}

function assertRuntimeReused(before, after, label, runtimeMode) {
  if (runtimeMode === 'managed') {
    assert.ok(before.node && after.node, `${label}: missing managed node fingerprint`);
    assert.equal(after.node.sha256, before.node.sha256, `${label}: Node.js binary SHA-256 changed!`);
    assert.equal(after.node.sizeBytes, before.node.sizeBytes, `${label}: Node.js binary size changed!`);
    assert.equal(after.node.mtimeMs, before.node.mtimeMs, `${label}: Node.js binary mtime changed!`);
    assert.equal(after.node.realpath, before.node.realpath, `${label}: Node.js binary path changed!`);

    assert.ok(before.mysql && after.mysql, `${label}: missing managed mysql fingerprint`);
    assert.equal(after.mysql.sha256, before.mysql.sha256, `${label}: MySQL binary SHA-256 changed!`);
    assert.equal(after.mysql.sizeBytes, before.mysql.sizeBytes, `${label}: MySQL binary size changed!`);
    assert.equal(after.mysql.mtimeMs, before.mysql.mtimeMs, `${label}: MySQL binary mtime changed!`);
    assert.equal(after.mysql.realpath, before.mysql.realpath, `${label}: MySQL binary path changed!`);

    assert.equal(after.nodeTree.manifestSha256, before.nodeTree.manifestSha256, `${label}: runtime/node tree modified!`);
    assert.equal(after.nodeTree.fileCount, before.nodeTree.fileCount, `${label}: runtime/node file count changed!`);
    assert.equal(after.mysqlTree.manifestSha256, before.mysqlTree.manifestSha256, `${label}: runtime/mysql tree modified!`);
    assert.equal(after.mysqlTree.fileCount, before.mysqlTree.fileCount, `${label}: runtime/mysql file count changed!`);
    assert.equal(after.runtimeTree.partOrTmpFiles.length, 0, `${label}: unexpected partial download files in runtime/`);
    assert.equal(after.receiptSha256, before.receiptSha256, `${label}: setup-verified.json changed!`);
  }
  if (before.mysqlDatadir?.serverUuid) {
    assert.equal(
      after.mysqlDatadir?.serverUuid,
      before.mysqlDatadir.serverUuid,
      `${label}: MySQL auto.cnf server-uuid changed (datadir was re-initialized instead of reused!)`,
    );
  }
}

async function runPhaseUpgradeAndRollback(opts, pwChromium) {
  assert.notEqual(
    realpathSafe(opts.hotfixDir),
    realpathSafe(opts.origDir),
    'Hotfix app directory MUST be separate from original v1.0.0 app directory!',
  );
  const state = JSON.parse(await fs.readFile(opts.stateFile, 'utf8'));
  const { webPort, runnerPort, dbPort } = state.ports;
  const webBase = `http://127.0.0.1:${webPort}`;
  const qQlns7 = loadQlnsQ7();

  const homeDir = path.join(path.dirname(opts.profileDir), 'home-offline');
  await fs.mkdir(homeDir, { recursive: true });
  const winUserDir = opts.winUserProfileDir || state.winUserProfileDir || path.join(path.dirname(opts.profileDir), 'win-user');
  if (process.platform === 'win32') {
    await fs.mkdir(path.join(winUserDir, 'AppData', 'Local'), { recursive: true });
    await fs.mkdir(path.join(winUserDir, 'AppData', 'Roaming'), { recursive: true });
  }

  // Confirm active OS/kernel-level external network block BEFORE launching hotfix
  const netProbe = await assertExternalNetworkBlocked(opts.offlineVerifyMode, state.runtimeFp?.node?.binaryPath ?? null);
  console.log(`[PASS] OFFLINE_PROBE mode=${opts.offlineVerifyMode} kernelBlocked=${netProbe.kernelBlocked}`);

  const isNonRoot = typeof process.getuid === 'function' ? process.getuid() !== 0 : true;
  assert.equal(isNonRoot, true, 'Upgrade check must run under ordinary non-root user permissions');

  const runtimeTimeoutMs = process.platform === 'win32' ? 300_000 : 120_000;
  const healthTimeoutMs = process.platform === 'win32' ? 120_000 : 60_000;

  const report = {
    ok: false,
    verifiedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    ordinaryUserNonRoot: isNonRoot,
    runtimeMode: state.runtimeMode,
    sameOrigin: webBase,
    separateAppDirsVerified: true,
    origBuildSha: state.origBuildSha,
    hotfixBuildSha: null,
    offlineNetworkProbe: netProbe,
    seedSnapshot: {
      revision: state.progress.revision,
      sha256: state.progress.sha256,
      counts: state.progress.summary.counts,
      personalPdfSha256: state.personalPdf.sha256,
      mysqlServerUuid: state.runtimeFp.mysqlDatadir.serverUuid,
      nodeSha256: state.runtimeFp.node?.sha256 ?? null,
      mysqlSha256: state.runtimeFp.mysql?.sha256 ?? null,
      runtimeFileCount: state.runtimeFp.runtimeTree.fileCount,
    },
    checks: {},
    consoleErrors: [],
    pageErrors: [],
  };

  async function launchOfflineApp(appDir, label) {
    const env = buildIsolatedEnv({
      profileDir: opts.profileDir,
      winUserProfileDir: winUserDir,
      webPort,
      runnerPort,
      dbPort,
      allowSetupDownload: false, // FAIL CLOSED if installer ever tries to download!
      runtimeMode: state.runtimeMode,
      homeDir,
    });
    const spec = buildLauncherSpec(appDir, env, opts.offlineVerifyMode);
    const t0 = Date.now();
    const child = spawn(spec.command, spec.args, {
      cwd: appDir,
      env: spec.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: process.platform === 'win32',
    });
    const getTail = attachPipeDrain(child);
    try {
      const rtInfo = await waitForJson(
        `${webBase}/__dbstudio_runtime.json`,
        runtimeTimeoutMs,
        (j) => Boolean(j?.instanceToken && j?.runnerUrl),
        () => child.exitCode !== null,
      );
      const health = await waitForJson(
        `http://127.0.0.1:${runnerPort}/api/v1/health`,
        healthTimeoutMs,
        (j) => j?.status === 'ok' && j?.sandboxReady === true,
        () => child.exitCode !== null,
      );
      assert.equal(health.instanceToken, rtInfo.instanceToken);
      return { child, getTail, rtInfo, health, elapsedSec: Number(((Date.now() - t0) / 1000).toFixed(2)) };
    } catch (err) {
      await stopLauncher(child);
      err.message = `[${label}] ${err.message}\n--- LOG TAIL ---\n${getTail()}`;
      throw err;
    }
  }

  async function shutdownAndWait(child, label) {
    await stopLauncher(child);
    assert.equal(await waitForPortFree(webPort), true, `${label}: webPort ${webPort} stuck`);
    assert.equal(await waitForPortFree(runnerPort), true, `${label}: runnerPort ${runnerPort} stuck`);
    assert.equal(await waitForPortFree(dbPort), true, `${label}: dbPort ${dbPort} stuck`);
  }

  // ===== PHASE B1: Hotfix Offline Launch on Original v1.0.0 Profile =====
  let postUpgradeRevision = state.progress.revision;
  let postUpgradeTablesDigest = null;
  let b1 = null;
  let persistCtx = null;
  let freshBrowser = null;
  try {
    b1 = await launchOfflineApp(opts.hotfixDir, 'hotfix-upgrade');
    report.hotfixBuildSha = b1.rtInfo.buildSha;
    assert.equal(b1.rtInfo.version, '1.0.0');
    assert.equal(b1.rtInfo.storageSchemaVersion, 8);
    assert.equal(b1.rtInfo.backupSchemaVersion, 2);
    if (opts.expectedHotfixSha) {
      assert.equal(b1.rtInfo.buildSha, opts.expectedHotfixSha, `Hotfix buildSha mismatch: ${b1.rtInfo.buildSha}`);
    }
    assert.notEqual(b1.rtInfo.buildSha, state.origBuildSha, 'Hotfix buildSha MUST be distinct from original v1.0.0 buildSha');
    if (state.runtimeMode === 'managed') {
      assert.equal(b1.rtInfo.runtime?.nodeSource, 'managed');
      assert.equal(b1.rtInfo.runtime?.mysqlSource, 'managed');
    }
    assertNoRuntimeDownloadInLogs(b1.getTail(), 'hotfix-upgrade');

    const fpAfterUpgrade = await captureRuntimeFingerprints(opts.profileDir, dbPort, state.runtimeMode);
    assertRuntimeReused(state.runtimeFp, fpAfterUpgrade, 'hotfix-upgrade', state.runtimeMode);
    report.checks.runtime_reuse_and_no_download = {
      passed: true,
      elapsedSec: b1.elapsedSec,
      nodeSource: b1.rtInfo.runtime?.nodeSource,
      nodeVersion: b1.rtInfo.runtime?.nodeVersion,
      nodeBinarySha256Match: state.runtimeMode === 'managed' ? fpAfterUpgrade.node.sha256 === state.runtimeFp.node.sha256 : null,
      mysqlSource: b1.rtInfo.runtime?.mysqlSource,
      mysqlVersion: b1.health.mysqlVersion ?? b1.rtInfo.runtime?.mysqlVersion,
      mysqlBinarySha256Match: state.runtimeMode === 'managed' ? fpAfterUpgrade.mysql.sha256 === state.runtimeFp.mysql.sha256 : null,
      nodeTreeManifestMatch: state.runtimeMode === 'managed' ? fpAfterUpgrade.nodeTree.manifestSha256 === state.runtimeFp.nodeTree.manifestSha256 : null,
      mysqlTreeManifestMatch: state.runtimeMode === 'managed' ? fpAfterUpgrade.mysqlTree.manifestSha256 === state.runtimeFp.mysqlTree.manifestSha256 : null,
      runtimeTreeManifestMatch: fpAfterUpgrade.runtimeTree.manifestSha256 === state.runtimeFp.runtimeTree.manifestSha256,
      mysqlDatadirUuidReused: fpAfterUpgrade.mysqlDatadir.serverUuid,
      setupAcceptOmittedFailClosed: true,
      zeroPartOrTmpFiles: fpAfterUpgrade.runtimeTree.partOrTmpFiles.length === 0,
    };

    // Verify persisted progress & personal PDF via local server API
    const localHeaders = { 'X-DBStudio-Instance-Token': b1.rtInfo.instanceToken };
    const preUiProg = await fetch(`${webBase}/api/local/progress`, { headers: localHeaders }).then((r) => r.json());
    assert.equal(preUiProg.exists, true);
    assert.ok(preUiProg.revision >= state.progress.revision, `Revision regressed: ${preUiProg.revision} < ${state.progress.revision}`);
    const preUiSum = summarizeProgressTables(preUiProg.payload?.tables);
    assert.equal(preUiSum.theme, 'ivory-dark');
    assert.equal(preUiSum.sidebarPref, 'collapsed');
    assert.equal(preUiSum.cheatColumns, 1);
    assert.equal(preUiSum.qlnsDraftCode, state.seededSql.qlnsInitialSql);
    assert.equal(preUiSum.dkhDraftCode, state.seededSql.dkhSavedSql);
    assert.equal(preUiSum.dkhDraftBookmarked, true);
    assert.equal(preUiSum.mistakeWrongCount, 2);
    assert.equal(preUiSum.mistakeNote, 'Cần dùng NOT EXISTS với KHTN');
    assert.deepEqual(preUiSum.counts, state.progress.summary.counts);

    // Personal PDF binary verification (blob GET + inline view 403/200)
    const pdfRes = await fetch(`${webBase}/api/local/personal-docs/blobs/${state.personalPdf.sha256}`, { headers: localHeaders });
    assert.equal(pdfRes.status, 200);
    const pdfBytes = Buffer.from(await pdfRes.arrayBuffer());
    assert.equal(sha256Buffer(pdfBytes), state.personalPdf.sha256);
    assert.equal(pdfBytes.subarray(0, 5).toString('ascii'), '%PDF-');
    const viewUnauth = await fetch(`${webBase}/api/local/personal-docs/view/${state.personalPdf.sha256}`);
    assert.equal(viewUnauth.status, 403);
    const viewAuth = await fetch(`${webBase}/api/local/personal-docs/view/${state.personalPdf.sha256}?token=${encodeURIComponent(b1.rtInfo.instanceToken)}&name=synthetic-h3-notes.pdf`, { method: 'HEAD' });
    assert.equal(viewAuth.status, 200);
    assert.equal(viewAuth.headers.get('content-type'), 'application/pdf');

    report.checks.persisted_data_api_before_ui = {
      passed: true,
      revision: preUiProg.revision,
      counts: preUiSum.counts,
      personalPdfSha256Match: true,
      personalPdfInlineView200: true,
    };

    // Open SAME persistent browser profile on SAME origin http://127.0.0.1:<webPort>
    const launchOpts = { headless: true, viewport: { width: 1280, height: 800 } };
    if (opts.executablePath) launchOpts.executablePath = opts.executablePath;
    persistCtx = await pwChromium.launchPersistentContext(opts.browserProfileDir, launchOpts);
    const page = persistCtx.pages()[0] || (await persistCtx.newPage());
    page.on('pageerror', (e) => report.pageErrors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') report.consoleErrors.push(m.text()); });

    let gradeRequests = 0;
    page.on('request', (req) => {
      if (req.url().includes('/api/v1/sql/grade') && req.method() === 'POST') gradeRequests += 1;
    });

    await page.goto(`${webBase}/#/sql`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.monaco-editor .view-lines', { timeout: 25000 });
    await page.waitForSelector('text=Backend online', { timeout: 20000 });
    await waitRaf(page, 4);

    // Check theme, saved SQL, and all Dexie tables in live upgraded UI
    const domTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    assert.equal(domTheme, 'ivory-dark', `User theme setting lost after upgrade: ${domTheme}`);
    const loadedSql = await readSqlCode(page);
    assert.equal(loadedSql, state.seededSql.qlnsInitialSql, `Saved SQL for qlns-20252-q7 mismatch after upgrade`);
    const dx = await readDexieSummary(page);
    assert.equal(dx.counts.lessonProgress, 2);
    assert.equal(dx.counts.theoryDrafts, 1);
    assert.equal(dx.counts.sqlDrafts, 2);
    assert.equal(dx.counts.mistakeRecords, 1);
    assert.equal(dx.counts.mockExamSessions, 1);
    assert.equal(dx.counts.finalMockExamSessions, 1);
    assert.equal(dx.counts.sqlMockExamSessions, 1);
    assert.equal(dx.counts.sqlExamSubmissions, 1);
    assert.equal(dx.counts.sqlExamGradingResults, 1);
    assert.equal(dx.personalDocSha, state.personalPdf.sha256);

    report.checks.same_origin_browser_state = {
      passed: true,
      theme: domTheme,
      dexieCounts: dx.counts,
      qlnsSavedSqlExactMatch: true,
      personalDocShaMatch: true,
    };

    // Exercise real SQL sandbox execution (Run SQL) + both H1 UX fixes on qlns-20252-q7!
    await page.getByRole('button', { name: /Khởi tạo sandbox/i }).click();
    await page.waitForSelector('text=Sandbox ready', { timeout: 20000 });
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/execute') && r.request().method() === 'POST', { timeout: 20000 }),
      page.getByRole('button', { name: /^Run SQL$/i }).click(),
    ]);
    await page.waitForSelector('text=Execution success', { timeout: 15000 });

    // Grade wrong SQL -> verify H1-01 (no collapse, real wheel scroll) + H1-02 (close, space released, reopen 0 req, collapse/expand)
    const gradeBtn = page.getByRole('button', { name: /^Chấm bài$/i });
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/v1/sql/grade') && r.request().method() === 'POST', { timeout: 25000 }),
      gradeBtn.click(),
    ]);
    await page.waitForSelector('.sql-grade-panel:has-text("Chưa chính xác")', { timeout: 15000 });
    await waitRaf(page, 4);

    const measure = () =>
      page.evaluate(() => {
        const s = document.querySelector('.answer-pane-frame__scroll');
        const e = document.querySelector('.sql-editor-shell');
        const g = document.querySelector('.sql-grade-panel');
        return {
          scrollTop: s?.scrollTop ?? -1,
          scrollH: s?.scrollHeight ?? 0,
          clientH: s?.clientHeight ?? 0,
          maxScrollTop: s ? s.scrollHeight - s.clientHeight : 0,
          editorH: e ? Math.round(e.getBoundingClientRect().height * 10) / 10 : 0,
          flexShrink: e ? getComputedStyle(e).flexShrink : null,
          panelH: g ? Math.round(g.getBoundingClientRect().height * 10) / 10 : 0,
          panelState: g?.getAttribute('data-grade-panel-state') ?? null,
        };
      });

    const mFail = await measure();
    assert.ok(mFail.editorH >= 420, `Post-upgrade H1-01 fail: editorH=${mFail.editorH}`);
    assert.equal(mFail.flexShrink, '0');
    assert.ok(mFail.maxScrollTop > 180, `Post-upgrade H1-01 fail: maxScrollTop=${mFail.maxScrollTop}`);

    await page.evaluate(() => { document.querySelector('.answer-pane-frame__scroll').scrollTop = 0; });
    await waitRaf(page, 2);
    await wheelInRightPane(page, 380);
    const mDown = await measure();
    assert.ok(mDown.scrollTop >= 100, `Post-upgrade wheel down failed: ${mDown.scrollTop}`);
    await wheelInRightPane(page, -500);
    const mUp = await measure();
    assert.ok(mUp.scrollTop <= 5, `Post-upgrade wheel up failed: ${mUp.scrollTop}`);

    // Close -> space released -> SQL preserved -> reopen with 0 extra requests
    const reqBeforeClose = gradeRequests;
    await page.getByRole('button', { name: 'Đóng kết quả chấm bài' }).click();
    await waitRaf(page, 4);
    const mClosed = await measure();
    assert.equal(mClosed.panelState, null);
    assert.ok(mFail.scrollH - mClosed.scrollH >= mFail.panelH - 8, 'Post-upgrade close did not release panel height');
    assert.equal(await readSqlCode(page), state.seededSql.qlnsInitialSql);

    await page.getByRole('button', { name: 'Xem kết quả chấm bài' }).click();
    await waitRaf(page, 4);
    assert.equal(gradeRequests, reqBeforeClose, 'Post-upgrade reopen must not call grader API');
    assert.equal((await measure()).panelState, 'expanded');

    // Collapse & expand
    await page.getByRole('button', { name: 'Thu gọn kết quả chấm bài' }).click();
    await waitRaf(page, 3);
    assert.equal((await measure()).panelState, 'collapsed');
    await page.getByRole('button', { name: 'Mở rộng kết quả chấm bài' }).click();
    await waitRaf(page, 3);
    assert.equal((await measure()).panelState, 'expanded');

    // Close -> enter reference solution -> re-grade -> auto-reopen Chính xác
    await page.getByRole('button', { name: 'Đóng kết quả chấm bài' }).click();
    await waitRaf(page, 3);
    await setSqlCode(page, qQlns7.referenceSolution);
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/v1/sql/grade') && r.request().method() === 'POST', { timeout: 25000 }),
      gradeBtn.click(),
    ]);
    await page.waitForSelector('.sql-grade-panel:has-text("Chính xác")', { timeout: 15000 });
    await waitRaf(page, 4);

    // Wait for progress mirror to flush updated passing draft to disk
    const flushed = await waitForCondition(async () => {
      const p = await fetch(`${webBase}/api/local/progress`, { headers: localHeaders }).then((r) => r.json());
      const sum = summarizeProgressTables(p?.payload?.tables);
      return {
        ok: sum.qlnsDraftStatus === 'passed' && sum.qlnsDraftCode === qQlns7.referenceSolution,
        rev: p?.revision,
        status: sum.qlnsDraftStatus,
        rec: p,
        sum,
      };
    }, 15000, 'post-upgrade progress mirror flush');
    postUpgradeRevision = flushed.rec.revision;
    postUpgradeTablesDigest = flushed.sum.tablesDigest;

    report.checks.post_upgrade_sql_and_h1_ux = {
      passed: true,
      questionId: 'qlns-20252-q7',
      editorH: mFail.editorH,
      maxScrollTop: mFail.maxScrollTop,
      releasedPxOnClose: mFail.scrollH - mClosed.scrollH,
      reopenZeroRequests: true,
      collapseExpandVerified: true,
      regradeAutoReopenPassed: true,
      flushedRevision: postUpgradeRevision,
    };

    await persistCtx.close();
    persistCtx = null;

    // Fresh ephemeral browser context auto-restore from disk verification
    const fbOpts = { headless: true };
    if (opts.executablePath) fbOpts.executablePath = opts.executablePath;
    freshBrowser = await pwChromium.launch(fbOpts);
    const fCtx = await freshBrowser.newContext({ viewport: { width: 1280, height: 800 } });
    const fPage = await fCtx.newPage();
    await fPage.goto(`${webBase}/#/sql`, { waitUntil: 'networkidle' });
    await waitForCondition(async () => {
      const t = await fPage.evaluate(() => document.documentElement.getAttribute('data-theme'));
      const fdx = await readDexieSummary(fPage).catch(() => null);
      return { ok: t === 'ivory-dark' && fdx?.qlnsStatus === 'passed' && fdx?.counts?.sqlExamSubmissions === 1, t, status: fdx?.qlnsStatus };
    }, 20000, 'fresh browser auto-restore on upgraded hotfix');
    await fCtx.close();
    await freshBrowser.close();
    freshBrowser = null;
    report.checks.fresh_browser_disk_autorestore = { passed: true };

    console.log(`[PASS] PHASE_B1_UPGRADE hotfixSha=${b1.rtInfo.buildSha.slice(0, 8)} rev=${postUpgradeRevision} elapsed=${b1.elapsedSec}s`);
  } finally {
    if (persistCtx) await persistCtx.close().catch(() => {});
    if (freshBrowser) await freshBrowser.close().catch(() => {});
    if (b1) await shutdownAndWait(b1.child, 'hotfix-upgrade');
  }

  // ===== PHASE B2: Hotfix Offline Restart Persistence =====
  let b2 = null;
  try {
    b2 = await launchOfflineApp(opts.hotfixDir, 'hotfix-restart');
    assertNoRuntimeDownloadInLogs(b2.getTail(), 'hotfix-restart');
    const fpRestart = await captureRuntimeFingerprints(opts.profileDir, dbPort, state.runtimeMode);
    assertRuntimeReused(state.runtimeFp, fpRestart, 'hotfix-restart', state.runtimeMode);

    const headers2 = { 'X-DBStudio-Instance-Token': b2.rtInfo.instanceToken };
    const p2 = await fetch(`${webBase}/api/local/progress`, { headers: headers2 }).then((r) => r.json());
    assert.ok(p2.revision >= postUpgradeRevision, `Restart revision regressed: ${p2.revision} < ${postUpgradeRevision}`);
    const s2 = summarizeProgressTables(p2.payload?.tables);
    assert.equal(s2.tablesDigest, postUpgradeTablesDigest, 'Restart tablesDigest mismatch!');
    assert.equal(s2.theme, 'ivory-dark');
    assert.equal(s2.qlnsDraftStatus, 'passed');
    assert.equal(s2.dkhDraftCode, state.seededSql.dkhSavedSql);
    const pdf2 = Buffer.from(await (await fetch(`${webBase}/api/local/personal-docs/blobs/${state.personalPdf.sha256}`, { headers: headers2 })).arrayBuffer());
    assert.equal(sha256Buffer(pdf2), state.personalPdf.sha256);

    report.checks.hotfix_clean_shutdown_and_restart = {
      passed: true,
      elapsedSec: b2.elapsedSec,
      revision: p2.revision,
      tablesDigestMatch: true,
      personalPdfSha256Match: true,
      runtimeStillIdentical: true,
    };
    console.log(`[PASS] PHASE_B2_RESTART rev=${p2.revision} elapsed=${b2.elapsedSec}s`);
  } finally {
    if (b2) await shutdownAndWait(b2.child, 'hotfix-restart');
  }

  // ===== PHASE C: Safe Rollback to Original v1.0.0 Using Preserved Profile =====
  let c1 = null;
  let rbBrowser = null;
  try {
    c1 = await launchOfflineApp(opts.origDir, 'rollback-original-v1.0.0');
    assert.equal(c1.rtInfo.buildSha, state.origBuildSha, `Rollback buildSha mismatch: ${c1.rtInfo.buildSha}`);
    assertNoRuntimeDownloadInLogs(c1.getTail(), 'rollback-original-v1.0.0');
    const fpRollback = await captureRuntimeFingerprints(opts.profileDir, dbPort, state.runtimeMode);
    assertRuntimeReused(state.runtimeFp, fpRollback, 'rollback-original-v1.0.0', state.runtimeMode);

    const headersC = { 'X-DBStudio-Instance-Token': c1.rtInfo.instanceToken };
    const pC = await fetch(`${webBase}/api/local/progress`, { headers: headersC }).then((r) => r.json());
    assert.ok(pC.revision >= postUpgradeRevision, `Rollback revision regressed: ${pC.revision} < ${postUpgradeRevision}`);
    const sC = summarizeProgressTables(pC.payload?.tables);
    assert.equal(sC.tablesDigest, postUpgradeTablesDigest, 'Rollback tablesDigest mismatch!');
    assert.equal(sC.theme, 'ivory-dark');
    assert.equal(sC.qlnsDraftCode, qQlns7.referenceSolution);
    assert.equal(sC.dkhDraftCode, state.seededSql.dkhSavedSql);
    const pdfC = Buffer.from(await (await fetch(`${webBase}/api/local/personal-docs/blobs/${state.personalPdf.sha256}`, { headers: headersC })).arrayBuffer());
    assert.equal(sha256Buffer(pdfC), state.personalPdf.sha256);

    // Confirm SQL grading API still works on rolled-back original v1.0.0
    const sessC = await fetch(`http://127.0.0.1:${runnerPort}/api/v1/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DBStudio-Client': 'db-studio-web' },
      body: '{}',
    }).then((r) => r.json());
    const gradeC = await fetch(`http://127.0.0.1:${runnerPort}/api/v1/sql/grade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DBStudio-Session': sessC.sessionToken },
      body: JSON.stringify({ questionId: 'qlns-20252-q7', sql: qQlns7.referenceSolution }),
    }).then((r) => r.json());
    assert.equal(gradeC.passed, true, 'Rollback SQL grading failed');

    // Confirm original v1.0.0 UI opens cleanly with preserved data
    const rbOpts = { headless: true };
    if (opts.executablePath) rbOpts.executablePath = opts.executablePath;
    rbBrowser = await pwChromium.launch(rbOpts);
    const rbCtx = await rbBrowser.newContext({ viewport: { width: 1280, height: 800 } });
    const rbPage = await rbCtx.newPage();
    const rbPageErrors = [];
    rbPage.on('pageerror', (e) => rbPageErrors.push(String(e)));
    await rbPage.goto(`${webBase}/#/sql`, { waitUntil: 'networkidle' });
    await waitForCondition(async () => {
      const t = await rbPage.evaluate(() => document.documentElement.getAttribute('data-theme'));
      const dxC = await readDexieSummary(rbPage).catch(() => null);
      return { ok: t === 'ivory-dark' && dxC?.qlnsCode === qQlns7.referenceSolution, t };
    }, 20000, 'rollback original v1.0.0 UI load');
    assert.equal(rbPageErrors.length, 0, `Rollback UI page errors: ${rbPageErrors.join('; ')}`);
    await rbCtx.close();
    await rbBrowser.close();
    rbBrowser = null;

    report.checks.safe_rollback_to_original_v100 = {
      passed: true,
      elapsedSec: c1.elapsedSec,
      buildSha: c1.rtInfo.buildSha,
      revision: pC.revision,
      tablesDigestMatch: true,
      personalPdfSha256Match: true,
      sqlGradingPassed: true,
      runtimeStillIdentical: true,
      limitations: [
        'Rolling back to the original v1.0.0 package restores the pre-fix UI (H1-01 editor shrink/scroll lock and lack of H1-02 dismiss/collapse/reopen controls).',
        'All persistent user data, learning progress, SQL drafts (including post-upgrade passing drafts), personal PDF blobs, and managed Node.js/MySQL runtimes remain forward/backward compatible because storageSchemaVersion (8) and backupSchemaVersion (2) are unchanged.',
      ],
    };
    console.log(`[PASS] PHASE_C_ROLLBACK origSha=${c1.rtInfo.buildSha.slice(0, 8)} rev=${pC.revision} elapsed=${c1.elapsedSec}s`);
  } finally {
    if (rbBrowser) await rbBrowser.close().catch(() => {});
    if (c1) await shutdownAndWait(c1.child, 'rollback-original-v1.0.0');
  }

  report.ok = report.pageErrors.length === 0 && report.consoleErrors.length === 0;
  if (opts.reportJson) {
    await fs.mkdir(path.dirname(opts.reportJson), { recursive: true });
    await fs.writeFile(opts.reportJson, `${JSON.stringify(report, null, 2)}\n`);
  }
  assert.equal(report.ok, true, `Unexpected browser errors: console=${report.consoleErrors.length}, page=${report.pageErrors.length}`);
  console.log(`UPGRADE + ROLLBACK VERIFICATION PASS [${process.platform}/${process.arch}]`);
  return report;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const pwLoaded = await loadPlaywright(opts.pwModule);
  const pwChromium = pwLoaded.chromium ?? pwLoaded.default?.chromium;
  assert.ok(pwChromium, 'Playwright chromium not found');

  if (opts.phase === 'seed' || opts.phase === 'all') {
    await runPhaseSeed(opts, pwChromium);
  }
  if (opts.phase === 'upgrade-and-rollback' || opts.phase === 'all') {
    await runPhaseUpgradeAndRollback(opts, pwChromium);
  }
}

main().catch((err) => {
  console.error('UPGRADE VERIFY FAILED:', err);
  process.exit(1);
});
