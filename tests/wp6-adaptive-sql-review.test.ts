import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CodeExample, CodeExampleModalContent } from '@/components/ui/CodeExample';
import {
  AnswerReviewCard,
  QuestionReviewWorkspace,
} from '@/components/ui/ExamReviewPrimitives';
import { MathText } from '@/components/ui/MathText';
import {
  clampPanelWidthForViewport,
  exportLayoutPreferencesSnapshot,
  hydrateLayoutPreferencesSnapshot,
  LAYOUT_KEY_REVIEW_NAV_COLLAPSED,
  LAYOUT_KEY_REVIEW_NAV_WIDTH,
  LAYOUT_KEY_REVIEW_SQL_WORD_WRAP,
  LAYOUT_KEY_SQL_REVIEW_COMPARE_SPLIT,
  readLayoutBoolean,
  readLayoutNumber,
  resetLayoutPreference,
  writeLayoutBoolean,
  writeLayoutNumber,
} from '@/lib/layoutPreferences';

function extractPreText(html: string): string {
  const match = /<pre[^>]*>([\s\S]*?)<\/pre>/.exec(html);
  if (!match) return '';
  return match[1]
    .replace(/<[^>]+>/g, '')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function withMockLocalStorage(fn: (store: Map<string, string>) => void): void {
  const store = new Map<string, string>();
  const hadWindow = 'window' in globalThis;
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as unknown as { window?: { localStorage: Storage; innerWidth?: number } }).window = {
    innerWidth: 1280,
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    } as unknown as Storage,
  };
  try {
    fn(store);
  } finally {
    if (hadWindow) {
      (globalThis as { window?: unknown }).window = prevWindow;
    } else {
      delete (globalThis as { window?: unknown }).window;
    }
  }
}

const COMPLEX_SQL_FIXTURE = [
  '-- Multi-line & multi-statement MySQL 8.4 fixture with long lines, strings & DELIMITER',
  'CREATE TABLE NhanVienBanHangChiNhanh (',
  '  MaNhanVien VARCHAR(16) PRIMARY KEY,',
  "  HoTenNhanVien VARCHAR(120) NOT NULL DEFAULT 'Chưa cập nhật -- giữ nguyên chuỗi dài để kiểm tra soft wrap khi hiển thị trên màn hình hẹp',",
  '  LuongCoBan DECIMAL(12,2) CHECK (LuongCoBan >= 0)',
  ');',
  '',
  'INSERT INTO NhanVienBanHangChiNhanh (MaNhanVien, HoTenNhanVien, LuongCoBan) VALUES',
  "  ('NV01', 'Nguyễn Văn An — Phòng Kinh Doanh Khu Vực Miền Bắc & Đồng Bằng Sông Hồng', 18500000.00),",
  "  ('NV02', 'Trần Thị Bình — Chuyên Viên Phân Tích Dữ Liệu Khách Hàng Doanh Nghiệp Lớn', 21500000.00);",
  '',
  'DELIMITER //',
  'CREATE PROCEDURE sp_ThongKeDoanhSoTheoPhongBanNam(IN p_nam INT, IN p_nguong DECIMAL(14,2))',
  'BEGIN',
  '  SELECT pb.MaPB, pb.TenPB, COUNT(DISTINCT nv.MaNhanVien) AS SoNhanVien, COALESCE(SUM(hd.TongTien), 0) AS TongDoanhThu',
  '  FROM PhongBan pb',
  '  LEFT JOIN NhanVienBanHangChiNhanh nv ON nv.MaNhanVien = pb.TruongPhong',
  '  LEFT JOIN HoaDon hd ON hd.MaNV = nv.MaNhanVien AND YEAR(hd.NgayLap) = p_nam',
  '  GROUP BY pb.MaPB, pb.TenPB',
  '  HAVING COALESCE(SUM(hd.TongTien), 0) >= p_nguong;',
  'END //',
  'CREATE TRIGGER trg_KiemTraLuongToiThieu BEFORE INSERT ON NhanVienBanHangChiNhanh FOR EACH ROW',
  'BEGIN',
  '  IF NEW.LuongCoBan < 5000000 THEN',
  "    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Lương cơ bản phải đạt tối thiểu 5.000.000 VND theo quy định nội bộ';",
  '  END IF;',
  'END //',
  'DELIMITER ;',
].join('\n');

