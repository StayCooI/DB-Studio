import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Edit3, Play, RotateCcw } from 'lucide-react';
import type { FD, KnowledgeInteractiveDemo, KnowledgeInteractivePreset } from '@/types/spec';
import {
  computeClosure,
  evaluateNormalForms,
  findAllCandidateKeys,
  findMinimalCover,
  formatFd,
  parseAttributeSetInput,
  parseDecompositionInput,
  parseFdListInput,
  testLosslessJoinChase,
  validateRelationSchema,
} from '@/engine/fd';
import { Button } from '@/components/ui/Button';
import { Input, Textarea } from '@/components/ui/FormControls';
import { FeedbackMessage, StatusIndicator } from '@/components/ui/FeedbackAndNav';
import { KatexFormula } from '@/components/ui/MathText';
import { ChaseSubscriptCell } from '@/features/practice/SpecializedAnswerInputs';

export interface ExtendedInteractiveDemo {
  kind: KnowledgeInteractiveDemo['kind'] | 'normal_form';
  presets: KnowledgeInteractivePreset[];
}

interface KnowledgeInteractivePanelProps {
  demo: ExtendedInteractiveDemo;
}

export function KnowledgeInteractivePanel({ demo }: KnowledgeInteractivePanelProps) {
  const [presetIdx, setPresetIdx] = useState(0);
  const preset = demo.presets[presetIdx] ?? demo.presets[0];

  const [customMode, setCustomMode] = useState(false);
  const [customU, setCustomU] = useState(preset?.attributes.join(', ') ?? 'A, B, C, D');
  const [customF, setCustomF] = useState(
    preset?.fds.map((f) => `${f.lhs.join('')} -> ${f.rhs.join('')}`).join('\n') ?? 'A -> B',
  );
  const [customDecomp, setCustomDecomp] = useState(
    preset?.decomposition?.map((r) => r.join('')).join('; ') ?? '',
  );

  const [closureInput, setClosureInput] = useState(
    preset?.targetSet?.join(', ') ?? preset?.attributes.slice(0, 2).join(', ') ?? '',
  );
  const [chaseStepIdx, setChaseStepIdx] = useState(0);

  useEffect(() => {
    const nextPreset = demo.presets[0];
    setPresetIdx(0);
    setCustomMode(false);
    setChaseStepIdx(0);
    if (nextPreset) {
      setCustomU(nextPreset.attributes.join(', '));
      setCustomF(nextPreset.fds.map((f) => `${f.lhs.join('')} -> ${f.rhs.join('')}`).join('\n'));
      setCustomDecomp(nextPreset.decomposition?.map((r) => r.join('')).join('; ') ?? '');
      setClosureInput(
        nextPreset.targetSet?.join(', ') ?? nextPreset.attributes.slice(0, 2).join(', '),
      );
    }
  }, [demo]);

  const handleSelectPreset = (idx: number) => {
    const next = demo.presets[idx];
    setPresetIdx(idx);
    setCustomMode(false);
    setChaseStepIdx(0);
    if (next) {
      setCustomU(next.attributes.join(', '));
      setCustomF(next.fds.map((f) => `${f.lhs.join('')} -> ${f.rhs.join('')}`).join('\n'));
      setCustomDecomp(next.decomposition?.map((r) => r.join('')).join('; ') ?? '');
      setClosureInput(next.targetSet?.join(', ') ?? next.attributes.slice(0, 2).join(', '));
    }
  };

  const activeSchema = useMemo((): {
    attributes: string[];
    fds: FD[];
    decomposition?: string[][];
    error: string | null;
  } => {
    if (!customMode) {
      return {
        attributes: preset?.attributes ?? [],
        fds: preset?.fds ?? [],
        decomposition: preset?.decomposition,
        error: null,
      };
    }
    const rawAttrs = Array.from(
      new Set(
        customU
          .replace(/[{}()]/g, '')
          .split(/[\s,;]+/)
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    );
    if (rawAttrs.length === 0) {
      return { attributes: [], fds: [], error: 'Tập thuộc tính U phải có ít nhất 1 thuộc tính.' };
    }
    if (rawAttrs.length > 14) {
      return {
        attributes: [],
        fds: [],
        error: 'Giới hạn tối đa 14 thuộc tính cho công cụ thử nghiệm tương tác.',
      };
    }
    const parsedFds = parseFdListInput(customF, rawAttrs, { allowEmptyFdSet: true });
    if (!parsedFds.ok) {
      return { attributes: rawAttrs, fds: [], error: parsedFds.error.message };
    }
    let parsedDecomp: string[][] | undefined;
    if (demo.kind === 'chase') {
      const pd = parseDecompositionInput(customDecomp, rawAttrs);
      if (!pd.ok) {
        return { attributes: rawAttrs, fds: parsedFds.value, error: pd.error.message };
      }
      parsedDecomp = pd.value;
    }
    try {
      const validated = validateRelationSchema(rawAttrs, parsedFds.value);
      return {
        attributes: validated.attributes,
        fds: validated.fds,
        decomposition: parsedDecomp,
        error: null,
      };
    } catch (err) {
      return {
        attributes: rawAttrs,
        fds: [],
        error: err instanceof Error ? err.message : 'Dữ kiện lược đồ không hợp lệ.',
      };
    }
  }, [customMode, preset, customU, customF, customDecomp, demo.kind]);

  const closureOutput = useMemo(() => {
    if (demo.kind !== 'closure' || activeSchema.error || activeSchema.attributes.length === 0) {
      return null;
    }
    const parsed = parseAttributeSetInput(closureInput, activeSchema.attributes, {
      allowEmpty: false,
    });
    if (!parsed.ok) {
      return { error: parsed.error.message, result: null };
    }
    try {
      return {
        error: null,
        result: computeClosure(activeSchema.attributes, activeSchema.fds, parsed.value),
      };
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'Lỗi tính bao đóng.', result: null };
    }
  }, [demo.kind, activeSchema, closureInput]);

  const keysOutput = useMemo(() => {
    if (demo.kind !== 'candidate_keys' || activeSchema.error || activeSchema.attributes.length === 0) {
      return null;
    }
    try {
      return {
        error: null,
        result: findAllCandidateKeys(activeSchema.attributes, activeSchema.fds),
      };
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'Vượt giới hạn tìm khóa.', result: null };
    }
  }, [demo.kind, activeSchema]);

  const minimalCoverOutput = useMemo(() => {
    if (demo.kind !== 'minimal_cover' || activeSchema.error || activeSchema.attributes.length === 0) {
      return null;
    }
    try {
      return {
        error: null,
        result: findMinimalCover(activeSchema.attributes, activeSchema.fds),
      };
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'Lỗi tính phủ tối thiểu.', result: null };
    }
  }, [demo.kind, activeSchema]);

  const chaseOutput = useMemo(() => {
    if (
      demo.kind !== 'chase' ||
      activeSchema.error ||
      activeSchema.attributes.length === 0 ||
      !activeSchema.decomposition
    ) {
      return null;
    }
    try {
      return {
        error: null,
        result: testLosslessJoinChase(
          activeSchema.attributes,
          activeSchema.fds,
          activeSchema.decomposition,
        ),
      };
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'Vượt giới hạn Chase.', result: null };
    }
  }, [demo.kind, activeSchema]);

  const normalFormOutput = useMemo(() => {
    if (demo.kind !== 'normal_form' || activeSchema.error || activeSchema.attributes.length === 0) {
      return null;
    }
    try {
      return {
        error: null,
        result: evaluateNormalForms(activeSchema.attributes, activeSchema.fds, {
          assumed1NF: true,
        }),
      };
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'Lỗi phân tích dạng chuẩn.', result: null };
    }
  }, [demo.kind, activeSchema]);

  if (!preset) return null;

  const fdLatex = activeSchema.fds
    .map((f) => `${f.lhs.join('')} \\to ${f.rhs.join('')}`)
    .join(',\\; ');

  return (
    <div className="library-interactive-box">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.5rem',
          flexWrap: 'wrap',
        }}
      >
        <div className="section-label" style={{ marginBottom: 0 }}>
          Công cụ tương tác · FD Engine
        </div>
        <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <Button
            variant={customMode ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => setCustomMode((v) => !v)}
          >
            <Edit3 size={13} />
            <span>{customMode ? 'Đang tự nhập dữ kiện' : 'Tự nhập U và F'}</span>
          </Button>
          <StatusIndicator tone="info" label="Chạy trực tiếp tại trình duyệt" dot={false} />
        </div>
      </div>

      {demo.presets.length > 1 && (
        <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
          {demo.presets.map((p, idx) => (
            <Button
              key={p.label}
              variant={!customMode && idx === presetIdx ? 'primary' : 'secondary'}
              size="sm"
              onClick={() => handleSelectPreset(idx)}
            >
              {p.label}
            </Button>
          ))}
        </div>
      )}

      {customMode && (
        <div
          style={{
            display: 'grid',
            gap: '0.65rem',
            padding: '0.75rem',
            borderRadius: 'var(--radius-sm)',
            border: '1px solid var(--border-default)',
            backgroundColor: 'var(--bg-subtle)',
          }}
        >
          <Input
            label="Tập thuộc tính U (tối đa 14 thuộc tính, cách nhau dấu phẩy)"
            mono
            value={customU}
            onChange={(e) => setCustomU(e.target.value)}
            placeholder="A, B, C, D"
          />
          <Textarea
            label="Tập phụ thuộc hàm F (mỗi dòng 1 PTH dạng AB -> C)"
            mono
            rows={3}
            value={customF}
            onChange={(e) => setCustomF(e.target.value)}
          />
          {demo.kind === 'chase' && (
            <Input
              label="Phép tách ρ (cách nhau dấu ';')"
              mono
              value={customDecomp}
              onChange={(e) => {
                setCustomDecomp(e.target.value);
                setChaseStepIdx(0);
              }}
              placeholder="AB; BC; CD"
            />
          )}
          {activeSchema.error && (
            <FeedbackMessage tone="warning">{activeSchema.error}</FeedbackMessage>
          )}
        </div>
      )}

      {!activeSchema.error && (
        <div
          style={{
            padding: '0.65rem 0.85rem',
            borderRadius: 'var(--radius-sm)',
            border: '1px solid var(--border-default)',
            backgroundColor: 'var(--bg-canvas)',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.35rem',
          }}
        >
          <div className="math-block-wrap">
            <KatexFormula latex={`U = \\{${activeSchema.attributes.join(', ')}\\}`} />
          </div>
          <div className="math-block-wrap">
            <KatexFormula latex={`F = \\{${fdLatex || '\\varnothing'}\\}`} />
          </div>
          {activeSchema.decomposition && (
            <div className="math-block-wrap">
              <KatexFormula
                latex={`\\rho = (${activeSchema.decomposition.map((r, i) => `R_${i + 1}(${r.join('')})`).join(',\\; ')})`}
              />
            </div>
          )}
        </div>
      )}

      {demo.kind === 'closure' && !activeSchema.error && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 220px' }}>
              <Input
                label="Nhập tập thuộc tính X cần tính bao đóng"
                mono
                value={closureInput}
                onChange={(e) => setClosureInput(e.target.value)}
                placeholder="Ví dụ: A, B hoặc AB"
              />
            </div>
            <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
              {activeSchema.attributes.slice(0, 4).map((attr) => (
                <Button
                  key={attr}
                  variant="secondary"
                  size="sm"
                  onClick={() => setClosureInput(attr)}
                >
                  {attr}⁺
                </Button>
              ))}
            </div>
          </div>

          {closureOutput?.error && (
            <FeedbackMessage tone="warning">{closureOutput.error}</FeedbackMessage>
          )}

          {closureOutput?.result && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
              <div style={{ fontSize: 'var(--text-sm)' }}>
                Khởi tạo <span className="font-mono">X⁽⁰⁾ = {closureOutput.result.initial.join(', ')}</span>
              </div>
              {closureOutput.result.steps.length === 0 ? (
                <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
                  Không có phụ thuộc hàm nào được kích hoạt thêm.
                </div>
              ) : (
                <ol
                  style={{
                    margin: 0,
                    paddingLeft: '1.2rem',
                    fontSize: 'var(--text-sm)',
                    display: 'grid',
                    gap: '0.25rem',
                  }}
                >
                  {closureOutput.result.steps.map((s) => (
                    <li key={s.stepIndex}>
                      Áp dụng <span className="font-mono">{formatFd(s.fd)}</span> → thêm{' '}
                      <span className="font-mono">{s.added.join(', ')}</span> ⇒{' '}
                      <span className="font-mono">
                        {'{' + s.closureAfter.join(', ') + '}'}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
              <FeedbackMessage tone="success">
                Kết quả:{' '}
                <strong className="font-mono">
                  ({closureOutput.result.initial.join('')})⁺ = {'{' + closureOutput.result.closure.join(', ') + '}'}
                </strong>
              </FeedbackMessage>
            </div>
          )}
        </div>
      )}

      {demo.kind === 'candidate_keys' && keysOutput?.result && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
              gap: '0.5rem',
            }}
          >
            <div className="section-block" style={{ padding: '0.6rem 0.75rem' }}>
              <div className="section-label" style={{ marginBottom: 2 }}>
                Tập nguồn (TN)
              </div>
              <div className="font-mono">
                {keysOutput.result.partition.tn.length
                  ? `{${keysOutput.result.partition.tn.join(', ')}}`
                  : '∅'}
              </div>
            </div>
            <div className="section-block" style={{ padding: '0.6rem 0.75rem' }}>
              <div className="section-label" style={{ marginBottom: 2 }}>
                Tập đích (TĐ)
              </div>
              <div className="font-mono">
                {keysOutput.result.partition.td.length
                  ? `{${keysOutput.result.partition.td.join(', ')}}`
                  : '∅'}
              </div>
            </div>
            <div className="section-block" style={{ padding: '0.6rem 0.75rem' }}>
              <div className="section-label" style={{ marginBottom: 2 }}>
                Trung gian (TG)
              </div>
              <div className="font-mono">
                {keysOutput.result.partition.tg.length
                  ? `{${keysOutput.result.partition.tg.join(', ')}}`
                  : '∅'}
              </div>
            </div>
          </div>

          <FeedbackMessage tone="success">
            Tất cả khóa ứng viên:{' '}
            <strong className="font-mono">
              {keysOutput.result.keys.map((k) => k.join('')).join(', ')}
            </strong>{' '}
            (đã kiểm tra {keysOutput.result.testedSubsetsCount} tổ hợp từ TG, cắt tỉa{' '}
            {keysOutput.result.prunedSubsetsCount} siêu khóa không tối tiểu).
          </FeedbackMessage>
        </div>
      )}

      {demo.kind === 'minimal_cover' && minimalCoverOutput?.result && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem', fontSize: 'var(--text-sm)' }}>
          <div>
            <strong>Bước 1 (Tách vế phải):</strong>{' '}
            <span className="font-mono">
              {minimalCoverOutput.result.splitFds.map((f) => formatFd(f)).join('; ')}
            </span>
          </div>
          <div>
            <strong>Bước 2 (Sau rút gọn vế trái):</strong>{' '}
            <span className="font-mono">
              {minimalCoverOutput.result.afterLhsReduction.map((f) => formatFd(f)).join('; ')}
            </span>
          </div>
          <FeedbackMessage tone="success">
            <strong>Bước 3 — Phủ tối thiểu Fc:</strong>{' '}
            <span className="font-mono">
              {'{' + minimalCoverOutput.result.minimalCover.map((f) => formatFd(f)).join('; ') + '}'}
            </span>
          </FeedbackMessage>
        </div>
      )}

      {demo.kind === 'normal_form' && normalFormOutput?.result && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem', fontSize: 'var(--text-sm)' }}>
          <div>
            <strong>Các khóa ứng viên:</strong>{' '}
            <span className="font-mono">
              {normalFormOutput.result.candidateKeys.map((k) => k.join('')).join(', ')}
            </span>
          </div>
          <div>
            <strong>Thuộc tính khóa (prime):</strong>{' '}
            <span className="font-mono">
              {normalFormOutput.result.primeAttributes.join(', ') || '∅'}
            </span>
          </div>
          <FeedbackMessage tone="success">
            <strong>Dạng chuẩn cao nhất (giả định 1NF):</strong>{' '}
            <span className="font-mono">{normalFormOutput.result.highestNf}</span>
          </FeedbackMessage>
        </div>
      )}

      {demo.kind === 'chase' && chaseOutput?.result && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
          {(() => {
            const chaseRes = chaseOutput.result;
            const totalSteps = chaseRes.steps.length;
            const clampedIdx = Math.min(chaseStepIdx, totalSteps);
            const activeStep = clampedIdx > 0 ? chaseRes.steps[clampedIdx - 1] : null;
            const matrix =
              clampedIdx === 0
                ? chaseRes.initialMatrix
                : activeStep?.matrixSnapshot ?? chaseRes.finalMatrix;

            const changedCoords = new Set(
              (activeStep?.changes ?? []).map((c) => `${c.row1Based - 1}:${c.colAttribute}`),
            );

            return (
              <>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '0.5rem',
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ fontSize: 'var(--text-sm)' }}>
                    {clampedIdx === 0 ? (
                      <span>Trạng thái khởi tạo (Bước 0/{totalSteps})</span>
                    ) : activeStep ? (
                      <span>
                        Bước {clampedIdx}/{totalSteps}: áp dụng{' '}
                        <strong className="font-mono">{formatFd(activeStep.fd)}</strong> (hàng{' '}
                        {activeStep.matchedRowIndices1Based.join(', ')})
                      </span>
                    ) : null}
                  </div>
                  <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={clampedIdx === 0}
                      onClick={() => setChaseStepIdx(0)}
                    >
                      <RotateCcw size={13} />
                      <span>Đầu</span>
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={clampedIdx === 0}
                      onClick={() => setChaseStepIdx((v) => Math.max(0, v - 1))}
                    >
                      <ChevronLeft size={14} />
                      <span>Lùi</span>
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={clampedIdx >= totalSteps}
                      onClick={() => setChaseStepIdx((v) => Math.min(totalSteps, v + 1))}
                    >
                      <span>Bước kế</span>
                      <ChevronRight size={14} />
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={clampedIdx >= totalSteps}
                      onClick={() => setChaseStepIdx(totalSteps)}
                    >
                      <Play size={13} />
                      <span>Cuối</span>
                    </Button>
                  </div>
                </div>

                <div className="data-table-wrap">
                  <table className="data-table chase-table chase-table-sticky">
                    <thead>
                      <tr>
                        <th className="chase-sticky-col">Lược đồ</th>
                        {chaseRes.attributes.map((attr) => (
                          <th key={attr}>{attr}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {matrix.map((row, rIdx) => {
                        const rowAllA = row.every((cell) => cell.startsWith('a'));
                        return (
                          <tr key={rIdx}>
                            <td
                              className="chase-sticky-col font-mono"
                              style={{
                                fontSize: 'var(--text-xs)',
                                fontWeight: rowAllA ? 700 : 500,
                                color: rowAllA ? 'var(--accent-text)' : undefined,
                                whiteSpace: 'nowrap',
                              }}
                            >
                              R{rIdx + 1}({chaseRes.decomposition[rIdx]?.join('')})
                            </td>
                            {row.map((val, cIdx) => {
                              const attr = chaseRes.attributes[cIdx];
                              const changed = changedCoords.has(`${rIdx}:${attr}`);
                              const isA = val.startsWith('a');
                              return (
                                <td
                                  key={attr}
                                  className="font-mono"
                                  style={{
                                    textAlign: 'center',
                                    fontSize: 'var(--text-xs)',
                                    backgroundColor: changed
                                      ? 'var(--warning-bg)'
                                      : isA
                                        ? 'var(--accent-tint)'
                                        : undefined,
                                    color: changed
                                      ? 'var(--warning-fg)'
                                      : isA
                                        ? 'var(--accent-text)'
                                        : 'var(--text-secondary)',
                                    fontWeight: isA || changed ? 600 : 400,
                                  }}
                                >
                                  <ChaseSubscriptCell value={val} />
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {clampedIdx === totalSteps && (
                  <FeedbackMessage tone={chaseRes.isLossless ? 'success' : 'warning'}>
                    {chaseRes.isLossless ? (
                      <>
                        Kết luận: <strong>Không mất mát thông tin</strong> — các hàng toàn{' '}
                        <span className="font-mono">a</span>:{' '}
                        <strong>hàng {chaseRes.allARowNumbers1Based.join(', ')}</strong>.
                      </>
                    ) : (
                      <>
                        Kết luận: <strong>Mất mát thông tin</strong> (không có hàng nào toàn{' '}
                        <span className="font-mono">a</span> tại điểm cố định).
                      </>
                    )}
                  </FeedbackMessage>
                )}
              </>
            );
          })()}
        </div>
      )}
    </div>
  );
}
