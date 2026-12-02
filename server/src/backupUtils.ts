import crypto from 'node:crypto';
import {
  APP_IDENTITY,
  APP_VERSION,
  BACKUP_FORMAT_ID,
  BACKUP_FORMAT_VERSION,
  MAX_RECORDS_PER_TABLE,
  MAX_TOTAL_BACKUP_RECORDS,
  type AttemptHistoryRecord,
  type BackupDataPayload,
  type BackupRecordSummary,
  type DbStudioBackupEnvelope,
} from '../../shared/localDataContract.ts';
import type {
  LessonProgressRecord,
  MistakeRecord,
  MockExamSession,
  QuestionDraft,
  SqlDraft,
} from '../../src/types/spec.ts';

function sortKeysRecursively(val: unknown): unknown {
  if (Array.isArray(val)) {
    return val.map(sortKeysRecursively);
  }
  if (val && typeof val === 'object') {
    const entries = Object.entries(val as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    const sorted: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      sorted[k] = sortKeysRecursively(v);
    }
    return sorted;
  }
  return val;
}

export function canonicalJsonStringify(value: unknown): string {
  return JSON.stringify(sortKeysRecursively(value));
}

export function computeSha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function computeBackupSummary(data: BackupDataPayload): BackupRecordSummary {
  const mistakeHistoryEntriesCount = data.mistakeRecords.reduce(
    (sum, r) => sum + (Array.isArray(r.wrongHistory) ? r.wrongHistory.length : 0),
    0,
  );
  return {
    preferencesCount: Object.keys(data.preferences).length,
    theoryDraftsCount: data.theoryDrafts.length,
    sqlDraftsCount: data.sqlDrafts.length,
    attemptHistoryCount: data.attemptHistory.length,
    mistakeRecordsCount: data.mistakeRecords.length,
    mistakeHistoryEntriesCount,
    lessonProgressCount: data.lessonProgress.length,
    mockExamSessionsCount: data.mockExamSessions.length,
  };
}

export function buildBackupEnvelope(
  data: BackupDataPayload,
  exportedAtMs = Date.now(),
): DbStudioBackupEnvelope {
  const checksumSha256 = computeSha256Hex(canonicalJsonStringify(data));
  return {
    formatId: BACKUP_FORMAT_ID,
    backupFormatVersion: BACKUP_FORMAT_VERSION,
    appVersion: APP_VERSION,
    appIdentity: APP_IDENTITY,
    exportedAt: new Date(exportedAtMs).toISOString(),
    exportedAtMs,
    recordSummary: computeBackupSummary(data),
    checksumSha256,
    data,
  };
}

export class BackupValidationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function assertPlainRecord(value: unknown, label: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BackupValidationError('BACKUP_INVALID_STRUCTURE', `${label} phải là đối tượng JSON hợp lệ.`);
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new BackupValidationError('BACKUP_UNSAFE_KEY', `Phát hiện khóa không hợp lệ "${key}" trong ${label}.`);
    }
  }
}

function assertSafeString(val: unknown, label: string, maxLen = 200_000): string {
  if (typeof val !== 'string') {
    throw new BackupValidationError('BACKUP_INVALID_FIELD', `Trường ${label} phải là chuỗi.`);
  }
  if (val.length > maxLen) {
    throw new BackupValidationError('BACKUP_FIELD_TOO_LARGE', `Trường ${label} vượt quá giới hạn kích thước cho phép.`);
  }
  return val;
}

function assertFiniteNumber(val: unknown, label: string): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new BackupValidationError('BACKUP_INVALID_FIELD', `Trường ${label} phải là số hợp lệ.`);
  }
  return val;
}

function assertArrayBounded<T>(val: unknown, label: string): T[] {
  if (!Array.isArray(val)) {
    throw new BackupValidationError('BACKUP_INVALID_FIELD', `${label} phải là mảng.`);
  }
  if (val.length > MAX_RECORDS_PER_TABLE) {
    throw new BackupValidationError(
      'BACKUP_TOO_MANY_RECORDS',
      `${label} vượt quá giới hạn ${MAX_RECORDS_PER_TABLE} bản ghi.`,
    );
  }
  return val as T[];
}

