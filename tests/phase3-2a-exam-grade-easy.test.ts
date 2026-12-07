import { describe, expect, it } from 'vitest';
import { DATASETS_BY_ID } from '../server/src/datasets/fixtureQlbd.ts';
import {
  ALL_VERIFIED_SQL_QUESTIONS,
  SQL_EXAM_SETS,
  resolveSandboxDatasetId,
} from '../src/lib/sqlExamSets.ts';

describe('Phase 3.2A — Exam_Grade_easy & QuanLyDiem dataset states', () => {
  it('registers all 4 QuanLyDiem dataset states in DATASETS_BY_ID', () => {
    const empty = DATASETS_BY_ID['quanlydiem-empty'];
    const schemaOnly = DATASETS_BY_ID['quanlydiem-schema-only'];
    const seededNoCheck = DATASETS_BY_ID['quanlydiem-seeded-no-check'];
    const full = DATASETS_BY_ID['quanlydiem-full'];

    expect(empty?.seedStatements).toHaveLength(0);
    expect(empty?.isTestFixture).toBe(false);

    expect(schemaOnly?.seedStatements).toHaveLength(4);
    expect(schemaOnly?.isTestFixture).toBe(false);

    expect(seededNoCheck?.seedStatements).toHaveLength(8);
    expect(seededNoCheck?.seedStatements[3]).not.toContain('CHECK');
    expect(seededNoCheck?.isTestFixture).toBe(false);

    expect(full?.seedStatements).toHaveLength(8);
    expect(full?.seedStatements[3]).toContain('CHECK (DIEM BETWEEN 0 AND 100)');
    expect(full?.isTestFixture).toBe(false);
  });

  it('loads all 10 verified Exam_Grade_easy questions in exact order alongside 2 fixture questions', () => {
    const examSet = SQL_EXAM_SETS.find((s) => s.id === 'exam-grade-easy');
    const fixtureSet = SQL_EXAM_SETS.find((s) => s.id === 'fixture-qlbd-demo');

    expect(examSet).toBeDefined();
    expect(examSet?.isTestFixture).toBe(false);
    expect(examSet?.questions).toHaveLength(10);
    expect(examSet?.questions.map((q) => q.section)).toEqual([
      'A.1',
      'A.2',
      'B.1',
      'B.2',
      'B.3',
      'B.4',
      'B.5',
      'B.6',
      'B.7',
      'B.8',
    ]);

    for (const q of examSet?.questions ?? []) {
      expect(q.verification.status).toBe('verified');
      expect(q.points).toBe(1);
      expect(q.source.isSynthetic).toBe(false);
      expect(q.referenceSolution.trim().length).toBeGreaterThan(0);
      expect(q.selfCheckRubric.length).toBeGreaterThan(0);
      expect(DATASETS_BY_ID[resolveSandboxDatasetId(q.datasetId)]).toBeDefined();
    }

    expect(fixtureSet?.isTestFixture).toBe(true);
    expect(fixtureSet?.questions).toHaveLength(2);
    expect(ALL_VERIFIED_SQL_QUESTIONS.length).toBeGreaterThanOrEqual(12);
  });
});
