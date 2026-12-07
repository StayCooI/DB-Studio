import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import rawPatterns from '@data/sql/sql-patterns.json';
import type { SqlOpenBookPattern } from '@/types/spec';
import { ALL_KNOWLEDGE_ARTICLES } from '@/data/knowledgeLibrary';
import { getSqlDocumentGroups, selectSqlDocumentPatterns } from '@/lib/sqlDocuments';
import { paginateSqlDocuments } from '@/lib/sqlDocumentPagination';
import { SqlDocumentsScreen } from '@/features/sql/SqlDocumentsScreen';
import { SqlKnowledgeLibraryScreen } from '@/features/sql/SqlKnowledgeLibraryScreen';
import { KnowledgeLibraryScreen } from '@/features/library/KnowledgeLibraryScreen';

const patterns = rawPatterns as SqlOpenBookPattern[];

describe('SQL document selection', () => {
  it('groups the shared 38 lessons and selects by group in learning order', () => {
    const groups = getSqlDocumentGroups(patterns);
    expect(patterns).toHaveLength(38);
    expect(groups.length).toBeGreaterThan(1);
    const selected = selectSqlDocumentPatterns(patterns, new Set([groups[0].name]));
    expect(selected.length).toBe(groups[0].items.length);
    expect(selected.map((item) => item.learningOrder)).toEqual([...selected.map((item) => item.learningOrder)].sort((a, b) => (a ?? 0) - (b ?? 0)));
    expect(selectSqlDocumentPatterns(patterns, new Set())).toEqual([]);
    expect(selectSqlDocumentPatterns(patterns, new Set(groups.map((group) => group.name)))).toHaveLength(38);
  });

  it('renders syntax-highlighted SQL tokens inside SqlDocumentsScreen pre blocks', () => {
    const html = renderToStaticMarkup(createElement(SqlDocumentsScreen, { patterns }));
    expect(html).toContain('sql-token--keyword');
    expect(html).toContain('sql-token--type');
    expect(html).toContain('sql-token--function');
  });

  it('unifies accent practice CTA buttons across KnowledgeLibrary & SqlKnowledgeLibrary and uses calm dialect/example notes', () => {
    const patWithNotes = patterns.find((p) => Boolean(p.sqlServerNote) && Boolean(p.expectedResult));
    expect(patWithNotes).toBeDefined();

    const sqlLibHtml = renderToStaticMarkup(
      createElement(SqlKnowledgeLibraryScreen, {
        patterns,
        initialPatternId: patWithNotes!.id,
        onOpenSqlQuestion: () => {},
      }),
    );
    expect(sqlLibHtml).toContain('class="dialect-note-details"');
    expect(sqlLibHtml).not.toContain('ui-feedback--warning');
    expect(sqlLibHtml).toContain('Kết quả minh họa (ví dụ mẫu):');
    expect(sqlLibHtml).not.toContain('ui-feedback--success');
    expect(sqlLibHtml).toContain('ui-btn--accent');

    const articleWithQuestions = ALL_KNOWLEDGE_ARTICLES.find((a) => a.relatedQuestionIds.length > 0);
    expect(articleWithQuestions).toBeDefined();
    const theoryLibHtml = renderToStaticMarkup(
      createElement(KnowledgeLibraryScreen, {
        articles: ALL_KNOWLEDGE_ARTICLES,
        activeArticleId: articleWithQuestions!.id,
        onSelectArticle: () => {},
        onOpenQuestion: () => {},
      }),
    );
    expect(theoryLibHtml).toContain('ui-btn--accent');
  });

  it('paginates SQL documents deterministically into discrete A4 sheets in strict left->right column order without empty pages', () => {
    const groups = getSqlDocumentGroups(patterns);
    const pages2Col = paginateSqlDocuments({
      groups,
      mode: 'quick',
      columns: 2,
      breakPerGroup: false,
    });
    expect(pages2Col.length).toBeGreaterThanOrEqual(2);
    expect(pages2Col[0].hasCover).toBe(true);
    expect(pages2Col.every((p, idx) => p.pageNumber === idx + 1 && p.totalPages === pages2Col.length)).toBe(true);
    expect(pages2Col.every((p) => p.leftColumn.length > 0 || p.rightColumn.length > 0)).toBe(true);

    // Flatten strictly Page 1 Left -> Page 1 Right -> Page 2 Left -> Page 2 Right
    const orderedIds: string[] = [];
    const groupSeqIndices: number[] = [];
    for (const page of pages2Col) {
      for (const item of [...page.leftColumn, ...page.rightColumn]) {
        if (item.kind === 'lesson') {
          orderedIds.push(item.lesson.id);
          groupSeqIndices.push(item.groupIndex);
        }
      }
    }
    expect(orderedIds).toHaveLength(38);
    expect(new Set(orderedIds).size).toBe(38);
    // Group index never goes backwards
    for (let i = 1; i < groupSeqIndices.length; i += 1) {
      expect(groupSeqIndices[i]).toBeGreaterThanOrEqual(groupSeqIndices[i - 1]);
    }

    // Handbook forces 1 column
    const handbookPages = paginateSqlDocuments({
      groups,
      mode: 'handbook',
      columns: 2,
      breakPerGroup: true,
    });
    expect(handbookPages.every((p) => p.columns === 1 && p.rightColumn.length === 0)).toBe(true);

    // Subset group filtering shrinks pages cleanly
    const subsetPages = paginateSqlDocuments({
      groups: groups.slice(0, 2),
      mode: 'quick',
      columns: 2,
      breakPerGroup: false,
    });
    expect(subsetPages.length).toBeLessThan(pages2Col.length);

    // SqlDocumentsScreen renders discrete A4 sheet structure, scaled frame, zoom selector, and Page X / N footers
    const html = renderToStaticMarkup(createElement(SqlDocumentsScreen, { patterns }));
    expect(html).toContain('sql-doc-a4-stage');
    expect(html).toContain('sql-doc-a4-frame');
    expect(html).toContain('sql-doc-a4-sheet');
    expect(html).toContain('data-page-number="1"');
    expect(html).toContain('Trang 1 /');
  });
});
