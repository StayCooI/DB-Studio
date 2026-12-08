import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const FORBIDDEN_PORTS = new Set([3306, 33060, 3173, 4273, 33070, 33074]);

export function normalizeEnvForPlatform(baseEnv = process.env, extraEnv = {}, platform = process.platform) {
  const merged = { ...baseEnv, ...extraEnv };
  if (platform !== 'win32') return merged;
  const pathVal = extraEnv.PATH ?? extraEnv.Path ?? baseEnv.PATH ?? baseEnv.Path ?? '';
  for (const key of Object.keys(merged)) {
    if (key.toLowerCase() === 'path' && key !== 'PATH') {
      delete merged[key];
    }
  }
  merged.PATH = pathVal;
  return merged;
}

export function resolveSystemTarBinary(platform = process.platform, env = process.env) {
  if (platform === 'win32') {
    const sysRoot = env.SystemRoot || env.windir || 'C:\\Windows';
    const sysTar = path.join(sysRoot, 'System32', 'tar.exe');
    if (fsSync.existsSync(sysTar)) return sysTar;
  }
  return 'tar';
}

export function createPortableWorkRoot(prefix = 'dbstudio-h1-test-') {
  const rawTmp = os.tmpdir();
  let canonicalTmp = rawTmp;
  try {
    canonicalTmp = fsSync.realpathSync.native ? fsSync.realpathSync.native(rawTmp) : fsSync.realpathSync(rawTmp);
  } catch {
    canonicalTmp = path.resolve(rawTmp);
  }
  return fs.mkdtemp(path.join(canonicalTmp, prefix));
}

export function buildLauncherSpec(appDir, { packaged = false, platform = process.platform, execPath = process.execPath } = {}) {
  if (!packaged) {
    return {
      command: execPath,
      args: [path.join(appDir, 'scripts', 'release-launcher.mjs')],
      cwd: appDir,
      expectedEntrypoint: path.join(appDir, 'scripts', 'release-launcher.mjs'),
    };
  }
  if (platform === 'win32') {
    const psHelper = path.join(appDir, 'scripts', 'windows-platform.ps1');
    const cmdEntry = path.join(appDir, 'START-DB-STUDIO.cmd');
    return {
      command: 'powershell.exe',
      args: [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', psHelper, 'Launch',
      ],
      cwd: appDir,
      expectedEntrypoint: cmdEntry,
      psHelper,
    };
  }
  if (platform === 'darwin') {
    const entry = path.join(appDir, 'START-DB-STUDIO.command');
    return {
      command: '/bin/bash',
      args: [entry],
      cwd: appDir,
      expectedEntrypoint: entry,
    };
  }
  const entry = path.join(appDir, 'START-DB-STUDIO.sh');
  return {
    command: '/bin/bash',
    args: [entry],
    cwd: appDir,
    expectedEntrypoint: entry,
  };
}

export function extractArchivePortable(archivePath, destDir, { platform = process.platform, env = process.env } = {}) {
  const resolvedArchive = path.resolve(archivePath);
  const resolvedDest = path.resolve(destDir);
  fsSync.mkdirSync(resolvedDest, { recursive: true });
  const lower = resolvedArchive.toLowerCase();

  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
    const tarBin = resolveSystemTarBinary(platform, env);
    const parentDir = path.dirname(resolvedArchive);
    const relDest = path.relative(parentDir, resolvedDest);
    const useRel = relDest && !relDest.startsWith('..') && !path.isAbsolute(relDest);
    execFileSync(
      tarBin,
      ['-xzf', path.basename(resolvedArchive), '-C', useRel ? relDest : resolvedDest],
      {
        cwd: parentDir,
        stdio: 'pipe',
        windowsHide: platform === 'win32',
      },
    );
    return;
  }

  if (lower.endsWith('.zip')) {
    if (platform === 'win32') {
      const psScript = [
        "$ErrorActionPreference = 'Stop'",
        'Add-Type -AssemblyName System.IO.Compression.FileSystem',
        '$src = $env:DBSTUDIO_H1_ZIP_SRC',
        '$dst = $env:DBSTUDIO_H1_ZIP_DST',
        '$handle = [IO.Compression.ZipFile]::OpenRead($src)',
        'try {',
        '  foreach ($entry in $handle.Entries) {',
        "    $norm = $entry.FullName.Replace('\\', '/')",
        "    if ($norm.StartsWith('/') -or ($norm -match '^[A-Za-z]:') -or ($norm -match '(^|/)\\.\\.(/|$)')) {",
        '      throw "Unsafe ZIP entry path: $($entry.FullName)"',
        '    }',
        '  }',
        '} finally { $handle.Dispose() }',
        '[IO.Compression.ZipFile]::ExtractToDirectory($src, $dst)',
      ].join('; ');
      execFileSync(
        'powershell.exe',
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
        {
          env: normalizeEnvForPlatform(env, { DBSTUDIO_H1_ZIP_SRC: resolvedArchive, DBSTUDIO_H1_ZIP_DST: resolvedDest }, platform),
          stdio: 'pipe',
          windowsHide: true,
        },
      );
      return;
    }
    if (platform === 'darwin' && fsSync.existsSync('/usr/bin/ditto')) {
      execFileSync('/usr/bin/ditto', ['-x', '-k', resolvedArchive, resolvedDest], { stdio: 'pipe' });
      return;
    }
    execFileSync('unzip', ['-q', resolvedArchive, '-d', resolvedDest], { stdio: 'pipe' });
    return;
  }

  throw new Error(`Unsupported archive format: ${resolvedArchive}`);
}

function defaultMysqlBasedir() {
  if (process.env.MYSQL_BASEDIR) return process.env.MYSQL_BASEDIR;
  if (process.platform === 'darwin' && fsSync.existsSync('/usr/local/mysql-8.4.11-macos15-arm64')) {
    return '/usr/local/mysql-8.4.11-macos15-arm64';
  }
  return '';
}

