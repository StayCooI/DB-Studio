import type {
  FinalMockExamBreakdownEntry,
  FinalMockExamConfig,
  FinalMockExamQuestionSnapshot,
  FinalMockExamSession,
  FinalMockExamSnapshotResult,
  FinalTheoryQuestion,
} from '@/types/spec';
import {
  FINAL_THEORY_BY_ID,
  REAL_FINAL_EXAM_MANIFESTS,
  REAL_FINAL_EXAM_MANIFESTS_BY_ID,
} from '@/data/finalTheoryBank';
import { compareFinalQuestionPriority } from '@/lib/finalQuestionPriority';
import { gradeFinalTheoryQuestion } from '@/lib/finalTheoryGrader';

export { compareFinalQuestionPriority };

export interface FinalMockExamPreset {
  id: string;
  title: string;
  description: string;
  isConfigurableCustom: boolean;
  presetKind?: 'cbt_blueprint' | 'real_exam' | 'custom';
  examId?: string;
  materialId?: string;
  completenessNote?: string;
  originalTotalQuestions?: number | null;
  verifiedQuestionCount?: number;
  incompleteOrQuarantinedCount?: number;
  isCompleteExam?: boolean;
  defaultConfig: FinalMockExamConfig;
}

export const FINAL_MOCK_QUESTION_COUNT_OPTIONS = [10, 15, 20, 25, 30, 40] as const;
export const FINAL_MOCK_DURATION_OPTIONS = [15, 25, 30, 40, 45, 60, 90] as const;

const CBT_BLUEPRINT_QUOTAS: Record<string, number> = {
  'ch1-2': 6,
  ch3: 12,
  ch4: 11,
  ch5: 4,
  ch6: 7,
};

const REAL_EXAM_PRESETS: FinalMockExamPreset[] = REAL_FINAL_EXAM_MANIFESTS.map((m) => {
  const chSet = new Set<string>();
  for (const qid of m.orderedQuestionIds) {
    const ch = FINAL_THEORY_BY_ID[qid]?.chapterId;
    if (ch) chSet.add(ch);
  }
  const chapters = ['ch1-2', 'ch3', 'ch4', 'ch5', 'ch6'].filter((c) => chSet.has(c));
  return {
    id: `real-exam-${m.examId}`,
    title: m.title,
    description: `${m.verifiedQuestionCount} câu xác minh${m.incompleteOrQuarantinedCount > 0 ? ` · ${m.incompleteOrQuarantinedCount} câu cách ly do lỗi nguồn` : ''} · Học kỳ ${m.semester}`,
    isConfigurableCustom: false,
    presetKind: 'real_exam',
    examId: m.examId,
    materialId: m.materialId,
    completenessNote: m.completenessNote,
    originalTotalQuestions: m.originalTotalQuestions,
    verifiedQuestionCount: m.verifiedQuestionCount,
    incompleteOrQuarantinedCount: m.incompleteOrQuarantinedCount,
    isCompleteExam: m.isCompleteExam,
    defaultConfig: {
      chapterIds: chapters.length > 0 ? chapters : ['ch1-2', 'ch3', 'ch4', 'ch5', 'ch6'],
      questionCount: m.orderedQuestionIds.length,
      durationMinutes: m.durationMinutes ?? 60,
      includeInputTypes: false,
      bankRoleFilter: 'active_real',
    },
  };
});

