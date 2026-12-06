import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { describe, expect, it } from 'vitest';
import { FINAL_THEORY_BY_ID, FINAL_THEORY_VERIFIED_QUESTIONS } from '@/data/finalTheoryBank';
import { gradeFinalTheoryQuestion } from '@/lib/finalTheoryGrader';
import {
  buildFinalMockExamQuestionIds,
  createFinalMockExamSession,
  evaluateFinalMockExamSession,
  FINAL_MOCK_EXAM_PRESETS,
} from '@/features/final-theory/finalMockExam';
import { DbStudioDatabase } from '@/storage/db';
import type {
  NumericAnswerQuestion,
  ShortAnswerQuestion,
  StructuredAnswerQuestion,
} from '@/types/spec';

const FIXTURE_BASE = {
  schemaVersion: 1 as const,
  chapterId: 'ch3',
  topicIds: ['k-ch3-sql-queries'],
  title: 'Fixture',
  hints: { level1: 'h1', level2: 'h2', solution: 'sol' },
  relatedKnowledgeIds: ['k-ch3-sql-queries'],
  source: {
    exam: null,
    year: null,
    shift: null,
    questionNumber: null,
    isSynthetic: true,
    note: 'Unit test fixture',
    materialId: null,
    page: null,
    derivedFrom: null,
  },
  verification: { status: 'verified' as const, method: 'manual' as const, notes: 'Fixture' },
};

