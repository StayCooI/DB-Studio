import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

async function waitForCondition(predicate, timeoutMs = 15000, description = 'condition', intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  let lastDetail = '';
  while (Date.now() < deadline) {
    try {
      const outcome = await predicate();
      if (outcome && outcome.ok) return outcome.value;
      lastDetail = outcome?.detail || '';
    } catch (err) {
      lastDetail = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for ${description}${lastDetail ? ` (${lastDetail})` : ''}`);
}

export function extractProgressSnapshotSummary(
  record,
  {
    expectedExamSetId = 'qlnhasach-20252',
    expectedQuestionId = 'qlns-20252-q1',
    expectedPracticeQuestionId = 'dkh-20242-b2',
  } = {},
) {
  assert.equal(record?.exists, true, 'Progress snapshot must exist on disk');
  assert.equal(typeof record?.revision, 'number', 'Progress snapshot must carry a numeric revision');
  assert.ok(Number.isFinite(record.revision) && record.revision >= 1, `Invalid progress revision: ${record?.revision}`);
  const tables = record?.payload?.tables;
  assert.ok(tables && typeof tables === 'object' && !Array.isArray(tables), 'Progress snapshot missing payload.tables');

  const tablesDigest = crypto.createHash('sha256').update(JSON.stringify(tables), 'utf8').digest('hex');
  const sessions = Array.isArray(tables.sqlMockExamSessions) ? tables.sqlMockExamSessions : [];
  const submissions = Array.isArray(tables.sqlExamSubmissions) ? tables.sqlExamSubmissions : [];
  const gradingResults = Array.isArray(tables.sqlExamGradingResults) ? tables.sqlExamGradingResults : [];
  const sqlDrafts = Array.isArray(tables.sqlDrafts) ? tables.sqlDrafts : [];
  const mistakeRecords = Array.isArray(tables.mistakeRecords) ? tables.mistakeRecords : [];
  const preferences = Array.isArray(tables.preferences) ? tables.preferences : [];

  const closedSessions = sessions.filter((s) => s && s.sessionId && s.status !== 'active');
  const matchingSessions = closedSessions
    .filter((s) => s.examSetId === expectedExamSetId)
    .sort((a, b) => Number(b.submittedAt ?? b.startedAt ?? 0) - Number(a.submittedAt ?? a.startedAt ?? 0));
  const examSession = matchingSessions[0] ?? null;
  const examAttemptId = examSession?.sessionId ?? null;
  const submission = examAttemptId
    ? submissions.find((sub) => sub?.submissionId === examAttemptId || sub?.sessionId === examAttemptId) ?? null
    : null;
  const submittedQuestion = submission && Array.isArray(submission.questions)
    ? submission.questions.find((q) => q?.questionId === expectedQuestionId) ?? null
    : null;
  const rawSubmittedSql = submittedQuestion?.sql ?? examSession?.drafts?.[expectedQuestionId] ?? null;
  const submittedSqlNormalized = typeof rawSubmittedSql === 'string'
    ? rawSubmittedSql.replace(/\r\n/g, '\n').trim()
    : null;
  const gradingRow = examAttemptId
    ? gradingResults.find((g) => g?.submissionId === examAttemptId) ?? null
    : null;
  const questionGrade = gradingRow?.questions?.[expectedQuestionId] ?? null;
  const practiceDraft = expectedPracticeQuestionId
    ? sqlDrafts.find((d) => d?.questionId === expectedPracticeQuestionId) ?? null
    : null;

  return {
    revision: record.revision,
    sha256: typeof record.sha256 === 'string' ? record.sha256 : null,
    tablesDigest,
    examAttemptId,
    examHistoryIds: closedSessions.map((s) => s.sessionId).sort(),
    submissionId: submission?.submissionId ?? null,
    submittedSqlNormalized,
    gradingStatus: questionGrade?.status ?? null,
    gradePassed: questionGrade?.grade?.passed ?? null,
    sqlDraftCount: sqlDrafts.length,
    practiceDraftSql: typeof practiceDraft?.sql === 'string' ? practiceDraft.sql.replace(/\r\n/g, '\n').trim() : null,
    mistakeCount: mistakeRecords.length,
    preferenceKeys: preferences.map((p) => p?.key).filter(Boolean).sort(),
  };
}

export function assertProgressPersistenceContract({
  afterExam,
  afterReload,
  beforeStop,
  afterRestart,
  expectedExamSetId = 'qlnhasach-20252',
  expectedQuestionId = 'qlns-20252-q1',
  expectedSql,
  expectedGradingStatus = 'mixed_sql_passed',
  expectedPracticeQuestionId = 'dkh-20242-b2',
  ackedPutRevisions = [],
}) {
  const sExam = afterExam ? extractProgressSnapshotSummary(afterExam, { expectedExamSetId, expectedQuestionId, expectedPracticeQuestionId }) : null;
  const sReload = afterReload ? extractProgressSnapshotSummary(afterReload, { expectedExamSetId, expectedQuestionId, expectedPracticeQuestionId }) : null;
  const sBeforeStop = extractProgressSnapshotSummary(beforeStop, { expectedExamSetId, expectedQuestionId, expectedPracticeQuestionId });
  const sRestart = extractProgressSnapshotSummary(afterRestart, { expectedExamSetId, expectedQuestionId, expectedPracticeQuestionId });

  if (sExam && sReload) {
    assert.ok(
      sReload.revision >= sExam.revision,
      `Progress revision regressed across reload: afterExam=${sExam.revision}, afterReload=${sReload.revision}`,
    );
  }
  if (sReload) {
    assert.ok(
      sBeforeStop.revision >= sReload.revision,
      `Progress revision regressed before shutdown: afterReload=${sReload.revision}, beforeStop=${sBeforeStop.revision}`,
    );
  } else if (sExam) {
    assert.ok(
      sBeforeStop.revision >= sExam.revision,
      `Progress revision regressed before shutdown: afterExam=${sExam.revision}, beforeStop=${sBeforeStop.revision}`,
    );
  }

  assert.ok(
    sRestart.revision >= sBeforeStop.revision,
    `Progress revision regressed across restart: beforeStop=${sBeforeStop.revision}, afterRestart=${sRestart.revision}`,
  );

  let lateFlushExplanation = null;
  if (sRestart.revision === sBeforeStop.revision) {
    assert.equal(
      sRestart.tablesDigest,
      sBeforeStop.tablesDigest,
      'Progress tables digest mutated across restart despite equal revision',
    );
    if (sBeforeStop.sha256 && sRestart.sha256) {
      assert.equal(sRestart.sha256, sBeforeStop.sha256, 'Progress file SHA-256 changed across restart despite equal revision');
    }
  } else {
    const ackedMatch = ackedPutRevisions.find(
      (entry) => Number(entry?.revision) === sRestart.revision
        && (!entry?.sha256 || !sRestart.sha256 || entry.sha256 === sRestart.sha256),
    );
    assert.ok(
      ackedMatch,
      `Unacknowledged revision jump across restart (${sBeforeStop.revision} -> ${sRestart.revision}; acked=${JSON.stringify(ackedPutRevisions)})`,
    );
    lateFlushExplanation = `Graceful shutdown flushed late HTTP-200 acknowledged revision ${sRestart.revision} (sha256=${sRestart.sha256 ?? 'n/a'}).`;
  }

  for (const [label, snap] of [['beforeStop', sBeforeStop], ['afterRestart', sRestart]]) {
    assert.ok(snap.examAttemptId, `${label}: Missing closed exam attempt ID for ${expectedExamSetId}`);
    assert.ok(snap.examHistoryIds.includes(snap.examAttemptId), `${label}: Missing exam history entry ${snap.examAttemptId}`);
    assert.ok(snap.submissionId, `${label}: Missing submission record for ${snap.examAttemptId}`);
    if (typeof expectedSql === 'string' && expectedSql.trim()) {
      assert.equal(snap.submittedSqlNormalized, expectedSql.replace(/\r\n/g, '\n').trim(), `${label}: Submitted SQL mismatch`);
    }
    assert.equal(snap.gradingStatus, expectedGradingStatus, `${label}: Unexpected grading status for ${expectedQuestionId}`);
    assert.equal(snap.gradePassed, true, `${label}: Expected grade.passed === true for ${expectedQuestionId}`);
    assert.ok(snap.sqlDraftCount >= 1, `${label}: Expected saved SQL practice draft progress`);
  }

  assert.equal(sRestart.examAttemptId, sBeforeStop.examAttemptId, 'Exam attempt ID changed across restart');
  assert.deepEqual(sRestart.examHistoryIds, sBeforeStop.examHistoryIds, 'Exam history IDs lost or altered across restart');
  assert.equal(sRestart.submittedSqlNormalized, sBeforeStop.submittedSqlNormalized, 'Submitted SQL altered across restart');
  assert.equal(sRestart.gradingStatus, sBeforeStop.gradingStatus, 'Grading status altered across restart');
  assert.equal(sRestart.gradePassed, sBeforeStop.gradePassed, 'Grading pass flag altered across restart');
  assert.ok(sRestart.sqlDraftCount >= sBeforeStop.sqlDraftCount, 'SQL practice drafts count shrank across restart');
  assert.ok(sRestart.mistakeCount >= sBeforeStop.mistakeCount, 'Mistake records count shrank across restart');

  return {
    passed: true,
    revisions: {
      afterExam: sExam?.revision ?? null,
      afterReload: sReload?.revision ?? null,
      beforeStop: sBeforeStop.revision,
      afterRestart: sRestart.revision,
    },
    examAttemptId: sRestart.examAttemptId,
    examHistoryCount: sRestart.examHistoryIds.length,
    snapshotSha256: sRestart.sha256,
    tablesDigest: sRestart.tablesDigest,
    lateFlushExplanation,
  };
}

async function waitForProgressMirrorSettled(page, webPort, token, tracker, { expectedExamSetId, expectedQuestionId, timeoutMs = 15000 } = {}) {
  return waitForCondition(async () => {
    if (tracker.inFlightPuts > 0) {
      return { ok: false, detail: `inFlightPuts=${tracker.inFlightPuts}` };
    }
    let lsState = null;
    if (!page.isClosed()) {
      lsState = await page.evaluate(() => ({
        dirty: window.localStorage.getItem('dbstudio.progressMirrorDirty'),
        lastMirrorRevision: Number(window.localStorage.getItem('dbstudio.lastProgressMirrorRevision') ?? 0),
      }));
      if (lsState.dirty === '1') {
        return { ok: false, detail: 'localStorage progressMirrorDirty=1' };
      }
    }
    const res = await fetch(`http://127.0.0.1:${webPort}/api/local/progress`, {
      cache: 'no-store',
      headers: { 'X-DBStudio-Instance-Token': token },
    });
    if (!res.ok) {
      return { ok: false, detail: `GET /api/local/progress HTTP ${res.status}` };
    }
    const record = await res.json();
    if (!record?.exists || typeof record.revision !== 'number' || record.revision < 1) {
      return { ok: false, detail: `exists=${record?.exists} rev=${record?.revision}` };
    }
    if (lsState && lsState.lastMirrorRevision > 0 && record.revision < lsState.lastMirrorRevision) {
      return { ok: false, detail: `disk rev ${record.revision} < mirrored rev ${lsState.lastMirrorRevision}` };
    }
    const maxAcked = tracker.ackedPutRevisions.reduce((m, e) => Math.max(m, Number(e?.revision ?? 0)), 0);
    if (maxAcked > 0 && record.revision < maxAcked) {
      return { ok: false, detail: `disk rev ${record.revision} < acked PUT rev ${maxAcked}` };
    }
    if (expectedExamSetId && expectedQuestionId) {
      try {
        const snap = extractProgressSnapshotSummary(record, { expectedExamSetId, expectedQuestionId });
        if (!snap.examAttemptId || !snap.submissionId || snap.gradingStatus !== 'mixed_sql_passed' || snap.gradePassed !== true) {
          return { ok: false, detail: `awaiting exam grade sync (status=${snap.gradingStatus})` };
        }
      } catch (err) {
        return { ok: false, detail: err instanceof Error ? err.message : String(err) };
      }
    }
    if (tracker.inFlightPuts > 0) {
      return { ok: false, detail: `put started during check` };
    }
    return { ok: true, value: record };
  }, timeoutMs, 'progress mirror settled on disk');
}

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
    try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch {}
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