function parseArgs(argv) {
  const opts = {
    archive: null,
    appDir: null,
    workspace: false,
    outJson: null,
    screenshotsDir: null,
    recordVideoDir: null,
    demoOnly: false,
    browserName: 'chromium',
    continueOnFailure: false,
    pwModule: process.env.DBSTUDIO_PW_MODULE || 'playwright',
    executablePath: process.env.DBSTUDIO_PW_EXECUTABLE || null,
    mysqlBasedir: defaultMysqlBasedir(),
    includeQlnsScreenshots: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--archive') opts.archive = path.resolve(argv[++i]);
    else if (arg === '--app-dir' || arg === '--release-dir') opts.appDir = path.resolve(argv[++i]);
    else if (arg === '--workspace') opts.workspace = true;
    else if (arg === '--out-json' || arg === '--report-json') opts.outJson = path.resolve(argv[++i]);
    else if (arg === '--screenshots-dir' || arg === '--out-dir') opts.screenshotsDir = path.resolve(argv[++i]);
    else if (arg === '--record-video-dir') opts.recordVideoDir = path.resolve(argv[++i]);
    else if (arg === '--demo-only') opts.demoOnly = true;
    else if (arg === '--browser') opts.browserName = argv[++i];
    else if (arg === '--continue-on-failure') opts.continueOnFailure = true;
    else if (arg === '--pw-module') opts.pwModule = argv[++i];
    else if (arg === '--executable-path') opts.executablePath = path.resolve(argv[++i]);
    else if (arg === '--mysql-basedir') opts.mysqlBasedir = argv[++i];
    else if (arg === '--qlns-screenshots') opts.includeQlnsScreenshots = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  if (!opts.archive && !opts.appDir && !opts.workspace) {
    opts.workspace = true;
  }
  return opts;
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

async function waitForPortFree(port, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const free = await new Promise((resolve) => {
      const srv = net.createServer();
      srv.once('error', () => resolve(false));
      srv.once('listening', () => srv.close(() => resolve(true)));
      srv.listen(port, '127.0.0.1');
    });
    if (free) return;
    await new Promise((r) => setTimeout(r, 150));
  }
}

async function waitForJson(url, timeoutMs, pred, isDead) {
  const start = Date.now();
  let last = '';
  while (Date.now() - start < timeoutMs) {
    if (isDead?.()) throw new Error(`Launcher exited early while waiting for ${url}`);
    try {
      const res = await fetch(url, { cache: 'no-store' });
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
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}: ${last}`);
}

function killLauncherSync(child) {
  if (!child || child.exitCode !== null || !child.pid) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } catch {}
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      try { child.kill('SIGTERM'); } catch {}
    }
  }
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } catch {}
  } else {
    try { child.kill('SIGINT'); } catch {}
  }
  const exited = await new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), 15000);
    child.once('exit', () => { clearTimeout(t); resolve(true); });
  });
  if (!exited) {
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

async function loadPlaywright(specifier) {
  if (path.isAbsolute(specifier) || specifier.startsWith('.')) {
    return import(pathToFileURL(path.resolve(specifier)).href);
  }
  try {
    return await import(specifier);
  } catch (err) {
    const home = os.homedir();
    const npxRoot = path.join(home, '.npm', '_npx');
    if (fsSync.existsSync(npxRoot)) {
      for (const entry of fsSync.readdirSync(npxRoot)) {
        const candidate = path.join(npxRoot, entry, 'node_modules', 'playwright', 'index.mjs');
        if (fsSync.existsSync(candidate)) {
          return import(pathToFileURL(candidate).href);
        }
      }
    }
    throw err;
  }
}

async function waitRaf(page, count = 2) {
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

async function waitForCondition(fn, timeoutMs = 6000, label = 'condition') {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    last = await fn();
    if (last?.ok) return last;
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(last)}`);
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
    throw new Error('Could not locate SqlEditor onChange prop');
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

async function getPaneMetrics(page) {
  return page.evaluate(() => {
    const scrollEl = document.querySelector('.answer-pane-frame__scroll');
    const editorShell = document.querySelector('.sql-editor-shell');
    const monaco = document.querySelector('.sql-editor-shell .monaco-editor');
    const resizeHandle = document.querySelector('.sql-editor-resize-handle');
    const gradePanel = document.querySelector('.sql-grade-panel');
    const sr = scrollEl?.getBoundingClientRect() ?? null;
    const er = editorShell?.getBoundingClientRect() ?? null;
    const mr = monaco?.getBoundingClientRect() ?? null;
    const rr = resizeHandle?.getBoundingClientRect() ?? null;
    const gr = gradePanel?.getBoundingClientRect() ?? null;
    let visibleEditorH = 0;
    if (sr && er) {
      const overflowY = getComputedStyle(scrollEl).overflowY;
      const clipTop = overflowY === 'visible' ? 0 : sr.top;
      const clipBottom = overflowY === 'visible' ? window.innerHeight : sr.bottom;
      visibleEditorH = Math.max(0, Math.min(er.bottom, clipBottom) - Math.max(er.top, clipTop));
    }
    return {
      viewport: { w: window.innerWidth, h: window.innerHeight },
      windowScrollY: Math.round(window.scrollY * 10) / 10,
      docScrollH: document.documentElement.scrollHeight,
      docClientH: document.documentElement.clientHeight,
      docMaxScroll: document.documentElement.scrollHeight - document.documentElement.clientHeight,
      scrollEl: scrollEl
        ? {
            overflowY: getComputedStyle(scrollEl).overflowY,
            clientH: scrollEl.clientHeight,
            scrollH: scrollEl.scrollHeight,
            maxScrollTop: scrollEl.scrollHeight - scrollEl.clientHeight,
            scrollTop: Math.round(scrollEl.scrollTop * 10) / 10,
            top: Math.round(sr.top * 10) / 10,
            bottom: Math.round(sr.bottom * 10) / 10,
            left: Math.round(sr.left * 10) / 10,
            width: Math.round(sr.width * 10) / 10,
          }
        : null,
      editorShell: editorShell
        ? {
            h: Math.round(er.height * 10) / 10,
            top: Math.round(er.top * 10) / 10,
            bottom: Math.round(er.bottom * 10) / 10,
            scrollH: editorShell.scrollHeight,
            flexShrink: getComputedStyle(editorShell).flexShrink,
            visibleH: Math.round(visibleEditorH * 10) / 10,
          }
        : null,
      monacoH: mr ? Math.round(mr.height * 10) / 10 : null,
      resizeHandleH: rr ? Math.round(rr.height * 10) / 10 : null,
      gradePanel: gradePanel
        ? {
            state: gradePanel.getAttribute('data-grade-panel-state'),
            h: Math.round(gr.height * 10) / 10,
            top: Math.round(gr.top * 10) / 10,
            bottom: Math.round(gr.bottom * 10) / 10,
            text: (gradePanel.textContent || '').trim().slice(0, 260),
          }
        : null,
      activeElement: document.activeElement
        ? {
            tag: document.activeElement.tagName,
            ariaLabel: document.activeElement.getAttribute('aria-label'),
            text: (document.activeElement.textContent || '').trim().slice(0, 60),
            cls: document.activeElement.className,
          }
        : null,
    };
  });
}

async function readMistakeRecord(page, questionId) {
  return page.evaluate(async (qid) => {
    return new Promise((resolve) => {
      const req = indexedDB.open('dbstudio_phase1');
      req.onerror = () => resolve(null);
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('mistakeRecords')) {
          db.close();
          resolve(null);
          return;
        }
        const tx = db.transaction('mistakeRecords', 'readonly');
        const store = tx.objectStore('mistakeRecords');
        const getReq = store.get(qid);
        getReq.onsuccess = () => {
          const allReq = store.count();
          allReq.onsuccess = () => {
            db.close();
            resolve({ record: getReq.result ?? null, totalCount: allReq.result });
          };
          allReq.onerror = () => {
            db.close();
            resolve({ record: getReq.result ?? null, totalCount: null });
          };
        };
        getReq.onerror = () => {
          db.close();
          resolve(null);
        };
      };
    });
  }, questionId);
}

async function wheelInRightPane(page, deltaY, { xRatio = 0.92, yRatio = 0.55 } = {}) {
  const box = await page.locator('.answer-pane-frame__scroll').boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0, 'answer-pane-frame__scroll boundingBox missing');
  const x = box.x + Math.max(8, Math.min(box.width - 8, box.width * xRatio));
  const y = box.y + Math.max(8, Math.min(box.height - 8, box.height * yRatio));
  await page.mouse.move(x, y);
  const steps = Math.max(1, Math.min(8, Math.ceil(Math.abs(deltaY) / 160)));
  const stepY = deltaY / steps;
  for (let i = 0; i < steps; i += 1) {
    await page.mouse.wheel(0, stepY);
    await waitRaf(page, 2);
  }
  await waitRaf(page, 3);
}

async function clickGradeAndWait(page) {
  const btn = page.getByRole('button', { name: /^Chấm bài$/i });
  const [res] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/v1/sql/grade') && r.request().method() === 'POST', { timeout: 30000 }),
    btn.click(),
  ]);
  assert.equal(res.status(), 200, `Expected grade HTTP 200, got ${res.status()}`);
  const body = await res.json();
  await waitForCondition(async () => {
    const busy = await page.getByRole('button', { name: /^Đang chấm\.\.\.$/i }).count();
    return { ok: busy === 0, busy };
  }, 15000, 'grading idle');
  await waitRaf(page, 4);
  return body;
}

async function insertCommentViaRealInput(page, comment, browserName = 'chromium') {
  const modKey = process.platform === 'darwin' ? 'Meta' : 'Control';
  const before = await readSqlCode(page);
  const viewLines = page.locator('.sql-editor-shell .monaco-editor .view-lines').first();
  await viewLines.click({ position: { x: 4, y: 10 }, timeout: 5000 });
  await waitRaf(page, 2);
  const focusedInsideMonaco = await page.evaluate(() =>
    Boolean(document.activeElement && document.activeElement.closest('.sql-editor-shell .monaco-editor')),
  );
  assert.equal(focusedInsideMonaco, true, 'Normal pointer click on Monaco view-lines must focus inside editor');
  await page.keyboard.press('Escape');
  const inputTarget = page
    .locator('.sql-editor-shell .monaco-editor .native-edit-context, .sql-editor-shell .monaco-editor textarea.inputarea')
    .first();
  if ((await inputTarget.count()) > 0) {
    await inputTarget.focus();
  }
  await waitRaf(page, 2);

  // On WebKit / Firefox (classic textarea.inputarea), keyboard.type works natively
  if (browserName !== 'chromium') {
    await page.keyboard.type(`${comment}\n`);
    const okType = await waitForCondition(async () => {
      const cur = await readSqlCode(page);
      return { ok: Boolean(cur && cur.includes(comment)), len: cur?.length ?? 0 };
    }, 2500, 'keyboard.type reflected').catch(() => ({ ok: false }));
    if (okType.ok) {
      return { focusedInsideMonaco, strategy: 'keyboard-type', before, after: await readSqlCode(page) };
    }
  }

  // Strategy 1: real clipboard paste shortcut
  const copied = await page.evaluate(async (t) => {
    try {
      await navigator.clipboard.writeText(t);
      return true;
    } catch {
      return false;
    }
  }, `${comment}\n`);
  if (copied) {
    await page.keyboard.press(`${modKey}+KeyV`);
    const okClip = await waitForCondition(async () => {
      const cur = await readSqlCode(page);
      return { ok: Boolean(cur && cur.includes(comment)), len: cur?.length ?? 0 };
    }, 2500, 'clipboard paste').catch(() => ({ ok: false }));
    if (okClip.ok) {
      return { focusedInsideMonaco, strategy: 'clipboard-paste', before, after: await readSqlCode(page) };
    }
  }

  // Strategy 2: synthetic ClipboardEvent paste onto active Monaco element
  await page.evaluate((t) => {
    const target = document.activeElement;
    if (!target || !target.closest('.sql-editor-shell .monaco-editor')) return;
    const dt = new DataTransfer();
    dt.setData('text/plain', t);
    target.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
  }, `${comment}\n`);
  const okEvt = await waitForCondition(async () => {
    const cur = await readSqlCode(page);
    return { ok: Boolean(cur && cur.includes(comment)), len: cur?.length ?? 0 };
  }, 1500, 'clipboard event paste').catch(() => ({ ok: false }));
  if (okEvt.ok) {
    return { focusedInsideMonaco, strategy: 'clipboard-event', before, after: await readSqlCode(page) };
  }

  // Strategy 3: CDP insertText fallback
  await page.keyboard.insertText(`${comment}\n`);
  await waitForCondition(async () => {
    const cur = await readSqlCode(page);
    return { ok: Boolean(cur && cur.includes(comment)), len: cur?.length ?? 0 };
  }, 3000, 'insertText reflected in controlled value');
  return { focusedInsideMonaco, strategy: 'insert-text', before, after: await readSqlCode(page) };
}

