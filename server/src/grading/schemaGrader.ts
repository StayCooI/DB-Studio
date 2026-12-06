import type { GradingSandboxRegistry } from './gradeSql.ts';
import type { DerivedSchemaSummary, GradeSqlResponse, GradeTestCaseResult } from '../../../shared/sqlLabContract.ts';
import type { ServerConfig } from '../config.ts';
import { ALL_GRADING_DATASETS_BY_ID as GRADING_DATASETS_BY_ID } from '../datasets/allGradingDatasets.ts';
import {
  RegistryError,
  type GradingMetadataSnapshot,
} from '../sandbox/sandboxRegistry.ts';
import { preValidateSqlExecution } from '../sql/sqlExecutor.ts';
import type { GradableResultSetQuestion } from './gradingQuestionBank.ts';
import { compareResultSets } from './resultSetComparator.ts';
import {
  buildImmediateRejectResponse,
  deleteSandboxQuietly,
  extractDurationMs,
  findScriptFailureOutcome,
  mapFailureOutcomeToStatus,
  summarizeGradingStatus,
} from './gradingUtils.ts';

type TypeCategory = 'string' | 'int' | 'fractional_or_decimal' | 'numeric_any' | 'date';

const STRING_TYPES = new Set(['varchar', 'char', 'text', 'tinytext', 'mediumtext', 'longtext']);
const INT_TYPES = new Set(['int', 'integer', 'smallint', 'tinyint', 'mediumint', 'bigint']);
const FRACTIONAL_TYPES = new Set(['decimal', 'numeric', 'float', 'double']);
const DATE_TYPES = new Set(['date', 'datetime', 'timestamp']);

function isCompatibleDataType(dataType: string, expected: TypeCategory): boolean {
  const dt = dataType.toLowerCase();
  if (expected === 'string') return STRING_TYPES.has(dt);
  if (expected === 'int') return INT_TYPES.has(dt);
  if (expected === 'fractional_or_decimal') return FRACTIONAL_TYPES.has(dt);
  if (expected === 'numeric_any') return INT_TYPES.has(dt) || FRACTIONAL_TYPES.has(dt);
  if (expected === 'date') return DATE_TYPES.has(dt);
  return false;
}

function describeExpectedType(expected: TypeCategory): string {
  switch (expected) {
    case 'string':
      return 'VARCHAR/CHAR';
    case 'int':
      return 'INT/SMALLINT';
    case 'fractional_or_decimal':
      return 'DECIMAL/FLOAT/DOUBLE';
    case 'numeric_any':
      return 'INT/DECIMAL';
    case 'date':
      return 'DATE/DATETIME';
  }
}

const A1_EXPECTED_COLUMNS: Record<string, { name: string; type: TypeCategory }[]> = {
  HOCPHAN: [
    { name: 'MAHP', type: 'string' },
    { name: 'TENHP', type: 'string' },
    { name: 'SOTINCHI', type: 'int' },
  ],
  SINHVIEN: [
    { name: 'MASV', type: 'string' },
    { name: 'TENSV', type: 'string' },
    { name: 'KHOA', type: 'string' },
    { name: 'EMAIL', type: 'string' },
    { name: 'NGAYSINH', type: 'date' },
  ],
  DIEMHP: [
    { name: 'MASV', type: 'string' },
    { name: 'MAHP', type: 'string' },
    { name: 'LANHOC', type: 'int' },
    { name: 'DIEM', type: 'fractional_or_decimal' },
    { name: 'HOCKY', type: 'int' },
    { name: 'NAMHOC', type: 'string' },
  ],
  DIEMRL: [
    { name: 'MASV', type: 'string' },
    { name: 'HOCKY', type: 'int' },
    { name: 'NAMHOC', type: 'string' },
    { name: 'DIEM', type: 'numeric_any' },
  ],
};

const A1_EXPECTED_PKS: Record<string, string[]> = {
  HOCPHAN: ['MAHP'],
  SINHVIEN: ['MASV'],
  DIEMHP: ['MASV', 'MAHP', 'LANHOC'],
  DIEMRL: ['MASV', 'HOCKY', 'NAMHOC'],
};

const A1_EXPECTED_FKS: {
  table: string;
  column: string;
  refTable: string;
  refColumn: string;
}[] = [
  { table: 'DIEMHP', column: 'MASV', refTable: 'SINHVIEN', refColumn: 'MASV' },
  { table: 'DIEMHP', column: 'MAHP', refTable: 'HOCPHAN', refColumn: 'MAHP' },
  { table: 'DIEMRL', column: 'MASV', refTable: 'SINHVIEN', refColumn: 'MASV' },
];

