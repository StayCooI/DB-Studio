import type { GradingSandboxRegistry } from './gradeSql.ts';
import type { GradeSqlResponse, GradeTestCaseResult } from '../../../shared/sqlLabContract.ts';
import type { ServerConfig } from '../config.ts';
import { ALL_GRADING_DATASETS_BY_ID as GRADING_DATASETS_BY_ID } from '../datasets/allGradingDatasets.ts';
import { RegistryError } from '../sandbox/sandboxRegistry.ts';
import { preValidateSqlExecution } from '../sql/sqlExecutor.ts';
import type { GradableResultSetQuestion, StateDmlSpec, StateInsertSpec } from './gradingQuestionBank.ts';
import { compareResultSets } from './resultSetComparator.ts';
import { validateQuanLyDiemColumns } from './schemaGrader.ts';
import {
  buildImmediateRejectResponse,
  deleteSandboxQuietly,
  extractDurationMs,
  findScriptFailureOutcome,
  mapFailureOutcomeToStatus,
  summarizeGradingStatus,
} from './gradingUtils.ts';

const REQUIRED_TABLES = ['HOCPHAN', 'SINHVIEN', 'DIEMHP', 'DIEMRL'] as const;

const EXPECTED_PKS: Record<string, string[]> = {
  HOCPHAN: ['MAHP'],
  SINHVIEN: ['MASV'],
  DIEMHP: ['MASV', 'MAHP', 'LANHOC'],
  DIEMRL: ['MASV', 'HOCKY', 'NAMHOC'],
};

const EXPECTED_FKS: { table: string; column: string; refTable: string; refColumn: string }[] = [
  { table: 'DIEMHP', column: 'MASV', refTable: 'SINHVIEN', refColumn: 'MASV' },
  { table: 'DIEMHP', column: 'MAHP', refTable: 'HOCPHAN', refColumn: 'MAHP' },
  { table: 'DIEMRL', column: 'MASV', refTable: 'SINHVIEN', refColumn: 'MASV' },
];

