import type {
  Chapter4Question,
  DraftCheckStatus,
  FD,
  QuestionDraft,
  TheoryDemoQuestion,
} from '@/types/spec';
import {
  gradeFdQuestion,
  parseDecompositionInput,
  testDependencyPreservation,
  testLosslessJoinChase,
  toDemoGradeResult,
  validateDecomposition,
} from '@/engine/fd';
import type { FdQuestion } from '@/engine/fd/types';

export interface DemoGradeResult {
  status: DraftCheckStatus;
  message: string;
}

export type PracticeFilterStatus =
  | 'unstarted'
  | 'in_progress'
  | 'correct'
  | 'incorrect'
  | 'partial'
  | 'manual_review';

export function isPartialFinalOnlyQuestion(question: Chapter4Question): boolean {
  if (question.type === 'worked_solution') {
    return question.rubric.some((r) => Boolean(r.autoCheckType));
  }
  return Boolean(question.manualReviewNote);
}

export function isPureManualReviewQuestion(question: Chapter4Question): boolean {
  return (
    question.type === 'worked_solution' &&
    !question.rubric.some((r) => Boolean(r.autoCheckType))
  );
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

export interface DependentQ3cParsedAnswer {
  lossless: boolean | null;
  depPreserving: boolean | null;
  explanation: string;
}

const LOSSLESS_LINE_PREFIX = 'LOSSLESS:';
const DEP_PRES_LINE_PREFIX = 'DEP_PRES:';

export function parseDependentQ3cAnswer(rawInput: string): DependentQ3cParsedAnswer {
  const lines = rawInput.split('\n');
  let lossless: boolean | null = null;
  let depPreserving: boolean | null = null;
  const explanationLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith(LOSSLESS_LINE_PREFIX)) {
      const val = trimmed.slice(LOSSLESS_LINE_PREFIX.length).trim().toLowerCase();
      if (val === 'yes' || val === 'true') lossless = true;
      else if (val === 'no' || val === 'false') lossless = false;
    } else if (trimmed.startsWith(DEP_PRES_LINE_PREFIX)) {
      const val = trimmed.slice(DEP_PRES_LINE_PREFIX.length).trim().toLowerCase();
      if (val === 'yes' || val === 'true') depPreserving = true;
      else if (val === 'no' || val === 'false') depPreserving = false;
    } else {
      explanationLines.push(line);
    }
  }

  return {
    lossless,
    depPreserving,
    explanation: explanationLines.join('\n').trim(),
  };
}

export function formatDependentQ3cAnswer(parsed: DependentQ3cParsedAnswer): string {
  const parts: string[] = [];
  if (parsed.lossless !== null) {
    parts.push(`${LOSSLESS_LINE_PREFIX} ${parsed.lossless ? 'yes' : 'no'}`);
  }
  if (parsed.depPreserving !== null) {
    parts.push(`${DEP_PRES_LINE_PREFIX} ${parsed.depPreserving ? 'yes' : 'no'}`);
  }
  if (parsed.explanation.trim()) {
    parts.push(parsed.explanation.trim());
  }
  return parts.join('\n');
}

export interface DependentEvaluationResult {
  gradeResult: DemoGradeResult;
  studentDecomposition: string[][] | null;
  sourceError?: string;
  actualLossless?: boolean;
  actualDepPreserving?: boolean;
  coversAllAttributes?: boolean;
  allARowNumbers1Based?: number[];
}

/**
 * Evaluates a dependent question (e.g., Q3.3) strictly against the student's actual answer
 * from the parent question (Q3.2). Never falls back to `context.referenceDecomposition`.
 */
