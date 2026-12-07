import 'fake-indexeddb/auto';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { FINAL_THEORY_BY_ID, FINAL_THEORY_VERIFIED_QUESTIONS } from '@/data/finalTheoryBank';
import { CH4_BY_ID } from '@/data/questionBank';
import { applyFinalMockExamAction, createFinalMockExamSession } from '@/features/final-theory/finalMockExam';
import { MistakeNotebookScreen } from '@/features/mistakes/MistakeNotebookScreen';
import { PersonalDocumentProvider } from '@/features/documents/PersonalDocumentContext';
import { gradeExam, type ExamSubmission } from '@/features/sql-mock-exam/examGrading';
import { getOrStoreMockSubmission, saveExamGradingResult } from '@/features/sql-mock-exam/examGradingStorage';
import { applySqlMockExamAction, createSqlMockExamSession } from '@/features/sql-mock-exam/sqlMockExam';
import {
  classifySqlMistakeCategory,
  deriveMistakeDisplayState,
  inferMistakeExamTrack,
  isMistakeResolved,
  markMistakePracticedCorrect,
  recordMistakeAttempt,
  recordUnifiedMistakeAttempt,
} from '@/lib/mistakeService';
import {
  computeFinalTheoryRoadmapDays,
  computeGk2RoadmapProgress,
  computeSqlLabRoadmapDays,
} from '@/lib/roadmapPlanner';
import { ALL_VERIFIED_SQL_QUESTIONS, SQL_EXAM_SETS } from '@/lib/sqlExamSets';
import { db, DbStudioDatabase, saveFinalMockExamSessionAtomic } from '@/storage/db';
import type { GradeSqlResponse } from '../shared/sqlLabContract';

function makeSqlGrade(overrides: Partial<GradeSqlResponse>): GradeSqlResponse {
  return {
    questionId: 'qlns-20252-q2',
    gradingMode: 'result_set',
    status: 'incorrect',
    passed: false,
    earnedPoints: 0,
    maxPoints: 1,
    passedTestCases: 0,
    totalTestCases: 1,
    testCaseResults: [
      {
        testCaseId: 'tc-1',
        label: 'Kiểm tra kết quả',
        required: true,
        passed: false,
        status: 'wrong_result',
        durationMs: 2,
        message: 'Sai số dòng trả về.',
      },
    ],
    summaryMessage: 'Sai kết quả truy vấn.',
    gradedAt: new Date(1000).toISOString(),
    ...overrides,
  };
}