export const FINAL_MOCK_EXAM_PRESETS: FinalMockExamPreset[] = [
  {
    id: 'final-cbt-real-40',
    title: 'Đề mô phỏng chuẩn CBT 40 câu (Ưu tiên Đề thật 2025–2019)',
    description:
      '40 câu trắc nghiệm (60 phút) phân bổ sát đề thật Ch.1–6 (6 / 12 / 11 / 4 / 7), ưu tiên câu xuất hiện nhiều kỳ trong ngân hàng thật.',
    isConfigurableCustom: false,
    presetKind: 'cbt_blueprint',
    completenessNote:
      'Cấu trúc 40 câu / 60 phút mô phỏng bài thi Cuối kỳ Lý thuyết trên máy tính (100% trắc nghiệm), ưu tiên các câu đề thật và biến thể trọng tâm.',
    defaultConfig: {
      chapterIds: ['ch1-2', 'ch3', 'ch4', 'ch5', 'ch6'],
      questionCount: 40,
      durationMinutes: 60,
      includeInputTypes: false,
      bankRoleFilter: 'real_and_variants',
    },
  },
  {
    id: 'final-theory-ch1-6',
    title: 'Đề tùy chỉnh Ch.1–6 (100% Trắc nghiệm CBT)',
    description:
      'Tạo đề thi thử trên máy tính theo chương, số câu, thời lượng và phạm vi đề thật/toàn ngân hàng.',
    isConfigurableCustom: true,
    presetKind: 'custom',
    defaultConfig: {
      chapterIds: ['ch1-2', 'ch3', 'ch4', 'ch5', 'ch6'],
      questionCount: 25,
      durationMinutes: 40,
      includeInputTypes: false,
      bankRoleFilter: 'real_and_variants',
    },
  },
  ...REAL_EXAM_PRESETS,
];

export function resolveEffectiveFinalMockConfig(
  requested: FinalMockExamConfig,
  availablePoolCount: number,
): {
  config: FinalMockExamConfig;
  clampedByPool: boolean;
} {
  const safePool = Math.max(0, availablePoolCount);
  const clampedCount = safePool > 0 ? Math.min(requested.questionCount, safePool) : 0;
  return {
    config: {
      chapterIds: [...requested.chapterIds],
      questionCount: clampedCount,
      durationMinutes: requested.durationMinutes,
      includeInputTypes: requested.includeInputTypes,
      ...(requested.bankRoleFilter ? { bankRoleFilter: requested.bankRoleFilter } : {}),
    },
    clampedByPool: safePool > 0 && requested.questionCount > safePool,
  };
}

export function buildFinalMockExamQuestionIds(
  presetId: string,
  config: FinalMockExamConfig,
  verifiedQuestions: FinalTheoryQuestion[],
): string[] {
  const verifiedSet = new Set(verifiedQuestions.map((q) => q.id));

  if (presetId.startsWith('real-exam-')) {
    const examId = presetId.slice('real-exam-'.length);
    const manifest = REAL_FINAL_EXAM_MANIFESTS_BY_ID[examId];
    if (manifest) {
      return manifest.orderedQuestionIds.filter((qid) => verifiedSet.has(qid));
    }
  }

  const allowedTypes = config.includeInputTypes
    ? new Set(['single_choice', 'multiple_choice', 'numeric_answer', 'short_answer', 'structured_answer'])
    : new Set(['single_choice', 'multiple_choice']);

  const roleFilter = config.bankRoleFilter ?? 'all';
  const matchesRole = (q: FinalTheoryQuestion) => {
    if (roleFilter === 'active_real') return q.bankRole === 'active_real';
    if (roleFilter === 'real_and_variants') return q.bankRole !== 'optional_supplement';
    return true;
  };

  if (presetId === 'final-cbt-real-40') {
    const selected: string[] = [];
    const selectedSet = new Set<string>();
    const eligible = verifiedQuestions
      .filter((q) => allowedTypes.has(q.type) && matchesRole(q))
      .sort(compareFinalQuestionPriority);

    for (const [chId, quota] of Object.entries(CBT_BLUEPRINT_QUOTAS)) {
      const chPool = eligible.filter((q) => q.chapterId === chId);
      for (const q of chPool.slice(0, quota)) {
        if (!selectedSet.has(q.id)) {
          selected.push(q.id);
          selectedSet.add(q.id);
        }
      }
    }

    const target = Math.min(config.questionCount || 40, verifiedQuestions.length);
    if (selected.length < target) {
      const fallbackPool = verifiedQuestions
        .filter((q) => allowedTypes.has(q.type) && !selectedSet.has(q.id))
        .sort(compareFinalQuestionPriority);
      for (const q of fallbackPool) {
        selected.push(q.id);
        selectedSet.add(q.id);
        if (selected.length >= target) break;
      }
    }
    return selected.slice(0, target);
  }

  const pool = verifiedQuestions.filter(
    (q) => config.chapterIds.includes(q.chapterId) && allowedTypes.has(q.type) && matchesRole(q),
  );

  // Sort each chapter bucket by real-exam priority, then round-robin across selected chapters
  const byChapter = new Map<string, FinalTheoryQuestion[]>();
  for (const ch of config.chapterIds) byChapter.set(ch, []);
  for (const q of pool) {
    byChapter.get(q.chapterId)?.push(q);
  }
  for (const list of byChapter.values()) {
    list.sort(compareFinalQuestionPriority);
  }

  const selected: string[] = [];
  const target = Math.min(config.questionCount, pool.length);
  let idx = 0;
  while (selected.length < target) {
    let addedInRound = false;
    for (const ch of config.chapterIds) {
      const list = byChapter.get(ch) ?? [];
      if (idx < list.length) {
        selected.push(list[idx].id);
        addedInRound = true;
        if (selected.length >= target) break;
      }
    }
    if (!addedInRound) break;
    idx += 1;
  }
  return selected;
}

