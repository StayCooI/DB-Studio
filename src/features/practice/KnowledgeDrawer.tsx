import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, X } from 'lucide-react';
import type { KnowledgeArticle, KnowledgeExamPriority } from '@/types/spec';
import { Button } from '@/components/ui/Button';
import { StatusIndicator } from '@/components/ui/FeedbackAndNav';
import { KatexFormula, MathText } from '@/components/ui/MathText';
import { Drawer } from '@/components/ui/Overlay';

interface KnowledgeDrawerProps {
  open: boolean;
  onClose: () => void;
  article: KnowledgeArticle | null;
  onOpenFullLesson: (articleId: string) => void;
}

const PRIORITY_META: Record<
  KnowledgeExamPriority,
  { label: string; tone: 'info' | 'neutral' | 'warning' }
> = {
  core_exam: { label: 'Trọng tâm GK2', tone: 'info' },
  supporting_knowledge: { label: 'Kiến thức nền', tone: 'neutral' },
  supplementary: { label: 'Bổ sung', tone: 'warning' },
};

function KnowledgeBody({ article }: { article: KnowledgeArticle | null }) {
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
            paddingTop: '0.65rem',
            fontSize: 'var(--text-xs)',
            color: 'var(--text-secondary)',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.25rem',
          }}
        >
          {article.sourceReferences.map((ref) => (
            <div key={ref.materialId}>
              <strong>{ref.title}</strong> · trang {ref.pages.join(', ')}
            </div>
          ))}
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
}: KnowledgeDrawerProps) {
  const contextBodyRef = useRef<HTMLDivElement>(null);
  const [isWideDesktop, setIsWideDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1480 : false,
  );

  useEffect(() => {
    const onResize = () => setIsWideDesktop(window.innerWidth >= 1480);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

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
        aria-label="Bảng kiến thức ngữ cảnh"
      >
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
          <KnowledgeBody article={article} />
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
      <KnowledgeBody article={article} />
    </Drawer>
  );
}
