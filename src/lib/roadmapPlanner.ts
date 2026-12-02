import type {
  Chapter4Question,
  DayStatus,
  LessonProgressRecord,
  MistakeRecord,
  MockExamSession,
  QuestionDraft,
} from '@/types/spec';
import { CH4_VERIFIED_QUESTIONS } from '@/data/questionBank';
import {
  getEffectivePracticeStatus,
  isPartialFinalOnlyQuestion,
  isPureManualReviewQuestion,
} from './demoGrader';
import { daysUntilDate, getLocalDateString, parseLocalDate } from './dateUtils';

export interface Gk2RoadmapDayConfig {
  day: number;
  title: string;
  subtitle: string;
  knowledgeIds: string[];
  topicIds: string[];
  requiresMockExam?: boolean;
}

export const GK2_ROADMAP_DAYS: Gk2RoadmapDayConfig[] = [
  {
    day: 1,
    title: 'Ngày 1: PTH, Armstrong, bao đóng',
    subtitle: 'Khái niệm phụ thuộc hàm, hệ tiên đề Armstrong và Thuật toán 1 tính X⁺.',
    knowledgeIds: ['k-ch4-fd', 'k-ch4-armstrong', 'k-ch4-closure'],
    topicIds: ['fd-closure', 'armstrong-axioms'],
  },
  {
    day: 2,
    title: 'Ngày 2: Khóa ứng viên, TN/TĐ/TG',
    subtitle: 'Thuật toán 2 tìm 1 khóa tối thiểu và phân hoạch TN/TĐ/TG tìm mọi khóa ứng viên.',
    knowledgeIds: ['k-ch4-keys', 'k-ch4-candidate-keys', 'k-ch4-all-candidate-keys', 'k-ch4-closure-cardinality'],
    topicIds: ['candidate-keys', 'closure-cardinality'],
  },
  {
    day: 3,
    title: 'Ngày 3: Phủ tối thiểu, tương đương PTH',
    subtitle: 'Thuật toán 3 (phủ không dư thừa), Thuật toán 4 (phủ tối thiểu) và kiểm tra F ≡ G.',
    knowledgeIds: ['k-ch4-non-redundant', 'k-ch4-minimal-cover', 'k-ch4-equivalence'],
    topicIds: ['minimal-cover', 'non-redundant-cover', 'fd-equivalence'],
  },
  {
    day: 4,
    title: 'Ngày 4: 1NF, 2NF, 3NF, BCNF',
    subtitle: 'Phân biệt thuộc tính khóa/không khóa, điều kiện vi phạm 2NF, 3NF và BCNF.',
    knowledgeIds: ['k-ch4-nf', 'k-ch4-1nf', 'k-ch4-2nf', 'k-ch4-3nf', 'k-ch4-bcnf'],
    topicIds: ['normal-form-1nf', 'normal-form-2nf', 'normal-form-3nf', 'normal-form-bcnf'],
  },
  {
    day: 5,
    title: 'Ngày 5: Chase, hình chiếu, bảo toàn PTH',
    subtitle: 'Thuật toán 5 (bảng a_j/b_ij), định lý tách đôi, chiếu Π_S(F) và bảo toàn PTH.',
    knowledgeIds: ['k-ch4-projection', 'k-ch4-lossless-join', 'k-ch4-chase', 'k-ch4-dep-preservation'],
    topicIds: ['fd-projection', 'chase-algorithm', 'lossless-join', 'dependency-preservation'],
  },
  {
    day: 6,
    title: 'Ngày 6: Phân rã, tổng hợp 3NF, tự luận',
    subtitle: 'Thuật toán tổng hợp 3NF, phân rã BCNF và luyện trình bày tự luận GK2.',
    knowledgeIds: ['k-ch4-decomposition', 'k-ch4-synthesis-3nf', 'k-ch4-decomposition-bcnf'],
    topicIds: ['synthesis-3nf', 'decomposition'],
  },
  {
    day: 7,
    title: 'Ngày 7: Thi thử, ôn câu sai',
    subtitle: 'Hoàn thành ít nhất 1 đề thi thử GK2 hoàn chỉnh và rà soát Sổ tay lỗi sai.',
    knowledgeIds: [],
    topicIds: [],
    requiresMockExam: true,
  },
];

export interface RoadmapDayProgress {
  config: Gk2RoadmapDayConfig;
  status: DayStatus;
  lessonsReadCount: number;
  lessonsTotal: number;
  questionsInProgressCount: number;
  questionsGradedCount: number;
  questionsCorrectCount: number;
  questionsIncorrectCount: number;
  questionsPartialCount: number;
  questionsManualReviewedCount: number;
  questionsTotal: number;
  mockExamsSubmittedCount: number;
  unresolvedMistakesCount: number;
  recommendedQuestionId: string | null;
  recommendedArticleId: string | null;
}

