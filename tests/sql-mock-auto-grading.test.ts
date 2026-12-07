import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import { SQL_EXAM_SETS } from '@/lib/sqlExamSets';
import { DbStudioDatabase } from '@/storage/db';
import {
  gradeExam,
  type ExamSubmission,
  type ExamSubmissionQuestion,
} from '@/features/sql-mock-exam/examGrading';
import {
  getOrStoreMockSubmission,
  saveExamGradingResult,
} from '@/features/sql-mock-exam/examGradingStorage';
import {
  applySqlMockExamAction,
  createSqlMockExamSession,
} from '@/features/sql-mock-exam/sqlMockExam';

it('auto-grades a submitted SQL mock exam idempotently without duplicate grader runs', async () => {
  const exam = SQL_EXAM_SETS.find(({ id }) => id === 'sample-qlbongda-exam')!;
  const db = new DbStudioDatabase(`wave2-sql-auto-grade-${crypto.randomUUID()}`);

  try {
    let session = createSqlMockExamSession(exam, { mode: 'open_book', durationMinutes: 45 });
    const q0 = exam.questions[0].id;
    const q1 = exam.questions[1].id;
    session = applySqlMockExamAction(session, { type: 'draft', questionId: q0, sql: 'SELECT 1;' });
    session = applySqlMockExamAction(session, { type: 'draft', questionId: q1, sql: 'SELECT 2;' });
    session = applySqlMockExamAction(session, { type: 'submit' });
    await db.sqlMockExamSessions.put(session);

    const baseSub = await getOrStoreMockSubmission(session.sessionId, exam, db);
    const secondReadSub = await getOrStoreMockSubmission(session.sessionId, exam, db);
    expect(secondReadSub).toEqual(baseSub);

    const submission: ExamSubmission = {
      ...baseSub,
      questions: baseSub.questions.slice(0, 2).map((q) => ({
        ...q,
        assessment: 'automatic' as const,
        maxPoints: q.maxPoints ?? 1,
      })),
      examMaximum: 2,
    };
    await db.sqlExamSubmissions.put(submission);

    let gradeCalls = 0;
    const ports = {
      load: () => db.sqlExamGradingResults.get(submission.submissionId),
      save: (record: Parameters<typeof saveExamGradingResult>[0]) => saveExamGradingResult(record, db),
      grade: async (question: ExamSubmissionQuestion) => {
        gradeCalls += 1;
        return {
          grade: {
            questionId: question.questionId,
            gradingMode: 'result_set' as const,
            status: 'correct' as const,
            passed: true,
            earnedPoints: question.maxPoints!,
            maxPoints: question.maxPoints!,
            passedTestCases: 1,
            totalTestCases: 1,
            testCaseResults: [
              {
                testCaseId: 'tc-1',
                label: 'Kiểm thử chuẩn',
                required: true,
                passed: true,
                status: 'passed' as const,
                durationMs: 3,
                message: 'Đạt',
              },
            ],
            summaryMessage: 'Chính xác',
            gradedAt: new Date(0).toISOString(),
          },
        };
      },
    };

    const first = await gradeExam(submission, ports);
    expect(gradeCalls).toBe(2);
    expect(first.summary.status).toBe('complete');
    expect(first.summary.finalScore).toBe(2);

    const second = await gradeExam(submission, ports);
    expect(gradeCalls).toBe(2);
    expect(second.summary.finalScore).toBe(2);
  } finally {
    await db.delete();
  }
});

