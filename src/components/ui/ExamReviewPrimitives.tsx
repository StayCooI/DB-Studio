import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronLeft, ChevronRight, Flag, List, MinusCircle, PanelLeftClose, PanelLeftOpen, RotateCcw, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { StatusIndicator, type Tone } from '@/components/ui/FeedbackAndNav';
import { MathText } from '@/components/ui/MathText';
import { OptionVisualInline } from '@/components/ui/QuestionVisualPanel';
import { ResizablePanels } from '@/components/ui/ResizablePanels';
import {
  clampPanelWidthForViewport,
  LAYOUT_KEY_REVIEW_NAV_COLLAPSED,
  LAYOUT_KEY_REVIEW_NAV_WIDTH,
  LAYOUT_KEY_SQL_REVIEW_COMPARE_SPLIT,
  readLayoutBoolean,
  readLayoutNumber,
  resetLayoutPreference,
  writeLayoutBoolean,
  writeLayoutNumber,
} from '@/lib/layoutPreferences';

export type ReviewTileStatus =
  | 'correct'
  | 'incorrect'
  | 'partial'
  | 'blank'
  | 'manual'
  | 'error'
  | 'pending';

export interface ExamResultNavigatorItem {
  id: string;
  indexLabel: string;
  title: string;
  status: ReviewTileStatus;
  flagged?: boolean;
}

export interface ExamResultFilterOption {
  id: string;
  label: string;
  count: number;
}

