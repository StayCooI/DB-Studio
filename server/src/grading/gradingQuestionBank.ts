import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from '../config.ts';
import type { ColumnNamePolicy, RowOrderPolicy } from './resultSetComparator.ts';

export interface GradingTestCaseDef {
  id: string;
  label: string;
  datasetId: string;
  required: boolean;
}

export interface ViewGradingSpec {
  querySql?: string;
}

export interface ProcedureInvocationSpec {
  label: string;
  callArgsSql: string[];
  initVarsSql?: string[];
  outParamCount?: number;
  isolate?: boolean;
  expectedResultSetSql?: string;
  expectedResultSetSqlAlternatives?: string[];
  expectedOutValues?: (string | number | null)[];
  verifyDataSql?: string;
  expectedDataSql?: string;
}

export interface ProcedureGradingSpec {
  expectedInParams?: number;
  expectedOutParams?: number;
  isolatePerInvocation?: boolean;
  invocations: ProcedureInvocationSpec[];
}

export interface TriggerProbeSpec {
  label: string;
  sql: string;
  expectSuccess: boolean;
  expectedErrnos?: number[];
  expectedSqlStates?: string[];
  verifyDataSql?: string;
  expectedDataSql?: string;
}

export interface TriggerGradingSpec {
  tableName: string;
  expectedEvent?: 'INSERT' | 'UPDATE' | 'DELETE';
  probes: TriggerProbeSpec[];
}

export interface ConstraintProbeSpec {
  label: string;
  sql: string;
  expectSuccess: boolean;
  expectedErrnos?: number[];
}

export interface ConstraintGradingSpec {
  tableName: string;
  requiredRowCounts?: Record<string, number>;
  mustExistCheckMetadata?: boolean;
  probes: ConstraintProbeSpec[];
}

export interface SchemaTableColumnSpec {
  name: string;
  compatTypes: string[];
}

export interface SchemaTableFkSpec {
  column: string;
  refTable: string;
  refColumn: string;
}

export interface SchemaTableSpec {
  name: string;
  pk: string[];
  columns: SchemaTableColumnSpec[];
  fks?: SchemaTableFkSpec[];
}

export interface SchemaCreateGradingSpec {
  tables: SchemaTableSpec[];
}

export interface StateInsertSpec {
  mode: 'min_rows';
  minRowsPerTable: number;
  tables: {
    name: string;
    pk: string[];
    fks?: SchemaTableFkSpec[];
  }[];
}

export interface StateDmlSpec {
  mode: 'dml_snapshot';
  requiredTables?: string[];
  verifyQueries: {
    label: string;
    sql: string;
  }[];
}

export type StateGradingSpec = StateInsertSpec | StateDmlSpec;

export interface GradableResultSetQuestion {
  id: string;
  section?: string;
  title: string;
  points: number;
  gradingMode: 'result_set' | 'schema' | 'state' | 'behavior';
  datasetId: string;
  columnNamePolicy: ColumnNamePolicy;
  rowOrderPolicy: RowOrderPolicy;
  numericTolerance: number | null;
  referenceSolution: string;
  testCases: GradingTestCaseDef[];
  verificationStatus?: string;
  schemaSpec?: SchemaCreateGradingSpec;
  stateSpec?: StateGradingSpec;
  viewSpec?: ViewGradingSpec;
  procedureSpec?: ProcedureGradingSpec;
  triggerSpec?: TriggerGradingSpec;
  constraintSpec?: ConstraintGradingSpec;
}