describe('Mistake Notebook — 6 learning flows, deduplication & Roadmap sync', () => {
  const tempDbs: DbStudioDatabase[] = [];

  afterEach(async () => {
    for (const d of tempDbs.splice(0)) {
      await d.delete();
    }
  });

  it('classifies SQL error categories accurately while excluding timeout, resource_limit & grader_error', () => {
    expect(classifySqlMistakeCategory(makeSqlGrade({ passed: true, status: 'correct', earnedPoints: 1 }))).toBeNull();
    expect(classifySqlMistakeCategory(makeSqlGrade({ status: 'timeout' }))).toBeNull();
    expect(classifySqlMistakeCategory(makeSqlGrade({ status: 'resource_limit' }))).toBeNull();
    expect(classifySqlMistakeCategory(makeSqlGrade({ status: 'grader_error' }))).toBeNull();

    expect(classifySqlMistakeCategory(makeSqlGrade({ status: 'sql_error' }))).toBe('syntax_error');
    expect(classifySqlMistakeCategory(makeSqlGrade({ status: 'policy_rejected' }))).toBe('syntax_error');
    expect(classifySqlMistakeCategory(makeSqlGrade({ gradingMode: 'result_set', status: 'incorrect' }))).toBe('wrong_result');
    expect(classifySqlMistakeCategory(makeSqlGrade({ gradingMode: 'state', status: 'incorrect' }))).toBe('wrong_data');
    expect(classifySqlMistakeCategory(makeSqlGrade({ gradingMode: 'behavior', status: 'incorrect' }))).toBe('wrong_behavior');
    expect(
      classifySqlMistakeCategory(
        makeSqlGrade({
          gradingMode: 'schema',
          status: 'incorrect',
          summaryMessage: 'Thiếu cột TENSACH.',
          testCaseResults: [
            { testCaseId: 'tc-col', label: 'Schema columns', required: true, passed: false, status: 'wrong_result', durationMs: 1, message: 'Missing column' },
          ],
        }),
      ),
    ).toBe('wrong_schema');
    expect(
      classifySqlMistakeCategory(
        makeSqlGrade({
          gradingMode: 'schema',
          status: 'incorrect',
          summaryMessage: 'Thiếu FOREIGN KEY tham chiếu DOCGIA.',
        }),
      ),
    ).toBe('wrong_constraint');
  });

  it('records GK2 Practice/Mock and Final Practice/Mock with deduplication and preserves wrongHistory on recovery', async () => {
    const gk2Q = CH4_BY_ID['ch4-khang-p4-q1'];
    const finalQ = FINAL_THEORY_BY_ID['final-auth-ch12-01'];
    const sqlQ = ALL_VERIFIED_SQL_QUESTIONS.find((q) => q.id === 'qlns-20252-q2')!;

    // 1. GK2 Practice
    let gk2Rec = recordMistakeAttempt(undefined, gk2Q, 'A', 'Sai bao đóng', 'practice', 1000);
    expect(gk2Rec.examTrack).toBe('gk2');
    expect(deriveMistakeDisplayState(gk2Rec)).toBe('unresolved');

    // 2. GK2 Mock with deduplication across retries
    gk2Rec = recordMistakeAttempt(gk2Rec, gk2Q, 'B', 'Sai lần 2', 'mock_exam', 2000, {
      sessionId: 'gk2-sess-1',
      attemptKey: `gk2-mock:gk2-sess-1:${gk2Q.id}`,
    });
    expect(gk2Rec.wrongCount).toBe(2);
    const dedupGk2 = recordMistakeAttempt(gk2Rec, gk2Q, 'B', 'Sai lần 2', 'mock_exam', 2500, {
      sessionId: 'gk2-sess-1',
      attemptKey: `gk2-mock:gk2-sess-1:${gk2Q.id}`,
    });
    expect(dedupGk2.wrongCount).toBe(2);
    expect(deriveMistakeDisplayState(dedupGk2)).toBe('reattempted');

    // Practicing GK2 question correctly preserves history & unlocks Roadmap recovery
    const gk2Recovered = markMistakePracticedCorrect(dedupGk2, 3000);
    expect(gk2Recovered.wrongCount).toBe(2);
    expect(gk2Recovered.wrongHistory).toHaveLength(2);
    expect(deriveMistakeDisplayState(gk2Recovered)).toBe('practiced_correct');
    expect(isMistakeResolved(gk2Recovered)).toBe(true);

    const gk2Mastered = {
      ...gk2Recovered,
      reviewStatus: 'reviewed' as const,
      selfMarkedReviewedAt: 3500,
    };
    expect(deriveMistakeDisplayState(gk2Mastered)).toBe('mastered');

    // 3. SQL Practice
    const sqlPracticeRec = recordUnifiedMistakeAttempt({
      question: sqlQ,
      examTrack: 'sql_lab',
      submittedAnswer: 'SELECT * FROM SACH;',
      gradingFeedback: 'Sai cột chọn.',
      context: 'practice',
      sqlErrorCategory: 'wrong_result',
      now: 4000,
    });
    expect(sqlPracticeRec.examTrack).toBe('sql_lab');
    expect(sqlPracticeRec.sqlErrorCategory).toBe('wrong_result');

    // 5. Final Theory Practice
    const finalPracticeRec = recordUnifiedMistakeAttempt({
      question: finalQ,
      examTrack: 'final_theory',
      submittedAnswer: 'opt-d',
      gradingFeedback: 'Chưa đúng khái niệm độc lập dữ liệu.',
      context: 'practice',
      now: 5000,
    });
    expect(finalPracticeRec.examTrack).toBe('final_theory');

    // 6. Final Theory Mock atomic sync (using unique session id & cleanup)
    const start = Date.now();
    const finalMock = createFinalMockExamSession({
      presetId: 'final-custom',
      examTitle: 'Test Final Flow 6',
      isConfigurableCustom: true,
      config: { chapterIds: ['ch1-2'], questionCount: 1, durationMinutes: 15, includeInputTypes: true },
      orderedQuestionIds: [finalQ.id],
      now: start,
    });
    const submittedFinal = {
      ...applyFinalMockExamAction(
        { ...finalMock, revision: 1, answers: { [finalQ.id]: 'opt-d' } },
        { type: 'submit' },
        FINAL_THEORY_BY_ID,
        start + 5000,
      ),
      revision: 2,
    };

    try {
      await db.mistakeRecords.put(finalPracticeRec);
      const { session: savedFinal } = await saveFinalMockExamSessionAtomic(
        submittedFinal,
        null,
        FINAL_THEORY_BY_ID,
      );
      expect(savedFinal.mistakesSynced).toBe(true);
      const syncedFinalRec = await db.mistakeRecords.get(finalQ.id);
      expect(syncedFinalRec?.wrongCount).toBe(2);
      expect(syncedFinalRec?.wrongHistory.some((h) => h.attemptKey === `final-mock:${finalMock.sessionId}:${finalQ.id}`)).toBe(true);
    } finally {
      await db.finalMockExamSessions.delete(finalMock.sessionId);
      await db.mistakeRecords.delete(finalQ.id);
    }
  });

  it('Flow 4 (SQL Mock Exam): saveExamGradingResult syncs SQL mistakes without duplicates and skips system/timeout errors', async () => {
    const exam = SQL_EXAM_SETS.find((s) => s.id === 'qlnhasach-20252')!;
    const dbName = `mistake-sql-mock-${crypto.randomUUID()}`;
    const storage = new DbStudioDatabase(dbName);
    tempDbs.push(storage);

    const session = applySqlMockExamAction(
      createSqlMockExamSession(exam, { mode: 'open_book', durationMinutes: 65, now: 1000 }),
      { type: 'submit' },
      10_000,
    );
    // Question 1 is mixed (mixedDiagramQuestions), Question 2 & 3 are automatic, Question 4 leave empty
    const qAutoFail = exam.questions[1];
    const qTimeout = exam.questions[2];
    session.drafts[qAutoFail.id] = 'SELEC * FROM SACH;';
    session.drafts[qTimeout.id] = 'SELECT SLEEP(30);';
    await storage.sqlMockExamSessions.put(session);

    const submission: ExamSubmission = await getOrStoreMockSubmission(session.sessionId, exam, storage);
    await gradeExam(submission, {
      load: () => storage.sqlExamGradingResults.get(submission.submissionId),
      save: (rec) => saveExamGradingResult(rec, storage),
      grade: async (question) => {
        if (question.questionId === qAutoFail.id) {
          return {
            grade: makeSqlGrade({
              questionId: qAutoFail.id,
              maxPoints: question.maxPoints ?? 1,
              status: 'sql_error',
              gradingMode: 'result_set',
              summaryMessage: 'You have an error in your SQL syntax near SELEC',
            }),
          };
        }
        if (question.questionId === qTimeout.id) {
          return {
            grade: makeSqlGrade({
              questionId: qTimeout.id,
              maxPoints: question.maxPoints ?? 1,
              status: 'timeout',
              gradingMode: 'result_set',
              summaryMessage: 'Query execution exceeded timeout',
            }),
          };
        }
        return {
          grade: makeSqlGrade({
            questionId: question.questionId,
            maxPoints: question.maxPoints ?? 1,
            passed: true,
            status: 'correct',
            earnedPoints: question.maxPoints ?? 1,
            summaryMessage: 'Đúng hoàn toàn.',
          }),
        };
      },
    });

    const failRec = await storage.mistakeRecords.get(qAutoFail.id);
    expect(failRec).toBeDefined();
    expect(failRec?.examTrack).toBe('sql_lab');
    expect(failRec?.sqlErrorCategory).toBe('syntax_error');
    expect(failRec?.wrongCount).toBe(1);

    // Timeout question MUST NOT create a mistake record
    expect(await storage.mistakeRecords.get(qTimeout.id)).toBeUndefined();

    // Unanswered question MUST NOT create a mistake record
    expect(await storage.mistakeRecords.get(exam.questions[3].id)).toBeUndefined();

    // Re-saving same grading result (e.g. reload/checkpoint retry) must NOT duplicate wrongCount
    const savedGrading = await storage.sqlExamGradingResults.get(submission.submissionId);
    expect(savedGrading).toBeDefined();
    await saveExamGradingResult(savedGrading!, storage);
    const failRecAfterResave = await storage.mistakeRecords.get(qAutoFail.id);
    expect(failRecAfterResave?.wrongCount).toBe(1);
    expect(failRecAfterResave?.wrongHistory).toHaveLength(1);
  });

  it('synchronizes mistake resolution state into GK2, SQL Lab, and Final Theory Roadmap Day 7/16', () => {
    const gk2Q = CH4_BY_ID['ch4-khang-p4-q1'];
    const sqlQ = ALL_VERIFIED_SQL_QUESTIONS.find((q) => q.id === 'qlns-20252-q2')!;
    const finalQ = FINAL_THEORY_VERIFIED_QUESTIONS[0];

    const unresolvedMap = {
      [gk2Q.id]: recordMistakeAttempt(undefined, gk2Q, 'A', 'Sai', 'practice', 100),
      [sqlQ.id]: recordUnifiedMistakeAttempt({
        question: sqlQ,
        examTrack: 'sql_lab',
        submittedAnswer: 'SELECT 1;',
        gradingFeedback: 'Sai',
        context: 'practice',
        sqlErrorCategory: 'wrong_result',
        now: 200,
      }),
      [finalQ.id]: recordUnifiedMistakeAttempt({
        question: finalQ,
        examTrack: 'final_theory',
        submittedAnswer: 'opt-d',
        gradingFeedback: 'Sai',
        context: 'practice',
        now: 300,
      }),
    };

    const gk2Unresolved = computeGk2RoadmapProgress({
      lessonProgress: {},
      drafts: {},
      mistakeRecords: unresolvedMap,
      mockExamSessions: [],
    });
    const sqlUnresolved = computeSqlLabRoadmapDays({
      sqlDrafts: {},
      sqlMockExamSessions: [],
      mistakeRecords: unresolvedMap,
    });
    const finalUnresolved = computeFinalTheoryRoadmapDays({
      lessonProgress: {},
      theoryDrafts: {},
      finalMockExamSessions: [],
      mistakeRecords: unresolvedMap,
    });

    expect(gk2Unresolved[6].unresolvedMistakesCount).toBe(1);
    expect(sqlUnresolved[6].unresolvedMistakesCount).toBe(1);
    expect(finalUnresolved[15].unresolvedMistakesCount).toBe(1);

    const recoveredMap = {
      [gk2Q.id]: markMistakePracticedCorrect(unresolvedMap[gk2Q.id], 500),
      [sqlQ.id]: markMistakePracticedCorrect(unresolvedMap[sqlQ.id], 600),
      [finalQ.id]: markMistakePracticedCorrect(unresolvedMap[finalQ.id], 700),
    };

    expect(
      computeGk2RoadmapProgress({
        lessonProgress: {},
        drafts: {},
        mistakeRecords: recoveredMap,
        mockExamSessions: [],
      })[6].unresolvedMistakesCount,
    ).toBe(0);
    expect(
      computeSqlLabRoadmapDays({
        sqlDrafts: {},
        sqlMockExamSessions: [],
        mistakeRecords: recoveredMap,
      })[6].unresolvedMistakesCount,
    ).toBe(0);
    expect(
      computeFinalTheoryRoadmapDays({
        lessonProgress: {},
        theoryDrafts: {},
        finalMockExamSessions: [],
        mistakeRecords: recoveredMap,
      })[15].unresolvedMistakesCount,
    ).toBe(0);
  });

  it('renders MistakeNotebookScreen across all 3 tracks without leaking raw IDs or raw topic slugs', () => {
    const gk2Q = CH4_BY_ID['ch4-khang-p4-q1'];
    const sqlQ = ALL_VERIFIED_SQL_QUESTIONS.find((q) => q.id === 'qlns-20252-q2')!;
    const finalQ = FINAL_THEORY_VERIFIED_QUESTIONS[0];

    const records = {
      [gk2Q.id]: recordMistakeAttempt(undefined, gk2Q, 'B, D', 'Sai bao đóng', 'practice', 1000),
      [sqlQ.id]: recordUnifiedMistakeAttempt({
        question: sqlQ,
        examTrack: 'sql_lab',
        submittedAnswer: 'SELECT MASACH FROM SACH;',
        gradingFeedback: 'Thiếu cột TENSACH.',
        context: 'mock_exam',
        sessionId: 'sql-m-1',
        attemptKey: `sql-mock:sql-m-1:${sqlQ.id}`,
        sqlErrorCategory: 'wrong_result',
        now: 2000,
      }),
      [finalQ.id]: recordUnifiedMistakeAttempt({
        question: finalQ,
        examTrack: 'final_theory',
        submittedAnswer: 'opt-d',
        gradingFeedback: 'Sai kiến trúc 3 mức.',
        context: 'practice',
        now: 3000,
      }),
    };

    expect(
      inferMistakeExamTrack(records[sqlQ.id], {
        ch4Ids: new Set([gk2Q.id]),
        sqlIds: new Set([sqlQ.id]),
        finalIds: new Set([finalQ.id]),
      }),
    ).toBe('sql_lab');

    const html = renderToStaticMarkup(
      createElement(
        PersonalDocumentProvider,
        null,
        createElement(MistakeNotebookScreen, {
          questions: [gk2Q, finalQ],
          sqlQuestions: [sqlQ],
          drafts: {},
          sqlDrafts: {},
          mistakeRecords: records,
          onUpdateMistake: () => {},
          onOpenQuestion: () => {},
          onOpenKnowledge: () => {},
          onOpenSqlPattern: () => {},
        }),
      ),
    );

    const visibleText = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(visibleText).toContain('GK2 Lý thuyết');
    expect(visibleText).toContain('CK Lab SQL');
    expect(visibleText).toContain('CK Lý thuyết');
    expect(visibleText).toContain('Sai kết quả truy vấn');
    expect(html).toContain('ui-code-card');
    expect(visibleText).not.toContain(gk2Q.id);
    expect(visibleText).not.toContain(sqlQ.id);
    expect(visibleText).not.toContain(finalQ.id);
    expect(visibleText).not.toContain('sql-select-basic');
    expect(visibleText).not.toContain('fd-closure');
  });
});