export function evaluateDependentQuestion(
  question: Chapter4Question,
  rawInput: string,
  dependentSourceInput: string,
): DependentEvaluationResult {
  const relation = 'relation' in question ? question.relation : undefined;
  if (!relation) {
    return {
      gradeResult: {
        status: 'unsupported',
        message: 'Câu hỏi phụ thuộc thiếu dữ kiện lược đồ quan hệ.',
      },
      studentDecomposition: null,
    };
  }

  const sourceTrimmed = dependentSourceInput.trim();
  if (!sourceTrimmed) {
    return {
      gradeResult: {
        status: 'invalid_input',
        message:
          'Bạn chưa nhập phép tách ở Question 3.2. Hãy quay lại hoàn thành Question 3.2 trước để hệ thống đánh giá chính phép tách của bạn.',
      },
      studentDecomposition: null,
      sourceError: 'EMPTY_DEPENDENT_SOURCE',
    };
  }

  const parsedDecomp = parseDecompositionInput(sourceTrimmed, relation.attributes);
  if (!parsedDecomp.ok) {
    return {
      gradeResult: {
        status: 'invalid_input',
        message: `Phép tách bạn đã nhập ở Question 3.2 hiện chưa hợp lệ (${parsedDecomp.error.message}). Hãy sửa Question 3.2 trước.`,
      },
      studentDecomposition: null,
      sourceError: parsedDecomp.error.message,
    };
  }

  const studentDecomp = parsedDecomp.value;
  const chase = testLosslessJoinChase(relation.attributes, relation.fds, studentDecomp);
  const depPres = testDependencyPreservation(relation.attributes, relation.fds, studentDecomp);
  const decompCheck = validateDecomposition(relation.attributes, relation.fds, studentDecomp, {
    targetNf: '3NF',
    requireLossless: false,
    requireDepPreserving: false,
  });

  const parsedAns = parseDependentQ3cAnswer(rawInput);
  if (parsedAns.lossless === null || parsedAns.depPreserving === null) {
    return {
      gradeResult: {
        status: 'invalid_input',
        message:
          'Hãy chọn cả hai kết luận (Bảo toàn thông tin và Bảo toàn tập PTH) cho phép tách Q3.2 của bạn trước khi kiểm tra.',
      },
      studentDecomposition: studentDecomp,
      actualLossless: chase.isLossless,
      actualDepPreserving: depPres.isPreserving,
      coversAllAttributes: decompCheck.coversAllAttributes,
      allARowNumbers1Based: chase.allARowNumbers1Based,
    };
  }

  const losslessMatch = parsedAns.lossless === chase.isLossless;
  const depMatch = parsedAns.depPreserving === depPres.isPreserving;

  if (!losslessMatch || !depMatch) {
    const mismatchParts: string[] = [];
    if (!losslessMatch) {
      mismatchParts.push('kết luận bảo toàn thông tin (lossless-join)');
    }
    if (!depMatch) {
      mismatchParts.push('kết luận bảo toàn tập phụ thuộc hàm');
    }
    return {
      gradeResult: {
        status: 'incorrect',
        message: `Đánh giá chưa khớp với chính phép tách bạn đã nhập ở Q3.2 ở mục: ${mismatchParts.join(' và ')}. Hãy kiểm tra lại bằng Thuật toán 5 (Chase) và hợp hình chiếu trên các lược đồ con của bạn.`,
      },
      studentDecomposition: studentDecomp,
      actualLossless: chase.isLossless,
      actualDepPreserving: depPres.isPreserving,
      coversAllAttributes: decompCheck.coversAllAttributes,
      allARowNumbers1Based: chase.allARowNumbers1Based,
    };
  }

  const coverageWarning = decompCheck.coversAllAttributes
    ? ''
    : ' Lưu ý: phép tách bạn nhập ở Q3.2 hiện chưa phủ hết mọi thuộc tính của U.';

  return {
    gradeResult: {
      status: 'manual_review',
      message: `Kết quả cuối chính xác trên phép tách Q3.2 của bạn. Phần lập luận cần tự đối chiếu.${coverageWarning}`,
    },
    studentDecomposition: studentDecomp,
    actualLossless: chase.isLossless,
    actualDepPreserving: depPres.isPreserving,
    coversAllAttributes: decompCheck.coversAllAttributes,
    allARowNumbers1Based: chase.allARowNumbers1Based,
  };
}

export function gradeDemoQuestion(
  question: Chapter4Question | TheoryDemoQuestion,
  rawInput: string,
  options?: {
    selfCheckedRubricIds?: string[];
    tnTgTdInput?: { tn?: string; td?: string; tg?: string };
    dependentSourceInput?: string;
  },
): DemoGradeResult {
  if (
    question.type === 'worked_solution' &&
    typeof question.context?.dependsOnQuestionId === 'string' &&
    options?.dependentSourceInput !== undefined
  ) {
    return evaluateDependentQuestion(
      question as Chapter4Question,
      rawInput,
      options.dependentSourceInput,
    ).gradeResult;
  }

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
    tnTgTdInput: options?.tnTgTdInput,
  });
  const baseResult = toDemoGradeResult(engineResult);
  if (
    question.manualReviewNote &&
    question.type !== 'worked_solution' &&
    baseResult.status === 'correct'
  ) {
    return {
      status: baseResult.status,
      message: `Kết quả cuối chính xác. Phần lập luận cần tự đối chiếu. (${question.manualReviewNote})`,
    };
  }
  return baseResult;
}

