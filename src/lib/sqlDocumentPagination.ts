import type { SqlOpenBookPattern } from '@/types/spec';

export interface SqlDocumentGroup {
  name: string;
  items: SqlOpenBookPattern[];
}

export type PaginatedCardItem =
  | { kind: 'group_heading'; groupName: string; groupIndex: number }
  | { kind: 'lesson'; lesson: SqlOpenBookPattern; groupName: string; groupIndex: number };

export interface PaginatedA4Page {
  pageNumber: number;
  totalPages: number;
  hasCover: boolean;
  hasToc: boolean;
  columns: 1 | 2;
  leftColumn: PaginatedCardItem[];
  rightColumn: PaginatedCardItem[];
}

const BASE_COLUMN_HEIGHT = 860;
const COVER_HEIGHT = 96;
const GROUP_HEADING_HEIGHT = 34;
const CARD_GAP = 8;

function countWrappedLines(text: string | undefined, charsPerLine: number): number {
  if (!text) return 0;
  return text
    .split(/\r?\n/)
    .reduce((sum, rawLine) => sum + Math.max(1, Math.ceil(rawLine.trim().length / charsPerLine)), 0);
}

function countCodeLines(code: string | undefined, charsPerLine: number): number {
  if (!code) return 0;
  return code
    .split(/\r?\n/)
    .reduce((sum, rawLine) => sum + Math.max(1, Math.ceil(rawLine.length / charsPerLine)), 0);
}

export function estimateLessonHeight(
  lesson: SqlOpenBookPattern,
  mode: 'quick' | 'handbook',
  columns: 1 | 2,
  maxBudget: number,
): number {
  const textChars = columns === 2 ? 38 : 84;
  const codeChars = columns === 2 ? 42 : 92;

  if (mode === 'quick') {
    const titleLines = countWrappedLines(lesson.name, columns === 2 ? 28 : 66);
    const keywords = (lesson.recognitionKeywords ?? lesson.lookupKeywords).join(' · ');
    const kwLines = countWrappedLines(`Nhận diện: ${keywords}`, textChars);
    const codeLines = countCodeLines(lesson.template, codeChars);
    const mistakesText = lesson.commonMistakes?.length
      ? `Tránh: ${lesson.commonMistakes.join(' ')}`
      : '';
    const mistakeLines = countWrappedLines(mistakesText, textChars);

    const h =
      26 +
      titleLines * 17 +
      kwLines * 15 +
      (codeLines * 14 + 16) +
      (mistakeLines > 0 ? mistakeLines * 15 + 4 : 0);
    return Math.min(maxBudget, Math.max(84, h));
  }

  let h = 36 + countWrappedLines(lesson.name, 62) * 19;
  h += countWrappedLines(lesson.description, 84) * 17;
  h += countWrappedLines(`Khi dùng: ${lesson.whenToUse}`, 84) * 17;
  const keywords = (lesson.recognitionKeywords ?? lesson.lookupKeywords).join(' · ');
  h += countWrappedLines(`Từ khóa: ${keywords}`, 84) * 17;
  h += 24 + countCodeLines(lesson.template, 92) * 15 + 16;
  h += countWrappedLines(lesson.syntaxExplanation, 84) * 17;
  h += countWrappedLines(lesson.exampleContext, 84) * 17;
  if (lesson.exampleSql) {
    h += 24 + countCodeLines(lesson.exampleSql, 92) * 15 + 16;
  }
  h += countWrappedLines(lesson.exampleExplanation, 84) * 17;
  h += countWrappedLines(lesson.expectedResult, 84) * 17;
  h += countWrappedLines(lesson.explanation, 84) * 17;
  if (lesson.commonMistakes?.length) {
    h += 24;
    for (const m of lesson.commonMistakes) {
      h += countWrappedLines(m, 80) * 17 + 3;
    }
  }
  return Math.min(maxBudget, Math.max(120, h));
}

