import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  FINAL_SHARED_CONTEXTS_BY_ID,
  FINAL_THEORY_BY_ID,
  FINAL_THEORY_VERIFIED_QUESTIONS,
  REAL_FINAL_EXAM_MANIFESTS,
} from '@/data/finalTheoryBank';
import {
  buildFinalMockExamQuestionIds,
  FINAL_MOCK_EXAM_PRESETS,
} from '@/features/final-theory/finalMockExam';
import { resolveRoadmapDayScope } from '@/lib/roadmapScope';
import { McqOptionsReviewList } from '@/components/ui/ExamReviewPrimitives';
import { OptionVisualInline, QuestionVisualPanel } from '@/components/ui/QuestionVisualPanel';
import { getDeduplicatedQuestionVisualIds, SharedContextCard } from '@/components/ui/SharedContextCard';

describe('Wave 3 Visual Diagrams, Shared Contexts, Real-Exam Mock Presets & Priority', () => {
  it('builds CBT 40-question real-exam blueprint, customizable role filter, and all 9 real exam presets', () => {
    expect(FINAL_MOCK_EXAM_PRESETS).toHaveLength(2 + REAL_FINAL_EXAM_MANIFESTS.length);

    const cbtPreset = FINAL_MOCK_EXAM_PRESETS[0];
    expect(cbtPreset.id).toBe('final-cbt-real-40');
    const cbtIds = buildFinalMockExamQuestionIds(
      cbtPreset.id,
      cbtPreset.defaultConfig,
      FINAL_THEORY_VERIFIED_QUESTIONS,
    );
    expect(cbtIds).toHaveLength(40);
    expect(new Set(cbtIds).size).toBe(40);

    const byChapter: Record<string, number> = {};
    for (const id of cbtIds) {
      const q = FINAL_THEORY_BY_ID[id];
      expect(q).toBeDefined();
      expect(q.type === 'single_choice' || q.type === 'multiple_choice').toBe(true);
      byChapter[q.chapterId] = (byChapter[q.chapterId] ?? 0) + 1;
    }
    expect(byChapter).toEqual({ 'ch1-2': 6, ch3: 12, ch4: 11, ch5: 4, ch6: 7 });

    // Custom bankRoleFilter: active_real only
    const customPreset = FINAL_MOCK_EXAM_PRESETS.find((p) => p.id === 'final-theory-ch1-6')!;
    expect(customPreset.isConfigurableCustom).toBe(true);
    const realOnlyIds = buildFinalMockExamQuestionIds(
      customPreset.id,
      { ...customPreset.defaultConfig, questionCount: 40, bankRoleFilter: 'active_real' },
      FINAL_THEORY_VERIFIED_QUESTIONS,
    );
    expect(realOnlyIds).toHaveLength(40);
    expect(realOnlyIds.every((id) => FINAL_THEORY_BY_ID[id]?.bankRole === 'active_real')).toBe(true);

    // All 9 real exam manifests map 1:1 to exact ordered presets
    for (const manifest of REAL_FINAL_EXAM_MANIFESTS) {
      const preset = FINAL_MOCK_EXAM_PRESETS.find((p) => p.id === `real-exam-${manifest.examId}`);
      expect(preset, `Missing preset for ${manifest.examId}`).toBeDefined();
      expect(preset?.completenessNote).toBe(manifest.completenessNote);
      const ids = buildFinalMockExamQuestionIds(
        preset!.id,
        preset!.defaultConfig,
        FINAL_THEORY_VERIFIED_QUESTIONS,
      );
      expect(ids).toEqual(manifest.orderedQuestionIds);
    }
  });

  it('renders QuestionVisualPanel in SSR defaulting to reconstructed SVG with PDF and PNG links', () => {
    const html = renderToStaticMarkup(
      createElement(QuestionVisualPanel, {
        assetIds: ['vis-qtree-product-supplier', 'vis-hash-mod5'],
      }),
    );
    expect(html).toContain('/bundled-docs/visuals/reconstructed/vis-qtree-product-supplier');
    expect(html).toContain('/bundled-docs/visuals/pdf/vis-qtree-product-supplier');
    expect(html).toContain('/bundled-docs/visuals/reconstructed/vis-hash-mod5');
    expect(html).toContain('/bundled-docs/visuals/pdf/vis-hash-mod5');
    expect(html).toContain('Sơ đồ rõ nét');
    expect(html).toContain('Ảnh đề gốc');
    expect(html).toContain('PDF rõ nét');
    expect(html).toContain('Phóng to');
  });

  it('renders OptionVisualInline and McqOptionsReviewList for ER option diagrams (real-ck-20241-q6)', () => {
    const q = FINAL_THEORY_BY_ID['real-ck-20241-q6'];
    expect(q).toBeDefined();
    expect(q.type).toBe('single_choice');
    if (q.type === 'single_choice') {
      expect(q.optionVisualAssets).toBeDefined();
      const singleInline = renderToStaticMarkup(
        createElement(OptionVisualInline, { assetId: 'vis-er-factory-opt1' }),
      );
      expect(singleInline).toContain('/bundled-docs/visuals/reconstructed/vis-er-factory-opt1');
      expect(singleInline).toContain('/bundled-docs/visuals/pdf/vis-er-factory-opt1');

      const reviewHtml = renderToStaticMarkup(
        createElement(McqOptionsReviewList, {
          options: q.options,
          selectedIds: [q.answer.correctOptionId],
          correctIds: [q.answer.correctOptionId],
          optionVisualAssets: q.optionVisualAssets,
        }),
      );
      for (let i = 1; i <= 4; i += 1) {
        expect(reviewHtml).toContain(`/bundled-docs/visuals/reconstructed/vis-er-factory-opt${i}`);
        expect(reviewHtml).toContain(`/bundled-docs/visuals/pdf/vis-er-factory-opt${i}`);
      }
    }
  });

  it('renders SharedContextCard and deduplicates shared visual assets from question visuals', () => {
    const sc1Html = renderToStaticMarkup(
      createElement(SharedContextCard, { contextId: 'ctx-20252-sc1' }),
    );
    expect(sc1Html).toContain(FINAL_SHARED_CONTEXTS_BY_ID['ctx-20252-sc1'].title);
    expect(sc1Html).toContain('Thu gọn');

    const svHtml = renderToStaticMarkup(
      createElement(SharedContextCard, { contextId: 'ctx-sinhvien-lop-dangky-monhoc' }),
    );
    expect(svHtml).toContain('/bundled-docs/visuals/reconstructed/vis-tbl-sinhvien-dangky');

    const deduped = getDeduplicatedQuestionVisualIds(
      ['vis-tbl-sinhvien-dangky', 'vis-qtree-product-supplier'],
      'ctx-sinhvien-lop-dangky-monhoc',
    );
    expect(deduped).toEqual(['vis-qtree-product-supplier']);
  });

  it('orders Final Theory roadmap day scopes by real-exam priority', () => {
    const day3 = resolveRoadmapDayScope('final_theory', 3);
    expect(day3).not.toBeNull();
    expect(day3!.questionIds.length).toBeGreaterThan(0);
    const firstQ = FINAL_THEORY_BY_ID[day3!.questionIds[0]];
    expect(firstQ?.bankRole).toBe('active_real');
  });
});
