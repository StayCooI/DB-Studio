import { describe, expect, it } from 'vitest';
import type { SqlDemoQuestion } from '../src/types/spec';
import { resolveSandboxDatasetId, SQL_EXAM_SETS, type SqlExamSet } from '../src/lib/sqlExamSets';
import { MOCK_EXAM_DATASETS_BY_ID } from '../server/src/datasets/mockExamDatasets';
import {
  applySqlMockExamAction,
  createSqlMockExamSession,
  getSqlMockExamAssistance,
  resolveSqlMockExamAssistance,
  expireSqlMockExamSessionIfDue,
  getSqlMockExamRemainingSeconds,
  getEligibleSqlExamSets,
} from '../src/features/sql-mock-exam/sqlMockExam';

function makeQuestion(id: string, status: 'verified' | 'pending' = 'verified') {
  return {
    id,
    type: 'sql',
    title: `Question ${id}`,
    prompt: `Prompt ${id}`,
    points: 1,
    section: 'A',
    questionDelimiterIndex: 1,
    datasetId: 'dataset',
    datasetName: 'Dataset',
    mysqlVersion: '8.4',
    schema: [{ name: 'T', description: '', columns: [{ name: 'id', type: 'INT' }], sampleRows: [] }],
    verification: { status, method: 'mysql', notes: null },
    referenceSolution: 'SECRET SOLUTION',
    hints: { level1: 'SECRET HINT', level2: '', solution: '' },
  } as unknown as SqlDemoQuestion;
}

function makeSet(overrides: Partial<SqlExamSet> = {}): SqlExamSet {
  return {
    id: 'exam-1',
    title: 'Final exam',
    subtitle: 'Metadata',
    examType: 'final',
    semester: '20252',
    totalPoints: 7,
    originalExamRule: 'Paper materials only',
    dataProvenance: 'original',
    isTestFixture: false,
    durationMinutes: 65,
    openBook: true,
    questions: [makeQuestion('q1'), makeQuestion('q2')],
    ...overrides,
  };
}

describe('SQL mock exam lifecycle', () => {
  it('excludes labs, fixtures, empty sets, and sets with unverified questions', () => {
    const eligible = getEligibleSqlExamSets([
      makeSet(),
      makeSet({ id: 'lab', examType: 'lab' }),
      makeSet({ id: 'fixture', isTestFixture: true }),
      makeSet({ id: 'empty', questions: [] }),
      makeSet({ id: 'pending', questions: [makeQuestion('q3', 'pending')] }),
    ]);

    expect(eligible.map((set) => set.id)).toEqual(['exam-1']);
  });

  it('has a Runner dataset for each eligible exam question without collapsing dataset variants', () => {
    const examSets = getEligibleSqlExamSets(SQL_EXAM_SETS);
    const bookstore = examSets.find((set) => set.id.includes('bookstore'))!;
    expect(new Set(bookstore.questions.map((question) => resolveSandboxDatasetId(question.datasetId))))
      .toEqual(new Set(['bookstore-20212-empty', 'bookstore-20212-synthetic']));
    const missing = examSets.flatMap((exam) => exam.questions
      .map((question) => resolveSandboxDatasetId(question.datasetId))
      .filter((id) => !Object.hasOwn(MOCK_EXAM_DATASETS_BY_ID, id)));
    expect(missing).toEqual([]);
  });

  it('creates an immutable question snapshot and a deadline from the chosen duration', () => {
    const session = createSqlMockExamSession(makeSet({ durationMinutes: null }), {
      mode: 'open_book',
      durationMinutes: 42,
      now: 1_000,
      sessionId: 'session-1',
    });

    expect(session.deadlineAt).toBe(1_000 + 42 * 60_000);
    expect(session.status).toBe('active');
    expect(session.snapshot.questions.map((q) => q.id)).toEqual(['q1', 'q2']);
    expect(JSON.stringify(session.snapshot)).not.toContain('SECRET');
  });

  it('computes time from the absolute deadline and expires an active session only once', () => {
    const session = createSqlMockExamSession(makeSet(), {
      mode: 'closed_book',
      durationMinutes: 1,
      now: 10_000,
      sessionId: 'session-2',
    });

    expect(getSqlMockExamRemainingSeconds(session, 10_001)).toBe(60);
    expect(getSqlMockExamRemainingSeconds(session, session.deadlineAt + 1)).toBe(0);
    const expired = expireSqlMockExamSessionIfDue(session, session.deadlineAt);
    expect(expired?.status).toBe('expired');
    expect(expireSqlMockExamSessionIfDue(expired!, session.deadlineAt + 1)).toBeNull();
    expect(expireSqlMockExamSessionIfDue(session, session.deadlineAt - 1)).toBeNull();
    expect(expireSqlMockExamSessionIfDue({ ...session, status: 'submitted' }, session.deadlineAt + 1)).toBeNull();
  });
});

