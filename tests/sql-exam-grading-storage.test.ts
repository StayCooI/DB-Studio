import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { expect, it } from 'vitest';
import { SQL_EXAM_SETS } from '@/lib/sqlExamSets';
import { DbStudioDatabase } from '@/storage/db';
import { buildImportedExamSubmission, gradeExam } from '@/features/sql-mock-exam/examGrading';
import { getOrStoreMockSubmission, saveExamGradingResult, saveExamSelfAssessment } from '@/features/sql-mock-exam/examGradingStorage';
import { confirmSqlExamImport, getSqlExamSubmissionTarget, parseSqlExamSubmission } from '@/features/sql-mock-exam/sqlExamSubmission';
import { applySqlMockExamAction, createSqlMockExamSession } from '@/features/sql-mock-exam/sqlMockExam';

it('migrates Dexie v3, preserves drafts and restores original import and grading after reopen', async () => {
  const exam = SQL_EXAM_SETS.find(({ id }) => id === 'sample-qlbongda-exam')!;
  const name = `phase3b-grading-${crypto.randomUUID()}`;
  const legacy = new Dexie(name);
  legacy.version(3).stores({
    preferences: 'key', theoryDrafts: 'questionId, updatedAt, bookmarked', sqlDrafts: 'questionId, updatedAt',
    mistakeRecords: 'questionId, reviewStatus, lastWrongAt, questionType', mockExamSessions: 'sessionId, examId, status, startedAt',
    sqlMockExamSessions: 'sessionId, examSetId, status, startedAt', lessonProgress: 'articleId, markedReadAt',
  });
  const mock = createSqlMockExamSession(exam, { mode: 'open_book', durationMinutes: 30 });
  await legacy.table('sqlMockExamSessions').add(mock);
  await legacy.table('sqlDrafts').add({ questionId: exam.questions[0].id, code: 'practice', updatedAt: 1 });
  legacy.close();
  let db = new DbStudioDatabase(name);
  try {
    await expect(getOrStoreMockSubmission(mock.sessionId, exam, db)).rejects.toThrow(/khóa/i);
    expect(await db.sqlMockExamSessions.get(mock.sessionId)).toEqual(mock);
    expect(await db.sqlDrafts.count()).toBe(1);

    const target = getSqlExamSubmissionTarget(exam.id, exam.title, exam.questions);
    const original = `-- Question ${target.questions[0].label}\r\nSELECT 1;\r\n-- Question unused\r\nSELECT 2;`;
    const submission = buildImportedExamSubmission(confirmSqlExamImport(parseSqlExamSubmission(target, original, '00123.sql')), exam, original);
    await db.sqlExamSubmissions.add(submission);
    const save = async () => gradeExam(submission, {
      load: () => db.sqlExamGradingResults.get(submission.submissionId),
      save: (record) => saveExamGradingResult(record, db),
      grade: async () => { throw new Error('Runner offline'); },
    });
    const result = await save();

    db.close();
    db = new DbStudioDatabase(name);
    expect(await db.sqlExamSubmissions.get(submission.submissionId)).toEqual(submission);
    expect(await db.sqlExamGradingResults.get(submission.submissionId)).toEqual(result);
    expect(result.summary.counts).toMatchObject({ system_error: 1, unresolved: 7 });

    await db.sqlMockExamSessions.put(applySqlMockExamAction(mock, { type: 'submit' }));
    const locked = await getOrStoreMockSubmission(mock.sessionId, exam, db);
    expect(await getOrStoreMockSubmission(mock.sessionId, exam, db)).toEqual(locked);
    expect(await db.sqlDrafts.count()).toBe(1);
  } finally {
    await db.delete();
  }
});

