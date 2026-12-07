import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  List,
  Search,
  X,
} from 'lucide-react';
import type { LessonProgressRecord, SqlOpenBookPattern } from '@/types/spec';
import { OFFICIAL_VERIFIED_SQL_QUESTIONS } from '@/lib/sqlExamSets';
import { groupSqlPatterns, matchesSqlPattern } from '@/lib/sqlKnowledge';
import { Button } from '@/components/ui/Button';
import { CodeExample, useReviewSqlWordWrap } from '@/components/ui/CodeExample';
import { DocumentReferenceGroup } from '@/components/ui/DocumentReferenceCard';
import { EmptyState } from '@/components/ui/EmptyState';
import { StatusIndicator } from '@/components/ui/FeedbackAndNav';
import { MathText } from '@/components/ui/MathText';
import { Drawer } from '@/components/ui/Overlay';

interface SqlKnowledgeLibraryScreenProps {
  patterns: SqlOpenBookPattern[];
  initialPatternId?: string;
  lessonProgress?: Record<string, LessonProgressRecord>;
  onToggleMarkRead?: (articleId: string) => void;
  onOpenSqlQuestion?: (questionId: string) => void;
  onOpenDocuments?: () => void;
}

const LEVEL_META: Record<
  NonNullable<SqlOpenBookPattern['level']>,
  { label: string; tone: 'neutral' | 'info' | 'warning' }
> = {
  'cơ bản': { label: 'Cơ bản', tone: 'neutral' },
  'trung bình': { label: 'Trung bình', tone: 'info' },
  'nâng cao': { label: 'Nâng cao', tone: 'warning' },
};