describe('SQL mock exam updates', () => {
  const create = () => createSqlMockExamSession(makeSet(), {
    mode: 'original_rule', durationMinutes: 1, now: 1_000, sessionId: 'session',
  });

  it('applies edits to the latest draft and preserves it on submit and stale callbacks', () => {
    let current = create();
    current = applySqlMockExamAction(current, { type: 'draft', questionId: 'q1', sql: 'SELECT 1;' }, 2_000);
    current = applySqlMockExamAction(current, { type: 'draft', questionId: 'q2', sql: 'SELECT 2;' }, 3_000);
    const submitted = applySqlMockExamAction(current, { type: 'submit' }, 4_000);
    expect(submitted).toMatchObject({ status: 'submitted', submittedAt: 4_000, drafts: { q1: 'SELECT 1;', q2: 'SELECT 2;' } });
    expect(applySqlMockExamAction(submitted, { type: 'draft', questionId: 'q1', sql: 'stale' }, 5_000)).toBe(submitted);
    expect(applySqlMockExamAction(submitted, { type: 'flag', questionId: 'q1' }, 5_000)).toBe(submitted);
    expect(applySqlMockExamAction(submitted, { type: 'select', questionId: 'q2' }, 5_000)).toMatchObject({
      status: 'submitted', activeQuestionId: 'q2', drafts: submitted.drafts,
    });
  });

  it('persists the pinned sandbox dataset across question navigation and freezes it on close', () => {
    const original = create();
    const pinned = applySqlMockExamAction(original, { type: 'pinDataset', datasetId: 'dataset' }, 2_000);
    const moved = applySqlMockExamAction(pinned, { type: 'select', questionId: 'q2' }, 3_000);
    expect(moved).toMatchObject({ activeQuestionId: 'q2', pinnedDatasetId: 'dataset' });
    const locked = applySqlMockExamAction(moved, { type: 'submit' }, 4_000);
    expect(applySqlMockExamAction(locked, { type: 'pinDataset', datasetId: null }, 5_000)).toBe(locked);
  });

  it('expires at the actual deadline and keeps the most recent accepted draft', () => {
    const session = create();
    const edited = applySqlMockExamAction(session, { type: 'draft', questionId: 'q1', sql: 'latest' }, session.deadlineAt - 1);
    for (const action of [{ type: 'submit' }, { type: 'draft', questionId: 'q1', sql: 'late' }] as const) {
      expect(applySqlMockExamAction(edited, action, session.deadlineAt)).toMatchObject({
        status: 'expired', drafts: { q1: 'latest' },
      });
    }
  });

  it('snapshots original assistance rules and handles old sessions', () => {
    expect(create().assistanceRule).toBe('open_book');
    expect(resolveSqlMockExamAssistance('original_rule', makeSet({ openBook: false }))).toBe('closed_book');
    expect(resolveSqlMockExamAssistance('original_rule', makeSet({ originalExamRule: 'Đề gốc: Không sử dụng tài liệu' }))).toBe('closed_book');
    expect(resolveSqlMockExamAssistance('original_rule', makeSet({ originalExamRule: 'Đề gốc: Không ghi quy định tài liệu' }))).toBe('unknown');
    expect(resolveSqlMockExamAssistance('original_rule')).toBe('unknown');
    expect(getSqlMockExamAssistance({ ...create(), assistanceRule: undefined }, [makeSet()])).toBe('open_book');
    expect(getSqlMockExamAssistance({ ...create(), mode: 'open_book', assistanceRule: undefined }, [])).toBe('open_book');
    expect(create().snapshot.questions[0].datasetId).toBe('dataset');
  });
});
