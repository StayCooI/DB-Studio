import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Search,
  X,
} from 'lucide-react';
import type {
  KnowledgeArticle,
  KnowledgeExamPriority,
  KnowledgeSourceReference,
  LessonProgressRecord,
} from '@/types/spec';
import { KNOWLEDGE_BY_ID, matchesKnowledgeSearch } from '@/data/knowledgeLibrary';
import { Button } from '@/components/ui/Button';
import { FeedbackMessage, StatusIndicator } from '@/components/ui/FeedbackAndNav';
import { KatexFormula, MathText } from '@/components/ui/MathText';
import { ChaseSubscriptCell } from '@/features/practice/SpecializedAnswerInputs';
import { KnowledgeInteractivePanel } from './KnowledgeInteractivePanel';

interface KnowledgeLibraryScreenProps {
  articles: KnowledgeArticle[];
  activeArticleId: string;
  onSelectArticle: (id: string) => void;
  onOpenQuestion: (questionId: string) => void;
  lessonProgress?: Record<string, LessonProgressRecord>;
  onToggleMarkRead?: (articleId: string) => void;
  returnToPracticeTitle?: string | null;
  onReturnToPractice?: () => void;
}

const PRIORITY_META: Record<
  KnowledgeExamPriority,
  { label: string; shortLabel: string; tone: 'info' | 'neutral' | 'warning' }
> = {
  core_exam: { label: 'Trọng tâm GK2', shortLabel: 'Trọng tâm', tone: 'info' },
  supporting_knowledge: { label: 'Kiến thức nền', shortLabel: 'Nền tảng', tone: 'neutral' },
  supplementary: { label: 'Kiến thức bổ sung', shortLabel: 'Bổ sung', tone: 'warning' },
};

const SOURCE_TYPE_META: Record<
  KnowledgeSourceReference['contentType'],
  { label: string; tone: 'info' | 'neutral' | 'warning' }
> = {
  slide_course: { label: 'Theo slide môn học', tone: 'info' },
  exam_scope: { label: 'Trọng tâm đề GK2', tone: 'neutral' },
  supplementary: { label: 'Kiến thức bổ sung', tone: 'warning' },
};

