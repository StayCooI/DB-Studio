import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BACKUP_FORMAT_ID,
  CURRENT_SQLITE_SCHEMA_VERSION,
} from '@shared/localDataContract';
import {
  loadDataServiceConfig,
  parseAllowedLocalOrigins,
  validateDataServiceHost,
} from '../server/src/config.ts';
import {
  INITIAL_SCHEMA_MIGRATIONS,
  openAndMigrateDatabase,
} from '../server/src/db/migrations.ts';
import { buildDataServiceServer } from '../server/src/http/app.ts';
import { ProcessLock } from '../server/src/instanceLock.ts';
import { ensureDataDirectories, resolveDataPaths } from '../server/src/paths.ts';
import { LearningDataRepository, RepoError } from '../server/src/repository.ts';
import { DataServiceClient } from '../src/storage/dataServiceClient.ts';
import { PersistentStorageManager } from '../src/storage/syncManager.ts';
import type {
  LessonProgressRecord,
  MistakeRecord,
  MockExamSession,
  QuestionDraft,
  SqlDraft,
} from '../src/types/spec.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'dbstudio-p501-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup race
    }
  }
});

async function createTestHarness(dataDir: string, port = 0) {
  const config = loadDataServiceConfig({
    env: {
      DBSTUDIO_DATA_DIR: dataDir,
      DBSTUDIO_DATA_PORT: String(port),
      DBSTUDIO_DATA_SESSION_TOKEN: 'test-session-token-1234567890abcdef',
    },
  });
  ensureDataDirectories(config.paths);
  const opened = await openAndMigrateDatabase({
    dbFilePath: config.paths.dbFilePath,
    backupsDir: config.paths.backupsDir,
    platform: config.paths.platform,
  });
  const repo = new LearningDataRepository({
    db: opened.db,
    paths: config.paths,
    schemaStatus: opened.schemaStatus,
    schemaVersion: opened.schemaVersion,
    supportedSchemaVersion: opened.supportedSchemaVersion,
    schemaMessage: opened.schemaMessage,
  });
  const app = buildDataServiceServer(config, repo);
  const bound = await app.listen();
  const baseUrl = `http://${bound.host}:${bound.port}`;

  return {
    config,
    opened,
    repo,
    app,
    baseUrl,
    close: async () => {
      await app.close();
      if (opened.db.isOpen) opened.db.close();
    },
  };
}

function makeSampleDraft(questionId: string, answerInput: string, updatedAt = 1000): QuestionDraft {
  return {
    questionId,
    answerInput,
    scratchpad: 'nhap thu',
    revealedHintLevel: 1,
    collapsedHints: { 1: false, 2: false, 3: false },
    bookmarked: true,
    lastCheckStatus: 'incorrect',
    lastCheckMessage: 'Chưa đúng',
    previousCheck: {
      answerInput,
      status: 'incorrect',
      message: 'Chưa đúng',
      checkedAt: updatedAt,
    },
    updatedAt,
  };
}

