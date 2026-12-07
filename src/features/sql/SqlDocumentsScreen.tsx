import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Columns2, Printer, Rows3 } from 'lucide-react';
import type { SqlOpenBookPattern } from '@/types/spec';
import { SqlHighlighted } from '@/components/ui/CodeExample';
import { getSqlDocumentGroups, selectSqlDocumentPatterns } from '@/lib/sqlDocuments';
import { paginateSqlDocuments, type PaginatedCardItem } from '@/lib/sqlDocumentPagination';

type A4ZoomMode = 'fit' | '85' | '100';

const A4_SHEET_WIDTH_PX = 794;
const A4_DEFAULT_HEIGHT_PX = 1122;

function ScaledA4Sheet({ scale, children }: { scale: number; children: ReactNode }) {
  const transformWrapRef = useRef<HTMLDivElement | null>(null);
  const [sheetHeight, setSheetHeight] = useState<number>(A4_DEFAULT_HEIGHT_PX);

  useEffect(() => {
    const sheetEl = transformWrapRef.current?.firstElementChild as HTMLElement | null;
    if (!sheetEl) return;
    const measureHeight = () => {
      const h = sheetEl.offsetHeight;
      if (h > 0) setSheetHeight(h);
    };
    measureHeight();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measureHeight);
    observer.observe(sheetEl);
    return () => observer.disconnect();
  }, [children, scale]);

  const scaled = scale < 0.999;
  const frameStyle: CSSProperties | undefined = scaled
    ? {
        width: `${Math.round(A4_SHEET_WIDTH_PX * scale)}px`,
        height: `${Math.round(sheetHeight * scale)}px`,
      }
    : undefined;
  const transformStyle: CSSProperties | undefined = scaled
    ? {
        transform: `scale(${scale})`,
        transformOrigin: 'top left',
      }
    : undefined;

  return (
    <div className="sql-doc-a4-frame" style={frameStyle}>
      <div ref={transformWrapRef} className="sql-doc-a4-sheet-transform" style={transformStyle}>
        {children}
      </div>
    </div>
  );
}

