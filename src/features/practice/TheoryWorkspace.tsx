import { useState } from 'react';
import {
  Bookmark,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
} from 'lucide-react';
import type {
  FD,
  KnowledgeArticle,
  QuestionDraft,
  TheoryDemoQuestion,
} from '@/types/spec';
import { gradeDemoQuestion } from '@/lib/demoGrader';
import { Button } from '@/components/ui/Button';
import { Input, Textarea } from '@/components/ui/FormControls';
import {
  FeedbackMessage,
  QuestionNavigation,
  StatusIndicator,
  SourceLabel,
} from '@/components/ui/FeedbackAndNav';
import { KatexFormula, MathText } from '@/components/ui/MathText';
import { ResizablePanels } from '@/components/ui/ResizablePanels';
import { ProgressiveHints } from './ProgressiveHints';
import { KnowledgeDrawer } from './KnowledgeDrawer';

interface TheoryWorkspaceProps {
  questions: TheoryDemoQuestion[];
  knowledgeArticles: KnowledgeArticle[];
  activeQuestionId: string;
  onSelectQuestion: (id: string) => void;
  drafts: Record<string, QuestionDraft>;
  onUpdateDraft: (draft: QuestionDraft) => void;
  onOpenFullLesson: (articleId: string) => void;
  examMode?: boolean;
}

const TYPE_LABELS: Record<TheoryDemoQuestion['type'], string> = {
  attribute_closure: 'Tính bao đóng',
  candidate_keys: 'Tìm khóa ứng viên',
  minimal_cover: 'Phủ tối thiểu',
  lossless_join: 'Thuật toán 5 (Chase)',
  single_choice: 'Trắc nghiệm',
};

function createDefaultDraft(question: TheoryDemoQuestion): QuestionDraft {
  return {
    questionId: question.id,
    answerInput: '',
    scratchpad: '',
    chaseGrid:
      question.type === 'lossless_join' && question.sampleTableData
        ? question.sampleTableData.rows.map((r) => r.slice(1))
        : undefined,
    revealedHintLevel: 0,
    collapsedHints: { 1: false, 2: false, 3: false },
    bookmarked: false,
    updatedAt: Date.now(),
  };
}

