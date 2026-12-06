import type mysql from 'mysql2';
import type {
  SqlExecutionResult,
  SqlSingleOutcome,
  SqlStatementKind,
} from '../../../shared/sqlLabContract.ts';
import type { ServerConfig } from '../config.ts';
import { measureJsonBytes } from '../limits.ts';
import type {
  MysqlConnectionManager,
  SandboxCredentials,
} from '../mysql/connectionManager.ts';
import { evaluateStatementPolicy } from './executionPolicy.ts';
import { splitSqlStatements, type ParsedSqlStatement } from './sqlSplitter.ts';

const RESPONSE_ENVELOPE_OVERHEAD_BYTES = 512;
const MIN_STATEMENT_BUDGET_BYTES = 220;

export interface ExecutePipelineInput {
  rawSql: string;
  mode?: 'auto' | 'single' | 'script';
  config: ServerConfig;
  connectionManager: MysqlConnectionManager;
  creds: SandboxCredentials;
  getConnection: () => Promise<mysql.Connection>;
  recycleConnection: () => Promise<boolean>;
  abortSignal?: AbortSignal;
  isStale?: () => boolean;
}

export interface ExecutePipelineOutput {
  result: SqlExecutionResult;
  recycled: boolean;
  cancellationUnconfirmed: boolean;
}

export function preValidateSqlExecution(
  rawSql: string,
  mode: 'auto' | 'single' | 'script' = 'auto',
  config: ServerConfig,
):
  | {
      ok: true;
      statements: { parsed: ParsedSqlStatement; kind: SqlStatementKind }[];
      isScript: boolean;
    }
  | {
      ok: false;
      outcome: SqlSingleOutcome;
    } {
  const byteLength = Buffer.byteLength(rawSql ?? '', 'utf8');
  const maxBytes =
    mode === 'single' ? config.limits.maxInputBytes : config.limits.maxScriptBytes;

  if (byteLength > maxBytes) {
    return {
      ok: false,
      outcome: {
        kind: 'resource_limit',
        statementIndex: null,
        limitType: mode === 'single' ? 'input_size' : 'script_size',
        limit: maxBytes,
        actual: byteLength,
        message: `Kích thước SQL (${byteLength} bytes) vượt quá giới hạn cho phép (${maxBytes} bytes).`,
      },
    };
  }

  const splitRes = splitSqlStatements(rawSql);
  if (!splitRes.ok) {
    return {
      ok: false,
      outcome: {
        kind: 'rejected_by_policy',
        statementIndex: 0,
        rule: splitRes.code,
        message: `${splitRes.message} (dòng ${splitRes.line})`,
      },
    };
  }

  if (mode === 'single' && splitRes.statements.length > 1) {
    return {
      ok: false,
      outcome: {
        kind: 'rejected_by_policy',
        statementIndex: 1,
        rule: 'MULTIPLE_STATEMENTS_IN_SINGLE_MODE',
        message: 'Chế độ single-statement chỉ cho phép thực thi 1 câu lệnh mỗi lần.',
      },
    };
  }

  if (
    mode === 'auto' &&
    splitRes.statements.length === 1 &&
    byteLength > config.limits.maxInputBytes
  ) {
    return {
      ok: false,
      outcome: {
        kind: 'resource_limit',
        statementIndex: 0,
        limitType: 'input_size',
        limit: config.limits.maxInputBytes,
        actual: byteLength,
        message: `Kích thước câu lệnh đơn (${byteLength} bytes) vượt quá giới hạn (${config.limits.maxInputBytes} bytes).`,
      },
    };
  }

  if (splitRes.statements.length > config.limits.maxStatements) {
    return {
      ok: false,
      outcome: {
        kind: 'resource_limit',
        statementIndex: null,
        limitType: 'statement_count',
        limit: config.limits.maxStatements,
        actual: splitRes.statements.length,
        message: `Số lượng câu lệnh (${splitRes.statements.length}) vượt quá giới hạn (${config.limits.maxStatements} câu lệnh/lần).`,
      },
    };
  }

  const validated: { parsed: ParsedSqlStatement; kind: SqlStatementKind }[] = [];
  for (const stmt of splitRes.statements) {
    const decision = evaluateStatementPolicy(stmt);
    if (!decision.allowed) {
      return {
        ok: false,
        outcome: {
          kind: 'rejected_by_policy',
          statementIndex: stmt.index,
          rule: decision.rule,
          message: decision.message,
        },
      };
    }
    validated.push({ parsed: stmt, kind: decision.kind });
  }

  const isScript = mode === 'script' || validated.length > 1;
  return { ok: true, statements: validated, isScript };
}

