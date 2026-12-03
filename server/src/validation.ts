import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MAX_BACKUP_BYTES,
  type BackupImportRequest,
  type BackupPreviewRequest,
  type ClaimMockExamRequest,
  type IndexedDbMigrationRequest,
  type RecordAttemptRequest,
  type RecordMistakeRequest,
  type ResetDataRequest,
  type SaveMockExamRequest,
  type SavePreferenceRequest,
  type SaveRecordRequest,
} from '../../shared/localDataContract.ts';
import type {
  LessonProgressRecord,
  MistakeRecord,
  QuestionDraft,
  SqlDraft,
} from '../../src/types/spec.ts';
import { REPO_ROOT } from './paths.ts';

export const STANDARD_BODY_LIMIT_BYTES = 512 * 1024;
export const BULK_BODY_LIMIT_BYTES = MAX_BACKUP_BYTES + 256 * 1024;

export class PayloadValidationError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeAndVerifyObjectKeys(value: unknown, depth = 0): void {
  if (depth > 18) {
    throw new PayloadValidationError(400, 'VALIDATION_ERROR', 'Dữ liệu JSON lồng quá sâu.');
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      sanitizeAndVerifyObjectKeys(item, depth + 1);
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_OBJECT_KEYS.has(key)) {
        throw new PayloadValidationError(400, 'UNSAFE_KEY', `Khóa "${key}" không được phép.`);
      }
      sanitizeAndVerifyObjectKeys((value as Record<string, unknown>)[key], depth + 1);
    }
  }
}

export async function readJsonBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<unknown> {
  const contentLengthHeader = req.headers['content-length'];
  const declaredLen =
    typeof contentLengthHeader === 'string' ? Number(contentLengthHeader) : NaN;
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    throw new PayloadValidationError(
      413,
      'PAYLOAD_TOO_LARGE',
      `Kích thước dữ liệu vượt quá giới hạn cho phép (${Math.round(maxBytes / 1024)} KB).`,
    );
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    totalBytes += chunk.length;
    if (totalBytes > maxBytes) {
      throw new PayloadValidationError(
        413,
        'PAYLOAD_TOO_LARGE',
        `Kích thước dữ liệu vượt quá giới hạn cho phép (${Math.round(maxBytes / 1024)} KB).`,
      );
    }
    chunks.push(chunk);
  }

  if (totalBytes === 0) {
    return {};
  }

  const rawText = Buffer.concat(chunks).toString('utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new PayloadValidationError(400, 'INVALID_JSON', 'Payload JSON không đúng cú pháp.');
  }

  sanitizeAndVerifyObjectKeys(parsed);
  return parsed;
}

function asPlainObject(val: unknown, label: string): Record<string, unknown> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) {
    throw new PayloadValidationError(400, 'VALIDATION_ERROR', `${label} phải là đối tượng JSON.`);
  }
  return val as Record<string, unknown>;
}

function asNonEmptyId(val: unknown, label: string, maxLen = 200): string {
  if (typeof val !== 'string' || !val.trim() || val.length > maxLen) {
    throw new PayloadValidationError(400, 'VALIDATION_ERROR', `${label} phải là mã ID hợp lệ.`);
  }
  if (/[\\/\0]/.test(val) || val.includes('..')) {
    throw new PayloadValidationError(400, 'VALIDATION_ERROR', `${label} chứa ký tự không hợp lệ.`);
  }
  return val;
}

function asString(val: unknown, label: string, maxLen = 200_000): string {
  if (typeof val !== 'string' || val.length > maxLen) {
    throw new PayloadValidationError(400, 'VALIDATION_ERROR', `${label} phải là chuỗi hợp lệ.`);
  }
  return val;
}

function asOptionalFiniteNumber(val: unknown, label: string): number | undefined {
  if (val === undefined || val === null) return undefined;
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new PayloadValidationError(400, 'VALIDATION_ERROR', `${label} phải là số hợp lệ.`);
  }
  return val;
}