async function runDemoWorkflow(page, webPort, qB2, opts) {
  const pause = (ms) => page.waitForTimeout(ms);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`http://127.0.0.1:${webPort}/#/sql`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.monaco-editor .view-lines', { timeout: 25000 });
  await page.waitForSelector('text=Backend online', { timeout: 20000 });

  await page.selectOption('#sql-exam-set-select', 'dangkyhoc-20242');
  await waitRaf(page, 3);
  await page.getByRole('button', { name: /B\.2/ }).first().click();
  await waitRaf(page, 3);
  await pause(450);

  await setSqlCode(page, 'SELECT MAHP, TENHP FROM HOCPHAN WHERE SOTINCHI >= 3;');
  await pause(400);

  await wheelInRightPane(page, 180);
  await pause(280);
  await wheelInRightPane(page, -180);
  await pause(300);

  await clickGradeAndWait(page);
  await page.waitForSelector('.sql-grade-panel', { timeout: 10000 });
  await pause(650);
  if (opts.screenshotsDir) {
    await page.screenshot({ path: path.join(opts.screenshotsDir, '02-after-grading-fail-1280x800.png') });
  }

  await wheelInRightPane(page, -420);
  await pause(350);
  await wheelInRightPane(page, 420);
  await pause(400);

  await page.getByRole('button', { name: 'Đóng kết quả chấm bài' }).click();
  await waitRaf(page, 4);
  await pause(550);

  const closedMetrics = await getPaneMetrics(page);
  assert.equal(closedMetrics.gradePanel, null, 'Demo: grading panel must be closed');
  assert.ok(closedMetrics.editorShell.h >= 420, `Demo: editor shell unshrunk (${closedMetrics.editorShell.h})`);
  assert.ok(closedMetrics.editorShell.visibleH >= 380, `Demo: editor visible height restored (${closedMetrics.editorShell.visibleH})`);
  if (opts.screenshotsDir) {
    await page.screenshot({ path: path.join(opts.screenshotsDir, '03-result-closed-1280x800.png') });
  }

  await insertCommentViaRealInput(page, '-- Tiep tuc chinh sua sau khi dong ket qua', opts.browserName);
  await pause(450);

  await page.getByRole('button', { name: 'Xem kết quả chấm bài' }).click();
  await waitRaf(page, 4);
  await pause(550);
  if (opts.screenshotsDir) {
    await page.screenshot({ path: path.join(opts.screenshotsDir, '04-result-reopened-1280x800.png') });
  }

  await page.getByRole('button', { name: 'Thu gọn kết quả chấm bài' }).click();
  await waitRaf(page, 3);
  await pause(450);
  if (opts.screenshotsDir) {
    await page.screenshot({ path: path.join(opts.screenshotsDir, '05-result-collapsed-1280x800.png') });
  }
  await page.getByRole('button', { name: 'Mở rộng kết quả chấm bài' }).click();
  await waitRaf(page, 3);
  await pause(450);

  await page.getByRole('button', { name: 'Đóng kết quả chấm bài' }).click();
  await waitRaf(page, 3);
  await pause(350);

  await setSqlCode(page, qB2.referenceSolution);
  await pause(300);
  await clickGradeAndWait(page);
  await page.waitForSelector('.sql-grade-panel:has-text("Chính xác")', { timeout: 10000 });
  await pause(650);
  if (opts.screenshotsDir) {
    await page.screenshot({ path: path.join(opts.screenshotsDir, '06-after-regrade-pass-1280x800.png') });
  }

  await page.getByRole('button', { name: /B\.3/ }).first().click();
  await waitRaf(page, 4);
  await pause(450);
  assert.equal(await page.locator('.sql-grade-panel').count(), 0, 'Demo: B.3 must not show B.2 result');
  assert.equal(await page.getByRole('button', { name: 'Xem kết quả chấm bài' }).count(), 0, 'Demo: B.3 must not show reopen button');

  await page.getByRole('button', { name: /B\.2/ }).first().click();
  await waitRaf(page, 4);
  await pause(450);
  assert.equal(await page.locator('.sql-grade-panel:has-text("Chính xác")').count(), 1, 'Demo: B.2 preserves its own latest result');

  await page.setViewportSize({ width: 1024, height: 768 });
  await waitRaf(page, 4);
  await wheelInRightPane(page, 340);
  await pause(400);
  if (opts.screenshotsDir) {
    await page.screenshot({ path: path.join(opts.screenshotsDir, '07-smaller-viewport-1024x768.png') });
  }
  await page.setViewportSize({ width: 900, height: 700 });
  await waitRaf(page, 4);
  await pause(300);
  if (opts.screenshotsDir) {
    await page.screenshot({ path: path.join(opts.screenshotsDir, '08-responsive-viewport-900x700.png') });
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const workRoot = await createPortableWorkRoot('dbstudio-h1-test-');
  const dataHome = path.join(workRoot, 'data-home');
  await fs.mkdir(dataHome, { recursive: true });
  if (opts.screenshotsDir) await fs.mkdir(opts.screenshotsDir, { recursive: true });
  if (opts.recordVideoDir) await fs.mkdir(opts.recordVideoDir, { recursive: true });

  let launcher = null;
  let browser = null;
  const onSignal = (sig) => {
    killLauncherSync(launcher);
    try { fsSync.rmSync(workRoot, { recursive: true, force: true }); } catch {}
    process.exit(sig === 'SIGINT' ? 130 : 143);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  const usedPorts = new Set();
  const webPort = await getFreePort(usedPorts);
  usedPorts.add(webPort);
  const runnerPort = await getFreePort(usedPorts);
  usedPorts.add(runnerPort);
  const dbPort = await getFreePort(usedPorts);
  usedPorts.add(dbPort);

  let launcherLog = '';
  const results = {
    ok: false,
    startedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    target: opts.archive ? `archive:${path.basename(opts.archive)}` : opts.appDir ? `appDir:${opts.appDir}` : 'workspace:dist',
    browser: opts.browserName,
    ports: { webPort, runnerPort, dbPort },
    cases: {},
    consoleErrors: [],
    expectedConsoleErrors: [],
    pageErrors: [],
    videoPath: null,
    summary: { passed: 0, failed: 0, total: 0 },
  };

  try {
    const isPackaged = Boolean(opts.archive || opts.appDir);
    let appDir = opts.appDir || REPO_ROOT;
    if (opts.archive) {
      const extractDir = path.join(workRoot, 'app');
      extractArchivePortable(opts.archive, extractDir);
      const entries = await fs.readdir(extractDir);
      appDir =
        entries.length === 1 && fsSync.statSync(path.join(extractDir, entries[0])).isDirectory()
          ? path.join(extractDir, entries[0])
          : extractDir;
    } else if (opts.workspace) {
      const distDir = path.join(REPO_ROOT, 'dist');
      assert.ok(fsSync.existsSync(path.join(distDir, 'index.html')), 'Missing workspace dist/index.html — run `npm run build` first');
      const stageDir = path.join(workRoot, 'stage');
      await fs.mkdir(stageDir, { recursive: true });
      await fs.cp(distDir, path.join(stageDir, 'web'), { recursive: true });
      await fs.cp(path.join(REPO_ROOT, 'scripts'), path.join(stageDir, 'scripts'), { recursive: true });
      await fs.copyFile(path.join(REPO_ROOT, 'package.json'), path.join(stageDir, 'package.json'));
      for (const rel of ['server', 'shared', 'data', 'bundled-docs', 'node_modules']) {
        const srcPath = path.join(REPO_ROOT, rel);
        if (fsSync.existsSync(srcPath)) {
          await fs.symlink(srcPath, path.join(stageDir, rel), 'junction');
        }
      }
      appDir = stageDir;
    }

    const launchSpec = buildLauncherSpec(appDir, { packaged: isPackaged });
    assert.ok(fsSync.existsSync(launchSpec.expectedEntrypoint), `Expected launcher entrypoint missing: ${launchSpec.expectedEntrypoint}`);
    if (launchSpec.psHelper) {
      assert.ok(fsSync.existsSync(launchSpec.psHelper), `Expected Windows platform helper missing: ${launchSpec.psHelper}`);
    }

    const extraEnv = {
      DBSTUDIO_NO_BROWSER: '1',
      DBSTUDIO_SETUP_ACCEPT: '1',
      DBSTUDIO_PREVIEW: '1',
      DBSTUDIO_DATA_HOME: dataHome,
      DBSTUDIO_WEB_PORT: String(webPort),
      DBSTUDIO_RUNNER_PORT: String(runnerPort),
      DB_PORT: String(dbPort),
    };
    if (opts.mysqlBasedir) extraEnv.MYSQL_BASEDIR = opts.mysqlBasedir;
    const env = normalizeEnvForPlatform(process.env, extraEnv);

    launcher = spawn(launchSpec.command, launchSpec.args, {
      cwd: launchSpec.cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: process.platform === 'win32',
    });
    launcher.stdout.on('data', (d) => { launcherLog = (launcherLog + d).slice(-8000); });
    launcher.stderr.on('data', (d) => { launcherLog = (launcherLog + d).slice(-8000); });

    const runtimeTimeoutMs = process.platform === 'win32' ? 240000 : 90000;
    const healthTimeoutMs = process.platform === 'win32' ? 120000 : 60000;
    const rtInfo = await waitForJson(
      `http://127.0.0.1:${webPort}/__dbstudio_runtime.json`,
      runtimeTimeoutMs,
      (j) => Boolean(j?.instanceToken),
      () => launcher.exitCode !== null,
    );
    const healthInfo = await waitForJson(
      `http://127.0.0.1:${runnerPort}/api/v1/health`,
      healthTimeoutMs,
      (j) => Boolean(j?.mysqlAvailable && j?.sandboxReady !== false),
      () => launcher.exitCode !== null,
    );
    results.buildSha = rtInfo.buildSha ?? null;
    results.mysqlVersion = healthInfo.mysqlVersion ?? null;

    const pwLoaded = await loadPlaywright(opts.pwModule);
    const browserType = pwLoaded[opts.browserName] ?? pwLoaded.default?.[opts.browserName];
    if (!browserType) throw new Error(`Unsupported Playwright browser: ${opts.browserName}`);

    const dkh = JSON.parse(await fs.readFile(path.join(REPO_ROOT, 'data', 'sql', 'dangkyhoc-20242.json'), 'utf8'));
    const dkhItems = Array.isArray(dkh) ? dkh : (dkh.questions ?? dkh.items);
    const qB2 = dkhItems.find((q) => q.id === 'dkh-20242-b2');
    assert.ok(qB2?.referenceSolution, 'Missing referenceSolution for dkh-20242-b2');

    const qlns = JSON.parse(await fs.readFile(path.join(REPO_ROOT, 'data', 'sql', 'qlnhasach-20252.json'), 'utf8'));
    const qlnsItems = Array.isArray(qlns) ? qlns : (qlns.questions ?? qlns.items);
    const qQlns7 = qlnsItems.find((q) => q.id === 'qlns-20252-q7');
    assert.ok(qQlns7?.referenceSolution, 'Missing referenceSolution for qlns-20252-q7');

    const launchOpts = { headless: true };
    if (opts.executablePath) launchOpts.executablePath = opts.executablePath;
    browser = await browserType.launch(launchOpts);

    const ctxBase = { viewport: { width: 1280, height: 800 } };
    if (opts.browserName === 'chromium') {
      ctxBase.permissions = ['clipboard-read', 'clipboard-write'];
    }

    if (opts.demoOnly) {
      if (opts.recordVideoDir) {
        ctxBase.recordVideo = { dir: opts.recordVideoDir, size: { width: 1280, height: 800 } };
      }
      const context = await browser.newContext(ctxBase);
      const page = await context.newPage();
      page.on('pageerror', (e) => results.pageErrors.push(String(e)));
      page.on('console', (m) => { if (m.type() === 'error') results.consoleErrors.push(m.text()); });
      const video = page.video();
      await runDemoWorkflow(page, webPort, qB2, opts);
      await context.close();
      if (video) results.videoPath = await video.path();
      results.demoCompleted = true;
      results.ok = results.pageErrors.length === 0 && results.consoleErrors.length === 0;
      console.log(`DEMO OK video=${results.videoPath} consoleErrors=${results.consoleErrors.length} pageErrors=${results.pageErrors.length}`);
      return;
    }

    const context = await browser.newContext(ctxBase);
    const page = await context.newPage();
    let expectSimulated500 = false;
    page.on('pageerror', (e) => results.pageErrors.push(String(e)));
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      const text = m.text();
      if (expectSimulated500 && /500|Internal Server Error/i.test(text)) {
        results.expectedConsoleErrors.push(text);
      } else {
        results.consoleErrors.push(text);
      }
    });

    let gradeRequestCount = 0;
    page.on('request', (req) => {
      if (req.url().includes('/api/v1/sql/grade') && req.method() === 'POST') {
        gradeRequestCount += 1;
      }
    });

    async function runCase(id, description, fn) {
      const t0 = Date.now();
      try {
        const detail = await fn();
        results.cases[id] = { status: 'PASS', description, durationMs: Date.now() - t0, detail: detail ?? null };
        results.summary.passed += 1;
        console.log(`[PASS] ${id} (${Date.now() - t0}ms) — ${description}`);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        results.cases[id] = { status: 'FAIL', description, durationMs: Date.now() - t0, error: message };
        results.summary.failed += 1;
        console.log(`[FAIL] ${id} (${Date.now() - t0}ms) — ${message.split('\n')[0]}`);
        if (!opts.continueOnFailure) throw err;
      } finally {
        results.summary.total += 1;
      }
    }

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`http://127.0.0.1:${webPort}/#/sql`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.monaco-editor .view-lines', { timeout: 25000 });
    await page.waitForSelector('text=Backend online', { timeout: 20000 });
    await page.selectOption('#sql-exam-set-select', 'dangkyhoc-20242');
    await waitRaf(page, 3);
    await page.getByRole('button', { name: /B\.2/ }).first().click();
    await waitRaf(page, 4);

    // S02: Normal answer-workspace scrolling before grading
    await runCase('S02', 'Normal answer-workspace scrolling before grading', async () => {
      const before = await getPaneMetrics(page);
      assert.ok(before.editorShell.h >= 420, `Editor shell shrunk before grading: ${before.editorShell.h}px (expected >= 420px)`);
      assert.equal(before.editorShell.flexShrink, '0', `Expected .sql-editor-shell flex-shrink: 0, got ${before.editorShell.flexShrink}`);
      assert.ok(before.scrollEl.maxScrollTop > 40, `Expected scrollable overflow before grading, got maxScrollTop=${before.scrollEl.maxScrollTop}`);
      await wheelInRightPane(page, 240);
      const afterDown = await getPaneMetrics(page);
      assert.ok(afterDown.scrollEl.scrollTop > 20, `Wheel down failed before grading: scrollTop=${afterDown.scrollEl.scrollTop}`);
      await wheelInRightPane(page, -300);
      const afterUp = await getPaneMetrics(page);
      assert.ok(afterUp.scrollEl.scrollTop <= 2, `Wheel up failed to return to top: scrollTop=${afterUp.scrollEl.scrollTop}`);
      return { editorH: before.editorShell.h, maxScrollTop: before.scrollEl.maxScrollTop, downTop: afterDown.scrollEl.scrollTop, upTop: afterUp.scrollEl.scrollTop };
    });

    // S01 & S04: Reported scenario + incorrect submission scroll
    await runCase('S01_S04', 'Reproduce original scenario & scroll after incorrect submission', async () => {
      await setSqlCode(page, 'SELECT 999 AS wrong;');
      await clickGradeAndWait(page);
      await page.waitForSelector('text=Chưa chính xác', { timeout: 10000 });
      const m = await getPaneMetrics(page);
      assert.ok(m.editorShell.h >= 420, `H1-01: editor shell crushed after grading fail: ${m.editorShell.h}px`);
      assert.ok(m.scrollEl.maxScrollTop > 180, `H1-01: scroll container locked (maxScrollTop=${m.scrollEl.maxScrollTop})`);
      await page.evaluate(() => { document.querySelector('.answer-pane-frame__scroll').scrollTop = 0; });
      await waitRaf(page, 2);
      await wheelInRightPane(page, 380);
      const down = await getPaneMetrics(page);
      assert.ok(down.scrollEl.scrollTop >= 100, `Wheel down ineffective after fail grade: scrollTop=${down.scrollEl.scrollTop}`);
      await wheelInRightPane(page, -500);
      const up = await getPaneMetrics(page);
      assert.ok(up.scrollEl.scrollTop <= 5, `Wheel up ineffective after fail grade: scrollTop=${up.scrollEl.scrollTop}`);
      return { editorH: m.editorShell.h, revealTop: m.scrollEl.scrollTop, maxScrollTop: m.scrollEl.maxScrollTop, wheelDownTop: down.scrollEl.scrollTop, wheelUpTop: up.scrollEl.scrollTop };
    });

    // P01–P05: Close, release space, preserve SQL/scores/mistakes (real dbstudio_phase1 check), reopen with 0 requests
    await runCase('P01_P02_P03_P04_P05', 'Close result, release space, preserve SQL/scores/mistakes, reopen with 0 extra requests', async () => {
      const sqlBefore = await readSqlCode(page);
      const mistakeWait = await waitForCondition(async () => {
        const snap = await readMistakeRecord(page, 'dkh-20242-b2');
        return { ok: Boolean(snap?.record && snap.record.wrongCount >= 1), snap };
      }, 5000, 'real mistakeRecords row in dbstudio_phase1');
      const mistakeBefore = mistakeWait.snap;
      const openMetrics = await getPaneMetrics(page);
      assert.ok(openMetrics.gradePanel && openMetrics.gradePanel.h > 100, `H1-02: expected visible .sql-grade-panel, got ${JSON.stringify(openMetrics.gradePanel)}`);
      const panelH = openMetrics.gradePanel.h;
      const scrollHBefore = openMetrics.scrollEl.scrollH;
      const closeBtn = page.getByRole('button', { name: 'Đóng kết quả chấm bài' });
      assert.equal(await closeBtn.count(), 1, 'H1-02: missing close button (Đóng kết quả chấm bài)');

      const reqBeforeClose = gradeRequestCount;
      await closeBtn.click();
      await waitRaf(page, 4);

      const closedMetrics = await getPaneMetrics(page);
      assert.equal(closedMetrics.gradePanel, null, 'Panel must be hidden after clicking close');
      const releasedPx = scrollHBefore - closedMetrics.scrollEl.scrollH;
      assert.ok(releasedPx >= panelH - 8, `Expected released scrollHeight >= ${panelH - 8}px, got ${releasedPx}px`);
      assert.ok(closedMetrics.editorShell.h >= 420, `Editor shell height shrunk on close: ${closedMetrics.editorShell.h}`);
      assert.ok(closedMetrics.editorShell.visibleH >= 380, `Editor visible height not restored: ${closedMetrics.editorShell.visibleH}`);
      assert.equal(await readSqlCode(page), sqlBefore, 'SQL answer must be preserved when closing');
      assert.equal(gradeRequestCount, reqBeforeClose, 'Closing must not trigger another grading request');

      const reopenBtn = page.getByRole('button', { name: 'Xem kết quả chấm bài' });
      assert.equal(await reopenBtn.count(), 1, 'H1-02: reopen button missing when panel is closed');

      await page.getByRole('tab', { name: /Kết quả mong đợi/i }).click();
      await waitRaf(page, 2);
      await reopenBtn.click();
      await waitRaf(page, 4);

      assert.equal(gradeRequestCount, reqBeforeClose, 'Reopening must not trigger another grading request');
      const reopenedMetrics = await getPaneMetrics(page);
      assert.ok(reopenedMetrics.gradePanel && reopenedMetrics.gradePanel.state === 'expanded', 'Reopened panel must be expanded');
      assert.match(reopenedMetrics.gradePanel.text, /Chưa chính xác/, 'Reopened panel must preserve verdict');
      assert.match(reopenedMetrics.gradePanel.text, /0\/2 test case/, 'Reopened panel must preserve test case count');
      assert.equal(await readSqlCode(page), sqlBefore, 'Reopening must not overwrite SQL input');
      assert.equal(await page.getByRole('button', { name: 'Xem kết quả chấm bài' }).count(), 0, 'Reopen button should hide while panel is open');

      const mistakeAfter = await readMistakeRecord(page, 'dkh-20242-b2');
      assert.equal(mistakeAfter?.totalCount, mistakeBefore.totalCount, 'Mistake count must not change on close/reopen');
      assert.equal(mistakeAfter?.record?.wrongCount, mistakeBefore.record.wrongCount, 'Mistake wrongCount must not increment on close/reopen');
      return {
        panelH,
        scrollHBefore,
        scrollHAfterClose: closedMetrics.scrollEl.scrollH,
        releasedPx,
        visibleEditorAfterClose: closedMetrics.editorShell.visibleH,
        reqCount: gradeRequestCount,
        mistakeWrongCount: mistakeAfter.record.wrongCount,
      };
    });

    // P06: Collapse and expand
    await runCase('P06', 'Collapse and expand grading result panel', async () => {
      const reqBefore = gradeRequestCount;
      const expanded = await getPaneMetrics(page);
      const collapseBtn = page.getByRole('button', { name: 'Thu gọn kết quả chấm bài' });
      assert.equal(await collapseBtn.getAttribute('aria-expanded'), 'true');
      const controlsId = await collapseBtn.getAttribute('aria-controls');
      assert.ok(controlsId && controlsId.length > 0, 'Collapse button must specify aria-controls');
      assert.equal(await page.locator(`#${controlsId}`).count(), 1, 'Expanded body matching aria-controls must exist');

      await collapseBtn.click();
      await waitRaf(page, 3);
      const collapsed = await getPaneMetrics(page);
      assert.equal(collapsed.gradePanel?.state, 'collapsed');
      assert.ok(collapsed.gradePanel.h < expanded.gradePanel.h - 100, `Expected collapsed height << expanded (${collapsed.gradePanel.h} vs ${expanded.gradePanel.h})`);
      assert.match(collapsed.gradePanel.text, /Chưa chính xác/, 'Collapsed bar must retain verdict summary');
      assert.match(collapsed.gradePanel.text, /0\/2 test case/, 'Collapsed bar must retain score summary');
      assert.equal(await page.locator(`#${controlsId}`).count(), 0, 'Collapsed body should unmount');

      const expandBtn = page.getByRole('button', { name: 'Mở rộng kết quả chấm bài' });
      assert.equal(await expandBtn.getAttribute('aria-expanded'), 'false');
      await expandBtn.click();
      await waitRaf(page, 3);
      const reExpanded = await getPaneMetrics(page);
      assert.equal(reExpanded.gradePanel?.state, 'expanded');
      assert.ok(Math.abs(reExpanded.gradePanel.h - expanded.gradePanel.h) <= 4, 'Re-expanded height should match original');
      assert.equal(gradeRequestCount, reqBefore, 'Collapse/expand must not trigger grading requests');
      return { expandedH: expanded.gradePanel.h, collapsedH: collapsed.gradePanel.h, reExpandedH: reExpanded.gradePanel.h };
    });

    // P07 & S03: Re-grade after close auto-reopens newest correct result & scrolls normally
    await runCase('P07_S03', 'Re-grade after closing auto-reopens newest correct result & scrolls normally', async () => {
      await page.getByRole('button', { name: 'Đóng kết quả chấm bài' }).click();
      await waitRaf(page, 3);
      assert.equal(await page.locator('.sql-grade-panel').count(), 0);

      const reqBefore = gradeRequestCount;
      await setSqlCode(page, qB2.referenceSolution);
      await clickGradeAndWait(page);
      assert.equal(gradeRequestCount, reqBefore + 1, 'Re-grading must send exactly 1 request');
      const m = await getPaneMetrics(page);
      assert.equal(m.gradePanel?.state, 'expanded', 'Re-grading after close must auto-open panel expanded');
      assert.match(m.gradePanel.text, /Chính xác/, 'Newest verdict must appear');
      assert.match(m.gradePanel.text, /2\/2 test case/, 'Newest test case score must appear');
      assert.ok(m.editorShell.h >= 420, `Editor shell shrunk on pass grade: ${m.editorShell.h}`);
      assert.ok(m.scrollEl.maxScrollTop > 140, `Expected overflow after pass grade: ${m.scrollEl.maxScrollTop}`);

      await wheelInRightPane(page, -500);
      const topSnap = await getPaneMetrics(page);
      assert.ok(topSnap.scrollEl.scrollTop <= 5, `Scroll up failed after pass grade: ${topSnap.scrollEl.scrollTop}`);
      await wheelInRightPane(page, 400);
      const botSnap = await getPaneMetrics(page);
      assert.ok(botSnap.scrollEl.scrollTop >= 100, `Scroll down failed after pass grade: ${botSnap.scrollEl.scrollTop}`);
      return { editorH: m.editorShell.h, top: topSnap.scrollEl.scrollTop, down: botSnap.scrollEl.scrollTop, maxScrollTop: m.scrollEl.maxScrollTop };
    });

    // S07: Return to editor after grading and continue editing with real non-force click + input
    await runCase('S07', 'Return to editor after grading and edit with normal pointer click + input', async () => {
      await wheelInRightPane(page, -600);
      await waitRaf(page, 3);
      const res = await insertCommentViaRealInput(page, '-- edited_after_grade', opts.browserName);
      assert.ok(
        res.after && res.after.includes('-- edited_after_grade') && res.after !== res.before,
        `Expected edit in editor: ${JSON.stringify(res.after)}`,
      );
      return {
        focusedInsideMonaco: res.focusedInsideMonaco,
        strategy: res.strategy,
        lengthBefore: res.before.length,
        lengthAfter: res.after.length,
      };
    });

    // S05: Scroll through long SQL input in Monaco and chain to answer pane
    await runCase('S05', 'Scroll through long SQL input in Monaco and chain to answer pane', async () => {
      const longLines = Array.from({ length: 55 }, (_, i) => `-- dong ghi chu SQL thu ${String(i + 1).padStart(2, '0')}`);
      longLines.push('SELECT 1 AS long_sql_check;');
      await setSqlCode(page, longLines.join('\n'));
      await page.evaluate(() => { document.querySelector('.answer-pane-frame__scroll').scrollTop = 0; });
      await waitRaf(page, 3);

      const monacoBox = await page.locator('.sql-editor-shell .monaco-editor').first().boundingBox();
      assert.ok(monacoBox && monacoBox.height >= 350, `Monaco height unexpected: ${monacoBox?.height}`);
      const readMonacoTop = () =>
        page.evaluate(() => {
          const vl = document.querySelector('.sql-editor-shell .monaco-editor .view-lines');
          const m = (vl?.style?.top || '0').replace('px', '');
          const slider = document.querySelector('.sql-editor-shell .monaco-editor .scrollbar.vertical .slider');
          const st = slider ? parseFloat(slider.style.top || '0') : 0;
          return { sliderTop: st, viewLinesTop: parseFloat(m || '0') };
        });

      const initMon = await readMonacoTop();
      await page.mouse.move(monacoBox.x + monacoBox.width / 2, monacoBox.y + monacoBox.height / 2);
      for (let i = 0; i < 8; i += 1) {
        await page.mouse.wheel(0, 180);
        await waitRaf(page, 2);
      }
      const midMon = await readMonacoTop();
      assert.ok(midMon.sliderTop > initMon.sliderTop + 15, `Monaco did not scroll internally: ${JSON.stringify({ initMon, midMon })}`);

      for (let i = 0; i < 16; i += 1) {
        await page.mouse.wheel(0, 260);
        await waitRaf(page, 2);
      }
      const chained = await getPaneMetrics(page);
      assert.ok(chained.scrollEl.scrollTop > 40, `Wheel did not chain from Monaco bottom to answer pane: scrollTop=${chained.scrollEl.scrollTop}`);
      return { initSliderTop: initMon.sliderTop, midSliderTop: midMon.sliderTop, chainedPaneScrollTop: chained.scrollEl.scrollTop };
    });

    // S08: Preserve editor resizing while grading panel is open
    await runCase('S08', 'Preserve editor resizing (preset + keyboard separator) while grading panel is open', async () => {
      await page.evaluate(() => { document.querySelector('.answer-pane-frame__scroll').scrollTop = 0; });
      await waitRaf(page, 2);
      const before = await getPaneMetrics(page);
      const presetBtn = page.getByRole('button', { name: /Đổi chiều cao trình soạn thảo SQL/i });
      await presetBtn.click();
      await waitRaf(page, 4);
      const afterPreset = await getPaneMetrics(page);
      const deltaPreset = afterPreset.editorShell.h - before.editorShell.h;
      assert.ok(deltaPreset >= 150 && deltaPreset <= 170, `Expected preset resize +160px, got ${deltaPreset}px (${before.editorShell.h} -> ${afterPreset.editorShell.h})`);
      assert.ok(afterPreset.scrollEl.scrollH >= before.scrollEl.scrollH + 140, 'ScrollHeight should expand when editor grows');

      const handle = page.locator('.sql-editor-resize-handle');
      await handle.scrollIntoViewIfNeeded();
      await handle.focus();
      await page.keyboard.press('ArrowDown');
      await waitRaf(page, 3);
      const afterKey = await getPaneMetrics(page);
      assert.ok(afterKey.editorShell.h >= afterPreset.editorShell.h + 20, `Expected keyboard resize +24px, got ${afterKey.editorShell.h - afterPreset.editorShell.h}px`);

      await presetBtn.click();
      await waitRaf(page, 2);
      await presetBtn.click();
      await waitRaf(page, 3);
      const reset = await getPaneMetrics(page);
      assert.ok(Math.abs(reset.editorShell.h - before.editorShell.h) <= 4, `Expected reset back to ~${before.editorShell.h}px, got ${reset.editorShell.h}px`);
      return { beforeH: before.editorShell.h, afterPresetH: afterPreset.editorShell.h, afterKeyH: afterKey.editorShell.h, resetH: reset.editorShell.h };
    });

    // S06: Scroll through long grading results (12 test cases)
    await runCase('S06', 'Scroll through long grading results to bottom card and back to editor', async () => {
      await page.route('**/api/v1/sql/grade', async (route) => {
        const payload = route.request().postDataJSON();
        const cases = Array.from({ length: 12 }, (_, idx) => ({
          testCaseId: `tc-long-${idx + 1}`,
          label: `Bộ kiểm thử mở rộng #${idx + 1}`,
          required: true,
          passed: idx % 2 === 0,
          status: idx % 2 === 0 ? 'passed' : 'wrong_result',
          durationMs: 3 + idx,
          message: `Chi tiết kiểm thử dài cho test case #${idx + 1} nhằm xác minh vùng cuộn không bị kẹt hay cắt mất kết quả.`,
          diffSummary: idx % 2 === 1 ? { actualRowCount: 4, expectedRowCount: 8, actualColumnCount: 5, expectedColumnCount: 5, rowMismatchHint: `Thiếu 4 dòng ở test case #${idx + 1}` } : undefined,
        }));
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            questionId: payload.questionId,
            gradingMode: 'result_set',
            passed: false,
            status: 'incorrect',
            earnedPoints: 0.5,
            maxPoints: 1,
            passedTestCases: 6,
            totalTestCases: 12,
            summaryMessage: 'Đạt 6/12 bộ kiểm thử mở rộng.',
            gradedAt: new Date().toISOString(),
            testCaseResults: cases,
          }),
        });
      });
      try {
        await clickGradeAndWait(page);
      } finally {
        await page.unroute('**/api/v1/sql/grade');
      }
      const m = await getPaneMetrics(page);
      assert.ok(m.gradePanel.h > 800, `Expected tall 12-case grading panel (>800px), got ${m.gradePanel.h}px`);
      assert.ok(m.editorShell.h >= 420, `Editor crushed by long grading panel: ${m.editorShell.h}px`);

      for (let i = 0; i < 14; i += 1) {
        await wheelInRightPane(page, 320);
      }
      const atBottom = await getPaneMetrics(page);
      const lastCardBox = await page.locator('text=Bộ kiểm thử mở rộng #12').first().boundingBox();
      assert.ok(lastCardBox && lastCardBox.y < atBottom.scrollEl.bottom && lastCardBox.y >= atBottom.scrollEl.top - 10, 'Last test case #12 must be scrolled into visible scroll container');
      assert.ok(atBottom.scrollEl.scrollTop >= atBottom.scrollEl.maxScrollTop - 25, `Expected near maxScrollTop (${atBottom.scrollEl.scrollTop}/${atBottom.scrollEl.maxScrollTop})`);

      for (let i = 0; i < 14; i += 1) {
        await wheelInRightPane(page, -320);
      }
      const backTop = await getPaneMetrics(page);
      assert.ok(backTop.scrollEl.scrollTop <= 5, `Failed to scroll back to top after long result: ${backTop.scrollEl.scrollTop}`);
      return { panelH: m.gradePanel.h, maxScrollTop: m.scrollEl.maxScrollTop, bottomTop: atBottom.scrollEl.scrollTop, backTop: backTop.scrollEl.scrollTop };
    });

    // S09 & P09: Repeated close, reopen, collapse, expand, and grade cycles + error dismissal
    await runCase('S09_P09', 'Repeated close/reopen/collapse/grade cycles & error dismissal without scroll lock', async () => {
      const rounds = [];
      for (let r = 0; r < 3; r += 1) {
        const usePass = r % 2 === 1;
        await setSqlCode(page, usePass ? qB2.referenceSolution : `SELECT ${r} AS wrong_round;`);
        await clickGradeAndWait(page);
        const snap = await getPaneMetrics(page);
        assert.equal(snap.gradePanel?.state, 'expanded');
        assert.ok(snap.editorShell.h >= 420);
        assert.match(snap.gradePanel.text, usePass ? /Chính xác/ : /Chưa chính xác/);
        await page.getByRole('button', { name: 'Thu gọn kết quả chấm bài' }).click();
        await waitRaf(page, 2);
        await page.getByRole('button', { name: 'Đóng kết quả chấm bài' }).click();
        await waitRaf(page, 2);
        assert.equal(await page.locator('.sql-grade-panel').count(), 0);
        await page.getByRole('button', { name: 'Xem kết quả chấm bài' }).click();
        await waitRaf(page, 2);
        assert.equal((await getPaneMetrics(page)).gradePanel?.state, 'expanded');
        await page.getByRole('button', { name: 'Đóng kết quả chấm bài' }).click();
        await waitRaf(page, 2);
        rounds.push({ r, usePass, editorH: snap.editorShell.h, maxScrollTop: snap.scrollEl.maxScrollTop });
      }
      expectSimulated500 = true;
      await page.route('**/api/v1/sql/grade', (route) =>
        route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'Simulated grader outage' } }) }),
      );
      try {
        await page.getByRole('button', { name: /^Chấm bài$/i }).click();
        await page.waitForSelector('.sql-grade-panel:has-text("Lỗi hệ thống chấm")', { timeout: 10000 });
        await waitRaf(page, 2);
      } finally {
        expectSimulated500 = false;
        await page.unroute('**/api/v1/sql/grade');
      }
      await page.getByRole('button', { name: 'Đóng kết quả chấm bài' }).click();
      await waitRaf(page, 2);
      assert.equal(await page.locator('.sql-grade-panel').count(), 0);
      await page.getByRole('button', { name: 'Xem kết quả chấm bài' }).click();
      await waitRaf(page, 2);
      assert.equal(await page.locator('.sql-grade-panel:has-text("Simulated grader outage")').count(), 1);
      await setSqlCode(page, qB2.referenceSolution);
      await clickGradeAndWait(page);
      return { rounds, errorDismissVerified: true };
    });

    // P11: Keyboard activation and accessible labels
    await runCase('P11', 'Keyboard activation (Enter/Space), accessible labels, and focus restoration', async () => {
      const collapseBtn = page.getByRole('button', { name: 'Thu gọn kết quả chấm bài' });
      const closeBtn = page.getByRole('button', { name: 'Đóng kết quả chấm bài' });
      assert.equal(await closeBtn.getAttribute('aria-label'), 'Đóng kết quả chấm bài');
      await collapseBtn.focus();
      await page.keyboard.press('Enter');
      await waitRaf(page, 3);
      assert.equal((await getPaneMetrics(page)).gradePanel?.state, 'collapsed');

      await page.keyboard.press('Space');
      await waitRaf(page, 3);
      assert.equal((await getPaneMetrics(page)).gradePanel?.state, 'expanded');

      await closeBtn.focus();
      await page.keyboard.press('Enter');
      await waitRaf(page, 4);
      assert.equal(await page.locator('.sql-grade-panel').count(), 0);
      const afterCloseFocus = await getPaneMetrics(page);
      assert.match(afterCloseFocus.activeElement?.text || '', /Xem kết quả chấm bài/, `Expected keyboard focus on reopen button, got ${JSON.stringify(afterCloseFocus.activeElement)}`);

      await page.keyboard.press('Enter');
      await waitRaf(page, 4);
      const afterReopen = await getPaneMetrics(page);
      assert.equal(afterReopen.gradePanel?.state, 'expanded');
      assert.match(afterReopen.activeElement?.ariaLabel || '', /Thu gọn kết quả chấm bài/, `Expected keyboard focus inside reopened panel, got ${JSON.stringify(afterReopen.activeElement)}`);
      return { focusAfterClose: afterCloseFocus.activeElement?.text, focusAfterReopen: afterReopen.activeElement?.ariaLabel };
    });

    // P08: Switch questions without displaying stale results
    await runCase('P08', 'Question & exam-set switching isolates grading results with zero stale leakage', async () => {
      const reqBefore = gradeRequestCount;
      await page.getByRole('button', { name: 'Đóng kết quả chấm bài' }).click();
      await waitRaf(page, 2);

      await page.getByRole('button', { name: /B\.3/ }).first().click();
      await waitRaf(page, 3);
      assert.equal(await page.locator('.sql-grade-panel').count(), 0, 'Ungraded B.3 must not show B.2 panel');
      assert.equal(await page.getByRole('button', { name: 'Xem kết quả chấm bài' }).count(), 0, 'Ungraded B.3 must not show reopen button');

      await setSqlCode(page, 'SELECT 42 AS wrong_b3;');
      await clickGradeAndWait(page);
      assert.match((await getPaneMetrics(page)).gradePanel?.text || '', /Chưa chính xác/);

      const reqBeforeSwitch = gradeRequestCount;
      await page.getByRole('button', { name: /B\.2/ }).first().click();
      await waitRaf(page, 3);
      assert.equal(await page.locator('.sql-grade-panel').count(), 0, 'B.2 should stay closed as left by user');
      await page.getByRole('button', { name: 'Xem kết quả chấm bài' }).click();
      await waitRaf(page, 3);
      assert.match((await getPaneMetrics(page)).gradePanel?.text || '', /Chính xác/, 'Reopening B.2 must show B.2 result, not B.3');
      assert.equal(gradeRequestCount, reqBeforeSwitch, 'Switching & reopening must not trigger extra requests');

      await page.selectOption('#sql-exam-set-select', 'exam-grade-easy');
      await waitRaf(page, 3);
      assert.equal(await page.locator('.sql-grade-panel').count(), 0, 'Different exam set must not show DangKyHoc result');
      assert.equal(await page.getByRole('button', { name: 'Xem kết quả chấm bài' }).count(), 0);
      return { totalNewRequests: gradeRequestCount - reqBefore };
    });

    // QLNS_Q7: Original user-reported QLNhaSach CK 20252 scenario (qlns-20252-q7 — readers who never bought KHTN books)
    await runCase('QLNS_Q7', 'Original user scenario: QLNhaSach CK 20252 qlns-20252-q7 (KHTN) scroll, close, reopen & repeated grading', async () => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.selectOption('#sql-exam-set-select', 'qlnhasach-20252');
      await waitRaf(page, 3);
      await page.locator('.q-rail button').filter({ hasText: /^Câu 7$|^7$/ }).first().click();
      await waitRaf(page, 4);

      const leftText = await page.locator('.split-left-pane').innerText();
      assert.match(leftText, /KHTN/i, 'Expected QLNhaSach CK 20252 Câu 7 (KHTN) prompt loaded');

      const pre = await getPaneMetrics(page);
      assert.ok(pre.editorShell.h >= 420, `qlns-20252-q7 editor shrunk before grade: ${pre.editorShell.h}px`);

      // Wrong submission first
      const wrongSql = 'SELECT MADG, HOTEN, DCHI, SODT FROM DOCGIA;';
      await setSqlCode(page, wrongSql);
      await clickGradeAndWait(page);
      const failMetrics = await getPaneMetrics(page);
      assert.equal(failMetrics.gradePanel?.state, 'expanded');
      assert.match(failMetrics.gradePanel.text, /Chưa chính xác/);
      assert.ok(failMetrics.editorShell.h >= 420, `qlns-20252-q7 editor shrunk after fail grade: ${failMetrics.editorShell.h}px`);
      assert.ok(failMetrics.scrollEl.maxScrollTop > 160, `qlns-20252-q7 scroll locked after fail grade: ${failMetrics.scrollEl.maxScrollTop}`);
      if (opts.includeQlnsScreenshots && opts.screenshotsDir) {
        await page.screenshot({ path: path.join(opts.screenshotsDir, `qlns-q7-after-fail-${opts.browserName}.png`) });
      }

      // Wheel scroll up & down
      await wheelInRightPane(page, -500);
      const upFail = await getPaneMetrics(page);
      assert.ok(upFail.scrollEl.scrollTop <= 5, `qlns-20252-q7 scroll up failed: ${upFail.scrollEl.scrollTop}`);
      await wheelInRightPane(page, 420);
      const downFail = await getPaneMetrics(page);
      assert.ok(downFail.scrollEl.scrollTop >= 100, `qlns-20252-q7 scroll down failed: ${downFail.scrollEl.scrollTop}`);

      // Close, verify space released & SQL kept, reopen with 0 extra requests
      const reqBeforeClose = gradeRequestCount;
      const scrollHOpen = downFail.scrollEl.scrollH;
      const panelHOpen = downFail.gradePanel.h;
      await page.getByRole('button', { name: 'Đóng kết quả chấm bài' }).click();
      await waitRaf(page, 4);
      const closed = await getPaneMetrics(page);
      assert.equal(closed.gradePanel, null);
      assert.ok(scrollHOpen - closed.scrollEl.scrollH >= panelHOpen - 8, 'qlns-20252-q7 close must release panel height');
      assert.equal(await readSqlCode(page), wrongSql);
      assert.equal(closed.scrollEl.scrollTop, 0, 'qlns-20252-q7 close without Run SQL should restore scrollTop=0');
      if (opts.includeQlnsScreenshots && opts.screenshotsDir) {
        await page.screenshot({ path: path.join(opts.screenshotsDir, `qlns-q7-closed-${opts.browserName}.png`) });
      }

      await page.getByRole('button', { name: 'Xem kết quả chấm bài' }).click();
      await waitRaf(page, 4);
      assert.equal(gradeRequestCount, reqBeforeClose, 'qlns-20252-q7 reopen must not call grader API');
      assert.match((await getPaneMetrics(page)).gradePanel?.text || '', /Chưa chính xác/);

      // Collapse & expand
      await page.getByRole('button', { name: 'Thu gọn kết quả chấm bài' }).click();
      await waitRaf(page, 3);
      assert.equal((await getPaneMetrics(page)).gradePanel?.state, 'collapsed');
      await page.getByRole('button', { name: 'Mở rộng kết quả chấm bài' }).click();
      await waitRaf(page, 3);
      assert.equal((await getPaneMetrics(page)).gradePanel?.state, 'expanded');

      // Close & re-grade with correct NOT EXISTS referenceSolution
      await page.getByRole('button', { name: 'Đóng kết quả chấm bài' }).click();
      await waitRaf(page, 3);
      await setSqlCode(page, qQlns7.referenceSolution);
      await clickGradeAndWait(page);
      const passMetrics = await getPaneMetrics(page);
      assert.equal(passMetrics.gradePanel?.state, 'expanded');
      assert.match(passMetrics.gradePanel.text, /Chính xác/);
      assert.match(passMetrics.gradePanel.text, /2\/2 test case/);
      assert.ok(passMetrics.editorShell.h >= 420);
      if (opts.includeQlnsScreenshots && opts.screenshotsDir) {
        await page.screenshot({ path: path.join(opts.screenshotsDir, `qlns-q7-after-pass-${opts.browserName}.png`) });
      }

      // Repeat grade again (wrong -> pass) without scroll lock
      await setSqlCode(page, 'SELECT MADG FROM DOCGIA;');
      await clickGradeAndWait(page);
      assert.match((await getPaneMetrics(page)).gradePanel?.text || '', /Chưa chính xác/);
      await setSqlCode(page, qQlns7.referenceSolution);
      await clickGradeAndWait(page);
      const finalPass = await getPaneMetrics(page);
      assert.match(finalPass.gradePanel?.text || '', /Chính xác/);
      await wheelInRightPane(page, -500);
      assert.ok((await getPaneMetrics(page)).scrollEl.scrollTop <= 5);
      return {
        questionId: 'qlns-20252-q7',
        examSetId: 'qlnhasach-20252',
        editorH: passMetrics.editorShell.h,
        failMaxScrollTop: failMetrics.scrollEl.maxScrollTop,
        releasedPx: scrollHOpen - closed.scrollEl.scrollH,
        passMaxScrollTop: passMetrics.scrollEl.maxScrollTop,
      };
    });

    // P12: Asynchronous grading + question-switching & concurrent typing race
    await runCase('P12', 'Delayed async grading from previous question never leaks; in-flight edits preserved', async () => {
      await page.selectOption('#sql-exam-set-select', 'dangkyhoc-20242');
      await waitRaf(page, 3);
      await page.getByRole('button', { name: /B\.4/ }).first().click();
      await waitRaf(page, 3);
      await setSqlCode(page, 'SELECT 1 AS slow_b4;');

      let releaseRoute;
      const routeSeen = new Promise((resolve) => {
        page.route('**/api/v1/sql/grade', async (route) => {
          resolve(route.request().postDataJSON());
          await new Promise((r) => { releaseRoute = r; });
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              questionId: 'dkh-20242-b4',
              gradingMode: 'result_set',
              passed: false,
              status: 'incorrect',
              earnedPoints: 0,
              maxPoints: 1,
              passedTestCases: 0,
              totalTestCases: 2,
              summaryMessage: 'DELAYED_B4_RESULT_SHOULD_NOT_LEAK',
              gradedAt: new Date().toISOString(),
              testCaseResults: [],
            }),
          });
        });
      });

      try {
        await page.getByRole('button', { name: /^Chấm bài$/i }).click();
        await routeSeen;
        await page.getByRole('button', { name: /B\.5/ }).first().click();
        await waitRaf(page, 3);
        releaseRoute();
        await new Promise((r) => setTimeout(r, 250));
        await waitRaf(page, 3);
        const bodyText = await page.locator('.answer-pane-frame').innerText();
        assert.ok(!bodyText.includes('DELAYED_B4_RESULT_SHOULD_NOT_LEAK'), 'Delayed B.4 result leaked into B.5!');
        assert.equal(await page.locator('.sql-grade-panel').count(), 0, 'B.5 must have no grading panel');
        assert.equal(await page.getByRole('button', { name: 'Xem kết quả chấm bài' }).count(), 0, 'B.5 must have no reopen button');
      } finally {
        await page.unroute('**/api/v1/sql/grade');
      }

      await setSqlCode(page, 'SELECT 1 AS initial_b5;');
      let releaseB5;
      const b5Seen = new Promise((resolve) => {
        page.route('**/api/v1/sql/grade', async (route) => {
          resolve();
          await new Promise((r) => { releaseB5 = r; });
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              questionId: 'dkh-20242-b5',
              gradingMode: 'result_set',
              passed: false,
              status: 'incorrect',
              earnedPoints: 0,
              maxPoints: 1,
              passedTestCases: 0,
              totalTestCases: 2,
              summaryMessage: 'B5 checked while editing',
              gradedAt: new Date().toISOString(),
              testCaseResults: [],
            }),
          });
        });
      });
      try {
        await page.getByRole('button', { name: /^Chấm bài$/i }).click();
        await b5Seen;
        await setSqlCode(page, 'SELECT 1 AS edited_while_grading_b5;');
        releaseB5();
        await page.waitForSelector('.sql-grade-panel:has-text("B5 checked while editing")', { timeout: 10000 });
        await waitRaf(page, 3);
        const finalCode = await readSqlCode(page);
        assert.equal(finalCode, 'SELECT 1 AS edited_while_grading_b5;', `In-flight edit was overwritten: ${finalCode}`);
      } finally {
        await page.unroute('**/api/v1/sql/grade');
      }
      return { staleBlocked: true, inflightEditPreserved: true };
    });

    // S10 & P10: Normal and smaller supported viewport sizes
    await runCase('S10_P10', 'Scrolling and dismiss/reopen/collapse across 1440x900, 1280x720, 1024x768, 900x700, 768x700', async () => {
      await page.getByRole('button', { name: /B\.2/ }).first().click();
      await waitRaf(page, 3);
      const vpReport = {};
      for (const vp of [
        { width: 1440, height: 900, mode: 'pane' },
        { width: 1280, height: 720, mode: 'pane' },
        { width: 1024, height: 768, mode: 'pane' },
        { width: 900, height: 700, mode: 'window' },
        { width: 768, height: 700, mode: 'window' },
      ]) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await waitRaf(page, 4);
        const m = await getPaneMetrics(page);
        assert.ok(m.editorShell.h >= 420, `${vp.width}x${vp.height}: editor shrunk to ${m.editorShell.h}px`);
        assert.equal(m.gradePanel?.state, 'expanded', `${vp.width}x${vp.height}: panel should remain expanded`);
        if (vp.mode === 'pane') {
          assert.ok(m.scrollEl.maxScrollTop > 80, `${vp.width}x${vp.height}: expected pane maxScrollTop > 80, got ${m.scrollEl.maxScrollTop}`);
          await page.evaluate(() => { document.querySelector('.answer-pane-frame__scroll').scrollTop = 0; });
          await waitRaf(page, 2);
          await wheelInRightPane(page, 280);
          const scrolled = await getPaneMetrics(page);
          assert.ok(scrolled.scrollEl.scrollTop > 30, `${vp.width}x${vp.height}: pane wheel scroll failed (${scrolled.scrollEl.scrollTop})`);
        } else {
          assert.ok(m.docMaxScroll > 300, `${vp.width}x${vp.height}: expected document scroll overflow, got ${m.docMaxScroll}`);
          await page.evaluate(() => window.scrollTo(0, 0));
          await waitRaf(page, 2);
          await page.mouse.move(vp.width / 2, vp.height / 2);
          await page.mouse.wheel(0, 400);
          await waitRaf(page, 4);
          const scrolled = await getPaneMetrics(page);
          assert.ok(scrolled.windowScrollY > 30, `${vp.width}x${vp.height}: window wheel scroll failed (${scrolled.windowScrollY})`);
        }
        await page.getByRole('button', { name: 'Đóng kết quả chấm bài' }).click();
        await waitRaf(page, 3);
        assert.equal(await page.locator('.sql-grade-panel').count(), 0, `${vp.width}x${vp.height}: close failed`);
        await page.getByRole('button', { name: 'Xem kết quả chấm bài' }).click();
        await waitRaf(page, 3);
        assert.equal((await getPaneMetrics(page)).gradePanel?.state, 'expanded', `${vp.width}x${vp.height}: reopen failed`);
        vpReport[`${vp.width}x${vp.height}`] = { editorH: m.editorShell.h, paneMax: m.scrollEl.maxScrollTop, docMax: m.docMaxScroll };
      }
      return vpReport;
    });

    // Shared component impact check
    await runCase('SHARED_IMPACT', 'Verify AnswerPaneFrame consumers (#/practice, #/final-practice, #/sql-mock-exam)', async () => {
      await page.setViewportSize({ width: 1280, height: 800 });
      const checked = {};
      for (const route of ['practice', 'final-practice', 'sql-mock-exam']) {
        await page.goto(`http://127.0.0.1:${webPort}/#/${route}`, { waitUntil: 'networkidle' });
        await waitRaf(page, 3);
        const info = await page.evaluate(() => {
          const scroll = document.querySelector('.answer-pane-frame__scroll');
          if (!scroll) return { hasAnswerPane: false };
          const shrinks = Array.from(scroll.children)
            .filter((el) => getComputedStyle(el).display !== 'none')
            .map((el) => getComputedStyle(el).flexShrink);
          return {
            hasAnswerPane: true,
            clientH: scroll.clientHeight,
            scrollH: scroll.scrollHeight,
            childCount: shrinks.length,
            allFlexShrinkZero: shrinks.every((s) => s === '0'),
          };
        });
        if (info.hasAnswerPane) {
          assert.equal(info.allFlexShrinkZero, true, `${route}: expected all direct children flex-shrink: 0`);
          assert.ok(info.clientH > 200, `${route}: expected usable answer pane height, got ${info.clientH}`);
        }
        checked[route] = info;
      }
      return checked;
    });

    await context.close();
    results.ok =
      results.summary.total > 0 &&
      results.summary.failed === 0 &&
      results.pageErrors.length === 0 &&
      results.consoleErrors.length === 0;
  } catch (err) {
    results.fatalError = err instanceof Error ? err.message : String(err);
    results.ok = false;
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    if (browser) await browser.close().catch(() => {});
    await stopChild(launcher);
    await waitForPortFree(webPort);
    await waitForPortFree(runnerPort);
    await waitForPortFree(dbPort);
    await fs.rm(workRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
    results.finishedAt = new Date().toISOString();
    if (opts.outJson) {
      await fs.mkdir(path.dirname(opts.outJson), { recursive: true });
      await fs.writeFile(opts.outJson, `${JSON.stringify(results, null, 2)}\n`);
    }
  }

  if (!opts.demoOnly) {
    console.log(
      `SUMMARY [${opts.browserName}/${process.platform}]: ${results.summary.passed}/${results.summary.total} passed, ${results.summary.failed} failed, consoleErrors=${results.consoleErrors.length}, expectedConsoleErrors=${results.expectedConsoleErrors.length}, pageErrors=${results.pageErrors.length}`,
    );
  }
  if (!results.ok) {
    if (results.fatalError) console.error('FATAL:', results.fatalError);
    if (launcherLog && (results.summary.total === 0 || results.fatalError)) {
      console.error('LAUNCHER LOG:\n', launcherLog);
    }
    process.exitCode = 1;
  }
}

function isModuleEntrypoint() {
  if (!process.argv[1]) return false;
  const a = path.resolve(process.argv[1]);
  const b = path.resolve(__filename);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

if (isModuleEntrypoint()) {
  main();
}
