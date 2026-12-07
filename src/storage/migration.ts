import {
  ALL_FINAL_THEORY_INCLUDING_ARCHIVE_BY_ID,
  FINAL_THEORY_BY_ID,
} from '@/data/finalTheoryBank';
import {
  LEGACY_FINAL_MAPPINGS_BY_ID,
  resolveLegacyFinalQuestionId,
  type LegacyFinalQuestionMapping,
} from '@/data/legacyFinalMappings';
import type { ExamGradingResult, ExamSubmission } from '@/features/sql-mock-exam/examGrading';
import type { SqlMockExamSession } from '@/features/sql-mock-exam/sqlMockExam';
import type {
  FinalMockExamSession,
  FinalTheoryQuestion,
  LessonProgressRecord,
  LegacyArchivedDraftAnswer,
  MistakeHistoryEntry,
  MistakeRecord,
  MockExamSession,
  PersonalDocTombstone,
  PersonalDocumentMetadata,
  QuestionDraft,
  SqlDraft,
} from '@/types/spec';

export const BACKUP_SCHEMA_VERSION = 2;
export const CURRENT_APP_VERSION = '1.0.0';
export const CURRENT_CONTENT_VERSION = 'real-exam-mastery-278';
export const KNOWN_MCQ_V2_CONTENT_VERSIONS = new Set<string>([
  'real-exam-mastery-273',
  CURRENT_CONTENT_VERSION,
]);

export class IncompatibleBackupSchemaError extends Error {
  readonly code = 'ERR_INCOMPATIBLE_SCHEMA';

  constructor(message: string) {
    super(message);
    this.name = 'IncompatibleBackupSchemaError';
  }
}

export interface MigrationContext {
  sourceSchemaVersion?: number | null;
  sourceContentVersion?: string | null;
  isLegacyV6Upgrade?: boolean;
}

export interface MigrationSummary {
  contentVersion: string;
  migratedAt: string;
  theoryDraftsMigrated: number;
  theoryDraftsClearedStaleAnswer: number;
  mistakeRecordsMigrated: number;
  mistakeRecordsMerged: number;
  activeFinalTheoryIdRedirected: boolean;
}

export interface BackupPreferenceRow {
  key: string;
  value: unknown;
  updatedAt?: number;
}

export interface BackupTablesPayload {
  preferences?: BackupPreferenceRow[];
  theoryDrafts?: QuestionDraft[];
  sqlDrafts?: SqlDraft[];
  mistakeRecords?: MistakeRecord[];
  mockExamSessions?: MockExamSession[];
  finalMockExamSessions?: FinalMockExamSession[];
  sqlMockExamSessions?: SqlMockExamSession[];
  sqlExamSubmissions?: ExamSubmission[];
  sqlExamGradingResults?: ExamGradingResult[];
  lessonProgress?: LessonProgressRecord[];
  personalDocumentsMeta?: PersonalDocumentMetadata[];
  [key: string]: unknown;
}

export interface BackupPayloadV2 {
  app: 'db-studio';
  schemaVersion: 2;
  appVersion: string;
  contentVersion: string;
  exportedAt: string;
  exportedFromOrigin?: string;
  tables: BackupTablesPayload;
}

export interface DraftMigrationResult {
  drafts: QuestionDraft[];
  deleteIds: string[];
  migratedCount: number;
  clearedAnswerCount: number;
}

export interface MistakeMigrationResult {
  records: MistakeRecord[];
  deleteIds: string[];
  migratedCount: number;
  mergedCount: number;
}

function combineDistinctText(primary: string | undefined, secondary: string | undefined, separator = '\n\n'): string {
  const p = (primary ?? '').trim();
  const s = (secondary ?? '').trim();
  if (!p) return s;
  if (!s) return p;
  if (p === s || p.includes(s)) return p;
  if (s.includes(p)) return s;
  return `${p}${separator}${s}`;
}

function deduplicateArchivedAnswers(
  entriesA: LegacyArchivedDraftAnswer[] | undefined,
  entriesB: LegacyArchivedDraftAnswer[] | undefined,
): LegacyArchivedDraftAnswer[] | undefined {
  const merged = [...(entriesA ?? []), ...(entriesB ?? [])].filter(Boolean);
  if (merged.length === 0) return undefined;
  const seen = new Map<string, LegacyArchivedDraftAnswer>();
  for (const item of merged) {
    const key = `${item.legacyQuestionId}|${item.targetQuestionId}|${item.fromAnswerContractVersion}|${item.answerInput}|${item.lastCheckStatus ?? ''}`;
    if (!seen.has(key)) {
      seen.set(key, item);
    }
  }
  return Array.from(seen.values());
}