function asFiniteNumber(val: unknown, label: string): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new PayloadValidationError(400, 'VALIDATION_ERROR', `${label} phải là số hợp lệ.`);
  }
  return val;
}

function asOptionalEpochOrToken(val: unknown, label: string, maxLen = 128): string | undefined {
  if (val === undefined || val === null) return undefined;
  if (typeof val !== 'string' || !val.trim() || val.length > maxLen) {
    throw new PayloadValidationError(400, 'VALIDATION_ERROR', `${label} phải là chuỗi không rỗng.`);
  }
  return val.trim();
}

export function validatePreferenceRequest(raw: unknown): SavePreferenceRequest {
  const obj = asPlainObject(raw, 'Body');
  if (!('value' in obj)) {
    throw new PayloadValidationError(400, 'VALIDATION_ERROR', 'Thiếu trường value.');
  }
  return {
    value: obj.value,
    expectedRevision: asOptionalFiniteNumber(obj.expectedRevision, 'expectedRevision'),
    force: typeof obj.force === 'boolean' ? obj.force : false,
    expectedDatasetEpoch: asOptionalEpochOrToken(obj.expectedDatasetEpoch, 'expectedDatasetEpoch'),
    forceEpoch: typeof obj.forceEpoch === 'boolean' ? obj.forceEpoch : false,
  };
}

export function validateTheoryDraft(rawItem: unknown, paramQuestionId?: string): QuestionDraft {
  const item = asPlainObject(rawItem, 'item');
  const questionId = asNonEmptyId(item.questionId, 'questionId');
  if (paramQuestionId && questionId !== paramQuestionId) {
    throw new PayloadValidationError(400, 'VALIDATION_ERROR', 'questionId không khớp URL.');
  }
  if (typeof item.bookmarked !== 'boolean') {
    throw new PayloadValidationError(400, 'VALIDATION_ERROR', 'bookmarked phải là boolean.');
  }
  return {
    questionId,
    answerInput: asString(item.answerInput ?? '', 'answerInput'),
    scratchpad: asString(item.scratchpad ?? '', 'scratchpad'),
    chaseGrid: Array.isArray(item.chaseGrid) ? (item.chaseGrid as string[][]) : undefined,
    tnTgTd:
      item.tnTgTd && typeof item.tnTgTd === 'object'
        ? (item.tnTgTd as QuestionDraft['tnTgTd'])
        : undefined,
    selfCheckedRubricIds: Array.isArray(item.selfCheckedRubricIds)
      ? (item.selfCheckedRubricIds as string[])
      : [],
    selfAssessmentStatus:
      item.selfAssessmentStatus === 'passed' || item.selfAssessmentStatus === 'needs_review'
        ? item.selfAssessmentStatus
        : undefined,
    dependentSourceInput:
      typeof item.dependentSourceInput === 'string' ? item.dependentSourceInput : undefined,
    revealedHintLevel:
      typeof item.revealedHintLevel === 'number' &&
      [0, 1, 2, 3].includes(item.revealedHintLevel)
        ? (item.revealedHintLevel as 0 | 1 | 2 | 3)
        : 0,
    collapsedHints:
      item.collapsedHints && typeof item.collapsedHints === 'object'
        ? (item.collapsedHints as Record<1 | 2 | 3, boolean>)
        : { 1: false, 2: false, 3: false },
    bookmarked: item.bookmarked,
    lastCheckStatus:
      typeof item.lastCheckStatus === 'string'
        ? (item.lastCheckStatus as QuestionDraft['lastCheckStatus'])
        : undefined,
    lastCheckMessage:
      typeof item.lastCheckMessage === 'string' ? item.lastCheckMessage : undefined,
    previousCheck:
      item.previousCheck && typeof item.previousCheck === 'object'
        ? (item.previousCheck as QuestionDraft['previousCheck'])
        : undefined,
    updatedAt: asFiniteNumber(item.updatedAt, 'updatedAt'),
  };
}