export function validateBackupEnvelope(raw: unknown): DbStudioBackupEnvelope {
  assertPlainRecord(raw, 'Backup file');

  if (raw.formatId !== BACKUP_FORMAT_ID) {
    throw new BackupValidationError(
      'BACKUP_INVALID_FORMAT',
      'Tệp không phải định dạng sao lưu DB Studio (.dbstudio) hợp lệ.',
    );
  }

  if (typeof raw.backupFormatVersion !== 'number' || !Number.isInteger(raw.backupFormatVersion)) {
    throw new BackupValidationError(
      'BACKUP_INVALID_VERSION',
      'Thiếu hoặc sai backupFormatVersion trong tệp sao lưu.',
    );
  }

  if (raw.backupFormatVersion > BACKUP_FORMAT_VERSION || raw.backupFormatVersion < 1) {
    throw new BackupValidationError(
      'BACKUP_UNSUPPORTED_VERSION',
      `Phiên bản định dạng sao lưu v${raw.backupFormatVersion} chưa được hỗ trợ bởi ứng dụng hiện tại (hỗ trợ v${BACKUP_FORMAT_VERSION}).`,
    );
  }

  if (raw.appIdentity !== undefined && raw.appIdentity !== APP_IDENTITY) {
    throw new BackupValidationError(
      'BACKUP_WRONG_APP',
      'Tệp sao lưu không thuộc định danh ứng dụng DB Studio.',
    );
  }

  const appVersion = typeof raw.appVersion === 'string' ? raw.appVersion : 'unknown';
  const exportedAt = assertSafeString(raw.exportedAt, 'exportedAt', 64);
  const exportedAtMs = assertFiniteNumber(raw.exportedAtMs, 'exportedAtMs');

  assertPlainRecord(raw.data, 'data');
  const d = raw.data;

  assertPlainRecord(d.preferences, 'data.preferences');
  const prefEntries = Object.entries(d.preferences);
  if (prefEntries.length > MAX_RECORDS_PER_TABLE) {
    throw new BackupValidationError('BACKUP_TOO_MANY_RECORDS', 'Số preferences vượt quá giới hạn.');
  }

  const theoryDrafts = assertArrayBounded<QuestionDraft>(d.theoryDrafts, 'data.theoryDrafts');
  for (const item of theoryDrafts) {
    assertPlainRecord(item, 'theoryDraft');
    assertSafeString(item.questionId, 'theoryDraft.questionId', 200);
    assertSafeString(item.answerInput, 'theoryDraft.answerInput');
    assertSafeString(item.scratchpad ?? '', 'theoryDraft.scratchpad');
    assertFiniteNumber(item.updatedAt, 'theoryDraft.updatedAt');
    if (typeof item.bookmarked !== 'boolean') {
      throw new BackupValidationError('BACKUP_INVALID_FIELD', 'theoryDraft.bookmarked phải là boolean.');
    }
  }

  const sqlDrafts = assertArrayBounded<SqlDraft>(d.sqlDrafts, 'data.sqlDrafts');
  for (const item of sqlDrafts) {
    assertPlainRecord(item, 'sqlDraft');
    assertSafeString(item.questionId, 'sqlDraft.questionId', 200);
    assertSafeString(item.code, 'sqlDraft.code');
    assertFiniteNumber(item.updatedAt, 'sqlDraft.updatedAt');
    if (!Array.isArray(item.checkedRubricIds)) {
      throw new BackupValidationError('BACKUP_INVALID_FIELD', 'sqlDraft.checkedRubricIds phải là mảng.');
    }
  }

  const attemptHistory = assertArrayBounded<AttemptHistoryRecord>(
    d.attemptHistory ?? [],
    'data.attemptHistory',
  );
  for (const item of attemptHistory) {
    assertPlainRecord(item, 'attemptHistory');
    assertSafeString(item.attemptId, 'attemptHistory.attemptId', 200);
    assertSafeString(item.questionId, 'attemptHistory.questionId', 200);
    assertSafeString(item.answerInput, 'attemptHistory.answerInput');
    assertSafeString(item.status, 'attemptHistory.status', 64);
    assertSafeString(item.feedback, 'attemptHistory.feedback', 10_000);
    assertFiniteNumber(item.checkedAt, 'attemptHistory.checkedAt');
  }

  const mistakeRecords = assertArrayBounded<MistakeRecord>(d.mistakeRecords, 'data.mistakeRecords');
  for (const item of mistakeRecords) {
    assertPlainRecord(item, 'mistakeRecord');
    assertSafeString(item.questionId, 'mistakeRecord.questionId', 200);
    assertSafeString(item.submittedAnswer, 'mistakeRecord.submittedAnswer');
    assertSafeString(item.gradingFeedback, 'mistakeRecord.gradingFeedback', 10_000);
    assertFiniteNumber(item.wrongCount, 'mistakeRecord.wrongCount');
    assertFiniteNumber(item.lastWrongAt, 'mistakeRecord.lastWrongAt');
    if (!Array.isArray(item.wrongHistory)) {
      throw new BackupValidationError('BACKUP_INVALID_FIELD', 'mistakeRecord.wrongHistory phải là mảng.');
    }
    for (const hist of item.wrongHistory) {
      assertPlainRecord(hist, 'wrongHistoryEntry');
      assertSafeString(hist.answer, 'wrongHistory.answer');
      assertSafeString(hist.feedback, 'wrongHistory.feedback', 10_000);
      assertFiniteNumber(hist.timestamp, 'wrongHistory.timestamp');
    }
  }

  const lessonProgress = assertArrayBounded<LessonProgressRecord>(
    d.lessonProgress,
    'data.lessonProgress',
  );
  for (const item of lessonProgress) {
    assertPlainRecord(item, 'lessonProgress');
    assertSafeString(item.articleId, 'lessonProgress.articleId', 200);
    assertFiniteNumber(item.openedAt, 'lessonProgress.openedAt');
    if (item.markedReadAt !== undefined && item.markedReadAt !== null) {
      assertFiniteNumber(item.markedReadAt, 'lessonProgress.markedReadAt');
    }
  }

  const mockExamSessions = assertArrayBounded<MockExamSession>(
    d.mockExamSessions,
    'data.mockExamSessions',
  );
  for (const item of mockExamSessions) {
    assertPlainRecord(item, 'mockExamSession');
    assertSafeString(item.sessionId, 'mockExamSession.sessionId', 200);
    assertSafeString(item.examId, 'mockExamSession.examId', 200);
    assertSafeString(item.examTitle, 'mockExamSession.examTitle', 400);
    if (item.status !== 'in_progress' && item.status !== 'submitted') {
      throw new BackupValidationError('BACKUP_INVALID_FIELD', 'mockExamSession.status không hợp lệ.');
    }
    assertFiniteNumber(item.startedAt, 'mockExamSession.startedAt');
    assertFiniteNumber(item.deadlineAt, 'mockExamSession.deadlineAt');
    assertPlainRecord(item.answers ?? {}, 'mockExamSession.answers');
  }

  const totalCount =
    prefEntries.length +
    theoryDrafts.length +
    sqlDrafts.length +
    attemptHistory.length +
    mistakeRecords.length +
    lessonProgress.length +
    mockExamSessions.length;
  if (totalCount > MAX_TOTAL_BACKUP_RECORDS) {
    throw new BackupValidationError(
      'BACKUP_TOO_MANY_RECORDS',
      `Tổng số bản ghi (${totalCount}) vượt quá giới hạn tối đa ${MAX_TOTAL_BACKUP_RECORDS}.`,
    );
  }

  const normalizedData: BackupDataPayload = {
    preferences: d.preferences,
    theoryDrafts,
    sqlDrafts,
    attemptHistory,
    mistakeRecords,
    lessonProgress,
    mockExamSessions,
  };

  if (typeof raw.checksumSha256 === 'string' && raw.checksumSha256.length > 0) {
    const expected = computeSha256Hex(canonicalJsonStringify(normalizedData));
    if (raw.checksumSha256 !== expected) {
      throw new BackupValidationError(
        'BACKUP_CHECKSUM_MISMATCH',
        'Mã kiểm tra toàn vẹn (checksum) của tệp sao lưu không khớp. Tệp có thể đã bị hỏng hoặc chỉnh sửa.',
      );
    }
  }

  return {
    formatId: BACKUP_FORMAT_ID,
    backupFormatVersion: raw.backupFormatVersion,
    appVersion,
    appIdentity: APP_IDENTITY,
    exportedAt,
    exportedAtMs,
    recordSummary: computeBackupSummary(normalizedData),
    checksumSha256: computeSha256Hex(canonicalJsonStringify(normalizedData)),
    data: normalizedData,
  };
}