export async function runSqlExecutionPipeline(
  input: ExecutePipelineInput,
): Promise<ExecutePipelineOutput> {
  const pre = preValidateSqlExecution(input.rawSql, input.mode ?? 'auto', input.config);
  if (!pre.ok) {
    return { result: pre.outcome, recycled: false, cancellationUnconfirmed: false };
  }

  const scriptStartMono = performance.now();
  const scriptDeadlineMono = scriptStartMono + input.config.limits.maxScriptDurationMs;
  const maxPayloadBytes = input.config.limits.maxResponseBytes;
  let remainingBudget = Math.max(0, maxPayloadBytes - RESPONSE_ENVELOPE_OVERHEAD_BYTES);

  const outcomes: SqlSingleOutcome[] = [];
  let recycledAny = false;
  let cancellationUnconfirmed = false;
  let failedIndex: number | null = null;

  for (const item of pre.statements) {
    if (input.isStale?.() || input.abortSignal?.aborted) {
      failedIndex = item.parsed.index;
      outcomes.push({
        kind: 'execution_error',
        statementIndex: item.parsed.index,
        code: 'OPERATION_CANCELLED',
        errno: null,
        sqlState: null,
        message: 'Phiên thực thi đã bị hủy trước khi chạy câu lệnh tiếp theo.',
        durationMs: Math.max(0, Math.round(performance.now() - scriptStartMono)),
      });
      break;
    }

    const remainingScriptMs = Math.floor(scriptDeadlineMono - performance.now());
    if (remainingScriptMs <= 0) {
      failedIndex = item.parsed.index;
      outcomes.push({
        kind: 'timeout',
        reason: 'script_deadline',
        statementIndex: item.parsed.index,
        timeoutMs: input.config.limits.maxScriptDurationMs,
        durationMs: Math.max(0, Math.round(performance.now() - scriptStartMono)),
        message: `Script vượt quá tổng thời gian cho phép (${input.config.limits.maxScriptDurationMs} ms); câu lệnh tiếp theo không được chạy.`,
        partialExecutionNote:
          'Các câu lệnh DDL/DML đã hoàn tất trước thời điểm hết ngân sách có thể không được tự động rollback.',
      });
      break;
    }

    if (remainingBudget <= MIN_STATEMENT_BUDGET_BYTES) {
      failedIndex = item.parsed.index;
      outcomes.push({
        kind: 'resource_limit',
        statementIndex: item.parsed.index,
        limitType: 'response_size',
        limit: maxPayloadBytes,
        actual: maxPayloadBytes - remainingBudget,
        message: `Tổng kích thước dữ liệu script đã chạm giới hạn phản hồi (${maxPayloadBytes} bytes); không thể chạy thêm câu lệnh.`,
      });
      break;
    }

    const conn = await input.getConnection();
    if (input.isStale?.() || input.abortSignal?.aborted) {
      failedIndex = item.parsed.index;
      outcomes.push({
        kind: 'execution_error',
        statementIndex: item.parsed.index,
        code: 'OPERATION_CANCELLED',
        errno: null,
        sqlState: null,
        message: 'Phiên thực thi đã bị thu hồi trước khi gửi câu lệnh.',
        durationMs: Math.max(0, Math.round(performance.now() - scriptStartMono)),
      });
      break;
    }

    const effectiveTimeoutMs = Math.min(input.config.limits.queryTimeoutMs, remainingScriptMs);
    const timeoutReason =
      remainingScriptMs < input.config.limits.queryTimeoutMs
        ? 'script_deadline'
        : 'statement_timeout';

    const execRes = await input.connectionManager.executeStatementWithControls({
      conn,
      creds: input.creds,
      sql: item.parsed.sql,
      statementIndex: item.parsed.index,
      statementKind: item.kind,
      remainingResponseBudgetBytes: remainingBudget,
      timeoutMs: effectiveTimeoutMs,
      timeoutReason,
      abortSignal: input.abortSignal,
    });

    if (!execRes.cancellationConfirmed) {
      cancellationUnconfirmed = true;
    }

    remainingBudget = Math.max(0, remainingBudget - execRes.consumedBytes);
    outcomes.push(execRes.outcome);

    if (execRes.connectionNeedsRecycle) {
      const recycledOk = await input.recycleConnection();
      recycledAny = true;
      if (!recycledOk) {
        cancellationUnconfirmed = true;
      }
    }

    const failed =
      execRes.outcome.kind === 'execution_error' ||
      execRes.outcome.kind === 'timeout' ||
      execRes.outcome.kind === 'rejected_by_policy' ||
      execRes.outcome.kind === 'resource_limit';

    if (failed) {
      failedIndex = item.parsed.index;
      break;
    }

    // If this statement was truncated due to response_size_limit and more statements remain, stop script cleanly
    if (
      execRes.outcome.kind === 'result_set' &&
      execRes.outcome.truncated &&
      execRes.outcome.truncationReason === 'response_size_limit' &&
      item.parsed.index + 1 < pre.statements.length
    ) {
      failedIndex = item.parsed.index + 1;
      outcomes.push({
        kind: 'resource_limit',
        statementIndex: failedIndex,
        limitType: 'response_size',
        limit: maxPayloadBytes,
        actual: maxPayloadBytes - remainingBudget,
        message: `Dữ liệu phản hồi đã đạt giới hạn ${maxPayloadBytes} bytes; dừng các câu lệnh tiếp theo.`,
      });
      break;
    }
  }

  if (!pre.isScript && outcomes.length === 1) {
    return {
      result: outcomes[0],
      recycled: recycledAny,
      cancellationUnconfirmed,
    };
  }

  const completedStatements =
    failedIndex === null ? outcomes.length : Math.max(0, outcomes.length - 1);

  const scriptOutcome: SqlExecutionResult = {
    kind: 'script_result',
    totalStatements: pre.statements.length,
    completedStatements,
    failedStatementIndex: failedIndex,
    status: failedIndex === null ? 'completed' : 'partial_failure',
    durationMs: Math.max(0, Math.round(performance.now() - scriptStartMono)),
    statements: outcomes,
  };
  scriptOutcome.responseBytes = measureJsonBytes(scriptOutcome);

  return {
    result: scriptOutcome,
    recycled: recycledAny,
    cancellationUnconfirmed,
  };
}