export function createFinalMockExamSession(params: {
  presetId: string;
  examTitle: string;
  isConfigurableCustom: boolean;
  config: FinalMockExamConfig;
  orderedQuestionIds: string[];
  accessMode?: 'strict_exam' | 'practice_with_source';
  now?: number;
}): FinalMockExamSession {
  const now = params.now ?? Date.now();
  return {
    sessionId: `final-exam-${now}-${Math.random().toString(36).slice(2, 7)}`,
    presetId: params.presetId,
    examTitle: params.examTitle,
    isConfigurableCustom: params.isConfigurableCustom,
    accessMode: params.accessMode ?? 'strict_exam',
    config: params.config,
    status: 'in_progress',
    durationMinutes: params.config.durationMinutes,
    startedAt: now,
    deadlineAt: now + params.config.durationMinutes * 60_000,
    orderedQuestionIds: params.orderedQuestionIds,
    activeQuestionId: params.orderedQuestionIds[0] ?? '',
    flaggedQuestionIds: [],
    answers: {},
  };
}

function emptyBreakdown(): FinalMockExamBreakdownEntry {
  return { total: 0, correct: 0, incorrect: 0, blank: 0, manual: 0 };
}

export function evaluateFinalMockExamSession(
  session: FinalMockExamSession,
  questionsById: Record<string, FinalTheoryQuestion>,
  submittedAt: number = Date.now(),
): FinalMockExamSnapshotResult {
  const byChapter: Record<string, FinalMockExamBreakdownEntry> = {};
  const byType: Record<string, FinalMockExamBreakdownEntry> = {};
  const perQuestion: Record<string, FinalMockExamQuestionSnapshot> = {};

  let correctCount = 0;
  let incorrectCount = 0;
  let blankCount = 0;
  let invalidInputCount = 0;
  let manualReviewCount = 0;
  let autoGradableTotal = 0;

  for (const qid of session.orderedQuestionIds) {
    const q = questionsById[qid];
    if (!q) continue;

    if (!byChapter[q.chapterId]) byChapter[q.chapterId] = emptyBreakdown();
    if (!byType[q.type]) byType[q.type] = emptyBreakdown();
    byChapter[q.chapterId].total += 1;
    byType[q.type].total += 1;

    const raw = (session.answers[qid] ?? '').trim();
    const isManual = q.type === 'structured_answer' || q.type === 'worked_solution';

    if (!raw) {
      blankCount += 1;
      byChapter[q.chapterId].blank += 1;
      byType[q.type].blank += 1;
      if (!isManual) autoGradableTotal += 1;
      perQuestion[qid] = {
        questionId: qid,
        answerInput: '',
        status: 'unanswered',
        feedback: 'Chưa trả lời.',
        isManualReview: isManual,
        ...(q.contentRevision != null ? { contentRevision: q.contentRevision } : {}),
      };
      continue;
    }

    const res = gradeFinalTheoryQuestion(q, raw);
    if (res.status === 'manual_review') {
      manualReviewCount += 1;
      byChapter[q.chapterId].manual += 1;
      byType[q.type].manual += 1;
    } else {
      autoGradableTotal += 1;
      if (res.status === 'correct') {
        correctCount += 1;
        byChapter[q.chapterId].correct += 1;
        byType[q.type].correct += 1;
      } else if (res.status === 'incorrect') {
        incorrectCount += 1;
        byChapter[q.chapterId].incorrect += 1;
        byType[q.type].incorrect += 1;
      } else {
        invalidInputCount += 1;
        byChapter[q.chapterId].incorrect += 1;
        byType[q.type].incorrect += 1;
      }
    }

    perQuestion[qid] = {
      questionId: qid,
      answerInput: raw,
      status: res.status,
      feedback: res.message,
      isManualReview: isManual,
      ...(q.contentRevision != null ? { contentRevision: q.contentRevision } : {}),
    };
  }

  const accuracyPercent =
    autoGradableTotal > 0 ? Math.round((correctCount / autoGradableTotal) * 100) : null;

  return {
    totalQuestions: session.orderedQuestionIds.length,
    autoGradableTotal,
    correctCount,
    incorrectCount,
    blankCount,
    invalidInputCount,
    manualReviewCount,
    accuracyPercent,
    elapsedSeconds: Math.max(0, Math.round((submittedAt - session.startedAt) / 1000)),
    byChapter,
    byType,
    perQuestion,
  };
}

