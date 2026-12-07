import type { GradingSandboxRegistry } from './gradeSql.ts';
import type {
  GradeSqlResponse,
  GradeTestCaseResult,
  SqlExecutionResult,
  SqlGradingStatus,
  SqlResultSetOutcome,
} from '../../../shared/sqlLabContract.ts';
import type { ServerConfig } from '../config.ts';
import { ALL_GRADING_DATASETS_BY_ID } from '../datasets/allGradingDatasets.ts';
import { RegistryError } from '../sandbox/sandboxRegistry.ts';
import { preValidateSqlExecution } from '../sql/sqlExecutor.ts';
import { getGradableQuestion, type GradableResultSetQuestion } from './gradingQuestionBank.ts';
import { compareResultSets } from './resultSetComparator.ts';

export class GraderInputError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function mapFailureOutcomeToStatus(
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
    message: 'Kết quả thực thi không ở dạng result_set hợp lệ.',
  };
}

function summarizeGradingStatus(
  question: GradableResultSetQuestion,
  results: GradeTestCaseResult[],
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
      summaryMessage: `Chính xác! Đạt ${passedCount}/${results.length} bộ kiểm thử (${question.points}/${question.points} điểm).`,
    };
  }

  const firstFail = results.find((r) => !r.passed);
  if (firstFail?.status === 'sql_error') {
    return {
      status: 'sql_error',
      passed: false,
      earnedPoints: 0,
      summaryMessage: `Lỗi SQL khi chấm trên "${firstFail.label}".`,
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
    summaryMessage: `Chưa chính xác (${passedCount}/${results.length} bộ kiểm thử đạt). Kiểm tra lại điều kiện lọc, gom nhóm hoặc xử lý biên.`,
  };
}

