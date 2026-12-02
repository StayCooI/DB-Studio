import type {
  Chapter4Question,
  DraftCheckStatus,
  FD,
  QuestionDraft,
  TheoryDemoQuestion,
} from '@/types/spec';
import { gradeFdQuestion, toDemoGradeResult } from '@/engine/fd/grader';
import type { FdQuestion } from '@/engine/fd/types';

export interface DemoGradeResult {
  status: DraftCheckStatus;
  message: string;
}

function normalizeAttrToken(raw: string): string[] {
  const cleaned = raw.replace(/[{}\s]/g, '').toUpperCase();
  if (!cleaned) return [];
  if (cleaned.includes(',')) {
    return cleaned.split(',').filter(Boolean);
  }
  return cleaned.split('');
}

export function parseAttributeSet(input: string): string[] {
  const parts = input
    .replace(/[{}()]/g, '')
    .split(/[\s,;]+/)
    .flatMap((token) => normalizeAttrToken(token))
    .filter(Boolean);
  return Array.from(new Set(parts)).sort();
}

export function parseCandidateKeyList(input: string): string[] {
  const groups = input
    .split(/[,;\n]+/)
    .map((group) => {
      const attrs = Array.from(
        new Set(group.replace(/[{}\s()+]/g, '').toUpperCase().split('').filter(Boolean)),
      ).sort();
      return attrs.join('');
    })
    .filter(Boolean);
  return Array.from(new Set(groups)).sort();
}

export function parseFdList(input: string): FD[] | null {
  const chunks = input
    .split(/[;\n]+/)
    .map((c) => c.trim())
    .filter(Boolean);
  if (chunks.length === 0) return null;

  const result: FD[] = [];
  for (const chunk of chunks) {
    const parts = chunk.split(/->|→/);
    if (parts.length !== 2) return null;
    const lhs = parseAttributeSet(parts[0]);
    const rhs = parseAttributeSet(parts[1]);
    if (lhs.length === 0 || rhs.length === 0) return null;
    result.push({ lhs, rhs });
  }
  return result;
}

export function gradeDemoQuestion(
  question: Chapter4Question | TheoryDemoQuestion,
  rawInput: string,
  options?: { selfCheckedRubricIds?: string[] },
): DemoGradeResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      status: 'unverified',
      message: 'Hãy nhập đáp án trước khi kiểm tra.',
    };
  }

  const engineResult = gradeFdQuestion(question as FdQuestion, rawInput, {
    allowSolutionTrace: false,
    selfCheckedRubricIds: options?.selfCheckedRubricIds,
  });
  const baseResult = toDemoGradeResult(engineResult);
  if (
    question.manualReviewNote &&
    question.type !== 'worked_solution' &&
    baseResult.status === 'correct'
  ) {
    return {
      status: baseResult.status,
      message: `${baseResult.message} (Lưu ý manual review: ${question.manualReviewNote})`,
    };
  }
  return baseResult;
}

/**
 * Updates `answerInput` while invalidating any stale check feedback from a prior answer.
 * Preserves the last verified check in `previousCheck` without ever marking an unverified edit as correct.
 */
export function updateDraftAnswerInput(
  draft: QuestionDraft,
  nextAnswerInput: string,
  now = Date.now(),
): QuestionDraft {
  if (nextAnswerInput === draft.answerInput) {
    return draft;
  }

  const preservedPrevious =
    draft.lastCheckStatus && draft.lastCheckMessage
      ? {
          answerInput: draft.previousCheck?.answerInput ?? draft.answerInput,
          status: draft.lastCheckStatus,
          message: draft.lastCheckMessage,
          checkedAt: draft.previousCheck?.checkedAt ?? draft.updatedAt,
        }
      : draft.previousCheck;

  return {
    ...draft,
    answerInput: nextAnswerInput,
    lastCheckStatus: undefined,
    lastCheckMessage: undefined,
    previousCheck: preservedPrevious,
    updatedAt: now,
  };
}

/**
 * Stores a freshly computed grade result bound to the exact `checkedAnswerInput`.
 */
export function applyDraftCheckResult(
  draft: QuestionDraft,
  checkedAnswerInput: string,
  result: DemoGradeResult,
  now = Date.now(),
): QuestionDraft {
  return {
    ...draft,
    lastCheckStatus: result.status,
    lastCheckMessage: result.message,
    previousCheck: {
      answerInput: checkedAnswerInput,
      status: result.status,
      message: result.message,
      checkedAt: now,
    },
    updatedAt: now,
  };
}
