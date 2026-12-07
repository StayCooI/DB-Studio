import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, X } from 'lucide-react';
import type { KnowledgeArticle, KnowledgeExamPriority } from '@/types/spec';
import { Button } from '@/components/ui/Button';
import { DocumentReferenceGroup } from '@/components/ui/DocumentReferenceCard';
import { StatusIndicator } from '@/components/ui/FeedbackAndNav';
import { KatexFormula, MathText } from '@/components/ui/MathText';
import { Drawer } from '@/components/ui/Overlay';
import {
  clampPanelWidthForViewport,
  readLayoutNumber,
  resetLayoutPreference,
  writeLayoutNumber,
} from '@/lib/layoutPreferences';

const DRAWER_WIDTH_KEY = 'knowledge.drawerWidth';
const DEFAULT_DRAWER_WIDTH = 400;
const MIN_DRAWER_WIDTH = 300;
const MAX_DRAWER_WIDTH = 720;

interface KnowledgeDrawerProps {
  open: boolean;
  onClose: () => void;
  article: KnowledgeArticle | null;
  onOpenFullLesson: (articleId: string) => void;
  relatedArticles?: KnowledgeArticle[];
  onSelectArticle?: (articleId: string) => void;
}

const PRIORITY_META: Record<
  KnowledgeExamPriority,
  { label: string; tone: 'info' | 'neutral' | 'warning' }
> = {
  core_exam: { label: 'Trọng tâm GK2', tone: 'info' },
  supporting_knowledge: { label: 'Kiến thức nền', tone: 'neutral' },
  supplementary: { label: 'Bổ sung', tone: 'warning' },
};

