import { useMemo, useState } from 'react';
import { ArrowRight, Calendar, CheckCircle2, Circle, Clock } from 'lucide-react';
import type {
  AppRoute,
  DayStatus,
  ExamDatesConfig,
  RoadmapDayDemo,
} from '@/types/spec';
import { EXAM_MILESTONES, ROADMAP_DAYS_DEMO } from '@/data/roadmapDemo';
import {
  daysUntilDate,
  formatCountdownLabel,
  formatVietnameseDate,
} from '@/lib/dateUtils';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/FormControls';
import {
  FeedbackMessage,
  ProgressIndicator,
  StatusIndicator,
} from '@/components/ui/FeedbackAndNav';

interface RoadmapScreenProps {
  examDates: ExamDatesConfig;
  onUpdateExamDates: (next: ExamDatesConfig) => void;
  activeTheoryQuestionId: string;
  onOpenQuestion: (questionId: string) => void;
  onNavigate: (route: AppRoute) => void;
}

const STATUS_META: Record<
  DayStatus,
  { label: string; tone: 'neutral' | 'info' | 'success' }
> = {
  unstarted: { label: 'Chưa học', tone: 'neutral' },
  in_progress: { label: 'Đang học', tone: 'info' },
  completed: { label: 'Hoàn thành', tone: 'success' },
};