export function computeGk2RoadmapProgress(params: {
  lessonProgress: Record<string, LessonProgressRecord>;
  drafts: Record<string, QuestionDraft>;
  mistakeRecords: Record<string, MistakeRecord>;
  mockExamSessions: MockExamSession[];
}): RoadmapDayProgress[] {
  const { lessonProgress, drafts, mistakeRecords, mockExamSessions } = params;
  const submittedExamsCount = mockExamSessions.filter((s) => s.status === 'submitted').length;
  const unresolvedMistakesCount = Object.values(mistakeRecords).filter(
    (m) => m.reviewStatus !== 'reviewed',
  ).length;

  return GK2_ROADMAP_DAYS.map((config) => {
    const lessonsReadCount = config.knowledgeIds.filter((id) =>
      Boolean(lessonProgress[id]?.markedReadAt),
    ).length;

    const matchingQuestions: Chapter4Question[] = config.requiresMockExam
      ? []
      : CH4_VERIFIED_QUESTIONS.filter((q) =>
          q.topicIds.some((t) => config.topicIds.includes(t)),
        );

    let inProgress = 0;
    let graded = 0;
    let correct = 0;
    let incorrect = 0;
    let partial = 0;
    let selfAssessed = 0;
    let firstUnfinishedId: string | null = null;

    for (const q of matchingQuestions) {
      const d = drafts[q.id];
      const eff = getEffectivePracticeStatus(q, d);
      if (eff === 'in_progress') {
        inProgress += 1;
      } else if (eff !== 'unstarted') {
        // Only count actually checked/submitted questions into `graded`, never drafts or bookmarks
        graded += 1;
      }

      if (eff === 'correct') correct += 1;
      else if (eff === 'incorrect') incorrect += 1;
      else if (eff === 'partial') partial += 1;

      if (
        (isPartialFinalOnlyQuestion(q) || isPureManualReviewQuestion(q)) &&
        d?.selfAssessmentStatus === 'passed'
      ) {
        selfAssessed += 1;
      }
      if (!firstUnfinishedId && eff !== 'correct') {
        firstUnfinishedId = q.id;
      }
    }

    let status: DayStatus = 'unstarted';
    if (config.requiresMockExam) {
      if (submittedExamsCount > 0 && unresolvedMistakesCount === 0) {
        status = 'completed';
      } else if (
        submittedExamsCount > 0 ||
        Object.keys(mistakeRecords).length > 0
      ) {
        status = 'in_progress';
      }
    } else {
      const allLessonsRead =
        config.knowledgeIds.length === 0 || lessonsReadCount >= config.knowledgeIds.length;
      const enoughPassed =
        correct + selfAssessed >= Math.min(3, matchingQuestions.length);
      if (allLessonsRead && enoughPassed) {
        status = 'completed';
      } else if (lessonsReadCount > 0 || graded > 0) {
        status = 'in_progress';
      }
    }

    return {
      config,
      status,
      lessonsReadCount,
      lessonsTotal: config.knowledgeIds.length,
      questionsInProgressCount: inProgress,
      questionsGradedCount: graded,
      questionsCorrectCount: correct,
      questionsIncorrectCount: incorrect,
      questionsPartialCount: partial,
      questionsManualReviewedCount: selfAssessed,
      questionsTotal: matchingQuestions.length,
      mockExamsSubmittedCount: submittedExamsCount,
      unresolvedMistakesCount,
      recommendedQuestionId: firstUnfinishedId ?? matchingQuestions[0]?.id ?? null,
      recommendedArticleId:
        config.knowledgeIds.find((id) => !lessonProgress[id]?.markedReadAt) ??
        config.knowledgeIds[0] ??
        null,
    };
  });
}

/**
 * Computes the adaptive recommended GK2 day (1..7) using local calendar dates
 * (never UTC ISO strings that can shift day boundaries).
 */
export function computeRecommendedGk2Day(
  studyStartDate: string,
  gk2ExamDate: string,
  progress: RoadmapDayProgress[],
  now: Date = new Date(),
): { currentDay: number; scheduledDay: number; daysRemaining: number; totalStudyWindowDays: number } {
  const daysRemaining = daysUntilDate(gk2ExamDate, now) ?? 0;
  const startDate = parseLocalDate(studyStartDate);
  const examDate = parseLocalDate(gk2ExamDate);
  const todayLocal = parseLocalDate(getLocalDateString(now))!;

  const totalStudyWindowDays =
    startDate && examDate
      ? Math.max(1, Math.round((examDate.getTime() - startDate.getTime()) / 86_400_000))
      : 7;
  const elapsedDays = startDate
    ? Math.max(0, Math.round((todayLocal.getTime() - startDate.getTime()) / 86_400_000))
    : 0;
  const ratio = Math.min(1, elapsedDays / totalStudyWindowDays);
  const scheduledDay = Math.min(7, Math.max(1, Math.floor(ratio * 7) + 1));

  const firstIncomplete = progress.find((p) => p.status !== 'completed');
  const currentDay = firstIncomplete ? Math.max(firstIncomplete.config.day, scheduledDay) : 7;

  return { currentDay, scheduledDay, daysRemaining, totalStudyWindowDays };
}
