import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { resolveUserDataHome } from './user-data-paths.mjs';

function isModuleEntrypoint() {
  try {
    if (!process.argv[1]) return false;
    return fsSync.realpathSync(process.argv[1]) === fsSync.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

export class TerminalLauncherError extends Error {
  constructor(message, { code = null, exitCode = null, signal = null, launcherOutput = '' } = {}) {
    super(message);
    this.name = 'TerminalLauncherError';
    this.terminal = true;
    this.code = code;
    this.exitCode = exitCode;
    this.signal = signal;
    this.launcherOutput = launcherOutput;
  }
}

export function sanitizeLauncherOutput(text) {
  if (text == null) return '';
  return String(text)
    .replace(/(https?:\/\/)([^:@\s/]+:[^@\s/]+)@/gi, '$1[REDACTED]@')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
    .replace(/\b(_authToken|password|secret|token|authorization)\s*([:=])\s*([^\s'"]+|'[^']*'|"[^"]*")/gi, '$1$2[REDACTED]')
    .replace(/\b(npm_[A-Za-z0-9]{10,}|gh[a-z]_[A-Za-z0-9_]{10,})\b/g, '[REDACTED]');
}

export function normalizeWindowsEnv(baseEnv, extraEnv = {}, platform = process.platform) {
  if (platform !== 'win32') {
    return { ...baseEnv, ...extraEnv };
  }
  const result = {};
  const keyMap = new Map();
  for (const source of [baseEnv, extraEnv]) {
    if (!source) continue;
    for (const [rawKey, value] of Object.entries(source)) {
      const lower = rawKey.toLowerCase();
      const targetKey = lower === 'path' ? 'Path' : rawKey;
      const prevKey = keyMap.get(lower);
      if (prevKey && prevKey !== targetKey) {
        delete result[prevKey];
      }
      keyMap.set(lower, targetKey);
      result[targetKey] = value;
    }
  }
  return result;
}

function parseArgs(argv) {
  let releaseDir = process.env.DBSTUDIO_TEST_RELEASE_DIR || '';
  let reportJson = '';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--release-dir' && argv[i + 1]) {
      releaseDir = argv[i + 1];
      i += 1;
    } else if (arg === '--report-json' && argv[i + 1]) {
      reportJson = argv[i + 1];
      i += 1;
    }
  }
  if (!releaseDir) {
    throw new Error(
      'Cách dùng: node scripts/verify-unpacked-runtime.mjs --release-dir <path> [--report-json <path>]',
    );
  }
  return { releaseDir: path.resolve(releaseDir), reportJson: reportJson ? path.resolve(reportJson) : '' };
}

async function getUnusedPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function arePortsClosed(ports) {
  for (const port of ports) {
    const server = net.createServer();
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', resolve);
      });
    } catch (err) {
      if (err && err.code === 'EADDRINUSE') return false;
      throw err;
    } finally {
      server.close();
    }
  }
  return true;
}

export async function waitFor(checkFn, timeoutMs = 45_000, intervalMs = 200, label = 'condition', { abortPromise } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await checkFn();
      if (value) return value;
    } catch (err) {
      if (err?.terminal === true) {
        throw err;
      }
      lastError = err;
    }
    if (abortPromise) {
      await Promise.race([delay(intervalMs), abortPromise]);
    } else {
      await delay(intervalMs);
    }
  }
  throw new Error(
    `Timed out waiting for ${label} after ${timeoutMs}ms${lastError ? ` (${lastError.message})` : ''}`,
  );
}