it('records MySQL infrastructure errors as system_error rather than wrong answers and retries only failed items', async () => {
  const exam = SQL_EXAM_SETS.find(({ id }) => id === 'sample-qlbongda-exam')!;
  const db = new DbStudioDatabase(`wave2-sql-sys-err-${crypto.randomUUID()}`);

  try {
    let session = createSqlMockExamSession(exam, { mode: 'open_book', durationMinutes: 45 });
    const q0 = exam.questions[0].id;
    const q1 = exam.questions[1].id;
    session = applySqlMockExamAction(session, { type: 'draft', questionId: q0, sql: 'SELECT 1;' });
    session = applySqlMockExamAction(session, { type: 'draft', questionId: q1, sql: 'SELECT 2;' });
    session = applySqlMockExamAction(session, { type: 'submit' });
    await db.sqlMockExamSessions.put(session);

    const baseSub = await getOrStoreMockSubmission(session.sessionId, exam, db);
    const submission: ExamSubmission = {
      ...baseSub,
      questions: baseSub.questions.slice(0, 2).map((q) => ({
        ...q,
        assessment: 'automatic' as const,
        maxPoints: q.maxPoints ?? 1,
      })),
      examMaximum: 2,
    };
    await db.sqlExamSubmissions.put(submission);

    let failSecond = true;
    const invokedIds: string[] = [];
    const ports = {
      load: () => db.sqlExamGradingResults.get(submission.submissionId),
      save: (record: Parameters<typeof saveExamGradingResult>[0]) => saveExamGradingResult(record, db),
      grade: async (question: ExamSubmissionQuestion) => {
        invokedIds.push(question.questionId);
        if (question.questionId === q1 && failSecond) {
          return {
            infrastructureError: 'MySQL sandbox unavailable',
            grade: {
              questionId: question.questionId,
              gradingMode: 'result_set' as const,
              status: 'grader_error' as const,
              passed: false,
              earnedPoints: 0,
              maxPoints: question.maxPoints!,
              passedTestCases: 0,
              totalTestCases: 1,
              testCaseResults: [],
              summaryMessage: 'Runner unavailable',
              gradedAt: new Date(0).toISOString(),
            },
          };
        }
        return {
          grade: {
            questionId: question.questionId,
            gradingMode: 'result_set' as const,
            status: 'correct' as const,
            passed: true,
            earnedPoints: question.maxPoints!,
            maxPoints: question.maxPoints!,
            passedTestCases: 1,
            totalTestCases: 1,
            testCaseResults: [
              {
                testCaseId: 'tc-1',
                label: 'Kiểm thử chuẩn',
                required: true,
                passed: true,
                status: 'passed' as const,
                durationMs: 2,
                message: 'Đạt',
              },
            ],
            summaryMessage: 'Chính xác',
            gradedAt: new Date(0).toISOString(),
          },
        };
      },
    };

    const partial = await gradeExam(submission, ports);
    expect(invokedIds).toEqual([q0, q1]);
    expect(partial.questions[q0].status).toBe('graded');
    expect(partial.questions[q1].status).toBe('system_error');
    expect(partial.summary.counts.system_error).toBe(1);
    expect(partial.summary.confirmedLost).toBe(0);

    failSecond = false;
    invokedIds.length = 0;
    const retried = await gradeExam(submission, ports);
    expect(invokedIds).toEqual([q1]);
    expect(retried.questions[q1].status).toBe('graded');
    expect(retried.summary.counts.system_error).toBe(0);
    expect(retried.summary.finalScore).toBe(2);
  } finally {
    await db.delete();
  }
});

it('preserves pre-existing legacy submitted SQL sessions while building submission safely', async () => {
  const exam = SQL_EXAM_SETS.find(({ id }) => id === 'sample-qlbongda-exam')!;
  const db = new DbStudioDatabase(`wave2-sql-legacy-preserve-${crypto.randomUUID()}`);

  try {
    const legacySubmitted = applySqlMockExamAction(
      {
        ...createSqlMockExamSession(exam, { mode: 'closed_book', durationMinutes: 45 }),
        drafts: { [exam.questions[0].id]: 'SELECT 10;' },
      },
      { type: 'submit' },
    );
    await db.sqlMockExamSessions.put(legacySubmitted);

    const prepared = await getOrStoreMockSubmission(legacySubmitted.sessionId, exam, db);
    const reloadedSession = await db.sqlMockExamSessions.get(legacySubmitted.sessionId);
    expect(reloadedSession).toEqual(legacySubmitted);
    expect(prepared.submissionId).toBe(legacySubmitted.sessionId);
    expect(prepared.questions[0].sql).toBe('SELECT 10;');
  } finally {
    await db.delete();
  }
});
