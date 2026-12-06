import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Bookmark,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileText,
  Info,
  X,
} from 'lucide-react';
import type { DraftCheckStatus, QuestionSource } from '@/types/spec';
import { formatDerivedFromLabel } from '@/lib/sourceProvenance';
import {
  clampPanelWidthForViewport,
  readLayoutNumber,
  resetLayoutPreference,
  writeLayoutNumber,
} from '@/lib/layoutPreferences';

export type Tone = 'neutral' | 'success' | 'error' | 'warning' | 'info';

interface StatusIndicatorProps {
  tone?: Tone;
  label: string;
  dot?: boolean;
}

export function StatusIndicator({ tone = 'neutral', label, dot = true }: StatusIndicatorProps) {
  return (
    <span className={`ui-status ui-status--${tone}`}>
      {dot && <span className="ui-status-dot" aria-hidden="true" />}
      <span>{label}</span>
    </span>
  );
}

interface SourceLabelProps {
  source: QuestionSource;
}

export function formatYearMetadata(year: string | number | null | undefined): string | null {
  if (year === null || year === undefined || year === '') return null;
  const trimmed = String(year).trim();
  if (!trimmed || /^K\d+$/i.test(trimmed)) return null;
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (isoMatch) return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;
  return `Năm ${trimmed}`;
}

export function SourceLabel({ source }: SourceLabelProps) {
  const parts: string[] = [];
  if (source.exam) parts.push(source.exam);
  const yearLabel = formatYearMetadata(source.year);
  if (yearLabel) parts.push(yearLabel);
  if (source.shift) parts.push(source.shift);
  if (source.page != null) parts.push(`Trang ${source.page}`);
  if (source.questionNumber) parts.push(source.questionNumber);

  const isSynthetic = source.isSynthetic;
  const text =
    parts.length > 0
      ? parts.join(' · ')
      : isSynthetic
        ? source.derivedFrom
          ? `Biến thể tự biên soạn (từ ${formatDerivedFromLabel(source.derivedFrom)})`
          : 'Biến thể tự biên soạn'
        : source.note ?? 'Chưa rõ nguồn';

  return (
    <span
      className={`ui-source-label ${isSynthetic ? 'ui-source-label--demo' : ''}`.trim()}
      title={source.note ?? undefined}
    >
      <FileText size={13} aria-hidden="true" />
      <span>{text}</span>
    </span>
  );
}

interface ProgressIndicatorProps {
  label: string;
  value: number;
  max: number;
}

export function ProgressIndicator({ label, value, max }: ProgressIndicatorProps) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <div className="ui-progress">
      <div className="ui-progress-head">
        <span>{label}</span>
        <span className="font-mono" style={{ fontSize: 'var(--text-xs)' }}>
          {value}/{max} ({pct}%)
        </span>
      </div>
      <div className="ui-progress-track" role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={max}>
        <div className="ui-progress-fill" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

interface FeedbackMessageProps {
  tone: Exclude<Tone, 'neutral'>;
  children: ReactNode;
}

export function FeedbackMessage({ tone, children }: FeedbackMessageProps) {
  const Icon =
    tone === 'success'
      ? CheckCircle2
      : tone === 'error'
        ? AlertCircle
        : tone === 'warning'
          ? AlertTriangle
          : Info;

  return (
    <div className={`ui-feedback ui-feedback--${tone}`} role="status">
      <Icon size={17} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
      <div style={{ minWidth: 0, flex: 1 }}>{children}</div>
    </div>
  );
}

interface TooltipProps {
  label: string;
  children: ReactNode;
}

export function Tooltip({ label, children }: TooltipProps) {
  return (
    <span className="ui-tooltip-wrap">
      {children}
      <span className="ui-tooltip-bubble" role="tooltip">
        {label}
      </span>
    </span>
  );
}

export interface QuestionNavItem {
  id: string;
  shortLabel: string;
  title: string;
  status?: DraftCheckStatus | 'in_progress';
  bookmarked?: boolean;
}

