import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function parseArgs(argv) {
  const out = {
    releaseDir: null,
    outDir: null,
    reportJson: null,
    pwModule: process.env.DBSTUDIO_PW_MODULE || 'playwright',
    executablePath: process.env.DBSTUDIO_PW_EXECUTABLE || null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--release-dir') out.releaseDir = path.resolve(argv[++i]);
    else if (a === '--out-dir') out.outDir = path.resolve(argv[++i]);
    else if (a === '--report-json') out.reportJson = path.resolve(argv[++i]);
    else if (a === '--pw-module') out.pwModule = argv[++i];
    else if (a === '--executable-path') out.executablePath = path.resolve(argv[++i]);
  }
  if (!out.releaseDir) {
    throw new Error('Usage: node scripts/verify-browser-smoke.mjs --release-dir <dir> [--out-dir <dir>] [--report-json <path>] [--pw-module <spec>] [--executable-path <bin>]');
  }
  return out;
}

async function resolvePlaywrightChromium(pwModuleSpecifier) {
  const loaded = pwModuleSpecifier.startsWith('/') || pwModuleSpecifier.startsWith('.')
    ? await import(pathToFileURL(path.resolve(pwModuleSpecifier)).href)
    : await import(pwModuleSpecifier);
  const chromium = loaded.chromium ?? loaded.default?.chromium;
  if (!chromium) {
    throw new Error(`Could not resolve chromium export from "${pwModuleSpecifier}"`);
  }
  return chromium;
}

async function getFreePort() {
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const p = srv.address().port;
  await new Promise((r) => srv.close(r));
  return p;
}

async function findAvailableMysqlPort(candidates = [33084, 33085, 33086, 33087, 33088, 33089, 33074, 33075, 33076], exclude = new Set()) {
  for (const candidate of candidates) {
    if (exclude.has(candidate)) continue;
    const free = await new Promise((resolve) => {
      const srv = net.createServer();
      srv.once('error', () => resolve(false));
      srv.listen(candidate, '127.0.0.1', () => {
        srv.close(() => resolve(true));
      });
    });
    if (free) return candidate;
  }
  return getFreePort();
}

function attachPipeDrain(child) {
  const chunks = [];
  let total = 0;
  const push = (chunk) => {
    const text = chunk.toString('utf8');
    chunks.push(text);
    total += text.length;
    while (total > 16384 && chunks.length > 1) {
      total -= chunks.shift().length;
    }
  };
  child.stdout?.on('data', push);
  child.stderr?.on('data', push);
  return () => chunks.join('');
}

