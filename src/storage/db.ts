import Dexie, { type Table } from 'dexie';
import type {
  ExamDatesConfig,
  LessonProgressRecord,
  MistakeRecord,
  MockExamSession,
  QuestionDraft,
  SqlDraft,
  ThemeMode,
} from '@/types/spec';
import { EXAM_MILESTONES } from '@/data/roadmapDemo';
import { CH4_BY_ID } from '@/data/questionBank';
import type {
  BackupHistoryEntry,
  IndexedDbMigrationRequest,
  LearningDataRevisions,
  LearningDataSnapshot,
  MigrationReceiptSummary,
  SyncConflict,
} from '@shared/localDataContract';

export interface PreferenceRecord {
  key: string;
  value: unknown;
}

/**
 * Legacy Dexie database (Phase 1–2.4.2).
 * Kept strictly intact as migration source and read-only fallback.
 */
export class DbStudioDatabase extends Dexie {
  preferences!: Table<PreferenceRecord, string>;
  theoryDrafts!: Table<QuestionDraft, string>;
  sqlDrafts!: Table<SqlDraft, string>;
  mistakeRecords!: Table<MistakeRecord, string>;
  mockExamSessions!: Table<MockExamSession, string>;
  lessonProgress!: Table<LessonProgressRecord, string>;

  constructor(dbName = 'dbstudio_phase1') {
    super(dbName);
    this.version(1).stores({
      preferences: 'key',
      theoryDrafts: 'questionId, updatedAt, bookmarked',
      sqlDrafts: 'questionId, updatedAt',
    });
    this.version(2)
      .stores({
        preferences: 'key',
        theoryDrafts: 'questionId, updatedAt, bookmarked',
        sqlDrafts: 'questionId, updatedAt',
        mistakeRecords: 'questionId, reviewStatus, lastWrongAt, questionType',
        mockExamSessions: 'sessionId, examId, status, startedAt',
        lessonProgress: 'articleId, markedReadAt',
      })
      .upgrade(async (tx) => {
        const drafts = await tx.table<QuestionDraft, string>('theoryDrafts').toArray();
        const mistakesTable = tx.table<MistakeRecord, string>('mistakeRecords');
        for (const d of drafts) {
          if (d.lastCheckStatus === 'incorrect' && d.answerInput.trim()) {
            const q = CH4_BY_ID[d.questionId];
            if (!q) continue;
            const existing = await mistakesTable.get(d.questionId);
            if (!existing) {
              const sourceParts = [q.source.exam, q.source.year, q.source.questionNumber].filter(Boolean);
              await mistakesTable.put({
                questionId: d.questionId,
                sourceLabel: sourceParts.length > 0 ? sourceParts.join(' · ') : 'Biến thể luyện tập',
                topicIds: q.topicIds,
                questionType: q.type,
                difficulty: q.difficulty ?? 'exam',
                submittedAnswer: d.answerInput,
                gradingFeedback: d.lastCheckMessage ?? 'Đáp án chưa chính xác.',
                wrongCount: 1,
                lastWrongAt: d.updatedAt,
                wrongHistory: [
                  {
                    answer: d.answerInput,
                    feedback: d.lastCheckMessage ?? 'Đáp án chưa chính xác.',
                    timestamp: d.updatedAt,
                    context: 'practice',
                  },
                ],
                reviewStatus: 'unresolved',
                personalNote: '',
              });
            }
          }
        }
      });
  }
}

export const db = new DbStudioDatabase();

