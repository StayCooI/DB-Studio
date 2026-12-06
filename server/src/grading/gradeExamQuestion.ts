import type { ExamGradeQuestionRequest, ExamGradeQuestionResponse, SqlExecutionResult } from '../../../shared/sqlLabContract.ts';
import type { ServerConfig } from '../config.ts';
import { RegistryError, type SandboxRegistry } from '../sandbox/sandboxRegistry.ts';
import { gradeSqlSubmission, type GradingSandboxRegistry } from './gradeSql.ts';
import { getGradableQuestion } from './gradingQuestionBank.ts';
import { findScriptFailureOutcome, GraderInputError } from './gradingUtils.ts';

function isInfrastructureFailure(result: SqlExecutionResult): boolean {
  const failure = findScriptFailureOutcome(result);
  if (failure?.kind === 'resource_limit') return failure.limitType === 'concurrent_executions';
  return failure?.kind === 'execution_error' && (
    failure.sqlState?.startsWith('08') === true
    || /^(?:ECONN|EPIPE|ETIMEDOUT|PROTOCOL_|OPERATION_CANCELLED|ER_SERVER_SHUTDOWN|ER_CONNECTION_KILLED)/.test(failure.code)
  );
}

export async function gradeExamQuestion(
  input: ExamGradeQuestionRequest, config: ServerConfig, registry: SandboxRegistry,
): Promise<ExamGradeQuestionResponse> {
  const question = getGradableQuestion(input.questionId);
  if (!question?.testCases.length) {
    throw new GraderInputError(404, 'EXAM_QUESTION_NOT_GRADABLE', 'Câu này không có bộ kiểm thử tự động.');
  }
  if (question.datasetId !== input.datasetId || question.points !== input.maxPoints) {
    throw new GraderInputError(409, 'EXAM_QUESTION_METADATA_MISMATCH', 'Dataset hoặc thang điểm của câu đã thay đổi.');
  }

  let infrastructureError: string | undefined;
  const recordFailure = (error: unknown) => {
    infrastructureError ??= error instanceof RegistryError
      ? error.message : 'Lỗi hạ tầng MySQL trong khi chấm. Hãy thử lại.';
    throw error;
  };
  const sandboxes: GradingSandboxRegistry = {
    createSandbox: (...args) => registry.createSandbox(...args).catch(recordFailure),
    deleteSandbox: (...args) => registry.deleteSandbox(...args).catch((error: unknown) => {
      if (error instanceof RegistryError && ['SANDBOX_NOT_FOUND', 'SANDBOX_EXPIRED'].includes(error.code)) throw error;
      return recordFailure(error);
    }),
    inspectGradingMetadata: (...args) => registry.inspectGradingMetadata(...args).catch(recordFailure),
    executeSql: async (...args) => {
      const response = await registry.executeSql(...args).catch(recordFailure);
      if (response.cancellationUnconfirmed || isInfrastructureFailure(response.result)) {
        recordFailure(new RegistryError(503, 'EXAM_GRADING_INFRASTRUCTURE', 'Runner mất kết nối, hết lượt thực thi hoặc chưa xác nhận truy vấn đã dừng.'));
      }
      return response;
    },
  };
  const grade = await gradeSqlSubmission({ questionId: question.id, sql: input.sql, config, sandboxRegistry: sandboxes });
  return { grade, ...(infrastructureError ? { infrastructureError } : {}) };
}
