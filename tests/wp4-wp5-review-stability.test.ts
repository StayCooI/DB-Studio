import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  AnswerReviewCard,
  QuestionReviewWorkspace,
} from '@/components/ui/ExamReviewPrimitives';

describe('WP4 & WP5: Review Workspace Dimension Stability & Outer Scroll Preservation', () => {
  it('keeps navigator and workspace mounted and shows unified empty state + Xem tất cả câu hỏi on 0-match filters', () => {
    const html = renderToStaticMarkup(
      createElement(QuestionReviewWorkspace, {
        title: 'Điều hướng bài thi',
        items: [],
        activeId: null,
        onSelect: () => {},
        filter: 'correct',
        filters: [
          { id: 'all', label: 'Tất cả', count: 5 },
          { id: 'correct', label: 'Đúng', count: 0 },
          { id: 'incorrect', label: 'Làm sai', count: 5 },
        ],
        onFilterChange: () => {},
        renderActiveQuestion: () => createElement('div', null, 'SHOULD_NOT_RENDER'),
      }),
    );

    expect(html).toContain('exam-review-workspace');
    expect(html).toContain('exam-review-workspace__nav');
    expect(html).toContain('exam-result-nav__filters');
    expect(html).toContain('exam-review-empty-state');
    expect(html).toContain('Không có câu hỏi phù hợp với bộ lọc hiện tại.');
    expect(html).toContain('Xem tất cả câu hỏi');
    expect(html).toContain('0/0 câu');
    expect(html).not.toContain('SHOULD_NOT_RENDER');
  });

  it('honors controlled compareModeOverride across remounts so empty-filter roundtrips preserve SQL view mode', () => {
    const html = renderToStaticMarkup(
      createElement(AnswerReviewCard, {
        id: 'sql-q1',
        questionLabel: 'Câu 1',
        statusBadge: { label: 'Chính xác', tone: 'success' },
        promptSlot: createElement('p', null, 'Query'),
        userAnswerLabel: 'SQL đã nộp',
        userAnswerSlot: createElement('pre', null, 'SELECT 1;'),
        officialAnswerLabel: 'Đáp án SQL tham khảo',
        officialAnswerSlot: createElement('pre', null, 'SELECT 1;'),
        compareLayout: 'adaptive_sql',
        isUserAnswerBlank: false,
        compareModeOverride: 'user',
      }),
    );

    expect(html).toContain('Bài đã nộp');
    expect(html).not.toContain('Đáp án SQL tham khảo');
  });

  it('enforces structural CSS invariants preventing flex width shrink, desktop height collapse, and scroll trapping', () => {
    const layoutCss = readFileSync(path.join(process.cwd(), 'src/styles/layout.css'), 'utf8');
    const componentsCss = readFileSync(path.join(process.cwd(), 'src/styles/components.css'), 'utf8');
    const sqlMockCss = readFileSync(path.join(process.cwd(), 'src/features/sql-mock-exam/sqlMockExam.css'), 'utf8');

    expect(layoutCss).toMatch(/\.page-container\s*\{[\s\S]*?width:\s*100%;/);
    expect(sqlMockCss).toMatch(/\.sql-exam-grading\s*\{[\s\S]*?width:\s*100%;[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\);/);
    expect(componentsCss).toMatch(/\.exam-review-workspace\s*\{[\s\S]*?width:\s*100%;[\s\S]*?overflow-anchor:\s*none;/);
    expect(componentsCss).toMatch(/\.exam-review-workspace__detail\s*\{[\s\S]*?height:\s*max\(360px,\s*calc\(100dvh - 140px\)\);[\s\S]*?overscroll-behavior-y:\s*auto;[\s\S]*?scrollbar-gutter:\s*stable;/);
  });

  it('ensures no review filter handler triggers full-page resetScrollContainerToTop and preserves selected question IDs', () => {
    const primitivesSrc = readFileSync(path.join(process.cwd(), 'src/components/ui/ExamReviewPrimitives.tsx'), 'utf8');
    const mockExamSrc = readFileSync(path.join(process.cwd(), 'src/features/mock-exam/MockExamScreen.tsx'), 'utf8');
    const finalExamSrc = readFileSync(path.join(process.cwd(), 'src/features/final-theory/FinalMockExamScreen.tsx'), 'utf8');
    const sqlGradingSrc = readFileSync(path.join(process.cwd(), 'src/features/sql-mock-exam/SqlExamGradingPanel.tsx'), 'utf8');

    expect(primitivesSrc).toContain('pendingFilterScrollRef');
    expect(primitivesSrc).toContain('useLayoutEffect');
    expect(primitivesSrc).not.toContain('resetScrollContainerToTop');

    expect(mockExamSrc).toContain('activeId={reviewQuestionId}');
    expect(finalExamSrc).toContain('activeId={selectedReviewId}');
    expect(sqlGradingSrc).toContain('activeId={selectedQuestionId}');
    expect(mockExamSrc).toContain('}, [viewKey]);');
    expect(finalExamSrc).toContain('}, [viewKey]);');
  });
});
