import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  buildFinalRetryActionModel,
  summarizeOfficialGroupScores,
} from '@/lib/examSummaryHelpers';
import type { FinalMockExamQuestionSnapshot, MockExamOfficialGroupScore } from '@/types/spec';

describe('WP7: Exam Summary Deduplication, Compact Group Scores & Final Retry Counts', () => {
  it('collapses all-unprinted official group scores while preserving recorded point breakdowns', () => {
    const allUnknown: MockExamOfficialGroupScore[] = [
      {
        parentId: 'q1',
        questionNumber: 'Q1',
        officialPoints: null,
        earnedPoints: null,
        statusLabel: 'Đề gốc không ghi điểm (chưa xác định)',
      },
      {
        parentId: 'q2',
        questionNumber: 'Q2',
        officialPoints: null,
        earnedPoints: null,
        statusLabel: 'Đề gốc không ghi điểm (chưa xác định)',
      },
    ];
    const allUnknownSummary = summarizeOfficialGroupScores(allUnknown);
    expect(allUnknownSummary.allUnprinted).toBe(true);
    expect(allUnknownSummary.recordedGroups).toHaveLength(0);
    expect(allUnknownSummary.unprintedGroups).toHaveLength(2);

    const mixed: MockExamOfficialGroupScore[] = [
      {
        parentId: 'q1',
        questionNumber: 'Q1',
        officialPoints: 2,
        earnedPoints: 2,
        statusLabel: 'Đạt 2/2 điểm',
      },
      ...allUnknown,
    ];
    const mixedSummary = summarizeOfficialGroupScores(mixed);
    expect(mixedSummary.allUnprinted).toBe(false);
    expect(mixedSummary.recordedGroups).toHaveLength(1);
    expect(mixedSummary.unprintedGroups).toHaveLength(2);
  });

  it('distinguishes wrong answers from blank answers in Final Theory retry actions', () => {
    const mkResult = (
      qid: string,
      status: FinalMockExamQuestionSnapshot['status'],
    ): FinalMockExamQuestionSnapshot => ({
      questionId: qid,
      answerInput: status === 'unanswered' ? '' : 'a',
      status,
      feedback: 'test',
      isManualReview: false,
    });

    // Only blank (no wrong answers) -> must NOT label as wrong!
    const onlyBlank = buildFinalRetryActionModel(['q1', 'q2', 'q3'], {
      q1: mkResult('q1', 'correct'),
      q2: mkResult('q2', 'unanswered'),
      q3: mkResult('q3', 'unanswered'),
    });
    expect(onlyBlank.wrongIds).toEqual([]);
    expect(onlyBlank.blankIds).toEqual(['q2', 'q3']);
    expect(onlyBlank.firstTargetId).toBe('q2');
    expect(onlyBlank.buttonLabel).toBe('Làm câu bỏ trống (2)');

    // Only wrong
    const onlyWrong = buildFinalRetryActionModel(['q1', 'q2'], {
      q1: mkResult('q1', 'incorrect'),
      q2: mkResult('q2', 'invalid_input'),
    });
    expect(onlyWrong.wrongIds).toEqual(['q1', 'q2']);
    expect(onlyWrong.blankIds).toEqual([]);
    expect(onlyWrong.firstTargetId).toBe('q1');
    expect(onlyWrong.buttonLabel).toBe('Làm lại câu sai (2)');

    // Mixed wrong and blank -> targets first wrong item and clearly separates counts
    const mixed = buildFinalRetryActionModel(['q1', 'q2', 'q3'], {
      q1: mkResult('q1', 'unanswered'),
      q2: mkResult('q2', 'incorrect'),
      q3: mkResult('q3', 'unanswered'),
    });
    expect(mixed.firstTargetId).toBe('q2');
    expect(mixed.buttonLabel).toBe('Làm lại câu sai & bỏ trống (1 sai · 2 trống)');

    // All correct -> no retry button
    const allCorrect = buildFinalRetryActionModel(['q1'], {
      q1: mkResult('q1', 'correct'),
    });
    expect(allCorrect.firstTargetId).toBeNull();
    expect(allCorrect.buttonLabel).toBeNull();
  });

  it('guards SqlMockExamScreen against duplicate summary strip when grading panel renders', () => {
    const sqlMockSrc = readFileSync(
      path.join(process.cwd(), 'src/features/sql-mock-exam/SqlMockExamScreen.tsx'),
      'utf8',
    );
    expect(sqlMockSrc).toContain('(Boolean(activeSession) || !sessionExamSet) && (');
    expect(sqlMockSrc).toContain('flaggedCount={flaggedCount}');

    const gradingPanelSrc = readFileSync(
      path.join(process.cwd(), 'src/features/sql-mock-exam/SqlExamGradingPanel.tsx'),
      'utf8',
    );
    expect(gradingPanelSrc).toContain('ExamResultSummaryStrip');
    expect(gradingPanelSrc).toContain('Đạt tự động');
  });
});