it('keeps a Self-Check score saved during an active retry checkpoint', async () => {
  const exam = SQL_EXAM_SETS.find(({ id }) => id === 'sample-qlbongda-exam')!;
  const name = `phase3b-self-check-race-${crypto.randomUUID()}`;
  const storage = new DbStudioDatabase(name);
  try {
    const session = applySqlMockExamAction(createSqlMockExamSession(exam, { mode: 'open_book', durationMinutes: 30 }), { type: 'submit' });
    session.drafts[exam.questions[1].id] = 'SELECT 1;';
    await storage.sqlMockExamSessions.put(session);
    const base = await getOrStoreMockSubmission(session.sessionId, exam, storage);
    const submission = { ...base, questions: base.questions.slice(0, 2).map((question, index) => ({
      ...question, ...(index === 0 ? { assessment: 'self_check' as const } : {}),
    })) };
    await storage.sqlExamSubmissions.put(submission);
    const initial = await gradeExam(submission, {
      load: async () => undefined, save: async () => {},
      grade: async (question) => ({ grade: {
        questionId: question.questionId, maxPoints: question.maxPoints!, earnedPoints: 0, status: 'incorrect',
        passed: false, gradingMode: 'result_set', passedTestCases: 0, totalTestCases: 1,
        testCaseResults: [{ testCaseId: 'case', label: 'case', required: true, passed: false, status: 'wrong_result', durationMs: 1, message: 'Sai' }],
        summaryMessage: 'Sai', gradedAt: new Date(0).toISOString(),
      } }),
    });
    initial.questions[submission.questions[1].questionId] = { status: 'system_error', message: 'Retry needed' };
    await saveExamGradingResult(initial, storage);

    let signalStarted!: () => void;
    let finishGrade!: (value: { grade: NonNullable<typeof initial.questions[string]['grade']> }) => void;
    const started = new Promise<void>((resolve) => { signalStarted = resolve; });
    const retry = gradeExam(submission, {
      load: () => storage.sqlExamGradingResults.get(submission.submissionId),
      save: (record) => saveExamGradingResult(record, storage),
      grade: () => new Promise((resolve) => { finishGrade = resolve; signalStarted(); }),
    });
    await started;
    await saveExamSelfAssessment(submission.submissionId, submission.questions[0].questionId, 0.2, true, storage);
    finishGrade({ grade: {
      questionId: submission.questions[1].questionId, maxPoints: submission.questions[1].maxPoints!, earnedPoints: 0,
      status: 'incorrect', passed: false, gradingMode: 'result_set', passedTestCases: 0, totalTestCases: 1,
      testCaseResults: [{ testCaseId: 'case', label: 'case', required: true, passed: false, status: 'wrong_result', durationMs: 1, message: 'Sai' }],
      summaryMessage: 'Sai', gradedAt: new Date(0).toISOString(),
    } });
    await retry;

    const latest = await storage.sqlExamGradingResults.get(submission.submissionId);
    expect(latest?.questions[submission.questions[0].questionId].selfAssessment?.earnedPoints).toBe(0.2);
    expect(latest?.questions[submission.questions[1].questionId].status).toBe('graded');
  } finally {
    await storage.delete();
  }
});

it('stores a confirmed self-assessment in Dexie v4 and keeps it when a system error is retried', async () => {
  const exam = SQL_EXAM_SETS.find(({ id }) => id === 'sample-qlbongda-exam')!;
  const name = `phase3b-self-check-${crypto.randomUUID()}`;
  let storage = new DbStudioDatabase(name);
  try {
    const session = applySqlMockExamAction(createSqlMockExamSession(exam, { mode: 'open_book', durationMinutes: 30 }), { type: 'submit' });
    session.drafts[exam.questions[1].id] = 'SELECT 1;';
    await storage.sqlMockExamSessions.put(session);
    const normal = await getOrStoreMockSubmission(session.sessionId, exam, storage);
    const submission = { ...normal, questions: normal.questions.map((question, index) => index === 0
      ? { ...question, assessment: 'self_check' as const } : question) };
    await storage.sqlExamSubmissions.put(submission);
    let result = await gradeExam(submission, { load: async () => undefined, save: async () => {},
      grade: async (question) => { throw new Error(`Runner offline: ${question.questionId}`); } });
    await saveExamGradingResult(result, storage);
    await expect(saveExamSelfAssessment(submission.submissionId, submission.questions[0].questionId, 0.2, false, storage)).rejects.toThrow(/xác nhận/i);
    result = await saveExamSelfAssessment(submission.submissionId, submission.questions[0].questionId, 0.2, true, storage);
    storage.close();
    storage = new DbStudioDatabase(name);
    const restoredSubmission = await storage.sqlExamSubmissions.get(submission.submissionId);
    const restored = await storage.sqlExamGradingResults.get(submission.submissionId);
    expect(restored?.questions[submission.questions[0].questionId].selfAssessment?.earnedPoints).toBe(0.2);
    expect(restored?.questions[submission.questions[1].questionId].status).toBe('system_error');
    const retried = await gradeExam(restoredSubmission!, { load: async () => restored,
      save: async (record) => { await saveExamGradingResult(record, storage); },
      grade: async (question) => ({ grade: {
        questionId: question.questionId, maxPoints: question.maxPoints!, earnedPoints: 0, status: 'incorrect',
        passed: false, gradingMode: 'result_set', passedTestCases: 0, totalTestCases: 1,
        testCaseResults: [{ testCaseId: 'case', label: 'case', required: true, passed: false, status: 'wrong_result', durationMs: 1, message: 'Sai' }],
        summaryMessage: 'Sai', gradedAt: new Date(0).toISOString(),
      } }),
    });
    expect(retried.questions[submission.questions[0].questionId].selfAssessment?.earnedPoints).toBe(0.2);
  } finally {
    await storage.delete();
  }
});
