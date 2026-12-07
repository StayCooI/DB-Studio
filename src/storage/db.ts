import Dexie, { liveQuery, type Table } from 'dexie';
import {
  normalizeThemeMode,
  type ExamDatesConfig,
  type FinalMockExamSession,
  type FinalTheoryQuestion,
  type LessonProgressRecord,
  type MistakeRecord,
  type MockExamSession,
  type PersonalDocumentRecord,
  type QuestionDraft,
  type SqlDraft,
  type ThemeMode,
} from '@/types/spec';
import type { ExamGradingResult, ExamSubmission } from '@/features/sql-mock-exam/examGrading';
import type { SqlMockExamSession } from '@/features/sql-mock-exam/sqlMockExam';
import { EXAM_MILESTONES } from '@/data/roadmapDemo';
import { CH4_BY_ID } from '@/data/questionBank';
import { FINAL_THEORY_BY_ID } from '@/data/finalTheoryBank';
import { resolveLegacyFinalQuestionId } from '@/data/legacyFinalMappings';
import type {
  PersonalDocTombstone,
  PersonalDocumentMetadata,
} from '@/types/spec';
import {
  exportLayoutPreferencesSnapshot,
  hydrateLayoutPreferencesSnapshot,
} from '@/lib/layoutPreferences';
import {
  BACKUP_SCHEMA_VERSION,
  CURRENT_APP_VERSION,
  CURRENT_CONTENT_VERSION,
  mergeTableRecordsByTimestamp,
  migrateLegacyMistakeRecords,
  migrateLegacyTheoryDrafts,
  normalizeAndMigrateBackupPayload,
  type BackupPayloadV2,
  type MigrationSummary,
} from '@/storage/migration';

export interface PreferenceRecord {
  key: string;
  value: unknown;
  updatedAt?: number;
}