function isValidPostUpgradeMcqAnswer(question: FinalTheoryQuestion | undefined, answerInput: string): boolean {
  if (!question) return false;
  if (question.type !== 'single_choice' && question.type !== 'multiple_choice') {
    return false;
  }
  const trimmed = answerInput.trim();
  if (!trimmed) return true;
  const validIds = new Set(question.options.map((opt) => opt.id));
  if (question.type === 'single_choice') {
    return validIds.has(trimmed);
  }
  const selected = trimmed
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  return selected.length > 0 && selected.every((id) => validIds.has(id));
}

function shouldArchiveLegacyDraftAnswer(
  draft: QuestionDraft,
  mapping: LegacyFinalQuestionMapping,
  context: MigrationContext = {},
): boolean {
  const targetContract = mapping.answerContractVersion ?? 1;

  // Already stamped at or above target contract version -> NEVER re-archive!
  if (typeof draft.answerContractVersion === 'number' && draft.answerContractVersion >= targetContract) {
    return false;
  }

  const hasAnswer = Boolean(draft.answerInput && draft.answerInput.trim().length > 0);
  const hasCheckState = Boolean(draft.lastCheckStatus || draft.lastCheckMessage || draft.previousCheck);
  if (!hasAnswer && !hasCheckState) {
    return false;
  }

  // Upgrade compatibility for backups exported from v1.0.0 baseline (7819d82) where
  // post-upgrade MCQ drafts were saved without draft.answerContractVersion metadata.
  if (
    mapping.targetQuestionId === draft.questionId &&
    !context.isLegacyV6Upgrade &&
    (context.sourceSchemaVersion ?? 1) >= 2 &&
    context.sourceContentVersion &&
    KNOWN_MCQ_V2_CONTENT_VERSIONS.has(context.sourceContentVersion)
  ) {
    const currentQ = FINAL_THEORY_BY_ID[mapping.targetQuestionId] ??
      ALL_FINAL_THEORY_INCLUDING_ARCHIVE_BY_ID[mapping.targetQuestionId];
    if (isValidPostUpgradeMcqAnswer(currentQ, draft.answerInput ?? '')) {
      return false;
    }
  }

  const nonMcqLegacy =
    mapping.previousType !== 'single_choice' &&
    mapping.previousType !== 'multiple_choice';

  return (
    nonMcqLegacy ||
    mapping.action === 'converted_to_mcq' ||
    mapping.action === 'merged_to_real' ||
    mapping.action === 'archived_superseded' ||
    targetContract >= 2
  );
}

export function mergeTheoryDraftPair(a: QuestionDraft, b: QuestionDraft): QuestionDraft {
  const primary = (b.updatedAt ?? 0) >= (a.updatedAt ?? 0) ? b : a;
  const secondary = primary === b ? a : b;

  const aBmTs = a.bookmarkedUpdatedAt ?? a.updatedAt ?? 0;
  const bBmTs = b.bookmarkedUpdatedAt ?? b.updatedAt ?? 0;
  const bmWinner =
    bBmTs > aBmTs
      ? b
      : aBmTs > bBmTs
        ? a
        : b.bookmarked
          ? b
          : a;

  const contractVersion = Math.max(a.answerContractVersion ?? 1, b.answerContractVersion ?? 1);
  const contentRevision = Math.max(a.contentRevision ?? 1, b.contentRevision ?? 1);
  const legacyHistoricalAnswers = deduplicateArchivedAnswers(
    a.legacyHistoricalAnswers,
    b.legacyHistoricalAnswers,
  );

  const merged: QuestionDraft = {
    ...primary,
    bookmarked: Boolean(bmWinner.bookmarked),
    ...(typeof bmWinner.bookmarkedUpdatedAt === 'number' || aBmTs > 0 || bBmTs > 0
      ? { bookmarkedUpdatedAt: Math.max(aBmTs, bBmTs) }
      : {}),
    ...(a.answerContractVersion !== undefined || b.answerContractVersion !== undefined
      ? { answerContractVersion: contractVersion }
      : {}),
    ...(a.contentRevision !== undefined || b.contentRevision !== undefined
      ? { contentRevision }
      : {}),
    ...(legacyHistoricalAnswers ? { legacyHistoricalAnswers } : {}),
    scratchpad: combineDistinctText(primary.scratchpad, secondary.scratchpad, '\n\n'),
    revealedHintLevel: Math.max(a.revealedHintLevel ?? 0, b.revealedHintLevel ?? 0) as 0 | 1 | 2 | 3,
    collapsedHints: {
      1: Boolean(primary.collapsedHints?.[1] ?? true),
      2: Boolean(primary.collapsedHints?.[2] ?? true),
      3: Boolean(primary.collapsedHints?.[3] ?? true),
    },
    updatedAt: Math.max(a.updatedAt ?? 0, b.updatedAt ?? 0),
  };

  if (
    !merged.answerInput &&
    secondary.answerInput &&
    (secondary.answerContractVersion ?? 1) >= (primary.answerContractVersion ?? 1)
  ) {
    merged.answerInput = secondary.answerInput;
  }
  return merged;
}

