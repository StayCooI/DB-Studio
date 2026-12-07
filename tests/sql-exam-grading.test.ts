import { describe, expect, it } from 'vitest';
import type { GradeSqlResponse } from '../shared/sqlLabContract';
import { SQL_EXAM_SETS } from '@/lib/sqlExamSets';
import { applySqlMockExamAction, createSqlMockExamSession } from '@/features/sql-mock-exam/sqlMockExam';
import { confirmSqlExamImport, getSqlExamSubmissionTarget, parseSqlExamSubmission } from '@/features/sql-mock-exam/sqlExamSubmission';
import {
  buildImportedExamSubmission, buildMockExamSubmission, gradeExam, matchesExamQuestionFilter, parseSelfAssessmentScore, summarizeExam,
  applySelfAssessment, buildLearningRecommendations, type ExamGradingResult, type ExamSubmission,
} from '@/features/sql-mock-exam/examGrading';

const exam = SQL_EXAM_SETS.find(({ id }) => id === 'sample-qlbongda-exam')!;
const mock = createSqlMockExamSession(exam, { mode: 'open_book', durationMinutes: 30 });
const question = exam.questions[2];

function grade(questionId: string, maxPoints: number, earnedPoints: number): GradeSqlResponse {
  return {
    questionId, maxPoints, earnedPoints, status: earnedPoints === maxPoints ? 'correct' : 'incorrect',
    passed: earnedPoints === maxPoints, gradingMode: 'result_set', passedTestCases: 1, totalTestCases: 1,
    testCaseResults: [{ testCaseId: 'case', label: 'Fixture', required: true, passed: true, status: 'passed', durationMs: 1, message: 'OK' }],
    summaryMessage: 'Feedback', gradedAt: new Date(0).toISOString(),
  };
}

