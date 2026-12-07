import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  BookOpen,
  Check,
  RotateCcw,
} from 'lucide-react';
import type {
  Chapter4Question,
  DraftCheckStatus,
  FD,
  KnowledgeArticle,
  QuestionDraft,
} from '@/types/spec';
import {
  applyDraftCheckResult,
  getEffectivePracticeStatus,
  gradePracticeQuestion,
  isPartialFinalOnlyQuestion,
  isPureManualReviewQuestion,
  updateDraftAnswerInput,
  type DemoGradeResult,
} from '@/lib/demoGrader';
import { Button } from '@/components/ui/Button';
import { CollapsibleScratchpad } from '@/components/ui/CollapsibleScratchpad';
import {
  FeedbackMessage,
  QuestionNavigation,
  StatusIndicator,
} from '@/components/ui/FeedbackAndNav';
import { OriginalSourcePanel } from '@/components/ui/OriginalSourcePanel';
import { KatexFormula, MathText } from '@/components/ui/MathText';
import { Dialog } from '@/components/ui/Overlay';
import { ResizablePanels } from '@/components/ui/ResizablePanels';
import { Tabs } from '@/components/ui/Tabs';
import { AnswerPaneFrame, WorkspaceActionToolbar } from '@/components/ui/WorkspaceActionToolbar';
import { RoadmapScopeBanner } from '@/components/ui/RoadmapScopeBanner';
import type { RoadmapPracticeScope } from '@/lib/roadmapScope';
import { ProgressiveHints } from './ProgressiveHints';
import { KnowledgeDrawer } from './KnowledgeDrawer';
import {
  AttributeClosureInput,
  CandidateKeyInput,
  CandidateKeysInput,
  ChaseSubscriptCell,
  ChoiceQuestionInput,
  ClosureCardinalityOrderInput,
  DecompositionStructuredInput,
  FdListStructuredInput,
  LosslessJoinInput,
  NormalFormInput,
  WorkedSolutionInput,
} from './SpecializedAnswerInputs';

interface TheoryWorkspaceProps {
  questions: Chapter4Question[];
  knowledgeArticles: KnowledgeArticle[];
  activeQuestionId: string;
  onSelectQuestion: (id: string) => void;
  drafts: Record<string, QuestionDraft>;
  onUpdateDraft: (draft: QuestionDraft) => void;
  onOpenFullLesson: (articleId: string) => void;
  onGradedAttempt?: (question: Chapter4Question, draft: QuestionDraft, result: DemoGradeResult) => void;
  examMode?: boolean;
  examAccessMode?: 'strict_exam' | 'practice_with_source';
  flaggedQuestionIds?: string[];
  onToggleFlagQuestion?: (questionId: string) => void;
  filtersHeader?: ReactNode;
  onResetFilters?: () => void;
  roadmapScope?: RoadmapPracticeScope | null;
  onClearRoadmapScope?: () => void;
}

