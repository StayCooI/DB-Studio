import { useMemo, useState } from 'react';
import { ArrowRight, Calendar, CheckCircle2, Circle, Clock } from 'lucide-react';
import type {
  AppRoute,
  DayStatus,
  ExamDatesConfig,
  ExamMilestone,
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

const PHASE_GROUPS: { id: ExamMilestone['id']; title: string; rangeLabel: string }[] = [
  { id: 'gk2', title: 'Giai đoạn 1 · Giữa kỳ 2 (Ch.4)', rangeLabel: 'Ngày 1–7' },
  { id: 'lab', title: 'Giai đoạn 2 · Lab SQL (MySQL 8.4)', rangeLabel: 'Ngày 8–14' },
  { id: 'final', title: 'Giai đoạn 3 · Cuối kỳ Lý thuyết', rangeLabel: 'Ngày 15–30' },
];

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

  const selectedMilestone = EXAM_MILESTONES.find(
    (m) => m.id === selectedDay.milestoneId,
  );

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
            Kế hoạch theo 3 mốc thi GK2, Lab SQL và Cuối kỳ. Dữ liệu ngày học hiện là mẫu minh
            họa Phase 1.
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
          style={{ marginBottom: '1.1rem' }}
        >
          <div className="section-label">
            Cấu hình ngày thi thực tế (lưu tự động vào IndexedDB)
          </div>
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

      {/* Compact 3-Exam Timeline Strip */}
      <section className="milestone-timeline-bar" aria-label="Ba mốc thi sắp tới">
        {EXAM_MILESTONES.map((milestone) => {
          const remaining = daysUntilDate(examDates[milestone.id]);
          return (
            <div key={milestone.id} className="milestone-timeline-item">
              <div className="milestone-timeline-meta">
                <span style={{ fontWeight: 600, fontSize: 'var(--text-sm)' }}>
                  {milestone.shortLabel}
                </span>
                <span
                  className="font-mono"
                  style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}
                >
                  {formatVietnameseDate(examDates[milestone.id])}
                </span>
              </div>
              <div className="milestone-timeline-count">
                {formatCountdownLabel(remaining)}
              </div>
            </div>
          );
        })}
      </section>

      {/* Primary Focal Section: Today's Task + Phase-Segmented Compact Day Grid */}
      <div className="roadmap-main-grid">
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <section
            className="section-block roadmap-today-focus"
            aria-label="Nhiệm vụ trọng tâm"
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.5rem',
                marginBottom: '0.55rem',
              }}
            >
              <span className="section-label" style={{ marginBottom: 0 }}>
                Nhiệm vụ Ngày {selectedDay.day} · Dữ liệu demo
              </span>
              <StatusIndicator
                tone={STATUS_META[selectedDay.status].tone}
                label={STATUS_META[selectedDay.status].label}
              />
            </div>

            <h2 style={{ marginBottom: '0.5rem' }}>{selectedDay.topic}</h2>
            <p
              style={{
                fontSize: 'var(--text-sm)',
                color: 'var(--text-secondary)',
                marginBottom: '1rem',
              }}
            >
              Thuộc <strong>{selectedMilestone?.label}</strong> — {selectedMilestone?.scope}.
            </p>

            <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap' }}>
              <Button variant="primary" onClick={() => handleOpenDayTask(selectedDay)}>
                <span>Mở nhiệm vụ Ngày {selectedDay.day}</span>
                <ArrowRight size={15} />
              </Button>
              <Button variant="secondary" onClick={() => onNavigate('practice')}>
                Vào Luyện tập
              </Button>
            </div>
          </section>

          <section className="section-block">
            <div className="section-label">Tiến độ 30 ngày (minh họa)</div>
            <ProgressIndicator
              label={`Hoàn thành ${completedCount} ngày · Đang học ${inProgressCount} ngày`}
              value={completedCount}
              max={ROADMAP_DAYS_DEMO.length}
            />
            <div
              style={{
                display: 'flex',
                gap: '0.5rem',
                flexWrap: 'wrap',
                marginTop: '0.8rem',
              }}
            >
              <StatusIndicator tone="success" label="Hoàn thành" />
              <StatusIndicator tone="info" label="Đang học" />
              <StatusIndicator tone="neutral" label="Chưa học" />
            </div>
          </section>

          <FeedbackMessage tone="info">
            Lịch 30 ngày và trạng thái hoàn thành hiện dùng dữ liệu minh họa cho Phase 1; ngân hàng
            đề thật sẽ được nạp từ Phase 2.
          </FeedbackMessage>
        </div>

        <section className="section-block" aria-label="Lưới kế hoạch 30 ngày theo 3 giai đoạn">
          <div className="section-label" style={{ marginBottom: '0.85rem' }}>
            Lịch 30 ngày theo 3 giai đoạn (chọn ô để xem chi tiết bên trái)
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            {PHASE_GROUPS.map((group) => {
              const daysInPhase = ROADMAP_DAYS_DEMO.filter(
                (d) => d.milestoneId === group.id,
              );
              return (
                <div key={group.id}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'baseline',
                      marginBottom: '0.45rem',
                    }}
                  >
                    <span style={{ fontSize: 'var(--text-sm)', fontWeight: 600 }}>
                      {group.title}
                    </span>
                    <span
                      className="font-mono"
                      style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}
                    >
                      {group.rangeLabel}
                    </span>
                  </div>

                  <div className="day-grid-compact">
                    {daysInPhase.map((day) => {
                      const isSelected = day.day === selectedDay.day;
                      const statusLabel = STATUS_META[day.status].label;
                      return (
                        <button
                          key={day.day}
                          type="button"
                          onClick={() => setSelectedDayNum(day.day)}
                          aria-label={`Ngày ${day.day}: ${day.topic} (${statusLabel})`}
                          aria-pressed={isSelected}
                          title={`Ngày ${day.day}: ${day.topic}`}
                          className={`day-chip day-cell--${day.status} ${isSelected ? 'day-cell--selected' : ''}`.trim()}
                        >
                          <span className="font-mono" style={{ fontSize: 'var(--text-xs)', fontWeight: 600 }}>
                            {day.day}
                          </span>
                          {day.status === 'completed' ? (
                            <CheckCircle2 size={13} style={{ color: 'var(--success-fg)' }} aria-hidden="true" />
                          ) : day.status === 'in_progress' ? (
                            <Clock size={13} style={{ color: 'var(--accent)' }} aria-hidden="true" />
                          ) : (
                            <Circle size={13} style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
