import type { GradingSandboxRegistry } from './gradeSql.ts';
import type {
  GradeSqlResponse,
  GradeTestCaseResult,
  SqlExecutionResult,
  SqlResultSetOutcome,
} from '../../../shared/sqlLabContract.ts';
import type { ServerConfig } from '../config.ts';
import { ALL_GRADING_DATASETS_BY_ID as GRADING_DATASETS_BY_ID } from '../datasets/allGradingDatasets.ts';
import { RegistryError } from '../sandbox/sandboxRegistry.ts';
import { preValidateSqlExecution } from '../sql/sqlExecutor.ts';
import type { GradableResultSetQuestion } from './gradingQuestionBank.ts';
import {
  buildImmediateRejectResponse,
  deleteSandboxQuietly,
  extractDurationMs,
  findScriptFailureOutcome,
  mapFailureOutcomeToStatus,
  summarizeGradingStatus,
} from './gradingUtils.ts';
import { compareResultSets } from './resultSetComparator.ts';

const REF_SQL_TOTAL_GT_2 = `
SELECT DISTINCT s.MASV, s.TENSV, s.KHOA
FROM SINHVIEN s
JOIN DIEMHP d ON d.MASV = s.MASV
GROUP BY s.MASV, s.TENSV, s.KHOA, d.MAHP
HAVING COUNT(*) > 2
`;

const REF_SQL_RETAKES_GT_2 = `
SELECT DISTINCT s.MASV, s.TENSV, s.KHOA
FROM SINHVIEN s
JOIN DIEMHP d ON d.MASV = s.MASV
GROUP BY s.MASV, s.TENSV, s.KHOA, d.MAHP
HAVING COUNT(*) > 3
`;

function escapeProcIdent(name: string): string {
  return `\`${name.replace(/`/g, '``')}\``;
}

