import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { liveQuery } from 'dexie';
import { BookOpen, Check, Circle, FileCode2, Flag, Play, RefreshCw, RotateCcw, Send } from 'lucide-react';
import { resolveSandboxDatasetId, type SqlExamSet } from '@/lib/sqlExamSets';
import { resetScrollContainerToTop } from '@/lib/scrollRestoration';
import { SqlLabApiError, SqlLabClient, tryResolveSqlRunnerBaseUrl } from '@/lib/sqlLabClient';
import {
  clampPanelWidthForViewport,
  readLayoutNumber,
  resetLayoutPreference,
  writeLayoutNumber,
} from '@/lib/layoutPreferences';

const SQL_MOCK_NAV_KEY = 'nav.sqlMockWidth';
const DEFAULT_SQL_MOCK_NAV_WIDTH = 220;
const MIN_SQL_MOCK_NAV_WIDTH = 168;
const MAX_SQL_MOCK_NAV_WIDTH = 360;
import { normalizeThemeMode, type ThemeMode } from '@/types/spec';
import { db } from '@/storage/db';
import type { ExamGradingResult } from './examGrading';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Overlay';
import { FeedbackMessage, StatusIndicator } from '@/components/ui/FeedbackAndNav';
import { PageHeader } from '@/components/ui/PageHeader';
import {
  ExamAccessModeSelector,
  ExamResultSummaryStrip,
  ExamSessionHeader,
  ExamSetupLayout,
  ExamSpecsGrid,
} from '@/components/ui/ExamPrimitives';
import { MathText } from '@/components/ui/MathText';
import { OriginalSourcePanel } from '@/components/ui/OriginalSourcePanel';
import { ResizablePanels } from '@/components/ui/ResizablePanels';
import {
  createSqlMockExamSession,
  getEligibleSqlExamSets,
  getSqlMockExamAssistance,
  resolveSqlMockExamAssistance,
  getSqlMockExamRemainingSeconds,
  type SqlMockExamMode,
  type SqlMockExamAction,
  type SqlMockExamSaveStatus,
  type SqlMockExamSession,
} from './sqlMockExam';
import { SqlExamExportControl, SqlExamImportControl } from './SqlExamSubmissionControls';
import { getSqlExamSubmissionTarget } from './sqlExamSubmission';
import { SqlMockExamRunner } from './SqlMockExamRunner';
import { SqlExamGradingPanel } from './SqlExamGradingPanel';
import { getOrStoreMockSubmission } from './examGradingStorage';
import './sqlMockExam.css';

interface SqlMockExamScreenProps {
  examSets: SqlExamSet[];
  sessions: SqlMockExamSession[];
  ready: boolean;
  saveStatuses: Record<string, SqlMockExamSaveStatus>;
  getSession: (id: string) => SqlMockExamSession | undefined;
  onStartSession: (session: SqlMockExamSession) => boolean;
  onUpdateSession: (sessionId: string, action: SqlMockExamAction) => void;
  onRetrySave: (sessionId: string) => void;
  onOpenLibrary: () => void;
  onOpenCheatSheet?: () => void;
  onOpenPattern: (patternId: string) => void;
  onRetryQuestion?: (questionId: string) => void;
  onOpenDocuments: () => void;
}

export type SqlMockPreflightStatus =
  | 'checking'
  | 'ready'
  | 'offline'
  | 'mysql_unavailable'
  | 'sandbox_unavailable'
  | 'runtime_error';

export interface SqlMockPreflightResult {
  status: SqlMockPreflightStatus;
  runnerUrl: string | null;
  mysqlVersion: string | null;
  freeSlots: number | null;
  message: string;
  checkedAt: number | null;
}

export async function evaluateSqlMockPreflight(
  client: SqlLabClient,
  forceReconnect = false,
): Promise<SqlMockPreflightResult> {
  const checkedAt = Date.now();
  try {
    const health = forceReconnect ? await client.reconnect() : await client.getHealth();
    const runnerUrl = tryResolveSqlRunnerBaseUrl();
    if (!health.mysqlAvailable) {
      return {
        status: 'mysql_unavailable',
        runnerUrl,
        mysqlVersion: health.mysqlVersion,
        freeSlots: typeof health.freeSlots === 'number' ? health.freeSlots : null,
        message: 'SQL Runner đã chạy nhưng MySQL 8.4 riêng chưa sẵn sàng. Chưa thể bắt đầu đếm giờ thi.',
        checkedAt,
      };
    }
    if (health.sandboxReady === false) {
      return {
        status: 'sandbox_unavailable',
        runnerUrl,
        mysqlVersion: health.mysqlVersion,
        freeSlots: typeof health.freeSlots === 'number' ? health.freeSlots : 0,
        message: 'Môi trường sandbox MySQL hiện chưa sẵn sàng (chưa khởi tạo hoặc hết slot trống). Chưa thể bắt đầu thi.',
        checkedAt,
      };
    }
    return {
      status: 'ready',
      runnerUrl,
      mysqlVersion: health.mysqlVersion,
      freeSlots: typeof health.freeSlots === 'number' ? health.freeSlots : null,
      message: `Sẵn sàng thi thử: SQL Runner${runnerUrl ? ` (${runnerUrl})` : ''} & MySQL ${health.mysqlVersion ?? '8.4'} hoạt động bình thường.`,
      checkedAt,
    };
  } catch (err) {
    const runnerUrl = tryResolveSqlRunnerBaseUrl();
    if (
      err instanceof SqlLabApiError &&
      ['RUNTIME_CONFIG_UNAVAILABLE', 'RUNTIME_CONFIG_INVALID', 'RUNNER_IDENTITY_MISMATCH'].includes(err.code)
    ) {
      return {
        status: 'runtime_error',
        runnerUrl,
        mysqlVersion: null,
        freeSlots: null,
        message: err.message,
        checkedAt,
      };
    }
    return {
      status: 'offline',
      runnerUrl,
      mysqlVersion: null,
      freeSlots: null,
      message: err instanceof Error ? err.message : 'Không kết nối được tới local SQL Runner.',
      checkedAt,
    };
  }
}

