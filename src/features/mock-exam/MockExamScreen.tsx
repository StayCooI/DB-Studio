import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  LogOut,
  Play,
  Plus,
  Send,
} from 'lucide-react';
import type {
  Chapter4Question,
  ExamManifest,
  MockExamSession,
  QuestionDraft,
} from '@/types/spec';
import { CH4_BY_ID, CH4_EXAM_MANIFESTS } from '@/data/questionBank';
import {
  OFFICIAL_SCORING_POLICY_VERSION,
  computeOfficialScoringSummary,
  evaluateMockExamSubmission,
} from '@/lib/mockExamScoring';
import { formatVietnameseDate, getLocalDateString } from '@/lib/dateUtils';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/FormControls';
import {
  FeedbackMessage,
  SourceLabel,
  StatusIndicator,
} from '@/components/ui/FeedbackAndNav';
import { MathText } from '@/components/ui/MathText';
import { Dialog } from '@/components/ui/Overlay';
import {
  CH4_TYPE_LABELS,
  TheoryWorkspace,
  createDefaultQuestionDraft,
} from '@/features/practice/TheoryWorkspace';

interface MockExamScreenProps {
  sessions: MockExamSession[];
  onSaveSession: (session: MockExamSession, options?: { immediate?: boolean }) => void;
  onAddMistakeFromExam: (question: Chapter4Question, answer: string, feedback: string) => void;
  clientId?: string;
  onClaimSession?: (sessionId: string) => Promise<void>;
}

const FEATURED_EXAM_IDS = [
  'exam-khang-gk2-p04',
  'exam-khang-gk2-p05',
  'exam-khang-gk2-2021-2',
  'exam-synthetic-ch4-gk2',
  'other-midterms-ch4',
];

