import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ExamGradeQuestionResponse, SessionResponse } from '../../shared/sqlLabContract.ts';
import { SQL_EXAM_SETS } from '../../src/lib/sqlExamSets';
import {
  buildImportedExamSubmission, buildMockExamSubmission, gradeExam, type ExamGradingResult, type ExamSubmission,
} from '../../src/features/sql-mock-exam/examGrading';
import {
  confirmSqlExamImport, getSqlExamSubmissionTarget, parseSqlExamSubmission,
} from '../../src/features/sql-mock-exam/sqlExamSubmission';
import { applySqlMockExamAction, createSqlMockExamSession } from '../../src/features/sql-mock-exam/sqlMockExam';
import { loadServerConfig } from '../src/config.ts';
import { getGradableQuestion } from '../src/grading/gradingQuestionBank.ts';
import { buildSqlRunnerApp } from '../src/http/app.ts';
import { MysqlConnectionManager } from '../src/mysql/connectionManager.ts';
import { SandboxRegistry } from '../src/sandbox/sandboxRegistry.ts';

const findSet = (id: string) => SQL_EXAM_SETS.find((set) => set.id === id)!;
const ref = (id: string) => getGradableQuestion(id)!.referenceSolution;
const sample = findSet('sample-qlbongda-exam');

describe('Full Exam Grading with MySQL 8.4.11', () => {
  const config = loadServerConfig({ SANDBOX_MAX_CONCURRENT: '3' });
  const mysql = new MysqlConnectionManager(config);
  const registry = new SandboxRegistry(config, mysql);
  const app = buildSqlRunnerApp({ config, sandboxRegistry: registry, connectionManager: mysql });
  const origin = 'http://127.0.0.1:5173';
  let token: string;

  beforeAll(async () => {
    const health = await mysql.checkHealth();
    expect(health.available).toBe(true);
    expect(health.version).toBe('8.4.11');
    const session = await app.inject({
      method: 'POST', url: '/api/v1/session',
      headers: { host: '127.0.0.1', origin, 'x-dbstudio-client': 'db-studio-web' }, payload: {},
    });
    expect(session.statusCode).toBe(200);
    token = session.json<SessionResponse>().sessionToken;
  });

  afterAll(async () => {
    await app.close();
    await registry.destroyAllSandboxes();
  });

  function post(url: string, payload: object) {
    return app.inject({ method: 'POST', url, headers: { host: '127.0.0.1', origin, 'x-dbstudio-session': token }, payload });
  }

  function gradePath(submission: ExamSubmission) {
    const prefix = submission.source === 'mock_exam' ? 'mock-exams' : 'exam-grading';
    return `/api/v1/${prefix}/${submission.submissionId}/grade`;
  }

  async function gradeAll(submission: ExamSubmission) {
    let result: ExamGradingResult | undefined;
    return gradeExam(submission, {
      load: async () => result,
      save: async (record) => { result = record; },
      grade: async ({ questionId, datasetId, maxPoints }, sql) => {
        const response = await post(gradePath(submission), { questionId, datasetId, maxPoints, sql });
        if (response.statusCode !== 200) throw new Error(response.json().error.message);
        return response.json<ExamGradeQuestionResponse>();
      },
    });
  }

  it('grades all eight original exam questions on fresh fixtures and keeps the seven-point scale', async () => {
    const mock = createSqlMockExamSession(sample, { mode: 'open_book', durationMinutes: 30 });
    mock.drafts = Object.fromEntries(sample.questions.map(({ id }) => [id, ref(id)]));
    const closed = applySqlMockExamAction(mock, { type: 'submit' });
    const submission = buildMockExamSubmission(closed, sample);
    const m = `/api/v1/mock-exams/${mock.sessionId}`;
    const datasetId = 'qlbongda-exam-synthetic';
    const env = await post(`${m}/sandboxes/${datasetId}`, { deadlineAt: mock.deadlineAt });
    expect(env.statusCode).toBe(201);
    const sandboxId = env.json().sandboxId;
    const mutation = await post(`${m}/sandboxes/${datasetId}/execute`, { sandboxId, sql: 'DELETE FROM PENELTY;' });
    expect(mutation.json().result.kind).toBe('statement_result');
    expect(mutation.json().result.affectedRows).toBeGreaterThan(0);

    const question = submission.questions[2];
    const payload = { questionId: question.questionId, sql: question.sql, datasetId: question.datasetId, maxPoints: question.maxPoints };
    expect((await post(gradePath(submission), payload)).statusCode).toBe(409);
    // Close is the barrier between the mutated exam environment and grading.
    const closing = post(`${m}/close`, { deadlineAt: mock.deadlineAt });
    expect((await closing).statusCode).toBe(204);
    expect(registry.getActiveCount()).toBe(0);
    const staleMetadata = await post(gradePath(submission), { ...payload, maxPoints: 10 });
    expect(staleMetadata.statusCode).toBe(409);
    expect(staleMetadata.json().error.code).toBe('EXAM_QUESTION_METADATA_MISMATCH');
    const result = await gradeAll(submission);
    expect(Object.entries(result.questions).filter(([, q]) => !q.grade?.passed)).toEqual([]);
    expect(result.summary).toMatchObject({ status: 'complete', finalScore: 7, confirmedLost: 0 });
    expect(registry.getActiveCount()).toBe(0);
  }, 90_000);

  it('grades imported answers with inherited DELIMITER and keeps wrong, blank and Self-Check distinct', async () => {
    const exam = findSet('gk-20212-lms');
    const target = getSqlExamSubmissionTarget(exam.id, exam.title, exam.questions);
    const routineQuestions = exam.questions.filter((q) => ['procedureSpec', 'triggerSpec'].some((key) => key in q));
    const [procedure, trigger] = [
      routineQuestions.find((q) => 'procedureSpec' in q)!,
      routineQuestions.find((q) => 'triggerSpec' in q)!,
    ];
    const label = (id: string) => target.questions.find((q) => q.questionId === id)!.label;
    const [procedureSql, triggerSql] = [procedure, trigger].map(({ id }) => ref(id));
    expect(procedureSql).toMatch(/^DELIMITER/m);
    expect(triggerSql).toMatch(/^DELIMITER/m);
    const query = exam.questions.find((q) => q.gradingMode === 'result_set')!;
    const raw = [
      `-- Question ${label(procedure.id)}\n${procedureSql.replace(/^DELIMITER\s*;\s*$/m, '').trimEnd()}`,
      `-- Question ${label(trigger.id)}\n${triggerSql.replace(/^DELIMITER[^\n]*\n/, '').trimEnd()}`,
      `-- Question ${label(query.id)}\nSELECT invalid_column;`,
    ].join('\n');
    const submission = buildImportedExamSubmission(confirmSqlExamImport(parseSqlExamSubmission(target, raw, '00123.sql')), exam, raw);
    expect(submission.questions.find((q) => q.questionId === trigger.id)?.inheritedDelimiter).toBeTruthy();
    const result = await gradeAll(submission);
    expect(result.questions[procedure.id]).toMatchObject({ status: 'graded', grade: { passed: true } });
    expect(result.questions[trigger.id]).toMatchObject({ status: 'graded', grade: { passed: true } });
    expect(result.questions[query.id]).toMatchObject({ status: 'graded', grade: { status: 'sql_error', earnedPoints: 0 } });
    expect(result.summary).toMatchObject({ confirmedEarned: 1.6, selfCheckMaximum: 1, finalScore: null });
    expect(result.summary.counts.unanswered).toBe(7);
    expect(registry.getActiveCount()).toBe(0);
  }, 90_000);

  it('keeps the points unresolved when slot allocation fails and rejects overlapping requests', async () => {
    const question = sample.questions[2];
    const mock = createSqlMockExamSession(sample, { mode: 'open_book', durationMinutes: 30 });
    const submission = buildMockExamSubmission(applySqlMockExamAction(mock, { type: 'submit' }), sample);
    submission.questions = submission.questions.map((q) => q.questionId === question.id
      ? { ...q, sql: ref(question.id), mapping: 'mapped' } : q);
    const m = `/api/v1/mock-exams/${mock.sessionId}`;
    expect((await post(`${m}/close`, { deadlineAt: mock.deadlineAt })).statusCode).toBe(204);
    const occupied = await Promise.all(Array.from({ length: config.limits.maxConcurrentSandboxes },
      () => registry.createSandbox('fixture-qlbd-v1')));
    try {
      const result = await gradeAll(submission);
      expect(result.summary).toMatchObject({ systemErrorMaximum: 0.5, confirmedLost: 6.5, finalScore: null });
      expect(result.questions[question.id].message).toMatch(/giới hạn.*sandbox/);
      expect(registry.getActiveCount()).toBe(occupied.length);
    } finally {
      await Promise.all(occupied.map((sbx) => registry.deleteSandbox(sbx.sandboxId, sbx.sandboxToken)));
    }
    const payload = { questionId: question.id, sql: ref(question.id), datasetId: question.datasetId, maxPoints: question.points };
    const responses = await Promise.all([post(gradePath(submission), payload), post(gradePath(submission), payload)]);
    expect(responses.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
    expect(registry.getActiveCount()).toBe(0);
  });

  it('keeps failed cleanup associated with the closed exam until the registry safely recovers that slot', async () => {
    const datasetId = 'qlbongda-exam-synthetic';
    const mock = createSqlMockExamSession(sample, { mode: 'open_book', durationMinutes: 30 });
    const other = createSqlMockExamSession(sample, { mode: 'open_book', durationMinutes: 30 });
    const examPath = `/api/v1/mock-exams/${mock.sessionId}`;
    const otherPath = `/api/v1/mock-exams/${other.sessionId}`;
    const env = `/sandboxes/${datasetId}`;
    const sandbox = (await post(examPath + env, { deadlineAt: mock.deadlineAt })).json();
    const otherSandbox = (await post(otherPath + env, { deadlineAt: other.deadlineAt })).json();
    expect((await post(examPath + env + '/execute', { sandboxId: sandbox.sandboxId, sql: 'SELECT 1;' })).statusCode).toBe(200);

    const kill = vi.spyOn(mysql, 'killThread').mockResolvedValue(false);
    const verify = vi.spyOn(mysql, 'verifySlotConnectionsTerminated').mockResolvedValue({ terminated: false, activeThreadIds: [] });
    try {
      const failed = await post(examPath + '/close', { deadlineAt: mock.deadlineAt });
      expect(failed.statusCode).toBe(503);
      expect(failed.json().error.code).toBe('MOCK_CLEANUP_PENDING');
      expect(registry.getQuarantineReport().map(({ meta }) => meta?.previousSandboxId)).toEqual([sandbox.sandboxId]);
      const question = sample.questions[2];
      const result = await post(examPath + '/grade', { questionId: question.id,
        sql: ref(question.id), datasetId: question.datasetId, maxPoints: question.points });
      expect(result.statusCode).toBe(503);
      expect(registry.getActiveCount()).toBe(1);
    } finally {
      kill.mockRestore();
      verify.mockRestore();
    }
    expect((await post(examPath + '/close', { deadlineAt: mock.deadlineAt })).statusCode).toBe(204);
    expect(registry.getQuarantinedCount()).toBe(0);
    expect((await post(otherPath + env + '/execute', { sandboxId: otherSandbox.sandboxId, sql: 'SELECT 1;' })).statusCode).toBe(200);
    expect((await post(otherPath + '/close', { deadlineAt: other.deadlineAt })).statusCode).toBe(204);
    expect(registry.getActiveCount()).toBe(0);
  });

});
