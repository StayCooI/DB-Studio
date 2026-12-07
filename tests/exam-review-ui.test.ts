import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  AnswerReviewCard,
  ExamResultNavigator,
  McqOptionsReviewList,
  QuestionReviewWorkspace,
} from '@/components/ui/ExamReviewPrimitives';
import { FINAL_THEORY_VERIFIED_QUESTIONS } from '@/data/finalTheoryBank';
import { formatFinalCorrectAnswer, formatFinalUserAnswer } from '@/lib/finalTheoryGrader';
import { resetScrollContainerToTop } from '@/lib/scrollRestoration';

describe('ExamReviewPrimitives & scrollRestoration', () => {
  it('renders ExamResultNavigator with status tiles, counts, active state, and flags', () => {
    const html = renderToStaticMarkup(
      createElement(ExamResultNavigator, {
        title: 'Điều hướng kết quả',
        items: [
          { id: 'q1', indexLabel: 'Câu 1', title: 'Đúng', status: 'correct' },
          { id: 'q2', indexLabel: 'Câu 2', title: 'Sai', status: 'incorrect', flagged: true },
          { id: 'q3', indexLabel: 'Câu 3', title: 'Trống', status: 'blank' },
          { id: 'q4', indexLabel: 'Câu 4', title: 'Thủ công', status: 'manual' },
          { id: 'q5', indexLabel: 'Câu 5', title: 'Lỗi HT', status: 'error' },
        ],
        activeId: 'q2',
        onSelect: () => {},
        filter: 'incorrect',
        filters: [
          { id: 'all', label: 'Tất cả', count: 5 },
          { id: 'incorrect', label: 'Làm sai', count: 2 },
          { id: 'blank', label: 'Bỏ trống', count: 1 },
        ],
        onFilterChange: () => {},
      }),
    );

    expect(html).toContain('Điều hướng kết quả');
    expect(html).toContain('Tất cả (5)');
    expect(html).toContain('Làm sai (2)');
    expect(html).toContain('Bỏ trống (1)');
    expect(html).toContain('library-filter-pill--active');
    expect(html).toContain('exam-result-tile--correct');
    expect(html).toContain('exam-result-tile--incorrect is-active');
    expect(html).toContain('exam-result-tile--blank');
    expect(html).toContain('exam-result-tile--manual');
    expect(html).toContain('exam-result-tile--error');
    expect(html).toContain('Đã đặt cờ');
  });

  it('renders McqOptionsReviewList in displayed order with semantic ID-matched markers', () => {
    const html = renderToStaticMarkup(
      createElement(McqOptionsReviewList, {
        options: [
          { id: 'opt-c', text: 'Tùy chọn C' },
          { id: 'opt-a', text: 'Tùy chọn A' },
          { id: 'opt-b', text: 'Tùy chọn B' },
          { id: 'opt-d', text: 'Tùy chọn D' },
        ],
        selectedIds: ['opt-c', 'opt-b'],
        correctIds: ['opt-a', 'opt-b'],
      }),
    );

    const idxC = html.indexOf('Tùy chọn C');
    const idxA = html.indexOf('Tùy chọn A');
    const idxB = html.indexOf('Tùy chọn B');
    expect(idxC).toBeGreaterThan(-1);
    expect(idxA).toBeGreaterThan(idxC);
    expect(idxB).toBeGreaterThan(idxA);

    expect(html).toMatch(/A\.<\/span>[\s\S]*Tùy chọn C/);
    expect(html).toMatch(/B\.<\/span>[\s\S]*Tùy chọn A/);
    expect(html).toMatch(/C\.<\/span>[\s\S]*Tùy chọn B/);
    expect(html).toContain('mcq-review-opt--wrong-selected');
    expect(html).toContain('Bạn chọn · Sai');
    expect(html).toContain('mcq-review-opt--correct-missed');
    expect(html).toContain('Đáp án đúng (bỏ sót)');
    expect(html).toContain('mcq-review-opt--correct-selected');
    expect(html).toContain('Bạn chọn · Đáp án đúng');
    expect(html).toContain('mcq-review-opt--neutral');
  });

  it('renders AnswerReviewCard with separated prompt, user answer, official answer, and explanation blocks', () => {
    const html = renderToStaticMarkup(
      createElement(AnswerReviewCard, {
        id: 'review-q-1',
        questionLabel: 'Câu 1',
        title: 'Bao đóng thuộc tính',
        statusBadge: { label: 'Sai', tone: 'error' },
        pointsLabel: '0 / 2đ',
        actionsSlot: createElement('button', { type: 'button' }, 'Làm lại'),
        promptSlot: createElement('p', null, 'Tìm A+'),
        userAnswerLabel: 'Bài làm của bạn',
        userAnswerTone: 'incorrect',
        userAnswerSlot: createElement('span', null, 'AB'),
        officialAnswerLabel: 'Đáp án chuẩn',
        officialAnswerSlot: createElement('span', null, 'ABC'),
        extraSlot: createElement('div', null, 'Thông tin phụ'),
        explanationLabel: 'Giải thích & Kiểm chứng',
        explanationSlot: createElement('p', null, 'Vì A -> B và B -> C'),
      }),
    );

    expect(html).toContain('id="review-q-1"');
    expect(html).toContain('exam-review-block--prompt');
    expect(html).toContain('exam-review-block--user-incorrect');
    expect(html).toContain('exam-review-block--official');
    expect(html).toContain('exam-review-block--explanation');
    expect(html).toContain('0 / 2đ');
    expect(html).toContain('Thông tin phụ');
    expect(html).toContain('Vì A -&gt; B và B -&gt; C');
  });

  it('resetScrollContainerToTop resets container, scrolled ancestors, and window safely', () => {
    const ancestor = { scrollTop: 240, parentElement: null } as unknown as HTMLElement;
    const container = {
      scrollTop: 500,
      scrollLeft: 120,
      parentElement: ancestor,
    } as unknown as HTMLElement;

    const scrollToSpy = vi.fn();
    const hadWindow = 'window' in globalThis;
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as unknown as { window?: { scrollTo: typeof scrollToSpy } }).window = {
      scrollTo: scrollToSpy,
    };

    try {
      resetScrollContainerToTop(container);
      expect(container.scrollTop).toBe(0);
      expect(container.scrollLeft).toBe(0);
      expect(ancestor.scrollTop).toBe(0);
      expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'auto' });

      expect(() => resetScrollContainerToTop(null)).not.toThrow();
    } finally {
      if (hadWindow) {
        (globalThis as { window?: unknown }).window = prevWindow;
      } else {
        delete (globalThis as { window?: unknown }).window;
      }
    }
  });

  it('renders QuestionReviewWorkspace with single active question, prev/next pager, and "Đúng" filter', () => {
    const html = renderToStaticMarkup(
      createElement(QuestionReviewWorkspace, {
        title: 'Điều hướng bài làm',
        items: [
          { id: 'q1', indexLabel: 'Câu 1', title: 'Đúng 1', status: 'correct' },
          { id: 'q2', indexLabel: 'Câu 2', title: 'Sai 2', status: 'incorrect' },
        ],
        activeId: 'q2',
        onSelect: () => {},
        filter: 'all',
        filters: [
          { id: 'all', label: 'Tất cả', count: 2 },
          { id: 'correct', label: 'Đúng', count: 1 },
          { id: 'incorrect', label: 'Làm sai', count: 1 },
        ],
        onFilterChange: () => {},
        renderActiveQuestion: (id) =>
          createElement('div', { 'data-rendered-id': id }, `ACTIVE:${id}`),
      }),
    );

    expect(html).toContain('exam-review-workspace');
    expect(html).toContain('Đúng (1)');
    expect(html).toContain('Câu trước');
    expect(html).toContain('Câu sau');
    expect(html).toContain('Câu 2 · 2/2');
    expect(html).toContain('ACTIVE:q2');
    expect(html).not.toContain('ACTIVE:q1');
  });

  it('formats multiple_choice answers as Markdown bullet lists while keeping single_choice letter prefix', () => {
    const mc = FINAL_THEORY_VERIFIED_QUESTIONS.find((q) => q.type === 'multiple_choice')!;
    const sc = FINAL_THEORY_VERIFIED_QUESTIONS.find((q) => q.type === 'single_choice')!;
    expect(mc).toBeDefined();
    expect(sc).toBeDefined();

    const expectedMc = formatFinalCorrectAnswer(mc);
    expect(expectedMc).toMatch(/^- [A-Z]\. /m);
    expect(expectedMc).not.toContain(' ; ');

    const userMc = formatFinalUserAnswer(mc, mc.answer.correctOptionIds.join(','));
    expect(userMc).toMatch(/^- [A-Z]\. /m);

    const expectedSc = formatFinalCorrectAnswer(sc);
    expect(expectedSc).toMatch(/^[A-Z]\. /);
  });
});
