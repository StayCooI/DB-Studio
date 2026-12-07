import { describe, expect, it } from 'vitest';
import {
  CH4_BY_ID,
  CH4_EXAM_BY_ID,
  CH4_VERIFIED_QUESTIONS,
} from '@/data/questionBank';
import {
  applyDraftCheckResult,
  evaluateDependentQuestion,
  formatDependentQ3cAnswer,
  getEffectivePracticeStatus,
  gradeDemoQuestion,
  gradePracticeQuestion,
  invalidateDependentDraft,
  isPartialFinalOnlyQuestion,
  isPureManualReviewQuestion,
  updateDraftAnswerInput,
} from '@/lib/demoGrader';
import {
  DEFAULT_PRACTICE_FILTERS,
  filterPracticeQuestions,
} from '@/lib/practiceFilters';
import {
  computeOfficialScoringSummary,
  evaluateMockExamSubmission,
  OFFICIAL_SCORING_POLICY_VERSION,
} from '@/lib/mockExamScoring';
import { getLocalDateString } from '@/lib/dateUtils';
import {
  markMistakePracticedCorrect,
  recordMistakeAttempt,
} from '@/lib/mistakeService';
import {
  computeGk2RoadmapProgress,
  computeRecommendedGk2Day,
} from '@/lib/roadmapPlanner';
import { DbStudioDatabase } from '@/storage/db';
import type {
  LessonProgressRecord,
  MistakeRecord,
  MockExamSession,
  QuestionDraft,
} from '@/types/spec';

function makeDraft(questionId: string, answerInput = ''): QuestionDraft {
  return {
    questionId,
    answerInput,
    scratchpad: '',
    revealedHintLevel: 0,
    collapsedHints: { 1: false, 2: false, 3: false },
    bookmarked: false,
    updatedAt: 1000,
  };
}

