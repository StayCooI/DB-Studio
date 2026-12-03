import type {
  Chapter4Question,
  DraftCheckStatus,
  LessonProgressRecord,
  MistakeRecord,
  MockExamSession,
  QuestionDraft,
  SqlDraft,
} from '../src/types/spec.ts';

export const APP_IDENTITY = 'db-studio' as const;
export const APP_EDITION_NAME = 'DB Studio — GK2 Edition' as const;
export const APP_SHORT_EDITION = 'GK2 Edition' as const;
export const APP_VERSION = '0.1.0' as const;

export const DATA_SERVICE_DEFAULT_HOST = '127.0.0.1' as const;
export const DATA_SERVICE_DEFAULT_PORT = 3101;
export const WEB_APP_DEFAULT_PORT = 5173;

export const CURRENT_SQLITE_SCHEMA_VERSION = 1;
export const BACKUP_FORMAT_ID = 'db-studio-backup' as const;
export const BACKUP_FORMAT_VERSION = 1;
export const MAX_BACKUP_BYTES = 10 * 1024 * 1024;
export const MAX_RECORDS_PER_TABLE = 10_000;
export const MAX_TOTAL_BACKUP_RECORDS = 25_000;
export const AUTO_BACKUP_RETENTION = 5;

export interface AttemptHistoryRecord {
  attemptId: string;
  questionId: string;
  mode: 'practice' | 'mock_exam' | 'sql_practice';
  sessionId?: string | null;
  answerInput: string;
  status: DraftCheckStatus;
  feedback: string;
  dependentSourceInput?: string | null;
  checkedAt: number;
  createdAt: number;
}

export interface LearningDataSnapshot {
  preferences: Record<string, unknown>;
  theoryDrafts: Record<string, QuestionDraft>;
  sqlDrafts: Record<string, SqlDraft>;
  mistakeRecords: Record<string, MistakeRecord>;
  mockExamSessions: MockExamSession[];
  lessonProgress: Record<string, LessonProgressRecord>;
  attemptHistory: AttemptHistoryRecord[];
}

export interface LearningDataRevisions {
  preferences: Record<string, number>;
  theoryDrafts: Record<string, number>;
  sqlDrafts: Record<string, number>;
  mistakeRecords: Record<string, number>;
  mockExamSessions: Record<string, number>;
  lessonProgress: Record<string, number>;
}

export interface MigrationReceiptSummary {
  receiptId: string;
  sourceType: 'indexeddb_v1' | 'indexeddb_v2';
  sourceOrigin: string;
  sourceDbName: string;
  recordsMigrated: Record<string, number>;
  migratedAt: number;
  verified: boolean;
}

export interface BackupHistoryEntry {
  backupId: string;
  kind: 'manual_export' | 'pre_migration' | 'pre_replace_import' | 'pre_reset';
  fileName: string;
  fileSizeBytes: number;
  recordSummary: Record<string, number>;
  createdAt: number;
}

export interface DataServiceHealthResponse {
  status: 'ok' | 'degraded' | 'schema_unsupported';
  service: 'db-studio-local-data-service';
  apiVersion: 'v1';
  schemaVersion: number;
  supportedSchemaVersion: number;
  schemaStatus: 'ready' | 'schema_too_new' | 'corrupt_or_error';
  message?: string;
  timestamp: string;
}

export interface DataSessionResponse {
  sessionToken: string;
  issuedAt: string;
}

export interface DataBootstrapResponse {
  appIdentity: typeof APP_IDENTITY;
  appVersion: string;
  runtimePlatform?: string;
  runtimeArch?: string;
  schemaVersion: number;
  supportedSchemaVersion: number;
  schemaStatus: 'ready' | 'schema_too_new';
  schemaMessage?: string;
  datasetEpoch: string;
  lastResetToken?: string | null;
  lastReplaceImportToken?: string | null;
  lastReplaceImportResult?: BackupImportResponse | null;
  legacyMigrationBlocked?: boolean;
  dataDir: string;
  dbFilePath: string;
  backupsDir: string;
  lastSavedAt: number | null;
  lastBackupAt: number | null;
  migrationReceipts: MigrationReceiptSummary[];
  backupHistory: BackupHistoryEntry[];
  data: LearningDataSnapshot;
  revisions: LearningDataRevisions;
}

export interface SaveRecordRequest<T> {
  item: T;
  expectedRevision?: number;
  force?: boolean;
  expectedDatasetEpoch?: string;
  forceEpoch?: boolean;
}

export interface SavePreferenceRequest {
  value: unknown;
  expectedRevision?: number;
  force?: boolean;
  expectedDatasetEpoch?: string;
  forceEpoch?: boolean;
}

export interface SaveRecordResponse<T> {
  status: 'saved';
  revision: number;
  item: T;
  savedAt: number;
  datasetEpoch: string;
}

export interface RecordAttemptRequest {
  attemptId?: string;
  questionId: string;
  mode: 'practice' | 'mock_exam' | 'sql_practice';
  sessionId?: string | null;
  answerInput: string;
  status: DraftCheckStatus;
  feedback: string;
  dependentSourceInput?: string | null;
  checkedAt: number;
  expectedDatasetEpoch?: string;
  forceEpoch?: boolean;
}

export interface RecordMistakeRequest {
  questionId: string;
  sourceLabel: string;
  topicIds: string[];
  questionType: Chapter4Question['type'];
  difficulty: 'basic' | 'exam' | 'advanced';
  submittedAnswer: string;
  gradingFeedback: string;
  context: 'practice' | 'mock_exam';
  timestamp: number;
  expectedDatasetEpoch?: string;
  forceEpoch?: boolean;
}