export function migrateLegacyTheoryDrafts(
  rows: QuestionDraft[],
  context: MigrationContext = {},
): DraftMigrationResult {
  const deleteIds = new Set<string>();
  const byId = new Map<string, QuestionDraft>();
  let migratedCount = 0;
  let clearedAnswerCount = 0;
  const nowIso = new Date().toISOString();

  for (const row of rows) {
    if (!row || typeof row.questionId !== 'string') continue;
    const mapping = LEGACY_FINAL_MAPPINGS_BY_ID[row.questionId];
    const targetId = mapping?.targetQuestionId ?? row.questionId;
    const remappedId = targetId !== row.questionId;
    const targetQuestion =
      FINAL_THEORY_BY_ID[targetId] ?? ALL_FINAL_THEORY_INCLUDING_ARCHIVE_BY_ID[targetId];
    const targetContract = mapping?.answerContractVersion ?? targetQuestion?.answerContractVersion ?? 1;
    const targetRevision = mapping?.contentRevision ?? targetQuestion?.contentRevision ?? 1;

    let next: QuestionDraft = { ...row, questionId: targetId };
    let changed = remappedId;

    if (remappedId) {
      deleteIds.add(row.questionId);
    }

    if (mapping && shouldArchiveLegacyDraftAnswer(row, mapping, context)) {
      const trimmedAnswer = row.answerInput?.trim() ?? '';
      if (trimmedAnswer) {
        const prefix = remappedId
          ? `[Bài làm câu cũ ${row.questionId} -> ${targetId}]`
          : `[Bài làm trước nâng cấp (${row.questionId})]`;
        const archiveEntry = `${prefix}: ${trimmedAnswer}`;
        next.scratchpad = combineDistinctText(next.scratchpad, archiveEntry, '\n\n');
        const structuredEntry: LegacyArchivedDraftAnswer = {
          legacyQuestionId: row.questionId,
          targetQuestionId: targetId,
          previousType: mapping.previousType,
          migrationAction: mapping.action,
          fromAnswerContractVersion: row.answerContractVersion ?? 1,
          toAnswerContractVersion: targetContract,
          answerInput: trimmedAnswer,
          ...(row.lastCheckStatus ? { lastCheckStatus: row.lastCheckStatus } : {}),
          ...(row.lastCheckMessage ? { lastCheckMessage: row.lastCheckMessage } : {}),
          archivedAt: nowIso,
        };
        next.legacyHistoricalAnswers = deduplicateArchivedAnswers(next.legacyHistoricalAnswers, [
          structuredEntry,
        ]);
        next.answerInput = '';
        clearedAnswerCount += 1;
        changed = true;
      }
      if (next.lastCheckStatus || next.lastCheckMessage || next.previousCheck) {
        delete next.lastCheckStatus;
        delete next.lastCheckMessage;
        delete next.previousCheck;
        changed = true;
      }
    }

    // Stamp contract & revision metadata on all Final Theory / mapped drafts so repeated passes stay idempotent
    if (mapping || targetQuestion) {
      const hadContractStamp = typeof row.answerContractVersion === 'number' && row.answerContractVersion >= targetContract;
      next.answerContractVersion = Math.max(row.answerContractVersion ?? 0, targetContract);
      next.contentRevision = Math.max(row.contentRevision ?? 0, targetRevision);
      if (context.sourceContentVersion && !next.migratedFromContentVersion && !hadContractStamp) {
        next.migratedFromContentVersion = context.sourceContentVersion;
      }
    }

    if (changed) {
      migratedCount += 1;
    }

    const existing = byId.get(targetId);
    if (existing) {
      next = mergeTheoryDraftPair(existing, next);
    }
    byId.set(targetId, next);
  }

  for (const targetId of byId.keys()) {
    deleteIds.delete(targetId);
  }

  return {
    drafts: Array.from(byId.values()),
    deleteIds: Array.from(deleteIds),
    migratedCount,
    clearedAnswerCount,
  };
}