export class DbStudioDatabase extends Dexie {
  preferences!: Table<PreferenceRecord, string>;
  theoryDrafts!: Table<QuestionDraft, string>;
  sqlDrafts!: Table<SqlDraft, string>;
  mistakeRecords!: Table<MistakeRecord, string>;
  mockExamSessions!: Table<MockExamSession, string>;
  finalMockExamSessions!: Table<FinalMockExamSession, string>;
  sqlMockExamSessions!: Table<SqlMockExamSession, string>;
  sqlExamSubmissions!: Table<ExamSubmission, string>;
  sqlExamGradingResults!: Table<ExamGradingResult, string>;
  lessonProgress!: Table<LessonProgressRecord, string>;
  personalDocuments!: Table<PersonalDocumentRecord, string>;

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
    this.version(3).stores({
      preferences: 'key',
      theoryDrafts: 'questionId, updatedAt, bookmarked',
      sqlDrafts: 'questionId, updatedAt',
      mistakeRecords: 'questionId, reviewStatus, lastWrongAt, questionType',
      mockExamSessions: 'sessionId, examId, status, startedAt',
      sqlMockExamSessions: 'sessionId, examSetId, status, startedAt',
      lessonProgress: 'articleId, markedReadAt',
    });
    this.version(4).stores({
      sqlExamSubmissions: 'submissionId, source, submittedAt',
      sqlExamGradingResults: 'submissionId',
    });
    this.version(5).stores({
      finalMockExamSessions: 'sessionId, presetId, status, startedAt',
    });
    this.version(6).stores({
      personalDocuments: 'docId, linkedMaterialId, sha256, fileName, importedAt',
    });
    this.version(7)
      .stores({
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
      })
      .upgrade(async (tx) => {
        const theoryTable = tx.table<QuestionDraft, string>('theoryDrafts');
        const mistakeTable = tx.table<MistakeRecord, string>('mistakeRecords');
        const prefTable = tx.table<PreferenceRecord, string>('preferences');

        const [rawDrafts, rawMistakes, activeFinalPref] = await Promise.all([
          theoryTable.toArray(),
          mistakeTable.toArray(),
          prefTable.get('activeFinalTheoryId'),
        ]);

        const draftResult = migrateLegacyTheoryDrafts(rawDrafts, {
          sourceSchemaVersion: 1,
          isLegacyV6Upgrade: true,
        });
        if (draftResult.deleteIds.length > 0) {
          await theoryTable.bulkDelete(draftResult.deleteIds);
        }
        if (draftResult.drafts.length > 0) {
          await theoryTable.bulkPut(draftResult.drafts);
        }

        const mistakeResult = migrateLegacyMistakeRecords(rawMistakes);
        if (mistakeResult.deleteIds.length > 0) {
          await mistakeTable.bulkDelete(mistakeResult.deleteIds);
        }
        if (mistakeResult.records.length > 0) {
          await mistakeTable.bulkPut(mistakeResult.records);
        }

        let activeFinalTheoryIdRedirected = false;
        if (activeFinalPref && typeof activeFinalPref.value === 'string') {
          const resolved = resolveLegacyFinalQuestionId(activeFinalPref.value);
          const nextValue = FINAL_THEORY_BY_ID[resolved] ? resolved : activeFinalPref.value;
          if (nextValue !== activeFinalPref.value) {
            activeFinalTheoryIdRedirected = true;
            await prefTable.put({ key: 'activeFinalTheoryId', value: nextValue });
          }
        }

        const summary: MigrationSummary = {
          contentVersion: CURRENT_CONTENT_VERSION,
          migratedAt: new Date().toISOString(),
          theoryDraftsMigrated: draftResult.migratedCount,
          theoryDraftsClearedStaleAnswer: draftResult.clearedAnswerCount,
          mistakeRecordsMigrated: mistakeResult.migratedCount,
          mistakeRecordsMerged: mistakeResult.mergedCount,
          activeFinalTheoryIdRedirected,
        };
        await prefTable.put({ key: 'lastContentMigration', value: summary });
      });
    this.version(8)
      .stores({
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
      })
      .upgrade(async (tx) => {
        const theoryTable = tx.table<QuestionDraft, string>('theoryDrafts');
        const prefTable = tx.table<PreferenceRecord, string>('preferences');
        const [rawDrafts, rawPrefs] = await Promise.all([
          theoryTable.toArray(),
          prefTable.toArray(),
        ]);

        const draftResult = migrateLegacyTheoryDrafts(rawDrafts, {
          sourceSchemaVersion: 2,
          sourceContentVersion: CURRENT_CONTENT_VERSION,
        });
        if (draftResult.deleteIds.length > 0) {
          await theoryTable.bulkDelete(draftResult.deleteIds);
        }
        if (draftResult.drafts.length > 0) {
          await theoryTable.bulkPut(draftResult.drafts);
        }

        const now = Date.now();
        const prefUpdates = rawPrefs
          .filter((p) => typeof p.updatedAt !== 'number')
          .map((p) => ({ ...p, updatedAt: now }));
        if (prefUpdates.length > 0) {
          await prefTable.bulkPut(prefUpdates);
        }
      });
  }
}

export const db = new DbStudioDatabase();

export const DEFAULT_EXAM_DATES: ExamDatesConfig = {
  gk2: EXAM_MILESTONES[0].defaultDate,
  lab: EXAM_MILESTONES[1].defaultDate,
  final: EXAM_MILESTONES[2].defaultDate,
};

const THEME_LS_KEY = 'dbstudio.theme';
const localDbMutationListeners = new Set<() => void>();

export function subscribeLocalDbMutations(listener: () => void): () => void {
  localDbMutationListeners.add(listener);
  return () => localDbMutationListeners.delete(listener);
}