export function validateSaveTheoryDraftRequest(
  raw: unknown,
  paramQuestionId: string,
): SaveRecordRequest<QuestionDraft> {
  const obj = asPlainObject(raw, 'Body');
  return {
    item: validateTheoryDraft(obj.item, paramQuestionId),
    expectedRevision: asOptionalFiniteNumber(obj.expectedRevision, 'expectedRevision'),
    force: typeof obj.force === 'boolean' ? obj.force : false,
    expectedDatasetEpoch: asOptionalEpochOrToken(obj.expectedDatasetEpoch, 'expectedDatasetEpoch'),
    forceEpoch: typeof obj.forceEpoch === 'boolean' ? obj.forceEpoch : false,
  };
}

export function validateSqlDraft(rawItem: unknown, paramQuestionId?: string): SqlDraft {
  const item = asPlainObject(rawItem, 'item');
  const questionId = asNonEmptyId(item.questionId, 'questionId');
  if (paramQuestionId && questionId !== paramQuestionId) {
    throw new PayloadValidationError(400, 'VALIDATION_ERROR', 'questionId không khớp URL.');
  }
  return {
    questionId,
    code: asString(item.code ?? '', 'code'),
    uploadedFileName:
      typeof item.uploadedFileName === 'string' ? item.uploadedFileName.slice(0, 255) : undefined,
    checkedRubricIds: Array.isArray(item.checkedRubricIds)
      ? (item.checkedRubricIds as string[])
      : [],
    updatedAt: asFiniteNumber(item.updatedAt, 'updatedAt'),
  };
}

export function validateSaveSqlDraftRequest(
  raw: unknown,
  paramQuestionId: string,
): SaveRecordRequest<SqlDraft> {
  const obj = asPlainObject(raw, 'Body');
  return {
    item: validateSqlDraft(obj.item, paramQuestionId),
    expectedRevision: asOptionalFiniteNumber(obj.expectedRevision, 'expectedRevision'),
    force: typeof obj.force === 'boolean' ? obj.force : false,
    expectedDatasetEpoch: asOptionalEpochOrToken(obj.expectedDatasetEpoch, 'expectedDatasetEpoch'),
    forceEpoch: typeof obj.forceEpoch === 'boolean' ? obj.forceEpoch : false,
  };
}

export function validateRecordAttemptRequest(raw: unknown): RecordAttemptRequest {
  const obj = asPlainObject(raw, 'Body');
  const mode = obj.mode;
  if (mode !== 'practice' && mode !== 'mock_exam' && mode !== 'sql_practice') {
    throw new PayloadValidationError(400, 'VALIDATION_ERROR', 'mode không hợp lệ.');
  }
  return {
    attemptId: typeof obj.attemptId === 'string' ? asNonEmptyId(obj.attemptId, 'attemptId') : undefined,
    questionId: asNonEmptyId(obj.questionId, 'questionId'),
    mode,
    sessionId: typeof obj.sessionId === 'string' ? obj.sessionId : null,
    answerInput: asString(obj.answerInput ?? '', 'answerInput'),
    status: asString(obj.status, 'status', 64) as RecordAttemptRequest['status'],
    feedback: asString(obj.feedback ?? '', 'feedback', 20_000),
    dependentSourceInput:
      typeof obj.dependentSourceInput === 'string' ? obj.dependentSourceInput : null,
    checkedAt: asFiniteNumber(obj.checkedAt, 'checkedAt'),
    expectedDatasetEpoch: asOptionalEpochOrToken(obj.expectedDatasetEpoch, 'expectedDatasetEpoch'),
    forceEpoch: typeof obj.forceEpoch === 'boolean' ? obj.forceEpoch : false,
  };
}

