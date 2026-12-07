import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type { DerivedSchemaSummary, GradeSqlResponse } from '../shared/sqlLabContract';
import { SQL_EXAM_SETS } from '@/lib/sqlExamSets';
import { DbStudioDatabase } from '@/storage/db';
import {
  applySelfAssessment,
  buildMockExamSubmission,
  gradeExam,
  matchesExamQuestionFilter,
  type ExamGradingResult,
} from '@/features/sql-mock-exam/examGrading';
import {
  getOrStoreMockSubmission,
  saveExamGradingResult,
} from '@/features/sql-mock-exam/examGradingStorage';
import {
  applySqlMockExamAction,
  createSqlMockExamSession,
} from '@/features/sql-mock-exam/sqlMockExam';

function makeSchemaGrade(
  questionId: string,
  passed: boolean,
  derivedSchemaSummary?: DerivedSchemaSummary,
): GradeSqlResponse {
  return {
    questionId,
    gradingMode: 'schema',
    status: passed ? 'correct' : 'incorrect',
    passed,
    earnedPoints: passed ? 1 : 0,
    maxPoints: 1,
    passedTestCases: passed ? 3 : 1,
    totalTestCases: 3,
    testCaseResults: [
      {
        testCaseId: 'tc-schema-tables',
        label: 'Đủ 4 bảng, cột và kiểu dữ liệu',
        required: true,
        passed: true,
        status: 'passed',
        durationMs: 12,
        message: 'Đủ 4 bảng hợp lệ.',
      },
      {
        testCaseId: 'tc-schema-pks',
        label: 'Khóa chính đúng theo thiết kế',
        required: true,
        passed,
        status: passed ? 'passed' : 'wrong_result',
        durationMs: 0,
        message: passed ? 'Tất cả PK hợp lệ.' : 'Thiếu khóa chính CTHOADON(SOHD, MASACH).',
      },
      {
        testCaseId: 'tc-schema-fks',
        label: 'Khóa ngoại đúng bảng và cột tham chiếu',
        required: true,
        passed,
        status: passed ? 'passed' : 'wrong_result',
        durationMs: 0,
        message: passed ? 'Tất cả FK hợp lệ.' : 'Thiếu FK CTHOADON.MASACH -> SACH.MASACH.',
      },
    ],
    summaryMessage: passed
      ? 'Chính xác! Cấu trúc 4 bảng, PK và FK đều hợp lệ trên MySQL 8.4.'
      : 'Chưa đạt: cấu trúc bảng, khóa chính hoặc khóa ngoại còn thiếu/sai.',
    gradedAt: new Date(0).toISOString(),
    ...(derivedSchemaSummary ? { derivedSchemaSummary } : {}),
  };
}