export function normalizeEditorSql(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n');
}

export async function readMonacoEditorValue(
  page,
  { allowClipboardFallback = true, platform = process.platform } = {},
) {
  const probed = await page
    .evaluate(() => {
      const w = window;
      let modelValue = null;
      let controlledValue = null;
      let source = null;

      try {
        const editors = w.monaco?.editor?.getEditors?.();
        if (Array.isArray(editors) && editors.length > 0) {
          const active =
            editors.find((ed) => Boolean(ed?.getDomNode?.()?.closest?.('.monaco-editor'))) ?? editors[0];
          if (typeof active?.getValue === 'function') {
            modelValue = active.getValue();
            source = 'window.monaco.editor';
          }
        }
        if (modelValue === null) {
          const models = w.monaco?.editor?.getModels?.();
          if (Array.isArray(models) && models.length > 0 && typeof models[0]?.getValue === 'function') {
            modelValue = models[0].getValue();
            source = 'window.monaco.model';
          }
        }
      } catch {
        // ignore and try React fiber lookup
      }

      const roots = [
        document.querySelector('.monaco-editor'),
        document.querySelector('.sql-monaco-editor'),
      ].filter(Boolean);

      for (const root of roots) {
        const fiberKey = Object.keys(root).find(
          (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'),
        );
        let f = fiberKey ? root[fiberKey] : null;
        for (let depth = 0; depth < 12 && f; depth += 1, f = f.return) {
          if (modelValue === null) {
            let hook = f.memoizedState;
            while (hook) {
              const cand = hook.memoizedState;
              const ed =
                cand && typeof cand.getValue === 'function' && typeof cand.getModel === 'function'
                  ? cand
                  : cand?.current &&
                      typeof cand.current.getValue === 'function' &&
                      typeof cand.current.getModel === 'function'
                    ? cand.current
                    : null;
              if (ed) {
                modelValue = ed.getValue();
                source = source ?? 'react.fiber.editor';
                break;
              }
              hook = hook.next;
            }
          }
          const props = f.memoizedProps;
          if (
            controlledValue === null &&
            props &&
            typeof props === 'object' &&
            typeof props.value === 'string' &&
            typeof props.onChange === 'function' &&
            ('schemaKey' in props || 'tables' in props || 'language' in props || 'defaultLanguage' in props)
          ) {
            controlledValue = props.value;
            source = source ? `${source}+react.props` : 'react.props';
          }
        }
      }

      if (modelValue !== null) {
        return {
          available: true,
          source: source ?? 'monaco.editor',
          modelValue,
          controlledValue: null,
          value: modelValue,
        };
      }
      if (controlledValue !== null) {
        return {
          available: true,
          source,
          modelValue: null,
          controlledValue,
          value: controlledValue,
        };
      }
      return { available: false, source: null, modelValue: null, controlledValue: null, value: null };
    })
    .catch(() => ({ available: false, source: null, modelValue: null, controlledValue: null, value: null }));

  if (probed?.available) {
    return probed;
  }

  if (!allowClipboardFallback) {
    return probed;
  }

  const modKey = platform === 'darwin' ? 'Meta' : 'Control';
  const sentinel = '__DBSTUDIO_CLIP_EMPTY__';
  const copied = await (async () => {
    try {
      const initOk = await page.evaluate(async (s) => {
        try {
          await navigator.clipboard.writeText(s);
          return true;
        } catch {
          return false;
        }
      }, sentinel);
      if (!initOk) return null;
      await page.keyboard.press(`${modKey}+KeyA`);
      await page.keyboard.press(`${modKey}+KeyC`);
      const txt = await page.evaluate(async () => {
        try {
          return await navigator.clipboard.readText();
        } catch {
          return null;
        }
      });
      await page.evaluate(async () => {
        try {
          await navigator.clipboard.writeText('');
        } catch {
          // ignore
        }
      });
      if (txt === null) return null;
      return txt === sentinel ? '' : txt;
    } catch {
      return null;
    }
  })();

  if (copied !== null) {
    return {
      available: true,
      source: 'clipboard-readback',
      modelValue: null,
      controlledValue: null,
      value: copied,
    };
  }
  return { available: false, source: null, modelValue: null, controlledValue: null, value: null };
}

function editorSnapshotMatches(snap, expectedNorm) {
  if (!snap || !snap.available) return false;
  if (snap.modelValue !== null && normalizeEditorSql(snap.modelValue) !== expectedNorm) return false;
  if (snap.controlledValue !== null && normalizeEditorSql(snap.controlledValue) !== expectedNorm) return false;
  return normalizeEditorSql(snap.value) === expectedNorm;
}

function detectDuplicateSql(actualNorm, expectedNorm) {
  if (!expectedNorm || !actualNorm) return false;
  return actualNorm.includes(`${expectedNorm}${expectedNorm}`) || (actualNorm.length >= expectedNorm.length * 2 && actualNorm.split(expectedNorm).length >= 3);
}

export async function setMonacoContent(
  page,
  text,
  {
    platform = process.platform,
    clearTimeoutMs = 3000,
    strategyTimeoutMs = 3000,
    settleMs = 250,
    pollIntervalMs = 50,
    maxAttempts = 2,
  } = {},
) {
  const expected = normalizeEditorSql(text);
  const modKey = platform === 'darwin' ? 'Meta' : 'Control';
  const trace = [];
  let lastSnap = { available: false, source: null, modelValue: null, controlledValue: null, value: null };

  const editor = page.locator('.monaco-editor').first();
  const viewLines = page.locator('.monaco-editor .view-lines').first();
  await viewLines.waitFor({ state: 'visible', timeout: 20000 });
  await editor.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest' }));

  const waitAnimationFrames = () =>
    page
      .evaluate(
        () =>
          new Promise((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(resolve));
          }),
      )
      .catch(() => {});

  const focusEditorInput = async () => {
    await viewLines.click({ position: { x: 24, y: 12 }, force: true });
    await page.keyboard.press('Escape');
    const inputTarget = page
      .locator('.monaco-editor .native-edit-context, .monaco-editor textarea.inputarea, .monaco-editor textarea')
      .first();
    if ((await inputTarget.count()) > 0) {
      await inputTarget.focus();
    }
    const hasFocus = await page.evaluate(() =>
      Boolean(document.activeElement && document.activeElement.closest('.monaco-editor')),
    );
    if (!hasFocus) {
      await viewLines.click({ position: { x: 24, y: 12 }, force: true });
      await page.waitForTimeout(Math.min(50, settleMs));
    }
  };

  const clearClipboardSafe = async () => {
    await page
      .evaluate(async () => {
        try {
          await navigator.clipboard.writeText('');
        } catch {
          // ignore if clipboard permission not granted
        }
      })
      .catch(() => {});
  };

  const pollUntil = async (predicate, timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const snap = await readMonacoEditorValue(page, { allowClipboardFallback: false, platform });
      lastSnap = snap;
      const verdict = predicate(snap);
      if (verdict === 'matched' || verdict === 'abort') {
        return { verdict, snap };
      }
      if (Date.now() >= deadline) {
        const fbSnap = snap.available
          ? snap
          : await readMonacoEditorValue(page, { allowClipboardFallback: true, platform });
        lastSnap = fbSnap;
        const fbVerdict = predicate(fbSnap);
        return { verdict: fbVerdict === 'matched' ? 'matched' : 'timeout', snap: fbSnap };
      }
      await page.waitForTimeout(pollIntervalMs);
    }
  };

  const waitForReadableModel = async () => {
    const res = await pollUntil((s) => (s.available ? 'matched' : 'pending'), clearTimeoutMs);
    if (res.verdict !== 'matched') {
      throw new Error('Monaco editor model/value is not inspectable for deterministic input.');
    }
  };

  const clearEditorAndVerifyEmpty = async (reason) => {
    await focusEditorInput();
    for (let c = 0; c < 3; c += 1) {
      await page.keyboard.press(`${modKey}+KeyA`);
      await page.keyboard.press('Backspace');
      const cleared = await pollUntil((s) => (editorSnapshotMatches(s, '') ? 'matched' : 'pending'), clearTimeoutMs);
      if (cleared.verdict === 'matched') {
        await page.waitForTimeout(Math.min(120, settleMs));
        await waitAnimationFrames();
        const recheck = await readMonacoEditorValue(page, { allowClipboardFallback: false, platform });
        lastSnap = recheck;
        if (editorSnapshotMatches(recheck, '')) {
          trace.push(`${reason}:cleared`);
          return;
        }
      }
      await focusEditorInput();
      await page.keyboard.press(`${modKey}+KeyA`);
      await page.keyboard.press('Delete');
    }
    throw new Error(
      `Failed to clear Monaco editor before "${reason}": actualLength=${lastSnap.value?.length ?? 'null'} preview=${JSON.stringify(String(lastSnap.value ?? '').slice(0, 120))}`,
    );
  };

  const settleAndVerifyExact = async (strategyName) => {
    await page.waitForTimeout(settleMs);
    await waitAnimationFrames();
    const settled = await readMonacoEditorValue(page, { allowClipboardFallback: true, platform });
    lastSnap = settled;
    if (!editorSnapshotMatches(settled, expected)) {
      const actualNorm = normalizeEditorSql(settled.value);
      trace.push(
        `${strategyName}:settleMismatch(len=${actualNorm.length},dup=${detectDuplicateSql(actualNorm, expected)})`,
      );
      return false;
    }
    await page.keyboard.press('Escape');
    await waitAnimationFrames();
    const afterEsc = await readMonacoEditorValue(page, { allowClipboardFallback: false, platform });
    lastSnap = afterEsc;
    if (!editorSnapshotMatches(afterEsc, expected)) {
      trace.push(`${strategyName}:postEscapeMismatch(len=${normalizeEditorSql(afterEsc.value).length})`);
      return false;
    }
    return true;
  };

  await waitForReadableModel();
  await focusEditorInput();

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    await clearClipboardSafe();
    await clearEditorAndVerifyEmpty(`attempt-${attempt}-init`);

    if (expected === '') {
      return { strategy: 'clear-only', attempt, source: lastSnap.source, length: 0 };
    }

    // Strategy 1: Real clipboard shortcut paste (wait on editor/model state, NEVER short-sleep DOM length > 0)
    const clipboardWritten = await page
      .evaluate(async (t) => {
        try {
          await navigator.clipboard.writeText(t);
          return true;
        } catch {
          return false;
        }
      }, expected)
      .catch(() => false);

    if (clipboardWritten) {
      await focusEditorInput();
      await page.keyboard.press(`${modKey}+KeyV`);
      const clipRes = await pollUntil((s) => {
        if (editorSnapshotMatches(s, expected)) return 'matched';
        if (s.available && detectDuplicateSql(normalizeEditorSql(s.value), expected)) return 'abort';
        return 'pending';
      }, strategyTimeoutMs);
      await clearClipboardSafe();
      if (clipRes.verdict === 'matched' && (await settleAndVerifyExact('clipboard-shortcut'))) {
        return {
          strategy: 'clipboard-shortcut',
          attempt,
          source: lastSnap.source,
          length: expected.length,
        };
      }
      trace.push(`attempt-${attempt}:clipboard-shortcut:${clipRes.verdict}(len=${normalizeEditorSql(lastSnap.value).length})`);
    } else {
      trace.push(`attempt-${attempt}:clipboard-write-unavailable`);
    }

    // Drain any slow OS clipboard event against an empty clipboard and reset editor before fallback
    await clearClipboardSafe();
    await page.waitForTimeout(Math.min(150, settleMs));
    await waitAnimationFrames();
    await clearEditorAndVerifyEmpty(`attempt-${attempt}-before-fallback`);

    // Strategy 2: Synthetic single ClipboardEvent paste onto active Monaco input
    const eventDispatched = await page
      .evaluate((t) => {
        const target =
          document.activeElement ||
          document.querySelector('.monaco-editor .native-edit-context, .monaco-editor textarea.inputarea, .monaco-editor textarea');
        if (!target) return false;
        const dt = new DataTransfer();
        dt.setData('text/plain', t);
        target.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
        return true;
      }, expected)
      .catch(() => false);

    if (eventDispatched) {
      const evtRes = await pollUntil((s) => {
        if (editorSnapshotMatches(s, expected)) return 'matched';
        if (s.available && detectDuplicateSql(normalizeEditorSql(s.value), expected)) return 'abort';
        return 'pending';
      }, strategyTimeoutMs);
      if (evtRes.verdict === 'matched' && (await settleAndVerifyExact('clipboard-event'))) {
        return {
          strategy: 'clipboard-event',
          attempt,
          source: lastSnap.source,
          length: expected.length,
        };
      }
      trace.push(`attempt-${attempt}:clipboard-event:${evtRes.verdict}(len=${normalizeEditorSql(lastSnap.value).length})`);
    }

    await page.waitForTimeout(Math.min(120, settleMs));
    await waitAnimationFrames();
    await clearEditorAndVerifyEmpty(`attempt-${attempt}-before-insertText`);

    // Strategy 3: page.keyboard.insertText verbatim fallback
    await focusEditorInput();
    await page.keyboard.insertText(expected);
    const insRes = await pollUntil((s) => {
      if (editorSnapshotMatches(s, expected)) return 'matched';
      if (s.available && detectDuplicateSql(normalizeEditorSql(s.value), expected)) return 'abort';
      return 'pending';
    }, strategyTimeoutMs);
    if (insRes.verdict === 'matched' && (await settleAndVerifyExact('insert-text'))) {
      return {
        strategy: 'insert-text',
        attempt,
        source: lastSnap.source,
        length: expected.length,
      };
    }
    trace.push(`attempt-${attempt}:insert-text:${insRes.verdict}(len=${normalizeEditorSql(lastSnap.value).length})`);
  }

  const actualNorm = normalizeEditorSql(lastSnap.value);
  assert.fail(
    `setMonacoContent failed to set exact SQL (expectedLength=${expected.length}, lastActualLength=${actualNorm.length}, duplicateDetected=${detectDuplicateSql(actualNorm, expected)}, trace=${trace.join(' | ')})\nExpected preview: ${JSON.stringify(expected.slice(0, 140))}\nActual preview: ${JSON.stringify(actualNorm.slice(0, 140))}`,
  );
}