const TEST_CASE_REGISTRY: Record<string, GradingTestCaseDef> = {
  'tc-a1-tables-columns': {
    id: 'tc-a1-tables-columns',
    label: 'Đủ 4 bảng, cột và kiểu dữ liệu phù hợp',
    datasetId: 'quanlydiem-empty',
    required: true,
  },
  'tc-a1-primary-keys': {
    id: 'tc-a1-primary-keys',
    label: 'Khóa chính đơn và khóa chính kép',
    datasetId: 'quanlydiem-empty',
    required: true,
  },
  'tc-a1-foreign-keys': {
    id: 'tc-a1-foreign-keys',
    label: 'Khóa ngoại đúng bảng và cột tham chiếu',
    datasetId: 'quanlydiem-empty',
    required: true,
  },
  'tc-a2-integrity': {
    id: 'tc-a2-integrity',
    label: 'Thực thi hợp lệ và giữ nguyên cấu trúc/ràng buộc',
    datasetId: 'quanlydiem-schema-only',
    required: true,
  },
  'tc-a2-min-rows': {
    id: 'tc-a2-min-rows',
    label: 'Mỗi bảng có ít nhất 1 bản ghi hợp lệ',
    datasetId: 'quanlydiem-schema-only',
    required: true,
  },
  'tc-b1-metadata': {
    id: 'tc-b1-metadata',
    label: 'Metadata CHECK trên DIEMRL và bảo toàn dữ liệu gốc',
    datasetId: 'quanlydiem-seeded-no-check',
    required: true,
  },
  'tc-b1-boundary-valid': {
    id: 'tc-b1-boundary-valid',
    label: 'Chấp nhận giá trị biên hợp lệ (0 và 100)',
    datasetId: 'quanlydiem-seeded-no-check',
    required: true,
  },
  'tc-b1-boundary-invalid': {
    id: 'tc-b1-boundary-invalid',
    label: 'Từ chối giá trị ngoài biên (-1 và 101) do CHECK',
    datasetId: 'quanlydiem-seeded-no-check',
    required: true,
  },
  'tc-quanlydiem-full': {
    id: 'tc-quanlydiem-full',
    label: 'Dữ liệu gốc QuanLyDiem',
    datasetId: 'quanlydiem-full',
    required: true,
  },
  'tc-quanlydiem-edge-v1': {
    id: 'tc-quanlydiem-edge-v1',
    label: 'Kiểm thử biên tổng hợp (học lại, 0 môn/0 SV, ngưỡng 7/70, nhiều năm)',
    datasetId: 'quanlydiem-grade-edge-v1',
    required: true,
  },
  'tc-quanlydiem-tie-v1': {
    id: 'tc-quanlydiem-tie-v1',
    label: 'Kiểm thử đồng hạng & đa học phần',
    datasetId: 'quanlydiem-grade-tie-v1',
    required: true,
  },
  'tc-quanlydiem-b8-v1': {
    id: 'tc-quanlydiem-b8-v1',
    label: 'Kiểm thử học lại 1/2/3/4 lần, đa học phần & loại trùng lặp',
    datasetId: 'quanlydiem-grade-b8-v1',
    required: true,
  },
  'tc-qlbongda-full': {
    id: 'tc-qlbongda-full',
    label: 'Dữ liệu gốc QLBongDa (9 bảng, 74 dòng)',
    datasetId: 'qlbongda-full-v1',
    required: true,
  },
  'tc-qlbongda-edge-v1': {
    id: 'tc-qlbongda-edge-v1',
    label: 'Kiểm thử biên, đồng hạng, sân nhà/sân khách, ngày tháng',
    datasetId: 'qlbongda-grade-edge-v1',
    required: true,
  },
  'tc-qlbongda-division-v1': {
    id: 'tc-qlbongda-division-v1',
    label: 'Kiểm thử phép chia SQL (sân nhà & toàn giải 2009)',
    datasetId: 'qlbongda-grade-division-v1',
    required: true,
  },
  'tc-qlbongda-unconstrained-v1': {
    id: 'tc-qlbongda-unconstrained-v1',
    label: 'QLBongDa chưa cài sẵn ràng buộc/trigger kiểm tra',
    datasetId: 'qlbongda-lab3c-unconstrained-v1',
    required: true,
  },
  'tc-qlbongda-foreign8-v1': {
    id: 'tc-qlbongda-foreign8-v1',
    label: 'Kiểm thử giới hạn 8 ngoại binh & 2 HLV chính',
    datasetId: 'qlbongda-lab4-foreign8-v1',
    required: true,
  },
  'tc-qlnhasach-empty': {
    id: 'tc-qlnhasach-empty',
    label: 'QLNhaSach schema trống (tạo 4 bảng, PK, FK)',
    datasetId: 'qlnhasach-empty',
    required: true,
  },
  'tc-qlnhasach-schema-only': {
    id: 'tc-qlnhasach-schema-only',
    label: 'QLNhaSach chỉ có bảng (INSERT >= 2 bản ghi/bảng)',
    datasetId: 'qlnhasach-schema-only',
    required: true,
  },
  'tc-qlnhasach-seeded-no-check': {
    id: 'tc-qlnhasach-seeded-no-check',
    label: 'QLNhaSach chưa có CHECK SODT',
    datasetId: 'qlnhasach-seeded-no-check',
    required: true,
  },
  'tc-qlnhasach-full': {
    id: 'tc-qlnhasach-full',
    label: 'Dữ liệu gốc QLNhaSach (40 dòng)',
    datasetId: 'qlnhasach-full',
    required: true,
  },
  'tc-qlnhasach-edge-v1': {
    id: 'tc-qlnhasach-edge-v1',
    label: 'Kiểm thử đồng hạng, chưa mua KHTN, VIP > 3 hóa đơn',
    datasetId: 'qlnhasach-grade-edge-v1',
    required: true,
  },
  'tc-dangkyhoc-empty': {
    id: 'tc-dangkyhoc-empty',
    label: 'DangKyHoc schema trống (tạo 4 bảng, PK, FK)',
    datasetId: 'dangkyhoc-empty',
    required: true,
  },
  'tc-dangkyhoc-schema-only': {
    id: 'tc-dangkyhoc-schema-only',
    label: 'DangKyHoc chỉ có bảng (INSERT >= 1 bản ghi/bảng)',
    datasetId: 'dangkyhoc-schema-only',
    required: true,
  },
  'tc-dangkyhoc-seeded-no-check': {
    id: 'tc-dangkyhoc-seeded-no-check',
    label: 'DangKyHoc chưa có CHECK LOAIHP',
    datasetId: 'dangkyhoc-seeded-no-check',
    required: true,
  },
  'tc-dangkyhoc-full': {
    id: 'tc-dangkyhoc-full',
    label: 'Dữ liệu gốc DangKyHoc (31 dòng)',
    datasetId: 'dangkyhoc-full',
    required: true,
  },
  'tc-dangkyhoc-edge-v1': {
    id: 'tc-dangkyhoc-edge-v1',
    label: 'Kiểm thử phép chia, trùng lớp, tổng tín chỉ > 24',
    datasetId: 'dangkyhoc-grade-edge-v1',
    required: true,
  },
  'tc-restaurant-empty': {
    id: 'tc-restaurant-empty',
    label: 'RestaurantReservationDB schema trống (4 bảng, PK, FK)',
    datasetId: 'restaurant-empty',
    required: true,
  },
  'tc-restaurant-schema-only': {
    id: 'tc-restaurant-schema-only',
    label: 'RestaurantReservationDB chỉ có bảng (INSERT >= 1 bản ghi/bảng)',
    datasetId: 'restaurant-schema-only',
    required: true,
  },
  'tc-restaurant-seeded-no-check': {
    id: 'tc-restaurant-seeded-no-check',
    label: 'RestaurantReservationDB chưa có CHECK state',
    datasetId: 'restaurant-seeded-no-check',
    required: true,
  },
  'tc-restaurant-full': {
    id: 'tc-restaurant-full',
    label: 'Dữ liệu gốc RestaurantReservationDB (30 dòng)',
    datasetId: 'restaurant-full',
    required: true,
  },
  'tc-restaurant-edge-v1': {
    id: 'tc-restaurant-edge-v1',
    label: 'Kiểm thử giao nhau thời gian, nhiều tầng, vượt >30% chỗ',
    datasetId: 'restaurant-grade-edge-v1',
    required: true,
  },
  'tc-club-full': {
    id: 'tc-club-full',
    label: 'Dữ liệu mô phỏng Club Membership (GK 20261)',
    datasetId: 'club-membership-full',
    required: true,
  },
  'tc-club-edge-v1': {
    id: 'tc-club-edge-v1',
    label: 'Kiểm thử biên, đồng hạng, phép chia & DML (GK 20261)',
    datasetId: 'club-membership-grade-edge-v1',
    required: true,
  },
  // ── Phase 3.3C.2 Test Cases ────────────────────────────────────────────────
  'tc-ck20202-231-empty': { id: 'tc-ck20202-231-empty', label: 'CK 20202 Đề 231 schema trống', datasetId: 'ck20202-231-empty', required: true },
  'tc-ck20202-231-schema-only': { id: 'tc-ck20202-231-schema-only', label: 'CK 20202 Đề 231 chỉ cấu trúc bảng', datasetId: 'ck20202-231-schema-only', required: true },
  'tc-ck20202-231-full': { id: 'tc-ck20202-231-full', label: 'Dữ liệu gốc CK 20202 Đề 231', datasetId: 'ck20202-231-full', required: true },
  'tc-ck20202-231-edge': { id: 'tc-ck20202-231-edge', label: 'Biên & đồng hạng CK 20202 Đề 231', datasetId: 'ck20202-231-grade-edge-v1', required: true },
  'tc-ck20202-232-full': { id: 'tc-ck20202-232-full', label: 'Dữ liệu gốc CK 20202 Đề 232', datasetId: 'ck20202-232-full', required: true },
  'tc-ck20211-01-empty': { id: 'tc-ck20211-01-empty', label: 'CK 20211 Đề 01 schema trống', datasetId: 'ck20211-01-empty', required: true },
  'tc-ck20211-01-schema-only': { id: 'tc-ck20211-01-schema-only', label: 'CK 20211 Đề 01 chỉ cấu trúc bảng', datasetId: 'ck20211-01-schema-only', required: true },
  'tc-ck20211-01-full': { id: 'tc-ck20211-01-full', label: 'Dữ liệu gốc CK 20211 Đề 01', datasetId: 'ck20211-01-full', required: true },
  'tc-ck20211-02-empty': { id: 'tc-ck20211-02-empty', label: 'CK 20211 Đề 02 schema trống', datasetId: 'ck20211-02-empty', required: true },
  'tc-ck20211-02-schema-only': { id: 'tc-ck20211-02-schema-only', label: 'CK 20211 Đề 02 chỉ cấu trúc bảng', datasetId: 'ck20211-02-schema-only', required: true },
  'tc-ck20211-02-full': { id: 'tc-ck20211-02-full', label: 'Dữ liệu gốc CK 20211 Đề 02', datasetId: 'ck20211-02-full', required: true },
  'tc-ck20211-02-no-dl0010': { id: 'tc-ck20211-02-no-dl0010', label: 'CK 20211 Đề 02 chưa có DL0010', datasetId: 'ck20211-02-no-dl0010', required: true },
  'tc-qlphico-20212-empty': { id: 'tc-qlphico-20212-empty', label: 'QL_PhiCo schema trống', datasetId: 'qlphico-20212-empty', required: true },
  'tc-qlphico-20212-schema-only': { id: 'tc-qlphico-20212-schema-only', label: 'QL_PhiCo chỉ cấu trúc bảng', datasetId: 'qlphico-20212-schema-only', required: true },
  'tc-qlphico-20212-full': { id: 'tc-qlphico-20212-full', label: 'Dữ liệu gốc QL_PhiCo', datasetId: 'qlphico-20212-full', required: true },
  'tc-qlphico-20212-edge': { id: 'tc-qlphico-20212-edge', label: 'Biên & phép chia QL_PhiCo', datasetId: 'qlphico-20212-grade-edge-v1', required: true },
  'tc-qlduan-20212-empty': { id: 'tc-qlduan-20212-empty', label: 'QL_Duan schema trống', datasetId: 'qlduan-20212-empty', required: true },
  'tc-qlduan-20212-schema-only': { id: 'tc-qlduan-20212-schema-only', label: 'QL_Duan chỉ cấu trúc bảng', datasetId: 'qlduan-20212-schema-only', required: true },
  'tc-qlduan-20212-full': { id: 'tc-qlduan-20212-full', label: 'Dữ liệu gốc QL_Duan', datasetId: 'qlduan-20212-full', required: true },
  'tc-qlduan-20212-edge': { id: 'tc-qlduan-20212-edge', label: 'Biên & phép chia QL_Duan', datasetId: 'qlduan-20212-grade-edge-v1', required: true },
  'tc-qlbongda-exam-empty': { id: 'tc-qlbongda-exam-empty', label: 'Đề mẫu QLBongDa schema trống', datasetId: 'qlbongda-exam-empty', required: true },
  'tc-qlbongda-exam-schema-only': { id: 'tc-qlbongda-exam-schema-only', label: 'Đề mẫu QLBongDa chỉ cấu trúc bảng', datasetId: 'qlbongda-exam-schema-only', required: true },
  'tc-qlbongda-exam-synthetic': { id: 'tc-qlbongda-exam-synthetic', label: 'Dữ liệu mô phỏng Đề mẫu QLBongDa', datasetId: 'qlbongda-exam-synthetic', required: true },
  'tc-qlkh-empty': { id: 'tc-qlkh-empty', label: 'Đề mẫu QLKhachHang schema trống', datasetId: 'qlkhachhang-empty', required: true },
  'tc-qlkh-schema-only': { id: 'tc-qlkh-schema-only', label: 'Đề mẫu QLKhachHang chỉ cấu trúc bảng', datasetId: 'qlkhachhang-schema-only', required: true },
  'tc-qlkh-full': { id: 'tc-qlkh-full', label: 'Dữ liệu gốc QLKhachHang', datasetId: 'qlkhachhang-full', required: true },
  'tc-qlkh-edge': { id: 'tc-qlkh-edge', label: 'Biên tháng 8, Q4 & >2M QLKhachHang', datasetId: 'qlkhachhang-grade-edge-v1', required: true },
  'tc-qlcb-empty': { id: 'tc-qlcb-empty', label: 'Đề mẫu QLChuyenBay schema trống', datasetId: 'qlchuyenbay-empty', required: true },
  'tc-qlcb-schema-only': { id: 'tc-qlcb-schema-only', label: 'Đề mẫu QLChuyenBay chỉ cấu trúc bảng', datasetId: 'qlchuyenbay-schema-only', required: true },
  'tc-qlcb-full': { id: 'tc-qlcb-full', label: 'Dữ liệu gốc QLChuyenBay', datasetId: 'qlchuyenbay-full', required: true },
  'tc-qlcb-edge': { id: 'tc-qlcb-edge', label: 'Biên đặt đủ ghế & ngày 2025-06-01 QLChuyenBay', datasetId: 'qlchuyenbay-grade-edge-v1', required: true },
  'tc-lms-20212-empty': { id: 'tc-lms-20212-empty', label: 'GK 20212 LMS schema trống', datasetId: 'lms-20212-empty', required: true },
  'tc-lms-20212-synthetic': { id: 'tc-lms-20212-synthetic', label: 'Dữ liệu mô phỏng GK 20212 LMS', datasetId: 'lms-20212-synthetic', required: true },
  'tc-bookstore-20212-empty': { id: 'tc-bookstore-20212-empty', label: 'GK 20212 Bookstore schema trống', datasetId: 'bookstore-20212-empty', required: true },
  'tc-bookstore-20212-synthetic': { id: 'tc-bookstore-20212-synthetic', label: 'Dữ liệu mô phỏng GK 20212 Bookstore', datasetId: 'bookstore-20212-synthetic', required: true },
  'tc-english-20251-empty': { id: 'tc-english-20251-empty', label: 'GK 20251 English Test schema trống', datasetId: 'english-20251-empty', required: true },
  'tc-english-20251-synthetic': { id: 'tc-english-20251-synthetic', label: 'Dữ liệu mô phỏng GK 20251 English Test', datasetId: 'english-20251-synthetic', required: true },
  'tc-interview-20252-empty': { id: 'tc-interview-20252-empty', label: 'GK 20252 Interview schema trống', datasetId: 'interview-20252-empty', required: true },
  'tc-interview-20252-synthetic': { id: 'tc-interview-20252-synthetic', label: 'Dữ liệu mô phỏng GK 20252 Interview', datasetId: 'interview-20252-synthetic', required: true },
  'tc-testevent-20252-empty': { id: 'tc-testevent-20252-empty', label: 'GK 20252 TestEvent schema trống', datasetId: 'testevent-20252-empty', required: true },
  'tc-testevent-20252-synthetic': { id: 'tc-testevent-20252-synthetic', label: 'Dữ liệu mô phỏng GK 20252 TestEvent', datasetId: 'testevent-20252-synthetic', required: true },
};

