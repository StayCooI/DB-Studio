import { describe, expect, it } from 'vitest';
import { SOURCE_CATALOG_BY_ID, SOURCE_CATALOG_ENTRIES } from '@/data/sourceCatalog';
import {
  isOriginalExamDocument,
  isTargetLockedInExam,
  resolveQuestionSourceProvenance,
} from '@/lib/sourceProvenance';
import type { QuestionSource } from '@/types/spec';

const BASE_SOURCE: QuestionSource = {
  exam: 'Đề CK Moodle IT3090',
  year: '2020',
  shift: null,
  questionNumber: 'Câu 7',
  isSynthetic: false,
  note: 'Đã chuẩn hóa dialect sang MySQL 8.4',
  materialId: 'exam-moodle-ck-2020',
  page: 4,
  derivedFrom: null,
};

describe('resolveQuestionSourceProvenance & Exam Target Locking', () => {
  it('returns fallback status when material has no verified public URL', () => {
    const resolved = resolveQuestionSourceProvenance(
      { source: BASE_SOURCE, discrepancyNote: 'MySQL dùng VALUES thay vì VALUE' },
      { mode: 'practice' },
    );

    expect(resolved.isSynthetic).toBe(false);
    expect(resolved.publicUrl).toBeNull();
    expect(resolved.publicLinkStatus).toBe('no_verified_public_url');
    expect(resolved.pageOrSlide).toBe('Trang 4');
    expect(resolved.questionCode).toBe('Câu 7');
    expect(resolved.adaptationNote).toContain('MySQL 8.4');
    expect(resolved.adaptationNote).toContain('VALUES');
    expect(resolved.statusMessage).toContain('Chưa có link công khai được xác minh');
  });

  it('labels synthetic questions without fabricating an original exam', () => {
    const syntheticSource: QuestionSource = {
      exam: null,
      year: null,
      shift: null,
      questionNumber: null,
      isSynthetic: true,
      note: 'Biến thể luyện tập',
      materialId: null,
      page: null,
      derivedFrom: 'ch4-khang-p4-q1',
    };

    const resolved = resolveQuestionSourceProvenance(
      { source: syntheticSource },
      { mode: 'practice' },
    );

    expect(resolved.isSynthetic).toBe(true);
    expect(resolved.publicLinkStatus).toBe('synthetic');
    expect(resolved.publicUrl).toBeNull();
    expect(resolved.derivedFrom).toBe('ch4-khang-p4-q1');
    expect(resolved.statusMessage).toContain('tự biên soạn');
  });

  it('identifies original exam documents vs slides/guides and keeps slides locked in mock_exam_active', () => {
    const slideEntry = SOURCE_CATALOG_BY_ID['slide-khang-c3'];
    const guideEntry = SOURCE_CATALOG_BY_ID['lab-guide-1'];
    const khangGk = SOURCE_CATALOG_BY_ID['exam-khang-gk'];
    const moodleCk = SOURCE_CATALOG_BY_ID['exam-moodle-ck-2020'];
    const qlcb = SOURCE_CATALOG_BY_ID['lab-sample-qlchuyenbay'];
    const qlpc = SOURCE_CATALOG_BY_ID['lab-sample-qlphico'];

    expect(isOriginalExamDocument(khangGk)).toBe(true);
    expect(isOriginalExamDocument(moodleCk)).toBe(true);
    expect(isOriginalExamDocument(SOURCE_CATALOG_BY_ID['lab-ck-20252'])).toBe(true);
    expect(isOriginalExamDocument(qlcb)).toBe(true);
    expect(isOriginalExamDocument(qlpc)).toBe(true);
    expect(isOriginalExamDocument(slideEntry)).toBe(false);
    expect(isOriginalExamDocument(guideEntry)).toBe(false);
    expect(isOriginalExamDocument(undefined)).toBe(false);

    // Slides & guides stay locked in mock_exam_active
    expect(isTargetLockedInExam(slideEntry, 'mock_exam_active').locked).toBe(true);
    expect(isTargetLockedInExam(guideEntry, 'mock_exam_active').locked).toBe(true);

    // Original exams are unlocked directly in mock_exam_active (even if containsAnswer is true/unknown) with warning
    expect(isTargetLockedInExam(moodleCk, 'mock_exam_active').locked).toBe(false);
    expect(isTargetLockedInExam(khangGk, 'mock_exam_active').locked).toBe(false);
    expect(isTargetLockedInExam(qlcb, 'mock_exam_active').locked).toBe(false);

    const resolvedExam = resolveQuestionSourceProvenance(
      { source: BASE_SOURCE },
      { mode: 'mock_exam_active' },
    );
    expect(resolvedExam.linkHiddenDuringExam).toBe(false);
    expect(resolvedExam.adaptationNote).toBeNull();
    expect(resolvedExam.answerWarning).toContain('đáp án');
    expect(resolvedExam.targets[0]?.isOriginalExam).toBe(true);

    const resolvedCleanSample = resolveQuestionSourceProvenance(
      {
        source: {
          ...BASE_SOURCE,
          materialId: 'lab-sample-qlchuyenbay',
          page: 1,
        },
      },
      { mode: 'mock_exam_active' },
    );
    expect(resolvedCleanSample.linkHiddenDuringExam).toBe(false);
    expect(resolvedCleanSample.answerWarning).toBeNull();
  });

  it('in mock_exam_open_book mode allows containsAnswer: false slides and all original exams, locks answer-bearing guides', () => {
    const safeSlide = SOURCE_CATALOG_BY_ID['slide-khang-c3'];
    const unknownExam = SOURCE_CATALOG_BY_ID['exam-khang-gk'];
    expect(safeSlide?.containsAnswer).toBe(false);
    expect(unknownExam?.containsAnswer).toBe('unknown');

    expect(isTargetLockedInExam(safeSlide, 'mock_exam_open_book').locked).toBe(false);
    expect(isTargetLockedInExam(unknownExam, 'mock_exam_open_book').locked).toBe(false);
    expect(isTargetLockedInExam(undefined, 'mock_exam_open_book').locked).toBe(true);
  });

  it('allows review and practice_with_source modes without locking provenance', () => {
    const resolved = resolveQuestionSourceProvenance(
      { source: BASE_SOURCE },
      { mode: 'mock_exam_review' },
    );

    expect(resolved.linkHiddenDuringExam).toBe(false);
    expect(resolved.documentTitle).toContain('Moodle');
    expect(isTargetLockedInExam(SOURCE_CATALOG_BY_ID['exam-khang-gk'], 'mock_exam_practice_source').locked).toBe(false);
  });

  it('catalog contains all 56 entries including separated QLChuyenBay & QLPhiCo with explicit rights fields', () => {
    expect(SOURCE_CATALOG_ENTRIES).toHaveLength(56);
    expect(SOURCE_CATALOG_BY_ID['lab-sample-qlchuyenbay']).toBeDefined();
    expect(SOURCE_CATALOG_BY_ID['lab-sample-qlphico']).toBeDefined();
    for (const entry of SOURCE_CATALOG_ENTRIES) {
      expect(entry.materialId).toBeTruthy();
      expect(entry.title).toBeTruthy();
      expect(entry.localFileName).toBeTruthy();
      if (entry.publicUrl) {
        expect(entry.publicUrl.startsWith('http://') || entry.publicUrl.startsWith('https://')).toBe(true);
        expect(entry.urlVerifiedAt).toBeTruthy();
      }
    }
  });
});