export function validateRecordMistakeRequest(raw: unknown): RecordMistakeRequest {
  const obj = asPlainObject(raw, 'Body');
  const context = obj.context;
  if (context !== 'practice' && context !== 'mock_exam') {
    throw new PayloadValidationError(400, 'VALIDATION_ERROR', 'context không hợp lệ.');
  }
  return {
    questionId: asNonEmptyId(obj.questionId, 'questionId'),
    sourceLabel: asString(obj.sourceLabel ?? '', 'sourceLabel', 500),
    topicIds: Array.isArray(obj.topicIds) ? (obj.topicIds as string[]) : [],
    questionType: asString(obj.questionType, 'questionType', 64) as RecordMistakeRequest['questionType'],
    difficulty:
      obj.difficulty === 'basic' || obj.difficulty === 'exam' || obj.difficulty === 'advanced'
        ? obj.difficulty
        : 'exam',
    submittedAnswer: asString(obj.submittedAnswer ?? '', 'submittedAnswer'),
    gradingFeedback: asString(obj.gradingFeedback ?? '', 'gradingFeedback', 20_000),
    context,
    timestamp: asFiniteNumber(obj.timestamp, 'timestamp'),
    expectedDatasetEpoch: asOptionalEpochOrToken(obj.expectedDatasetEpoch, 'expectedDatasetEpoch'),
    forceEpoch: typeof obj.forceEpoch === 'boolean' ? obj.forceEpoch : false,
  };
}

export function validateUpdateMistakeRequest(
  raw: unknown,
  paramQuestionId: string,
): SaveRecordRequest<MistakeRecord> {
  const obj = asPlainObject(raw, 'Body');
  const item = asPlainObject(obj.item, 'item');
  const questionId = asNonEmptyId(item.questionId, 'questionId');
  if (questionId !== paramQuestionId) {
    throw new PayloadValidationError(400, 'VALIDATION_ERROR', 'questionId không khớp URL.');
  }
  const reviewStatus =
    item.reviewStatus === 'unresolved' ||
    item.reviewStatus === 'reviewing' ||
    item.reviewStatus === 'reviewed'
      ? item.reviewStatus
      : 'unresolved';

  return {
    item: {
      questionId,
      sourceLabel: asString(item.sourceLabel ?? '', 'sourceLabel', 500),
      topicIds: Array.isArray(item.topicIds) ? (item.topicIds as string[]) : [],
      questionType: asString(item.questionType, 'questionType', 64) as MistakeRecord['questionType'],
      difficulty:
        item.difficulty === 'basic' || item.difficulty === 'exam' || item.difficulty === 'advanced'
          ? item.difficulty
          : 'exam',
      submittedAnswer: asString(item.submittedAnswer ?? '', 'submittedAnswer'),
      gradingFeedback: asString(item.gradingFeedback ?? '', 'gradingFeedback', 20_000),
      wrongCount: Math.max(1, asFiniteNumber(item.wrongCount ?? 1, 'wrongCount')),
      lastWrongAt: asFiniteNumber(item.lastWrongAt, 'lastWrongAt'),
      wrongHistory: Array.isArray(item.wrongHistory)
        ? (item.wrongHistory as MistakeRecord['wrongHistory'])
        : [],
      reviewStatus,
      personalNote: asString(item.personalNote ?? '', 'personalNote', 20_000),
      lastPracticedCorrectAt: asOptionalFiniteNumber(
        item.lastPracticedCorrectAt,
        'lastPracticedCorrectAt',
      ),
    },
    expectedRevision: asOptionalFiniteNumber(obj.expectedRevision, 'expectedRevision'),
    force: typeof obj.force === 'boolean' ? obj.force : false,
    expectedDatasetEpoch: asOptionalEpochOrToken(obj.expectedDatasetEpoch, 'expectedDatasetEpoch'),
    forceEpoch: typeof obj.forceEpoch === 'boolean' ? obj.forceEpoch : false,
  };
}

