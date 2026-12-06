import { describe, expect, it } from 'vitest';
import {
  computeFinalTheoryRoadmapDays,
  computeSqlLabRoadmapDays,
  computeUnifiedRoadmapSummary,
} from '@/lib/roadmapPlanner';
import { FINAL_THEORY_VERIFIED_QUESTIONS } from '@/data/finalTheoryBank';
import { ALL_KNOWLEDGE_BY_ID } from '@/data/knowledgeLibrary';
import { ALL_VERIFIED_SQL_QUESTIONS, OFFICIAL_VERIFIED_SQL_QUESTIONS } from '@/lib/sqlExamSets';
import type { SqlDraft } from '@/types/spec';
import type { SqlMockExamSession } from '@/features/sql-mock-exam/sqlMockExam';
import type { ExamGradingResult } from '@/features/sql-mock-exam/examGrading';

describe('Unified 30-Day Roadmap Summary (Milestone B.3)', () => {
  it('computes unstarted, in_progress, and completed states for SQL Lab and Final Theory', () => {
    const empty = computeUnifiedRoadmapSummary({
      lessonProgress: {},
      theoryDrafts: {},
      sqlDrafts: {},
      sqlMockExamSessions: [],
      finalMockExamSessions: [],
    });
    expect(empty.sqlLab.status).toBe('unstarted');
    expect(empty.finalTheory.status).toBe('unstarted');
    expect(empty.finalTheory.lessonsTotal).toBe(36);
    expect(empty.finalTheory.questionsTotal).toBe(278);
    expect(empty.sqlLab.sqlTotalQuestions).toBe(276);
    expect(OFFICIAL_VERIFIED_SQL_QUESTIONS).toHaveLength(276);
    expect(empty.finalTheory.questionsTotal).toBe(FINAL_THEORY_VERIFIED_QUESTIONS.length);
    expect(empty.finalTheory.byChapter.map((c) => c.chapterId)).toEqual([
      'ch1-2',
      'ch3',
      'ch4',
      'ch5',
      'ch6',
    ]);
    expect(
      empty.finalTheory.byChapter.reduce((acc, c) => acc + c.totalCount, 0),
    ).toBe(FINAL_THEORY_VERIFIED_QUESTIONS.length);

    const inProg = computeUnifiedRoadmapSummary({
      lessonProgress: {
        'k-ch12-db-overview': { articleId: 'k-ch12-db-overview', openedAt: 1, markedReadAt: 2 },
      },
      theoryDrafts: {},
      sqlDrafts: {
        'ege-a1': { questionId: 'ege-a1', code: 'SELECT 1;', checkedRubricIds: [], updatedAt: 1 },
      },
      sqlMockExamSessions: [],
      finalMockExamSessions: [],
    });
    expect(inProg.sqlLab.status).toBe('in_progress');
    expect(inProg.sqlLab.sqlDraftsCount).toBe(1);
    expect(inProg.finalTheory.status).toBe('in_progress');
    expect(inProg.finalTheory.lessonsReadCount).toBe(1);
  });

  it('SQL Lab Roadmap: 12 ungraded/wrong drafts do NOT complete Days 1-6, and Day 7 requires completed grading', () => {
    const ungradedDrafts: Record<string, SqlDraft> = {};
    for (const q of ALL_VERIFIED_SQL_QUESTIONS.slice(0, 12)) {
      ungradedDrafts[q.id] = {
        questionId: q.id,
        code: 'SELECT 1;',
        checkedRubricIds: [],
        updatedAt: 100,
        lastGradePassed: false,
        lastGradeStatus: 'incorrect',
      };
    }
    const submittedUnGradedMock = {
      sessionId: 'sql-mock-1',
      examSetId: 'qlnhasach-20252',
      status: 'submitted',
    } as unknown as SqlMockExamSession;

    const days = computeSqlLabRoadmapDays({
      sqlDrafts: ungradedDrafts,
      sqlMockExamSessions: [submittedUnGradedMock],
      sqlExamGradingResults: [],
    });

    for (const d of days.slice(0, 6)) {
      expect(d.status).not.toBe('completed');
    }
    expect(days[6].status).toBe('in_progress');
    expect(days[6].progressLabel).toContain('Chưa chấm');

    // Passing a SELECT question updates Day 2, NOT Day 6 (Trigger)
    const selectQId = days[1].questionIds![0];
    const procQId = days[4].questionIds![0];
    const gradedDrafts: Record<string, SqlDraft> = {
      [selectQId]: { questionId: selectQId, code: 'SELECT * FROM SACH;', checkedRubricIds: [], updatedAt: 200, lastGradePassed: true, lastGradeStatus: 'passed' },
      [procQId]: { questionId: procQId, code: 'CREATE PROCEDURE p() BEGIN END;', checkedRubricIds: [], updatedAt: 200, lastGradePassed: true, lastGradeStatus: 'passed' },
    };
    const gradedDays = computeSqlLabRoadmapDays({
      sqlDrafts: gradedDrafts,
      sqlMockExamSessions: [submittedUnGradedMock],
      sqlExamGradingResults: [{ submissionId: 'sub-1', updatedAt: 123, summary: { status: 'complete', counts: { graded: 10 } } } as unknown as ExamGradingResult],
    });
    expect(gradedDays[5].status).toBe('unstarted'); // Trigger untouched
    expect(gradedDays[4].status).toBe('completed'); // Procedure completed
    expect(gradedDays[6].status).toBe('completed'); // Mock graded completed
  });

  it('Final Theory Roadmap: validates all lesson/question mappings, anti-cross-completion, and Day 16 consistency', () => {
    const emptyDays = computeFinalTheoryRoadmapDays({
      lessonProgress: {},
      theoryDrafts: {},
      finalMockExamSessions: [],
      mistakeRecords: {},
    });
    expect(emptyDays).toHaveLength(16);
    expect(emptyDays[15].status).toBe('unstarted'); // Day 16 must NOT auto-complete with 0 activity

    for (const d of emptyDays) {
      for (const lid of d.lessonIds ?? []) {
        expect(ALL_KNOWLEDGE_BY_ID[lid], `Missing lesson ${lid}`).toBeDefined();
      }
      if (d.day <= 14) {
        expect((d.questionIds ?? []).length, `Day ${d.day} has no questions`).toBeGreaterThan(0);
      }
    }

    // Answering Ch.4 closure questions must NOT complete Day 8 (Decomposition/Chase)
    const closureDays = computeFinalTheoryRoadmapDays({
      lessonProgress: {},
      theoryDrafts: {
        'final-auth-ch4-02': { lastCheckStatus: 'correct' },
        'final-syn-num-04': { lastCheckStatus: 'correct' },
      },
      finalMockExamSessions: [],
      mistakeRecords: {},
    });
    expect(closureDays[7].status).toBe('unstarted');

    for (const d of emptyDays) {
      expect(d.completionCriteria).not.toMatch(/`?k-ch\d/);
    }
  });
});