interface RawSqlQuestionJson {
  id: string;
  type?: string;
  section?: string;
  title?: string;
  points?: number;
  gradingMode?: 'result_set' | 'schema' | 'state' | 'behavior';
  datasetId?: string;
  columnNamePolicy?: ColumnNamePolicy;
  rowOrderPolicy?: RowOrderPolicy;
  numericTolerance?: number | null;
  referenceSolution?: string;
  testCaseIds?: string[];
  schemaSpec?: SchemaCreateGradingSpec;
  stateSpec?: StateGradingSpec;
  viewSpec?: ViewGradingSpec;
  procedureSpec?: ProcedureGradingSpec;
  triggerSpec?: TriggerGradingSpec;
  constraintSpec?: ConstraintGradingSpec;
  verification?: {
    status?: string;
  };
}

let cachedQuestionsMap: Map<string, GradableResultSetQuestion> | null = null;

export function clearGradingQuestionCache(): void {
  cachedQuestionsMap = null;
}

const DEFAULT_QUESTION_BANK_PATHS = [
  path.join(REPO_ROOT, 'data', 'sql', 'exam-grade-easy.json'),
  path.join(REPO_ROOT, 'data', 'sql', 'qlbongda-lab2-3.json'),
  path.join(REPO_ROOT, 'data', 'sql', 'qlbongda-lab3c-4.json'),
  path.join(REPO_ROOT, 'data', 'sql', 'qlnhasach-20252.json'),
  path.join(REPO_ROOT, 'data', 'sql', 'dangkyhoc-20242.json'),
  path.join(REPO_ROOT, 'data', 'sql', 'restaurant-20242.json'),
  path.join(REPO_ROOT, 'data', 'sql', 'club-membership-20261.json'),
  path.join(REPO_ROOT, 'data', 'sql', 'ck-20202.json'),
  path.join(REPO_ROOT, 'data', 'sql', 'ck-20211.json'),
  path.join(REPO_ROOT, 'data', 'sql', 'ck-20212.json'),
  path.join(REPO_ROOT, 'data', 'sql', 'sample-exams.json'),
  path.join(REPO_ROOT, 'data', 'sql', 'midterm-exams.json'),
];