interface QuestionNavigationProps {
  items: QuestionNavItem[];
  activeId: string;
  onSelect: (id: string) => void;
  storageKey?: string;
  defaultWidth?: number;
  minWidth?: number;
  maxWidth?: number;
}

const RAIL_PAGE_SIZE = 25;

export function QuestionNavigation({
  items,
  activeId,
  onSelect,
  storageKey = 'nav.questionRailWidth',
  defaultWidth = 152,
  minWidth = 72,
  maxWidth = 320,
}: QuestionNavigationProps) {
  const navRef = useRef<HTMLElement>(null);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280,
  );
  const [railWidth, setRailWidth] = useState<number>(() =>
    readLayoutNumber(storageKey, defaultWidth, minWidth, maxWidth),
  );
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const effectiveWidth = clampPanelWidthForViewport(railWidth, minWidth, maxWidth, viewportWidth, 560);

  const commitWidth = (nextRaw: number) => {
    const next = clampPanelWidthForViewport(nextRaw, minWidth, maxWidth, viewportWidth, 560);
    setRailWidth(next);
    writeLayoutNumber(storageKey, next);
  };

  const resetWidth = () => {
    setRailWidth(defaultWidth);
    resetLayoutPreference(storageKey);
  };

  const handleResizePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = effectiveWidth;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDragging(true);
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMove = (moveEvent: PointerEvent) => {
      commitWidth(startWidth + (moveEvent.clientX - startX));
    };

    const onUp = () => {
      setDragging(false);
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleResizeKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      commitWidth(effectiveWidth + 16);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      commitWidth(effectiveWidth - 16);
    } else if (e.key === 'Home') {
      e.preventDefault();
      resetWidth();
    }
  };

  const usePagination = items.length > 30;
  const totalPages = usePagination ? Math.ceil(items.length / RAIL_PAGE_SIZE) : 1;
  const activeIdx = Math.max(0, items.findIndex((item) => item.id === activeId));
  const [pageIdx, setPageIdx] = useState<number>(() =>
    usePagination ? Math.floor(activeIdx / RAIL_PAGE_SIZE) : 0,
  );

  useEffect(() => {
    if (!usePagination) {
      setPageIdx(0);
      return;
    }
    const targetPage = Math.floor(activeIdx / RAIL_PAGE_SIZE);
    setPageIdx((prev) => (prev === targetPage ? prev : targetPage));
  }, [activeIdx, usePagination]);

  const safePageIdx = Math.min(Math.max(0, pageIdx), totalPages - 1);
  const visibleItems = useMemo(() => {
    if (!usePagination) return items;
    const start = safePageIdx * RAIL_PAGE_SIZE;
    return items.slice(start, start + RAIL_PAGE_SIZE);
  }, [items, safePageIdx, usePagination]);

  useEffect(() => {
    const container = navRef.current;
    if (!container) return;
    const activeBtn = container.querySelector<HTMLElement>('[aria-current="step"]');
    if (!activeBtn) return;
    const cRect = container.getBoundingClientRect();
    const bRect = activeBtn.getBoundingClientRect();
    const outOfViewVert = bRect.top < cRect.top || bRect.bottom > cRect.bottom;
    const outOfViewHoriz = bRect.left < cRect.left || bRect.right > cRect.right;
    if (outOfViewVert || outOfViewHoriz) {
      activeBtn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [activeId, safePageIdx]);

  const rangeStart = safePageIdx * RAIL_PAGE_SIZE + 1;
  const rangeEnd = Math.min(items.length, (safePageIdx + 1) * RAIL_PAGE_SIZE);
  const stackedPager = effectiveWidth <= 140;

  return (
    <div className="q-rail-shell" style={{ width: `${effectiveWidth}px` }}>
      <nav ref={navRef} className="q-rail" aria-label="Điều hướng câu hỏi">
        {usePagination && (
          <div
            className={`q-rail-pager ${stackedPager ? 'q-rail-pager--stacked' : ''}`.trim()}
            aria-label="Phân trang danh sách câu hỏi"
          >
            <div className="q-rail-pager__info font-mono" title={`Đang hiện câu ${rangeStart}–${rangeEnd} / ${items.length}`}>
              {stackedPager ? `${rangeStart}–${rangeEnd}` : `${rangeStart}–${rangeEnd}/${items.length}`}
            </div>
            <div className="q-rail-pager__btns">
              <button
                type="button"
                className="q-rail-pager__btn"
                disabled={safePageIdx <= 0}
                onClick={() => setPageIdx((p) => Math.max(0, p - 1))}
                aria-label="Nhóm câu hỏi trước"
                title="Nhóm câu trước"
              >
                <ChevronLeft size={12} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="q-rail-pager__btn"
                disabled={safePageIdx >= totalPages - 1}
                onClick={() => setPageIdx((p) => Math.min(totalPages - 1, p + 1))}
                aria-label="Nhóm câu hỏi tiếp"
                title="Nhóm câu tiếp"
              >
                <ChevronRight size={12} aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        <div className="q-rail-scroll">
          <div className="q-rail-grid">
          {visibleItems.map((item) => {
            const isActive = item.id === activeId;
            const statusClass =
              item.status === 'correct'
                ? 'q-rail-item--correct'
                : item.status === 'incorrect'
                  ? 'q-rail-item--incorrect'
                  : item.status === 'partial' || item.status === 'manual_review'
                    ? 'q-rail-item--partial'
                    : item.status === 'in_progress'
                      ? 'q-rail-item--in-progress'
                      : '';
            const statusDesc =
              item.status === 'correct'
                ? 'Đúng'
                : item.status === 'incorrect'
                  ? 'Sai'
                  : item.status === 'invalid_input'
                    ? 'Lỗi cú pháp'
                    : item.status === 'partial'
                      ? 'Đúng một phần'
                      : item.status === 'manual_review'
                        ? 'Cần tự đối chiếu'
                        : item.status === 'in_progress'
                          ? 'Có nháp'
                          : 'Chưa làm';
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelect(item.id)}
                aria-current={isActive ? 'step' : undefined}
                aria-label={`${item.shortLabel}: ${item.title} (${statusDesc}${item.bookmarked ? ', đã đánh dấu ôn lại' : ''})`}
                title={`${item.title} · ${statusDesc}`}
                className={`q-rail-item ${isActive ? 'q-rail-item--active' : ''} ${statusClass}`.trim()}
              >
                <span>{item.shortLabel}</span>
                {item.status === 'correct' && (
                  <Check size={10} className="q-rail-status-icon" aria-hidden="true" />
                )}
                {item.status === 'incorrect' && (
                  <X size={10} className="q-rail-status-icon" aria-hidden="true" />
                )}
                {item.bookmarked && (
                  <span className="q-rail-bookmark" title="Đã đánh dấu ôn lại" aria-hidden="true">
                    <Bookmark size={9} fill="currentColor" />
                  </span>
                )}
              </button>
            );
          })}
          </div>
        </div>
      </nav>
      <button
        type="button"
        role="separator"
        aria-orientation="vertical"
        aria-label="Kéo để thay đổi chiều rộng danh sách câu hỏi"
        aria-valuemin={minWidth}
        aria-valuemax={maxWidth}
        aria-valuenow={effectiveWidth}
        className={`q-rail-resize-handle ${dragging ? 'q-rail-resize-handle--dragging' : ''}`.trim()}
        onPointerDown={handleResizePointerDown}
        onKeyDown={handleResizeKeyDown}
        onDoubleClick={resetWidth}
        title="Kéo, dùng mũi tên Trái/Phải hoặc nhấp đúp để đặt lại chiều rộng"
      />
    </div>
  );
}
