import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  Play,
  RotateCcw,
} from 'lucide-react';
import type {
  FinalMockExamConfig,
  FinalMockExamSaveStatus,
  FinalMockExamSession,
} from '@/types/spec';
import {
  ALL_FINAL_THEORY_INCLUDING_ARCHIVE_BY_ID,
  FINAL_THEORY_BY_ID,
  FINAL_THEORY_CHAPTER_LABELS,
  FINAL_THEORY_TYPE_LABELS,
  FINAL_THEORY_VERIFIED_QUESTIONS,
  FINAL_VARIANT_QUESTIONS,
  REAL_FINAL_EXAM_QUESTIONS,
} from '@/data/finalTheoryBank';
import {
  formatFinalCorrectAnswer,
  formatFinalUserAnswer,
  parseMultiChoiceInput,
  serializeMultiChoiceInput,
} from '@/lib/finalTheoryGrader';
import { getMockExamOptions } from '@/lib/finalOptionOrder';
import {
  buildFinalMockExamQuestionIds,
  createFinalMockExamSession,
  FINAL_MOCK_DURATION_OPTIONS,
  FINAL_MOCK_EXAM_PRESETS,
  FINAL_MOCK_QUESTION_COUNT_OPTIONS,
  resolveEffectiveFinalMockConfig,
  type FinalMockExamAction,
} from './finalMockExam';
import { QuestionTablesBlock } from '@/components/ui/QuestionTablesBlock';
import { OptionVisualInline, QuestionVisualPanel } from '@/components/ui/QuestionVisualPanel';
import { getDeduplicatedQuestionVisualIds, SharedContextCard } from '@/components/ui/SharedContextCard';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/FormControls';
import {
  FeedbackMessage,
  SourceLabel,
  StatusIndicator,
} from '@/components/ui/FeedbackAndNav';
import { PageHeader } from '@/components/ui/PageHeader';
import {
  ExamAccessModeSelector,
  ExamResultSummaryStrip,
  ExamRetryWrongButton,
  ExamSessionHeader,
  ExamSetupLayout,
  ExamSpecsGrid,
} from '@/components/ui/ExamPrimitives';
import { buildFinalRetryActionModel } from '@/lib/examSummaryHelpers';
import { OriginalSourcePanel } from '@/components/ui/OriginalSourcePanel';
import {
  AnswerReviewCard,
  McqOptionsReviewList,
  QuestionReviewWorkspace,
  type ReviewTileStatus,
} from '@/components/ui/ExamReviewPrimitives';
import { MathText } from '@/components/ui/MathText';
import { AnswerPaneFrame, WorkspaceActionToolbar } from '@/components/ui/WorkspaceActionToolbar';
import { Dialog } from '@/components/ui/Overlay';
import { ResizablePanels } from '@/components/ui/ResizablePanels';
import { resetScrollContainerToTop } from '@/lib/scrollRestoration';
import {
  clampPanelWidthForViewport,
  readLayoutNumber,
  resetLayoutPreference,
  writeLayoutNumber,
} from '@/lib/layoutPreferences';

const FINAL_MOCK_NAV_KEY = 'nav.finalMockWidth';
const DEFAULT_FINAL_MOCK_NAV_WIDTH = 248;
const MIN_FINAL_MOCK_NAV_WIDTH = 180;
const MAX_FINAL_MOCK_NAV_WIDTH = 380;

interface FinalMockExamScreenProps {
  sessions: FinalMockExamSession[];
  saveStatuses: Record<string, FinalMockExamSaveStatus>;
  saveErrors: Record<string, string | null>;
  onStartSession: (session: FinalMockExamSession) => boolean;
  onUpdateSession: (sessionId: string, action: FinalMockExamAction) => void;
  onRetrySave: (sessionId: string) => void;
  onOpenKnowledge: (articleId: string) => void;
  onRetryQuestion?: (questionId: string) => void;
}