export function validateQuanLyDiemColumns(meta: GradingMetadataSnapshot): string[] {
  const baseTables = new Set(
    meta.tables.filter((t) => t.tableType === 'BASE TABLE').map((t) => t.name.toUpperCase()),
  );

  const tableIssues: string[] = [];
  for (const [tableName, expectedCols] of Object.entries(A1_EXPECTED_COLUMNS)) {
    if (!baseTables.has(tableName)) {
      tableIssues.push(`Thiếu bảng ${tableName}`);
      continue;
    }
    const actualCols = new Map(
      meta.columns
        .filter((c) => c.tableName.toUpperCase() === tableName)
        .map((c) => [c.columnName.toUpperCase(), c]),
    );
    const missingCols: string[] = [];
    const badTypeCols: string[] = [];
    for (const expCol of expectedCols) {
      const act = actualCols.get(expCol.name);
      if (!act) {
        missingCols.push(expCol.name);
      } else if (!isCompatibleDataType(act.dataType, expCol.type)) {
        badTypeCols.push(
          `${expCol.name} (đang dùng ${act.columnType}, cần ${describeExpectedType(expCol.type)})`,
        );
      }
    }
    if (missingCols.length > 0) {
      tableIssues.push(`${tableName} thiếu cột: ${missingCols.join(', ')}`);
    }
    if (badTypeCols.length > 0) {
      tableIssues.push(`${tableName} sai kiểu dữ liệu: ${badTypeCols.join(', ')}`);
    }
  }
  return tableIssues;
}

function buildDerivedSchemaSummary(meta: GradingMetadataSnapshot): DerivedSchemaSummary {
  const baseTables = meta.tables
    .filter((t) => t.tableType === 'BASE TABLE')
    .map((t) => t.name);

  const tables = baseTables.map((tableName) => {
    const upper = tableName.toUpperCase();
    const columns = meta.columns
      .filter((c) => c.tableName.toUpperCase() === upper)
      .map((c) => `${c.columnName} ${c.columnType.toUpperCase()}`);
    const primaryKey = meta.primaryKeys
      .filter((pk) => pk.tableName.toUpperCase() === upper)
      .map((pk) => pk.columnName);
    return { name: tableName, columns, primaryKey };
  });

  const relationships = meta.foreignKeys.map((fk) => ({
    fromTable: fk.tableName,
    fromColumn: fk.columnName,
    toTable: fk.referencedTableName,
    toColumn: fk.referencedColumnName,
  }));

  return { tables, relationships };
}