export interface PendingOutboxOp {
  opKey: string;
  opId?: string;
  tabId?: string;
  opSeq?: number;
  datasetEpoch?: string;
  entityType:
    | 'preference'
    | 'theoryDraft'
    | 'sqlDraft'
    | 'attempt'
    | 'mistakeRecord'
    | 'mistakeMeta'
    | 'lessonProgress'
    | 'mockExam';
  entityKey: string;
  payload: unknown;
  baseRevision?: number;
  force?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface CacheMetaState {
  key: string;
  datasetEpoch?: string;
  legacyMigrationBlocked?: boolean;
  lastOpSeq?: number;
  dataDir?: string;
  lastSavedAt?: number | null;
  lastBackupAt?: number | null;
  snapshot?: LearningDataSnapshot;
  revisions?: LearningDataRevisions;
  migrationReceipts?: MigrationReceiptSummary[];
  backupHistory?: BackupHistoryEntry[];
  updatedAt: number;
}

export interface LocalMigrationMarker {
  markerKey: string;
  origin: string;
  dbName: string;
  payloadHash: string;
  receiptId: string;
  migratedAt: number;
}

/**
 * Phase 5.0.1 persistent client cache & offline outbox (separate from legacy dbstudio_phase1
 * so legacy IndexedDB remains untouched as backup and v1->v2 never alters legacy stores).
 */
export class DbStudioCacheDatabase extends Dexie {
  cacheMeta!: Table<CacheMetaState, string>;
  pendingOps!: Table<PendingOutboxOp, string>;
  conflicts!: Table<SyncConflict, string>;
  migrationMarkers!: Table<LocalMigrationMarker, string>;

  constructor(dbName = 'dbstudio_cache_v5') {
    super(dbName);
    this.version(1).stores({
      cacheMeta: 'key',
      pendingOps: 'opKey, entityType, createdAt',
      conflicts: 'conflictId, entityType, detectedAt',
      migrationMarkers: 'markerKey, migratedAt',
    });
  }
}

export const cacheDb = new DbStudioCacheDatabase();

export const DEFAULT_EXAM_DATES: ExamDatesConfig = {
  gk2: EXAM_MILESTONES[0].defaultDate,
  lab: EXAM_MILESTONES[1].defaultDate,
  final: EXAM_MILESTONES[2].defaultDate,
};

const THEME_LS_KEY = 'dbstudio.theme';
const CLIENT_ID_LS_KEY = 'dbstudio.clientId';

export function readInitialThemeSync(): ThemeMode {
  try {
    if (typeof window === 'undefined') return 'ivory';
    const stored = window.localStorage.getItem(THEME_LS_KEY);
    if (stored === 'ivory' || stored === 'obsidian') {
      return stored;
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return 'ivory';
}

export function writeThemeMirrorSync(theme: ThemeMode): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(THEME_LS_KEY, theme);
    }
  } catch {
    // Ignore
  }
}

export function clearThemeMirrorSync(): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem(THEME_LS_KEY);
    }
  } catch {
    // Ignore
  }
}