export async function gradeStateSubmission(input: {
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

  if (question.stateSpec?.mode === 'min_rows') {
    return await gradeGenericMinRowsState(question, question.stateSpec, sql, sandboxRegistry);
  }
  if (question.stateSpec?.mode === 'dml_snapshot') {
    return await gradeDmlSnapshotState(question, question.stateSpec, sql, sandboxRegistry);
  }

  const dataset = GRADING_DATASETS_BY_ID[question.datasetId];
  if (!dataset) {
    return buildImmediateRejectResponse(
      question,
      'grader_error',
      `Lỗi hệ thống chấm: thiếu dataset "${question.datasetId}".`,
    );
  }

  let sbx: { sandboxId: string; sandboxToken: string } | null = null;
  try {
    sbx = await sandboxRegistry.createSandbox(dataset.id, dataset);
    const exec = await sandboxRegistry.executeSql(sbx.sandboxId, sbx.sandboxToken, sql, 'script');
    const durationMs = extractDurationMs(exec.result);
    const failedOutcome = findScriptFailureOutcome(exec.result);

    if (failedOutcome) {
      const mapped = mapFailureOutcomeToStatus(failedOutcome);
      const results: GradeTestCaseResult[] = question.testCases.map((tc) => ({
        testCaseId: tc.id,
        label: tc.label,
        required: tc.required,
        passed: false,
        status: mapped.status,
        durationMs,
        message: mapped.message,
      }));
      const summary = summarizeGradingStatus(question, results);
      return {
        questionId: question.id,
        gradingMode: 'state',
        status: summary.status,
        passed: false,
        earnedPoints: 0,
        maxPoints: question.points,
        passedTestCases: 0,
        totalTestCases: results.length,
        testCaseResults: results,
        summaryMessage: summary.summaryMessage,
        gradedAt: new Date().toISOString(),
      };
    }

    const meta = await sandboxRegistry.inspectGradingMetadata(sbx.sandboxId, sbx.sandboxToken, {
      countTables: [...REQUIRED_TABLES],
    });

    const baseTables = new Set(
      meta.tables.filter((t) => t.tableType === 'BASE TABLE').map((t) => t.name.toUpperCase()),
    );
    const integrityIssues: string[] = [...validateQuanLyDiemColumns(meta)];

    for (const tbl of REQUIRED_TABLES) {
      if (!baseTables.has(tbl)) {
        continue;
      }
      const actPk = new Set(
        meta.primaryKeys
          .filter((pk) => pk.tableName.toUpperCase() === tbl)
          .map((pk) => pk.columnName.toUpperCase()),
      );
      const expPk = EXPECTED_PKS[tbl];
      if (actPk.size !== expPk.length || !expPk.every((c) => actPk.has(c))) {
        integrityIssues.push(`Khóa chính của ${tbl} bị thay đổi`);
      }
    }

    const fkSet = new Set(
      meta.foreignKeys.map(
        (fk) =>
          `${fk.tableName.toUpperCase()}.${fk.columnName.toUpperCase()}->${fk.referencedTableName.toUpperCase()}.${fk.referencedColumnName.toUpperCase()}`,
      ),
    );
    for (const fk of EXPECTED_FKS) {
      if (!fkSet.has(`${fk.table}.${fk.column}->${fk.refTable}.${fk.refColumn}`)) {
        integrityIssues.push(`Khóa ngoại ${fk.table}.${fk.column} -> ${fk.refTable} bị xóa/thay đổi`);
      }
    }

    const tcIntegrity: GradeTestCaseResult = {
      testCaseId: 'tc-a2-integrity',
      label: 'Thực thi hợp lệ và giữ nguyên cấu trúc/ràng buộc',
      required: true,
      passed: integrityIssues.length === 0,
      status: integrityIssues.length === 0 ? 'passed' : 'wrong_result',
      durationMs,
      message:
        integrityIssues.length === 0
          ? 'Thực thi INSERT thành công; cấu trúc 4 bảng và khóa chính/khóa ngoại được giữ nguyên.'
          : integrityIssues.join('; ') + '.',
    };

    const missingTables: string[] = [];
    const countSummary: string[] = [];
    for (const tbl of REQUIRED_TABLES) {
      const cnt = meta.tableRowCounts[tbl] ?? 0;
      countSummary.push(`${tbl}: ${cnt}`);
      if (cnt < 1) {
        missingTables.push(tbl);
      }
    }

    const tcMinRows: GradeTestCaseResult = {
      testCaseId: 'tc-a2-min-rows',
      label: 'Mỗi bảng có ít nhất 1 bản ghi hợp lệ',
      required: true,
      passed: missingTables.length === 0,
      status: missingTables.length === 0 ? 'passed' : 'wrong_result',
      durationMs: 0,
      message:
        missingTables.length === 0
          ? `Tất cả 4 bảng đều có ít nhất 1 bản ghi (${countSummary.join(', ')}).`
          : `Còn thiếu dữ liệu ở bảng: ${missingTables.join(', ')} (${countSummary.join(', ')}).`,
    };

    const results = [tcIntegrity, tcMinRows];
    const summary = summarizeGradingStatus(question, results, {
      correctMessage: `Chính xác! Cả 4 bảng đều đã có dữ liệu hợp lệ (${countSummary.join(', ')}).`,
      incorrectMessage:
        missingTables.length > 0
          ? `Chưa đạt: thiếu dữ liệu ở bảng ${missingTables.join(', ')}. Mỗi bảng cần ít nhất 1 bản ghi.`
          : 'Chưa đạt: cấu trúc bảng hoặc ràng buộc đã bị thay đổi.',
    });

    return {
      questionId: question.id,
      gradingMode: 'state',
      status: summary.status,
      passed: summary.passed,
      earnedPoints: summary.earnedPoints,
      maxPoints: question.points,
      passedTestCases: results.filter((r) => r.passed).length,
      totalTestCases: results.length,
      testCaseResults: results,
      summaryMessage: summary.summaryMessage,
      gradedAt: new Date().toISOString(),
    };
  } catch (err) {
    if (err instanceof RegistryError && err.statusCode === 503) {
      throw err;
    }
    return buildImmediateRejectResponse(
      question,
      'grader_error',
      err instanceof Error ? `Lỗi hạ tầng chấm bài: ${err.message}` : 'Lỗi hạ tầng chấm bài.',
    );
  } finally {
    await deleteSandboxQuietly(sandboxRegistry, sbx);
  }
}

async function gradeGenericMinRowsState(
  question: GradableResultSetQuestion,
  spec: StateInsertSpec,
  sql: string,
  sandboxRegistry: GradingSandboxRegistry,
): Promise<GradeSqlResponse> {
  const dataset = GRADING_DATASETS_BY_ID[question.datasetId];
  if (!dataset) {
    return buildImmediateRejectResponse(
      question,
      'grader_error',
      `Lỗi hệ thống chấm: thiếu dataset "${question.datasetId}".`,
    );
  }

  let sbx: { sandboxId: string; sandboxToken: string } | null = null;
  try {
    sbx = await sandboxRegistry.createSandbox(dataset.id, dataset);
    const exec = await sandboxRegistry.executeSql(sbx.sandboxId, sbx.sandboxToken, sql, 'script');
    const durationMs = extractDurationMs(exec.result);
    const failedOutcome = findScriptFailureOutcome(exec.result);

    if (failedOutcome) {
      const mapped = mapFailureOutcomeToStatus(failedOutcome);
      const results: GradeTestCaseResult[] = [
        {
          testCaseId: 'tc-state-exec',
          label: 'Thực thi lệnh INSERT hợp lệ',
          required: true,
          passed: false,
          status: mapped.status,
          durationMs,
          message: mapped.message,
        },
      ];
      const summary = summarizeGradingStatus(question, results);
      return {
        questionId: question.id,
        gradingMode: 'state',
        status: summary.status,
        passed: false,
        earnedPoints: 0,
        maxPoints: question.points,
        passedTestCases: 0,
        totalTestCases: results.length,
        testCaseResults: results,
        summaryMessage: summary.summaryMessage,
        gradedAt: new Date().toISOString(),
      };
    }

    const meta = await sandboxRegistry.inspectGradingMetadata(sbx.sandboxId, sbx.sandboxToken, {
      countTables: spec.tables.map((t) => t.name),
    });
    const baseTables = new Set(
      meta.tables.filter((t) => t.tableType === 'BASE TABLE').map((t) => t.name.toUpperCase()),
    );
    const integrityIssues: string[] = [];

    for (const tbl of spec.tables) {
      const tblUpper = tbl.name.toUpperCase();
      if (!baseTables.has(tblUpper)) {
        integrityIssues.push(`Bảng ${tbl.name} bị xóa/đổi tên`);
        continue;
      }
      const actPk = new Set(
        meta.primaryKeys
          .filter((pk) => pk.tableName.toUpperCase() === tblUpper)
          .map((pk) => pk.columnName.toUpperCase()),
      );
      const expPk = tbl.pk.map((c) => c.toUpperCase());
      if (actPk.size !== expPk.length || !expPk.every((c) => actPk.has(c))) {
        integrityIssues.push(`Khóa chính của ${tbl.name} bị thay đổi`);
      }
      for (const fkSpec of tbl.fks ?? []) {
        const hasFk = meta.foreignKeys.some(
          (fk) =>
            fk.tableName.toUpperCase() === tblUpper &&
            fk.columnName.toUpperCase() === fkSpec.column.toUpperCase() &&
            fk.referencedTableName.toUpperCase() === fkSpec.refTable.toUpperCase() &&
            fk.referencedColumnName.toUpperCase() === fkSpec.refColumn.toUpperCase(),
        );
        if (!hasFk) {
          integrityIssues.push(`Khóa ngoại ${tbl.name}.${fkSpec.column} -> ${fkSpec.refTable} bị thay đổi`);
        }
      }
    }

    const insufficientTables: string[] = [];
    const countSummary: string[] = [];
    for (const tbl of spec.tables) {
      const cnt =
        meta.tableRowCounts[tbl.name] ??
        meta.tableRowCounts[tbl.name.toUpperCase()] ??
        0;
      countSummary.push(`${tbl.name}: ${cnt}`);
      if (cnt < spec.minRowsPerTable) {
        insufficientTables.push(tbl.name);
      }
    }

    const results: GradeTestCaseResult[] = [
      {
        testCaseId: 'tc-state-integrity',
        label: 'Thực thi hợp lệ và giữ nguyên cấu trúc PK/FK',
        required: true,
        passed: integrityIssues.length === 0,
        status: integrityIssues.length === 0 ? 'passed' : 'wrong_result',
        durationMs,
        message:
          integrityIssues.length === 0
            ? `Thực thi INSERT thành công; giữ nguyên cấu trúc ${spec.tables.length} bảng.`
            : integrityIssues.join('; ') + '.',
      },
      {
        testCaseId: 'tc-state-min-rows',
        label: `Mỗi bảng có ít nhất ${spec.minRowsPerTable} bản ghi hợp lệ`,
        required: true,
        passed: insufficientTables.length === 0,
        status: insufficientTables.length === 0 ? 'passed' : 'wrong_result',
        durationMs: 0,
        message:
          insufficientTables.length === 0
            ? `Đủ dữ liệu ở tất cả ${spec.tables.length} bảng (${countSummary.join(', ')}).`
            : `Chưa đủ ${spec.minRowsPerTable} bản ghi ở: ${insufficientTables.join(', ')} (${countSummary.join(', ')}).`,
      },
    ];

    const summary = summarizeGradingStatus(question, results, {
      correctMessage: `Chính xác! Cả ${spec.tables.length} bảng đều có ít nhất ${spec.minRowsPerTable} bản ghi hợp lệ (${countSummary.join(', ')}).`,
      incorrectMessage:
        insufficientTables.length > 0
          ? `Chưa đạt: thiếu dữ liệu ở bảng ${insufficientTables.join(', ')} (cần ít nhất ${spec.minRowsPerTable} bản ghi/bảng).`
          : 'Chưa đạt: cấu trúc bảng hoặc ràng buộc đã bị thay đổi.',
    });

    return {
      questionId: question.id,
      gradingMode: 'state',
      status: summary.status,
      passed: summary.passed,
      earnedPoints: summary.earnedPoints,
      maxPoints: question.points,
      passedTestCases: results.filter((r) => r.passed).length,
      totalTestCases: results.length,
      testCaseResults: results,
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
    await deleteSandboxQuietly(sandboxRegistry, sbx);
  }
}

async function gradeDmlSnapshotState(
  question: GradableResultSetQuestion,
  spec: StateDmlSpec,
  sql: string,
  sandboxRegistry: GradingSandboxRegistry,
): Promise<GradeSqlResponse> {
  if (question.testCases.length === 0) {
    return buildImmediateRejectResponse(
      question,
      'grader_error',
      'Câu hỏi state DML chưa được cấu hình bộ kiểm thử.',
    );
  }

  const results: GradeTestCaseResult[] = [];
  for (const tc of question.testCases) {
    const dataset = GRADING_DATASETS_BY_ID[tc.datasetId];
    if (!dataset) {
      results.push({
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

      const refExec = await sandboxRegistry.executeSql(
        refSbx.sandboxId,
        refSbx.sandboxToken,
        question.referenceSolution,
        'script',
      );
      const refFail = findScriptFailureOutcome(refExec.result);
      if (refFail) {
        results.push({
          testCaseId: tc.id,
          label: tc.label,
          required: tc.required,
          passed: false,
          status: 'grader_error',
          durationMs: 0,
          message: 'Lỗi hệ thống chấm: lời giải tham chiếu không thực thi được.',
        });
        continue;
      }

      const stuExec = await sandboxRegistry.executeSql(
        stuSbx.sandboxId,
        stuSbx.sandboxToken,
        sql,
        'script',
      );
      const durationMs = extractDurationMs(stuExec.result);
      const stuFail = findScriptFailureOutcome(stuExec.result);
      if (stuFail) {
        const mapped = mapFailureOutcomeToStatus(stuFail);
        results.push({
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

      let tcPassed = true;
      let tcTruncated = false;
      const issues: string[] = [];

      if (spec.requiredTables && spec.requiredTables.length > 0) {
        const meta = await sandboxRegistry.inspectGradingMetadata(stuSbx.sandboxId, stuSbx.sandboxToken);
        const existing = new Set(
          meta.tables.filter((t) => t.tableType === 'BASE TABLE').map((t) => t.name.toUpperCase()),
        );
        const missing = spec.requiredTables.filter((t) => !existing.has(t.toUpperCase()));
        if (missing.length > 0) {
          tcPassed = false;
          issues.push(`Thiếu bảng sau DML: ${missing.join(', ')}.`);
        }
      }

      for (const vq of spec.verifyQueries) {
        const refSnap = await sandboxRegistry.executeSql(
          refSbx.sandboxId,
          refSbx.sandboxToken,
          vq.sql,
          'single',
        );
        const stuSnap = await sandboxRegistry.executeSql(
          stuSbx.sandboxId,
          stuSbx.sandboxToken,
          vq.sql,
          'single',
        );

        if (refSnap.result.kind !== 'result_set' || stuSnap.result.kind !== 'result_set') {
          tcPassed = false;
          issues.push(`${vq.label}: không đọc được dữ liệu kiểm tra.`);
          break;
        }
        if (refSnap.result.truncated || stuSnap.result.truncated) {
          tcPassed = false;
          tcTruncated = true;
          issues.push(`${vq.label}: kết quả kiểm tra bị cắt bớt do vượt giới hạn.`);
          break;
        }

        const cmp = compareResultSets(refSnap.result, stuSnap.result, {
          columnNamePolicy: 'exact',
          rowOrderPolicy: 'ordered',
          numericTolerance: question.numericTolerance,
        });
        if (!cmp.match) {
          tcPassed = false;
          issues.push(`${vq.label}: ${cmp.message}`);
        }
      }

      results.push({
        testCaseId: tc.id,
        label: tc.label,
        required: tc.required,
        passed: tcPassed,
        status: tcPassed ? 'passed' : tcTruncated ? 'truncated' : 'wrong_result',
        durationMs,
        message: tcPassed
          ? 'Trạng thái dữ liệu sau DML khớp hoàn toàn và bảo toàn các bản ghi không liên quan.'
          : issues.join(' '),
      });
    } catch (err) {
      if (err instanceof RegistryError && err.statusCode === 503) throw err;
      results.push({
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

  const summary = summarizeGradingStatus(question, results, {
    correctMessage: `Chính xác! Đạt ${results.length}/${results.length} bộ kiểm thử trạng thái dữ liệu sau UPDATE/DELETE.`,
    incorrectMessage: 'Chưa đạt: trạng thái dữ liệu sau thực thi chưa đúng hoặc làm thay đổi bản ghi không liên quan.',
  });

  return {
    questionId: question.id,
    gradingMode: 'state',
    status: summary.status,
    passed: summary.passed,
    earnedPoints: summary.earnedPoints,
    maxPoints: question.points,
    passedTestCases: results.filter((r) => r.passed).length,
    totalTestCases: results.length,
    testCaseResults: results,
    summaryMessage: summary.summaryMessage,
    gradedAt: new Date().toISOString(),
  };
}
