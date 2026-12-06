import { useState } from 'react';
import { ChevronDown, ChevronRight, Lightbulb, Lock } from 'lucide-react';
import type { QuestionHints } from '@/types/spec';
import { Button } from '@/components/ui/Button';
import { MathText } from '@/components/ui/MathText';

interface ProgressiveHintsProps {
  hints: QuestionHints;
  revealedLevel: 0 | 1 | 2 | 3;
  collapsed: Record<1 | 2 | 3, boolean>;
  onRevealNext: () => void;
  onToggleCollapse: (level: 1 | 2 | 3) => void;
  disabledInExam?: boolean;
  sqlMode?: boolean;
}

const HINT_META: { level: 1 | 2 | 3; title: string; key: keyof QuestionHints }[] = [
  { level: 1, title: 'Cấp 1 · Hướng tư duy', key: 'level1' },
  { level: 2, title: 'Cấp 2 · Phương pháp giải', key: 'level2' },
  { level: 3, title: 'Cấp 3 · Lời giải chi tiết', key: 'solution' },
];

export function ProgressiveHints({
  hints,
  revealedLevel,
  collapsed,
  onRevealNext,
  onToggleCollapse,
  disabledInExam = false,
  sqlMode = false,
}: ProgressiveHintsProps) {
  const [confirmSolutionOpen, setConfirmSolutionOpen] = useState(false);

  if (disabledInExam) {
    return null;
  }

  const nextLevel = revealedLevel < 3 ? ((revealedLevel + 1) as 1 | 2 | 3) : null;
  const nextLabel =
    nextLevel === 1
      ? sqlMode ? 'Mở gợi ý 1 (Nhận diện dạng bài)' : 'Mở gợi ý 1 (Hướng tư duy)'
      : nextLevel === 2
        ? 'Mở gợi ý 2 (Phương pháp giải)'
        : nextLevel === 3
          ? sqlMode ? 'Mở gợi ý 3' : 'Mở lời giải chi tiết'
          : null;

  const handleRequestNext = () => {
    if (nextLevel === 3 && !confirmSolutionOpen) {
      setConfirmSolutionOpen(true);
      return;
    }
    setConfirmSolutionOpen(false);
    onRevealNext();
  };

  return (
    <section
      aria-label="Gợi ý theo cấp độ"
      style={{
        borderTop: '1px solid var(--border-default)',
        paddingTop: '1rem',
        display: 'flex',
        flexDirection: 'column',
        gap: '0.65rem',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '0.5rem',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.45rem',
            fontSize: 'var(--text-sm)',
            fontWeight: 600,
            color: 'var(--text-secondary)',
          }}
        >
          <Lightbulb size={15} />
          <span>Gợi ý từng bước ({revealedLevel}/3 đã mở)</span>
        </div>

        {nextLabel && !confirmSolutionOpen && (
          <Button variant="secondary" size="sm" onClick={handleRequestNext}>
            {nextLevel === 3 && <Lock size={13} />}
            <span>{nextLabel}</span>
          </Button>
        )}
      </div>

      {confirmSolutionOpen && nextLevel === 3 && (
        <div
          className="ui-feedback ui-feedback--warning"
          style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}
        >
          <span>{sqlMode ? 'Gợi ý 3 có thể chứa lời giải đầy đủ. Bạn muốn mở?' : 'Bạn muốn xem lời giải chi tiết ngay bây giờ?'}</span>
          <div style={{ display: 'flex', gap: '0.45rem' }}>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setConfirmSolutionOpen(false)}
            >
              Chưa mở
            </Button>
            <Button variant="primary" size="sm" onClick={handleRequestNext}>
              Xác nhận mở lời giải
            </Button>
          </div>
        </div>
      )}

      {revealedLevel > 0 && (
        <div className="hints-stack">
          {HINT_META.filter((m) => m.level <= revealedLevel).map((meta) => {
            const isCollapsed = collapsed[meta.level];
            return (
              <div key={meta.level} className="hint-box">
                <button
                  type="button"
                  className="hint-box-header"
                  aria-expanded={!isCollapsed}
                  onClick={() => onToggleCollapse(meta.level)}
                >
                  <span>{sqlMode && meta.level === 1 ? 'Cấp 1 · Nhận diện dạng bài' : sqlMode && meta.level === 3 ? 'Cấp 3 · Khung SQL hoặc lời giải' : meta.title}</span>
                  {isCollapsed ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
                </button>
                {!isCollapsed && (
                  <div className="hint-box-body">
                    <MathText text={hints[meta.key]} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