function formatTimer(seconds: number): string {
  const safe = Math.max(0, seconds);
  return `${String(Math.floor(safe / 60)).padStart(2, '0')}:${String(safe % 60).padStart(2, '0')}`;
}

function isDraftEntered(code: string | undefined): boolean {
  return Boolean(code?.trim());
}

export function SqlMockExamScreen({
  examSets,
  sessions,
  ready,
  saveStatuses,
  getSession,
  onStartSession,
  onUpdateSession,
  onRetrySave,
  onOpenLibrary,
  onOpenCheatSheet,
  onOpenPattern,
  onRetryQuestion,
  onOpenDocuments,
}: SqlMockExamScreenProps) {
  const eligibleExamSets = useMemo(() => getEligibleSqlExamSets(examSets), [examSets]);
  const activeSession = sessions.find((session) => session.status === 'active') ?? null;
  const closedSessions = sessions.filter(({ status }) => status !== 'active');
  const [selectedExamSetId, setSelectedExamSetId] = useState(eligibleExamSets[0]?.id ?? '');
  const [examSearch, setExamSearch] = useState('');
  const [mode, setMode] = useState<SqlMockExamMode>('open_book');
  const [customDuration, setCustomDuration] = useState(60);
  const [viewingSessionId, setViewingSessionId] = useState<string | null>(activeSession?.sessionId ?? null);
  const [now, setNow] = useState(() => Date.now());
  const [confirmSubmitOpen, setConfirmSubmitOpen] = useState(false);
  const [startError, setStartError] = useState('');
  const [timerNotice, setTimerNotice] = useState('');
  const [preflight, setPreflight] = useState<SqlMockPreflightResult>({
    status: 'checking',
    runnerUrl: tryResolveSqlRunnerBaseUrl(),
    mysqlVersion: null,
    freeSlots: null,
    message: 'Đang kiểm tra SQL Runner, MySQL 8.4 và sandbox trước khi vào phòng thi...',
    checkedAt: null,
  });
  const preflightClientRef = useRef<SqlLabClient | null>(null);
  if (!preflightClientRef.current) {
    preflightClientRef.current = new SqlLabClient();
  }

  const runPreflight = useCallback(async (forceReconnect = false) => {
    setPreflight((prev) => ({
      ...prev,
      status: 'checking',
      message: 'Đang kiểm tra SQL Runner, MySQL 8.4 và danh tính phiên...',
    }));
    const next = await evaluateSqlMockPreflight(preflightClientRef.current!, forceReconnect);
    setPreflight(next);
    if (next.status === 'ready') {
      setStartError('');
    }
    return next;
  }, []);

  useEffect(() => {
    if (activeSession || viewingSessionId || !ready) return;
    void runPreflight(false);
  }, [activeSession, ready, runPreflight, viewingSessionId]);
  const [gradingResultsById, setGradingResultsById] = useState<Record<string, ExamGradingResult>>({});
  const [editorTheme, setEditorTheme] = useState<ThemeMode>(() =>
    normalizeThemeMode(typeof document !== 'undefined' ? document.documentElement.getAttribute('data-theme') : 'ivory'),
  );
  useEffect(() => {
    const observer = new MutationObserver(() => {
      setEditorTheme(normalizeThemeMode(document.documentElement.getAttribute('data-theme')));
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280,
  );
  const [sqlNavWidth, setSqlNavWidth] = useState<number>(() =>
    readLayoutNumber(
      SQL_MOCK_NAV_KEY,
      DEFAULT_SQL_MOCK_NAV_WIDTH,
      MIN_SQL_MOCK_NAV_WIDTH,
      MAX_SQL_MOCK_NAV_WIDTH,
    ),
  );
  const [navDragging, setNavDragging] = useState(false);
  const warningRef = useRef({ five: false, one: false });
  const scrollRootRef = useRef<HTMLDivElement | null>(null);
  const promptPaneRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const effectiveSqlNavWidth = clampPanelWidthForViewport(
    sqlNavWidth,
    MIN_SQL_MOCK_NAV_WIDTH,
    MAX_SQL_MOCK_NAV_WIDTH,
    viewportWidth,
    520,
  );

  const commitSqlNavWidth = (nextRaw: number) => {
    const next = clampPanelWidthForViewport(
      nextRaw,
      MIN_SQL_MOCK_NAV_WIDTH,
      MAX_SQL_MOCK_NAV_WIDTH,
      viewportWidth,
      520,
    );
    setSqlNavWidth(next);
    writeLayoutNumber(SQL_MOCK_NAV_KEY, next);
  };

  const resetSqlNavWidth = () => {
    setSqlNavWidth(DEFAULT_SQL_MOCK_NAV_WIDTH);
    resetLayoutPreference(SQL_MOCK_NAV_KEY);
  };

  const handleSqlNavPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = effectiveSqlNavWidth;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setNavDragging(true);
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMove = (moveEvent: PointerEvent) => {
      commitSqlNavWidth(startWidth + (moveEvent.clientX - startX));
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

  const handleSqlNavKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      commitSqlNavWidth(effectiveSqlNavWidth + 16);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      commitSqlNavWidth(effectiveSqlNavWidth - 16);
    } else if (e.key === 'Home') {
      e.preventDefault();
      resetSqlNavWidth();
    }
  };

  useEffect(() => {
    const sub = liveQuery(() => db.sqlExamGradingResults.toArray()).subscribe({
      next: (rows) => {
        setGradingResultsById(Object.fromEntries(rows.map((row) => [row.submissionId, row])));
      },
    });
    return () => sub.unsubscribe();
  }, []);

  useEffect(() => {
    if (!viewingSessionId && activeSession) setViewingSessionId(activeSession.sessionId);
  }, [activeSession, viewingSessionId]);

  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, []);

  const filteredExamSets = useMemo(() => {
    const q = examSearch.trim().toLowerCase();
    if (!q) return eligibleExamSets;
    return eligibleExamSets.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        (s.semester ?? '').toLowerCase().includes(q) ||
        (s.schemaLabel ?? '').toLowerCase().includes(q),
    );
  }, [eligibleExamSets, examSearch]);

  const session = sessions.find((item) => item.sessionId === viewingSessionId) ?? null;
  const viewKey = !session
    ? 'setup'
    : session.status === 'active'
      ? `active:${session.sessionId}`
      : `result:${session.sessionId}`;

  useEffect(() => {
    resetScrollContainerToTop(scrollRootRef.current);
  }, [viewKey]);

  useEffect(() => {
    if (promptPaneRef.current) {
      promptPaneRef.current.scrollTop = 0;
    }
  }, [session?.sessionId, session?.activeQuestionId]);
  const examSet =
    filteredExamSets.find((item) => item.id === selectedExamSetId) ??
    eligibleExamSets.find((item) => item.id === selectedExamSetId) ??
    filteredExamSets[0] ??
    eligibleExamSets[0];

  const selectedAssistance = resolveSqlMockExamAssistance(mode, examSet);
  const sessionExamSet = session && examSets.find((item) => item.id === session.examSetId);
  const questionLabels = session && getSqlExamSubmissionTarget(
    session.examSetId, session.snapshot.title, session.snapshot.questions, sessionExamSet?.questions,
  ).questions.map(({ label }) => label);

  const startExam = () => {
    if (!examSet || activeSession || !ready) return;
    if (preflight.status !== 'ready') {
      setStartError(
        `Chưa thể bắt đầu đồng hồ thi vì môi trường bắt buộc chưa sẵn sàng: ${preflight.message}`,
      );
      return;
    }
    setStartError('');
    const duration = examSet.durationMinutes ?? customDuration;
    try {
      const next = createSqlMockExamSession(examSet, { mode, durationMinutes: duration });
      warningRef.current = { five: false, one: false };
      setTimerNotice('');
      if (onStartSession(next)) setViewingSessionId(next.sessionId);
    } catch (error) {
      setStartError(error instanceof Error ? error.message : 'Không thể bắt đầu phiên thi.');
    }
  };

  const remainingSeconds = session?.status === 'active' ? getSqlMockExamRemainingSeconds(session, now) : 0;

  useEffect(() => {
    if (!session || session.status !== 'active') return;
    const seconds = getSqlMockExamRemainingSeconds(session, now);
    if (seconds <= 300 && seconds > 60 && !warningRef.current.five) {
      warningRef.current.five = true;
      setTimerNotice('Còn 5 phút. Hãy rà soát và lưu bài làm.');
    }
    if (seconds <= 60 && seconds > 0 && !warningRef.current.one) {
      warningRef.current.one = true;
      setTimerNotice('Còn 1 phút. Hãy hoàn tất và nộp bài.');
    }
  }, [now, session]);

  if (!session) {
    return (
      <div ref={scrollRootRef} className="sql-mock-exam workspace-scroll-page setup-screen">
        <div className="page-container">
          <PageHeader
            eyebrow="SQL · THI THỬ CUỐI KỲ LAB"
            title="Thi thử SQL (MySQL 8.4)"
            subtitle="Chọn một bộ đề hoàn chỉnh đã xác minh. Bài làm được chấm trên MySQL 8.4 thực tế và đồng bộ lỗi SQL sang Sổ tay lỗi sai."
            actions={
              <SqlExamImportControl examSets={eligibleExamSets} defaultExamSetId={examSet?.id} allowGrading={!activeSession} onOpenPattern={onOpenPattern} />
            }
          />

          {activeSession && (
            <div style={{ marginBottom: '1rem' }}>
              <FeedbackMessage tone="warning">
                Bạn còn phiên thi <strong>{activeSession.snapshot.title}</strong>. Hãy tiếp tục phiên này để giữ nguyên bài làm và đồng hồ.
                <div className="sql-mock-exam__inline-action">
                  <Button size="sm" variant="primary" onClick={() => setViewingSessionId(activeSession.sessionId)}>
                    Tiếp tục phiên thi
                  </Button>
                </div>
              </FeedbackMessage>
            </div>
          )}

          {!activeSession && (
            <ExamSetupLayout
              selectorTitle="1. Chọn bộ đề thi SQL"
              selectorCountLabel={`${filteredExamSets.length} bộ đề`}
              searchValue={examSearch}
              onSearchChange={setExamSearch}
              searchPlaceholder="Tìm theo tên đề, học kỳ, CSDL..."
              selectorList={
                filteredExamSets.length === 0 ? (
                  <FeedbackMessage tone="info">Không tìm thấy bộ đề SQL khớp từ khóa.</FeedbackMessage>
                ) : (
                  filteredExamSets.map((set) => {
                    const selected = examSet?.id === set.id;
                    return (
                      <button
                        key={set.id}
                        type="button"
                        className={`exam-selector-item ${selected ? 'exam-selector-item--active' : ''}`.trim()}
                        onClick={() => setSelectedExamSetId(set.id)}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                          <strong style={{ fontSize: 'var(--text-sm)' }}>{set.title}</strong>
                          <StatusIndicator
                            tone={set.dataProvenance === 'synthetic' ? 'warning' : 'info'}
                            label={set.semester ? `Kỳ ${set.semester}` : set.examType}
                            dot={false}
                          />
                        </div>
                        <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                          {set.questions.length} câu · {set.durationMinutes ? `${set.durationMinutes} phút` : 'Tùy chỉnh thời lượng'} ·{' '}
                          {set.totalPoints === null ? 'Chưa ghi tổng điểm' : `${set.totalPoints} điểm`}
                        </span>
                      </button>
                    );
                  })
                )
              }
              detailPanel={
                examSet ? (
                  <>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <div className="section-label" style={{ marginBottom: 0 }}>
                        2. Thông số bộ đề & Chế độ tài liệu
                      </div>
                      <StatusIndicator
                        tone={examSet.dataProvenance === 'synthetic' ? 'warning' : 'success'}
                        label={examSet.dataProvenance === 'synthetic' ? 'Mô phỏng (synthetic)' : 'Dữ liệu gốc'}
                        dot={false}
                      />
                    </div>

                    <h2 style={{ margin: 0 }}>{examSet.title}</h2>

                    <ExamSpecsGrid
                      items={[
                        { label: 'Học kỳ', value: examSet.semester ?? 'Không ghi nhận' },
                        { label: 'Số câu hỏi', value: `${examSet.questions.length} câu SQL` },
                        { label: 'Tổng điểm gốc', value: examSet.totalPoints === null ? 'Không ghi nhận' : `${examSet.totalPoints} điểm` },
                        { label: 'Thời lượng gốc', value: examSet.durationMinutes ? `${examSet.durationMinutes} phút` : 'Tùy chỉnh bên dưới' },
                        { label: 'Quy định tài liệu gốc', value: examSet.originalExamRule },
                        { label: 'Hệ quản trị', value: 'MySQL 8.4 Sandbox' },
                      ]}
                    />

                    {!examSet.durationMinutes && (
                      <label className="sql-mock-exam__field">
                        Thời lượng tùy chỉnh (phút)
                        <input
                          type="number"
                          min={1}
                          max={600}
                          value={customDuration}
                          onChange={(event) => setCustomDuration(Number(event.target.value))}
                        />
                        <small>Bộ đề gốc không ghi thời lượng; phiên thi sẽ dùng thời lượng bạn đặt.</small>
                      </label>
                    )}

                    <ExamAccessModeSelector
                      value={mode}
                      onChange={setMode}
                      options={[
                        {
                          value: 'open_book',
                          title: 'Open-book (Mở Thư viện SQL & Slide)',
                          description: 'Cho phép mở Thư viện SQL, SQL Cheat Sheet và Slide/Tài liệu không chứa đáp án trong lúc chạy đồng hồ.',
                          isOpen: true,
                        },
                        {
                          value: 'original_rule',
                          title: 'Theo quy định đề gốc',
                          description: 'Tự động mở nếu đề gốc ghi Open-book; ẩn tài liệu nếu đề gốc đóng hoặc chưa rõ quy định.',
                          isOpen: false,
                        },
                        {
                          value: 'closed_book',
                          title: 'Closed-book (Khóa toàn bộ tài liệu)',
                          description: 'Khóa truy cập Thư viện, Cheat Sheet, Đề gốc và Kho tài liệu cá nhân cho đến khi nộp bài.',
                          isOpen: false,
                        },
                      ]}
                    />

                    {selectedAssistance === 'unknown' && (
                      <FeedbackMessage tone="warning">
                        Quy định gốc về tài liệu chưa rõ. Chế độ này sẽ tạm khóa tài liệu trong lúc thi; bạn có thể chuyển sang Open-book hoặc Closed-book.
                      </FeedbackMessage>
                    )}

                    <div
                      className="sql-mock-preflight"
                      role="region"
                      aria-label="Kiểm tra môi trường trước khi thi SQL"
                      style={{
                        display: 'grid',
                        gap: '0.45rem',
                        padding: '0.7rem 0.85rem',
                        border: '1px solid var(--border-default)',
                        borderRadius: 'var(--radius-sm)',
                        backgroundColor: 'var(--bg-surface)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <StatusIndicator
                          tone={
                            preflight.status === 'ready'
                              ? 'success'
                              : preflight.status === 'checking'
                                ? 'neutral'
                                : 'error'
                          }
                          label={
                            preflight.status === 'ready'
                              ? `Preflight đạt · MySQL ${preflight.mysqlVersion ?? '8.4'}`
                              : preflight.status === 'checking'
                                ? 'Đang kiểm tra SQL Runner & MySQL...'
                                : 'Preflight chưa đạt · Tạm khóa bắt đầu giờ thi'
                          }
                          dot={false}
                        />
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={preflight.status === 'checking'}
                          onClick={() => void runPreflight(true)}
                        >
                          <RefreshCw size={13} />
                          <span>Kiểm tra lại</span>
                        </Button>
                      </div>
                      <p style={{ margin: 0, fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                        {preflight.message}
                      </p>
                      <div className="font-mono" style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                        Runner: {preflight.runnerUrl ?? '(chưa xác định)'}
                        {preflight.freeSlots !== null ? ` · Sandbox trống: ${preflight.freeSlots}` : ''}
                      </div>
                    </div>

                    {startError && <FeedbackMessage tone="warning">{startError}</FeedbackMessage>}

                    <div>
                      <Button
                        variant="primary"
                        disabled={!ready || preflight.status !== 'ready'}
                        onClick={startExam}
                      >
                        <Play size={15} />
                        <span>
                          {!ready
                            ? 'Đang khôi phục phiên thi…'
                            : preflight.status === 'checking'
                              ? 'Đang kiểm tra môi trường…'
                              : preflight.status !== 'ready'
                                ? 'Cần kết nối SQL Runner & MySQL để bắt đầu'
                                : `Bắt đầu thi (${examSet.durationMinutes ?? customDuration} phút)`}
                        </span>
                      </Button>
                    </div>
                  </>
                ) : (
                  <FeedbackMessage tone="info">Chưa có bộ đề SQL hoàn chỉnh đủ điều kiện thi thử.</FeedbackMessage>
                )
              }
              historyPanel={
                closedSessions.length > 0 ? (
                  <section className="section-block" style={{ display: 'grid', gap: '0.75rem' }}>
                    <div className="section-label" style={{ marginBottom: 0 }}>
                      Lịch sử phiên thi SQL đã khóa & chấm ({closedSessions.length})
                    </div>
                    <div className="exam-history-list">
                      {closedSessions.map((previous) => {
                        const grading = gradingResultsById[previous.sessionId];
                        const gradingSummary = grading?.summary;
                        let badgeLabel = 'Chưa chấm';
                        let badgeTone: 'neutral' | 'success' | 'warning' | 'info' = 'neutral';
                        if (gradingSummary) {
                          const maxText = gradingSummary.examMaximum ?? '?';
                          if (gradingSummary.status === 'complete') {
                            badgeLabel = `Đã chấm · ${gradingSummary.finalScore ?? gradingSummary.possibleMinimum}/${maxText}đ`;
                            badgeTone = 'success';
                          } else if (gradingSummary.counts.system_error > 0) {
                            badgeLabel = `Lỗi hệ thống (${gradingSummary.counts.system_error} câu)`;
                            badgeTone = 'warning';
                          } else if (gradingSummary.counts.pending > 0) {
                            badgeLabel = `Chấm dở (${gradingSummary.counts.pending} câu)`;
                            badgeTone = 'warning';
                          } else {
                            const mixedTotal =
                              (gradingSummary.counts.mixed_sql_passed ?? 0) +
                              (gradingSummary.counts.mixed_sql_failed ?? 0);
                            badgeLabel =
                              mixedTotal > 0
                                ? `SQL đạt ${gradingSummary.counts.mixed_sql_passed ?? 0}/${mixedTotal} câu hỗn hợp · Chờ đối chiếu sơ đồ`
                                : `Cần tự đánh giá (${gradingSummary.counts.self_check} câu)`;
                            badgeTone = 'info';
                          }
                        }
                        return (
                          <div key={previous.sessionId} className="exam-history-item">
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                                <strong style={{ fontSize: 'var(--text-sm)' }}>{previous.snapshot.title}</strong>
                                <StatusIndicator tone={badgeTone} label={badgeLabel} dot={false} />
                              </div>
                              <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                                {new Date(previous.startedAt).toLocaleString('vi-VN')} ·{' '}
                                {previous.status === 'expired' ? 'Hết giờ' : 'Đã nộp'} ·{' '}
                                {previous.snapshot.questions.length} câu
                              </span>
                            </div>
                            <Button variant="secondary" size="sm" onClick={() => setViewingSessionId(previous.sessionId)}>
                              {grading ? 'Xem kết quả' : 'Chấm & Xem kết quả'}
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ) : undefined
              }
            />
          )}
        </div>
      </div>
    );
  }

  if (session.status !== 'active') {
    const saveStatus = saveStatuses[session.sessionId] ?? 'saving';
    const answeredCount = session.snapshot.questions.filter((question) => isDraftEntered(session.drafts[question.id])).length;
    const flaggedCount = session.flaggedQuestionIds.length;
    const remainingCount = session.snapshot.questions.length - answeredCount;
    return (
      <div ref={scrollRootRef} className="sql-mock-exam workspace-scroll-page result-screen">
        <div className="page-container page-container--review-wide">
          <PageHeader
            eyebrow={session.status === 'expired' ? 'SQL · HẾT GIỜ · BÁO CÁO KẾT QUẢ' : 'SQL · ĐÃ NỘP BÀI · BÁO CÁO KẾT QUẢ'}
            title={session.snapshot.title}
            subtitle={`${session.snapshot.semester ? `Học kỳ ${session.snapshot.semester} · ` : ''}${session.snapshot.questions.length} câu · ${session.snapshot.totalPoints === null ? 'Chưa ghi tổng điểm' : `${session.snapshot.totalPoints} điểm`}`}
            actions={
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                {saveStatus === 'error' ? (
                  <Button size="sm" variant="secondary" onClick={() => onRetrySave(session.sessionId)}>
                    Thử lưu lại
                  </Button>
                ) : saveStatus === 'saved' ? (
                  <StatusIndicator tone="success" label="Đã lưu cục bộ" dot={false} />
                ) : null}
                <Button size="sm" variant="secondary" onClick={() => setViewingSessionId(null)}>
                  <RotateCcw size={14} />
                  <span>Thi đề khác</span>
                </Button>
              </div>
            }
          />

          <FeedbackMessage tone={session.status === 'expired' ? 'warning' : 'success'}>
            {session.status === 'expired'
              ? 'Phiên thi đã hết giờ và được khóa. Hệ thống tự động chấm bài và đối chiếu đáp án MySQL 8.4 bên dưới.'
              : 'Bài thi đã nộp và khóa. Hệ thống tự động chấm bài trên MySQL 8.4 và giữ nguyên bài làm của bạn bên dưới.'}
          </FeedbackMessage>

          {saveStatus === 'error' && (
            <FeedbackMessage tone="warning">
              Không lưu được phiên thi vào bộ nhớ trình duyệt. Bạn có thể xuất file để giữ bài làm.
              <div className="sql-mock-exam__inline-action">
                <Button size="sm" onClick={() => onRetrySave(session.sessionId)}>Thử lưu lại</Button>
              </div>
            </FeedbackMessage>
          )}

          <div className="sql-exam-file__actions" style={{ marginBottom: '0.9rem' }}>
            <SqlExamExportControl key={session.sessionId} session={session} examSet={sessionExamSet ?? undefined} />
          </div>

          {(Boolean(activeSession) || !sessionExamSet) && (
            <div style={{ margin: '0.85rem 0' }}>
              <ExamResultSummaryStrip
                items={[
                  { label: 'Đã nhập SQL', value: answeredCount },
                  { label: 'Bỏ trống', value: remainingCount },
                  { label: 'Đặt cờ xem lại', value: flaggedCount },
                ]}
              />
            </div>
          )}

          {activeSession ? (
            <FeedbackMessage tone="warning">
              Đang có phiên thi SQL khác đang hoạt động. Hãy hoàn tất phiên đang thi trước khi chạy chấm bài trong sandbox.
            </FeedbackMessage>
          ) : sessionExamSet ? (
            <SqlExamGradingPanel
              key={session.sessionId}
              submissionId={session.sessionId}
              autoStart
              disabled={saveStatus !== 'saved'}
              flaggedCount={flaggedCount}
              prepare={() => getOrStoreMockSubmission(session.sessionId, sessionExamSet)}
              onOpenPattern={onOpenPattern}
              onRetryQuestion={onRetryQuestion}
            />
          ) : (
            <FeedbackMessage tone="warning">Không tìm thấy bộ đề đã xác minh để chấm phiên này.</FeedbackMessage>
          )}
        </div>
      </div>
    );
  }

  const activeQuestion = session.snapshot.questions.find((question) => question.id === session.activeQuestionId)
    ?? session.snapshot.questions[0];
  if (!activeQuestion) return null;
  const locked = session.status !== 'active' || remainingSeconds <= 0;
  const answeredCount = session.snapshot.questions.filter((question) => isDraftEntered(session.drafts[question.id])).length;
  const flaggedCount = session.flaggedQuestionIds.length;
  const remainingCount = session.snapshot.questions.length - answeredCount;
  const activeIndex = session.snapshot.questions.findIndex((question) => question.id === activeQuestion.id);
  const getDatasetId = (questionId: string, snapshotDatasetId?: string) => {
    const id = snapshotDatasetId ?? sessionExamSet?.questions.find((question) => question.id === questionId)?.datasetId;
    return id ? resolveSandboxDatasetId(id) : undefined;
  };
  const questionDatasetId = getDatasetId(activeQuestion.id, activeQuestion.datasetId);
  const datasets = new Set(session.snapshot.questions.flatMap((question) => {
    const id = getDatasetId(question.id, question.datasetId);
    return id ? [id] : [];
  }));
  const pinnedId = session.pinnedDatasetId && datasets.has(session.pinnedDatasetId) ? session.pinnedDatasetId : '';
  const datasetId = pinnedId || questionDatasetId;

  const assistance = getSqlMockExamAssistance(session, examSets);
  const saveStatus = saveStatuses[session.sessionId] ?? 'saving';
  const updateSession = (action: SqlMockExamAction) => onUpdateSession(session.sessionId, action);

  const navigateQuestion = (index: number) => {
    const target = session.snapshot.questions[index];
    if (target) updateSession({ type: 'select', questionId: target.id });
  };

  const submit = () => {
    updateSession({ type: 'submit' });
    setConfirmSubmitOpen(false);
  };

  return (
    <div ref={scrollRootRef} className="sql-mock-exam sql-mock-exam--active active-screen">
      <ExamSessionHeader
        title={session.snapshot.title}
        subtitle={`${session.snapshot.semester ? `Học kỳ ${session.snapshot.semester} · ` : ''}${session.snapshot.questions.length} câu · Đã nhập ${answeredCount}/${session.snapshot.questions.length} · Đặt cờ ${flaggedCount} · ${session.snapshot.totalPoints === null ? 'Chưa ghi tổng điểm' : `${session.snapshot.totalPoints} điểm`}`}
        badges={[
          {
            label: assistance === 'open_book' ? 'Open-book' : assistance === 'closed_book' ? 'Closed-book' : 'Quy định chưa rõ',
            tone: assistance === 'open_book' ? 'info' : 'warning',
          },
          ...(locked
            ? [{ label: 'Hết giờ · Đang khóa bài', tone: 'warning' as const }]
            : []),
        ]}
        timerText={formatTimer(remainingSeconds)}
        timerUrgency={remainingSeconds <= 60 ? 'urgent' : remainingSeconds <= 300 ? 'warning' : 'normal'}
        saveBadge={
          saveStatus === 'error' ? (
            <Button size="sm" variant="secondary" onClick={() => onRetrySave(session.sessionId)}>
              Thử lưu lại
            </Button>
          ) : saveStatus === 'saved' ? (
            <StatusIndicator tone="success" label="Đã lưu cục bộ" dot={false} />
          ) : undefined
        }
        actions={
          remainingSeconds > 0 ? (
            <Button size="sm" variant="primary" onClick={() => setConfirmSubmitOpen(true)}>
              <Send size={14} />
              <span>Nộp bài</span>
            </Button>
          ) : (
            <Button size="sm" variant="secondary" onClick={() => setViewingSessionId(null)}>
              <RotateCcw size={14} />
              <span>Thi đề khác</span>
            </Button>
          )
        }
      />

      <div className="sql-mock-exam__subbar">
        {assistance === 'open_book' && !locked ? (
          <div className="sql-mock-exam__resources" style={{ padding: 0, borderBottom: 0 }}>
            <span>Open-book:</span>
            <Button size="sm" variant="secondary" onClick={onOpenLibrary}>
              <BookOpen size={14} /> Thư viện SQL
            </Button>
            {onOpenCheatSheet && (
              <Button size="sm" variant="secondary" onClick={onOpenCheatSheet}>
                <FileCode2 size={14} /> SQL Cheat Sheet
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={onOpenDocuments}>
              <BookOpen size={14} /> Tài liệu SQL
            </Button>
            <small>Đồng hồ tiếp tục chạy khi mở tài liệu.</small>
          </div>
        ) : (
          <span className="font-mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
            Chưa nhập: {remainingCount} câu
          </span>
        )}
        <div className="sql-exam-file__actions">
          <SqlExamExportControl key={session.sessionId} session={session} examSet={sessionExamSet ?? undefined} />
          <SqlExamImportControl examSets={eligibleExamSets} defaultExamSetId={session.examSetId} allowGrading={!activeSession} onOpenPattern={onOpenPattern} />
        </div>
      </div>

      {((timerNotice && !locked) || (assistance === 'unknown' && !locked) || saveStatus === 'error' || locked) && (
        <div className="sql-mock-exam__alerts">
          {timerNotice && !locked && <FeedbackMessage tone="warning">{timerNotice}</FeedbackMessage>}
          {assistance === 'unknown' && !locked && (
            <FeedbackMessage tone="warning">Quy định gốc về tài liệu chưa rõ. Tài liệu đang ẩn trong phiên mô phỏng này.</FeedbackMessage>
          )}
          {saveStatus === 'error' && (
            <FeedbackMessage tone="warning">
              Không lưu được phiên thi vào bộ nhớ trình duyệt. Bạn có thể xuất file để giữ bài làm.
              <div className="sql-mock-exam__inline-action"><Button size="sm" onClick={() => onRetrySave(session.sessionId)}>Thử lưu lại</Button></div>
            </FeedbackMessage>
          )}
          {locked && (
            <FeedbackMessage tone="warning">
              Phiên thi đã hết giờ. Hệ thống đang khóa bài làm để tự động chấm điểm.
            </FeedbackMessage>
          )}
        </div>
      )}

      <div
        className="sql-mock-exam__layout"
        style={{ ['--sql-mock-nav-width' as string]: `${effectiveSqlNavWidth}px` }}
      >
        <nav className="sql-mock-exam__question-list" aria-label="Danh sách câu hỏi">
          <div className="sql-mock-exam__list-title">Câu hỏi</div>
          {session.snapshot.questions.map((question, index) => {
            const hasDraft = isDraftEntered(session.drafts[question.id]);
            const flagged = session.flaggedQuestionIds.includes(question.id);
            const current = question.id === activeQuestion.id;
            return (
              <button
                type="button"
                key={question.id}
                className={`sql-mock-exam__question-link${current ? ' is-current' : ''}${hasDraft ? ' has-draft' : ''}${flagged ? ' is-flagged' : ''}`}
                aria-current={current ? 'step' : undefined}
                onClick={() => navigateQuestion(index)}
              >
                {hasDraft ? <Check size={15} /> : <Circle size={15} />}
                <span>Câu {questionLabels?.[index] ?? index + 1}</span>
                {flagged && <Flag size={13} aria-label="Đánh dấu xem lại" />}
              </button>
            );
          })}
          <div className="sql-mock-exam__legend"><span><Circle size={13} /> Chưa nhập</span><span><Check size={13} /> Đã nhập SQL</span><span><Flag size={13} /> Xem lại</span><small>Trạng thái nhập bài không phải kết quả chấm.</small></div>
          <button
            type="button"
            role="separator"
            aria-orientation="vertical"
            aria-label="Kéo để thay đổi chiều rộng danh sách câu hỏi SQL"
            aria-valuemin={MIN_SQL_MOCK_NAV_WIDTH}
            aria-valuemax={MAX_SQL_MOCK_NAV_WIDTH}
            aria-valuenow={effectiveSqlNavWidth}
            className={`exam-nav-resize-handle ${navDragging ? 'exam-nav-resize-handle--dragging' : ''}`.trim()}
            onPointerDown={handleSqlNavPointerDown}
            onKeyDown={handleSqlNavKeyDown}
            onDoubleClick={resetSqlNavWidth}
            title="Kéo, dùng mũi tên Trái/Phải hoặc nhấp đúp để đặt lại"
          />
        </nav>

        <section className="sql-mock-exam__work" aria-label="Bài làm">
          <ResizablePanels
            storageKey="split.sql-mock-exam"
            initialLeftPercent={42}
            leftPaneRef={promptPaneRef}
            left={
              <div className="workspace-pane">
                <div className="sql-mock-exam__question-heading">
                  <div>
                    <p className="eyebrow">{activeQuestion.section ?? `Câu ${activeIndex + 1}`}</p>
                    <h2><MathText text={activeQuestion.title} inline /></h2>
                  </div>
                  <div className="sql-mock-exam__question-meta">
                    {activeQuestion.points === null ? 'Chưa rõ điểm' : `${activeQuestion.points} điểm`} · {activeQuestion.datasetName}
                  </div>
                </div>
                <article className="sql-mock-exam__prompt">
                  <MathText text={activeQuestion.prompt} />
                </article>
                {(() => {
                  const catalogQuestion = sessionExamSet?.questions.find((q) => q.id === activeQuestion.id);
                  return catalogQuestion ? (
                    <div style={{ marginBottom: '0.65rem' }}>
                      <OriginalSourcePanel
                        key={activeQuestion.id}
                        source={catalogQuestion.source}
                        discrepancyNote={catalogQuestion.discrepancyNote}
                        alternateMaterialIds={catalogQuestion.alternateMaterialIds}
                        mode={locked ? 'mock_exam_review' : assistance === 'open_book' ? 'mock_exam_open_book' : 'mock_exam_active'}
                      />
                    </div>
                  ) : null;
                })()}
              </div>
            }
            right={
              <SqlMockExamRunner
                key={`${session.sessionId}:${datasetId ?? ''}`}
                session={session}
                question={activeQuestion}
                datasetId={datasetId}
                questionDatasetId={questionDatasetId}
                locked={locked}
                now={now}
                theme={editorTheme}
                saveStatus={saveStatus}
                getSession={getSession}
                onDraftChange={(sql) => updateSession({ type: 'draft', questionId: activeQuestion.id, sql })}
                toolbarNav={{
                  currentIndex: activeIndex,
                  totalCount: session.snapshot.questions.length,
                  onPrev: () => navigateQuestion(activeIndex - 1),
                  onNext: () => navigateQuestion(activeIndex + 1),
                  flagged: session.flaggedQuestionIds.includes(activeQuestion.id),
                  onToggleFlag: () => updateSession({ type: 'flag', questionId: activeQuestion.id }),
                }}
                environmentControl={
                  !locked && datasets.size > 0 ? (
                    <label className="sql-mock-exam__field">
                      Môi trường thi
                      <select value={pinnedId} onChange={(event) => updateSession({ type: 'pinDataset', datasetId: event.target.value || null })}>
                        <option value="">Theo câu · {questionDatasetId ?? 'Chưa có dataset'}</option>
                        {Array.from(datasets, (id) => <option key={id} value={id}>Giữ môi trường · {id}</option>)}
                      </select>
                      {datasets.size > 1 && <small>Giữ một môi trường để chạy nối tiếp các câu có dùng chung bảng và dữ liệu.</small>}
                    </label>
                  ) : null
                }
              />
            }
          />
        </section>
      </div>

      <Dialog
        open={confirmSubmitOpen && !locked}
        onClose={() => setConfirmSubmitOpen(false)}
        title="Xác nhận nộp bài"
        description="Sau khi nộp, hệ thống sẽ khóa bài làm và tự động chấm điểm ngay trên MySQL 8.4."
        footer={<>
          <Button variant="secondary" onClick={() => setConfirmSubmitOpen(false)}>Tiếp tục làm bài</Button>
          <Button variant="primary" onClick={submit}>Xác nhận nộp</Button>
        </>}
      >
        <p>Đã nhập SQL: <strong>{answeredCount}</strong></p>
        <p>Chưa nhập SQL: <strong>{remainingCount}</strong></p>
        <p>Đánh dấu xem lại: <strong>{flaggedCount}</strong></p>
      </Dialog>
    </div>
  );
}