export type FinalMockExamAction =
  | { type: 'select'; questionId: string }
  | { type: 'answer'; questionId: string; value: string }
  | { type: 'flag'; questionId: string }
  | { type: 'submit' }
  | { type: 'expire' };

export function applyFinalMockExamAction(
  session: FinalMockExamSession,
  action: FinalMockExamAction,
  questionsById: Record<string, FinalTheoryQuestion>,
  now = Date.now(),
): FinalMockExamSession {
  if (session.status === 'submitted') {
    return session;
  }

  // If deadline has passed, finalize immediately and ignore late answers/flags
  if (now >= session.deadlineAt) {
    const submittedAt = session.deadlineAt;
    return {
      ...session,
      status: 'submitted',
      submittedAt,
      snapshot: evaluateFinalMockExamSession(session, questionsById, submittedAt),
    };
  }

  if (action.type === 'expire') {
    return session;
  }

  if (action.type === 'submit') {
    const submittedAt = Math.min(now, session.deadlineAt);
    return {
      ...session,
      status: 'submitted',
      submittedAt,
      snapshot: evaluateFinalMockExamSession(session, questionsById, submittedAt),
    };
  }

  if (!session.orderedQuestionIds.includes(action.questionId)) {
    return session;
  }

  if (action.type === 'select') {
    return session.activeQuestionId === action.questionId
      ? session
      : { ...session, activeQuestionId: action.questionId };
  }

  if (action.type === 'answer') {
    if ((session.answers[action.questionId] ?? '') === action.value) {
      return session;
    }
    return {
      ...session,
      answers: { ...session.answers, [action.questionId]: action.value },
    };
  }

  if (action.type === 'flag') {
    const flagged = session.flaggedQuestionIds.includes(action.questionId);
    return {
      ...session,
      flaggedQuestionIds: flagged
        ? session.flaggedQuestionIds.filter((id) => id !== action.questionId)
        : [...session.flaggedQuestionIds, action.questionId],
    };
  }

  return session;
}
