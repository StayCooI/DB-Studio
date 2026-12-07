import type { GradeSqlResponse } from '../../shared/sqlLabContract';
import type {
  Chapter4Question,
  ExamTrack,
  FinalTheoryQuestion,
  MistakeHistoryEntry,
  MistakeRecord,
  SqlDemoQuestion,
  SqlMistakeCategory,
} from '@/types/spec';
import { formatYearMetadata } from '@/components/ui/FeedbackAndNav';

const MAX_HISTORY_ENTRIES = 30;

export type AnyTrackQuestion = Chapter4Question | FinalTheoryQuestion | SqlDemoQuestion;

export const SQL_ERROR_CATEGORY_LABELS: Record<SqlMistakeCategory, string> = {
  syntax_error: 'Lỗi cú pháp SQL',
  wrong_result: 'Sai kết quả truy vấn',
  wrong_schema: 'Sai cấu trúc bảng / DDL',
  wrong_data: 'Sai dữ liệu / DML',
  wrong_constraint: 'Sai ràng buộc',
  wrong_behavior: 'Sai hành vi Procedure / Trigger',
};

export type MistakeDisplayState =
  | 'unresolved'
  | 'self_reviewed'
  | 'reattempted'
  | 'practiced_correct'
  | 'mastered';

export const MISTAKE_DISPLAY_STATE_META: Record<
  MistakeDisplayState,
  { label: string; tone: 'error' | 'warning' | 'info' | 'success' }
> = {
  unresolved: { label: 'Chưa ôn', tone: 'error' },
  self_reviewed: { label: 'Đã tự đánh dấu ôn', tone: 'info' },
  reattempted: { label: 'Đã làm lại', tone: 'warning' },
  practiced_correct: { label: 'Đã chấm đúng', tone: 'success' },
  mastered: { label: 'Đã khắc phục', tone: 'success' },
};

/**
 * Classifies a graded SQL attempt into an educational mistake category.
 * Returns `null` when passed or when the failure is infrastructure/timeout/resource-limit related,
 * ensuring environment faults never pollute the student's Mistake Notebook.
 */
export function classifySqlMistakeCategory(grade: GradeSqlResponse): SqlMistakeCategory | null {
  if (
    grade.passed ||
    grade.status === 'correct' ||
    grade.status === 'timeout' ||
    grade.status === 'resource_limit' ||
    grade.status === 'grader_error'
  ) {
    return null;
  }

  if (grade.status === 'sql_error' || grade.status === 'policy_rejected') {
    return 'syntax_error';
  }

  if (grade.gradingMode === 'result_set') {
    return 'wrong_result';
  }
  if (grade.gradingMode === 'state') {
    return 'wrong_data';
  }
  if (grade.gradingMode === 'behavior') {
    return 'wrong_behavior';
  }

  // `schema` mode: distinguish constraint errors (PK/FK/UNIQUE/CHECK) vs general table DDL
  const combinedMessages = [
    grade.summaryMessage,
    ...(grade.testCaseResults ?? [])
      .filter((tc) => !tc.passed)
      .flatMap((tc) => [tc.label, tc.message]),
  ].join(' ');
  if (
    /constraint|foreign\s+key|primary\s+key|unique|check|ràng\s*buộc|khóa\s*ngoại|khóa\s*chính/i.test(
      combinedMessages,
    )
  ) {
    return 'wrong_constraint';
  }
  return 'wrong_schema';
}

export function deriveMistakeDisplayState(rec: MistakeRecord): MistakeDisplayState {
  const practicedAfterWrong =
    rec.lastPracticedCorrectAt != null && rec.lastPracticedCorrectAt >= rec.lastWrongAt;
  const selfReviewed =
    rec.reviewStatus === 'reviewed' ||
    (rec.selfMarkedReviewedAt != null && rec.selfMarkedReviewedAt >= rec.lastWrongAt);

  if (practicedAfterWrong && selfReviewed) return 'mastered';
  if (practicedAfterWrong) return 'practiced_correct';
  if (selfReviewed) return 'self_reviewed';
  if (
    rec.reviewStatus === 'reviewing' ||
    (rec.lastReattemptedAt != null && rec.lastReattemptedAt >= rec.lastWrongAt) ||
    rec.wrongCount > 1
  ) {
    return 'reattempted';
  }
  return 'unresolved';
}

export function isMistakeResolved(rec: MistakeRecord): boolean {
  return (
    rec.reviewStatus === 'reviewed' ||
    (rec.selfMarkedReviewedAt != null && rec.selfMarkedReviewedAt >= rec.lastWrongAt) ||
    (rec.lastPracticedCorrectAt != null && rec.lastPracticedCorrectAt >= rec.lastWrongAt)
  );
}

