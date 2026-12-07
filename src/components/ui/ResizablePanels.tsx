import { useCallback, useRef, useState, type ReactNode } from 'react';
import { readLayoutNumber, resetLayoutPreference, writeLayoutNumber } from '@/lib/layoutPreferences';

interface ResizablePanelsProps {
  left: ReactNode;
  right: ReactNode;
  initialLeftPercent?: number;
  minLeftPercent?: number;
  maxLeftPercent?: number;
  storageKey?: string;
  variant?: 'workspace' | 'inline';
  ariaLabel?: string;
  onResize?: (leftPercent: number) => void;
  leftPaneRef?: React.RefObject<HTMLDivElement | null>;
  rightPaneRef?: React.RefObject<HTMLDivElement | null>;
}

export function ResizablePanels({
  left,
  right,
  initialLeftPercent = 45,
  minLeftPercent = 28,
  maxLeftPercent = 72,
  storageKey,
  variant = 'workspace',
  ariaLabel = 'Kéo để thay đổi kích thước hai khung',
  onResize,
  leftPaneRef,
  rightPaneRef,
}: ResizablePanelsProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [leftPercent, setLeftPercent] = useState<number>(() =>
    storageKey
      ? readLayoutNumber(storageKey, initialLeftPercent, minLeftPercent, maxLeftPercent)
      : initialLeftPercent,
  );
  const [dragging, setDragging] = useState(false);

  const clamp = useCallback(
    (pct: number) => Math.min(maxLeftPercent, Math.max(minLeftPercent, pct)),
    [minLeftPercent, maxLeftPercent],
  );

  const applyPercent = useCallback(
    (pct: number) => {
      const next = clamp(Math.round(pct * 10) / 10);
      setLeftPercent(next);
      if (storageKey) {
        writeLayoutNumber(storageKey, next);
      }
      onResize?.(next);
      if (typeof window !== 'undefined') {
        window.requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
      }
    },
    [clamp, onResize, storageKey],
  );

  const resetPercent = useCallback(() => {
    setLeftPercent(initialLeftPercent);
    if (storageKey) {
      resetLayoutPreference(storageKey);
    }
    onResize?.(initialLeftPercent);
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
    }
  }, [initialLeftPercent, onResize, storageKey]);

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = containerRef.current;
    if (!el) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDragging(true);
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMove = (moveEvent: PointerEvent) => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((moveEvent.clientX - rect.left) / rect.width) * 100;
      applyPercent(pct);
    };

    const onUp = () => {
      setDragging(false);
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      applyPercent(leftPercent - 2);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      applyPercent(leftPercent + 2);
    } else if (e.key === 'Home') {
      e.preventDefault();
      resetPercent();
    }
  };

  return (
    <div
      ref={containerRef}
      className={`ui-split split-responsive ${variant === 'inline' ? 'ui-split--inline' : ''}`.trim()}
    >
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
        aria-label={ariaLabel}
        aria-valuemin={minLeftPercent}
        aria-valuemax={maxLeftPercent}
        aria-valuenow={Math.round(leftPercent)}
        className={`ui-split-handle ${dragging ? 'ui-split-handle--dragging' : ''}`.trim()}
        onPointerDown={handlePointerDown}
        onKeyDown={handleKeyDown}
        onDoubleClick={resetPercent}
        title="Kéo, dùng mũi tên Trái/Phải hoặc nhấp đúp để đặt lại tỷ lệ"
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
