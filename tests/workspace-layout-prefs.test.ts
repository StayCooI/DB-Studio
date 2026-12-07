import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { QuestionNavigation } from '@/components/ui/FeedbackAndNav';
import { CollapsibleScratchpad } from '@/components/ui/CollapsibleScratchpad';
import { SqlDocumentsScreen } from '@/features/sql/SqlDocumentsScreen';
import {
  clampLayoutValue,
  clampPanelWidthForViewport,
  computeAdaptiveColumns,
  readLayoutNumber,
  resetLayoutPreference,
  writeLayoutNumber,
} from '@/lib/layoutPreferences';
import { SQL_PATTERNS } from '@/lib/sqlExamSets';

describe('Wave 2 Part 2 — Layout Preferences, Adaptive Nav & SQL Documents', () => {
  it('clamps values, respects viewport remaining space, and computes adaptive columns', () => {
    expect(clampLayoutValue(50, 100, 400)).toBe(100);
    expect(clampLayoutValue(900, 100, 400)).toBe(400);
    expect(clampLayoutValue(Number.NaN, 120, 400)).toBe(120);
    expect(clampLayoutValue(250, 400, 100)).toBe(250);

    expect(clampPanelWidthForViewport(480, 300, 720, 1920, 640)).toBe(480);
    expect(clampPanelWidthForViewport(650, 300, 720, 1024, 640)).toBe(384);
    expect(clampPanelWidthForViewport(650, 300, 720, 700, 640)).toBe(300);

    expect(computeAdaptiveColumns(152, 40, 6, 6)).toBe(3);
    expect(computeAdaptiveColumns(280, 40, 6, 6)).toBe(6);
    expect(computeAdaptiveColumns(40, 40, 6, 6)).toBe(1);
  });

  it('persists and recovers layout numbers safely even with corrupt storage', () => {
    const store = new Map<string, string>();
    const prevWindow = (globalThis as unknown as { window?: unknown }).window;
    const hadWindow = 'window' in globalThis;
    (globalThis as unknown as { window?: { localStorage: Storage } }).window = {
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
      expect(readLayoutNumber('split.sql', 45, 28, 72)).toBe(45);
      writeLayoutNumber('split.sql', 54);
      expect(readLayoutNumber('split.sql', 45, 28, 72)).toBe(54);

      resetLayoutPreference('split.sql');
      expect(readLayoutNumber('split.sql', 45, 28, 72)).toBe(45);

      store.set('dbstudio.layoutPrefs.v1', '{not-json');
      expect(readLayoutNumber('knowledge.drawerWidth', 400, 300, 720)).toBe(400);

      store.set('dbstudio.layoutPrefs.v1', JSON.stringify({ 'knowledge.drawerWidth': 9999 }));
      expect(readLayoutNumber('knowledge.drawerWidth', 400, 300, 720)).toBe(720);
    } finally {
      if (hadWindow) {
        (globalThis as unknown as { window?: unknown }).window = prevWindow;
      } else {
        delete (globalThis as unknown as { window?: unknown }).window;
      }
    }
  });

  it('renders QuestionNavigation with resizable shell, adaptive grid, and pager when > 30 items', () => {
    const items25 = Array.from({ length: 25 }, (_, idx) => ({
      id: `q-${idx + 1}`,
      shortLabel: String(idx + 1),
      title: `Câu ${idx + 1}`,
      status: idx === 0 ? ('correct' as const) : undefined,
    }));
    const html25 = renderToStaticMarkup(
      createElement(QuestionNavigation, {
        items: items25,
        activeId: 'q-1',
        onSelect: () => {},
      }),
    );
    expect(html25).toContain('q-rail-shell');
    expect(html25).toContain('q-rail-grid');
    expect(html25).toContain('role="separator"');
    expect(html25).not.toContain('q-rail-pager');

    const items40 = Array.from({ length: 40 }, (_, idx) => ({
      id: `q-${idx + 1}`,
      shortLabel: String(idx + 1),
      title: `Câu ${idx + 1}`,
    }));
    const html40 = renderToStaticMarkup(
      createElement(QuestionNavigation, {
        items: items40,
        activeId: 'q-26',
        onSelect: () => {},
      }),
    );
    expect(html40).toContain('q-rail-pager');
    expect(html40).toContain('26–40/40');
    expect(html40).toContain('q-rail-scroll');

    const htmlNarrow = renderToStaticMarkup(
      createElement(QuestionNavigation, {
        items: items40,
        activeId: 'q-1',
        onSelect: () => {},
        defaultWidth: 76,
        storageKey: 'test.narrowRailWidth',
      }),
    );
    expect(htmlNarrow).toContain('q-rail-pager--stacked');
    expect(htmlNarrow).toContain('1–25');
    expect(htmlNarrow).toContain('q-rail-scroll');
  });

  it('renders CollapsibleScratchpad collapsed by default and displays saved indicator when value is non-empty', () => {
    const emptyHtml = renderToStaticMarkup(
      createElement(CollapsibleScratchpad, {
        id: 'scratch-empty',
        value: '',
        onChange: () => {},
      }),
    );
    expect(emptyHtml).toContain('aria-expanded="false"');
    expect(emptyHtml).not.toContain('<textarea');
    expect(emptyHtml).not.toContain('Đã ghi nháp');

    const filledHtml = renderToStaticMarkup(
      createElement(CollapsibleScratchpad, {
        id: 'scratch-filled',
        value: 'TN = {A}',
        onChange: () => {},
      }),
    );
    expect(filledHtml).toContain('aria-expanded="false"');
    expect(filledHtml).not.toContain('<textarea');
    expect(filledHtml).toContain('Đã ghi nháp');
  });

  it('renders SqlDocumentsScreen in clean single-column screen mode with bulk controls and no multi-column CSS flow', () => {
    const html = renderToStaticMarkup(createElement(SqlDocumentsScreen, { patterns: SQL_PATTERNS }));
    expect(html).toContain('aria-label="Tài liệu SQL chế độ đọc màn hình"');
    expect(html).toContain('sql-documents-print--screen');
    expect(html).toContain('sql-document-cards--1');
    expect(html).toContain('sql-document-jump-bar');
    expect(html).toContain('Chọn tất cả');
    expect(html).toContain('Bỏ chọn hết');
    expect(html).not.toContain('sql-document-quick-flow');
  });
});