export function validateSaveLessonRequest(
  raw: unknown,
  paramArticleId: string,
): SaveRecordRequest<LessonProgressRecord> {
  const obj = asPlainObject(raw, 'Body');
  const item = asPlainObject(obj.item, 'item');
  const articleId = asNonEmptyId(item.articleId, 'articleId');
  if (articleId !== paramArticleId) {
    throw new PayloadValidationError(400, 'VALIDATION_ERROR', 'articleId không khớp URL.');
  }
  return {
    item: {
      articleId,
      openedAt: asFiniteNumber(item.openedAt, 'openedAt'),
      markedReadAt: asOptionalFiniteNumber(item.markedReadAt, 'markedReadAt'),
    },
    expectedRevision: asOptionalFiniteNumber(obj.expectedRevision, 'expectedRevision'),
    force: typeof obj.force === 'boolean' ? obj.force : false,
    expectedDatasetEpoch: asOptionalEpochOrToken(obj.expectedDatasetEpoch, 'expectedDatasetEpoch'),
    forceEpoch: typeof obj.forceEpoch === 'boolean' ? obj.forceEpoch : false,
  };
}

export function validateSaveMockExamRequest(
  raw: unknown,
  paramSessionId: string,
): SaveMockExamRequest {
  const obj = asPlainObject(raw, 'Body');
  const session = asPlainObject(obj.session, 'session');
  const sessionId = asNonEmptyId(session.sessionId, 'sessionId');
  if (sessionId !== paramSessionId) {
    throw new PayloadValidationError(400, 'VALIDATION_ERROR', 'sessionId không khớp URL.');
  }
  const status = session.status;
  if (status !== 'in_progress' && status !== 'submitted') {
    throw new PayloadValidationError(400, 'VALIDATION_ERROR', 'status phiên thi không hợp lệ.');
  }
  return {
    session: {
      sessionId,
      examId: asNonEmptyId(session.examId, 'examId'),
      examTitle: asString(session.examTitle, 'examTitle', 400),
      isSynthetic: Boolean(session.isSynthetic),
      status,
      durationMinutes: asFiniteNumber(session.durationMinutes, 'durationMinutes'),
      startedAt: asFiniteNumber(session.startedAt, 'startedAt'),
      deadlineAt: asFiniteNumber(session.deadlineAt, 'deadlineAt'),
      submittedAt: asOptionalFiniteNumber(session.submittedAt, 'submittedAt'),
      activeQuestionId: asString(session.activeQuestionId ?? '', 'activeQuestionId', 200),
      flaggedQuestionIds: Array.isArray(session.flaggedQuestionIds)
        ? (session.flaggedQuestionIds as string[])
        : [],
      answers: asPlainObject(session.answers ?? {}, 'answers') as Record<string, string>,
      chaseGrids: asPlainObject(session.chaseGrids ?? {}, 'chaseGrids') as Record<
        string,
        string[][]
      >,
      scratchpads: asPlainObject(session.scratchpads ?? {}, 'scratchpads') as Record<
        string,
        string
      >,
      selfCheckedRubrics: asPlainObject(
        session.selfCheckedRubrics ?? {},
        'selfCheckedRubrics',
      ) as Record<string, string[]>,
      selfAssessments: session.selfAssessments
        ? (asPlainObject(session.selfAssessments, 'selfAssessments') as Record<
            string,
            'passed' | 'needs_review'
          >)
        : {},
      snapshot: session.snapshot
        ? (asPlainObject(session.snapshot, 'snapshot') as unknown as SaveMockExamRequest['session']['snapshot'])
        : undefined,
    },
    clientId: asNonEmptyId(obj.clientId, 'clientId', 120),
    expectedRevision: asOptionalFiniteNumber(obj.expectedRevision, 'expectedRevision'),
    force: typeof obj.force === 'boolean' ? obj.force : false,
    expectedDatasetEpoch: asOptionalEpochOrToken(obj.expectedDatasetEpoch, 'expectedDatasetEpoch'),
    forceEpoch: typeof obj.forceEpoch === 'boolean' ? obj.forceEpoch : false,
  };
}

