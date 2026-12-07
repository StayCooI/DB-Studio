import 'fake-indexeddb/auto';
import Dexie from 'dexie';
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
  CURRENT_CONTENT_VERSION,
  migrateLegacyMistakeRecords,
  migrateLegacyTheoryDrafts,
  normalizeAndMigrateBackupPayload,
  type MigrationSummary,
} from '@/storage/migration';
import {
  flushProgressMirrorNow,
  resetProgressSyncStateForTest,
  syncProgressOnStartup,
} from '@/storage/progressSync';
import type { MistakeRecord, QuestionDraft } from '@/types/spec';
import {
  ensurePrivateDir,
  readExistingMysqlPortHint,
  resolveMysqlDir,
  resolveProgressDir,
  resolveUserDataHome,
} from '../scripts/user-data-paths.mjs';
import {
  createLocalProgressHandler,
  readUserProgress,
  writeUserProgressAtomic,
} from '../scripts/user-progress-store.mjs';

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
    sourceLabel: 'CK cũ',
    topicIds: ['ch12'],
    questionType: 'single_choice',
    difficulty: 'exam',
    submittedAnswer: 'A',
    gradingFeedback: 'Sai',
    wrongCount: 1,
    lastWrongAt: 1000,
    wrongHistory: [{ answer: 'A', feedback: 'Sai', timestamp: 1000, context: 'practice' }],
    reviewStatus: 'unresolved',
    personalNote: '',
    ...overrides,
  };
}