function evaluateA1Metadata(
  meta: GradingMetadataSnapshot,
  durationMs: number,
): GradeTestCaseResult[] {
  const baseTables = new Set(
    meta.tables.filter((t) => t.tableType === 'BASE TABLE').map((t) => t.name.toUpperCase()),
  );

  // 1. Tables + Columns + Data types
  const tableIssues = validateQuanLyDiemColumns(meta);

  const tcTables: GradeTestCaseResult = {
    testCaseId: 'tc-a1-tables-columns',
    label: 'Đủ 4 bảng, cột và kiểu dữ liệu phù hợp',
    required: true,
    passed: tableIssues.length === 0,
    status: tableIssues.length === 0 ? 'passed' : 'wrong_result',
    durationMs,
    message:
      tableIssues.length === 0
        ? 'Đủ 4 bảng HOCPHAN, SINHVIEN, DIEMHP, DIEMRL với đầy đủ cột và kiểu dữ liệu phù hợp.'
        : tableIssues.join('; ') + '.',
  };

  // 2. Primary keys
  const pkIssues: string[] = [];
  for (const [tableName, expPkCols] of Object.entries(A1_EXPECTED_PKS)) {
    if (!baseTables.has(tableName)) {
      pkIssues.push(`${tableName}: chưa tồn tại bảng`);
      continue;
    }
    const actPkSet = new Set(
      meta.primaryKeys
        .filter((pk) => pk.tableName.toUpperCase() === tableName)
        .map((pk) => pk.columnName.toUpperCase()),
    );
    const expSet = new Set(expPkCols);
    const matches =
      actPkSet.size === expSet.size && [...expSet].every((col) => actPkSet.has(col));
    if (!matches) {
      const actualDesc = actPkSet.size > 0 ? [...actPkSet].join(', ') : 'chưa khai báo';
      pkIssues.push(`${tableName}: cần PK (${expPkCols.join(', ')}), hiện có (${actualDesc})`);
    }
  }

  const tcPks: GradeTestCaseResult = {
    testCaseId: 'tc-a1-primary-keys',
    label: 'Khóa chính đơn và khóa chính kép',
    required: true,
    passed: pkIssues.length === 0,
    status: pkIssues.length === 0 ? 'passed' : 'wrong_result',
    durationMs: 0,
    message:
      pkIssues.length === 0
        ? 'Khóa chính đơn (HOCPHAN, SINHVIEN) và khóa chính kép (DIEMHP, DIEMRL) chính xác.'
        : pkIssues.join('; ') + '.',
  };

  // 3. Foreign keys
  const actualFkSet = new Set(
    meta.foreignKeys.map(
      (fk) =>
        `${fk.tableName.toUpperCase()}.${fk.columnName.toUpperCase()}->${fk.referencedTableName.toUpperCase()}.${fk.referencedColumnName.toUpperCase()}`,
    ),
  );
  const fkMissing: string[] = [];
  for (const exp of A1_EXPECTED_FKS) {
    const key = `${exp.table}.${exp.column}->${exp.refTable}.${exp.refColumn}`;
    if (!actualFkSet.has(key)) {
      fkMissing.push(`${exp.table}.${exp.column} -> ${exp.refTable}(${exp.refColumn})`);
    }
  }

  const tcFks: GradeTestCaseResult = {
    testCaseId: 'tc-a1-foreign-keys',
    label: 'Khóa ngoại đúng bảng và cột tham chiếu',
    required: true,
    passed: fkMissing.length === 0,
    status: fkMissing.length === 0 ? 'passed' : 'wrong_result',
    durationMs: 0,
    message:
      fkMissing.length === 0
        ? 'Đủ 3 khóa ngoại giữa DIEMHP/DIEMRL và SINHVIEN/HOCPHAN.'
        : `Thiếu hoặc sai khóa ngoại: ${fkMissing.join(', ')}. (Lưu ý: MySQL InnoDB bỏ qua inline REFERENCES, cần viết FOREIGN KEY (...) REFERENCES ...).`,
  };

  return [tcTables, tcPks, tcFks];
}

