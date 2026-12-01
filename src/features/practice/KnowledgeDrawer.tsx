import { ArrowUpRight } from 'lucide-react';
import type { KnowledgeArticle } from '@/types/spec';
import { Button } from '@/components/ui/Button';
import { KatexFormula, MathText } from '@/components/ui/MathText';
import { Drawer } from '@/components/ui/Overlay';

interface KnowledgeDrawerProps {
  open: boolean;
  onClose: () => void;
  article: KnowledgeArticle | null;
  onOpenFullLesson: (articleId: string) => void;
}

export function KnowledgeDrawer({
  open,
  onClose,
  article,
  onOpenFullLesson,
}: KnowledgeDrawerProps) {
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
      {article ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>
          <div>
            <div className="section-label">Định nghĩa</div>
            <MathText text={article.definition} />
          </div>

          {article.formulas.length > 0 && (
            <div>
              <div className="section-label">Công thức trọng tâm</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                {article.formulas.map((f) => (
                  <div
                    key={f.label}
                    style={{
                      padding: '0.65rem 0.85rem',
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
                    <KatexFormula latex={f.latex} display />
                  </div>
                ))}
              </div>
            </div>
          )}

          <div>
            <div className="section-label">Các bước thuật toán</div>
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
              {article.algorithmSteps.map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ol>
          </div>

          <div
            style={{
              padding: '0.75rem 0.9rem',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--border-default)',
              backgroundColor: 'var(--bg-subtle)',
            }}
          >
            <div className="section-label" style={{ marginBottom: 4 }}>
              {article.example.title}
            </div>
            <MathText text={article.example.body} />
            {article.example.latex && (
              <div style={{ marginTop: 6 }}>
                <KatexFormula latex={article.example.latex} display />
              </div>
            )}
          </div>

          <div>
            <div className="section-label">Lỗi thường gặp khi đi thi</div>
            <ul
              style={{
                margin: 0,
                paddingLeft: '1.2rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.35rem',
                fontSize: 'var(--text-sm)',
                color: 'var(--text-secondary)',
              }}
            >
              {article.commonMistakes.map((m, i) => (
                <li key={i}>
                  <MathText text={m} />
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : (
        <p style={{ color: 'var(--text-secondary)' }}>
          Chưa có bài kiến thức liên kết cho câu hỏi này.
        </p>
      )}
    </Drawer>
  );
}