describe('Phase 2.4 Midterm MVP Acceptance Tests', () => {
  it('filters question bank accurately across study modes, topics, types, difficulty, source, and status while keeping exam order', () => {
    const drafts: Record<string, QuestionDraft> = {
      'ch4-khang-p4-q1': {
        ...makeDraft('ch4-khang-p4-q1', 'B, D, G'),
        lastCheckStatus: 'correct',
        lastCheckMessage: 'Chính xác',
      },
      'ch4-khang-p4-q2': {
        ...makeDraft('ch4-khang-p4-q2', 'A'),
        lastCheckStatus: 'incorrect',
        lastCheckMessage: 'Chưa đúng',
      },
      'ch4-khang-p4-q3': makeDraft('ch4-khang-p4-q3', 'V1'),
      'ch4-trinh-2025-teste-q2a': {
        ...makeDraft('ch4-trinh-2025-teste-q2a', 'A, B, C, D, E'),
        lastCheckStatus: 'correct',
        lastCheckMessage: 'Kết quả cuối chính xác. Phần lập luận cần tự đối chiếu.',
      },
      'ch4-trinh-20232-q2': {
        ...makeDraft('ch4-trinh-20232-q2', 'AC -> D'),
        lastCheckStatus: 'manual_review',
        lastCheckMessage: 'Manual review',
      },
    };
    const mistakes: Record<string, MistakeRecord> = {
      'ch4-khang-p4-q2': recordMistakeAttempt(
        undefined,
        CH4_BY_ID['ch4-khang-p4-q2'],
        'A',
        'Chưa đúng',
        'practice',
      ),
    };

    // By exam keeps original order
    const byExam = filterPracticeQuestions(
      CH4_VERIFIED_QUESTIONS,
      { ...DEFAULT_PRACTICE_FILTERS, studyMode: 'by_exam', collectionId: 'exam-khang-gk2-p04' },
      drafts,
      mistakes,
    );
    expect(byExam.map((q) => q.id)).toEqual([
      'ch4-khang-p4-q1',
      'ch4-khang-p4-q2',
      'ch4-khang-p4-q3',
      'ch4-khang-p4-q4',
      'ch4-khang-p4-q5',
      'ch4-khang-p4-q6',
      'ch4-khang-p4-q7',
      'ch4-khang-p4-q8',
    ]);

    // Status filters distinguish all 6 statuses
    expect(
      getEffectivePracticeStatus(CH4_BY_ID['ch4-khang-p4-q4'], drafts['ch4-khang-p4-q4']),
    ).toBe('unstarted');
    expect(
      getEffectivePracticeStatus(CH4_BY_ID['ch4-khang-p4-q3'], drafts['ch4-khang-p4-q3']),
    ).toBe('in_progress');
    expect(
      getEffectivePracticeStatus(CH4_BY_ID['ch4-khang-p4-q1'], drafts['ch4-khang-p4-q1']),
    ).toBe('correct');
    expect(
      getEffectivePracticeStatus(CH4_BY_ID['ch4-khang-p4-q2'], drafts['ch4-khang-p4-q2']),
    ).toBe('incorrect');
    expect(
      getEffectivePracticeStatus(
        CH4_BY_ID['ch4-trinh-2025-teste-q2a'],
        drafts['ch4-trinh-2025-teste-q2a'],
      ),
    ).toBe('partial');
    expect(
      getEffectivePracticeStatus(
        CH4_BY_ID['ch4-trinh-20232-q2'],
        drafts['ch4-trinh-20232-q2'],
      ),
    ).toBe('manual_review');

    const mistakesOnly = filterPracticeQuestions(
      CH4_VERIFIED_QUESTIONS,
      { ...DEFAULT_PRACTICE_FILTERS, studyMode: 'mistakes', collectionId: 'all' },
      drafts,
      mistakes,
    );
    expect(mistakesOnly.map((q) => q.id)).toEqual(['ch4-khang-p4-q2']);

    const synOnly = filterPracticeQuestions(
      CH4_VERIFIED_QUESTIONS,
      { ...DEFAULT_PRACTICE_FILTERS, studyMode: 'synthetic', collectionId: 'all' },
      drafts,
      mistakes,
    );
    expect(synOnly.length).toBe(30);
    expect(synOnly.every((q) => q.source.isSynthetic)).toBe(true);

    // Empty state check
    const empty = filterPracticeQuestions(
      CH4_VERIFIED_QUESTIONS,
      {
        ...DEFAULT_PRACTICE_FILTERS,
        studyMode: 'all',
        sourceOrigin: 'real_exam',
        status: 'incorrect',
        difficulty: 'advanced',
      },
      {},
      {},
    );
    expect(empty).toHaveLength(0);
  });

  it('prevents hint, rubric, and internal phase-term leakage across all verified questions', () => {
    for (const q of CH4_VERIFIED_QUESTIONS) {
      expect(q.prompt).not.toMatch(/phase\s*\d/i);
      if (q.manualReviewNote) {
        expect(q.manualReviewNote).not.toMatch(/phase\s*\d/i);
      }
      if (q.rubric) {
        for (const r of q.rubric) {
          expect(r.description, `${q.id}:${r.id}`).not.toContain('AC \\to D');
          expect(r.description, `${q.id}:${r.id}`).not.toContain('CHK \\to A');
          expect(r.description, `${q.id}:${r.id}`).not.toContain('ABG \\to C');
          expect(r.description, `${q.id}:${r.id}`).not.toContain('BE \\to C');
        }
      }
    }
    expect(CH4_BY_ID['ch4-trinh-2025-teste-q3b'].hints.level1).not.toContain('$AB$');
    expect(CH4_BY_ID['ch4-trinh-20232-q3b'].hints.level1).not.toContain('$AB$');
    expect(CH4_BY_ID['ch4-kimanh-2024-1-q5c'].hints.level1).not.toContain('$AC$');
  });

  it('enforces exact partial_final_only wording and keeps pure manual_review non-auto-graded', () => {
    const q2a = CH4_BY_ID['ch4-trinh-2025-teste-q2a'];
    expect(isPartialFinalOnlyQuestion(q2a)).toBe(true);
    const pRes = gradePracticeQuestion(q2a, 'A, B, C, D, E');
    expect(pRes.status).toBe('partial');
    expect(pRes.message).toBe('Kết quả cuối chính xác. Phần lập luận cần tự đối chiếu.');

    const q8 = CH4_BY_ID['ch4-khang-p4-q8'];
    expect(isPartialFinalOnlyQuestion(q8)).toBe(true);
    const q8Res = gradePracticeQuestion(
      q8,
      'HK -> A\nHK -> C\nHK -> G\nDK -> B\nDK -> H\nEGK -> B\nEGK -> C',
    );
    expect(q8Res.status).toBe('partial');
    expect(q8Res.message).toBe('Kết quả cuối chính xác. Phần lập luận cần tự đối chiếu.');

    // Syntax error on q8 stays invalid_input (not incorrect!)
    const q8Bad = gradePracticeQuestion(q8, 'HK invalid syntax');
    expect(q8Bad.status).toBe('invalid_input');

    // Pure manual review never becomes 'correct'
    const q2 = CH4_BY_ID['ch4-trinh-20232-q2'];
    expect(isPureManualReviewQuestion(q2)).toBe(true);
    const q2Res = gradePracticeQuestion(q2, 'AC -> D, AC -> BD');
    expect(q2Res.status).toBe('manual_review');
  });

  it('evaluates dependent question Q3.3 strictly from student Q3.2 answer and invalidates on Q3.2 edits', () => {
    const q3c = CH4_BY_ID['ch4-trinh-2025-teste-q3c'];

    // 1. Missing Q3.2 answer -> informs user, never falls back to referenceDecomposition
    const missing = evaluateDependentQuestion(
      q3c,
      formatDependentQ3cAnswer({ lossless: true, depPreserving: true, explanation: 'test' }),
      '',
    );
    expect(missing.gradeResult.status).toBe('invalid_input');
    expect(missing.studentDecomposition).toBeNull();

    // 2. Student enters a VALID 3NF decomposition in Q3.2 (lossless + dep preserving)
    const validDecomp = 'AD; DE; BC; CF; EFG; GH; AB';
    const goodMatch = evaluateDependentQuestion(
      q3c,
      formatDependentQ3cAnswer({ lossless: true, depPreserving: true, explanation: 'OK' }),
      validDecomp,
    );
    expect(goodMatch.actualLossless).toBe(true);
    expect(goodMatch.actualDepPreserving).toBe(true);
    expect(goodMatch.gradeResult.status).toBe('manual_review');
    expect(goodMatch.gradeResult.message).toContain('chính xác trên phép tách Q3.2 của bạn');

    // 3. Student enters a LOSSY decomposition in Q3.2 (missing AB table)
    const lossyDecomp = 'AD; DE; BC; CF; EFG; GH';
    const evaluatedLossy = evaluateDependentQuestion(
      q3c,
      formatDependentQ3cAnswer({ lossless: true, depPreserving: true, explanation: 'Nhầm' }),
      lossyDecomp,
    );
    expect(evaluatedLossy.actualLossless).toBe(false);
    expect(evaluatedLossy.actualDepPreserving).toBe(true);
    expect(evaluatedLossy.gradeResult.status).toBe('incorrect');

    // Saying lossless=false, depPreserving=true matches their lossy Q3.2 decomposition!
    const honestLossy = evaluateDependentQuestion(
      q3c,
      formatDependentQ3cAnswer({ lossless: false, depPreserving: true, explanation: 'Thiếu AB' }),
      lossyDecomp,
    );
    expect(honestLossy.gradeResult.status).toBe('manual_review');

    // 4. Editing Q3.2 invalidates Q3.3 stale check
    const q3cDraft = applyDraftCheckResult(
      makeDraft(q3c.id, formatDependentQ3cAnswer({ lossless: true, depPreserving: true, explanation: 'OK' })),
      'ans',
      goodMatch.gradeResult,
      2000,
      validDecomp,
    );
    expect(q3cDraft.lastCheckStatus).toBe('manual_review');
    const invalidated = invalidateDependentDraft(q3cDraft, lossyDecomp, 3000);
    expect(invalidated).not.toBeNull();
    expect(invalidated!.lastCheckStatus).toBeUndefined();
    expect(invalidated!.previousCheck?.status).toBe('manual_review');
  });

  it('implements official scoring policy on Khang 2021.2 without assigning 0 to partially correct multi-part groups or fabricating /10 totals', () => {
    const m2021 = CH4_EXAM_BY_ID['exam-khang-gk2-2021-2'];
    // q1a correct, q1b wrong, q2 correct, q3 correct -> C1 earnedPoints = null (NOT 0!), C2 = 4/4, C3 = null
    const snap = evaluateMockExamSubmission(
      m2021,
      {
        'ch4-khang-2021-2-q1a': 'ADE',
        'ch4-khang-2021-2-q1b': 'A -> B', // wrong
        'ch4-khang-2021-2-q2': 'Không mất mát, dòng 4',
        'ch4-khang-2021-2-q3': 'opt-d',
      },
      600,
    );

    expect(snap.scoringPolicyVersion).toBe(OFFICIAL_SCORING_POLICY_VERSION);
    expect(snap.correctCount).toBe(3);
    expect(snap.incorrectCount).toBe(1);
    expect(snap.determinedEarnedPoints).toBe(4);
    expect(snap.determinedMaxPoints).toBe(4);
    expect(snap.recordedOfficialMaxPoints).toBe(9);
    expect(snap.undeterminedMaxPoints).toBe(5);
    expect(snap.undeterminedNote).toContain('chưa xác định');
    expect(snap.undeterminedNote).toContain('Câu 3');
    expect(snap.groupScores[0].officialPoints).toBe(5);
    expect(snap.groupScores[0].earnedPoints).toBeNull();
    expect(snap.groupScores[0].statusLabel).toContain('chưa xác định điểm đạt được');
    expect(snap.groupScores[1].earnedPoints).toBe(4);
    expect(snap.groupScores[2].officialPoints).toBeNull();
    expect(snap.groupScores[2].earnedPoints).toBeNull();

    // When both q1a and q1b are completely correct, C1 confirms full 5 points
    const fullC1 = evaluateMockExamSubmission(
      m2021,
      {
        'ch4-khang-2021-2-q1a': 'ADE',
        'ch4-khang-2021-2-q1b': 'AB -> G\nAB -> H\nAD -> B\nBG -> C\nBG -> K\nDG -> C\nDG -> H',
        'ch4-khang-2021-2-q2': 'Không mất mát, dòng 4',
        'ch4-khang-2021-2-q3': 'opt-d',
      },
      600,
    );
    expect(fullC1.groupScores[0].earnedPoints).toBe(5);
    expect(fullC1.determinedEarnedPoints).toBe(9);
    expect(fullC1.determinedMaxPoints).toBe(9);

    // Re-evaluating an old snapshot's perQuestion keeps answers untouched while correcting groupScores
    const recomputed = computeOfficialScoringSummary(m2021, snap.perQuestion);
    expect(recomputed.groupScores[0].earnedPoints).toBeNull();
    expect(recomputed.determinedEarnedPoints).toBe(4);
    expect(recomputed.recordedOfficialMaxPoints).toBe(9);

    // Synthetic exam has no official points and is labeled synthetic
    const mSyn = CH4_EXAM_BY_ID['exam-synthetic-ch4-gk2'];
    expect(mSyn.source.isSynthetic).toBe(true);
    const synSnap = evaluateMockExamSubmission(mSyn, {}, 120);
    expect(synSnap.determinedEarnedPoints).toBeNull();
    expect(synSnap.determinedMaxPoints).toBeNull();
    expect(synSnap.blankCount).toBe(10);
  });

  it('tracks Mistake Notebook accurately without recording syntax errors and preserves history on later success', () => {
    const q1 = CH4_BY_ID['ch4-khang-p4-q1'];
    const invalidRes = gradeDemoQuestion(q1, 'XYZ_INVALID');
    expect(invalidRes.status).toBe('invalid_input');
    // Caller must only record 'incorrect', never 'invalid_input'
    const wrongRes = gradeDemoQuestion(q1, 'B, D');
    expect(wrongRes.status).toBe('incorrect');

    let rec = recordMistakeAttempt(undefined, q1, 'B, D', wrongRes.message, 'practice', 1000);
    expect(rec.wrongCount).toBe(1);
    expect(rec.reviewStatus).toBe('unresolved');

    rec = recordMistakeAttempt(rec, q1, 'B', wrongRes.message, 'mock_exam', 2000);
    expect(rec.wrongCount).toBe(2);
    expect(rec.wrongHistory).toHaveLength(2);

    rec = markMistakePracticedCorrect(rec, 3000);
    expect(rec.lastPracticedCorrectAt).toBe(3000);
    // History and wrongCount are preserved!
    expect(rec.wrongCount).toBe(2);
    expect(rec.wrongHistory).toHaveLength(2);
  });

  it('computes real Roadmap progress from lessons read, practice drafts, and mock exam submissions', () => {
    const emptyProgress = computeGk2RoadmapProgress({
      lessonProgress: {},
      drafts: {},
      mistakeRecords: {},
      mockExamSessions: [],
    });
    expect(emptyProgress.every((d) => d.status === 'unstarted')).toBe(true);

    // Opening a lesson without marking it read does NOT mark it read,
    // and ungraded drafts / bookmarks NEVER count as graded or completed practice
    const openedOnly: Record<string, LessonProgressRecord> = {
      'k-ch4-fd': { articleId: 'k-ch4-fd', openedAt: 1000 },
    };
    const ungradedDrafts: Record<string, QuestionDraft> = {
      'ch4-khang-p4-q1': { ...makeDraft('ch4-khang-p4-q1', 'B, D'), bookmarked: true },
      'ch4-khang-p5-q1': { ...makeDraft('ch4-khang-p5-q1', ''), scratchpad: 'nhap', bookmarked: true },
    };
    const stillUnstarted = computeGk2RoadmapProgress({
      lessonProgress: openedOnly,
      drafts: ungradedDrafts,
      mistakeRecords: {},
      mockExamSessions: [],
    });
    expect(stillUnstarted[0].lessonsReadCount).toBe(0);
    expect(stillUnstarted[0].questionsInProgressCount).toBe(2);
    expect(stillUnstarted[0].questionsGradedCount).toBe(0);
    expect(stillUnstarted[0].status).toBe('unstarted');

    // Local date string formatting uses local calendar day, not UTC shift
    const lateLocalNight = new Date(2026, 11, 2, 23, 45, 0); // Dec 2, 2026 23:45 local
    expect(getLocalDateString(lateLocalNight)).toBe('2026-12-02');

    // Reading all Day 1 lessons + getting >= 3 Day 1 topic questions right completes Day 1
    const day1Read: Record<string, LessonProgressRecord> = {
      'k-ch4-fd': { articleId: 'k-ch4-fd', openedAt: 1000, markedReadAt: 1100 },
      'k-ch4-armstrong': { articleId: 'k-ch4-armstrong', openedAt: 1000, markedReadAt: 1200 },
      'k-ch4-closure': { articleId: 'k-ch4-closure', openedAt: 1000, markedReadAt: 1300 },
    };
    const day1Drafts: Record<string, QuestionDraft> = {
      'ch4-khang-p4-q1': { ...makeDraft('ch4-khang-p4-q1', 'BDG'), lastCheckStatus: 'correct' },
      'ch4-khang-p5-q1': { ...makeDraft('ch4-khang-p5-q1', 'CD'), lastCheckStatus: 'correct' },
      'ch4-syn-closure-basic': { ...makeDraft('ch4-syn-closure-basic', 'ABCD'), lastCheckStatus: 'correct' },
    };
    const sessions: MockExamSession[] = [
      {
        sessionId: 's1',
        examId: 'exam-khang-gk2-p04',
        examTitle: 'Khang p4',
        isSynthetic: false,
        status: 'submitted',
        durationMinutes: 45,
        startedAt: 1000,
        deadlineAt: 2701000,
        submittedAt: 200000,
        activeQuestionId: 'ch4-khang-p4-q1',
        flaggedQuestionIds: [],
        answers: {},
        chaseGrids: {},
        scratchpads: {},
        selfCheckedRubrics: {},
      },
    ];
    const activeProgress = computeGk2RoadmapProgress({
      lessonProgress: day1Read,
      drafts: day1Drafts,
      mistakeRecords: {},
      mockExamSessions: sessions,
    });
    expect(activeProgress[0].status).toBe('completed');
    expect(activeProgress[6].status).toBe('completed');

    const pacing = computeRecommendedGk2Day('2026-12-02', '2026-12-09', activeProgress);
    expect(pacing.currentDay).toBeGreaterThanOrEqual(2);
    expect(pacing.totalStudyWindowDays).toBe(7);
  });

  it('keeps the Phase 2.4 stores in the current Dexie schema', () => {
    const db = new DbStudioDatabase('dbstudio_test_schema');
    expect(db.verno).toBe(8);
    const tableNames = db.tables.map((t) => t.name).sort();
    expect(tableNames).toEqual([
      'finalMockExamSessions',
      'lessonProgress',
      'mistakeRecords',
      'mockExamSessions',
      'personalDocuments',
      'preferences',
      'sqlDrafts',
      'sqlExamGradingResults',
      'sqlExamSubmissions',
      'sqlMockExamSessions',
      'theoryDrafts',
    ]);
  });

  it('accepts multiple valid answers and invalidates stale check on edit', () => {
    const qDecomp = CH4_BY_ID['ch4-khang-2021-2-q1a'];
    expect(gradeDemoQuestion(qDecomp, 'ADE').status).toBe('correct');
    let d = makeDraft(qDecomp.id, 'ADE');
    d = applyDraftCheckResult(d, 'ADE', gradeDemoQuestion(qDecomp, 'ADE'), 1000);
    expect(d.lastCheckStatus).toBe('correct');
    d = updateDraftAnswerInput(d, 'AD', 2000);
    expect(d.lastCheckStatus).toBeUndefined();
    expect(d.previousCheck?.status).toBe('correct');
  });
});