describe('Final Theory Grader, Mock Exam & Dexie v5 (Milestone B.2)', () => {
  it('grades active bank 100% MCQs and legacy grader helper types via fixtures', () => {
    expect(
      FINAL_THEORY_VERIFIED_QUESTIONS.every(
        (q) => q.type === 'single_choice' || q.type === 'multiple_choice',
      ),
    ).toBe(true);

    const sc = FINAL_THEORY_BY_ID['final-auth-ch12-01'];
    expect(sc).toBeDefined();
    expect(gradeFinalTheoryQuestion(sc, '').status).toBe('invalid_input');
    expect(gradeFinalTheoryQuestion(sc, 'opt-a').status).toBe('correct');
    expect(gradeFinalTheoryQuestion(sc, 'opt-b').status).toBe('incorrect');

    const mc = FINAL_THEORY_BY_ID['final-syn-mc-01'];
    expect(mc).toBeDefined();
    expect(gradeFinalTheoryQuestion(mc, 'opt-a,opt-b,opt-d').status).toBe('correct');
    expect(gradeFinalTheoryQuestion(mc, 'opt-a,opt-b').status).toBe('incorrect');

    const numFixture: NumericAnswerQuestion = {
      ...FIXTURE_BASE,
      id: 'fixture-num',
      type: 'numeric_answer',
      prompt: 'Count tables?',
      answer: { value: 5, tolerance: 0 },
    };
    expect(gradeFinalTheoryQuestion(numFixture, '5').status).toBe('correct');
    expect(gradeFinalTheoryQuestion(numFixture, 'abc').status).toBe('invalid_input');
    expect(gradeFinalTheoryQuestion(numFixture, '4').status).toBe('incorrect');

    const saFixture: ShortAnswerQuestion = {
      ...FIXTURE_BASE,
      id: 'fixture-sa',
      type: 'short_answer',
      prompt: 'Weak entity in Vietnamese?',
      answer: { acceptedAnswers: ['Thực thể yếu'], caseSensitive: false, trimWhitespace: true },
    };
    expect(gradeFinalTheoryQuestion(saFixture, '  Thực Thể Yếu ').status).toBe('correct');
    expect(gradeFinalTheoryQuestion(saFixture, 'thuc the yeu').status).toBe('correct');
    expect(gradeFinalTheoryQuestion(saFixture, 'sai').status).toBe('incorrect');

    const stFixture: StructuredAnswerQuestion = {
      ...FIXTURE_BASE,
      id: 'fixture-st',
      type: 'structured_answer',
      prompt: 'Write SQL',
      expectedFormat: 'SQL',
      answer: { referenceAnswer: 'SELECT 1;' },
    };
    expect(gradeFinalTheoryQuestion(stFixture, 'test').status).toBe('manual_review');
  });

  it('builds and evaluates Final Theory Mock Exam without fabricating /10 score', () => {
    const preset = FINAL_MOCK_EXAM_PRESETS[0];
    const ids = buildFinalMockExamQuestionIds(
      preset.id,
      preset.defaultConfig,
      FINAL_THEORY_VERIFIED_QUESTIONS,
    );
    expect(ids.length).toBe(preset.defaultConfig.questionCount);

    const session = createFinalMockExamSession({
      presetId: preset.id,
      examTitle: preset.title,
      isConfigurableCustom: preset.isConfigurableCustom,
      config: preset.defaultConfig,
      orderedQuestionIds: ids,
      now: 1_000_000,
    });
    session.answers[ids[0]] = 'wrong-opt';

    const snap = evaluateFinalMockExamSession(session, FINAL_THEORY_BY_ID, 1_060_000);
    expect(snap.totalQuestions).toBe(ids.length);
    expect(snap.elapsedSeconds).toBe(60);
    expect(snap.blankCount).toBe(ids.length - 1);
    expect(Object.keys(snap.byChapter).length).toBeGreaterThan(0);
  });

  it('migrates Dexie v4 -> v5 preserving all v4 data and supporting finalMockExamSessions', async () => {
    const dbName = `dbstudio_v4_to_v5_${Date.now()}`;
    const v4 = new Dexie(dbName);
    v4.version(4).stores({
      preferences: 'key',
      theoryDrafts: 'questionId, updatedAt, bookmarked',
      sqlDrafts: 'questionId, updatedAt',
      mistakeRecords: 'questionId, reviewStatus, lastWrongAt, questionType',
      mockExamSessions: 'sessionId, examId, status, startedAt',
      sqlMockExamSessions: 'sessionId, examSetId, status, startedAt',
      lessonProgress: 'articleId, markedReadAt',
      sqlExamSubmissions: 'submissionId, source, submittedAt',
      sqlExamGradingResults: 'submissionId',
    });
    await v4.open();
    await v4.table('preferences').put({ key: 'theme', value: 'obsidian' });
    await v4.table('theoryDrafts').put({
      questionId: 'ch4-khang-p4-q1',
      answerInput: 'A, B',
      scratchpad: '',
      revealedHintLevel: 0,
      collapsedHints: { 1: true, 2: true, 3: true },
      bookmarked: true,
      updatedAt: 123,
    });
    v4.close();

    const v5 = new DbStudioDatabase(dbName);
    await v5.open();
    expect(v5.verno).toBe(8);
    const pref = await v5.preferences.get('theme');
    expect(pref?.value).toBe('obsidian');
    const draft = await v5.theoryDrafts.get('ch4-khang-p4-q1');
    expect(draft?.answerInput).toBe('A, B');

    await v5.finalMockExamSessions.put({
      sessionId: 'fme-1',
      presetId: 'moodle-ck-2020-verified',
      examTitle: 'Test',
      isConfigurableCustom: false,
      config: { chapterIds: ['ch1-2'], questionCount: 1, durationMinutes: 10, includeInputTypes: false },
      status: 'in_progress',
      durationMinutes: 10,
      startedAt: 100,
      deadlineAt: 200,
      orderedQuestionIds: ['final-moodle-ck-2020-q3'],
      activeQuestionId: 'final-moodle-ck-2020-q3',
      flaggedQuestionIds: [],
      answers: {},
    });
    const loaded = await v5.finalMockExamSessions.get('fme-1');
    expect(loaded?.examTitle).toBe('Test');
    v5.close();
  });

  it('supports semantic short_answer grading for attribute sets, single FDs, and SQL expressions', () => {
    const closureFixture: ShortAnswerQuestion = {
      ...FIXTURE_BASE,
      id: 'fixture-closure',
      type: 'short_answer',
      prompt: 'Closure of MP',
      answer: { acceptedAnswers: ['MNPQK'], semanticMatch: 'attribute_set', caseSensitive: false },
    };
    expect(gradeFinalTheoryQuestion(closureFixture, 'MNPQK').status).toBe('correct');
    expect(gradeFinalTheoryQuestion(closureFixture, 'K Q P N M').status).toBe('correct');
    expect(gradeFinalTheoryQuestion(closureFixture, '{M, N, P, Q, K}').status).toBe('correct');
    expect(gradeFinalTheoryQuestion(closureFixture, 'MNPQ').status).toBe('incorrect');
    expect(gradeFinalTheoryQuestion(closureFixture, 'MNPQKA').status).toBe('incorrect');

    const projFixture: ShortAnswerQuestion = {
      ...FIXTURE_BASE,
      id: 'fixture-fd',
      type: 'short_answer',
      prompt: 'Projected FD',
      answer: { acceptedAnswers: ['A -> C'], semanticMatch: 'single_fd', caseSensitive: false },
    };
    expect(gradeFinalTheoryQuestion(projFixture, 'A -> C').status).toBe('correct');
    expect(gradeFinalTheoryQuestion(projFixture, 'A→C').status).toBe('correct');
    expect(gradeFinalTheoryQuestion(projFixture, '{ A -> C }').status).toBe('correct');
    expect(gradeFinalTheoryQuestion(projFixture, 'C -> A').status).toBe('incorrect');

    const sqlExprFixture: ShortAnswerQuestion = {
      ...FIXTURE_BASE,
      id: 'fixture-sql',
      type: 'short_answer',
      prompt: 'Count non-null',
      answer: { acceptedAnswers: ['COUNT(Diem)'], semanticMatch: 'sql_expr', caseSensitive: false },
    };
    expect(gradeFinalTheoryQuestion(sqlExprFixture, 'COUNT(Diem)').status).toBe('correct');
    expect(gradeFinalTheoryQuestion(sqlExprFixture, 'count( diem )').status).toBe('correct');
    expect(gradeFinalTheoryQuestion(sqlExprFixture, 'COUNT(*)').status).toBe('incorrect');

    const divFixture: ShortAnswerQuestion = {
      ...FIXTURE_BASE,
      id: 'fixture-div',
      type: 'short_answer',
      prompt: 'Division result',
      answer: { acceptedAnswers: ['{SV1}', 'SV1'], semanticMatch: 'attribute_set', caseSensitive: false },
    };
    expect(gradeFinalTheoryQuestion(divFixture, '{SV1}').status).toBe('correct');

    const joinFixture: ShortAnswerQuestion = {
      ...FIXTURE_BASE,
      id: 'fixture-join',
      type: 'short_answer',
      prompt: 'Equi-join term',
      answer: { acceptedAnswers: ['equi-join', 'kết nối bằng'], caseSensitive: false },
    };
    expect(gradeFinalTheoryQuestion(joinFixture, 'equi-join').status).toBe('correct');
    expect(gradeFinalTheoryQuestion(joinFixture, 'kết nối bằng').status).toBe('correct');
  });
});