describe('WP2 — Mixed question grading, undetermined points & Mistake Notebook integrity', () => {
  it('marks valid SQL on QLNhaSach 20252 Q1 as mixed_sql_passed without hiding MySQL pass or inventing split weights', async () => {
    const exam = SQL_EXAM_SETS.find(({ id }) => id === 'qlnhasach-20252')!;
    const db = new DbStudioDatabase(`wp2-qlns-pass-${crypto.randomUUID()}`);

    try {
      let session = createSqlMockExamSession(exam, { mode: 'open_book', durationMinutes: 60 });
      session = applySqlMockExamAction(session, {
        type: 'draft',
        questionId: 'qlns-20252-q1',
        sql: 'CREATE TABLE SACH(MASACH VARCHAR(10) PRIMARY KEY);',
      });
      session = applySqlMockExamAction(session, { type: 'submit' });
      await db.sqlMockExamSessions.put(session);

      const submission = await getOrStoreMockSubmission(session.sessionId, exam, db);
      const result = await gradeExam(submission, {
        load: () => db.sqlExamGradingResults.get(submission.submissionId),
        save: (rec) => saveExamGradingResult(rec, db),
        grade: async (q) => ({
          grade: makeSchemaGrade(
            q.questionId,
            true,
            q.questionId === 'qlns-20252-q1'
              ? {
                  tables: [{ name: 'SACH', columns: ['MASACH VARCHAR(10)'], primaryKey: ['MASACH'] }],
                  relationships: [{ fromTable: 'HOADON', fromColumn: 'MADG', toTable: 'DOCGIA', toColumn: 'MADG' }],
                }
              : undefined,
          ),
        }),
      });

      const q1 = result.questions['qlns-20252-q1'];
      expect(q1.status).toBe('mixed_sql_passed');
      expect(q1.grade?.passed).toBe(true);
      expect(q1.grade?.derivedSchemaSummary?.relationships).toHaveLength(1);
      // Undivided combined points must stay out of confirmedEarned
      expect(result.summary.counts.mixed_sql_passed).toBe(1);
      expect(result.summary.selfCheckMaximum).toBe(1);
      expect(result.summary.confirmedEarned).toBe(0);
      expect(result.summary.finalScore).toBeNull();
      // Passing SQL on mixed question must NOT write a mistake record
      expect(await db.mistakeRecords.get('qlns-20252-q1')).toBeUndefined();
      expect(matchesExamQuestionFilter('lost', submission.questions[0], q1)).toBe(false);
      expect(matchesExamQuestionFilter('action', submission.questions[0], q1)).toBe(true);
    } finally {
      await db.delete();
    }
  });

  it('marks failing SQL on DangKyHoc 20242 A.1 as mixed_sql_failed and records mistake idempotently across retries', async () => {
    const exam = SQL_EXAM_SETS.find(({ id }) => id === 'dangkyhoc-20242')!;
    const db = new DbStudioDatabase(`wp2-dkh-fail-${crypto.randomUUID()}`);

    try {
      let session = createSqlMockExamSession(exam, { mode: 'open_book', durationMinutes: 60 });
      session = applySqlMockExamAction(session, {
        type: 'draft',
        questionId: 'dkh-20242-a1',
        sql: 'CREATE TABLE HOCPHAN(MAHP VARCHAR(10));',
      });
      session = applySqlMockExamAction(session, {
        type: 'draft',
        questionId: 'dkh-20242-b2',
        sql: 'SELECT 1;',
      });
      session = applySqlMockExamAction(session, { type: 'submit' });
      await db.sqlMockExamSessions.put(session);

      const submission = await getOrStoreMockSubmission(session.sessionId, exam, db);
      await gradeExam(submission, {
        load: () => db.sqlExamGradingResults.get(submission.submissionId),
        save: (rec) => saveExamGradingResult(rec, db),
        grade: async (q) => {
          if (q.questionId === 'dkh-20242-a1') {
            return { grade: makeSchemaGrade(q.questionId, false) };
          }
          throw new Error('Runner disconnected');
        },
      });

      const firstRec = await db.mistakeRecords.get('dkh-20242-a1');
      expect(firstRec).toBeDefined();
      expect(firstRec?.wrongCount).toBe(1);
      // Infrastructure error must NEVER enter Mistake Notebook
      expect(await db.mistakeRecords.get('dkh-20242-b2')).toBeUndefined();

      // Retry unfinished item -> dkh-20242-a1 mistake count must NOT duplicate
      const retried = await gradeExam(submission, {
        load: () => db.sqlExamGradingResults.get(submission.submissionId),
        save: (rec) => saveExamGradingResult(rec, db),
        grade: async (q) => ({ grade: makeSchemaGrade(q.questionId, true) }),
      });

      const afterRetryRec = await db.mistakeRecords.get('dkh-20242-a1');
      expect(afterRetryRec?.wrongCount).toBe(1);
      expect(retried.questions['dkh-20242-a1'].status).toBe('mixed_sql_failed');
      expect(retried.questions['dkh-20242-a2'].status).toBe('unanswered');
      expect(retried.summary.counts.mixed_sql_failed).toBe(1);
      expect(matchesExamQuestionFilter('lost', submission.questions[0], retried.questions['dkh-20242-a1'])).toBe(true);
    } finally {
      await db.delete();
    }
  });

  it('marks blank mixed question as unanswered and preserves grading revisions on explicit regrade', async () => {
    const exam = SQL_EXAM_SETS.find(({ id }) => id === 'qlnhasach-20252')!;
    let session = createSqlMockExamSession(exam, { mode: 'open_book', durationMinutes: 60 });
    session = applySqlMockExamAction(session, { type: 'submit' });
    const submission = buildMockExamSubmission(session, exam);

    let saved: ExamGradingResult | undefined;
    const ports = {
      load: async () => saved,
      save: async (rec: ExamGradingResult) => {
        saved = structuredClone(rec);
      },
      grade: async (q: typeof submission.questions[number]) => ({ grade: makeSchemaGrade(q.questionId, true) }),
    };

    const initial = await gradeExam(submission, ports);
    expect(initial.questions['qlns-20252-q1'].status).toBe('unanswered');
    expect(initial.summary.counts.unanswered).toBe(10);

    // Explicit regrade saves prior result in gradingRevisions without overwriting silently
    const subWithSql = {
      ...submission,
      questions: submission.questions.map((q) =>
        q.questionId === 'qlns-20252-q1'
          ? { ...q, sql: 'CREATE TABLE SACH(MASACH VARCHAR(10));', mapping: 'mapped' as const }
          : q,
      ),
    };
    const regraded = await gradeExam(subWithSql, ports, { regradeWithRevision: true });
    expect(regraded.gradingRevisions).toHaveLength(1);
    expect(regraded.gradingRevisions?.[0].questions['qlns-20252-q1'].status).toBe('unanswered');
    expect(regraded.questions['qlns-20252-q1'].status).toBe('mixed_sql_passed');

    const assessed = applySelfAssessment(subWithSql, regraded, 'qlns-20252-q1', 0.8);
    expect(assessed.summary.selfCheckEarned).toBe(0.8);
    expect(assessed.summary.confirmedEarned).toBe(0);
  });
});
