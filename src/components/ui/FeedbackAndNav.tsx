import { useEffect, useRef, type ReactNode } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Bookmark,
  Check,
  CheckCircle2,
  FileText,
  Info,
  X,
} from 'lucide-react';
import type { DraftCheckStatus, QuestionSource } from '@/types/spec';

export type Tone = 'neutral' | 'success' | 'error' | 'warning' | 'info';

interface StatusIndicatorProps {
  tone?: Tone;
  label: string;
  dot?: boolean;
}

export function StatusIndicator({ tone = 'neutral', label, dot = true }: StatusIndicatorProps) {
  return (
    <span className={`ui-status ui-status--${tone}`}>
      {dot && <span className="ui-status-dot" aria-hidden="true" />}
      <span>{label}</span>
    </span>
  );
}

interface SourceLabelProps {
  source: QuestionSource;
}

export function formatYearMetadata(year: string | null | undefined): string | null {
  if (!year) return null;
  const trimmed = year.trim();
  if (!trimmed || /^K\d+$/i.test(trimmed)) return null;
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (isoMatch) return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;
  return `Năm ${trimmed}`;
}

export function SourceLabel({ source }: SourceLabelProps) {
  const parts: string[] = [];
  if (source.exam) parts.push(source.exam);
  const yearLabel = formatYearMetadata(source.year);
  if (yearLabel) parts.push(yearLabel);
  if (source.shift) parts.push(source.shift);
  if (source.page != null) parts.push(`Trang ${source.page}`);
  if (source.questionNumber) parts.push(source.questionNumber);

  const isSynthetic = source.isSynthetic;
  const text =
    parts.length > 0
      ? parts.join(' · ')
      : isSynthetic
        ? source.derivedFrom
          ? `Biến thể tự biên soạn (từ ${source.derivedFrom})`
          : 'Biến thể tự biên soạn'
        : source.note ?? 'Chưa rõ nguồn';

  return (
    <span
      className={`ui-source-label ${isSynthetic ? 'ui-source-label--demo' : ''}`.trim()}
      title={source.note ?? undefined}
    >
      <FileText size={13} aria-hidden="true" />
      <span>{text}</span>
    </span>
  );
}

interface ProgressIndicatorProps {
  label: string;
  value: number;
  max: number;
}

export function ProgressIndicator({ label, value, max }: ProgressIndicatorProps) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <div className="ui-progress">
      <div className="ui-progress-head">
        <span>{label}</span>
        <span className="font-mono" style={{ fontSize: 'var(--text-xs)' }}>
          {value}/{max} ({pct}%)
        </span>
      </div>
      <div className="ui-progress-track" role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={max}>
        <div className="ui-progress-fill" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

interface FeedbackMessageProps {
  tone: Exclude<Tone, 'neutral'>;
  children: ReactNode;
}

export function FeedbackMessage({ tone, children }: FeedbackMessageProps) {
  const Icon =
    tone === 'success'
      ? CheckCircle2
      : tone === 'error'
        ? AlertCircle
        : tone === 'warning'
          ? AlertTriangle
          : Info;

  return (
    <div className={`ui-feedback ui-feedback--${tone}`} role="status">
      <Icon size={17} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}

interface TooltipProps {
  label: string;
  children: ReactNode;
}

export function Tooltip({ label, children }: TooltipProps) {
  return (
    <span className="ui-tooltip-wrap">
      {children}
      <span className="ui-tooltip-bubble" role="tooltip">
        {label}
      </span>
    </span>
  );
}

export interface QuestionNavItem {
  id: string;
  shortLabel: string;
  title: string;
  status?: DraftCheckStatus | 'in_progress';
  bookmarked?: boolean;
}

interface QuestionNavigationProps {
  items: QuestionNavItem[];
  activeId: string;
  onSelect: (id: string) => void;
}

export function QuestionNavigation({ items, activeId, onSelect }: QuestionNavigationProps) {
  const navRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const container = navRef.current;
    if (!container) return;
    const activeBtn = container.querySelector<HTMLElement>('[aria-current="step"]');
    if (!activeBtn) return;
    const cRect = container.getBoundingClientRect();
    const bRect = activeBtn.getBoundingClientRect();
    const outOfViewVert = bRect.top < cRect.top || bRect.bottom > cRect.bottom;
    const outOfViewHoriz = bRect.left < cRect.left || bRect.right > cRect.right;
    if (outOfViewVert || outOfViewHoriz) {
      activeBtn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [activeId]);

  return (
    <nav ref={navRef} className="q-rail" aria-label="Điều hướng câu hỏi">
      {items.map((item) => {
        const isActive = item.id === activeId;
        const statusClass =
          item.status === 'correct'
            ? 'q-rail-item--correct'
            : item.status === 'incorrect'
              ? 'q-rail-item--incorrect'
              : item.status === 'partial' || item.status === 'manual_review'
                ? 'q-rail-item--partial'
                : item.status === 'in_progress'
                  ? 'q-rail-item--in-progress'
                  : '';
        const statusDesc =
          item.status === 'correct'
            ? 'Đúng'
            : item.status === 'incorrect'
              ? 'Sai'
              : item.status === 'invalid_input'
                ? 'Lỗi cú pháp'
                : item.status === 'partial'
                  ? 'Đúng một phần'
                  : item.status === 'manual_review'
                    ? 'Cần tự đối chiếu'
                    : item.status === 'in_progress'
                      ? 'Đang làm'
                      : 'Chưa làm';
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelect(item.id)}
            aria-current={isActive ? 'step' : undefined}
            aria-label={`${item.shortLabel}: ${item.title} (${statusDesc}${item.bookmarked ? ', đã đánh dấu ôn lại' : ''})`}
            title={`${item.title} · ${statusDesc}`}
            className={`q-rail-item ${isActive ? 'q-rail-item--active' : ''} ${statusClass}`.trim()}
          >
            <span>{item.shortLabel}</span>
            {item.status === 'correct' && (
              <Check size={10} className="q-rail-status-icon" aria-hidden="true" />
            )}
            {item.status === 'incorrect' && (
              <X size={10} className="q-rail-status-icon" aria-hidden="true" />
            )}
            {item.bookmarked && (
              <span className="q-rail-bookmark" title="Đã đánh dấu ôn lại" aria-hidden="true">
                <Bookmark size={9} fill="currentColor" />
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
}