export function paginateSqlDocuments({
  groups,
  mode,
  columns,
  breakPerGroup,
}: {
  groups: SqlDocumentGroup[];
  mode: 'quick' | 'handbook';
  columns: 1 | 2;
  breakPerGroup: boolean;
}): PaginatedA4Page[] {
  const nonEmptyGroups = groups.filter((g) => g.items.length > 0);
  if (nonEmptyGroups.length === 0) return [];

  const effectiveCols: 1 | 2 = mode === 'handbook' ? 1 : columns;
  const tocHeight =
    mode === 'handbook'
      ? Math.min(340, 44 + nonEmptyGroups.length * 22)
      : 0;
  const firstPageColBudget = Math.max(240, BASE_COLUMN_HEIGHT - COVER_HEIGHT - tocHeight);

  interface DraftPage {
    hasCover: boolean;
    hasToc: boolean;
    columns: 1 | 2;
    leftColumn: PaginatedCardItem[];
    rightColumn: PaginatedCardItem[];
    leftUsed: number;
    rightUsed: number;
    budget: number;
  }

  const draftPages: DraftPage[] = [];

  const createPage = (isFirst: boolean): DraftPage => ({
    hasCover: isFirst,
    hasToc: isFirst && mode === 'handbook',
    columns: effectiveCols,
    leftColumn: [],
    rightColumn: [],
    leftUsed: 0,
    rightUsed: 0,
    budget: isFirst ? firstPageColBudget : BASE_COLUMN_HEIGHT,
  });

  let current = createPage(true);
  draftPages.push(current);
  let activeCol: 'left' | 'right' = 'left';

  const pageHasContent = (p: DraftPage) =>
    p.leftColumn.length > 0 || p.rightColumn.length > 0;

  const getColUsed = (p: DraftPage, col: 'left' | 'right') =>
    col === 'left' ? p.leftUsed : p.rightUsed;

  const pushToCol = (p: DraftPage, col: 'left' | 'right', item: PaginatedCardItem, h: number) => {
    const gap = (col === 'left' ? p.leftColumn.length : p.rightColumn.length) > 0 ? CARD_GAP : 0;
    if (col === 'left') {
      p.leftColumn.push(item);
      p.leftUsed += gap + h;
    } else {
      p.rightColumn.push(item);
      p.rightUsed += gap + h;
    }
  };

  const advanceColumnOrPage = () => {
    if (effectiveCols === 2 && activeCol === 'left' && current.leftColumn.length > 0) {
      activeCol = 'right';
      return;
    }
    if (pageHasContent(current)) {
      current = createPage(false);
      draftPages.push(current);
    }
    activeCol = 'left';
  };

  nonEmptyGroups.forEach((group, groupIndex) => {
    const sortedLessons = [...group.items].sort(
      (a, b) => (a.learningOrder ?? Number.MAX_SAFE_INTEGER) - (b.learningOrder ?? Number.MAX_SAFE_INTEGER),
    );

    if (breakPerGroup && groupIndex > 0 && pageHasContent(current)) {
      current = createPage(false);
      draftPages.push(current);
      activeCol = 'left';
    }

    sortedLessons.forEach((lesson, lessonIdx) => {
      const lessonH = estimateLessonHeight(lesson, mode, effectiveCols, current.budget);
      const isFirstInGroup = lessonIdx === 0;
      const neededH = isFirstInGroup ? GROUP_HEADING_HEIGHT + CARD_GAP + lessonH : lessonH;

      const curColLen =
        activeCol === 'left' ? current.leftColumn.length : current.rightColumn.length;
      const curColUsed = getColUsed(current, activeCol);
      const projected = curColLen > 0 ? curColUsed + CARD_GAP + neededH : neededH;

      if (curColLen > 0 && projected > current.budget) {
        advanceColumnOrPage();
      }

      if (isFirstInGroup) {
        const headingH = Math.min(GROUP_HEADING_HEIGHT, current.budget);
        pushToCol(
          current,
          activeCol,
          { kind: 'group_heading', groupName: group.name, groupIndex },
          headingH,
        );
      }

      const clampedLessonH = Math.min(
        estimateLessonHeight(lesson, mode, effectiveCols, current.budget),
        current.budget,
      );
      pushToCol(
        current,
        activeCol,
        { kind: 'lesson', lesson, groupName: group.name, groupIndex },
        clampedLessonH,
      );
    });
  });

  const nonEmptyPages = draftPages.filter((p) => p.hasCover || pageHasContent(p));
  const totalPages = nonEmptyPages.length;

  return nonEmptyPages.map((p, idx) => ({
    pageNumber: idx + 1,
    totalPages,
    hasCover: p.hasCover,
    hasToc: p.hasToc,
    columns: p.columns,
    leftColumn: p.leftColumn,
    rightColumn: p.rightColumn,
  }));
}