function formatTimer(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function FinalMockExamScreen({
  sessions,
  saveStatuses,
  saveErrors,
  onStartSession,
  onUpdateSession,
  onRetrySave,
  onOpenKnowledge,
  onRetryQuestion,
}: FinalMockExamScreenProps) {
  const [selectedPresetId, setSelectedPresetId] = useState<string>(FINAL_MOCK_EXAM_PRESETS[0].id);
  const [customConfig, setCustomConfig] = useState<FinalMockExamConfig>(
    FINAL_MOCK_EXAM_PRESETS.find((p) => p.isConfigurableCustom)?.defaultConfig ??
      FINAL_MOCK_EXAM_PRESETS[0].defaultConfig,
  );
  const lookupQuestion = (qid: string) =>
    FINAL_THEORY_BY_ID[qid] ?? ALL_FINAL_THEORY_INCLUDING_ARCHIVE_BY_ID[qid];
  const [accessMode, setAccessMode] = useState<'strict_exam' | 'practice_with_source'>('strict_exam');
  const [viewingSessionId, setViewingSessionId] = useState<string | null>(null);
  const [confirmSubmitOpen, setConfirmSubmitOpen] = useState(false);
  const [reviewFilter, setReviewFilter] = useState<'all' | 'correct' | 'incorrect' | 'blank' | 'flagged' | 'manual'>('all');
  const [selectedReviewId, setSelectedReviewId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280,
  );
  const [navWidth, setNavWidth] = useState<number>(() =>
    readLayoutNumber(
      FINAL_MOCK_NAV_KEY,
      DEFAULT_FINAL_MOCK_NAV_WIDTH,
      MIN_FINAL_MOCK_NAV_WIDTH,
      MAX_FINAL_MOCK_NAV_WIDTH,
    ),
  );
  const [navDragging, setNavDragging] = useState(false);
  const scrollRootRef = useRef<HTMLDivElement | null>(null);
  const promptPaneRef = useRef<HTMLDivElement | null>(null);
  const answerPaneRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const effectiveNavWidth = clampPanelWidthForViewport(
    navWidth,
    MIN_FINAL_MOCK_NAV_WIDTH,
    MAX_FINAL_MOCK_NAV_WIDTH,
    viewportWidth,
    520,
  );

  const commitNavWidth = (nextRaw: number) => {
    const next = clampPanelWidthForViewport(
      nextRaw,
      MIN_FINAL_MOCK_NAV_WIDTH,
      MAX_FINAL_MOCK_NAV_WIDTH,
      viewportWidth,
      520,
    );
    setNavWidth(next);
    writeLayoutNumber(FINAL_MOCK_NAV_KEY, next);
  };

  const resetNavWidth = () => {
    setNavWidth(DEFAULT_FINAL_MOCK_NAV_WIDTH);
    resetLayoutPreference(FINAL_MOCK_NAV_KEY);
  };

  const handleNavResizePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = effectiveNavWidth;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setNavDragging(true);
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMove = (moveEvent: PointerEvent) => {
      commitNavWidth(startWidth + (moveEvent.clientX - startX));
    };

    const onUp = () => {
      setNavDragging(false);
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

  const handleNavResizeKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      commitNavWidth(effectiveNavWidth + 16);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      commitNavWidth(effectiveNavWidth - 16);
    } else if (e.key === 'Home') {
      e.preventDefault();
      resetNavWidth();
    }
  };

  const activeSession = useMemo(
    () => sessions.find((s) => s.status === 'in_progress') ?? null,
    [sessions],
  );
  const submittedSessions = useMemo(
    () => sessions.filter((s) => s.status === 'submitted'),
    [sessions],
  );
  const viewingSession = useMemo(() => {
    if (activeSession) return activeSession;
    if (viewingSessionId) {
      return submittedSessions.find((s) => s.sessionId === viewingSessionId) ?? null;
    }
    return null;
  }, [activeSession, submittedSessions, viewingSessionId]);

  const viewKey = !viewingSession
    ? 'setup'
    : viewingSession.status === 'in_progress'
      ? `active:${viewingSession.sessionId}`
      : `result:${viewingSession.sessionId}`;

  useEffect(() => {
    resetScrollContainerToTop(scrollRootRef.current);
  }, [viewKey]);

  useEffect(() => {
    setReviewFilter('all');
    setSelectedReviewId(null);
  }, [viewingSession?.sessionId]);

  useEffect(() => {
    if (promptPaneRef.current) promptPaneRef.current.scrollTop = 0;
    if (answerPaneRef.current) answerPaneRef.current.scrollTop = 0;
  }, [viewingSession?.sessionId, viewingSession?.activeQuestionId]);

  useEffect(() => {
    if (!activeSession) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [activeSession]);

  const activePreset =
    FINAL_MOCK_EXAM_PRESETS.find((p) => p.id === selectedPresetId) ?? FINAL_MOCK_EXAM_PRESETS[0];
  const requestedConfig = activePreset.isConfigurableCustom ? customConfig : activePreset.defaultConfig;
  const previewIds = useMemo(
    () =>
      buildFinalMockExamQuestionIds(
        activePreset.id,
        requestedConfig,
        FINAL_THEORY_VERIFIED_QUESTIONS,
      ),
    [activePreset.id, requestedConfig],
  );
  const { config: effectiveConfig, clampedByPool } = useMemo(
    () => resolveEffectiveFinalMockConfig(requestedConfig, previewIds.length),
    [requestedConfig, previewIds.length],
  );

  const handleStartExam = () => {
    if (previewIds.length === 0) return;
    const now = Date.now();
    const session = createFinalMockExamSession({
      presetId: activePreset.id,
      examTitle: activePreset.title,
      isConfigurableCustom: activePreset.isConfigurableCustom,
      config: effectiveConfig,
      orderedQuestionIds: previewIds,
      accessMode,
      now,
    });
    setNowMs(now);
    if (onStartSession(session)) {
      setViewingSessionId(null);
    }
  };

  // ---------------- SETUP MODE ----------------
  if (!viewingSession) {
    return (
      <div ref={scrollRootRef} className="workspace-scroll-page">
        <div className="page-container">
          <PageHeader
            eyebrow="CH.1–6 · CUỐI KỲ LÝ THUYẾT"
            title="Thi thử Cuối kỳ Lý thuyết (Trên máy tính)"
            subtitle="Mô phỏng giao diện thi trắc nghiệm trên máy tính (CBT 100% trắc nghiệm) với bộ đếm giờ, đặt cờ xem lại và báo cáo chi tiết theo từng chương."
            actions={
              <StatusIndicator
                tone="info"
                label={`${FINAL_THEORY_VERIFIED_QUESTIONS.length} câu đã xác minh`}
                dot={false}
              />
            }
          />

          <ExamSetupLayout
            selectorTitle="1. Bộ đề thi thử"
            selectorCountLabel={`${FINAL_MOCK_EXAM_PRESETS.length} cấu hình`}
            selectorList={
              <>
                {FINAL_MOCK_EXAM_PRESETS.map((p) => {
                  const selected = p.id === activePreset.id;
                  const kindLabel =
                    p.presetKind === 'cbt_blueprint'
                      ? 'Mô phỏng chuẩn CBT 40 câu / 60 phút'
                      : p.presetKind === 'real_exam'
                        ? p.isCompleteExam
                          ? 'Đề thi thật hoàn chỉnh'
                          : p.originalTotalQuestions
                            ? `Đề thật · Chưa đầy đủ (phục hồi ${p.verifiedQuestionCount ?? p.defaultConfig.questionCount}/${p.originalTotalQuestions} câu)`
                            : `Đề thật · Bộ phục hồi ${p.verifiedQuestionCount ?? p.defaultConfig.questionCount} câu`
                        : 'Tùy chỉnh';
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className={`exam-selector-item ${selected ? 'exam-selector-item--active' : ''}`.trim()}
                      onClick={() => setSelectedPresetId(p.id)}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.4rem', flexWrap: 'wrap' }}>
                        <span className={`priority-pill ${p.presetKind === 'cbt_blueprint' ? 'priority-pill--S' : p.presetKind === 'real_exam' ? 'priority-pill--A' : ''}`.trim()}>
                          {kindLabel}
                        </span>
                        <span className="font-mono" style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
                          {p.defaultConfig.questionCount} câu · {p.defaultConfig.durationMinutes}p
                        </span>
                      </div>
                      <strong style={{ fontSize: 'var(--text-sm)' }}>{p.title}</strong>
                      <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                        {p.description}
                      </span>
                    </button>
                  );
                })}
              </>
            }
            detailPanel={
              <>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <div className="section-label" style={{ marginBottom: 0 }}>
                    2. Cấu hình phiên thi & Quy chế tài liệu
                  </div>
                  <StatusIndicator
                    tone={accessMode === 'strict_exam' ? 'info' : 'warning'}
                    label={accessMode === 'strict_exam' ? 'Mô phỏng thi thật' : 'Luyện thi có nguồn'}
                    dot={false}
                  />
                </div>

                <ExamSpecsGrid
                  items={[
                    {
                      label: 'Số câu áp dụng',
                      value: `${effectiveConfig.questionCount} câu${clampedByPool ? ` (giới hạn theo ngân hàng lọc: ${previewIds.length})` : ''}`,
                    },
                    {
                      label: 'Thời lượng làm bài',
                      value: `${effectiveConfig.durationMinutes} phút`,
                    },
                    {
                      label: 'Phạm vi chương',
                      value: effectiveConfig.chapterIds.map((id) => id.toUpperCase()).join(', '),
                    },
                    {
                      label: 'Định dạng câu hỏi',
                      value: '100% Trắc nghiệm trên máy tính (1 đáp án / Nhiều lựa chọn)',
                    },
                  ]}
                />

                {activePreset.completenessNote && (
                  <FeedbackMessage
                    tone={
                      activePreset.presetKind === 'real_exam' && activePreset.isCompleteExam === false
                        ? 'warning'
                        : 'info'
                    }
                  >
                    {activePreset.completenessNote}
                  </FeedbackMessage>
                )}

                {activePreset.isConfigurableCustom && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
                    <div>
                      <div className="section-label" style={{ marginBottom: '0.4rem' }}>
                        Chọn chương ôn tập
                      </div>
                      <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                        {Object.entries(FINAL_THEORY_CHAPTER_LABELS).map(([chId, label]) => {
                          const checked = customConfig.chapterIds.includes(chId);
                          return (
                            <label
                              key={chId}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '0.35rem',
                                padding: '0.35rem 0.6rem',
                                borderRadius: 'var(--radius-sm)',
                                border: `1px solid ${checked ? 'var(--accent)' : 'var(--border-default)'}`,
                                backgroundColor: checked ? 'var(--accent-tint)' : 'var(--bg-canvas)',
                                fontSize: 'var(--text-xs)',
                                cursor: 'pointer',
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => {
                                  const next = checked
                                    ? customConfig.chapterIds.filter((c) => c !== chId)
                                    : [...customConfig.chapterIds, chId];
                                  if (next.length > 0) {
                                    setCustomConfig({ ...customConfig, chapterIds: next });
                                  }
                                }}
                              />
                              <span>{label}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.75rem' }}>
                      <Select
                        id="final-mock-question-count"
                        label="Số câu hỏi"
                        value={String(customConfig.questionCount)}
                        onChange={(e) =>
                          setCustomConfig({
                            ...customConfig,
                            questionCount: Number(e.target.value),
                          })
                        }
                        options={FINAL_MOCK_QUESTION_COUNT_OPTIONS.map((n) => ({
                          value: String(n),
                          label: `${n} câu`,
                        }))}
                      />
                      <Select
                        id="final-mock-duration"
                        label="Thời lượng làm bài"
                        value={String(customConfig.durationMinutes)}
                        onChange={(e) =>
                          setCustomConfig({
                            ...customConfig,
                            durationMinutes: Number(e.target.value),
                          })
                        }
                        options={FINAL_MOCK_DURATION_OPTIONS.map((m) => ({
                          value: String(m),
                          label: `${m} phút`,
                        }))}
                      />
                      <Select
                        id="final-mock-role-filter"
                        label="Nguồn ưu tiên"
                        value={customConfig.bankRoleFilter ?? 'all'}
                        onChange={(e) =>
                          setCustomConfig({
                            ...customConfig,
                            bankRoleFilter: e.target.value as FinalMockExamConfig['bankRoleFilter'],
                          })
                        }
                        options={[
                          { value: 'all', label: `Toàn bộ ngân hàng MCQ (${FINAL_THEORY_VERIFIED_QUESTIONS.length})` },
                          {
                            value: 'real_and_variants',
                            label: `Ưu tiên Đề thật & Biến thể (${REAL_FINAL_EXAM_QUESTIONS.length + FINAL_VARIANT_QUESTIONS.length})`,
                          },
                          { value: 'active_real', label: `Chỉ Đề thi thật (${REAL_FINAL_EXAM_QUESTIONS.length})` },
                        ]}
                      />
                    </div>
                  </div>
                )}

                <ExamAccessModeSelector
                  value={accessMode}
                  onChange={setAccessMode}
                  options={[
                    {
                      value: 'strict_exam',
                      title: 'Mô phỏng thi thật (Mở đề gốc, khóa slide)',
                      description:
                        'Khóa slide kiến thức, tắt gợi ý và khóa điều hướng cho đến khi nộp bài hoặc kết thúc phiên; vẫn cho phép mở đề thi gốc có cảnh báo đáp án.',
                      isOpen: false,
                    },
                    {
                      value: 'practice_with_source',
                      title: 'Chế độ luyện có xem slide (Vẫn bấm giờ làm đề)',
                      description:
                        'Cho phép mở slide bài giảng đã nhập trong Kho cá nhân ở tab mới để tra cứu lý thuyết khi đang làm bài.',
                      isOpen: true,
                    },
                  ]}
                />

                {clampedByPool && (
                  <FeedbackMessage tone="warning">
                    Phạm vi lọc hiện tại có {previewIds.length} câu đã xác minh nên đề sẽ gồm {previewIds.length} câu thay vì {requestedConfig.questionCount} câu.
                  </FeedbackMessage>
                )}

                <FeedbackMessage tone="info">
                  Tóm tắt đề chuẩn bị tạo: <strong>{previewIds.length} câu</strong> · Thời lượng{' '}
                  <strong>{effectiveConfig.durationMinutes} phút</strong>. Bạn có thể tự chọn số câu và thời gian phù hợp với nhịp ôn tập cá nhân.
                </FeedbackMessage>

                <div>
                  <Button variant="primary" onClick={handleStartExam} disabled={previewIds.length === 0}>
                    <Play size={15} />
                    <span>Bắt đầu làm bài ({previewIds.length} câu · {effectiveConfig.durationMinutes} phút)</span>
                  </Button>
                </div>
              </>
            }
            historyPanel={
              submittedSessions.length > 0 ? (
                <section className="section-block" style={{ display: 'grid', gap: '0.75rem' }}>
                  <div className="section-label" style={{ marginBottom: 0 }}>
                    Lịch sử bài thi thử Cuối kỳ đã nộp ({submittedSessions.length})
                  </div>
                  <div className="exam-history-list">
                    {submittedSessions.map((s) => (
                      <div key={s.sessionId} className="exam-history-item">
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
                          <strong style={{ fontSize: 'var(--text-sm)' }}>{s.examTitle}</strong>
                          <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                            {new Date(s.submittedAt ?? s.startedAt).toLocaleString('vi-VN')} ·{' '}
                            {s.orderedQuestionIds.length} câu ({s.durationMinutes} phút) ·{' '}
                            {s.snapshot?.correctCount ?? 0}/{s.snapshot?.autoGradableTotal ?? 0} câu tự động đúng
                            {s.snapshot?.accuracyPercent !== null && s.snapshot?.accuracyPercent !== undefined
                              ? ` (${s.snapshot.accuracyPercent}%)`
                              : ''}
                          </span>
                        </div>
                        <Button variant="secondary" size="sm" onClick={() => setViewingSessionId(s.sessionId)}>
                          Xem kết quả
                        </Button>
                      </div>
                    ))}
                  </div>
                </section>
              ) : undefined
            }
          />
        </div>
      </div>
    );
  }

  // ---------------- ACTIVE EXAM MODE ----------------
  if (viewingSession.status === 'in_progress') {
    const remainingMs = Math.min(
      viewingSession.durationMinutes * 60_000,
      Math.max(0, viewingSession.deadlineAt - nowMs),
    );
    const timerUrgency =
      remainingMs <= 60_000 ? 'urgent' : remainingMs <= 5 * 60_000 ? 'warning' : 'normal';
    const activeQId = viewingSession.activeQuestionId || viewingSession.orderedQuestionIds[0];
    const activeQ = lookupQuestion(activeQId);
    const activeIdx = viewingSession.orderedQuestionIds.indexOf(activeQId);
    const answerVal = viewingSession.answers[activeQId] ?? '';
    const isFlagged = viewingSession.flaggedQuestionIds.includes(activeQId);
    const answeredCount = viewingSession.orderedQuestionIds.filter(
      (id) => (viewingSession.answers[id] ?? '').trim().length > 0,
    ).length;

    const updateAnswer = (val: string) => {
      onUpdateSession(viewingSession.sessionId, {
        type: 'answer',
        questionId: activeQId,
        value: val,
      });
    };

    const toggleFlag = () => {
      onUpdateSession(viewingSession.sessionId, {
        type: 'flag',
        questionId: activeQId,
      });
    };

    const selectQuestion = (qid: string) => {
      onUpdateSession(viewingSession.sessionId, {
        type: 'select',
        questionId: qid,
      });
    };

    const saveStatus = saveStatuses[viewingSession.sessionId] ?? 'idle';
    const saveError = saveErrors[viewingSession.sessionId];
    const sessionAccess = viewingSession.accessMode ?? 'strict_exam';

    return (
      <div ref={scrollRootRef} style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, width: '100%' }}>
        <ExamSessionHeader
          title={viewingSession.examTitle}
          subtitle={`Đã trả lời ${answeredCount}/${viewingSession.orderedQuestionIds.length} câu · Thời lượng ${viewingSession.durationMinutes} phút · Đặt cờ ${viewingSession.flaggedQuestionIds.length}`}
          badges={[
            {
              label: sessionAccess === 'practice_with_source' ? 'Có xem slide' : 'Mô phỏng thi thật',
              tone: sessionAccess === 'practice_with_source' ? 'info' : 'warning',
            },
          ]}
          timerText={formatTimer(remainingMs)}
          timerUrgency={timerUrgency}
          saveBadge={
            saveStatus === 'saving' ? (
              <StatusIndicator tone="neutral" label="Đang lưu..." dot={false} />
            ) : saveStatus === 'saved' ? (
              <StatusIndicator tone="success" label="Đã lưu cục bộ" dot={false} />
            ) : saveStatus === 'error' ? (
              <Button variant="secondary" size="sm" onClick={() => onRetrySave(viewingSession.sessionId)}>
                Thử lại lưu
              </Button>
            ) : undefined
          }
          actions={
            <Button variant="primary" size="sm" onClick={() => setConfirmSubmitOpen(true)}>
              <CheckCircle2 size={15} />
              <span>Nộp bài</span>
            </Button>
          }
        />

        {saveStatus === 'error' && (
          <div style={{ padding: '0.5rem 1.25rem', borderBottom: '1px solid var(--border-default)', background: 'var(--bg-surface)', flexShrink: 0 }}>
            <FeedbackMessage tone="error">
              Lưu phiên thi thất bại: {saveError ?? 'Lỗi IndexedDB'}. Vui lòng bấm &quot;Thử lại lưu&quot; để tránh mất dữ liệu.
            </FeedbackMessage>
          </div>
        )}

        <div
          className="exam-active-shell"
          style={{ ['--exam-nav-width' as string]: `${effectiveNavWidth}px` }}
        >
          {/* Question Navigator */}
          <aside className="exam-active-nav exam-active-nav--docked">
            <div className="section-label" style={{ marginBottom: '0.6rem' }}>
              Danh sách câu hỏi ({viewingSession.orderedQuestionIds.length})
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(40px, 1fr))', gap: '0.35rem' }}>
              {viewingSession.orderedQuestionIds.map((qid, idx) => {
                const isCur = qid === activeQId;
                const hasAns = (viewingSession.answers[qid] ?? '').trim().length > 0;
                const flagged = viewingSession.flaggedQuestionIds.includes(qid);
                return (
                  <button
                    key={qid}
                    type="button"
                    onClick={() => selectQuestion(qid)}
                    style={{
                      padding: '0.42rem 0',
                      borderRadius: 'var(--radius-sm)',
                      border: isCur
                        ? '2px solid var(--accent)'
                        : flagged
                          ? '1.5px solid var(--warning-fg)'
                          : '1px solid var(--border-default)',
                      background: hasAns ? 'var(--accent-tint)' : 'var(--bg-canvas)',
                      color: 'var(--text-primary)',
                      fontWeight: isCur ? 700 : 500,
                      fontSize: 'var(--text-xs)',
                      fontFamily: 'var(--font-mono)',
                      cursor: 'pointer',
                    }}
                    title={`Câu ${idx + 1}${flagged ? ' (Đã đặt cờ)' : ''}`}
                  >
                    {idx + 1}{flagged ? '*' : ''}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              role="separator"
              aria-orientation="vertical"
              aria-label="Kéo để thay đổi chiều rộng danh sách câu hỏi"
              aria-valuemin={MIN_FINAL_MOCK_NAV_WIDTH}
              aria-valuemax={MAX_FINAL_MOCK_NAV_WIDTH}
              aria-valuenow={effectiveNavWidth}
              className={`exam-nav-resize-handle ${navDragging ? 'exam-nav-resize-handle--dragging' : ''}`.trim()}
              onPointerDown={handleNavResizePointerDown}
              onKeyDown={handleNavResizeKeyDown}
              onDoubleClick={resetNavWidth}
              title="Kéo, dùng mũi tên Trái/Phải hoặc nhấp đúp để đặt lại"
            />
          </aside>

          {/* Active Question Workspace (2-column resizable independent scroll) */}
          {activeQ && (
            <div className="exam-active-workspace-split exam-active-workspace-split--docked">
              <ResizablePanels
                storageKey="split.final-mock-exam"
                initialLeftPercent={48}
                leftPaneRef={promptPaneRef}
                left={
                  <section className="workspace-pane" style={{ gap: '0.75rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                        <StatusIndicator tone="info" label={`Câu ${activeIdx + 1}/${viewingSession.orderedQuestionIds.length}`} dot={false} />
                        <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                          {FINAL_THEORY_CHAPTER_LABELS[activeQ.chapterId] ?? activeQ.chapterId} ·{' '}
                          {FINAL_THEORY_TYPE_LABELS[activeQ.type] ?? activeQ.type}
                        </span>
                      </div>
                    </div>

                    <SharedContextCard contextId={activeQ.sharedContextId} />

                    <MathText text={activeQ.prompt} />

                    <QuestionVisualPanel
                      assetIds={getDeduplicatedQuestionVisualIds(
                        activeQ.visualAssetIds,
                        activeQ.sharedContextId,
                      )}
                    />

                    <OriginalSourcePanel
                      key={activeQ.id}
                      source={activeQ.source}
                      discrepancyNote={activeQ.discrepancyNote}
                      alternateMaterialIds={activeQ.alternateMaterialIds}
                      relatedKnowledgeIds={activeQ.relatedKnowledgeIds}
                      mode={sessionAccess === 'practice_with_source' ? 'mock_exam_practice_source' : 'mock_exam_active'}
                    />

                    <QuestionTablesBlock tables={activeQ.tableData} />
                  </section>
                }
                right={
                  <AnswerPaneFrame
                    scrollRef={answerPaneRef}
                    ariaLabel="Bài làm"
                    toolbar={
                      <WorkspaceActionToolbar
                        title="Bài làm"
                        currentIndex={activeIdx}
                        totalCount={viewingSession.orderedQuestionIds.length}
                        onPrev={() => {
                          if (activeIdx > 0) selectQuestion(viewingSession.orderedQuestionIds[activeIdx - 1]);
                        }}
                        onNext={() => {
                          if (activeIdx >= 0 && activeIdx < viewingSession.orderedQuestionIds.length - 1) {
                            selectQuestion(viewingSession.orderedQuestionIds[activeIdx + 1]);
                          }
                        }}
                        prevLabel="Câu trước"
                        nextLabel="Câu tiếp"
                        toggle={{
                          variant: 'flag',
                          active: isFlagged,
                          label: 'Đặt cờ',
                          activeLabel: 'Bỏ cờ',
                          onToggle: toggleFlag,
                        }}
                        saveIndicator={
                          <span
                            className="font-mono"
                            style={{
                              fontSize: 'var(--text-xs)',
                              color: saveStatus === 'error' ? 'var(--error-fg)' : 'var(--text-secondary)',
                            }}
                          >
                            {saveStatus === 'error'
                              ? 'Lỗi lưu'
                              : saveStatus === 'saving'
                                ? 'Đang lưu...'
                                : 'Tự động lưu'}
                          </span>
                        }
                      />
                    }
                  >

                        {activeQ.type === 'single_choice' && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }} role="radiogroup" aria-label="Chọn một đáp án">
                            {getMockExamOptions(
                              viewingSession.sessionId,
                              activeQ.id,
                              activeQ.options,
                              activeQ.disableOptionShuffle,
                            ).map((opt, idx) => {
                              const selected = answerVal === opt.id;
                              const optVisualId = activeQ.optionVisualAssets?.[opt.id];
                              const optStyle = {
                                textAlign: 'left' as const,
                                padding: '0.68rem 0.85rem',
                                borderRadius: 'var(--radius-md)',
                                border: selected ? '1.5px solid var(--accent)' : '1px solid var(--border-default)',
                                background: selected ? 'var(--accent-tint)' : 'var(--bg-canvas)',
                                color: 'var(--text-primary)',
                                cursor: 'pointer',
                                display: 'flex',
                                gap: '0.6rem',
                                width: '100%',
                              };
                              const inner = (
                                <>
                                  <strong className="font-mono">{String.fromCharCode(65 + idx)}.</strong>
                                  <div style={{ flex: 1, minWidth: 0 }}>
                                    <MathText text={opt.text} />
                                    {optVisualId && <OptionVisualInline assetId={optVisualId} />}
                                  </div>
                                </>
                              );
                              return optVisualId ? (
                                <div
                                  key={opt.id}
                                  role="radio"
                                  aria-checked={selected}
                                  tabIndex={0}
                                  onClick={() => updateAnswer(opt.id)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.preventDefault();
                                      updateAnswer(opt.id);
                                    }
                                  }}
                                  style={optStyle}
                                >
                                  {inner}
                                </div>
                              ) : (
                                <button
                                  key={opt.id}
                                  type="button"
                                  onClick={() => updateAnswer(opt.id)}
                                  style={optStyle}
                                >
                                  {inner}
                                </button>
                              );
                            })}
                          </div>
                        )}

                        {activeQ.type === 'multiple_choice' && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                            {getMockExamOptions(
                              viewingSession.sessionId,
                              activeQ.id,
                              activeQ.options,
                              activeQ.disableOptionShuffle,
                            ).map((opt, idx) => {
                              const selectedIds = parseMultiChoiceInput(answerVal);
                              const checked = selectedIds.includes(opt.id);
                              const optVisualId = activeQ.optionVisualAssets?.[opt.id];
                              return (
                                <label
                                  key={opt.id}
                                  style={{
                                    padding: '0.68rem 0.85rem',
                                    borderRadius: 'var(--radius-md)',
                                    border: checked ? '1.5px solid var(--accent)' : '1px solid var(--border-default)',
                                    background: checked ? 'var(--accent-tint)' : 'var(--bg-canvas)',
                                    cursor: 'pointer',
                                    display: 'flex',
                                    gap: '0.6rem',
                                  }}
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => {
                                      const next = checked
                                        ? selectedIds.filter((x) => x !== opt.id)
                                        : [...selectedIds, opt.id];
                                      updateAnswer(serializeMultiChoiceInput(next));
                                    }}
                                    style={{ marginTop: '0.2rem' }}
                                  />
                                  <div style={{ flex: 1, minWidth: 0 }}>
                                    <strong className="font-mono" style={{ marginRight: 6 }}>{String.fromCharCode(65 + idx)}.</strong>
                                    <MathText text={opt.text} />
                                    {optVisualId && <OptionVisualInline assetId={optVisualId} />}
                                  </div>
                                </label>
                              );
                            })}
                          </div>
                        )}

                        {activeQ.type === 'numeric_answer' && (
                          <div style={{ maxWidth: 280 }}>
                            <Input
                              id="exam-numeric-input"
                              label={activeQ.inputHint ?? 'Nhập giá trị số'}
                              value={answerVal}
                              onChange={(e) => updateAnswer(e.target.value)}
                            />
                          </div>
                        )}

                        {activeQ.type === 'short_answer' && (
                          <div style={{ maxWidth: 420 }}>
                            <Input
                              id="exam-short-input"
                              label={activeQ.inputHint ?? 'Nhập câu trả lời ngắn'}
                              value={answerVal}
                              onChange={(e) => updateAnswer(e.target.value)}
                            />
                          </div>
                        )}

                        {(activeQ.type === 'structured_answer' || activeQ.type === 'worked_solution') && (
                          <textarea
                            className="ui-textarea font-mono"
                            rows={6}
                            value={answerVal}
                            onChange={(e) => updateAnswer(e.target.value)}
                            placeholder="Nhập câu trả lời..."
                          />
                        )}

                  </AnswerPaneFrame>
                }
              />
            </div>
          )}
        </div>

        <Dialog
          open={confirmSubmitOpen}
          title="Xác nhận nộp bài thi thử"
          onClose={() => setConfirmSubmitOpen(false)}
          footer={
            <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
              <Button variant="secondary" onClick={() => setConfirmSubmitOpen(false)}>
                Tiếp tục làm bài
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  onUpdateSession(viewingSession.sessionId, { type: 'submit' });
                  setViewingSessionId(viewingSession.sessionId);
                  setConfirmSubmitOpen(false);
                }}
              >
                Nộp bài ngay
              </Button>
            </div>
          }
        >
          <p style={{ margin: 0 }}>
            Bạn đã trả lời {answeredCount}/{viewingSession.orderedQuestionIds.length} câu (còn{' '}
            {viewingSession.orderedQuestionIds.length - answeredCount} câu bỏ trống,{' '}
            {viewingSession.flaggedQuestionIds.length} câu đặt cờ). Sau khi nộp bài, hệ thống sẽ
            chấm và khóa bài làm.
          </p>
        </Dialog>
      </div>
    );
  }

  // ---------------- REPORT MODE ----------------
  const snap = viewingSession.snapshot;
  const reviewIds = viewingSession.orderedQuestionIds.filter((qid) => {
    const pq = snap?.perQuestion[qid];
    if (!pq) return false;
    if (reviewFilter === 'correct') return pq.status === 'correct';
    if (reviewFilter === 'incorrect') return pq.status === 'incorrect' || pq.status === 'invalid_input';
    if (reviewFilter === 'blank') return pq.status === 'unanswered';
    if (reviewFilter === 'flagged') return viewingSession.flaggedQuestionIds.includes(qid);
    if (reviewFilter === 'manual') return pq.isManualReview;
    return true;
  });

  const filterCounts = viewingSession.orderedQuestionIds.reduce(
    (acc, qid) => {
      const pq = snap?.perQuestion[qid];
      if (!pq) return acc;
      acc.all += 1;
      if (pq.status === 'correct') acc.correct += 1;
      if (pq.status === 'incorrect' || pq.status === 'invalid_input') acc.incorrect += 1;
      if (pq.status === 'unanswered') acc.blank += 1;
      if (viewingSession.flaggedQuestionIds.includes(qid)) acc.flagged += 1;
      if (pq.isManualReview) acc.manual += 1;
      return acc;
    },
    { all: 0, correct: 0, incorrect: 0, blank: 0, flagged: 0, manual: 0 },
  );

  const navItems = reviewIds.flatMap((qid) => {
    const q = lookupQuestion(qid);
    const pq = snap?.perQuestion[qid];
    if (!q || !pq) return [];
    const idx = viewingSession.orderedQuestionIds.indexOf(qid) + 1;
    let status: ReviewTileStatus = 'incorrect';
    if (pq.status === 'correct') status = 'correct';
    else if (pq.status === 'unanswered') status = 'blank';
    else if (pq.isManualReview) status = 'manual';
    return [{
      id: qid,
      indexLabel: `Câu ${idx}`,
      title: q.title,
      status,
      flagged: viewingSession.flaggedQuestionIds.includes(qid),
    }];
  });

  const reportSaveStatus = saveStatuses[viewingSession.sessionId] ?? 'saved';
  const reportSaveError = saveErrors[viewingSession.sessionId];
  const retryAction = buildFinalRetryActionModel(
    viewingSession.orderedQuestionIds,
    snap?.perQuestion,
  );

  return (
    <div ref={scrollRootRef} className="workspace-scroll-page">
      <div className="page-container page-container--review-wide">
        <PageHeader
          eyebrow="BÁO CÁO KẾT QUẢ · CH.1–6"
          title={viewingSession.examTitle}
          subtitle={`Nộp lúc ${new Date(viewingSession.submittedAt ?? viewingSession.startedAt).toLocaleString('vi-VN')} · Thời gian làm: ${Math.floor((snap?.elapsedSeconds ?? 0) / 60)} phút ${(snap?.elapsedSeconds ?? 0) % 60} giây`}
          actions={
            <>
              {reportSaveStatus === 'saving' && (
                <StatusIndicator tone="neutral" label="Đang lưu..." dot={false} />
              )}
              {reportSaveStatus === 'saved' && (
                <StatusIndicator tone="success" label="Đã lưu & đồng bộ Sổ tay" dot={false} />
              )}
              {reportSaveStatus === 'error' && (
                <>
                  <StatusIndicator tone="error" label="Chưa lưu" dot={false} />
                  <Button variant="secondary" size="sm" onClick={() => onRetrySave(viewingSession.sessionId)}>
                    Thử lại lưu
                  </Button>
                </>
              )}
              {onRetryQuestion && retryAction.firstTargetId && retryAction.buttonLabel && (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => onRetryQuestion(retryAction.firstTargetId!)}
                >
                  {retryAction.buttonLabel}
                </Button>
              )}
              <Button variant="secondary" size="sm" onClick={() => setViewingSessionId(null)}>
                <RotateCcw size={14} />
                <span>Tạo đề mới</span>
              </Button>
            </>
          }
        />

        {reportSaveStatus === 'error' && (
          <div style={{ marginBottom: '0.85rem' }}>
            <FeedbackMessage tone="error">
              Báo cáo này CHƯA được lưu vào IndexedDB và chưa đồng bộ sang Sổ tay lỗi sai ({reportSaveError ?? 'Lỗi lưu trữ'}). Vui lòng bấm &quot;Thử lại lưu&quot;.
            </FeedbackMessage>
          </div>
        )}
        {reportSaveStatus === 'saving' && (
          <div style={{ marginBottom: '0.85rem' }}>
            <FeedbackMessage tone="info">Đang lưu kết quả bài thi vào IndexedDB...</FeedbackMessage>
          </div>
        )}
        {reportSaveStatus === 'saved' && reportSaveError && (
          <div style={{ marginBottom: '0.85rem' }}>
            <FeedbackMessage tone="warning">{reportSaveError}</FeedbackMessage>
          </div>
        )}

        {snap && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', marginBottom: '1rem' }}>
            <ExamResultSummaryStrip
              items={[
                { label: 'Đúng tự động', value: `${snap.correctCount}/${snap.autoGradableTotal}`, tone: 'success' },
                { label: 'Tỷ lệ khớp tự động', value: snap.accuracyPercent !== null ? `${snap.accuracyPercent}%` : '—' },
                { label: 'Làm sai', value: snap.incorrectCount, tone: 'error' },
                { label: 'Sai định dạng', value: snap.invalidInputCount, tone: 'warning' },
                { label: 'Bỏ trống', value: snap.blankCount },
                { label: 'Tự đối chiếu', value: snap.manualReviewCount },
              ]}
            />
            <FeedbackMessage tone="info">
              Báo cáo thống kê số câu theo từng trạng thái (không quy đổi thang điểm 10 chính thức vì quy chế trọng số từng kỳ có thể khác nhau).
            </FeedbackMessage>
          </div>
        )}

        {snap && (
          <section className="section-block" style={{ marginBottom: '0.9rem' }}>
            <div className="section-label">Phân tích theo chương</div>
            <div className="exam-compact-breakdown">
              {Object.entries(snap.byChapter).map(([chId, entry]) => (
                <StatusIndicator
                  key={chId}
                  tone={entry.correct === entry.total ? 'success' : entry.correct > 0 ? 'warning' : 'neutral'}
                  label={`${FINAL_THEORY_CHAPTER_LABELS[chId] ?? chId}: ${entry.correct}/${entry.total} đúng`}
                  dot={false}
                />
              ))}
            </div>
          </section>
        )}

        <QuestionReviewWorkspace
          title="Điều hướng câu hỏi trong bài thi"
          items={navItems}
          activeId={selectedReviewId}
          onSelect={(qid) => setSelectedReviewId(qid)}
          filter={reviewFilter}
          filters={[
            { id: 'all', label: 'Tất cả', count: filterCounts.all },
            { id: 'incorrect', label: 'Làm sai', count: filterCounts.incorrect },
            { id: 'correct', label: 'Đúng', count: filterCounts.correct },
            { id: 'blank', label: 'Bỏ trống', count: filterCounts.blank },
            { id: 'flagged', label: 'Đã đặt cờ', count: filterCounts.flagged },
            { id: 'manual', label: 'Tự đối chiếu', count: filterCounts.manual },
          ]}
          onFilterChange={(id) => setReviewFilter(id as typeof reviewFilter)}
          renderActiveQuestion={(qid) => {
            const q = lookupQuestion(qid);
            const pq = snap?.perQuestion[qid];
            if (!q || !pq) return null;
            const idx = viewingSession.orderedQuestionIds.indexOf(qid) + 1;
            const canRetry = Boolean(onRetryQuestion && pq.status !== 'correct');
            const displayOptions =
              q.type === 'single_choice' || q.type === 'multiple_choice'
                ? getMockExamOptions(
                    viewingSession.sessionId,
                    q.id,
                    q.options,
                    q.disableOptionShuffle,
                  )
                : undefined;
            const selectedIds =
              q.type === 'single_choice'
                ? pq.answerInput.trim()
                  ? [pq.answerInput.trim()]
                  : []
                : q.type === 'multiple_choice'
                  ? parseMultiChoiceInput(pq.answerInput)
                  : [];
            const correctIds =
              q.type === 'single_choice'
                ? [q.answer.correctOptionId]
                : q.type === 'multiple_choice'
                  ? q.answer.correctOptionIds
                  : [];

            const statusTone =
              pq.status === 'correct'
                ? 'success'
                : pq.status === 'incorrect'
                  ? 'error'
                  : pq.status === 'invalid_input'
                    ? 'warning'
                    : pq.isManualReview
                      ? 'warning'
                      : 'neutral';
            const statusText =
              pq.status === 'correct'
                ? 'Đúng'
                : pq.status === 'unanswered'
                  ? 'Bỏ trống'
                  : pq.status === 'invalid_input'
                    ? 'Sai định dạng'
                    : pq.isManualReview
                      ? 'Tự đối chiếu'
                      : 'Sai';
            const userTone =
              pq.status === 'correct'
                ? 'correct'
                : pq.status === 'incorrect' || pq.status === 'invalid_input'
                  ? 'incorrect'
                  : pq.status === 'unanswered'
                    ? 'blank'
                    : 'neutral';

            return (
              <AnswerReviewCard
                key={qid}
                id={`review-q-${qid}`}
                questionLabel={`Câu ${idx}`}
                title={`${q.title} · ${FINAL_THEORY_TYPE_LABELS[q.type] ?? q.type}`}
                statusBadge={{ label: statusText, tone: statusTone }}
                sourceSlot={<SourceLabel source={q.source} />}
                actionsSlot={
                  <>
                    {q.relatedKnowledgeIds[0] && (
                      <Button variant="ghost" size="sm" onClick={() => onOpenKnowledge(q.relatedKnowledgeIds[0])}>
                        <BookOpen size={13} />
                        <span>Xem bài học</span>
                      </Button>
                    )}
                    {canRetry && <ExamRetryWrongButton onClick={() => onRetryQuestion!(q.id)} />}
                  </>
                }
                promptSlot={
                  <div style={{ display: 'grid', gap: '0.6rem' }}>
                    <SharedContextCard contextId={q.sharedContextId} compact />
                    <MathText text={q.prompt} />
                    <QuestionVisualPanel
                      assetIds={getDeduplicatedQuestionVisualIds(
                        q.visualAssetIds,
                        q.sharedContextId,
                      )}
                      compact
                    />
                    <QuestionTablesBlock tables={q.tableData} />
                  </div>
                }
                optionsReviewSlot={
                  displayOptions ? (
                    <McqOptionsReviewList
                      options={displayOptions}
                      selectedIds={selectedIds}
                      correctIds={correctIds}
                      optionVisualAssets={q.optionVisualAssets}
                    />
                  ) : undefined
                }
                userAnswerLabel="Bài làm của bạn"
                userAnswerTone={userTone}
                userAnswerSlot={
                  pq.answerInput.trim() ? (
                    <MathText text={formatFinalUserAnswer(q, pq.answerInput, displayOptions)} />
                  ) : (
                    <em style={{ color: 'var(--text-secondary)' }}>(Bỏ trống — chưa chọn/nhập câu trả lời)</em>
                  )
                }
                officialAnswerLabel="Đáp án chuẩn"
                officialAnswerSlot={
                  <MathText text={formatFinalCorrectAnswer(q, displayOptions)} />
                }
                extraSlot={
                  <div>
                    <OriginalSourcePanel
                      key={q.id}
                      source={q.source}
                      discrepancyNote={q.discrepancyNote}
                      alternateMaterialIds={q.alternateMaterialIds}
                      relatedKnowledgeIds={q.relatedKnowledgeIds}
                      mode="mock_exam_review"
                    />
                    {q.discrepancyNote && (
                      <div style={{ fontSize: 'var(--text-xs)', color: 'var(--info-fg)', marginTop: '0.45rem' }}>
                        <strong>Lưu ý ngữ cảnh/dialect:</strong> {q.discrepancyNote}
                      </div>
                    )}
                  </div>
                }
                explanationLabel="Giải thích & Kiểm chứng"
                explanationSlot={<MathText text={q.hints.solution} />}
              />
            );
          }}
        />
      </div>
    </div>
  );
}
