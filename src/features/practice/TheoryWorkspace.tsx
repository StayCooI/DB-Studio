import { useEffect, useState } from 'react';
import {
  Bookmark,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  RotateCcw,
} from 'lucide-react';
import type {
  Chapter4Question,
  FD,
  KnowledgeArticle,
  QuestionDraft,
} from '@/types/spec';
import {
  applyDraftCheckResult,
  gradeDemoQuestion,
  updateDraftAnswerInput,
} from '@/lib/demoGrader';
import { Button } from '@/components/ui/Button';
import { Input, Select, Textarea } from '@/components/ui/FormControls';
import {
  FeedbackMessage,
  QuestionNavigation,
  SourceLabel,
  StatusIndicator,
} from '@/components/ui/FeedbackAndNav';
import { KatexFormula, MathText } from '@/components/ui/MathText';
import { Dialog } from '@/components/ui/Overlay';
import { ResizablePanels } from '@/components/ui/ResizablePanels';
import { Tabs } from '@/components/ui/Tabs';
import { ProgressiveHints } from './ProgressiveHints';
import { KnowledgeDrawer } from './KnowledgeDrawer';

interface TheoryWorkspaceProps {
  questions: Chapter4Question[];
  knowledgeArticles: KnowledgeArticle[];
  activeQuestionId: string;
  onSelectQuestion: (id: string) => void;
  drafts: Record<string, QuestionDraft>;
  onUpdateDraft: (draft: QuestionDraft) => void;
  onOpenFullLesson: (articleId: string) => void;
  examMode?: boolean;
  collectionFilter?: {
    value: string;
    options: { value: string; label: string }[];
    onChange: (value: string) => void;
  };
}

const TYPE_LABELS: Record<Chapter4Question['type'], string> = {
  attribute_closure: 'Tính bao đóng',
  closure_cardinality_order: 'So sánh lực lượng bao đóng',
  candidate_key: 'Tìm một khóa tối thiểu',
  candidate_keys: 'Tìm tất cả khóa ứng viên',
  fd_equivalence: 'Tương đương tập PTH',
  minimal_cover: 'Phủ tối thiểu',
  fd_projection: 'Hình chiếu PTH',
  normal_form: 'Xác định dạng chuẩn',
  lossless_join: 'Bảo toàn thông tin (Chase)',
  dependency_preservation: 'Bảo toàn tập PTH',
  decomposition: 'Phân rã chuẩn hóa',
  worked_solution: 'Tự luận & Rubric',
  single_choice: 'Trắc nghiệm',
  multiple_choice: 'Chọn nhiều đáp án',
};

function buildInitialChaseTable(
  attributes: string[],
  decomposition: string[][],
): { caption: string; columns: string[]; rows: string[][] } {
  const columns = ['Lược đồ', ...attributes];
  const rows = decomposition.map((sub, rIdx) => {
    const subSet = new Set(sub);
    const cells = attributes.map((attr, cIdx) =>
      subSet.has(attr) ? `a${cIdx + 1}` : `b${rIdx + 1}${cIdx + 1}`,
    );
    return [`R${rIdx + 1}(${sub.join('')})`, ...cells];
  });
  return {
    caption: 'Bảng khởi tạo Thuật toán 5 (a_j / b_ij)',
    columns,
    rows,
  };
}

function getChaseTableData(question: Chapter4Question) {
  if (question.type !== 'lossless_join') return null;
  if (question.sampleTableData) return question.sampleTableData;
  if (question.method === 'chase_algorithm_5') {
    return buildInitialChaseTable(question.relation.attributes, question.decomposition);
  }
  return null;
}

function createDefaultDraft(question: Chapter4Question): QuestionDraft {
  const tableData = getChaseTableData(question);
  return {
    questionId: question.id,
    answerInput: '',
    scratchpad: '',
    chaseGrid: tableData ? tableData.rows.map((r) => r.slice(1)) : undefined,
    selfCheckedRubricIds: [],
    revealedHintLevel: 0,
    collapsedHints: { 1: false, 2: false, 3: false },
    bookmarked: false,
    updatedAt: Date.now(),
  };
}