export function loadGradableQuestionsMap(
  examJsonPaths?: string | string[],
): Map<string, GradableResultSetQuestion> {
  if (!examJsonPaths && cachedQuestionsMap) return cachedQuestionsMap;

  const paths = examJsonPaths
    ? Array.isArray(examJsonPaths)
      ? examJsonPaths
      : [examJsonPaths]
    : DEFAULT_QUESTION_BANK_PATHS;

  const map = new Map<string, GradableResultSetQuestion>();

  for (const bankPath of paths) {
    const raw = fs.readFileSync(bankPath, 'utf8');
    const parsed = JSON.parse(raw) as RawSqlQuestionJson[];

    for (const item of parsed) {
      if (item.type !== 'sql' || item.verification?.status !== 'verified') continue;

      const testCases: GradingTestCaseDef[] = [];
      for (const tcId of item.testCaseIds ?? []) {
        const def = TEST_CASE_REGISTRY[tcId];
        if (!def) {
          throw new Error(`Invalid testCaseId "${tcId}" in question "${item.id}"`);
        }
        testCases.push(def);
      }

      map.set(item.id, {
        id: item.id,
        section: item.section,
        title: item.title ?? item.id,
        points: typeof item.points === 'number' ? item.points : 1,
        gradingMode: item.gradingMode ?? 'result_set',
        datasetId: item.datasetId ?? 'quanlydiem-full',
        columnNamePolicy: item.columnNamePolicy ?? 'case_insensitive',
        rowOrderPolicy: item.rowOrderPolicy ?? 'unordered',
        numericTolerance: item.numericTolerance ?? null,
        referenceSolution: item.referenceSolution ?? '',
        testCases,
        verificationStatus: item.verification?.status,
        schemaSpec: item.schemaSpec,
        stateSpec: item.stateSpec,
        viewSpec: item.viewSpec,
        procedureSpec: item.procedureSpec,
        triggerSpec: item.triggerSpec,
        constraintSpec: item.constraintSpec,
      });
    }
  }

  if (!examJsonPaths) {
    cachedQuestionsMap = map;
  }
  return map;
}

export function getGradableQuestion(questionId: string): GradableResultSetQuestion | null {
  return loadGradableQuestionsMap().get(questionId) ?? null;
}
