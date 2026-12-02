import type { Chapter4Question, MistakeRecord, QuestionDraft } from '@/types/spec';
import {
  getQuestionsByExamManifest,
  getQuestionsForCollection,
  type Ch4CollectionId,
} from '@/data/questionBank';
import {
  getEffectivePracticeStatus,
  type PracticeFilterStatus,
} from '@/lib/demoGrader';

export type PracticeStudyMode =
  | 'all'
  | 'by_exam'
  | 'by_topic'
  | 'unstarted'
  | 'mistakes'
  | 'synthetic';

export type PracticeSourceFilter = 'all' | 'real_exam' | 'slide' | 'synthetic';

export interface PracticeFilterState {
  studyMode: PracticeStudyMode;
  collectionId: Ch4CollectionId;
  topicId: string;
  questionType: Chapter4Question['type'] | 'all';
  difficulty: 'all' | 'basic' | 'exam' | 'advanced';
  sourceOrigin: PracticeSourceFilter;
  status: PracticeFilterStatus | 'all';
}

export const DEFAULT_PRACTICE_FILTERS: PracticeFilterState = {
  studyMode: 'by_exam',
  collectionId: 'exam-khang-gk2-p04',
  topicId: 'all',
  questionType: 'all',
  difficulty: 'all',
  sourceOrigin: 'all',
  status: 'all',
};

export function getQuestionSourceOrigin(
  q: Chapter4Question,
): Exclude<PracticeSourceFilter, 'all'> {
  if (q.source.isSynthetic) return 'synthetic';
  if (q.source.materialId === 'slide-khang-c4') return 'slide';
  return 'real_exam';
}

export function filterPracticeQuestions(
  allVerifiedQuestions: Chapter4Question[],
  filters: PracticeFilterState,
  drafts: Record<string, QuestionDraft>,
  mistakeRecords: Record<string, MistakeRecord>,
): Chapter4Question[] {
  let pool: Chapter4Question[];
  if (filters.studyMode === 'by_exam') {
    pool =
      filters.collectionId === 'all'
        ? allVerifiedQuestions
        : filters.collectionId === 'synthetic'
          ? getQuestionsForCollection('synthetic')
          : getQuestionsByExamManifest(filters.collectionId);
  } else if (filters.studyMode === 'synthetic') {
    pool = allVerifiedQuestions.filter((q) => q.source.isSynthetic);
  } else if (filters.studyMode === 'mistakes') {
    pool = allVerifiedQuestions.filter((q) => {
      const m = mistakeRecords[q.id];
      const d = drafts[q.id];
      return Boolean(m) || d?.lastCheckStatus === 'incorrect';
    });
  } else if (filters.studyMode === 'unstarted') {
    pool = allVerifiedQuestions.filter(
      (q) => getEffectivePracticeStatus(q, drafts[q.id]) === 'unstarted',
    );
  } else {
    pool = allVerifiedQuestions;
  }

  return pool.filter((q) => {
    if (filters.topicId !== 'all' && !q.topicIds.includes(filters.topicId)) {
      return false;
    }
    if (filters.questionType !== 'all' && q.type !== filters.questionType) {
      return false;
    }
    if (filters.difficulty !== 'all' && (q.difficulty ?? 'exam') !== filters.difficulty) {
      return false;
    }
    if (filters.sourceOrigin !== 'all' && getQuestionSourceOrigin(q) !== filters.sourceOrigin) {
      return false;
    }
    if (filters.status !== 'all') {
      const effective = getEffectivePracticeStatus(q, drafts[q.id]);
      if (effective !== filters.status) return false;
    }
    return true;
  });
}

export const PRACTICE_TOPIC_LABELS: Record<string, string> = {
  'fd-closure': 'Bao đóng tập thuộc tính',
  'armstrong-axioms': 'Tiên đề Armstrong & Suy diễn',
  'candidate-keys': 'Khóa ứng viên (TN / TĐ / TG)',
  'closure-cardinality': 'So sánh lực lượng bao đóng',
  'fd-equivalence': 'Tương đương tập PTH',
  'minimal-cover': 'Phủ tối thiểu',
  'non-redundant-cover': 'Phủ không dư thừa',
  'fd-projection': 'Hình chiếu tập PTH',
  'normal-form-1nf': 'Dạng chuẩn 1NF',
  'normal-form-2nf': 'Dạng chuẩn 2NF',
  'normal-form-3nf': 'Dạng chuẩn 3NF',
  'normal-form-bcnf': 'Dạng chuẩn BCNF',
  'chase-algorithm': 'Thuật toán 5 (Chase)',
  'lossless-join': 'Bảo toàn thông tin',
  'dependency-preservation': 'Bảo toàn tập PTH',
  'synthesis-3nf': 'Tổng hợp 3NF',
  'decomposition': 'Phân rã chuẩn hóa',
};
