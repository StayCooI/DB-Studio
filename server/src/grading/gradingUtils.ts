import type { GradingSandboxRegistry } from './gradeSql.ts';
import type {
  GradeSqlResponse,
  GradeTestCaseResult,
  SqlExecutionResult,
  SqlGradingStatus,
  SqlSingleOutcome,
} from '../../../shared/sqlLabContract.ts';
import type { GradableResultSetQuestion } from './gradingQuestionBank.ts';

export class GraderInputError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function mapFailureOutcomeToStatus(
  result: SqlExecutionResult,
): { status: GradeTestCaseResult['status']; message: string } {
  if (result.kind === 'execution_error') {
    return {
      status: 'sql_error',
      message: `Lỗi SQL (${result.code}${result.errno !== null ? ` #${result.errno}` : ''}): ${result.message}`,
    };
  }
  if (result.kind === 'rejected_by_policy') {
    return {
      status: 'policy_rejected',
      message: `Bị từ chối bởi SQL Policy (${result.rule}): ${result.message}`,
    };
  }
  if (result.kind === 'timeout') {
    return {
      status: 'timeout',
      message: `Truy vấn vượt quá thời gian cho phép (${result.timeoutMs} ms).`,
    };
  }
  if (result.kind === 'resource_limit') {
    return {
      status: 'resource_limit',
      message: `Vượt giới hạn tài nguyên (${result.limitType}): ${result.message}`,
    };
  }
  if (result.kind === 'result_set' && result.truncated) {
    return {
      status: 'truncated',
      message: `Kết quả bị cắt bớt (${result.truncationReason ?? 'limit'}) nên không thể chấm đạt.`,
    };
  }
  return {
    status: 'grader_error',
    message: 'Kết quả thực thi không hợp lệ.',
  };
}

export function findScriptFailureOutcome(result: SqlExecutionResult): SqlSingleOutcome | null {
  if (result.kind === 'script_result') {
    if (result.status === 'completed') return null;
    const idx =
      result.failedStatementIndex !== null && result.failedStatementIndex >= 0
        ? result.failedStatementIndex
        : result.statements.length - 1;
    return result.statements[idx] ?? null;
  }
  if (result.kind === 'result_set' || result.kind === 'statement_result') {
    return null;
  }
  return result;
}

export function extractDurationMs(result: SqlExecutionResult): number {
  return 'durationMs' in result && typeof result.durationMs === 'number' ? result.durationMs : 0;
}

export function buildImmediateRejectResponse(
  question: GradableResultSetQuestion,
  status: Exclude<SqlGradingStatus, 'correct' | 'incorrect'>,
  message: string,
): GradeSqlResponse {
  const testCaseResults: GradeTestCaseResult[] = question.testCases.map((tc) => ({
    testCaseId: tc.id,
    label: tc.label,
    required: tc.required,
    passed: false,
    status,
    durationMs: 0,
    message,
  }));

  return {
    questionId: question.id,
    gradingMode: question.gradingMode,
    status,
    passed: false,
    earnedPoints: 0,
    maxPoints: question.points,
    passedTestCases: 0,
    totalTestCases: question.testCases.length,
    testCaseResults,
    summaryMessage: message,
    gradedAt: new Date().toISOString(),
  };
}

export function summarizeGradingStatus(
  question: GradableResultSetQuestion,
  results: GradeTestCaseResult[],
  options?: {
    correctMessage?: string;
    incorrectMessage?: string;
  },
): {
  status: SqlGradingStatus;
  passed: boolean;
  earnedPoints: number;
  summaryMessage: string;
} {
  if (results.some((r) => r.status === 'grader_error')) {
    return {
      status: 'grader_error',
      passed: false,
      earnedPoints: 0,
      summaryMessage: 'Lỗi hệ thống chấm bài khi thực thi kiểm thử. Vui lòng thử lại sau.',
    };
  }

  const requiredResults = results.filter((r) => r.required);
  const allRequiredPassed =
    requiredResults.length > 0 && requiredResults.every((r) => r.passed);
  const passedCount = results.filter((r) => r.passed).length;

  if (allRequiredPassed && passedCount === results.length) {
    return {
      status: 'correct',
      passed: true,
      earnedPoints: question.points,
      summaryMessage:
        options?.correctMessage ??
        `Chính xác! Đạt ${passedCount}/${results.length} bộ kiểm thử (${question.points}/${question.points} điểm).`,
    };
  }

  const firstFail = results.find((r) => !r.passed);
  if (firstFail?.status === 'sql_error') {
    return {
      status: 'sql_error',
      passed: false,
      earnedPoints: 0,
      summaryMessage: `Lỗi SQL khi chấm trên "${firstFail.label}": ${firstFail.message}`,
    };
  }
  if (firstFail?.status === 'policy_rejected') {
    return {
      status: 'policy_rejected',
      passed: false,
      earnedPoints: 0,
      summaryMessage: firstFail.message,
    };
  }
  if (firstFail?.status === 'timeout') {
    return {
      status: 'timeout',
      passed: false,
      earnedPoints: 0,
      summaryMessage: firstFail.message,
    };
  }
  if (firstFail?.status === 'resource_limit') {
    return {
      status: 'resource_limit',
      passed: false,
      earnedPoints: 0,
      summaryMessage: firstFail.message,
    };
  }
  if (firstFail?.status === 'truncated') {
    return {
      status: 'truncated',
      passed: false,
      earnedPoints: 0,
      summaryMessage: firstFail.message,
    };
  }

  return {
    status: 'incorrect',
    passed: false,
    earnedPoints: 0,
    summaryMessage:
      options?.incorrectMessage ??
      `Chưa chính xác (${passedCount}/${results.length} bộ kiểm thử đạt). Kiểm tra lại điều kiện hoặc cấu trúc SQL.`,
  };
}

export async function deleteSandboxQuietly(
  sandboxRegistry: GradingSandboxRegistry,
  sandbox: { sandboxId: string; sandboxToken: string } | null,
): Promise<void> {
  if (!sandbox) return;
  try {
    await sandboxRegistry.deleteSandbox(sandbox.sandboxId, sandbox.sandboxToken);
  } catch {
    // Ignore cleanup errors on temporary grading sandbox
  }
}
