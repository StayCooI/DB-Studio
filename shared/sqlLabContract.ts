export type SqlBinaryCell = {
  kind: 'binary';
  byteLength: number;
  hex: string;
  preview: string;
};

export type SqlCellValue = string | number | null | SqlBinaryCell;

export interface SqlColumnMeta {
  name: string;
  orgName: string;
  table: string;
  mysqlType: string;
  isBinary: boolean;
  precisionSafeAsString: boolean;
}

export type SqlStatementKind =
  | 'read_query'
  | 'dml'
  | 'ddl'
  | 'view'
  | 'procedure'
  | 'trigger'
  | 'transaction';

export interface SqlResultSetEntry {
  resultSetIndex: number;
  columns: SqlColumnMeta[];
  rows: SqlCellValue[][];
  rowCount: number;
  totalBufferedRows: number;
  truncated: boolean;
  truncationReason: 'row_limit' | 'response_size_limit' | null;
}

export interface SqlResultSetOutcome {
  kind: 'result_set';
  statementIndex: number;
  statementKind: SqlStatementKind;
  columns: SqlColumnMeta[];
  rows: SqlCellValue[][];
  rowCount: number;
  totalBufferedRows: number;
  truncated: boolean;
  truncationReason: 'row_limit' | 'response_size_limit' | null;
  extraResultSets?: SqlResultSetEntry[];
  statementMeta?: {
    affectedRows: number;
    insertId: string | null;
    warningCount: number;
  };
  durationMs: number;
}

export function getAllResultSets(outcome: SqlResultSetOutcome): SqlResultSetEntry[] {
  const primary: SqlResultSetEntry = {
    resultSetIndex: 0,
    columns: outcome.columns,
    rows: outcome.rows,
    rowCount: outcome.rowCount,
    totalBufferedRows: outcome.totalBufferedRows,
    truncated: outcome.truncated && (!outcome.extraResultSets || outcome.extraResultSets.length === 0)
      ? outcome.truncated
      : outcome.rows.length < outcome.totalBufferedRows && outcome.truncated,
    truncationReason: outcome.truncationReason,
  };
  if (!outcome.extraResultSets || outcome.extraResultSets.length === 0) {
    return [{ ...primary, truncated: outcome.truncated }];
  }
  // When extraResultSets exist, compute primary's own truncated flag accurately if needed
  return [
    {
      ...primary,
      truncated:
        outcome.truncationReason !== null &&
        !outcome.extraResultSets.some((rs) => rs.truncated),
      truncationReason:
        outcome.truncationReason !== null &&
        !outcome.extraResultSets.some((rs) => rs.truncated)
          ? outcome.truncationReason
          : null,
    },
    ...outcome.extraResultSets,
  ];
}

export interface SqlStatementOutcome {
  kind: 'statement_result';
  statementIndex: number;
  statementKind: SqlStatementKind;
  affectedRows: number;
  insertId: string | null;
  warningCount: number;
  message: string;
  durationMs: number;
}

export interface SqlExecutionErrorOutcome {
  kind: 'execution_error';
  statementIndex: number;
  code: string;
  errno: number | null;
  sqlState: string | null;
  message: string;
  durationMs: number;
}

export interface SqlTimeoutOutcome {
  kind: 'timeout';
  reason: 'statement_timeout' | 'script_deadline';
  statementIndex: number;
  timeoutMs: number;
  durationMs: number;
  message: string;
  partialExecutionNote?: string;
}

export interface SqlRejectedByPolicyOutcome {
  kind: 'rejected_by_policy';
  statementIndex: number;
  rule: string;
  message: string;
}

export interface SqlResourceLimitOutcome {
  kind: 'resource_limit';
  statementIndex: number | null;
  limitType:
    | 'input_size'
    | 'script_size'
    | 'statement_count'
    | 'row_limit'
    | 'response_size'
    | 'concurrent_executions'
    | 'concurrent_sandboxes';
  limit: number;
  actual: number;
  message: string;
}

export type SqlSingleOutcome =
  | SqlResultSetOutcome
  | SqlStatementOutcome
  | SqlExecutionErrorOutcome
  | SqlTimeoutOutcome
  | SqlRejectedByPolicyOutcome
  | SqlResourceLimitOutcome;

export interface SqlScriptResultOutcome {
  kind: 'script_result';
  totalStatements: number;
  completedStatements: number;
  failedStatementIndex: number | null;
  status: 'completed' | 'partial_failure';
  durationMs: number;
  responseBytes?: number;
  statements: SqlSingleOutcome[];
}

export type SqlExecutionResult = SqlSingleOutcome | SqlScriptResultOutcome;

export interface SqlResourceLimitsDto {
  maxInputBytes: number;
  maxScriptBytes: number;
  maxStatements: number;
  queryTimeoutMs: number;
  maxScriptDurationMs: number;
  lockWaitTimeoutSec: number;
  maxRows: number;
  maxResponseBytes: number;
  maxConcurrentSandboxes: number;
  maxConcurrentExecutions: number;
  sandboxTtlMs: number;
}

