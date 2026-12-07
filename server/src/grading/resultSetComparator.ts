import type {
  GradeTestCaseDiffSummary,
  SqlBinaryCell,
  SqlCellValue,
  SqlColumnMeta,
} from '../../../shared/sqlLabContract.ts';

export type ColumnNamePolicy = 'exact' | 'case_insensitive' | 'ignore';
export type RowOrderPolicy = 'ordered' | 'unordered';

export interface ResultSetComparisonOptions {
  columnNamePolicy: ColumnNamePolicy;
  rowOrderPolicy: RowOrderPolicy;
  numericTolerance: number | null;
}

export interface ResultSetLike {
  columns: SqlColumnMeta[];
  rows: SqlCellValue[][];
}

export interface ResultSetComparisonResult {
  match: boolean;
  message: string;
  diffSummary?: GradeTestCaseDiffSummary;
}

const NUMERIC_MYSQL_TYPES = new Set([
  'TINYINT',
  'SMALLINT',
  'MEDIUMINT',
  'INT',
  'BIGINT',
  'FLOAT',
  'DOUBLE',
  'DECIMAL',
  'NEWDECIMAL',
  'YEAR',
]);

function isBinaryCell(value: SqlCellValue): value is SqlBinaryCell {
  return typeof value === 'object' && value !== null && value.kind === 'binary';
}

function isNumericColumn(col: SqlColumnMeta | undefined): boolean {
  if (!col) return false;
  return NUMERIC_MYSQL_TYPES.has(col.mysqlType.toUpperCase());
}

/**
 * Normalize an integer or decimal string into a canonical exact representation
 * so e.g. "7.00", "07.0", 7, "-0.00" all normalize cleanly without float precision loss.
 * Returns null if the string is not a plain decimal number.
 */
