import type { GradeSqlResponse } from '../../../shared/sqlLabContract.ts';
import type { ServerConfig } from '../config.ts';
import type { SandboxRegistry } from '../sandbox/sandboxRegistry.ts';
import { gradeBehaviorSubmission } from './behaviorGrader.ts';
import { getGradableQuestion } from './gradingQuestionBank.ts';
import { GraderInputError } from './gradingUtils.ts';
import { gradeResultSetSubmission } from './resultSetGrader.ts';
import { gradeSchemaSubmission } from './schemaGrader.ts';
import { gradeStateSubmission } from './stateGrader.ts';

export type GradingSandboxRegistry = Pick<SandboxRegistry,
  'createSandbox' | 'deleteSandbox' | 'inspectGradingMetadata' | 'executeSql'>;

export async function gradeSqlSubmission(input: {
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

  switch (question.gradingMode) {
    case 'result_set':
      return await gradeResultSetSubmission(input);
    case 'schema':
      return await gradeSchemaSubmission({
        question,
        sql: input.sql,
        config: input.config,
        sandboxRegistry: input.sandboxRegistry,
      });
    case 'state':
      return await gradeStateSubmission({
        question,
        sql: input.sql,
        config: input.config,
        sandboxRegistry: input.sandboxRegistry,
      });
    case 'behavior':
      return await gradeBehaviorSubmission({
        question,
        sql: input.sql,
        config: input.config,
        sandboxRegistry: input.sandboxRegistry,
      });
  }
}
