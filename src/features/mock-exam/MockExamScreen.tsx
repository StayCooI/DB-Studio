import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  LogOut,
  Play,
  Plus,
  RotateCcw,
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
import { buildGk2TopicBreakdownItems, summarizeOfficialGroupScores } from '@/lib/examSummaryHelpers';
import { formatVietnameseDate, getLocalDateString } from '@/lib/dateUtils';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/FormControls';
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
import { OriginalSourcePanel } from '@/components/ui/OriginalSourcePanel';
import {
  AnswerReviewCard,
  QuestionReviewWorkspace,
  type ReviewTileStatus,
} from '@/components/ui/ExamReviewPrimitives';
import { MathText } from '@/components/ui/MathText';
import { resetScrollContainerToTop } from '@/lib/scrollRestoration';
import { Dialog } from '@/components/ui/Overlay';
import {
  CH4_TYPE_LABELS,
  TheoryWorkspace,
  createDefaultQuestionDraft,
} from '@/features/practice/TheoryWorkspace';

interface MockExamScreenProps {
  sessions: MockExamSession[];
  onSaveSession: (session: MockExamSession) => void;
  onAddMistakeFromExam: (
    question: Chapter4Question,
    answer: string,
    feedback: string,
    sessionId?: string,
  ) => void;
  onRetryQuestion?: (questionId: string) => void;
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

function formatMathToken(token: string): string {
  const m = token.trim().match(/^([A-Za-z]+)_?(\d+)$/);
  if (m) {
    return `${m[1]}_{${m[2]}}`;
  }
  return token.trim();
}

export function formatGk2OfficialAnswer(q: Chapter4Question): string | null {
  switch (q.type) {
    case 'attribute_closure':
      return `Bao đóng chuẩn: $\\{${q.answer.closure.join(', ')}\\}$`;
    case 'closure_cardinality_order': {
      const chain = q.answer.orderedLabels
        .map((label, idx) => {
          const texLabel = formatMathToken(label);
          const card = q.answer.cardinalities[label];
          const term = `|${texLabel}| = ${card ?? '?'}`;
          if (idx === 0) return term;
          const prevCard = q.answer.cardinalities[q.answer.orderedLabels[idx - 1]];
          const cmp =
            prevCard !== undefined && card !== undefined
              ? prevCard === card
                ? '='
                : q.order === 'desc'
                  ? '>'
                  : '<'
              : q.order === 'desc'
                ? '>'
                : '<';
          return `${cmp} ${term}`;
        })
        .join(' ');
      const orderedSeq = q.answer.orderedLabels.map((l) => formatMathToken(l)).join(', ');
      return `$${chain}$ (Thứ tự ${q.order === 'desc' ? 'giảm dần' : 'tăng dần'}: $${orderedSeq}$)`;
    }
    case 'candidate_key':
      return `Khóa mẫu tối tiểu: \`${q.answer.sampleMinimalKey.join('')}\`${
        q.answer.validKeys.length > 1
          ? ` (${q.answer.validKeys.length} khóa hợp lệ: ${q.answer.validKeys.map((k) => k.join('')).join(', ')})`
          : ''
      }`;
    case 'candidate_keys':
      return `Tập khóa ứng viên: ${q.answer.keys.map((k) => `\`${k.join('')}\``).join(', ')}`;
    case 'fd_equivalence':
      return q.answer.equivalent
        ? 'Hai tập PTH tương đương ($F \\equiv G$).'
        : `Không tương đương ($F \\not\\equiv G$)${
            q.answer.counterexamples?.length ? ` · Phản ví dụ: ${q.answer.counterexamples.join('; ')})` : ''
          }`;
    case 'minimal_cover':
      return q.answer.canonicalExamples[0]
        ? q.answer.canonicalExamples[0]
            .map((fd) => `$${fd.lhs.join('')} \\to ${fd.rhs.join('')}$`)
            .join('; ')
        : null;
    case 'fd_projection':
      return q.answer.projectedFds.length > 0
        ? q.answer.projectedFds.map((fd) => `$${fd.lhs.join('')} \\to ${fd.rhs.join('')}$`).join('; ')
        : '$\\varnothing$ (không có PTH không tầm thường trên tập con)';
    case 'normal_form':
      return `Dạng chuẩn cao nhất: **${q.answer.highestNf}**${
        q.answer.candidateKeys.length > 0
          ? ` (khóa ứng viên: ${q.answer.candidateKeys.map((k) => k.join('')).join(', ')})`
          : ''
      }`;
    case 'lossless_join':
      return `${
        q.answer.isLossless ? 'Kết nối không mất thông tin (Lossless join)' : 'Mất thông tin (Lossy join)'
      }${
        q.answer.allARowNumbers1Based?.length
          ? ` · Hàng toàn $a$: ${q.answer.allARowNumbers1Based.join(', ')}`
          : ''
      }`;
    case 'dependency_preservation':
      return `${
        q.answer.isPreserving ? 'Bảo toàn phụ thuộc hàm' : 'Không bảo toàn phụ thuộc hàm'
      }${
        q.answer.missingFds?.length
          ? ` · PTH không suy diễn được: ${q.answer.missingFds.map((fd) => `$${fd.lhs.join('')} \\to ${fd.rhs.join('')}$`).join('; ')}`
          : ''
      }`;
    case 'single_choice': {
      const idx = q.options.findIndex((opt) => opt.id === q.answer.correctOptionId);
      return idx >= 0
        ? `${String.fromCharCode(65 + idx)}. ${q.options[idx].text}`
        : q.answer.correctOptionId;
    }
    case 'multiple_choice': {
      const idSet = new Set(q.answer.correctOptionIds);
      const matched = q.options
        .map((opt, idx) => (idSet.has(opt.id) ? `- ${String.fromCharCode(65 + idx)}. ${opt.text}` : null))
        .filter((item): item is string => item !== null);
      return matched.length > 0 ? matched.join('\n') : q.answer.correctOptionIds.join(', ');
    }
    case 'decomposition':
    case 'worked_solution':
      return null;
  }
}

export function MockExamScreen({
  sessions,
  onSaveSession,
  onAddMistakeFromExam,
  onRetryQuestion,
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
  const [accessMode, setAccessMode] = useState<'strict_exam' | 'practice_with_source'>('strict_exam');
  const [activeSessionId, setActiveSessionId] = useState<string | null>(() => {
    const inProg = sessions.find((s) => s.status === 'in_progress');
    return inProg?.sessionId ?? null;
  });
  const [confirmSubmitOpen, setConfirmSubmitOpen] = useState(false);
  const [confirmExitOpen, setConfirmExitOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [reviewQuestionId, setReviewQuestionId] = useState<string | null>(null);
  const [reviewFilter, setReviewFilter] = useState<'all' | 'correct' | 'incorrect' | 'partial' | 'manual' | 'blank'>('all');
  const [addedMistakeIds, setAddedMistakeIds] = useState<Record<string, boolean>>({});
  const scrollRootRef = useRef<HTMLDivElement | null>(null);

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

  const viewKey = !activeSession
    ? 'setup'
    : activeSession.status === 'in_progress'
      ? `active:${activeSession.sessionId}`
      : `result:${activeSession.sessionId}`;

  useEffect(() => {
    resetScrollContainerToTop(scrollRootRef.current);
  }, [viewKey]);

  useEffect(() => {
    setReviewFilter('all');
  }, [activeSession?.sessionId]);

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
    onSaveSession(nextSession);
    setConfirmSubmitOpen(false);
    setReviewQuestionId(manifest.orderedQuestionIds[0] ?? null);

    // Auto-record real mathematical errors (never invalid_input or pure manual review)
    for (const qId of manifest.orderedQuestionIds) {
      const snap = snapshot.perQuestion[qId];
      const q = CH4_BY_ID[qId];
      if (q && snap && snap.status === 'incorrect') {
        onAddMistakeFromExam(q, snap.answerInput, snap.feedback, session.sessionId);
      }
    }
  };

  // Auto-submit on deadline expiration
  useEffect(() => {
    if (!activeSession || activeSession.status !== 'in_progress' || !activeManifest) return;
    if (nowMs >= activeSession.deadlineAt) {
      submitSessionNow(activeSession, activeManifest);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nowMs, activeSession?.sessionId, activeSession?.status]);

  const handleStartExam = (manifest: ExamManifest) => {
    const existingInProgress = sessions.find((s) => s.status === 'in_progress');
    if (existingInProgress) {
      setActiveSessionId(existingInProgress.sessionId);
      return;
    }
    const durationMin = manifest.durationMinutes ?? chosenDurationMin;
    const now = Date.now();
    const session: MockExamSession = {
      sessionId: `exam-${manifest.examId}-${now}`,
      examId: manifest.examId,
      examTitle: manifest.title,
      isSynthetic: manifest.source.isSynthetic,
      accessMode,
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
    };
    onSaveSession(session);
    setActiveSessionId(session.sessionId);
  };

  if (activeSession && activeSession.status === 'in_progress' && (!activeManifest || activeQuestions.length === 0)) {
    return (
      <div ref={scrollRootRef} className="workspace-scroll-page">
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
      <div ref={scrollRootRef} className="workspace-scroll-page">
        <div className="page-container">
          <PageHeader
            eyebrow="GK2 · CHƯƠNG 4"
            title="Thi thử GK2 · Chương 4"
            subtitle="Mô phỏng phòng thi đóng theo đề giữa kỳ hoặc luyện thi kèm slide lý thuyết, tự động đồng bộ câu sai vào Sổ tay lỗi sai."
            actions={<StatusIndicator tone="info" label={`${orderedManifests.length} bộ đề GK2`} dot={false} />}
          />

          <ExamSetupLayout
            selectorTitle="1. Chọn bộ đề thi thử GK2"
            selectorCountLabel={`${orderedManifests.length} bộ đề`}
            selectorList={orderedManifests.map((m) => {
              const isSelected = m.examId === selectedManifest?.examId;
              return (
                <button
                  key={m.examId}
                  type="button"
                  onClick={() => setSelectedExamId(m.examId)}
                  className={`exam-selector-item ${isSelected ? 'exam-selector-item--active' : ''}`.trim()}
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
            detailPanel={
              selectedManifest ? (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <div className="section-label" style={{ marginBottom: 0 }}>
                      2. Thông tin đề & Quy chế thi
                    </div>
                    <StatusIndicator
                      tone={selectedManifest.source.isSynthetic ? 'warning' : 'neutral'}
                      label={selectedManifest.source.isSynthetic ? 'Đề tự tạo' : 'Đề thi / Bài tập gốc'}
                      dot={false}
                    />
                  </div>

                  <h2 style={{ margin: 0 }}>{selectedManifest.title}</h2>
                  {selectedManifest.source.note && (
                    <p style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', margin: 0 }}>
                      {selectedManifest.source.note}
                    </p>
                  )}

                  <ExamSpecsGrid
                    items={[
                      {
                        label: 'Nguồn tài liệu',
                        value: `${selectedManifest.source.exam ?? 'Tự biên soạn'}${selectedManifest.source.year ? ` · ${selectedManifest.source.year}` : ''}${selectedManifest.source.pages.length > 0 ? ` · Tr. ${selectedManifest.source.pages.join(', ')}` : ''}`,
                      },
                      { label: 'Số yêu cầu', value: `${previewQuestions.length} câu (${uniqueTypes.slice(0, 3).join(', ')})` },
                      {
                        label: 'Thời lượng chính thức',
                        value: selectedManifest.durationMinutes != null ? `${selectedManifest.durationMinutes} phút` : `${chosenDurationMin} phút (tùy chọn)`,
                      },
                      {
                        label: 'Quy tắc chấm',
                        value: manualCount > 0 ? `FD Engine + ${manualCount} câu tự đối chiếu` : 'Chấm tự động bằng FD Engine',
                      },
                    ]}
                  />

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

                  <ExamAccessModeSelector
                    value={accessMode}
                    onChange={setAccessMode}
                    options={[
                      {
                        value: 'strict_exam',
                        title: 'Mô phỏng thi thật (Mở đề gốc, khóa slide)',
                        description: 'Ẩn gợi ý, khóa slide kiến thức và khóa điều hướng; vẫn mở được đề thi gốc (đồng hồ tiếp tục chạy) đến khi nộp bài.',
                        isOpen: false,
                      },
                      {
                        value: 'practice_with_source',
                        title: 'Luyện thi có xem slide Chương 4 (Vẫn bấm giờ)',
                        description: 'Cho phép mở slide bài giảng đã nhập trong Kho cá nhân ở tab mới khi làm bài.',
                        isOpen: true,
                      },
                    ]}
                  />

                  <div>
                    <Button variant="primary" onClick={() => handleStartExam(selectedManifest)}>
                      <Play size={15} />
                      <span>Bắt đầu làm đề ({selectedManifest.durationMinutes ?? chosenDurationMin} phút)</span>
                    </Button>
                  </div>
                </>
              ) : null
            }
            historyPanel={
              submittedHistory.length > 0 ? (
                <section className="section-block" style={{ display: 'grid', gap: '0.7rem' }}>
                  <div className="section-label" style={{ marginBottom: 0 }}>
                    Lịch sử các lần thi thử GK2 đã nộp ({submittedHistory.length})
                  </div>
                  <div className="exam-history-list">
                    {submittedHistory.map((s) => (
                      <div key={s.sessionId} className="exam-history-item">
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

  /* ---------- VIEW 2: DURING EXAM ---------- */
  if (activeSession.status === 'in_progress' && activeManifest) {
    const secondsLeft = Math.max(0, Math.ceil((activeSession.deadlineAt - nowMs) / 1000));
    const answeredCount = activeQuestions.filter(
      (q) => (activeSession.answers[q.id] ?? '').trim().length > 0,
    ).length;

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
      onSaveSession(nextSession);
    };

    const handleToggleFlag = (qId: string) => {
      const exists = activeSession.flaggedQuestionIds.includes(qId);
      const nextFlags = exists
        ? activeSession.flaggedQuestionIds.filter((id) => id !== qId)
        : [...activeSession.flaggedQuestionIds, qId];
      onSaveSession({
        ...activeSession,
        flaggedQuestionIds: nextFlags,
      });
    };

    const sessionAccess = activeSession.accessMode ?? 'strict_exam';

    return (
      <div ref={scrollRootRef} style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, width: '100%' }}>
        <ExamSessionHeader
          title={activeSession.examTitle}
          subtitle={`Đã trả lời ${answeredCount}/${activeQuestions.length} câu · Đánh dấu xem lại: ${activeSession.flaggedQuestionIds.length}`}
          badges={[
            ...(activeSession.isSynthetic ? [{ label: 'Đề tự tạo', tone: 'warning' as const }] : []),
            {
              label: sessionAccess === 'practice_with_source' ? 'Có xem slide' : 'Mô phỏng thi thật',
              tone: sessionAccess === 'practice_with_source' ? 'info' : 'neutral',
            },
          ]}
          timerText={formatTimer(secondsLeft)}
          timerUrgency={secondsLeft <= 60 ? 'urgent' : secondsLeft <= 300 ? 'warning' : 'normal'}
          actions={
            <>
              <Button variant="secondary" size="sm" onClick={() => setConfirmExitOpen(true)}>
                <LogOut size={14} />
                <span>Kết thúc phiên thi</span>
              </Button>
              <Button variant="primary" size="sm" onClick={() => setConfirmSubmitOpen(true)}>
                <Send size={14} />
                <span>Nộp bài</span>
              </Button>
            </>
          }
        />

        <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
          <TheoryWorkspace
            questions={activeQuestions}
            knowledgeArticles={[]}
            activeQuestionId={activeSession.activeQuestionId || activeQuestions[0]?.id || ''}
            onSelectQuestion={(qId) =>
              onSaveSession({ ...activeSession, activeQuestionId: qId })
            }
            drafts={sessionDrafts}
            onUpdateDraft={handleSessionDraftUpdate}
            onOpenFullLesson={() => {}}
            examMode
            examAccessMode={sessionAccess}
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

  const handleToggleSnapshotSelfAssess = (
    questionId: string,
    val: 'passed' | 'needs_review',
  ) => {
    onSaveSession({
      ...activeSession,
      selfAssessments: {
        ...(activeSession.selfAssessments ?? {}),
        [questionId]: val,
      },
    });
  };

  return (
    <div ref={scrollRootRef} className="workspace-scroll-page">
      <div className="page-container page-container--review-wide">
        <PageHeader
          eyebrow="BÁO CÁO KẾT QUẢ · CHƯƠNG 4 (GK2)"
          title={activeSession.examTitle}
          subtitle={`Nộp lúc ${formatVietnameseDate(getLocalDateString(new Date(activeSession.submittedAt ?? activeSession.startedAt)))} · Thời gian làm bài: ${formatDurationHuman(snapshot?.elapsedSeconds ?? 0)}.`}
          actions={
            <>
              {activeSession.isSynthetic && (
                <StatusIndicator tone="warning" label="Đề tự tạo" dot={false} />
              )}
              {activeManifest && (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    setActiveSessionId(null);
                    handleStartExam(activeManifest);
                  }}
                >
                  <RotateCcw size={14} />
                  <span>Làm lại đề này</span>
                </Button>
              )}
              <Button variant="secondary" size="sm" onClick={() => setActiveSessionId(null)}>
                <ArrowLeft size={14} />
                <span>Chọn đề khác</span>
              </Button>
            </>
          }
        />

      {snapshot && (
        <div style={{ display: 'grid', gap: '0.95rem' }}>
          {/* Summary KPI strip */}
          <section className="section-block" style={{ display: 'grid', gap: '0.7rem' }}>
            <div className="section-label" style={{ marginBottom: 0 }}>
              Tổng quan kết quả (không cộng phần tự đối chiếu vào điểm máy chấm)
            </div>
            <ExamResultSummaryStrip
              items={[
                { label: 'Đúng hoàn toàn', value: snapshot.correctCount, tone: 'success' },
                { label: 'Làm sai', value: snapshot.incorrectCount, tone: 'error' },
                { label: 'Đúng một phần', value: snapshot.partialCount, tone: 'warning' },
                { label: 'Cần tự đối chiếu', value: snapshot.manualReviewCount, tone: 'warning' },
                { label: 'Bỏ trống', value: snapshot.blankCount },
              ]}
            />
            {snapshot.invalidInputCount > 0 && (
              <div>
                <StatusIndicator tone="warning" label={`Lỗi cú pháp: ${snapshot.invalidInputCount}`} />
              </div>
            )}

            {officialDisplay && officialDisplay.recordedOfficialMaxPoints != null && (
              <div style={{ display: 'grid', gap: '0.25rem', fontSize: 'var(--text-sm)' }}>
                <div>
                  <strong>Tổng điểm xác nhận được:</strong>{' '}
                  <span className="font-mono" style={{ fontWeight: 700, color: 'var(--accent-text)' }}>
                    {officialDisplay.determinedEarnedPoints ?? 0} điểm
                  </span>
                  {officialDisplay.determinedMaxPoints != null &&
                    officialDisplay.determinedMaxPoints > 0 && (
                      <span style={{ color: 'var(--text-secondary)' }}>
                        {' '}
                        (trên {officialDisplay.determinedMaxPoints} điểm xác định · đề gốc {officialDisplay.recordedOfficialMaxPoints}đ)
                      </span>
                    )}
                </div>
                {officialDisplay.isMigratedPolicyView && (
                  <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                    Đáp án snapshot cũ được giữ nguyên; hiển thị theo chính sách Phase {OFFICIAL_SCORING_POLICY_VERSION}.
                  </div>
                )}
              </div>
            )}

            {(() => {
              const groupSummary = officialDisplay
                ? summarizeOfficialGroupScores(officialDisplay.groupScores)
                : null;
              const allUnprinted = Boolean(groupSummary?.allUnprinted);

              return (
                <>
                  <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                    <strong>Tỷ lệ khớp tự động:</strong>{' '}
                    <span className="font-mono">
                      {snapshot.correctCount}/{snapshot.autoGradableTotal}
                    </span>{' '}
                    câu tự động đạt toàn phần
                    {allUnprinted
                      ? ' · Đề gốc không quy định điểm thành phần cho các câu (không tự quy đổi điểm thi).'
                      : ''}
                  </div>

                  {!allUnprinted && officialDisplay?.undeterminedNote && (
                    <FeedbackMessage tone="info">{officialDisplay.undeterminedNote}</FeedbackMessage>
                  )}

                  {groupSummary && !allUnprinted && groupSummary.totalCount > 0 && (
                    <details key={`rubric-${activeSession.sessionId}`} className="exam-detail-disclosure">
                      <summary>
                        Xem đối chiếu thang điểm đề gốc ({groupSummary.recordedGroups.length} nhóm có điểm · {groupSummary.unprintedGroups.length} nhóm chưa ghi điểm)
                      </summary>
                      <div style={{ display: 'grid', gap: '0.3rem', marginTop: '0.45rem' }}>
                        {groupSummary.recordedGroups.map((g) => (
                          <div
                            key={g.parentId}
                            style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}
                          >
                            <strong>{g.questionNumber}</strong>
                            <span style={{ color: 'var(--text-secondary)' }}>{g.statusLabel}</span>
                          </div>
                        ))}
                        {groupSummary.unprintedGroups.map((g) => (
                          <div
                            key={g.parentId}
                            style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}
                          >
                            <strong>{g.questionNumber}</strong>
                            <span style={{ color: 'var(--text-secondary)' }}>{g.statusLabel}</span>
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                </>
              );
            })()}
          </section>

          {/* Compact breakdown by question type with collapsed detailed table */}
          {(() => {
            const topicItems = buildGk2TopicBreakdownItems(snapshot.byType, CH4_TYPE_LABELS);
            return (
              <section className="section-block" style={{ display: 'grid', gap: '0.55rem' }}>
                <div className="section-label" style={{ marginBottom: 0 }}>
                  Phân tích theo dạng bài ({topicItems.length} dạng)
                </div>
                <div className="exam-compact-breakdown">
                  {topicItems.map((item) => (
                    <StatusIndicator
                      key={item.type}
                      tone={item.tone}
                      label={item.compactLabel}
                      dot={false}
                    />
                  ))}
                </div>
                {topicItems.length > 0 && (
                  <details key={`topic-table-${activeSession.sessionId}`} className="exam-detail-disclosure">
                    <summary>Xem phân tích chi tiết</summary>
                    <div className="data-table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Dạng bài</th>
                            <th>Tổng</th>
                            <th>Đúng</th>
                            <th>Sai</th>
                            <th>Đúng một phần</th>
                            <th>Tự đối chiếu</th>
                            <th>Bỏ trống</th>
                          </tr>
                        </thead>
                        <tbody>
                          {topicItems.map((item) => (
                            <tr key={item.type}>
                              <td>{item.label}</td>
                              <td className="font-mono">{item.total}</td>
                              <td className="font-mono">{item.correct}</td>
                              <td className="font-mono">{item.incorrect}</td>
                              <td className="font-mono">{item.partial}</td>
                              <td className="font-mono">{item.manual}</td>
                              <td className="font-mono">{item.blank}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </details>
                )}
              </section>
            );
          })()}

          {/* Per-question review */}
          {(() => {
            const filterCounts = activeQuestions.reduce(
              (acc, q) => {
                const st = snapshot.perQuestion[q.id]?.status;
                if (!st) return acc;
                acc.all += 1;
                if (st === 'correct') acc.correct += 1;
                if (st === 'incorrect' || st === 'invalid_input') acc.incorrect += 1;
                if (st === 'partial') acc.partial += 1;
                if (st === 'manual_review') acc.manual += 1;
                if (st === 'unanswered') acc.blank += 1;
                return acc;
              },
              { all: 0, correct: 0, incorrect: 0, partial: 0, manual: 0, blank: 0 },
            );

            const filteredReviewQuestions = activeQuestions.filter((q) => {
              const st = snapshot.perQuestion[q.id]?.status;
              if (!st) return false;
              if (reviewFilter === 'correct') return st === 'correct';
              if (reviewFilter === 'incorrect') return st === 'incorrect' || st === 'invalid_input';
              if (reviewFilter === 'partial') return st === 'partial';
              if (reviewFilter === 'manual') return st === 'manual_review';
              if (reviewFilter === 'blank') return st === 'unanswered';
              return true;
            });

            const navItems = filteredReviewQuestions.map((q) => {
              const idx = activeQuestions.findIndex((item) => item.id === q.id);
              const st = snapshot.perQuestion[q.id]?.status;
              let tileStatus: ReviewTileStatus = 'incorrect';
              if (st === 'correct') tileStatus = 'correct';
              else if (st === 'partial') tileStatus = 'partial';
              else if (st === 'manual_review') tileStatus = 'manual';
              else if (st === 'unanswered') tileStatus = 'blank';
              return {
                id: q.id,
                indexLabel: `Câu ${idx + 1}`,
                title: q.title,
                status: tileStatus,
                flagged: activeSession.flaggedQuestionIds.includes(q.id),
              };
            });

            return (
              <QuestionReviewWorkspace
                title="Điều hướng câu hỏi trong bài nộp"
                items={navItems}
                activeId={reviewQuestionId}
                onSelect={(qid) => setReviewQuestionId(qid)}
                filter={reviewFilter}
                filters={[
                  { id: 'all', label: 'Tất cả', count: filterCounts.all },
                  { id: 'incorrect', label: 'Làm sai', count: filterCounts.incorrect },
                  { id: 'correct', label: 'Đúng', count: filterCounts.correct },
                  { id: 'partial', label: 'Một phần', count: filterCounts.partial },
                  { id: 'manual', label: 'Tự đối chiếu', count: filterCounts.manual },
                  { id: 'blank', label: 'Bỏ trống', count: filterCounts.blank },
                ]}
                onFilterChange={(id) => setReviewFilter(id as typeof reviewFilter)}
                renderActiveQuestion={(qid) => {
                  const targetQ = activeQuestions.find((item) => item.id === qid) ?? filteredReviewQuestions[0];
                  const targetSnap = targetQ ? snapshot.perQuestion[targetQ.id] : undefined;
                  if (!targetQ || !targetSnap) return null;
                  const targetIdx = activeQuestions.findIndex((item) => item.id === targetQ.id) + 1;
                  const targetExpected = formatGk2OfficialAnswer(targetQ);
                  const targetBadgeLabel =
                    targetSnap.status === 'correct'
                      ? 'Đúng'
                      : targetSnap.status === 'incorrect'
                        ? 'Sai'
                        : targetSnap.status === 'partial'
                          ? 'Đúng một phần'
                          : targetSnap.status === 'manual_review'
                            ? 'Cần tự đối chiếu'
                            : targetSnap.status === 'invalid_input'
                              ? 'Lỗi cú pháp'
                              : 'Bỏ trống';
                  const targetBadgeTone =
                    targetSnap.status === 'correct'
                      ? 'success'
                      : targetSnap.status === 'incorrect'
                        ? 'error'
                        : targetSnap.status === 'unanswered'
                          ? 'neutral'
                          : 'warning';
                  const targetUserTone =
                    targetSnap.status === 'correct'
                      ? 'correct'
                      : targetSnap.status === 'incorrect' || targetSnap.status === 'invalid_input'
                        ? 'incorrect'
                        : targetSnap.status === 'unanswered'
                          ? 'blank'
                          : 'neutral';
                  return (
                    <AnswerReviewCard
                    key={targetQ.id}
                    questionLabel={`Câu ${targetIdx}`}
                    title={targetQ.title}
                    statusBadge={{ label: targetBadgeLabel, tone: targetBadgeTone }}
                    sourceSlot={
                      <>
                        <SourceLabel source={targetQ.source} />
                        <StatusIndicator
                          tone="info"
                          label={CH4_TYPE_LABELS[targetQ.type]}
                          dot={false}
                        />
                      </>
                    }
                    actionsSlot={
                      <>
                        {(targetSnap.status === 'incorrect' || targetSnap.status === 'partial') && (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={Boolean(addedMistakeIds[targetQ.id])}
                            onClick={() => {
                              onAddMistakeFromExam(
                                targetQ,
                                targetSnap.answerInput,
                                targetSnap.feedback,
                                activeSession.sessionId,
                              );
                              setAddedMistakeIds((prev) => ({ ...prev, [targetQ.id]: true }));
                            }}
                          >
                            {addedMistakeIds[targetQ.id] ? (
                              <CheckCircle2 size={14} />
                            ) : (
                              <Plus size={14} />
                            )}
                            <span>
                              {addedMistakeIds[targetQ.id]
                                ? 'Đã lưu vào Sổ tay lỗi sai'
                                : 'Thêm vào Sổ tay lỗi sai'}
                            </span>
                          </Button>
                        )}
                        {onRetryQuestion &&
                          (targetSnap.status === 'incorrect' ||
                            targetSnap.status === 'partial' ||
                            targetSnap.status === 'unanswered') && (
                            <ExamRetryWrongButton onClick={() => onRetryQuestion(targetQ.id)} />
                          )}
                      </>
                    }
                    promptSlot={<MathText text={targetQ.prompt} />}
                    userAnswerLabel="Bài làm đã nộp (Snapshot cố định)"
                    userAnswerTone={targetUserTone}
                    userAnswerSlot={
                      <div className="font-mono" style={{ whiteSpace: 'pre-wrap' }}>
                        {targetSnap.answerInput.trim() || '(Bỏ trống)'}
                      </div>
                    }
                    officialAnswerLabel="Phản hồi kiểm định & Kết quả chuẩn"
                    officialAnswerSlot={
                      <div style={{ display: 'grid', gap: '0.55rem' }}>
                        <FeedbackMessage
                          tone={
                            targetSnap.status === 'correct'
                              ? 'success'
                              : targetSnap.status === 'incorrect'
                                ? 'error'
                                : 'warning'
                          }
                        >
                          <MathText text={targetSnap.feedback} />
                        </FeedbackMessage>
                        {targetExpected && (
                          <div style={{ fontSize: 'var(--text-sm)' }}>
                            <strong>Đáp án chuẩn:</strong> <MathText text={targetExpected} inline />
                          </div>
                        )}
                      </div>
                    }
                    extraSlot={
                      <div style={{ display: 'grid', gap: '0.75rem' }}>
                        <OriginalSourcePanel
                          key={targetQ.id}
                          source={targetQ.source}
                          discrepancyNote={targetQ.discrepancyNote}
                          mode="mock_exam_review"
                        />
                        {targetQ.rubric && targetQ.rubric.length > 0 && (
                          <div style={{ display: 'grid', gap: '0.4rem', paddingTop: '0.45rem', borderTop: '1px solid var(--border-default)' }}>
                            <div className="section-label" style={{ marginBottom: 0 }}>
                              Rubric tự đối chiếu &amp; tự đánh giá
                            </div>
                            <ul className="library-bullet-list" style={{ fontSize: 'var(--text-sm)' }}>
                              {targetQ.rubric.map((r) => (
                                <li key={r.id}>
                                  <MathText text={r.description} />
                                </li>
                              ))}
                            </ul>
                            <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', marginTop: 4 }}>
                              <Button
                                variant={
                                  activeSession.selfAssessments?.[targetQ.id] === 'passed'
                                    ? 'primary'
                                    : 'secondary'
                                }
                                size="sm"
                                onClick={() => handleToggleSnapshotSelfAssess(targetQ.id, 'passed')}
                              >
                                Tự đối chiếu: Đạt
                              </Button>
                              <Button
                                variant={
                                  activeSession.selfAssessments?.[targetQ.id] === 'needs_review'
                                    ? 'primary'
                                    : 'secondary'
                                }
                                size="sm"
                                onClick={() =>
                                  handleToggleSnapshotSelfAssess(targetQ.id, 'needs_review')
                                }
                              >
                                <AlertTriangle size={13} />
                                <span>Cần ôn lại</span>
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    }
                    explanationLabel="Lời giải chi tiết"
                    explanationSlot={<MathText text={targetQ.hints.solution} />}
                  />
                  );
                }}
              />
            );
          })()}
        </div>
      )}
      </div>
    </div>
  );
}
