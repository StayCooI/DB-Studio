import type {
  FinalTheoryQuestion,
  QuestionType,
  RealFinalExamManifest,
  SharedQuestionContext,
} from '@/types/spec';
import finalIndex from '@data/questions/final/index.json';
import realTier1 from '@data/questions/final/real/real-tier1-2025.json';
import realTier2 from '@data/questions/final/real/real-tier2-2022-2024.json';
import realTier3 from '@data/questions/final/real/real-tier3-2019-2020.json';
import variantsMcq from '@data/questions/final/variants-mcq.json';
import supplementsMcq from '@data/questions/final/supplements-mcq.json';
import legacyArchive from '@data/questions/final/legacy-archive.json';
import sharedContextsJson from '@data/questions/final/real/shared-contexts.json';
import examManifestsJson from '@data/questions/final/real/exam-manifests.json';

export const FINAL_THEORY_INDEX = finalIndex;

function withNormalizedTitle(q: FinalTheoryQuestion): FinalTheoryQuestion {
  const topic = (q as { topic?: string }).topic;
  if (q.title && q.title.trim()) return q;
  return {
    ...q,
    title: topic && topic.trim() ? topic : q.id,
  };
}

export const FINAL_THEORY_BATCHES: Record<string, FinalTheoryQuestion[]> = {
  'real-tier1-2025': (realTier1 as FinalTheoryQuestion[]).map(withNormalizedTitle),
  'real-tier2-2022-2024': (realTier2 as FinalTheoryQuestion[]).map(withNormalizedTitle),
  'real-tier3-2019-2020': (realTier3 as FinalTheoryQuestion[]).map(withNormalizedTitle),
  'variants-mcq': (variantsMcq as FinalTheoryQuestion[]).map(withNormalizedTitle),
  'supplements-mcq': (supplementsMcq as FinalTheoryQuestion[]).map(withNormalizedTitle),
};

export const FINAL_THEORY_BATCH_LABELS: Record<string, string> = {
  'real-tier1-2025': 'Đề thi thật 2025 (Tier 1)',
  'real-tier2-2022-2024': 'Đề thi thật 2022–2024 (Tier 2)',
  'real-tier3-2019-2020': 'Đề thi thật 2019–2020 (Tier 3)',
  'variants-mcq': 'Biến thể trắc nghiệm trọng tâm',
  'supplements-mcq': 'Bổ trợ kiến thức nền tảng (MCQ)',
};

export const REAL_FINAL_EXAM_QUESTIONS: FinalTheoryQuestion[] = [
  ...FINAL_THEORY_BATCHES['real-tier1-2025'],
  ...FINAL_THEORY_BATCHES['real-tier2-2022-2024'],
  ...FINAL_THEORY_BATCHES['real-tier3-2019-2020'],
];

export const FINAL_VARIANT_QUESTIONS: FinalTheoryQuestion[] =
  FINAL_THEORY_BATCHES['variants-mcq'];

export const FINAL_SUPPLEMENT_QUESTIONS: FinalTheoryQuestion[] =
  FINAL_THEORY_BATCHES['supplements-mcq'];

export const LEGACY_ARCHIVED_FINAL_QUESTIONS: FinalTheoryQuestion[] = (
  legacyArchive as unknown as FinalTheoryQuestion[]
).map(withNormalizedTitle);

export const FINAL_THEORY_ALL_QUESTIONS: FinalTheoryQuestion[] = [
  ...REAL_FINAL_EXAM_QUESTIONS,
  ...FINAL_VARIANT_QUESTIONS,
  ...FINAL_SUPPLEMENT_QUESTIONS,
];

export const FINAL_THEORY_VERIFIED_QUESTIONS: FinalTheoryQuestion[] =
  FINAL_THEORY_ALL_QUESTIONS.filter((q) => q.verification.status === 'verified');

export const FINAL_THEORY_BY_ID: Record<string, FinalTheoryQuestion> = Object.fromEntries(
  FINAL_THEORY_VERIFIED_QUESTIONS.map((q) => [q.id, q]),
);

export const ALL_FINAL_THEORY_INCLUDING_ARCHIVE_BY_ID: Record<string, FinalTheoryQuestion> =
  Object.fromEntries(
    [...FINAL_THEORY_ALL_QUESTIONS, ...LEGACY_ARCHIVED_FINAL_QUESTIONS].map((q) => [
      q.id,
      q,
    ]),
  );

export const FINAL_THEORY_QUESTION_BATCH: Record<string, string> = Object.fromEntries(
  Object.entries(FINAL_THEORY_BATCHES).flatMap(([batchId, qs]) =>
    qs.map((q) => [q.id, batchId]),
  ),
);

export const FINAL_SHARED_CONTEXTS: SharedQuestionContext[] =
  sharedContextsJson as SharedQuestionContext[];

export const FINAL_SHARED_CONTEXTS_BY_ID: Record<string, SharedQuestionContext> =
  Object.fromEntries(FINAL_SHARED_CONTEXTS.map((ctx) => [ctx.contextId, ctx]));

export const REAL_FINAL_EXAM_MANIFESTS: RealFinalExamManifest[] =
  examManifestsJson as unknown as RealFinalExamManifest[];

export const REAL_FINAL_EXAM_MANIFESTS_BY_ID: Record<string, RealFinalExamManifest> =
  Object.fromEntries(REAL_FINAL_EXAM_MANIFESTS.map((m) => [m.examId, m]));

export const FINAL_THEORY_CHAPTER_LABELS: Record<string, string> = {
  'ch1-2': 'Chương 1–2: Tổng quan & ER',
  ch3: 'Chương 3: ĐSQH & SQL',
  ch4: 'Chương 4: PTH & Chuẩn hóa',
  ch5: 'Chương 5: Tối ưu Truy vấn',
  ch6: 'Chương 6: Bảo mật, Giao dịch & Lưu trữ',
};

export const FINAL_THEORY_TYPE_LABELS: Partial<Record<QuestionType, string>> = {
  single_choice: 'Trắc nghiệm 1 đáp án',
  multiple_choice: 'Nhiều lựa chọn',
  numeric_answer: 'Nhập số',
  short_answer: 'Trả lời ngắn',
  structured_answer: 'Tự luận cấu trúc',
  worked_solution: 'Tự luận',
};