export function SqlKnowledgeLibraryScreen({
  patterns,
  initialPatternId,
  lessonProgress,
  onToggleMarkRead,
  onOpenSqlQuestion,
  onOpenDocuments,
}: SqlKnowledgeLibraryScreenProps) {
  const [query, setQuery] = useState('');
  const [selectedGroup, setSelectedGroup] = useState('all');
  const [selectedLevel, setSelectedLevel] = useState('all');
  const [activeId, setActiveId] = useState<string>(() => {
    let hint = initialPatternId;
    if (!hint && typeof window !== 'undefined') {
      try {
        hint = window.sessionStorage.getItem('dbstudio.sqlPatternId') ?? undefined;
      } catch {
        // Optional session restore hint
      }
    }
    if (hint && patterns.some((p) => p.id === hint)) return hint;
    return patterns[0]?.id ?? '';
  });
  const [mobileTocOpen, setMobileTocOpen] = useState(false);
  const [reviewSqlWordWrap, setReviewSqlWordWrap] = useReviewSqlWordWrap();

  const detailScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let targetId = initialPatternId;
    if (!targetId && typeof window !== 'undefined') {
      try {
        targetId = window.sessionStorage.getItem('dbstudio.sqlPatternId') ?? undefined;
      } catch {
        // Optional session restore hint
      }
    }
    if (targetId && patterns.some((p) => p.id === targetId)) {
      setSelectedGroup('all');
      setSelectedLevel('all');
      setQuery('');
      setActiveId(targetId);
      try {
        window.sessionStorage.removeItem('dbstudio.sqlPatternId');
      } catch {
        // Ignore storage errors
      }
    }
  }, [initialPatternId, patterns]);

  const allGroups = useMemo(() => groupSqlPatterns(patterns), [patterns]);
  const visibleGroups = useMemo(
    () =>
      allGroups
        .map((group) => ({
          ...group,
          items: group.items.filter(
            (pattern) =>
              (selectedGroup === 'all' || selectedGroup === group.name) &&
              (selectedLevel === 'all' || selectedLevel === pattern.level) &&
              matchesSqlPattern(pattern, query),
          ),
        }))
        .filter((group) => group.items.length > 0),
    [allGroups, query, selectedGroup, selectedLevel],
  );

  const filteredPatterns = useMemo(
    () => visibleGroups.flatMap((g) => g.items),
    [visibleGroups],
  );

  const activePattern =
    patterns.find((p) => p.id === activeId) ?? filteredPatterns[0] ?? patterns[0];
  const activeIndex = patterns.findIndex((p) => p.id === activePattern?.id);
  const prevPattern = activeIndex > 0 ? patterns[activeIndex - 1] : null;
  const nextPattern = activeIndex >= 0 && activeIndex < patterns.length - 1 ? patterns[activeIndex + 1] : null;

  const totalReadCount = useMemo(
    () => patterns.filter((p) => Boolean(lessonProgress?.[`sql-pattern:${p.id}`]?.markedReadAt)).length,
    [patterns, lessonProgress],
  );

  const matchingQuestions = useMemo(() => {
    if (!activePattern) return [];
    return OFFICIAL_VERIFIED_SQL_QUESTIONS.filter((q) =>
      q.openBookGuide?.patternIds.includes(activePattern.id),
    );
  }, [activePattern]);

  const handleSelectPattern = (id: string) => {
    setMobileTocOpen(false);
    setActiveId(id);
    if (detailScrollRef.current) {
      detailScrollRef.current.scrollTop = 0;
    }
  };

  const resetFilters = () => {
    setQuery('');
    setSelectedGroup('all');
    setSelectedLevel('all');
  };

  const renderSidebarControls = () => (
    <div className="library-sidebar-controls">
      <div className="library-search-wrap">
        <Search size={15} className="library-search-icon" aria-hidden="true" />
        <input
          type="search"
          className="ui-input library-search-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Tìm cú pháp, lỗi, từ khóa SQL..."
          aria-label="Tìm kiếm kiến thức SQL"
        />
        {query && (
          <button
            type="button"
            className="library-search-clear"
            onClick={() => setQuery('')}
            aria-label="Xóa nội dung tìm kiếm"
          >
            <X size={13} />
          </button>
        )}
      </div>

      <div className="library-priority-pills" role="group" aria-label="Lọc mức độ bài SQL">
        {(
          [
            { id: 'all', label: `Tất cả (${patterns.length})` },
            { id: 'cơ bản', label: 'Cơ bản' },
            { id: 'trung bình', label: 'Trung bình' },
            { id: 'nâng cao', label: 'Nâng cao' },
          ] as const
        ).map((lvl) => (
          <button
            key={lvl.id}
            type="button"
            className={`library-filter-pill ${selectedLevel === lvl.id ? 'library-filter-pill--active' : ''}`.trim()}
            onClick={() => setSelectedLevel(lvl.id)}
          >
            {lvl.label}
          </button>
        ))}
      </div>

      <select
        className="ui-select"
        aria-label="Lọc theo nhóm chủ đề SQL"
        value={selectedGroup}
        onChange={(e) => setSelectedGroup(e.target.value)}
      >
        <option value="all">Tất cả nhóm chủ đề ({allGroups.length})</option>
        {allGroups.map((g) => (
          <option key={g.name} value={g.name}>
            {g.name} ({g.items.length})
          </option>
        ))}
      </select>
    </div>
  );

  const renderSidebarList = () =>
    visibleGroups.length === 0 ? (
      <div style={{ padding: '0.75rem 0.4rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
        <span style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
          Không tìm thấy bài học SQL khớp bộ lọc.
        </span>
        <Button variant="secondary" size="sm" onClick={resetFilters}>
          Xóa bộ lọc
        </Button>
      </div>
    ) : (
      <nav className="library-nav-groups" aria-label="Danh sách bài học SQL">
        {visibleGroups.map((group) => (
          <div key={group.name} className="library-nav-group">
            <div className="section-label" style={{ paddingLeft: '0.4rem', marginBottom: '0.3rem' }}>
              {group.name} ({group.items.length})
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
              {group.items.map((pattern) => {
                const active = pattern.id === activePattern?.id;
                const read = Boolean(lessonProgress?.[`sql-pattern:${pattern.id}`]?.markedReadAt);
                const idx = patterns.findIndex((p) => p.id === pattern.id) + 1;
                return (
                  <button
                    key={pattern.id}
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => handleSelectPattern(pattern.id)}
                    className={`sidebar-link library-topic-btn ${active ? 'sidebar-link--active' : ''}`.trim()}
                  >
                    <span className="font-mono library-topic-num">
                      {String(idx).padStart(2, '0')}
                    </span>
                    <span className="library-topic-text">
                      <span>{pattern.name}</span>
                      <span className="library-topic-sub">
                        {pattern.level ?? 'Cơ bản'} · {pattern.category}
                        {read ? ' · Đã đọc ✓' : ''}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>
    );

  if (!activePattern) {
    return (
      <div className="page-container">
        <EmptyState
          title="Chưa có bài học SQL"
          description="Thử xóa bộ lọc để xem toàn bộ danh sách mẫu cú pháp MySQL 8.4."
        />
      </div>
    );
  }

  const levelMeta = activePattern.level ? LEVEL_META[activePattern.level] : LEVEL_META['cơ bản'];
  const progressKey = `sql-pattern:${activePattern.id}`;
  const isRead = Boolean(lessonProgress?.[progressKey]?.markedReadAt);
  const isTemplate = activePattern.templateKind
    ? activePattern.templateKind === 'template'
    : /<[^>]+>|\.\.\./.test(activePattern.template);

  return (
    <div className="library-workspace">
      <div className="library-header-bar">
        <div className="library-header-inner">
          <div style={{ minWidth: 0 }}>
            <h1 style={{ fontSize: '1.35rem' }}>Thư viện SQL · CK Lab (MySQL 8.4)</h1>
            <p className="library-header-subtitle">
              Hệ thống 38 mẫu câu lệnh, bảng dữ liệu vào/ra minh họa, đối chiếu SQL Server → MySQL 8.4 và tài liệu lab gốc.
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <Button
              variant="secondary"
              size="sm"
              className="library-mobile-toc-btn"
              onClick={() => setMobileTocOpen(true)}
            >
              <List size={14} />
              <span>
                Mục lục ({activeIndex + 1}/{patterns.length})
              </span>
            </Button>
            {onOpenDocuments ? (
              <Button variant="secondary" size="sm" onClick={onOpenDocuments}>
                Tạo tài liệu ôn thi
              </Button>
            ) : (
              <a className="ui-btn ui-btn--secondary ui-btn--sm" href="#/sql-documents">
                Tạo tài liệu ôn thi
              </a>
            )}
            <StatusIndicator
              tone={totalReadCount > 0 ? 'success' : 'info'}
              label={`Đã đọc ${totalReadCount}/${patterns.length} bài`}
              dot={false}
            />
          </div>
        </div>
      </div>

      <div className="library-layout">
        <aside className="section-block library-sidebar" aria-label="Mục lục Thư viện SQL">
          {renderSidebarControls()}
          <div className="library-toc-scroll">{renderSidebarList()}</div>
        </aside>

        <article className="section-block library-article-card">
          <header className="library-article-topbar">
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
                Bài {activeIndex + 1}/{patterns.length} · {activePattern.group ?? activePattern.category}
              </span>
              <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
                <StatusIndicator tone={levelMeta.tone} label={levelMeta.label} dot={false} />
                <StatusIndicator tone="neutral" label={activePattern.category} dot={false} />
                {onToggleMarkRead && (
                  <Button
                    variant={isRead ? 'primary' : 'secondary'}
                    size="sm"
                    onClick={() => onToggleMarkRead(progressKey)}
                  >
                    <CheckCircle2 size={14} />
                    <span>{isRead ? 'Đã đọc xong' : 'Đánh dấu đã đọc'}</span>
                  </Button>
                )}
              </div>
            </div>
            <h2 style={{ fontSize: '1.38rem', marginTop: '0.35rem' }}>{activePattern.name}</h2>
          </header>

          <div ref={detailScrollRef} className="library-article-scroll">
            <p style={{ color: 'var(--text-secondary)' }}>
              {activePattern.description ?? activePattern.explanation}
            </p>

            {/* A. Source References */}
            {activePattern.sourceReferences && activePattern.sourceReferences.length > 0 && (
              <section className="library-section">
                <DocumentReferenceGroup
                  title="Tài liệu gốc & Slide Lab nên đọc"
                  mode="library"
                  collapsible
                  defaultOpen
                  compact
                  items={activePattern.sourceReferences.map((ref) => ({
                    materialId: ref.materialId,
                    title: ref.title,
                    pages: ref.pages,
                    badgeLabel: ref.section ?? 'Lab SQL',
                    badgeTone: 'info',
                  }))}
                />
              </section>
            )}

            {/* B. Khi nào dùng & Từ khóa */}
            <section className="library-section">
              <div className="section-label">Khi nào dùng & Dấu hiệu nhận diện trong đề</div>
              <MathText text={activePattern.whenToUse} />
              {(activePattern.recognitionKeywords ?? activePattern.lookupKeywords).length > 0 && (
                <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', marginTop: '0.55rem' }}>
                  {(activePattern.recognitionKeywords ?? activePattern.lookupKeywords).map((kw) => (
                    <span
                      key={kw}
                      className="font-mono"
                      style={{
                        fontSize: 'var(--text-xs)',
                        padding: '0.16rem 0.48rem',
                        borderRadius: 'var(--radius-sm)',
                        border: '1px solid var(--border-default)',
                        backgroundColor: 'var(--bg-canvas)',
                      }}
                    >
                      {kw}
                    </span>
                  ))}
                </div>
              )}
            </section>

            {/* C. Cú pháp tổng quát */}
            <section className="library-section">
              <div className="section-label">Cú pháp tổng quát (MySQL 8.4)</div>
              <CodeExample
                title="Mẫu cú pháp chuẩn"
                code={activePattern.template}
                language="sql"
                wordWrap={reviewSqlWordWrap}
                onWordWrapChange={setReviewSqlWordWrap}
              />
              {isTemplate && (
                <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginTop: '0.4rem' }}>
                  Lưu ý: Các phần nằm trong ngoặc nhọn <code className="inline-code">&lt;...&gt;</code> là phần giữ chỗ cần thay bằng tên bảng/cột của đề bài.
                </p>
              )}
              <div style={{ marginTop: '0.55rem' }}>
                <MathText text={activePattern.syntaxExplanation ?? activePattern.explanation ?? ''} />
              </div>
            </section>

            {/* D. Sơ đồ luồng / Khái niệm trực quan */}
            {activePattern.visualDiagram && (
              <section className="library-section">
                <div className="section-label">Luồng xử lý & Tư duy truy vấn</div>
                <pre
                  className="font-mono"
                  style={{
                    margin: 0,
                    padding: '0.75rem 0.9rem',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-default)',
                    backgroundColor: 'var(--bg-canvas)',
                    fontSize: 'var(--text-xs)',
                    lineHeight: 1.6,
                    overflowX: 'auto',
                    overscrollBehaviorX: 'contain',
                    maxWidth: '100%',
                  }}
                >
                  {activePattern.visualDiagram}
                </pre>
              </section>
            )}

            {/* E. SQL Server vs MySQL 8.4 Note */}
            {activePattern.sqlServerNote && (
              <section className="library-section">
                <details className="dialect-note-details">
                  <summary>Đối chiếu cú pháp SQL Server (đề lab gốc) ↔ MySQL 8.4</summary>
                  <div className="dialect-note-details__body">
                    <MathText text={activePattern.sqlServerNote} />
                  </div>
                </details>
              </section>
            )}

            {/* F. Input & Output Sample Tables */}
            {(activePattern.inputTables?.length || activePattern.outputTable) && (
              <section className="library-section">
                <div className="section-label">Bảng dữ liệu minh họa (Đầu vào → Đầu ra)</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                  {activePattern.inputTables?.map((tbl) => (
                    <div key={tbl.name} className="data-table-wrap">
                      <div style={{ fontSize: 'var(--text-xs)', fontWeight: 600, padding: '0.45rem 0.65rem 0.2rem', color: 'var(--text-secondary)' }}>
                        Bảng vào: <span className="font-mono">{tbl.name}</span>
                      </div>
                      <table className="data-table">
                        <thead>
                          <tr>
                            {tbl.columns.map((col) => (
                              <th key={col} className="font-mono">{col}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {tbl.rows.map((row, rIdx) => (
                            <tr key={rIdx}>
                              {row.map((cell, cIdx) => (
                                <td key={cIdx} className="font-mono">
                                  {cell === null ? 'NULL' : String(cell)}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ))}

                  {activePattern.outputTable && (
                    <div className="data-table-wrap" style={{ borderColor: 'var(--accent-border)' }}>
                      <div style={{ fontSize: 'var(--text-xs)', fontWeight: 600, padding: '0.45rem 0.65rem 0.2rem', color: 'var(--accent-text)' }}>
                        {activePattern.outputTable.name}
                      </div>
                      <table className="data-table">
                        <thead>
                          <tr>
                            {activePattern.outputTable.columns.map((col) => (
                              <th key={col} className="font-mono">{col}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {activePattern.outputTable.rows.map((row, rIdx) => (
                            <tr key={rIdx}>
                              {row.map((cell, cIdx) => (
                                <td key={cIdx} className="font-mono">
                                  {cell === null ? 'NULL' : String(cell)}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* G. Ví dụ thực tế */}
            <section className="library-section">
              <div className="section-label">Ví dụ thực tế trên MySQL 8.4</div>
              {activePattern.exampleContext && (
                <div style={{ marginBottom: '0.55rem' }}>
                  <MathText text={activePattern.exampleContext} />
                </div>
              )}
              {activePattern.exampleSql && (
                <CodeExample
                  title="Ví dụ SQL chạy được"
                  code={activePattern.exampleSql}
                  language="sql"
                  wordWrap={reviewSqlWordWrap}
                  onWordWrapChange={setReviewSqlWordWrap}
                />
              )}
              {activePattern.exampleExplanation && (
                <div style={{ marginTop: '0.55rem' }}>
                  <MathText text={activePattern.exampleExplanation} />
                </div>
              )}
              {activePattern.expectedResult && (
                <div
                  style={{
                    marginTop: '0.55rem',
                    padding: '0.55rem 0.75rem',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-default)',
                    backgroundColor: 'var(--bg-subtle)',
                    fontSize: 'var(--text-sm)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <strong>Kết quả minh họa (ví dụ mẫu):</strong>{' '}
                  <MathText text={activePattern.expectedResult} inline />
                </div>
              )}
            </section>

            {/* H. Lỗi thường gặp */}
            {activePattern.commonMistakes && activePattern.commonMistakes.length > 0 && (
              <section className="library-section">
                <div className="section-label">Lỗi thường gặp & Cách tránh</div>
                <ul className="library-bullet-list">
                  {activePattern.commonMistakes.map((mistake) => (
                    <li key={mistake}>
                      <MathText text={mistake} />
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {/* I. Bài tập thực hành gắn liền */}
            {matchingQuestions.length > 0 && (
              <section className="library-section">
                <div className="section-label">
                  Bài tập SQL Lab áp dụng dạng này ({matchingQuestions.length} câu)
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
                  {matchingQuestions.slice(0, 10).map((q) => (
                    <Button
                      key={q.id}
                      variant="accent"
                      size="sm"
                      onClick={() => onOpenSqlQuestion?.(q.id)}
                      disabled={!onOpenSqlQuestion}
                    >
                      <span>{q.title}</span>
                      <ArrowRight size={13} />
                    </Button>
                  ))}
                </div>
              </section>
            )}

            <footer className="library-article-footer">
              {prevPattern ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => handleSelectPattern(prevPattern.id)}
                >
                  <ChevronLeft size={15} />
                  <span>Bài trước: {prevPattern.name}</span>
                </Button>
              ) : (
                <span />
              )}
              {nextPattern && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => handleSelectPattern(nextPattern.id)}
                >
                  <span>Bài tiếp: {nextPattern.name}</span>
                  <ChevronRight size={15} />
                </Button>
              )}
            </footer>
          </div>
        </article>
      </div>

      <Drawer
        open={mobileTocOpen}
        onClose={() => setMobileTocOpen(false)}
        title="Mục lục Thư viện SQL"
        subtitle={`${patterns.length} mẫu cú pháp MySQL 8.4`}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          {renderSidebarControls()}
          {renderSidebarList()}
        </div>
      </Drawer>
    </div>
  );
}