function buildImmediateRejectResponse(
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
    gradingMode: 'result_set',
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

export async function gradeResultSetSubmission(input: {
  questionId: string;
  sql: string;
  config: ServerConfig;
  sandboxRegistry: GradingSandboxRegistry;
}): Promise<GradeSqlResponse> {
  const question = getGradableQuestion(input.questionId);
  if (!question) {
    throw new GraderInputError(
      404,
      'QUESTION_NOT_FOUND',
      `Không tìm thấy câu hỏi "${input.questionId}" trong ngân hàng chấm tự động.`,
    );
  }

  if (question.gradingMode !== 'result_set') {
    throw new GraderInputError(
      400,
      'UNSUPPORTED_GRADING_MODE',
      `Câu hỏi "${input.questionId}" dùng chế độ "${question.gradingMode}", chưa hỗ trợ chấm tự động result_set.`,
    );
  }

  if (question.testCases.length === 0) {
    throw new GraderInputError(
      500,
      'NO_TEST_CASES_CONFIGURED',
      `Câu hỏi "${input.questionId}" chưa được cấu hình bộ kiểm thử.`,
    );
  }

  // Enforce execution policy + single read-only SELECT/WITH query in result_set grading mode
  const pre = preValidateSqlExecution(input.sql, 'single', input.config);
  if (!pre.ok) {
    if (pre.outcome.kind === 'resource_limit') {
      return buildImmediateRejectResponse(question, 'resource_limit', pre.outcome.message);
    }
    if (pre.outcome.kind === 'rejected_by_policy') {
      return buildImmediateRejectResponse(question, 'policy_rejected', pre.outcome.message);
    }
    return buildImmediateRejectResponse(question, 'grader_error', 'Lỗi kiểm tra cú pháp SQL.');
  }

  const stmt = pre.statements[0];
  const head = stmt?.parsed.tokens[0]?.upper ?? '';
  if (!stmt || stmt.kind !== 'read_query' || (head !== 'SELECT' && head !== 'WITH')) {
    return buildImmediateRejectResponse(
      question,
      'policy_rejected',
      'Chế độ chấm result_set chỉ cho phép đúng 1 câu truy vấn đọc (SELECT hoặc WITH ... SELECT).',
    );
  }

  const testCaseResults: GradeTestCaseResult[] = [];

  for (const tc of question.testCases) {
    const dataset = ALL_GRADING_DATASETS_BY_ID[tc.datasetId];
    if (!dataset) {
      testCaseResults.push({
        testCaseId: tc.id,
        label: tc.label,
        required: tc.required,
        passed: false,
        status: 'grader_error',
        durationMs: 0,
        message: `Lỗi hệ thống chấm: thiếu dataset "${tc.datasetId}".`,
      });
      continue;
    }

    let refSandbox: { sandboxId: string; sandboxToken: string } | null = null;
    let stuSandbox: { sandboxId: string; sandboxToken: string } | null = null;

    try {
      // Provision two clean, independent sandboxes from the same dataset
      refSandbox = await input.sandboxRegistry.createSandbox(tc.datasetId, dataset);
      stuSandbox = await input.sandboxRegistry.createSandbox(tc.datasetId, dataset);

      const refExec = await input.sandboxRegistry.executeSql(
        refSandbox.sandboxId,
        refSandbox.sandboxToken,
        question.referenceSolution,
        'single',
      );

      if (
        refExec.result.kind !== 'result_set' ||
        refExec.result.truncated ||
        (refExec.result.extraResultSets?.length ?? 0) > 0
      ) {
        testCaseResults.push({
          testCaseId: tc.id,
          label: tc.label,
          required: tc.required,
          passed: false,
          status: 'grader_error',
          durationMs: 0,
          message: 'Lỗi hệ thống chấm: lời giải tham chiếu không trả về result_set hợp lệ.',
        });
        continue;
      }

      const expectedRs: SqlResultSetOutcome = refExec.result;

      const stuExec = await input.sandboxRegistry.executeSql(
        stuSandbox.sandboxId,
        stuSandbox.sandboxToken,
        input.sql,
        'single',
      );

      if (stuExec.result.kind !== 'result_set') {
        const mapped = mapFailureOutcomeToStatus(stuExec.result);
        testCaseResults.push({
          testCaseId: tc.id,
          label: tc.label,
          required: tc.required,
          passed: false,
          status: mapped.status,
          durationMs:
            'durationMs' in stuExec.result && typeof stuExec.result.durationMs === 'number'
              ? stuExec.result.durationMs
              : 0,
          message: mapped.message,
        });
        continue;
      }

      if (stuExec.result.truncated) {
        const mapped = mapFailureOutcomeToStatus(stuExec.result);
        testCaseResults.push({
          testCaseId: tc.id,
          label: tc.label,
          required: tc.required,
          passed: false,
          status: mapped.status,
          durationMs: stuExec.result.durationMs,
          message: mapped.message,
        });
        continue;
      }

      if ((stuExec.result.extraResultSets?.length ?? 0) > 0) {
        testCaseResults.push({
          testCaseId: tc.id,
          label: tc.label,
          required: tc.required,
          passed: false,
          status: 'wrong_result',
          durationMs: stuExec.result.durationMs,
          message: 'Bài làm trả về nhiều bảng kết quả trong khi câu hỏi chỉ yêu cầu 1 bảng kết quả.',
        });
        continue;
      }

      const cmp = compareResultSets(expectedRs, stuExec.result, {
        columnNamePolicy: question.columnNamePolicy,
        rowOrderPolicy: question.rowOrderPolicy,
        numericTolerance: question.numericTolerance,
      });

      testCaseResults.push({
        testCaseId: tc.id,
        label: tc.label,
        required: tc.required,
        passed: cmp.match,
        status: cmp.match ? 'passed' : 'wrong_result',
        durationMs: stuExec.result.durationMs,
        message: cmp.message,
        diffSummary: cmp.diffSummary,
      });
    } catch (err) {
      if (err instanceof RegistryError && err.statusCode === 503) {
        throw err;
      }
      testCaseResults.push({
        testCaseId: tc.id,
        label: tc.label,
        required: tc.required,
        passed: false,
        status: 'grader_error',
        durationMs: 0,
        message:
          err instanceof Error
            ? `Lỗi hạ tầng chấm bài: ${err.message}`
            : 'Lỗi hạ tầng chấm bài không xác định.',
      });
    } finally {
      if (stuSandbox) {
        try {
          await input.sandboxRegistry.deleteSandbox(
            stuSandbox.sandboxId,
            stuSandbox.sandboxToken,
          );
        } catch {
          // Ignore cleanup errors on temporary sandbox
        }
      }
      if (refSandbox) {
        try {
          await input.sandboxRegistry.deleteSandbox(
            refSandbox.sandboxId,
            refSandbox.sandboxToken,
          );
        } catch {
          // Ignore cleanup errors on temporary sandbox
        }
      }
    }
  }

  const summary = summarizeGradingStatus(question, testCaseResults);
  const passedTestCases = testCaseResults.filter((r) => r.passed).length;

  return {
    questionId: question.id,
    gradingMode: 'result_set',
    status: summary.status,
    passed: summary.passed,
    earnedPoints: summary.earnedPoints,
    maxPoints: question.points,
    passedTestCases,
    totalTestCases: testCaseResults.length,
    testCaseResults,
    summaryMessage: summary.summaryMessage,
    gradedAt: new Date().toISOString(),
  };
}
