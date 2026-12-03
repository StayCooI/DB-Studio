import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import type { DatabaseSync } from 'node:sqlite';
import {
  APP_IDENTITY,
  APP_VERSION,
  AUTO_BACKUP_RETENTION,
  type AttemptHistoryRecord,
  type BackupDataPayload,
  type BackupExportResponse,
  type BackupHistoryEntry,
  type BackupImportRequest,
  type BackupImportResponse,
  type BackupPreviewResponse,
  type DataBootstrapResponse,
  type IndexedDbMigrationRequest,
  type IndexedDbMigrationResponse,
  type LearningDataRevisions,
  type LearningDataSnapshot,
  type MigrationReceiptSummary,
  type RecordAttemptRequest,
  type RecordMistakeRequest,
  type ResetDataRequest,
  type ResetDataResponse,
  type SaveRecordResponse,
} from '../../shared/localDataContract.ts';
import type {
  LessonProgressRecord,
  MistakeHistoryEntry,
  MistakeRecord,
  MockExamSession,
  QuestionDraft,
  SqlDraft,
} from '../../src/types/spec.ts';
import { ensurePrivatePermissions, type DataPaths } from './paths.ts';
import {
  createConsistentSqliteBackup,
  formatBackupTimestamp,
  pruneBackupsByPrefix,
} from './db/migrations.ts';
import {
  buildBackupEnvelope,
  computeSha256Hex,
  validateBackupEnvelope,
} from './backupUtils.ts';

export class RepoError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function buildAttemptDedupeKey(
  questionId: string,
  mode: string,
  checkedAt: number,
  answerInput: string,
  status: string,
): string {
  return computeSha256Hex(`${questionId}|${mode}|${checkedAt}|${status}|${answerInput}`);
}

function buildMistakeHistoryDedupeKey(
  questionId: string,
  context: string,
  timestamp: number,
  answer: string,
  feedback: string,
): string {
  return computeSha256Hex(`${questionId}|${context}|${timestamp}|${answer}|${feedback}`);
}

export interface RepositoryOptions {
  db: DatabaseSync;
  paths: DataPaths;
  schemaStatus: 'ready' | 'schema_too_new';
  schemaVersion: number;
  supportedSchemaVersion: number;
  schemaMessage?: string;
}

export class LearningDataRepository {
  private readonly db: DatabaseSync;
  private readonly paths: DataPaths;
  readonly schemaStatus: 'ready' | 'schema_too_new';
  readonly schemaVersion: number;
  readonly supportedSchemaVersion: number;
  readonly schemaMessage?: string;

  constructor(options: RepositoryOptions) {
    this.db = options.db;
    this.paths = options.paths;
    this.schemaStatus = options.schemaStatus;
    this.schemaVersion = options.schemaVersion;
    this.supportedSchemaVersion = options.supportedSchemaVersion;
    this.schemaMessage = options.schemaMessage;
  }

  private assertWritable(): void {
    if (this.schemaStatus === 'schema_too_new') {
      throw new RepoError(
        409,
        'SCHEMA_VERSION_UNSUPPORTED',
        this.schemaMessage ??
          `Cơ sở dữ liệu có schema v${this.schemaVersion}, mới hơn mức hỗ trợ v${this.supportedSchemaVersion}. Vui lòng mở phiên bản mới hơn.`,
      );
    }
  }

  private withImmediateTransaction<T>(fn: () => T): T {
    this.assertWritable();
    try {
      this.db.exec('BEGIN IMMEDIATE;');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('SQLITE_BUSY') || msg.toLowerCase().includes('locked')) {
        throw new RepoError(
          503,
          'DATABASE_BUSY',
          'Cơ sở dữ liệu SQLite đang bận ghi, vui lòng thử lại sau giây lát.',
        );
      }
      throw err;
    }

