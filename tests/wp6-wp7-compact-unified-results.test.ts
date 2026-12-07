import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { CH4_BY_ID, CH4_EXAM_MANIFESTS } from '@/data/questionBank';
import { evaluateMockExamSubmission } from '@/lib/mockExamScoring';
import { buildGk2TopicBreakdownItems } from '@/lib/examSummaryHelpers';
import { CH4_TYPE_LABELS } from '@/features/practice/TheoryWorkspace';

describe('WP6 & WP7: Compact GK2 Topic Analysis & Unified Exam Results', () => {
  it('builds dynamic topic breakdown items for Thầy Khang Trang 4 (8 topics) with non-color status text', () => {
    const manifest = CH4_EXAM_MANIFESTS.find((m) => m.examId === 'exam-khang-gk2-p04')!;
    expect(manifest).toBeDefined();

    // Mixed answers: first question incorrect/blank, some answered
    const firstQ = CH4_BY_ID[manifest.orderedQuestionIds[0]];
    const answers: Record<string, string> = {};
    if (firstQ) answers[firstQ.id] = 'WRONG_ANSWER';

    const snapshot = evaluateMockExamSubmission(manifest, answers, 120);
    const items = buildGk2TopicBreakdownItems(snapshot.byType, CH4_TYPE_LABELS);

    expect(items.length).toBeGreaterThanOrEqual(7);
    for (const item of items) {
      expect(item.total).toBeGreaterThan(0);
      expect(item.compactLabel).toContain(item.label);
      expect(item.statusText).toMatch(/Đạt|Làm sai|Đúng một phần|Tự đối chiếu|Bỏ trống/);
      expect(item.compactLabel).toContain(item.statusText);
    }

    // Wrong answer topic reflects 'Làm sai'
    const firstItem = items.find((i) => i.type === firstQ.type)!;
    expect(firstItem.tone).toBe('error');
    expect(firstItem.statusText).toBe('Làm sai');
  });

  it('keeps GK2 full 7-column breakdown inside collapsed-by-default disclosure and suppresses duplicate unprinted-point lists', () => {
    const gk2Src = readFileSync(path.join(process.cwd(), 'src/features/mock-exam/MockExamScreen.tsx'), 'utf8');
    expect(gk2Src).toContain('className="exam-compact-breakdown"');
    expect(gk2Src).toContain('<summary>Xem phân tích chi tiết</summary>');
    expect(gk2Src).toContain('key={`topic-table-${activeSession.sessionId}`}');
    expect(gk2Src).toContain('<th>Đúng một phần</th>');
    expect(gk2Src).toContain('<th>Tự đối chiếu</th>');
    expect(gk2Src).toContain('!allUnprinted && officialDisplay?.undeterminedNote');
    expect(gk2Src).toContain('<PageHeader');
  });

  it('preserves compact Final Theory chapter breakdown and unified QLNhaSach 20252 / DangKyHoc 20242 SQL grading files', () => {
    const finalSrc = readFileSync(path.join(process.cwd(), 'src/features/final-theory/FinalMockExamScreen.tsx'), 'utf8');
    expect(finalSrc).toContain('className="exam-compact-breakdown"');
    expect(finalSrc).toContain('Phân tích theo chương');

    const qln = JSON.parse(readFileSync(path.join(process.cwd(), 'data/sql/qlnhasach-20252.json'), 'utf8'));
    const dkh = JSON.parse(readFileSync(path.join(process.cwd(), 'data/sql/dangkyhoc-20242.json'), 'utf8'));
    expect(qln.length).toBeGreaterThan(0);
    expect(dkh.length).toBeGreaterThan(0);
  });
});