export function SqlDocumentsScreen({ patterns }: { patterns: SqlOpenBookPattern[] }) {
  const groups = useMemo(() => getSqlDocumentGroups(patterns), [patterns]);
  const [mode, setMode] = useState<'quick' | 'handbook'>('quick');
  const [viewLayout, setViewLayout] = useState<'screen' | 'a4'>('screen');
  const [a4ZoomMode, setA4ZoomMode] = useState<A4ZoomMode>('fit');
  const [stageWidth, setStageWidth] = useState<number>(A4_SHEET_WIDTH_PX + 24);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [printColumns, setPrintColumns] = useState<1 | 2>(1);
  const [breakPerGroup, setBreakPerGroup] = useState<boolean>(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(groups.map((group) => group.name)));
  const lessons = useMemo(() => selectSqlDocumentPatterns(patterns, selected), [patterns, selected]);
  const activeGroups = groups.filter((group) => selected.has(group.name));
  const effectivePrintColumns: 1 | 2 = mode === 'quick' ? printColumns : 1;

  useEffect(() => {
    if (viewLayout !== 'a4') return;
    const stageEl = stageRef.current;
    if (!stageEl) return;
    const measureStage = () => {
      const measured = stageEl.clientWidth;
      if (measured > 0) setStageWidth(measured);
    };
    measureStage();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measureStage);
    observer.observe(stageEl);
    return () => observer.disconnect();
  }, [viewLayout]);

  const a4Scale =
    a4ZoomMode === 'fit'
      ? Math.min(1, Math.max(0.42, (stageWidth - 20) / A4_SHEET_WIDTH_PX))
      : a4ZoomMode === '85'
        ? 0.85
        : 1;

  const paginatedPages = useMemo(
    () =>
      paginateSqlDocuments({
        groups: activeGroups,
        mode,
        columns: effectivePrintColumns,
        breakPerGroup,
      }),
    [activeGroups, mode, effectivePrintColumns, breakPerGroup],
  );

  const handleModeChange = (nextMode: 'quick' | 'handbook') => {
    setMode(nextMode);
    setBreakPerGroup(nextMode === 'handbook');
  };

  const toggleGroup = (name: string) => setSelected((current) => {
    const next = new Set(current);
    if (next.has(name)) next.delete(name); else next.add(name);
    return next;
  });

  const selectAllGroups = () => setSelected(new Set(groups.map((group) => group.name)));
  const clearAllGroups = () => setSelected(new Set());

  const renderLesson = (lesson: SqlOpenBookPattern) => (
    <section
      className={`sql-document-lesson ${mode === 'handbook' ? 'sql-document-lesson--long' : ''}`.trim()}
      key={lesson.id}
    >
      <h3>{lesson.name}</h3>
      {mode === 'quick' ? (
        <>
          <p><b>Nhận diện:</b> {(lesson.recognitionKeywords ?? lesson.lookupKeywords).join(' · ')}</p>
          <pre className="font-mono"><SqlHighlighted value={lesson.template} /></pre>
          {lesson.commonMistakes?.length ? <p><b>Tránh:</b> {lesson.commonMistakes.join(' ')}</p> : null}
        </>
      ) : (
        <>
          {lesson.description && <p>{lesson.description}</p>}
          <p><b>Khi dùng:</b> {lesson.whenToUse}</p>
          <p><b>Từ khóa:</b> {(lesson.recognitionKeywords ?? lesson.lookupKeywords).join(' · ')}</p>
          <h4>Cú pháp tổng quát</h4>
          <pre className="font-mono"><SqlHighlighted value={lesson.template} /></pre>
          {lesson.syntaxExplanation && <p><b>Giải thích cú pháp:</b> {lesson.syntaxExplanation}</p>}
          {lesson.exampleContext && <p><b>Ngữ cảnh:</b> {lesson.exampleContext}</p>}
          {lesson.exampleSql && (
            <>
              <h4>Ví dụ SQL</h4>
              <pre className="font-mono"><SqlHighlighted value={lesson.exampleSql} /></pre>
            </>
          )}
          {lesson.exampleExplanation && <p>{lesson.exampleExplanation}</p>}
          {lesson.expectedResult && <p><b>Kết quả minh họa:</b> {lesson.expectedResult}</p>}
          {lesson.explanation && <p><b>Hướng dẫn:</b> {lesson.explanation}</p>}
          {lesson.commonMistakes?.length ? <><h4>Lỗi thường gặp</h4><ul>{lesson.commonMistakes.map((mistake) => <li key={mistake}>{mistake}</li>)}</ul></> : null}
        </>
      )}
    </section>
  );

  const renderPaginatedItem = (item: PaginatedCardItem) => {
    if (item.kind === 'group_heading') {
      return (
        <h2 key={`heading-${item.groupIndex}-${item.groupName}`} className="sql-doc-a4-group-heading">
          {item.groupName}
        </h2>
      );
    }
    return renderLesson(item.lesson);
  };

  return (
    <div className="sql-documents-page">
      <header className="sql-documents-controls">
        <div>
          <p className="sql-library-eyebrow">TÀI LIỆU ÔN THI</p>
          <h1>Tài liệu SQL</h1>
          <p>Chọn nhóm kiến thức để đọc thoải mái trên màn hình (1 cột rõ ràng) hoặc xem trước &amp; in khổ A4.</p>
        </div>
        <div className="sql-documents-actions">
          <label>
            Loại tài liệu
            <select value={mode} onChange={(e) => handleModeChange(e.target.value as 'quick' | 'handbook')}>
              <option value="quick">SQL Quick Reference</option>
              <option value="handbook">SQL Open-book Handbook</option>
            </select>
          </label>
          <div role="group" aria-label="Chế độ hiển thị" className="sql-documents-segmented">
            <button
              type="button"
              aria-pressed={viewLayout === 'screen'}
              onClick={() => setViewLayout('screen')}
              className={viewLayout === 'screen' ? 'is-active' : undefined}
            >
              Đọc trên màn hình
            </button>
            <button
              type="button"
              aria-pressed={viewLayout === 'a4'}
              onClick={() => setViewLayout('a4')}
              className={viewLayout === 'a4' ? 'is-active' : undefined}
            >
              Xem trước bản in A4
            </button>
          </div>
          {mode === 'quick' && (
            <div role="group" aria-label="Bố cục cột bản in" className="sql-documents-segmented">
              <button
                type="button"
                aria-pressed={printColumns === 1}
                onClick={() => setPrintColumns(1)}
                className={printColumns === 1 ? 'is-active' : undefined}
                title="Hiển thị 1 cột đọc thẳng từ trên xuống"
              >
                <Rows3 size={15} aria-hidden="true" />
                <span>In 1 cột</span>
              </button>
              <button
                type="button"
                aria-pressed={printColumns === 2}
                onClick={() => setPrintColumns(2)}
                className={printColumns === 2 ? 'is-active' : undefined}
                title="Xếp 2 cột gọn theo hàng ngang khi xem trước / in A4"
              >
                <Columns2 size={15} aria-hidden="true" />
                <span>In 2 cột gọn</span>
              </button>
            </div>
          )}
          <label className="sql-documents-break-toggle">
            <input
              type="checkbox"
              checked={breakPerGroup}
              onChange={(e) => setBreakPerGroup(e.target.checked)}
            />
            <span>Ngắt trang theo nhóm khi in</span>
          </label>
          <button type="button" disabled={!lessons.length} onClick={() => window.print()}>
            <Printer size={16} aria-hidden="true" />
            <span>In / Lưu PDF</span>
          </button>
        </div>
        <fieldset className="sql-document-groups">
          <legend>Nhóm kiến thức · {lessons.length} / {patterns.length} bài được chọn</legend>
          <div className="sql-document-groups__bulk">
            <button type="button" onClick={selectAllGroups} disabled={selected.size === groups.length}>
              Chọn tất cả
            </button>
            <button type="button" onClick={clearAllGroups} disabled={selected.size === 0}>
              Bỏ chọn hết
            </button>
          </div>
          <div className="sql-document-groups__checks">
            {groups.map((group) => (
              <label key={group.name}>
                <input
                  type="checkbox"
                  checked={selected.has(group.name)}
                  onChange={() => toggleGroup(group.name)}
                />
                {group.name} <small>{group.items.length}</small>
              </label>
            ))}
          </div>
        </fieldset>
        {!lessons.length && (
          <p className="sql-document-empty" role="status">
            Chọn ít nhất một nhóm kiến thức để xem trước và in tài liệu.
          </p>
        )}
      </header>
      {viewLayout === 'screen' && (
        <article
          className={`sql-documents-screen-only sql-documents-print sql-documents-print--${mode} sql-documents-print--screen`.trim()}
          aria-label="Tài liệu SQL chế độ đọc màn hình"
        >
          <header className="sql-document-cover">
            <p>DB STUDIO · MYSQL 8.4</p>
            <h1>{mode === 'quick' ? 'SQL Quick Reference' : 'SQL Open-book Handbook'}</h1>
            <p>{lessons.length} bài học · Tài liệu tra cứu cá nhân</p>
          </header>
          {activeGroups.length > 1 && (
            <nav className="sql-document-jump-bar no-print" aria-label="Chuyển nhanh theo nhóm SQL">
              {activeGroups.map((group, idx) => (
                <button
                  key={group.name}
                  type="button"
                  className="library-toc-chip"
                  onClick={() => document.getElementById(`sql-doc-group-${idx}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                >
                  {group.name} ({group.items.length})
                </button>
              ))}
            </nav>
          )}
          {mode === 'handbook' && (
            <nav className="sql-document-toc">
              <h2>Mục lục theo nhóm</h2>
              {activeGroups.map((g) => (
                <p key={g.name}>{g.name} <span>{g.items.length} bài</span></p>
              ))}
            </nav>
          )}
          {activeGroups.map((group, idx) => (
            <section
              key={group.name}
              id={`sql-doc-group-${idx}`}
              className="sql-document-group"
            >
              <h2>{group.name}</h2>
              <div className="sql-document-cards sql-document-cards--1">
                {lessons
                  .filter((lesson) => (lesson.group ?? lesson.category) === group.name)
                  .map(renderLesson)}
              </div>
            </section>
          ))}
          <footer className="sql-document-footer">
            Tham khảo cú pháp MySQL 8.4 · Kiểm tra quy định tài liệu của kỳ thi trước khi sử dụng.
          </footer>
        </article>
      )}

      <div
        className={`sql-documents-a4-deck ${viewLayout === 'screen' ? 'sql-documents-a4-deck--print-only' : ''}`.trim()}
        aria-label="Xem trước tài liệu A4"
      >
        {viewLayout === 'a4' && paginatedPages.length > 0 && (
          <div className="sql-doc-a4-summary no-print">
            <span>
              Bản xem trước A4 · <strong>{paginatedPages.length} trang</strong> ·{' '}
              {effectivePrintColumns === 2 ? '2 cột (trái trước → phải sau)' : '1 cột'}
              {a4Scale < 0.999 ? ` · Tỷ lệ ${Math.round(a4Scale * 100)}%` : ''}
            </span>
            <div className="sql-doc-a4-zoom" role="group" aria-label="Tỷ lệ xem trước A4">
              <button
                type="button"
                aria-pressed={a4ZoomMode === 'fit'}
                className={a4ZoomMode === 'fit' ? 'is-active' : undefined}
                onClick={() => setA4ZoomMode('fit')}
              >
                Vừa khung
              </button>
              <button
                type="button"
                aria-pressed={a4ZoomMode === '85'}
                className={a4ZoomMode === '85' ? 'is-active' : undefined}
                onClick={() => setA4ZoomMode('85')}
              >
                85%
              </button>
              <button
                type="button"
                aria-pressed={a4ZoomMode === '100'}
                className={a4ZoomMode === '100' ? 'is-active' : undefined}
                onClick={() => setA4ZoomMode('100')}
              >
                100%
              </button>
            </div>
            <span>Khổ A4 dọc · Lề 10mm</span>
          </div>
        )}

        <div ref={stageRef} className="sql-doc-a4-stage">
          {paginatedPages.map((page) => (
            <ScaledA4Sheet key={page.pageNumber} scale={viewLayout === 'a4' ? a4Scale : 1}>
              <section
                className={`sql-doc-a4-sheet sql-documents-print--${mode} sql-documents-print--a4`.trim()}
                data-page-number={page.pageNumber}
                aria-label={`Trang A4 ${page.pageNumber} / ${page.totalPages}`}
              >
                <div className="sql-doc-a4-sheet__body">
                  {page.hasCover && (
                    <header className="sql-document-cover">
                      <p>DB STUDIO · MYSQL 8.4</p>
                      <h1>{mode === 'quick' ? 'SQL Quick Reference' : 'SQL Open-book Handbook'}</h1>
                      <p>{lessons.length} bài học · Tài liệu tra cứu cá nhân</p>
                    </header>
                  )}
                  {page.hasToc && (
                    <nav className="sql-document-toc">
                      <h2>Mục lục theo nhóm</h2>
                      {activeGroups.map((g) => (
                        <p key={g.name}>{g.name} <span>{g.items.length} bài</span></p>
                      ))}
                    </nav>
                  )}
                  <div className={`sql-doc-a4-columns sql-doc-a4-columns--${page.columns}`}>
                    <div className="sql-doc-a4-col" data-col="left">
                      {page.leftColumn.map(renderPaginatedItem)}
                    </div>
                    {page.columns === 2 && (
                      <div className="sql-doc-a4-col" data-col="right">
                        {page.rightColumn.map(renderPaginatedItem)}
                      </div>
                    )}
                  </div>
                </div>
                <footer className="sql-doc-a4-footer">
                  <span>DB Studio · MySQL 8.4 · Kiểm tra quy định tài liệu trước khi sử dụng</span>
                  <span className="font-mono">Trang {page.pageNumber} / {page.totalPages}</span>
                </footer>
              </section>
            </ScaledA4Sheet>
          ))}
        </div>
      </div>
    </div>
  );
}