describe('full SQL exam grading', () => {
  it('uses the original non-ten scale and decimal partial credit without drift', () => {
    const original = buildMockExamSubmission(applySqlMockExamAction(mock, { type: 'submit' }), exam);
    const submission = { ...original, questions: original.questions.map((question, index) => index === 0
      ? { ...question, assessment: 'self_check' as const } : question) };
    const results = Object.fromEntries(submission.questions.map(({ questionId, maxPoints }) =>
      [questionId, { status: 'graded' as const, grade: grade(questionId, maxPoints!, maxPoints!) }]));
    results[question.id] = { status: 'graded', grade: grade(question.id, 0.5, 0.15) };
    results[exam.questions[3].id] = { status: 'graded', grade: grade(exam.questions[3].id, 0.5, 0.1) };
    expect(summarizeExam(submission, results)).toMatchObject({
      examMaximum: 7, confirmedEarned: 6.25, confirmedLost: 0.75, status: 'complete', finalScore: 6.25,
    });
  });

  it('keeps pending, unresolved, Self-Check, system errors and true blanks distinct', async () => {
    const base = buildMockExamSubmission(applySqlMockExamAction(mock, { type: 'submit' }), exam);
    const submission: ExamSubmission = {
      ...base, examMaximum: 3.5, questions: [
        { ...base.questions[0], maxPoints: 0, sql: 'SELECT 1', mapping: 'mapped' },
        { ...base.questions[1], maxPoints: 1, sql: '-- chỉ comment' },
        { ...base.questions[2], maxPoints: 0.5, mapping: 'unresolved' },
        { ...base.questions[3], maxPoints: 1, assessment: 'self_check' },
        { ...base.questions[4], maxPoints: 1, sql: 'SELECT 1', mapping: 'mapped' },
      ],
    };
    let saved: ExamGradingResult | undefined;
    const ports = {
      load: async () => saved,
      save: async (result: ExamGradingResult) => { saved = structuredClone(result); },
      grade: async (q: ExamSubmission['questions'][number]) => {
        if (q.maxPoints === 1) throw new Error('Runner offline');
        return { grade: grade(q.questionId, 0, 0) };
      },
    };
    expect(summarizeExam(submission, {}).counts.pending).toBe(5);
    const result = await gradeExam(submission, ports);
    expect(result.summary).toMatchObject({
      finalScore: null, confirmedLost: 1, unresolvedMaximum: 0.5, selfCheckMaximum: 1, systemErrorMaximum: 1,
      counts: { graded: 1, unanswered: 1, self_check: 1, unresolved: 1, system_error: 1, pending: 0 },
    });
    const retry = await gradeExam(submission, {
      ...ports,
      grade: async (q) => {
        expect(q.questionId).toBe(submission.questions[4].questionId);
        return { grade: grade(q.questionId, 1, 0.2) };
      },
    });
    expect(retry.summary).toMatchObject({ confirmedEarned: 0.2, confirmedLost: 1.8, systemErrorMaximum: 0 });
    expect(retry.questions[submission.questions[0].questionId]).toEqual(result.questions[submission.questions[0].questionId]);
  });

  it('filters evaluated Self-Checks as lost points and excludes them from action items', () => {
    const question = { ...buildMockExamSubmission(applySqlMockExamAction(mock, { type: 'submit' }), exam).questions[0], maxPoints: 1 };
    const evaluated = { status: 'self_check' as const, selfAssessment: { earnedPoints: 0.5, assessedAt: 1 } };
    const notEvaluated = { status: 'self_check' as const };
    expect(matchesExamQuestionFilter('lost', question, evaluated)).toBe(true);
    expect(matchesExamQuestionFilter('action', question, evaluated)).toBe(false);
    expect(matchesExamQuestionFilter('lost', question, notEvaluated)).toBe(false);
    expect(matchesExamQuestionFilter('action', question, notEvaluated)).toBe(true);
    expect(matchesExamQuestionFilter('action', question, undefined)).toBe(true);
    expect(matchesExamQuestionFilter('action', question, { status: 'unresolved' })).toBe(true);
    expect(matchesExamQuestionFilter('action', question, { status: 'system_error' })).toBe(true);
  });

  it('rejects empty Self-Check scores while accepting an explicit zero', () => {
    expect(parseSelfAssessmentScore('', 1)).toBeNull();
    expect(parseSelfAssessmentScore('   ', 1)).toBeNull();
    expect(parseSelfAssessmentScore(undefined, 1)).toBeNull();
    expect(parseSelfAssessmentScore('0', 1)).toBe(0);
    expect(parseSelfAssessmentScore('1.25', 1.25)).toBe(1.25);
    expect(parseSelfAssessmentScore('1.26', 1.25)).toBeNull();
  });

  it('rejects active sessions and ignores grade metadata claimed by an import', () => {
    expect(() => buildMockExamSubmission(mock, exam)).toThrow(/khóa/i);
    const target = getSqlExamSubmissionTarget(exam.id, exam.title, exam.questions);
    const raw = '-- Question ' + target.questions[2].label + '\nSELECT 1;\n-- Question unknown\nSELECT 2;';
    const imported = confirmSqlExamImport(parseSqlExamSubmission(target, raw, '000123.sql'));
    imported.answers[2].datasetId = 'untrusted';
    const result = buildImportedExamSubmission(imported, exam, raw);
    expect(result.studentId).toBe('000123');
    expect(result.questions[2]).toMatchObject({ sql: 'SELECT 1;', datasetId: question.datasetId, maxPoints: 0.5 });
    expect(result.questions[0].mapping).toBe('unresolved');
    expect(result.imported?.originalSql).toBe(raw);
  });

  it('preserves the automated test result for a mixed question with an unallocated manual share', async () => {
    const mixed = SQL_EXAM_SETS.find(({ id }) => id === 'exam-grade-easy')!;
    const active = createSqlMockExamSession(mixed, { mode: 'open_book', durationMinutes: 30 });
    const closed = applySqlMockExamAction(active, { type: 'submit' });
    const mixedId = 'lab-ege-a1';
    closed.drafts[mixedId] = 'CREATE TABLE T(id INT);';
    const submission = buildMockExamSubmission(closed, mixed);
    const automated = grade(mixedId, 1, 1);
    const result = await gradeExam(submission, {
      load: async () => undefined,
      save: async () => {},
      grade: async ({ questionId }) => {
        expect(questionId).toBe(mixedId);
        return { grade: automated };
      },
    });
    expect(result.questions[mixedId]).toMatchObject({ status: 'mixed_sql_passed', grade: automated });
    expect(result.summary).toMatchObject({
      confirmedEarned: 0,
      confirmedLost: 9,
      selfCheckMaximum: 1,
      finalScore: null,
      counts: { mixed_sql_passed: 1 },
    });
  });

  it('keeps Self-Check unscored and combines confirmed self-assessment once', async () => {
    const original = buildMockExamSubmission(applySqlMockExamAction(mock, { type: 'submit' }), exam);
    const submission = { ...original, questions: original.questions.map((question, index) => index === 0
      ? { ...question, assessment: 'self_check' as const } : question) };
    const selfQuestion = submission.questions[0];
    const results: ExamGradingResult['questions'] = Object.fromEntries(submission.questions.map(({ questionId }) =>
      [questionId, { status: 'unanswered' as const }]));
    results[selfQuestion.questionId] = { status: 'self_check' as const };
    const before = summarizeExam(submission, results);
    expect(before.status).toBe('incomplete');
    expect(before.finalScore).toBeNull();
    expect(() => applySelfAssessment(submission, { submissionId: submission.submissionId, questions: results,
      summary: before, updatedAt: 1 }, selfQuestion.questionId, -0.1)).toThrow();
    expect(() => applySelfAssessment(submission, { submissionId: submission.submissionId, questions: results,
      summary: before, updatedAt: 1 }, selfQuestion.questionId, selfQuestion.maxPoints! + 1)).toThrow();
    expect(() => applySelfAssessment(submission, { submissionId: submission.submissionId, questions: results,
      summary: before, updatedAt: 1 }, selfQuestion.questionId, Number.NaN)).toThrow();
    const assessed = applySelfAssessment(submission, { submissionId: submission.submissionId, questions: results,
      summary: before, updatedAt: 1 }, selfQuestion.questionId, 0.25);
    expect(assessed.questions[selfQuestion.questionId].selfAssessment?.earnedPoints).toBe(0.25);
    expect(assessed.summary).toMatchObject({ selfCheckEarned: 0.25, status: 'complete' });
    expect(assessed.summary.finalScore).toBe(0.25);
  });

  it('does not add a mixed-question SQL grade on top of its self-assessed score', async () => {
    const mixed = SQL_EXAM_SETS.find(({ id }) => id === 'exam-grade-easy')!;
    const session = applySqlMockExamAction(createSqlMockExamSession(mixed, { mode: 'open_book', durationMinutes: 30 }), { type: 'submit' });
    session.drafts['lab-ege-a1'] = 'CREATE TABLE T(id INT);';
    const submission = buildMockExamSubmission(session, mixed);
    const initial = await gradeExam(submission, {
      load: async () => undefined, save: async () => {}, grade: async () => ({ grade: grade('lab-ege-a1', 1, 0.7) }),
    });
    expect(initial.summary.confirmedEarned).toBe(0);
    expect(initial.questions['lab-ege-a1'].grade?.earnedPoints).toBe(0.7);
    const assessed = applySelfAssessment(submission, initial, 'lab-ege-a1', 0.4);
    expect(assessed.summary.finalScore).toBe(0.4);
    expect(assessed.summary.confirmedEarned).toBe(0);
    expect(assessed.summary.selfCheckEarned).toBe(0.4);
  });

  it('retains self-assessment across reload and system-error retry', async () => {
    const original = buildMockExamSubmission(applySqlMockExamAction(mock, { type: 'submit' }), exam);
    const closedSession = applySqlMockExamAction(mock, { type: 'submit' });
    closedSession.drafts[original.questions[0].questionId] = 'SELECT 1;';
    const submitted = buildMockExamSubmission(closedSession, exam);
    const base = { ...submitted, questions: submitted.questions.map((question, index) => index === 1
      ? { ...question, assessment: 'self_check' as const } : question) };
    const q = base.questions[1];
    let saved: ExamGradingResult | undefined;
    const ports = { load: async () => saved, save: async (value: ExamGradingResult) => { saved = structuredClone(value); },
      grade: async () => { throw new Error('Runner offline'); } };
    const initial = await gradeExam(base, ports);
    saved = applySelfAssessment(base, initial, q.questionId, 0.3);
    const reloaded = structuredClone(saved);
    const retried = await gradeExam(base, { ...ports, load: async () => reloaded,
      grade: async (question) => ({ grade: grade(question.questionId, question.maxPoints!, 0) }) });
    expect(retried.questions[q.questionId].selfAssessment?.earnedPoints).toBe(0.3);
  });

  it('deduplicates lesson patterns and excludes system errors from learning recommendations', () => {
    const submission = buildMockExamSubmission(applySqlMockExamAction(mock, { type: 'submit' }), exam);
    const questions = submission.questions.map((question, index) => ({
      ...question, patternIds: index < 2 ? ['group-by', 'group-by', 'join'] : [],
    }));
    const candidate = questions[0];
    const error = questions[1];
    const tailored = { ...submission, questions };
    const recommendations = buildLearningRecommendations(tailored, {
      [candidate.questionId]: { status: 'unanswered' },
      [error.questionId]: { status: 'system_error' },
    });
    expect(recommendations).toEqual([
      { patternId: 'group-by', questionIds: [candidate.questionId] },
      { patternId: 'join', questionIds: [candidate.questionId] },
    ]);
  });

});
