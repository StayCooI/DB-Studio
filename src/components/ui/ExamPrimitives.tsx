import type { ReactNode } from 'react';
import { Clock, Lock, Unlock } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/FormControls';
import { StatusIndicator, type Tone } from '@/components/ui/FeedbackAndNav';

export interface ExamSpecItem {
  label: string;
  value: string;
}

export function ExamSpecsGrid({ items }: { items: ExamSpecItem[] }) {
  return (
    <div className="exam-specs-grid">
      {items.map((item) => (
        <div key={item.label} className="exam-spec-row">
          <span>{item.label}</span>
          <strong>{item.value}</strong>
        </div>
      ))}
    </div>
  );
}

export interface AccessModeOption<T extends string> {
  value: T;
  title: string;
  description: string;
  isOpen?: boolean;
}

export function ExamAccessModeSelector<T extends string>({
  value,
  onChange,
  options,
  label = 'Chế độ tài liệu khi làm bài',
}: {
  value: T;
  onChange: (next: T) => void;
  options: AccessModeOption<T>[];
  label?: string;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
      <div className="section-label" style={{ marginBottom: 0 }}>
        {label}
      </div>
      <div className="exam-access-group" role="radiogroup" aria-label={label}>
        {options.map((opt) => {
          const active = value === opt.value;
          return (
            <label
              key={opt.value}
              className={`exam-access-option ${active ? 'exam-access-option--active' : ''}`.trim()}
            >
              <input
                type="radio"
                name="exam-access-mode"
                checked={active}
                onChange={() => onChange(opt.value)}
                style={{ marginTop: '0.2rem' }}
              />
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.15rem', flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontWeight: 600 }}>
                  {opt.isOpen ? <Unlock size={13} aria-hidden="true" /> : <Lock size={13} aria-hidden="true" />}
                  <span>{opt.title}</span>
                </div>
                <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                  {opt.description}
                </span>
              </div>
            </label>
          );
        })}
      </div>
    </div>
  );
}

interface ExamSetupLayoutProps {
  selectorTitle: string;
  selectorCountLabel?: string;
  searchValue?: string;
  onSearchChange?: (next: string) => void;
  searchPlaceholder?: string;
  selectorFilterSlot?: ReactNode;
  selectorList: ReactNode;
  detailPanel: ReactNode;
  historyPanel?: ReactNode;
}

export function ExamSetupLayout({
  selectorTitle,
  selectorCountLabel,
  searchValue,
  onSearchChange,
  searchPlaceholder = 'Tìm bộ đề...',
  selectorFilterSlot,
  selectorList,
  detailPanel,
  historyPanel,
}: ExamSetupLayoutProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <div className="exam-setup-grid">
        <section className="section-block" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
            <div className="section-label" style={{ marginBottom: 0 }}>
              {selectorTitle}
            </div>
            {selectorCountLabel && (
              <StatusIndicator tone="neutral" label={selectorCountLabel} dot={false} />
            )}
          </div>

          {onSearchChange && (
            <Input
              value={searchValue ?? ''}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
            />
          )}

          {selectorFilterSlot}

          <div className="exam-selector-list">{selectorList}</div>
        </section>

        <section className="section-block exam-detail-card">
          {detailPanel}
        </section>
      </div>

      {historyPanel}
    </div>
  );
}

interface ExamSessionHeaderProps {
  title: string;
  subtitle?: string;
  badges?: { label: string; tone?: Tone }[];
  timerText?: string | null;
  timerUrgency?: 'normal' | 'warning' | 'urgent';
  saveBadge?: ReactNode;
  actions?: ReactNode;
}

export function ExamSessionHeader({
  title,
  subtitle,
  badges = [],
  timerText,
  timerUrgency = 'normal',
  saveBadge,
  actions,
}: ExamSessionHeaderProps) {
  const timerTone: Tone =
    timerUrgency === 'urgent' ? 'error' : timerUrgency === 'warning' ? 'warning' : 'info';

  return (
    <div className="exam-session-bar">
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 'var(--text-base)' }}>{title}</strong>
          {badges.map((b, i) => (
            <StatusIndicator key={`${b.label}-${i}`} tone={b.tone ?? 'neutral'} label={b.label} dot={false} />
          ))}
        </div>
        {subtitle && (
          <span className="font-mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
            {subtitle}
          </span>
        )}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
        {saveBadge}
        {timerText && (
          <span
            className="font-mono"
            aria-label={`Thời gian còn lại: ${timerText}`}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.35rem',
            }}
          >
            <Clock size={14} aria-hidden="true" />
            <StatusIndicator tone={timerTone} label={`Còn ${timerText}`} dot={false} />
          </span>
        )}
        {actions}
      </div>
    </div>
  );
}

export interface ExamKpiItem {
  label: string;
  value: string | number;
  tone?: 'default' | 'success' | 'error' | 'warning';
}

export function ExamResultSummaryStrip({ items }: { items: ExamKpiItem[] }) {
  return (
    <div className="exam-kpi-grid">
      {items.map((item) => {
        const color =
          item.tone === 'success'
            ? 'var(--success-fg)'
            : item.tone === 'error'
              ? 'var(--error-fg)'
              : item.tone === 'warning'
                ? 'var(--warning-fg)'
                : 'var(--text-primary)';
        return (
          <div key={item.label} className="exam-kpi-card">
            <span className="exam-kpi-card__label">{item.label}</span>
            <span className="exam-kpi-card__value" style={{ color }}>
              {item.value}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function ExamRetryWrongButton({
  onClick,
  label = 'Làm lại câu này',
}: {
  onClick: () => void;
  label?: string;
}) {
  return (
    <Button variant="secondary" size="sm" onClick={onClick}>
      {label}
    </Button>
  );
}
