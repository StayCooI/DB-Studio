import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Play, RotateCcw } from 'lucide-react';
import type { KnowledgeInteractiveDemo } from '@/types/spec';
import {
  computeClosure,
  findAllCandidateKeys,
  findMinimalCover,
  formatFd,
  parseAttributeSetInput,
  testLosslessJoinChase,
} from '@/engine/fd';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/FormControls';
import { FeedbackMessage, StatusIndicator } from '@/components/ui/FeedbackAndNav';
import { KatexFormula } from '@/components/ui/MathText';

interface KnowledgeInteractivePanelProps {
  demo: KnowledgeInteractiveDemo;
}

export function KnowledgeInteractivePanel({ demo }: KnowledgeInteractivePanelProps) {
  const [presetIdx, setPresetIdx] = useState(0);
  const preset = demo.presets[presetIdx] ?? demo.presets[0];

  const [closureInput, setClosureInput] = useState(
    preset?.targetSet?.join(', ') ?? preset?.attributes.slice(0, 2).join(', ') ?? '',
  );
  const [chaseStepIdx, setChaseStepIdx] = useState(0);

  useEffect(() => {
    const nextPreset = demo.presets[0];
    setPresetIdx(0);
    setClosureInput(
      nextPreset?.targetSet?.join(', ') ?? nextPreset?.attributes.slice(0, 2).join(', ') ?? '',
    );
    setChaseStepIdx(0);
  }, [demo]);

  const handleSelectPreset = (idx: number) => {
    const next = demo.presets[idx];
    setPresetIdx(idx);
    setChaseStepIdx(0);
    if (next) {
      setClosureInput(next.targetSet?.join(', ') ?? next.attributes.slice(0, 2).join(', '));
    }
  };

  const closureOutput = useMemo(() => {
    if (demo.kind !== 'closure' || !preset) return null;
    const parsed = parseAttributeSetInput(closureInput, preset.attributes, { allowEmpty: false });
    if (!parsed.ok) {
      return { error: parsed.error.message, result: null };
    }
    return {
      error: null,
      result: computeClosure(preset.attributes, preset.fds, parsed.value),
    };
  }, [demo.kind, preset, closureInput]);

  const keysOutput = useMemo(() => {
    if (demo.kind !== 'candidate_keys' || !preset) return null;
    return findAllCandidateKeys(preset.attributes, preset.fds);
  }, [demo.kind, preset]);

  const minimalCoverOutput = useMemo(() => {
    if (demo.kind !== 'minimal_cover' || !preset) return null;
    return findMinimalCover(preset.attributes, preset.fds);
  }, [demo.kind, preset]);

  const chaseOutput = useMemo(() => {
    if (demo.kind !== 'chase' || !preset || !preset.decomposition) return null;
    return testLosslessJoinChase(preset.attributes, preset.fds, preset.decomposition);
  }, [demo.kind, preset]);

  if (!preset) return null;

  const fdLatex = preset.fds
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
          Thử nghiệm trực tiếp bằng FD Engine
        </div>
        <StatusIndicator tone="info" label="Tính toán kiểm chứng" dot={false} />
      </div>

      {demo.presets.length > 1 && (
        <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
          {demo.presets.map((p, idx) => (
            <Button
              key={p.label}
              variant={idx === presetIdx ? 'primary' : 'secondary'}
              size="sm"
              onClick={() => handleSelectPreset(idx)}
            >
              {p.label}
            </Button>
          ))}
        </div>
      )}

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
          <KatexFormula latex={`U = \\{${preset.attributes.join(', ')}\\}`} />
        </div>
        <div className="math-block-wrap">
          <KatexFormula latex={`F = \\{${fdLatex}\\}`} />
        </div>
        {preset.decomposition && (
          <div className="math-block-wrap">
            <KatexFormula
              latex={`\\rho = (${preset.decomposition.map((r, i) => `R_${i + 1}(${r.join('')})`).join(',\\; ')})`}
            />
          </div>
        )}
      </div>

      {demo.kind === 'closure' && (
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
              {preset.attributes.slice(0, 4).map((attr) => (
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

      {demo.kind === 'candidate_keys' && keysOutput && (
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
                {keysOutput.partition.tn.length ? `{${keysOutput.partition.tn.join(', ')}}` : '∅'}
              </div>
            </div>
            <div className="section-block" style={{ padding: '0.6rem 0.75rem' }}>
              <div className="section-label" style={{ marginBottom: 2 }}>
                Tập đích (TĐ)
              </div>
              <div className="font-mono">
                {keysOutput.partition.td.length ? `{${keysOutput.partition.td.join(', ')}}` : '∅'}
              </div>
            </div>
            <div className="section-block" style={{ padding: '0.6rem 0.75rem' }}>
              <div className="section-label" style={{ marginBottom: 2 }}>
                Trung gian (TG)
              </div>
              <div className="font-mono">
                {keysOutput.partition.tg.length ? `{${keysOutput.partition.tg.join(', ')}}` : '∅'}
              </div>
            </div>
          </div>

          <FeedbackMessage tone="success">
            Tất cả khóa ứng viên:{' '}
            <strong className="font-mono">
              {keysOutput.keys.map((k) => k.join('')).join(', ')}
            </strong>{' '}
            (đã kiểm tra {keysOutput.testedSubsetsCount} tổ hợp từ TG, cắt tỉa{' '}
            {keysOutput.prunedSubsetsCount} siêu khóa không tối tiểu).
          </FeedbackMessage>
        </div>
      )}

      {demo.kind === 'minimal_cover' && minimalCoverOutput && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem', fontSize: 'var(--text-sm)' }}>
          <div>
            <strong>Bước 1 (Tách vế phải):</strong>{' '}
            <span className="font-mono">
              {minimalCoverOutput.splitFds.map((f) => formatFd(f)).join('; ')}
            </span>
          </div>
          <div>
            <strong>Bước 2 (Sau rút gọn vế trái):</strong>{' '}
            <span className="font-mono">
              {minimalCoverOutput.afterLhsReduction.map((f) => formatFd(f)).join('; ')}
            </span>
          </div>
          <FeedbackMessage tone="success">
            <strong>Bước 3 — Phủ tối thiểu Fc:</strong>{' '}
            <span className="font-mono">
              {'{' + minimalCoverOutput.minimalCover.map((f) => formatFd(f)).join('; ') + '}'}
            </span>
          </FeedbackMessage>
        </div>
      )}

      {demo.kind === 'chase' && chaseOutput && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
          {(() => {
            const totalSteps = chaseOutput.steps.length;
            const clampedIdx = Math.min(chaseStepIdx, totalSteps);
            const activeStep = clampedIdx > 0 ? chaseOutput.steps[clampedIdx - 1] : null;
            const matrix =
              clampedIdx === 0
                ? chaseOutput.initialMatrix
                : activeStep?.matrixSnapshot ?? chaseOutput.finalMatrix;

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
                        {chaseOutput.attributes.map((attr) => (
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
                                color: rowAllA ? 'var(--accent)' : undefined,
                                whiteSpace: 'nowrap',
                              }}
                            >
                              R{rIdx + 1}({chaseOutput.decomposition[rIdx]?.join('')})
                            </td>
                            {row.map((val, cIdx) => {
                              const attr = chaseOutput.attributes[cIdx];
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
                                        ? 'var(--accent)'
                                        : 'var(--text-secondary)',
                                    fontWeight: isA || changed ? 600 : 400,
                                  }}
                                >
                                  {val}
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
                  <FeedbackMessage tone={chaseOutput.isLossless ? 'success' : 'warning'}>
                    {chaseOutput.isLossless ? (
                      <>
                        Kết luận: <strong>Không mất mát thông tin</strong> — các hàng toàn{' '}
                        <span className="font-mono">a</span>:{' '}
                        <strong>hàng {chaseOutput.allARowNumbers1Based.join(', ')}</strong>.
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