export function inferMistakeExamTrack(
  rec: MistakeRecord,
  sets: { ch4Ids: Set<string>; sqlIds: Set<string>; finalIds: Set<string> },
): ExamTrack {
  if (rec.examTrack) return rec.examTrack;
  if (sets.sqlIds.has(rec.questionId) || rec.questionType === 'sql') return 'sql_lab';
  if (sets.finalIds.has(rec.questionId)) return 'final_theory';
  if (sets.ch4Ids.has(rec.questionId)) return 'gk2';
  return 'gk2';
}

export function formatSourceLabelText(q: AnyTrackQuestion): string {
  const parts = [
    q.source.exam,
    formatYearMetadata(q.source.year),
    q.source.page != null ? `Trang ${q.source.page}` : null,
    q.source.questionNumber,
  ].filter(Boolean);
  if (parts.length > 0) return parts.join(' · ');
  return q.source.isSynthetic ? 'Biến thể tự biên soạn' : 'Chưa rõ nguồn';
}

export interface UnifiedMistakeAttemptInput {
  existing?: MistakeRecord;
  question: AnyTrackQuestion;
  examTrack: ExamTrack;
  submittedAnswer: string;
  gradingFeedback: string;
  context: 'practice' | 'mock_exam';
  sessionId?: string;
  attemptKey?: string;
  sqlErrorCategory?: SqlMistakeCategory;
  now?: number;
}

export function recordUnifiedMistakeAttempt({
  existing,
  question,
  examTrack,
  submittedAnswer,
  gradingFeedback,
  context,
  sessionId,
  attemptKey,
  sqlErrorCategory,
  now = Date.now(),
}: UnifiedMistakeAttemptInput): MistakeRecord {
  if (existing) {
    const isDuplicate =
      (attemptKey != null && existing.wrongHistory.some((h) => h.attemptKey === attemptKey)) ||
      (context === 'mock_exam' &&
        sessionId != null &&
        existing.wrongHistory.some((h) => h.sessionId === sessionId));
    if (isDuplicate) {
      return existing;
    }
  }

  const entry: MistakeHistoryEntry = {
    answer: submittedAnswer,
    feedback: gradingFeedback,
    timestamp: now,
    context,
    ...(sessionId ? { sessionId } : {}),
    ...(attemptKey ? { attemptKey } : {}),
    ...(sqlErrorCategory ? { sqlErrorCategory } : {}),
  };

  if (!existing) {
    return {
      questionId: question.id,
      examTrack,
      ...(sqlErrorCategory ? { sqlErrorCategory } : {}),
      sourceLabel: formatSourceLabelText(question),
      topicIds: question.topicIds,
      questionType: question.type,
      difficulty: question.difficulty ?? 'exam',
      submittedAnswer,
      gradingFeedback,
      wrongCount: 1,
      lastWrongAt: now,
      wrongHistory: [entry],
      reviewStatus: 'unresolved',
      personalNote: '',
    };
  }

  const nextHistory = [entry, ...existing.wrongHistory].slice(0, MAX_HISTORY_ENTRIES);
  return {
    ...existing,
    examTrack: existing.examTrack ?? examTrack,
    sqlErrorCategory: sqlErrorCategory ?? existing.sqlErrorCategory,
    submittedAnswer,
    gradingFeedback,
    wrongCount: existing.wrongCount + 1,
    lastWrongAt: now,
    lastReattemptedAt: now,
    wrongHistory: nextHistory,
    reviewStatus: existing.reviewStatus === 'reviewed' ? 'reviewing' : existing.reviewStatus,
  };
}

export function recordMistakeAttempt(
  existing: MistakeRecord | undefined,
  question: Chapter4Question,
  submittedAnswer: string,
  gradingFeedback: string,
  context: 'practice' | 'mock_exam',
  now = Date.now(),
  meta?: { sessionId?: string; attemptKey?: string },
): MistakeRecord {
  return recordUnifiedMistakeAttempt({
    existing,
    question,
    examTrack: 'gk2',
    submittedAnswer,
    gradingFeedback,
    context,
    sessionId: meta?.sessionId,
    attemptKey: meta?.attemptKey,
    now,
  });
}

/**
 * Updates `lastPracticedCorrectAt` when a previously mistaken question is answered
 * correctly later, strictly preserving `wrongCount` and `wrongHistory`.
 */
export function markMistakePracticedCorrect(
  existing: MistakeRecord,
  now = Date.now(),
): MistakeRecord {
  return {
    ...existing,
    lastPracticedCorrectAt: now,
    lastReattemptedAt: now,
  };
}
