import type { ReactNode, RefObject } from 'react';
import { Bookmark, ChevronLeft, ChevronRight, Flag } from 'lucide-react';
import { Button } from './Button';

export interface WorkspaceToolbarAction {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  icon?: ReactNode;
  title?: string;
}

export interface WorkspaceToolbarToggle {
  active: boolean;
  label: string;
  activeLabel: string;
  variant?: 'bookmark' | 'flag';
  onToggle: () => void;
  disabled?: boolean;
}

interface WorkspaceActionToolbarProps {
  title: string;
  statusBadge?: ReactNode;
  statusSlotExtra?: ReactNode;
  saveIndicator?: ReactNode;
  currentIndex: number;
  totalCount: number;
  onPrev: () => void;
  onNext: () => void;
  prevLabel?: string;
  nextLabel?: string;
  toggle?: WorkspaceToolbarToggle;
  primaryAction?: WorkspaceToolbarAction;
  extraActions?: ReactNode;
  contextBanner?: ReactNode;
}

export function WorkspaceActionToolbar({
  title,
  statusBadge,
  statusSlotExtra,
  saveIndicator,
  currentIndex,
  totalCount,
  onPrev,
  onNext,
  prevLabel = 'Câu trước',
  nextLabel = 'Câu tiếp',
  toggle,
  primaryAction,
  extraActions,
  contextBanner,
}: WorkspaceActionToolbarProps) {
  const safeIndex = totalCount > 0 ? Math.max(0, Math.min(totalCount - 1, currentIndex)) : -1;
  const counterLabel = totalCount > 0 && safeIndex >= 0 ? `${safeIndex + 1}/${totalCount}` : '0/0';

  return (
    <div className="workspace-action-toolbar" role="toolbar" aria-label={`Thanh thao tác ${title}`}>
      <div className="workspace-action-toolbar__row">
        <div className="workspace-action-toolbar__meta">
          <span className="workspace-action-toolbar__title">{title}</span>
          {statusBadge}
          {statusSlotExtra}
        </div>
        <div className="workspace-action-toolbar__meta">
          {saveIndicator}
          {toggle && (
            <Button
              variant={toggle.active ? 'primary' : 'secondary'}
              size="sm"
              onClick={toggle.onToggle}
              disabled={toggle.disabled}
              aria-pressed={toggle.active}
            >
              {toggle.variant === 'flag' ? (
                <Flag size={13} fill={toggle.active ? 'currentColor' : 'none'} />
              ) : (
                <Bookmark size={13} fill={toggle.active ? 'currentColor' : 'none'} />
              )}
              <span>{toggle.active ? toggle.activeLabel : toggle.label}</span>
            </Button>
          )}
        </div>
      </div>

      <div className="workspace-action-toolbar__row">
        <div className="workspace-action-toolbar__nav">
          <Button
            variant="secondary"
            size="sm"
            disabled={safeIndex <= 0}
            onClick={onPrev}
          >
            <ChevronLeft size={14} />
            <span>{prevLabel}</span>
          </Button>
          <span className="workspace-action-toolbar__counter font-mono" aria-live="polite">
            {counterLabel}
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={safeIndex < 0 || safeIndex >= totalCount - 1}
            onClick={onNext}
          >
            <span>{nextLabel}</span>
            <ChevronRight size={14} />
          </Button>
        </div>

        <div className="workspace-action-toolbar__actions">
          {extraActions}
          {primaryAction && (
            <Button
              variant={primaryAction.variant ?? 'primary'}
              size="sm"
              disabled={primaryAction.disabled}
              onClick={primaryAction.onClick}
              title={primaryAction.title}
            >
              {primaryAction.icon}
              <span>{primaryAction.label}</span>
            </Button>
          )}
        </div>
      </div>

      {contextBanner}
    </div>
  );
}

interface AnswerPaneFrameProps {
  toolbar: ReactNode;
  children: ReactNode;
  scrollRef?: RefObject<HTMLDivElement | null>;
  ariaLabel?: string;
  bodyClassName?: string;
}

export function AnswerPaneFrame({
  toolbar,
  children,
  scrollRef,
  ariaLabel = 'Không gian làm bài',
  bodyClassName,
}: AnswerPaneFrameProps) {
  return (
    <section className="answer-pane-frame" aria-label={ariaLabel}>
      <div className="answer-pane-frame__header">{toolbar}</div>
      <div
        ref={scrollRef}
        className={`answer-pane-frame__scroll ${bodyClassName ?? ''}`.trim()}
      >
        {children}
      </div>
    </section>
  );
}
