import { describe, expect, it } from 'vitest';
import { ALL_KNOWLEDGE_ARTICLES, ALL_KNOWLEDGE_BY_ID } from '@/data/knowledgeLibrary';
import { buildKnowledgeArticleSections } from '@/features/library/knowledgeArticleSections';

describe('Knowledge Library Dynamic Sequential Section Numbering', () => {
  it('assigns contiguous letters A, B, C... with zero gaps for every article in the 36-article library', () => {
    expect(ALL_KNOWLEDGE_ARTICLES).toHaveLength(36);

    for (const article of ALL_KNOWLEDGE_ARTICLES) {
      const { tocSections, headingById } = buildKnowledgeArticleSections(article);
      const numberedToc = tocSections.filter((s) => /^[A-Z]\.\s/.test(s.label));
      const expectedLetters = numberedToc.map((_, idx) => String.fromCharCode(65 + idx));
      const actualLetters = numberedToc.map((s) => s.label[0]);

      expect(
        actualLetters,
        `Gap detected in TOC section lettering for ${article.id}: ${numberedToc.map((s) => s.label).join(', ')}`,
      ).toEqual(expectedLetters);

      for (const s of numberedToc) {
        expect(headingById[s.id]?.startsWith(`${s.label[0]}. `)).toBe(true);
      }
    }
  });

  it('renumbers k-ch4-fd and k-ch12-db-overview starting directly at A, B, C without jumping A -> C', () => {
    const fd = ALL_KNOWLEDGE_BY_ID['k-ch4-fd'];
    const overview = ALL_KNOWLEDGE_BY_ID['k-ch12-db-overview'];
    expect(fd.prerequisites).toHaveLength(0);
    expect(overview.prerequisites).toHaveLength(0);

    for (const article of [fd, overview]) {
      const { headingById } = buildKnowledgeArticleSections(article);
      expect(headingById['sec-objectives']).toBe('A. Mục tiêu học tập');
      expect(headingById['sec-prerequisites']).toBeUndefined();
      expect(headingById['sec-intuitive']).toBe('B. Giải thích bản chất (Trực quan)');
      expect(headingById['sec-formal']).toBe('C. Định nghĩa chính xác & Ký hiệu');
    }
  });
});
