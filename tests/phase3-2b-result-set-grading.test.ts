import { describe, expect, it } from 'vitest';
import type { SqlColumnMeta } from '../shared/sqlLabContract';
import { compareResultSets } from '../server/src/grading/resultSetComparator';
import examGradeEasy from '../data/sql/exam-grade-easy.json';
import type { SqlDemoQuestion } from '../src/types/spec';

function col(name: string, mysqlType = 'VARCHAR'): SqlColumnMeta {
  return {
    name,
    orgName: name,
    table: 'T',
    mysqlType,
    isBinary: false,
    precisionSafeAsString: mysqlType === 'BIGINT' || mysqlType === 'DECIMAL',
  };
}

describe('Phase 3.2B — Result Set Comparator & Metadata Unit Tests', () => {
  it('handles BIGINT/DECIMAL string vs INT number equivalence for numeric columns', () => {
    const expected = {
      columns: [col('MAHP', 'VARCHAR'), col('SoSV', 'BIGINT'), col('DiemTB', 'DECIMAL')],
      rows: [
        ['HP001', '3', '7.50'],
        ['HP002', '0', null],
      ],
    };
    const actual = {
      columns: [col('MAHP', 'VARCHAR'), col('cnt', 'INT'), col('avg_diem', 'DOUBLE')],
      rows: [
        ['HP002', 0, null],
        ['HP001', 3, 7.5],
      ],
    };

    const res = compareResultSets(expected, actual, {
      columnNamePolicy: 'ignore',
      rowOrderPolicy: 'unordered',
      numericTolerance: null,
    });
    expect(res.match).toBe(true);
  });

  it('does NOT equate VARCHAR "001" with INT 1 or VARCHAR "1"', () => {
    const expected = {
      columns: [col('MAHP', 'VARCHAR')],
      rows: [['001']],
    };
    const actual = {
      columns: [col('MAHP', 'VARCHAR')],
      rows: [['1']],
    };

    const res = compareResultSets(expected, actual, {
      columnNamePolicy: 'exact',
      rowOrderPolicy: 'unordered',
      numericTolerance: null,
    });
    expect(res.match).toBe(false);
  });

  it('respects duplicate row multiplicity in unordered mode', () => {
    const expected = {
      columns: [col('A', 'INT')],
      rows: [[1], [1], [2]],
    };
    const actual = {
      columns: [col('A', 'INT')],
      rows: [[1], [2], [2]],
    };

    const res = compareResultSets(expected, actual, {
      columnNamePolicy: 'exact',
      rowOrderPolicy: 'unordered',
      numericTolerance: null,
    });
    expect(res.match).toBe(false);
    expect(res.diffSummary?.rowMismatchHint).toContain('1 dòng');
  });

  it('enforces columnNamePolicy exact vs case_insensitive vs ignore', () => {
    const expected = {
      columns: [col('MASV', 'VARCHAR'), col('TENSV', 'VARCHAR')],
      rows: [['SV001', 'An']],
    };
    const actualLower = {
      columns: [col('masv', 'VARCHAR'), col('tensv', 'VARCHAR')],
      rows: [['SV001', 'An']],
    };

    expect(
      compareResultSets(expected, actualLower, {
        columnNamePolicy: 'exact',
        rowOrderPolicy: 'unordered',
        numericTolerance: null,
      }).match,
    ).toBe(false);

    expect(
      compareResultSets(expected, actualLower, {
        columnNamePolicy: 'case_insensitive',
        rowOrderPolicy: 'unordered',
        numericTolerance: null,
      }).match,
    ).toBe(true);
  });

  it('detects order mismatch when rowOrderPolicy is ordered', () => {
    const expected = {
      columns: [col('ID', 'INT')],
      rows: [[1], [2]],
    };
    const actual = {
      columns: [col('ID', 'INT')],
      rows: [[2], [1]],
    };

    const res = compareResultSets(expected, actual, {
      columnNamePolicy: 'exact',
      rowOrderPolicy: 'ordered',
      numericTolerance: null,
    });
    expect(res.match).toBe(false);
    expect(res.diffSummary?.orderMismatch).toBe(true);
  });

  it('supports numericTolerance for floating/decimal comparisons', () => {
    const expected = {
      columns: [col('AVG_DIEM', 'DECIMAL')],
      rows: [['70.00']],
    };
    const actual = {
      columns: [col('AVG_DIEM', 'DOUBLE')],
      rows: [[70.004]],
    };

    expect(
      compareResultSets(expected, actual, {
        columnNamePolicy: 'exact',
        rowOrderPolicy: 'unordered',
        numericTolerance: 0.01,
      }).match,
    ).toBe(true);

    expect(
      compareResultSets(expected, actual, {
        columnNamePolicy: 'exact',
        rowOrderPolicy: 'unordered',
        numericTolerance: 0.001,
      }).match,
    ).toBe(false);
  });

  it('validates Exam_Grade_easy metadata for A.2 sampleRows, B.2-B.7 testCaseIds, and B.8 untouched', () => {
    const questions = examGradeEasy as SqlDemoQuestion[];
    const byId = new Map(questions.map((q) => [q.id, q]));

    const a2 = byId.get('lab-ege-a2');
    expect(a2).toBeDefined();
    expect(a2!.schema.map((t) => t.sampleRows.length)).toEqual([8, 9, 6, 6]);

    for (const id of ['lab-ege-b2', 'lab-ege-b3', 'lab-ege-b4', 'lab-ege-b5', 'lab-ege-b6', 'lab-ege-b7']) {
      const q = byId.get(id);
      expect(q?.gradingMode).toBe('result_set');
      expect(q?.testCaseIds).toEqual([
        'tc-quanlydiem-full',
        'tc-quanlydiem-edge-v1',
        'tc-quanlydiem-tie-v1',
      ]);
    }

    expect(byId.get('lab-ege-b2')?.columnNamePolicy).toBe('ignore');
    expect(byId.get('lab-ege-b3')?.columnNamePolicy).toBe('ignore');
    expect(byId.get('lab-ege-b5')?.columnNamePolicy).toBe('ignore');
    expect(byId.get('lab-ege-b7')?.columnNamePolicy).toBe('ignore');
    expect(byId.get('lab-ege-b4')?.columnNamePolicy).toBe('case_insensitive');
    expect(byId.get('lab-ege-b6')?.columnNamePolicy).toBe('case_insensitive');

    const b8 = byId.get('lab-ege-b8');
    expect(b8?.gradingMode).toBe('behavior');
    expect(b8?.testCaseIds).toEqual(['tc-quanlydiem-full', 'tc-quanlydiem-b8-v1']);
  });
});