function scrollToSection(sectionId: string) {
  const el = document.getElementById(sectionId);
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

export function KnowledgeLibraryScreen({
  articles,
  activeArticleId,
  onSelectArticle,
  onOpenQuestion,
  lessonProgress,
  onToggleMarkRead,
  returnToPracticeTitle,
  onReturnToPractice,
}: KnowledgeLibraryScreenProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [priorityFilter, setPriorityFilter] = useState<'all' | KnowledgeExamPriority>('all');

  const activeArticle =
    articles.find((a) => a.id === activeArticleId) ?? articles[0];

  const filteredArticles = useMemo(() => {
    return articles.filter((article) => {
      if (priorityFilter !== 'all' && article.examPriority !== priorityFilter) {
        return false;
      }
      return matchesKnowledgeSearch(article, searchQuery);
    });
  }, [articles, priorityFilter, searchQuery]);

  const groupedArticles = useMemo(() => {
    const groups: { groupName: string; items: KnowledgeArticle[] }[] = [];
    for (const item of filteredArticles) {
      const existing = groups.find((g) => g.groupName === item.sectionGroup);
      if (existing) {
        existing.items.push(item);
      } else {
        groups.push({ groupName: item.sectionGroup, items: [item] });
      }
    }
    return groups;
  }, [filteredArticles]);

  const activeIndex = articles.findIndex((a) => a.id === activeArticle?.id);
  const prevArticle = activeIndex > 0 ? articles[activeIndex - 1] : null;
  const nextArticle =
    activeIndex >= 0 && activeIndex < articles.length - 1 ? articles[activeIndex + 1] : null;

  if (!activeArticle) {
    return (
      <div className="page-container">
        <p style={{ color: 'var(--text-secondary)' }}>Chưa có bài học nào trong thư viện.</p>
      </div>
    );
  }

  const priorityMeta = PRIORITY_META[activeArticle.examPriority];

  const tocSections = [
    { id: 'sec-objectives', label: 'Mục tiêu' },
    { id: 'sec-intuitive', label: 'Bản chất' },
    { id: 'sec-formal', label: 'Định nghĩa & Công thức' },
    ...(activeArticle.methodOrAlgorithm ? [{ id: 'sec-method', label: 'Thuật toán' }] : []),
    ...(activeArticle.workedExamples.length > 0 ? [{ id: 'sec-examples', label: 'Ví dụ' }] : []),
    ...(activeArticle.interactiveDemo ? [{ id: 'sec-interactive', label: 'Thử nghiệm' }] : []),
    { id: 'sec-mistakes', label: 'Lỗi thường gặp' },
    ...(activeArticle.examAnswerTemplate ? [{ id: 'sec-template', label: 'Mẫu trình bày' }] : []),
    { id: 'sec-revision', label: 'Ôn nhanh' },
    { id: 'sec-sources', label: 'Nguồn & Liên kết' },
  ];

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1>Thư viện kiến thức · Chương 4</h1>
          <p className="page-subtitle">
            Hệ thống lý thuyết, thuật toán 1–5, ví dụ kiểm chứng bằng FD Engine và mẫu trình bày thi
            GK2 (IT3090 / IT3290E).
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          {onReturnToPractice && (
            <Button variant="secondary" size="sm" onClick={onReturnToPractice}>
              <ArrowLeft size={14} />
              <span>
                {returnToPracticeTitle
                  ? `Quay lại bài: ${returnToPracticeTitle}`
                  : 'Quay lại bài đang làm'}
              </span>
            </Button>
          )}
          <StatusIndicator tone="info" label={`${articles.length} chủ đề · Chương 4`} dot={false} />
        </div>
      </div>

      <div className="library-layout">
        <aside className="section-block library-sidebar" aria-label="Mục lục chủ đề Chương 4">
          <div className="library-search-wrap">
            <Search size={15} className="library-search-icon" aria-hidden="true" />
            <input
              type="search"
              className="ui-input library-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Tìm bài học (có/không dấu)..."
              aria-label="Tìm kiếm bài học Chương 4"
            />
            {searchQuery && (
              <button
                type="button"
                className="library-search-clear"
                onClick={() => setSearchQuery('')}
                aria-label="Xóa từ khóa tìm kiếm"
              >
                <X size={13} />
              </button>
            )}
          </div>

          <div className="library-priority-pills" role="group" aria-label="Lọc theo mức độ ưu tiên">
            {(
              [
                { id: 'all', label: `Tất cả (${articles.length})` },
                { id: 'core_exam', label: 'Trọng tâm GK2' },
                { id: 'supporting_knowledge', label: 'Kiến thức nền' },
                { id: 'supplementary', label: 'Bổ sung' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`library-filter-pill ${priorityFilter === opt.id ? 'library-filter-pill--active' : ''}`.trim()}
                onClick={() => setPriorityFilter(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {groupedArticles.length === 0 ? (
            <div style={{ padding: '0.6rem 0.35rem', fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
              Không tìm thấy bài học phù hợp với "{searchQuery}".
            </div>
          ) : (
            <nav className="library-nav-groups">
              {groupedArticles.map((group) => (
                <div key={group.groupName} className="library-nav-group">
                  <div className="section-label" style={{ paddingLeft: '0.4rem', marginBottom: '0.3rem' }}>
                    {group.groupName}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
                    {group.items.map((article) => {
                      const active = article.id === activeArticle.id;
                      const pMeta = PRIORITY_META[article.examPriority];
                      return (
                        <button
                          key={article.id}
                          type="button"
                          onClick={() => onSelectArticle(article.id)}
                          className={`sidebar-link library-topic-btn ${active ? 'sidebar-link--active' : ''}`.trim()}
                        >
                          <span className="font-mono library-topic-num">
                            {String(article.order).padStart(2, '0')}
                          </span>
                          <span className="library-topic-text">
                            <span>{article.title}</span>
                            <span className="library-topic-sub">{pMeta.shortLabel}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </nav>
          )}
        </aside>

        <article className="section-block library-article-card">
          <header className="library-article-header">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.5rem',
                flexWrap: 'wrap',
              }}
            >
              <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                Bài {activeArticle.order}/{articles.length} · {activeArticle.sectionGroup}
              </span>
              <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
                <StatusIndicator tone={priorityMeta.tone} label={priorityMeta.label} dot={false} />
                {activeArticle.verification.verifiedByEngine && (
                  <StatusIndicator tone="success" label="Đã kiểm chứng FD Engine" dot={false} />
                )}
                {onToggleMarkRead && (
                  <Button
                    variant={lessonProgress?.[activeArticle.id]?.markedReadAt ? 'primary' : 'secondary'}
                    size="sm"
                    onClick={() => onToggleMarkRead(activeArticle.id)}
                  >
                    <CheckCircle2 size={14} />
                    <span>
                      {lessonProgress?.[activeArticle.id]?.markedReadAt
                        ? 'Đã đọc bài này'
                        : 'Đánh dấu đã đọc xong'}
                    </span>
                  </Button>
                )}
              </div>
            </div>
            <h2>{activeArticle.title}</h2>
            <p style={{ color: 'var(--text-secondary)' }}>{activeArticle.summary}</p>
          </header>

          <nav className="library-toc library-toc--sticky" aria-label="Mục lục bài học">
            {tocSections.map((item) => (
              <button
                key={item.id}
                type="button"
                className="library-toc-chip"
                onClick={() => scrollToSection(item.id)}
              >
                {item.label}
              </button>
            ))}
          </nav>

          {/* A. Mục tiêu & B. Cần biết trước */}
          <section id="sec-objectives" className="library-section">
            <div className="section-label">A. Mục tiêu học tập</div>
            <ul className="library-bullet-list">
              {activeArticle.learningObjectives.map((obj, idx) => (
                <li key={idx}>
                  <MathText text={obj} />
                </li>
              ))}
            </ul>

            {activeArticle.prerequisites.length > 0 && (
              <div style={{ marginTop: '0.85rem' }}>
                <div className="section-label">B. Kiến thức cần biết trước</div>
                <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                  {activeArticle.prerequisites.map((preId) => {
                    const pre = KNOWLEDGE_BY_ID[preId];
                    if (!pre) return null;
                    return (
                      <Button
                        key={preId}
                        variant="secondary"
                        size="sm"
                        onClick={() => onSelectArticle(preId)}
                      >
                        <span>
                          {String(pre.order).padStart(2, '0')}. {pre.title}
                        </span>
                      </Button>
                    );
                  })}
                </div>
              </div>
            )}
          </section>

          {/* C. Giải thích bản chất */}
          <section id="sec-intuitive" className="library-section">
            <div className="section-label">C. Giải thích bản chất (Trực quan)</div>
            <MathText text={activeArticle.intuitiveExplanation} />
          </section>

          {/* D. Định nghĩa chính thức & Công thức */}
          <section id="sec-formal" className="library-section">
            <div className="section-label">D. Định nghĩa chính xác & Ký hiệu</div>
            <MathText text={activeArticle.formalDefinition.text} />

            {activeArticle.formalDefinition.formulas.length > 0 && (
              <div style={{ display: 'grid', gap: '0.65rem', marginTop: '0.75rem' }}>
                {activeArticle.formalDefinition.formulas.map((f) => (
                  <div key={f.label} className="library-formula-box">
                    <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                      {f.label}
                    </div>
                    <div className="math-block-wrap">
                      <KatexFormula latex={f.latex} display />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* E. Phương pháp / Thuật toán */}
          {activeArticle.methodOrAlgorithm && (
            <section id="sec-method" className="library-section">
              <div className="section-label">E. Phương pháp / Thuật toán</div>
              <h3 style={{ marginBottom: '0.6rem' }}>{activeArticle.methodOrAlgorithm.name}</h3>

              {(activeArticle.methodOrAlgorithm.input ||
                activeArticle.methodOrAlgorithm.output ||
                activeArticle.methodOrAlgorithm.stoppingCondition) && (
                <div className="library-io-grid">
                  {activeArticle.methodOrAlgorithm.input && (
                    <div>
                      <span className="section-label" style={{ marginBottom: 2, display: 'block' }}>
                        Đầu vào (Input)
                      </span>
                      <MathText text={activeArticle.methodOrAlgorithm.input} />
                    </div>
                  )}
                  {activeArticle.methodOrAlgorithm.output && (
                    <div>
                      <span className="section-label" style={{ marginBottom: 2, display: 'block' }}>
                        Đầu ra (Output)
                      </span>
                      <MathText text={activeArticle.methodOrAlgorithm.output} />
                    </div>
                  )}
                  {activeArticle.methodOrAlgorithm.stoppingCondition && (
                    <div style={{ gridColumn: '1 / -1' }}>
                      <span className="section-label" style={{ marginBottom: 2, display: 'block' }}>
                        Điều kiện dừng
                      </span>
                      <MathText text={activeArticle.methodOrAlgorithm.stoppingCondition} />
                    </div>
                  )}
                </div>
              )}

              <ol className="library-steps-list">
                {activeArticle.methodOrAlgorithm.steps.map((s, idx) => (
                  <li key={idx}>
                    <MathText text={s.step} />
                    {s.explanation && (
                      <div className="library-step-note">
                        <MathText text={s.explanation} />
                      </div>
                    )}
                  </li>
                ))}
              </ol>

              {activeArticle.methodOrAlgorithm.pseudocode && (
                <pre className="library-code-block">
                  <code>{activeArticle.methodOrAlgorithm.pseudocode}</code>
                </pre>
              )}

              {activeArticle.methodOrAlgorithm.conventionNote && (
                <div style={{ marginTop: '0.75rem' }}>
                  <FeedbackMessage tone="info">
                    <MathText text={activeArticle.methodOrAlgorithm.conventionNote} />
                  </FeedbackMessage>
                </div>
              )}
            </section>
          )}

          {/* F. Ví dụ minh họa từng bước */}
          {activeArticle.workedExamples.length > 0 && (
            <section id="sec-examples" className="library-section">
              <div className="section-label">F. Ví dụ minh họa từng bước</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                {activeArticle.workedExamples.map((ex) => (
                  <div key={ex.id} className="library-example-box">
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '0.5rem',
                        flexWrap: 'wrap',
                        marginBottom: '0.45rem',
                      }}
                    >
                      <h3 style={{ fontSize: '1rem' }}>{ex.title}</h3>
                      <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                        <StatusIndicator
                          tone={ex.origin === 'slide_example' ? 'info' : 'neutral'}
                          label={ex.origin === 'slide_example' ? 'Ví dụ slide' : 'Ví dụ tự biên soạn'}
                          dot={false}
                        />
                        <StatusIndicator
                          tone={ex.difficulty === 'exam_level' ? 'warning' : 'neutral'}
                          label={ex.difficulty === 'exam_level' ? 'Mức đề thi' : 'Cơ bản'}
                          dot={false}
                        />
                      </div>
                    </div>

                    <MathText text={ex.problem} />

                    {ex.relation && (
                      <div className="library-relation-strip">
                        <div className="math-block-wrap">
                          <KatexFormula
                            latex={`U = \\{${ex.relation.attributes.join(', ')}\\}`}
                          />
                        </div>
                        <div className="math-block-wrap">
                          <KatexFormula
                            latex={`F = \\{${ex.relation.fds
                              .map((f) => `${f.lhs.join('')} \\to ${f.rhs.join('')}`)
                              .join(',\\; ')}\\}`}
                          />
                        </div>
                        {ex.decomposition && (
                          <div className="math-block-wrap">
                            <KatexFormula
                              latex={`\\rho = (${ex.decomposition
                                .map((r, i) => `R_${i + 1}(${r.join('')})`)
                                .join(',\\; ')})`}
                            />
                          </div>
                        )}
                      </div>
                    )}

                    {ex.tables && ex.tables.length > 0 && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', margin: '0.75rem 0' }}>
                        {ex.tables.map((tbl, tIdx) => (
                          <div key={tIdx}>
                            {tbl.caption && (
                              <div
                                style={{
                                  fontSize: 'var(--text-xs)',
                                  color: 'var(--text-secondary)',
                                  marginBottom: '0.3rem',
                                }}
                              >
                                {tbl.caption}
                              </div>
                            )}
                            <div className="data-table-wrap">
                              <table className="data-table chase-table chase-table-sticky">
                                <thead>
                                  <tr>
                                    {tbl.columns.map((col, cIdx) => (
                                      <th
                                        key={col}
                                        className={cIdx === 0 ? 'chase-sticky-col' : undefined}
                                      >
                                        {col}
                                      </th>
                                    ))}
                                  </tr>
                                </thead>
                                <tbody>
                                  {tbl.rows.map((row, rIdx) => {
                                    const dataCells = row.slice(1);
                                    const rowAllA =
                                      dataCells.length > 0 &&
                                      dataCells.every((c) => /^a\d+$/i.test(c.trim()));
                                    return (
                                      <tr key={rIdx}>
                                        {row.map((cell, cIdx) => {
                                          const isA = /^a\d+$/i.test(cell.trim());
                                          return (
                                            <td
                                              key={cIdx}
                                              className={
                                                cIdx === 0
                                                  ? 'chase-sticky-col font-mono'
                                                  : 'font-mono'
                                              }
                                              style={{
                                                fontSize: 'var(--text-xs)',
                                                fontWeight: rowAllA || isA ? 600 : 400,
                                                whiteSpace: cIdx === 0 ? 'nowrap' : undefined,
                                                color:
                                                  cIdx > 0 && isA
                                                    ? 'var(--accent)'
                                                    : cIdx === 0 && rowAllA
                                                      ? 'var(--accent)'
                                                      : undefined,
                                                backgroundColor:
                                                  cIdx > 0 && rowAllA
                                                    ? 'var(--accent-tint)'
                                                    : undefined,
                                              }}
                                            >
                                              {cIdx > 0 ? <ChaseSubscriptCell value={cell} /> : cell}
                                            </td>
                                          );
                                        })}
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    <div style={{ marginTop: '0.65rem' }}>
                      <MathText text={ex.steps.join('\n')} />
                    </div>

                    <div className="library-example-conclusion">
                      <MathText text={`**Kết luận**: ${ex.conclusion}`} />
                      <div
                        style={{
                          fontSize: 'var(--text-xs)',
                          color: 'var(--text-secondary)',
                          marginTop: '0.35rem',
                        }}
                      >
                        <MathText text={`**Kiểm chứng:** ${ex.verificationNote}`} />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Tương tác đơn giản với FD Engine */}
          {(activeArticle.interactiveDemo ||
            activeArticle.id.startsWith('k-ch4-nf') ||
            activeArticle.id.includes('1nf') ||
            activeArticle.id.includes('2nf') ||
            activeArticle.id.includes('3nf') ||
            activeArticle.id.includes('bcnf')) && (
            <section id="sec-interactive" className="library-section">
              <KnowledgeInteractivePanel
                demo={
                  activeArticle.interactiveDemo ?? {
                    kind: 'normal_form',
                    presets: [
                      {
                        label: 'Ví dụ phân tích dạng chuẩn',
                        attributes: ['A', 'B', 'C', 'D'],
                        fds: [
                          { lhs: ['A', 'B'], rhs: ['C'] },
                          { lhs: ['C'], rhs: ['D'] },
                        ],
                      },
                    ],
                  }
                }
              />
            </section>
          )}

          {/* Ghi nhận sai lệch / điểm mờ từ slide gốc */}
          {activeArticle.discrepancyNotes && activeArticle.discrepancyNotes.length > 0 && (
            <section className="library-section">
              <div className="section-label">Đối chiếu sai lệch / điểm chưa đầy đủ trong slide</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                {activeArticle.discrepancyNotes.map((d) => (
                  <FeedbackMessage key={d.title} tone="warning">
                    <div>
                      <strong>
                        {d.title} (trang {d.slidePage})
                      </strong>
                      <div style={{ marginTop: 4 }}>
                        <strong>Slide ghi:</strong> {d.slideClaim}
                      </div>
                      <div style={{ marginTop: 2 }}>
                        <strong>Kiểm chứng toán học:</strong> {d.verifiedTruth}
                      </div>
                      <div style={{ marginTop: 2, color: 'var(--text-secondary)' }}>
                        {d.explanation}
                      </div>
                    </div>
                  </FeedbackMessage>
                ))}
              </div>
            </section>
          )}

          {/* G. Lỗi thường gặp */}
          <section id="sec-mistakes" className="library-section">
            <div className="section-label">G. Lỗi thường gặp & Cách tránh mất điểm</div>
            <ul className="library-bullet-list" style={{ color: 'var(--text-secondary)' }}>
              {activeArticle.commonMistakes.map((m, idx) => (
                <li key={idx}>
                  <MathText text={m} />
                </li>
              ))}
            </ul>
          </section>

          {/* H. Mẫu trình bày trên giấy thi */}
          {activeArticle.examAnswerTemplate && (
            <section id="sec-template" className="library-section">
              <div className="section-label">H. Mẫu trình bày bài làm trên giấy</div>
              <div className="library-template-box">
                <div style={{ fontWeight: 600, marginBottom: '0.45rem' }}>
                  {activeArticle.examAnswerTemplate.scenario}
                </div>
                <MathText text={activeArticle.examAnswerTemplate.templateLines.join('\n')} />
                <div
                  style={{
                    fontSize: 'var(--text-xs)',
                    color: 'var(--text-secondary)',
                    marginTop: '0.55rem',
                    borderTop: '1px solid var(--border-default)',
                    paddingTop: '0.45rem',
                  }}
                >
                  {activeArticle.examAnswerTemplate.note}
                </div>
              </div>
            </section>
          )}

          {/* I. Tóm tắt ôn nhanh */}
          <section id="sec-revision" className="library-section">
            <div className="section-label">I. Tóm tắt ôn nhanh</div>
            <div className="library-formula-box">
              <MathText text={activeArticle.quickRevision.definition} />
              {activeArticle.quickRevision.keyTips.length > 0 && (
                <ul className="library-bullet-list" style={{ marginTop: '0.55rem' }}>
                  {activeArticle.quickRevision.keyTips.map((tip, idx) => (
                    <li key={idx}>
                      <MathText text={tip} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

          {/* Nguồn tham chiếu & Liên kết */}
          <section id="sec-sources" className="library-section">
            <div className="section-label">Nguồn tài liệu & Phạm vi kiến thức</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              {activeArticle.sourceReferences.map((ref) => {
                const sMeta = SOURCE_TYPE_META[ref.contentType];
                return (
                  <div key={ref.materialId} className="library-source-row">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                      <StatusIndicator tone={sMeta.tone} label={sMeta.label} dot={false} />
                      <strong>{ref.title}</strong>
                      <span className="font-mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                        (Trang {ref.pages.join(', ')})
                      </span>
                    </div>
                    {ref.note && (
                      <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginTop: 3 }}>
                        {ref.note}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {activeArticle.relatedTopicIds.length > 0 && (
              <div style={{ marginTop: '0.95rem' }}>
                <div className="section-label">Chủ đề liên quan</div>
                <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                  {activeArticle.relatedTopicIds.map((relId) => {
                    const rel = KNOWLEDGE_BY_ID[relId];
                    if (!rel) return null;
                    return (
                      <Button
                        key={relId}
                        variant="secondary"
                        size="sm"
                        onClick={() => onSelectArticle(relId)}
                      >
                        <span>
                          {String(rel.order).padStart(2, '0')}. {rel.title}
                        </span>
                      </Button>
                    );
                  })}
                </div>
              </div>
            )}

            {activeArticle.relatedQuestionIds.length > 0 && (
              <div style={{ marginTop: '0.95rem' }}>
                <div className="section-label">J. Bài luyện tập liên quan</div>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  {activeArticle.relatedQuestionIds.map((qId) => (
                    <Button
                      key={qId}
                      variant="primary"
                      size="sm"
                      onClick={() => onOpenQuestion(qId)}
                    >
                      <span>Mở bài luyện tập ({qId})</span>
                      <ArrowRight size={14} />
                    </Button>
                  ))}
                </div>
              </div>
            )}
          </section>

          <footer className="library-article-footer">
            {prevArticle ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onSelectArticle(prevArticle.id)}
              >
                <ChevronLeft size={15} />
                <span>
                  Bài trước: {String(prevArticle.order).padStart(2, '0')}. {prevArticle.title}
                </span>
              </Button>
            ) : (
              <span />
            )}

            {nextArticle && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onSelectArticle(nextArticle.id)}
              >
                <span>
                  Bài tiếp: {String(nextArticle.order).padStart(2, '0')}. {nextArticle.title}
                </span>
                <ChevronRight size={15} />
              </Button>
            )}
          </footer>
        </article>
      </div>
    </div>
  );
}