/**
 * UI-level grading wrapper that marks `partial_final_only` questions with `'partial'`
 * until the learner self-assesses the manual reasoning portion, while keeping
 * `gradeDemoQuestion` compatible with existing unit tests.
 */
export function gradePracticeQuestion(
  question: Chapter4Question,
  rawInput: string,
  options?: {
    selfCheckedRubricIds?: string[];
    tnTgTdInput?: { tn?: string; td?: string; tg?: string };
    dependentSourceInput?: string;
  },
): DemoGradeResult {
  const res = gradeDemoQuestion(question, rawInput, options);
  if (
    isPartialFinalOnlyQuestion(question) &&
    (res.status === 'correct' ||
      (question.type === 'worked_solution' && res.status === 'manual_review'))
  ) {
    return {
      status: 'partial',
      message: 'Kết quả cuối chính xác. Phần lập luận cần tự đối chiếu.',
    };
  }
  return res;
}

export function getEffectivePracticeStatus(
  question: Chapter4Question,
  draft?: QuestionDraft,
): PracticeFilterStatus {
  if (!draft) return 'unstarted';
  const hasContent =
    draft.answerInput.trim().length > 0 || draft.scratchpad.trim().length > 0;

  if (!draft.lastCheckStatus) {
    return hasContent ? 'in_progress' : 'unstarted';
  }

  if (draft.lastCheckStatus === 'invalid_input' || draft.lastCheckStatus === 'unverified') {
    return hasContent ? 'in_progress' : 'unstarted';
  }

  if (draft.lastCheckStatus === 'incorrect') {
    return 'incorrect';
  }

  if (draft.lastCheckStatus === 'partial') {
    return 'partial';
  }

  if (draft.lastCheckStatus === 'manual_review') {
    if (isPartialFinalOnlyQuestion(question)) {
      return 'partial';
    }
    return 'manual_review';
  }

  if (draft.lastCheckStatus === 'correct') {
    if (isPartialFinalOnlyQuestion(question) && draft.selfAssessmentStatus !== 'passed') {
      return 'partial';
    }
    return 'correct';
  }

  return 'in_progress';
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
    selfAssessmentStatus: undefined,
    previousCheck: preservedPrevious,
    updatedAt: now,
  };
}

/**
 * Invalidates a dependent question's draft check when its source question (e.g. Q3.2) changes.
 */
export function invalidateDependentDraft(
  dependentDraft: QuestionDraft,
  nextSourceInput: string,
  now = Date.now(),
): QuestionDraft | null {
  if (
    !dependentDraft.lastCheckStatus &&
    !dependentDraft.selfAssessmentStatus &&
    dependentDraft.dependentSourceInput === nextSourceInput
  ) {
    return null;
  }
  const preservedPrevious =
    dependentDraft.lastCheckStatus && dependentDraft.lastCheckMessage
      ? {
          answerInput: dependentDraft.previousCheck?.answerInput ?? dependentDraft.answerInput,
          status: dependentDraft.lastCheckStatus,
          message: dependentDraft.lastCheckMessage,
          checkedAt: dependentDraft.previousCheck?.checkedAt ?? dependentDraft.updatedAt,
        }
      : dependentDraft.previousCheck;

  return {
    ...dependentDraft,
    lastCheckStatus: undefined,
    lastCheckMessage: undefined,
    selfAssessmentStatus: undefined,
    // Keep dependentSourceInput at the last-checked value so UI detects mismatch against live Q3.2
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
  dependentSourceInput?: string,
): QuestionDraft {
  return {
    ...draft,
    lastCheckStatus: result.status,
    lastCheckMessage: result.message,
    dependentSourceInput:
      dependentSourceInput !== undefined ? dependentSourceInput : draft.dependentSourceInput,
    previousCheck: {
      answerInput: checkedAnswerInput,
      status: result.status,
      message: result.message,
      checkedAt: now,
    },
    updatedAt: now,
  };
}