function mistakeLatestTimestamp(record: MistakeRecord): number {
  return Math.max(
    record.lastWrongAt ?? 0,
    record.lastPracticedCorrectAt ?? 0,
    record.lastReattemptedAt ?? 0,
    record.selfMarkedReviewedAt ?? 0,
  );
}

function deduplicateMistakeHistory(
  entriesA: MistakeHistoryEntry[] | undefined,
  entriesB: MistakeHistoryEntry[] | undefined,
): MistakeHistoryEntry[] {
  const seen = new Map<string, MistakeHistoryEntry>();
  for (const entry of [...(entriesA ?? []), ...(entriesB ?? [])]) {
    if (!entry) continue;
    const key = entry.attemptKey
      ? `k:${entry.attemptKey}`
      : `${entry.timestamp}|${entry.context}|${entry.answer}`;
    if (!seen.has(key)) {
      seen.set(key, entry);
    }
  }
  return Array.from(seen.values()).sort((a, b) => a.timestamp - b.timestamp);
}

export function mergeMistakeRecordPair(
  a: MistakeRecord,
  b: MistakeRecord,
  options: { isDistinctSourceIds?: boolean } = {},
): MistakeRecord {
  const aLatest = mistakeLatestTimestamp(a);
  const bLatest = mistakeLatestTimestamp(b);
  const primary = bLatest >= aLatest ? b : a;
  const secondary = primary === b ? a : b;

  const wrongHistory = deduplicateMistakeHistory(a.wrongHistory, b.wrongHistory);
  const baseMax = Math.max(a.wrongCount ?? 0, b.wrongCount ?? 0, wrongHistory.length);
  const extraMissingHistory =
    options.isDistinctSourceIds &&
    ((a.wrongHistory?.length ?? 0) === 0 || (b.wrongHistory?.length ?? 0) === 0)
      ? Math.min(a.wrongCount ?? 0, b.wrongCount ?? 0)
      : 0;
  const wrongCount = Math.max(baseMax, wrongHistory.length + extraMissingHistory);

  const lastWrongAt = Math.max(a.lastWrongAt ?? 0, b.lastWrongAt ?? 0);
  const practiced = [a.lastPracticedCorrectAt, b.lastPracticedCorrectAt].filter(
    (v): v is number => typeof v === 'number',
  );
  const reattempted = [a.lastReattemptedAt, b.lastReattemptedAt].filter(
    (v): v is number => typeof v === 'number',
  );
  const selfReviewed = [a.selfMarkedReviewedAt, b.selfMarkedReviewedAt].filter(
    (v): v is number => typeof v === 'number',
  );

  return {
    ...primary,
    questionId: primary.questionId,
    examTrack: primary.examTrack ?? secondary.examTrack,
    sqlErrorCategory: primary.sqlErrorCategory ?? secondary.sqlErrorCategory,
    topicIds: primary.topicIds?.length ? primary.topicIds : secondary.topicIds,
    personalNote: combineDistinctText(primary.personalNote, secondary.personalNote, '\n---\n'),
    wrongCount,
    lastWrongAt,
    wrongHistory,
    ...(practiced.length > 0 ? { lastPracticedCorrectAt: Math.max(...practiced) } : {}),
    ...(reattempted.length > 0 ? { lastReattemptedAt: Math.max(...reattempted) } : {}),
    ...(selfReviewed.length > 0 ? { selfMarkedReviewedAt: Math.max(...selfReviewed) } : {}),
  };
}