function formatFdLatex(fds: FD[]): string {
  return fds
    .map((fd) => `${fd.lhs.join('')} \\to ${fd.rhs.join('')}`)
    .join(',\\; ');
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
}: TheoryWorkspaceProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);

  const activeIndex = Math.max(
    0,
    questions.findIndex((q) => q.id === activeQuestionId),
  );
  const question = questions[activeIndex] ?? questions[0];
  const draft = drafts[question.id] ?? createDefaultDraft(question);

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

  const handleCheckAnswer = () => {
    const res = gradeDemoQuestion(question, draft.answerInput);
    patchDraft({
      lastCheckStatus: res.status,
      lastCheckMessage: res.message,
    });
  };

  const handleToggleAttrChip = (attr: string) => {
    const current = draft.answerInput
      .replace(/[{}()\s]/g, '')
      .split(',')
      .filter(Boolean)
      .map((s) => s.toUpperCase());
    const exists = current.includes(attr);
    const next = exists
      ? current.filter((a) => a !== attr)
      : [...current, attr].sort();
    patchDraft({ answerInput: next.join(', ') });
  };

  const handleChaseCellChange = (rowIdx: number, colIdx: number, val: string) => {
    const fallbackGrid =
      question.type === 'lossless_join' && question.sampleTableData
        ? question.sampleTableData.rows.map((r) => r.slice(1))
        : [];
    const grid = draft.chaseGrid ?? fallbackGrid;
    const nextGrid = grid.map((row, r) =>
      r === rowIdx ? row.map((cell, c) => (c === colIdx ? val : cell)) : row,
    );
    patchDraft({ chaseGrid: nextGrid });
  };

  const handleResetChaseGrid = () => {
    if (question.type !== 'lossless_join' || !question.sampleTableData) return;
    patchDraft({
      chaseGrid: question.sampleTableData.rows.map((r) => r.slice(1)),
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
      : 'relation' in question
        ? question.relation
        : undefined;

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
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
          <SourceLabel source={question.source} />
          <StatusIndicator tone="info" label={TYPE_LABELS[question.type]} dot={false} />
        </div>
        {!examMode && (
          <Button variant="secondary" size="sm" onClick={() => setDrawerOpen(true)}>
            <BookOpen size={14} />
            <span>Xem lại kiến thức</span>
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
              <KatexFormula
                latex={`U = \\{${relation.attributes.join(', ')}\\}`}
              />
            </div>
            <div>
              <KatexFormula
                latex={`F = \\{${formatFdLatex(relation.fds)}\\}`}
              />
            </div>
            {question.type === 'lossless_join' && (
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

      {question.type === 'lossless_join' && question.sampleTableData && (
        <section aria-label="Bảng dữ liệu khởi tạo">
          {question.sampleTableData.caption && (
            <div className="section-label">{question.sampleTableData.caption}</div>
          )}
          <div className="data-table-wrap">
            <table className="data-table chase-table">
              <thead>
                <tr>
                  {question.sampleTableData.columns.map((col) => (
                    <th key={col}>{col}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {question.sampleTableData.rows.map((row, idx) => (
                  <tr key={idx}>
                    {row.map((cell, cIdx) => (
                      <td
                        key={cIdx}
                        className={cIdx > 0 ? 'font-mono' : ''}
                        style={{ fontWeight: cIdx === 0 ? 500 : 400 }}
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
    </article>
  );

  const rightPane = (
    <section className="workspace-pane" aria-label="Khu vực làm bài">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.5rem',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ fontWeight: 600, fontSize: 'var(--text-sm)' }}>
          Không gian trả lời
        </div>
        <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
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
      </div>

      <FeedbackMessage tone="info">
        Chế độ kiểm tra Phase 1 chỉ đối chiếu trên <strong>dữ liệu fixture minh họa</strong>.
        Động cơ chấm tổng quát FD Engine sẽ được tích hợp ở Phase 2.
      </FeedbackMessage>

      {/* Specialized interactive workspace by pattern */}
      {question.type === 'attribute_closure' && (
        <div className="section-block" style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
          <div className="section-label">Chọn nhanh thuộc tính hoặc nhập trực tiếp</div>
          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
            {question.relation.attributes.map((attr) => {
              const selected = draft.answerInput
                .toUpperCase()
                .replace(/[^A-Z]/g, '')
                .includes(attr);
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
            placeholder="Ví dụ: A, B, C, D, E, G"
            value={draft.answerInput}
            onChange={(e) => patchDraft({ answerInput: e.target.value })}
          />
        </div>
      )}

      {question.type === 'candidate_keys' && (
        <div className="section-block" style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          <Input
            id="answer-keys"
            label="Danh sách khóa ứng viên"
            mono
            hint="Ngăn cách các khóa bằng dấu phẩy. Ví dụ: AB, AC"
            placeholder="AB, AC"
            value={draft.answerInput}
            onChange={(e) => patchDraft({ answerInput: e.target.value })}
          />
        </div>
      )}

      {question.type === 'minimal_cover' && (
        <div className="section-block" style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
          <Textarea
            id="answer-fc"
            label="Phủ tối thiểu Fc"
            mono
            rows={4}
            hint="Nhập mỗi phụ thuộc hàm dạng A -> B, cách nhau bằng xuống dòng hoặc dấu ';'"
            placeholder={'A -> B\nB -> C\nC -> D'}
            value={draft.answerInput}
            onChange={(e) => patchDraft({ answerInput: e.target.value })}
          />
        </div>
      )}

      {question.type === 'lossless_join' && question.sampleTableData && (
        <div className="section-block" style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '0.5rem',
            }}
          >
            <div className="section-label" style={{ marginBottom: 0 }}>
              Bảng tương tác Thuật toán 5 (aⱼ / bᵢⱼ)
            </div>
            <Button variant="ghost" size="sm" onClick={handleResetChaseGrid}>
              <RotateCcw size={13} />
              <span>Đặt lại bảng</span>
            </Button>
          </div>
          <div className="data-table-wrap">
            <table className="data-table chase-table">
              <thead>
                <tr>
                  {question.sampleTableData.columns.map((col) => (
                    <th key={col}>{col}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {question.sampleTableData.rows.map((row, rIdx) => {
                  const gridRow = draft.chaseGrid?.[rIdx] ?? row.slice(1);
                  return (
                    <tr key={rIdx}>
                      <td style={{ fontWeight: 500, whiteSpace: 'nowrap' }}>{row[0]}</td>
                      {gridRow.map((val, cIdx) => {
                        const isA = val.trim().toLowerCase().startsWith('a');
                        return (
                          <td key={cIdx}>
                            <input
                              aria-label={`Dòng ${rIdx + 1} cột ${question.sampleTableData!.columns[cIdx + 1]}`}
                              className={`chase-cell-input ${isA ? 'chase-cell-input--a' : ''}`.trim()}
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
          <Input
            id="answer-chase"
            label="Kết luận cuối cùng"
            hint='Ví dụ: "Không mất mát, dòng 3" hoặc "Mất mát"'
            placeholder="Không mất mát, dòng 3"
            value={draft.answerInput}
            onChange={(e) => patchDraft({ answerInput: e.target.value })}
          />
        </div>
      )}

      {question.type === 'single_choice' && (
        <div className="section-block" style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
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
                  onChange={() => patchDraft({ answerInput: opt.id })}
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
        rows={4}
        placeholder="Ghi các bước tính trung gian, tập TN/TD/TG hoặc thứ tự áp dụng phụ thuộc hàm..."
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

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.75rem',
          flexWrap: 'wrap',
          paddingTop: '0.35rem',
          borderTop: '1px solid var(--border-default)',
        }}
      >
        <div style={{ display: 'flex', gap: '0.45rem' }}>
          <Button
            variant="secondary"
            disabled={activeIndex === 0}
            onClick={() => onSelectQuestion(questions[activeIndex - 1].id)}
          >
            <ChevronLeft size={15} />
            <span>Câu trước</span>
          </Button>
          <Button
            variant="secondary"
            disabled={activeIndex === questions.length - 1}
            onClick={() => onSelectQuestion(questions[activeIndex + 1].id)}
          >
            <span>Câu sau</span>
            <ChevronRight size={15} />
          </Button>
        </div>

        <Button variant="primary" onClick={handleCheckAnswer}>
          <Check size={15} />
          <span>Kiểm tra (Demo)</span>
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

      <div style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
        <ResizablePanels left={leftPane} right={rightPane} initialLeftPercent={45} />
      </div>

      <KnowledgeDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        article={linkedKnowledge}
        onOpenFullLesson={onOpenFullLesson}
      />
    </div>
  );
}