function normalizeDecimalString(raw: string): string | null {
  const trimmed = raw.trim();
  const match = /^([+-])?(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (!match) return null;

  const sign = match[1] === '-' ? '-' : '';
  const intPart = match[2].replace(/^0+(?=\d)/, '');
  const fracPart = (match[3] ?? '').replace(/0+$/, '');

  if (intPart === '0' && fracPart === '') {
    return '0';
  }
  return fracPart.length > 0 ? `${sign}${intPart}.${fracPart}` : `${sign}${intPart}`;
}

function parseNumericValue(cell: SqlCellValue): { num: number; canonical: string | null } | null {
  if (typeof cell === 'number') {
    if (!Number.isFinite(cell)) return null;
    const canonical = normalizeDecimalString(String(cell));
    return { num: cell, canonical };
  }
  if (typeof cell === 'string') {
    const trimmed = cell.trim();
    if (!trimmed) return null;
    const canonical = normalizeDecimalString(trimmed);
    const num = Number(trimmed);
    if (!Number.isFinite(num)) return null;
    return { num, canonical };
  }
  return null;
}

export function cellsEqual(
  expected: SqlCellValue,
  actual: SqlCellValue,
  expectedCol: SqlColumnMeta | undefined,
  actualCol: SqlColumnMeta | undefined,
  numericTolerance: number | null,
): boolean {
  if (expected === null || actual === null) {
    return expected === null && actual === null;
  }

  if (isBinaryCell(expected) || isBinaryCell(actual)) {
    return isBinaryCell(expected) && isBinaryCell(actual) && expected.hex === actual.hex;
  }

  if (isNumericColumn(expectedCol) && isNumericColumn(actualCol)) {
    const expNum = parseNumericValue(expected);
    const actNum = parseNumericValue(actual);
    if (expNum && actNum) {
      if (numericTolerance !== null && numericTolerance >= 0) {
        return Math.abs(expNum.num - actNum.num) <= numericTolerance;
      }
      if (expNum.canonical !== null && actNum.canonical !== null) {
        return expNum.canonical === actNum.canonical;
      }
      return expNum.num === actNum.num;
    }
  }

  return typeof expected === typeof actual && expected === actual;
}

function canonicalCellKey(
  cell: SqlCellValue,
  col: SqlColumnMeta | undefined,
): string {
  if (cell === null) return 'N:null';
  if (isBinaryCell(cell)) return `B:${cell.hex}`;
  if (isNumericColumn(col)) {
    const parsed = parseNumericValue(cell);
    if (parsed) {
      return `D:${parsed.canonical ?? String(parsed.num)}`;
    }
  }
  return `S:${typeof cell}:${String(cell)}`;
}

function canonicalRowKey(row: SqlCellValue[], columns: SqlColumnMeta[]): string {
  return JSON.stringify(row.map((cell, idx) => canonicalCellKey(cell, columns[idx])));
}

function rowsEqual(
  expectedRow: SqlCellValue[],
  actualRow: SqlCellValue[],
  expectedCols: SqlColumnMeta[],
  actualCols: SqlColumnMeta[],
  numericTolerance: number | null,
): boolean {
  if (expectedRow.length !== actualRow.length) return false;
  for (let i = 0; i < expectedRow.length; i += 1) {
    if (
      !cellsEqual(
        expectedRow[i],
        actualRow[i],
        expectedCols[i],
        actualCols[i],
        numericTolerance,
      )
    ) {
      return false;
    }
  }
  return true;
}

function matchUnorderedWithTolerance(
  expected: ResultSetLike,
  actual: ResultSetLike,
  numericTolerance: number,
): boolean {
  const used = new Array<boolean>(actual.rows.length).fill(false);
  for (const expRow of expected.rows) {
    let found = false;
    for (let j = 0; j < actual.rows.length; j += 1) {
      if (used[j]) continue;
      if (
        rowsEqual(
          expRow,
          actual.rows[j],
          expected.columns,
          actual.columns,
          numericTolerance,
        )
      ) {
        used[j] = true;
        found = true;
        break;
      }
    }
    if (!found) return false;
  }
  return true;
}

function compareUnorderedExact(expected: ResultSetLike, actual: ResultSetLike): {
  match: boolean;
  mismatchCount: number;
} {
  const expCounts = new Map<string, number>();
  for (const row of expected.rows) {
    const key = canonicalRowKey(row, expected.columns);
    expCounts.set(key, (expCounts.get(key) ?? 0) + 1);
  }

  let unmatchedActual = 0;
  for (const row of actual.rows) {
    const key = canonicalRowKey(row, actual.columns);
    const remaining = expCounts.get(key) ?? 0;
    if (remaining > 0) {
      expCounts.set(key, remaining - 1);
    } else {
      unmatchedActual += 1;
    }
  }

  let unmatchedExpected = 0;
  for (const count of expCounts.values()) {
    unmatchedExpected += count;
  }

  const mismatchCount = Math.max(unmatchedActual, unmatchedExpected);
  return {
    match: mismatchCount === 0,
    mismatchCount,
  };
}

export function compareResultSets(
  expected: ResultSetLike,
  actual: ResultSetLike,
  options: ResultSetComparisonOptions,
): ResultSetComparisonResult {
  const expColCount = expected.columns.length;
  const actColCount = actual.columns.length;
  const expRowCount = expected.rows.length;
  const actRowCount = actual.rows.length;

  if (expColCount !== actColCount) {
    return {
      match: false,
      message: `Số cột kết quả chưa khớp: cần ${expColCount} cột, bài làm trả về ${actColCount} cột.`,
      diffSummary: {
        expectedColumnCount: expColCount,
        actualColumnCount: actColCount,
        expectedRowCount: expRowCount,
        actualRowCount: actRowCount,
        columnMismatch: `Kỳ vọng ${expColCount} cột, nhận được ${actColCount} cột.`,
      },
    };
  }

  if (options.columnNamePolicy !== 'ignore') {
    for (let i = 0; i < expColCount; i += 1) {
      const expName = expected.columns[i]?.name ?? '';
      const actName = actual.columns[i]?.name ?? '';
      const same =
        options.columnNamePolicy === 'exact'
          ? expName === actName
          : expName.toLowerCase() === actName.toLowerCase();
      if (!same) {
        return {
          match: false,
          message: `Tên cột thứ ${i + 1} chưa khớp (cần "${expName}", nhận "${actName}").`,
          diffSummary: {
            expectedColumnCount: expColCount,
            actualColumnCount: actColCount,
            expectedRowCount: expRowCount,
            actualRowCount: actRowCount,
            columnMismatch: `Cột #${i + 1}: cần "${expName}", nhận "${actName}".`,
          },
        };
      }
    }
  }

  if (expRowCount !== actRowCount) {
    const deltaText =
      actRowCount < expRowCount
        ? `thiếu ${expRowCount - actRowCount} dòng`
        : `dư ${actRowCount - expRowCount} dòng`;
    return {
      match: false,
      message: `Số dòng kết quả chưa khớp: kỳ vọng ${expRowCount} dòng, bài làm trả về ${actRowCount} dòng (${deltaText}).`,
      diffSummary: {
        expectedColumnCount: expColCount,
        actualColumnCount: actColCount,
        expectedRowCount: expRowCount,
        actualRowCount: actRowCount,
        rowMismatchHint: `Kỳ vọng ${expRowCount} dòng, nhận ${actRowCount} dòng (${deltaText}).`,
      },
    };
  }

  if (options.rowOrderPolicy === 'ordered') {
    let firstDiffIndex = -1;
    for (let i = 0; i < expRowCount; i += 1) {
      if (
        !rowsEqual(
          expected.rows[i],
          actual.rows[i],
          expected.columns,
          actual.columns,
          options.numericTolerance,
        )
      ) {
        firstDiffIndex = i;
        break;
      }
    }

    if (firstDiffIndex === -1) {
      return {
        match: true,
        message: `Khớp hoàn toàn ${expRowCount} dòng và thứ tự sắp xếp.`,
      };
    }

    const unorderedSame =
      options.numericTolerance !== null && options.numericTolerance >= 0
        ? matchUnorderedWithTolerance(expected, actual, options.numericTolerance)
        : compareUnorderedExact(expected, actual).match;

    if (unorderedSame) {
      return {
        match: false,
        message:
          'Tập hợp dòng trả về đã đúng nhưng thứ tự sắp xếp (ORDER BY) chưa khớp yêu cầu.',
        diffSummary: {
          expectedColumnCount: expColCount,
          actualColumnCount: actColCount,
          expectedRowCount: expRowCount,
          actualRowCount: actRowCount,
          orderMismatch: true,
          rowMismatchHint: `Khác thứ tự bắt đầu từ dòng #${firstDiffIndex + 1}.`,
        },
      };
    }

    return {
      match: false,
      message: `Nội dung kết quả chưa khớp (phát hiện sai khác tại dòng #${firstDiffIndex + 1}).`,
      diffSummary: {
        expectedColumnCount: expColCount,
        actualColumnCount: actColCount,
        expectedRowCount: expRowCount,
        actualRowCount: actRowCount,
        rowMismatchHint: `Sai khác bắt đầu từ dòng #${firstDiffIndex + 1}.`,
      },
    };
  }

  // rowOrderPolicy === 'unordered'
  if (options.numericTolerance !== null && options.numericTolerance >= 0) {
    const matched = matchUnorderedWithTolerance(expected, actual, options.numericTolerance);
    if (matched) {
      return {
        match: true,
        message: `Khớp hoàn toàn ${expRowCount} dòng kết quả.`,
      };
    }
    return {
      match: false,
      message: `Số dòng (${expRowCount}) khớp nhưng giá trị hoặc số lần lặp dòng chưa đúng.`,
      diffSummary: {
        expectedColumnCount: expColCount,
        actualColumnCount: actColCount,
        expectedRowCount: expRowCount,
        actualRowCount: actRowCount,
        rowMismatchHint: 'Giá trị hoặc số lần xuất hiện của các dòng chưa khớp.',
      },
    };
  }

  const unordered = compareUnorderedExact(expected, actual);
  if (unordered.match) {
    return {
      match: true,
      message: `Khớp hoàn toàn ${expRowCount} dòng kết quả.`,
    };
  }

  return {
    match: false,
    message: `Số dòng (${expRowCount}) khớp nhưng có ${unordered.mismatchCount} dòng khác giá trị hoặc khác số lần lặp.`,
    diffSummary: {
      expectedColumnCount: expColCount,
      actualColumnCount: actColCount,
      expectedRowCount: expRowCount,
      actualRowCount: actRowCount,
      rowMismatchHint: `Khác biệt ở ${unordered.mismatchCount} dòng (giá trị hoặc số lần lặp).`,
    },
  };
}
