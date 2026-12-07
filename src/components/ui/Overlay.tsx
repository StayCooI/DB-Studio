import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { Button } from './Button';

interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  wide?: boolean;
  children: ReactNode;
  footer?: ReactNode;
}

export function Dialog({
  open,
  onClose,
  title,
  description,
  wide = false,
  children,
  footer,
}: DialogProps) {
  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="ui-overlay-backdrop ui-overlay-backdrop--center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ui-dialog-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={`ui-dialog ${wide ? 'ui-dialog--wide' : ''}`.trim()}>
        <div className="ui-dialog-header">
          <div>
            <h3 id="ui-dialog-title">{title}</h3>
            {description && (
              <p style={{ color: 'var(--text-secondary)', fontSize: 'var(--text-xs)', marginTop: 4 }}>
                {description}
              </p>
            )}
          </div>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="Đóng hộp thoại">
            <X size={16} />
          </Button>
        </div>
        <div className="ui-dialog-body">{children}</div>
        {footer && <div className="ui-dialog-footer">{footer}</div>}
      </div>
    </div>
  );
}

interface DrawerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  resizable?: boolean;
  minWidth?: number;
  maxWidth?: number;
  dragging?: boolean;
  onResizePointerDown?: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onResizeKeyDown?: (e: React.KeyboardEvent<HTMLButtonElement>) => void;
  onResizeReset?: () => void;
}

export function Drawer({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  width,
  resizable = false,
  minWidth = 300,
  maxWidth = 760,
  dragging = false,
  onResizePointerDown,
  onResizeKeyDown,
  onResizeReset,
}: DrawerProps) {
  const drawerRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!open) return;
    const prevFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    drawerRef.current?.focus({ preventScroll: true });
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('keydown', handleKey);
      prevFocused?.focus({ preventScroll: true });
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="ui-overlay-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ui-drawer-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        ref={drawerRef}
        tabIndex={-1}
        className="ui-drawer"
        style={resizable && width ? { width: `${width}px`, maxWidth: '94vw' } : undefined}
      >
        {resizable && (
          <button
            type="button"
            role="separator"
            aria-orientation="vertical"
            aria-label="Kéo để thay đổi chiều rộng ngăn kiến thức"
            aria-valuemin={minWidth}
            aria-valuemax={maxWidth}
            aria-valuenow={width}
            className={`ui-drawer-resize-handle ${dragging ? 'ui-drawer-resize-handle--dragging' : ''}`.trim()}
            onPointerDown={onResizePointerDown}
            onKeyDown={onResizeKeyDown}
            onDoubleClick={onResizeReset}
            title="Kéo hoặc dùng mũi tên Trái/Phải để chỉnh độ rộng (nhấp đúp để đặt lại)"
          />
        )}
        <div className="ui-drawer-header">
          <div>
            {subtitle && (
              <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginBottom: 4 }}>
                {subtitle}
              </div>
            )}
            <h3 id="ui-drawer-title">{title}</h3>
          </div>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="Đóng ngăn kiến thức">
            <X size={16} />
          </Button>
        </div>
        <div className="ui-drawer-body">{children}</div>
        {footer && <div className="ui-drawer-footer">{footer}</div>}
      </aside>
    </div>
  );
}