export interface HealthResponse {
  status: 'ok' | 'degraded';
  service: 'db-studio-sql-runner';
  apiVersion: 'v1';
  mysqlAvailable: boolean;
  mysqlVersion: string | null;
  activeSandboxes: number;
  quarantinedSlots?: number;
  sandboxReady?: boolean;
  freeSlots?: number;
  instanceToken?: string;
  buildSha?: string | null;
  dbPort?: number | null;
  timestamp: string;
}

export interface SessionResponse {
  sessionToken: string;
  issuedAt: string;
}

export interface CapabilitiesResponse {
  apiVersion: 'v1';
  mysqlVersion: string | null;
  isolationMode: 'dedicated_mysql_instance_per_slot_user';
  datasets: {
    id: string;
    name: string;
    description: string;
    isTestFixture: boolean;
  }[];
  supportedOperations: SqlStatementKind[];
  unsupportedNotice: string[];
  limits: SqlResourceLimitsDto;
}

export interface CreateSandboxRequest {
  datasetId: string;
}

export interface CreateSandboxResponse {
  sandboxId: string;
  sandboxToken: string;
  datasetId: string;
  datasetName: string;
  isTestFixture: boolean;
  createdAt: string;
  expiresAt: string;
}

export interface SandboxTableColumnSchema {
  name: string;
  dataType: string;
  columnType: string;
  nullable: boolean;
  columnKey: string;
  defaultValue: string | null;
  references: string | null;
}

export interface SandboxTableSchema {
  name: string;
  tableType: 'BASE TABLE' | 'VIEW';
  columns: SandboxTableColumnSchema[];
  sampleColumns: SqlColumnMeta[];
  sampleRows: SqlCellValue[][];
  rowCount: number | null;
  rowCountStatus?: 'exact' | 'unknown_timeout' | 'skipped_budget';
  sampleTruncated?: boolean;
}

export interface SandboxSchemaResponse {
  sandboxId: string;
  datasetId: string;
  datasetName: string;
  isTestFixture: boolean;
  expiresAt: string;
  tables: SandboxTableSchema[];
  views: string[];
  routines: { name: string; type: 'PROCEDURE' | 'FUNCTION' }[];
  triggers: { name: string; table: string; event: string; timing: string }[];
  truncated?: boolean;
}

export interface MockExamDeadlineRequest {
  deadlineAt: number;
}

export interface MockExamSandboxRequest {
  sandboxId: string;
}

export interface ExecuteMockExamSqlRequest extends MockExamSandboxRequest {
  sql: string;
}

export interface ExecuteSqlRequest {
  sql: string;
  mode?: 'auto' | 'single' | 'script';
}

export interface ExecuteSqlResponse {
  sandboxId: string;
  datasetId: string;
  executedAt: string;
  expiresAt: string;
  result: SqlExecutionResult;
  cancellationUnconfirmed?: true;
}

export interface ResetSandboxResponse {
  sandboxId: string;
  datasetId: string;
  resetAt: string;
  expiresAt: string;
  message: string;
}

export interface DeleteSandboxResponse {
  sandboxId: string;
  deleted: boolean;
  deletedAt: string;
}

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
  };
}

export type SqlGradingStatus =
  | 'correct'
  | 'incorrect'
  | 'sql_error'
  | 'policy_rejected'
  | 'timeout'
  | 'resource_limit'
  | 'truncated'
  | 'grader_error';

export type SqlTestCaseStatus =
  | 'passed'
  | 'wrong_result'
  | 'sql_error'
  | 'policy_rejected'
  | 'timeout'
  | 'resource_limit'
  | 'truncated'
  | 'grader_error';

export interface GradeSqlRequest {
  questionId: string;
  sql: string;
}

export interface GradeTestCaseDiffSummary {
  expectedColumnCount: number;
  actualColumnCount: number;
  expectedRowCount: number;
  actualRowCount: number;
  columnMismatch?: string;
  rowMismatchHint?: string;
  orderMismatch?: boolean;
}

export interface GradeTestCaseResult {
  testCaseId: string;
  label: string;
  required: boolean;
  passed: boolean;
  status: SqlTestCaseStatus;
  durationMs: number;
  message: string;
  diffSummary?: GradeTestCaseDiffSummary;
}

export interface DerivedSchemaSummary {
  tables: {
    name: string;
    columns: string[];
    primaryKey: string[];
  }[];
  relationships: {
    fromTable: string;
    fromColumn: string;
    toTable: string;
    toColumn: string;
  }[];
}

export interface GradeSqlResponse {
  questionId: string;
  gradingMode: 'result_set' | 'schema' | 'state' | 'behavior';
  status: SqlGradingStatus;
  passed: boolean;
  earnedPoints: number;
  maxPoints: number;
  passedTestCases: number;
  totalTestCases: number;
  testCaseResults: GradeTestCaseResult[];
  summaryMessage: string;
  gradedAt: string;
  derivedSchemaSummary?: DerivedSchemaSummary;
}

export interface ExamGradeQuestionRequest extends GradeSqlRequest {
  datasetId: string;
  maxPoints: number | null;
}

export interface ExamGradeQuestionResponse {
  grade: GradeSqlResponse;
  infrastructureError?: string;
}
