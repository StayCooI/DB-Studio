import type { KnowledgeArticle } from '@/types/spec';

export interface KnowledgeArticleSectionMeta {
  id: string;
  letter: string | null;
  tocLabel: string;
  headingText: string;
}

/**
 * Computes contiguous sequential section letters (A, B, C, ...) for every
 * actually rendered numbered section of a KnowledgeArticle so skipped optional
 * sections (e.g. missing prerequisites or methodOrAlgorithm) never leave letter gaps.
 */
export function buildKnowledgeArticleSections(article: KnowledgeArticle): {
  tocSections: { id: string; label: string }[];
  headingById: Record<string, string>;
} {
  const showInteractive = Boolean(
    article.interactiveDemo ||
      article.id.startsWith('k-ch4-nf') ||
      article.id.includes('1nf') ||
      article.id.includes('2nf') ||
      article.id.includes('3nf') ||
      article.id.includes('bcnf'),
  );

  const rawNumbered: { id: string; tocTitle: string; headingTitle: string; present: boolean }[] = [
    {
      id: 'sec-objectives',
      tocTitle: 'Mục tiêu',
      headingTitle: 'Mục tiêu học tập',
      present: true,
    },
    {
      id: 'sec-prerequisites',
      tocTitle: 'Kiến thức nền',
      headingTitle: 'Kiến thức cần biết trước',
      present: article.prerequisites.length > 0,
    },
    {
      id: 'sec-intuitive',
      tocTitle: 'Bản chất',
      headingTitle: 'Giải thích bản chất (Trực quan)',
      present: true,
    },
    {
      id: 'sec-formal',
      tocTitle: 'Định nghĩa & Công thức',
      headingTitle: 'Định nghĩa chính xác & Ký hiệu',
      present: true,
    },
    {
      id: 'sec-method',
      tocTitle: 'Thuật toán',
      headingTitle: 'Phương pháp / Thuật toán',
      present: Boolean(article.methodOrAlgorithm),
    },
    {
      id: 'sec-examples',
      tocTitle: 'Ví dụ',
      headingTitle: 'Ví dụ minh họa từng bước',
      present: article.workedExamples.length > 0,
    },
    {
      id: 'sec-mistakes',
      tocTitle: 'Lỗi thường gặp',
      headingTitle: 'Lỗi thường gặp & Cách tránh mất điểm',
      present: true,
    },
    {
      id: 'sec-template',
      tocTitle: 'Mẫu trình bày',
      headingTitle: 'Mẫu trình bày bài làm trên giấy',
      present: Boolean(article.examAnswerTemplate),
    },
    {
      id: 'sec-revision',
      tocTitle: 'Ôn nhanh',
      headingTitle: 'Tóm tắt ôn nhanh',
      present: true,
    },
    {
      id: 'sec-practice',
      tocTitle: 'Luyện tập',
      headingTitle: 'Bài luyện tập liên quan',
      present: article.relatedQuestionIds.length > 0,
    },
  ];

  const activeNumbered = rawNumbered.filter((item) => item.present);
  const headingById: Record<string, string> = {};
  const tocNumbered: { id: string; label: string }[] = [];

  activeNumbered.forEach((item, index) => {
    const letter = String.fromCharCode(65 + index);
    headingById[item.id] = `${letter}. ${item.headingTitle}`;
    tocNumbered.push({
      id: item.id,
      label: `${letter}. ${item.tocTitle}`,
    });
  });

  const tocSections: { id: string; label: string }[] = [];
  for (const item of tocNumbered) {
    tocSections.push(item);
    if (item.id === 'sec-examples' && showInteractive) {
      tocSections.push({ id: 'sec-interactive', label: 'Thử nghiệm' });
    }
  }
  if (!tocSections.some((s) => s.id === 'sec-interactive') && showInteractive) {
    tocSections.splice(Math.min(4, tocSections.length), 0, {
      id: 'sec-interactive',
      label: 'Thử nghiệm',
    });
  }
  tocSections.push({ id: 'sec-sources', label: 'Nguồn & Liên kết' });

  return { tocSections, headingById };
}