export async function gradeBehaviorSubmission(input: {
  question: GradableResultSetQuestion;
  sql: string;
  config: ServerConfig;
  sandboxRegistry: GradingSandboxRegistry;
}): Promise<GradeSqlResponse> {
  const { question, sql, config, sandboxRegistry } = input;
  const pre = preValidateSqlExecution(sql, 'script', config);
  if (!pre.ok) {
    if (pre.outcome.kind === 'resource_limit') {
      return buildImmediateRejectResponse(question, 'resource_limit', pre.outcome.message);
    }
    if (pre.outcome.kind === 'rejected_by_policy') {
      return buildImmediateRejectResponse(question, 'policy_rejected', pre.outcome.message);
    }
    return buildImmediateRejectResponse(question, 'grader_error', 'Lỗi kiểm tra cú pháp SQL.');
  }

  if (question.viewSpec) {
    return await gradeViewBehavior(question, sql, sandboxRegistry);
  }
  if (question.procedureSpec) {
    return await gradeProcedureBehavior(question, sql, sandboxRegistry);
  }
  if (question.triggerSpec) {
    return await gradeTriggerBehavior(question, sql, sandboxRegistry);
  }

  if (question.testCases.length === 0) {
    return buildImmediateRejectResponse(
      question,
      'grader_error',
      'Câu hỏi behavior chưa được cấu hình bộ kiểm thử.',
    );
  }

  let allMatchTotalGt2 = true;
  let allMatchRetakesGt2 = true;
  const testCaseResults: GradeTestCaseResult[] = [];

  for (const tc of question.testCases) {
    const dataset = GRADING_DATASETS_BY_ID[tc.datasetId];
    if (!dataset) {
      allMatchTotalGt2 = false;
      allMatchRetakesGt2 = false;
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

    let refSbx: { sandboxId: string; sandboxToken: string } | null = null;
    let stuSbx: { sandboxId: string; sandboxToken: string } | null = null;

    try {
      refSbx = await sandboxRegistry.createSandbox(tc.datasetId, dataset);
      stuSbx = await sandboxRegistry.createSandbox(tc.datasetId, dataset);

      const refA = await sandboxRegistry.executeSql(
        refSbx.sandboxId,
        refSbx.sandboxToken,
        REF_SQL_TOTAL_GT_2,
        'single',
      );
      const refB = await sandboxRegistry.executeSql(
        refSbx.sandboxId,
        refSbx.sandboxToken,
        REF_SQL_RETAKES_GT_2,
        'single',
      );

      if (refA.result.kind !== 'result_set' || refB.result.kind !== 'result_set') {
        allMatchTotalGt2 = false;
        allMatchRetakesGt2 = false;
        testCaseResults.push({
          testCaseId: tc.id,
          label: tc.label,
          required: tc.required,
          passed: false,
          status: 'grader_error',
          durationMs: 0,
          message: 'Lỗi hệ thống chấm: không thể tính kết quả tham chiếu B.8.',
        });
        continue;
      }

      const expectedA: SqlResultSetOutcome = refA.result;
      const expectedB: SqlResultSetOutcome = refB.result;

      const stuCreateExec = await sandboxRegistry.executeSql(
        stuSbx.sandboxId,
        stuSbx.sandboxToken,
        sql,
        'script',
      );
      const createDurationMs = extractDurationMs(stuCreateExec.result);
      const createFailure = findScriptFailureOutcome(stuCreateExec.result);

      if (createFailure) {
        allMatchTotalGt2 = false;
        allMatchRetakesGt2 = false;
        const mapped = mapFailureOutcomeToStatus(createFailure);
        testCaseResults.push({
          testCaseId: tc.id,
          label: tc.label,
          required: tc.required,
          passed: false,
          status: mapped.status,
          durationMs: createDurationMs,
          message: mapped.message,
        });
        continue;
      }

      const meta = await sandboxRegistry.inspectGradingMetadata(
        stuSbx.sandboxId,
        stuSbx.sandboxToken,
      );
      const procedures = meta.routines.filter((r) => r.type === 'PROCEDURE');

      if (procedures.length === 0) {
        allMatchTotalGt2 = false;
        allMatchRetakesGt2 = false;
        testCaseResults.push({
          testCaseId: tc.id,
          label: tc.label,
          required: tc.required,
          passed: false,
          status: 'wrong_result',
          durationMs: createDurationMs,
          message:
            'Chưa thấy Stored Procedure nào được tạo. Kiểm tra lại cú pháp CREATE PROCEDURE và DELIMITER.',
        });
        continue;
      }

      if (procedures.length > 1) {
        allMatchTotalGt2 = false;
        allMatchRetakesGt2 = false;
        testCaseResults.push({
          testCaseId: tc.id,
          label: tc.label,
          required: tc.required,
          passed: false,
          status: 'wrong_result',
          durationMs: createDurationMs,
          message: `Phát hiện nhiều Stored Procedure (${procedures.map((p) => p.name).join(', ')}). Vui lòng chỉ tạo 1 Stored Procedure cho câu B.8.`,
        });
        continue;
      }

      const proc = procedures[0];
      if (proc.parameterCount > 0) {
        allMatchTotalGt2 = false;
        allMatchRetakesGt2 = false;
        testCaseResults.push({
          testCaseId: tc.id,
          label: tc.label,
          required: tc.required,
          passed: false,
          status: 'wrong_result',
          durationMs: createDurationMs,
          message: `Stored Procedure "${proc.name}" đang có ${proc.parameterCount} tham số, trong khi câu B.8 yêu cầu procedure không tham số.`,
        });
        continue;
      }

      const callExec = await sandboxRegistry.executeSql(
        stuSbx.sandboxId,
        stuSbx.sandboxToken,
        `CALL ${escapeProcIdent(proc.name)}()`,
        'single',
      );
      const totalDurationMs = createDurationMs + extractDurationMs(callExec.result);

      if (callExec.result.kind === 'statement_result') {
        allMatchTotalGt2 = false;
        allMatchRetakesGt2 = false;
        testCaseResults.push({
          testCaseId: tc.id,
          label: tc.label,
          required: tc.required,
          passed: false,
          status: 'wrong_result',
          durationMs: totalDurationMs,
          message: `Stored Procedure "${proc.name}" không trả về bảng kết quả nào (thiếu SELECT bên trong BEGIN ... END).`,
        });
        continue;
      }

      if (callExec.result.kind !== 'result_set') {
        allMatchTotalGt2 = false;
        allMatchRetakesGt2 = false;
        const mapped = mapFailureOutcomeToStatus(callExec.result);
        testCaseResults.push({
          testCaseId: tc.id,
          label: tc.label,
          required: tc.required,
          passed: false,
          status: mapped.status,
          durationMs: totalDurationMs,
          message: mapped.message,
        });
        continue;
      }

      if (callExec.result.truncated) {
        allMatchTotalGt2 = false;
        allMatchRetakesGt2 = false;
        const mapped = mapFailureOutcomeToStatus(callExec.result);
        testCaseResults.push({
          testCaseId: tc.id,
          label: tc.label,
          required: tc.required,
          passed: false,
          status: mapped.status,
          durationMs: totalDurationMs,
          message: mapped.message,
        });
        continue;
      }

      if ((callExec.result.extraResultSets?.length ?? 0) > 0) {
        allMatchTotalGt2 = false;
        allMatchRetakesGt2 = false;
        testCaseResults.push({
          testCaseId: tc.id,
          label: tc.label,
          required: tc.required,
          passed: false,
          status: 'wrong_result',
          durationMs: totalDurationMs,
          message: `Stored Procedure "${proc.name}" trả về nhiều bảng kết quả trong khi đề chỉ yêu cầu 1 danh sách sinh viên.`,
        });
        continue;
      }

      const cmpA = compareResultSets(expectedA, callExec.result, {
        columnNamePolicy: question.columnNamePolicy,
        rowOrderPolicy: question.rowOrderPolicy,
        numericTolerance: question.numericTolerance,
      });
      const cmpB = compareResultSets(expectedB, callExec.result, {
        columnNamePolicy: question.columnNamePolicy,
        rowOrderPolicy: question.rowOrderPolicy,
        numericTolerance: question.numericTolerance,
      });

      if (!cmpA.match) allMatchTotalGt2 = false;
      if (!cmpB.match) allMatchRetakesGt2 = false;

      const passed = cmpA.match || cmpB.match;
      let message: string;
      if (cmpA.match && cmpB.match) {
        message = `Procedure "${proc.name}" trả về kết quả chính xác (${callExec.result.rowCount} dòng).`;
      } else if (cmpA.match) {
        message = `Procedure "${proc.name}" khớp theo cách hiểu tổng số lần học > 2 (>= 3 lần, ${callExec.result.rowCount} dòng).`;
      } else if (cmpB.match) {
        message = `Procedure "${proc.name}" khớp theo cách hiểu số lần học lại (không tính lần đầu) > 2 (>= 4 lần, ${callExec.result.rowCount} dòng).`;
      } else {
        message = `Procedure "${proc.name}" trả về kết quả chưa đúng: ${cmpA.message}`;
      }

      testCaseResults.push({
        testCaseId: tc.id,
        label: tc.label,
        required: tc.required,
        passed,
        status: passed ? 'passed' : 'wrong_result',
        durationMs: totalDurationMs,
        message,
        diffSummary: passed ? undefined : cmpA.diffSummary,
      });
    } catch (err) {
      if (err instanceof RegistryError && err.statusCode === 503) {
        throw err;
      }
      allMatchTotalGt2 = false;
      allMatchRetakesGt2 = false;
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
      await deleteSandboxQuietly(sandboxRegistry, stuSbx);
      await deleteSandboxQuietly(sandboxRegistry, refSbx);
    }
  }

  // Ensure consistency across test cases: must match one consistent interpretation
  const consistentPass =
    testCaseResults.every((r) => r.passed) && (allMatchTotalGt2 || allMatchRetakesGt2);

  let correctMessage = `Chính xác! Đạt ${testCaseResults.length}/${testCaseResults.length} bộ kiểm thử.`;
  if (consistentPass) {
    if (allMatchTotalGt2 && !allMatchRetakesGt2) {
      correctMessage = `Chính xác! Đạt ${testCaseResults.length}/${testCaseResults.length} bộ kiểm thử theo cách hiểu tổng số lần học một học phần > 2 (>= 3 lần).`;
    } else if (allMatchRetakesGt2 && !allMatchTotalGt2) {
      correctMessage = `Chính xác! Đạt ${testCaseResults.length}/${testCaseResults.length} bộ kiểm thử theo cách hiểu số lần học lại (không tính lần đầu) > 2 (>= 4 lần).`;
    }
  }

  const summary = summarizeGradingStatus(question, testCaseResults, {
    correctMessage,
    incorrectMessage:
      'Stored Procedure chưa trả về đúng danh sách sinh viên (MASV, TENSV, KHOA). Kiểm tra lại GROUP BY theo (MASV, MAHP), HAVING và SELECT DISTINCT.',
  });

  const allIndividualPassed = testCaseResults.every((r) => r.passed);
  const finalPassed = consistentPass;
  const finalStatus =
    !consistentPass && allIndividualPassed ? 'incorrect' : summary.status;
  const finalEarnedPoints = finalPassed ? summary.earnedPoints : 0;
  const finalSummaryMessage =
    !consistentPass && allIndividualPassed
      ? 'Stored Procedure không nhất quán giữa các bộ kiểm thử (khớp cách hiểu tổng số lần học > 2 ở bộ này nhưng lại khớp cách hiểu số lần học lại > 2 ở bộ khác). Vui lòng dùng một tiêu chí nhất quán.'
      : summary.summaryMessage;

  return {
    questionId: question.id,
    gradingMode: 'behavior',
    status: finalStatus,
    passed: finalPassed,
    earnedPoints: finalEarnedPoints,
    maxPoints: question.points,
    passedTestCases: testCaseResults.filter((r) => r.passed).length,
    totalTestCases: testCaseResults.length,
    testCaseResults,
    summaryMessage: finalSummaryMessage,
    gradedAt: new Date().toISOString(),
  };
}

function getStatementOutcome(result: SqlExecutionResult, idx: number) {
  if (result.kind === 'script_result') {
    return result.statements[idx] ?? null;
  }
  return idx === 0 ? result : null;
}

function buildIncorrectBehaviorResponse(
  question: GradableResultSetQuestion,
  testCaseId: string,
  label: string,
  message: string,
): GradeSqlResponse {
  return {
    questionId: question.id,
    gradingMode: 'behavior',
    status: 'incorrect',
    passed: false,
    earnedPoints: 0,
    maxPoints: question.points,
    passedTestCases: 0,
    totalTestCases: 1,
    testCaseResults: [
      {
        testCaseId,
        label,
        required: true,
        passed: false,
        status: 'wrong_result',
        durationMs: 0,
        message,
      },
    ],
    summaryMessage: message,
    gradedAt: new Date().toISOString(),
  };
}

async function gradeViewBehavior(
  question: GradableResultSetQuestion,
  sql: string,
  sandboxRegistry: GradingSandboxRegistry,
): Promise<GradeSqlResponse> {
  if (question.testCases.length === 0) {
    return buildImmediateRejectResponse(
      question,
      'grader_error',
      'Câu hỏi VIEW chưa được cấu hình bộ kiểm thử.',
    );
  }

  const testCaseResults: GradeTestCaseResult[] = [];
  for (const tc of question.testCases) {
    const dataset = GRADING_DATASETS_BY_ID[tc.datasetId];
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

    let refSbx: { sandboxId: string; sandboxToken: string } | null = null;
    let stuSbx: { sandboxId: string; sandboxToken: string } | null = null;
    try {
      refSbx = await sandboxRegistry.createSandbox(tc.datasetId, dataset);
      stuSbx = await sandboxRegistry.createSandbox(tc.datasetId, dataset);

      const refCreate = await sandboxRegistry.executeSql(
        refSbx.sandboxId,
        refSbx.sandboxToken,
        question.referenceSolution,
        'script',
      );
      if (findScriptFailureOutcome(refCreate.result)) {
        testCaseResults.push({
          testCaseId: tc.id,
          label: tc.label,
          required: tc.required,
          passed: false,
          status: 'grader_error',
          durationMs: 0,
          message: 'Lỗi hệ thống chấm: không thể tạo VIEW tham chiếu.',
        });
        continue;
      }
      const refMeta = await sandboxRegistry.inspectGradingMetadata(
        refSbx.sandboxId,
        refSbx.sandboxToken,
      );
      const refViews = refMeta.tables.filter((t) => t.tableType === 'VIEW');
      if (refViews.length !== 1) {
        testCaseResults.push({
          testCaseId: tc.id,
          label: tc.label,
          required: tc.required,
          passed: false,
          status: 'grader_error',
          durationMs: 0,
          message: 'Lỗi hệ thống chấm: VIEW tham chiếu không hợp lệ.',
        });
        continue;
      }
      const refSelect = await sandboxRegistry.executeSql(
        refSbx.sandboxId,
        refSbx.sandboxToken,
        `SELECT * FROM ${escapeProcIdent(refViews[0].name)};`,
        'single',
      );
      if (refSelect.result.kind !== 'result_set') {
        testCaseResults.push({
          testCaseId: tc.id,
          label: tc.label,
          required: tc.required,
          passed: false,
          status: 'grader_error',
          durationMs: 0,
          message: 'Lỗi hệ thống chấm: không thể truy vấn VIEW tham chiếu.',
        });
        continue;
      }

      const stuCreate = await sandboxRegistry.executeSql(
        stuSbx.sandboxId,
        stuSbx.sandboxToken,
        sql,
        'script',
      );
      const durationMs = extractDurationMs(stuCreate.result);
      const createFailure = findScriptFailureOutcome(stuCreate.result);
      if (createFailure) {
        const mapped = mapFailureOutcomeToStatus(createFailure);
        testCaseResults.push({
          testCaseId: tc.id,
          label: tc.label,
          required: tc.required,
          passed: false,
          status: mapped.status,
          durationMs,
          message: mapped.message,
        });
        continue;
      }

      const stuMeta = await sandboxRegistry.inspectGradingMetadata(
        stuSbx.sandboxId,
        stuSbx.sandboxToken,
      );
      const stuViews = stuMeta.tables.filter((t) => t.tableType === 'VIEW');
      if (stuViews.length === 0) {
        testCaseResults.push({
          testCaseId: tc.id,
          label: tc.label,
          required: tc.required,
          passed: false,
          status: 'wrong_result',
          durationMs,
          message: 'Chưa thấy VIEW nào được tạo. Kiểm tra lại cú pháp CREATE VIEW.',
        });
        continue;
      }
      if (stuViews.length > 1) {
        testCaseResults.push({
          testCaseId: tc.id,
          label: tc.label,
          required: tc.required,
          passed: false,
          status: 'wrong_result',
          durationMs,
          message: `Phát hiện ${stuViews.length} VIEW (${stuViews.map((v) => v.name).join(', ')}). Mỗi bài chỉ nên tạo 1 VIEW.`,
        });
        continue;
      }

      const stuSelect = await sandboxRegistry.executeSql(
        stuSbx.sandboxId,
        stuSbx.sandboxToken,
        `SELECT * FROM ${escapeProcIdent(stuViews[0].name)};`,
        'single',
      );
      const selectDuration = durationMs + extractDurationMs(stuSelect.result);
      const selectFailure = findScriptFailureOutcome(stuSelect.result);
      if (selectFailure) {
        const mapped = mapFailureOutcomeToStatus(selectFailure);
        testCaseResults.push({
          testCaseId: tc.id,
          label: tc.label,
          required: tc.required,
          passed: false,
          status: mapped.status,
          durationMs: selectDuration,
          message: `Lỗi khi truy vấn VIEW "${stuViews[0].name}": ${mapped.message}`,
        });
        continue;
      }
      if (stuSelect.result.kind !== 'result_set') {
        testCaseResults.push({
          testCaseId: tc.id,
          label: tc.label,
          required: tc.required,
          passed: false,
          status: 'wrong_result',
          durationMs: selectDuration,
          message: `VIEW "${stuViews[0].name}" không trả về tập kết quả hợp lệ.`,
        });
        continue;
      }
      if (stuSelect.result.truncated) {
        testCaseResults.push({
          testCaseId: tc.id,
          label: tc.label,
          required: tc.required,
          passed: false,
          status: 'truncated',
          durationMs: selectDuration,
          message: 'Kết quả truy vấn VIEW bị cắt bớt do vượt giới hạn.',
        });
        continue;
      }

      const cmp = compareResultSets(refSelect.result, stuSelect.result, {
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
        durationMs: selectDuration,
        message: cmp.match
          ? `VIEW "${stuViews[0].name}" trả về đúng ${stuSelect.result.rowCount} dòng.`
          : cmp.message,
        diffSummary: cmp.diffSummary,
      });
    } catch (err) {
      if (err instanceof RegistryError && err.statusCode === 503) throw err;
      testCaseResults.push({
        testCaseId: tc.id,
        label: tc.label,
        required: tc.required,
        passed: false,
        status: 'grader_error',
        durationMs: 0,
        message: err instanceof Error ? `Lỗi hạ tầng chấm bài: ${err.message}` : 'Lỗi hạ tầng chấm bài.',
      });
    } finally {
      await deleteSandboxQuietly(sandboxRegistry, stuSbx);
      await deleteSandboxQuietly(sandboxRegistry, refSbx);
    }
  }

  const summary = summarizeGradingStatus(question, testCaseResults, {
    correctMessage: `Chính xác! VIEW đạt ${testCaseResults.length}/${testCaseResults.length} bộ kiểm thử.`,
    incorrectMessage: 'VIEW chưa trả về đúng kết quả mong đợi. Xem chi tiết sai khác bên dưới.',
  });

  return {
    questionId: question.id,
    gradingMode: 'behavior',
    status: summary.status,
    passed: summary.passed,
    earnedPoints: summary.earnedPoints,
    maxPoints: question.points,
    passedTestCases: testCaseResults.filter((r) => r.passed).length,
    totalTestCases: testCaseResults.length,
    testCaseResults,
    summaryMessage: summary.summaryMessage,
    gradedAt: new Date().toISOString(),
  };
}

async function gradeProcedureBehavior(
  question: GradableResultSetQuestion,
  sql: string,
  sandboxRegistry: GradingSandboxRegistry,
): Promise<GradeSqlResponse> {
  const spec = question.procedureSpec!;
  const datasetId = question.testCases[0]?.datasetId ?? question.datasetId;
  const dataset = GRADING_DATASETS_BY_ID[datasetId];
  if (!dataset) {
    return buildImmediateRejectResponse(
      question,
      'grader_error',
      `Lỗi hệ thống chấm: thiếu dataset "${datasetId}".`,
    );
  }

  let refSbx: { sandboxId: string; sandboxToken: string } | null = null;
  let stuSbx: { sandboxId: string; sandboxToken: string } | null = null;

  try {
    refSbx = await sandboxRegistry.createSandbox(datasetId, dataset);
    stuSbx = await sandboxRegistry.createSandbox(datasetId, dataset);

    const createExec = await sandboxRegistry.executeSql(
      stuSbx.sandboxId,
      stuSbx.sandboxToken,
      sql,
      'script',
    );
    const createDuration = extractDurationMs(createExec.result);
    const createFailure = findScriptFailureOutcome(createExec.result);
    if (createFailure) {
      const mapped = mapFailureOutcomeToStatus(createFailure);
      return buildImmediateRejectResponse(
        question,
        mapped.status === 'sql_error'
          ? 'sql_error'
          : mapped.status === 'timeout'
            ? 'timeout'
            : mapped.status === 'policy_rejected'
              ? 'policy_rejected'
              : 'resource_limit',
        mapped.message,
      );
    }

    const meta = await sandboxRegistry.inspectGradingMetadata(
      stuSbx.sandboxId,
      stuSbx.sandboxToken,
    );
    const procs = meta.routines.filter((r) => r.type === 'PROCEDURE');
    if (procs.length === 0) {
      return buildIncorrectBehaviorResponse(
        question,
        'tc-proc-exists',
        'Kiểm tra Stored Procedure được tạo',
        'Chưa thấy Stored Procedure nào được tạo. Kiểm tra lại cú pháp CREATE PROCEDURE và DELIMITER.',
      );
    }
    if (procs.length > 1) {
      return buildIncorrectBehaviorResponse(
        question,
        'tc-proc-exists',
        'Kiểm tra Stored Procedure được tạo',
        `Phát hiện ${procs.length} Stored Procedure (${procs.map((p) => p.name).join(', ')}). Mỗi bài chỉ nên tạo 1 procedure.`,
      );
    }

    const proc = procs[0];
    const params = meta.routineParameters.filter(
      (p) => p.routineName.toUpperCase() === proc.name.toUpperCase(),
    );
    const inCount = params.filter((p) => p.mode === 'IN').length;
    const outCount = params.filter((p) => p.mode === 'OUT' || p.mode === 'INOUT').length;

    if (spec.expectedInParams !== undefined && inCount !== spec.expectedInParams) {
      return buildIncorrectBehaviorResponse(
        question,
        'tc-proc-params',
        'Kiểm tra chữ ký tham số',
        `Procedure "${proc.name}" cần ${spec.expectedInParams} tham số IN (hiện có ${inCount}).`,
      );
    }
    if (spec.expectedOutParams !== undefined && outCount !== spec.expectedOutParams) {
      return buildIncorrectBehaviorResponse(
        question,
        'tc-proc-params',
        'Kiểm tra chữ ký tham số',
        `Procedure "${proc.name}" cần ${spec.expectedOutParams} tham số OUT/INOUT (hiện có ${outCount}).`,
      );
    }

    const testCaseResults: GradeTestCaseResult[] = [];
    const altMatches: boolean[] = [];

    for (let i = 0; i < spec.invocations.length; i += 1) {
      const inv = spec.invocations[i];
      const shouldIsolate = Boolean(spec.isolatePerInvocation || inv.isolate);
      let invSbx: { sandboxId: string; sandboxToken: string } | null = null;
      let targetSbx = stuSbx;
      let invCreateDuration = 0;

      try {
        if (shouldIsolate && i > 0) {
          invSbx = await sandboxRegistry.createSandbox(datasetId, dataset);
          const reCreateExec = await sandboxRegistry.executeSql(
            invSbx.sandboxId,
            invSbx.sandboxToken,
            sql,
            'script',
          );
          invCreateDuration = extractDurationMs(reCreateExec.result);
          const reCreateFail = findScriptFailureOutcome(reCreateExec.result);
          if (reCreateFail) {
            const mapped = mapFailureOutcomeToStatus(reCreateFail);
            testCaseResults.push({
              testCaseId: `tc-proc-${i + 1}`,
              label: inv.label,
              required: true,
              passed: false,
              status: mapped.status,
              durationMs: invCreateDuration,
              message: mapped.message,
            });
            continue;
          }
          targetSbx = invSbx;
        }

        const initStmts = inv.initVarsSql ?? [];
        const outVars = Array.from({ length: inv.outParamCount ?? 0 }, (_, idx) => `@__out_${idx}`);
        const allArgs = [...inv.callArgsSql, ...outVars].join(', ');
        const scriptParts = [
          ...initStmts.map((s) => (s.trim().endsWith(';') ? s.trim() : `${s.trim()};`)),
          `CALL ${escapeProcIdent(proc.name)}(${allArgs});`,
          ...(outVars.length > 0 ? [`SELECT ${outVars.join(', ')};`] : []),
        ];
        const callSql = scriptParts.join(' ');
        const callStmtIndex = initStmts.length;
        const outStmtIndex = initStmts.length + 1;

        const callExec = await sandboxRegistry.executeSql(
          targetSbx.sandboxId,
          targetSbx.sandboxToken,
          callSql,
          'script',
        );
        const durationMs = createDuration + invCreateDuration + extractDurationMs(callExec.result);
        const callFailure = findScriptFailureOutcome(callExec.result);
        if (callFailure) {
          const mapped = mapFailureOutcomeToStatus(callFailure);
          testCaseResults.push({
            testCaseId: `tc-proc-${i + 1}`,
            label: inv.label,
            required: true,
            passed: false,
            status: mapped.status,
            durationMs,
            message: mapped.message,
          });
          continue;
        }

        let passed = true;
        let isTruncated = false;
        const messages: string[] = [];

        if (inv.expectedResultSetSql) {
          const callOutcome = getStatementOutcome(callExec.result, callStmtIndex);
          if (!callOutcome || callOutcome.kind !== 'result_set') {
            passed = false;
            messages.push('Procedure không trả về bảng kết quả (SELECT) như mong đợi.');
          } else if (callOutcome.truncated) {
            passed = false;
            isTruncated = true;
            messages.push('Kết quả trả về của Procedure bị cắt bớt do vượt giới hạn.');
          } else {
            const candidateSqls = [
              inv.expectedResultSetSql,
              ...(inv.expectedResultSetSqlAlternatives ?? []),
            ];
            if (altMatches.length === 0) {
              for (let a = 0; a < candidateSqls.length; a += 1) {
                altMatches.push(true);
              }
            }

            let anyMatched = false;
            let primaryMsg = '';
            for (let a = 0; a < candidateSqls.length; a += 1) {
              const refRes = await sandboxRegistry.executeSql(
                refSbx.sandboxId,
                refSbx.sandboxToken,
                candidateSqls[a],
                'single',
              );
              if (refRes.result.kind !== 'result_set' || refRes.result.truncated) {
                altMatches[a] = false;
                continue;
              }
              const cmp = compareResultSets(refRes.result, callOutcome, {
                columnNamePolicy: question.columnNamePolicy,
                rowOrderPolicy: question.rowOrderPolicy,
                numericTolerance: question.numericTolerance,
              });
              if (a === 0) primaryMsg = cmp.message;
              if (cmp.match) {
                anyMatched = true;
              } else {
                altMatches[a] = false;
              }
            }
            if (!anyMatched) {
              passed = false;
              messages.push(primaryMsg || 'Kết quả trả về của Procedure chưa khớp.');
            }
          }
        }

        if (passed && inv.expectedOutValues && inv.expectedOutValues.length > 0) {
          const outOutcome = getStatementOutcome(callExec.result, outStmtIndex);
          if (!outOutcome || outOutcome.kind !== 'result_set' || outOutcome.rows.length === 0) {
            passed = false;
            messages.push('Không đọc được giá trị tham số OUT/INOUT.');
          } else if (outOutcome.truncated) {
            passed = false;
            isTruncated = true;
            messages.push('Kết quả tham số OUT/INOUT bị cắt bớt.');
          } else {
            const actualRow = outOutcome.rows[0];
            for (let k = 0; k < inv.expectedOutValues.length; k += 1) {
              const expVal = inv.expectedOutValues[k];
              const actVal = actualRow[k] ?? null;
              const numMatch =
                typeof expVal === 'number' &&
                actVal !== null &&
                !Number.isNaN(Number(actVal)) &&
                Math.abs(Number(actVal) - expVal) <= (question.numericTolerance ?? 1e-6);
              if (!numMatch && String(actVal) !== String(expVal)) {
                passed = false;
                messages.push(
                  `Tham số OUT/INOUT thứ ${k + 1} nhận giá trị ${String(actVal)}, mong đợi ${String(expVal)}.`,
                );
              }
            }
          }
        }

        if (passed && inv.verifyDataSql && inv.expectedDataSql) {
          const stuData = await sandboxRegistry.executeSql(
            targetSbx.sandboxId,
            targetSbx.sandboxToken,
            inv.verifyDataSql,
            'single',
          );
          const refData = await sandboxRegistry.executeSql(
            refSbx.sandboxId,
            refSbx.sandboxToken,
            inv.expectedDataSql,
            'single',
          );
          if (stuData.result.kind !== 'result_set' || refData.result.kind !== 'result_set') {
            passed = false;
            messages.push('Không kiểm tra được trạng thái dữ liệu sau khi gọi procedure.');
          } else if (stuData.result.truncated || refData.result.truncated) {
            passed = false;
            isTruncated = true;
            messages.push('Kết quả kiểm tra dữ liệu bị cắt bớt do vượt giới hạn.');
          } else {
            const cmp = compareResultSets(refData.result, stuData.result, {
              columnNamePolicy: 'ignore',
              rowOrderPolicy: 'ordered',
              numericTolerance: question.numericTolerance,
            });
            if (!cmp.match) {
              passed = false;
              messages.push(cmp.message);
            }
          }
        }

        testCaseResults.push({
          testCaseId: `tc-proc-${i + 1}`,
          label: inv.label,
          required: true,
          passed,
          status: passed ? 'passed' : isTruncated ? 'truncated' : 'wrong_result',
          durationMs,
          message: passed ? `${inv.label}: chính xác.` : messages.join(' '),
        });
      } finally {
        if (invSbx) {
          await deleteSandboxQuietly(sandboxRegistry, invSbx);
        }
      }
    }

    const consistentAlternativeOk =
      altMatches.length === 0 || altMatches.some((ok) => ok);
    if (!consistentAlternativeOk && testCaseResults.every((r) => r.passed)) {
      for (const r of testCaseResults) {
        r.passed = false;
        r.status = 'wrong_result';
        r.message = 'Kết quả không nhất quán giữa các bộ tham số (trộn lẫn các cách hiểu khác nhau).';
      }
    }

    const summary = summarizeGradingStatus(question, testCaseResults, {
      correctMessage: `Chính xác! Procedure "${proc.name}" đạt ${testCaseResults.length}/${testCaseResults.length} lượt gọi kiểm thử.`,
      incorrectMessage: `Procedure "${proc.name}" chưa đạt đầy đủ các lượt gọi kiểm thử.`,
    });

    return {
      questionId: question.id,
      gradingMode: 'behavior',
      status: summary.status,
      passed: summary.passed,
      earnedPoints: summary.earnedPoints,
      maxPoints: question.points,
      passedTestCases: testCaseResults.filter((r) => r.passed).length,
      totalTestCases: testCaseResults.length,
      testCaseResults,
      summaryMessage: summary.summaryMessage,
      gradedAt: new Date().toISOString(),
    };
  } catch (err) {
    if (err instanceof RegistryError && err.statusCode === 503) throw err;
    return buildImmediateRejectResponse(
      question,
      'grader_error',
      err instanceof Error ? `Lỗi hạ tầng chấm bài: ${err.message}` : 'Lỗi hạ tầng chấm bài.',
    );
  } finally {
    await deleteSandboxQuietly(sandboxRegistry, stuSbx);
    await deleteSandboxQuietly(sandboxRegistry, refSbx);
  }
}

async function gradeTriggerBehavior(
  question: GradableResultSetQuestion,
  sql: string,
  sandboxRegistry: GradingSandboxRegistry,
): Promise<GradeSqlResponse> {
  const spec = question.triggerSpec!;
  const datasetId = question.testCases[0]?.datasetId ?? question.datasetId;
  const dataset = GRADING_DATASETS_BY_ID[datasetId];
  if (!dataset) {
    return buildImmediateRejectResponse(
      question,
      'grader_error',
      `Lỗi hệ thống chấm: thiếu dataset "${datasetId}".`,
    );
  }

  let refSbx: { sandboxId: string; sandboxToken: string } | null = null;
  let stuSbx: { sandboxId: string; sandboxToken: string } | null = null;

  try {
    refSbx = await sandboxRegistry.createSandbox(datasetId, dataset);
    stuSbx = await sandboxRegistry.createSandbox(datasetId, dataset);

    const createExec = await sandboxRegistry.executeSql(
      stuSbx.sandboxId,
      stuSbx.sandboxToken,
      sql,
      'script',
    );
    const createDuration = extractDurationMs(createExec.result);
    const createFailure = findScriptFailureOutcome(createExec.result);
    if (createFailure) {
      const mapped = mapFailureOutcomeToStatus(createFailure);
      return buildImmediateRejectResponse(
        question,
        mapped.status === 'sql_error'
          ? 'sql_error'
          : mapped.status === 'timeout'
            ? 'timeout'
            : mapped.status === 'policy_rejected'
              ? 'policy_rejected'
              : 'resource_limit',
        mapped.message,
      );
    }

    const meta = await sandboxRegistry.inspectGradingMetadata(
      stuSbx.sandboxId,
      stuSbx.sandboxToken,
    );
    const matchingTriggers = meta.triggers.filter(
      (t) =>
        t.tableName.toUpperCase() === spec.tableName.toUpperCase() &&
        (!spec.expectedEvent || t.event.toUpperCase() === spec.expectedEvent),
    );
    if (matchingTriggers.length === 0) {
      return buildIncorrectBehaviorResponse(
        question,
        'tc-trg-exists',
        `Kiểm tra Trigger trên bảng ${spec.tableName}`,
        `Chưa thấy Trigger nào trên bảng ${spec.tableName}${spec.expectedEvent ? ` cho sự kiện ${spec.expectedEvent}` : ''}.`,
      );
    }

    const testCaseResults: GradeTestCaseResult[] = [];
    for (let i = 0; i < spec.probes.length; i += 1) {
      const probe = spec.probes[i];
      const probeExec = await sandboxRegistry.executeSql(
        stuSbx.sandboxId,
        stuSbx.sandboxToken,
        probe.sql,
        'single',
      );
      const durationMs = createDuration + extractDurationMs(probeExec.result);
      const failure = findScriptFailureOutcome(probeExec.result);

      if (probe.expectSuccess) {
        if (failure) {
          const mapped = mapFailureOutcomeToStatus(failure);
          testCaseResults.push({
            testCaseId: `tc-trg-${i + 1}`,
            label: probe.label,
            required: true,
            passed: false,
            status: 'wrong_result',
            durationMs,
            message: `${probe.label}: lẽ ra hợp lệ nhưng bị chặn (${mapped.message}).`,
          });
          continue;
        }
        if (probe.verifyDataSql && probe.expectedDataSql) {
          const stuData = await sandboxRegistry.executeSql(
            stuSbx.sandboxId,
            stuSbx.sandboxToken,
            probe.verifyDataSql,
            'single',
          );
          const refData = await sandboxRegistry.executeSql(
            refSbx.sandboxId,
            refSbx.sandboxToken,
            probe.expectedDataSql,
            'single',
          );
          if (stuData.result.kind !== 'result_set' || refData.result.kind !== 'result_set') {
            testCaseResults.push({
              testCaseId: `tc-trg-${i + 1}`,
              label: probe.label,
              required: true,
              passed: false,
              status: 'grader_error',
              durationMs,
              message: 'Không kiểm tra được dữ liệu sau khi trigger chạy.',
            });
            continue;
          }
          const cmp = compareResultSets(refData.result, stuData.result, {
            columnNamePolicy: 'ignore',
            rowOrderPolicy: 'ordered',
            numericTolerance: null,
          });
          testCaseResults.push({
            testCaseId: `tc-trg-${i + 1}`,
            label: probe.label,
            required: true,
            passed: cmp.match,
            status: cmp.match ? 'passed' : 'wrong_result',
            durationMs,
            message: cmp.match
              ? `${probe.label}: thực thi thành công và dữ liệu cập nhật đúng.`
              : `${probe.label}: dữ liệu sau thực thi chưa đúng (${cmp.message}).`,
          });
        } else {
          testCaseResults.push({
            testCaseId: `tc-trg-${i + 1}`,
            label: probe.label,
            required: true,
            passed: true,
            status: 'passed',
            durationMs,
            message: `${probe.label}: thực thi thành công.`,
          });
        }
      } else {
        if (!failure) {
          testCaseResults.push({
            testCaseId: `tc-trg-${i + 1}`,
            label: probe.label,
            required: true,
            passed: false,
            status: 'wrong_result',
            durationMs,
            message: `${probe.label}: vẫn cho phép thực hiện thay vì bị trigger từ chối.`,
          });
          continue;
        }
        const errnoOk =
          !probe.expectedErrnos ||
          (failure.kind === 'execution_error' &&
            probe.expectedErrnos.includes(failure.errno ?? -1));
        const stateOk =
          !probe.expectedSqlStates ||
          (failure.kind === 'execution_error' &&
            probe.expectedSqlStates.includes(failure.sqlState ?? ''));
        if (failure.kind === 'execution_error' && errnoOk && stateOk) {
          testCaseResults.push({
            testCaseId: `tc-trg-${i + 1}`,
            label: probe.label,
            required: true,
            passed: true,
            status: 'passed',
            durationMs,
            message: `${probe.label}: bị trigger từ chối đúng nguyên nhân (SQLSTATE ${failure.sqlState ?? '45000'}).`,
          });
        } else {
          const mapped = mapFailureOutcomeToStatus(failure);
          testCaseResults.push({
            testCaseId: `tc-trg-${i + 1}`,
            label: probe.label,
            required: true,
            passed: false,
            status: 'wrong_result',
            durationMs,
            message: `${probe.label}: bị lỗi khác (${mapped.message}), không phải do trigger SIGNAL SQLSTATE '45000'.`,
          });
        }
      }
    }

    const summary = summarizeGradingStatus(question, testCaseResults, {
      correctMessage: `Chính xác! Trigger trên ${spec.tableName} đạt ${testCaseResults.length}/${testCaseResults.length} kiểm thử.`,
      incorrectMessage: `Trigger trên ${spec.tableName} chưa xử lý đúng tất cả tình huống kiểm thử.`,
    });

    return {
      questionId: question.id,
      gradingMode: 'behavior',
      status: summary.status,
      passed: summary.passed,
      earnedPoints: summary.earnedPoints,
      maxPoints: question.points,
      passedTestCases: testCaseResults.filter((r) => r.passed).length,
      totalTestCases: testCaseResults.length,
      testCaseResults,
      summaryMessage: summary.summaryMessage,
      gradedAt: new Date().toISOString(),
    };
  } catch (err) {
    if (err instanceof RegistryError && err.statusCode === 503) throw err;
    return buildImmediateRejectResponse(
      question,
      'grader_error',
      err instanceof Error ? `Lỗi hạ tầng chấm bài: ${err.message}` : 'Lỗi hạ tầng chấm bài.',
    );
  } finally {
    await deleteSandboxQuietly(sandboxRegistry, stuSbx);
    await deleteSandboxQuietly(sandboxRegistry, refSbx);
  }
}