export function migrateLegacyMistakeRecords(rows: MistakeRecord[]): MistakeMigrationResult {
  const deleteIds = new Set<string>();
  const byId = new Map<string, { record: MistakeRecord; sourceIds: Set<string> }>();
  let migratedCount = 0;
  let mergedCount = 0;

  for (const row of rows) {
    if (!row || typeof row.questionId !== 'string') continue;
    const mapping = LEGACY_FINAL_MAPPINGS_BY_ID[row.questionId];
    const targetId = resolveLegacyFinalQuestionId(row.questionId);
    const remappedId = targetId !== row.questionId;
    const targetQuestion = ALL_FINAL_THEORY_INCLUDING_ARCHIVE_BY_ID[targetId];

    const next: MistakeRecord = { ...row, questionId: targetId };
    let changed = remappedId;

    if (remappedId) {
      deleteIds.add(row.questionId);
    }

    if (targetQuestion && (mapping || row.examTrack === 'final_theory')) {
      if (next.questionType !== targetQuestion.type) {
        next.questionType = targetQuestion.type;
        changed = true;
      }
      if (remappedId) {
        next.topicIds = targetQuestion.topicIds;
        if (targetQuestion.difficulty) {
          next.difficulty = targetQuestion.difficulty;
        }
      }
      if (!next.examTrack) {
        next.examTrack = 'final_theory';
        changed = true;
      }
    }

    if (changed) {
      migratedCount += 1;
    }

    const existing = byId.get(targetId);
    if (existing) {
      const isDistinctSourceIds = !existing.sourceIds.has(row.questionId);
      existing.sourceIds.add(row.questionId);
      existing.record = mergeMistakeRecordPair(existing.record, next, { isDistinctSourceIds });
      mergedCount += 1;
    } else {
      byId.set(targetId, {
        record: next,
        sourceIds: new Set([row.questionId]),
      });
    }
  }

  for (const targetId of byId.keys()) {
    deleteIds.delete(targetId);
  }

  return {
    records: Array.from(byId.values(), (entry) => entry.record),
    deleteIds: Array.from(deleteIds),
    migratedCount,
    mergedCount,
  };
}

function sanitizePersonalDocsMeta(raw: unknown): PersonalDocumentMetadata[] {
  if (!Array.isArray(raw)) return [];
  const out: PersonalDocumentMetadata[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.docId !== 'string' || typeof rec.sha256 !== 'string' || typeof rec.fileName !== 'string') {
      continue;
    }
    out.push({
      docId: rec.docId,
      fileName: rec.fileName,
      mimeType: typeof rec.mimeType === 'string' ? rec.mimeType : 'application/octet-stream',
      sizeBytes: typeof rec.sizeBytes === 'number' ? rec.sizeBytes : 0,
      sha256: rec.sha256,
      linkedMaterialId: typeof rec.linkedMaterialId === 'string' ? rec.linkedMaterialId : null,
      ...(typeof rec.suggestedMaterialId === 'string' || rec.suggestedMaterialId === null
        ? { suggestedMaterialId: rec.suggestedMaterialId }
        : {}),
      matchConfidence:
        rec.matchConfidence === 'exact_hash' ||
        rec.matchConfidence === 'manual' ||
        rec.matchConfidence === 'hash_mismatch_pending'
          ? rec.matchConfidence
          : 'unlinked',
      importedAt: typeof rec.importedAt === 'number' ? rec.importedAt : Date.now(),
      updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : Date.now(),
      ...(typeof rec.deletedAt === 'number' ? { deletedAt: rec.deletedAt } : {}),
      ...(typeof rec.diskStored === 'boolean' ? { diskStored: rec.diskStored } : {}),
    });
  }
  return out;
}