export function validateClaimMockExamRequest(raw: unknown): ClaimMockExamRequest {
  const obj = asPlainObject(raw, 'Body');
  return {
    clientId: asNonEmptyId(obj.clientId, 'clientId', 120),
    expectedRevision: asOptionalFiniteNumber(obj.expectedRevision, 'expectedRevision'),
    expectedDatasetEpoch: asOptionalEpochOrToken(obj.expectedDatasetEpoch, 'expectedDatasetEpoch'),
    forceEpoch: typeof obj.forceEpoch === 'boolean' ? obj.forceEpoch : false,
  };
}

export function validateResetRequest(raw: unknown): ResetDataRequest {
  if (raw === undefined || raw === null) {
    return {};
  }
  const obj = asPlainObject(raw, 'Body');
  return {
    resetToken: asOptionalEpochOrToken(obj.resetToken, 'resetToken'),
    expectedDatasetEpoch: asOptionalEpochOrToken(obj.expectedDatasetEpoch, 'expectedDatasetEpoch'),
  };
}

export function validateMigrationRequest(raw: unknown): IndexedDbMigrationRequest {
  const obj = asPlainObject(raw, 'Body');
  const sourceVersion = obj.sourceSchemaVersion === 1 ? 1 : 2;
  return {
    sourceOrigin: asString(obj.sourceOrigin, 'sourceOrigin', 200),
    sourceDbName: asNonEmptyId(obj.sourceDbName, 'sourceDbName', 120),
    sourceSchemaVersion: sourceVersion,
    payloadHash: asNonEmptyId(obj.payloadHash, 'payloadHash', 128),
    preferences: asPlainObject(obj.preferences ?? {}, 'preferences'),
    theoryDrafts: Array.isArray(obj.theoryDrafts)
      ? obj.theoryDrafts.map((d) => validateTheoryDraft(d))
      : [],
    sqlDrafts: Array.isArray(obj.sqlDrafts) ? obj.sqlDrafts.map((s) => validateSqlDraft(s)) : [],
    mistakeRecords: Array.isArray(obj.mistakeRecords)
      ? (obj.mistakeRecords as MistakeRecord[])
      : [],
    mockExamSessions: Array.isArray(obj.mockExamSessions)
      ? (obj.mockExamSessions as IndexedDbMigrationRequest['mockExamSessions'])
      : [],
    lessonProgress: Array.isArray(obj.lessonProgress)
      ? (obj.lessonProgress as LessonProgressRecord[])
      : [],
    localStorageTheme:
      obj.localStorageTheme === 'ivory' || obj.localStorageTheme === 'obsidian'
        ? obj.localStorageTheme
        : undefined,
  };
}

export function validateBackupPreviewRequest(raw: unknown): BackupPreviewRequest {
  const obj = asPlainObject(raw, 'Body');
  if (!('envelope' in obj)) {
    throw new PayloadValidationError(400, 'VALIDATION_ERROR', 'Thiếu trường envelope.');
  }
  return {
    envelope: obj.envelope,
    knownIds: obj.knownIds
      ? (asPlainObject(obj.knownIds, 'knownIds') as BackupPreviewRequest['knownIds'])
      : undefined,
  };
}