export const CH4_TYPE_LABELS: Record<Chapter4Question['type'], string> = {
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

const DIFFICULTY_META: Record<
  'basic' | 'exam' | 'advanced',
  { label: string; tone: 'neutral' | 'info' | 'warning' }
> = {
  basic: { label: 'Cơ bản', tone: 'neutral' },
  exam: { label: 'Mức đề thi', tone: 'info' },
  advanced: { label: 'Nâng cao', tone: 'warning' },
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

export function createDefaultQuestionDraft(question: Chapter4Question): QuestionDraft {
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
  return fds.map((fd) => `{${fd.lhs.join('')} \\to ${fd.rhs.join('')}}`).join(',\\; ');
}

export function TheoryWorkspace({
  questions,
  knowledgeArticles,
  activeQuestionId,
  onSelectQuestion,
  drafts,
  onUpdateDraft,
  onOpenFullLesson,
  onGradedAttempt,
  examMode = false,
  examAccessMode = 'strict_exam',
  flaggedQuestionIds,
  onToggleFlagQuestion,
  filtersHeader,
  onResetFilters,
  roadmapScope,
  onClearRoadmapScope,
}: TheoryWorkspaceProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [chaseExpanded, setChaseExpanded] = useState(false);
  const [mobileTab, setMobileTab] = useState<'prompt' | 'answer' | 'hints'>('prompt');
  const [isMobileStack, setIsMobileStack] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 960 : false,
  );
  const leftPaneRef = useRef<HTMLDivElement>(null);
  const rightBodyRef = useRef<HTMLDivElement>(null);
  const workspaceStackRef = useRef<HTMLDivElement>(null);
  const prevQuestionIdRef = useRef<string | null>(null);

  useEffect(() => {
    const onResize = () => setIsMobileStack(window.innerWidth <= 960);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const currentActiveIndex =
    questions.length === 0
      ? -1
      : Math.max(
          0,
          questions.findIndex((q) => q.id === activeQuestionId),
        );
  const currentQuestionId =
    currentActiveIndex >= 0 ? questions[currentActiveIndex]?.id ?? null : null;

  useEffect(() => {
    if (!currentQuestionId) return;
    if (prevQuestionIdRef.current !== null && prevQuestionIdRef.current !== currentQuestionId) {
      if (leftPaneRef.current) leftPaneRef.current.scrollTop = 0;
      if (rightBodyRef.current) rightBodyRef.current.scrollTop = 0;
      if (isMobileStack && workspaceStackRef.current) {
        workspaceStackRef.current.scrollIntoView({ block: 'start', behavior: 'auto' });
      }
    }
    prevQuestionIdRef.current = currentQuestionId;
  }, [currentQuestionId, isMobileStack]);

  if (questions.length === 0) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, width: '100%' }}>
        {!examMode && filtersHeader}
        {!examMode && roadmapScope && (
          <RoadmapScopeBanner
            scope={roadmapScope}
            filteredCount={questions.length}
            onClear={() => onClearRoadmapScope?.()}
          />
        )}
        <div className="page-container" style={{ maxWidth: 680 }}>
          <div className="section-block" style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
            <h2>Không tìm thấy câu hỏi phù hợp</h2>
            <p style={{ color: 'var(--text-secondary)', fontSize: 'var(--text-sm)' }}>
              Bộ lọc hiện tại không khớp với câu hỏi nào trong ngân hàng Chương 4 đã xác minh.
              Các bài nháp của bạn vẫn được giữ nguyên.
            </p>
            {onResetFilters && (
              <div>
                <Button variant="primary" size="sm" onClick={onResetFilters}>
                  <RotateCcw size={14} />
                  <span>Đặt lại toàn bộ bộ lọc</span>
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  const activeIndex = Math.max(
    0,
    questions.findIndex((q) => q.id === activeQuestionId),
  );
  const question = questions[activeIndex] ?? questions[0];
  const draft = drafts[question.id] ?? createDefaultQuestionDraft(question);
  const chaseTableData = getChaseTableData(question);

  const dependsOnId =
    question.type === 'worked_solution' &&
    typeof question.context?.dependsOnQuestionId === 'string'
      ? question.context.dependsOnQuestionId
      : null;
  const dependentSourceInput = dependsOnId
    ? drafts[dependsOnId]?.answerInput ?? ''
    : undefined;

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
    if (examMode) return;
    const res = gradePracticeQuestion(question, draft.answerInput, {
      selfCheckedRubricIds: draft.selfCheckedRubricIds,
      tnTgTdInput: draft.tnTgTd,
      dependentSourceInput,
    });
    const nextDraft = applyDraftCheckResult(
      draft,
      draft.answerInput,
      res,
      Date.now(),
      dependentSourceInput,
    );
    onUpdateDraft(nextDraft);
    onGradedAttempt?.(question, nextDraft, res);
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

  const navItems = questions.map((q, idx) => {
    const qDraft = drafts[q.id];
    const isFlagged = examMode
      ? flaggedQuestionIds?.includes(q.id)
      : qDraft?.bookmarked;
    const effStatus = getEffectivePracticeStatus(q, qDraft);
    const navStatus: DraftCheckStatus | 'in_progress' | undefined = examMode
      ? qDraft?.answerInput.trim()
        ? 'in_progress'
        : undefined
      : effStatus === 'unstarted'
        ? undefined
        : effStatus;
    return {
      id: q.id,
      shortLabel: `C${idx + 1}`,
      title: q.title,
      status: navStatus,
      bookmarked: isFlagged,
    };
  });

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

  const isPartialFinal = isPartialFinalOnlyQuestion(question);
  const isPureManual = isPureManualReviewQuestion(question);
  const diffMeta = DIFFICULTY_META[question.difficulty ?? 'exam'];

  const renderExpandedChaseTable = () => {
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
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
                          <input
                            aria-label={`Mở rộng Dòng ${rIdx + 1} cột ${chaseTableData.columns[cIdx + 1]}`}
                            className={`chase-cell-input ${isA ? 'chase-cell-input--a' : ''}`.trim()}
                            style={{ minWidth: 58, fontSize: '0.8125rem' }}
                            value={val}
                            onChange={(e) => handleChaseCellChange(rIdx, cIdx, e.target.value)}
                          />
                          <span className="font-mono" style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
                            <ChaseSubscriptCell value={val} />
                          </span>
                        </div>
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
    !examMode &&
    !draft.lastCheckStatus &&
    Boolean(draft.previousCheck) &&
    (draft.answerInput !== draft.previousCheck?.answerInput ||
      (dependsOnId !== null && draft.dependentSourceInput !== dependentSourceInput));

  const isFlaggedInExam = examMode && flaggedQuestionIds?.includes(question.id);

  const leftPane = (
    <article className="workspace-pane workspace-pane-narrow">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.5rem',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
          <StatusIndicator tone="neutral" label={`Câu ${activeIndex + 1}/${questions.length}`} dot={false} />
          <OriginalSourcePanel
            key={question.id}
            source={question.source}
            discrepancyNote={question.discrepancyNote}
            alternateMaterialIds={question.alternateMaterialIds}
            relatedKnowledgeIds={question.relatedKnowledgeIds}
            mode={
              examMode
                ? examAccessMode === 'practice_with_source'
                  ? 'mock_exam_practice_source'
                  : 'mock_exam_active'
                : 'practice'
            }
          />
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
        <h2 className="practice-question-title">
          <MathText text={question.title} inline />
        </h2>
        <p className="practice-meta-inline">
          {CH4_TYPE_LABELS[question.type]} · {diffMeta.label}
          {question.officialPoints != null ? ` · ${question.officialPoints} điểm` : ''}
        </p>
      </div>

      <MathText text={question.prompt} />

      {relation && (
        <section className="section-block" aria-label="Lược đồ và phụ thuộc hàm">
          <div className="section-label">Dữ kiện lược đồ quan hệ</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            <div className="math-block-wrap">
              <KatexFormula latex={`U = \\{${relation.attributes.join(', ')}\\}`} />
            </div>
            <div className="math-block-wrap">
              <KatexFormula latex={`F = \\{${formatFdLatex(relation.fds)}\\}`} />
            </div>
            {question.type === 'closure_cardinality_order' && (
              <div className="math-block-wrap">
                <KatexFormula
                  latex={question.sets
                    .map((s) => `${s.label.replace(/^([A-Za-z]+)_?(\d+)$/, '$1_{$2}')} = (${s.attributes.join('')})^+`)
                    .join(',\\; ')}
                />
              </div>
            )}
            {question.type === 'fd_projection' && (
              <div className="math-block-wrap">
                <KatexFormula latex={`S = \\{${question.subSchema.join(', ')}\\}`} />
              </div>
            )}
            {question.type === 'normal_form' && question.declaredPrimaryKey && (
              <div className="math-block-wrap">
                <KatexFormula
                  latex={`\\text{Khóa chính chỉ định: } ${question.declaredPrimaryKey.join('')}`}
                />
              </div>
            )}
            {(question.type === 'lossless_join' || question.type === 'dependency_preservation') && (
              <div className="math-block-wrap">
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
            <div className="math-block-wrap">
              <KatexFormula latex={`U = \\{${question.attributes.join(', ')}\\}`} />
            </div>
            <div className="math-block-wrap">
              <KatexFormula latex={`F = \\{${formatFdLatex(question.fdsA)}\\}`} />
            </div>
            <div className="math-block-wrap">
              <KatexFormula latex={`G = \\{${formatFdLatex(question.fdsB)}\\}`} />
            </div>
          </div>
        </section>
      )}

      {!isMobileStack && hintsSection}
    </article>
  );

  const rightPane = (
    <AnswerPaneFrame
      scrollRef={rightBodyRef}
      ariaLabel="Khu vực làm bài"
      toolbar={
        <WorkspaceActionToolbar
          title="Không gian trả lời"
          statusBadge={
            <StatusIndicator
              tone={isPureManual || isPartialFinal ? 'warning' : 'info'}
              label={
                isPureManual
                  ? 'Tự luận — Manual review'
                  : isPartialFinal
                    ? 'Chấm kết quả cuối + Manual review'
                    : question.source.isSynthetic
                      ? 'Biến thể — FD Engine'
                      : 'Chấm tự động — FD Engine'
              }
              dot={false}
            />
          }
          currentIndex={activeIndex}
          totalCount={questions.length}
          onPrev={() => {
            if (activeIndex > 0) onSelectQuestion(questions[activeIndex - 1].id);
          }}
          onNext={() => {
            if (activeIndex < questions.length - 1) onSelectQuestion(questions[activeIndex + 1].id);
          }}
          prevLabel="Câu trước"
          nextLabel="Câu sau"
          toggle={
            examMode
              ? onToggleFlagQuestion
                ? {
                    variant: 'flag',
                    active: Boolean(isFlaggedInExam),
                    label: 'Đánh dấu xem lại',
                    activeLabel: 'Đã đánh dấu xem lại',
                    onToggle: () => onToggleFlagQuestion(question.id),
                  }
                : undefined
              : {
                  variant: 'bookmark',
                  active: Boolean(draft.bookmarked),
                  label: 'Đánh dấu ôn lại',
                  activeLabel: 'Đã đánh dấu ôn lại',
                  onToggle: () =>
                    patchDraft({ bookmarked: !draft.bookmarked, bookmarkedUpdatedAt: Date.now() }),
                }
          }
          saveIndicator={
            examMode ? (
              <span className="font-mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                Đã lưu tự động
              </span>
            ) : undefined
          }
          primaryAction={
            examMode
              ? undefined
              : {
                  label: 'Kiểm tra',
                  onClick: handleCheckAnswer,
                  icon: <Check size={14} />,
                }
          }
        />
      }
    >

        {question.type === 'attribute_closure' && (
          <AttributeClosureInput
            question={question}
            answerInput={draft.answerInput}
            onChange={handleAnswerChange}
          />
        )}

        {question.type === 'closure_cardinality_order' && (
          <ClosureCardinalityOrderInput
            question={question}
            answerInput={draft.answerInput}
            onChange={handleAnswerChange}
          />
        )}

        {question.type === 'candidate_key' && (
          <CandidateKeyInput
            question={question}
            answerInput={draft.answerInput}
            onChange={handleAnswerChange}
          />
        )}

        {question.type === 'candidate_keys' && (
          <CandidateKeysInput
            question={question}
            answerInput={draft.answerInput}
            tnTgTd={draft.tnTgTd}
            onChange={handleAnswerChange}
            onChangeTnTgTd={(next) => patchDraft({ tnTgTd: next })}
          />
        )}

        {question.type === 'fd_equivalence' && (
          <div className="section-block answer-focus-box" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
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
          </div>
        )}

        {question.type === 'minimal_cover' && (
          <FdListStructuredInput
            attributes={question.attributes}
            label={
              question.coverVariant === 'non_redundant'
                ? 'Phủ không dư thừa (Thuật toán 3)'
                : 'Phủ tối thiểu Fc (Thuật toán 4)'
            }
            variantBadge={
              question.coverVariant === 'non_redundant'
                ? 'Không dư thừa (không bắt buộc tách vế phải / rút gọn vế trái)'
                : 'Phủ tối thiểu (đơn vế phải, tối giản LHS, không dư PTH)'
            }
            hint="Chấp nhận mọi đáp án tương đương hợp lệ. Hỗ trợ ký hiệu -> hoặc →."
            answerInput={draft.answerInput}
            onChange={handleAnswerChange}
          />
        )}

        {question.type === 'fd_projection' && (
          <FdListStructuredInput
            attributes={question.relation.attributes}
            label={`Hình chiếu phụ thuộc hàm lên S(${question.subSchema.join('')})`}
            variantBadge={
              question.projectionMode === 'minimal_cover'
                ? 'Yêu cầu dạng phủ tối thiểu trên S'
                : 'Chấp nhận tập PTH tương đương Π_S(F)'
            }
            hint="Chỉ dùng các thuộc tính nằm trong S. Hỗ trợ ký hiệu -> hoặc →."
            answerInput={draft.answerInput}
            onChange={handleAnswerChange}
          />
        )}

        {question.type === 'normal_form' && (
          <NormalFormInput
            question={question}
            answerInput={draft.answerInput}
            onChange={handleAnswerChange}
          />
        )}

        {question.type === 'lossless_join' && (
          <LosslessJoinInput
            question={question}
            draft={draft}
            chaseTableData={chaseTableData}
            onChangeAnswer={handleAnswerChange}
            onChaseCellChange={handleChaseCellChange}
            onResetChaseGrid={handleResetChaseGrid}
            onExpandChase={() => setChaseExpanded(true)}
          />
        )}

        {question.type === 'dependency_preservation' && (
          <div className="section-block answer-focus-box" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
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
          </div>
        )}

        {question.type === 'decomposition' && (
          <DecompositionStructuredInput
            question={question}
            answerInput={draft.answerInput}
            onChange={handleAnswerChange}
          />
        )}

        {question.type === 'worked_solution' && (
          <WorkedSolutionInput
            question={question}
            draft={draft}
            dependentSourceInput={dependentSourceInput}
            onSelectDependentQuestion={
              !examMode
                ? (depId) => onSelectQuestion(depId)
                : (depId) => onSelectQuestion(depId)
            }
            onChangeAnswer={handleAnswerChange}
            onChangeScratchpad={(val) => patchDraft({ scratchpad: val })}
            onSelfAssess={(status) => patchDraft({ selfAssessmentStatus: status })}
          />
        )}

        {(question.type === 'single_choice' || question.type === 'multiple_choice') && (
          <ChoiceQuestionInput
            question={question}
            answerInput={draft.answerInput}
            onChange={handleAnswerChange}
          />
        )}

        {!examMode && question.manualReviewNote && (
          <FeedbackMessage tone="info">
            <strong>Phần cần tự đối chiếu:</strong> {question.manualReviewNote}
          </FeedbackMessage>
        )}

        {!examMode && question.rubric && question.rubric.length > 0 && (
          <div className="section-block" style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
            <div className="section-label" style={{ marginBottom: 0 }}>
              Rubric tiêu chí tự đối chiếu (không chứa đáp án)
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

            {isPartialFinal && draft.revealedHintLevel === 3 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', paddingTop: '0.35rem', borderTop: '1px solid var(--border-default)' }}>
                <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                  Tự đánh giá phần lập luận/trình bày (riêng với phần máy chấm):
                </span>
                <Button
                  variant={draft.selfAssessmentStatus === 'passed' ? 'primary' : 'secondary'}
                  size="sm"
                  onClick={() => patchDraft({ selfAssessmentStatus: 'passed' })}
                >
                  Tự đối chiếu: Đạt
                </Button>
                <Button
                  variant={draft.selfAssessmentStatus === 'needs_review' ? 'primary' : 'secondary'}
                  size="sm"
                  onClick={() => patchDraft({ selfAssessmentStatus: 'needs_review' })}
                >
                  Cần ôn lại
                </Button>
              </div>
            )}
          </div>
        )}

        {!(
          question.type === 'worked_solution' &&
          question.rubric.some((r) => r.autoCheckType === 'minimal_cover')
        ) && (
          <CollapsibleScratchpad
            id={`scratch-${question.id}`}
            label="Vùng nháp (tự động lưu theo từng câu)"
            placeholder="Ghi các bước tính trung gian, tập TN/TĐ/TG hoặc thứ tự áp dụng phụ thuộc hàm..."
            value={draft.scratchpad}
            onChange={(val) => patchDraft({ scratchpad: val })}
          />
        )}

        {!examMode && draft.lastCheckMessage && draft.lastCheckStatus && (
          <FeedbackMessage
            tone={
              draft.lastCheckStatus === 'correct' && !isPartialFinal
                ? 'success'
                : draft.lastCheckStatus === 'incorrect'
                  ? 'error'
                  : 'warning'
            }
          >
            <div>
              <MathText text={draft.lastCheckMessage} />
              {draft.selfAssessmentStatus && (
                <div style={{ marginTop: 4, fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                  Kết quả tự đánh giá:{' '}
                  <strong>
                    {draft.selfAssessmentStatus === 'passed' ? 'Đạt (tự đối chiếu)' : 'Cần ôn lại'}
                  </strong>
                </div>
              )}
            </div>
          </FeedbackMessage>
        )}

        {hasStaleNotice && draft.previousCheck && (
          <FeedbackMessage tone="info">
            Đáp án (hoặc câu phụ thuộc Q3.2) đã thay đổi sau lần kiểm tra trước — kết quả cũ cho{' '}
            <code className="inline-code">{draft.previousCheck.answerInput || '(trống)'}</code>{' '}
            đã hết hiệu lực. Bấm <strong>Kiểm tra</strong> để chấm đáp án hiện tại.
          </FeedbackMessage>
        )}
    </AnswerPaneFrame>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, width: '100%' }}>
      {!examMode && filtersHeader}
      {!examMode && roadmapScope && (
        <RoadmapScopeBanner
          scope={roadmapScope}
          filteredCount={questions.length}
          onClear={() => onClearRoadmapScope?.()}
        />
      )}
      <div
        ref={workspaceStackRef}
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
                  ...(!examMode
                    ? [{ id: 'hints' as const, label: `Gợi ý (${draft.revealedHintLevel}/3)` }]
                    : []),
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
              <ResizablePanels
                left={leftPane}
                right={rightPane}
                initialLeftPercent={45}
                storageKey="split.theory"
                leftPaneRef={leftPaneRef}
              />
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
            {renderExpandedChaseTable()}
          </div>
        </Dialog>
      </div>
    </div>
  );
}