export function normalizeAndMigrateBackupPayload(rawPayload: unknown): {
  normalizedPayload: BackupPayloadV2;
  summary: MigrationSummary;
} {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    throw new Error('Cấu trúc tệp sao lưu không hợp lệ.');
  }
  const obj = rawPayload as Record<string, unknown>;
  if (obj.app !== 'db-studio') {
    throw new Error('Tệp sao lưu không đúng định dạng DB Studio (schemaVersion 1 hoặc 2).');
  }
  if (typeof obj.schemaVersion === 'number' && obj.schemaVersion > BACKUP_SCHEMA_VERSION) {
    throw new IncompatibleBackupSchemaError(
      `Tệp sao lưu dùng schema v${obj.schemaVersion}, mới hơn phiên bản DB Studio hiện tại (chỉ hỗ trợ <= v${BACKUP_SCHEMA_VERSION}). Hãy cập nhật DB Studio thay vì hạ cấp dữ liệu.`,
    );
  }
  if (
    (obj.schemaVersion !== 1 && obj.schemaVersion !== 2) ||
    !obj.tables ||
    typeof obj.tables !== 'object' ||
    Array.isArray(obj.tables)
  ) {
    throw new Error('Tệp sao lưu không đúng định dạng DB Studio (schemaVersion 1 hoặc 2).');
  }

  const rawTables = obj.tables as BackupTablesPayload;
  const rawDrafts = Array.isArray(rawTables.theoryDrafts) ? rawTables.theoryDrafts : [];
  const rawMistakes = Array.isArray(rawTables.mistakeRecords) ? rawTables.mistakeRecords : [];
  const rawPreferences = Array.isArray(rawTables.preferences) ? rawTables.preferences : [];

  const sourceContentVersion = typeof obj.contentVersion === 'string' ? obj.contentVersion : null;
  const draftResult = migrateLegacyTheoryDrafts(rawDrafts, {
    sourceSchemaVersion: obj.schemaVersion,
    sourceContentVersion,
  });
  const mistakeResult = migrateLegacyMistakeRecords(rawMistakes);

  let activeFinalTheoryIdRedirected = false;
  const migratedPreferences = rawPreferences.map((pref) => {
    if (pref?.key === 'activeFinalTheoryId' && typeof pref.value === 'string') {
      const resolved = resolveLegacyFinalQuestionId(pref.value);
      const nextValue = FINAL_THEORY_BY_ID[resolved] ? resolved : pref.value;
      if (nextValue !== pref.value) {
        activeFinalTheoryIdRedirected = true;
        return { ...pref, value: nextValue };
      }
    }
    return pref;
  });

  const sanitizedMeta = Array.isArray(rawTables.personalDocumentsMeta)
    ? sanitizePersonalDocsMeta(rawTables.personalDocumentsMeta)
    : undefined;

  const normalizedTables: BackupTablesPayload = {
    ...rawTables,
    ...(Array.isArray(rawTables.preferences) ? { preferences: migratedPreferences } : {}),
    ...(Array.isArray(rawTables.theoryDrafts) ? { theoryDrafts: draftResult.drafts } : {}),
    ...(Array.isArray(rawTables.mistakeRecords) ? { mistakeRecords: mistakeResult.records } : {}),
    ...(sanitizedMeta ? { personalDocumentsMeta: sanitizedMeta } : {}),
  };

  // Never serialize raw binary personalDocuments blobs inside JSON payload
  delete normalizedTables.personalDocuments;

  const migratedAt = new Date().toISOString();
  const normalizedPayload: BackupPayloadV2 = {
    app: 'db-studio',
    schemaVersion: BACKUP_SCHEMA_VERSION,
    appVersion: typeof obj.appVersion === 'string' && obj.appVersion ? obj.appVersion : CURRENT_APP_VERSION,
    contentVersion: CURRENT_CONTENT_VERSION,
    exportedAt: typeof obj.exportedAt === 'string' && obj.exportedAt ? obj.exportedAt : migratedAt,
    ...(typeof obj.exportedFromOrigin === 'string' ? { exportedFromOrigin: obj.exportedFromOrigin } : {}),
    tables: normalizedTables,
  };

  return {
    normalizedPayload,
    summary: {
      contentVersion: CURRENT_CONTENT_VERSION,
      migratedAt,
      theoryDraftsMigrated: draftResult.migratedCount,
      theoryDraftsClearedStaleAnswer: draftResult.clearedAnswerCount,
      mistakeRecordsMigrated: mistakeResult.migratedCount,
      mistakeRecordsMerged: mistakeResult.mergedCount,
      activeFinalTheoryIdRedirected,
    },
  };
}

function sessionActivityScore(session: {
  status?: string;
  revision?: number;
  submittedAt?: number | null;
  expiredAt?: number | null;
  startedAt?: number;
}): number {
  const closedBonus = session.status === 'submitted' || session.status === 'expired' ? 1_000_000_000_000 : 0;
  const rev = (session.revision ?? 0) * 100_000;
  const ts = session.submittedAt ?? session.expiredAt ?? session.startedAt ?? 0;
  return closedBonus + rev + ts;
}