async function gradeA1Schema(
  question: GradableResultSetQuestion,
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
        gradingMode: 'schema',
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

    const meta = await sandboxRegistry.inspectGradingMetadata(sbx.sandboxId, sbx.sandboxToken);
    const results = evaluateA1Metadata(meta, durationMs);
    const summary = summarizeGradingStatus(question, results, {
      correctMessage:
        'Chính xác! Đạt 3/3 tiêu chí cấu trúc (4 bảng, cột/kiểu dữ liệu, khóa chính, khóa ngoại). Lưu ý: phần sơ đồ quan hệ (ER Diagram) chưa được chấm tự động — vui lòng tự kiểm tra ở tab Tự kiểm tra & Mẫu.',
      incorrectMessage:
        'Chưa đạt cấu trúc 4 bảng QuanLyDiem. Xem chi tiết bảng, cột hoặc khóa còn thiếu bên dưới. (Phần sơ đồ quan hệ ER Diagram cần tự kiểm tra ở tab Tự kiểm tra & Mẫu).',
    });

    return {
      questionId: question.id,
      gradingMode: 'schema',
      status: summary.status,
      passed: summary.passed,
      earnedPoints: summary.earnedPoints,
      maxPoints: question.points,
      passedTestCases: results.filter((r) => r.passed).length,
      totalTestCases: results.length,
      testCaseResults: results,
      summaryMessage: summary.summaryMessage,
      gradedAt: new Date().toISOString(),
      derivedSchemaSummary: buildDerivedSchemaSummary(meta),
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

async function gradeB1CheckConstraint(
  question: GradableResultSetQuestion,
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
  let refSbx: { sandboxId: string; sandboxToken: string } | null = null;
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
        gradingMode: 'schema',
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
      countTables: ['HOCPHAN', 'SINHVIEN', 'DIEMHP', 'DIEMRL'],
    });

    const baseTables = new Set(
      meta.tables.filter((t) => t.tableType === 'BASE TABLE').map((t) => t.name.toUpperCase()),
    );
    const hasDiemrl = baseTables.has('DIEMRL');
    const diemrlPk = new Set(
      meta.primaryKeys
        .filter((pk) => pk.tableName.toUpperCase() === 'DIEMRL')
        .map((pk) => pk.columnName.toUpperCase()),
    );
    const pkIntact =
      diemrlPk.size === 3 &&
      diemrlPk.has('MASV') &&
      diemrlPk.has('HOCKY') &&
      diemrlPk.has('NAMHOC');
    const fkIntact = meta.foreignKeys.some(
      (fk) =>
        fk.tableName.toUpperCase() === 'DIEMRL' &&
        fk.columnName.toUpperCase() === 'MASV' &&
        fk.referencedTableName.toUpperCase() === 'SINHVIEN' &&
        fk.referencedColumnName.toUpperCase() === 'MASV',
    );
    const colIssues = validateQuanLyDiemColumns(meta);
    const countsIntact =
      (meta.tableRowCounts['HOCPHAN'] ?? 0) === 8 &&
      (meta.tableRowCounts['SINHVIEN'] ?? 0) === 9 &&
      (meta.tableRowCounts['DIEMHP'] ?? 0) === 6 &&
      (meta.tableRowCounts['DIEMRL'] ?? 0) === 6;
    const diemrlChecks = meta.checkConstraints.filter(
      (cc) => cc.tableName.toUpperCase() === 'DIEMRL',
    );

    let dataContentIntact = hasDiemrl && pkIntact && fkIntact && countsIntact && colIssues.length === 0;
    const contentIssues: string[] = [];
    if (dataContentIntact) {
      refSbx = await sandboxRegistry.createSandbox(dataset.id, dataset);
      for (const tbl of ['HOCPHAN', 'SINHVIEN', 'DIEMHP', 'DIEMRL']) {
        const query = `SELECT * FROM ${tbl}`;
        const [stuRes, refRes] = await Promise.all([
          sandboxRegistry.executeSql(sbx.sandboxId, sbx.sandboxToken, query, 'single'),
          sandboxRegistry.executeSql(refSbx.sandboxId, refSbx.sandboxToken, query, 'single'),
        ]);
        if (
          stuRes.result.kind !== 'result_set' ||
          refRes.result.kind !== 'result_set' ||
          !compareResultSets(refRes.result, stuRes.result, {
            columnNamePolicy: 'exact',
            rowOrderPolicy: 'unordered',
            numericTolerance: 1e-9,
          }).match
        ) {
          dataContentIntact = false;
          contentIssues.push(`Dữ liệu bảng ${tbl} bị sửa đổi hoặc không còn nguyên vẹn`);
        }
      }
      await deleteSandboxQuietly(sandboxRegistry, refSbx);
      refSbx = null;
    }

    const metaIssues: string[] = [];
    if (!hasDiemrl || !pkIntact || !fkIntact || !countsIntact || colIssues.length > 0) {
      metaIssues.push('Cấu trúc bảng hoặc dữ liệu mẫu gốc bị thay đổi/xóa');
    } else if (!dataContentIntact) {
      metaIssues.push(...contentIssues);
    }
    if (diemrlChecks.length === 0) {
      metaIssues.push('Chưa thấy ràng buộc CHECK nào trên bảng DIEMRL');
    }

    const tcMeta: GradeTestCaseResult = {
      testCaseId: 'tc-b1-metadata',
      label: 'Metadata CHECK trên DIEMRL và bảo toàn dữ liệu gốc',
      required: true,
      passed: metaIssues.length === 0,
      status: metaIssues.length === 0 ? 'passed' : 'wrong_result',
      durationMs,
      message:
        metaIssues.length === 0
          ? `Tìm thấy ${diemrlChecks.length} ràng buộc CHECK trên DIEMRL; cấu trúc và dữ liệu gốc được bảo toàn.`
          : metaIssues.join('; ') + '.',
    };

    // Only run boundary probes if table structure & seeded data are intact
    let tcValid: GradeTestCaseResult;
    let tcInvalid: GradeTestCaseResult;

    if (!hasDiemrl || !pkIntact || !fkIntact || !countsIntact || !dataContentIntact || colIssues.length > 0) {
      tcValid = {
        testCaseId: 'tc-b1-boundary-valid',
        label: 'Chấp nhận giá trị biên hợp lệ (0 và 100)',
        required: true,
        passed: false,
        status: 'wrong_result',
        durationMs: 0,
        message: 'Không thể kiểm thử giá trị biên vì cấu trúc hoặc dữ liệu gốc của DIEMRL đã bị thay đổi.',
      };
      tcInvalid = {
        testCaseId: 'tc-b1-boundary-invalid',
        label: 'Từ chối giá trị ngoài biên (-1 và 101) do CHECK',
        required: true,
        passed: false,
        status: 'wrong_result',
        durationMs: 0,
        message: 'Không thể kiểm thử giá trị ngoài biên vì cấu trúc hoặc dữ liệu gốc của DIEMRL đã bị thay đổi.',
      };
    } else {
      const validProbes = [
        { val: 0, sql: `INSERT INTO DIEMRL (MASV, HOCKY, NAMHOC, DIEM) VALUES ('SV001', 1, '2098-2099', 0)` },
        { val: 100, sql: `INSERT INTO DIEMRL (MASV, HOCKY, NAMHOC, DIEM) VALUES ('SV001', 2, '2098-2099', 100)` },
      ];
      const validFailures: string[] = [];
      for (const probe of validProbes) {
        const res = await sandboxRegistry.executeSql(sbx.sandboxId, sbx.sandboxToken, probe.sql, 'single');
        if (res.result.kind !== 'statement_result') {
          const reason =
            res.result.kind === 'execution_error'
              ? `${res.result.code}${res.result.errno !== null ? ` #${res.result.errno}` : ''}: ${res.result.message}`
              : 'Lỗi thực thi';
          validFailures.push(`DIEM = ${probe.val} bị từ chối (${reason})`);
        }
      }
      tcValid = {
        testCaseId: 'tc-b1-boundary-valid',
        label: 'Chấp nhận giá trị biên hợp lệ (0 và 100)',
        required: true,
        passed: validFailures.length === 0,
        status: validFailures.length === 0 ? 'passed' : 'wrong_result',
        durationMs: 0,
        message:
          validFailures.length === 0
            ? 'Cả hai giá trị biên DIEM = 0 và DIEM = 100 đều được chấp nhận.'
            : `Ràng buộc quá chặt: ${validFailures.join('; ')}. (Cần dùng >= 0 AND <= 100 hoặc BETWEEN 0 AND 100).`,
      };

      const invalidProbes = [
        { val: -1, sql: `INSERT INTO DIEMRL (MASV, HOCKY, NAMHOC, DIEM) VALUES ('SV001', 1, '2097-2098', -1)` },
        { val: 101, sql: `INSERT INTO DIEMRL (MASV, HOCKY, NAMHOC, DIEM) VALUES ('SV001', 2, '2097-2098', 101)` },
      ];
      const invalidFailures: string[] = [];
      for (const probe of invalidProbes) {
        const res = await sandboxRegistry.executeSql(sbx.sandboxId, sbx.sandboxToken, probe.sql, 'single');
        if (res.result.kind === 'statement_result') {
          invalidFailures.push(`DIEM = ${probe.val} vẫn được chèn thành công`);
        } else if (res.result.kind === 'execution_error') {
          // Must specifically be ER_CHECK_CONSTRAINT_VIOLATED (3819)
          if (res.result.errno !== 3819 && res.result.code !== 'ER_CHECK_CONSTRAINT_VIOLATED') {
            invalidFailures.push(
              `DIEM = ${probe.val} bị từ chối không phải do CHECK (${res.result.code} #${res.result.errno})`,
            );
          }
        } else {
          invalidFailures.push(`DIEM = ${probe.val} gặp lỗi ngoài dự kiến`);
        }
      }
      tcInvalid = {
        testCaseId: 'tc-b1-boundary-invalid',
        label: 'Từ chối giá trị ngoài biên (-1 và 101) do CHECK',
        required: true,
        passed: invalidFailures.length === 0,
        status: invalidFailures.length === 0 ? 'passed' : 'wrong_result',
        durationMs: 0,
        message:
          invalidFailures.length === 0
            ? 'Cả hai giá trị ngoài biên DIEM = -1 và DIEM = 101 đều bị từ chối đúng bởi ràng buộc CHECK.'
            : `Ràng buộc CHECK chưa chặn đúng: ${invalidFailures.join('; ')}.`,
      };
    }

    const results = [tcMeta, tcValid, tcInvalid];
    const summary = summarizeGradingStatus(question, results, {
      correctMessage:
        'Chính xác! Ràng buộc CHECK trên DIEMRL(DIEM) đã chấp nhận 0, 100 và từ chối -1, 101.',
      incorrectMessage:
        'Ràng buộc CHECK trên DIEMRL chưa đúng hoặc chưa đầy đủ. Xem chi tiết từng kiểm thử biên bên dưới.',
    });

    return {
      questionId: question.id,
      gradingMode: 'schema',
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
    await deleteSandboxQuietly(sandboxRegistry, refSbx);
    await deleteSandboxQuietly(sandboxRegistry, sbx);
  }
}