describe('WP6 & WP7 — Adaptive SQL Answer Review & Overflow Controls', () => {
  it('defaults Word Wrap ON for SQL CodeExample and preserves exact raw SQL tokens verbatim in both ON and OFF states', () => {
    const wrappedHtml = renderToStaticMarkup(
      createElement(CodeExample, {
        code: COMPLEX_SQL_FIXTURE,
        language: 'sql',
        dialectBadge: 'MySQL 8.4',
        compact: true,
        copyable: true,
      }),
    );

    expect(wrappedHtml).toContain('ui-code-card__pre--wrap');
    expect(wrappedHtml).not.toContain('ui-code-card__pre--nowrap');
    expect(wrappedHtml).toContain('Tự xuống dòng: Bật');
    expect(wrappedHtml).toContain('aria-pressed="true"');
    expect(wrappedHtml).toContain('Mở rộng');
    expect(wrappedHtml).toContain('Sao chép');
    expect(wrappedHtml).toContain('sql-token--keyword');
    expect(wrappedHtml).toContain('sql-token--string');
    expect(wrappedHtml).toContain('sql-token--comment');
    expect(extractPreText(wrappedHtml)).toBe(COMPLEX_SQL_FIXTURE);

    const unwrappedHtml = renderToStaticMarkup(
      createElement(CodeExample, {
        code: COMPLEX_SQL_FIXTURE,
        language: 'sql',
        dialectBadge: 'Bài nộp',
        wordWrap: false,
      }),
    );

    expect(unwrappedHtml).toContain('ui-code-card__pre--nowrap');
    expect(unwrappedHtml).not.toContain('ui-code-card__pre--wrap');
    expect(unwrappedHtml).toContain('Tự xuống dòng: Tắt');
    expect(unwrappedHtml).toContain('aria-pressed="false"');
    expect(extractPreText(unwrappedHtml)).toBe(COMPLEX_SQL_FIXTURE);
  });

  it('renders Expanded SQL Modal dialog with unwrapped default option, independent wrap toggle, copy, and close controls', () => {
    const modalHtml = renderToStaticMarkup(
      createElement(CodeExampleModalContent, {
        title: 'Đáp án SQL tham khảo — Câu 3',
        dialectBadge: 'MySQL 8.4',
        code: COMPLEX_SQL_FIXTURE,
        isSql: true,
        wordWrap: false,
        copyState: 'idle',
        onToggleWordWrap: () => {},
        onCopy: () => {},
        onClose: () => {},
        titleId: 'modal-title-1',
      }),
    );

    expect(modalHtml).toContain('role="dialog"');
    expect(modalHtml).toContain('aria-modal="true"');
    expect(modalHtml).toContain('Đáp án SQL tham khảo — Câu 3');
    expect(modalHtml).toContain('ui-code-card__pre--nowrap');
    expect(modalHtml).toContain('Tự xuống dòng: Tắt');
    expect(modalHtml).toContain('Sao chép');
    expect(modalHtml).toContain('Đóng');
    expect(extractPreText(modalHtml)).toBe(COMPLEX_SQL_FIXTURE);
  });

  it('renders AnswerReviewCard adaptive_sql compare mode with inline ResizablePanels for non-blank SQL', () => {
    const html = renderToStaticMarkup(
      createElement(AnswerReviewCard, {
        id: 'sql-q-1',
        questionLabel: 'Câu 1',
        title: 'Thủ tục & Trigger',
        statusBadge: { label: 'Sai kết quả', tone: 'error' },
        pointsLabel: '0 / 2đ',
        compareLayout: 'adaptive_sql',
        isUserAnswerBlank: false,
        promptSlot: createElement('p', null, 'Viết procedure thống kê doanh số'),
        userAnswerLabel: 'SQL đã nộp',
        userAnswerTone: 'incorrect',
        userAnswerSlot: createElement(CodeExample, {
          code: 'SELECT * FROM HoaDon;',
          language: 'sql',
          compact: true,
        }),
        officialAnswerLabel: 'Đáp án SQL tham khảo',
        officialAnswerSlot: createElement(CodeExample, {
          code: COMPLEX_SQL_FIXTURE,
          language: 'sql',
          dialectBadge: 'MySQL 8.4',
          compact: true,
        }),
      }),
    );

    expect(html).toContain('exam-review-compare-toolbar');
    expect(html).toContain('So sánh');
    expect(html).toContain('Đáp án tham khảo');
    expect(html).toContain('Bài đã nộp');
    expect(html).toContain('ui-split split-responsive ui-split--inline');
    expect(html).toContain('role="separator"');
    expect(html).toContain('aria-valuemin="20"');
    expect(html).toContain('aria-valuemax="80"');
    expect(html).toContain('aria-valuenow="36"');
    expect(html).toContain('Đặt lại tỷ lệ');
    expect(html).not.toContain('exam-review-blank-banner');
  });

  it('collapses blank SQL submissions into a summary banner and allocates 100% width to reference SQL', () => {
    const html = renderToStaticMarkup(
      createElement(AnswerReviewCard, {
        id: 'sql-q-blank',
        questionLabel: 'Câu 2',
        statusBadge: { label: 'Bỏ trống', tone: 'neutral' },
        compareLayout: 'adaptive_sql',
        isUserAnswerBlank: true,
        blankSummaryLabel: 'Bài làm: Chưa trả lời (bỏ trống) — đang mở 100% khung đáp án tham khảo.',
        promptSlot: createElement('p', null, 'Truy vấn các nhân viên chưa lập hóa đơn'),
        userAnswerLabel: 'SQL đã nộp',
        userAnswerTone: 'blank',
        userAnswerSlot: createElement('p', null, 'Không có SQL được nộp.'),
        officialAnswerLabel: 'Đáp án SQL tham khảo',
        officialAnswerSlot: createElement(CodeExample, {
          code: COMPLEX_SQL_FIXTURE,
          language: 'sql',
          dialectBadge: 'MySQL 8.4',
          compact: true,
        }),
      }),
    );

    expect(html).toContain('exam-review-blank-banner');
    expect(html).toContain('Chưa trả lời');
    expect(html).toContain('Mở khung so sánh 2 bên');
    expect(html).toContain('exam-review-block--official');
    expect(html).not.toContain('ui-split--inline');
    expect(html).toContain('aria-pressed="true"');
  });

  it('renders QuestionReviewWorkspace with resizable navigator persisted and clamped to viewport', () => {
    withMockLocalStorage(() => {
      const defaultHtml = renderToStaticMarkup(
        createElement(QuestionReviewWorkspace, {
          title: 'Điều hướng kết quả',
          items: [
            { id: 'q1', indexLabel: 'Câu 1', title: 'SELECT', status: 'correct' },
          ],
          activeId: 'q1',
          onSelect: () => {},
          renderActiveQuestion: (id) => createElement('div', null, `ACTIVE:${id}`),
        }),
      );
      expect(defaultHtml).toContain('grid-template-columns:212px minmax(0, 1fr)');

      writeLayoutNumber(LAYOUT_KEY_REVIEW_NAV_WIDTH, 220);
      const html = renderToStaticMarkup(
        createElement(QuestionReviewWorkspace, {
          title: 'Điều hướng kết quả',
          items: [
            { id: 'q1', indexLabel: 'Câu 1', title: 'SELECT', status: 'correct' },
            { id: 'q2', indexLabel: 'Câu 2', title: 'TRIGGER', status: 'blank' },
          ],
          activeId: 'q1',
          onSelect: () => {},
          renderActiveQuestion: (id) => createElement('div', null, `ACTIVE:${id}`),
        }),
      );

      expect(html).toContain('grid-template-columns:220px minmax(0, 1fr)');
      expect(html).toContain('exam-review-workspace__nav-scroll');
      expect(html).toContain('exam-nav-resize-handle');
      expect(html).toContain('aria-valuemin="148"');
      expect(html).toContain('aria-valuemax="360"');
      expect(html).toContain('Thu gọn danh sách');
      expect(clampPanelWidthForViewport(340, 148, 360, 1280, 560)).toBe(340);
      expect(clampPanelWidthForViewport(340, 148, 360, 820, 560)).toBe(260);

      writeLayoutBoolean(LAYOUT_KEY_REVIEW_NAV_COLLAPSED, true);
      const collapsedHtml = renderToStaticMarkup(
        createElement(QuestionReviewWorkspace, {
          title: 'Điều hướng kết quả',
          items: [
            { id: 'q1', indexLabel: 'Câu 1', title: 'SELECT', status: 'correct' },
          ],
          activeId: 'q1',
          onSelect: () => {},
          renderActiveQuestion: (id) => createElement('div', null, `ACTIVE:${id}`),
        }),
      );
      expect(collapsedHtml).toContain('exam-review-workspace--collapsed');
      expect(collapsedHtml).toContain('Hiện danh sách (1)');
    });
  });

  it('persists review wordWrap and compare split prefs across export/hydrate while remaining separate from Monaco editor config', () => {
    withMockLocalStorage(() => {
      expect(readLayoutBoolean(LAYOUT_KEY_REVIEW_SQL_WORD_WRAP, true)).toBe(true);

      writeLayoutBoolean(LAYOUT_KEY_REVIEW_SQL_WORD_WRAP, false);
      writeLayoutNumber(LAYOUT_KEY_SQL_REVIEW_COMPARE_SPLIT, 34);
      writeLayoutNumber(LAYOUT_KEY_REVIEW_NAV_WIDTH, 240);

      const snapshot = exportLayoutPreferencesSnapshot();
      expect(snapshot[LAYOUT_KEY_REVIEW_SQL_WORD_WRAP]).toBe(false);
      expect(snapshot[LAYOUT_KEY_SQL_REVIEW_COMPARE_SPLIT]).toBe(34);
      expect(snapshot[LAYOUT_KEY_REVIEW_NAV_WIDTH]).toBe(240);

      resetLayoutPreference(LAYOUT_KEY_REVIEW_SQL_WORD_WRAP);
      resetLayoutPreference(LAYOUT_KEY_SQL_REVIEW_COMPARE_SPLIT);
      expect(readLayoutBoolean(LAYOUT_KEY_REVIEW_SQL_WORD_WRAP, true)).toBe(true);

      hydrateLayoutPreferencesSnapshot(snapshot);
      expect(readLayoutBoolean(LAYOUT_KEY_REVIEW_SQL_WORD_WRAP, true)).toBe(false);
      expect(readLayoutNumber(LAYOUT_KEY_SQL_REVIEW_COMPARE_SPLIT, 46, 24, 76)).toBe(34);
      expect(readLayoutNumber(LAYOUT_KEY_REVIEW_NAV_WIDTH, 290, 190, 400)).toBe(240);
    });

    const sqlEditorSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/features/sql/SqlEditor.tsx'),
      'utf8',
    );
    expect(sqlEditorSrc).not.toContain('LAYOUT_KEY_REVIEW_SQL_WORD_WRAP');
    expect(sqlEditorSrc).not.toContain('reviewSqlWordWrap');

    const gradingPanelSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/features/sql-mock-exam/SqlExamGradingPanel.tsx'),
      'utf8',
    );
    expect(gradingPanelSrc).toContain('autoStart = false');
    expect(gradingPanelSrc).toContain('!data.result || (summary ? summary.counts.pending > 0 : false)');
  });

  it('wraps long KaTeX formulas, FD sets, and tables in local horizontal scroll containers cleanly', () => {
    const md = [
      'Cho lược đồ $R(A, B, C, D, E, F, G)$ với tập phụ thuộc hàm $F = \\{AB \\to CD;\\; C \\to EF;\\; E \\to G\\}$:',
      '',
      '$$\\Pi_{A,B,C,D}(\\sigma_{Luong > 15000000 \\land MaPB = \\text{"KD"}}(NhanVien \\bowtie_{NhanVien.MaPB = PhongBan.MaPB} PhongBan))$$',
      '',
      '| Thuộc tính | Bao đóng | Khóa ứng viên | Dạng chuẩn |',
      '| :--- | :--- | :--- | :--- |',
      '| $ABCDEFG$ | $(AB)^+ = ABCDEFG$ | $AB$ | $2NF$ |',
    ].join('\n');

    const html = renderToStaticMarkup(createElement(MathText, { text: md }));
    expect(html).toContain('math-block-wrap');
    expect(html).toContain('data-table-wrap');
    expect(html).toContain('katex-display');
  });
});
