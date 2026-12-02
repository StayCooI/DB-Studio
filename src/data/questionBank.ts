import type {
  Chapter4Question,
  ExamManifest,
  QuestionBankIndex,
} from '@/types/spec';

import ch4Index from '@data/questions/ch4/index.json';
import khangP04 from '@data/questions/ch4/khang-gk2-p04.json';
import khangP05 from '@data/questions/ch4/khang-gk2-p05.json';
import khang20212 from '@data/questions/ch4/khang-gk2-2021-2.json';
import slideExercises from '@data/questions/ch4/slide-exercises.json';
import phuongMidterms from '@data/questions/ch4/other-midterms/phuong-midterms.json';
import trinhMidterms from '@data/questions/ch4/other-midterms/trinh-midterms.json';
import kimAnh20241 from '@data/questions/ch4/other-midterms/kim-anh-2024-1.json';
import supplementaryExamsCh4 from '@data/questions/ch4/supplementary-exams-ch4.json';
import ch4Variants from '@data/questions/ch4/synthetic/ch4-practice-variants.json';

import manifestKhangP04 from '@data/questions/ch4/exams/khang-gk2-p04.manifest.json';
import manifestKhangP05 from '@data/questions/ch4/exams/khang-gk2-p05.manifest.json';
import manifestKhang20212 from '@data/questions/ch4/exams/khang-gk2-2021-2.manifest.json';
import manifestSlideC4 from '@data/questions/ch4/exams/slide-c4-exercises.manifest.json';
import manifestOtherMidterms from '@data/questions/ch4/exams/other-midterms-ch4.manifest.json';
import manifestSupplementaryCh4 from '@data/questions/ch4/exams/supplementary-ch4-exams.manifest.json';
import manifestSyntheticCh4 from '@data/questions/ch4/exams/synthetic-ch4-gk2.manifest.json';

export const CH4_QUESTION_INDEX = ch4Index as QuestionBankIndex;

export const CH4_BATCHES: Record<string, Chapter4Question[]> = {
  'khang-gk2-p04': khangP04 as Chapter4Question[],
  'khang-gk2-p05': khangP05 as Chapter4Question[],
  'khang-gk2-2021-2': khang20212 as Chapter4Question[],
  'slide-exercises': slideExercises as Chapter4Question[],
  'phuong-midterms': phuongMidterms as Chapter4Question[],
  'trinh-midterms': trinhMidterms as Chapter4Question[],
  'kim-anh-2024-1': kimAnh20241 as Chapter4Question[],
  'supplementary-exams-ch4': supplementaryExamsCh4 as Chapter4Question[],
  'ch4-practice-variants': ch4Variants as Chapter4Question[],
};

export const CH4_ALL_QUESTIONS: Chapter4Question[] = [
  ...(khangP04 as Chapter4Question[]),
  ...(khangP05 as Chapter4Question[]),
  ...(khang20212 as Chapter4Question[]),
  ...(slideExercises as Chapter4Question[]),
  ...(phuongMidterms as Chapter4Question[]),
  ...(trinhMidterms as Chapter4Question[]),
  ...(kimAnh20241 as Chapter4Question[]),
  ...(supplementaryExamsCh4 as Chapter4Question[]),
  ...(ch4Variants as Chapter4Question[]),
];

/**
 * Official practice bank: strictly excludes `pending` and `rejected` items.
 */
export const CH4_VERIFIED_QUESTIONS: Chapter4Question[] = CH4_ALL_QUESTIONS.filter(
  (q) => q.verification.status === 'verified',
);

export const CH4_BY_ID: Record<string, Chapter4Question> = Object.fromEntries(
  CH4_VERIFIED_QUESTIONS.map((q) => [q.id, q]),
);

export const CH4_EXAM_MANIFESTS: ExamManifest[] = [
  manifestKhangP04 as ExamManifest,
  manifestKhangP05 as ExamManifest,
  manifestKhang20212 as ExamManifest,
  manifestSlideC4 as ExamManifest,
  manifestOtherMidterms as ExamManifest,
  manifestSupplementaryCh4 as ExamManifest,
  manifestSyntheticCh4 as ExamManifest,
];

export const CH4_EXAM_BY_ID: Record<string, ExamManifest> = Object.fromEntries(
  CH4_EXAM_MANIFESTS.map((m) => [m.examId, m]),
);

export function getQuestionsByExamManifest(examId: string): Chapter4Question[] {
  const manifest = CH4_EXAM_BY_ID[examId];
  if (!manifest) return [];
  return manifest.orderedQuestionIds
    .map((id) => CH4_BY_ID[id])
    .filter((q): q is Chapter4Question => Boolean(q));
}

export function getQuestionsByBatchId(batchId: string): Chapter4Question[] {
  const raw = CH4_BATCHES[batchId] ?? [];
  return raw.filter((q) => q.verification.status === 'verified');
}

export type Ch4CollectionId =
  | 'exam-khang-gk2-p04'
  | 'exam-khang-gk2-p05'
  | 'exam-khang-gk2-2021-2'
  | 'slide-c4-exercises'
  | 'other-midterms-ch4'
  | 'supplementary-ch4-exams'
  | 'synthetic'
  | 'all';

export const CH4_COLLECTIONS: { id: Ch4CollectionId; label: string }[] = [
  { id: 'exam-khang-gk2-p04', label: 'Đề GK2 Thầy Khang — Trang 4 (8 câu)' },
  { id: 'exam-khang-gk2-p05', label: 'Đề GK2 Thầy Khang — Trang 5 (8 câu)' },
  { id: 'exam-khang-gk2-2021-2', label: 'Đề GK2 Thầy Khang — Kỳ 2021.2 (Trang 8)' },
  { id: 'slide-c4-exercises', label: 'Bài tập Slide C4 (Bài 3–12)' },
  { id: 'other-midterms-ch4', label: 'Đề các lớp khác (Phương, Trinh, Kim Anh)' },
  { id: 'supplementary-ch4-exams', label: 'Đề cuối kỳ bổ sung (K53, K55, K56, Moodle — 10 câu)' },
  { id: 'synthetic', label: 'Biến thể luyện tập Chương 4' },
  { id: 'all', label: 'Tất cả câu hỏi Chương 4 đã xác minh' },
];

export function getQuestionsForCollection(collectionId: Ch4CollectionId): Chapter4Question[] {
  if (collectionId === 'all') return CH4_VERIFIED_QUESTIONS;
  if (collectionId === 'synthetic') return getQuestionsByBatchId('ch4-practice-variants');
  return getQuestionsByExamManifest(collectionId);
}

export function findCollectionForQuestion(questionId: string): Ch4CollectionId {
  for (const col of CH4_COLLECTIONS) {
    if (col.id === 'all') continue;
    if (getQuestionsForCollection(col.id).some((q) => q.id === questionId)) {
      return col.id;
    }
  }
  return 'all';
}
