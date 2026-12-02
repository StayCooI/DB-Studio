import { useMemo, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Calendar,
  CheckCircle2,
  Circle,
  Clock,
} from 'lucide-react';
import type {
  AppRoute,
  DayStatus,
  ExamDatesConfig,
  ExamMilestone,
  LessonProgressRecord,
  MistakeRecord,
  MockExamSession,
  QuestionDraft,
} from '@/types/spec';
import { EXAM_MILESTONES } from '@/data/roadmapDemo';
import { KNOWLEDGE_BY_ID } from '@/data/knowledgeLibrary';
import { CH4_VERIFIED_QUESTIONS } from '@/data/questionBank';
import {
  computeGk2RoadmapProgress,
  computeRecommendedGk2Day,
} from '@/lib/roadmapPlanner';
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
import { getEffectivePracticeStatus } from '@/lib/demoGrader';

interface RoadmapScreenProps {
  examDates: ExamDatesConfig;
  onUpdateExamDates: (next: ExamDatesConfig) => void;
  studyStartDate: string;
  onUpdateStudyStartDate: (next: string) => void;
  lessonProgress: Record<string, LessonProgressRecord>;
  drafts: Record<string, QuestionDraft>;
  mistakeRecords: Record<string, MistakeRecord>;
  mockExamSessions: MockExamSession[];
  activeTheoryQuestionId: string;
  onOpenQuestion: (questionId: string) => void;
  onOpenArticle: (articleId: string) => void;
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

const UPCOMING_PHASES: { id: ExamMilestone['id']; title: string; rangeLabel: string; note: string }[] = [
  {
    id: 'lab',
    title: 'Giai đoạn 2 · Lab SQL (MySQL 8.4)',
    rangeLabel: 'Ngày 8–14',
    note: 'Chưa khả dụng trong bản ôn thi GK2 (sẽ mở khi triển khai SQL Lab).',
  },
  {
    id: 'final',
    title: 'Giai đoạn 3 · Cuối kỳ Lý thuyết',
    rangeLabel: 'Ngày 15–30',
    note: 'Chưa khả dụng trong bản ôn thi GK2 (sẽ mở ở giai đoạn ôn thi cuối kỳ).',
  },
];

export function RoadmapScreen({
  examDates,
  onUpdateExamDates,
  studyStartDate,
  onUpdateStudyStartDate,
  lessonProgress,
  drafts,
  mistakeRecords,
  mockExamSessions,
  activeTheoryQuestionId,
  onOpenQuestion,
  onOpenArticle,
  onNavigate,
}: RoadmapScreenProps) {
  const [editingDates, setEditingDates] = useState(false);

  const dayProgressList = useMemo(
    () =>
      computeGk2RoadmapProgress({
        lessonProgress,
        drafts,
        mistakeRecords,
        mockExamSessions,
      }),
    [lessonProgress, drafts, mistakeRecords, mockExamSessions],
  );

  const pacing = useMemo(
    () => computeRecommendedGk2Day(studyStartDate, examDates.gk2, dayProgressList),
    [studyStartDate, examDates.gk2, dayProgressList],
  );

  const [selectedDayNum, setSelectedDayNum] = useState<number>(pacing.currentDay);

  const selectedDay =
    dayProgressList.find((d) => d.config.day === selectedDayNum) ?? dayProgressList[0];

  const globalStats = useMemo(() => {
    let inProgress = 0;
    let graded = 0;
    let correct = 0;
    let incorrect = 0;
    let partial = 0;
    let manualReviewed = 0;
    for (const q of CH4_VERIFIED_QUESTIONS) {
      const st = getEffectivePracticeStatus(q, drafts[q.id]);
      if (st === 'in_progress') {
        inProgress += 1;
      } else if (st !== 'unstarted') {
        graded += 1;
      }
      if (st === 'correct') correct += 1;
      if (st === 'incorrect') incorrect += 1;
      if (st === 'partial') partial += 1;
      if (drafts[q.id]?.selfAssessmentStatus === 'passed') manualReviewed += 1;
    }
    const lessonsRead = Object.values(lessonProgress).filter((l) => Boolean(l.markedReadAt)).length;
    const examsSubmitted = mockExamSessions.filter((s) => s.status === 'submitted').length;
    return {
      inProgress,
      graded,
      correct,
      incorrect,
      partial,
      manualReviewed,
      lessonsRead,
      examsSubmitted,
      completedDays: dayProgressList.filter((d) => d.status === 'completed').length,
    };
  }, [drafts, lessonProgress, mockExamSessions, dayProgressList]);

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1>Lộ trình ôn tập GK2 · Chương 4</h1>
          <p className="page-subtitle">
            Tiến độ tính trực tiếp từ bài học đã đọc, câu hỏi đã làm đúng/tự đối chiếu và đề thi thử
            đã nộp trong kho dữ liệu cục bộ. Các mốc ngày thi bên dưới là mốc kế hoạch có thể điều chỉnh.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setEditingDates((v) => !v)}
          >
            <Calendar size={14} />
            <span>{editingDates ? 'Ẩn chỉnh mốc ngày' : 'Chỉnh ngày bắt đầu & ngày thi'}</span>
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
          aria-label="Cấu hình ngày bắt đầu học và 3 mốc ngày thi"
          style={{ marginBottom: '1.1rem' }}
        >
          <div className="section-label">
            Cấu hình ngày bắt đầu học & 3 mốc ngày thi kế hoạch (lưu tự động trên máy)
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
              gap: '0.85rem',
            }}
          >
            <Input
              id="roadmap-start-date"
              type="date"
              label="Ngày bắt đầu ôn GK2"
              value={studyStartDate}
              onChange={(e) => onUpdateStudyStartDate(e.target.value)}
            />
            {EXAM_MILESTONES.map((milestone) => (
              <Input
                key={milestone.id}
                id={`roadmap-date-${milestone.id}`}
                type="date"
                label={`${milestone.label} (có thể chỉnh)`}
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

      {/* 3 Exam Milestones Strip */}
      <section className="milestone-timeline-bar" aria-label="Ba mốc thi kế hoạch">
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
                  {formatVietnameseDate(examDates[milestone.id])} (mốc kế hoạch)
                </span>
              </div>
              <div className="milestone-timeline-count">
                {formatCountdownLabel(remaining)}
              </div>
            </div>
          );
        })}
      </section>

      <div className="roadmap-main-grid">
        {/* Left: Selected Day Details + Real Progress Summary */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <section
            className="section-block roadmap-today-focus"
            aria-label="Chi tiết nhiệm vụ ngày đã chọn"
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.5rem',
                marginBottom: '0.55rem',
                flexWrap: 'wrap',
              }}
            >
              <span className="section-label" style={{ marginBottom: 0 }}>
                Nhiệm vụ trọng tâm · Gợi ý hiện tại: Ngày {pacing.currentDay}/7
              </span>
              <StatusIndicator
                tone={STATUS_META[selectedDay.status].tone}
                label={STATUS_META[selectedDay.status].label}
              />
            </div>

            <h2 style={{ marginBottom: '0.4rem' }}>{selectedDay.config.title}</h2>
            <p
              style={{
                fontSize: 'var(--text-sm)',
                color: 'var(--text-secondary)',
                marginBottom: '0.85rem',
              }}
            >
              {selectedDay.config.subtitle}
            </p>

            {/* Real day breakdown */}
            {!selectedDay.config.requiresMockExam ? (
              <div style={{ display: 'grid', gap: '0.7rem', marginBottom: '1rem' }}>
                <div>
                  <div className="section-label" style={{ marginBottom: 4 }}>
                    Bài học cần đọc ({selectedDay.lessonsReadCount}/{selectedDay.lessonsTotal} đã đánh dấu đọc xong)
                  </div>
                  <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                    {selectedDay.config.knowledgeIds.map((kid) => {
                      const art = KNOWLEDGE_BY_ID[kid];
                      const isRead = Boolean(lessonProgress[kid]?.markedReadAt);
                      if (!art) return null;
                      return (
                        <Button
                          key={kid}
                          variant={isRead ? 'primary' : 'secondary'}
                          size="sm"
                          onClick={() => onOpenArticle(kid)}
                        >
                          <BookOpen size={13} />
                          <span>
                            {art.title} {isRead ? '✓' : ''}
                          </span>
                        </Button>
                      );
                    })}
                  </div>
                </div>

                <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
                  <strong>Câu hỏi thuộc chủ đề ngày {selectedDay.config.day}:</strong>{' '}
                  <span className="font-mono">
                    {selectedDay.questionsCorrectCount}/{selectedDay.questionsTotal}
                  </span>{' '}
                  đúng · <span className="font-mono">{selectedDay.questionsGradedCount}</span> đã chấm
                  {selectedDay.questionsInProgressCount > 0 && (
                    <span>
                      {' '}
                      · <span className="font-mono">{selectedDay.questionsInProgressCount}</span> đang làm (chưa chấm)
                    </span>
                  )}
                  {selectedDay.questionsManualReviewedCount > 0 && (
                    <span>
                      {' '}
                      · <span className="font-mono">{selectedDay.questionsManualReviewedCount}</span> tự đối chiếu đạt
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <div style={{ display: 'grid', gap: '0.5rem', marginBottom: '1rem', fontSize: 'var(--text-sm)' }}>
                <div>
                  <strong>Đề thi thử đã nộp:</strong>{' '}
                  <span className="font-mono">{selectedDay.mockExamsSubmittedCount}</span> lần
                </div>
                <div>
                  <strong>Câu trong Sổ tay lỗi sai chưa ôn xong:</strong>{' '}
                  <span className="font-mono">{selectedDay.unresolvedMistakesCount}</span> câu
                </div>
              </div>
            )}

            <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap' }}>
              <Button
                variant="primary"
                onClick={() => {
                  if (selectedDay.config.requiresMockExam) {
                    onNavigate('mock-exam');
                  } else if (selectedDay.recommendedArticleId && selectedDay.lessonsReadCount === 0) {
                    onOpenArticle(selectedDay.recommendedArticleId);
                  } else if (selectedDay.recommendedQuestionId) {
                    onOpenQuestion(selectedDay.recommendedQuestionId);
                  } else {
                    onNavigate('practice');
                  }
                }}
              >
                <span>Bắt đầu học ngay</span>
                <ArrowRight size={15} />
              </Button>
              {selectedDay.config.requiresMockExam ? (
                <Button variant="secondary" onClick={() => onNavigate('mistakes')}>
                  Mở Sổ tay lỗi sai
                </Button>
              ) : (
                selectedDay.recommendedQuestionId && (
                  <Button
                    variant="secondary"
                    onClick={() => onOpenQuestion(selectedDay.recommendedQuestionId!)}
                  >
                    Luyện câu hỏi Ngày {selectedDay.config.day}
                  </Button>
                )
              )}
            </div>
          </section>

          <section className="section-block" style={{ display: 'grid', gap: '0.75rem' }}>
            <div className="section-label" style={{ marginBottom: 0 }}>
              Tiến độ thực tế ôn thi GK2 (từ dữ liệu học tập của bạn)
            </div>
            <ProgressIndicator
              label={`Hoàn thành ${globalStats.completedDays}/7 ngày GK2 · Còn ${Math.max(0, pacing.daysRemaining)} ngày đến mốc GK2`}
              value={globalStats.completedDays}
              max={7}
            />
            <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
              <StatusIndicator tone="info" label={`Bài học đã đọc: ${globalStats.lessonsRead}/19`} dot={false} />
              <StatusIndicator tone="neutral" label={`Đang làm (chưa chấm): ${globalStats.inProgress}`} dot={false} />
              <StatusIndicator tone="info" label={`Đã chấm/nộp: ${globalStats.graded}/${CH4_VERIFIED_QUESTIONS.length}`} dot={false} />
              <StatusIndicator tone="success" label={`Đúng hoàn toàn: ${globalStats.correct}`} dot={false} />
              <StatusIndicator tone="error" label={`Sai: ${globalStats.incorrect}`} dot={false} />
              <StatusIndicator tone="warning" label={`Đúng 1 phần / tự đối chiếu: ${globalStats.partial} (${globalStats.manualReviewed} đạt)`} dot={false} />
              <StatusIndicator tone="info" label={`Đề thi thử đã nộp: ${globalStats.examsSubmitted}`} dot={false} />
            </div>
          </section>
        </div>

        {/* Right: 7-Day GK2 Real Interactive Plan + Unimplemented Phases Notice */}
        <section className="section-block" aria-label="Kế hoạch 7 ngày GK2 và các giai đoạn sau">
          <div className="section-label" style={{ marginBottom: '0.85rem' }}>
            Giai đoạn 1 · Lộ trình GK2 Chương 4 (7 ngày)
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '1.25rem' }}>
            {dayProgressList.map((d) => {
              const isSelected = d.config.day === selectedDay.config.day;
              return (
                <button
                  key={d.config.day}
                  type="button"
                  onClick={() => setSelectedDayNum(d.config.day)}
                  aria-pressed={isSelected}
                  style={{
                    textAlign: 'left',
                    padding: '0.68rem 0.8rem',
                    borderRadius: 'var(--radius-md)',
                    border: `1px solid ${isSelected ? 'var(--accent)' : 'var(--border-default)'}`,
                    backgroundColor: isSelected ? 'var(--accent-tint)' : 'var(--bg-canvas)',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '0.75rem',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', minWidth: 0 }}>
                    {d.status === 'completed' ? (
                      <CheckCircle2 size={16} style={{ color: 'var(--success-fg)', flexShrink: 0 }} />
                    ) : d.status === 'in_progress' ? (
                      <Clock size={16} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                    ) : (
                      <Circle size={16} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                    )}
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 'var(--text-sm)', fontWeight: 600 }}>
                        {d.config.title}
                      </div>
                      <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                        {d.config.requiresMockExam
                          ? `Đã nộp ${d.mockExamsSubmittedCount} đề · ${d.unresolvedMistakesCount} câu sai chưa ôn`
                          : `Kiến thức ${d.lessonsReadCount}/${d.lessonsTotal} · Đã chấm ${d.questionsGradedCount} · Đúng ${d.questionsCorrectCount}/${d.questionsTotal}`}
                      </div>
                    </div>
                  </div>
                  <StatusIndicator
                    tone={STATUS_META[d.status].tone}
                    label={STATUS_META[d.status].label}
                    dot={false}
                  />
                </button>
              );
            })}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', borderTop: '1px solid var(--border-default)', paddingTop: '1rem' }}>
            {UPCOMING_PHASES.map((up) => (
              <div
                key={up.id}
                style={{
                  padding: '0.65rem 0.8rem',
                  borderRadius: 'var(--radius-md)',
                  border: '1px dashed var(--border-default)',
                  opacity: 0.85,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: 'var(--text-sm)' }}>{up.title}</strong>
                  <StatusIndicator tone="neutral" label="Chưa khả dụng" dot={false} />
                </div>
                <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginTop: 3 }}>
                  {up.rangeLabel} · {up.note}
                </div>
              </div>
            ))}
          </div>

          <div style={{ marginTop: '0.85rem' }}>
            <FeedbackMessage tone="info">
              Mở lời giải chi tiết không tự động đánh dấu hoàn thành ngày học — tiến độ chỉ tăng khi
              bạn tự đánh dấu đã đọc bài học, làm đúng/tự đối chiếu bài tập hoặc nộp đề thi thử.
            </FeedbackMessage>
          </div>
        </section>
      </div>
    </div>
  );
}