function mergePreferencePair(existing: BackupPreferenceRow, incoming: BackupPreferenceRow): BackupPreferenceRow {
  if (existing.key === 'personalDocTombstones') {
    const map = new Map<string, PersonalDocTombstone>();
    const lists = [existing.value, incoming.value];
    for (const lst of lists) {
      if (!Array.isArray(lst)) continue;
      for (const item of lst as PersonalDocTombstone[]) {
        if (!item?.docId) continue;
        const prev = map.get(item.docId);
        if (!prev || (item.deletedAt ?? 0) > (prev.deletedAt ?? 0)) {
          map.set(item.docId, item);
        }
      }
    }
    return {
      key: 'personalDocTombstones',
      value: Array.from(map.values()),
      updatedAt: Math.max(existing.updatedAt ?? 0, incoming.updatedAt ?? 0),
    };
  }

  if (existing.key === 'layoutPrefs') {
    const exObj =
      existing.value && typeof existing.value === 'object' && !Array.isArray(existing.value)
        ? (existing.value as Record<string, unknown>)
        : {};
    const inObj =
      incoming.value && typeof incoming.value === 'object' && !Array.isArray(incoming.value)
        ? (incoming.value as Record<string, unknown>)
        : {};
    const exTs = existing.updatedAt ?? 0;
    const inTs = incoming.updatedAt ?? 0;
    const mergedValue = inTs > exTs ? { ...exObj, ...inObj } : { ...inObj, ...exObj };
    return {
      key: 'layoutPrefs',
      value: mergedValue,
      updatedAt: Math.max(exTs, inTs),
    };
  }

  const exTs = existing.updatedAt ?? 0;
  const inTs = incoming.updatedAt ?? 0;
  if (inTs > exTs) return incoming;
  if (exTs > inTs) return existing;
  // Equal timestamps (both 0 for legacy un-timestamped preferences): keep existing user preference
  return existing;
}

