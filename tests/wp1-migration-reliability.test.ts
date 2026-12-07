import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DbStudioDatabase,
  db,
  exportLocalBackup,
  importLocalBackup,
  resetAllLocalData,
} from '@/storage/db';
import {
  CURRENT_CONTENT_VERSION,
  mergeTableRecordsByTimestamp,
  migrateLegacyTheoryDrafts,
  normalizeAndMigrateBackupPayload,
} from '@/storage/migration';
import {
  flushProgressMirrorNow,
  resetProgressSyncStateForTest,
  syncProgressOnStartup,
} from '@/storage/progressSync';
import type { MistakeRecord, QuestionDraft } from '@/types/spec';
import { createLocalProgressHandler } from '../scripts/user-progress-store.mjs';
import { resolveProgressDir } from '../scripts/user-data-paths.mjs';

function makeDraft(overrides: Partial<QuestionDraft> & { questionId: string }): QuestionDraft {
  return {
    answerInput: '',
    scratchpad: '',
    revealedHintLevel: 0,
    collapsedHints: { 1: true, 2: true, 3: true },
    bookmarked: false,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeMistake(overrides: Partial<MistakeRecord> & { questionId: string }): MistakeRecord {
  return {
    examTrack: 'final_theory',
    sourceLabel: 'Đề cũ',
    topicIds: ['k-ch12-er-to-relational'],
    questionType: 'single_choice',
    difficulty: 'exam',
    submittedAnswer: 'opt-a',
    gradingFeedback: 'Sai',
    wrongCount: 1,
    lastWrongAt: 1000,
    wrongHistory: [{ answer: 'opt-a', feedback: 'Sai', timestamp: 1000, context: 'practice' }],
    reviewStatus: 'unresolved',
    personalNote: '',
    ...overrides,
  };
}

describe('WP1 — Data Migration Reliability & Historical Preservation', () => {
  const tempDirs: string[] = [];
  const servers: http.Server[] = [];

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  beforeEach(async () => {
    resetProgressSyncStateForTest();
    try {
      window.localStorage.clear();
    } catch {
      // ignore
    }
    await resetAllLocalData();
  });

  afterAll(async () => {
    for (const srv of servers) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('10-step repeated migration cycle: preserves post-upgrade MCQ answer on final-syn-num-01 across export, import, origin sync, re-import, and restart', async () => {
    // 1. Seed legacy Dexie v6 (matching a33abf5 schema) with numeric draft on final-syn-num-01
    const dbName = `wp1-10step-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const v6 = new Dexie(dbName);
    v6.version(6).stores({
      preferences: 'key',
      theoryDrafts: 'questionId, updatedAt, bookmarked',
      sqlDrafts: 'questionId, updatedAt',
      mistakeRecords: 'questionId, reviewStatus, lastWrongAt, questionType',
      mockExamSessions: 'sessionId, examId, status, startedAt',
      finalMockExamSessions: 'sessionId, presetId, status, startedAt',
      sqlMockExamSessions: 'sessionId, examSetId, status, startedAt',
      sqlExamSubmissions: 'submissionId, source, submittedAt',
      sqlExamGradingResults: 'submissionId',
      lessonProgress: 'articleId, markedReadAt',
      personalDocuments: 'docId, linkedMaterialId, sha256, fileName, importedAt',
    });
    await v6.open();
    await v6.table('theoryDrafts').put(
      makeDraft({
        questionId: 'final-syn-num-01',
        answerInput: '42',
        scratchpad: 'Ghi chú trước nâng cấp',
        bookmarked: true,
        lastCheckStatus: 'incorrect',
        lastCheckMessage: 'Số bảng chưa đúng',
        updatedAt: 1500,
      }),
    );
    v6.close();

    // 2. Migrate to current DB schema
    const upgraded = new DbStudioDatabase(dbName);
    await upgraded.open();

    // 3. Old numeric answer preserved as historical record & scratchpad
    const migratedDraft = await upgraded.theoryDrafts.get('final-syn-num-01');
    expect(migratedDraft?.answerInput).toBe('');
    expect(migratedDraft?.scratchpad).toContain('42');
    const hist = (migratedDraft as unknown as { legacyHistoricalAnswers?: Array<Record<string, unknown>> })
      ?.legacyHistoricalAnswers;
    expect(Array.isArray(hist) && hist.length === 1).toBe(true);
    expect(hist?.[0]?.answerInput).toBe('42');
    expect(hist?.[0]?.previousType).toBe('numeric_answer');

    // 4. User answers new MCQ final-syn-num-01
    await upgraded.theoryDrafts.put({
      ...(migratedDraft as QuestionDraft),
      answerInput: 'opt-c',
      lastCheckStatus: 'correct',
      lastCheckMessage: 'Chính xác: 5 bảng.',
      updatedAt: 5000,
    });
    upgraded.close();

    // Also test via default db instance for export/import/sync
    const v1Payload = JSON.stringify({
      app: 'db-studio',
      schemaVersion: 1,
      exportedAt: '2026-12-01T00:00:00.000Z',
      tables: {
        theoryDrafts: [
          makeDraft({
            questionId: 'final-syn-num-01',
            answerInput: '42',
            scratchpad: 'Ghi chú trước nâng cấp',
            bookmarked: true,
            lastCheckStatus: 'incorrect',
            lastCheckMessage: 'Số bảng chưa đúng',
            updatedAt: 1500,
          }),
        ],
      },
    });
    await importLocalBackup(v1Payload, { mode: 'replace' });
    const afterFirstImport = await db.theoryDrafts.get('final-syn-num-01');
    expect(afterFirstImport?.answerInput).toBe('');
    expect(afterFirstImport?.scratchpad).toContain('42');

    // 4b. User selects new MCQ answer 'opt-c'
    await db.theoryDrafts.put({
      ...(afterFirstImport as QuestionDraft),
      answerInput: 'opt-c',
      lastCheckStatus: 'correct',
      lastCheckMessage: 'Chính xác',
      updatedAt: 5000,
    });

    // 5. Export backup v2
    const exportedV2 = await exportLocalBackup();

    // 6. Import into fresh profile (replace)
    await resetAllLocalData();
    await importLocalBackup(exportedV2, { mode: 'replace' });
    const afterFreshProfile = await db.theoryDrafts.get('final-syn-num-01');
    expect(afterFreshProfile?.answerInput).toBe('opt-c');
    expect(afterFreshProfile?.lastCheckStatus).toBe('correct');
    expect(afterFreshProfile?.scratchpad).not.toContain('opt-c');

    // 7. Sync to another origin via real local progress store server
    const tempHome = makeTempDir('wp1-sync-');
    const progressDir = resolveProgressDir(tempHome);
    const token = 'tok-wp1-origin';
    const handler = createLocalProgressHandler({ progressDir, instanceToken: token });
    const srv = http.createServer((req, res) => {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      if (handler(req, res, pathname)) return;
      res.writeHead(404).end();
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected TCP port');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const originFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(input);
      if (urlStr === '/__dbstudio_runtime.json') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              app: 'db-studio',
              version: '1.0.0',
              instanceToken: token,
              localProgressSync: true,
              webPort: 4296,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return fetch(`${baseUrl}${urlStr}`, init);
    }) as typeof fetch;

    await flushProgressMirrorNow({ fetchImpl: originFetch, force: true });

    // Simulate brand new origin clearing local IndexedDB and restoring from disk
    await resetAllLocalData();
    resetProgressSyncStateForTest();
    await syncProgressOnStartup({ fetchImpl: originFetch });
    const afterOriginSync = await db.theoryDrafts.get('final-syn-num-01');
    expect(afterOriginSync?.answerInput).toBe('opt-c');
    expect(afterOriginSync?.lastCheckStatus).toBe('correct');

    // 8. Re-import backup v2 a second time (merge & replace)
    await importLocalBackup(exportedV2, { mode: 'merge' });
    const afterSecondMerge = await db.theoryDrafts.get('final-syn-num-01');
    expect(afterSecondMerge?.answerInput).toBe('opt-c');
    expect(afterSecondMerge?.lastCheckStatus).toBe('correct');
    expect(afterSecondMerge?.scratchpad).not.toContain('opt-c');

    await importLocalBackup(exportedV2, { mode: 'replace' });
    const afterSecondReplace = await db.theoryDrafts.get('final-syn-num-01');
    expect(afterSecondReplace?.answerInput).toBe('opt-c');
    expect(afterSecondReplace?.lastCheckStatus).toBe('correct');
    expect(afterSecondReplace?.scratchpad).not.toContain('opt-c');

    // 9. Restart (re-open DB)
    db.close();
    await db.open();
    // 10. Confirm new MCQ answer NOT cleared or moved into legacy scratchpad
    const afterRestart = await db.theoryDrafts.get('final-syn-num-01');
    expect(afterRestart?.answerInput).toBe('opt-c');
    expect(afterRestart?.lastCheckStatus).toBe('correct');
    expect(afterRestart?.scratchpad).toContain('42');
    expect(afterRestart?.scratchpad).not.toContain('opt-c');
  });

  it('preserves valid post-upgrade MCQ answers exported from 7819d82 (without answerContractVersion on draft)', () => {
    const v2From7819d82 = {
      app: 'db-studio',
      schemaVersion: 2,
      appVersion: '1.0.0',
      contentVersion: 'real-exam-mastery-273',
      exportedAt: '2026-12-06T00:00:00.000Z',
      tables: {
        theoryDrafts: [
          makeDraft({
            questionId: 'final-syn-num-01',
            answerInput: 'opt-c',
            scratchpad: 'Đã nâng cấp lên trắc nghiệm',
            lastCheckStatus: 'correct',
            lastCheckMessage: 'Chính xác',
            updatedAt: 9000,
          }),
        ],
      },
    };

    const { normalizedPayload, summary } = normalizeAndMigrateBackupPayload(v2From7819d82);
    const draft = normalizedPayload.tables.theoryDrafts?.[0];
    expect(summary.theoryDraftsClearedStaleAnswer).toBe(0);
    expect(draft?.answerInput).toBe('opt-c');
    expect(draft?.lastCheckStatus).toBe('correct');
    expect(draft?.scratchpad).not.toContain('opt-c');
  });

  it('upgrades representative legacy a33abf5 Dexie v6 fixture across all tracks without rescoring historical exam snapshots', async () => {
    const dbName = `wp1-a33abf5-full-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const v6 = new Dexie(dbName);
    v6.version(6).stores({
      preferences: 'key',
      theoryDrafts: 'questionId, updatedAt, bookmarked',
      sqlDrafts: 'questionId, updatedAt',
      mistakeRecords: 'questionId, reviewStatus, lastWrongAt, questionType',
      mockExamSessions: 'sessionId, examId, status, startedAt',
      finalMockExamSessions: 'sessionId, presetId, status, startedAt',
      sqlMockExamSessions: 'sessionId, examSetId, status, startedAt',
      sqlExamSubmissions: 'submissionId, source, submittedAt',
      sqlExamGradingResults: 'submissionId',
      lessonProgress: 'articleId, markedReadAt',
      personalDocuments: 'docId, linkedMaterialId, sha256, fileName, importedAt',
    });

    await v6.open();
    await v6.table('preferences').bulkPut([
      { key: 'theme', value: 'obsidian' },
      { key: 'activeFinalTheoryId', value: 'final-auth-ch12-04' },
      { key: 'examDates', value: { gk2: '2026-12-10', lab: '2026-12-20', final: '2026-12-30' } },
    ]);
    await v6.table('theoryDrafts').bulkPut([
      makeDraft({ questionId: 'ch4-khang-p4-q1', answerInput: 'A, B, C', bookmarked: true, updatedAt: 1000 }),
      makeDraft({ questionId: 'final-syn-num-01', answerInput: '5', lastCheckStatus: 'incorrect', updatedAt: 1200 }),
      makeDraft({ questionId: 'final-auth-ch12-04', answerInput: 'opt-b', scratchpad: 'Note M:N', updatedAt: 1300 }),
      makeDraft({ questionId: 'final-auth-ch12-02', answerInput: 'opt-a', updatedAt: 1400 }),
      makeDraft({ questionId: 'final-syn-mc-01', answerInput: 'opt-a,opt-b', updatedAt: 1500 }),
      makeDraft({ questionId: 'final-auth-ch12-01', answerInput: 'opt-d', updatedAt: 1600 }),
    ]);
    await v6.table('sqlDrafts').put({
      questionId: 'sample-qlcb-b1',
      code: 'SELECT * FROM ChuyenBay;',
      checkedRubricIds: [],
      bookmarked: true,
      updatedAt: 1700,
    });
    await v6.table('mistakeRecords').bulkPut([
      makeMistake({ questionId: 'ch4-khang-p4-q1', examTrack: 'gk2', submittedAnswer: 'A, B' }),
      makeMistake({ questionId: 'final-auth-ch12-04', examTrack: 'final_theory', submittedAnswer: 'opt-a' }),
      makeMistake({ questionId: 'sample-qlcb-b1', examTrack: 'sql_lab', questionType: 'sql', submittedAnswer: 'SELECT 1' }),
    ]);
    // Historical submitted exam with legacy question ID and fixed score
    await v6.table('finalMockExamSessions').put({
      sessionId: 'legacy-final-hist-1',
      presetId: 'final-theory-ch1-6',
      examTitle: 'Đề cũ a33abf5',
      isConfigurableCustom: true,
      config: { chapterIds: ['ch1-2'], questionCount: 2, durationMinutes: 30, includeInputTypes: true },
      status: 'submitted',
      durationMinutes: 30,
      startedAt: 1000,
      deadlineAt: 2000,
      submittedAt: 1800,
      orderedQuestionIds: ['final-syn-num-01', 'final-auth-ch12-02'],
      activeQuestionId: 'final-syn-num-01',
      flaggedQuestionIds: ['final-syn-num-01'],
      answers: { 'final-syn-num-01': '5', 'final-auth-ch12-02': 'opt-a' },
      snapshot: {
        totalQuestions: 2,
        autoGradableTotal: 2,
        correctCount: 2,
        incorrectCount: 0,
        blankCount: 0,
        invalidInputCount: 0,
        manualReviewCount: 0,
        accuracyPercent: 100,
        elapsedSeconds: 800,
        byChapter: { 'ch1-2': { total: 2, correct: 2, incorrect: 0, blank: 0, manual: 0 } },
        byType: { numeric_answer: { total: 1, correct: 1, incorrect: 0, blank: 0, manual: 0 } },
        perQuestion: {
          'final-syn-num-01': {
            questionId: 'final-syn-num-01',
            answerInput: '5',
            status: 'correct',
            feedback: 'Đúng (kỳ cũ)',
            isManualReview: false,
          },
          'final-auth-ch12-02': {
            questionId: 'final-auth-ch12-02',
            answerInput: 'opt-a',
            status: 'correct',
            feedback: 'Đúng (kỳ cũ)',
            isManualReview: false,
          },
        },
      },
    });
    v6.close();

    const upgraded = new DbStudioDatabase(dbName);
    await upgraded.open();
    expect(upgraded.verno).toBeGreaterThanOrEqual(7);

    // Historical exam snapshot must NEVER be rescored
    const histExam = await upgraded.finalMockExamSessions.get('legacy-final-hist-1');
    expect(histExam?.snapshot?.correctCount).toBe(2);
    expect(histExam?.snapshot?.perQuestion['final-syn-num-01']?.answerInput).toBe('5');
    expect(histExam?.snapshot?.perQuestion['final-syn-num-01']?.status).toBe('correct');

    // GK2 & SQL drafts preserved
    expect((await upgraded.theoryDrafts.get('ch4-khang-p4-q1'))?.answerInput).toBe('A, B, C');
    expect((await upgraded.sqlDrafts.get('sample-qlcb-b1'))?.code).toBe('SELECT * FROM ChuyenBay;');

    // Idempotent second pass check
    const draftsAfter = await upgraded.theoryDrafts.toArray();
    const pass2 = migrateLegacyTheoryDrafts(draftsAfter);
    expect(pass2.migratedCount).toBe(0);
    expect(pass2.clearedAnswerCount).toBe(0);

    // Explicitly verify mergeTableRecordsByTimestamp preserves newer preferences
    const mergedPrefs = mergeTableRecordsByTimestamp(
      'preferences',
      [{ key: 'theme', value: 'ivory-dark', updatedAt: 5000 }] as unknown[],
      [{ key: 'theme', value: 'ivory', updatedAt: 1000 }] as unknown[],
    ) as Array<{ key: string; value: unknown }>;
    expect(mergedPrefs.find((p) => p.key === 'theme')?.value).toBe('ivory-dark');

    upgraded.close();
  });

  it('rejects incompatible newer backup schemaVersion without mutating local database', async () => {
    await db.theoryDrafts.put(makeDraft({ questionId: 'real-ck-20252-q1', answerInput: 'opt-a', updatedAt: 5000 }));
    await expect(
      importLocalBackup(
        JSON.stringify({ app: 'db-studio', schemaVersion: 99, tables: { theoryDrafts: [] } }),
        { mode: 'replace' },
      ),
    ).rejects.toThrow();
    expect((await db.theoryDrafts.get('real-ck-20252-q1'))?.answerInput).toBe('opt-a');
    expect(CURRENT_CONTENT_VERSION).toBeTruthy();
  });
});