    try {
      const result = fn();
      this.db.exec('COMMIT;');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    }
  }

  private readMeta<T>(key: string, fallback: T): T {
    try {
      const row = this.db
        .prepare('SELECT value_json FROM app_meta WHERE key = ?')
        .get<{ value_json: string }>(key);
      return row ? safeJsonParse<T>(row.value_json, fallback) : fallback;
    } catch {
      return fallback;
    }
  }

  private writeMeta(key: string, value: unknown, now = Date.now()): void {
    this.db
      .prepare(
        `INSERT INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), now);
  }

  private touchLastSaved(now = Date.now()): string {
    this.writeMeta('last_saved_at', now, now);
    if (this.readMeta<string | null>('last_reset_token', null) !== null) {
      this.writeMeta('last_reset_token', null, now);
      this.writeMeta('last_reset_result', null, now);
    }
    if (this.readMeta<string | null>('last_replace_import_token', null) !== null) {
      this.writeMeta('last_replace_import_token', null, now);
      this.writeMeta('last_replace_import_result', null, now);
    }
    return this.readMeta<string>('dataset_epoch', 'initial');
  }

  private bumpDatasetEpoch(now = Date.now()): string {
    const epoch = crypto.randomUUID();
    this.writeMeta('dataset_epoch', epoch, now);
    this.writeMeta('last_saved_at', now, now);
    return epoch;
  }

  private assertDatasetEpoch(
    expectedDatasetEpoch?: string,
    forceEpoch = false,
    extraDetails?: Record<string, unknown>,
  ): string {
    const actualEpoch = this.readMeta<string>('dataset_epoch', 'initial');
    if (
      !forceEpoch &&
      expectedDatasetEpoch !== undefined &&
      expectedDatasetEpoch !== actualEpoch
    ) {
      throw new RepoError(
        409,
        'STALE_DATASET_EPOCH',
        'Dữ liệu trên máy đã được đặt lại hoặc thay thế. Thay đổi cũ không được tự động ghi đè lên tập dữ liệu mới.',
        {
          expectedDatasetEpoch,
          actualDatasetEpoch: actualEpoch,
          ...(extraDetails ?? {}),
        },
      );
    }
    return actualEpoch;
  }

  private readActiveInProgressSessionRow(): {
    session_id: string;
    owner_client_id: string | null;
    revision: number;
    started_at: number;
    deadline_at: number;
  } | null {
    const row = this.db
      .prepare(
        `SELECT session_id, owner_client_id, revision, started_at, deadline_at
         FROM mock_exam_sessions WHERE status = 'in_progress' LIMIT 1`,
      )
      .get<{
        session_id: string;
        owner_client_id: string | null;
        revision: number;
        started_at: number;
        deadline_at: number;
      }>();
    return row ?? null;
  }

  private mapTheoryRow(row: Record<string, unknown>): { item: QuestionDraft; revision: number } {
    const item: QuestionDraft = {
      questionId: String(row.question_id),
      answerInput: String(row.answer_input ?? ''),
      scratchpad: String(row.scratchpad ?? ''),
      chaseGrid: row.chase_grid_json ? safeJsonParse(String(row.chase_grid_json), undefined) : undefined,
      tnTgTd: row.tn_tg_td_json ? safeJsonParse(String(row.tn_tg_td_json), undefined) : undefined,
      selfCheckedRubricIds: safeJsonParse<string[]>(
        String(row.self_checked_rubric_ids_json ?? '[]'),
        [],
      ),
      selfAssessmentStatus:
        row.self_assessment_status === 'passed' || row.self_assessment_status === 'needs_review'
          ? row.self_assessment_status
          : undefined,
      dependentSourceInput:
        typeof row.dependent_source_input === 'string' ? row.dependent_source_input : undefined,
      revealedHintLevel: Number(row.revealed_hint_level ?? 0) as 0 | 1 | 2 | 3,
      collapsedHints: safeJsonParse<Record<1 | 2 | 3, boolean>>(
        String(row.collapsed_hints_json ?? '{"1":false,"2":false,"3":false}'),
        { 1: false, 2: false, 3: false },
      ),
      bookmarked: Number(row.bookmarked ?? 0) === 1,
      lastCheckStatus:
        typeof row.last_check_status === 'string'
          ? (row.last_check_status as QuestionDraft['lastCheckStatus'])
          : undefined,
      lastCheckMessage:
        typeof row.last_check_message === 'string' ? row.last_check_message : undefined,
      previousCheck: row.previous_check_json
        ? safeJsonParse(String(row.previous_check_json), undefined)
        : undefined,
      updatedAt: Number(row.updated_at ?? 0),
    };
    return { item, revision: Number(row.revision ?? 1) };
  }

  private mapSqlRow(row: Record<string, unknown>): { item: SqlDraft; revision: number } {
    const item: SqlDraft = {
      questionId: String(row.question_id),
      code: String(row.code ?? ''),
      uploadedFileName:
        typeof row.uploaded_file_name === 'string' ? row.uploaded_file_name : undefined,
      checkedRubricIds: safeJsonParse<string[]>(
        String(row.checked_rubric_ids_json ?? '[]'),
        [],
      ),
      updatedAt: Number(row.updated_at ?? 0),
    };
    return { item, revision: Number(row.revision ?? 1) };
  }

  private mapLessonRow(row: Record<string, unknown>): {
    item: LessonProgressRecord;
    revision: number;
  } {
    const item: LessonProgressRecord = {
      articleId: String(row.article_id),
      openedAt: Number(row.opened_at ?? 0),
      markedReadAt:
        typeof row.marked_read_at === 'number' ? Number(row.marked_read_at) : undefined,
    };
    return { item, revision: Number(row.revision ?? 1) };
  }

  private mapMockExamRow(row: Record<string, unknown>): {
    item: MockExamSession & { ownerClientId?: string };
    revision: number;
  } {
    const item: MockExamSession & { ownerClientId?: string } = {
      sessionId: String(row.session_id),
      examId: String(row.exam_id),
      examTitle: String(row.exam_title),
      isSynthetic: Number(row.is_synthetic ?? 0) === 1,
      status: row.status === 'in_progress' ? 'in_progress' : 'submitted',
      durationMinutes: Number(row.duration_minutes ?? 45),
      startedAt: Number(row.started_at ?? 0),
      deadlineAt: Number(row.deadline_at ?? 0),
      submittedAt: typeof row.submitted_at === 'number' ? Number(row.submitted_at) : undefined,
      activeQuestionId: String(row.active_question_id ?? ''),
      flaggedQuestionIds: safeJsonParse<string[]>(
        String(row.flagged_question_ids_json ?? '[]'),
        [],
      ),
      answers: safeJsonParse<Record<string, string>>(String(row.answers_json ?? '{}'), {}),
      chaseGrids: safeJsonParse<Record<string, string[][]>>(
        String(row.chase_grids_json ?? '{}'),
        {},
      ),
      scratchpads: safeJsonParse<Record<string, string>>(
        String(row.scratchpads_json ?? '{}'),
        {},
      ),
      selfCheckedRubrics: safeJsonParse<Record<string, string[]>>(
        String(row.self_checked_rubrics_json ?? '{}'),
        {},
      ),
      selfAssessments: safeJsonParse<Record<string, 'passed' | 'needs_review'>>(
        String(row.self_assessments_json ?? '{}'),
        {},
      ),
      snapshot: row.snapshot_json ? safeJsonParse(String(row.snapshot_json), undefined) : undefined,
      ownerClientId:
        typeof row.owner_client_id === 'string' && row.owner_client_id
          ? row.owner_client_id
          : undefined,
    };
    return { item, revision: Number(row.revision ?? 1) };
  }

  private readAllMistakes(): {
    records: Record<string, MistakeRecord>;
    revisions: Record<string, number>;
  } {
    const rows = this.db.prepare('SELECT * FROM mistake_records').all();
    const historyRows = this.db
      .prepare('SELECT * FROM mistake_history_entries ORDER BY timestamp DESC')
      .all();

    const histByQ = new Map<string, MistakeHistoryEntry[]>();
    for (const h of historyRows) {
      const qId = String(h.question_id);
      const list = histByQ.get(qId) ?? [];
      list.push({
        answer: String(h.answer ?? ''),
        feedback: String(h.feedback ?? ''),
        timestamp: Number(h.timestamp ?? 0),
        context: h.context === 'mock_exam' ? 'mock_exam' : 'practice',
      });
      histByQ.set(qId, list);
    }

    const records: Record<string, MistakeRecord> = {};
    const revisions: Record<string, number> = {};
    for (const r of rows) {
      const qId = String(r.question_id);
      const history = histByQ.get(qId) ?? [];
      records[qId] = {
        questionId: qId,
        sourceLabel: String(r.source_label ?? ''),
        topicIds: safeJsonParse<string[]>(String(r.topic_ids_json ?? '[]'), []),
        questionType: String(r.question_type) as MistakeRecord['questionType'],
        difficulty: (String(r.difficulty ?? 'exam') as MistakeRecord['difficulty']),
        submittedAnswer: String(r.submitted_answer ?? ''),
        gradingFeedback: String(r.grading_feedback ?? ''),
        wrongCount: Math.max(Number(r.wrong_count ?? 0), history.length),
        lastWrongAt: Number(r.last_wrong_at ?? 0),
        wrongHistory: history,
        reviewStatus: (String(r.review_status ?? 'unresolved') as MistakeRecord['reviewStatus']),
        personalNote: String(r.personal_note ?? ''),
        lastPracticedCorrectAt:
          typeof r.last_practiced_correct_at === 'number'
            ? Number(r.last_practiced_correct_at)
            : undefined,
      };
      revisions[qId] = Number(r.revision ?? 1);
    }
    return { records, revisions };
  }

  private readSnapshotAndRevisions(): {
    data: LearningDataSnapshot;
    revisions: LearningDataRevisions;
  } {
    const preferences: Record<string, unknown> = {};
    const prefRevs: Record<string, number> = {};
    for (const row of this.db.prepare('SELECT key, value_json, revision FROM preferences').all()) {
      const k = String(row.key);
      preferences[k] = safeJsonParse(String(row.value_json), null);
      prefRevs[k] = Number(row.revision ?? 1);
    }

    const theoryDrafts: Record<string, QuestionDraft> = {};
    const theoryRevs: Record<string, number> = {};
    for (const row of this.db.prepare('SELECT * FROM theory_drafts').all()) {
      const mapped = this.mapTheoryRow(row);
      theoryDrafts[mapped.item.questionId] = mapped.item;
      theoryRevs[mapped.item.questionId] = mapped.revision;
    }

    const sqlDrafts: Record<string, SqlDraft> = {};
    const sqlRevs: Record<string, number> = {};
    for (const row of this.db.prepare('SELECT * FROM sql_drafts').all()) {
      const mapped = this.mapSqlRow(row);
      sqlDrafts[mapped.item.questionId] = mapped.item;
      sqlRevs[mapped.item.questionId] = mapped.revision;
    }

    const { records: mistakeRecords, revisions: mistakeRevs } = this.readAllMistakes();

    const lessonProgress: Record<string, LessonProgressRecord> = {};
    const lessonRevs: Record<string, number> = {};
    for (const row of this.db.prepare('SELECT * FROM lesson_progress').all()) {
      const mapped = this.mapLessonRow(row);
      lessonProgress[mapped.item.articleId] = mapped.item;
      lessonRevs[mapped.item.articleId] = mapped.revision;
    }

    const mockExamSessions: MockExamSession[] = [];
    const examRevs: Record<string, number> = {};
    for (const row of this.db
      .prepare('SELECT * FROM mock_exam_sessions ORDER BY started_at DESC')
      .all()) {
      const mapped = this.mapMockExamRow(row);
      mockExamSessions.push(mapped.item);
      examRevs[mapped.item.sessionId] = mapped.revision;
    }

    const attemptHistory: AttemptHistoryRecord[] = this.db
      .prepare('SELECT * FROM attempt_history ORDER BY checked_at DESC LIMIT 2000')
      .all()
      .map((row) => ({
        attemptId: String(row.attempt_id),
        questionId: String(row.question_id),
        mode: String(row.mode) as AttemptHistoryRecord['mode'],
        sessionId: typeof row.session_id === 'string' ? row.session_id : null,
        answerInput: String(row.answer_input ?? ''),
        status: String(row.status) as AttemptHistoryRecord['status'],
        feedback: String(row.feedback ?? ''),
        dependentSourceInput:
          typeof row.dependent_source_input === 'string' ? row.dependent_source_input : null,
        checkedAt: Number(row.checked_at ?? 0),
        createdAt: Number(row.created_at ?? 0),
      }));

    return {
      data: {
        preferences,
        theoryDrafts,
        sqlDrafts,
        mistakeRecords,
        mockExamSessions,
        lessonProgress,
        attemptHistory,
      },
      revisions: {
        preferences: prefRevs,
        theoryDrafts: theoryRevs,
        sqlDrafts: sqlRevs,
        mistakeRecords: mistakeRevs,
        mockExamSessions: examRevs,
        lessonProgress: lessonRevs,
      },
    };
  }

  getBootstrap(): DataBootstrapResponse {
    if (this.schemaStatus === 'schema_too_new') {
      return {
        appIdentity: APP_IDENTITY,
        appVersion: APP_VERSION,
        runtimePlatform: process.platform,
        runtimeArch: process.arch,
        schemaVersion: this.schemaVersion,
        supportedSchemaVersion: this.supportedSchemaVersion,
        schemaStatus: 'schema_too_new',
        schemaMessage: this.schemaMessage,
        datasetEpoch: 'unsupported',
        dataDir: this.paths.dataDir,
        dbFilePath: this.paths.dbFilePath,
        backupsDir: this.paths.backupsDir,
        lastSavedAt: null,
        lastBackupAt: null,
        migrationReceipts: [],
        backupHistory: [],
        data: {
          preferences: {},
          theoryDrafts: {},
          sqlDrafts: {},
          mistakeRecords: {},
          mockExamSessions: [],
          lessonProgress: {},
          attemptHistory: [],
        },
        revisions: {
          preferences: {},
          theoryDrafts: {},
          sqlDrafts: {},
          mistakeRecords: {},
          mockExamSessions: {},
          lessonProgress: {},
        },
      };
    }

    const { data, revisions } = this.readSnapshotAndRevisions();
    const receipts: MigrationReceiptSummary[] = this.db
      .prepare('SELECT * FROM migration_receipts ORDER BY migrated_at DESC')
      .all()
      .map((r) => ({
        receiptId: String(r.receipt_id),
        sourceType: String(r.source_type) as MigrationReceiptSummary['sourceType'],
        sourceOrigin: String(r.source_origin),
        sourceDbName: String(r.source_db_name),
        recordsMigrated: safeJsonParse<Record<string, number>>(
          String(r.records_migrated_json ?? '{}'),
          {},
        ),
        migratedAt: Number(r.migrated_at ?? 0),
        verified: Number(r.verified ?? 0) === 1,
      }));

    const backupHistory: BackupHistoryEntry[] = this.db
      .prepare('SELECT * FROM backup_history ORDER BY created_at DESC LIMIT 20')
      .all()
      .map((r) => ({
        backupId: String(r.backup_id),
        kind: String(r.kind) as BackupHistoryEntry['kind'],
        fileName: String(r.file_name),
        fileSizeBytes: Number(r.file_size_bytes ?? 0),
        recordSummary: safeJsonParse<Record<string, number>>(
          String(r.record_summary_json ?? '{}'),
          {},
        ),
        createdAt: Number(r.created_at ?? 0),
      }));

    return {
      appIdentity: APP_IDENTITY,
      appVersion: APP_VERSION,
      runtimePlatform: process.platform,
      runtimeArch: process.arch,
      schemaVersion: this.schemaVersion,
      supportedSchemaVersion: this.supportedSchemaVersion,
      schemaStatus: 'ready',
      datasetEpoch: this.readMeta<string>('dataset_epoch', 'initial'),
      lastResetToken: this.readMeta<string | null>('last_reset_token', null),
      lastReplaceImportToken: this.readMeta<string | null>('last_replace_import_token', null),
      lastReplaceImportResult: this.readMeta<BackupImportResponse | null>(
        'last_replace_import_result',
        null,
      ),
      legacyMigrationBlocked:
        this.readMeta<number | null>('legacy_migration_blocked_since', null) !== null,
      dataDir: this.paths.dataDir,
      dbFilePath: this.paths.dbFilePath,
      backupsDir: this.paths.backupsDir,
      lastSavedAt: this.readMeta<number | null>('last_saved_at', null),
      lastBackupAt: this.readMeta<number | null>('last_backup_at', null),
      migrationReceipts: receipts,
      backupHistory,
      data,
      revisions,
    };
  }

  savePreference(
    key: string,
    value: unknown,
    expectedRevision?: number,
    force = false,
    expectedDatasetEpoch?: string,
    forceEpoch = false,
  ): SaveRecordResponse<{ key: string; value: unknown }> {
    return this.withImmediateTransaction(() => {
      const now = Date.now();
      const existing = this.db
        .prepare('SELECT key, value_json, revision FROM preferences WHERE key = ?')
        .get<{ key: string; value_json: string; revision: number }>(key);

      this.assertDatasetEpoch(expectedDatasetEpoch, forceEpoch, {
        entityType: 'preference',
        entityId: key,
        actualRevision: existing ? existing.revision : 0,
        serverItem: existing ? { key, value: safeJsonParse(existing.value_json, null) } : null,
      });

      if (existing && !force && expectedRevision !== undefined && existing.revision !== expectedRevision) {
        throw new RepoError(
          409,
          'REVISION_CONFLICT',
          `Cài đặt "${key}" đã được thay đổi ở một phiên khác.`,
          {
            entityType: 'preference',
            entityId: key,
            expectedRevision,
            actualRevision: existing.revision,
            serverItem: { key, value: safeJsonParse(existing.value_json, null) },
          },
        );
      }
      if (!existing && !force && expectedRevision !== undefined && expectedRevision > 0) {
        throw new RepoError(409, 'REVISION_CONFLICT', `Cài đặt "${key}" không còn khớp revision.`, {
          entityType: 'preference',
          entityId: key,
          expectedRevision,
          actualRevision: 0,
          serverItem: null,
        });
      }

      const nextRev = existing ? existing.revision + 1 : 1;
      this.db
        .prepare(
          `INSERT INTO preferences (key, value_json, revision, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, revision = excluded.revision, updated_at = excluded.updated_at`,
        )
        .run(key, JSON.stringify(value), nextRev, now);

      const datasetEpoch = this.touchLastSaved(now);
      return {
        status: 'saved',
        revision: nextRev,
        item: { key, value },
        savedAt: now,
        datasetEpoch,
      };
    });
  }

  saveTheoryDraft(
    draft: QuestionDraft,
    expectedRevision?: number,
    force = false,
    expectedDatasetEpoch?: string,
    forceEpoch = false,
  ): SaveRecordResponse<QuestionDraft> {
    return this.withImmediateTransaction(() => {
      const now = Date.now();
      const existing = this.db
        .prepare('SELECT * FROM theory_drafts WHERE question_id = ?')
        .get(draft.questionId);

      this.assertDatasetEpoch(expectedDatasetEpoch, forceEpoch, {
        entityType: 'theoryDraft',
        entityId: draft.questionId,
        actualRevision: existing ? Number(existing.revision ?? 1) : 0,
        serverItem: existing ? this.mapTheoryRow(existing).item : null,
      });

      if (existing && !force && expectedRevision !== undefined) {
        const actualRev = Number(existing.revision ?? 1);
        if (actualRev !== expectedRevision) {
          const mapped = this.mapTheoryRow(existing);
          throw new RepoError(
            409,
            'REVISION_CONFLICT',
            `Bài nháp câu "${draft.questionId}" đã được cập nhật từ trình duyệt khác.`,
            {
              entityType: 'theoryDraft',
              entityId: draft.questionId,
              expectedRevision,
              actualRevision: actualRev,
              serverItem: mapped.item,
            },
          );
        }
      }
      if (!existing && !force && expectedRevision !== undefined && expectedRevision > 0) {
        throw new RepoError(
          409,
          'REVISION_CONFLICT',
          `Bài nháp câu "${draft.questionId}" đã bị đặt lại ở nơi khác.`,
          {
            entityType: 'theoryDraft',
            entityId: draft.questionId,
            expectedRevision,
            actualRevision: 0,
            serverItem: null,
          },
        );
      }

      const nextRev = existing ? Number(existing.revision ?? 1) + 1 : 1;
      const updatedAt = Math.max(now, draft.updatedAt || now);

      this.db
        .prepare(
          `INSERT INTO theory_drafts (
            question_id, answer_input, scratchpad, chase_grid_json, tn_tg_td_json,
            self_checked_rubric_ids_json, self_assessment_status, dependent_source_input,
            revealed_hint_level, collapsed_hints_json, bookmarked,
            last_check_status, last_check_message, previous_check_json, revision, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(question_id) DO UPDATE SET
            answer_input = excluded.answer_input,
            scratchpad = excluded.scratchpad,
            chase_grid_json = excluded.chase_grid_json,
            tn_tg_td_json = excluded.tn_tg_td_json,
            self_checked_rubric_ids_json = excluded.self_checked_rubric_ids_json,
            self_assessment_status = excluded.self_assessment_status,
            dependent_source_input = excluded.dependent_source_input,
            revealed_hint_level = excluded.revealed_hint_level,
            collapsed_hints_json = excluded.collapsed_hints_json,
            bookmarked = excluded.bookmarked,
            last_check_status = excluded.last_check_status,
            last_check_message = excluded.last_check_message,
            previous_check_json = excluded.previous_check_json,
            revision = excluded.revision,
            updated_at = excluded.updated_at`,
        )
        .run(
          draft.questionId,
          draft.answerInput,
          draft.scratchpad,
          draft.chaseGrid ? JSON.stringify(draft.chaseGrid) : null,
          draft.tnTgTd ? JSON.stringify(draft.tnTgTd) : null,
          JSON.stringify(draft.selfCheckedRubricIds ?? []),
          draft.selfAssessmentStatus ?? null,
          draft.dependentSourceInput ?? null,
          draft.revealedHintLevel,
          JSON.stringify(draft.collapsedHints ?? { 1: false, 2: false, 3: false }),
          draft.bookmarked ? 1 : 0,
          draft.lastCheckStatus ?? null,
          draft.lastCheckMessage ?? null,
          draft.previousCheck ? JSON.stringify(draft.previousCheck) : null,
          nextRev,
          updatedAt,
        );

      const datasetEpoch = this.touchLastSaved(now);
      return {
        status: 'saved',
        revision: nextRev,
        item: { ...draft, updatedAt },
        savedAt: now,
        datasetEpoch,
      };
    });
  }

  saveSqlDraft(
    draft: SqlDraft,
    expectedRevision?: number,
    force = false,
    expectedDatasetEpoch?: string,
    forceEpoch = false,
  ): SaveRecordResponse<SqlDraft> {
    return this.withImmediateTransaction(() => {
      const now = Date.now();
      const existing = this.db
        .prepare('SELECT * FROM sql_drafts WHERE question_id = ?')
        .get(draft.questionId);

      this.assertDatasetEpoch(expectedDatasetEpoch, forceEpoch, {
        entityType: 'sqlDraft',
        entityId: draft.questionId,
        actualRevision: existing ? Number(existing.revision ?? 1) : 0,
        serverItem: existing ? this.mapSqlRow(existing).item : null,
      });

      if (existing && !force && expectedRevision !== undefined) {
        const actualRev = Number(existing.revision ?? 1);
        if (actualRev !== expectedRevision) {
          throw new RepoError(
            409,
            'REVISION_CONFLICT',
            `Bài nháp SQL "${draft.questionId}" đã được cập nhật từ trình duyệt khác.`,
            {
              entityType: 'sqlDraft',
              entityId: draft.questionId,
              expectedRevision,
              actualRevision: actualRev,
              serverItem: this.mapSqlRow(existing).item,
            },
          );
        }
      }
      if (!existing && !force && expectedRevision !== undefined && expectedRevision > 0) {
        throw new RepoError(409, 'REVISION_CONFLICT', `Bài nháp SQL "${draft.questionId}" đã bị đặt lại.`, {
          entityType: 'sqlDraft',
          entityId: draft.questionId,
          expectedRevision,
          actualRevision: 0,
          serverItem: null,
        });
      }

      const nextRev = existing ? Number(existing.revision ?? 1) + 1 : 1;
      const updatedAt = Math.max(now, draft.updatedAt || now);

      this.db
        .prepare(
          `INSERT INTO sql_drafts (
            question_id, code, uploaded_file_name, checked_rubric_ids_json, revision, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(question_id) DO UPDATE SET
            code = excluded.code,
            uploaded_file_name = excluded.uploaded_file_name,
            checked_rubric_ids_json = excluded.checked_rubric_ids_json,
            revision = excluded.revision,
            updated_at = excluded.updated_at`,
        )
        .run(
          draft.questionId,
          draft.code,
          draft.uploadedFileName ?? null,
          JSON.stringify(draft.checkedRubricIds ?? []),
          nextRev,
          updatedAt,
        );

      const datasetEpoch = this.touchLastSaved(now);
      return {
        status: 'saved',
        revision: nextRev,
        item: { ...draft, updatedAt },
        savedAt: now,
        datasetEpoch,
      };
    });
  }

  recordAttempt(req: RecordAttemptRequest): {
    attemptId: string;
    inserted: boolean;
    savedAt: number;
    datasetEpoch: string;
  } {
    return this.withImmediateTransaction(() => {
      const now = Date.now();
      this.assertDatasetEpoch(req.expectedDatasetEpoch, Boolean(req.forceEpoch), {
        entityType: 'attempt',
        entityId: req.attemptId ?? req.questionId,
      });
      const dedupeKey = buildAttemptDedupeKey(
        req.questionId,
        req.mode,
        req.checkedAt,
        req.answerInput,
        req.status,
      );
      const attemptId = req.attemptId || `att_${dedupeKey.slice(0, 24)}`;
      const res = this.db
        .prepare(
          `INSERT OR IGNORE INTO attempt_history (
            attempt_id, question_id, mode, session_id, answer_input, status, feedback,
            dependent_source_input, checked_at, created_at, dedupe_key
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          attemptId,
          req.questionId,
          req.mode,
          req.sessionId ?? null,
          req.answerInput,
          req.status,
          req.feedback,
          req.dependentSourceInput ?? null,
          req.checkedAt,
          now,
          dedupeKey,
        );
      const datasetEpoch = this.touchLastSaved(now);
      return {
        attemptId,
        inserted: Number(res.changes) > 0,
        savedAt: now,
        datasetEpoch,
      };
    });
  }

  recordMistakeAttempt(req: RecordMistakeRequest): SaveRecordResponse<MistakeRecord> {
    return this.withImmediateTransaction(() => {
      const now = Date.now();
      const existing = this.db
        .prepare('SELECT * FROM mistake_records WHERE question_id = ?')
        .get(req.questionId);
      const existingAll = existing ? this.readAllMistakes().records[req.questionId] : null;
      this.assertDatasetEpoch(req.expectedDatasetEpoch, Boolean(req.forceEpoch), {
        entityType: 'mistakeRecord',
        entityId: req.questionId,
        actualRevision: existing ? Number(existing.revision ?? 1) : 0,
        serverItem: existingAll,
      });

      if (!existing) {
        this.db
          .prepare(
            `INSERT INTO mistake_records (
              question_id, source_label, topic_ids_json, question_type, difficulty,
              submitted_answer, grading_feedback, wrong_count, last_wrong_at,
              review_status, personal_note, last_practiced_correct_at, revision, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 'unresolved', '', NULL, 1, ?)`,
          )
          .run(
            req.questionId,
            req.sourceLabel,
            JSON.stringify(req.topicIds),
            req.questionType,
            req.difficulty,
            req.submittedAnswer,
            req.gradingFeedback,
            req.timestamp,
            now,
          );
      }

      const dedupeKey = buildMistakeHistoryDedupeKey(
        req.questionId,
        req.context,
        req.timestamp,
        req.submittedAnswer,
        req.gradingFeedback,
      );
      const entryId = `mhe_${dedupeKey.slice(0, 24)}`;
      const insertHist = this.db
        .prepare(
          `INSERT OR IGNORE INTO mistake_history_entries (
            entry_id, question_id, answer, feedback, timestamp, context, dedupe_key
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          entryId,
          req.questionId,
          req.submittedAnswer,
          req.gradingFeedback,
          req.timestamp,
          req.context,
          dedupeKey,
        );

      let nextRev = existing ? Number(existing.revision ?? 1) : 1;
      if (existing && Number(insertHist.changes) > 0) {
        const countRow = this.db
          .prepare('SELECT COUNT(*) AS cnt FROM mistake_history_entries WHERE question_id = ?')
          .get<{ cnt: number }>(req.questionId);
        const totalHist = Number(countRow?.cnt ?? 1);
        const prevWrongCount = Number(existing.wrong_count ?? 0);
        const nextWrongCount = Math.max(prevWrongCount + 1, totalHist);
        const prevLastWrongAt = Number(existing.last_wrong_at ?? 0);
        const isLatest = req.timestamp >= prevLastWrongAt;
        const prevStatus = String(existing.review_status ?? 'unresolved');
        const nextStatus = prevStatus === 'reviewed' ? 'reviewing' : prevStatus;
        nextRev += 1;

        this.db
          .prepare(
            `UPDATE mistake_records SET
              submitted_answer = ?,
              grading_feedback = ?,
              wrong_count = ?,
              last_wrong_at = ?,
              review_status = ?,
              revision = ?,
              updated_at = ?
            WHERE question_id = ?`,
          )
          .run(
            isLatest ? req.submittedAnswer : String(existing.submitted_answer ?? ''),
            isLatest ? req.gradingFeedback : String(existing.grading_feedback ?? ''),
            nextWrongCount,
            Math.max(prevLastWrongAt, req.timestamp),
            nextStatus,
            nextRev,
            now,
            req.questionId,
          );
      }

      const datasetEpoch = this.touchLastSaved(now);
      const all = this.readAllMistakes();
      return {
        status: 'saved',
        revision: all.revisions[req.questionId] ?? nextRev,
        item: all.records[req.questionId],
        savedAt: now,
        datasetEpoch,
      };
    });
  }

  updateMistakeMeta(
    record: MistakeRecord,
    expectedRevision?: number,
    force = false,
    expectedDatasetEpoch?: string,
    forceEpoch = false,
  ): SaveRecordResponse<MistakeRecord> {
    return this.withImmediateTransaction(() => {
      const now = Date.now();
      const existing = this.db
        .prepare('SELECT * FROM mistake_records WHERE question_id = ?')
        .get(record.questionId);
      const existingAll = existing ? this.readAllMistakes() : null;

      this.assertDatasetEpoch(expectedDatasetEpoch, forceEpoch, {
        entityType: 'mistakeMeta',
        entityId: record.questionId,
        actualRevision: existing ? Number(existing.revision ?? 1) : 0,
        serverItem: existingAll ? existingAll.records[record.questionId] : null,
      });

      if (existing && !force && expectedRevision !== undefined) {
        const actualRev = Number(existing.revision ?? 1);
        if (actualRev !== expectedRevision) {
          throw new RepoError(
            409,
            'REVISION_CONFLICT',
            `Sổ tay lỗi sai cho câu "${record.questionId}" đã thay đổi trên trình duyệt khác.`,
            {
              entityType: 'mistakeMeta',
              entityId: record.questionId,
              expectedRevision,
              actualRevision: actualRev,
              serverItem: existingAll?.records[record.questionId] ?? null,
            },
          );
        }
      }
      if (!existing && !force && expectedRevision !== undefined && expectedRevision > 0) {
        throw new RepoError(
          409,
          'REVISION_CONFLICT',
          `Sổ tay lỗi sai cho câu "${record.questionId}" đã bị đặt lại ở nơi khác.`,
          {
            entityType: 'mistakeMeta',
            entityId: record.questionId,
            expectedRevision,
            actualRevision: 0,
            serverItem: null,
          },
        );
      }

      if (!existing) {
        this.db
          .prepare(
            `INSERT INTO mistake_records (
              question_id, source_label, topic_ids_json, question_type, difficulty,
              submitted_answer, grading_feedback, wrong_count, last_wrong_at,
              review_status, personal_note, last_practiced_correct_at, revision, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
          )
          .run(
            record.questionId,
            record.sourceLabel,
            JSON.stringify(record.topicIds),
            record.questionType,
            record.difficulty,
            record.submittedAnswer,
            record.gradingFeedback,
            Math.max(1, record.wrongCount),
            record.lastWrongAt,
            record.reviewStatus,
            record.personalNote,
            record.lastPracticedCorrectAt ?? null,
            now,
          );
      } else {
        const nextRev = Number(existing.revision ?? 1) + 1;
        this.db
          .prepare(
            `UPDATE mistake_records SET
              review_status = ?,
              personal_note = ?,
              last_practiced_correct_at = ?,
              revision = ?,
              updated_at = ?
            WHERE question_id = ?`,
          )
          .run(
            record.reviewStatus,
            record.personalNote,
            record.lastPracticedCorrectAt ??
              (typeof existing.last_practiced_correct_at === 'number'
                ? existing.last_practiced_correct_at
                : null),
            nextRev,
            now,
            record.questionId,
          );
      }

      for (const hist of record.wrongHistory ?? []) {
        const dedupeKey = buildMistakeHistoryDedupeKey(
          record.questionId,
          hist.context,
          hist.timestamp,
          hist.answer,
          hist.feedback,
        );
        this.db
          .prepare(
            `INSERT OR IGNORE INTO mistake_history_entries (
              entry_id, question_id, answer, feedback, timestamp, context, dedupe_key
            ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            `mhe_${dedupeKey.slice(0, 24)}`,
            record.questionId,
            hist.answer,
            hist.feedback,
            hist.timestamp,
            hist.context,
            dedupeKey,
          );
      }

      const datasetEpoch = this.touchLastSaved(now);
      const all = this.readAllMistakes();
      return {
        status: 'saved',
        revision: all.revisions[record.questionId] ?? 1,
        item: all.records[record.questionId],
        savedAt: now,
        datasetEpoch,
      };
    });
  }

  saveLessonProgress(
    record: LessonProgressRecord,
    expectedRevision?: number,
    force = false,
    expectedDatasetEpoch?: string,
    forceEpoch = false,
  ): SaveRecordResponse<LessonProgressRecord> {
    return this.withImmediateTransaction(() => {
      const now = Date.now();
      const existing = this.db
        .prepare('SELECT * FROM lesson_progress WHERE article_id = ?')
        .get(record.articleId);

      this.assertDatasetEpoch(expectedDatasetEpoch, forceEpoch, {
        entityType: 'lessonProgress',
        entityId: record.articleId,
        actualRevision: existing ? Number(existing.revision ?? 1) : 0,
        serverItem: existing ? this.mapLessonRow(existing).item : null,
      });

      if (existing && !force && expectedRevision !== undefined) {
        const actualRev = Number(existing.revision ?? 1);
        if (actualRev !== expectedRevision) {
          throw new RepoError(
            409,
            'REVISION_CONFLICT',
            `Tiến độ bài học "${record.articleId}" đã thay đổi trên trình duyệt khác.`,
            {
              entityType: 'lessonProgress',
              entityId: record.articleId,
              expectedRevision,
              actualRevision: actualRev,
              serverItem: this.mapLessonRow(existing).item,
            },
          );
        }
      }
      if (!existing && !force && expectedRevision !== undefined && expectedRevision > 0) {
        throw new RepoError(
          409,
          'REVISION_CONFLICT',
          `Tiến độ bài học "${record.articleId}" đã bị đặt lại.`,
          {
            entityType: 'lessonProgress',
            entityId: record.articleId,
            expectedRevision,
            actualRevision: 0,
            serverItem: null,
          },
        );
      }

      const nextRev = existing ? Number(existing.revision ?? 1) + 1 : 1;
      const openedAt = existing
        ? Math.min(Number(existing.opened_at ?? record.openedAt), record.openedAt)
        : record.openedAt;

      this.db
        .prepare(
          `INSERT INTO lesson_progress (article_id, opened_at, marked_read_at, revision, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(article_id) DO UPDATE SET
             opened_at = excluded.opened_at,
             marked_read_at = excluded.marked_read_at,
             revision = excluded.revision,
             updated_at = excluded.updated_at`,
        )
        .run(record.articleId, openedAt, record.markedReadAt ?? null, nextRev, now);

      const datasetEpoch = this.touchLastSaved(now);
      return {
        status: 'saved',
        revision: nextRev,
        item: {
          articleId: record.articleId,
          openedAt,
          markedReadAt: record.markedReadAt,
        },
        savedAt: now,
        datasetEpoch,
      };
    });
  }

  saveMockExamSession(
    session: MockExamSession,
    clientId: string,
    expectedRevision?: number,
    force = false,
    expectedDatasetEpoch?: string,
    forceEpoch = false,
  ): SaveRecordResponse<MockExamSession> {
    return this.withImmediateTransaction(() => {
      const now = Date.now();
      const existing = this.db
        .prepare('SELECT * FROM mock_exam_sessions WHERE session_id = ?')
        .get(session.sessionId);

      this.assertDatasetEpoch(expectedDatasetEpoch, forceEpoch, {
        entityType: 'mockExam',
        entityId: session.sessionId,
        actualRevision: existing ? Number(existing.revision ?? 1) : 0,
        serverItem: existing ? this.mapMockExamRow(existing).item : null,
      });

      const activeRow = this.readActiveInProgressSessionRow();

      if (!existing) {
        if (session.status === 'in_progress' && activeRow) {
          throw new RepoError(
            409,
            'ACTIVE_EXAM_CONFLICT',
            'Đang có một phiên thi thử khác chưa nộp trên máy này. Không thể tạo thêm phiên thi thứ hai cùng lúc.',
            { activeSessionId: activeRow.session_id },
          );
        }
        const owner = session.status === 'in_progress' ? clientId : null;
        this.db
          .prepare(
            `INSERT INTO mock_exam_sessions (
              session_id, exam_id, exam_title, is_synthetic, status, duration_minutes,
              started_at, deadline_at, submitted_at, active_question_id,
              flagged_question_ids_json, answers_json, chase_grids_json, scratchpads_json,
              self_checked_rubrics_json, self_assessments_json, snapshot_json,
              owner_client_id, revision, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
          )
          .run(
            session.sessionId,
            session.examId,
            session.examTitle,
            session.isSynthetic ? 1 : 0,
            session.status,
            session.durationMinutes,
            session.startedAt,
            session.deadlineAt,
            session.submittedAt ?? null,
            session.activeQuestionId,
            JSON.stringify(session.flaggedQuestionIds ?? []),
            JSON.stringify(session.answers ?? {}),
            JSON.stringify(session.chaseGrids ?? {}),
            JSON.stringify(session.scratchpads ?? {}),
            JSON.stringify(session.selfCheckedRubrics ?? {}),
            JSON.stringify(session.selfAssessments ?? {}),
            session.snapshot ? JSON.stringify(session.snapshot) : null,
            owner,
            now,
          );
        const datasetEpoch = this.touchLastSaved(now);
        const savedRow = this.db
          .prepare('SELECT * FROM mock_exam_sessions WHERE session_id = ?')
          .get(session.sessionId)!;
        return {
          status: 'saved',
          revision: 1,
          item: this.mapMockExamRow(savedRow).item,
          savedAt: now,
          datasetEpoch,
        };
      }

      const actualRev = Number(existing.revision ?? 1);
      if (!force && expectedRevision !== undefined && actualRev !== expectedRevision) {
        throw new RepoError(
          409,
          'REVISION_CONFLICT',
          'Phiên thi thử đã được cập nhật từ một tab hoặc trình duyệt khác.',
          {
            entityType: 'mockExam',
            entityId: session.sessionId,
            expectedRevision,
            actualRevision: actualRev,
            serverItem: this.mapMockExamRow(existing).item,
          },
        );
      }

      const existingStatus = String(existing.status);
      if (existingStatus === 'submitted' && session.status === 'in_progress') {
        throw new RepoError(
          409,
          'EXAM_ALREADY_SUBMITTED',
          'Không thể mở lại phiên thi đã nộp thành phiên đang thi.',
        );
      }

      const existingOwner =
        typeof existing.owner_client_id === 'string' && existing.owner_client_id
          ? existing.owner_client_id
          : null;
      if (
        existingStatus === 'in_progress' &&
        existingOwner &&
        existingOwner !== clientId &&
        !force
      ) {
        throw new RepoError(
          409,
          'ACTIVE_EXAM_LOCKED_BY_OTHER_BROWSER',
          'Phiên thi thử hiện đang được giữ bởi trình duyệt khác trên cùng máy. Hãy chuyển quyền phiên thi trước khi chỉnh sửa.',
          { ownerClientId: existingOwner },
        );
      }

      if (
        session.status === 'in_progress' &&
        activeRow &&
        activeRow.session_id !== session.sessionId
      ) {
        throw new RepoError(
          409,
          'ACTIVE_EXAM_CONFLICT',
          'Đã tồn tại phiên thi thử khác đang mở.',
        );
      }

      // Immutable started_at & deadline_at once created (timer cannot be reset!)
      const immutableStartedAt = Number(existing.started_at);
      const immutableDeadlineAt = Number(existing.deadline_at);
      const immutableSubmittedAt =
        existingStatus === 'submitted'
          ? Number(existing.submitted_at ?? now)
          : session.status === 'submitted'
            ? session.submittedAt ?? now
            : null;
      const immutableSnapshotJson =
        existingStatus === 'submitted' && existing.snapshot_json
          ? String(existing.snapshot_json)
          : session.snapshot
            ? JSON.stringify(session.snapshot)
            : null;
      const nextOwner =
        session.status === 'in_progress' ? existingOwner ?? clientId : existingOwner;
      const nextRev = actualRev + 1;

      this.db
        .prepare(
          `UPDATE mock_exam_sessions SET
            status = ?,
            submitted_at = ?,
            active_question_id = ?,
            flagged_question_ids_json = ?,
            answers_json = ?,
            chase_grids_json = ?,
            scratchpads_json = ?,
            self_checked_rubrics_json = ?,
            self_assessments_json = ?,
            snapshot_json = ?,
            owner_client_id = ?,
            revision = ?,
            updated_at = ?
          WHERE session_id = ?`,
        )
        .run(
          session.status,
          immutableSubmittedAt,
          session.activeQuestionId,
          JSON.stringify(session.flaggedQuestionIds ?? []),
          existingStatus === 'submitted'
            ? String(existing.answers_json)
            : JSON.stringify(session.answers ?? {}),
          existingStatus === 'submitted'
            ? String(existing.chase_grids_json)
            : JSON.stringify(session.chaseGrids ?? {}),
          existingStatus === 'submitted'
            ? String(existing.scratchpads_json)
            : JSON.stringify(session.scratchpads ?? {}),
          existingStatus === 'submitted'
            ? String(existing.self_checked_rubrics_json)
            : JSON.stringify(session.selfCheckedRubrics ?? {}),
          JSON.stringify(session.selfAssessments ?? {}),
          immutableSnapshotJson,
          nextOwner,
          nextRev,
          now,
          session.sessionId,
        );

      const datasetEpoch = this.touchLastSaved(now);
      const updatedRow = this.db
        .prepare('SELECT * FROM mock_exam_sessions WHERE session_id = ?')
        .get(session.sessionId)!;
      const mapped = this.mapMockExamRow(updatedRow);
      mapped.item.startedAt = immutableStartedAt;
      mapped.item.deadlineAt = immutableDeadlineAt;

      return {
        status: 'saved',
        revision: nextRev,
        item: mapped.item,
        savedAt: now,
        datasetEpoch,
      };
    });
  }

  claimMockExamSession(
    sessionId: string,
    clientId: string,
    expectedRevision?: number,
    expectedDatasetEpoch?: string,
    forceEpoch = false,
  ): SaveRecordResponse<MockExamSession> {
    return this.withImmediateTransaction(() => {
      const now = Date.now();
      const existing = this.db
        .prepare('SELECT * FROM mock_exam_sessions WHERE session_id = ?')
        .get(sessionId);
      this.assertDatasetEpoch(expectedDatasetEpoch, forceEpoch, {
        entityType: 'mockExam',
        entityId: sessionId,
        actualRevision: existing ? Number(existing.revision ?? 1) : 0,
        serverItem: existing ? this.mapMockExamRow(existing).item : null,
      });
      if (!existing) {
        throw new RepoError(404, 'EXAM_NOT_FOUND', 'Không tìm thấy phiên thi thử.');
      }
      if (String(existing.status) !== 'in_progress') {
        throw new RepoError(409, 'EXAM_NOT_IN_PROGRESS', 'Phiên thi thử đã kết thúc.');
      }
      const actualRev = Number(existing.revision ?? 1);
      if (expectedRevision !== undefined && actualRev !== expectedRevision) {
        throw new RepoError(409, 'REVISION_CONFLICT', 'Trạng thái phiên thi vừa thay đổi.', {
          entityType: 'mockExam',
          entityId: sessionId,
          expectedRevision,
          actualRevision: actualRev,
          serverItem: this.mapMockExamRow(existing).item,
        });
      }
      const nextRev = actualRev + 1;
      this.db
        .prepare(
          `UPDATE mock_exam_sessions SET owner_client_id = ?, revision = ?, updated_at = ? WHERE session_id = ?`,
        )
        .run(clientId, nextRev, now, sessionId);
      const datasetEpoch = this.touchLastSaved(now);
      const updated = this.db
        .prepare('SELECT * FROM mock_exam_sessions WHERE session_id = ?')
        .get(sessionId)!;
      return {
        status: 'saved',
        revision: nextRev,
        item: this.mapMockExamRow(updated).item,
        savedAt: now,
        datasetEpoch,
      };
    });
  }

  private countTotalUserRecords(): number {
    const tables = [
      'preferences',
      'theory_drafts',
      'sql_drafts',
      'mistake_records',
      'lesson_progress',
      'mock_exam_sessions',
    ];
    let total = 0;
    for (const t of tables) {
      const row = this.db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get<{ c: number }>();
      total += Number(row?.c ?? 0);
    }
    return total;
  }

  async migrateFromIndexedDb(
    req: IndexedDbMigrationRequest,
  ): Promise<IndexedDbMigrationResponse> {
    this.assertWritable();
    const receiptId = `idb:${req.sourceOrigin}:${req.sourceDbName}:${req.payloadHash}`;

    const existingReceipt = this.db
      .prepare('SELECT * FROM migration_receipts WHERE receipt_id = ? AND verified = 1')
      .get(receiptId);

    if (existingReceipt) {
      return {
        verified: true,
        alreadyMigrated: true,
        receiptId,
        migratedAt: Number(existingReceipt.migrated_at ?? Date.now()),
        counts: { inserted: {}, merged: {}, skipped: {} },
        warnings: [],
        datasetEpoch: this.readMeta<string>('dataset_epoch', 'initial'),
      };
    }

    const legacyBlockedSince = this.readMeta<number | null>('legacy_migration_blocked_since', null);
    if (legacyBlockedSince !== null) {
      throw new RepoError(
        409,
        'LEGACY_MIGRATION_BLOCKED',
        'Kho dữ liệu SQLite đã được đặt lại hoặc khôi phục từ bản sao lưu; dữ liệu IndexedDB cũ sẽ không tự động ghi đè hoặc hồi sinh dữ liệu đã xóa.',
        {
          blockedSince: legacyBlockedSince,
          datasetEpoch: this.readMeta<string>('dataset_epoch', 'initial'),
        },
      );
    }

    let backupCreated: string | undefined;
    if (this.countTotalUserRecords() > 0) {
      const bak = await createConsistentSqliteBackup(
        this.db,
        this.paths.backupsDir,
        'pre-idb-migration',
        this.paths.platform,
      );
      backupCreated = bak.fileName;
    }

    return this.withImmediateTransaction(() => {
      const now = Date.now();
      if (backupCreated) {
        const bakSize = fs.statSync(path.join(this.paths.backupsDir, backupCreated)).size;
        this.db
          .prepare(
            `INSERT INTO backup_history (backup_id, kind, file_name, file_size_bytes, record_summary_json, created_at)
             VALUES (?, 'pre_migration', ?, ?, ?, ?)`,
          )
          .run(`bak_${crypto.randomUUID().slice(0, 16)}`, backupCreated, bakSize, JSON.stringify({}), now);
      }

      const inserted: Record<string, number> = {
        preferences: 0,
        theoryDrafts: 0,
        sqlDrafts: 0,
        mistakeRecords: 0,
        mistakeHistoryEntries: 0,
        lessonProgress: 0,
        mockExamSessions: 0,
        attemptHistory: 0,
      };
      const merged: Record<string, number> = {
        theoryDrafts: 0,
        sqlDrafts: 0,
        mistakeRecords: 0,
        lessonProgress: 0,
        mockExamSessions: 0,
      };
      const skipped: Record<string, number> = {
        preferences: 0,
        theoryDrafts: 0,
        sqlDrafts: 0,
        lessonProgress: 0,
        mockExamSessions: 0,
      };
      const warnings: string[] = [];

      const prefs: Record<string, unknown> = { ...(req.preferences ?? {}) };
      if (prefs.theme === undefined && req.localStorageTheme) {
        prefs.theme = req.localStorageTheme;
      }

      for (const [key, val] of Object.entries(prefs)) {
        if (val === undefined) continue;
        const existingPref = this.db
          .prepare('SELECT key FROM preferences WHERE key = ?')
          .get(key);
        if (!existingPref) {
          this.db
            .prepare(
              `INSERT INTO preferences (key, value_json, revision, updated_at) VALUES (?, ?, 1, ?)`,
            )
            .run(key, JSON.stringify(val), now);
          inserted.preferences += 1;
        } else {
          skipped.preferences += 1;
        }
      }

      for (const draft of req.theoryDrafts ?? []) {
        const existing = this.db
          .prepare('SELECT revision, updated_at FROM theory_drafts WHERE question_id = ?')
          .get<{ revision: number; updated_at: number }>(draft.questionId);
        if (!existing) {
          this.db
            .prepare(
              `INSERT INTO theory_drafts (
                question_id, answer_input, scratchpad, chase_grid_json, tn_tg_td_json,
                self_checked_rubric_ids_json, self_assessment_status, dependent_source_input,
                revealed_hint_level, collapsed_hints_json, bookmarked,
                last_check_status, last_check_message, previous_check_json, revision, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
            )
            .run(
              draft.questionId,
              draft.answerInput,
              draft.scratchpad ?? '',
              draft.chaseGrid ? JSON.stringify(draft.chaseGrid) : null,
              draft.tnTgTd ? JSON.stringify(draft.tnTgTd) : null,
              JSON.stringify(draft.selfCheckedRubricIds ?? []),
              draft.selfAssessmentStatus ?? null,
              draft.dependentSourceInput ?? null,
              draft.revealedHintLevel ?? 0,
              JSON.stringify(draft.collapsedHints ?? { 1: false, 2: false, 3: false }),
              draft.bookmarked ? 1 : 0,
              draft.lastCheckStatus ?? null,
              draft.lastCheckMessage ?? null,
              draft.previousCheck ? JSON.stringify(draft.previousCheck) : null,
              draft.updatedAt,
            );
          inserted.theoryDrafts += 1;
        } else if (draft.updatedAt > existing.updated_at) {
          this.db
            .prepare(
              `UPDATE theory_drafts SET
                answer_input = ?, scratchpad = ?, chase_grid_json = ?, tn_tg_td_json = ?,
                self_checked_rubric_ids_json = ?, self_assessment_status = ?, dependent_source_input = ?,
                revealed_hint_level = ?, collapsed_hints_json = ?, bookmarked = ?,
                last_check_status = ?, last_check_message = ?, previous_check_json = ?,
                revision = ?, updated_at = ?
              WHERE question_id = ?`,
            )
            .run(
              draft.answerInput,
              draft.scratchpad ?? '',
              draft.chaseGrid ? JSON.stringify(draft.chaseGrid) : null,
              draft.tnTgTd ? JSON.stringify(draft.tnTgTd) : null,
              JSON.stringify(draft.selfCheckedRubricIds ?? []),
              draft.selfAssessmentStatus ?? null,
              draft.dependentSourceInput ?? null,
              draft.revealedHintLevel ?? 0,
              JSON.stringify(draft.collapsedHints ?? { 1: false, 2: false, 3: false }),
              draft.bookmarked ? 1 : 0,
              draft.lastCheckStatus ?? null,
              draft.lastCheckMessage ?? null,
              draft.previousCheck ? JSON.stringify(draft.previousCheck) : null,
              existing.revision + 1,
              draft.updatedAt,
              draft.questionId,
            );
          merged.theoryDrafts += 1;
        } else {
          skipped.theoryDrafts += 1;
        }

        if (draft.previousCheck && typeof draft.previousCheck.checkedAt === 'number') {
          const dedupeKey = buildAttemptDedupeKey(
            draft.questionId,
            'practice',
            draft.previousCheck.checkedAt,
            draft.previousCheck.answerInput,
            draft.previousCheck.status,
          );
          const attRes = this.db
            .prepare(
              `INSERT OR IGNORE INTO attempt_history (
                attempt_id, question_id, mode, session_id, answer_input, status, feedback,
                dependent_source_input, checked_at, created_at, dedupe_key
              ) VALUES (?, ?, 'practice', NULL, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              `att_${dedupeKey.slice(0, 24)}`,
              draft.questionId,
              draft.previousCheck.answerInput,
              draft.previousCheck.status,
              draft.previousCheck.message,
              draft.dependentSourceInput ?? null,
              draft.previousCheck.checkedAt,
              now,
              dedupeKey,
            );
          if (Number(attRes.changes) > 0) {
            inserted.attemptHistory += 1;
          }
        }
      }

      for (const sqlDraft of req.sqlDrafts ?? []) {
        const existing = this.db
          .prepare('SELECT revision, updated_at FROM sql_drafts WHERE question_id = ?')
          .get<{ revision: number; updated_at: number }>(sqlDraft.questionId);
        if (!existing) {
          this.db
            .prepare(
              `INSERT INTO sql_drafts (
                question_id, code, uploaded_file_name, checked_rubric_ids_json, revision, updated_at
              ) VALUES (?, ?, ?, ?, 1, ?)`,
            )
            .run(
              sqlDraft.questionId,
              sqlDraft.code,
              sqlDraft.uploadedFileName ?? null,
              JSON.stringify(sqlDraft.checkedRubricIds ?? []),
              sqlDraft.updatedAt,
            );
          inserted.sqlDrafts += 1;
        } else if (sqlDraft.updatedAt > existing.updated_at) {
          this.db
            .prepare(
              `UPDATE sql_drafts SET
                code = ?, uploaded_file_name = ?, checked_rubric_ids_json = ?, revision = ?, updated_at = ?
              WHERE question_id = ?`,
            )
            .run(
              sqlDraft.code,
              sqlDraft.uploadedFileName ?? null,
              JSON.stringify(sqlDraft.checkedRubricIds ?? []),
              existing.revision + 1,
              sqlDraft.updatedAt,
              sqlDraft.questionId,
            );
          merged.sqlDrafts += 1;
        } else {
          skipped.sqlDrafts += 1;
        }
      }

      for (const rec of req.mistakeRecords ?? []) {
        const existing = this.db
          .prepare('SELECT * FROM mistake_records WHERE question_id = ?')
          .get(rec.questionId);

        if (!existing) {
          this.db
            .prepare(
              `INSERT INTO mistake_records (
                question_id, source_label, topic_ids_json, question_type, difficulty,
                submitted_answer, grading_feedback, wrong_count, last_wrong_at,
                review_status, personal_note, last_practiced_correct_at, revision, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
            )
            .run(
              rec.questionId,
              rec.sourceLabel,
              JSON.stringify(rec.topicIds ?? []),
              rec.questionType,
              rec.difficulty ?? 'exam',
              rec.submittedAnswer,
              rec.gradingFeedback,
              Math.max(1, rec.wrongCount ?? 1),
              rec.lastWrongAt,
              rec.reviewStatus ?? 'unresolved',
              rec.personalNote ?? '',
              rec.lastPracticedCorrectAt ?? null,
              rec.lastWrongAt || now,
            );
          inserted.mistakeRecords += 1;
        }

        let newlyInsertedEntries = 0;
        for (const h of rec.wrongHistory ?? []) {
          const dedupeKey = buildMistakeHistoryDedupeKey(
            rec.questionId,
            h.context,
            h.timestamp,
            h.answer,
            h.feedback,
          );
          const hRes = this.db
            .prepare(
              `INSERT OR IGNORE INTO mistake_history_entries (
                entry_id, question_id, answer, feedback, timestamp, context, dedupe_key
              ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              `mhe_${dedupeKey.slice(0, 24)}`,
              rec.questionId,
              h.answer,
              h.feedback,
              h.timestamp,
              h.context,
              dedupeKey,
            );
          if (Number(hRes.changes) > 0) {
            inserted.mistakeHistoryEntries += 1;
            newlyInsertedEntries += 1;
          }
        }

        if (existing) {
          const cntRow = this.db
            .prepare('SELECT COUNT(*) AS cnt FROM mistake_history_entries WHERE question_id = ?')
            .get<{ cnt: number }>(rec.questionId);
          const mergedWrongCount = Math.max(
            Number(existing.wrong_count ?? 0),
            Number(rec.wrongCount ?? 0),
            Number(cntRow?.cnt ?? 0),
          );
          const existingNote = String(existing.personal_note ?? '');
          const nextNote = existingNote.trim() ? existingNote : (rec.personalNote ?? '');
          const nextCorrectAt =
            Math.max(
              Number(existing.last_practiced_correct_at ?? 0),
              Number(rec.lastPracticedCorrectAt ?? 0),
            ) || null;
          const nextLastWrong = Math.max(Number(existing.last_wrong_at ?? 0), rec.lastWrongAt);
          if (newlyInsertedEntries > 0 || nextNote !== existingNote || nextCorrectAt !== existing.last_practiced_correct_at) {
            this.db
              .prepare(
                `UPDATE mistake_records SET
                  wrong_count = ?, last_wrong_at = ?, personal_note = ?,
                  last_practiced_correct_at = ?, revision = revision + 1, updated_at = ?
                WHERE question_id = ?`,
              )
              .run(mergedWrongCount, nextLastWrong, nextNote, nextCorrectAt, now, rec.questionId);
            merged.mistakeRecords += 1;
          }
        }
      }

      for (const lp of req.lessonProgress ?? []) {
        const existing = this.db
          .prepare('SELECT * FROM lesson_progress WHERE article_id = ?')
          .get(lp.articleId);
        if (!existing) {
          this.db
            .prepare(
              `INSERT INTO lesson_progress (article_id, opened_at, marked_read_at, revision, updated_at)
               VALUES (?, ?, ?, 1, ?)`,
            )
            .run(lp.articleId, lp.openedAt, lp.markedReadAt ?? null, lp.markedReadAt ?? lp.openedAt);
          inserted.lessonProgress += 1;
        } else {
          const minOpened = Math.min(Number(existing.opened_at ?? lp.openedAt), lp.openedAt);
          const existingRead =
            typeof existing.marked_read_at === 'number' ? Number(existing.marked_read_at) : null;
          const existingUpdated = Number(existing.updated_at ?? 0);
          const incomingUpdated = lp.markedReadAt ?? lp.openedAt;
          const nextRead =
            existingRead !== null
              ? existingRead
              : existingUpdated > incomingUpdated
                ? null
                : lp.markedReadAt ?? null;
          if (minOpened !== Number(existing.opened_at) || nextRead !== existingRead) {
            this.db
              .prepare(
                `UPDATE lesson_progress SET opened_at = ?, marked_read_at = ?, revision = revision + 1, updated_at = ? WHERE article_id = ?`,
              )
              .run(minOpened, nextRead, now, lp.articleId);
            merged.lessonProgress += 1;
          } else {
            skipped.lessonProgress += 1;
          }
        }
      }

      const activeRow = this.readActiveInProgressSessionRow();
      let activeIdInDb = activeRow?.session_id ?? null;

      for (const session of req.mockExamSessions ?? []) {
        const existing = this.db
          .prepare('SELECT * FROM mock_exam_sessions WHERE session_id = ?')
          .get(session.sessionId);

        if (!existing) {
          if (session.status === 'in_progress' && activeIdInDb && activeIdInDb !== session.sessionId) {
            skipped.mockExamSessions += 1;
            warnings.push(
              `Đã giữ nguyên phiên thi thử đang mở trong SQLite (${activeIdInDb}); bỏ qua phiên đang mở cũ từ IndexedDB (${session.sessionId}).`,
            );
            continue;
          }
          this.db
            .prepare(
              `INSERT INTO mock_exam_sessions (
                session_id, exam_id, exam_title, is_synthetic, status, duration_minutes,
                started_at, deadline_at, submitted_at, active_question_id,
                flagged_question_ids_json, answers_json, chase_grids_json, scratchpads_json,
                self_checked_rubrics_json, self_assessments_json, snapshot_json,
                owner_client_id, revision, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, ?)`,
            )
            .run(
              session.sessionId,
              session.examId,
              session.examTitle,
              session.isSynthetic ? 1 : 0,
              session.status,
              session.durationMinutes,
              session.startedAt,
              session.deadlineAt,
              session.submittedAt ?? null,
              session.activeQuestionId,
              JSON.stringify(session.flaggedQuestionIds ?? []),
              JSON.stringify(session.answers ?? {}),
              JSON.stringify(session.chaseGrids ?? {}),
              JSON.stringify(session.scratchpads ?? {}),
              JSON.stringify(session.selfCheckedRubrics ?? {}),
              JSON.stringify(session.selfAssessments ?? {}),
              session.snapshot ? JSON.stringify(session.snapshot) : null,
              session.submittedAt ?? session.startedAt,
            );
          inserted.mockExamSessions += 1;
          if (session.status === 'in_progress') {
            activeIdInDb = session.sessionId;
          }
        } else {
          // Merge missing selfAssessments on submitted session without duplicating or resetting timer
          const curAssess = safeJsonParse<Record<string, 'passed' | 'needs_review'>>(
            String(existing.self_assessments_json ?? '{}'),
            {},
          );
          let changed = false;
          for (const [qid, val] of Object.entries(session.selfAssessments ?? {})) {
            if (!curAssess[qid]) {
              curAssess[qid] = val;
              changed = true;
            }
          }
          if (changed) {
            this.db
              .prepare(
                `UPDATE mock_exam_sessions SET self_assessments_json = ?, revision = revision + 1, updated_at = ? WHERE session_id = ?`,
              )
              .run(JSON.stringify(curAssess), now, session.sessionId);
            merged.mockExamSessions += 1;
          } else {
            skipped.mockExamSessions += 1;
          }
        }
      }

      // Verify committed totals inside transaction before writing receipt
      const receiptCounts = {
        preferences: inserted.preferences,
        theoryDrafts: inserted.theoryDrafts + merged.theoryDrafts,
        sqlDrafts: inserted.sqlDrafts + merged.sqlDrafts,
        mistakeRecords: inserted.mistakeRecords + merged.mistakeRecords,
        lessonProgress: inserted.lessonProgress + merged.lessonProgress,
        mockExamSessions: inserted.mockExamSessions + merged.mockExamSessions,
        attemptHistory: inserted.attemptHistory,
      };

      this.db
        .prepare(
          `INSERT INTO migration_receipts (
            receipt_id, source_type, source_origin, source_db_name, records_migrated_json, migrated_at, verified
          ) VALUES (?, ?, ?, ?, ?, ?, 1)`,
        )
        .run(
          receiptId,
          req.sourceSchemaVersion === 1 ? 'indexeddb_v1' : 'indexeddb_v2',
          req.sourceOrigin,
          req.sourceDbName,
          JSON.stringify(receiptCounts),
          now,
        );

      const datasetEpoch = this.touchLastSaved(now);
      return {
        verified: true,
        alreadyMigrated: false,
        receiptId,
        migratedAt: now,
        counts: { inserted, merged, skipped },
        warnings,
        backupCreated,
        datasetEpoch,
      };
    });
  }

  exportBackup(): BackupExportResponse {
    const now = Date.now();
    const { data } = this.readSnapshotAndRevisions();
    const payload: BackupDataPayload = {
      preferences: data.preferences,
      theoryDrafts: Object.values(data.theoryDrafts).sort((a, b) =>
        a.questionId.localeCompare(b.questionId),
      ),
      sqlDrafts: Object.values(data.sqlDrafts).sort((a, b) =>
        a.questionId.localeCompare(b.questionId),
      ),
      attemptHistory: [...data.attemptHistory].sort((a, b) =>
        a.attemptId.localeCompare(b.attemptId),
      ),
      mistakeRecords: Object.values(data.mistakeRecords).sort((a, b) =>
        a.questionId.localeCompare(b.questionId),
      ),
      lessonProgress: Object.values(data.lessonProgress).sort((a, b) =>
        a.articleId.localeCompare(b.articleId),
      ),
      mockExamSessions: [...data.mockExamSessions].sort((a, b) =>
        a.sessionId.localeCompare(b.sessionId),
      ),
    };

    const envelope = buildBackupEnvelope(payload, now);
    const serialized = JSON.stringify(envelope, null, 2);
    const dateStamp = new Date(now).toISOString().slice(0, 10);
    const downloadFileName = `db-studio-backup-${dateStamp}.dbstudio`;
    const internalBackupName = `manual-export-${formatBackupTimestamp(new Date(now))}.dbstudio`;

    if (this.schemaStatus === 'ready') {
      if (!fs.existsSync(this.paths.backupsDir)) {
        fs.mkdirSync(this.paths.backupsDir, { recursive: true, mode: 0o700 });
      }
      const backupPath = path.join(this.paths.backupsDir, internalBackupName);
      fs.writeFileSync(backupPath, serialized, { encoding: 'utf8', mode: 0o600 });
      ensurePrivatePermissions(backupPath, 0o600, this.paths.platform);
      pruneBackupsByPrefix(this.paths.backupsDir, 'manual-export', '.dbstudio', AUTO_BACKUP_RETENTION);

      this.withImmediateTransaction(() => {
        this.writeMeta('last_backup_at', now, now);
        this.db
          .prepare(
            `INSERT INTO backup_history (backup_id, kind, file_name, file_size_bytes, record_summary_json, created_at)
             VALUES (?, 'manual_export', ?, ?, ?, ?)`,
          )
          .run(
            `bak_${crypto.randomUUID().slice(0, 16)}`,
            internalBackupName,
            Buffer.byteLength(serialized, 'utf8'),
            JSON.stringify(envelope.recordSummary),
            now,
          );
      });
    }

    return {
      fileName: downloadFileName,
      envelope,
      savedBackupFile: internalBackupName,
      lastBackupAt: now,
    };
  }

  previewBackup(
    rawEnvelope: unknown,
    knownIds?: {
      theoryQuestionIds?: string[];
      sqlQuestionIds?: string[];
      lessonArticleIds?: string[];
    },
  ): BackupPreviewResponse {
    const envelope = validateBackupEnvelope(rawEnvelope);
    const activeExam = this.readActiveInProgressSessionRow();

    const knownTheory = new Set(knownIds?.theoryQuestionIds ?? []);
    const knownSql = new Set(knownIds?.sqlQuestionIds ?? []);
    const knownLessons = new Set(knownIds?.lessonArticleIds ?? []);

    const unknownTheory = new Set<string>();
    if (knownTheory.size > 0) {
      for (const d of envelope.data.theoryDrafts) {
        if (!knownTheory.has(d.questionId)) unknownTheory.add(d.questionId);
      }
      for (const m of envelope.data.mistakeRecords) {
        if (!knownTheory.has(m.questionId)) unknownTheory.add(m.questionId);
      }
      for (const a of envelope.data.attemptHistory) {
        if (a.mode !== 'sql_practice' && !knownTheory.has(a.questionId)) {
          unknownTheory.add(a.questionId);
        }
      }
    }

    const unknownSql = new Set<string>();
    if (knownSql.size > 0) {
      for (const s of envelope.data.sqlDrafts) {
        if (!knownSql.has(s.questionId)) unknownSql.add(s.questionId);
      }
    }

    const unknownLessons = new Set<string>();
    if (knownLessons.size > 0) {
      for (const l of envelope.data.lessonProgress) {
        if (!knownLessons.has(l.articleId)) unknownLessons.add(l.articleId);
      }
    }

    const warnings: string[] = [];
    if (activeExam) {
      warnings.push(
        `Đang có phiên thi thử chưa nộp (${activeExam.session_id}). Vui lòng kết thúc hoặc nộp bài trước khi nhập bản sao lưu.`,
      );
    }
    const unknownTotal = unknownTheory.size + unknownSql.size + unknownLessons.size;
    if (unknownTotal > 0) {
      warnings.push(
        `Có ${unknownTotal} ID câu hỏi/bài học không nằm trong ngân hàng hiện tại — lịch sử vẫn sẽ được bảo toàn an toàn trong SQLite.`,
      );
    }

    return {
      valid: true,
      formatVersion: envelope.backupFormatVersion,
      appVersion: envelope.appVersion,
      exportedAt: envelope.exportedAt,
      summary: envelope.recordSummary,
      unknownIds: {
        theoryQuestionIds: Array.from(unknownTheory).sort(),
        sqlQuestionIds: Array.from(unknownSql).sort(),
        lessonArticleIds: Array.from(unknownLessons).sort(),
      },
      activeExamBlocked: Boolean(activeExam),
      warnings,
    };
  }

  async importBackup(
    req: BackupImportRequest,
    knownIds?: {
      theoryQuestionIds?: string[];
      sqlQuestionIds?: string[];
      lessonArticleIds?: string[];
    },
  ): Promise<BackupImportResponse> {
    this.assertWritable();
    if (req.mode === 'replace' && req.importToken) {
      const lastToken = this.readMeta<string | null>('last_replace_import_token', null);
      const lastResult = this.readMeta<BackupImportResponse | null>(
        'last_replace_import_result',
        null,
      );
      if (lastToken === req.importToken && lastResult) {
        return {
          ...lastResult,
          alreadyCommitted: true,
        };
      }
    }
    if (req.mode === 'replace') {
      this.assertDatasetEpoch(req.expectedDatasetEpoch, false);
    }

    const activeExam = this.readActiveInProgressSessionRow();
    if (activeExam) {
      throw new RepoError(
        409,
        'ACTIVE_EXAM_IN_PROGRESS',
        'Đang có phiên thi thử chưa nộp. Hãy hoàn tất hoặc kết thúc phiên thi trước khi nhập bản sao lưu.',
      );
    }

    const envelope = validateBackupEnvelope(req.envelope);
    if (req.mode === 'replace' && req.confirmReplace !== true) {
      throw new RepoError(
        400,
        'REPLACE_CONFIRMATION_REQUIRED',
        'Chế độ thay thế toàn bộ yêu cầu xác nhận rõ ràng (confirmReplace: true).',
      );
    }

    const preview = this.previewBackup(envelope, knownIds);
    const preservedUnknownIdsCount =
      preview.unknownIds.theoryQuestionIds.length +
      preview.unknownIds.sqlQuestionIds.length +
      preview.unknownIds.lessonArticleIds.length;

    let backupCreated: string | undefined;
    if (req.mode === 'replace' && this.countTotalUserRecords() > 0) {
      const bak = await createConsistentSqliteBackup(
        this.db,
        this.paths.backupsDir,
        'pre-replace-import',
        this.paths.platform,
      );
      backupCreated = bak.fileName;
    }

    return this.withImmediateTransaction(() => {
      if (req.mode === 'replace' && req.importToken) {
        const lastToken = this.readMeta<string | null>('last_replace_import_token', null);
        const lastResult = this.readMeta<BackupImportResponse | null>(
          'last_replace_import_result',
          null,
        );
        if (lastToken === req.importToken && lastResult) {
          return {
            ...lastResult,
            alreadyCommitted: true,
          };
        }
      }
      if (req.mode === 'replace') {
        this.assertDatasetEpoch(req.expectedDatasetEpoch, false);
      }

      const now = Date.now();
      if (backupCreated) {
        const bakSize = fs.statSync(path.join(this.paths.backupsDir, backupCreated)).size;
        this.db
          .prepare(
            `INSERT INTO backup_history (backup_id, kind, file_name, file_size_bytes, record_summary_json, created_at)
             VALUES (?, 'pre_replace_import', ?, ?, ?, ?)`,
          )
          .run(
            `bak_${crypto.randomUUID().slice(0, 16)}`,
            backupCreated,
            bakSize,
            JSON.stringify(envelope.recordSummary),
            now,
          );
      }

      if (req.mode === 'replace') {
        this.db.exec(`
          DELETE FROM attempt_history;
          DELETE FROM mistake_history_entries;
          DELETE FROM mistake_records;
          DELETE FROM theory_drafts;
          DELETE FROM sql_drafts;
          DELETE FROM lesson_progress;
          DELETE FROM mock_exam_sessions;
          DELETE FROM preferences;
        `);
      }

      const inserted: Record<string, number> = {
        preferences: 0,
        theoryDrafts: 0,
        sqlDrafts: 0,
        attemptHistory: 0,
        mistakeRecords: 0,
        lessonProgress: 0,
        mockExamSessions: 0,
      };
      const updated: Record<string, number> = {
        preferences: 0,
        theoryDrafts: 0,
        sqlDrafts: 0,
        mistakeRecords: 0,
        lessonProgress: 0,
        mockExamSessions: 0,
      };
      const skipped: Record<string, number> = {
        preferences: 0,
        theoryDrafts: 0,
        sqlDrafts: 0,
        attemptHistory: 0,
        lessonProgress: 0,
        mockExamSessions: 0,
      };
      let mergedHistoryEntries = 0;

      for (const [key, val] of Object.entries(envelope.data.preferences)) {
        if (val === undefined) continue;
        const existing = this.db
          .prepare('SELECT revision FROM preferences WHERE key = ?')
          .get<{ revision: number }>(key);
        if (!existing) {
          this.db
            .prepare(
              `INSERT INTO preferences (key, value_json, revision, updated_at) VALUES (?, ?, 1, ?)`,
            )
            .run(key, JSON.stringify(val), now);
          inserted.preferences += 1;
        } else {
          skipped.preferences += 1;
        }
      }

      for (const draft of envelope.data.theoryDrafts) {
        const existing = this.db
          .prepare('SELECT revision, updated_at FROM theory_drafts WHERE question_id = ?')
          .get<{ revision: number; updated_at: number }>(draft.questionId);
        if (!existing) {
          this.db
            .prepare(
              `INSERT INTO theory_drafts (
                question_id, answer_input, scratchpad, chase_grid_json, tn_tg_td_json,
                self_checked_rubric_ids_json, self_assessment_status, dependent_source_input,
                revealed_hint_level, collapsed_hints_json, bookmarked,
                last_check_status, last_check_message, previous_check_json, revision, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
            )
            .run(
              draft.questionId,
              draft.answerInput,
              draft.scratchpad ?? '',
              draft.chaseGrid ? JSON.stringify(draft.chaseGrid) : null,
              draft.tnTgTd ? JSON.stringify(draft.tnTgTd) : null,
              JSON.stringify(draft.selfCheckedRubricIds ?? []),
              draft.selfAssessmentStatus ?? null,
              draft.dependentSourceInput ?? null,
              draft.revealedHintLevel ?? 0,
              JSON.stringify(draft.collapsedHints ?? { 1: false, 2: false, 3: false }),
              draft.bookmarked ? 1 : 0,
              draft.lastCheckStatus ?? null,
              draft.lastCheckMessage ?? null,
              draft.previousCheck ? JSON.stringify(draft.previousCheck) : null,
              draft.updatedAt,
            );
          inserted.theoryDrafts += 1;
        } else if (draft.updatedAt > existing.updated_at) {
          this.db
            .prepare(
              `UPDATE theory_drafts SET
                answer_input = ?, scratchpad = ?, chase_grid_json = ?, tn_tg_td_json = ?,
                self_checked_rubric_ids_json = ?, self_assessment_status = ?, dependent_source_input = ?,
                revealed_hint_level = ?, collapsed_hints_json = ?, bookmarked = ?,
                last_check_status = ?, last_check_message = ?, previous_check_json = ?,
                revision = ?, updated_at = ?
              WHERE question_id = ?`,
            )
            .run(
              draft.answerInput,
              draft.scratchpad ?? '',
              draft.chaseGrid ? JSON.stringify(draft.chaseGrid) : null,
              draft.tnTgTd ? JSON.stringify(draft.tnTgTd) : null,
              JSON.stringify(draft.selfCheckedRubricIds ?? []),
              draft.selfAssessmentStatus ?? null,
              draft.dependentSourceInput ?? null,
              draft.revealedHintLevel ?? 0,
              JSON.stringify(draft.collapsedHints ?? { 1: false, 2: false, 3: false }),
              draft.bookmarked ? 1 : 0,
              draft.lastCheckStatus ?? null,
              draft.lastCheckMessage ?? null,
              draft.previousCheck ? JSON.stringify(draft.previousCheck) : null,
              existing.revision + 1,
              draft.updatedAt,
              draft.questionId,
            );
          updated.theoryDrafts += 1;
        } else {
          skipped.theoryDrafts += 1;
        }
      }

      for (const s of envelope.data.sqlDrafts) {
        const existing = this.db
          .prepare('SELECT revision, updated_at FROM sql_drafts WHERE question_id = ?')
          .get<{ revision: number; updated_at: number }>(s.questionId);
        if (!existing) {
          this.db
            .prepare(
              `INSERT INTO sql_drafts (question_id, code, uploaded_file_name, checked_rubric_ids_json, revision, updated_at)
               VALUES (?, ?, ?, ?, 1, ?)`,
            )
            .run(
              s.questionId,
              s.code,
              s.uploadedFileName ?? null,
              JSON.stringify(s.checkedRubricIds ?? []),
              s.updatedAt,
            );
          inserted.sqlDrafts += 1;
        } else if (s.updatedAt > existing.updated_at) {
          this.db
            .prepare(
              `UPDATE sql_drafts SET code = ?, uploaded_file_name = ?, checked_rubric_ids_json = ?, revision = ?, updated_at = ?
               WHERE question_id = ?`,
            )
            .run(
              s.code,
              s.uploadedFileName ?? null,
              JSON.stringify(s.checkedRubricIds ?? []),
              existing.revision + 1,
              s.updatedAt,
              s.questionId,
            );
          updated.sqlDrafts += 1;
        } else {
          skipped.sqlDrafts += 1;
        }
      }

      for (const att of envelope.data.attemptHistory) {
        const dedupeKey = buildAttemptDedupeKey(
          att.questionId,
          att.mode,
          att.checkedAt,
          att.answerInput,
          att.status,
        );
        const res = this.db
          .prepare(
            `INSERT OR IGNORE INTO attempt_history (
              attempt_id, question_id, mode, session_id, answer_input, status, feedback,
              dependent_source_input, checked_at, created_at, dedupe_key
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            att.attemptId,
            att.questionId,
            att.mode,
            att.sessionId ?? null,
            att.answerInput,
            att.status,
            att.feedback,
            att.dependentSourceInput ?? null,
            att.checkedAt,
            att.createdAt || now,
            dedupeKey,
          );
        if (Number(res.changes) > 0) {
          inserted.attemptHistory += 1;
        } else {
          skipped.attemptHistory += 1;
        }
      }

      for (const rec of envelope.data.mistakeRecords) {
        const existing = this.db
          .prepare('SELECT * FROM mistake_records WHERE question_id = ?')
          .get(rec.questionId);
        if (!existing) {
          this.db
            .prepare(
              `INSERT INTO mistake_records (
                question_id, source_label, topic_ids_json, question_type, difficulty,
                submitted_answer, grading_feedback, wrong_count, last_wrong_at,
                review_status, personal_note, last_practiced_correct_at, revision, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
            )
            .run(
              rec.questionId,
              rec.sourceLabel,
              JSON.stringify(rec.topicIds ?? []),
              rec.questionType,
              rec.difficulty ?? 'exam',
              rec.submittedAnswer,
              rec.gradingFeedback,
              Math.max(1, rec.wrongCount),
              rec.lastWrongAt,
              rec.reviewStatus ?? 'unresolved',
              rec.personalNote ?? '',
              rec.lastPracticedCorrectAt ?? null,
              rec.lastWrongAt || now,
            );
          inserted.mistakeRecords += 1;
        }

        let newEntries = 0;
        for (const h of rec.wrongHistory ?? []) {
          const dedupeKey = buildMistakeHistoryDedupeKey(
            rec.questionId,
            h.context,
            h.timestamp,
            h.answer,
            h.feedback,
          );
          const hRes = this.db
            .prepare(
              `INSERT OR IGNORE INTO mistake_history_entries (
                entry_id, question_id, answer, feedback, timestamp, context, dedupe_key
              ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              `mhe_${dedupeKey.slice(0, 24)}`,
              rec.questionId,
              h.answer,
              h.feedback,
              h.timestamp,
              h.context,
              dedupeKey,
            );
          if (Number(hRes.changes) > 0) {
            newEntries += 1;
            mergedHistoryEntries += 1;
          }
        }

        if (existing) {
          const cntRow = this.db
            .prepare('SELECT COUNT(*) AS cnt FROM mistake_history_entries WHERE question_id = ?')
            .get<{ cnt: number }>(rec.questionId);
          const mergedWrongCount = Math.max(
            Number(existing.wrong_count ?? 0),
            Number(rec.wrongCount ?? 0),
            Number(cntRow?.cnt ?? 0),
          );
          const existingNote = String(existing.personal_note ?? '');
          const nextNote = existingNote.trim() ? existingNote : (rec.personalNote ?? '');
          const nextCorrectAt =
            Math.max(
              Number(existing.last_practiced_correct_at ?? 0),
              Number(rec.lastPracticedCorrectAt ?? 0),
            ) || null;
          const nextLastWrong = Math.max(Number(existing.last_wrong_at ?? 0), rec.lastWrongAt);
          if (newEntries > 0 || nextNote !== existingNote || nextCorrectAt !== existing.last_practiced_correct_at) {
            this.db
              .prepare(
                `UPDATE mistake_records SET
                  wrong_count = ?, last_wrong_at = ?, personal_note = ?,
                  last_practiced_correct_at = ?, revision = revision + 1, updated_at = ?
                WHERE question_id = ?`,
              )
              .run(mergedWrongCount, nextLastWrong, nextNote, nextCorrectAt, now, rec.questionId);
            updated.mistakeRecords += 1;
          }
        }
      }

      for (const lp of envelope.data.lessonProgress) {
        const existing = this.db
          .prepare('SELECT * FROM lesson_progress WHERE article_id = ?')
          .get(lp.articleId);
        if (!existing) {
          this.db
            .prepare(
              `INSERT INTO lesson_progress (article_id, opened_at, marked_read_at, revision, updated_at)
               VALUES (?, ?, ?, 1, ?)`,
            )
            .run(lp.articleId, lp.openedAt, lp.markedReadAt ?? null, lp.markedReadAt ?? lp.openedAt);
          inserted.lessonProgress += 1;
        } else {
          const minOpened = Math.min(Number(existing.opened_at ?? lp.openedAt), lp.openedAt);
          const existingRead =
            typeof existing.marked_read_at === 'number' ? Number(existing.marked_read_at) : null;
          const nextRead = existingRead ?? lp.markedReadAt ?? null;
          if (minOpened !== Number(existing.opened_at) || nextRead !== existingRead) {
            this.db
              .prepare(
                `UPDATE lesson_progress SET opened_at = ?, marked_read_at = ?, revision = revision + 1, updated_at = ? WHERE article_id = ?`,
              )
              .run(minOpened, nextRead, now, lp.articleId);
            updated.lessonProgress += 1;
          } else {
            skipped.lessonProgress += 1;
          }
        }
      }

      let activeSeen = Boolean(this.readActiveInProgressSessionRow());
      for (const session of envelope.data.mockExamSessions) {
        const existing = this.db
          .prepare('SELECT * FROM mock_exam_sessions WHERE session_id = ?')
          .get(session.sessionId);
        if (!existing) {
          if (session.status === 'in_progress' && activeSeen) {
            skipped.mockExamSessions += 1;
            continue;
          }
          this.db
            .prepare(
              `INSERT INTO mock_exam_sessions (
                session_id, exam_id, exam_title, is_synthetic, status, duration_minutes,
                started_at, deadline_at, submitted_at, active_question_id,
                flagged_question_ids_json, answers_json, chase_grids_json, scratchpads_json,
                self_checked_rubrics_json, self_assessments_json, snapshot_json,
                owner_client_id, revision, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, ?)`,
            )
            .run(
              session.sessionId,
              session.examId,
              session.examTitle,
              session.isSynthetic ? 1 : 0,
              session.status,
              session.durationMinutes,
              session.startedAt,
              session.deadlineAt,
              session.submittedAt ?? null,
              session.activeQuestionId,
              JSON.stringify(session.flaggedQuestionIds ?? []),
              JSON.stringify(session.answers ?? {}),
              JSON.stringify(session.chaseGrids ?? {}),
              JSON.stringify(session.scratchpads ?? {}),
              JSON.stringify(session.selfCheckedRubrics ?? {}),
              JSON.stringify(session.selfAssessments ?? {}),
              session.snapshot ? JSON.stringify(session.snapshot) : null,
              session.submittedAt ?? session.startedAt,
            );
          inserted.mockExamSessions += 1;
          if (session.status === 'in_progress') {
            activeSeen = true;
          }
        } else {
          skipped.mockExamSessions += 1;
        }
      }

      const datasetEpoch =
        req.mode === 'replace' ? this.bumpDatasetEpoch(now) : this.touchLastSaved(now);
      const response: BackupImportResponse = {
        importedAt: now,
        mode: req.mode,
        counts: {
          inserted,
          updated,
          mergedHistoryEntries,
          skipped,
        },
        preservedUnknownIdsCount,
        backupCreated,
        datasetEpoch,
      };

      if (req.mode === 'replace') {
        this.writeMeta('legacy_migration_blocked_since', now, now);
        this.writeMeta('last_reset_token', null, now);
        this.writeMeta('last_reset_result', null, now);
        this.writeMeta('last_replace_import_token', req.importToken ?? null, now);
        this.writeMeta('last_replace_import_result', req.importToken ? response : null, now);
      }

      return response;
    });
  }

  async resetAllData(req: ResetDataRequest = {}): Promise<ResetDataResponse> {
    this.assertWritable();

    if (req.resetToken) {
      const lastResetToken = this.readMeta<string | null>('last_reset_token', null);
      const lastResetResult = this.readMeta<ResetDataResponse | null>('last_reset_result', null);
      if (lastResetToken === req.resetToken && lastResetResult) {
        return {
          ...lastResetResult,
          alreadyCommitted: true,
        };
      }
    }

    this.assertDatasetEpoch(req.expectedDatasetEpoch, false);

    const activeExam = this.readActiveInProgressSessionRow();
    if (activeExam) {
      throw new RepoError(
        409,
        'ACTIVE_EXAM_IN_PROGRESS',
        'Đang có phiên thi thử chưa nộp. Hãy hoàn tất hoặc kết thúc phiên thi trước khi đặt lại dữ liệu.',
      );
    }

    let backupCreated: string | undefined;
    if (this.countTotalUserRecords() > 0) {
      const bak = await createConsistentSqliteBackup(
        this.db,
        this.paths.backupsDir,
        'pre-reset',
        this.paths.platform,
      );
      backupCreated = bak.fileName;
    }

    return this.withImmediateTransaction(() => {
      if (req.resetToken) {
        const lastResetToken = this.readMeta<string | null>('last_reset_token', null);
        const lastResetResult = this.readMeta<ResetDataResponse | null>('last_reset_result', null);
        if (lastResetToken === req.resetToken && lastResetResult) {
          return {
            ...lastResetResult,
            alreadyCommitted: true,
          };
        }
      }
      this.assertDatasetEpoch(req.expectedDatasetEpoch, false);

      const now = Date.now();
      if (backupCreated) {
        const bakSize = fs.statSync(path.join(this.paths.backupsDir, backupCreated)).size;
        this.db
          .prepare(
            `INSERT INTO backup_history (backup_id, kind, file_name, file_size_bytes, record_summary_json, created_at)
             VALUES (?, 'pre_reset', ?, ?, ?, ?)`,
          )
          .run(`bak_${crypto.randomUUID().slice(0, 16)}`, backupCreated, bakSize, JSON.stringify({}), now);
      }

      this.db.exec(`
        DELETE FROM attempt_history;
        DELETE FROM mistake_history_entries;
        DELETE FROM mistake_records;
        DELETE FROM theory_drafts;
        DELETE FROM sql_drafts;
        DELETE FROM lesson_progress;
        DELETE FROM mock_exam_sessions;
        DELETE FROM preferences;
      `);

      const datasetEpoch = this.bumpDatasetEpoch(now);
      const result: ResetDataResponse = {
        datasetEpoch,
        backupCreated,
        resetAt: now,
      };
      this.writeMeta('legacy_migration_blocked_since', now, now);
      this.writeMeta('last_reset_token', req.resetToken ?? null, now);
      this.writeMeta('last_reset_result', result, now);
      this.writeMeta('last_replace_import_token', null, now);
      this.writeMeta('last_replace_import_result', null, now);
      return result;
    });
  }
}