export function ExamResultNavigator({
  items,
  activeId,
  onSelect,
  filter,
  filters,
  onFilterChange,
  title = 'Điều hướng câu trong kết quả',
}: {
  items: ExamResultNavigatorItem[];
  activeId: string | null;
  onSelect: (id: string) => void;
  filter: string;
  filters: ExamResultFilterOption[];
  onFilterChange: (id: string) => void;
  title?: string;
}) {
  return (
    <section className="section-block exam-result-nav" aria-label={title}>
      <div className="exam-result-nav__header">
        <div className="section-label" style={{ marginBottom: 0 }}>
          {title}
        </div>
        <div className="exam-result-nav__filters" role="group" aria-label="Lọc câu hỏi kết quả">
          {filters.map((f) => (
            <button
              key={f.id}
              type="button"
              className={`library-filter-pill ${filter === f.id ? 'library-filter-pill--active' : ''}`.trim()}
              aria-pressed={filter === f.id}
              onClick={() => onFilterChange(f.id)}
            >
              {f.label} ({f.count})
            </button>
          ))}
        </div>
      </div>

      {items.length === 0 ? (
        <p style={{ margin: 0, fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
          Không có câu nào khớp bộ lọc này.
        </p>
      ) : (
        <div className="exam-result-nav__grid">
          {items.map((item) => {
            const isActive = activeId === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`exam-result-tile exam-result-tile--${item.status} ${isActive ? 'is-active' : ''}`.trim()}
                onClick={() => onSelect(item.id)}
                title={`${item.indexLabel}: ${item.title}`}
                aria-current={isActive ? 'true' : undefined}
              >
                <span className="exam-result-tile__idx font-mono">{item.indexLabel}</span>
                {item.flagged && (
                  <Flag size={11} className="exam-result-tile__flag" aria-label="Đã đặt cờ" />
                )}
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

export type AnswerCompareMode = 'compare' | 'official' | 'user';

export function AnswerReviewCard({
  id,
  questionLabel,
  title,
  statusBadge,
  pointsLabel,
  sourceSlot,
  actionsSlot,
  promptSlot,
  optionsReviewSlot,
  userAnswerLabel = 'Bài làm của bạn',
  userAnswerSlot,
  userAnswerTone = 'neutral',
  officialAnswerLabel = 'Đáp án chuẩn',
  officialAnswerSlot,
  explanationLabel = 'Giải thích & Kiểm chứng',
  explanationSlot,
  extraSlot,
  compareLayout = 'grid',
  isUserAnswerBlank = false,
  blankSummaryLabel,
  compareSplitStorageKey = LAYOUT_KEY_SQL_REVIEW_COMPARE_SPLIT,
  compareToolbarExtra,
  compareModeOverride = null,
  onCompareModeChange,
}: {
  id?: string;
  questionLabel: string;
  title?: string;
  statusBadge: { label: string; tone: Tone };
  pointsLabel?: string | null;
  sourceSlot?: ReactNode;
  actionsSlot?: ReactNode;
  promptSlot: ReactNode;
  optionsReviewSlot?: ReactNode;
  userAnswerLabel?: string;
  userAnswerSlot: ReactNode;
  userAnswerTone?: 'correct' | 'incorrect' | 'blank' | 'neutral';
  officialAnswerLabel?: string;
  officialAnswerSlot?: ReactNode;
  explanationLabel?: string;
  explanationSlot?: ReactNode;
  extraSlot?: ReactNode;
  compareLayout?: 'grid' | 'adaptive_sql';
  isUserAnswerBlank?: boolean;
  blankSummaryLabel?: string;
  compareSplitStorageKey?: string;
  compareToolbarExtra?: ReactNode;
  compareModeOverride?: AnswerCompareMode | null;
  onCompareModeChange?: (mode: AnswerCompareMode) => void;
}) {
  const hasOfficial = Boolean(officialAnswerSlot);
  const defaultCompareMode: AnswerCompareMode =
    compareLayout === 'adaptive_sql' && isUserAnswerBlank && hasOfficial ? 'official' : 'compare';
  const [compareMode, setCompareMode] = useState<AnswerCompareMode>(
    compareModeOverride ?? defaultCompareMode,
  );
  const [splitResetNonce, setSplitResetNonce] = useState(0);

  useEffect(() => {
    if (compareLayout !== 'adaptive_sql') return;
    setCompareMode(compareModeOverride ?? (isUserAnswerBlank && hasOfficial ? 'official' : 'compare'));
  }, [compareLayout, compareModeOverride, id, isUserAnswerBlank, hasOfficial]);

  const selectCompareMode = (nextMode: AnswerCompareMode) => {
    setCompareMode(nextMode);
    onCompareModeChange?.(nextMode);
  };

  const handleResetCompareSplit = () => {
    resetLayoutPreference(compareSplitStorageKey);
    setSplitResetNonce((n) => n + 1);
  };

  const userBlock = (
    <div className={`exam-review-block exam-review-block--user-${userAnswerTone}`}>
      <div className="exam-review-block__label">{userAnswerLabel}</div>
      <div className="exam-review-block__body">{userAnswerSlot}</div>
    </div>
  );

  const officialBlock = officialAnswerSlot ? (
    <div className="exam-review-block exam-review-block--official">
      <div className="exam-review-block__label">{officialAnswerLabel}</div>
      <div className="exam-review-block__body">{officialAnswerSlot}</div>
    </div>
  ) : null;

  const resolvedCompareMode: AnswerCompareMode =
    !officialBlock && compareMode === 'official' ? 'user' : compareMode;

  return (
    <article id={id} className="section-block exam-review-card">
      <header className="exam-review-card__header">
        <div className="exam-review-card__meta">
          <strong className="exam-review-card__qnum font-mono">{questionLabel}</strong>
          <StatusIndicator tone={statusBadge.tone} label={statusBadge.label} dot={false} />
          {pointsLabel && (
            <span className="exam-review-card__points font-mono">{pointsLabel}</span>
          )}
          {sourceSlot}
        </div>
        {actionsSlot && <div className="exam-review-card__actions">{actionsSlot}</div>}
      </header>

      {title && (
        <h3 className="exam-review-card__title">
          <MathText text={title} inline />
        </h3>
      )}

      <div className="exam-review-block exam-review-block--prompt">
        <div className="exam-review-block__label">Đề bài</div>
        <div className="exam-review-block__body">{promptSlot}</div>
      </div>

      {optionsReviewSlot}

      {compareLayout === 'adaptive_sql' ? (
        <div className="exam-review-compare-wrap">
          <div className="exam-review-compare-toolbar">
            <div className="exam-review-mode-group" role="group" aria-label="Chế độ hiển thị bài làm và đáp án">
              {officialBlock && (
                <button
                  type="button"
                  className={`library-filter-pill ${resolvedCompareMode === 'compare' ? 'library-filter-pill--active' : ''}`.trim()}
                  aria-pressed={resolvedCompareMode === 'compare'}
                  onClick={() => selectCompareMode('compare')}
                >
                  So sánh
                </button>
              )}
              {officialBlock && (
                <button
                  type="button"
                  className={`library-filter-pill ${resolvedCompareMode === 'official' ? 'library-filter-pill--active' : ''}`.trim()}
                  aria-pressed={resolvedCompareMode === 'official'}
                  onClick={() => selectCompareMode('official')}
                >
                  Đáp án tham khảo
                </button>
              )}
              <button
                type="button"
                className={`library-filter-pill ${resolvedCompareMode === 'user' ? 'library-filter-pill--active' : ''}`.trim()}
                aria-pressed={resolvedCompareMode === 'user'}
                onClick={() => selectCompareMode('user')}
              >
                Bài đã nộp
              </button>
            </div>
            {compareToolbarExtra ??
              (resolvedCompareMode === 'compare' && officialBlock ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                  <span className="exam-review-compare-hint">
                    Kéo vạch chia để chỉnh tỷ lệ (mặc định 36/64)
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleResetCompareSplit}
                    title="Đặt lại tỷ lệ khung so sánh mặc định 36/64"
                  >
                    <RotateCcw size={12} />
                    <span>Đặt lại tỷ lệ</span>
                  </Button>
                </div>
              ) : null)}
          </div>

          {resolvedCompareMode === 'official' && officialBlock ? (
            <>
              {isUserAnswerBlank && (
                <div className="exam-review-blank-banner">
                  <span>
                    {blankSummaryLabel ??
                      `${userAnswerLabel}: Bỏ trống — đang mở 100% khung cho ${officialAnswerLabel.toLowerCase()}.`}
                  </span>
                  <Button variant="secondary" size="sm" onClick={() => selectCompareMode('compare')}>
                    Mở khung so sánh 2 bên
                  </Button>
                </div>
              )}
              {officialBlock}
            </>
          ) : resolvedCompareMode === 'user' || !officialBlock ? (
            userBlock
          ) : (
            <ResizablePanels
              key={`${compareSplitStorageKey}-${splitResetNonce}`}
              variant="inline"
              storageKey={compareSplitStorageKey}
              initialLeftPercent={36}
              minLeftPercent={20}
              maxLeftPercent={80}
              ariaLabel="Kéo để thay đổi tỷ lệ khung bài nộp và đáp án tham khảo"
              left={userBlock}
              right={officialBlock}
            />
          )}
        </div>
      ) : (
        <div className={officialBlock ? 'exam-review-compare-grid' : undefined}>
          {userBlock}
          {officialBlock}
        </div>
      )}

      {extraSlot}

      {explanationSlot && (
        <div className="exam-review-block exam-review-block--explanation">
          <div className="exam-review-block__label">{explanationLabel}</div>
          <div className="exam-review-block__body">{explanationSlot}</div>
        </div>
      )}
    </article>
  );
}

export function McqOptionsReviewList({
  options,
  selectedIds,
  correctIds,
  optionVisualAssets,
}: {
  options: { id: string; text: string }[];
  selectedIds: string[];
  correctIds: string[];
  optionVisualAssets?: Record<string, string>;
}) {
  const selectedSet = new Set(selectedIds);
  const correctSet = new Set(correctIds);

  return (
    <div className="mcq-review-list" role="list" aria-label="Đối chiếu từng phương án">
      {options.map((opt, idx) => {
        const letter = String.fromCharCode(65 + idx);
        const isSelected = selectedSet.has(opt.id);
        const isCorrect = correctSet.has(opt.id);
        let variant = 'neutral';
        let tagLabel = '';
        if (isSelected && isCorrect) {
          variant = 'correct-selected';
          tagLabel = 'Bạn chọn · Đáp án đúng';
        } else if (isSelected && !isCorrect) {
          variant = 'wrong-selected';
          tagLabel = 'Bạn chọn · Sai';
        } else if (!isSelected && isCorrect) {
          variant = 'correct-missed';
          tagLabel = 'Đáp án đúng (bỏ sót)';
        }

        return (
          <div
            key={opt.id}
            role="listitem"
            className={`mcq-review-opt mcq-review-opt--${variant}`}
          >
            <div className="mcq-review-opt__head">
              <span className="mcq-review-opt__letter font-mono">{letter}.</span>
              <div className="mcq-review-opt__content">
                <MathText text={opt.text} />
                {optionVisualAssets?.[opt.id] && (
                  <OptionVisualInline assetId={optionVisualAssets[opt.id]} />
                )}
              </div>
              {tagLabel && (
                <span className="mcq-review-opt__tag">
                  {variant === 'wrong-selected' ? (
                    <X size={12} aria-hidden="true" />
                  ) : variant === 'correct-selected' ? (
                    <Check size={12} aria-hidden="true" />
                  ) : (
                    <MinusCircle size={12} aria-hidden="true" />
                  )}
                  <span>{tagLabel}</span>
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export interface QuestionReviewWorkspaceProps {
  title?: string;
  items: ExamResultNavigatorItem[];
  activeId: string | null;
  onSelect: (id: string) => void;
  filter?: string;
  filters?: ExamResultFilterOption[];
  onFilterChange?: (filterId: string) => void;
  legend?: ReactNode;
  renderActiveQuestion: (activeId: string) => ReactNode;
  emptyState?: ReactNode;
  footerSlot?: ReactNode;
  navStorageKey?: string;
  defaultNavWidth?: number;
  minNavWidth?: number;
  maxNavWidth?: number;
}

export function QuestionReviewWorkspace({
  title = 'Điều hướng kết quả',
  items,
  activeId,
  onSelect,
  filter = 'all',
  filters = [],
  onFilterChange = () => {},
  legend,
  renderActiveQuestion,
  emptyState,
  footerSlot,
  navStorageKey = LAYOUT_KEY_REVIEW_NAV_WIDTH,
  defaultNavWidth = 212,
  minNavWidth = 148,
  maxNavWidth = 360,
}: QuestionReviewWorkspaceProps) {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [desktopNavCollapsed, setDesktopNavCollapsed] = useState<boolean>(() =>
    readLayoutBoolean(LAYOUT_KEY_REVIEW_NAV_COLLAPSED, false),
  );
  const workspaceRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const pendingFilterScrollRef = useRef<{
    container: HTMLElement | null;
    scrollTop: number;
    windowY: number;
  } | null>(null);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' && typeof window.innerWidth === 'number' && Number.isFinite(window.innerWidth)
      ? window.innerWidth
      : 1280,
  );
  const [navWidth, setNavWidth] = useState<number>(() =>
    readLayoutNumber(navStorageKey, defaultNavWidth, minNavWidth, maxNavWidth),
  );
  const [navDragging, setNavDragging] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const effectiveNavWidth = clampPanelWidthForViewport(
    navWidth,
    minNavWidth,
    maxNavWidth,
    viewportWidth,
    560,
  );

  const commitNavWidth = (nextRaw: number) => {
    const next = clampPanelWidthForViewport(nextRaw, minNavWidth, maxNavWidth, viewportWidth, 560);
    setNavWidth(next);
    writeLayoutNumber(navStorageKey, next);
  };

  const resetNavWidth = () => {
    setNavWidth(defaultNavWidth);
    resetLayoutPreference(navStorageKey);
  };

  const handleNavResizePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = effectiveNavWidth;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setNavDragging(true);
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMove = (moveEvent: PointerEvent) => {
      commitNavWidth(startWidth + (moveEvent.clientX - startX));
    };

    const onUp = () => {
      setNavDragging(false);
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

  const handleNavResizeKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      commitNavWidth(effectiveNavWidth + 16);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      commitNavWidth(effectiveNavWidth - 16);
    } else if (e.key === 'Home') {
      e.preventDefault();
      resetNavWidth();
    }
  };

  const resolvedActiveIndex =
    items.length === 0
      ? -1
      : Math.max(
          0,
          items.findIndex((item) => item.id === activeId),
        );
  const resolvedActiveId =
    resolvedActiveIndex >= 0 ? items[resolvedActiveIndex]?.id ?? null : null;
  const resolvedItem =
    resolvedActiveIndex >= 0 ? items[resolvedActiveIndex] ?? null : null;

  const prevResolvedActiveIdRef = useRef<string | null>(resolvedActiveId);
  useEffect(() => {
    const prev = prevResolvedActiveIdRef.current;
    prevResolvedActiveIdRef.current = resolvedActiveId;
    if (prev !== resolvedActiveId && detailRef.current) {
      detailRef.current.scrollTop = 0;
    }
  }, [resolvedActiveId]);

  const handleFilterChangePreservingScroll = (nextFilter: string) => {
    if (nextFilter === filter) return;
    let container: HTMLElement | null = null;
    let curr = workspaceRef.current?.parentElement ?? null;
    while (curr) {
      if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
        const oy = window.getComputedStyle(curr).overflowY;
        if ((oy === 'auto' || oy === 'scroll') && (curr.scrollTop > 0 || curr.scrollHeight > curr.clientHeight)) {
          container = curr;
          break;
        }
      }
      curr = curr.parentElement;
    }
    pendingFilterScrollRef.current = {
      container,
      scrollTop: container ? container.scrollTop : 0,
      windowY: typeof window !== 'undefined' ? window.scrollY : 0,
    };
    onFilterChange(nextFilter);
  };

  useLayoutEffect(() => {
    const saved = pendingFilterScrollRef.current;
    if (!saved) return;
    pendingFilterScrollRef.current = null;
    const applyRestore = () => {
      if (saved.container) {
        const maxTop = Math.max(0, saved.container.scrollHeight - saved.container.clientHeight);
        saved.container.scrollTop = Math.min(saved.scrollTop, maxTop);
      } else if (typeof window !== 'undefined' && typeof window.scrollTo === 'function' && saved.windowY > 0) {
        const maxWinY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        window.scrollTo({ top: Math.min(saved.windowY, maxWinY), left: window.scrollX, behavior: 'auto' });
      }
    };
    applyRestore();
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(applyRestore);
    }
  }, [filter]);

  const handleSelectItem = (nextId: string) => {
    onSelect(nextId);
    setMobileNavOpen(false);
  };

  const isDesktop = viewportWidth > 960;
  const toggleNavPanel = () => {
    if (isDesktop) {
      setDesktopNavCollapsed((prev) => {
        const next = !prev;
        writeLayoutBoolean(LAYOUT_KEY_REVIEW_NAV_COLLAPSED, next);
        return next;
      });
    } else {
      setMobileNavOpen((open) => !open);
    }
  };

  return (
    <div
      ref={workspaceRef}
      className={`exam-review-workspace ${isDesktop && desktopNavCollapsed ? 'exam-review-workspace--collapsed' : ''}`.trim()}
      style={{
        gridTemplateColumns:
          isDesktop && desktopNavCollapsed ? 'minmax(0, 1fr)' : `${effectiveNavWidth}px minmax(0, 1fr)`,
      }}
    >
      <aside
        className={`exam-review-workspace__nav ${mobileNavOpen ? '' : 'exam-review-workspace__nav--hidden-mobile'}`.trim()}
        aria-label={title}
      >
        <div className="exam-review-workspace__nav-scroll">
          <ExamResultNavigator
            title={title}
            items={items}
            activeId={resolvedActiveId}
            onSelect={handleSelectItem}
            filter={filter}
            filters={filters}
            onFilterChange={handleFilterChangePreservingScroll}
          />
          {legend}
        </div>
        <button
          type="button"
          role="separator"
          aria-orientation="vertical"
          aria-label="Kéo để thay đổi chiều rộng thanh điều hướng kết quả"
          aria-valuemin={minNavWidth}
          aria-valuemax={maxNavWidth}
          aria-valuenow={effectiveNavWidth}
          className={`exam-nav-resize-handle ${navDragging ? 'exam-nav-resize-handle--dragging' : ''}`.trim()}
          onPointerDown={handleNavResizePointerDown}
          onKeyDown={handleNavResizeKeyDown}
          onDoubleClick={resetNavWidth}
          title="Kéo hoặc nhấn mũi tên Trái/Phải để chỉnh độ rộng điều hướng (nhấp đúp để đặt lại)"
        />
      </aside>

      <div ref={detailRef} className="exam-review-workspace__detail">
        <div className="exam-review-workspace__bar">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <Button
              variant="secondary"
              size="sm"
              className="exam-review-workspace__nav-toggle"
              onClick={toggleNavPanel}
              aria-expanded={isDesktop ? !desktopNavCollapsed : mobileNavOpen}
            >
              {isDesktop ? (
                desktopNavCollapsed ? (
                  <>
                    <PanelLeftOpen size={14} aria-hidden="true" />
                    <span>Hiện danh sách ({items.length})</span>
                  </>
                ) : (
                  <>
                    <PanelLeftClose size={14} aria-hidden="true" />
                    <span>Thu gọn danh sách</span>
                  </>
                )
              ) : (
                <>
                  <List size={14} aria-hidden="true" />
                  <span>{mobileNavOpen ? 'Ẩn danh sách' : `Danh sách (${items.length})`}</span>
                </>
              )}
            </Button>
            <span className="font-mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
              {resolvedItem
                ? `${resolvedItem.indexLabel} · ${resolvedActiveIndex + 1}/${items.length}`
                : `0/${items.length} câu`}
            </span>
          </div>

          <div className="exam-review-workspace__pager">
            <Button
              variant="secondary"
              size="sm"
              disabled={resolvedActiveIndex <= 0}
              onClick={() => {
                if (resolvedActiveIndex > 0) {
                  handleSelectItem(items[resolvedActiveIndex - 1].id);
                }
              }}
            >
              <ChevronLeft size={14} aria-hidden="true" />
              <span>Câu trước</span>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={resolvedActiveIndex < 0 || resolvedActiveIndex >= items.length - 1}
              onClick={() => {
                if (resolvedActiveIndex >= 0 && resolvedActiveIndex < items.length - 1) {
                  handleSelectItem(items[resolvedActiveIndex + 1].id);
                }
              }}
            >
              <span>Câu sau</span>
              <ChevronRight size={14} aria-hidden="true" />
            </Button>
          </div>
        </div>

        {resolvedActiveId ? (
          renderActiveQuestion(resolvedActiveId)
        ) : (
          emptyState ?? (
            <div className="exam-review-empty-state" role="status">
              <span>Không có câu hỏi phù hợp với bộ lọc hiện tại.</span>
              {filter !== 'all' && filters.some((f) => f.id === 'all') && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => handleFilterChangePreservingScroll('all')}
                >
                  Xem tất cả câu hỏi
                </Button>
              )}
            </div>
          )
        )}

        {footerSlot}
      </div>
    </div>
  );
}