export async function assertExactEditorContent(page, expectedSql, label = 'editor') {
  const expected = normalizeEditorSql(expectedSql);
  const snap = await readMonacoEditorValue(page, { allowClipboardFallback: true });
  const actual = normalizeEditorSql(snap.value);
  assert.equal(snap.available, true, `[${label}] Editor model/value must be inspectable before UI action`);
  assert.equal(
    detectDuplicateSql(actual, expected),
    false,
    `[${label}] Duplicate SQL detected in editor before click (actualLength=${actual.length}, expectedLength=${expected.length})`,
  );
  if (snap.modelValue !== null) {
    assert.equal(
      normalizeEditorSql(snap.modelValue),
      expected,
      `[${label}] Monaco model value mismatch before click`,
    );
  }
  if (snap.controlledValue !== null) {
    assert.equal(
      normalizeEditorSql(snap.controlledValue),
      expected,
      `[${label}] Controlled React SQL prop mismatch before click`,
    );
  }
  assert.equal(actual, expected, `[${label}] Editor value mismatch before click`);
  return snap;
}

export function assertExactSqlPayload(
  payload,
  { expectedQuestionId = null, expectedSql, label = 'SQL request', responseJson = null, expectPassed = null } = {},
) {
  assert.ok(payload && typeof payload === 'object', `[${label}] Request payload missing or non-JSON`);
  if (expectedQuestionId !== null) {
    assert.equal(
      payload.questionId,
      expectedQuestionId,
      `[${label}] Expected questionId "${expectedQuestionId}", got "${payload.questionId}"`,
    );
  }
  const expected = normalizeEditorSql(expectedSql);
  const sentSql = normalizeEditorSql(payload.sql);
  assert.equal(
    detectDuplicateSql(sentSql, expected),
    false,
    `[${label}] Duplicate SQL sent in request payload (sentLength=${sentSql.length}, expectedLength=${expected.length})`,
  );
  assert.equal(
    sentSql,
    expected,
    `[${label}] Sent SQL mismatch (sentLength=${sentSql.length}, expectedLength=${expected.length}): ${JSON.stringify(sentSql)}`,
  );
  if (responseJson && typeof expectPassed === 'boolean') {
    if (!expectPassed) {
      assert.notEqual(
        responseJson.status,
        'policy_rejected',
        `[${label}] Expected grading failure from wrong SQL, but request hit policy_rejected (${responseJson.summaryMessage ?? ''})`,
      );
    }
    assert.equal(
      responseJson.passed,
      expectPassed,
      `[${label}] Expected passed=${expectPassed}, got: ${JSON.stringify(responseJson)} | sent: ${JSON.stringify(payload)}`,
    );
  }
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
    const progressTracker = {
      inFlightPuts: 0,
      ackedPutRevisions: [],
      pendingAckPromises: [],
    };
    const isProgressPutReq = (req) => {
      try {
        return req.method() === 'PUT' && new URL(req.url()).pathname === '/api/local/progress';
      } catch {
        return false;
      }
    };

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
    page.on('request', (req) => {
      if (/127\.0\.0\.1:3100\b|localhost:3100\b/.test(req.url())) {
        report.telemetry.port3100Requests += 1;
      }
      if (isProgressPutReq(req)) {
        progressTracker.inFlightPuts += 1;
      }
    });
    page.on('requestfinished', (req) => {
      if (isProgressPutReq(req)) {
        progressTracker.inFlightPuts = Math.max(0, progressTracker.inFlightPuts - 1);
      }
    });
    page.on('requestfailed', (req) => {
      if (isProgressPutReq(req)) {
        progressTracker.inFlightPuts = Math.max(0, progressTracker.inFlightPuts - 1);
      }
    });
    page.on('response', (res) => {
      if (isProgressPutReq(res.request()) && res.status() === 200) {
        progressTracker.pendingAckPromises.push(
          res.json()
            .then((body) => {
              if (typeof body?.revision === 'number') {
                progressTracker.ackedPutRevisions.push({
                  revision: body.revision,
                  sha256: body.sha256 ?? null,
                  ackedAt: new Date().toISOString(),
                });
              }
            })
            .catch(() => {}),
        );
      }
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

    const runMeta = await setMonacoContent(page, 'SELECT 1 AS smoke_check;');
    await assertExactEditorContent(page, 'SELECT 1 AS smoke_check;', 'SQL Lab Run SQL pre-click');
    const runBtn = page.getByRole('button', { name: /^Run SQL$/i });
    await runBtn.scrollIntoViewIfNeeded();
    const [runExecResp] = await Promise.all([
      page.waitForResponse(
        (r) => /\/api\/v1\/sandboxes\/[^/]+\/execute$/.test(r.url()) && r.request().method() === 'POST',
        { timeout: 15000 },
      ),
      runBtn.click(),
    ]);
    assert.equal(runExecResp.status(), 200);
    assertExactSqlPayload(runExecResp.request().postDataJSON(), {
      expectedSql: 'SELECT 1 AS smoke_check;',
      label: 'SQL Lab Run SQL',
    });
    await page.waitForSelector('text=smoke_check', { timeout: 15000 });
    report.checks.sql_sandbox_and_query_ui = {
      passed: true,
      questionId: dkhB2.id,
      inputStrategy: runMeta.strategy,
      sentSqlExactMatch: true,
    };

    // UI grading FAIL (verify exact wrong SQL payload & non-policy failure)
    const wrongSql = 'SELECT 999 AS wrong;';
    const failMeta = await setMonacoContent(page, wrongSql);
    await assertExactEditorContent(page, wrongSql, 'SQL Lab UI grade FAIL pre-click');
    const gradeBtn = page.getByRole('button', { name: /^Chấm bài$/i });
    await gradeBtn.scrollIntoViewIfNeeded();
    const [uiFailResp] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/v1/sql/grade') && r.request().method() === 'POST', { timeout: 15000 }),
      gradeBtn.click(),
    ]);
    assert.equal(uiFailResp.status(), 200);
    const uiFailJson = await uiFailResp.json();
    assertExactSqlPayload(uiFailResp.request().postDataJSON(), {
      expectedQuestionId: dkhB2.id,
      expectedSql: wrongSql,
      label: 'SQL Lab UI grade FAIL',
      responseJson: uiFailJson,
      expectPassed: false,
    });
    await page.waitForSelector('text=Chưa chính xác', { timeout: 10000 });

    // UI grading PASS (verify replacement cleared old SQL cleanly and sent exact referenceSolution)
    const passMeta = await setMonacoContent(page, dkhB2.referenceSolution);
    await assertExactEditorContent(page, dkhB2.referenceSolution, 'SQL Lab UI grade PASS pre-click');
    await gradeBtn.scrollIntoViewIfNeeded();
    const [uiPassResp] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/v1/sql/grade') && r.request().method() === 'POST', { timeout: 15000 }),
      gradeBtn.click(),
    ]);
    assert.equal(uiPassResp.status(), 200);
    const uiPassJson = await uiPassResp.json();
    assertExactSqlPayload(uiPassResp.request().postDataJSON(), {
      expectedQuestionId: dkhB2.id,
      expectedSql: dkhB2.referenceSolution,
      label: 'SQL Lab UI grade PASS',
      responseJson: uiPassJson,
      expectPassed: true,
    });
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
      uiFailStatus: uiFailJson.status,
      uiFailPayloadExact: true,
      uiPassPayloadExact: true,
      uiFailInputStrategy: failMeta.strategy,
      uiPassInputStrategy: passMeta.strategy,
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
    const examMeta = await setMonacoContent(page, qlnsQ1.referenceSolution);
    await assertExactEditorContent(page, qlnsQ1.referenceSolution, 'CK Lab Mock Exam Q1 pre-submit');
    await page.waitForSelector('text=Đã nhập 1/10', { timeout: 15000 });
    await page.waitForSelector('text=Đã lưu cục bộ', { timeout: 15000 });
    await page.getByRole('button', { name: /Nộp bài/i }).click();
    const [examQ1GradeResp] = await Promise.all([
      page.waitForResponse(
        (r) => {
          if (r.request().method() !== 'POST') return false;
          if (!/\/api\/v1\/mock-exams\/[^/]+\/grade$/.test(r.url())) return false;
          try {
            return r.request().postDataJSON()?.questionId === qlnsQ1.id;
          } catch {
            return false;
          }
        },
        { timeout: 45000 },
      ),
      page.getByRole('button', { name: /Xác nhận nộp/i }).click(),
    ]);
    assert.equal(examQ1GradeResp.status(), 200);
    assertExactSqlPayload(examQ1GradeResp.request().postDataJSON(), {
      expectedQuestionId: qlnsQ1.id,
      expectedSql: qlnsQ1.referenceSolution,
      label: 'CK Lab Mock Exam Nộp bài Q1',
    });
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

    // Wait until grading actually finishes (no active progress bar and filter button enabled)
    await page.waitForFunction(() => {
      const progress = document.querySelector('.sql-exam-grading__progress');
      if (progress) return false;
      const buttons = Array.from(document.querySelectorAll('button'));
      const filterBtn = buttons.find((b) => /^Đúng \(0\)/.test((b.textContent ?? '').trim()));
      if (!filterBtn || filterBtn.disabled) return false;
      const rect = filterBtn.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }, null, { timeout: 45000 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    // Choose a non-zero baseline scrollTop keeping the "Đúng (0)" filter button inside the visible viewport
    const preClick = await page.evaluate(async () => {
      const el = document.querySelector('.workspace-scroll-page');
      const buttons = Array.from(document.querySelectorAll('button'));
      const filterBtn = buttons.find((b) => /^Đúng \(0\)/.test((b.textContent ?? '').trim()));
      if (el && filterBtn) {
        const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
        const containerRect = el.getBoundingClientRect();
        const btnRect = filterBtn.getBoundingClientRect();
        const currTop = el.scrollTop;
        const visTop = Math.max(containerRect.top + 8, 8);
        const visBottom = Math.min(containerRect.bottom - 8, window.innerHeight - 8);
        const minTop = Math.max(1, Math.ceil(currTop + (btnRect.bottom - visBottom)));
        const maxTop = Math.min(maxScrollTop, Math.floor(currTop + (btnRect.top - visTop)));
        let targetTop = Math.min(320, maxScrollTop);
        if (maxScrollTop >= 1) {
          if (minTop <= maxTop) {
            targetTop = Math.min(Math.max(targetTop, minTop), maxTop);
          } else {
            targetTop = Math.max(1, Math.min(maxScrollTop, maxTop > 0 ? maxTop : targetTop));
          }
          el.scrollTop = targetTop;
        }
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      }

      const captureSnapshot = (phase) => {
        const sc = document.querySelector('.workspace-scroll-page');
        const wk = document.querySelector('.exam-review-workspace');
        const btn = Array.from(document.querySelectorAll('button')).find((b) =>
          /^Đúng \(0\)/.test((b.textContent ?? '').trim()),
        );
        const regradeBtn = Array.from(document.querySelectorAll('button')).find((b) =>
          /Chấm lại/.test((b.textContent ?? '').trim()),
        );
        const activeFilterBtn = document.querySelector(
          '.exam-review-workspace [aria-pressed="true"], .exam-result-navigator [aria-pressed="true"], .exam-filter-pill--active',
        );
        const wsRect = wk?.getBoundingClientRect();
        const btnRect = btn?.getBoundingClientRect();
        return {
          phase,
          scrollTop: sc?.scrollTop ?? 0,
          scrollHeight: sc?.scrollHeight ?? 0,
          clientHeight: sc?.clientHeight ?? 0,
          maxScrollTop: sc ? Math.max(0, sc.scrollHeight - sc.clientHeight) : 0,
          windowScrollY: window.scrollY,
          workspaceRect: wsRect
            ? {
                x: wsRect.x,
                y: wsRect.y,
                width: wsRect.width,
                height: wsRect.height,
                top: wsRect.top,
                bottom: wsRect.bottom,
              }
            : null,
          filterButtonRect: btnRect
            ? {
                x: btnRect.x,
                y: btnRect.y,
                width: btnRect.width,
                height: btnRect.height,
                top: btnRect.top,
                bottom: btnRect.bottom,
              }
            : null,
          viewport: { width: window.innerWidth, height: window.innerHeight },
          activeScrollContainer: sc
            ? {
                tagName: sc.tagName,
                className: sc.className,
                overflowY: getComputedStyle(sc).overflowY,
              }
            : null,
          gradingState: {
            progressVisible: Boolean(document.querySelector('.sql-exam-grading__progress')),
            regradeDisabled: regradeBtn ? Boolean(regradeBtn.disabled) : null,
            scoreStatusText:
              document.querySelector('.sql-exam-grading__score-main span')?.textContent?.trim() ?? null,
          },
          activeFilter: activeFilterBtn ? activeFilterBtn.textContent?.trim() ?? null : null,
        };
      };

      const pre = captureSnapshot('preClick');
      const scrollEvents = [];
      const domMutationsSample = [];
      let domMutationsCount = 0;
      let atClickSnap = null;
      const scEl = document.querySelector('.workspace-scroll-page');
      const onElScroll = () => {
        scrollEvents.push({ source: 'container', scrollTop: scEl?.scrollTop ?? 0, windowY: window.scrollY });
      };
      const onWinScroll = () => {
        scrollEvents.push({ source: 'window', scrollTop: scEl?.scrollTop ?? 0, windowY: window.scrollY });
      };
      scEl?.addEventListener('scroll', onElScroll, { passive: true });
      window.addEventListener('scroll', onWinScroll, { passive: true });

      const btn = Array.from(document.querySelectorAll('button')).find((b) =>
        /^Đúng \(0\)/.test((b.textContent ?? '').trim()),
      );
      const onCaptureClick = () => {
        atClickSnap = captureSnapshot('atClick');
      };
      btn?.addEventListener('click', onCaptureClick, { capture: true, once: true });

      const rootObs = document.querySelector('.sql-exam-grading') ?? document.body;
      const observer = new MutationObserver((records) => {
        domMutationsCount += records.length;
        for (const rec of records) {
          if (domMutationsSample.length < 15) {
            const tgt = rec.target;
            domMutationsSample.push(
              `${rec.type}:${tgt?.tagName ?? ''}.${tgt?.className ?? ''}+${rec.addedNodes.length}/-${rec.removedNodes.length}`,
            );
          }
        }
      });
      observer.observe(rootObs, { childList: true, subtree: true, attributes: true });

      window.__dbStudioScrollDiag = {
        pre,
        captureSnapshot,
        getAtClick: () => atClickSnap,
        cleanup: () => {
          scEl?.removeEventListener('scroll', onElScroll);
          window.removeEventListener('scroll', onWinScroll);
          btn?.removeEventListener('click', onCaptureClick, true);
          observer.disconnect();
          return {
            pre,
            atClick: atClickSnap,
            scrollEventsBeforeAndDuring: scrollEvents,
            domMutationsCount,
            domMutationsSample,
          };
        },
      };
      return pre;
    });

    await page.getByRole('button', { name: /^Đúng \(0\)/ }).click();
    await page.waitForSelector('.exam-review-empty-state', { timeout: 5000 });
    const scrollDiag = await page.evaluate(async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const holder = window.__dbStudioScrollDiag;
      const base = holder.cleanup();
      delete window.__dbStudioScrollDiag;
      const post = holder.captureSnapshot('postFilter');
      return { ...base, post };
    });

    const atClick = scrollDiag.atClick ?? scrollDiag.pre;
    const postFilter = scrollDiag.post;
    const autoScrollDeltaPx = Math.abs((atClick.scrollTop ?? 0) - preClick.scrollTop);
    const filterScrollDeltaPx = Math.abs((postFilter.scrollTop ?? 0) - (atClick.scrollTop ?? 0));
    const scrollDeltaPx = Math.abs((postFilter.scrollTop ?? 0) - preClick.scrollTop);
    const widthDeltaPx = Math.abs(
      (postFilter.workspaceRect?.width ?? 0) - (preClick.workspaceRect?.width ?? 0),
    );
    const enrichedScrollDiag = {
      ...scrollDiag,
      autoScrollDeltaPx,
      filterScrollDeltaPx,
      scrollDeltaPx,
      widthDeltaPx,
      playwrightAutoScrolledBeforeClick: autoScrollDeltaPx > 0,
    };

    try {
      assert.ok(
        preClick.scrollTop > 0,
        `Baseline scrollTop must be > 0 (got ${preClick.scrollTop}, maxScrollTop=${preClick.maxScrollTop})`,
      );
      assert.ok(
        autoScrollDeltaPx <= 2,
        `Playwright click scrolled container before click by ${autoScrollDeltaPx}px\n${JSON.stringify(enrichedScrollDiag, null, 2)}`,
      );
      assert.ok(
        scrollDeltaPx <= 2,
        `Filter scroll delta ${scrollDeltaPx}px > 2px\n${JSON.stringify(enrichedScrollDiag, null, 2)}`,
      );
      assert.ok(
        widthDeltaPx <= 1,
        `Workspace width delta ${widthDeltaPx}px > 1px\n${JSON.stringify(enrichedScrollDiag, null, 2)}`,
      );
    } catch (scrollErr) {
      if (opts.outDir) {
        await fs.mkdir(opts.outDir, { recursive: true });
        await page
          .screenshot({ path: path.join(opts.outDir, `browser-smoke-${process.platform}-scroll-failure.png`) })
          .catch(() => {});
        await fs
          .writeFile(
            path.join(opts.outDir, `browser-smoke-${process.platform}-scroll-diagnostics.json`),
            `${JSON.stringify(enrichedScrollDiag, null, 2)}\n`,
          )
          .catch(() => {});
      }
      throw scrollErr;
    }

    await page.getByRole('button', { name: /Xem tất cả câu hỏi/i }).click();
    if (opts.outDir) {
      await page.screenshot({ path: path.join(opts.outDir, `browser-smoke-${process.platform}-ck-lab.png`) });
    }
    report.checks.ck_lab_mixed_and_review_filters = {
      passed: true,
      submitInputStrategy: examMeta.strategy,
      submitPayloadExact: true,
      scrollDeltaPx,
      autoScrollDeltaPx,
      filterScrollDeltaPx,
      widthDeltaPx,
      playwrightAutoScrolledBeforeClick: autoScrollDeltaPx > 0,
      scrollBeforeTop: preClick.scrollTop,
      scrollAtClickTop: atClick.scrollTop,
      scrollAfterTop: postFilter.scrollTop,
      preMaxScrollTop: preClick.maxScrollTop,
      postMaxScrollTop: postFilter.maxScrollTop,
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
    await waitForCondition(async () => ({
      ok: (await page.evaluate(() => document.documentElement.getAttribute('data-theme'))) === 'ivory',
      detail: 'waiting for data-theme=ivory',
    }), 5000, 'theme restore to ivory');
    report.checks.ivory_dark_theme_toggle = { passed: true };

    // 13. Progress persistence across reload (deterministic settle + post-reload verification)
    const progAfterExam = await waitForProgressMirrorSettled(page, webPort, rtInfo.instanceToken, progressTracker, {
      expectedExamSetId: 'qlnhasach-20252',
      expectedQuestionId: qlnsQ1.id,
      timeoutMs: 15000,
    });
    await page.reload({ waitUntil: 'networkidle' });
    const historyBanner = page.locator('text=Báo cáo & Chấm bài SQL').or(page.locator('text=Lịch sử phiên thi SQL')).first();
    await historyBanner.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await historyBanner.isVisible(), true);
    const progAfterReload = await waitForProgressMirrorSettled(page, webPort, rtInfo.instanceToken, progressTracker, {
      expectedExamSetId: 'qlnhasach-20252',
      expectedQuestionId: qlnsQ1.id,
      timeoutMs: 15000,
    });
    assert.ok(progAfterReload.revision >= progAfterExam.revision);
    report.checks.progress_persistence = {
      passed: true,
      afterExamRevision: progAfterExam.revision,
      afterReloadRevision: progAfterReload.revision,
    };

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
        120000,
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

    await waitForProgressMirrorSettled(page, webPort, rtInfo.instanceToken, progressTracker, {
      expectedExamSetId: 'qlnhasach-20252',
      expectedQuestionId: qlnsQ1.id,
      timeoutMs: 15000,
    });
    await Promise.allSettled([...pendingTelemetryChecks, ...progressTracker.pendingAckPromises]);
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

    await Promise.allSettled(progressTracker.pendingAckPromises);
    await waitForCondition(
      () => ({ ok: progressTracker.inFlightPuts === 0, detail: `inFlightPuts=${progressTracker.inFlightPuts}` }),
      5000,
      'in-flight progress PUT completion after browser close',
    );
    const progBeforeStop = await fetch(`http://127.0.0.1:${webPort}/api/local/progress`, {
      cache: 'no-store',
      headers: { 'X-DBStudio-Instance-Token': rtInfo.instanceToken },
    }).then((r) => r.json());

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
        90000,
        (d) => Boolean(d?.instanceToken),
        () => offLauncher.exitCode !== null,
      );
      const progRestart = await fetch(`http://127.0.0.1:${offWeb}/api/local/progress`, {
        cache: 'no-store',
        headers: { 'X-DBStudio-Instance-Token': offRt.instanceToken },
      }).then((r) => r.json());
      const persistenceCheck = assertProgressPersistenceContract({
        afterExam: progAfterExam,
        afterReload: progAfterReload,
        beforeStop: progBeforeStop,
        afterRestart: progRestart,
        expectedExamSetId: 'qlnhasach-20252',
        expectedQuestionId: qlnsQ1.id,
        expectedSql: qlnsQ1.referenceSolution,
        expectedGradingStatus: 'mixed_sql_passed',
        expectedPracticeQuestionId: dkhB2.id,
        ackedPutRevisions: progressTracker.ackedPutRevisions,
      });
      report.checks.clean_shutdown_and_restart_persistence = {
        ...persistenceCheck,
        ackedPutRevisions: progressTracker.ackedPutRevisions,
        persistedRevision: persistenceCheck.revisions.afterRestart,
        networkIsolated: false,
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
    await fs.rm(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  fsSync.realpathSync(process.argv[1]) === fsSync.realpathSync(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  main().catch((err) => {
    console.error('[verify-browser-smoke] FAILED:', err);
    process.exit(1);
  });
}