describe('Wave 4 — Seamless Upgrade, Lossless Migration & Cross-Origin Persistence', () => {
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
      // Ignore if unavailable
    }
    await resetAllLocalData();
  });

  afterAll(async () => {
    for (const srv of servers) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    for (const dir of tempDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors in tests
      }
    }
  });

  it('upgrades Dexie v6 -> v7 losslessly across legacy drafts, mistakes, and preferences', async () => {
    const dbName = `dbstudio-v6-to-v7-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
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
    ]);

    await v6.table('theoryDrafts').bulkPut([
      makeDraft({
        questionId: 'final-syn-num-01',
        answerInput: '42',
        scratchpad: 'Ghi chú trước nâng cấp',
        bookmarked: true,
        lastCheckStatus: 'incorrect',
        lastCheckMessage: 'Sai số',
        updatedAt: 1500,
      }),
      makeDraft({
        questionId: 'final-auth-ch12-04',
        answerInput: 'B',
        scratchpad: 'Tách quan hệ M:N thành bảng trung gian',
        bookmarked: true,
        updatedAt: 2000,
      }),
      makeDraft({
        questionId: 'final-syn-mc-01',
        answerInput: 'C',
        scratchpad: 'Giữ nguyên MCQ',
        updatedAt: 2500,
      }),
    ]);

    await v6.table('mistakeRecords').bulkPut([
      makeMistake({
        questionId: 'final-auth-ch12-04',
        wrongCount: 2,
        lastWrongAt: 1200,
        wrongHistory: [
          { answer: 'A', feedback: 'Thiếu khóa ngoại', timestamp: 1100, context: 'practice' },
          { answer: 'B', feedback: 'Thiếu thuộc tính Diem', timestamp: 1200, context: 'mock_exam' },
        ],
        personalNote: 'Nhớ tách bảng DangKy',
      }),
      makeMistake({
        questionId: 'real-ck-20252-q23',
        wrongCount: 1,
        lastWrongAt: 2200,
        wrongHistory: [
          { answer: 'D', feedback: 'Sai khóa chính', timestamp: 2200, context: 'practice' },
        ],
        personalNote: 'Khóa chính ghép (MaSV, MaMH)',
        reviewStatus: 'reviewing',
      }),
      makeMistake({
        questionId: 'final-syn-num-01',
        questionType: 'numeric_answer' as unknown as MistakeRecord['questionType'],
        wrongCount: 1,
        lastWrongAt: 1800,
      }),
    ]);
    v6.close();

    const upgraded = new DbStudioDatabase(dbName);
    await upgraded.open();
    expect(upgraded.verno).toBe(8);

    expect((await upgraded.preferences.get('theme'))?.value).toBe('obsidian');
    expect((await upgraded.preferences.get('activeFinalTheoryId'))?.value).toBe('real-ck-20252-q23');

    const migrationPref = await upgraded.preferences.get('lastContentMigration');
    const summary = migrationPref?.value as MigrationSummary | undefined;
    expect(summary?.contentVersion).toBe(CURRENT_CONTENT_VERSION);
    expect(summary?.activeFinalTheoryIdRedirected).toBe(true);
    expect(summary?.theoryDraftsClearedStaleAnswer).toBe(2);

    const numDraft = await upgraded.theoryDrafts.get('final-syn-num-01');
    expect(numDraft?.answerInput).toBe('');
    expect(numDraft?.lastCheckStatus).toBeUndefined();
    expect(numDraft?.bookmarked).toBe(true);
    expect(numDraft?.scratchpad).toContain('Ghi chú trước nâng cấp');
    expect(numDraft?.scratchpad).toContain('42');

    expect(await upgraded.theoryDrafts.get('final-auth-ch12-04')).toBeUndefined();
    const mappedDraft = await upgraded.theoryDrafts.get('real-ck-20252-q23');
    expect(mappedDraft?.bookmarked).toBe(true);
    expect(mappedDraft?.answerInput).toBe('');
    expect(mappedDraft?.scratchpad).toContain('Tách quan hệ M:N thành bảng trung gian');
    expect(mappedDraft?.scratchpad).toContain('final-auth-ch12-04');

    const keptDraft = await upgraded.theoryDrafts.get('final-syn-mc-01');
    expect(keptDraft?.answerInput).toBe('C');

    expect(await upgraded.mistakeRecords.get('final-auth-ch12-04')).toBeUndefined();
    const mergedMistake = await upgraded.mistakeRecords.get('real-ck-20252-q23');
    expect(mergedMistake?.wrongCount).toBe(3);
    expect(mergedMistake?.wrongHistory).toHaveLength(3);
    expect(mergedMistake?.personalNote).toContain('Nhớ tách bảng DangKy');
    expect(mergedMistake?.personalNote).toContain('Khóa chính ghép (MaSV, MaMH)');
    expect(mergedMistake?.reviewStatus).toBe('reviewing');

    const convertedMistake = await upgraded.mistakeRecords.get('final-syn-num-01');
    expect(convertedMistake?.questionType).toBe('single_choice');

    const secondDraftPass = migrateLegacyTheoryDrafts(await upgraded.theoryDrafts.toArray());
    expect(secondDraftPass.migratedCount).toBe(0);
    expect(secondDraftPass.clearedAnswerCount).toBe(0);
    const secondMistakePass = migrateLegacyMistakeRecords(await upgraded.mistakeRecords.toArray());
    expect(secondMistakePass.migratedCount).toBe(0);
    expect(secondMistakePass.mergedCount).toBe(0);

    upgraded.close();
  });

  it('exports schemaVersion 2 backups and imports schemaVersion 1/2 cleanly in merge and replace modes', async () => {
    await db.theoryDrafts.put(
      makeDraft({
        questionId: 'real-ck-20252-q1',
        answerInput: 'A',
        scratchpad: 'Ghi chú mới',
        bookmarked: true,
        updatedAt: 5000,
      }),
    );
    await db.lessonProgress.put({
      articleId: 'kb-ch4-fd',
      openedAt: 1000,
      markedReadAt: 2000,
    });

    const exportedRaw = await exportLocalBackup();
    const exported = JSON.parse(exportedRaw) as Record<string, unknown>;
    expect(exported.app).toBe('db-studio');
    expect(exported.schemaVersion).toBe(2);
    expect(exported.contentVersion).toBe(CURRENT_CONTENT_VERSION);
    expect((exported.tables as Record<string, unknown>).personalDocuments).toBeUndefined();

    const v1Backup = JSON.stringify({
      app: 'db-studio',
      schemaVersion: 1,
      exportedAt: '2026-12-01T10:00:00.000Z',
      tables: {
        preferences: [{ key: 'activeFinalTheoryId', value: 'final-auth-ch12-09' }],
        theoryDrafts: [
          makeDraft({
            questionId: 'real-ck-20252-q1',
            answerInput: 'D',
            scratchpad: 'Ghi chú cũ hơn',
            updatedAt: 1000,
          }),
          makeDraft({
            questionId: 'final-auth-ch12-09',
            answerInput: 'A',
            scratchpad: 'DBMS vs file system',
            bookmarked: true,
            updatedAt: 3000,
          }),
        ],
        mistakeRecords: [
          makeMistake({
            questionId: 'final-auth-ch12-09',
            wrongCount: 2,
            lastWrongAt: 1500,
            wrongHistory: [
              { answer: 'B', feedback: 'Sai 1', timestamp: 1400, context: 'practice' },
              { answer: 'C', feedback: 'Sai 2', timestamp: 1500, context: 'practice' },
            ],
            personalNote: 'Ôn ưu điểm DBMS',
          }),
        ],
        lessonProgress: [
          { articleId: 'kb-ch4-fd', openedAt: 500, markedReadAt: 1500 },
          { articleId: 'kb-ch1-er', openedAt: 900, markedReadAt: 1900 },
        ],
      },
    });

    const mergeResult = await importLocalBackup(v1Backup, { mode: 'merge' });
    expect(mergeResult.recordsImported).toBeGreaterThan(0);

    // Existing newer answer on real-ck-20252-q1 is preserved, while distinct older note is merged
    const existingQ1 = await db.theoryDrafts.get('real-ck-20252-q1');
    expect(existingQ1?.answerInput).toBe('A');
    expect(existingQ1?.scratchpad).toContain('Ghi chú mới');
    expect(existingQ1?.scratchpad).toContain('Ghi chú cũ hơn');

    // Legacy question migrated onto real target without duplicate counting on repeat merge
    const migratedTarget = await db.theoryDrafts.get('real-ck-20252-q20');
    expect(migratedTarget?.bookmarked).toBe(true);
    expect(migratedTarget?.scratchpad).toContain('DBMS vs file system');

    await importLocalBackup(v1Backup, { mode: 'merge' });
    const mistakeAfterRepeatMerge = await db.mistakeRecords.get('real-ck-20252-q20');
    expect(mistakeAfterRepeatMerge?.wrongCount).toBe(2);
    expect(mistakeAfterRepeatMerge?.wrongHistory).toHaveLength(2);

    // Lesson progress preserves both articles cleanly
    expect(await db.lessonProgress.get('kb-ch1-er')).toBeDefined();
    expect((await db.lessonProgress.get('kb-ch4-fd'))?.markedReadAt).toBe(2000);

    // Replace mode clears unrelated local drafts
    const replaceBackup = JSON.stringify(
      normalizeAndMigrateBackupPayload({
        app: 'db-studio',
        schemaVersion: 2,
        tables: {
          theoryDrafts: [makeDraft({ questionId: 'real-ck-20252-q2', answerInput: 'B', updatedAt: 9000 })],
        },
      }).normalizedPayload,
    );
    await importLocalBackup(replaceBackup, { mode: 'replace' });
    expect(await db.theoryDrafts.get('real-ck-20252-q1')).toBeUndefined();
    expect((await db.theoryDrafts.get('real-ck-20252-q2'))?.answerInput).toBe('B');

    await expect(importLocalBackup('{"app":"other","schemaVersion":99,"tables":{}}')).rejects.toThrow();
  });

  it('auto-restores disk progress on fresh origin startup and degrades gracefully when offline', async () => {
    const offline = await syncProgressOnStartup({
      fetchImpl: (async () => new Response('<html>not json</html>', { status: 200 })) as typeof fetch,
    });
    expect(offline.restoredFromDisk).toBe(false);
    expect(offline.status.available).toBe(false);

    resetProgressSyncStateForTest();
    let storedOnDisk: Record<string, unknown> | null = {
      app: 'db-studio',
      schemaVersion: 1,
      exportedAt: '2026-12-03T08:00:00.000Z',
      exportedFromOrigin: 'http://127.0.0.1:4273',
      tables: {
        theoryDrafts: [
          makeDraft({
            questionId: 'final-auth-ch12-04',
            answerInput: 'C',
            scratchpad: 'Từ cổng 4273',
            bookmarked: true,
            updatedAt: 7000,
          }),
        ],
        lessonProgress: [{ articleId: 'kb-ch4-fd', openedAt: 1000, markedReadAt: 2000 }],
      },
    };
    let lastPutToken: string | null = null;

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/__dbstudio_runtime.json') {
        return new Response(
          JSON.stringify({
            app: 'db-studio',
            version: '1.0.0',
            instanceToken: 'tok-wave4-sync',
            webPort: 4280,
            localProgressSync: true,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/local/progress' && (!init?.method || init.method === 'GET')) {
        expect((init?.headers as Record<string, string>)['X-DBStudio-Instance-Token']).toBe('tok-wave4-sync');
        return new Response(
          JSON.stringify({
            ok: true,
            exists: Boolean(storedOnDisk),
            sha256: 'sha-disk-1',
            bytes: 512,
            updatedAt: '2026-12-03T08:00:00.000Z',
            payload: storedOnDisk,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/local/progress' && init?.method === 'PUT') {
        lastPutToken = (init.headers as Record<string, string>)['X-DBStudio-Instance-Token'];
        storedOnDisk = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({ ok: true, written: true, sha256: 'sha-disk-2', bytes: 600, backupsKept: 1 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const restored = await syncProgressOnStartup({ fetchImpl: mockFetch });
    expect(restored.restoredFromDisk).toBe(true);
    expect(restored.restorationAction).toBe('restored');
    expect((await db.theoryDrafts.get('real-ck-20252-q23'))?.bookmarked).toBe(true);
    expect((await db.lessonProgress.get('kb-ch4-fd'))?.markedReadAt).toBe(2000);

    const flushed = await flushProgressMirrorNow({ fetchImpl: mockFetch, force: true });
    expect(flushed).toBe(true);
    expect(lastPutToken).toBe('tok-wave4-sync');
    expect(storedOnDisk?.schemaVersion).toBe(2);
  });

  it('resolves cross-platform userDataHome and isolates per-port MySQL directories cleanly', () => {
    expect(resolveUserDataHome({ platform: 'darwin', homeDir: '/Users/huy', env: {} })).toBe(
      '/Users/huy/Library/Application Support/DB Studio',
    );
    expect(
      resolveUserDataHome({
        platform: 'win32',
        homeDir: 'C:\\Users\\huy',
        env: { LOCALAPPDATA: 'C:\\Users\\huy\\AppData\\Local' },
      }),
    ).toBe('C:\\Users\\huy\\AppData\\Local\\DB Studio');
    expect(
      resolveUserDataHome({
        platform: 'linux',
        homeDir: '/home/huy',
        env: { XDG_DATA_HOME: '/home/huy/.xdg' },
      }),
    ).toBe('/home/huy/.xdg/db-studio');
    expect(resolveUserDataHome({ platform: 'linux', homeDir: '/home/huy', env: {} })).toBe(
      '/home/huy/.local/share/db-studio',
    );

    const tempHome = makeTempDir('dbstudio-paths-');
    expect(resolveUserDataHome({ env: { DBSTUDIO_DATA_HOME: tempHome } })).toBe(path.resolve(tempHome));
    expect(resolveProgressDir(tempHome)).toBe(path.join(tempHome, 'progress'));
    expect(resolveMysqlDir(tempHome, 33074)).toBe(path.join(tempHome, 'mysql-p33074'));
    expect(resolveMysqlDir(tempHome, 33075)).toBe(path.join(tempHome, 'mysql-p33075'));

    // Busy lock skips 33074 and picks free initialized 33075
    const busyDir = ensurePrivateDir(resolveMysqlDir(tempHome, 33074));
    fs.writeFileSync(path.join(busyDir, 'instance.json'), '{}');
    fs.writeFileSync(path.join(busyDir, 'launcher.lock.json'), JSON.stringify({ pid: process.pid }));

    const freeDir = ensurePrivateDir(resolveMysqlDir(tempHome, 33075));
    fs.writeFileSync(path.join(freeDir, 'instance.json'), '{}');

    expect(readExistingMysqlPortHint(tempHome)).toBe(33075);

    if (process.platform !== 'win32') {
      const stat = fs.lstatSync(busyDir);
      expect(stat.mode & 0o777).toBe(0o700);
    }
  });

  it('persists disk progress atomically, caps backups at 5, recovers corruption, and enforces loopback auth', async () => {
    const tempHome = makeTempDir('dbstudio-store-');
    const progressDir = resolveProgressDir(tempHome);

    for (let i = 1; i <= 8; i += 1) {
      const res = writeUserProgressAtomic(
        progressDir,
        { app: 'db-studio', schemaVersion: 2, seq: i, tables: { theoryDrafts: [] } },
        { maxBackups: 5 },
      );
      expect(res.written).toBe(true);
    }

    const identical = writeUserProgressAtomic(
      progressDir,
      { app: 'db-studio', schemaVersion: 2, seq: 8, tables: { theoryDrafts: [] } },
      { maxBackups: 5 },
    );
    expect(identical.unchanged).toBe(true);

    const backupFiles = fs.readdirSync(path.join(progressDir, 'backups'));
    expect(backupFiles).toHaveLength(5);

    // Recover from latest valid backup if primary user-progress.json becomes corrupted
    fs.writeFileSync(path.join(progressDir, 'user-progress.json'), '{broken json', 'utf8');
    const recovered = readUserProgress(progressDir);
    expect(recovered.exists).toBe(true);
    expect(recovered.recoveredFromBackup).toBeTruthy();
    expect((recovered.payload as { seq?: number })?.seq).toBe(7);

    // Restore valid state for HTTP endpoint verification
    writeUserProgressAtomic(progressDir, { app: 'db-studio', schemaVersion: 2, seq: 8, tables: {} });

    const token = 'test-instance-token-abc';
    const handler = createLocalProgressHandler({
      progressDir,
      instanceToken: token,
      maxBytes: 1024,
      maxBackups: 5,
    });
    const srv = http.createServer((req, res) => {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      if (handler(req, res, pathname)) return;
      res.writeHead(404).end();
    });
    servers.push(srv);

    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Expected TCP address');
    }
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Missing / wrong token -> 403
    const unauth = await fetch(`${baseUrl}/api/local/progress`);
    expect(unauth.status).toBe(403);

    const wrongToken = await fetch(`${baseUrl}/api/local/progress`, {
      headers: { 'X-DBStudio-Instance-Token': 'wrong-token' },
    });
    expect(wrongToken.status).toBe(403);

    // External origin -> 403
    const evilOrigin = await fetch(`${baseUrl}/api/local/progress`, {
      headers: {
        Origin: 'https://evil.example',
        'X-DBStudio-Instance-Token': token,
      },
    });
    expect(evilOrigin.status).toBe(403);

    // Unsupported method -> 405
    const postRes = await fetch(`${baseUrl}/api/local/progress`, {
      method: 'POST',
      headers: { 'X-DBStudio-Instance-Token': token },
    });
    expect(postRes.status).toBe(405);

    // Invalid JSON -> 400
    const badJson = await fetch(`${baseUrl}/api/local/progress`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-DBStudio-Instance-Token': token,
      },
      body: '{invalid',
    });
    expect(badJson.status).toBe(400);

    // Oversized body (> 1024 bytes) -> 413
    const oversized = await fetch(`${baseUrl}/api/local/progress`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-DBStudio-Instance-Token': token,
      },
      body: JSON.stringify({ app: 'db-studio', pad: 'x'.repeat(1200) }),
    });
    expect(oversized.status).toBe(413);

    // Valid PUT + GET roundtrip (includes expected revision for optimistic concurrency)
    const preGet = await fetch(`${baseUrl}/api/local/progress`, {
      headers: { 'X-DBStudio-Instance-Token': token },
    });
    const preBody = (await preGet.json()) as { revision: number };
    const putOk = await fetch(`${baseUrl}/api/local/progress`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-DBStudio-Instance-Token': token,
        'X-DBStudio-Expected-Revision': String(preBody.revision),
      },
      body: JSON.stringify({
        app: 'db-studio',
        schemaVersion: 2,
        tables: { theoryDrafts: [{ questionId: 'real-ck-20252-q1' }] },
      }),
    });
    expect(putOk.status).toBe(200);

    const getOk = await fetch(`${baseUrl}/api/local/progress`, {
      headers: { 'X-DBStudio-Instance-Token': token },
    });
    expect(getOk.status).toBe(200);
    const getBody = (await getOk.json()) as {
      ok: boolean;
      exists: boolean;
      payload: { schemaVersion: number; tables: { theoryDrafts: Array<{ questionId: string }> } };
    };
    expect(getBody.ok).toBe(true);
    expect(getBody.exists).toBe(true);
    expect(getBody.payload.schemaVersion).toBe(2);
    expect(getBody.payload.tables.theoryDrafts[0].questionId).toBe('real-ck-20252-q1');
  });
});
