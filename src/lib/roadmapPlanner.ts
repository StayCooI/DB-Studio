import type {
  Chapter4Question,
  DayStatus,
  FinalMockExamSession,
  LessonProgressRecord,
  MistakeRecord,
  MockExamSession,
  QuestionDraft,
  SqlDemoQuestion,
  SqlDraft,
} from '@/types/spec';
import type { ExamGradingResult } from '@/features/sql-mock-exam/examGrading';
import type { SqlMockExamSession } from '@/features/sql-mock-exam/sqlMockExam';
import { CH4_BY_ID, CH4_VERIFIED_QUESTIONS } from '@/data/questionBank';
import { ALL_KNOWLEDGE_ARTICLES, ALL_KNOWLEDGE_BY_ID } from '@/data/knowledgeLibrary';
import {
  FINAL_THEORY_CHAPTER_LABELS,
  FINAL_THEORY_VERIFIED_QUESTIONS,
} from '@/data/finalTheoryBank';
import { ALL_VERIFIED_SQL_QUESTIONS, OFFICIAL_VERIFIED_SQL_QUESTIONS, SQL_PATTERNS } from '@/lib/sqlExamSets';
import {
  GK2_ROADMAP_DAYS,
  buildRoadmapScopeId,
  classifySqlQuestionSkill,
  resolveRoadmapDayScope,
  type Gk2RoadmapDayConfig,
  type SqlSkillGroup,
} from './roadmapScope';
import {
  getEffectivePracticeStatus,
  isPartialFinalOnlyQuestion,
  isPureManualReviewQuestion,
} from './demoGrader';
import { daysUntilDate, getLocalDateString, parseLocalDate } from './dateUtils';
import { isMistakeResolved } from './mistakeService';

export {
  GK2_ROADMAP_DAYS,
  classifySqlQuestionSkill,
  type Gk2RoadmapDayConfig,
  type SqlSkillGroup,
};

export interface RoadmapDayProgress {
  scopeId?: string;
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
  questionIds?: string[];
}

export interface RoadmapSourceRef {
  materialId: string;
  pages?: number[];
  label?: string;
}

const GK2_DAY_SOURCE_REFS: Record<number, RoadmapSourceRef[]> = {
  1: [{ materialId: 'slide-khang-c4', pages: [1, 14] }],
  2: [{ materialId: 'slide-khang-c4', pages: [15, 22] }, { materialId: 'exam-khang-gk', pages: [4, 5] }],
  3: [{ materialId: 'slide-khang-c4', pages: [23, 30] }, { materialId: 'slide-hust-07-fd' }],
  4: [{ materialId: 'slide-khang-c4', pages: [31, 42] }, { materialId: 'slide-hust-08-norm' }],
  5: [{ materialId: 'slide-khang-c4', pages: [43, 50] }, { materialId: 'exam-khang-gk', pages: [8] }],
  6: [{ materialId: 'slide-khang-c4', pages: [51, 55] }, { materialId: 'exam-kim-anh-gk' }],
  7: [{ materialId: 'exam-khang-gk' }, { materialId: 'exam-phuong-gk' }, { materialId: 'exam-trinh-gk' }],
};

export function getGk2DaySourceRefs(day: number): RoadmapSourceRef[] {
  return GK2_DAY_SOURCE_REFS[day] ?? [];
}