export function getOrCreateClientProfileId(): string {
  try {
    if (typeof window !== 'undefined') {
      const existing = window.localStorage.getItem(CLIENT_ID_LS_KEY);
      if (existing && /^[a-zA-Z0-9_-]{8,80}$/.test(existing)) {
        return existing;
      }
      const generated =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `cli_${crypto.randomUUID()}`
          : `cli_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      window.localStorage.setItem(CLIENT_ID_LS_KEY, generated);
      return generated;
    }
  } catch {
    // Ignore
  }
  return `cli_${Date.now().toString(36)}`;
}

async function computePayloadHash(payload: unknown): Promise<string> {
  const json = JSON.stringify(payload);
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const bytes = new TextEncoder().encode(json);
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // Fallback below in non-secure / test contexts
  }
  let hash1 = 2166136261;
  let hash2 = 2166136261;
  for (let i = 0; i < json.length; i += 1) {
    const ch = json.charCodeAt(i);
    hash1 ^= ch;
    hash1 = Math.imul(hash1, 16777619);
    hash2 ^= ch + i;
    hash2 = Math.imul(hash2, 16777619);
  }
  return `fnv_${(hash1 >>> 0).toString(16)}_${(hash2 >>> 0).toString(16)}_${json.length}`;
}

function readAllFromStore<T>(
  database: IDBDatabase,
  storeName: string,
): Promise<T[]> {
  return new Promise((resolve) => {
    if (!database.objectStoreNames.contains(storeName)) {
      resolve([]);
      return;
    }
    try {
      const tx = database.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as T[]) ?? []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

function openExistingIndexedDbReadOnly(dbName: string): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined' || !window.indexedDB) {
      resolve(null);
      return;
    }

    let abortedNewDb = false;
    let req: IDBOpenDBRequest;
    try {
      req = window.indexedDB.open(dbName);
    } catch {
      resolve(null);
      return;
    }

    req.onupgradeneeded = (event) => {
      // Never create an empty legacy database if one did not already exist
      if (event.oldVersion === 0) {
        abortedNewDb = true;
        req.transaction?.abort();
      }
    };

    req.onsuccess = () => {
      if (abortedNewDb) {
        req.result.close();
        resolve(null);
        return;
      }
      resolve(req.result);
    };

    req.onerror = () => {
      resolve(null);
    };
  });
}

/**
 * Inspects legacy IndexedDB (`dbstudio_phase1`, v1 or v2) without modifying or deleting it.
 * Returns null if no legacy records exist.
 */
export async function inspectLegacyIndexedDb(
  dbName = 'dbstudio_phase1',
): Promise<IndexedDbMigrationRequest | null> {
  if (typeof window === 'undefined' || !window.indexedDB) return null;

  try {
    if (typeof window.indexedDB.databases === 'function') {
      const dbs = await window.indexedDB.databases();
      if (!dbs.some((entry) => entry.name === dbName)) {
        return null;
      }
    }
  } catch {
    // Safari/Firefox fallback proceeds to non-creating open
  }

  const rawDb = await openExistingIndexedDbReadOnly(dbName);
  if (!rawDb) return null;

  try {
    const hasV2Stores =
      rawDb.objectStoreNames.contains('mistakeRecords') &&
      rawDb.objectStoreNames.contains('mockExamSessions') &&
      rawDb.objectStoreNames.contains('lessonProgress');
    const sourceSchemaVersion: 1 | 2 = hasV2Stores ? 2 : 1;

    const [prefRows, theoryDrafts, sqlDrafts, rawMistakes, mockExamSessions, lessonProgress] =
      await Promise.all([
        readAllFromStore<PreferenceRecord>(rawDb, 'preferences'),
        readAllFromStore<QuestionDraft>(rawDb, 'theoryDrafts'),
        readAllFromStore<SqlDraft>(rawDb, 'sqlDrafts'),
        readAllFromStore<MistakeRecord>(rawDb, 'mistakeRecords'),
        readAllFromStore<MockExamSession>(rawDb, 'mockExamSessions'),
        readAllFromStore<LessonProgressRecord>(rawDb, 'lessonProgress'),
      ]);

    const preferences: Record<string, unknown> = {};
    for (const row of prefRows) {
      if (row && typeof row.key === 'string') {
        preferences[row.key] = row.value;
      }
    }

    const totalRecords =
      Object.keys(preferences).length +
      theoryDrafts.length +
      sqlDrafts.length +
      rawMistakes.length +
      mockExamSessions.length +
      lessonProgress.length;

    if (totalRecords === 0) {
      return null;
    }

    // Preserve v1->v2 backfill semantics when migrating straight from a Dexie v1 DB
    const mistakeRecords = [...rawMistakes];
    if (sourceSchemaVersion === 1 && mistakeRecords.length === 0) {
      for (const d of theoryDrafts) {
        if (d.lastCheckStatus === 'incorrect' && d.answerInput.trim()) {
          const q = CH4_BY_ID[d.questionId];
          if (!q) continue;
          const sourceParts = [q.source.exam, q.source.year, q.source.questionNumber].filter(
            Boolean,
          );
          mistakeRecords.push({
            questionId: d.questionId,
            sourceLabel: sourceParts.length > 0 ? sourceParts.join(' · ') : 'Biến thể luyện tập',
            topicIds: q.topicIds,
            questionType: q.type,
            difficulty: q.difficulty ?? 'exam',
            submittedAnswer: d.answerInput,
            gradingFeedback: d.lastCheckMessage ?? 'Đáp án chưa chính xác.',
            wrongCount: 1,
            lastWrongAt: d.updatedAt,
            wrongHistory: [
              {
                answer: d.answerInput,
                feedback: d.lastCheckMessage ?? 'Đáp án chưa chính xác.',
                timestamp: d.updatedAt,
                context: 'practice',
              },
            ],
            reviewStatus: 'unresolved',
            personalNote: '',
          });
        }
      }
    }

    let localStorageTheme: ThemeMode | undefined;
    try {
      const lsTheme = window.localStorage.getItem(THEME_LS_KEY);
      if (lsTheme === 'ivory' || lsTheme === 'obsidian') {
        localStorageTheme = lsTheme;
      }
    } catch {
      // Ignore
    }

    const bodyWithoutHash = {
      sourceOrigin: window.location.origin,
      sourceDbName: dbName,
      sourceSchemaVersion,
      preferences,
      theoryDrafts,
      sqlDrafts,
      mistakeRecords,
      mockExamSessions,
      lessonProgress,
      localStorageTheme,
    };
    const payloadHash = await computePayloadHash(bodyWithoutHash);

    return {
      ...bodyWithoutHash,
      payloadHash,
    };
  } finally {
    rawDb.close();
  }
}

/* Legacy helpers retained for backward-compatible unit tests */
export async function getPreference<T>(key: string, fallback: T): Promise<T> {
  try {
    const row = await db.preferences.get(key);
    return row ? (row.value as T) : fallback;
  } catch {
    return fallback;
  }
}

export async function setPreference<T>(key: string, value: T): Promise<void> {
  if (key === 'theme' && (value === 'ivory' || value === 'obsidian')) {
    writeThemeMirrorSync(value as ThemeMode);
  }
  try {
    await db.preferences.put({ key, value });
  } catch {
    // Ignore IndexedDB unavailable errors in unit tests
  }
}

export async function getAllTheoryDrafts(): Promise<Record<string, QuestionDraft>> {
  try {
    const rows = await db.theoryDrafts.toArray();
    return Object.fromEntries(rows.map((r) => [r.questionId, r]));
  } catch {
    return {};
  }
}

export async function saveTheoryDraft(draft: QuestionDraft): Promise<void> {
  try {
    await db.theoryDrafts.put(draft);
  } catch {
    // Ignore
  }
}

export async function getAllSqlDrafts(): Promise<Record<string, SqlDraft>> {
  try {
    const rows = await db.sqlDrafts.toArray();
    return Object.fromEntries(rows.map((r) => [r.questionId, r]));
  } catch {
    return {};
  }
}

export async function saveSqlDraft(draft: SqlDraft): Promise<void> {
  try {
    await db.sqlDrafts.put(draft);
  } catch {
    // Ignore
  }
}

export async function getAllMistakeRecords(): Promise<Record<string, MistakeRecord>> {
  try {
    const rows = await db.mistakeRecords.toArray();
    return Object.fromEntries(rows.map((r) => [r.questionId, r]));
  } catch {
    return {};
  }
}

export async function saveMistakeRecord(record: MistakeRecord): Promise<void> {
  try {
    await db.mistakeRecords.put(record);
  } catch {
    // Ignore
  }
}

export async function getAllMockExamSessions(): Promise<MockExamSession[]> {
  try {
    return await db.mockExamSessions.orderBy('startedAt').reverse().toArray();
  } catch {
    return [];
  }
}

export async function saveMockExamSession(session: MockExamSession): Promise<void> {
  try {
    await db.mockExamSessions.put(session);
  } catch {
    // Ignore
  }
}

export async function getAllLessonProgress(): Promise<Record<string, LessonProgressRecord>> {
  try {
    const rows = await db.lessonProgress.toArray();
    return Object.fromEntries(rows.map((r) => [r.articleId, r]));
  } catch {
    return {};
  }
}

export async function saveLessonProgress(record: LessonProgressRecord): Promise<void> {
  try {
    await db.lessonProgress.put(record);
  } catch {
    // Ignore
  }
}

export async function resetAllLocalData(): Promise<void> {
  try {
    await Promise.all([
      db.preferences.clear(),
      db.theoryDrafts.clear(),
      db.sqlDrafts.clear(),
      db.mistakeRecords.clear(),
      db.mockExamSessions.clear(),
      db.lessonProgress.clear(),
    ]);
    clearThemeMirrorSync();
  } catch {
    // Ignore
  }
}