export function mergeTableRecordsByTimestamp(
  tableName: string,
  existingRows: unknown[],
  incomingRows: unknown[],
): unknown[] {
  switch (tableName) {
    case 'preferences': {
      const map = new Map<string, BackupPreferenceRow>();
      for (const row of existingRows as BackupPreferenceRow[]) {
        if (row?.key) map.set(row.key, row);
      }
      for (const row of incomingRows as BackupPreferenceRow[]) {
        if (!row?.key) continue;
        const existing = map.get(row.key);
        map.set(row.key, existing ? mergePreferencePair(existing, row) : row);
      }
      return Array.from(map.values());
    }

    case 'theoryDrafts': {
      const map = new Map<string, QuestionDraft>();
      for (const row of existingRows as QuestionDraft[]) {
        if (row?.questionId) map.set(row.questionId, row);
      }
      for (const row of incomingRows as QuestionDraft[]) {
        if (!row?.questionId) continue;
        const existing = map.get(row.questionId);
        map.set(row.questionId, existing ? mergeTheoryDraftPair(existing, row) : row);
      }
      return Array.from(map.values());
    }

    case 'sqlDrafts': {
      const map = new Map<string, SqlDraft>();
      for (const row of existingRows as SqlDraft[]) {
        if (row?.questionId) map.set(row.questionId, row);
      }
      for (const row of incomingRows as SqlDraft[]) {
        if (!row?.questionId) continue;
        const existing = map.get(row.questionId);
        if (!existing) {
          map.set(row.questionId, row);
        } else {
          const primary = (row.updatedAt ?? 0) >= (existing.updatedAt ?? 0) ? row : existing;
          const exBmTs = existing.bookmarkedUpdatedAt ?? existing.updatedAt ?? 0;
          const rowBmTs = row.bookmarkedUpdatedAt ?? row.updatedAt ?? 0;
          const bmWinner = rowBmTs > exBmTs ? row : exBmTs > rowBmTs ? existing : primary;
          map.set(row.questionId, {
            ...primary,
            bookmarked: Boolean(bmWinner.bookmarked),
            ...(exBmTs > 0 || rowBmTs > 0 ? { bookmarkedUpdatedAt: Math.max(exBmTs, rowBmTs) } : {}),
          });
        }
      }
      return Array.from(map.values());
    }

    case 'mistakeRecords': {
      const map = new Map<string, MistakeRecord>();
      for (const row of existingRows as MistakeRecord[]) {
        if (row?.questionId) map.set(row.questionId, row);
      }
      for (const row of incomingRows as MistakeRecord[]) {
        if (!row?.questionId) continue;
        const existing = map.get(row.questionId);
        map.set(
          row.questionId,
          existing ? mergeMistakeRecordPair(existing, row, { isDistinctSourceIds: false }) : row,
        );
      }
      return Array.from(map.values());
    }

    case 'mockExamSessions': {
      const map = new Map<string, MockExamSession>();
      for (const row of existingRows as MockExamSession[]) {
        if (row?.sessionId) map.set(row.sessionId, row);
      }
      for (const row of incomingRows as MockExamSession[]) {
        if (!row?.sessionId) continue;
        const existing = map.get(row.sessionId);
        if (!existing || sessionActivityScore(row) >= sessionActivityScore(existing)) {
          map.set(row.sessionId, row);
        }
      }
      return Array.from(map.values());
    }

    case 'finalMockExamSessions': {
      const map = new Map<string, FinalMockExamSession>();
      for (const row of existingRows as FinalMockExamSession[]) {
        if (row?.sessionId) map.set(row.sessionId, row);
      }
      for (const row of incomingRows as FinalMockExamSession[]) {
        if (!row?.sessionId) continue;
        const existing = map.get(row.sessionId);
        if (!existing || sessionActivityScore(row) >= sessionActivityScore(existing)) {
          map.set(row.sessionId, row);
        }
      }
      return Array.from(map.values());
    }

    case 'sqlMockExamSessions': {
      const map = new Map<string, SqlMockExamSession>();
      for (const row of existingRows as SqlMockExamSession[]) {
        if (row?.sessionId) map.set(row.sessionId, row);
      }
      for (const row of incomingRows as SqlMockExamSession[]) {
        if (!row?.sessionId) continue;
        const existing = map.get(row.sessionId);
        if (!existing || sessionActivityScore(row) >= sessionActivityScore(existing)) {
          map.set(row.sessionId, row);
        }
      }
      return Array.from(map.values());
    }

    case 'sqlExamSubmissions': {
      const map = new Map<string, ExamSubmission>();
      for (const row of existingRows as ExamSubmission[]) {
        if (row?.submissionId) map.set(row.submissionId, row);
      }
      for (const row of incomingRows as ExamSubmission[]) {
        if (!row?.submissionId) continue;
        const existing = map.get(row.submissionId);
        if (!existing || (row.submittedAt ?? 0) >= (existing.submittedAt ?? 0)) {
          map.set(row.submissionId, row);
        }
      }
      return Array.from(map.values());
    }

    case 'sqlExamGradingResults': {
      const map = new Map<string, ExamGradingResult>();
      for (const row of existingRows as ExamGradingResult[]) {
        if (row?.submissionId) map.set(row.submissionId, row);
      }
      for (const row of incomingRows as ExamGradingResult[]) {
        if (!row?.submissionId) continue;
        const existing = map.get(row.submissionId);
        if (!existing || (row.updatedAt ?? 0) >= (existing.updatedAt ?? 0)) {
          map.set(row.submissionId, row);
        }
      }
      return Array.from(map.values());
    }

    case 'lessonProgress': {
      const map = new Map<string, LessonProgressRecord>();
      for (const row of existingRows as LessonProgressRecord[]) {
        if (row?.articleId) map.set(row.articleId, row);
      }
      for (const row of incomingRows as LessonProgressRecord[]) {
        if (!row?.articleId) continue;
        const existing = map.get(row.articleId);
        if (!existing) {
          map.set(row.articleId, row);
        } else {
          const exMarkTs = existing.markedReadUpdatedAt ?? existing.markedReadAt ?? existing.openedAt ?? 0;
          const rowMarkTs = row.markedReadUpdatedAt ?? row.markedReadAt ?? row.openedAt ?? 0;
          const markWinner =
            rowMarkTs > exMarkTs
              ? row
              : exMarkTs > rowMarkTs
                ? existing
                : row.markedReadAt !== undefined
                  ? row
                  : existing;
          const maxMarkTs = Math.max(exMarkTs, rowMarkTs);
          map.set(row.articleId, {
            articleId: row.articleId,
            openedAt: Math.min(existing.openedAt ?? row.openedAt, row.openedAt ?? existing.openedAt),
            ...(typeof markWinner.markedReadAt === 'number' ? { markedReadAt: markWinner.markedReadAt } : {}),
            ...(maxMarkTs > 0 && (existing.markedReadUpdatedAt !== undefined || row.markedReadUpdatedAt !== undefined)
              ? { markedReadUpdatedAt: maxMarkTs }
              : {}),
          });
        }
      }
      return Array.from(map.values());
    }

    case 'personalDocumentsMeta': {
      const map = new Map<string, PersonalDocumentMetadata>();
      for (const row of existingRows as PersonalDocumentMetadata[]) {
        if (row?.docId) map.set(row.docId, row);
      }
      for (const row of incomingRows as PersonalDocumentMetadata[]) {
        if (!row?.docId) continue;
        const existing = map.get(row.docId);
        if (!existing) {
          map.set(row.docId, row);
        } else {
          const exTs = Math.max(existing.updatedAt ?? 0, existing.deletedAt ?? 0);
          const inTs = Math.max(row.updatedAt ?? 0, row.deletedAt ?? 0);
          if (inTs >= exTs) {
            map.set(row.docId, row);
          }
        }
      }
      return Array.from(map.values());
    }

    default:
      return incomingRows;
  }
}
