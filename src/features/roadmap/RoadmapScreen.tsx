import { useMemo, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Calendar,
  CheckCircle2,
  Circle,
  Clock,
  Code2,
} from 'lucide-react';
import type {
  AppRoute,
  DayStatus,
  ExamDatesConfig,
  FinalMockExamSession,
  LessonProgressRecord,
  MistakeRecord,
  MockExamSession,
  QuestionDraft,
  SqlDraft,
} from '@/types/spec';
import type { ExamGradingResult } from '@/features/sql-mock-exam/examGrading';
import type { SqlMockExamSession } from '@/features/sql-mock-exam/sqlMockExam';
import { EXAM_MILESTONES } from '@/data/roadmapDemo';
import { ALL_KNOWLEDGE_BY_ID, KNOWLEDGE_BY_ID } from '@/data/knowledgeLibrary';
import { CH4_VERIFIED_QUESTIONS } from '@/data/questionBank';
import { OFFICIAL_VERIFIED_SQL_QUESTIONS, SQL_PATTERNS_BY_ID } from '@/lib/sqlExamSets';
import {
  computeFinalTheoryRoadmapDays,
  computeGk2RoadmapProgress,
  computeRecommendedGk2Day,
  computeSqlLabRoadmapDays,
  computeUnifiedRoadmapSummary,
  getGk2DaySourceRefs,
  type DetailedRoadmapDay,
} from '@/lib/roadmapPlanner';
import {
  daysUntilDate,
  formatCountdownLabel,
  formatVietnameseDate,
} from '@/lib/dateUtils';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/FormControls';
import {
  FeedbackMessage,
  ProgressIndicator,
  StatusIndicator,
} from '@/components/ui/FeedbackAndNav';
import { PageHeader } from '@/components/ui/PageHeader';
import { DocumentReferenceGroup } from '@/components/ui/DocumentReferenceCard';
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
  sqlDrafts?: Record<string, SqlDraft>;
  sqlMockExamSessions?: SqlMockExamSession[];
  sqlExamGradingResults?: ExamGradingResult[];
  finalMockExamSessions?: FinalMockExamSession[];
  activeTheoryQuestionId: string;
  onOpenQuestion: (questionId: string) => void;
  onOpenSqlQuestion?: (questionId: string) => void;
  onOpenSqlPattern?: (patternId: string) => void;
  onOpenFinalQuestion?: (questionId: string) => void;
  onOpenRoadmapDay?: (scopeId: string, preferredQuestionId?: string) => void;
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

