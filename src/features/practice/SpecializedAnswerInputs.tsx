import { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  GripVertical,
  Maximize2,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import type { Chapter4Question, QuestionDraft } from '@/types/spec';
import {
  formatDependentQ3cAnswer,
  parseDependentQ3cAnswer,
} from '@/lib/demoGrader';
import { parseAttributeSetInput, parseDecompositionInput, parseFdListInput } from '@/engine/fd';
import { Button } from '@/components/ui/Button';
import { Input, Textarea } from '@/components/ui/FormControls';
import { FeedbackMessage, StatusIndicator } from '@/components/ui/FeedbackAndNav';
import { MathText } from '@/components/ui/MathText';

/** Renders a_1 or b_12 with proper HTML subscript tags. */
export function ChaseSubscriptCell({ value }: { value: string }) {
  const trimmed = value.trim();
  const aMatch = /^([aA])(\d+)$/.exec(trimmed);
  if (aMatch) {
    return (
      <span>
        a<sub>{aMatch[2]}</sub>
      </span>
    );
  }
  const bMatch = /^([bB])(\d+)$/.exec(trimmed);
  if (bMatch) {
    return (
      <span>
        b<sub>{bMatch[2]}</sub>
      </span>
    );
  }
  return <span>{value}</span>;
}

function formatAttrsForInput(attrs: string[]): string {
  return attrs.join(', ');
}

function parseLooseTokens(raw: string, schemaAttrs: string[]): string[] {
  if (!raw.trim()) return [];
  const parsed = parseAttributeSetInput(raw, schemaAttrs, { allowEmpty: true });
  if (parsed.ok) return parsed.value;
  return Array.from(
    new Set(
      raw
        .replace(/[{}()]/g, '')
        .split(/[\s,;]+/)
        .filter(Boolean),
    ),
  );
}

/* ---------- 1. Attribute Closure ---------- */
export function AttributeClosureInput({
  question,
  answerInput,
  onChange,
}: {
  question: Extract<Chapter4Question, { type: 'attribute_closure' }>;
  answerInput: string;
  onChange: (next: string) => void;
}) {
  const selected = useMemo(
    () => parseLooseTokens(answerInput, question.relation.attributes),
    [answerInput, question.relation.attributes],
  );
  const selectedUpper = new Set(selected.map((s) => s.toUpperCase()));

  const toggleAttr = (attr: string) => {
    const exists = selectedUpper.has(attr.toUpperCase());
    const next = exists
      ? selected.filter((a) => a.toUpperCase() !== attr.toUpperCase())
      : [...selected, attr];
    onChange(formatAttrsForInput(next));
  };

  return (
    <div className="section-block answer-focus-box" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
        <div className="section-label" style={{ marginBottom: 0 }}>
          Chọn nhanh thuộc tính hoặc nhập trực tiếp
        </div>
        <span className="font-mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--accent)', fontWeight: 600 }}>
          Đã chọn: {'{' + (selected.length > 0 ? selected.join(', ') : '∅') + '}'}
        </span>
      </div>
      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
        {question.relation.attributes.map((attr) => {
          const active = selectedUpper.has(attr.toUpperCase());
          return (
            <Button
              key={attr}
              variant={active ? 'primary' : 'secondary'}
              size="sm"
              aria-pressed={active}
              onClick={() => toggleAttr(attr)}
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
        placeholder="Nhập các thuộc tính (VD: B, D, G hoặc BDG)"
        value={answerInput}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

/* ---------- 2. Candidate Key (Single) ---------- */
export function CandidateKeyInput({
  question,
  answerInput,
  onChange,
}: {
  question: Extract<Chapter4Question, { type: 'candidate_key' }>;
  answerInput: string;
  onChange: (next: string) => void;
}) {
  const selected = useMemo(
    () => parseLooseTokens(answerInput, question.relation.attributes),
    [answerInput, question.relation.attributes],
  );
  const selectedUpper = new Set(selected.map((s) => s.toUpperCase()));

  const toggleAttr = (attr: string) => {
    const exists = selectedUpper.has(attr.toUpperCase());
    const next = exists
      ? selected.filter((a) => a.toUpperCase() !== attr.toUpperCase())
      : [...selected, attr];
    onChange(formatAttrsForInput(next));
  };

  return (
    <div className="section-block answer-focus-box" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
        <div className="section-label" style={{ marginBottom: 0 }}>
          Chọn tập thuộc tính tạo thành 1 khóa tối thiểu
        </div>
        <span className="font-mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--accent)', fontWeight: 600 }}>
          Khóa đang nhập: {selected.length > 0 ? selected.join(', ') : '(chưa nhập)'}
        </span>
      </div>
      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
        {question.relation.attributes.map((attr) => {
          const active = selectedUpper.has(attr.toUpperCase());
          return (
            <Button
              key={attr}
              variant={active ? 'primary' : 'secondary'}
              size="sm"
              aria-pressed={active}
              onClick={() => toggleAttr(attr)}
            >
              <span className="font-mono">{attr}</span>
            </Button>
          );
        })}
      </div>
      <Input
        id="answer-single-key"
        label="Một khóa tối thiểu của R"
        mono
        hint="Nhập tập thuộc tính của 1 khóa tối thiểu. Ví dụ: A, B hoặc AB (không yêu cầu thứ tự)"
        placeholder="Ví dụ: A, B"
        value={answerInput}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

/* ---------- 3. Candidate Keys (Multiple sets + optional TN/TD/TG) ---------- */
export function CandidateKeysInput({
  question,
  answerInput,
  tnTgTd,
  onChange,
  onChangeTnTgTd,
}: {
  question: Extract<Chapter4Question, { type: 'candidate_keys' }>;
  answerInput: string;
  tnTgTd?: { tn: string; td: string; tg: string };
  onChange: (next: string) => void;
  onChangeTnTgTd?: (next: { tn: string; td: string; tg: string }) => void;
}) {
  const keyGroups = useMemo(() => {
    const trimmed = answerInput.trim();
    if (!trimmed) return [''];
    return trimmed.split(/[;\n,]+/).map((s) => s.trim());
  }, [answerInput]);

  const updateGroups = (groups: string[]) => {
    const serialized = groups.map((g) => g.trim()).filter((g, idx, arr) => g.length > 0 || idx < arr.length - 1).join(', ');
    onChange(serialized);
  };

  const handleGroupChange = (idx: number, val: string) => {
    const next = [...keyGroups];
    next[idx] = val;
    updateGroups(next);
  };

  const handleAddGroup = () => {
    onChange(keyGroups.filter(Boolean).length > 0 ? `${keyGroups.filter(Boolean).join(', ')}, ` : '');
  };

  const handleRemoveGroup = (idx: number) => {
    const next = keyGroups.filter((_, i) => i !== idx);
    onChange(next.filter(Boolean).join(', '));
  };

  return (
    <div className="section-block answer-focus-box" style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
      {question.requireTnTgTd && onChangeTnTgTd && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
            gap: '0.55rem',
            paddingBottom: '0.65rem',
            borderBottom: '1px solid var(--border-default)',
          }}
        >
          <Input
            id="answer-tn"
            label="Tập nguồn TN (tùy chọn)"
            mono
            placeholder="VD: A, B hoặc ∅"
            value={tnTgTd?.tn ?? ''}
            onChange={(e) =>
              onChangeTnTgTd({ tn: e.target.value, td: tnTgTd?.td ?? '', tg: tnTgTd?.tg ?? '' })
            }
          />
          <Input
            id="answer-td"
            label="Tập đích TĐ (tùy chọn)"
            mono
            placeholder="VD: E, F hoặc ∅"
            value={tnTgTd?.td ?? ''}
            onChange={(e) =>
              onChangeTnTgTd({ tn: tnTgTd?.tn ?? '', td: e.target.value, tg: tnTgTd?.tg ?? '' })
            }
          />
          <Input
            id="answer-tg"
            label="Trung gian TG (tùy chọn)"
            mono
            placeholder="VD: C, D hoặc ∅"
            value={tnTgTd?.tg ?? ''}
            onChange={(e) =>
              onChangeTnTgTd({ tn: tnTgTd?.tn ?? '', td: tnTgTd?.td ?? '', tg: e.target.value })
            }
          />
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
        <div className="section-label" style={{ marginBottom: 0 }}>
          Từng tập khóa ứng viên (không yêu cầu thứ tự cố định)
        </div>
        <Button variant="secondary" size="sm" onClick={handleAddGroup}>
          <Plus size={13} />
          <span>Thêm khóa</span>
        </Button>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
        {keyGroups.map((grp, idx) => (
          <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            <span className="font-mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', minWidth: 28 }}>
              K{idx + 1}:
            </span>
            <input
              aria-label={`Khóa ứng viên thứ ${idx + 1}`}
              className="ui-input ui-input--mono"
              placeholder="Ví dụ: AB hoặc {A, B}"
              value={grp}
              onChange={(e) => handleGroupChange(idx, e.target.value)}
            />
            {keyGroups.length > 1 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => handleRemoveGroup(idx)}
                aria-label={`Xóa khóa ${idx + 1}`}
              >
                <Trash2 size={14} />
              </Button>
            )}
          </div>
        ))}
      </div>

      <Input
        id="answer-keys"
        label="Hoặc nhập nhanh toàn bộ danh sách khóa"
        mono
        hint="Ngăn cách các khóa bằng dấu phẩy hoặc ';'. Ví dụ: AB, AC"
        placeholder="Ví dụ: AB, AC"
        value={answerInput}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

/* ---------- 4. Multi-line FD List (Minimal cover / Non-redundant / FD projection) ---------- */
export function FdListStructuredInput({
  attributes,
  label,
  variantBadge,
  hint,
  answerInput,
  onChange,
}: {
  attributes: string[];
  label: string;
  variantBadge: string;
  hint: string;
  answerInput: string;
  onChange: (next: string) => void;
}) {
  const rows = useMemo(() => {
    const lines = answerInput.split(/[\n;]+/);
    if (lines.length === 0 || (lines.length === 1 && !lines[0].trim())) {
      return [{ lhs: '', rhs: '' }];
    }
    return lines.map((line) => {
      const parts = line.split(/->|→/);
      if (parts.length === 2) {
        return { lhs: parts[0].trim(), rhs: parts[1].trim() };
      }
      return { lhs: line.trim(), rhs: '' };
    });
  }, [answerInput]);

  const syntaxError = useMemo(() => {
    if (!answerInput.trim()) return null;
    const parsed = parseFdListInput(answerInput, attributes, { allowEmptyFdSet: true });
    return parsed.ok ? null : parsed.error.message;
  }, [answerInput, attributes]);

  const serializeRows = (nextRows: { lhs: string; rhs: string }[]) => {
    const lines = nextRows.map((r) =>
      r.rhs ? `${r.lhs} -> ${r.rhs}` : r.lhs ? `${r.lhs} -> ` : '',
    );
    onChange(lines.join('\n'));
  };

  const handleRowChange = (idx: number, side: 'lhs' | 'rhs', val: string) => {
    const next = rows.map((r, i) => (i === idx ? { ...r, [side]: val } : r));
    serializeRows(next);
  };

  const handleAddRow = () => {
    serializeRows([...rows, { lhs: '', rhs: '' }]);
  };

  const handleRemoveRow = (idx: number) => {
    const next = rows.filter((_, i) => i !== idx);
    serializeRows(next.length > 0 ? next : [{ lhs: '', rhs: '' }]);
  };

  return (
    <div className="section-block answer-focus-box" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
          <span className="section-label" style={{ marginBottom: 0 }}>
            {label}
          </span>
          <StatusIndicator tone="info" label={variantBadge} dot={false} />
        </div>
        <Button variant="secondary" size="sm" onClick={handleAddRow}>
          <Plus size={13} />
          <span>Thêm PTH</span>
        </Button>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
        {rows.map((row, idx) => (
          <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
            <input
              aria-label={`Vế trái PTH ${idx + 1}`}
              className="ui-input ui-input--mono"
              style={{ flex: 1 }}
              placeholder="Vế trái (VD: AB)"
              value={row.lhs}
              onChange={(e) => handleRowChange(idx, 'lhs', e.target.value)}
            />
            <span className="font-mono" style={{ fontWeight: 700, color: 'var(--accent)', flexShrink: 0 }}>
              →
            </span>
            <input
              aria-label={`Vế phải PTH ${idx + 1}`}
              className="ui-input ui-input--mono"
              style={{ flex: 1 }}
              placeholder="Vế phải (VD: C)"
              value={row.rhs}
              onChange={(e) => handleRowChange(idx, 'rhs', e.target.value)}
            />
            {rows.length > 1 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => handleRemoveRow(idx)}
                aria-label={`Xóa PTH ${idx + 1}`}
              >
                <Trash2 size={14} />
              </Button>
            )}
          </div>
        ))}
      </div>

      <Textarea
        id="answer-fc"
        label="Hoặc dán/sửa nhanh nhiều dòng (hỗ trợ -> và →)"
        mono
        rows={3}
        hint={hint}
        placeholder={'A -> E\nA -> H'}
        value={answerInput}
        onChange={(e) => onChange(e.target.value)}
      />

      {syntaxError && (
        <FeedbackMessage tone="warning">
          <strong>Lưu ý cú pháp:</strong> {syntaxError}
        </FeedbackMessage>
      )}
    </div>
  );
}

/* ---------- 5. Closure Cardinality Order (Drag & Drop + Up/Down + Keyboard) ---------- */
export function ClosureCardinalityOrderInput({
  question,
  answerInput,
  onChange,
}: {
  question: Extract<Chapter4Question, { type: 'closure_cardinality_order' }>;
  answerInput: string;
  onChange: (next: string) => void;
}) {
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const validLabels = useMemo(() => question.sets.map((s) => s.label), [question.sets]);

  const currentOrder = useMemo(() => {
    const tokens = answerInput
      .replace(/[>=<≥≤]/g, ' ')
      .split(/[\s,;]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    const matched: string[] = [];
    for (const tok of tokens) {
      const found = validLabels.find((l) => l.toLowerCase() === tok.toLowerCase());
      if (found && !matched.includes(found)) matched.push(found);
    }
    for (const l of validLabels) {
      if (!matched.includes(l)) matched.push(l);
    }
    return matched;
  }, [answerInput, validLabels]);

  const sep = question.order === 'desc' ? ' > ' : ' < ';

  const commitOrder = (nextLabels: string[]) => {
    onChange(nextLabels.join(sep));
  };

  const moveItem = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= currentOrder.length) return;
    const next = [...currentOrder];
    const [item] = next.splice(idx, 1);
    next.splice(target, 0, item);
    commitOrder(next);
  };

  const handleDrop = (dropIdx: number) => {
    if (dragIdx === null || dragIdx === dropIdx) return;
    const next = [...currentOrder];
    const [moved] = next.splice(dragIdx, 1);
    next.splice(dropIdx, 0, moved);
    setDragIdx(null);
    commitOrder(next);
  };

  return (
    <div className="section-block answer-focus-box" style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
        <div className="section-label" style={{ marginBottom: 0 }}>
          Sắp xếp thứ tự ({question.order === 'desc' ? 'giảm dần: lớn nhất ở trên' : 'tăng dần: nhỏ nhất ở trên'})
        </div>
        <Button variant="ghost" size="sm" onClick={() => commitOrder(currentOrder)}>
          Áp dụng thứ tự hiện tại
        </Button>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
        {currentOrder.map((label, idx) => {
          const setDef = question.sets.find((s) => s.label === label);
          return (
            <div
              key={label}
              draggable
              tabIndex={0}
              onDragStart={() => setDragIdx(idx)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => handleDrop(idx)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  moveItem(idx, -1);
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  moveItem(idx, 1);
                }
              }}
              aria-label={`Vị trí ${idx + 1}: ${label}. Nhấn mũi tên lên hoặc xuống để đổi vị trí.`}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.6rem',
                padding: '0.5rem 0.7rem',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--border-default)',
                backgroundColor: dragIdx === idx ? 'var(--accent-tint)' : 'var(--bg-canvas)',
                cursor: 'grab',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <GripVertical size={15} style={{ color: 'var(--text-secondary)' }} aria-hidden="true" />
                <span className="font-mono" style={{ fontWeight: 700, minWidth: 26 }}>
                  {label}
                </span>
                {setDef && (
                  <span className="font-mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                    = ({setDef.attributes.join(', ')})⁺
                  </span>
                )}
              </div>
              <div style={{ display: 'flex', gap: '0.25rem' }}>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={idx === 0}
                  onClick={() => moveItem(idx, -1)}
                  aria-label={`Đưa ${label} lên`}
                >
                  <ArrowUp size={13} />
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={idx === currentOrder.length - 1}
                  onClick={() => moveItem(idx, 1)}
                  aria-label={`Đưa ${label} xuống`}
                >
                  <ArrowDown size={13} />
                </Button>
              </div>
            </div>
          );
        })}
      </div>

      <Input
        id="answer-order"
        label={`Biểu thức thứ tự (${question.order === 'desc' ? 'giảm dần' : 'tăng dần'})`}
        mono
        hint="Có thể kéo thả, dùng mũi tên ↑/↓ hoặc nhập trực tiếp (hỗ trợ cả dấu '=' nếu có hai tập bằng lực lượng, VD: V3 > V2 = V4 > V1)."
        placeholder={`Ví dụ: ${validLabels.join(sep)}`}
        value={answerInput}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

/* ---------- 6. Normal Form ---------- */
export function NormalFormInput({
  question,
  answerInput,
  onChange,
}: {
  question: Extract<Chapter4Question, { type: 'normal_form' }>;
  answerInput: string;
  onChange: (next: string) => void;
}) {
  const options: ('NON_1NF' | '1NF' | '2NF' | '3NF' | 'BCNF')[] =
    question.assumed1NF === false
      ? ['NON_1NF', '1NF', '2NF', '3NF', 'BCNF']
      : ['1NF', '2NF', '3NF', 'BCNF'];

  return (
    <div className="section-block answer-focus-box" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <div className="section-label">Chọn dạng chuẩn cao nhất</div>
      <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', lineHeight: 1.55 }}>
        {question.assumed1NF === false
          ? 'Lưu ý: Đề bài không giả định 1NF (thuộc tính có thể chưa nguyên tố).'
          : 'Quy ước: Giả định lược đồ đã đạt 1NF (các thuộc tính nguyên tố). Thang chuẩn gồm 1NF → 2NF → 3NF → BCNF.'}
        {question.declaredPrimaryKey && (
          <span>
            {' '}
            Đề chỉ định khóa chính:{' '}
            <strong className="font-mono">{question.declaredPrimaryKey.join('')}</strong>.
          </span>
        )}
        {question.source.note && (
          <div style={{ marginTop: 4 }}>{question.source.note}</div>
        )}
      </div>

      <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
        {options.map((nf) => (
          <Button
            key={nf}
            variant={answerInput.trim().toUpperCase() === nf ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => onChange(nf)}
          >
            <span className="font-mono">{nf === 'NON_1NF' ? 'Chưa đạt 1NF' : nf}</span>
          </Button>
        ))}
      </div>

      <Input
        id="answer-nf"
        label="Dạng chuẩn"
        mono
        placeholder="Ví dụ: 1NF, 2NF, 3NF hoặc BCNF"
        value={answerInput}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

/* ---------- 7. Lossless Join / Chase ---------- */
export function LosslessJoinInput({
  question,
  draft,
  chaseTableData,
  onChangeAnswer,
  onChaseCellChange,
  onResetChaseGrid,
  onExpandChase,
}: {
  question: Extract<Chapter4Question, { type: 'lossless_join' }>;
  draft: QuestionDraft;
  chaseTableData: { caption?: string; columns: string[]; rows: string[][] } | null;
  onChangeAnswer: (next: string) => void;
  onChaseCellChange: (rowIdx: number, colIdx: number, val: string) => void;
  onResetChaseGrid: () => void;
  onExpandChase: () => void;
}) {
  const trimmed = draft.answerInput.trim().toLowerCase();
  const selectedConclusion: 'lossless' | 'lossy' | null =
    trimmed.includes('không mất mát') || trimmed.includes('lossless')
      ? 'lossless'
      : trimmed.includes('mất mát') || trimmed.includes('lossy')
        ? 'lossy'
        : null;

  const currentRowText = useMemo(() => {
    const nums = draft.answerInput.match(/\d+/g);
    return nums ? nums.join(', ') : '';
  }, [draft.answerInput]);

  const requirement =
    question.rowNumberRequirement ??
    (question.method === 'chase_algorithm_5' ? 'any' : 'none');

  const handleSelectConclusion = (kind: 'lossless' | 'lossy') => {
    if (kind === 'lossy') {
      onChangeAnswer('Mất mát');
      return;
    }
    if (requirement === 'none' || !currentRowText) {
      onChangeAnswer('Không mất mát');
    } else {
      onChangeAnswer(`Không mất mát, dòng ${currentRowText}`);
    }
  };

  const handleRowNumbersChange = (rowsVal: string) => {
    const cleaned = rowsVal.trim();
    if (!cleaned) {
      onChangeAnswer(selectedConclusion === 'lossy' ? 'Mất mát' : 'Không mất mát');
      return;
    }
    onChangeAnswer(`Không mất mát, dòng ${cleaned}`);
  };

  return (
    <div className="section-block answer-focus-box" style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
      {chaseTableData && (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <div className="section-label" style={{ marginBottom: 0 }}>
              Bảng khởi tạo & thao tác Thuật toán 5 (a<sub>j</sub> / b<sub>ij</sub>)
            </div>
            <div style={{ display: 'flex', gap: '0.35rem' }}>
              <Button variant="secondary" size="sm" onClick={onExpandChase}>
                <Maximize2 size={13} />
                <span>Mở rộng bảng</span>
              </Button>
              <Button variant="ghost" size="sm" onClick={onResetChaseGrid}>
                <RotateCcw size={13} />
                <span>Đặt lại</span>
              </Button>
            </div>
          </div>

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
                                aria-label={`Dòng ${rIdx + 1} cột ${chaseTableData.columns[cIdx + 1]}`}
                                className={`chase-cell-input ${isA ? 'chase-cell-input--a' : ''}`.trim()}
                                value={val}
                                onChange={(e) => onChaseCellChange(rIdx, cIdx, e.target.value)}
                              />
                              <span className="font-mono" style={{ fontSize: '0.68rem', color: 'var(--text-secondary)' }}>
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
        </>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
        <div className="section-label" style={{ marginBottom: 0 }}>
          Kết luận tính bảo toàn thông tin
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <Button
            variant={selectedConclusion === 'lossless' ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => handleSelectConclusion('lossless')}
          >
            Không mất mát (Lossless)
          </Button>
          <Button
            variant={selectedConclusion === 'lossy' ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => handleSelectConclusion('lossy')}
          >
            Mất mát (Lossy)
          </Button>
        </div>
      </div>

      {requirement !== 'none' && selectedConclusion !== 'lossy' && (
        <Input
          id="answer-chase-rows"
          label={
            requirement === 'all'
              ? 'Chỉ số TẤT CẢ các dòng toàn a (bắt buộc đủ các dòng, đánh số từ 1)'
              : 'Chỉ số dòng toàn a (chỉ cần ít nhất 1 dòng hợp lệ, đánh số từ 1)'
          }
          mono
          placeholder={requirement === 'all' ? 'Ví dụ: 1, 3' : 'Ví dụ: 2'}
          value={currentRowText}
          onChange={(e) => handleRowNumbersChange(e.target.value)}
        />
      )}

      <Input
        id="answer-chase"
        label="Kết luận đầy đủ"
        hint={
          requirement === 'all'
            ? 'Yêu cầu nêu đủ tất cả các dòng toàn a (1-based), VD: "Không mất mát, dòng 1, 3".'
            : requirement === 'none'
              ? 'Chỉ cần kết luận "Không mất mát" hoặc "Mất mát".'
              : 'Nêu kết luận và ít nhất 1 dòng toàn a (1-based), VD: "Không mất mát, dòng 2".'
        }
        placeholder="Nhập kết luận (Không mất mát / Mất mát)..."
        value={draft.answerInput}
        onChange={(e) => onChangeAnswer(e.target.value)}
      />
    </div>
  );
}

/* ---------- 8. Decomposition (Structured sub-schemas + invalid attribute check) ---------- */
export function DecompositionStructuredInput({
  question,
  answerInput,
  onChange,
}: {
  question: Extract<Chapter4Question, { type: 'decomposition' }>;
  answerInput: string;
  onChange: (next: string) => void;
}) {
  const schemas = useMemo(() => {
    const trimmed = answerInput.trim();
    if (!trimmed) return [''];
    return trimmed.split(/[;\n]+/).map((s) => s.trim());
  }, [answerInput]);

  const validationWarning = useMemo(() => {
    if (!answerInput.trim()) return null;
    const parsed = parseDecompositionInput(answerInput, question.relation.attributes);
    return parsed.ok ? null : parsed.error.message;
  }, [answerInput, question.relation.attributes]);

  const updateSchemas = (next: string[]) => {
    onChange(next.join('; '));
  };

  const handleRowChange = (idx: number, val: string) => {
    const next = schemas.map((s, i) => (i === idx ? val : s));
    updateSchemas(next);
  };

  const handleAdd = () => {
    onChange(schemas.filter(Boolean).length > 0 ? `${schemas.filter(Boolean).join('; ')}; ` : '');
  };

  const handleRemove = (idx: number) => {
    const next = schemas.filter((_, i) => i !== idx);
    onChange(next.filter(Boolean).join('; '));
  };

  return (
    <div className="section-block answer-focus-box" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
        <div className="section-label" style={{ marginBottom: 0 }}>
          Phép tách về {question.targetNf} (nhập từng lược đồ con — chấp nhận mọi phép tách hợp lệ)
        </div>
        <Button variant="secondary" size="sm" onClick={handleAdd}>
          <Plus size={13} />
          <span>Thêm lược đồ con</span>
        </Button>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
        {schemas.map((schema, idx) => (
          <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            <span className="font-mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', minWidth: 28 }}>
              R{idx + 1}:
            </span>
            <input
              aria-label={`Lược đồ con R${idx + 1}`}
              className="ui-input ui-input--mono"
              placeholder="Ví dụ: A, D hoặc AD"
              value={schema}
              onChange={(e) => handleRowChange(idx, e.target.value)}
            />
            {schemas.length > 1 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => handleRemove(idx)}
                aria-label={`Xóa lược đồ R${idx + 1}`}
              >
                <Trash2 size={14} />
              </Button>
            )}
          </div>
        ))}
      </div>

      <Textarea
        id="answer-decomp"
        label="Hoặc nhập nhanh toàn bộ phép tách"
        mono
        rows={2}
        hint={`Ngăn cách các lược đồ con bằng dấu ';' hoặc xuống dòng. Tập thuộc tính hợp lệ: {${question.relation.attributes.join(', ')}}`}
        placeholder={'AD; DE; BC; CF; EFG; GH; AB'}
        value={answerInput}
        onChange={(e) => onChange(e.target.value)}
      />

      {validationWarning && (
        <FeedbackMessage tone="warning">
          <strong>Kiểm tra thuộc tính/cú pháp:</strong> {validationWarning}
        </FeedbackMessage>
      )}
    </div>
  );
}

/* ---------- 9. Worked Solution (including Dependent Q3.2 -> Q3.3) ---------- */
export function WorkedSolutionInput({
  question,
  draft,
  dependentSourceInput,
  onSelectDependentQuestion,
  onChangeAnswer,
  onChangeScratchpad,
  onSelfAssess,
}: {
  question: Extract<Chapter4Question, { type: 'worked_solution' }>;
  draft: QuestionDraft;
  dependentSourceInput?: string;
  onSelectDependentQuestion?: (id: string) => void;
  onChangeAnswer: (next: string) => void;
  onChangeScratchpad: (next: string) => void;
  onSelfAssess: (status: 'passed' | 'needs_review') => void;
}) {
  const dependsOnId =
    typeof question.context?.dependsOnQuestionId === 'string'
      ? question.context.dependsOnQuestionId
      : null;

  const studentDependentSchemas = useMemo(() => {
    if (!dependsOnId || !dependentSourceInput?.trim() || !question.relation) return null;
    const parsed = parseDecompositionInput(dependentSourceInput, question.relation.attributes);
    return parsed.ok ? parsed.value : { error: parsed.error.message };
  }, [dependsOnId, dependentSourceInput, question.relation]);

  const parsedQ3c = useMemo(() => parseDependentQ3cAnswer(draft.answerInput), [draft.answerInput]);

  const hasAutoCheck = question.rubric.some((r) => Boolean(r.autoCheckType));
  const autoMinCover = question.rubric.some((r) => r.autoCheckType === 'minimal_cover');
  const autoClosure = question.rubric.some((r) => r.autoCheckType === 'attribute_closure');

  if (dependsOnId) {
    return (
      <div className="section-block answer-focus-box" style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
        <div
          style={{
            padding: '0.75rem 0.9rem',
            borderRadius: 'var(--radius-md)',
            border: '1px solid var(--border-default)',
            backgroundColor: 'var(--bg-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.45rem',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <span className="section-label" style={{ marginBottom: 0 }}>
              Phép tách Q3.2 của chính bạn (dùng để đánh giá Q3.3)
            </span>
            {onSelectDependentQuestion && (
              <Button variant="secondary" size="sm" onClick={() => onSelectDependentQuestion(dependsOnId)}>
                Đi tới Question 3.2
              </Button>
            )}
          </div>
          {!dependentSourceInput?.trim() ? (
            <FeedbackMessage tone="warning">
              Bạn chưa nhập phép tách ở Question 3.2. Hãy hoàn thành Question 3.2 trước để hệ thống kiểm tra đúng phép tách của bạn.
            </FeedbackMessage>
          ) : Array.isArray(studentDependentSchemas) ? (
            <div className="font-mono" style={{ fontSize: 'var(--text-sm)', color: 'var(--text-primary)' }}>
              ρ = ({studentDependentSchemas.map((s, i) => `R${i + 1}(${s.join(', ')})`).join(', ')})
            </div>
          ) : (
            <FeedbackMessage tone="warning">
              Phép tách Q3.2 hiện chưa hợp lệ: {studentDependentSchemas?.error}
            </FeedbackMessage>
          )}
        </div>

        <div>
          <div className="section-label">1. Bảo toàn thông tin (Lossless-join)</div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <Button
              variant={parsedQ3c.lossless === true ? 'primary' : 'secondary'}
              size="sm"
              onClick={() =>
                onChangeAnswer(
                  formatDependentQ3cAnswer({ ...parsedQ3c, lossless: true }),
                )
              }
            >
              Không mất mát (Lossless)
            </Button>
            <Button
              variant={parsedQ3c.lossless === false ? 'primary' : 'secondary'}
              size="sm"
              onClick={() =>
                onChangeAnswer(
                  formatDependentQ3cAnswer({ ...parsedQ3c, lossless: false }),
                )
              }
            >
              Mất mát thông tin (Lossy)
            </Button>
          </div>
        </div>

        <div>
          <div className="section-label">2. Bảo toàn tập phụ thuộc hàm (Dependency-preserving)</div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <Button
              variant={parsedQ3c.depPreserving === true ? 'primary' : 'secondary'}
              size="sm"
              onClick={() =>
                onChangeAnswer(
                  formatDependentQ3cAnswer({ ...parsedQ3c, depPreserving: true }),
                )
              }
            >
              Bảo toàn PTH
            </Button>
            <Button
              variant={parsedQ3c.depPreserving === false ? 'primary' : 'secondary'}
              size="sm"
              onClick={() =>
                onChangeAnswer(
                  formatDependentQ3cAnswer({ ...parsedQ3c, depPreserving: false }),
                )
              }
            >
              Không bảo toàn PTH
            </Button>
          </div>
        </div>

        <Textarea
          id="answer-worked-q3c-explain"
          label="3. Phần giải thích ngắn gọn (tự đối chiếu theo rubric)"
          rows={5}
          placeholder="Giải thích lý do bảo toàn thông tin (chứa khóa / Chase) và bảo toàn từng phụ thuộc hàm..."
          value={parsedQ3c.explanation}
          onChange={(e) =>
            onChangeAnswer(
              formatDependentQ3cAnswer({ ...parsedQ3c, explanation: e.target.value }),
            )
          }
        />

        {draft.revealedHintLevel === 3 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', paddingTop: '0.35rem', borderTop: '1px solid var(--border-default)' }}>
            <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
              Tự đánh giá phần lập luận sau khi xem lời giải:
            </span>
            <Button
              variant={draft.selfAssessmentStatus === 'passed' ? 'primary' : 'secondary'}
              size="sm"
              onClick={() => onSelfAssess('passed')}
            >
              Tự đối chiếu: Đạt
            </Button>
            <Button
              variant={draft.selfAssessmentStatus === 'needs_review' ? 'primary' : 'secondary'}
              size="sm"
              onClick={() => onSelfAssess('needs_review')}
            >
              Cần ôn lại
            </Button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="section-block answer-focus-box" style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
      {autoMinCover && (question.attributes || question.relation?.attributes) ? (
        <>
          <FdListStructuredInput
            attributes={question.attributes ?? question.relation?.attributes ?? []}
            label="Kết quả cuối cùng (Phủ tối thiểu Fc — máy chấm tự động)"
            variantBadge="Chấm kết quả cuối tự động"
            hint="Nhập từng PTH của phủ tối thiểu ở trên để hệ thống kiểm tra tự động; trình bày đầy đủ 3 bước vào ô tự luận bên dưới."
            answerInput={draft.answerInput}
            onChange={onChangeAnswer}
          />
          <Textarea
            id={`essay-steps-${question.id}`}
            label="Bài trình bày tự luận (Bước 1, Bước 2, Bước 3 — tự đối chiếu theo rubric)"
            mono
            rows={6}
            placeholder="Trình bày đầy đủ Bước 1 (tách vế phải), Bước 2 (loại thuộc tính dư vế trái), Bước 3 (loại PTH dư)..."
            value={draft.scratchpad}
            onChange={(e) => onChangeScratchpad(e.target.value)}
          />
        </>
      ) : (
        <Textarea
          id="answer-worked"
          label={
            autoClosure
              ? 'Kết quả bao đóng cuối cùng (nhập tập thuộc tính để máy kiểm tra) hoặc bài trình bày'
              : 'Bài trình bày tự luận (tự đối chiếu theo rubric sau khi mở lời giải)'
          }
          mono
          rows={6}
          hint={
            hasAutoCheck
              ? 'Phần kết quả cuối được kiểm tra tự động bởi FD Engine; phần chứng minh/lập luận cần tự đối chiếu theo rubric.'
              : 'Nhập bài làm tự luận của bạn. Hệ thống không dùng AI để chấm tự luận — hãy đối chiếu theo rubric sau khi mở lời giải.'
          }
          placeholder={
            autoClosure
              ? 'Ví dụ: a, b, c, d, e, g, h (trình bày các bước chứng minh Armstrong ở vùng nháp bên dưới)'
              : 'Nhập các bước chứng minh hoặc câu trả lời tự luận của bạn...'
          }
          value={draft.answerInput}
          onChange={(e) => onChangeAnswer(e.target.value)}
        />
      )}

      {draft.revealedHintLevel === 3 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', paddingTop: '0.35rem', borderTop: '1px solid var(--border-default)' }}>
          <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
            Kết quả tự đánh giá phần tự luận:
          </span>
          <Button
            variant={draft.selfAssessmentStatus === 'passed' ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => onSelfAssess('passed')}
          >
            Tự đối chiếu: Đạt
          </Button>
          <Button
            variant={draft.selfAssessmentStatus === 'needs_review' ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => onSelfAssess('needs_review')}
          >
            Cần ôn lại
          </Button>
        </div>
      )}
    </div>
  );
}

/* ---------- 10. Single & Multiple Choice ---------- */
export function ChoiceQuestionInput({
  question,
  answerInput,
  onChange,
}: {
  question: Extract<Chapter4Question, { type: 'single_choice' | 'multiple_choice' }>;
  answerInput: string;
  onChange: (next: string) => void;
}) {
  const isMulti = question.type === 'multiple_choice';
  const selectedIds = useMemo(
    () =>
      answerInput
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    [answerInput],
  );

  const toggleMulti = (optId: string) => {
    const next = selectedIds.includes(optId)
      ? selectedIds.filter((id) => id !== optId)
      : [...selectedIds, optId];
    onChange(next.join(', '));
  };

  return (
    <div
      className="section-block answer-focus-box"
      style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}
      onKeyDown={(e) => {
        const keyIdx = e.key.toUpperCase().charCodeAt(0) - 65;
        if (
          e.key.length === 1 &&
          keyIdx >= 0 &&
          keyIdx < question.options.length &&
          !(e.target instanceof HTMLInputElement && e.target.type === 'text')
        ) {
          const opt = question.options[keyIdx];
          if (opt) {
            if (isMulti) toggleMulti(opt.id);
            else onChange(opt.id);
          }
        }
      }}
    >
      <div className="section-label">
        {isMulti ? 'Chọn các phương án đúng (phím A–D)' : 'Chọn một phương án đúng nhất (phím A–D)'}
      </div>
      {question.options.map((opt, idx) => {
        const selected = isMulti ? selectedIds.includes(opt.id) : answerInput === opt.id;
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
              type={isMulti ? 'checkbox' : 'radio'}
              name={isMulti ? undefined : `mcq-${question.id}`}
              value={opt.id}
              checked={selected}
              onChange={() => (isMulti ? toggleMulti(opt.id) : onChange(opt.id))}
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
  );
}