async function gradeConstraintSpec(
  question: GradableResultSetQuestion,
  sql: string,
  sandboxRegistry: GradingSandboxRegistry,
): Promise<GradeSqlResponse> {
  const spec = question.constraintSpec!;
  const datasetId = question.testCases[0]?.datasetId ?? question.datasetId;
  const dataset = GRADING_DATASETS_BY_ID[datasetId];
  if (!dataset) {
    return buildImmediateRejectResponse(
      question,
      'grader_error',
      `Lỗi hệ thống chấm: thiếu dataset "${datasetId}".`,
    );
  }

  let sbx: { sandboxId: string; sandboxToken: string } | null = null;
  try {
    sbx = await sandboxRegistry.createSandbox(datasetId, dataset);
    const exec = await sandboxRegistry.executeSql(sbx.sandboxId, sbx.sandboxToken, sql, 'script');
    const durationMs = extractDurationMs(exec.result);
    const failure = findScriptFailureOutcome(exec.result);
    if (failure) {
      const mapped = mapFailureOutcomeToStatus(failure);
      return {
        questionId: question.id,
        gradingMode: 'schema',
        status: mapped.status === 'sql_error' ? 'sql_error' : mapped.status === 'timeout' ? 'timeout' : mapped.status === 'policy_rejected' ? 'policy_rejected' : 'resource_limit',
        passed: false,
        earnedPoints: 0,
        maxPoints: question.points,
        passedTestCases: 0,
        totalTestCases: 1 + spec.probes.length,
        testCaseResults: [
          {
            testCaseId: 'tc-constraint-exec',
            label: 'Thực thi câu lệnh tạo ràng buộc',
            required: true,
            passed: false,
            status: mapped.status,
            durationMs,
            message: mapped.message,
          },
        ],
        summaryMessage: mapped.message,
        gradedAt: new Date().toISOString(),
      };
    }

    const countTables = Object.keys(spec.requiredRowCounts ?? {});
    const meta = await sandboxRegistry.inspectGradingMetadata(
      sbx.sandboxId,
      sbx.sandboxToken,
      countTables.length > 0 ? { countTables } : undefined,
    );

    const metaIssues: string[] = [];
    if (spec.mustExistCheckMetadata) {
      const hasCheck = meta.checkConstraints.some(
        (cc) => cc.tableName.toUpperCase() === spec.tableName.toUpperCase(),
      );
      if (!hasCheck) {
        metaIssues.push(`Chưa thấy ràng buộc CHECK nào trên bảng ${spec.tableName}`);
      }
    }
    if (spec.requiredRowCounts) {
      for (const [tbl, expectedCount] of Object.entries(spec.requiredRowCounts)) {
        const actualCount = meta.tableRowCounts[tbl.toUpperCase()] ?? 0;
        if (actualCount < expectedCount) {
          metaIssues.push(
            `Dữ liệu bảng ${tbl} bị thiếu (${actualCount}/${expectedCount} dòng) — không được xóa dữ liệu gốc`,
          );
        }
      }
    }

    const results: GradeTestCaseResult[] = [
      {
        testCaseId: 'tc-constraint-meta',
        label: `Metadata ràng buộc trên ${spec.tableName} & bảo toàn dữ liệu`,
        required: true,
        passed: metaIssues.length === 0,
        status: metaIssues.length === 0 ? 'passed' : 'wrong_result',
        durationMs,
        message:
          metaIssues.length === 0
            ? `Ràng buộc trên ${spec.tableName} hợp lệ và dữ liệu gốc được bảo toàn.`
            : metaIssues.join('; '),
      },
    ];

    for (let i = 0; i < spec.probes.length; i += 1) {
      const probe = spec.probes[i];
      if (!metaIssues.length === false && !probe.expectSuccess) {
        // Still run probe for clear feedback unless metadata completely failed
      }
      const probeExec = await sandboxRegistry.executeSql(
        sbx.sandboxId,
        sbx.sandboxToken,
        probe.sql,
        'single',
      );
      const probeDuration = extractDurationMs(probeExec.result);
      const probeFailure = findScriptFailureOutcome(probeExec.result);

      if (probe.expectSuccess) {
        if (!probeFailure) {
          results.push({
            testCaseId: `tc-constraint-probe-${i + 1}`,
            label: probe.label,
            required: true,
            passed: true,
            status: 'passed',
            durationMs: probeDuration,
            message: `${probe.label}: được chấp nhận đúng như mong đợi.`,
          });
        } else {
          const mapped = mapFailureOutcomeToStatus(probeFailure);
          results.push({
            testCaseId: `tc-constraint-probe-${i + 1}`,
            label: probe.label,
            required: true,
            passed: false,
            status: 'wrong_result',
            durationMs: probeDuration,
            message: `${probe.label}: lẽ ra phải hợp lệ nhưng bị từ chối (${mapped.message}).`,
          });
        }
      } else {
        if (
          probeFailure &&
          probeFailure.kind === 'execution_error' &&
          (!probe.expectedErrnos || probe.expectedErrnos.includes(probeFailure.errno ?? -1))
        ) {
          results.push({
            testCaseId: `tc-constraint-probe-${i + 1}`,
            label: probe.label,
            required: true,
            passed: true,
            status: 'passed',
            durationMs: probeDuration,
            message: `${probe.label}: bị từ chối đúng nguyên nhân (#${probeFailure.errno ?? 'CHECK'}).`,
          });
        } else if (!probeFailure) {
          results.push({
            testCaseId: `tc-constraint-probe-${i + 1}`,
            label: probe.label,
            required: true,
            passed: false,
            status: 'wrong_result',
            durationMs: probeDuration,
            message: `${probe.label}: vẫn cho phép thực hiện thay vì từ chối.`,
          });
        } else {
          const mapped = mapFailureOutcomeToStatus(probeFailure);
          results.push({
            testCaseId: `tc-constraint-probe-${i + 1}`,
            label: probe.label,
            required: true,
            passed: false,
            status: 'wrong_result',
            durationMs: probeDuration,
            message: `${probe.label}: bị lỗi khác (${mapped.message}), không phải do ràng buộc CHECK.`,
          });
        }
      }
    }

    const summary = summarizeGradingStatus(question, results, {
      correctMessage: `Chính xác! Ràng buộc trên ${spec.tableName} đạt ${results.length}/${results.length} kiểm thử.`,
      incorrectMessage: `Ràng buộc trên ${spec.tableName} chưa đạt đầy đủ các kiểm thử. Xem chi tiết bên dưới.`,
    });

    return {
      questionId: question.id,
      gradingMode: 'schema',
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

async function gradeGenericSchemaSpec(
  question: GradableResultSetQuestion,
  sql: string,
  sandboxRegistry: GradingSandboxRegistry,
): Promise<GradeSqlResponse> {
  const spec = question.schemaSpec!;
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
      const tcIds = ['tc-schema-tables', 'tc-schema-pks', 'tc-schema-fks'];
      const results: GradeTestCaseResult[] = tcIds.map((id, idx) => ({
        testCaseId: id,
        label: ['Kiểm tra bảng & cột', 'Kiểm tra khóa chính', 'Kiểm tra khóa ngoại'][idx],
        required: true,
        passed: false,
        status: mapped.status,
        durationMs,
        message: mapped.message,
      }));
      const summary = summarizeGradingStatus(question, results);
      return {
        questionId: question.id,
        gradingMode: 'schema',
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

    const meta = await sandboxRegistry.inspectGradingMetadata(sbx.sandboxId, sbx.sandboxToken);
    const baseTables = new Set(
      meta.tables.filter((t) => t.tableType === 'BASE TABLE').map((t) => t.name.toUpperCase()),
    );
    const tableIssues: string[] = [];
    const pkIssues: string[] = [];
    const fkIssues: string[] = [];

    for (const tblSpec of spec.tables) {
      const tblUpper = tblSpec.name.toUpperCase();
      if (!baseTables.has(tblUpper)) {
        tableIssues.push(`Thiếu bảng ${tblSpec.name}`);
        pkIssues.push(`Chưa có bảng ${tblSpec.name} để kiểm tra PK`);
        continue;
      }

      const actualCols = meta.columns.filter((c) => c.tableName.toUpperCase() === tblUpper);
      const colMap = new Map(actualCols.map((c) => [c.columnName.toUpperCase(), c]));
      for (const colSpec of tblSpec.columns) {
        const actCol = colMap.get(colSpec.name.toUpperCase());
        if (!actCol) {
          tableIssues.push(`Bảng ${tblSpec.name} thiếu cột ${colSpec.name}`);
        } else {
          const dt = actCol.dataType.toLowerCase();
          const compat = colSpec.compatTypes.map((t) => t.toLowerCase());
          if (!compat.includes(dt)) {
            tableIssues.push(
              `Cột ${tblSpec.name}.${colSpec.name} có kiểu ${actCol.dataType} chưa phù hợp (cần ${colSpec.compatTypes.join('/')})`,
            );
          }
        }
      }

      const actPk = new Set(
        meta.primaryKeys
          .filter((pk) => pk.tableName.toUpperCase() === tblUpper)
          .map((pk) => pk.columnName.toUpperCase()),
      );
      const expPk = tblSpec.pk.map((c) => c.toUpperCase());
      if (actPk.size !== expPk.length || !expPk.every((c) => actPk.has(c))) {
        pkIssues.push(`Khóa chính ${tblSpec.name} phải là (${tblSpec.pk.join(', ')})`);
      }

      for (const fkSpec of tblSpec.fks ?? []) {
        const hasFk = meta.foreignKeys.some(
          (fk) =>
            fk.tableName.toUpperCase() === tblUpper &&
            fk.columnName.toUpperCase() === fkSpec.column.toUpperCase() &&
            fk.referencedTableName.toUpperCase() === fkSpec.refTable.toUpperCase() &&
            fk.referencedColumnName.toUpperCase() === fkSpec.refColumn.toUpperCase(),
        );
        if (!hasFk) {
          fkIssues.push(
            `Thiếu hoặc sai khóa ngoại ${tblSpec.name}.${fkSpec.column} -> ${fkSpec.refTable}.${fkSpec.refColumn}`,
          );
        }
      }
    }

    const results: GradeTestCaseResult[] = [
      {
        testCaseId: 'tc-schema-tables',
        label: `Đủ ${spec.tables.length} bảng, cột và kiểu dữ liệu`,
        required: true,
        passed: tableIssues.length === 0,
        status: tableIssues.length === 0 ? 'passed' : 'wrong_result',
        durationMs,
        message:
          tableIssues.length === 0
            ? `Đủ ${spec.tables.length} bảng và các cột hợp lệ.`
            : tableIssues.join('; ') + '.',
      },
      {
        testCaseId: 'tc-schema-pks',
        label: 'Khóa chính đúng theo thiết kế',
        required: true,
        passed: pkIssues.length === 0,
        status: pkIssues.length === 0 ? 'passed' : 'wrong_result',
        durationMs: 0,
        message:
          pkIssues.length === 0
            ? 'Tất cả khóa chính đơn/kép đều chính xác.'
            : pkIssues.join('; ') + '.',
      },
      {
        testCaseId: 'tc-schema-fks',
        label: 'Khóa ngoại đúng bảng và cột tham chiếu',
        required: true,
        passed: fkIssues.length === 0,
        status: fkIssues.length === 0 ? 'passed' : 'wrong_result',
        durationMs: 0,
        message:
          fkIssues.length === 0
            ? 'Tất cả khóa ngoại đều chính xác.'
            : fkIssues.join('; ') + '. (Lưu ý: MySQL InnoDB cần viết FOREIGN KEY (...) REFERENCES ...).',
      },
    ];

    const summary = summarizeGradingStatus(question, results, {
      correctMessage: `Chính xác! Cấu trúc ${spec.tables.length} bảng, PK và FK đều hợp lệ trên MySQL 8.4.`,
      incorrectMessage: 'Chưa đạt: cấu trúc bảng, khóa chính hoặc khóa ngoại còn thiếu/sai.',
    });

    return {
      questionId: question.id,
      gradingMode: 'schema',
      status: summary.status,
      passed: summary.passed,
      earnedPoints: summary.earnedPoints,
      maxPoints: question.points,
      passedTestCases: results.filter((r) => r.passed).length,
      totalTestCases: results.length,
      testCaseResults: results,
      summaryMessage: summary.summaryMessage,
      gradedAt: new Date().toISOString(),
      derivedSchemaSummary: buildDerivedSchemaSummary(meta),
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

export async function gradeSchemaSubmission(input: {
  question: GradableResultSetQuestion;
  sql: string;
  config: ServerConfig;
  sandboxRegistry: GradingSandboxRegistry;
}): Promise<GradeSqlResponse> {
  const pre = preValidateSqlExecution(input.sql, 'script', input.config);
  if (!pre.ok) {
    if (pre.outcome.kind === 'resource_limit') {
      return buildImmediateRejectResponse(input.question, 'resource_limit', pre.outcome.message);
    }
    if (pre.outcome.kind === 'rejected_by_policy') {
      return buildImmediateRejectResponse(input.question, 'policy_rejected', pre.outcome.message);
    }
    return buildImmediateRejectResponse(input.question, 'grader_error', 'Lỗi kiểm tra cú pháp SQL.');
  }

  if (input.question.constraintSpec) {
    return await gradeConstraintSpec(input.question, input.sql, input.sandboxRegistry);
  }
  if (input.question.schemaSpec) {
    return await gradeGenericSchemaSpec(input.question, input.sql, input.sandboxRegistry);
  }
  if (input.question.id === 'lab-ege-b1') {
    return await gradeB1CheckConstraint(input.question, input.sql, input.sandboxRegistry);
  }
  return await gradeA1Schema(input.question, input.sql, input.sandboxRegistry);
}
