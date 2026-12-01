import { ArrowRight } from 'lucide-react';
import type { KnowledgeArticle } from '@/types/spec';
import { Button } from '@/components/ui/Button';
import { StatusIndicator } from '@/components/ui/FeedbackAndNav';
import { KatexFormula, MathText } from '@/components/ui/MathText';

interface KnowledgeLibraryScreenProps {
  articles: KnowledgeArticle[];
  activeArticleId: string;
  onSelectArticle: (id: string) => void;
  onOpenQuestion: (questionId: string) => void;
}

export function KnowledgeLibraryScreen({
  articles,
  activeArticleId,
  onSelectArticle,
  onOpenQuestion,
}: KnowledgeLibraryScreenProps) {
  const activeArticle =
    articles.find((a) => a.id === activeArticleId) ?? articles[0];

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1>Thư viện kiến thức</h1>
          <p className="page-subtitle">
            Tổng hợp định nghĩa, công thức KaTeX và thuật toán trọng tâm. Hiện hiển thị mẫu tóm tắt
            Chương 4 cho Phase 1.
          </p>
        </div>
        <StatusIndicator tone="info" label="5 chủ đề mẫu · Chương 4" dot={false} />
      </div>

      <div className="library-layout">
        <aside
          className="section-block"
          aria-label="Mục lục chủ đề"
          style={{ padding: '0.75rem' }}
        >
          <div className="section-label" style={{ paddingLeft: '0.45rem' }}>
            Chương 4 · Chuẩn hóa
          </div>
          <nav style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
            {articles.map((article) => {
              const active = article.id === activeArticle.id;
              return (
                <button
                  key={article.id}
                  type="button"
                  onClick={() => onSelectArticle(article.id)}
                  className={`sidebar-link ${active ? 'sidebar-link--active' : ''}`.trim()}
                  style={{ height: 'auto', padding: '0.5rem 0.65rem', lineHeight: 1.4 }}
                >
                  <span>{article.title}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        <article
          className="section-block"
          style={{
            padding: '1.5rem 1.75rem',
            display: 'flex',
            flexDirection: 'column',
            gap: '1.25rem',
          }}
        >
          <div style={{ borderBottom: '1px solid var(--border-default)', paddingBottom: '0.9rem' }}>
            <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginBottom: 4 }}>
              {activeArticle.chapterTitle}
            </div>
            <h2>{activeArticle.title}</h2>
            <p style={{ color: 'var(--text-secondary)', marginTop: '0.35rem' }}>
              {activeArticle.summary}
            </p>
          </div>

          <section>
            <div className="section-label">Định nghĩa chính thức</div>
            <MathText text={activeArticle.definition} />
          </section>

          <section>
            <div className="section-label">Công thức</div>
            <div style={{ display: 'grid', gap: '0.65rem' }}>
              {activeArticle.formulas.map((f) => (
                <div
                  key={f.label}
                  style={{
                    padding: '0.75rem 0.95rem',
                    border: '1px solid var(--border-default)',
                    borderRadius: 'var(--radius-md)',
                    backgroundColor: 'var(--bg-canvas)',
                  }}
                >
                  <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                    {f.label}
                  </div>
                  <KatexFormula latex={f.latex} display />
                </div>
              ))}
            </div>
          </section>

          <section>
            <div className="section-label">Quy trình thuật toán</div>
            <ol style={{ margin: 0, paddingLeft: '1.25rem', display: 'grid', gap: '0.4rem' }}>
              {activeArticle.algorithmSteps.map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ol>
          </section>

          <section
            style={{
              padding: '0.85rem 1rem',
              borderRadius: 'var(--radius-md)',
              backgroundColor: 'var(--bg-subtle)',
              border: '1px solid var(--border-default)',
            }}
          >
            <div className="section-label">{activeArticle.example.title}</div>
            <MathText text={activeArticle.example.body} />
            {activeArticle.example.latex && (
              <KatexFormula latex={activeArticle.example.latex} display />
            )}
          </section>

          <section>
            <div className="section-label">Lưu ý tránh mất điểm</div>
            <ul
              style={{
                margin: 0,
                paddingLeft: '1.25rem',
                display: 'grid',
                gap: '0.35rem',
                color: 'var(--text-secondary)',
              }}
            >
              {activeArticle.commonMistakes.map((m, i) => (
                <li key={i}>
                  <MathText text={m} />
                </li>
              ))}
            </ul>
          </section>

          {activeArticle.linkedQuestionIds[0] && (
            <div style={{ borderTop: '1px solid var(--border-default)', paddingTop: '1rem' }}>
              <Button
                variant="primary"
                onClick={() => onOpenQuestion(activeArticle.linkedQuestionIds[0])}
              >
                <span>Luyện tập câu hỏi minh họa liên quan</span>
                <ArrowRight size={15} />
              </Button>
            </div>
          )}
        </article>
      </div>
    </div>
  );
}