export function notifyLocalDbMutation(): void {
  for (const listener of localDbMutationListeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function readInitialThemeSync(): ThemeMode {
  try {
    const stored = window.localStorage.getItem(THEME_LS_KEY);
    const normalized = normalizeThemeMode(stored);
    if (stored === 'obsidian') {
      window.localStorage.setItem(THEME_LS_KEY, normalized);
    }
    return normalized;
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return 'ivory';
}

export async function getPreference<T>(key: string, fallback: T): Promise<T> {
  try {
    const row = await db.preferences.get(key);
    return row ? (row.value as T) : fallback;
  } catch {
    return fallback;
  }
}

export async function setPreference<T>(key: string, value: T): Promise<void> {
  const nextValue = key === 'theme' ? (normalizeThemeMode(value) as T) : value;
  if (key === 'theme') {
    try {
      window.localStorage.setItem(THEME_LS_KEY, String(nextValue));
    } catch {
      // Ignore
    }
  }
  try {
    await db.preferences.put({ key, value: nextValue, updatedAt: Date.now() });
    notifyLocalDbMutation();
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
    notifyLocalDbMutation();
  } catch {
    // Ignore IndexedDB unavailable errors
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
    notifyLocalDbMutation();
  } catch {
    // Ignore IndexedDB unavailable errors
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
    notifyLocalDbMutation();
  } catch {
    // Ignore IndexedDB unavailable errors
  }
}

export function observeMistakeRecords(onChange: (records: Record<string, MistakeRecord>) => void) {
  const subscription = liveQuery(async () => {
    const rows = await db.mistakeRecords.toArray();
    return Object.fromEntries(rows.map((r) => [r.questionId, r]));
  }).subscribe({ next: onChange, error: () => {} });
  return () => subscription.unsubscribe();
}

export async function getAllMockExamSessions(): Promise<MockExamSession[]> {
  try {
    const rows = await db.mockExamSessions.orderBy('startedAt').reverse().toArray();
    return rows;
  } catch {
    return [];
  }
}

export async function saveMockExamSession(session: MockExamSession): Promise<void> {
  try {
    await db.mockExamSessions.put(session);
    notifyLocalDbMutation();
  } catch {
    // Ignore IndexedDB unavailable errors
  }
}

export async function getAllFinalMockExamSessions(): Promise<FinalMockExamSession[]> {
  try {
    return await db.finalMockExamSessions.orderBy('startedAt').reverse().toArray();
  } catch {
    return [];
  }
}

export function observeClosedFinalMockExamSessions(onChange: (sessions: FinalMockExamSession[]) => void) {
  const subscription = liveQuery(() => db.finalMockExamSessions.where('status').equals('submitted').toArray())
    .subscribe({ next: onChange, error: () => {} });
  return () => subscription.unsubscribe();
}

export class FinalMockExamConflictError extends Error {
  readonly storedSession: FinalMockExamSession | undefined;

  constructor(message: string, storedSession: FinalMockExamSession | undefined) {
    super(message);
    this.name = 'FinalMockExamConflictError';
    this.storedSession = storedSession;
  }
}

export async function saveFinalMockExamSessionAtomic(
  session: FinalMockExamSession,
  expectedRevision: number | null,
  questionsById: Record<string, FinalTheoryQuestion>,
): Promise<{ session: FinalMockExamSession; updatedMistakes: MistakeRecord[] }> {
  const result = await db.transaction('rw', db.finalMockExamSessions, db.mistakeRecords, async () => {
    const stored = await db.finalMockExamSessions.get(session.sessionId);
    const storedRevision = stored ? (stored.revision ?? 0) : null;
    if (
      (stored && stored.status === 'submitted') ||
      storedRevision !== expectedRevision ||
      (storedRevision !== null && (session.revision ?? 0) <= storedRevision)
    ) {
      throw new FinalMockExamConflictError(
        'Phiên thi thử đã thay đổi trong một cửa sổ khác hoặc đã nộp.',
        stored,
      );
    }

    const updatedMistakes: MistakeRecord[] = [];
    let sessionToSave = session;

    if (session.status === 'submitted' && session.snapshot && !session.mistakesSynced) {
      const wrongTimestamp = session.submittedAt ?? Date.now();
      for (const qid of session.orderedQuestionIds) {
        const pq = session.snapshot.perQuestion[qid];
        const q = questionsById[qid];
        if (!q || !pq || pq.status !== 'incorrect') continue;

        const existing = await db.mistakeRecords.get(q.id);
        const attemptKey = `final-mock:${session.sessionId}:${q.id}`;
        if (
          existing?.wrongHistory.some(
            (h) => h.attemptKey === attemptKey || h.sessionId === session.sessionId,
          )
        ) {
          continue;
        }

        const sourceParts = [q.source.exam, q.source.year, q.source.questionNumber].filter(Boolean);
        const nextRec: MistakeRecord = existing
          ? {
              ...existing,
              examTrack: existing.examTrack ?? 'final_theory',
              submittedAnswer: pq.answerInput,
              gradingFeedback: pq.feedback,
              wrongCount: existing.wrongCount + 1,
              lastWrongAt: wrongTimestamp,
              reviewStatus: existing.reviewStatus === 'reviewed' ? 'reviewing' : existing.reviewStatus,
              wrongHistory: [
                {
                  answer: pq.answerInput,
                  feedback: pq.feedback,
                  timestamp: wrongTimestamp,
                  context: 'mock_exam' as const,
                  sessionId: session.sessionId,
                  attemptKey,
                },
                ...existing.wrongHistory,
              ].slice(0, 30),
            }
          : {
              questionId: q.id,
              examTrack: 'final_theory',
              sourceLabel: sourceParts.length > 0 ? sourceParts.join(' · ') : 'Final Theory',
              topicIds: q.topicIds,
              questionType: q.type,
              difficulty: q.difficulty ?? 'exam',
              submittedAnswer: pq.answerInput,
              gradingFeedback: pq.feedback,
              wrongCount: 1,
              lastWrongAt: wrongTimestamp,
              wrongHistory: [
                {
                  answer: pq.answerInput,
                  feedback: pq.feedback,
                  timestamp: wrongTimestamp,
                  context: 'mock_exam' as const,
                  sessionId: session.sessionId,
                  attemptKey,
                },
              ],
              reviewStatus: 'unresolved',
              personalNote: '',
            };
        await db.mistakeRecords.put(nextRec);
        updatedMistakes.push(nextRec);
      }
      sessionToSave = { ...session, mistakesSynced: true };
    }

    await db.finalMockExamSessions.put(sessionToSave);
    return { session: sessionToSave, updatedMistakes };
  });
  notifyLocalDbMutation();
  return result;
}

export async function saveFinalMockExamSession(
  session: FinalMockExamSession,
  expectedRevision: number | null,
): Promise<void> {
  await saveFinalMockExamSessionAtomic(session, expectedRevision, {});
}

export async function getAllSqlMockExamSessions(): Promise<SqlMockExamSession[]> {
  try {
    return await db.sqlMockExamSessions.orderBy('startedAt').reverse().toArray();
  } catch {
    return [];
  }
}

export function observeClosedSqlMockExamSessions(onChange: (sessions: SqlMockExamSession[]) => void) {
  const subscription = liveQuery(() => db.sqlMockExamSessions.where('status').anyOf('submitted', 'expired').toArray())
    .subscribe({ next: onChange, error: () => {} });
  return () => subscription.unsubscribe();
}

export async function getAllSqlExamGradingResults(): Promise<ExamGradingResult[]> {
  try {
    return await db.sqlExamGradingResults.toArray();
  } catch {
    return [];
  }
}

export function observeSqlExamGradingResults(onChange: (results: ExamGradingResult[]) => void) {
  const subscription = liveQuery(() => db.sqlExamGradingResults.toArray())
    .subscribe({ next: onChange, error: () => {} });
  return () => subscription.unsubscribe();
}

export async function saveSqlMockExamSession(
  session: SqlMockExamSession,
  expectedRevision: number | null,
): Promise<void> {
  await db.transaction('rw', db.sqlMockExamSessions, async () => {
    const stored = await db.sqlMockExamSessions.get(session.sessionId);
    const revision = stored ? (stored.revision ?? 0) : null;
    if (
      revision !== expectedRevision ||
      (revision !== null && (session.revision ?? 0) <= revision) ||
      (stored && stored.status !== 'active' && stored.status !== session.status)
    ) {
      throw new Error('Phiên thi đã thay đổi trong một cửa sổ khác.');
    }
    await db.sqlMockExamSessions.put(session);
  });
  notifyLocalDbMutation();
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
    notifyLocalDbMutation();
  } catch {
    // Ignore IndexedDB unavailable errors
  }
}

export async function hasSubstantialLocalProgress(): Promise<boolean> {
  try {
    const counts = await Promise.all([
      db.theoryDrafts.count(),
      db.sqlDrafts.count(),
      db.mistakeRecords.count(),
      db.mockExamSessions.count(),
      db.finalMockExamSessions.count(),
      db.sqlMockExamSessions.count(),
      db.sqlExamSubmissions.count(),
      db.lessonProgress.count(),
      db.personalDocuments.count(),
    ]);
    return counts.some((count) => count > 0);
  } catch {
    return false;
  }
}

function toPersonalDocMeta(doc: PersonalDocumentRecord): PersonalDocumentMetadata {
  return {
    docId: doc.docId,
    fileName: doc.fileName,
    mimeType: doc.mimeType,
    sizeBytes: doc.sizeBytes,
    sha256: doc.sha256,
    linkedMaterialId: doc.linkedMaterialId,
    ...(doc.suggestedMaterialId !== undefined ? { suggestedMaterialId: doc.suggestedMaterialId } : {}),
    matchConfidence: doc.matchConfidence,
    importedAt: doc.importedAt,
    updatedAt: doc.updatedAt,
  };
}

export async function exportLocalBackupPayload(): Promise<BackupPayloadV2> {
  const [
    preferencesRaw,
    theoryDrafts,
    sqlDrafts,
    mistakeRecords,
    mockExamSessions,
    finalMockExamSessions,
    sqlMockExamSessions,
    sqlExamSubmissions,
    sqlExamGradingResults,
    lessonProgress,
    personalDocs,
  ] = await Promise.all([
    db.preferences.toArray(),
    db.theoryDrafts.toArray(),
    db.sqlDrafts.toArray(),
    db.mistakeRecords.toArray(),
    db.mockExamSessions.toArray(),
    db.finalMockExamSessions.toArray(),
    db.sqlMockExamSessions.toArray(),
    db.sqlExamSubmissions.toArray(),
    db.sqlExamGradingResults.toArray(),
    db.lessonProgress.toArray(),
    db.personalDocuments.toArray(),
  ]);

  const layoutSnapshot = exportLayoutPreferencesSnapshot();
  const preferences = [...preferencesRaw];
  if (Object.keys(layoutSnapshot).length > 0) {
    const existingIdx = preferences.findIndex((p) => p.key === 'layoutPrefs');
    const existingUpdatedAt = existingIdx >= 0 ? preferences[existingIdx].updatedAt ?? 0 : 0;
    const prefEntry: PreferenceRecord = {
      key: 'layoutPrefs',
      value: layoutSnapshot,
      updatedAt: Math.max(existingUpdatedAt, Date.now()),
    };
    if (existingIdx >= 0) preferences[existingIdx] = prefEntry;
    else preferences.push(prefEntry);
  }

  const tombstonePref = preferences.find((p) => p.key === 'personalDocTombstones');
  const tombstones = Array.isArray(tombstonePref?.value)
    ? (tombstonePref.value as PersonalDocTombstone[])
    : [];
  const tombstoneById = new Map<string, PersonalDocTombstone>();
  for (const t of tombstones) {
    if (t?.docId) tombstoneById.set(t.docId, t);
  }

  const personalDocumentsMeta: PersonalDocumentMetadata[] = personalDocs.map(toPersonalDocMeta);
  for (const tomb of tombstoneById.values()) {
    if (!personalDocumentsMeta.some((m) => m.docId === tomb.docId)) {
      personalDocumentsMeta.push({
        docId: tomb.docId,
        fileName: '',
        mimeType: 'application/octet-stream',
        sizeBytes: 0,
        sha256: tomb.sha256,
        linkedMaterialId: null,
        matchConfidence: 'unlinked',
        importedAt: tomb.deletedAt,
        updatedAt: tomb.deletedAt,
        deletedAt: tomb.deletedAt,
      });
    }
  }

  const exportedFromOrigin =
    typeof window !== 'undefined' && window.location?.origin ? window.location.origin : undefined;

  return {
    app: 'db-studio',
    schemaVersion: BACKUP_SCHEMA_VERSION,
    appVersion: CURRENT_APP_VERSION,
    contentVersion: CURRENT_CONTENT_VERSION,
    exportedAt: new Date().toISOString(),
    ...(exportedFromOrigin ? { exportedFromOrigin } : {}),
    tables: {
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
      ...(personalDocumentsMeta.length > 0 ? { personalDocumentsMeta } : {}),
    },
  };
}

export async function exportLocalBackup(): Promise<string> {
  const payload = await exportLocalBackupPayload();
  return JSON.stringify(payload, null, 2);
}

export interface ImportBackupOptions {
  mode?: 'replace' | 'merge';
  silentMutation?: boolean;
}

export async function importLocalBackup(
  rawJson: string,
  options: ImportBackupOptions = {},
): Promise<{
  tablesImported: number;
  recordsImported: number;
  migrationSummary: MigrationSummary;
  personalDocumentsMeta: PersonalDocumentMetadata[];
}> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('Tệp sao lưu không phải JSON hợp lệ.');
  }

  const mode = options.mode ?? 'replace';
  const { normalizedPayload, summary } = normalizeAndMigrateBackupPayload(parsed);
  const tables = normalizedPayload.tables as Record<string, unknown>;

  const tableMap = [
    ['preferences', db.preferences],
    ['theoryDrafts', db.theoryDrafts],
    ['sqlDrafts', db.sqlDrafts],
    ['mistakeRecords', db.mistakeRecords],
    ['mockExamSessions', db.mockExamSessions],
    ['finalMockExamSessions', db.finalMockExamSessions],
    ['sqlMockExamSessions', db.sqlMockExamSessions],
    ['sqlExamSubmissions', db.sqlExamSubmissions],
    ['sqlExamGradingResults', db.sqlExamGradingResults],
    ['lessonProgress', db.lessonProgress],
  ] as const;

  let tablesImported = 0;
  let recordsImported = 0;
  let resolvedPersonalDocsMeta: PersonalDocumentMetadata[] = [];

  await db.transaction(
    'rw',
    [
      db.preferences,
      db.theoryDrafts,
      db.sqlDrafts,
      db.mistakeRecords,
      db.mockExamSessions,
      db.finalMockExamSessions,
      db.sqlMockExamSessions,
      db.sqlExamSubmissions,
      db.sqlExamGradingResults,
      db.lessonProgress,
      db.personalDocuments,
    ],
    async () => {
      for (const [name, table] of tableMap) {
        const rows = tables[name];
        if (!Array.isArray(rows)) continue;

        if (mode === 'merge') {
          const existingRows = await (table as { toArray: () => Promise<unknown[]> }).toArray();
          const mergedRows = mergeTableRecordsByTimestamp(name, existingRows, rows);
          await table.clear();
          if (mergedRows.length > 0) {
            await (table as { bulkPut: (items: unknown[]) => Promise<unknown> }).bulkPut(mergedRows);
          }
        } else {
          await table.clear();
          if (rows.length > 0) {
            await (table as { bulkPut: (items: unknown[]) => Promise<unknown> }).bulkPut(rows);
          }
        }

        tablesImported += 1;
        recordsImported += rows.length;
      }

      const incomingMeta = Array.isArray(tables.personalDocumentsMeta)
        ? (tables.personalDocumentsMeta as PersonalDocumentMetadata[])
        : [];
      const existingDocs = await db.personalDocuments.toArray();
      const existingMeta = existingDocs.map(toPersonalDocMeta);
      const tombstoneRow = await db.preferences.get('personalDocTombstones');
      const tombstones = Array.isArray(tombstoneRow?.value)
        ? (tombstoneRow.value as PersonalDocTombstone[])
        : [];
      const tombstoneById = new Map<string, number>();
      for (const t of tombstones) {
        if (t?.docId) {
          tombstoneById.set(t.docId, Math.max(tombstoneById.get(t.docId) ?? 0, t.deletedAt ?? 0));
        }
      }

      const mergedMeta =
        mode === 'merge'
          ? (mergeTableRecordsByTimestamp(
              'personalDocumentsMeta',
              existingMeta,
              incomingMeta,
            ) as PersonalDocumentMetadata[])
          : incomingMeta;

      for (const meta of mergedMeta) {
        if (typeof meta.deletedAt === 'number') {
          tombstoneById.set(meta.docId, Math.max(tombstoneById.get(meta.docId) ?? 0, meta.deletedAt));
        }
      }

      resolvedPersonalDocsMeta = mergedMeta.map((meta) => {
        const tombTs = tombstoneById.get(meta.docId);
        if (tombTs !== undefined && tombTs >= (meta.updatedAt ?? 0)) {
          return { ...meta, deletedAt: tombTs };
        }
        return meta;
      });

      // Apply metadata updates or tombstone deletions to existing IndexedDB personalDocuments
      for (const existingDoc of existingDocs) {
        const matched = resolvedPersonalDocsMeta.find((m) => m.docId === existingDoc.docId);
        const tombTs = tombstoneById.get(existingDoc.docId);
        if (
          (tombTs !== undefined && tombTs >= existingDoc.updatedAt) ||
          (matched?.deletedAt !== undefined && matched.deletedAt >= existingDoc.updatedAt)
        ) {
          await db.personalDocuments.delete(existingDoc.docId);
        } else if (matched && matched.updatedAt > existingDoc.updatedAt && !matched.deletedAt) {
          await db.personalDocuments.put({
            ...existingDoc,
            linkedMaterialId: matched.linkedMaterialId,
            suggestedMaterialId: matched.suggestedMaterialId ?? null,
            matchConfidence: matched.matchConfidence,
            updatedAt: matched.updatedAt,
          });
        }
      }

      await db.preferences.put({ key: 'lastContentMigration', value: summary, updatedAt: Date.now() });
    },
  );

  const importedTheme = await getPreference<string | null>('theme', null);
  if (importedTheme) {
    try {
      window.localStorage.setItem(THEME_LS_KEY, String(normalizeThemeMode(importedTheme)));
    } catch {
      // Ignore storage errors outside browser context
    }
  }
  const importedLayoutPrefs = await getPreference<Record<string, unknown> | null>('layoutPrefs', null);
  if (importedLayoutPrefs) {
    hydrateLayoutPreferencesSnapshot(importedLayoutPrefs);
  }

  if (!options.silentMutation) {
    notifyLocalDbMutation();
  }
  return {
    tablesImported,
    recordsImported,
    migrationSummary: summary,
    personalDocumentsMeta: resolvedPersonalDocsMeta.filter((m) => typeof m.deletedAt !== 'number'),
  };
}

export async function resetAllLocalData(): Promise<void> {
  try {
    await Promise.all([
      db.preferences.clear(),
      db.theoryDrafts.clear(),
      db.sqlDrafts.clear(),
      db.mistakeRecords.clear(),
      db.mockExamSessions.clear(),
      db.finalMockExamSessions.clear(),
      db.sqlMockExamSessions.clear(),
      db.lessonProgress.clear(),
      db.personalDocuments.clear(),
      db.transaction('rw', db.sqlExamSubmissions, db.sqlExamGradingResults, async () => {
        await db.sqlExamSubmissions.clear();
        await db.sqlExamGradingResults.clear();
      }),
    ]);
    window.localStorage.removeItem(THEME_LS_KEY);
  } catch {
    // Ignore
  }
}