export function computeGk2RoadmapProgress(params: {
  lessonProgress: Record<string, LessonProgressRecord>;
  drafts: Record<string, QuestionDraft>;
  mistakeRecords: Record<string, MistakeRecord>;
  mockExamSessions: MockExamSession[];
}): RoadmapDayProgress[] {
  const { lessonProgress, drafts, mistakeRecords, mockExamSessions } = params;
  const submittedExamsCount = mockExamSessions.filter((s) => s.status === 'submitted').length;
  const gk2IdSet = new Set(CH4_VERIFIED_QUESTIONS.map((q) => q.id));
  const gk2Mistakes = Object.values(mistakeRecords).filter(
    (m) => gk2IdSet.has(m.questionId) || m.examTrack === 'gk2',
  );
  const unresolvedMistakesCount = gk2Mistakes.filter(
    (m) => !isMistakeResolved(m),
  ).length;

  return GK2_ROADMAP_DAYS.map((config) => {
    const scope = resolveRoadmapDayScope('gk2', config.day);
    const lessonsReadCount = config.knowledgeIds.filter((id) =>
      Boolean(lessonProgress[id]?.markedReadAt),
    ).length;

    const matchingQuestions: Chapter4Question[] = config.requiresMockExam
      ? []
      : (scope?.questionIds ?? [])
          .map((id) => CH4_BY_ID[id])
          .filter((q): q is Chapter4Question => Boolean(q));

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
        gk2Mistakes.length > 0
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
      scopeId: buildRoadmapScopeId('gk2', config.day),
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
      questionIds: matchingQuestions.map((q) => q.id),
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

export interface UnifiedRoadmapSummary {
  sqlLab: {
    status: DayStatus;
    sqlDraftsCount: number;
    sqlGradedPassedCount: number;
    sqlTotalQuestions: number;
    sqlAutoGradedTotal: number;
    sqlSelfCheckTotal: number;
    sqlMixedCount: number;
    sqlPatternsTotal: number;
    sqlMockExamsSubmittedCount: number;
  };
  finalTheory: {
    status: DayStatus;
    lessonsReadCount: number;
    lessonsTotal: number;
    questionsCorrectCount: number;
    questionsGradedCount: number;
    questionsTotal: number;
    finalMockExamsSubmittedCount: number;
    byChapter: {
      chapterId: string;
      label: string;
      correctCount: number;
      totalCount: number;
    }[];
  };
}

export function computeUnifiedRoadmapSummary(params: {
  lessonProgress: Record<string, LessonProgressRecord>;
  theoryDrafts: Record<string, QuestionDraft>;
  sqlDrafts: Record<string, SqlDraft>;
  sqlMockExamSessions: SqlMockExamSession[];
  finalMockExamSessions: FinalMockExamSession[];
}): UnifiedRoadmapSummary {
  const {
    lessonProgress,
    theoryDrafts,
    sqlDrafts,
    sqlMockExamSessions,
    finalMockExamSessions,
  } = params;

  const sqlDraftsCount = Object.values(sqlDrafts).filter((d) => d.code.trim().length > 0).length;
  const sqlGradedPassedCount = OFFICIAL_VERIFIED_SQL_QUESTIONS.filter(
    (q) => Boolean(sqlDrafts[q.id]?.lastGradePassed),
  ).length;
  const sqlAutoGradedTotal = OFFICIAL_VERIFIED_SQL_QUESTIONS.filter(
    (q) => ['result_set', 'schema', 'state', 'behavior'].includes(q.gradingMode) && q.testCaseIds.length > 0,
  ).length;
  const sqlSelfCheckTotal = OFFICIAL_VERIFIED_SQL_QUESTIONS.length - sqlAutoGradedTotal;
  const sqlMixedCount = OFFICIAL_VERIFIED_SQL_QUESTIONS.filter((q) => Boolean(q.rubric?.length) && q.testCaseIds.length > 0).length;
  const sqlMockExamsSubmittedCount = sqlMockExamSessions.filter(
    (s) => s.status === 'submitted' || s.status === 'expired',
  ).length;
  let sqlStatus: DayStatus = 'unstarted';
  if (sqlMockExamsSubmittedCount > 0 && sqlGradedPassedCount >= 6) {
    sqlStatus = 'completed';
  } else if (sqlDraftsCount > 0 || sqlMockExamsSubmittedCount > 0) {
    sqlStatus = 'in_progress';
  }

  const lessonsReadCount = ALL_KNOWLEDGE_ARTICLES.filter((a) =>
    Boolean(lessonProgress[a.id]?.markedReadAt),
  ).length;

  let questionsCorrectCount = 0;
  let questionsGradedCount = 0;
  const chapterOrder = ['ch1-2', 'ch3', 'ch4', 'ch5', 'ch6'];
  const chapterCounts = Object.fromEntries(
    chapterOrder.map((ch) => [ch, { correct: 0, total: 0 }]),
  );

  for (const q of FINAL_THEORY_VERIFIED_QUESTIONS) {
    const d = theoryDrafts[q.id];
    const isCorrect =
      d?.lastCheckStatus === 'correct' || d?.selfAssessmentStatus === 'passed';
    if (d?.lastCheckStatus) questionsGradedCount += 1;
    if (isCorrect) questionsCorrectCount += 1;
    if (chapterCounts[q.chapterId]) {
      chapterCounts[q.chapterId].total += 1;
      if (isCorrect) chapterCounts[q.chapterId].correct += 1;
    }
  }

  const finalMockExamsSubmittedCount = finalMockExamSessions.filter(
    (s) => s.status === 'submitted',
  ).length;

  let finalStatus: DayStatus = 'unstarted';
  if (finalMockExamsSubmittedCount > 0 && questionsCorrectCount >= 15) {
    finalStatus = 'completed';
  } else if (
    lessonsReadCount > 0 ||
    questionsGradedCount > 0 ||
    finalMockExamsSubmittedCount > 0
  ) {
    finalStatus = 'in_progress';
  }

  return {
    sqlLab: {
      status: sqlStatus,
      sqlDraftsCount,
      sqlGradedPassedCount,
      sqlTotalQuestions: OFFICIAL_VERIFIED_SQL_QUESTIONS.length,
      sqlAutoGradedTotal,
      sqlSelfCheckTotal,
      sqlMixedCount,
      sqlPatternsTotal: SQL_PATTERNS.length,
      sqlMockExamsSubmittedCount,
    },
    finalTheory: {
      status: finalStatus,
      lessonsReadCount,
      lessonsTotal: ALL_KNOWLEDGE_ARTICLES.length,
      questionsCorrectCount,
      questionsGradedCount,
      questionsTotal: FINAL_THEORY_VERIFIED_QUESTIONS.length,
      finalMockExamsSubmittedCount,
      byChapter: chapterOrder.map((chapterId) => ({
        chapterId,
        label: FINAL_THEORY_CHAPTER_LABELS[chapterId] ?? chapterId,
        correctCount: chapterCounts[chapterId]?.correct ?? 0,
        totalCount: chapterCounts[chapterId]?.total ?? 0,
      })),
    },
  };
}

export interface DetailedRoadmapDay {
  scopeId?: string;
  day: number;
  title: string;
  subtitle?: string;
  description: string;
  completionCriteria: string;
  targetRoute: 'sql' | 'sql-library' | 'sql-mock-exam' | 'library' | 'final-practice' | 'final-mock-exam' | 'mistakes';
  targetId?: string;
  targetQuestionId?: string;
  lessonIds?: string[];
  sqlPatternIds?: string[];
  questionIds?: string[];
  sourceRefs?: RoadmapSourceRef[];
  correctCount?: number;
  totalCount?: number;
  lessonsReadCount?: number;
  lessonsTotal?: number;
  unresolvedMistakesCount?: number;
  targetLabel: string;
  status: DayStatus;
  progressLabel: string;
}

export function computeSqlLabRoadmapDays(params: {
  sqlDrafts: Record<string, SqlDraft>;
  sqlMockExamSessions: SqlMockExamSession[];
  sqlExamGradingResults?: ExamGradingResult[];
  mistakeRecords?: Record<string, MistakeRecord>;
  lessonProgress?: Record<string, { markedReadAt?: number | null }>;
}): DetailedRoadmapDay[] {
  const {
    sqlDrafts,
    sqlMockExamSessions,
    sqlExamGradingResults = [],
    mistakeRecords = {},
  } = params;

  const bySkill: Record<SqlSkillGroup, SqlDemoQuestion[]> = {
    DDL_DML: [],
    SELECT_JOIN: [],
    GROUP_SUBQUERY: [],
    VIEW: [],
    PROCEDURE: [],
    TRIGGER_CONSTRAINT: [],
  };
  for (const q of OFFICIAL_VERIFIED_SQL_QUESTIONS) {
    bySkill[classifySqlQuestionSkill(q)].push(q);
  }

  const skillPatterns: Record<SqlSkillGroup, string[]> = {
    DDL_DML: ['create-table', 'mysql-data-types', 'table-constraints', 'check-constraint', 'alter-table', 'insert-into', 'update-delete-basics', 'unique-index'],
    SELECT_JOIN: ['select-basics', 'where-conditions', 'logical-operators', 'null-check', 'distinct', 'order-limit', 'inner-join', 'left-join-null', 'self-join', 'union'],
    GROUP_SUBQUERY: ['aggregate-functions', 'group-by-having', 'conditional-aggregation', 'subqueries-basics', 'not-exists', 'top-n-ties', 'relational-division', 'date-functions', 'string-functions', 'case-when'],
    VIEW: ['create-view'],
    PROCEDURE: ['stored-procedure', 'procedure-variables', 'procedure-control-flow', 'procedure-out-inout'],
    TRIGGER_CONSTRAINT: ['create-trigger', 'business-rule-check'],
  };

  const skillSourceRefs: Record<SqlSkillGroup, RoadmapSourceRef[]> = {
    DDL_DML: [{ materialId: 'lab-guide-1' }, { materialId: 'lab-slide-2' }],
    SELECT_JOIN: [{ materialId: 'lab-slide-2' }, { materialId: 'lab-slide-3' }],
    GROUP_SUBQUERY: [{ materialId: 'lab-slide-3' }, { materialId: 'lab-guide-2' }],
    VIEW: [{ materialId: 'lab-slide-4' }, { materialId: 'lab-guide-3' }],
    PROCEDURE: [{ materialId: 'lab-slide-4' }, { materialId: 'lab-guide-3' }],
    TRIGGER_CONSTRAINT: [{ materialId: 'lab-slide-4' }, { materialId: 'lab-ck-20252' }],
  };

  const evalSkill = (dayNum: number, skill: SqlSkillGroup, targetCount: number) => {
    const scope = resolveRoadmapDayScope('sql_lab', dayNum);
    const scopeIds = new Set(scope?.questionIds ?? []);
    const qs = scopeIds.size > 0
      ? OFFICIAL_VERIFIED_SQL_QUESTIONS.filter((q) => scopeIds.has(q.id))
      : bySkill[skill];
    const passed = qs.filter((q) => Boolean(sqlDrafts[q.id]?.lastGradePassed)).length;
    const selfChecked = qs.filter((q) => !q.testCaseIds.length && Boolean(sqlDrafts[q.id]?.selfCheckConfirmed)).length;
    const drafted = qs.filter((q) => (sqlDrafts[q.id]?.code ?? '').trim().length > 0).length;
    const done = qs.length > 0 && passed >= Math.min(targetCount, qs.length);
    const started = passed > 0 || selfChecked > 0 || drafted > 0;
    const status: DayStatus = done ? 'completed' : started ? 'in_progress' : 'unstarted';
    const progressLabel = done
      ? `${passed}/${targetCount} đạt chuẩn`
      : passed > 0
        ? `${passed}/${targetCount} đã chấm đúng`
        : selfChecked > 0
          ? `${selfChecked} Self-Check (cần auto-grade)`
          : drafted > 0
            ? `${drafted} draft (chưa chấm đúng)`
            : `0/${targetCount} câu`;
    return {
      questionIds: qs.map((q) => q.id),
      targetQuestionId: qs[0]?.id,
      sqlPatternIds: skillPatterns[skill],
      sourceRefs: skillSourceRefs[skill],
      correctCount: passed,
      totalCount: qs.length,
      status,
      progressLabel,
    };
  };

  const sqlIdSet = new Set(ALL_VERIFIED_SQL_QUESTIONS.map((q) => q.id));
  const sqlMistakes = Object.values(mistakeRecords).filter(
    (m) => sqlIdSet.has(m.questionId) || m.examTrack === 'sql_lab',
  );
  const unresolvedSqlMistakes = sqlMistakes.filter((m) => !isMistakeResolved(m)).length;

  const submittedCount = sqlMockExamSessions.filter(
    (s) => s.status === 'submitted' || s.status === 'expired',
  ).length;
  const gradedMocksCount = sqlExamGradingResults.filter(
    (r) => r.summary?.status === 'complete' || (r.summary?.counts?.graded ?? 0) > 0,
  ).length;
  const mockStatus: DayStatus =
    gradedMocksCount >= 1 && unresolvedSqlMistakes === 0
      ? 'completed'
      : submittedCount > 0 || unresolvedSqlMistakes > 0
        ? 'in_progress'
        : 'unstarted';
  const mockLabel =
    gradedMocksCount >= 1
      ? unresolvedSqlMistakes > 0
        ? `${gradedMocksCount}/1 đề đã chấm · Còn ${unresolvedSqlMistakes} lỗi SQL`
        : `${gradedMocksCount}/1 đề đã chấm`
      : submittedCount > 0
        ? 'Đã nộp · Chưa chấm'
        : '0/1 đề đã chấm';

  const d1 = evalSkill(1, 'DDL_DML', 2);
  const d2 = evalSkill(2, 'SELECT_JOIN', 2);
  const d3 = evalSkill(3, 'GROUP_SUBQUERY', 2);
  const d4 = evalSkill(4, 'VIEW', 1);
  const d5 = evalSkill(5, 'PROCEDURE', 1);
  const d6 = evalSkill(6, 'TRIGGER_CONSTRAINT', 1);

  const sqlDays: DetailedRoadmapDay[] = [
    { day: 1, title: 'Ngày 1 (Kế hoạch): Schema, DDL & DML', subtitle: 'Khởi tạo bảng, khóa chính/ngoài và dữ liệu mẫu MySQL 8.4', description: 'Tạo bảng, khóa chính/ngoài, ràng buộc CHECK và INSERT/UPDATE/DELETE trên MySQL 8.4.', completionCriteria: 'Chấm đúng ≥ 2 câu thuộc nhóm DDL/DML.', targetRoute: 'sql', targetLabel: 'Luyện DDL/DML', ...d1 },
    { day: 2, title: 'Ngày 2 (Kế hoạch): SELECT, JOIN & Lọc điều kiện', subtitle: 'Truy vấn kết nối đa bảng và xử lý NULL đúng chuẩn', description: 'Thành thạo INNER/LEFT JOIN nhiều bảng, WHERE, LIKE và xử lý NULL.', completionCriteria: 'Chấm đúng ≥ 2 câu thuộc nhóm SELECT/JOIN.', targetRoute: 'sql', targetLabel: 'Luyện SELECT/JOIN', ...d2 },
    { day: 3, title: 'Ngày 3 (Kế hoạch): GROUP BY, HAVING & Subquery', subtitle: 'Gom nhóm, lọc nhóm, NOT EXISTS và phép chia SQL', description: 'Gom nhóm, hàm gộp, truy vấn con lồng nhau và NOT EXISTS.', completionCriteria: 'Chấm đúng ≥ 2 câu thuộc nhóm GROUP BY/Subquery.', targetRoute: 'sql', targetLabel: 'Luyện GROUP BY', ...d3 },
    { day: 4, title: 'Ngày 4 (Kế hoạch): VIEW & Truy vấn tổng hợp', subtitle: 'Đóng gói báo cáo dùng lại bằng khung nhìn', description: 'Tạo khung nhìn (CREATE VIEW) và truy vấn lại trên khung nhìn.', completionCriteria: 'Chấm đúng ≥ 1 câu thuộc nhóm VIEW.', targetRoute: 'sql', targetLabel: 'Luyện VIEW', ...d4 },
    { day: 5, title: 'Ngày 5 (Kế hoạch): Stored Procedure & Function', subtitle: 'Thủ tục lưu trữ, DELIMITER // và tham số IN/OUT', description: 'Viết thủ tục/hàm với DELIMITER //, tham số IN/OUT và biến cục bộ.', completionCriteria: 'Chấm đúng ≥ 1 câu thuộc nhóm Procedure.', targetRoute: 'sql', targetLabel: 'Luyện Procedure', ...d5 },
    { day: 6, title: 'Ngày 6 (Kế hoạch): TRIGGER & Ràng buộc nâng cao', subtitle: 'Trigger BEFORE/AFTER và kiểm soát toàn vẹn nghiệp vụ', description: 'Trigger BEFORE/AFTER kiểm tra toàn vẹn nghiệp vụ và SIGNAL SQLSTATE.', completionCriteria: 'Chấm đúng ≥ 1 câu thuộc nhóm Trigger/Behavior.', targetRoute: 'sql', targetLabel: 'Luyện Trigger', ...d6 },
    { day: 7, title: 'Ngày 7 (Kế hoạch): Thi thử CK Lab & Ôn lỗi', subtitle: 'Thi thử hoàn chỉnh 60–90 phút và rà soát lỗi SQL', description: 'Làm 1 đề thi thử SQL Mock Exam, hoàn thành chấm trên MySQL 8.4 và ôn lại các lỗi SQL.', completionCriteria: 'Nộp và hoàn thành chấm ≥ 1 phiên Thi thử SQL và không còn lỗi SQL chưa khắc phục.', targetRoute: 'sql-mock-exam', targetLabel: 'Thi thử CK Lab', sourceRefs: [{ materialId: 'lab-ck-20252' }, { materialId: 'lab-ck-20242' }], unresolvedMistakesCount: unresolvedSqlMistakes, status: mockStatus, progressLabel: mockLabel },
  ];
  return sqlDays.map((item) => ({
    ...item,
    scopeId: buildRoadmapScopeId('sql_lab', item.day),
  }));
}

export function computeFinalTheoryRoadmapDays(params: {
  lessonProgress: Record<string, { markedReadAt?: number | null }>;
  theoryDrafts: Record<string, { lastCheckStatus?: string; selfAssessmentStatus?: string }>;
  finalMockExamSessions: FinalMockExamSession[];
  mistakeRecords?: Record<string, MistakeRecord>;
}): DetailedRoadmapDay[] {
  const { lessonProgress, theoryDrafts, finalMockExamSessions, mistakeRecords = {} } = params;

  const isLessonRead = (id: string) => Boolean(lessonProgress[id]?.markedReadAt);
  const isQuestionCorrect = (qId: string) =>
    theoryDrafts[qId]?.lastCheckStatus === 'correct' ||
    theoryDrafts[qId]?.selfAssessmentStatus === 'passed';

  const lessonTitle = (id: string) => ALL_KNOWLEDGE_BY_ID[id]?.title ?? id;

  const evalDay = (dayNum: number, lessonIds: string[], threshold: number, sourceRefs?: RoadmapSourceRef[]) => {
    const scope = resolveRoadmapDayScope('final_theory', dayNum);
    const lidSet = new Set(lessonIds);
    const qIds =
      scope && scope.questionIds.length > 0
        ? scope.questionIds
        : FINAL_THEORY_VERIFIED_QUESTIONS.filter((q) =>
            q.relatedKnowledgeIds.some((kid) => lidSet.has(kid)),
          ).map((q) => q.id);
    const reqCount = Math.min(threshold, qIds.length);
    const correct = qIds.filter(isQuestionCorrect).length;
    const readCount = lessonIds.filter(isLessonRead).length;
    const done = readCount === lessonIds.length && correct >= reqCount;
    const started = readCount > 0 || correct > 0;
    return {
      lessonIds,
      questionIds: qIds,
      targetId: lessonIds[0],
      targetQuestionId: qIds[0],
      sourceRefs,
      correctCount: correct,
      totalCount: qIds.length,
      lessonsReadCount: readCount,
      lessonsTotal: lessonIds.length,
      done,
      started,
      label: `${correct}/${reqCount} câu đúng · ${readCount}/${lessonIds.length} bài`,
    };
  };

  const d1 = evalDay(1, ['k-ch12-db-overview', 'k-ch12-data-models'], 3, [{ materialId: 'slide-it3090-01' }, { materialId: 'slide-khang-c12' }]);
  const d2 = evalDay(2, ['k-ch12-er-model', 'k-ch12-er-to-relational'], 4, [{ materialId: 'slide-it3090-06' }, { materialId: 'slide-khang-c12' }]);
  const d3 = evalDay(3, ['k-ch3-ra-basics'], 3, [{ materialId: 'slide-it3090-05' }, { materialId: 'slide-khang-c3' }]);
  const d4 = evalDay(4, ['k-ch3-ra-join-division'], 3, [{ materialId: 'slide-khang-c3' }]);
  const d5 = evalDay(5, ['k-ch3-sql-ddl-dml', 'k-ch3-sql-queries'], 4, [{ materialId: 'slide-it3090-06' }]);
  const d6 = evalDay(6, ['k-ch4-armstrong', 'k-ch4-closure', 'k-ch4-keys'], 3, [{ materialId: 'slide-hust-07-fd' }, { materialId: 'slide-khang-c4' }]);
  const d7 = evalDay(7, ['k-ch4-minimal-cover', 'k-ch4-non-redundant', 'k-ch4-equivalence', 'k-ch4-1nf', 'k-ch4-2nf', 'k-ch4-3nf', 'k-ch4-nf'], 3, [{ materialId: 'slide-hust-08-norm' }]);
  const d8 = evalDay(8, ['k-ch4-lossless-join', 'k-ch4-chase', 'k-ch4-projection', 'k-ch4-dep-preservation', 'k-ch4-synthesis-3nf', 'k-ch4-decomposition-bcnf', 'k-ch4-decomposition'], 3, [{ materialId: 'slide-khang-c4' }]);
  const d9 = evalDay(9, ['k-ch5-query-processing'], 2, [{ materialId: 'slide-it3090-10' }, { materialId: 'slide-khang-c56' }]);
  const d10 = evalDay(10, ['k-ch5-ra-optimization'], 3, [{ materialId: 'slide-it3090-10' }, { materialId: 'slide-khang-c56' }]);
  const d11 = evalDay(11, ['k-ch5-join-cost-trees'], 4, [{ materialId: 'slide-it3090-10' }, { materialId: 'slide-khang-c56' }]);
  const d12 = evalDay(12, ['k-ch6-storage-indexing'], 4, [{ materialId: 'slide-it3090-11' }, { materialId: 'slide-khang-c56' }]);
  const d13 = evalDay(13, ['k-ch6-transactions-recovery', 'k-ch6-concurrency-schedules'], 4, [{ materialId: 'slide-it3090-13t' }, { materialId: 'slide-khang-c56' }]);
  const d14 = evalDay(14, ['k-ch6-logging-checkpoint', 'k-ch6-security-views', 'k-ch6-integrity-triggers'], 4, [{ materialId: 'slide-it3090-13t' }, { materialId: 'slide-it3090-13s' }]);

  const submittedMocks = finalMockExamSessions.filter((s) => s.status === 'submitted').length;
  const totalCorrect = FINAL_THEORY_VERIFIED_QUESTIONS.filter((q) => isQuestionCorrect(q.id)).length;
  const finalIdSet = new Set(FINAL_THEORY_VERIFIED_QUESTIONS.map((q) => q.id));
  const finalMistakes = Object.values(mistakeRecords).filter(
    (m) => finalIdSet.has(m.questionId) || m.examTrack === 'final_theory',
  );
  const unresolvedFinalMistakes = finalMistakes.filter((m) => !isMistakeResolved(m)).length;
  const day16Done = submittedMocks >= 1 && totalCorrect >= 10 && unresolvedFinalMistakes === 0;
  const day16Started = finalMistakes.length > 0 || submittedMocks >= 1 || totalCorrect > 0;
  const day16Label = !day16Started
    ? 'Chưa có hoạt động'
    : unresolvedFinalMistakes > 0
      ? `Còn ${unresolvedFinalMistakes} lỗi chưa khắc phục`
      : day16Done
        ? 'Đã hoàn thành ôn lỗi'
        : `${totalCorrect}/10 câu · ${submittedMocks}/1 đề`;

  const specs: Array<{
    day: number;
    title: string;
    subtitle?: string;
    description: string;
    completionCriteria: string;
    targetRoute: DetailedRoadmapDay['targetRoute'];
    targetLabel: string;
    targetId?: string;
    targetQuestionId?: string;
    lessonIds?: string[];
    questionIds?: string[];
    sourceRefs?: RoadmapSourceRef[];
    correctCount?: number;
    totalCount?: number;
    lessonsReadCount?: number;
    lessonsTotal?: number;
    unresolvedMistakesCount?: number;
    done: boolean;
    started: boolean;
    label: string;
  }> = [
    { day: 1, title: 'Ngày 1 (Kế hoạch): Ch.1–2 Tổng quan & Mô hình dữ liệu', description: 'Kiến trúc 3 mức, độc lập dữ liệu, mô hình quan hệ và siêu khóa/khóa ứng viên.', completionCriteria: `Đọc "${lessonTitle('k-ch12-db-overview')}", "${lessonTitle('k-ch12-data-models')}" và làm đúng ≥ 3 câu cùng kỹ năng.`, targetRoute: 'final-practice', targetLabel: 'Luyện đúng kỹ năng', ...d1 },
    { day: 2, title: 'Ngày 2 (Kế hoạch): Ch.1–2 Mô hình ER & Chuyển sang Quan hệ', description: 'Thực thể yếu, liên kết 1:1/1:N/M:N, thuộc tính đa trị/phức hợp, đệ quy.', completionCriteria: `Đọc "${lessonTitle('k-ch12-er-model')}", "${lessonTitle('k-ch12-er-to-relational')}" và làm đúng ≥ 4 câu ER/chuyển đổi.`, targetRoute: 'final-practice', targetLabel: 'Luyện ER', ...d2 },
    { day: 3, title: 'Ngày 3 (Kế hoạch): Ch.3 Đại số quan hệ cơ bản', description: 'Phép chọn σ, chiếu π, tích Đề-các ×, hợp/giao/hiệu khả hợp.', completionCriteria: `Đọc "${lessonTitle('k-ch3-ra-basics')}" và làm đúng ≥ 3 câu ĐSQH cơ bản.`, targetRoute: 'final-practice', targetLabel: 'Luyện ĐSQH cơ bản', ...d3 },
    { day: 4, title: 'Ngày 4 (Kế hoạch): Ch.3 Join, Phép chia & Tính trên bảng', description: 'Natural Join, Outer Join, Phép chia R ÷ S và tính biểu thức trên bảng cụ thể.', completionCriteria: `Đọc "${lessonTitle('k-ch3-ra-join-division')}" và làm đúng ≥ 3 câu Join/Chia.`, targetRoute: 'final-practice', targetLabel: 'Luyện Join/Chia', ...d4 },
    { day: 5, title: 'Ngày 5 (Kế hoạch): Ch.3 SQL nâng cao & Logic 3 giá trị', description: 'GROUP BY/HAVING, NULL trong NOT IN, EXISTS/NOT EXISTS, UNION vs UNION ALL.', completionCriteria: `Đọc 2 bài "${lessonTitle('k-ch3-sql-ddl-dml')}" & "${lessonTitle('k-ch3-sql-queries')}" và làm đúng ≥ 4 câu SQL lý thuyết.`, targetRoute: 'final-practice', targetLabel: 'Luyện SQL Ch.3', ...d5 },
    { day: 6, title: 'Ngày 6 (Kế hoạch): Ch.4 Bao đóng & Tìm tất cả khóa', description: 'Hệ tiên đề Armstrong, bao đóng X⁺ và phương pháp TN/TD/TG.', completionCriteria: 'Đọc 3 bài bao đóng/khóa và làm đúng ≥ 3 câu cùng kỹ năng.', targetRoute: 'final-practice', targetLabel: 'Luyện Bao đóng/Khóa', ...d6 },
    { day: 7, title: 'Ngày 7 (Kế hoạch): Ch.4 Phủ tối thiểu & Dạng chuẩn', description: 'Minimal cover, phân loại 1NF/2NF/3NF/BCNF và phụ thuộc bắc cầu.', completionCriteria: 'Đọc nhóm bài phủ/dạng chuẩn và làm đúng ≥ 3 câu cùng kỹ năng.', targetRoute: 'final-practice', targetLabel: 'Luyện Dạng chuẩn', ...d7 },
    { day: 8, title: 'Ngày 8 (Kế hoạch): Ch.4 Tách Lossless (Chase), 3NF & BCNF', description: 'Thuật toán Chase, tổng hợp 3NF bảo toàn PTH và đánh đổi khi tách BCNF.', completionCriteria: 'Đọc nhóm bài tách/Chase và làm đúng ≥ 3 câu cùng kỹ năng.', targetRoute: 'final-practice', targetLabel: 'Luyện Tách/Chase', ...d8 },
    { day: 9, title: 'Ngày 9 (Kế hoạch): Ch.5 Tổng quan xử lý truy vấn (Ưu tiên)', description: '3 giai đoạn xử lý truy vấn, yếu tố Disk I/O và cây thực thi vật lý.', completionCriteria: `Đọc "${lessonTitle('k-ch5-query-processing')}" và làm đúng ≥ 2 câu cùng kỹ năng.`, targetRoute: 'final-practice', targetLabel: 'Luyện Ch.5 cơ bản', ...d9 },
    { day: 10, title: 'Ngày 10 (Kế hoạch): Ch.5 Biến đổi tương đương & Pushdown (Ưu tiên)', description: 'Đẩy phép chọn σ, phép chiếu π xuống lá; bẫy π không phân phối qua −.', completionCriteria: `Đọc "${lessonTitle('k-ch5-ra-optimization')}" và làm đúng ≥ 3 câu Pushdown.`, targetRoute: 'final-practice', targetLabel: 'Luyện Pushdown', ...d10 },
    { day: 11, title: 'Ngày 11 (Kế hoạch): Ch.5 Cây truy vấn, Thứ tự Join & Chi phí (Ưu tiên)', description: 'Ước lượng kích thước trung gian (phân bố đều + bao hàm miền giá trị), BNL/Hash/Sort-Merge.', completionCriteria: `Đọc "${lessonTitle('k-ch5-join-cost-trees')}" và làm đúng ≥ 4 câu Join/Chi phí.`, targetRoute: 'final-practice', targetLabel: 'Luyện Join/Chi phí', ...d11 },
    { day: 12, title: 'Ngày 12 (Kế hoạch): Ch.6 Lưu trữ vật lý, Hash & B+Tree (Ưu tiên)', description: 'Heap/Sorted/Hash (overflow block), Dense vs Sparse, Clustered, B+Tree bậc m.', completionCriteria: `Đọc "${lessonTitle('k-ch6-storage-indexing')}" và làm đúng ≥ 4 câu Lưu trữ/Index.`, targetRoute: 'final-practice', targetLabel: 'Luyện Lưu trữ/Index', ...d12 },
    { day: 13, title: 'Ngày 13 (Kế hoạch): Ch.6 ACID, Lịch biểu, Đồ thị phụ thuộc & 2PL (Ưu tiên)', description: 'Dị thường đồng thời, Precedence Graph, 2PL/Strict 2PL, Deadlock, Isolation Levels.', completionCriteria: 'Đọc 2 bài Giao dịch/Lịch biểu và làm đúng ≥ 4 câu cùng kỹ năng.', targetRoute: 'final-practice', targetLabel: 'Luyện Lịch biểu/2PL', ...d13 },
    { day: 14, title: 'Ngày 14 (Kế hoạch): Ch.6 Log/Checkpoint, Bảo mật & Trigger (Ưu tiên)', description: 'WAL, Undo/Redo/Checkpoint recovery, View WITH CHECK OPTION, GRANT/REVOKE, ECA Trigger.', completionCriteria: 'Đọc 3 bài Log/Bảo mật/Trigger và làm đúng ≥ 4 câu cùng kỹ năng.', targetRoute: 'final-practice', targetLabel: 'Luyện Log/Bảo mật', ...d14 },
    { day: 15, title: 'Ngày 15 (Kế hoạch): Thi thử tổng hợp Ch.1–6', description: 'Làm 1 đề Thi thử CK Lý thuyết đủ 5 dạng câu hỏi với bộ đếm giờ.', completionCriteria: 'Nộp xong ít nhất 1 phiên Thi thử CK Lý thuyết.', targetRoute: 'final-mock-exam', targetLabel: 'Thi thử CK Lý thuyết', sourceRefs: [{ materialId: 'exam-moodle-ck-2020' }, { materialId: 'exam-k55-ck-p2' }], done: submittedMocks >= 1, started: submittedMocks > 0, label: `${submittedMocks}/1 đề đã nộp` },
    { day: 16, title: 'Ngày 16 (Kế hoạch): Ôn Sổ tay lỗi sai & Củng cố', description: 'Rà soát toàn bộ câu sai trong Sổ tay lỗi sai và làm lại đến khi thành thạo.', completionCriteria: 'Đã nộp ≥ 1 đề thi thử, đúng ≥ 10 câu CK và không còn lỗi CK chưa khắc phục trong Sổ tay.', targetRoute: 'mistakes', targetLabel: 'Mở Sổ tay lỗi sai', unresolvedMistakesCount: unresolvedFinalMistakes, done: day16Done, started: day16Started, label: day16Label },
  ];

  return specs.map(({ done, started, label, ...rest }) => ({
    ...rest,
    scopeId: buildRoadmapScopeId('final_theory', rest.day),
    status: done ? 'completed' : started ? 'in_progress' : 'unstarted',
    progressLabel: label,
  }));
}