function formatTimer(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatDurationHuman(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m} phút ${s} giây`;
}

export function MockExamScreen({
  sessions,
  onSaveSession,
  onAddMistakeFromExam,
  clientId,
  onClaimSession,
}: MockExamScreenProps) {
  const orderedManifests = useMemo(() => {
    const byId = new Map(CH4_EXAM_MANIFESTS.map((m) => [m.examId, m]));
    return FEATURED_EXAM_IDS.map((id) => byId.get(id)).filter(
      (m): m is ExamManifest => Boolean(m),
    );
  }, []);

  const [selectedExamId, setSelectedExamId] = useState<string>(
    orderedManifests[0]?.examId ?? 'exam-khang-gk2-p04',
  );
  const [chosenDurationMin, setChosenDurationMin] = useState<number>(45);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(() => {
    const inProg = sessions.find((s) => s.status === 'in_progress');
    return inProg?.sessionId ?? null;
  });
  const [confirmSubmitOpen, setConfirmSubmitOpen] = useState(false);
  const [confirmExitOpen, setConfirmExitOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [reviewQuestionId, setReviewQuestionId] = useState<string | null>(null);
  const [addedMistakeIds, setAddedMistakeIds] = useState<Record<string, boolean>>({});

  // Auto-resume in-progress session on reload once IndexedDB loads
  useEffect(() => {
    if (!activeSessionId) {
      const inProg = sessions.find((s) => s.status === 'in_progress');
      if (inProg) setActiveSessionId(inProg.sessionId);
    }
  }, [sessions, activeSessionId]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.sessionId === activeSessionId) ?? null,
    [sessions, activeSessionId],
  );

  const activeManifest = useMemo(
    () =>
      orderedManifests.find(
        (m) => m.examId === (activeSession?.examId ?? selectedExamId),
      ) ?? orderedManifests[0],
    [orderedManifests, activeSession, selectedExamId],
  );

  const activeQuestions = useMemo(() => {
    if (!activeManifest) return [];
    return activeManifest.orderedQuestionIds
      .map((id) => CH4_BY_ID[id])
      .filter((q): q is Chapter4Question => Boolean(q));
  }, [activeManifest]);

  // Deadline-based ticker (never drifts or resets on reload)
  useEffect(() => {
    if (!activeSession || activeSession.status !== 'in_progress') return;
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [activeSession]);

  const submitSessionNow = (session: MockExamSession, manifest: ExamManifest) => {
    const submittedAt = Date.now();
    const elapsedSeconds = Math.min(
      session.durationMinutes * 60,
      Math.max(1, Math.round((submittedAt - session.startedAt) / 1000)),
    );
    const snapshot = evaluateMockExamSubmission(manifest, session.answers, elapsedSeconds);
    const nextSession: MockExamSession = {
      ...session,
      status: 'submitted',
      submittedAt,
      snapshot,
    };
    onSaveSession(nextSession, { immediate: true });
    setConfirmSubmitOpen(false);
    setReviewQuestionId(manifest.orderedQuestionIds[0] ?? null);

    // Auto-record real mathematical errors (never invalid_input or pure manual review)
    for (const qId of manifest.orderedQuestionIds) {
      const snap = snapshot.perQuestion[qId];
      const q = CH4_BY_ID[qId];
      if (q && snap && snap.status === 'incorrect') {
        onAddMistakeFromExam(q, snap.answerInput, snap.feedback);
      }
    }
  };

  const sessionOwnerClientId =
    activeSession && 'ownerClientId' in activeSession
      ? (activeSession as MockExamSession & { ownerClientId?: string }).ownerClientId
      : undefined;
  const isForeignActiveExam = Boolean(
    activeSession &&
      activeSession.status === 'in_progress' &&
      clientId &&
      sessionOwnerClientId &&
      sessionOwnerClientId !== clientId,
  );

  // Auto-submit on deadline expiration (only by active owner browser to avoid race conditions)
  useEffect(() => {
    if (
      !activeSession ||
      activeSession.status !== 'in_progress' ||
      !activeManifest ||
      isForeignActiveExam
    ) {
      return;
    }
    if (nowMs >= activeSession.deadlineAt) {
      submitSessionNow(activeSession, activeManifest);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nowMs, activeSession?.sessionId, activeSession?.status, isForeignActiveExam]);

  const handleStartExam = (manifest: ExamManifest) => {
    const existingInProgress = sessions.find((s) => s.status === 'in_progress');
    if (existingInProgress) {
      setActiveSessionId(existingInProgress.sessionId);
      return;
    }
    const durationMin = manifest.durationMinutes ?? chosenDurationMin;
    const now = Date.now();
    const session: MockExamSession & { ownerClientId?: string } = {
      sessionId: `exam-${manifest.examId}-${now}`,
      examId: manifest.examId,
      examTitle: manifest.title,
      isSynthetic: manifest.source.isSynthetic,
      status: 'in_progress',
      durationMinutes: durationMin,
      startedAt: now,
      deadlineAt: now + durationMin * 60 * 1000,
      activeQuestionId: manifest.orderedQuestionIds[0] ?? '',
      flaggedQuestionIds: [],
      answers: {},
      chaseGrids: {},
      scratchpads: {},
      selfCheckedRubrics: {},
      selfAssessments: {},
      ...(clientId ? { ownerClientId: clientId } : {}),
    };
    onSaveSession(session, { immediate: true });
    setActiveSessionId(session.sessionId);
  };

  if (activeSession && activeSession.status === 'in_progress' && (!activeManifest || activeQuestions.length === 0)) {
    return (
      <div className="workspace-scroll-page">
        <div className="page-container">
          <FeedbackMessage tone="warning">
            Không tìm thấy dữ liệu đề thi cho phiên hiện tại ({activeSession.examId}). Bấm nút dưới để
            kết thúc phiên lỗi và khôi phục điều hướng bình thường.
          </FeedbackMessage>
          <div style={{ marginTop: '0.85rem' }}>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                onSaveSession({
                  ...activeSession,
                  status: 'submitted',
                  submittedAt: Date.now(),
                });
                setActiveSessionId(null);
              }}
            >
              Khôi phục điều hướng
            </Button>
          </div>
        </div>
      </div>
    );
  }

  /* ---------- VIEW 1: BEFORE EXAM (Selection + History) ---------- */
  if (!activeSession) {
    const selectedManifest =
      orderedManifests.find((m) => m.examId === selectedExamId) ?? orderedManifests[0];
    const previewQuestions = selectedManifest
      ? selectedManifest.orderedQuestionIds
          .map((id) => CH4_BY_ID[id])
          .filter((q): q is Chapter4Question => Boolean(q))
      : [];
    const uniqueTypes = Array.from(new Set(previewQuestions.map((q) => CH4_TYPE_LABELS[q.type])));
    const manualCount = previewQuestions.filter(
      (q) => q.type === 'worked_solution' || Boolean(q.manualReviewNote),
    ).length;

    const submittedHistory = sessions.filter((s) => s.status === 'submitted');

    return (
      <div className="workspace-scroll-page">
        <div className="page-container">
        <div className="page-header">
          <div>
            <h1>Thi thử GK2 · Chương 4</h1>
            <p className="page-subtitle">
              Mô phỏng phòng thi đóng (ẩn gợi ý, ẩn ngăn kiến thức, ẩn công cụ giải và không chấm
              tức thì trong lúc làm bài).
            </p>
          </div>
          <StatusIndicator tone="info" label={`${orderedManifests.length} bộ đề GK2`} dot={false} />
        </div>

        <div className="roadmap-main-grid">
          <section className="section-block" style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
            <div className="section-label" style={{ marginBottom: 0 }}>
              1. Chọn bộ đề thi thử
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              {orderedManifests.map((m) => {
                const isSelected = m.examId === selectedManifest?.examId;
                return (
                  <button
                    key={m.examId}
                    type="button"
                    onClick={() => setSelectedExamId(m.examId)}
                    style={{
                      textAlign: 'left',
                      padding: '0.75rem 0.9rem',
                      borderRadius: 'var(--radius-md)',
                      border: `1px solid ${isSelected ? 'var(--accent)' : 'var(--border-default)'}`,
                      backgroundColor: isSelected ? 'var(--accent-tint)' : 'var(--bg-canvas)',
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '0.3rem',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 'var(--text-sm)' }}>{m.title}</strong>
                      <StatusIndicator
                        tone={m.source.isSynthetic ? 'warning' : 'info'}
                        label={m.source.isSynthetic ? 'Đề tự tạo' : m.source.year ? `Năm ${m.source.year}` : 'Đề gốc'}
                        dot={false}
                      />
                    </div>
                    <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                      {m.orderedQuestionIds.length} câu hỏi ·{' '}
                      {m.source.pages.length > 0 ? `Trang ${m.source.pages.join(', ')}` : 'Tổng hợp biến thể'}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          {selectedManifest && (
            <section className="section-block" style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                <div className="section-label" style={{ marginBottom: 0 }}>
                  2. Thông tin đề & Quy tắc chấm
                </div>
                <StatusIndicator
                  tone={selectedManifest.source.isSynthetic ? 'warning' : 'neutral'}
                  label={selectedManifest.source.isSynthetic ? 'Đề tự tạo (không phải đề thi thật)' : 'Đề thi / Bài tập gốc'}
                  dot={false}
                />
              </div>

              <h2>{selectedManifest.title}</h2>
              {selectedManifest.source.note && (
                <p style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
                  {selectedManifest.source.note}
                </p>
              )}

              <div style={{ display: 'grid', gap: '0.45rem', fontSize: 'var(--text-sm)' }}>
                <div>
                  <strong>Nguồn:</strong> {selectedManifest.source.exam ?? 'Tự biên soạn'}
                  {selectedManifest.source.year ? ` · Năm ${selectedManifest.source.year}` : ''}
                  {selectedManifest.source.pages.length > 0
                    ? ` · Trang ${selectedManifest.source.pages.join(', ')}`
                    : ''}
                </div>
                <div>
                  <strong>Số câu:</strong> {previewQuestions.length} yêu cầu ({uniqueTypes.join(', ')})
                </div>
                <div>
                  <strong>Thời lượng chính thức:</strong>{' '}
                  {selectedManifest.durationMinutes != null
                    ? `${selectedManifest.durationMinutes} phút`
                    : 'Đề gốc không ghi thời lượng — bạn tự chọn thời gian bên dưới'}
                </div>
                <div>
                  <strong>Quy tắc chấm:</strong> Phần trắc nghiệm / điền biểu thức / Chase / phủ tối thiểu
                  được chấm bằng FD Engine sau khi nộp.
                  {manualCount > 0 && (
                    <span>
                      {' '}
                      Có <strong>{manualCount} câu</strong> chứa phần tự luận / lập luận cần tự đối
                      chiếu sau khi nộp (không cộng vào điểm máy chấm).
                    </span>
                  )}
                </div>
              </div>

              {selectedManifest.durationMinutes == null && (
                <Select
                  id="mock-duration-select"
                  label="Chọn thời lượng thi thử"
                  value={String(chosenDurationMin)}
                  options={[
                    { value: '30', label: '30 phút (luyện tốc độ)' },
                    { value: '45', label: '45 phút (tiêu chuẩn GK2)' },
                    { value: '60', label: '60 phút (thong thả trình bày)' },
                  ]}
                  onChange={(e) => setChosenDurationMin(Number(e.target.value))}
                />
              )}

              <FeedbackMessage tone="info">
                Trong khi thi thử: hệ thống ẩn gợi ý, ẩn lời giải, ẩn ngăn kiến thức và khóa bộ đếm
                theo thời gian thực (tải lại trình duyệt không reset đồng hồ).
              </FeedbackMessage>

              <div>
                <Button variant="primary" onClick={() => handleStartExam(selectedManifest)}>
                  <Play size={15} />
                  <span>Bắt đầu làm đề ({selectedManifest.durationMinutes ?? chosenDurationMin} phút)</span>
                </Button>
              </div>
            </section>
          )}
        </div>

        {submittedHistory.length > 0 && (
          <section className="section-block" style={{ marginTop: '1.25rem', display: 'grid', gap: '0.7rem' }}>
            <div className="section-label" style={{ marginBottom: 0 }}>
              Lịch sử các lần thi thử đã nộp (snapshot độc lập)
            </div>
            {submittedHistory.map((s) => (
              <div
                key={s.sessionId}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.75rem',
                  flexWrap: 'wrap',
                  padding: '0.65rem 0.8rem',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--border-default)',
                  backgroundColor: 'var(--bg-canvas)',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 'var(--text-sm)' }}>{s.examTitle}</strong>
                    {s.isSynthetic && (
                      <StatusIndicator tone="warning" label="Đề tự tạo" dot={false} />
                    )}
                  </div>
                  <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                    Nộp lúc {new Date(s.submittedAt ?? s.startedAt).toLocaleString('vi-VN')} · Đúng{' '}
                    {s.snapshot?.correctCount ?? 0} · Sai {s.snapshot?.incorrectCount ?? 0} · Bỏ trống{' '}
                    {s.snapshot?.blankCount ?? 0}
                  </span>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setActiveSessionId(s.sessionId);
                    setReviewQuestionId(CH4_BY_ID[s.activeQuestionId]?.id ?? null);
                  }}
                >
                  Xem lại kết quả
                </Button>
              </div>
            ))}
          </section>
        )}
        </div>
      </div>
    );
  }

  /* ---------- VIEW 2: DURING EXAM ---------- */
  if (activeSession.status === 'in_progress' && activeManifest) {
    const secondsLeft = Math.max(0, Math.ceil((activeSession.deadlineAt - nowMs) / 1000));
    const answeredCount = activeQuestions.filter(
      (q) => (activeSession.answers[q.id] ?? '').trim().length > 0,
    ).length;

    if (isForeignActiveExam) {
      return (
        <div className="workspace-scroll-page">
          <div className="page-container" style={{ maxWidth: 680 }}>
            <section className="section-block" style={{ display: 'grid', gap: '0.85rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                <StatusIndicator tone="warning" label="Phiên thi đang mở ở trình duyệt khác" />
                <span className="font-mono" style={{ fontSize: 'var(--text-sm)', fontWeight: 600 }}>
                  Còn lại: {formatTimer(secondsLeft)}
                </span>
              </div>
              <h2>{activeSession.examTitle}</h2>
              <FeedbackMessage tone="warning">
                Phiên thi thử này đang được làm trên một trình duyệt khác cùng máy (đã nhập{' '}
                {answeredCount}/{activeQuestions.length} câu). Để bảo vệ đồng hồ đếm ngược và không
                ghi đè bài làm đồng thời, trình duyệt này tạm ở chế độ chỉ xem.
              </FeedbackMessage>
              <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
                {onClaimSession && (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => void onClaimSession(activeSession.sessionId)}
                  >
                    Tiếp tục phiên thi trên trình duyệt này
                  </Button>
                )}
              </div>
            </section>
          </div>
        </div>
      );
    }

    const sessionDrafts: Record<string, QuestionDraft> = Object.fromEntries(
      activeQuestions.map((q) => {
        const base = createDefaultQuestionDraft(q);
        return [
          q.id,
          {
            ...base,
            answerInput: activeSession.answers[q.id] ?? '',
            chaseGrid: activeSession.chaseGrids[q.id] ?? base.chaseGrid,
            scratchpad: activeSession.scratchpads[q.id] ?? '',
          },
        ];
      }),
    );

    const handleSessionDraftUpdate = (updated: QuestionDraft) => {
      const nextSession: MockExamSession = {
        ...activeSession,
        answers: {
          ...activeSession.answers,
          [updated.questionId]: updated.answerInput,
        },
        chaseGrids: updated.chaseGrid
          ? { ...activeSession.chaseGrids, [updated.questionId]: updated.chaseGrid }
          : activeSession.chaseGrids,
        scratchpads: {
          ...activeSession.scratchpads,
          [updated.questionId]: updated.scratchpad,
        },
      };
      onSaveSession(nextSession, { immediate: false });
    };

    const handleToggleFlag = (qId: string) => {
      const exists = activeSession.flaggedQuestionIds.includes(qId);
      const nextFlags = exists
        ? activeSession.flaggedQuestionIds.filter((id) => id !== qId)
        : [...activeSession.flaggedQuestionIds, qId];
      onSaveSession(
        {
          ...activeSession,
          flaggedQuestionIds: nextFlags,
        },
        { immediate: true },
      );
    };

    return (
      <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, width: '100%' }}>
        <div
          className="mock-exam-live-bar"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.75rem',
            padding: '0.65rem 1.25rem',
            borderBottom: '1px solid var(--border-default)',
            backgroundColor: 'var(--bg-subtle)',
            flexWrap: 'wrap',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
            <StatusIndicator
              tone={activeSession.isSynthetic ? 'warning' : 'info'}
              label={activeSession.examTitle}
              dot={false}
            />
            <span className="font-mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
              Đã trả lời: {answeredCount}/{activeQuestions.length} · Xem lại:{' '}
              {activeSession.flaggedQuestionIds.length}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
            <span
              className="font-mono"
              aria-label="Thời gian còn lại"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
                padding: '0.28rem 0.6rem',
                borderRadius: 'var(--radius-sm)',
                border: `1px solid ${secondsLeft <= 300 ? 'var(--error-border)' : 'var(--border-default)'}`,
                backgroundColor: secondsLeft <= 300 ? 'var(--error-bg)' : 'var(--bg-surface)',
                color: secondsLeft <= 300 ? 'var(--error-fg)' : 'var(--text-primary)',
                fontSize: 'var(--text-sm)',
                fontWeight: 600,
              }}
            >
              <Clock size={14} />
              <span>{formatTimer(secondsLeft)}</span>
            </span>

            <Button
              variant="secondary"
              size="sm"
              onClick={() => setConfirmExitOpen(true)}
            >
              <LogOut size={14} />
              <span>Kết thúc phiên thi</span>
            </Button>

            <Button
              variant="primary"
              size="sm"
              onClick={() => setConfirmSubmitOpen(true)}
            >
              <Send size={14} />
              <span>Nộp bài</span>
            </Button>
          </div>
        </div>

        <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
          <TheoryWorkspace
            questions={activeQuestions}
            knowledgeArticles={[]}
            activeQuestionId={activeSession.activeQuestionId || activeQuestions[0]?.id || ''}
            onSelectQuestion={(qId) =>
              onSaveSession({ ...activeSession, activeQuestionId: qId }, { immediate: true })
            }
            drafts={sessionDrafts}
            onUpdateDraft={handleSessionDraftUpdate}
            onOpenFullLesson={() => {}}
            examMode
            flaggedQuestionIds={activeSession.flaggedQuestionIds}
            onToggleFlagQuestion={handleToggleFlag}
          />
        </div>

        <Dialog
          open={confirmSubmitOpen}
          onClose={() => setConfirmSubmitOpen(false)}
          title="Xác nhận nộp bài thi thử"
          description={`Bạn đã nhập đáp án cho ${answeredCount}/${activeQuestions.length} câu. Sau khi nộp, kết quả snapshot sẽ được khóa, hiển thị lời giải chi tiết và mở lại điều hướng bình thường.`}
          footer={
            <>
              <Button variant="secondary" size="sm" onClick={() => setConfirmSubmitOpen(false)}>
                Tiếp tục làm bài
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => submitSessionNow(activeSession, activeManifest)}
              >
                Xác nhận nộp bài
              </Button>
            </>
          }
        >
          <p style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
            Còn {activeQuestions.length - answeredCount} câu chưa nhập đáp án. Thời gian còn lại:{' '}
            <strong className="font-mono">{formatTimer(secondsLeft)}</strong>.
          </p>
        </Dialog>

        <Dialog
          open={confirmExitOpen}
          onClose={() => setConfirmExitOpen(false)}
          title="Xác nhận kết thúc phiên thi thử"
          description="Khi kết thúc phiên thi, toàn bộ bài nháp hiện tại của bạn vẫn được giữ nguyên trong bản lưu kết quả và thanh điều hướng sẽ mở lại bình thường."
          footer={
            <>
              <Button variant="secondary" size="sm" onClick={() => setConfirmExitOpen(false)}>
                Quay lại làm bài
              </Button>
              <Button
                variant="danger"
                size="sm"
                onClick={() => {
                  setConfirmExitOpen(false);
                  submitSessionNow(activeSession, activeManifest);
                }}
              >
                Kết thúc & lưu bài hiện tại
              </Button>
            </>
          }
        >
          <p style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
            Bạn đã trả lời {answeredCount}/{activeQuestions.length} câu.
          </p>
        </Dialog>
      </div>
    );
  }

  /* ---------- VIEW 3: AFTER EXAM (Results Snapshot & Review) ---------- */
  const snapshot = activeSession.snapshot;
  const officialDisplay = (() => {
    if (!snapshot || !activeManifest) return null;
    if (snapshot.scoringPolicyVersion === OFFICIAL_SCORING_POLICY_VERSION) {
      return {
        determinedEarnedPoints: snapshot.determinedEarnedPoints,
        determinedMaxPoints: snapshot.determinedMaxPoints,
        recordedOfficialMaxPoints: snapshot.recordedOfficialMaxPoints ?? null,
        undeterminedMaxPoints: snapshot.undeterminedMaxPoints ?? null,
        undeterminedNote: snapshot.undeterminedNote,
        groupScores: snapshot.groupScores,
        isMigratedPolicyView: false,
      };
    }
    const recomputed = computeOfficialScoringSummary(activeManifest, snapshot.perQuestion);
    return {
      ...recomputed,
      isMigratedPolicyView: true,
    };
  })();

  const activeReviewQ =
    activeQuestions.find((q) => q.id === reviewQuestionId) ?? activeQuestions[0];
  const activeReviewSnap = activeReviewQ ? snapshot?.perQuestion[activeReviewQ.id] : undefined;

  const handleToggleSnapshotSelfAssess = (
    questionId: string,
    val: 'passed' | 'needs_review',
  ) => {
    onSaveSession(
      {
        ...activeSession,
        selfAssessments: {
          ...(activeSession.selfAssessments ?? {}),
          [questionId]: val,
        },
      },
      { immediate: true },
    );
  };

  return (
    <div className="workspace-scroll-page">
      <div className="page-container">
        <div className="page-header">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.35rem' }}>
            <Button variant="secondary" size="sm" onClick={() => setActiveSessionId(null)}>
              <ArrowLeft size={14} />
              <span>Chọn đề khác</span>
            </Button>
            {activeSession.isSynthetic && (
              <StatusIndicator tone="warning" label="Đề tự tạo" dot={false} />
            )}
          </div>
          <h1>Kết quả thi thử · {activeSession.examTitle}</h1>
          <p className="page-subtitle">
            Snapshot đã khóa lúc {formatVietnameseDate(getLocalDateString(new Date(activeSession.submittedAt ?? activeSession.startedAt)))} ·
            Thời gian làm bài: {formatDurationHuman(snapshot?.elapsedSeconds ?? 0)}.
          </p>
        </div>
      </div>

      {snapshot && (
        <div style={{ display: 'grid', gap: '1.15rem' }}>
          {/* Summary KPI strip */}
          <section className="section-block" style={{ display: 'grid', gap: '0.85rem' }}>
            <div className="section-label" style={{ marginBottom: 0 }}>
              Tổng hợp theo trạng thái (không cộng manual review vào điểm máy chấm)
            </div>
            <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap' }}>
              <StatusIndicator tone="success" label={`Đúng: ${snapshot.correctCount}`} />
              <StatusIndicator tone="error" label={`Sai: ${snapshot.incorrectCount}`} />
              <StatusIndicator tone="warning" label={`Đúng một phần: ${snapshot.partialCount}`} />
              <StatusIndicator tone="warning" label={`Cần tự đối chiếu: ${snapshot.manualReviewCount}`} />
              <StatusIndicator tone="neutral" label={`Bỏ trống: ${snapshot.blankCount}`} />
              {snapshot.invalidInputCount > 0 && (
                <StatusIndicator tone="warning" label={`Lỗi cú pháp: ${snapshot.invalidInputCount}`} />
              )}
            </div>

            {officialDisplay && officialDisplay.recordedOfficialMaxPoints != null && (
              <div style={{ display: 'grid', gap: '0.35rem', fontSize: 'var(--text-sm)' }}>
                <div>
                  <strong>Tổng điểm xác nhận được (máy chấm các nhóm đủ căn cứ):</strong>{' '}
                  <span className="font-mono" style={{ fontWeight: 700, color: 'var(--accent)' }}>
                    {officialDisplay.determinedEarnedPoints ?? 0} điểm
                  </span>
                  {officialDisplay.determinedMaxPoints != null &&
                    officialDisplay.determinedMaxPoints > 0 && (
                      <span style={{ color: 'var(--text-secondary)' }}>
                        {' '}
                        (trên {officialDisplay.determinedMaxPoints} điểm đã xác định)
                      </span>
                    )}
                </div>
                <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                  Tổng điểm có ghi trên đề gốc: {officialDisplay.recordedOfficialMaxPoints} điểm · Phần
                  điểm còn lại:{' '}
                  <strong>
                    {officialDisplay.undeterminedNote ? 'chưa xác định' : 'đã xác định đầy đủ'}
                  </strong>
                </div>
                {officialDisplay.isMigratedPolicyView && (
                  <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                    Đáp án snapshot cũ được giữ nguyên; phần điểm hiển thị theo chính sách Phase{' '}
                    {OFFICIAL_SCORING_POLICY_VERSION}.
                  </div>
                )}
              </div>
            )}

            <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
              <strong>Tỷ lệ khớp tự động (tham khảo, không phải điểm thi chính thức):</strong>{' '}
              <span className="font-mono">
                {snapshot.correctCount}/{snapshot.autoGradableTotal}
              </span>{' '}
              câu tự động đạt toàn phần.
            </div>

            {officialDisplay?.undeterminedNote && (
              <FeedbackMessage tone="info">{officialDisplay.undeterminedNote}</FeedbackMessage>
            )}

            {officialDisplay && officialDisplay.groupScores.length > 0 && (
              <div style={{ display: 'grid', gap: '0.35rem', paddingTop: '0.45rem', borderTop: '1px solid var(--border-default)' }}>
                <div className="section-label" style={{ marginBottom: 0 }}>
                  Đối chiếu thang điểm đề gốc
                </div>
                {officialDisplay.groupScores.map((g) => (
                  <div
                    key={g.parentId}
                    style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem', fontSize: 'var(--text-xs)', flexWrap: 'wrap' }}
                  >
                    <strong>{g.questionNumber}</strong>
                    <span style={{ color: 'var(--text-secondary)' }}>{g.statusLabel}</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Breakdown by question type */}
          <section className="section-block" style={{ display: 'grid', gap: '0.6rem' }}>
            <div className="section-label" style={{ marginBottom: 0 }}>
              Kết quả theo từng dạng bài
            </div>
            <div className="data-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Dạng bài</th>
                    <th>Tổng</th>
                    <th>Đúng</th>
                    <th>Sai</th>
                    <th>Một phần / Tự đối chiếu</th>
                    <th>Bỏ trống</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(snapshot.byType).map(([type, stats]) => (
                    <tr key={type}>
                      <td>{CH4_TYPE_LABELS[type as Chapter4Question['type']] ?? type}</td>
                      <td className="font-mono">{stats.total}</td>
                      <td className="font-mono">{stats.correct}</td>
                      <td className="font-mono">{stats.incorrect}</td>
                      <td className="font-mono">{stats.partial + stats.manual}</td>
                      <td className="font-mono">{stats.blank}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Per-question review */}
          <div className="roadmap-main-grid">
            <section className="section-block" style={{ display: 'grid', gap: '0.5rem' }}>
              <div className="section-label" style={{ marginBottom: 0 }}>
                Danh sách câu trong bài nộp
              </div>
              {activeQuestions.map((q, idx) => {
                const snap = snapshot.perQuestion[q.id];
                const isSel = activeReviewQ?.id === q.id;
                const statusLabel =
                  snap?.status === 'correct'
                    ? 'Đúng'
                    : snap?.status === 'incorrect'
                      ? 'Sai'
                      : snap?.status === 'partial'
                        ? 'Đúng một phần'
                        : snap?.status === 'manual_review'
                          ? 'Cần tự đối chiếu'
                          : snap?.status === 'invalid_input'
                            ? 'Lỗi cú pháp'
                            : 'Bỏ trống';
                const tone =
                  snap?.status === 'correct'
                    ? 'success'
                    : snap?.status === 'incorrect'
                      ? 'error'
                      : snap?.status === 'unanswered'
                        ? 'neutral'
                        : 'warning';
                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => setReviewQuestionId(q.id)}
                    style={{
                      textAlign: 'left',
                      padding: '0.65rem 0.75rem',
                      borderRadius: 'var(--radius-md)',
                      border: `1px solid ${isSel ? 'var(--accent)' : 'var(--border-default)'}`,
                      backgroundColor: isSel ? 'var(--accent-tint)' : 'var(--bg-canvas)',
                      cursor: 'pointer',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '0.5rem',
                    }}
                  >
                    <span style={{ fontSize: 'var(--text-sm)', fontWeight: 500 }}>
                      Câu {idx + 1}: {q.title}
                    </span>
                    <StatusIndicator tone={tone} label={statusLabel} dot={false} />
                  </button>
                );
              })}
            </section>

            {activeReviewQ && activeReviewSnap && (
              <section className="section-block" style={{ display: 'grid', gap: '0.85rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <SourceLabel source={activeReviewQ.source} />
                  <StatusIndicator tone="info" label={CH4_TYPE_LABELS[activeReviewQ.type]} dot={false} />
                </div>

                <h3>{activeReviewQ.title}</h3>
                <MathText text={activeReviewQ.prompt} />

                <div
                  style={{
                    padding: '0.7rem 0.85rem',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-default)',
                    backgroundColor: 'var(--bg-canvas)',
                  }}
                >
                  <div className="section-label" style={{ marginBottom: 4 }}>
                    Bài làm đã nộp (Snapshot cố định)
                  </div>
                  <div className="font-mono" style={{ fontSize: 'var(--text-sm)', whiteSpace: 'pre-wrap' }}>
                    {activeReviewSnap.answerInput.trim() || '(Bỏ trống)'}
                  </div>
                </div>

                <FeedbackMessage
                  tone={
                    activeReviewSnap.status === 'correct'
                      ? 'success'
                      : activeReviewSnap.status === 'incorrect'
                        ? 'error'
                        : 'warning'
                  }
                >
                  {activeReviewSnap.feedback}
                </FeedbackMessage>

                {(activeReviewSnap.status === 'incorrect' || activeReviewSnap.status === 'partial') && (
                  <div>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={Boolean(addedMistakeIds[activeReviewQ.id])}
                      onClick={() => {
                        onAddMistakeFromExam(
                          activeReviewQ,
                          activeReviewSnap.answerInput,
                          activeReviewSnap.feedback,
                        );
                        setAddedMistakeIds((prev) => ({ ...prev, [activeReviewQ.id]: true }));
                      }}
                    >
                      {addedMistakeIds[activeReviewQ.id] ? (
                        <CheckCircle2 size={14} />
                      ) : (
                        <Plus size={14} />
                      )}
                      <span>
                        {addedMistakeIds[activeReviewQ.id]
                          ? 'Đã lưu vào Sổ tay lỗi sai'
                          : 'Thêm vào Sổ tay lỗi sai'}
                      </span>
                    </Button>
                  </div>
                )}

                {activeReviewQ.rubric && activeReviewQ.rubric.length > 0 && (
                  <div style={{ display: 'grid', gap: '0.4rem', paddingTop: '0.5rem', borderTop: '1px solid var(--border-default)' }}>
                    <div className="section-label" style={{ marginBottom: 0 }}>
                      Rubric tự đối chiếu & tự đánh giá
                    </div>
                    <ul className="library-bullet-list" style={{ fontSize: 'var(--text-sm)' }}>
                      {activeReviewQ.rubric.map((r) => (
                        <li key={r.id}>
                          <MathText text={r.description} />
                        </li>
                      ))}
                    </ul>
                    <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', marginTop: 4 }}>
                      <Button
                        variant={
                          activeSession.selfAssessments?.[activeReviewQ.id] === 'passed'
                            ? 'primary'
                            : 'secondary'
                        }
                        size="sm"
                        onClick={() => handleToggleSnapshotSelfAssess(activeReviewQ.id, 'passed')}
                      >
                        Tự đối chiếu: Đạt
                      </Button>
                      <Button
                        variant={
                          activeSession.selfAssessments?.[activeReviewQ.id] === 'needs_review'
                            ? 'primary'
                            : 'secondary'
                        }
                        size="sm"
                        onClick={() =>
                          handleToggleSnapshotSelfAssess(activeReviewQ.id, 'needs_review')
                        }
                      >
                        <AlertTriangle size={13} />
                        <span>Cần ôn lại</span>
                      </Button>
                    </div>
                  </div>
                )}

                <div style={{ paddingTop: '0.6rem', borderTop: '1px solid var(--border-default)' }}>
                  <div className="section-label">Lời giải chi tiết</div>
                  <MathText text={activeReviewQ.hints.solution} />
                </div>
              </section>
            )}
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
