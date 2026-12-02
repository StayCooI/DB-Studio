import { useCallback, useRef, useState, type ReactNode } from 'react';

interface ResizablePanelsProps {
  left: ReactNode;
  right: ReactNode;
  initialLeftPercent?: number;
  minLeftPercent?: number;
  maxLeftPercent?: number;
  leftPaneRef?: React.RefObject<HTMLDivElement | null>;
  rightPaneRef?: React.RefObject<HTMLDivElement | null>;
}

export function ResizablePanels({
  left,
  right,
  initialLeftPercent = 45,
  minLeftPercent = 28,
  maxLeftPercent = 72,
  leftPaneRef,
  rightPaneRef,
}: ResizablePanelsProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [leftPercent, setLeftPercent] = useState(initialLeftPercent);
  const [dragging, setDragging] = useState(false);

  const clamp = useCallback(
    (pct: number) => Math.min(maxLeftPercent, Math.max(minLeftPercent, pct)),
    [minLeftPercent, maxLeftPercent],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    const el = containerRef.current;
    if (!el) return;
    setDragging(true);

    const onMove = (moveEvent: PointerEvent) => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((moveEvent.clientX - rect.left) / rect.width) * 100;
      setLeftPercent(clamp(Math.round(pct * 10) / 10));
    };

    const onUp = () => {
      setDragging(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setLeftPercent((p) => clamp(p - 2));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setLeftPercent((p) => clamp(p + 2));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setLeftPercent(initialLeftPercent);
    }
  };

  return (
    <div ref={containerRef} className="ui-split split-responsive">
      <div
        ref={leftPaneRef}
        className="ui-split-pane split-left-pane"
        style={{ width: `${leftPercent}%` }}
      >
        {left}
      </div>
      <button
        type="button"
        role="separator"
        aria-orientation="vertical"
        aria-label="Kéo để thay đổi kích thước hai khung"
        aria-valuemin={minLeftPercent}
        aria-valuemax={maxLeftPercent}
        aria-valuenow={Math.round(leftPercent)}
        className={`ui-split-handle ${dragging ? 'ui-split-handle--dragging' : ''}`.trim()}
        onPointerDown={handlePointerDown}
        onKeyDown={handleKeyDown}
        title="Kéo hoặc nhấn mũi tên Trái/Phải để chỉnh tỷ lệ"
      />
      <div
        ref={rightPaneRef}
        className="ui-split-pane split-right-pane"
        style={{ width: `${100 - leftPercent}%` }}
      >
        {right}
      </div>
    </div>
  );
}