export interface SaveMockExamRequest {
  session: MockExamSession;
  clientId: string;
  expectedRevision?: number;
  force?: boolean;
  expectedDatasetEpoch?: string;
  forceEpoch?: boolean;
}

export interface ClaimMockExamRequest {
  clientId: string;
  expectedRevision?: number;
  expectedDatasetEpoch?: string;
  forceEpoch?: boolean;
}

export interface ResetDataRequest {
  resetToken?: string;
  expectedDatasetEpoch?: string;
}

export interface ResetDataResponse {
  datasetEpoch: string;
  backupCreated?: string;
  resetAt: number;
  alreadyCommitted?: boolean;
}

export interface IndexedDbMigrationRequest {
  sourceOrigin: string;
  sourceDbName: string;
  sourceSchemaVersion: 1 | 2;
  payloadHash: string;
  preferences: Record<string, unknown>;
  theoryDrafts: QuestionDraft[];
  sqlDrafts: SqlDraft[];
  mistakeRecords: MistakeRecord[];
  mockExamSessions: MockExamSession[];
  lessonProgress: LessonProgressRecord[];
  localStorageTheme?: 'ivory' | 'obsidian';
}

export interface IndexedDbMigrationResponse {
  verified: boolean;
  alreadyMigrated: boolean;
  receiptId: string;
  migratedAt: number;
  counts: {
    inserted: Record<string, number>;
    merged: Record<string, number>;
    skipped: Record<string, number>;
  };
  warnings: string[];
  backupCreated?: string;
  datasetEpoch: string;
}

export interface BackupDataPayload {
  preferences: Record<string, unknown>;
  theoryDrafts: QuestionDraft[];
  sqlDrafts: SqlDraft[];
  attemptHistory: AttemptHistoryRecord[];
  mistakeRecords: MistakeRecord[];
  lessonProgress: LessonProgressRecord[];
  mockExamSessions: MockExamSession[];
}

export interface BackupRecordSummary {
  preferencesCount: number;
  theoryDraftsCount: number;
  sqlDraftsCount: number;
  attemptHistoryCount: number;
  mistakeRecordsCount: number;
  mistakeHistoryEntriesCount: number;
  lessonProgressCount: number;
  mockExamSessionsCount: number;
}

export interface DbStudioBackupEnvelope {
  formatId: typeof BACKUP_FORMAT_ID;
  backupFormatVersion: number;
  appVersion: string;
  appIdentity: typeof APP_IDENTITY;
  exportedAt: string;
  exportedAtMs: number;
  recordSummary: BackupRecordSummary;
  checksumSha256: string;
  data: BackupDataPayload;
}

export interface BackupExportResponse {
  fileName: string;
  envelope: DbStudioBackupEnvelope;
  savedBackupFile: string;
  lastBackupAt: number;
}

export interface BackupPreviewRequest {
  envelope: unknown;
  knownIds?: {
    theoryQuestionIds?: string[];
    sqlQuestionIds?: string[];
    lessonArticleIds?: string[];
  };
}

export interface BackupPreviewResponse {
  valid: boolean;
  formatVersion: number;
  appVersion: string;
  exportedAt: string;
  summary: BackupRecordSummary;
  unknownIds: {
    theoryQuestionIds: string[];
    sqlQuestionIds: string[];
    lessonArticleIds: string[];
  };
  activeExamBlocked: boolean;
  warnings: string[];
}

export interface BackupImportRequest {
  envelope: unknown;
  mode: 'merge' | 'replace';
  confirmReplace?: boolean;
  importToken?: string;
  expectedDatasetEpoch?: string;
}

export interface BackupImportResponse {
  importedAt: number;
  mode: 'merge' | 'replace';
  counts: {
    inserted: Record<string, number>;
    updated: Record<string, number>;
    mergedHistoryEntries: number;
    skipped: Record<string, number>;
  };
  preservedUnknownIdsCount: number;
  backupCreated?: string;
  datasetEpoch: string;
  alreadyCommitted?: boolean;
}

export type UpdateCheckStatus =
  | 'up_to_date'
  | 'update_available'
  | 'repo_not_configured'
  | 'offline_or_unreachable'
  | 'private_or_unauthorized'
  | 'invalid_response';

export interface UpdateCheckResult {
  status: UpdateCheckStatus;
  currentVersion: string;
  platform: string;
  arch: string;
  targetLabel: string | null;
  latestVersion: string | null;
  releaseName: string | null;
  releaseNotes: string | null;
  releaseUrl: string | null;
  assetName: string | null;
  assetDownloadUrl: string | null;
  assetSizeBytes: number | null;
  publishedAt: string | null;
  checkedAt: number;
  message: string;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
}

export type SyncStatus =
  | 'connecting'
  | 'saved'
  | 'saving'
  | 'pending'
  | 'offline'
  | 'conflict'
  | 'schema_unsupported';

export type SyncConflictKind = 'revision_conflict' | 'stale_dataset_epoch';

export interface SyncConflict {
  conflictId: string;
  kind?: SyncConflictKind;
  entityType:
    | 'theoryDraft'
    | 'sqlDraft'
    | 'lessonProgress'
    | 'mistakeMeta'
    | 'preference'
    | 'mockExam'
    | 'attempt'
    | 'mistakeRecord';
  entityKey: string;
  label: string;
  localPayload: unknown;
  serverPayload: unknown;
  expectedRevision: number;
  actualRevision: number;
  expectedDatasetEpoch?: string;
  actualDatasetEpoch?: string;
  detectedAt: number;
}
