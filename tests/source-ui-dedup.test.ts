import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CH4_ALL_QUESTIONS } from '@/data/questionBank';
import { ALL_KNOWLEDGE_ARTICLES } from '@/data/knowledgeLibrary';
import { DocumentReferenceCard, DocumentReferenceGroup } from '@/components/ui/DocumentReferenceCard';
import { OriginalSourcePanel } from '@/components/ui/OriginalSourcePanel';
import { KnowledgeLibraryScreen } from '@/features/library/KnowledgeLibraryScreen';
import { SqlKnowledgeLibraryScreen } from '@/features/sql/SqlKnowledgeLibraryScreen';
import { SQL_PATTERNS_BY_ID } from '@/lib/sqlExamSets';

describe('Source UI Deduplication & Direct Bundled Open (WP4)', () => {
  it('collapses single/duplicate page refs on DocumentReferenceCard to one action button', () => {
    const singleHtml = renderToStaticMarkup(
      createElement(DocumentReferenceCard, {
        materialId: 'exam-khang-gk',
        title: 'Đề giữa kỳ CSDL — Thầy Khang',
        pages: [4, 4, 4],
      }),
    );
    expect(singleHtml).toContain('Mở tài liệu (Trang 4)');
    expect(singleHtml).not.toContain('doc-ref-page-chip');

    const multiHtml = renderToStaticMarkup(
      createElement(DocumentReferenceCard, {
        materialId: 'exam-khang-gk',
        title: 'Đề giữa kỳ CSDL — Thầy Khang',
        pages: [8, 4, 5, 4],
      }),
    );
    const chipMatches = multiHtml.match(/class="doc-ref-page-chip"/g) ?? [];
    expect(chipMatches).toHaveLength(3);
    expect(multiHtml).toContain('Tr. 4');
    expect(multiHtml).toContain('Tr. 5');
    expect(multiHtml).toContain('Tr. 8');
    expect(multiHtml).not.toContain('Mở tài liệu (Trang');
  });

  it('OriginalSourcePanel opens original exam directly with warning during strict mock_exam_active mode', () => {
    const q = CH4_ALL_QUESTIONS.find((item) => item.source.materialId === 'exam-khang-gk');
    expect(q).toBeDefined();

    const practiceHtml = renderToStaticMarkup(
      createElement(OriginalSourcePanel, {
        source: q!.source,
        mode: 'practice',
      }),
    );

    expect(practiceHtml).toContain('Mở đề gốc');
    expect(practiceHtml).toContain('Thông tin nguồn');
    expect(practiceHtml).not.toContain('Chưa có link công khai được xác minh');
    expect(practiceHtml).not.toContain('original-source-warning');

    const examHtml = renderToStaticMarkup(
      createElement(OriginalSourcePanel, {
        source: q!.source,
        mode: 'mock_exam_active',
      }),
    );
    expect(examHtml).toContain('Mở đề gốc');
    expect(examHtml).toContain('original-source-warning');

    const slideQ = CH4_ALL_QUESTIONS.find((item) => item.source.materialId === 'slide-khang-c4');
    if (slideQ) {
      const slideHtml = renderToStaticMarkup(
        createElement(OriginalSourcePanel, {
          source: slideQ.source,
          mode: 'mock_exam_active',
        }),
      );
      expect(slideHtml).not.toContain('Mở đề gốc');
      expect(slideHtml).not.toContain('Mở tài liệu gốc');
    }
  });

  it('KnowledgeLibraryScreen & SqlKnowledgeLibraryScreen render compact collapsible DocumentReferenceGroup with single offline badge and no duplicated filename', () => {
    const article = ALL_KNOWLEDGE_ARTICLES.find((a) => a.sourceReferences.length >= 2)
      ?? ALL_KNOWLEDGE_ARTICLES.find((a) => a.sourceReferences.length > 0);
    expect(article).toBeDefined();

    const html = renderToStaticMarkup(
      createElement(KnowledgeLibraryScreen, {
        articles: ALL_KNOWLEDGE_ARTICLES,
        activeArticleId: article!.id,
        onSelectArticle: () => {},
        onOpenQuestion: () => {},
      }),
    );

    const rowCount = html.match(/data-material-id="/g)?.length ?? 0;
    expect(rowCount).toBeGreaterThanOrEqual(1);
    expect(rowCount).toBeLessThanOrEqual(article!.sourceReferences.length);
    expect(html.match(/doc-ref-group__header/g)?.length ?? 0).toBe(1);
    expect(html.match(/Có sẵn offline/g)?.length ?? 0).toBe(1);
    expect(html).not.toContain('Tích hợp sẵn');
    expect(html).not.toContain('doc-ref-card__file');
    expect(html).toContain('Phạm vi kiến thức &amp; Luyện tập liên quan');

    const sqlPatterns = Object.values(SQL_PATTERNS_BY_ID);
    const sqlPattern = sqlPatterns.find((p) => (p.sourceReferences?.length ?? 0) > 0);
    expect(sqlPattern).toBeDefined();
    const sqlHtml = renderToStaticMarkup(
      createElement(SqlKnowledgeLibraryScreen, {
        patterns: sqlPatterns,
        initialPatternId: sqlPattern!.id,
      }),
    );
    expect(sqlHtml).toContain('doc-ref-group__toggle');
    expect(sqlHtml).toContain('data-material-id="');
    expect(sqlHtml.match(/Có sẵn offline/g)?.length ?? 0).toBe(1);
    expect(sqlHtml).not.toContain('doc-ref-card__file');
  });

  it('DocumentReferenceGroup merges duplicate materialId references and keeps one group status badge', () => {
    const html = renderToStaticMarkup(
      createElement(DocumentReferenceGroup, {
        title: 'Nguồn kiểm thử',
        items: [
          { materialId: 'slide-khang-c4', title: 'Slide Chương 4', pages: [12] },
          { materialId: 'slide-khang-c4', title: 'Slide Chương 4', pages: [15] },
          { materialId: 'exam-khang-gk', title: 'Đề GK Khang', pages: [4] },
        ],
      }),
    );
    expect(html.match(/data-material-id="/g)?.length ?? 0).toBe(2);
    expect(html.match(/Có sẵn offline/g)?.length ?? 0).toBe(1);
    expect(html).toContain('Tr. 12');
    expect(html).toContain('Tr. 15');
  });
});
