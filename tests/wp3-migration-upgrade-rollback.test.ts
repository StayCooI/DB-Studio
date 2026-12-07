import 'fake-indexeddb/auto';
import fs from 'node:fs';
import http from 'node:http';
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
  resetProgressSyncStateForTest,
  flushProgressMirrorNow,
  syncProgressOnStartup,
} from '@/storage/progressSync';
import {
  applySqlMockExamAction,
  createSqlMockExamSession,
} from '@/features/sql-mock-exam/sqlMockExam';
import { SQL_EXAM_SETS } from '@/lib/sqlExamSets';
import {
  getOrStoreMockSubmission,
  saveExamGradingResult,
} from '@/features/sql-mock-exam/examGradingStorage';
import { gradeExam } from '@/features/sql-mock-exam/examGrading';
import { checkProfileCompatibility } from '../scripts/profile-lock.mjs';
import {
  createLocalProgressHandler,
  readUserProgress,
  writeUserProgressAtomic,
} from '../scripts/user-progress-store.mjs';
import { resolveProgressDir } from '../scripts/user-data-paths.mjs';

describe('WP3 — Upgrade, Rollback, Origin Switch & Concurrent Grading Mutations', () => {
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

  it('migrates full 13-category fixture cleanly, preserves fresh MCQ after origin switch + re-import + restart', async () => {
    const exam = SQL_EXAM_SETS.find(({ id }) => id === 'qlnhasach-20252')!;
    let sqlSession = createSqlMockExamSession(exam, { mode: 'open_book', durationMinutes: 60 });
    sqlSession = applySqlMockExamAction(sqlSession, {
      type: 'draft',
      questionId: 'qlns-20252-q1',
      sql: 'CREATE TABLE SACH(MASACH VARCHAR(10) PRIMARY KEY);',
    });
    sqlSession = applySqlMockExamAction(sqlSession, { type: 'submit' });

    // Legacy v1-like backup containing numeric draft on final-syn-num-01 plus rich categories
    const legacyBackup = {
      app: 'db-studio',
      schemaVersion: 1,
      contentVersion: 'legacy-126',
      exportedAt: '2026-10-01T10:00:00.000Z',
      tables: {
        preferences: [
          { key: 'theme', value: 'ivory-dark', updatedAt: 1000 },
          { key: 'panelPrefs', value: { 'review.navWidth': 212 }, updatedAt: 1000 },
          { key: 'roadmapProgress', value: { completedDays: [1, 2] }, updatedAt: 1000 },
          { key: 'examDates', value: { midterm: '2026-12-20', final: '2027-01-10' }, updatedAt: 1000 },
          { key: 'studyBookmarks', value: ['lesson-fd-1'], updatedAt: 1000 },
        ],
        theoryDrafts: [
          {
            questionId: 'final-syn-num-01',
            answerInput: '42',
            scratchpad: 'Old calculation scratchpad note',
            revealedHintLevel: 1,
            collapsedHints: { 1: false, 2: true, 3: true },
            bookmarked: true,
            updatedAt: 1000,
          },
        ],
        sqlDrafts: [
          {
            questionId: 'qlns-20252-q3',
            code: 'SELECT * FROM DOCGIA;',
            bookmarked: true,
            updatedAt: 1000,
          },
        ],
        mockExamSessions: [
          {
            sessionId: 'hist-gk2-1',
            examId: 'gk2-sample',
            examTitle: 'GK2 Lịch sử',
            status: 'submitted',
            startedAt: 900,
            submittedAt: 1000,
            durationMinutes: 45,
            orderedQuestionIds: [],
            answers: {},
            chaseGrids: {},
            scratchpads: {},
            flaggedQuestionIds: [],
          },
        ],
        sqlMockExamSessions: [sqlSession],
        lessonProgress: [{ articleId: 'lesson-fd-1', openedAt: 900, markedReadAt: 1000 }],
        mistakeRecords: [
          {
            questionId: 'final-syn-num-01',
            questionType: 'theory',
            examTrack: 'final_theory',
            wrongCount: 1,
            lastWrongAt: 1000,
            reviewStatus: 'active',
            lastSubmittedAnswer: '42',
            lastFeedback: 'Legacy wrong',
            attemptKeys: ['legacy-1'],
          },
        ],
        personalDocuments: [
          {
            docId: 'pdoc-1',
            fileName: 'notes.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 128,
            sha256: 'a'.repeat(64),
            linkedMaterialId: null,
            suggestedMaterialId: null,
            matchConfidence: 'unlinked',
            importedAt: 1000,
            updatedAt: 1000,
          },
        ],
      },
    };

    const firstImport = await importLocalBackup(JSON.stringify(legacyBackup), { mode: 'replace' });
    expect(firstImport.recordsImported).toBeGreaterThanOrEqual(8);

    // Historical numeric answer preserved while answerInput cleared for new MCQ contract
    const migratedDraft = await db.theoryDrafts.get('final-syn-num-01');
    expect(migratedDraft?.answerContractVersion).toBe(2);
    expect(migratedDraft?.answerInput).toBe('');
    expect(migratedDraft?.legacyHistoricalAnswers?.[0]?.answerInput).toBe('42');

    // User solves migrated MCQ question after upgrade
    await db.theoryDrafts.put({
      ...migratedDraft!,
      answerInput: 'opt-c',
      updatedAt: 5000,
    });

    // Export v2 backup, import into fresh DB, sync across origin switch, re-import second time, and restart
    const backupV2Json = await exportLocalBackup();
    const freshImport = await importLocalBackup(backupV2Json, { mode: 'replace' });
    expect(freshImport.recordsImported).toBeGreaterThanOrEqual(8);

    const tmpHome = makeTempDir('wp3-origin-');
    const progressDir = resolveProgressDir(tmpHome);
    const token = 'tok-wp3-origin';
    const handler = createLocalProgressHandler({ progressDir, instanceToken: token });
    const srv = http.createServer((req, res) => {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      if (handler(req, res, pathname)) return;
      res.writeHead(404).end();
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected port');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = String(input);
      if (u === '/__dbstudio_runtime.json') {
        return new Response(
          JSON.stringify({ app: 'db-studio', version: '1.0.0', instanceToken: token, localProgressSync: true }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return fetch(`${baseUrl}${u}`, init);
    }) as typeof fetch;

    expect(await flushProgressMirrorNow({ fetchImpl: mockFetch, force: true })).toBe(true);

    // Simulate origin switch into clean IndexedDB -> syncProgressOnStartup restores everything from disk
    await resetAllLocalData();
    resetProgressSyncStateForTest();
    await syncProgressOnStartup({ fetchImpl: mockFetch });

    // Second re-import must stay idempotent and keep fresh MCQ answer + history
    await importLocalBackup(backupV2Json, { mode: 'merge' });
    const afterReimport = await db.theoryDrafts.get('final-syn-num-01');
    expect(afterReimport?.answerInput).toBe('opt-c');
    expect(afterReimport?.answerContractVersion).toBe(2);
    expect(afterReimport?.legacyHistoricalAnswers?.[0]?.answerInput).toBe('42');
    expect((await db.mockExamSessions.get('hist-gk2-1'))?.examTitle).toBe('GK2 Lịch sử');
    expect((await db.sqlMockExamSessions.get(sqlSession.sessionId))?.drafts['qlns-20252-q1']).toContain('CREATE TABLE SACH');

    // Simulated DB restart using separate DbStudioDatabase handle
    const reopened = new DbStudioDatabase(db.name);
    expect((await reopened.theoryDrafts.get('final-syn-num-01'))?.answerInput).toBe('opt-c');
    reopened.close();
  });

  it('creates pre-upgrade backup and enforces downgrade incompatibility rejection on future schema', () => {
    const tmpHome = makeTempDir('wp3-downgrade-');
    const progressDir = resolveProgressDir(tmpHome);

    writeUserProgressAtomic(
      progressDir,
      { app: 'db-studio', schemaVersion: 2, contentVersion: 'legacy-126', tables: { sqlDrafts: [] } },
      { writerMeta: { appVersion: '0.9.9', contentVersion: 'legacy-126', storageSchemaVersion: 6 } },
    );
    writeUserProgressAtomic(
      progressDir,
      { app: 'db-studio', schemaVersion: 2, contentVersion: 'real-exam-mastery-278', tables: { sqlDrafts: [] } },
      { writerMeta: { appVersion: '1.0.0', contentVersion: 'real-exam-mastery-278', storageSchemaVersion: 8 } },
    );
    expect(fs.readdirSync(path.join(progressDir, 'upgrade-backups')).length).toBeGreaterThanOrEqual(1);

    // Simulate future version v99 upgrading profile-meta -> current binary MUST block downgrade
    fs.writeFileSync(
      path.join(progressDir, 'profile-meta.json'),
      JSON.stringify({ profileId: 'p1', revision: 4, lastStorageSchemaVersion: 99, lastBackupSchemaVersion: 2 }),
    );
    expect(() => checkProfileCompatibility(tmpHome)).toThrow(/schema v99/);
    // Also reject primary backup JSON with schemaVersion > 2
    fs.writeFileSync(
      path.join(progressDir, 'user-progress.json'),
      JSON.stringify({ app: 'db-studio', schemaVersion: 99, tables: {} }),
    );
    expect(() => readUserProgress(progressDir)).toThrow(/Unsupported backup schemaVersion 99/);
  });

  it('persists rapid sequential SQL mock grading mutations during concurrent disk flush without losing results', async () => {
    const tmpHome = makeTempDir('wp3-grading-flush-');
    const progressDir = resolveProgressDir(tmpHome);
    const token = 'tok-wp3-flush';
    const handler = createLocalProgressHandler({ progressDir, instanceToken: token });
    const srv = http.createServer((req, res) => {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      if (handler(req, res, pathname)) return;
      res.writeHead(404).end();
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected port');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = String(input);
      if (u === '/__dbstudio_runtime.json') {
        return new Response(
          JSON.stringify({ app: 'db-studio', version: '1.0.0', instanceToken: token, localProgressSync: true }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return fetch(`${baseUrl}${u}`, init);
    }) as typeof fetch;

    const exam = SQL_EXAM_SETS.find(({ id }) => id === 'qlnhasach-20252')!;
    let session = createSqlMockExamSession(exam, { mode: 'open_book', durationMinutes: 60 });
    session = applySqlMockExamAction(session, { type: 'draft', questionId: 'qlns-20252-q1', sql: 'CREATE TABLE SACH(MASACH VARCHAR(10) PRIMARY KEY);' });
    session = applySqlMockExamAction(session, { type: 'draft', questionId: 'qlns-20252-q2', sql: 'INSERT INTO DOCGIA VALUES ("DG1");' });
    session = applySqlMockExamAction(session, { type: 'draft', questionId: 'qlns-20252-q3', sql: 'SELECT 1;' });
    session = applySqlMockExamAction(session, { type: 'submit' });
    await db.sqlMockExamSessions.put(session);

    const submission = await getOrStoreMockSubmission(session.sessionId, exam);
    await syncProgressOnStartup({ fetchImpl: mockFetch });

    // Grade all questions while firing rapid concurrent disk flushes after each step
    const flushPromises: Promise<boolean>[] = [];
    const graded = await gradeExam(submission, {
      load: () => db.sqlExamGradingResults.get(submission.submissionId),
      save: async (rec) => {
        await saveExamGradingResult(rec);
        flushPromises.push(flushProgressMirrorNow({ fetchImpl: mockFetch, force: true }));
      },
      grade: async (q) => ({
        grade: {
          questionId: q.questionId,
          gradingMode: 'result_set',
          status: 'correct',
          passed: true,
          earnedPoints: q.maxPoints ?? 1,
          maxPoints: q.maxPoints ?? 1,
          passedTestCases: 1,
          totalTestCases: 1,
          testCaseResults: [],
          summaryMessage: 'Đạt',
          gradedAt: new Date(0).toISOString(),
        },
      }),
    });

    await Promise.all(flushPromises);
    expect(await flushProgressMirrorNow({ fetchImpl: mockFetch, force: true })).toBe(true);

    const disk = readUserProgress(progressDir);
    const savedGrading = ((disk.payload as { tables?: { sqlExamGradingResults?: Array<{ submissionId: string; questions: Record<string, unknown> }> } })
      ?.tables?.sqlExamGradingResults ?? []).find((r) => r.submissionId === submission.submissionId);
    expect(savedGrading).toBeDefined();
    expect(Object.keys(savedGrading!.questions)).toEqual(Object.keys(graded.questions));
  });
});