async function waitForPortFree(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const open = await new Promise((resolve) => {
      const s = net.connect(port, '127.0.0.1', () => { s.destroy(); resolve(true); });
      s.on('error', () => resolve(false));
    });
    if (!open) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function waitForJson(url, timeoutMs = 60000, predicate = () => true, shouldAbort = null, headers = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = '';
  while (Date.now() < deadline) {
    if (typeof shouldAbort === 'function' && shouldAbort()) {
      throw new Error(`Launcher exited before ${url} became ready (${lastErr || 'process exited'})`);
    }
    try {
      const res = await fetch(url, { cache: 'no-store', headers });
      if (res.ok) {
        const json = await res.json();
        if (predicate(json)) return json;
      } else {
        lastErr = `HTTP ${res.status}`;
      }
    } catch (e) {
      lastErr = e.message;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url} (${lastErr})`);
}

function spawnReleaseLauncher(releaseDir, extraEnv) {
  const env = {
    ...process.env,
    DBSTUDIO_NO_BROWSER: '1',
    DBSTUDIO_SETUP_ACCEPT: '1',
    ...extraEnv,
  };
  if (process.platform === 'win32') {
    return spawn(
      'powershell.exe',
      [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', path.join(releaseDir, 'scripts', 'windows-platform.ps1'), 'Launch',
      ],
      { cwd: releaseDir, env, stdio: ['ignore', 'pipe', 'pipe'] },
    );
  }
  const cmd = process.platform === 'darwin' ? './START-DB-STUDIO.command' : './START-DB-STUDIO.sh';
  return spawn(cmd, [], { cwd: releaseDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
}

async function stopReleaseLauncher(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    child.kill('SIGINT');
  }
  const clean = await new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), 15000);
    child.once('exit', () => { clearTimeout(t); resolve(true); });
  });
  if (!clean) {
    try { child.kill('SIGKILL'); } catch {}
  }
}

async function setMonacoContent(page, text) {
  const editor = page.locator('.monaco-editor').first();
  const viewLines = page.locator('.monaco-editor .view-lines').first();
  await viewLines.waitFor({ state: 'visible', timeout: 20000 });
  await editor.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
  await page.waitForTimeout(100);
  await viewLines.click({ position: { x: 24, y: 12 }, force: true });
  await page.keyboard.press('Escape');
  const inputTarget = page.locator(
    '.monaco-editor .native-edit-context, .monaco-editor textarea.inputarea, .monaco-editor textarea',
  ).first();
  if ((await inputTarget.count()) > 0) {
    await inputTarget.focus();
  }
  const hasFocus = await page.evaluate(
    () => Boolean(document.activeElement && document.activeElement.closest('.monaco-editor')),
  );
  if (!hasFocus) {
    await viewLines.click({ position: { x: 24, y: 12 }, force: true });
    await page.waitForTimeout(50);
  }
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+KeyA' : 'Control+KeyA');
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(100);

  // Paste verbatim via clipboard so multi-line DDL does not trigger cascading auto-indent or bracket duplication.
  const clipboardWritten = await page.evaluate(async (t) => {
    try {
      await navigator.clipboard.writeText(t);
      return true;
    } catch {
      return false;
    }
  }, text);
  if (clipboardWritten) {
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+KeyV' : 'Control+KeyV');
    await page.waitForTimeout(150);
  }
  const pastedViaShortcut = await viewLines.evaluate((el) => el.textContent.trim().length > 0);
  if (!pastedViaShortcut) {
    await page.evaluate((t) => {
      const target = document.activeElement
        || document.querySelector('.monaco-editor .native-edit-context, .monaco-editor textarea.inputarea, .monaco-editor textarea');
      if (!target) return;
      const dt = new DataTransfer();
      dt.setData('text/plain', t);
      target.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
    }, text);
    await page.waitForTimeout(150);
  }
  const pastedViaEvent = await viewLines.evaluate((el) => el.textContent.trim().length > 0);
  if (!pastedViaEvent) {
    await page.keyboard.insertText(text);
  }
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.outDir) await fs.mkdir(opts.outDir, { recursive: true });
  const chromium = await resolvePlaywrightChromium(opts.pwModule);

  const egeQuestions = JSON.parse(await fs.readFile(path.join(opts.releaseDir, 'data/sql/exam-grade-easy.json'), 'utf8'));
  const sampleEge = egeQuestions.find((q) => q.id === 'lab-ege-a1') ?? egeQuestions[0];
  const dkhQuestions = JSON.parse(await fs.readFile(path.join(opts.releaseDir, 'data/sql/dangkyhoc-20242.json'), 'utf8'));
  const dkhB2 = dkhQuestions.find((q) => q.id === 'dkh-20242-b2') ?? dkhQuestions[0];
  const qlnsQuestions = JSON.parse(await fs.readFile(path.join(opts.releaseDir, 'data/sql/qlnhasach-20252.json'), 'utf8'));
  const qlnsQ1 = qlnsQuestions.find((q) => q.id === 'qlns-20252-q1') ?? qlnsQuestions[0];

  const tmpBase = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'dbstudio-browser-smoke-'));
  const dataHome = path.join(tmpBase, 'primary-profile');
  const previewHome = path.join(tmpBase, 'preview-profile');
  await fs.mkdir(dataHome, { recursive: true });
  await fs.mkdir(previewHome, { recursive: true });

  const webPort = await getFreePort();
  const runnerPort = await getFreePort();
  const dbPort = await findAvailableMysqlPort();

  const report = {
    verifiedAt: new Date().toISOString(),
    releaseDir: opts.releaseDir,
    platform: process.platform,
    arch: process.arch,
    checks: {},
    telemetry: {
      consoleErrors: [],
      pageErrors: [],
      httpErrors: [],
      expectedProbeResponses: [],
      expectedProbeConsoleLogs: [],
      port3100Requests: 0,
    },
  };

  let primaryLauncher = spawnReleaseLauncher(opts.releaseDir, {
    DBSTUDIO_DATA_HOME: dataHome,
    DBSTUDIO_WEB_PORT: String(webPort),
    DBSTUDIO_RUNNER_PORT: String(runnerPort),
    DB_PORT: String(dbPort),
  });
  const getPrimaryTail = attachPipeDrain(primaryLauncher);

  let browser;
  try {
    // 1-4. Launcher, runtime config, MySQL readiness, SQL Runner readiness
    let rtInfo;
    let health;
    try {
      rtInfo = await waitForJson(
        `http://127.0.0.1:${webPort}/__dbstudio_runtime.json`,
        90000,
        (d) => Boolean(d?.instanceToken && d?.runnerUrl),
        () => primaryLauncher.exitCode !== null,
      );
      assert.equal(rtInfo.runnerUrl, `http://127.0.0.1:${runnerPort}`);
      health = await waitForJson(
        `http://127.0.0.1:${runnerPort}/api/v1/health`,
        60000,
        (d) => d?.status === 'ok' && d?.mysqlAvailable === true && d?.sandboxReady === true,
        () => primaryLauncher.exitCode !== null,
      );
      assert.equal(health.instanceToken, rtInfo.instanceToken);
    } catch (err) {
      err.message = `${err.message}\n--- primary launcher tail ---\n${getPrimaryTail()}`;
      throw err;
    }
    report.checks.launcher_runtime_mysql_runner_ready = {
      passed: true,
      buildSha: rtInfo.buildSha,
      dbPort: rtInfo.dbPort,
      mysqlVersion: health.mysqlVersion,
    };

    browser = await chromium.launch({
      headless: true,
      ...(opts.executablePath ? { executablePath: opts.executablePath } : {}),
    });
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    const page = await context.newPage();

    const pendingTelemetryChecks = [];
    const expectedProbeUrls = [];
    const rawConsoleErrors = [];

    page.on('pageerror', (err) => report.telemetry.pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        // Headless route transitions can cancel an in-flight optional personal-doc HEAD probe cleanly via AbortController.
        if (!/ERR_ABORTED/i.test(text)) {
          rawConsoleErrors.push({ text, url: msg.location()?.url ?? '' });
        }
      }
    });
    page.on('response', (res) => {
      if (res.status() >= 400 && !res.url().endsWith('/favicon.ico')) {
        if (
          res.status() === 404
          && res.request().method() === 'GET'
          && /\/api\/v1\/mock-exams\/[^/]+\/sandboxes\/[^/]+\/schema$/.test(res.url())
        ) {
          pendingTelemetryChecks.push(
            res.json()
              .then((body) => {
                if (body?.error?.code === 'MOCK_SANDBOX_MISSING') {
                  report.telemetry.expectedProbeResponses.push(`404 MOCK_SANDBOX_MISSING ${res.url()}`);
                  expectedProbeUrls.push(res.url());
                } else {
                  report.telemetry.httpErrors.push(`${res.status()} ${res.url()}`);
                }
              })
              .catch(() => {
                report.telemetry.httpErrors.push(`${res.status()} ${res.url()}`);
              }),
          );
        } else {
          report.telemetry.httpErrors.push(`${res.status()} ${res.url()}`);
        }
      }
    });
    page.on('request', (req) => {
      if (/127\.0\.0\.1:3100\b|localhost:3100\b/.test(req.url())) {
        report.telemetry.port3100Requests += 1;
      }
    });

    // Settings diagnostics check
    await page.goto(`http://127.0.0.1:${webPort}/#/settings`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(300);
    const settingsText = await page.locator('body').innerText();
    assert.match(settingsText, /1\.0\.0/);
    report.checks.settings_diagnostics_ui = { passed: true };

    // 5-7. SQL Lab: guard null expectedPreview, init sandbox, run SQL, UI grading fail + pass
    await page.goto(`http://127.0.0.1:${webPort}/#/sql`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#sql-exam-set-select', { timeout: 15000 });
    const dkhOptionValue = await page.locator('#sql-exam-set-select option').evaluateAll((optsList) => {
      const m = optsList.find((o) => o.textContent && o.textContent.includes('DangKyHoc'));
      return m ? m.value : null;
    });
    assert.ok(dkhOptionValue, 'Expected DangKyHoc option in #sql-exam-set-select');
    await page.selectOption('#sql-exam-set-select', dkhOptionValue);
    for (let step = 0; step < 10; step += 1) {
      if (await page.locator('h2', { hasText: 'B.2' }).isVisible().catch(() => false)) break;
      await page.getByRole('button', { name: 'Câu sau' }).click();
      await page.waitForTimeout(150);
    }
    await page.waitForSelector('h2:has-text("B.2")', { timeout: 10000 });

    // Regression guard: clicking 'Kết quả mong đợi' when expectedPreview is null must not crash React
    await page.getByRole('tab', { name: /Kết quả mong đợi/i }).click();
    await page.waitForSelector('text=chưa có bảng kết quả mong đợi xem trước', { timeout: 5000 });
    await page.getByRole('tab', { name: /Kết quả MySQL/i }).click();

    const initBtn = page.getByRole('button', { name: /Khởi tạo sandbox/i });
    await initBtn.scrollIntoViewIfNeeded();
    await initBtn.click();
    await page.waitForSelector('button:has-text("Reset dataset")', { timeout: 25000 });

    await setMonacoContent(page, 'SELECT 1 AS smoke_check;');
    const runBtn = page.getByRole('button', { name: /^Run SQL$/i });
    await runBtn.scrollIntoViewIfNeeded();
    await runBtn.click();
    await page.waitForSelector('text=smoke_check', { timeout: 15000 });
    report.checks.sql_sandbox_and_query_ui = { passed: true, questionId: dkhB2.id };

    // UI grading FAIL
    await setMonacoContent(page, 'SELECT 999 AS wrong;');
    const gradeBtn = page.getByRole('button', { name: /^Chấm bài$/i });
    await gradeBtn.scrollIntoViewIfNeeded();
    const [uiFailResp] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/v1/sql/grade') && r.request().method() === 'POST', { timeout: 15000 }),
      gradeBtn.click(),
    ]);
    assert.equal(uiFailResp.status(), 200);
    const uiFailJson = await uiFailResp.json();
    assert.equal(uiFailJson.passed, false);
    await page.waitForSelector('text=Chưa chính xác', { timeout: 10000 });

    // UI grading PASS
    await setMonacoContent(page, dkhB2.referenceSolution);
    await gradeBtn.scrollIntoViewIfNeeded();
    const [uiPassResp] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/v1/sql/grade') && r.request().method() === 'POST', { timeout: 15000 }),
      gradeBtn.click(),
    ]);
    assert.equal(uiPassResp.status(), 200);
    const uiPassJson = await uiPassResp.json();
    assert.equal(
      uiPassJson.passed,
      true,
      `Expected PASS grade, got: ${JSON.stringify(uiPassJson)} | sent: ${JSON.stringify(uiPassResp.request().postDataJSON())}`,
    );
    await page.waitForSelector('text=Chính xác', { timeout: 10000 });

    // Runner API grade verification for DDL schema question lab-ege-a1
    const sess = await fetch(`http://127.0.0.1:${runnerPort}/api/v1/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DBStudio-Client': 'db-studio-web' },
      body: '{}',
    }).then((r) => r.json());
    const authHeaders = { 'Content-Type': 'application/json', 'X-DBStudio-Session': sess.sessionToken };
    const passGrade = await fetch(`http://127.0.0.1:${runnerPort}/api/v1/sql/grade`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ questionId: sampleEge.id, sql: sampleEge.referenceSolution }),
    }).then((r) => r.json());
    const failGrade = await fetch(`http://127.0.0.1:${runnerPort}/api/v1/sql/grade`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ questionId: sampleEge.id, sql: 'SELECT 999 AS wrong;' }),
    }).then((r) => r.json());
    assert.equal(passGrade.passed, true);
    assert.equal(failGrade.passed, false);
    report.checks.sql_grade_pass_and_fail = {
      passed: true,
      uiQuestionId: dkhB2.id,
      uiPassEarnedPoints: uiPassJson.earnedPoints,
      apiQuestionId: sampleEge.id,
      apiEarnedPoints: passGrade.earnedPoints,
    };

    // 8-11. CK Lab Mock Exam (QLNhaSach 20252): submit, auto-grade, mixed grading (Q1), review & filter stability
    await page.goto(`http://127.0.0.1:${webPort}/#/sql-mock-exam`, { waitUntil: 'networkidle' });
    const qlnsItem = page.locator('.exam-selector-item', { hasText: 'QLNhaSach' }).first();
    await qlnsItem.waitFor({ state: 'visible', timeout: 25000 });
    await qlnsItem.click();
    await page.waitForSelector('button:has-text("Bắt đầu thi")', { timeout: 25000 });
    await page.getByRole('button', { name: /Bắt đầu thi/i }).click();
    await setMonacoContent(page, qlnsQ1.referenceSolution);
    await page.waitForSelector('text=Đã nhập 1/10', { timeout: 15000 });
    await page.waitForSelector('text=Đã lưu cục bộ', { timeout: 15000 });
    await page.getByRole('button', { name: /Nộp bài/i }).click();
    await page.getByRole('button', { name: /Xác nhận nộp/i }).click();
    await page.waitForSelector('h2:has-text("Báo cáo & Chấm bài SQL")', { timeout: 45000 });
    try {
      await page.waitForSelector('text=Phần SQL đã đạt · cần đối chiếu sơ đồ', { timeout: 45000 });
    } catch (err) {
      const gradingDump = await page.evaluate(() => ({
        subtitle: document.querySelector('.sql-mock-exam .subtitle, .sql-exam-grading p')?.textContent ?? '',
        gradingText: (document.querySelector('.sql-exam-grading')?.innerText ?? document.body.innerText).slice(0, 2000),
      })).catch(() => null);
      throw new Error(`${err.message}\n--- sql-exam-grading dump ---\n${JSON.stringify(gradingDump, null, 2)}`);
    }

    const scrollBefore = await page.evaluate(() => {
      const el = document.querySelector('.workspace-scroll-page');
      if (el) el.scrollTop = 320;
      const ws = document.querySelector('.exam-review-workspace');
      return { top: el?.scrollTop ?? 0, width: ws?.getBoundingClientRect().width ?? 0 };
    });
    await page.getByRole('button', { name: /^Đúng \(0\)/ }).click();
    await page.waitForSelector('.exam-review-empty-state', { timeout: 5000 });
    const scrollDuringEmpty = await page.evaluate(() => ({
      top: document.querySelector('.workspace-scroll-page')?.scrollTop ?? 0,
      width: document.querySelector('.exam-review-workspace')?.getBoundingClientRect().width ?? 0,
    }));
    assert.ok(Math.abs(scrollDuringEmpty.top - scrollBefore.top) <= 2);
    assert.ok(Math.abs(scrollDuringEmpty.width - scrollBefore.width) <= 1);
    await page.getByRole('button', { name: /Xem tất cả câu hỏi/i }).click();
    if (opts.outDir) {
      await page.screenshot({ path: path.join(opts.outDir, `browser-smoke-${process.platform}-ck-lab.png`) });
    }
    report.checks.ck_lab_mixed_and_review_filters = {
      passed: true,
      scrollDeltaPx: Math.abs(scrollDuringEmpty.top - scrollBefore.top),
      widthDeltaPx: Math.abs(scrollDuringEmpty.width - scrollBefore.width),
    };

    // 12a. Bundled PDF file validity check (binary endpoint)
    const pdfRes = await page.request.get(`http://127.0.0.1:${webPort}/bundled-docs/exam-khang-gk`);
    assert.equal(pdfRes.status(), 200);
    assert.match(pdfRes.headers()['content-type'] ?? '', /application\/pdf/i);
    const pdfBuf = await pdfRes.body();
    assert.equal(pdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');
    report.checks.bundled_pdf_file_valid = { passed: true, bytes: pdfBuf.length };

    // 12b. Bundled PDF viewer route opened (iframe geometry + title, headless plugin rasterization caveat noted)
    await page.goto(`http://127.0.0.1:${webPort}/#/document-viewer?materialId=exam-khang-gk&page=1`, { waitUntil: 'networkidle' });
    await page.waitForSelector('iframe.doc-viewer-frame', { timeout: 10000 });
    const frameMeta = await page.evaluate(() => {
      const iframe = document.querySelector('iframe.doc-viewer-frame');
      const rect = iframe?.getBoundingClientRect();
      return {
        src: iframe?.getAttribute('src') ?? '',
        width: rect?.width ?? 0,
        height: rect?.height ?? 0,
        bodyText: document.body.innerText,
      };
    });
    assert.ok(frameMeta.src.includes('/bundled-docs/exam-khang-gk'), `Unexpected iframe src: ${frameMeta.src}`);
    assert.ok(frameMeta.width > 200 && frameMeta.height > 200, `Unexpected iframe box: ${frameMeta.width}x${frameMeta.height}`);
    assert.match(frameMeta.bodyText, /Thầy Khang/);
    assert.equal(frameMeta.bodyText.includes('gặp trở ngại'), false);
    report.checks.bundled_pdf_viewer_opened = {
      passed: true,
      iframeWidth: frameMeta.width,
      iframeHeight: frameMeta.height,
      note: 'Verified iframe load, src=/bundled-docs/exam-khang-gk, and non-collapsed frame dimensions; headless Chromium PDF plugin pixel rendering varies by runner.',
    };

    // Ivory Dark toggle verification (navigate back to AppShell route since DocumentViewer renders standalone)
    await page.goto(`http://127.0.0.1:${webPort}/#/sql-mock-exam`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: /Chuyển sang Ivory Dark/i }).click();
    const darkTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    assert.equal(darkTheme, 'ivory-dark');
    if (opts.outDir) {
      await page.screenshot({ path: path.join(opts.outDir, `browser-smoke-${process.platform}-ivory-dark.png`) });
    }
    await page.getByRole('button', { name: /Chuyển sang Ivory Light/i }).click();
    report.checks.ivory_dark_theme_toggle = { passed: true };

    // 13. Progress persistence across reload
    const progAfterExam = await waitForJson(
      `http://127.0.0.1:${webPort}/api/local/progress`,
      15000,
      (d) => d?.exists === true && d?.revision >= 1,
      () => primaryLauncher.exitCode !== null,
      { 'X-DBStudio-Instance-Token': rtInfo.instanceToken },
    );
    assert.equal(progAfterExam.exists, true);
    assert.ok(progAfterExam.revision >= 1);
    await page.reload({ waitUntil: 'networkidle' });
    const historyBanner = page.locator('text=Báo cáo & Chấm bài SQL').or(page.locator('text=Lịch sử phiên thi SQL')).first();
    await historyBanner.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await historyBanner.isVisible(), true);
    report.checks.progress_persistence = { passed: true, revision: progAfterExam.revision };

    // 15 (Part A). ProfileLock conflict check while primary runs
    const conflictPortWeb = await getFreePort();
    const conflictPortRun = await getFreePort();
    const contender = spawnReleaseLauncher(opts.releaseDir, {
      DBSTUDIO_DATA_HOME: dataHome,
      DBSTUDIO_WEB_PORT: String(conflictPortWeb),
      DBSTUDIO_RUNNER_PORT: String(conflictPortRun),
      DB_PORT: String(dbPort),
    });
    attachPipeDrain(contender);
    const contenderExit = await new Promise((r) => contender.once('close', r));
    assert.notEqual(contenderExit, 0);

    // 15 (Part B). Preview isolation check
    const prevWeb = await getFreePort();
    const prevRun = await getFreePort();
    const prevDb = await findAvailableMysqlPort(undefined, new Set([dbPort]));
    const prevLauncher = spawnReleaseLauncher(opts.releaseDir, {
      DBSTUDIO_DATA_HOME: previewHome,
      DBSTUDIO_PREVIEW: '1',
      DBSTUDIO_WEB_PORT: String(prevWeb),
      DBSTUDIO_RUNNER_PORT: String(prevRun),
      DB_PORT: String(prevDb),
    });
    const getPrevTail = attachPipeDrain(prevLauncher);
    try {
      const prevRt = await waitForJson(
        `http://127.0.0.1:${prevWeb}/__dbstudio_runtime.json`,
        60000,
        (d) => Boolean(d?.instanceToken),
        () => prevLauncher.exitCode !== null,
      );
      assert.equal(prevRt.previewMode, true);
      report.checks.profile_lock_and_preview_isolation = { passed: true, contenderExit, previewMode: prevRt.previewMode };
    } catch (err) {
      err.message = `${err.message}\n--- preview launcher tail ---\n${getPrevTail()}`;
      throw err;
    } finally {
      await stopReleaseLauncher(prevLauncher);
      await waitForPortFree(prevWeb);
      await waitForPortFree(prevRun);
      await waitForPortFree(prevDb);
    }

    await Promise.allSettled(pendingTelemetryChecks);
    const remainingProbeUrls = [...expectedProbeUrls];
    for (const entry of rawConsoleErrors) {
      const is404Resource = /Failed to load resource:.*404/i.test(entry.text);
      const matchIdx = is404Resource
        ? remainingProbeUrls.findIndex((u) => !entry.url || entry.url === u)
        : -1;
      if (matchIdx !== -1) {
        remainingProbeUrls.splice(matchIdx, 1);
        report.telemetry.expectedProbeConsoleLogs.push(entry.url ? `${entry.text} (${entry.url})` : entry.text);
      } else {
        report.telemetry.consoleErrors.push(entry.url ? `${entry.text} (${entry.url})` : entry.text);
      }
    }

    await browser.close();
    browser = null;

    // 14 & 16. Clean stop + normal restart persistence check (kernel offline isolation verified separately in verify-clean-machine-states.mjs)
    await stopReleaseLauncher(primaryLauncher);
    primaryLauncher = null;
    assert.equal(await waitForPortFree(webPort), true);
    assert.equal(await waitForPortFree(runnerPort), true);
    assert.equal(await waitForPortFree(dbPort), true);

    const offWeb = await getFreePort();
    const offRun = await getFreePort();
    const offLauncher = spawnReleaseLauncher(opts.releaseDir, {
      DBSTUDIO_DATA_HOME: dataHome,
      DBSTUDIO_WEB_PORT: String(offWeb),
      DBSTUDIO_RUNNER_PORT: String(offRun),
      DB_PORT: String(dbPort),
    });
    const getRestartTail = attachPipeDrain(offLauncher);
    try {
      const offRt = await waitForJson(
        `http://127.0.0.1:${offWeb}/__dbstudio_runtime.json`,
        60000,
        (d) => Boolean(d?.instanceToken),
        () => offLauncher.exitCode !== null,
      );
      const progRestart = await fetch(`http://127.0.0.1:${offWeb}/api/local/progress`, {
        headers: { 'X-DBStudio-Instance-Token': offRt.instanceToken },
      }).then((r) => r.json());
      assert.equal(progRestart.exists, true);
      assert.equal(progRestart.revision, progAfterExam.revision);
      report.checks.clean_shutdown_and_restart_persistence = {
        passed: true,
        networkIsolated: false,
        persistedRevision: progRestart.revision,
        note: 'Normal restart persistence only; kernel-enforced offline isolation is verified in verify-clean-machine-states.mjs.',
      };
    } catch (err) {
      err.message = `${err.message}\n--- restart launcher tail ---\n${getRestartTail()}`;
      throw err;
    } finally {
      await stopReleaseLauncher(offLauncher);
      assert.equal(await waitForPortFree(offWeb), true);
      assert.equal(await waitForPortFree(offRun), true);
      assert.equal(await waitForPortFree(dbPort), true);
    }

    assert.equal(report.telemetry.port3100Requests, 0, 'Must never request stale dev port 3100');
    assert.equal(report.telemetry.httpErrors.length, 0, `HTTP errors found: ${report.telemetry.httpErrors.join('; ')}`);
    assert.equal(report.telemetry.pageErrors.length, 0, `Page errors found: ${report.telemetry.pageErrors.join('; ')}`);
    assert.equal(report.telemetry.consoleErrors.length, 0, `Console errors found: ${report.telemetry.consoleErrors.join('; ')}`);

    report.ok = true;
    const text = JSON.stringify(report, null, 2);
    if (opts.reportJson) {
      await fs.mkdir(path.dirname(opts.reportJson), { recursive: true });
      await fs.writeFile(opts.reportJson, text + '\n');
    }
    console.log(text);
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (primaryLauncher) await stopReleaseLauncher(primaryLauncher);
    await fs.rm(tmpBase, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('[verify-browser-smoke] FAILED:', err);
  process.exit(1);
});