export function spawnLauncherProcess(releaseDir, extraEnv, { omitDataHome = false } = {}) {
  const env = normalizeWindowsEnv(process.env, {
    DBSTUDIO_NO_BROWSER: '1',
    ...extraEnv,
  });
  if (omitDataHome) {
    delete env.DBSTUDIO_DATA_HOME;
  }
  let command;
  let args;
  if (process.platform === 'win32') {
    command = 'powershell.exe';
    args = [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      path.join(releaseDir, 'scripts', 'windows-platform.ps1'),
      'Launch',
    ];
  } else if (process.platform === 'darwin') {
    command = './START-DB-STUDIO.command';
    args = [];
  } else {
    command = './START-DB-STUDIO.sh';
    args = [];
  }

  const child = spawn(command, args, {
    cwd: releaseDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr?.on('data', (chunk) => {
    stderr += chunk.toString();
  });

  let spawnError = null;
  let exitInfo = null;
  const done = new Promise((resolve) => {
    child.once('error', (err) => {
      spawnError = err;
      resolve({ code: 1, signal: null, error: err.message });
    });
    child.once('close', (code, signal) => {
      exitInfo = { code, signal };
      resolve({ code, signal, error: null });
    });
  });

  return {
    child,
    done,
    getTerminalState: () => {
      if (spawnError) return { kind: 'spawn_error', error: spawnError };
      if (exitInfo) {
        if (exitInfo.signal) return { kind: 'signal', signal: exitInfo.signal };
        return { kind: 'exit', code: exitInfo.code };
      }
      if (child.signalCode) return { kind: 'signal', signal: child.signalCode };
      if (child.exitCode !== null) return { kind: 'exit', code: child.exitCode };
      return null;
    },
    output: () => sanitizeLauncherOutput(`${stdout}\n${stderr}`),
  };
}

export async function stopLauncherProcess(proc, portsToVerify = []) {
  if (!proc) return;
  const raceTimeout = delay(20_000).then(() => 'timeout');
  if (proc.child.exitCode === null && proc.child.signalCode === null) {
    if (process.platform === 'win32') {
      if (proc.child.pid) {
        try {
          execFileSync('taskkill', ['/PID', String(proc.child.pid), '/T', '/F'], {
            stdio: 'ignore',
            timeout: 10_000,
          });
        } catch {
          try {
            proc.child.kill();
          } catch {
            // Best-effort fallback
          }
        }
      } else {
        proc.child.kill();
      }
    } else {
      proc.child.kill('SIGINT');
    }
  }
  const exited = await Promise.race([proc.done, raceTimeout]);
  if (exited === 'timeout' && proc.child.exitCode === null) {
    proc.child.kill('SIGKILL');
    await proc.done;
  }
  if (portsToVerify.length > 0) {
    await waitFor(() => arePortsClosed(portsToVerify), 15_000, 150, `ports ${portsToVerify.join(',')} to close`);
  }
}

export async function startAndWaitForReady(
  releaseDir,
  osEnv,
  {
    webPort,
    runnerPort,
    dbPort,
    preview = false,
    spawnImpl = spawnLauncherProcess,
    timeoutMs = 55_000,
    intervalMs = 250,
  },
) {
  const proc = spawnImpl(
    releaseDir,
    {
      ...osEnv,
      DBSTUDIO_WEB_PORT: String(webPort),
      DBSTUDIO_RUNNER_PORT: String(runnerPort),
      DB_PORT: String(dbPort),
      ...(preview ? { DBSTUDIO_PREVIEW: '1' } : {}),
    },
    { omitDataHome: true },
  );

  const runtimeUrl = `http://127.0.0.1:${webPort}/__dbstudio_runtime.json`;
  const healthUrl = `http://127.0.0.1:${runnerPort}/api/v1/health`;

  try {
    const ready = await waitFor(
      async () => {
        const term = proc.getTerminalState?.() ?? (
          proc.child.signalCode
            ? { kind: 'signal', signal: proc.child.signalCode }
            : proc.child.exitCode !== null
              ? { kind: 'exit', code: proc.child.exitCode }
              : null
        );
        if (term) {
          const launcherOutput = sanitizeLauncherOutput(proc.output?.() ?? '');
          const detail = term.kind === 'spawn_error'
            ? `spawn error (${term.error?.code || term.error?.message || 'unknown'})`
            : term.kind === 'signal'
              ? `signal (${term.signal})`
              : `exit code (${term.code})`;
          throw new TerminalLauncherError(
            `Launcher terminated prematurely with ${detail}:\n${launcherOutput}`,
            {
              code: term.error?.code ?? null,
              exitCode: term.kind === 'exit' ? term.code : null,
              signal: term.kind === 'signal' ? term.signal : null,
              launcherOutput,
            },
          );
        }
        const [rRes, hRes] = await Promise.all([
          fetch(runtimeUrl, { cache: 'no-store' }),
          fetch(healthUrl, { cache: 'no-store' }),
        ]);
        if (!rRes.ok || !hRes.ok) return null;
        const [runtimeJson, healthJson] = await Promise.all([rRes.json(), hRes.json()]);
        if (!runtimeJson?.instanceToken || healthJson?.mysqlAvailable !== true) return null;
        return { runtimeJson, healthJson };
      },
      timeoutMs,
      intervalMs,
      `launcher ready at :${webPort}/:${runnerPort}`,
      { abortPromise: proc.done },
    );

    return { proc, ...ready };
  } catch (err) {
    try {
      await stopLauncherProcess(proc, [webPort, runnerPort, dbPort]);
    } catch {
      // Best-effort cleanup
    }
    throw err;
  }
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

function getWindowsLauncherVersionCheck(releaseDir) {
  if (process.platform !== 'win32') return null;
  const cmdExists = execFileSync('where.exe', ['node.exe'], { encoding: 'utf8' }).trim();
  assert.ok(cmdExists);
  return fs.stat(path.join(releaseDir, 'START-DB-STUDIO.cmd')).then(() => true);
}

async function main() {
  const { releaseDir, reportJson } = parseArgs(process.argv.slice(2));
  await getWindowsLauncherVersionCheck(releaseDir);

  const tmpRoot = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'dbstudio-runtime-verify-'));
  const fakeOsHome = path.join(tmpRoot, 'os-home');
  const fakeLocalAppData = path.join(fakeOsHome, 'AppData', 'Local');
  const fakeXdgDataHome = path.join(fakeOsHome, '.local', 'share');
  await fs.mkdir(fakeLocalAppData, { recursive: true });
  await fs.mkdir(fakeXdgDataHome, { recursive: true });

  const isolatedOsEnv = {
    HOME: fakeOsHome,
    USERPROFILE: fakeOsHome,
    LOCALAPPDATA: fakeLocalAppData,
    XDG_DATA_HOME: fakeXdgDataHome,
  };
  const resolvedPrimaryHome = resolveUserDataHome({ env: isolatedOsEnv, homeDir: fakeOsHome });
  const resolvedPreviewHome = resolveUserDataHome({
    env: { ...isolatedOsEnv, DBSTUDIO_PREVIEW: '1' },
    homeDir: fakeOsHome,
  });
  assert.ok(resolvedPrimaryHome.startsWith(`${tmpRoot}${path.sep}`), `Unsafe path: ${resolvedPrimaryHome}`);
  assert.ok(resolvedPreviewHome.startsWith(`${tmpRoot}${path.sep}`), `Unsafe path: ${resolvedPreviewHome}`);
  assert.notEqual(resolvedPrimaryHome, resolvedPreviewHome);

  const activeLaunchers = [];
  const checks = [];
  const recordCheck = (name, details = {}) => {
    checks.push({ name, passed: true, ...details });
  };

  let mysqlVersion = 'unknown';

  try {
    // 1. Launch primary unpacked RC on clean unused ports + isolated OS home
    const webPort = await getUnusedPort();
    const runnerPort = await getUnusedPort();
    const dbPort = await getUnusedPort();

    const primary = await startAndWaitForReady(releaseDir, isolatedOsEnv, {
      webPort,
      runnerPort,
      dbPort,
      preview: false,
    });
    activeLaunchers.push({ proc: primary.proc, ports: [webPort, runnerPort, dbPort] });

    const { runtimeJson, healthJson } = primary;
    mysqlVersion = String(healthJson.mysqlVersion || 'unknown');

    assert.equal(runtimeJson.version, '1.0.0');
    assert.equal(runtimeJson.contentVersion, 'real-exam-mastery-278');
    assert.equal(runtimeJson.storageSchemaVersion, 8);
    assert.equal(runtimeJson.backupSchemaVersion, 2);
    assert.equal(runtimeJson.previewMode, false);
    assert.ok(typeof runtimeJson.instanceToken === 'string' && runtimeJson.instanceToken.length >= 16);
    assert.equal(healthJson.service, 'db-studio-sql-runner');
    assert.equal(healthJson.mysqlAvailable, true);
    assert.equal(healthJson.sandboxReady, true);
    assert.equal(healthJson.instanceToken, runtimeJson.instanceToken);
    assert.equal(healthJson.buildSha, runtimeJson.buildSha);
    assert.equal(healthJson.dbPort, dbPort);
    recordCheck('runtime_identity', {
      version: runtimeJson.version,
      buildSha: runtimeJson.buildSha,
      contentVersion: runtimeJson.contentVersion,
      storageSchemaVersion: runtimeJson.storageSchemaVersion,
      dbPort: healthJson.dbPort,
      sandboxReady: healthJson.sandboxReady,
      mysqlVersion,
    });

    const webBase = `http://127.0.0.1:${webPort}`;
    const runnerBase = `http://127.0.0.1:${runnerPort}`;
    const localHeaders = { 'X-DBStudio-Instance-Token': runtimeJson.instanceToken };

    // 2. Web shell, bundled PDFs & visuals
    const indexRes = await fetch(`${webBase}/`);
    assert.equal(indexRes.status, 200);
    const indexHtml = await indexRes.text();
    assert.match(indexHtml, /<title>.*DB Studio/i);

    const docsManifest = JSON.parse(
      await fs.readFile(path.join(releaseDir, 'bundled-docs', 'manifest.json'), 'utf8'),
    );
    const firstDocId = docsManifest.entries[0]?.materialId || 'exam-khang-gk';
    const docRes = await fetch(`${webBase}/bundled-docs/${encodeURIComponent(firstDocId)}`);
    assert.equal(docRes.status, 200);
    assert.match(docRes.headers.get('content-type') || '', /application\/pdf/);
    const docBuf = Buffer.from(await docRes.arrayBuffer());
    assert.equal(docBuf.subarray(0, 4).toString('ascii'), '%PDF');

    const badDocRes = await fetch(`${webBase}/bundled-docs/does-not-exist-xyz`);
    assert.equal(badDocRes.status, 404);

    const visManifest = JSON.parse(
      await fs.readFile(path.join(releaseDir, 'bundled-docs', 'visuals', 'manifest.json'), 'utf8'),
    );
    const firstVisId = visManifest.entries[0]?.assetId || 'vis-er-khachhang-hoadon';
    const svgRes = await fetch(`${webBase}/bundled-docs/visuals/reconstructed/${encodeURIComponent(firstVisId)}`);
    assert.equal(svgRes.status, 200);
    assert.match(svgRes.headers.get('content-type') || '', /image\/svg\+xml/);
    recordCheck('web_and_bundled_docs', { firstDocId, pdfBytes: docBuf.length, firstVisId });

    // 3. Real MySQL 8.4 runner & grading
    const sessionRes = await fetchJson(`${runnerBase}/api/v1/session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-DBStudio-Client': 'db-studio-test',
      },
      body: JSON.stringify({}),
    });
    assert.equal(sessionRes.status, 200);
    const sessionToken = sessionRes.json?.sessionToken;
    assert.ok(typeof sessionToken === 'string' && sessionToken.length > 0);

    const sessionHeaders = {
      'X-DBStudio-Session': sessionToken,
    };
    const jsonAuthHeaders = {
      'Content-Type': 'application/json',
      ...sessionHeaders,
    };

    const capsRes = await fetchJson(`${runnerBase}/api/v1/capabilities`, { headers: sessionHeaders });
    assert.equal(capsRes.status, 200);
    const datasetId = capsRes.json?.datasets?.[0]?.id;
    assert.ok(typeof datasetId === 'string' && datasetId.length > 0);

    const createSbxRes = await fetchJson(`${runnerBase}/api/v1/sandboxes`, {
      method: 'POST',
      headers: jsonAuthHeaders,
      body: JSON.stringify({ datasetId }),
    });
    assert.equal(createSbxRes.status, 201);
    const { sandboxId, sandboxToken } = createSbxRes.json;
    assert.ok(sandboxId && sandboxToken);

    const execRes = await fetchJson(`${runnerBase}/api/v1/sandboxes/${encodeURIComponent(sandboxId)}/execute`, {
      method: 'POST',
      headers: { ...jsonAuthHeaders, 'X-Sandbox-Token': sandboxToken },
      body: JSON.stringify({ sql: 'SELECT 1 AS ok;', mode: 'single' }),
    });
    assert.equal(execRes.status, 200);
    assert.equal(execRes.json?.result?.kind, 'result_set');
    assert.equal(String(execRes.json?.result?.rows?.[0]?.[0]), '1');

    const delSbxRes = await fetchJson(`${runnerBase}/api/v1/sandboxes/${encodeURIComponent(sandboxId)}`, {
      method: 'DELETE',
      headers: { ...sessionHeaders, 'X-Sandbox-Token': sandboxToken },
    });
    assert.equal(delSbxRes.status, 200);

    const egeQuestions = JSON.parse(
      await fs.readFile(path.join(releaseDir, 'data', 'sql', 'exam-grade-easy.json'), 'utf8'),
    );
    const firstQuestion = egeQuestions.find((q) => q.id === 'lab-ege-a1') || egeQuestions[0];
    assert.ok(firstQuestion?.id && firstQuestion?.referenceSolution);

    const gradeRes = await fetchJson(`${runnerBase}/api/v1/sql/grade`, {
      method: 'POST',
      headers: jsonAuthHeaders,
      body: JSON.stringify({
        questionId: firstQuestion.id,
        sql: firstQuestion.referenceSolution,
      }),
    });
    assert.equal(gradeRes.status, 200);
    assert.equal(gradeRes.json?.passed, true);
    assert.ok(gradeRes.json?.earnedPoints > 0);
    recordCheck('mysql_sandbox_and_grading', {
      datasetId,
      gradedQuestionId: firstQuestion.id,
      passedTestCases: gradeRes.json?.passedTestCases,
      totalTestCases: gradeRes.json?.totalTestCases,
    });

    // 4. Progress revision control & conflict safety
    const progInitial = await fetchJson(`${webBase}/api/local/progress`, { headers: localHeaders });
    assert.equal(progInitial.status, 200);
    assert.equal(progInitial.json?.exists, false);

    const payload1 = {
      schemaVersion: 2,
      contentVersion: 'real-exam-mastery-278',
      exportedAt: Date.now(),
      tables: {
        questionDrafts: [
          {
            questionId: 'final-syn-num-01',
            questionType: 'single_choice',
            answerText: 'opt-verified-1',
            answerContractVersion: 2,
            updatedAt: Date.now(),
          },
        ],
        preferences: [],
      },
    };
    const putRev1 = await fetchJson(`${webBase}/api/local/progress`, {
      method: 'PUT',
      headers: {
        ...localHeaders,
        'Content-Type': 'application/json',
        'X-DBStudio-Expected-Revision': '0',
      },
      body: JSON.stringify(payload1),
    });
    assert.equal(putRev1.status, 200);
    assert.equal(putRev1.json?.revision, 1);

    const stalePut = await fetchJson(`${webBase}/api/local/progress`, {
      method: 'PUT',
      headers: {
        ...localHeaders,
        'Content-Type': 'application/json',
        'X-DBStudio-Expected-Revision': '0',
      },
      body: JSON.stringify(payload1),
    });
    assert.equal(stalePut.status, 409);
    assert.equal(stalePut.json?.code, 'ERR_STALE_REVISION');

    const emptyPut = await fetchJson(`${webBase}/api/local/progress`, {
      method: 'PUT',
      headers: {
        ...localHeaders,
        'Content-Type': 'application/json',
        'X-DBStudio-Expected-Revision': '1',
      },
      body: JSON.stringify({
        schemaVersion: 2,
        contentVersion: 'real-exam-mastery-278',
        tables: { questionDrafts: [], preferences: [] },
      }),
    });
    assert.equal(emptyPut.status, 409);
    assert.equal(emptyPut.json?.code, 'ERR_EMPTY_OVERWRITE_REFUSED');

    const payload2 = {
      ...payload1,
      tables: {
        ...payload1.tables,
        questionDrafts: [
          ...payload1.tables.questionDrafts,
          {
            questionId: 'real-ck-20252-q1',
            questionType: 'single_choice',
            answerText: 'opt-b',
            answerContractVersion: 2,
            updatedAt: Date.now(),
          },
        ],
      },
    };
    const putRev2 = await fetchJson(`${webBase}/api/local/progress`, {
      method: 'PUT',
      headers: {
        ...localHeaders,
        'Content-Type': 'application/json',
        'X-DBStudio-Expected-Revision': '1',
      },
      body: JSON.stringify(payload2),
    });
    assert.equal(putRev2.status, 200);
    assert.equal(putRev2.json?.revision, 2);
    recordCheck('progress_revision_and_conflict_safety', { revision: putRev2.json.revision });

    // 5. Personal docs disk blob PUT / HEAD / GET / DELETE & persistent blob
    const samplePdf = Buffer.from('%PDF-1.4\n% DB Studio synthetic runtime test blob\n1 0 obj <<>> endobj\n%%EOF\n', 'utf8');
    const sampleSha = crypto.createHash('sha256').update(samplePdf).digest('hex');
    const blobUrl = `${webBase}/api/local/personal-docs/blobs/${sampleSha}`;

    const putBlob = await fetchJson(blobUrl, {
      method: 'PUT',
      headers: { ...localHeaders, 'Content-Type': 'application/octet-stream' },
      body: samplePdf,
    });
    assert.equal(putBlob.status, 200);
    assert.equal(putBlob.json?.sha256, sampleSha);

    const headBlob = await fetch(blobUrl, { method: 'HEAD', headers: localHeaders });
    assert.equal(headBlob.status, 200);
    assert.equal(Number(headBlob.headers.get('content-length')), samplePdf.length);

    const getBlob = await fetch(blobUrl, { headers: localHeaders });
    assert.equal(getBlob.status, 200);
    const fetchedBuf = Buffer.from(await getBlob.arrayBuffer());
    assert.equal(crypto.createHash('sha256').update(fetchedBuf).digest('hex'), sampleSha);

    const delBlob = await fetchJson(blobUrl, { method: 'DELETE', headers: localHeaders });
    assert.equal(delBlob.status, 200);

    const headAfterDelete = await fetch(blobUrl, { method: 'HEAD', headers: localHeaders });
    assert.equal(headAfterDelete.status, 404);

    // Re-upload persistent test blob for inline PDF view & cross-port verification
    const rePutBlob = await fetchJson(blobUrl, {
      method: 'PUT',
      headers: { ...localHeaders, 'Content-Type': 'application/octet-stream' },
      body: samplePdf,
    });
    assert.equal(rePutBlob.status, 200);

    // Inline HTTP view endpoint check (403 without token; 200 HEAD + 206 Range with token)
    const viewBase = `${webBase}/api/local/personal-docs/view/${sampleSha}`;
    const viewNoToken = await fetch(viewBase);
    assert.equal(viewNoToken.status, 403);

    const viewAuthUrl = `${viewBase}?token=${encodeURIComponent(runtimeJson.instanceToken)}&name=sample.pdf`;
    const viewHead = await fetch(viewAuthUrl, { method: 'HEAD' });
    assert.equal(viewHead.status, 200);
    assert.equal(viewHead.headers.get('content-type'), 'application/pdf');
    assert.match(viewHead.headers.get('content-disposition') || '', /^inline/i);
    assert.equal(viewHead.headers.get('accept-ranges'), 'bytes');

    const viewRange = await fetch(viewAuthUrl, { headers: { Range: 'bytes=0-15' } });
    assert.equal(viewRange.status, 206);
    assert.equal(viewRange.headers.get('content-type'), 'application/pdf');
    assert.equal(viewRange.headers.get('content-range'), `bytes 0-15/${samplePdf.length}`);
    recordCheck('personal_doc_disk_blobs', { sha256: sampleSha, bytes: samplePdf.length, inlinePdfView: true });

    // 5b. Controlled SQL Runner recovery check (POSIX lsof)
    if (process.platform !== 'win32') {
      let runnerPid = 0;
      try {
        const rawPid = execFileSync('lsof', ['-tiTCP:' + String(runnerPort), '-sTCP:LISTEN'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
        const firstPid = Number(rawPid.split(/\s+/)[0]);
        if (Number.isInteger(firstPid) && firstPid > 0 && firstPid !== primary.proc.pid) {
          runnerPid = firstPid;
        }
      } catch {
        runnerPid = 0;
      }
      if (runnerPid > 0) {
        process.kill(runnerPid, 'SIGKILL');
        const recoveryDeadline = Date.now() + 18_000;
        let recoveredHealth = null;
        while (Date.now() < recoveryDeadline) {
          await delay(250);
          try {
            const res = await fetch(`${runnerBase}/api/v1/health`);
            if (res.ok) {
              const body = await res.json();
              if (body?.mysqlAvailable === true && body?.sandboxReady === true) {
                recoveredHealth = body;
                break;
              }
            }
          } catch {
            // Keep polling until recovered
          }
        }
        assert.ok(recoveredHealth, 'SQL Runner did not recover within 18s after SIGKILL');
        assert.equal(recoveredHealth.instanceToken, runtimeJson.instanceToken);
        recordCheck('sql_runner_controlled_recovery', { killedPid: runnerPid, recovered: true });
      }
    }

    // 6. Profile lock conflict when 2nd non-preview process uses SAME OS profile on DIFFERENT ports
    const conflictProc = spawnLauncherProcess(
      releaseDir,
      {
        ...isolatedOsEnv,
        DBSTUDIO_WEB_PORT: String(await getUnusedPort()),
        DBSTUDIO_RUNNER_PORT: String(await getUnusedPort()),
        DB_PORT: String(await getUnusedPort()),
      },
      { omitDataHome: true },
    );
    const conflictExit = await Promise.race([
      conflictProc.done,
      delay(20_000).then(() => ({ code: null, timedOut: true })),
    ]);
    if (conflictExit.timedOut) {
      await stopLauncherProcess(conflictProc);
      assert.fail('Second conflicting process did not exit on profile lock');
    }
    assert.notEqual(conflictExit.code, 0);
    assert.match(conflictProc.output(), /DBSTUDIO_PREVIEW=1|đang mở hồ sơ dữ liệu/i);
    recordCheck('profile_lock_conflict', { exitCode: conflictExit.code });

    // 7. Preview isolation (DBSTUDIO_PREVIEW=1 with SAME OS env isolates to separate Preview dir)
    const prevWebPort = await getUnusedPort();
    const prevRunnerPort = await getUnusedPort();
    const prevDbPort = await getUnusedPort();
    const previewProc = await startAndWaitForReady(releaseDir, isolatedOsEnv, {
      webPort: prevWebPort,
      runnerPort: prevRunnerPort,
      dbPort: prevDbPort,
      preview: true,
    });
    activeLaunchers.push({ proc: previewProc.proc, ports: [prevWebPort, prevRunnerPort, prevDbPort] });
    assert.equal(previewProc.runtimeJson.previewMode, true);

    const previewHeaders = { 'X-DBStudio-Instance-Token': previewProc.runtimeJson.instanceToken };
    const prevProgRes = await fetchJson(`http://127.0.0.1:${prevWebPort}/api/local/progress`, {
      headers: previewHeaders,
    });
    assert.equal(prevProgRes.status, 200);
    assert.equal(prevProgRes.json?.exists, false);

    const putPreview = await fetchJson(`http://127.0.0.1:${prevWebPort}/api/local/progress`, {
      method: 'PUT',
      headers: { ...previewHeaders, 'Content-Type': 'application/json', 'X-DBStudio-Expected-Revision': '0' },
      body: JSON.stringify({
        schemaVersion: 2,
        contentVersion: 'real-exam-mastery-278',
        tables: { questionDrafts: [{ questionId: 'preview-only', answerText: 'x', updatedAt: Date.now() }] },
      }),
    });
    assert.equal(putPreview.status, 200);
    await stopLauncherProcess(previewProc.proc, [prevWebPort, prevRunnerPort, prevDbPort]);
    activeLaunchers.pop();

    // Primary progress must still be exact revision 2
    const primaryStillIntact = await fetchJson(`${webBase}/api/local/progress`, { headers: localHeaders });
    assert.equal(primaryStillIntact.json?.revision, 2);
    recordCheck('preview_isolation', { primaryRevisionAfterPreviewWrite: primaryStillIntact.json?.revision });

    // 8. Clean shutdown + restart on different ports (cross-origin persistence)
    await stopLauncherProcess(primary.proc, [webPort, runnerPort, dbPort]);
    activeLaunchers.pop();

    const webPort2 = await getUnusedPort();
    const runnerPort2 = await getUnusedPort();
    const dbPort2 = await getUnusedPort();
    const restarted = await startAndWaitForReady(releaseDir, isolatedOsEnv, {
      webPort: webPort2,
      runnerPort: runnerPort2,
      dbPort: dbPort2,
      preview: false,
    });
    activeLaunchers.push({ proc: restarted.proc, ports: [webPort2, runnerPort2, dbPort2] });

    const restartHeaders = { 'X-DBStudio-Instance-Token': restarted.runtimeJson.instanceToken };
    const afterRestartProg = await fetchJson(`http://127.0.0.1:${webPort2}/api/local/progress`, {
      headers: restartHeaders,
    });
    assert.equal(afterRestartProg.status, 200);
    assert.equal(afterRestartProg.json?.revision, 2);
    assert.equal(afterRestartProg.json?.payload?.tables?.questionDrafts?.length, 2);

    const afterRestartBlob = await fetch(
      `http://127.0.0.1:${webPort2}/api/local/personal-docs/blobs/${sampleSha}`,
      { method: 'HEAD', headers: restartHeaders },
    );
    assert.equal(afterRestartBlob.status, 200);

    await stopLauncherProcess(restarted.proc, [webPort2, runnerPort2, dbPort2]);
    activeLaunchers.pop();
    recordCheck('clean_shutdown_and_cross_port_persistence', {
      restartedPort: webPort2,
      persistedRevision: afterRestartProg.json?.revision,
      blobPersisted: true,
    });

    const summary = {
      ok: true,
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      nodeVersion: process.version,
      mysqlVersion,
      releaseDir,
      verifiedAt: new Date().toISOString(),
      checks,
    };

    if (reportJson) {
      await fs.mkdir(path.dirname(reportJson), { recursive: true });
      await fs.writeFile(reportJson, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    }
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    while (activeLaunchers.length > 0) {
      const item = activeLaunchers.pop();
      try {
        await stopLauncherProcess(item.proc, item.ports);
      } catch {
        // Best-effort cleanup
      }
    }
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
}

if (isModuleEntrypoint()) {
  await main();
}