function formatFdLatex(fds: FD[]): string {
  return fds.map((fd) => `${fd.lhs.join('')} \\to ${fd.rhs.join('')}`).join(',\\; ');
}

function parseSelectedAttrTokens(answerInput: string): string[] {
  return answerInput
    .replace(/[{}()\s]/g, '')
    .split(',')
    .filter(Boolean)
    .map((s) => s.toUpperCase());
}

export function TheoryWorkspace({
  questions,
  knowledgeArticles,
  activeQuestionId,
  onSelectQuestion,
  drafts,
  onUpdateDraft,
  onOpenFullLesson,
  examMode = false,
  collectionFilter,
}: TheoryWorkspaceProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [chaseExpanded, setChaseExpanded] = useState(false);
  const [mobileTab, setMobileTab] = useState<'prompt' | 'answer' | 'hints'>('prompt');
  const [isMobileStack, setIsMobileStack] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 960 : false,
  );

  useEffect(() => {
    const onResize = () => setIsMobileStack(window.innerWidth <= 960);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const activeIndex = Math.max(
    0,
    questions.findIndex((q) => q.id === activeQuestionId),
  );
  const question = questions[activeIndex] ?? questions[0];
  const draft = drafts[question.id] ?? createDefaultDraft(question);
  const chaseTableData = getChaseTableData(question);

  const linkedKnowledge =
    knowledgeArticles.find((a) => question.relatedKnowledgeIds.includes(a.id)) ??
    knowledgeArticles[0] ??
    null;

  const patchDraft = (patch: Partial<QuestionDraft>) => {
    onUpdateDraft({
      ...draft,
      ...patch,
      updatedAt: Date.now(),
    });
  };

  const handleAnswerChange = (nextAnswerInput: string) => {
    onUpdateDraft(updateDraftAnswerInput(draft, nextAnswerInput));
  };

  const handleCheckAnswer = () => {
    const res = gradeDemoQuestion(question, draft.answerInput, {
      selfCheckedRubricIds: draft.selfCheckedRubricIds,
    });
    onUpdateDraft(applyDraftCheckResult(draft, draft.answerInput, res));
  };

  const handleToggleAttrChip = (attr: string) => {
    const current = parseSelectedAttrTokens(draft.answerInput);
    const upperAttr = attr.toUpperCase();
    const exists = current.includes(upperAttr);
    const next = exists
      ? current.filter((a) => a !== upperAttr)
      : [...current, upperAttr].sort();
    handleAnswerChange(next.join(', '));
  };

  const handleToggleMultiChoice = (optId: string) => {
    const current = draft.answerInput
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const next = current.includes(optId)
      ? current.filter((id) => id !== optId)
      : [...current, optId];
    handleAnswerChange(next.join(', '));
  };

  const handleToggleRubricItem = (rubricId: string) => {
    const current = draft.selfCheckedRubricIds ?? [];
    const next = current.includes(rubricId)
      ? current.filter((id) => id !== rubricId)
      : [...current, rubricId];
    patchDraft({ selfCheckedRubricIds: next });
  };

  const handleChaseCellChange = (rowIdx: number, colIdx: number, val: string) => {
    const fallbackGrid = chaseTableData ? chaseTableData.rows.map((r) => r.slice(1)) : [];
    const grid = draft.chaseGrid ?? fallbackGrid;
    const nextGrid = grid.map((row, r) =>
      r === rowIdx ? row.map((cell, c) => (c === colIdx ? val : cell)) : row,
    );
    patchDraft({ chaseGrid: nextGrid });
  };

  const handleResetChaseGrid = () => {
    if (!chaseTableData) return;
    patchDraft({
      chaseGrid: chaseTableData.rows.map((r) => r.slice(1)),
    });
  };

  const navItems = questions.map((q, idx) => ({
    id: q.id,
    shortLabel: `C${idx + 1}`,
    title: q.title,
    status: drafts[q.id]?.lastCheckStatus,
    bookmarked: drafts[q.id]?.bookmarked,
  }));

  const relation =
    question.type === 'minimal_cover'
      ? { attributes: question.attributes, fds: question.fds }
      : question.type === 'worked_solution'
        ? question.relation ??
          (question.attributes && question.fds
            ? { attributes: question.attributes, fds: question.fds }
            : undefined)
        : 'relation' in question
          ? question.relation
          : undefined;

  const renderChaseTable = (expandedView = false) => {
    if (question.type !== 'lossless_join' || !chaseTableData) return null;
    return (
      <div className="data-table-wrap">
        <table className="data-table chase-table chase-table-sticky">
          <thead>
            <tr>
              {chaseTableData.columns.map((col, idx) => (
                <th
                  key={`${col}-${idx}`}
                  className={idx === 0 ? 'chase-sticky-col' : undefined}
                >
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {chaseTableData.rows.map((row, rIdx) => {
              const gridRow = draft.chaseGrid?.[rIdx] ?? row.slice(1);
              return (
                <tr key={rIdx}>
                  <td
                    className="chase-sticky-col"
                    style={{ fontWeight: 500, whiteSpace: 'nowrap', fontSize: 'var(--text-xs)' }}
                  >
                    {row[0]}
                  </td>
                  {gridRow.map((val, cIdx) => {
                    const isA = val.trim().toLowerCase().startsWith('a');
                    return (
                      <td key={cIdx}>
                        <input
                          aria-label={`${expandedView ? 'Mở rộng ' : ''}Dòng ${rIdx + 1} cột ${chaseTableData.columns[cIdx + 1]}`}
                          className={`chase-cell-input ${isA ? 'chase-cell-input--a' : ''}`.trim()}
                          style={expandedView ? { minWidth: 58, fontSize: '0.8125rem' } : undefined}
                          value={val}
                          onChange={(e) => handleChaseCellChange(rIdx, cIdx, e.target.value)}
                        />
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  };

  const hintsSection = (
    <ProgressiveHints
      hints={question.hints}
      revealedLevel={draft.revealedHintLevel}
      collapsed={draft.collapsedHints}
      disabledInExam={examMode}
      onRevealNext={() => {
        const next = Math.min(3, draft.revealedHintLevel + 1) as 0 | 1 | 2 | 3;
        patchDraft({
          revealedHintLevel: next,
          collapsedHints: { ...draft.collapsedHints, [next]: false },
        });
      }}
      onToggleCollapse={(level) =>
        patchDraft({
          collapsedHints: {
            ...draft.collapsedHints,
            [level]: !draft.collapsedHints[level],
          },
        })
      }
    />
  );

  const hasStaleNotice =
    !draft.lastCheckStatus &&
    Boolean(draft.previousCheck) &&
    draft.answerInput !== draft.previousCheck?.answerInput;

  const leftPane = (
    <article className="workspace-pane workspace-pane-narrow">
      {collectionFilter && !examMode && (
        <div style={{ marginBottom: '0.25rem' }}>
          <Select
            id="ch4-collection-select"
            label="Bộ đề / nguồn câu hỏi Chương 4"
            value={collectionFilter.value}
            options={collectionFilter.options}
            onChange={(e) => collectionFilter.onChange(e.target.value)}
          />
        </div>
      )}

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.5rem',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
          <SourceLabel source={question.source} />
          <StatusIndicator tone="info" label={TYPE_LABELS[question.type]} dot={false} />
          {question.officialPoints != null && (
            <StatusIndicator tone="neutral" label={`${question.officialPoints} điểm`} dot={false} />
          )}
        </div>
        {!examMode && (
          <Button
            variant={drawerOpen ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => setDrawerOpen((v) => !v)}
          >
            <BookOpen size={14} />
            <span>{drawerOpen ? 'Ẩn kiến thức' : 'Xem lại kiến thức'}</span>
          </Button>
        )}
      </div>

      <div>
        <h2>
          Câu {activeIndex + 1}: {question.title}
        </h2>
      </div>

      <MathText text={question.prompt} />

      {relation && (
        <section className="section-block" aria-label="Lược đồ và phụ thuộc hàm">
          <div className="section-label">Dữ kiện lược đồ quan hệ</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            <div>
              <KatexFormula latex={`U = \\{${relation.attributes.join(', ')}\\}`} />
            </div>
            <div>
              <KatexFormula latex={`F = \\{${formatFdLatex(relation.fds)}\\}`} />
            </div>
            {question.type === 'closure_cardinality_order' && (
              <div>
                <KatexFormula
                  latex={question.sets
                    .map((s) => `${s.label} = (${s.attributes.join('')})^+`)
                    .join(',\\; ')}
                />
              </div>
            )}
            {question.type === 'fd_projection' && (
              <div>
                <KatexFormula latex={`S = \\{${question.subSchema.join(', ')}\\}`} />
              </div>
            )}
            {question.type === 'normal_form' && question.declaredPrimaryKey && (
              <div>
                <KatexFormula
                  latex={`\\text{Khóa chính chỉ định: } ${question.declaredPrimaryKey.join('')}`}
                />
              </div>
            )}
            {(question.type === 'lossless_join' || question.type === 'dependency_preservation') && (
              <div>
                <KatexFormula
                  latex={`\\rho = (${question.decomposition
                    .map((sub, i) => `R_${i + 1}(${sub.join(', ')})`)
                    .join(',\\; ')})`}
                />
              </div>
            )}
          </div>
        </section>
      )}

      {question.type === 'fd_equivalence' && (
        <section className="section-block" aria-label="Hai tập phụ thuộc hàm">
          <div className="section-label">Dữ kiện hai tập phụ thuộc hàm</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            <div>
              <KatexFormula latex={`U = \\{${question.attributes.join(', ')}\\}`} />
            </div>
            <div>
              <KatexFormula latex={`F = \\{${formatFdLatex(question.fdsA)}\\}`} />
            </div>
            <div>
              <KatexFormula latex={`G = \\{${formatFdLatex(question.fdsB)}\\}`} />
            </div>
          </div>
        </section>
      )}

      {question.type === 'lossless_join' && chaseTableData && (
        <section aria-label="Bảng dữ liệu khởi tạo">
          {chaseTableData.caption && (
            <div className="section-label">{chaseTableData.caption}</div>
          )}
          <div className="data-table-wrap">
            <table className="data-table chase-table chase-table-sticky">
              <thead>
                <tr>
                  {chaseTableData.columns.map((col, idx) => (
                    <th key={`${col}-${idx}`} className={idx === 0 ? 'chase-sticky-col' : undefined}>
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {chaseTableData.rows.map((row, idx) => (
                  <tr key={idx}>
                    {row.map((cell, cIdx) => (
                      <td
                        key={cIdx}
                        className={`${cIdx === 0 ? 'chase-sticky-col' : 'font-mono'}`}
                        style={{ fontWeight: cIdx === 0 ? 500 : 400, whiteSpace: 'nowrap' }}
                      >
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {!isMobileStack && hintsSection}
    </article>
  );

  const selectedClosureTokens = parseSelectedAttrTokens(draft.answerInput);

  const hasAutoCheckRubric =
    question.type === 'worked_solution' &&
    question.rubric.some((r) => Boolean(r.autoCheckType));
  const isPureManualReview =
    question.type === 'worked_solution' && !hasAutoCheckRubric;
  const hasHybridManualReview =
    Boolean(question.manualReviewNote) || hasAutoCheckRubric;

  const rightPane = (
    <section className="workspace-right-wrap" aria-label="Khu vực làm bài">
      <div className="workspace-right-body">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.5rem',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 600, fontSize: 'var(--text-sm)' }}>
              Không gian trả lời
            </span>
            <StatusIndicator
              tone={isPureManualReview || hasHybridManualReview ? 'warning' : 'info'}
              label={
                isPureManualReview
                  ? 'Tự luận — Manual review'
                  : hasHybridManualReview
                    ? 'Chấm kết quả cuối + Manual review'
                    : question.source.isSynthetic && !question.source.derivedFrom
                      ? 'Mẫu minh họa — FD Engine'
                      : 'Chấm tự động — FD Engine'
              }
              dot={false}
            />
          </div>
          <Button
            variant={draft.bookmarked ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => patchDraft({ bookmarked: !draft.bookmarked })}
            aria-pressed={draft.bookmarked}
          >
            <Bookmark size={14} />
            <span>{draft.bookmarked ? 'Đã đánh dấu ôn lại' : 'Đánh dấu ôn lại'}</span>
          </Button>
        </div>

        {question.type === 'attribute_closure' && (
          <div
            className="section-block answer-focus-box"
            style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}
          >
            <div className="section-label">Chọn nhanh thuộc tính hoặc nhập trực tiếp</div>
            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
              {question.relation.attributes.map((attr) => {
                const selected = selectedClosureTokens.includes(attr.toUpperCase());
                return (
                  <Button
                    key={attr}
                    variant={selected ? 'primary' : 'secondary'}
                    size="sm"
                    onClick={() => handleToggleAttrChip(attr)}
                  >
                    <span className="font-mono">{attr}</span>
                  </Button>
                );
              })}
            </div>
            <Input
              id="answer-closure"
              label="Đáp án bao đóng X⁺"
              mono
              placeholder="Ví dụ: B, D, G"
              value={draft.answerInput}
              onChange={(e) => handleAnswerChange(e.target.value)}
            />
          </div>
        )}

        {question.type === 'closure_cardinality_order' && (
          <div
            className="section-block answer-focus-box"
            style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}
          >
            <Input
              id="answer-order"
              label={`Thứ tự các tập (${question.order === 'desc' ? 'giảm dần' : 'tăng dần'})`}
              mono
              hint="Nhập theo thứ tự nhãn cách nhau bởi dấu phẩy hoặc dấu >/<. Ví dụ: V3, V2, V4, V1"
              placeholder="Ví dụ: V3, V2, V4, V1"
              value={draft.answerInput}
              onChange={(e) => handleAnswerChange(e.target.value)}
            />
          </div>
        )}

        {question.type === 'candidate_key' && (
          <div
            className="section-block answer-focus-box"
            style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}
          >
            <Input
              id="answer-single-key"
              label="Một khóa tối thiểu của R"
              mono
              hint="Nhập tập thuộc tính của 1 khóa tối thiểu. Ví dụ: BDE hoặc B, D, E (thuộc tính đa ký tự cách nhau dấu phẩy)"
              placeholder="Ví dụ: BDE"
              value={draft.answerInput}
              onChange={(e) => handleAnswerChange(e.target.value)}
            />
          </div>
        )}

        {question.type === 'candidate_keys' && (
          <div
            className="section-block answer-focus-box"
            style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}
          >
            <Input
              id="answer-keys"
              label="Danh sách khóa ứng viên"
              mono
              hint="Ngăn cách các khóa bằng dấu phẩy. Ví dụ: AB, AC"
              placeholder="Nhập các khóa ứng viên..."
              value={draft.answerInput}
              onChange={(e) => handleAnswerChange(e.target.value)}
            />
          </div>
        )}

        {question.type === 'fd_equivalence' && (
          <div
            className="section-block answer-focus-box"
            style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}
          >
            <div className="section-label">Chọn kết luận tương đương</div>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <Button
                variant={draft.answerInput === 'Tương đương' ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => handleAnswerChange('Tương đương')}
              >
                Tương đương (F ≡ G)
              </Button>
              <Button
                variant={draft.answerInput === 'Không tương đương' ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => handleAnswerChange('Không tương đương')}
              >
                Không tương đương (F ≢ G)
              </Button>
            </div>
            <Input
              id="answer-equiv"
              label="Hoặc nhập trực tiếp (Tương đương / Không tương đương)"
              value={draft.answerInput}
              onChange={(e) => handleAnswerChange(e.target.value)}
            />
          </div>
        )}

        {(question.type === 'minimal_cover' || question.type === 'fd_projection') && (
          <div
            className="section-block answer-focus-box"
            style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}
          >
            <Textarea
              id="answer-fc"
              label={
                question.type === 'minimal_cover'
                  ? 'Phủ tối thiểu Fc'
                  : `Hình chiếu phụ thuộc hàm lên S(${question.subSchema.join('')})`
              }
              mono
              rows={4}
              hint="Nhập mỗi phụ thuộc hàm dạng A -> B, cách nhau bằng xuống dòng hoặc dấu ';'"
              placeholder={'A -> E\nA -> H'}
              value={draft.answerInput}
              onChange={(e) => handleAnswerChange(e.target.value)}
            />
          </div>
        )}

        {question.type === 'normal_form' && (
          <div
            className="section-block answer-focus-box"
            style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}
          >
            <div className="section-label">Chọn dạng chuẩn cao nhất</div>
            <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
              {(['1NF', '2NF', '3NF', 'BCNF'] as const).map((nf) => (
                <Button
                  key={nf}
                  variant={draft.answerInput.trim().toUpperCase() === nf ? 'primary' : 'secondary'}
                  size="sm"
                  onClick={() => handleAnswerChange(nf)}
                >
                  <span className="font-mono">{nf}</span>
                </Button>
              ))}
            </div>
            <Input
              id="answer-nf"
              label="Dạng chuẩn"
              mono
              placeholder="Ví dụ: 1NF, 2NF, 3NF hoặc BCNF"
              value={draft.answerInput}
              onChange={(e) => handleAnswerChange(e.target.value)}
            />
          </div>
        )}

        {question.type === 'lossless_join' && (
          <div
            className="section-block answer-focus-box"
            style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}
          >
            {chaseTableData && (
              <>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.5rem',
                    flexWrap: 'wrap',
                  }}
                >
                  <div className="section-label" style={{ marginBottom: 0 }}>
                    Bảng tương tác Thuật toán 5 (a<sub>j</sub> / b<sub>ij</sub>)
                  </div>
                  <div style={{ display: 'flex', gap: '0.35rem' }}>
                    <Button variant="secondary" size="sm" onClick={() => setChaseExpanded(true)}>
                      <Maximize2 size={13} />
                      <span>Mở rộng bảng</span>
                    </Button>
                    <Button variant="ghost" size="sm" onClick={handleResetChaseGrid}>
                      <RotateCcw size={13} />
                      <span>Đặt lại</span>
                    </Button>
                  </div>
                </div>
                {renderChaseTable(false)}
              </>
            )}

            <Input
              id="answer-chase"
              label="Kết luận cuối cùng"
              hint={
                question.rowNumberRequirement === 'all'
                  ? 'Ghi kết luận và đầy đủ các chỉ số dòng toàn a (1-based), ví dụ: "Không mất mát, dòng 1, 3"'
                  : question.rowNumberRequirement === 'none'
                    ? 'Ghi kết luận: "Không mất mát" hoặc "Mất mát" (có thể kèm số dòng toàn a)'
                    : 'Ghi kết luận và chỉ số dòng toàn a (1-based), ví dụ: "Không mất mát, dòng 2"'
              }
              placeholder="Nhập kết luận (Không mất mát / Mất mát)..."
              value={draft.answerInput}
              onChange={(e) => handleAnswerChange(e.target.value)}
            />
          </div>
        )}

        {question.type === 'dependency_preservation' && (
          <div
            className="section-block answer-focus-box"
            style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}
          >
            <div className="section-label">Chọn kết luận bảo toàn phụ thuộc hàm</div>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <Button
                variant={draft.answerInput === 'Bảo toàn' ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => handleAnswerChange('Bảo toàn')}
              >
                Bảo toàn tập PTH
              </Button>
              <Button
                variant={draft.answerInput === 'Không bảo toàn' ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => handleAnswerChange('Không bảo toàn')}
              >
                Không bảo toàn tập PTH
              </Button>
            </div>
            <Input
              id="answer-dep-pres"
              label="Kết luận"
              value={draft.answerInput}
              onChange={(e) => handleAnswerChange(e.target.value)}
            />
          </div>
        )}

        {question.type === 'decomposition' && (
          <div
            className="section-block answer-focus-box"
            style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}
          >
            <Textarea
              id="answer-decomp"
              label={`Phép tách về ${question.targetNf}`}
              mono
              rows={3}
              hint="Nhập các lược đồ con cách nhau bằng dấu ';' hoặc xuống dòng. Ví dụ: ABCDFG; CDE; ABH"
              placeholder={'ABCDFG\nCDE\nABH'}
              value={draft.answerInput}
              onChange={(e) => handleAnswerChange(e.target.value)}
            />
          </div>
        )}

        {question.type === 'worked_solution' && (
          <div
            className="section-block answer-focus-box"
            style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}
          >
            <Textarea
              id="answer-worked"
              label="Kết quả cuối cùng / phần trình bày"
              mono
              rows={4}
              hint={
                question.rubric.some((r) => Boolean(r.autoCheckType))
                  ? 'Nếu nhập kết quả cuối chuẩn (VD các PTH dạng HK -> A trên từng dòng), hệ thống sẽ tự kiểm tra tiêu chí kết quả và đối chiếu cùng rubric.'
                  : 'Nhập phần trình bày hoặc phép tách/lập luận cần đánh giá, sau đó bấm Kiểm tra và tự đối chiếu theo rubric bên dưới (manual review).'
              }
              placeholder="Nhập kết quả cuối hoặc các bước trình bày..."
              value={draft.answerInput}
              onChange={(e) => handleAnswerChange(e.target.value)}
            />
          </div>
        )}

        {question.manualReviewNote && (
          <FeedbackMessage tone="warning">
            <strong>Manual review:</strong> {question.manualReviewNote}
          </FeedbackMessage>
        )}

        {question.rubric && question.rubric.length > 0 && (
          <div
            className="section-block"
            style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}
          >
            <div className="section-label" style={{ marginBottom: 0 }}>
              Rubric tự đối chiếu cách trình bày (manual review — không phải thang điểm chính thức)
            </div>
            {question.rubric.map((item) => {
              const checked = (draft.selfCheckedRubricIds ?? []).includes(item.id);
              return (
                <label
                  key={item.id}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '0.55rem',
                    fontSize: 'var(--text-sm)',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => handleToggleRubricItem(item.id)}
                    style={{ marginTop: 4 }}
                  />
                  <span style={{ flex: 1 }}>
                    <MathText text={item.description} />
                  </span>
                </label>
              );
            })}
          </div>
        )}

        {question.type === 'single_choice' && (
          <div
            className="section-block answer-focus-box"
            style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}
          >
            <div className="section-label">Chọn một phương án đúng nhất</div>
            {question.options.map((opt, idx) => {
              const selected = draft.answerInput === opt.id;
              const letter = String.fromCharCode(65 + idx);
              return (
                <label
                  key={opt.id}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '0.65rem',
                    padding: '0.7rem 0.85rem',
                    borderRadius: 'var(--radius-md)',
                    border: `1px solid ${selected ? 'var(--accent)' : 'var(--border-default)'}`,
                    backgroundColor: selected ? 'var(--accent-tint)' : 'var(--bg-canvas)',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="radio"
                    name={`mcq-${question.id}`}
                    value={opt.id}
                    checked={selected}
                    onChange={() => handleAnswerChange(opt.id)}
                    style={{ marginTop: 4 }}
                  />
                  <span className="font-mono" style={{ fontWeight: 600, minWidth: 20 }}>
                    {letter}.
                  </span>
                  <div style={{ flex: 1 }}>
                    <MathText text={opt.text} />
                  </div>
                </label>
              );
            })}
          </div>
        )}

        {question.type === 'multiple_choice' && (
          <div
            className="section-block answer-focus-box"
            style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}
          >
            <div className="section-label">Chọn các phương án đúng</div>
            {question.options.map((opt, idx) => {
              const selectedIds = draft.answerInput.split(/[\s,;]+/).filter(Boolean);
              const selected = selectedIds.includes(opt.id);
              const letter = String.fromCharCode(65 + idx);
              return (
                <label
                  key={opt.id}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '0.65rem',
                    padding: '0.7rem 0.85rem',
                    borderRadius: 'var(--radius-md)',
                    border: `1px solid ${selected ? 'var(--accent)' : 'var(--border-default)'}`,
                    backgroundColor: selected ? 'var(--accent-tint)' : 'var(--bg-canvas)',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={selected}
                    onChange={() => handleToggleMultiChoice(opt.id)}
                    style={{ marginTop: 4 }}
                  />
                  <span className="font-mono" style={{ fontWeight: 600, minWidth: 20 }}>
                    {letter}.
                  </span>
                  <div style={{ flex: 1 }}>
                    <MathText text={opt.text} />
                  </div>
                </label>
              );
            })}
          </div>
        )}

        <Textarea
          id={`scratch-${question.id}`}
          label="Vùng nháp (tự động lưu theo từng câu)"
          mono
          rows={3}
          placeholder="Ghi các bước tính trung gian, tập TN/TĐ/TG hoặc thứ tự áp dụng phụ thuộc hàm..."
          value={draft.scratchpad}
          onChange={(e) => patchDraft({ scratchpad: e.target.value })}
        />

        {draft.lastCheckMessage && draft.lastCheckStatus && (
          <FeedbackMessage
            tone={
              draft.lastCheckStatus === 'correct'
                ? 'success'
                : draft.lastCheckStatus === 'incorrect'
                  ? 'error'
                  : 'warning'
            }
          >
            {draft.lastCheckMessage}
          </FeedbackMessage>
        )}

        {hasStaleNotice && draft.previousCheck && (
          <FeedbackMessage tone="info">
            Đáp án đã được chỉnh sửa sau lần kiểm tra trước (kết quả cũ cho{' '}
            <code className="inline-code">{draft.previousCheck.answerInput || '(trống)'}</code>{' '}
            không còn áp dụng). Bấm <strong>Kiểm tra</strong> để chấm đáp án hiện tại.
          </FeedbackMessage>
        )}
      </div>

      <div className="workspace-sticky-actions">
        <div style={{ display: 'flex', gap: '0.45rem' }}>
          <Button
            variant="secondary"
            size="sm"
            disabled={activeIndex === 0}
            onClick={() => onSelectQuestion(questions[activeIndex - 1].id)}
          >
            <ChevronLeft size={15} />
            <span>Câu trước</span>
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={activeIndex === questions.length - 1}
            onClick={() => onSelectQuestion(questions[activeIndex + 1].id)}
          >
            <span>Câu sau</span>
            <ChevronRight size={15} />
          </Button>
        </div>

        <Button variant="primary" onClick={handleCheckAnswer}>
          <Check size={15} />
          <span>Kiểm tra</span>
        </Button>
      </div>
    </section>
  );

  return (
    <div
      className="workspace-mobile-stack"
      style={{ display: 'flex', flex: 1, minHeight: 0, width: '100%' }}
    >
      <QuestionNavigation
        items={navItems}
        activeId={question.id}
        onSelect={onSelectQuestion}
      />

      {isMobileStack ? (
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
          <div className="mobile-workspace-tabs">
            <Tabs
              ariaLabel="Chuyển nhanh phần bài tập"
              activeId={mobileTab}
              onChange={setMobileTab}
              items={[
                { id: 'prompt', label: 'Đề bài' },
                { id: 'answer', label: 'Trả lời' },
                ...(!examMode ? [{ id: 'hints' as const, label: `Gợi ý (${draft.revealedHintLevel}/3)` }] : []),
              ]}
            />
          </div>
          {mobileTab === 'prompt' && leftPane}
          {mobileTab === 'answer' && rightPane}
          {mobileTab === 'hints' && !examMode && (
            <div className="workspace-pane">{hintsSection}</div>
          )}
        </div>
      ) : (
        <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex' }}>
          <div style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
            <ResizablePanels left={leftPane} right={rightPane} initialLeftPercent={45} />
          </div>
          {!examMode && (
            <KnowledgeDrawer
              open={drawerOpen}
              onClose={() => setDrawerOpen(false)}
              article={linkedKnowledge}
              onOpenFullLesson={onOpenFullLesson}
            />
          )}
        </div>
      )}

      {isMobileStack && !examMode && (
        <KnowledgeDrawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          article={linkedKnowledge}
          onOpenFullLesson={onOpenFullLesson}
        />
      )}

      <Dialog
        open={chaseExpanded}
        onClose={() => setChaseExpanded(false)}
        title="Bảng Thuật toán 5 mở rộng"
        description="Phóng rộng để thao tác bảng 8–10 thuộc tính hoặc nhiều lược đồ con."
        wide
        footer={
          <Button variant="primary" size="sm" onClick={() => setChaseExpanded(false)}>
            Xong
          </Button>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          {renderChaseTable(true)}
        </div>
      </Dialog>
    </div>
  );
}
