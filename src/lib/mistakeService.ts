import type { Chapter4Question, MistakeRecord } from '@/types/spec';
import { formatYearMetadata } from '@/components/ui/FeedbackAndNav';

const MAX_HISTORY_ENTRIES = 20;

export function formatSourceLabelText(q: Chapter4Question): string {
  const parts = [
    q.source.exam,
    formatYearMetadata(q.source.year),
    q.source.page != null ? `Trang ${q.source.page}` : null,
    q.source.questionNumber,
  ].filter(Boolean);
  if (parts.length > 0) return parts.join(' · ');
  return q.source.isSynthetic ? 'Biến thể tự biên soạn' : 'Chưa rõ nguồn';
}

export function recordMistakeAttempt(
  existing: MistakeRecord | undefined,
  question: Chapter4Question,
  submittedAnswer: string,
  gradingFeedback: string,
  context: 'practice' | 'mock_exam',
  now = Date.now(),
): MistakeRecord {
  const entry = {
    answer: submittedAnswer,
    feedback: gradingFeedback,
    timestamp: now,
    context,
  };

  if (!existing) {
    return {
      questionId: question.id,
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
    submittedAnswer,
    gradingFeedback,
    wrongCount: existing.wrongCount + 1,
    lastWrongAt: now,
    wrongHistory: nextHistory,
    reviewStatus: existing.reviewStatus === 'reviewed' ? 'reviewing' : existing.reviewStatus,
  };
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
  };
}