function KnowledgeBody({
  article,
  relatedArticles,
  onSelectArticle,
}: {
  article: KnowledgeArticle | null;
  relatedArticles?: KnowledgeArticle[];
  onSelectArticle?: (articleId: string) => void;
}) {
  if (!article) {
    return (
      <p style={{ color: 'var(--text-secondary)' }}>
        Chưa có bài kiến thức liên kết cho câu hỏi này.
      </p>
    );
  }

  const priority = PRIORITY_META[article.examPriority];
  const { quickRevision } = article;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      {relatedArticles && relatedArticles.length > 1 && onSelectArticle && (
        <div role="group" aria-label="Chuyển bài kiến thức liên quan" style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
          {relatedArticles.map((art) => (
            <Button
              key={art.id}
              variant={art.id === article.id ? 'primary' : 'secondary'}
              size="sm"
              onClick={() => onSelectArticle(art.id)}
            >
              {art.title}
            </Button>
          ))}
        </div>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
        <StatusIndicator tone={priority.tone} label={priority.label} dot={false} />
        <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
          Ôn nhanh · {article.sectionGroup}
        </span>
      </div>

      <div>
        <div className="section-label">Định nghĩa & điều kiện</div>
        <MathText text={quickRevision.definition} />
      </div>

      {quickRevision.formulas.length > 0 && (
        <div>
          <div className="section-label">Công thức trọng tâm</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            {quickRevision.formulas.map((f) => (
              <div
                key={f.label}
                style={{
                  padding: '0.55rem 0.75rem',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--border-default)',
                  backgroundColor: 'var(--bg-canvas)',
                }}
              >
                <div
                  style={{
                    fontSize: 'var(--text-xs)',
                    color: 'var(--text-secondary)',
                    marginBottom: 4,
                  }}
                >
                  {f.label}
                </div>
                <div className="math-block-wrap">
                  <KatexFormula latex={f.latex} display />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {quickRevision.algorithmSteps.length > 0 && (
        <div>
          <div className="section-label">Các bước ngắn gọn</div>
          <ol
            style={{
              margin: 0,
              paddingLeft: '1.2rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.35rem',
              fontSize: 'var(--text-sm)',
            }}
          >
            {quickRevision.algorithmSteps.map((step, i) => (
              <li key={i}>
                <MathText text={step} />
              </li>
            ))}
          </ol>
        </div>
      )}

      {quickRevision.keyTips.length > 0 && (
        <div
          style={{
            padding: '0.65rem 0.85rem',
            borderRadius: 'var(--radius-md)',
            border: '1px solid var(--border-default)',
            backgroundColor: 'var(--bg-subtle)',
          }}
        >
          <div className="section-label" style={{ marginBottom: 4 }}>
            Lưu ý nhanh khi làm bài
          </div>
          <ul
            style={{
              margin: 0,
              paddingLeft: '1.15rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.3rem',
              fontSize: 'var(--text-sm)',
              color: 'var(--text-secondary)',
            }}
          >
            {quickRevision.keyTips.map((tip, i) => (
              <li key={i}>
                <MathText text={tip} />
              </li>
            ))}
          </ul>
        </div>
      )}

      {article.commonMistakes.length > 0 && (
        <div>
          <div className="section-label">Lỗi cần tránh</div>
          <ul
            style={{
              margin: 0,
              paddingLeft: '1.2rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.32rem',
              fontSize: 'var(--text-sm)',
              color: 'var(--text-secondary)',
            }}
          >
            {article.commonMistakes.slice(0, 2).map((m, i) => (
              <li key={i}>
                <MathText text={m} />
              </li>
            ))}
          </ul>
        </div>
      )}

      {article.sourceReferences.length > 0 && (
        <div
          style={{
            borderTop: '1px solid var(--border-default)',
            paddingTop: '0.75rem',
          }}
        >
          <DocumentReferenceGroup
            title="Tài liệu gốc & trang tham chiếu"
            mode="library"
            collapsible
            defaultOpen
            compact
            items={article.sourceReferences.map((ref) => ({
              materialId: ref.materialId,
              title: ref.title,
              pages: ref.pages,
              note: ref.note,
            }))}
          />
        </div>
      )}
    </div>
  );
}

export function KnowledgeDrawer({
  open,
  onClose,
  article,
  onOpenFullLesson,
  relatedArticles,
  onSelectArticle,
}: KnowledgeDrawerProps) {
  const contextBodyRef = useRef<HTMLDivElement>(null);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440,
  );
  const [drawerWidth, setDrawerWidth] = useState<number>(() =>
    readLayoutNumber(DRAWER_WIDTH_KEY, DEFAULT_DRAWER_WIDTH, MIN_DRAWER_WIDTH, MAX_DRAWER_WIDTH),
  );
  const [dragging, setDragging] = useState(false);

  const isWideDesktop = viewportWidth >= 1480;
  const effectiveMaxWidth = isWideDesktop ? MAX_DRAWER_WIDTH : 760;
  const effectiveWidth = isWideDesktop
    ? clampPanelWidthForViewport(drawerWidth, MIN_DRAWER_WIDTH, MAX_DRAWER_WIDTH, viewportWidth, 640)
    : clampPanelWidthForViewport(drawerWidth, MIN_DRAWER_WIDTH, 760, viewportWidth, 48);

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const commitWidth = (rawWidth: number) => {
    const next = isWideDesktop
      ? clampPanelWidthForViewport(rawWidth, MIN_DRAWER_WIDTH, MAX_DRAWER_WIDTH, viewportWidth, 640)
      : clampPanelWidthForViewport(rawWidth, MIN_DRAWER_WIDTH, 760, viewportWidth, 48);
    setDrawerWidth(next);
    writeLayoutNumber(DRAWER_WIDTH_KEY, next);
  };

  const resetWidth = () => {
    setDrawerWidth(DEFAULT_DRAWER_WIDTH);
    resetLayoutPreference(DRAWER_WIDTH_KEY);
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
      const delta = startX - moveEvent.clientX;
      commitWidth(startWidth + delta);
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
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      commitWidth(effectiveWidth + 24);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      commitWidth(effectiveWidth - 24);
    } else if (e.key === 'Home') {
      e.preventDefault();
      resetWidth();
    }
  };

  useEffect(() => {
    if (contextBodyRef.current) {
      contextBodyRef.current.scrollTop = 0;
    }
  }, [article?.id]);

  useEffect(() => {
    if (!open || !isWideDesktop) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, isWideDesktop, onClose]);

  if (!open) return null;

  if (isWideDesktop) {
    return (
      <aside
        className="knowledge-context-panel"
        style={{ width: `${effectiveWidth}px` }}
        aria-label="Bảng kiến thức ngữ cảnh"
      >
        <button
          type="button"
          role="separator"
          aria-orientation="vertical"
          aria-label="Kéo để thay đổi chiều rộng bảng kiến thức"
          aria-valuemin={MIN_DRAWER_WIDTH}
          aria-valuemax={effectiveMaxWidth}
          aria-valuenow={effectiveWidth}
          className={`ui-drawer-resize-handle ${dragging ? 'ui-drawer-resize-handle--dragging' : ''}`.trim()}
          onPointerDown={handleResizePointerDown}
          onKeyDown={handleResizeKeyDown}
          onDoubleClick={resetWidth}
          title="Kéo hoặc dùng mũi tên Trái/Phải để chỉnh độ rộng (nhấp đúp để đặt lại)"
        />
        <div className="knowledge-context-header">
          <div>
            <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginBottom: 2 }}>
              {article?.chapterTitle ?? 'Tra cứu nhanh'}
            </div>
            <h3 style={{ fontSize: '1.02rem' }}>{article?.title ?? 'Tra cứu kiến thức'}</h3>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={onClose}
            aria-label="Đóng bảng kiến thức"
            title="Đóng (Esc)"
          >
            <X size={16} />
          </Button>
        </div>

        <div ref={contextBodyRef} className="knowledge-context-body">
          <KnowledgeBody article={article} relatedArticles={relatedArticles} onSelectArticle={onSelectArticle} />
        </div>

        {article && (
          <div className="knowledge-context-footer">
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                onClose();
                onOpenFullLesson(article.id);
              }}
            >
              <span>Mở bài học đầy đủ</span>
              <ArrowUpRight size={14} />
            </Button>
          </div>
        )}
      </aside>
    );
  }

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={article?.title ?? 'Tra cứu kiến thức'}
      subtitle={article?.chapterTitle ?? 'Ngăn kiến thức nhanh'}
      resizable
      width={effectiveWidth}
      minWidth={MIN_DRAWER_WIDTH}
      maxWidth={effectiveMaxWidth}
      dragging={dragging}
      onResizePointerDown={handleResizePointerDown}
      onResizeKeyDown={handleResizeKeyDown}
      onResizeReset={resetWidth}
      footer={
        article ? (
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              onClose();
              onOpenFullLesson(article.id);
            }}
          >
            <span>Mở bài học đầy đủ</span>
            <ArrowUpRight size={14} />
          </Button>
        ) : null
      }
    >
      <KnowledgeBody article={article} relatedArticles={relatedArticles} onSelectArticle={onSelectArticle} />
    </Drawer>
  );
}