describe('Phase 5.0.1 Persistent Local Storage & Upgrade Safety', () => {
  it('A & O: resolves OS data directories accurately for macOS, Windows, Linux and blocks real user dir in tests', () => {
    // O: safety guard refuses real user directory during automated tests
    expect(() =>
      resolveDataPaths({
        platform: 'darwin',
        homeDir: '/Users/product-owner',
        env: { VITEST: 'true' },
      }),
    ).toThrow(/Safety guard/);

    const mac = resolveDataPaths({
      platform: 'darwin',
      homeDir: '/Users/alice',
      env: {},
    });
    expect(mac.dataDir).toBe('/Users/alice/Library/Application Support/DBStudio');
    expect(mac.dbFilePath).toBe('/Users/alice/Library/Application Support/DBStudio/learning-data.sqlite');

    const win = resolveDataPaths({
      platform: 'win32',
      homeDir: 'C:\\Users\\alice',
      env: { LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local' },
    });
    expect(win.dataDir).toBe('C:\\Users\\alice\\AppData\\Local\\DBStudio');
    expect(win.dbFilePath).toBe('C:\\Users\\alice\\AppData\\Local\\DBStudio\\learning-data.sqlite');

    const winFallback = resolveDataPaths({
      platform: 'win32',
      homeDir: 'C:\\Users\\bob',
      env: {},
    });
    expect(winFallback.dataDir).toBe('C:\\Users\\bob\\AppData\\Local\\DBStudio');

    const linuxXdg = resolveDataPaths({
      platform: 'linux',
      homeDir: '/home/alice',
      env: { XDG_DATA_HOME: '/var/xdg-data' },
    });
    expect(linuxXdg.dataDir).toBe('/var/xdg-data/DBStudio');

    const linuxFallback = resolveDataPaths({
      platform: 'linux',
      homeDir: '/home/alice',
      env: {},
    });
    expect(linuxFallback.dataDir).toBe('/home/alice/.local/share/DBStudio');

    const custom = resolveDataPaths({
      platform: 'darwin',
      homeDir: '/Users/alice',
      env: { VITEST: 'true', DBSTUDIO_DATA_DIR: '/tmp/dbstudio-isolated' },
    });
    expect(custom.isOverride).toBe(true);
    expect(custom.dataDir).toBe('/tmp/dbstudio-isolated');

    expect(() =>
      resolveDataPaths({
        platform: process.platform,
        env: { VITEST: 'true', DBSTUDIO_DATA_DIR: path.resolve(process.cwd(), 'dist', 'bad') },
      }),
    ).toThrow(/Security block/);
  });

  it('B & F: initializes SQLite WAL/FK/busy_timeout, creates pre-migration backup, and rolls back failed migration cleanly', async () => {
    const dir = makeTempDir();
    const paths = resolveDataPaths({ env: { VITEST: 'true', DBSTUDIO_DATA_DIR: dir } });
    ensureDataDirectories(paths);

    // Initialize v1 and insert user preference
    const v1 = await openAndMigrateDatabase({
      dbFilePath: paths.dbFilePath,
      backupsDir: paths.backupsDir,
      platform: paths.platform,
    });
    expect(v1.schemaStatus).toBe('ready');
    expect(v1.schemaVersion).toBe(CURRENT_SQLITE_SCHEMA_VERSION);
    const jm = v1.db.prepare('PRAGMA journal_mode').get<{ journal_mode: string }>();
    const fk = v1.db.prepare('PRAGMA foreign_keys').get<{ foreign_keys: number }>();
    expect(jm?.journal_mode).toBe('wal');
    expect(fk?.foreign_keys).toBe(1);

    const repo1 = new LearningDataRepository({
      db: v1.db,
      paths,
      schemaStatus: v1.schemaStatus,
      schemaVersion: v1.schemaVersion,
      supportedSchemaVersion: v1.supportedSchemaVersion,
    });
    repo1.savePreference('theme', 'obsidian');
    v1.db.close();

    // Attempt failing v2 migration: must create backup, rollback, and keep v1 intact
    await expect(
      openAndMigrateDatabase({
        dbFilePath: paths.dbFilePath,
        backupsDir: paths.backupsDir,
        platform: paths.platform,
        supportedSchemaVersion: 2,
        migrations: [
          ...INITIAL_SCHEMA_MIGRATIONS,
          {
            version: 2,
            name: 'failing_v2',
            up: (db) => {
              db.exec('CREATE TABLE temp_v2_partial (id TEXT PRIMARY KEY);');
              throw new Error('simulated migration crash');
            },
          },
        ],
      }),
    ).rejects.toThrow(/Nâng cấp schema SQLite thất bại/);

    const backups = fs.readdirSync(paths.backupsDir).filter((f) => f.startsWith('pre-migration-v1-to-v2'));
    expect(backups.length).toBe(1);

    // Reopen with v1: data and schema version remain completely intact
    const reopened = await openAndMigrateDatabase({
      dbFilePath: paths.dbFilePath,
      backupsDir: paths.backupsDir,
      platform: paths.platform,
    });
    const partialTable = reopened.db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='temp_v2_partial'")
      .get();
    expect(partialTable).toBeUndefined();
    const repoAfter = new LearningDataRepository({
      db: reopened.db,
      paths,
      schemaStatus: reopened.schemaStatus,
      schemaVersion: reopened.schemaVersion,
      supportedSchemaVersion: reopened.supportedSchemaVersion,
    });
    expect(repoAfter.getBootstrap().data.preferences.theme).toBe('obsidian');
    reopened.db.close();
  });

  it('C, D, E: migrates full IndexedDB data idempotently without duplicating history or overwriting newer SQLite records', async () => {
    const dir = makeTempDir();
    const h = await createTestHarness(dir);
    try {
      const legacyDraft = makeSampleDraft('ch4-khang-p4-q1', 'B, D, G', 2000);
      const legacySql: SqlDraft = {
        questionId: 'sql-demo-1',
        code: 'SELECT * FROM DoiBong;',
        checkedRubricIds: ['r1'],
        updatedAt: 2000,
      };
      const legacyMistake: MistakeRecord = {
        questionId: 'ch4-khang-p4-q2',
        sourceLabel: 'GK2 Thầy Khang · Trang 4 · Câu 2',
        topicIds: ['candidate_key'],
        questionType: 'candidate_key',
        difficulty: 'exam',
        submittedAnswer: 'A',
        gradingFeedback: 'Chưa tối thiểu',
        wrongCount: 2,
        lastWrongAt: 2000,
        wrongHistory: [
          { answer: 'A', feedback: 'Chưa tối thiểu', timestamp: 1500, context: 'practice' },
          { answer: 'AB', feedback: 'Thiếu thuộc tính', timestamp: 2000, context: 'practice' },
        ],
        reviewStatus: 'reviewing',
        personalNote: 'Nhớ kiểm tra thuộc tính thừa',
        lastPracticedCorrectAt: 2500,
      };
      const legacyLesson: LessonProgressRecord = {
        articleId: 'armstrong',
        openedAt: 1000,
        markedReadAt: 1200,
      };
      const legacyExam: MockExamSession = {
        sessionId: 'exam-khang-1',
        examId: 'exam-khang-gk2-p04',
        examTitle: 'Đề GK2 Thầy Khang (Trang 4)',
        isSynthetic: false,
        status: 'submitted',
        durationMinutes: 45,
        startedAt: 1000,
        deadlineAt: 2701000,
        submittedAt: 50000,
        activeQuestionId: 'ch4-khang-p4-q1',
        flaggedQuestionIds: ['ch4-khang-p4-q2'],
        answers: { 'ch4-khang-p4-q1': 'B, D, G' },
        chaseGrids: {},
        scratchpads: {},
        selfCheckedRubrics: {},
        selfAssessments: { 'ch4-khang-p4-q8': 'passed' },
      };

      // Pre-populate newer SQLite data on ch4-khang-p4-q3 (E: must NOT be overwritten by older IDB)
      h.repo.saveTheoryDraft({
        ...makeSampleDraft('ch4-khang-p4-q3', 'NEWER_FROM_BROWSER_2', 999999),
        bookmarked: false,
      });

      const migReq = {
        sourceOrigin: 'http://localhost:5173',
        sourceDbName: 'dbstudio_phase1',
        sourceSchemaVersion: 2 as const,
        payloadHash: 'hash_v1',
        preferences: {
          theme: 'obsidian',
          examDates: { gk2: '2026-12-10', lab: '2026-12-17', final: '2027-01-05' },
        },
        theoryDrafts: [
          legacyDraft,
          makeSampleDraft('ch4-khang-p4-q3', 'STALE_IDB_ANSWER', 1000),
        ],
        sqlDrafts: [legacySql],
        mistakeRecords: [legacyMistake],
        mockExamSessions: [legacyExam],
        lessonProgress: [legacyLesson],
      };

      const res1 = await h.repo.migrateFromIndexedDb(migReq);
      expect(res1.verified).toBe(true);
      expect(res1.alreadyMigrated).toBe(false);
      expect(res1.backupCreated).toBeTruthy();

      // Re-run with different payloadHash to prove DB-level idempotency (D)
      const res2 = await h.repo.migrateFromIndexedDb({ ...migReq, payloadHash: 'hash_v2' });
      expect(res2.verified).toBe(true);
      // Same exact payloadHash hits receipt cache immediately
      const res3 = await h.repo.migrateFromIndexedDb(migReq);
      expect(res3.alreadyMigrated).toBe(true);

      const boot = h.repo.getBootstrap();
      expect(boot.data.preferences.theme).toBe('obsidian');
      expect(boot.data.theoryDrafts['ch4-khang-p4-q1'].previousCheck?.status).toBe('incorrect');
      expect(boot.data.theoryDrafts['ch4-khang-p4-q3'].answerInput).toBe('NEWER_FROM_BROWSER_2');
      expect(boot.data.theoryDrafts['ch4-khang-p4-q3'].bookmarked).toBe(false);
      expect(boot.data.sqlDrafts['sql-demo-1'].code).toBe('SELECT * FROM DoiBong;');
      expect(boot.data.mistakeRecords['ch4-khang-p4-q2'].wrongHistory.length).toBe(2);
      expect(boot.data.mistakeRecords['ch4-khang-p4-q2'].wrongCount).toBe(2);
      expect(boot.data.mockExamSessions.length).toBe(1);
      expect(boot.data.lessonProgress['armstrong'].markedReadAt).toBe(1200);
      expect(boot.data.attemptHistory.length).toBe(2);
    } finally {
      await h.close();
    }
  });

  it('G: detects stale revision conflicts and supports explicit conflict resolution', async () => {
    const dir = makeTempDir();
    const h = await createTestHarness(dir);
    try {
      const s1 = h.repo.saveTheoryDraft(makeSampleDraft('ch4-khang-p4-q1', 'A', 1000), 0);
      expect(s1.revision).toBe(1);

      const s2 = h.repo.saveTheoryDraft(makeSampleDraft('ch4-khang-p4-q1', 'A, B', 2000), 1);
      expect(s2.revision).toBe(2);

      // Browser A tries to save with stale expectedRevision=1 -> 409 conflict
      expect(() =>
        h.repo.saveTheoryDraft(makeSampleDraft('ch4-khang-p4-q1', 'A, C', 3000), 1),
      ).toThrowError(RepoError);

      try {
        h.repo.saveTheoryDraft(makeSampleDraft('ch4-khang-p4-q1', 'A, C', 3000), 1);
      } catch (err) {
        expect(err).toBeInstanceOf(RepoError);
        const re = err as RepoError;
        expect(re.statusCode).toBe(409);
        expect(re.code).toBe('REVISION_CONFLICT');
        expect(re.details?.actualRevision).toBe(2);
      }

      // Explicit force resolution succeeds and bumps revision to 3
      const forced = h.repo.saveTheoryDraft(
        makeSampleDraft('ch4-khang-p4-q1', 'A, C', 3000),
        undefined,
        true,
      );
      expect(forced.revision).toBe(3);
    } finally {
      await h.close();
    }
  });

  it('H & I: round-trips .dbstudio backups, preserves unknown future IDs, and rejects malformed/unsupported backups', async () => {
    const dirA = makeTempDir('dbstudio-bak-a-');
    const dirB = makeTempDir('dbstudio-bak-b-');
    const hA = await createTestHarness(dirA);
    const hB = await createTestHarness(dirB);

    try {
      hA.repo.savePreference('theme', 'obsidian');
      hA.repo.saveTheoryDraft(makeSampleDraft('ch4-khang-p4-q1', 'B, D, G', 5000));
      // Future / unknown ID (e.g. from Final Theory or SQL Lab)
      hA.repo.saveTheoryDraft(makeSampleDraft('ch6-future-tx-q9', 'SERIALIZABLE', 5100));
      hA.repo.recordAttempt({
        questionId: 'ch6-future-tx-q9',
        mode: 'practice',
        answerInput: 'SERIALIZABLE',
        status: 'correct',
        feedback: 'OK',
        checkedAt: 5100,
      });
      hA.repo.recordMistakeAttempt({
        questionId: 'ch4-khang-p4-q2',
        sourceLabel: 'GK2',
        topicIds: ['candidate_key'],
        questionType: 'candidate_key',
        difficulty: 'exam',
        submittedAnswer: 'A',
        gradingFeedback: 'Sai',
        context: 'practice',
        timestamp: 5200,
      });

      const exported = hA.repo.exportBackup();
      expect(exported.envelope.formatId).toBe(BACKUP_FORMAT_ID);
      expect(exported.envelope.recordSummary.theoryDraftsCount).toBe(2);

      // Preview on B detects unknown ID without blocking
      const preview = hB.repo.previewBackup(exported.envelope, {
        theoryQuestionIds: ['ch4-khang-p4-q1', 'ch4-khang-p4-q2'],
        sqlQuestionIds: [],
        lessonArticleIds: [],
      });
      expect(preview.valid).toBe(true);
      expect(preview.unknownIds.theoryQuestionIds).toEqual(['ch6-future-tx-q9']);

      // Import into B & verify round-trip fidelity + unknown ID preservation
      const imp1 = await hB.repo.importBackup(
        {
          envelope: exported.envelope,
          mode: 'merge',
        },
        {
          theoryQuestionIds: ['ch4-khang-p4-q1', 'ch4-khang-p4-q2'],
          sqlQuestionIds: [],
          lessonArticleIds: [],
        },
      );
      expect(imp1.preservedUnknownIdsCount).toBe(1);
      const bootB = hB.repo.getBootstrap();
      expect(bootB.data.preferences.theme).toBe('obsidian');
      expect(bootB.data.theoryDrafts['ch6-future-tx-q9'].answerInput).toBe('SERIALIZABLE');
      expect(bootB.data.attemptHistory.length).toBe(1);
      expect(bootB.data.mistakeRecords['ch4-khang-p4-q2'].wrongHistory.length).toBe(1);

      // Re-importing same backup does NOT duplicate attempts or mistake entries
      const imp2 = await hB.repo.importBackup({
        envelope: exported.envelope,
        mode: 'merge',
      });
      expect(imp2.counts.inserted.attemptHistory).toBe(0);
      expect(imp2.counts.mergedHistoryEntries).toBe(0);
      expect(hB.repo.getBootstrap().data.attemptHistory.length).toBe(1);

      // Replace mode creates pre-replace backup first
      const impReplace = await hB.repo.importBackup({
        envelope: exported.envelope,
        mode: 'replace',
        confirmReplace: true,
      });
      expect(impReplace.backupCreated).toMatch(/^pre-replace-import-/);

      // I: Reject malformed / tampered / unsupported backup formats
      expect(() =>
        hB.repo.previewBackup({ ...exported.envelope, backupFormatVersion: 99 }),
      ).toThrow(/chưa được hỗ trợ/);

      expect(() =>
        hB.repo.previewBackup({ ...exported.envelope, formatId: 'wrong-format' }),
      ).toThrow(/không phải định dạng sao lưu/);

      expect(() =>
        hB.repo.previewBackup({
          ...exported.envelope,
          checksumSha256: 'deadbeef',
        }),
      ).toThrow(/checksum/);

      // HTTP oversized check (413)
      const tokenRes = await fetch(`${hB.baseUrl}/api/data/v1/session`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-DBStudio-Client': 'db-studio-test',
        },
        body: '{}',
      });
      const { sessionToken } = (await tokenRes.json()) as { sessionToken: string };
      const hugeRes = await fetch(`${hB.baseUrl}/api/data/v1/backup/preview`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-DBStudio-Session': sessionToken,
        },
        body: JSON.stringify({ envelope: 'x'.repeat(11 * 1024 * 1024) }),
      });
      expect(hugeRes.status).toBe(413);
    } finally {
      await hA.close();
      await hB.close();
    }
  });

  it('J: refuses writes and explains upgrade requirement when SQLite schema version is newer than app', async () => {
    const dir = makeTempDir();
    const h = await createTestHarness(dir);
    h.repo.savePreference('theme', 'obsidian');
    await h.close();

    // Simulate a future app bumping PRAGMA user_version = 99
    const raw = new DatabaseSync(h.config.paths.dbFilePath);
    raw.exec('PRAGMA user_version = 99;');
    raw.close();

    // Reopen with current app (supports max v1)
    const reopened = await createTestHarness(dir);
    try {
      expect(reopened.opened.schemaStatus).toBe('schema_too_new');
      const healthRes = await fetch(`${reopened.baseUrl}/api/data/v1/health`);
      const health = (await healthRes.json()) as { status: string; schemaStatus: string };
      expect(health.status).toBe('schema_unsupported');
      expect(health.schemaStatus).toBe('schema_too_new');

      const sessRes = await fetch(`${reopened.baseUrl}/api/data/v1/session`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-DBStudio-Client': 'db-studio-test',
        },
        body: '{}',
      });
      const { sessionToken } = (await sessRes.json()) as { sessionToken: string };

      const writeRes = await fetch(`${reopened.baseUrl}/api/data/v1/preferences/theme`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-DBStudio-Session': sessionToken,
        },
        body: JSON.stringify({ value: 'ivory' }),
      });
      expect(writeRes.status).toBe(409);
      const errBody = (await writeRes.json()) as { error: { code: string } };
      expect(errBody.error.code).toBe('SCHEMA_VERSION_UNSUPPORTED');
    } finally {
      await reopened.close();
    }
  });

  it('K: enforces loopback binding, Host/Origin validation, no wildcard CORS, and session token security', async () => {
    expect(() => validateDataServiceHost('0.0.0.0')).toThrow(/Security block/);
    expect(() => parseAllowedLocalOrigins('*')).toThrow(/Security block/);
    expect(() => parseAllowedLocalOrigins('https://evil.com')).toThrow(/Security block/);

    const dir = makeTempDir();
    const h = await createTestHarness(dir);
    try {
      // Unauthenticated /bootstrap rejected
      const unauth = await fetch(`${h.baseUrl}/api/data/v1/bootstrap`);
      expect(unauth.status).toBe(401);

      // /health never leaks dataDir or tokens
      const health = await fetch(`${h.baseUrl}/api/data/v1/health`);
      const healthText = await health.text();
      expect(healthText).not.toContain(dir);
      expect(healthText).not.toContain('test-session-token');

      // Disallowed external Origin rejected (no wildcard CORS)
      const badOrigin = await fetch(`${h.baseUrl}/api/data/v1/session`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-DBStudio-Client': 'db-studio-web',
          Origin: 'https://evil.example.com',
        },
        body: '{}',
      });
      expect(badOrigin.status).toBe(403);
      expect(badOrigin.headers.get('access-control-allow-origin')).toBeNull();

      // Cross-site request without Origin rejected
      const crossSite = await fetch(`${h.baseUrl}/api/data/v1/health`, {
        headers: { 'Sec-Fetch-Site': 'cross-site' },
      });
      expect(crossSite.status).toBe(403);

      // DNS rebinding Host header rejected via raw node:http request
      const net = await import('node:net');
      const port = Number(new URL(h.baseUrl).port);
      const rawResponse = await new Promise<string>((resolve) => {
        const sock = net.createConnection({ host: '127.0.0.1', port }, () => {
          sock.write(
            `GET /api/data/v1/health HTTP/1.1\r\nHost: attacker.evil:3101\r\nConnection: close\r\n\r\n`,
          );
        });
        let data = '';
        sock.on('data', (chunk: Uint8Array) => {
          data += Buffer.from(chunk).toString('utf8');
        });
        sock.on('end', () => resolve(data));
      });
      expect(rawResponse).toContain('403');
      expect(rawResponse).toContain('HOST_NOT_ALLOWED');
    } finally {
      await h.close();
    }
  });

  it('M: enforces single active mock exam, immutable timer, cross-browser ownership, and import lock', async () => {
    const dir = makeTempDir();
    const h = await createTestHarness(dir);
    try {
      const s1: MockExamSession = {
        sessionId: 'exam-active-1',
        examId: 'exam-khang-gk2-p04',
        examTitle: 'Đề GK2 Thầy Khang (Trang 4)',
        isSynthetic: false,
        status: 'in_progress',
        durationMinutes: 45,
        startedAt: 100000,
        deadlineAt: 2800000,
        activeQuestionId: 'ch4-khang-p4-q1',
        flaggedQuestionIds: [],
        answers: { 'ch4-khang-p4-q1': 'B, D, G' },
        chaseGrids: {},
        scratchpads: {},
        selfCheckedRubrics: {},
        selfAssessments: {},
      };
      const saved = h.repo.saveMockExamSession(s1, 'browser_A');
      expect(saved.revision).toBe(1);

      // Browser B cannot start a second concurrent active exam
      expect(() =>
        h.repo.saveMockExamSession(
          { ...s1, sessionId: 'exam-active-2' },
          'browser_B',
        ),
      ).toThrowError(RepoError);

      // Browser B cannot silently overwrite browser A's active exam
      expect(() =>
        h.repo.saveMockExamSession(
          { ...s1, answers: { 'ch4-khang-p4-q1': 'HIJACK' } },
          'browser_B',
          1,
        ),
      ).toThrow(/trình duyệt khác/);

      // Attempting to reset timer during update keeps immutable startedAt & deadlineAt
      const updated = h.repo.saveMockExamSession(
        {
          ...s1,
          startedAt: 9999999,
          deadlineAt: 99999999,
          answers: { 'ch4-khang-p4-q1': 'B, D, G', 'ch4-khang-p4-q2': 'B' },
        },
        'browser_A',
        1,
      );
      expect(updated.item.startedAt).toBe(100000);
      expect(updated.item.deadlineAt).toBe(2800000);

      // Browser B claims ownership cleanly without resetting timer
      const claimed = h.repo.claimMockExamSession('exam-active-1', 'browser_B', 2);
      expect(claimed.item.startedAt).toBe(100000);
      expect(claimed.item.deadlineAt).toBe(2800000);

      // Import & reset are blocked while exam is active
      await expect(h.repo.resetAllData()).rejects.toThrow(/phiên thi thử chưa nộp/);
      const exported = h.repo.exportBackup();
      await expect(
        h.repo.importBackup({ envelope: exported.envelope, mode: 'merge' }),
      ).rejects.toThrow(/phiên thi thử chưa nộp/);
    } finally {
      await h.close();
    }
  });

  it('N & ProcessLock: survives upgrading to new app folder and deleting old app folder, and prevents concurrent service locks', async () => {
    const rootTmp = makeTempDir('dbstudio-upgrade-');
    const persistentDataDir = path.join(rootTmp, 'persistent-dbstudio-data');
    const relA = path.join(rootTmp, 'DB-Studio-v0.1');
    const relB = path.join(rootTmp, 'DB-Studio-v0.2');

    for (const rel of [relA, relB]) {
      fs.mkdirSync(rel, { recursive: true });
      fs.cpSync(path.resolve(process.cwd(), 'server'), path.join(rel, 'server'), { recursive: true });
      fs.cpSync(path.resolve(process.cwd(), 'shared'), path.join(rel, 'shared'), { recursive: true });
      fs.cpSync(path.resolve(process.cwd(), 'src', 'types'), path.join(rel, 'src', 'types'), {
        recursive: true,
      });
      fs.writeFileSync(path.join(rel, 'package.json'), '{"type":"module"}');
    }

    const startService = (cwd: string, port: number) =>
      spawn(process.execPath, [path.join(cwd, 'server', 'src', 'index.ts')], {
        cwd,
        env: {
          ...process.env,
          DBSTUDIO_DATA_DIR: persistentDataDir,
          DBSTUDIO_DATA_PORT: String(port),
          DBSTUDIO_DATA_SESSION_TOKEN: 'upgrade-test-token-1234',
        },
        stdio: 'pipe',
      });

    const waitReady = async (port: number) => {
      for (let i = 0; i < 40; i += 1) {
        try {
          const r = await fetch(`http://127.0.0.1:${port}/api/data/v1/health`);
          if (r.ok) return;
        } catch {
          // wait
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error('Service A did not start');
    };

    const procA = startService(relA, 3191);
    await waitReady(3191);

    // Save learning data using release A
    const putRes = await fetch('http://127.0.0.1:3191/api/data/v1/drafts/theory/ch4-khang-p4-q1', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-DBStudio-Session': 'upgrade-test-token-1234',
      },
      body: JSON.stringify({
        item: makeSampleDraft('ch4-khang-p4-q1', 'B, D, G', 7777),
        expectedRevision: 0,
      }),
    });
    expect(putRes.status).toBe(200);

    // Verify single-instance lock prevents second writer on same dataDir
    const lock = new ProcessLock(path.join(persistentDataDir, 'service.lock.json'));
    expect(() =>
      lock.acquire({ host: '127.0.0.1', port: 3192, dataDir: persistentDataDir }),
    ).toThrow(/đã đang chạy/);

    // Stop release A and DELETE release A folder completely
    procA.kill('SIGTERM');
    await new Promise((r) => procA.on('exit', r));
    fs.rmSync(relA, { recursive: true, force: true });
    expect(fs.existsSync(relA)).toBe(false);

    // Launch release B from a completely separate folder
    const procB = startService(relB, 3192);
    try {
      await waitReady(3192);
      const bootRes = await fetch('http://127.0.0.1:3192/api/data/v1/bootstrap', {
        headers: { 'X-DBStudio-Session': 'upgrade-test-token-1234' },
      });
      expect(bootRes.status).toBe(200);
      const boot = (await bootRes.json()) as {
        data: { theoryDrafts: Record<string, QuestionDraft> };
      };
      expect(boot.data.theoryDrafts['ch4-khang-p4-q1'].answerInput).toBe('B, D, G');
    } finally {
      procB.kill('SIGTERM');
      await new Promise((r) => procB.on('exit', r));
    }
  });

  it('F2: rolls back backup import transaction if SQL constraint/write fails mid-import', async () => {
    const dir = makeTempDir();
    const h = await createTestHarness(dir);
    try {
      h.repo.savePreference('theme', 'obsidian');
      h.repo.saveTheoryDraft(makeSampleDraft('ch4-khang-p4-q1', 'KEEP_ME', 1000));
      const exported = h.repo.exportBackup();

      // Inject a SQL trigger that aborts mid-transaction on sql_drafts insert AFTER DELETE ran
      h.opened.db.exec(`
        CREATE TRIGGER test_abort_sql_import
        BEFORE INSERT ON sql_drafts
        BEGIN
          SELECT RAISE(ABORT, 'simulated mid-import failure');
        END;
      `);

      const payloadWithSql = {
        ...exported.envelope,
        data: {
          ...exported.envelope.data,
          theoryDrafts: [makeSampleDraft('ch4-khang-p4-q1', 'SHOULD_ROLLBACK', 999999)],
          sqlDrafts: [
            {
              questionId: 'sql-1',
              code: 'SELECT 1;',
              checkedRubricIds: [],
              updatedAt: 5000,
            },
          ],
        },
      };
      // Skip checksum validation for this fault-injection test via empty checksum
      const envelopeNoChecksum = { ...payloadWithSql, checksumSha256: '' };

      await expect(
        h.repo.importBackup({
          envelope: envelopeNoChecksum,
          mode: 'replace',
          confirmReplace: true,
        }),
      ).rejects.toThrow(/simulated mid-import failure/);

      // Verify pre-existing data was NOT lost by DELETE inside failed replace transaction
      const boot = h.repo.getBootstrap();
      expect(boot.data.preferences.theme).toBe('obsidian');
      expect(boot.data.theoryDrafts['ch4-khang-p4-q1'].answerInput).toBe('KEEP_ME');
    } finally {
      await h.close();
    }
  });

  it('L: preserves pending writes when service goes offline and flushes them when service recovers', async () => {
    const dir = makeTempDir();
    let h = await createTestHarness(dir);
    const port = Number(new URL(h.baseUrl).port);

    try {
      const client = new DataServiceClient(`http://127.0.0.1:${port}`);
      const manager = new PersistentStorageManager(client);
      await manager.initialize();
      expect(manager.getSnapshot().syncStatus).toBe('saved');

      // Stop service to simulate service unavailable
      await h.close();

      manager.saveTheoryDraft(makeSampleDraft('ch4-khang-p4-q1', 'PENDING_OFFLINE', 4000), {
        immediate: true,
      });
      await manager.flushNow();
      expect(manager.getSnapshot().syncStatus).toBe('offline');
      expect(manager.getSnapshot().pendingCount).toBe(1);

      // Restart service on same port and same dataDir
      h = await createTestHarness(dir, port);
      await manager.refreshFromServer(true);

      expect(manager.getSnapshot().syncStatus).toBe('saved');
      expect(manager.getSnapshot().pendingCount).toBe(0);
      expect(h.repo.getBootstrap().data.theoryDrafts['ch4-khang-p4-q1'].answerInput).toBe(
        'PENDING_OFFLINE',
      );
    } finally {
      await h.close().catch(() => {});
    }
  });
});