export function RoadmapScreen({
  examDates,
  onUpdateExamDates,
  studyStartDate,
  onUpdateStudyStartDate,
  lessonProgress,
  drafts,
  mistakeRecords,
  mockExamSessions,
  sqlDrafts = {},
  sqlMockExamSessions = [],
  sqlExamGradingResults = [],
  finalMockExamSessions = [],
  activeTheoryQuestionId,
  onOpenQuestion,
  onOpenSqlQuestion,
  onOpenSqlPattern,
  onOpenFinalQuestion,
  onOpenRoadmapDay,
  onOpenArticle,
  onNavigate,
}: RoadmapScreenProps) {
  const [editingDates, setEditingDates] = useState(false);
  const [roadmapTab, setRoadmapTab] = useState<'gk2' | 'sql_lab' | 'final_theory'>('gk2');

  const sqlLabDays = useMemo(
    () =>
      computeSqlLabRoadmapDays({
        sqlDrafts,
        sqlMockExamSessions,
        sqlExamGradingResults,
        mistakeRecords,
        lessonProgress,
      }),
    [sqlDrafts, sqlMockExamSessions, sqlExamGradingResults, mistakeRecords, lessonProgress],
  );
  const finalTheoryDays = useMemo(
    () =>
      computeFinalTheoryRoadmapDays({
        lessonProgress,
        theoryDrafts: drafts,
        finalMockExamSessions,
        mistakeRecords,
      }),
    [lessonProgress, drafts, finalMockExamSessions, mistakeRecords],
  );

  const unifiedSummary = useMemo(
    () =>
      computeUnifiedRoadmapSummary({
        lessonProgress,
        theoryDrafts: drafts,
        sqlDrafts,
        sqlMockExamSessions,
        finalMockExamSessions,
      }),
    [lessonProgress, drafts, sqlDrafts, sqlMockExamSessions, finalMockExamSessions],
  );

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

  const [selectedGk2DayNum, setSelectedGk2DayNum] = useState<number>(pacing.currentDay);
  const [selectedSqlDayNum, setSelectedSqlDayNum] = useState<number>(1);
  const [selectedFinalDayNum, setSelectedFinalDayNum] = useState<number>(1);

  const selectedGk2Day =
    dayProgressList.find((d) => d.config.day === selectedGk2DayNum) ?? dayProgressList[0];
  const selectedSqlDay =
    sqlLabDays.find((d) => d.day === selectedSqlDayNum) ?? sqlLabDays[0];
  const selectedFinalDay =
    finalTheoryDays.find((d) => d.day === selectedFinalDayNum) ?? finalTheoryDays[0];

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
    const lessonsRead = Object.values(lessonProgress).filter(
      (l) => Boolean(l.markedReadAt) && Boolean(KNOWLEDGE_BY_ID[l.articleId]),
    ).length;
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

  const handleOpenDetailedDayAction = (day: DetailedRoadmapDay) => {
    if ((day.targetRoute === 'sql' || day.targetRoute === 'final-practice') && day.scopeId && onOpenRoadmapDay) {
      onOpenRoadmapDay(day.scopeId, day.targetQuestionId);
    } else if (day.targetRoute === 'sql' && day.targetQuestionId && onOpenSqlQuestion) {
      onOpenSqlQuestion(day.targetQuestionId);
    } else if (day.targetRoute === 'final-practice' && day.targetQuestionId && onOpenFinalQuestion) {
      onOpenFinalQuestion(day.targetQuestionId);
    } else if (day.targetRoute === 'library' && day.targetId) {
      onOpenArticle(day.targetId);
    } else {
      onNavigate(day.targetRoute);
    }
  };

  const handleContinueCurrent = () => {
    if (roadmapTab === 'sql_lab') {
      handleOpenDetailedDayAction(selectedSqlDay);
    } else if (roadmapTab === 'final_theory') {
      handleOpenDetailedDayAction(selectedFinalDay);
    } else if (selectedGk2Day.config.requiresMockExam) {
      onNavigate('mock-exam');
    } else if (selectedGk2Day.scopeId && onOpenRoadmapDay) {
      onOpenRoadmapDay(
        selectedGk2Day.scopeId,
        selectedGk2Day.recommendedQuestionId ?? activeTheoryQuestionId,
      );
    } else {
      onOpenQuestion(selectedGk2Day.recommendedQuestionId ?? activeTheoryQuestionId);
    }
  };

  const renderStatusIcon = (status: DayStatus) => {
    if (status === 'completed') {
      return <CheckCircle2 size={16} style={{ color: 'var(--success-fg)', flexShrink: 0 }} />;
    }
    if (status === 'in_progress') {
      return <Clock size={16} style={{ color: 'var(--accent-text)', flexShrink: 0 }} />;
    }
    return <Circle size={16} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />;
  };

  const activeDetailedDay = roadmapTab === 'sql_lab' ? selectedSqlDay : selectedFinalDay;
  const activeDetailedList = roadmapTab === 'sql_lab' ? sqlLabDays : finalTheoryDays;
  const setActiveDetailedDayNum = roadmapTab === 'sql_lab' ? setSelectedSqlDayNum : setSelectedFinalDayNum;
  const sqlDaysCompleted = sqlLabDays.filter((d) => d.status === 'completed').length;
  const finalDaysCompleted = finalTheoryDays.filter((d) => d.status === 'completed').length;
  const sqlSelfCheckDone = OFFICIAL_VERIFIED_SQL_QUESTIONS.filter(
    (q) => !q.testCaseIds.length && Boolean(sqlDrafts[q.id]?.selfCheckConfirmed),
  ).length;

  return (
    <div className="page-container">
      <PageHeader
        title="Lộ trình ôn tập 30 ngày · DB Studio"
        subtitle="Tiến độ tính trực tiếp từ bài học đã đọc, câu hỏi đã làm đúng/tự đối chiếu và đề thi thử đã nộp trong IndexedDB. Các mốc ngày thi bên dưới là mốc kế hoạch có thể điều chỉnh."
        actions={
          <>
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
              onClick={handleContinueCurrent}
            >
              <span>Tiếp tục bài đang chọn</span>
              <ArrowRight size={14} />
            </Button>
          </>
        }
      />

      {editingDates && (
        <section
          className="section-block"
          aria-label="Cấu hình ngày bắt đầu học và 3 mốc ngày thi"
          style={{ marginBottom: '1.1rem' }}
        >
          <div className="section-label">
            Cấu hình ngày bắt đầu học & 3 mốc ngày thi kế hoạch (lưu tự động vào IndexedDB)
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

      <div role="tablist" aria-label="Lộ trình 3 giai đoạn" style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', margin: '1rem 0' }}>
        <Button
          role="tab"
          aria-selected={roadmapTab === 'gk2'}
          variant={roadmapTab === 'gk2' ? 'primary' : 'secondary'}
          size="sm"
          onClick={() => setRoadmapTab('gk2')}
        >
          GK2 · Chương 4 (7 ngày)
        </Button>
        <Button
          role="tab"
          aria-selected={roadmapTab === 'sql_lab'}
          variant={roadmapTab === 'sql_lab' ? 'primary' : 'secondary'}
          size="sm"
          onClick={() => setRoadmapTab('sql_lab')}
        >
          CK Lab · MySQL 8.4 (7 ngày)
        </Button>
        <Button
          role="tab"
          aria-selected={roadmapTab === 'final_theory'}
          variant={roadmapTab === 'final_theory' ? 'primary' : 'secondary'}
          size="sm"
          onClick={() => setRoadmapTab('final_theory')}
        >
          CK Lý thuyết · Ch.1–6 (16 ngày)
        </Button>
      </div>

      {roadmapTab === 'gk2' ? (
        <div className="roadmap-main-grid">
          {/* Mobile Day Dropdown */}
          <div className="roadmap-mobile-day-select">
            <Select
              id="roadmap-gk2-mobile-select"
              label="Chọn ngày ôn tập GK2"
              value={String(selectedGk2Day.config.day)}
              onChange={(e) => setSelectedGk2DayNum(Number(e.target.value))}
              options={dayProgressList.map((d) => ({
                value: String(d.config.day),
                label: `${d.config.title} — ${STATUS_META[d.status].label}`,
              }))}
            />
          </div>

          {/* Left: Selected Day Details + Real GK2 Progress Summary */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <section
              className="section-block roadmap-today-focus"
              aria-label="Chi tiết nhiệm vụ GK2 đã chọn"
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
                  Giai đoạn 1 · Gợi ý hiện tại: Ngày {pacing.currentDay}/7
                </span>
                <StatusIndicator
                  tone={STATUS_META[selectedGk2Day.status].tone}
                  label={STATUS_META[selectedGk2Day.status].label}
                />
              </div>

              <h2 style={{ marginBottom: '0.4rem' }}>{selectedGk2Day.config.title}</h2>
              <p
                style={{
                  fontSize: 'var(--text-sm)',
                  color: 'var(--text-secondary)',
                  marginBottom: '0.85rem',
                }}
              >
                {selectedGk2Day.config.subtitle}
              </p>

              {!selectedGk2Day.config.requiresMockExam ? (
                <div style={{ display: 'grid', gap: '0.75rem', marginBottom: '1rem' }}>
                  <div>
                    <div className="section-label" style={{ marginBottom: 4 }}>
                      Bài học cần đọc ({selectedGk2Day.lessonsReadCount}/{selectedGk2Day.lessonsTotal} đã đánh dấu đọc xong)
                    </div>
                    <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                      {selectedGk2Day.config.knowledgeIds.map((kid) => {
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
                    <strong>Câu hỏi thuộc chủ đề ngày {selectedGk2Day.config.day}:</strong>{' '}
                    <span className="font-mono">
                      {selectedGk2Day.questionsCorrectCount}/{selectedGk2Day.questionsTotal}
                    </span>{' '}
                    đúng · <span className="font-mono">{selectedGk2Day.questionsGradedCount}</span> đã chấm
                    {selectedGk2Day.questionsInProgressCount > 0 && (
                      <span>
                        {' '}
                        · <span className="font-mono">{selectedGk2Day.questionsInProgressCount}</span> đang làm (chưa chấm)
                      </span>
                    )}
                    {selectedGk2Day.questionsManualReviewedCount > 0 && (
                      <span>
                        {' '}
                        · <span className="font-mono">{selectedGk2Day.questionsManualReviewedCount}</span> tự đối chiếu đạt
                      </span>
                    )}
                  </div>
                </div>
              ) : (
                <div style={{ display: 'grid', gap: '0.5rem', marginBottom: '1rem', fontSize: 'var(--text-sm)' }}>
                  <div>
                    <strong>Đề thi thử GK2 đã nộp:</strong>{' '}
                    <span className="font-mono">{selectedGk2Day.mockExamsSubmittedCount}</span> lần
                  </div>
                  <div>
                    <strong>Câu GK2 trong Sổ tay lỗi sai chưa ôn xong:</strong>{' '}
                    <span className="font-mono">{selectedGk2Day.unresolvedMistakesCount}</span> câu
                  </div>
                </div>
              )}

              {getGk2DaySourceRefs(selectedGk2Day.config.day).length > 0 && (
                <div style={{ marginBottom: '0.85rem' }}>
                  <DocumentReferenceGroup
                    title="Tài liệu gốc trọng tâm trong ngày"
                    collapsible
                    defaultOpen
                    compact
                    items={getGk2DaySourceRefs(selectedGk2Day.config.day).map((ref) => ({
                      materialId: ref.materialId,
                      pages: ref.pages,
                    }))}
                  />
                </div>
              )}

              <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap' }}>
                <Button
                  variant="primary"
                  onClick={() => {
                    if (selectedGk2Day.config.requiresMockExam) {
                      onNavigate('mock-exam');
                    } else if (selectedGk2Day.recommendedArticleId && selectedGk2Day.lessonsReadCount === 0) {
                      onOpenArticle(selectedGk2Day.recommendedArticleId);
                    } else if (selectedGk2Day.scopeId && onOpenRoadmapDay) {
                      onOpenRoadmapDay(
                        selectedGk2Day.scopeId,
                        selectedGk2Day.recommendedQuestionId ?? undefined,
                      );
                    } else if (selectedGk2Day.recommendedQuestionId) {
                      onOpenQuestion(selectedGk2Day.recommendedQuestionId);
                    } else {
                      onNavigate('practice');
                    }
                  }}
                >
                  <span>Bắt đầu học ngay</span>
                  <ArrowRight size={15} />
                </Button>
                {selectedGk2Day.config.requiresMockExam ? (
                  <Button variant="secondary" onClick={() => onNavigate('mistakes')}>
                    Mở Sổ tay lỗi sai
                  </Button>
                ) : (
                  selectedGk2Day.recommendedQuestionId && (
                    <Button
                      variant="secondary"
                      onClick={() => {
                        if (selectedGk2Day.scopeId && onOpenRoadmapDay) {
                          onOpenRoadmapDay(
                            selectedGk2Day.scopeId,
                            selectedGk2Day.recommendedQuestionId!,
                          );
                        } else {
                          onOpenQuestion(selectedGk2Day.recommendedQuestionId!);
                        }
                      }}
                    >
                      Luyện câu hỏi Ngày {selectedGk2Day.config.day} ({selectedGk2Day.questionsTotal} câu)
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
                <StatusIndicator tone="info" label={`Bài học Ch.4 đã đọc: ${globalStats.lessonsRead}/19`} dot={false} />
                <StatusIndicator tone="neutral" label={`Đang làm (chưa chấm): ${globalStats.inProgress}`} dot={false} />
                <StatusIndicator tone="info" label={`Đã chấm/nộp: ${globalStats.graded}/${CH4_VERIFIED_QUESTIONS.length}`} dot={false} />
                <StatusIndicator tone="success" label={`Đúng hoàn toàn: ${globalStats.correct}`} dot={false} />
                <StatusIndicator tone="error" label={`Sai: ${globalStats.incorrect}`} dot={false} />
                <StatusIndicator tone="warning" label={`Đúng 1 phần / tự đối chiếu: ${globalStats.partial} (${globalStats.manualReviewed} đạt)`} dot={false} />
                <StatusIndicator tone="info" label={`Đề thi thử GK2 đã nộp: ${globalStats.examsSubmitted}`} dot={false} />
              </div>
              <FeedbackMessage tone="info">
                Mở lời giải chi tiết không tự động đánh dấu hoàn thành ngày học — tiến độ chỉ tăng khi
                bạn tự đánh dấu đã đọc bài học, làm đúng/tự đối chiếu bài tập hoặc nộp đề thi thử.
              </FeedbackMessage>
            </section>
          </div>

          {/* Right: 7-Day GK2 Navigator */}
          <section className="section-block" aria-label="Danh sách 7 ngày GK2">
            <div className="section-label" style={{ marginBottom: '0.85rem' }}>
              Lộ trình GK2 · Chương 4 (7 ngày)
            </div>

            <div className="roadmap-day-list">
              {dayProgressList.map((d) => {
                const isSelected = d.config.day === selectedGk2Day.config.day;
                return (
                  <button
                    key={d.config.day}
                    type="button"
                    onClick={() => setSelectedGk2DayNum(d.config.day)}
                    aria-pressed={isSelected}
                    className={`roadmap-day-item ${isSelected ? 'roadmap-day-item--selected' : ''}`.trim()}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', minWidth: 0 }}>
                      {renderStatusIcon(d.status)}
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 'var(--text-sm)', fontWeight: 600 }}>
                          {d.config.title}
                        </div>
                        <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                          {d.config.requiresMockExam
                            ? `Đã nộp ${d.mockExamsSubmittedCount} đề · ${d.unresolvedMistakesCount} câu GK2 chưa ôn`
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
          </section>
        </div>
      ) : (
        <div className="roadmap-main-grid">
          {/* Mobile Day Dropdown for SQL Lab & Final Theory */}
          <div className="roadmap-mobile-day-select">
            <Select
              id="roadmap-track-mobile-select"
              label={roadmapTab === 'sql_lab' ? 'Chọn ngày CK Lab SQL' : 'Chọn ngày CK Lý thuyết'}
              value={String(activeDetailedDay.day)}
              onChange={(e) => setActiveDetailedDayNum(Number(e.target.value))}
              options={activeDetailedList.map((d) => ({
                value: String(d.day),
                label: `${d.title} — ${d.progressLabel}`,
              }))}
            />
          </div>

          {/* Left: Selected Day Detail Card + Track Summary */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <section
              className="section-block roadmap-today-focus"
              aria-label="Chi tiết nhiệm vụ giai đoạn đã chọn"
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
                  {roadmapTab === 'sql_lab'
                    ? `Giai đoạn 2 · Ngày ${activeDetailedDay.day}/7 (CK Lab MySQL 8.4)`
                    : `Giai đoạn 3 · Ngày ${activeDetailedDay.day}/16 (CK Lý thuyết Ch.1–6)`}
                </span>
                <StatusIndicator
                  tone={STATUS_META[activeDetailedDay.status].tone}
                  label={activeDetailedDay.progressLabel}
                />
              </div>

              <h2 style={{ marginBottom: '0.35rem' }}>{activeDetailedDay.title}</h2>
              {activeDetailedDay.subtitle && (
                <div
                  style={{
                    fontSize: 'var(--text-sm)',
                    fontWeight: 500,
                    color: 'var(--text-primary)',
                    marginBottom: '0.35rem',
                  }}
                >
                  {activeDetailedDay.subtitle}
                </div>
              )}
              <p
                style={{
                  fontSize: 'var(--text-sm)',
                  color: 'var(--text-secondary)',
                  marginBottom: '0.85rem',
                }}
              >
                {activeDetailedDay.description}
              </p>

              {/* Related Knowledge Articles or SQL Patterns */}
              {activeDetailedDay.lessonIds && activeDetailedDay.lessonIds.length > 0 && (
                <div style={{ marginBottom: '0.9rem' }}>
                  <div className="section-label" style={{ marginBottom: 4 }}>
                    Kiến thức nền tảng ({activeDetailedDay.lessonsReadCount ?? 0}/{activeDetailedDay.lessonsTotal ?? activeDetailedDay.lessonIds.length} bài đã đọc)
                  </div>
                  <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                    {activeDetailedDay.lessonIds.map((lid) => {
                      const art = ALL_KNOWLEDGE_BY_ID[lid];
                      const isRead = Boolean(lessonProgress[lid]?.markedReadAt);
                      return (
                        <Button
                          key={lid}
                          variant={isRead ? 'primary' : 'secondary'}
                          size="sm"
                          onClick={() => onOpenArticle(lid)}
                        >
                          <BookOpen size={13} />
                          <span>
                            {art?.title ?? lid} {isRead ? '✓' : ''}
                          </span>
                        </Button>
                      );
                    })}
                  </div>
                </div>
              )}

              {activeDetailedDay.sqlPatternIds && activeDetailedDay.sqlPatternIds.length > 0 && (
                <div style={{ marginBottom: '0.9rem' }}>
                  <div className="section-label" style={{ marginBottom: 4 }}>
                    Mẫu cú pháp & dạng bài trọng tâm trong Thư viện SQL
                  </div>
                  <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                    {activeDetailedDay.sqlPatternIds.map((pid) => {
                      const pattern = SQL_PATTERNS_BY_ID[pid];
                      const isRead = Boolean(lessonProgress[`sql-pattern:${pid}`]?.markedReadAt);
                      if (!pattern) return null;
                      return (
                        <Button
                          key={pid}
                          variant={isRead ? 'primary' : 'secondary'}
                          size="sm"
                          onClick={() => {
                            if (onOpenSqlPattern) onOpenSqlPattern(pid);
                            else onNavigate('sql-library');
                          }}
                        >
                          <Code2 size={13} />
                          <span>
                            {pattern.name} {isRead ? '✓' : ''}
                          </span>
                        </Button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Completion Criteria & Track Metrics */}
              <div
                style={{
                  padding: '0.65rem 0.8rem',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--border-default)',
                  backgroundColor: 'var(--bg-canvas)',
                  fontSize: 'var(--text-sm)',
                  marginBottom: '0.9rem',
                  display: 'grid',
                  gap: '0.35rem',
                }}
              >
                <div>
                  <strong>Tiêu chí hoàn thành:</strong> {activeDetailedDay.completionCriteria}
                </div>
                {activeDetailedDay.questionIds && activeDetailedDay.questionIds.length > 0 && (
                  <div style={{ color: 'var(--text-secondary)' }}>
                    <strong>Ngân hàng câu hỏi gắn với ngày {activeDetailedDay.day}:</strong>{' '}
                    <span className="font-mono">
                      {activeDetailedDay.correctCount ?? 0}/{activeDetailedDay.questionIds.length}
                    </span>{' '}
                    câu đã đạt chuẩn
                  </div>
                )}
                {activeDetailedDay.unresolvedMistakesCount !== undefined && (
                  <div style={{ color: 'var(--text-secondary)' }}>
                    <strong>Lỗi sai cùng chặng chưa khắc phục:</strong>{' '}
                    <span className="font-mono">{activeDetailedDay.unresolvedMistakesCount}</span> câu
                  </div>
                )}
              </div>

              {activeDetailedDay.sourceRefs && activeDetailedDay.sourceRefs.length > 0 && (
                <div style={{ marginBottom: '0.85rem' }}>
                  <DocumentReferenceGroup
                    title="Tài liệu gốc nên mở song song"
                    collapsible
                    defaultOpen
                    compact
                    items={activeDetailedDay.sourceRefs.map((ref) => ({
                      materialId: ref.materialId,
                      pages: ref.pages,
                    }))}
                  />
                </div>
              )}

              <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap' }}>
                <Button
                  variant="primary"
                  onClick={() => handleOpenDetailedDayAction(activeDetailedDay)}
                >
                  <span>{activeDetailedDay.targetLabel}</span>
                  <ArrowRight size={15} />
                </Button>

                {roadmapTab === 'sql_lab' ? (
                  <>
                    <Button variant="secondary" onClick={() => onNavigate('sql-library')}>
                      Thư viện SQL
                    </Button>
                    <Button variant="secondary" onClick={() => onNavigate('cheat-sheet')}>
                      SQL Cheat Sheet
                    </Button>
                  </>
                ) : (
                  <>
                    {activeDetailedDay.targetId && (
                      <Button
                        variant="secondary"
                        onClick={() => onOpenArticle(activeDetailedDay.targetId!)}
                      >
                        Đọc bài học đầu ngày
                      </Button>
                    )}
                    <Button variant="secondary" onClick={() => onNavigate('final-mock-exam')}>
                      Thi thử CK Lý thuyết
                    </Button>
                  </>
                )}
              </div>
            </section>

            {/* Track Progress Summary */}
            <section className="section-block" style={{ display: 'grid', gap: '0.75rem' }}>
              {roadmapTab === 'sql_lab' ? (
                <>
                  <div className="section-label" style={{ marginBottom: 0 }}>
                    Tiến độ thực tế CK Lab · MySQL 8.4
                  </div>
                  <ProgressIndicator
                    label={`Hoàn thành ${sqlDaysCompleted}/7 ngày CK Lab · Còn ${Math.max(0, daysUntilDate(examDates.lab) ?? 0)} ngày đến mốc CK Lab`}
                    value={sqlDaysCompleted}
                    max={7}
                  />
                  <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                    <StatusIndicator
                      tone="info"
                      label={`Đã viết code nháp: ${unifiedSummary.sqlLab.sqlDraftsCount}/${unifiedSummary.sqlLab.sqlTotalQuestions}`}
                      dot={false}
                    />
                    <StatusIndicator
                      tone="success"
                      label={`Chấm tự động đạt: ${unifiedSummary.sqlLab.sqlGradedPassedCount}/${unifiedSummary.sqlLab.sqlAutoGradedTotal}`}
                      dot={false}
                    />
                    <StatusIndicator
                      tone="neutral"
                      label={`Tự kiểm tra đạt: ${sqlSelfCheckDone}/${unifiedSummary.sqlLab.sqlSelfCheckTotal}`}
                      dot={false}
                    />
                    <StatusIndicator
                      tone="info"
                      label={`Bài Thư viện SQL: ${unifiedSummary.sqlLab.sqlPatternsTotal}`}
                      dot={false}
                    />
                    <StatusIndicator
                      tone="info"
                      label={`Đề Thi thử SQL đã nộp: ${unifiedSummary.sqlLab.sqlMockExamsSubmittedCount}`}
                      dot={false}
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="section-label" style={{ marginBottom: 0 }}>
                    Tiến độ thực tế CK Lý thuyết · Ch.1–6 (Ưu tiên Ch.5 & Ch.6)
                  </div>
                  <ProgressIndicator
                    label={`Hoàn thành ${finalDaysCompleted}/16 ngày CK Lý thuyết · Còn ${Math.max(0, daysUntilDate(examDates.final) ?? 0)} ngày đến mốc Cuối kỳ`}
                    value={finalDaysCompleted}
                    max={16}
                  />
                  <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                    <StatusIndicator
                      tone="info"
                      label={`Bài học đã đọc: ${unifiedSummary.finalTheory.lessonsReadCount}/${unifiedSummary.finalTheory.lessonsTotal}`}
                      dot={false}
                    />
                    <StatusIndicator
                      tone="success"
                      label={`Đúng/Đạt CK: ${unifiedSummary.finalTheory.questionsCorrectCount}/${unifiedSummary.finalTheory.questionsTotal}`}
                      dot={false}
                    />
                    <StatusIndicator
                      tone="info"
                      label={`Đã kiểm tra: ${unifiedSummary.finalTheory.questionsGradedCount}`}
                      dot={false}
                    />
                    <StatusIndicator
                      tone="info"
                      label={`Đề Thi thử CK đã nộp: ${unifiedSummary.finalTheory.finalMockExamsSubmittedCount}`}
                      dot={false}
                    />
                  </div>
                  <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                    {unifiedSummary.finalTheory.byChapter.map((ch) => (
                      <StatusIndicator
                        key={ch.chapterId}
                        tone="neutral"
                        label={`${ch.label}: ${ch.correctCount}/${ch.totalCount}`}
                        dot={false}
                      />
                    ))}
                  </div>
                </>
              )}
              <FeedbackMessage tone="info">
                Tiến độ mỗi chặng được tách độc lập từ dữ liệu thật trong IndexedDB; chỉ bài đã đọc, câu đạt chuẩn và đề đã chấm mới được tính hoàn thành.
              </FeedbackMessage>
            </section>
          </div>

          {/* Right: Interactive Day Navigator */}
          <section
            className="section-block"
            aria-label={roadmapTab === 'sql_lab' ? 'Danh sách 7 ngày CK Lab' : 'Danh sách 16 ngày CK Lý thuyết'}
          >
            <div className="section-label" style={{ marginBottom: '0.85rem' }}>
              {roadmapTab === 'sql_lab'
                ? 'Lộ trình CK Lab · MySQL 8.4 (7 ngày)'
                : 'Lộ trình CK Lý thuyết · Ch.1–6 (16 ngày)'}
            </div>

            <div className="roadmap-day-list">
              {activeDetailedList.map((item) => {
                const isSelected = item.day === activeDetailedDay.day;
                return (
                  <button
                    key={item.day}
                    type="button"
                    onClick={() => setActiveDetailedDayNum(item.day)}
                    aria-pressed={isSelected}
                    className={`roadmap-day-item ${isSelected ? 'roadmap-day-item--selected' : ''}`.trim()}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', minWidth: 0 }}>
                      {renderStatusIcon(item.status)}
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 'var(--text-sm)', fontWeight: 600 }}>
                          {item.title}
                        </div>
                        <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                          {item.description}
                        </div>
                      </div>
                    </div>
                    <StatusIndicator
                      tone={STATUS_META[item.status].tone}
                      label={item.progressLabel}
                      dot={false}
                    />
                  </button>
                );
              })}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