export function validateBackupImportRequest(raw: unknown): BackupImportRequest {
  const obj = asPlainObject(raw, 'Body');
  if (!('envelope' in obj)) {
    throw new PayloadValidationError(400, 'VALIDATION_ERROR', 'Thiếu trường envelope.');
  }
  const mode = obj.mode;
  if (mode !== 'merge' && mode !== 'replace') {
    throw new PayloadValidationError(400, 'VALIDATION_ERROR', 'mode phải là merge hoặc replace.');
  }
  return {
    envelope: obj.envelope,
    mode,
    confirmReplace: typeof obj.confirmReplace === 'boolean' ? obj.confirmReplace : false,
    importToken: asOptionalEpochOrToken(obj.importToken, 'importToken'),
    expectedDatasetEpoch: asOptionalEpochOrToken(obj.expectedDatasetEpoch, 'expectedDatasetEpoch'),
  };
}

let cachedKnownIds: {
  theoryQuestionIds: string[];
  sqlQuestionIds: string[];
  lessonArticleIds: string[];
} | null = null;

export function loadKnownContentIds(): {
  theoryQuestionIds: string[];
  sqlQuestionIds: string[];
  lessonArticleIds: string[];
} {
  if (cachedKnownIds) return cachedKnownIds;

  const theoryIds = new Set<string>();
  const sqlIds = new Set<string>();
  const lessonIds = new Set<string>();

  try {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const packagedKnownPaths = [
      path.join(currentDir, 'known-content-ids.json'),
      path.join(REPO_ROOT, 'app', 'known-content-ids.json'),
    ];
    for (const knownPath of packagedKnownPaths) {
      if (fs.existsSync(knownPath)) {
        const parsed = JSON.parse(fs.readFileSync(knownPath, 'utf8')) as {
          theoryQuestionIds?: string[];
          sqlQuestionIds?: string[];
          lessonArticleIds?: string[];
        };
        cachedKnownIds = {
          theoryQuestionIds: Array.isArray(parsed.theoryQuestionIds)
            ? parsed.theoryQuestionIds
            : [],
          sqlQuestionIds: Array.isArray(parsed.sqlQuestionIds) ? parsed.sqlQuestionIds : [],
          lessonArticleIds: Array.isArray(parsed.lessonArticleIds) ? parsed.lessonArticleIds : [],
        };
        return cachedKnownIds;
      }
    }

    const ch4IndexPath = path.join(REPO_ROOT, 'data', 'questions', 'ch4', 'index.json');
    if (fs.existsSync(ch4IndexPath)) {
      const idx = JSON.parse(fs.readFileSync(ch4IndexPath, 'utf8')) as {
        batches?: { file: string }[];
      };
      for (const b of idx.batches ?? []) {
        const batchPath = path.join(REPO_ROOT, 'data', 'questions', 'ch4', b.file);
        if (fs.existsSync(batchPath)) {
          const items = JSON.parse(fs.readFileSync(batchPath, 'utf8')) as {
            id?: string;
            verification?: { status?: string };
          }[];
          for (const item of items) {
            if (item.id && item.verification?.status === 'verified') {
              theoryIds.add(item.id);
            }
          }
        }
      }
    }

    const sqlPath = path.join(REPO_ROOT, 'data', 'sql', 'phase1-demo.json');
    if (fs.existsSync(sqlPath)) {
      const items = JSON.parse(fs.readFileSync(sqlPath, 'utf8')) as { id?: string }[];
      for (const item of items) {
        if (item.id) sqlIds.add(item.id);
      }
    }

    const knIndexPath = path.join(REPO_ROOT, 'data', 'knowledge', 'ch4', 'index.json');
    if (fs.existsSync(knIndexPath)) {
      const idx = JSON.parse(fs.readFileSync(knIndexPath, 'utf8')) as {
        topics?: { topicId?: string }[];
      };
      for (const t of idx.topics ?? []) {
        if (t.topicId) lessonIds.add(t.topicId);
      }
    }
  } catch {
    // Graceful fallback if run from a trimmed test harness
  }

  cachedKnownIds = {
    theoryQuestionIds: Array.from(theoryIds),
    sqlQuestionIds: Array.from(sqlIds),
    lessonArticleIds: Array.from(lessonIds),
  };
  return cachedKnownIds;
}