export function RoadmapScreen({
  examDates,
  onUpdateExamDates,
  activeTheoryQuestionId,
  onOpenQuestion,
  onNavigate,
}: RoadmapScreenProps) {
  const [selectedDayNum, setSelectedDayNum] = useState<number>(2);
  const [editingDates, setEditingDates] = useState(false);

  const completedCount = useMemo(
    () => ROADMAP_DAYS_DEMO.filter((d) => d.status === 'completed').length,
    [],
  );
  const inProgressCount = useMemo(
    () => ROADMAP_DAYS_DEMO.filter((d) => d.status === 'in_progress').length,
    [],
  );

  const selectedDay: RoadmapDayDemo =
    ROADMAP_DAYS_DEMO.find((d) => d.day === selectedDayNum) ?? ROADMAP_DAYS_DEMO[1];

  const handleOpenDayTask = (day: RoadmapDayDemo) => {
    if (day.targetQuestionId) {
      onOpenQuestion(day.targetQuestionId);
      return;
    }
    onNavigate(day.targetRoute);
  };

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1>Lộ trình ôn tập 30 ngày</h1>
          <p className="page-subtitle">
            Kế hoạch ôn thi theo 3 mốc Giữa kỳ 2, Thực hành SQL và Cuối kỳ Lý thuyết. Dữ liệu ngày
            học bên dưới là mẫu minh họa Phase 1.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setEditingDates((v) => !v)}
          >
            <Calendar size={14} />
            <span>{editingDates ? 'Ẩn chỉnh ngày thi' : 'Chỉnh ngày thi'}</span>
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => onOpenQuestion(activeTheoryQuestionId)}
          >
            <span>Tiếp tục bài đang làm</span>
            <ArrowRight size={14} />
          </Button>
        </div>
      </div>

      {editingDates && (
        <section
          className="section-block"
          aria-label="Cấu hình 3 mốc ngày thi"
          style={{ marginBottom: '1.25rem' }}
        >
          <div className="section-label">Cấu hình ngày thi thực tế (lưu tự động vào IndexedDB)</div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
              gap: '0.85rem',
            }}
          >
            {EXAM_MILESTONES.map((milestone) => (
              <Input
                key={milestone.id}
                id={`roadmap-date-${milestone.id}`}
                type="date"
                label={milestone.label}
                value={examDates[milestone.id]}
                onChange={(e) =>
                  onUpdateExamDates({
                    ...examDates,
                    [milestone.id]: e.target.value,
                  })
                }
              />
            ))}
          </div>
        </section>
      )}

      {/* Three Exam Milestones Countdown */}
      <section className="roadmap-milestones" aria-label="Ba mốc thi sắp tới">
        {EXAM_MILESTONES.map((milestone) => {
          const remaining = daysUntilDate(examDates[milestone.id]);
          return (
            <div key={milestone.id} className="milestone-strip">
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '0.5rem',
                }}
              >
                <span style={{ fontWeight: 600, fontSize: 'var(--text-sm)' }}>
                  {milestone.label}
                </span>
                <span className="font-mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                  {formatVietnameseDate(examDates[milestone.id])}
                </span>
              </div>
              <div className="milestone-countdown">{formatCountdownLabel(remaining)}</div>
              <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                {milestone.scope}
              </p>
            </div>
          );
        })}
      </section>

      {/* Main Planner Split: Today Focus + 30-day Grid */}
      <div className="roadmap-main-grid">
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <section className="section-block">
            <div className="section-label">Tiến độ chung 30 ngày (minh họa)</div>
            <ProgressIndicator
              label={`Đã xong ${completedCount} ngày · Đang học ${inProgressCount} ngày`}
              value={completedCount}
              max={ROADMAP_DAYS_DEMO.length}
            />
            <div
              style={{
                display: 'flex',
                gap: '0.5rem',
                flexWrap: 'wrap',
                marginTop: '0.85rem',
              }}
            >
              <StatusIndicator tone="success" label="Hoàn thành" />
              <StatusIndicator tone="info" label="Đang học" />
              <StatusIndicator tone="neutral" label="Chưa học" />
            </div>
          </section>

          <section className="section-block" aria-label="Nhiệm vụ trọng tâm">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.5rem',
                marginBottom: '0.5rem',
              }}
            >
              <span className="section-label" style={{ marginBottom: 0 }}>
                Nhiệm vụ Ngày {selectedDay.day} (Dữ liệu demo)
              </span>
              <StatusIndicator
                tone={STATUS_META[selectedDay.status].tone}
                label={STATUS_META[selectedDay.status].label}
              />
            </div>

            <h2 style={{ marginBottom: '0.45rem' }}>{selectedDay.topic}</h2>
            <p style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', marginBottom: '1rem' }}>
              Thuộc giai đoạn{' '}
              <strong>
                {EXAM_MILESTONES.find((m) => m.id === selectedDay.milestoneId)?.label}
              </strong>
              . Bạn có thể mở thẳng bài tập tương ứng hoặc chuyển sang bài đang làm dở.
            </p>

            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <Button variant="primary" onClick={() => handleOpenDayTask(selectedDay)}>
                <span>Mở nhiệm vụ Ngày {selectedDay.day}</span>
                <ArrowRight size={15} />
              </Button>
              <Button variant="secondary" onClick={() => onNavigate('practice')}>
                Vào không gian Luyện tập
              </Button>
            </div>
          </section>

          <FeedbackMessage tone="info">
            Lịch 30 ngày và trạng thái hoàn thành hiện dùng dữ liệu minh họa cho Phase 1; ngân hàng
            câu hỏi GK2 thật sẽ được nạp ở Phase 2.
          </FeedbackMessage>
        </div>

        <section className="section-block" aria-label="Lưới kế hoạch 30 ngày">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: '0.75rem',
              flexWrap: 'wrap',
              gap: '0.4rem',
            }}
          >
            <div className="section-label" style={{ marginBottom: 0 }}>
              Lưới 30 ngày học (nhấp chọn để xem chi tiết)
            </div>
            <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
              Ngày 1–7: GK2 · Ngày 8–14: SQL · Ngày 15–30: Cuối kỳ
            </span>
          </div>

          <div className="day-grid">
            {ROADMAP_DAYS_DEMO.map((day) => {
              const isSelected = day.day === selectedDay.day;
              return (
                <button
                  key={day.day}
                  type="button"
                  onClick={() => setSelectedDayNum(day.day)}
                  className={`day-cell day-cell--${day.status} ${isSelected ? 'day-cell--selected' : ''}`.trim()}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      width: '100%',
                    }}
                  >
                    <span className="font-mono" style={{ fontSize: 'var(--text-xs)', fontWeight: 600 }}>
                      N{day.day}
                    </span>
                    {day.status === 'completed' ? (
                      <CheckCircle2 size={12} style={{ color: 'var(--success-fg)' }} />
                    ) : day.status === 'in_progress' ? (
                      <Clock size={12} style={{ color: 'var(--accent)' }} />
                    ) : (
                      <Circle size={12} style={{ color: 'var(--text-muted)' }} />
                    )}
                  </div>
                  <span
                    style={{
                      fontSize: '11px',
                      lineHeight: 1.3,
                      color: 'var(--text-secondary)',
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                    }}
                  >
                    {day.topic}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
