import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  ExternalLink,
  Filter,
  Play,
  RefreshCw,
  RotateCcw,
  Table2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  type CreateSandboxResponse,
  type GradeSqlResponse,
  type HealthResponse,
  type SandboxSchemaResponse,
  type SqlExecutionResult,
} from '@shared/sqlLabContract';
import { normalizeThemeMode, type SqlDemoQuestion, type SqlDraft, type ThemeMode } from '@/types/spec';
import {
  resolveSandboxDatasetId,
  SQL_PATTERNS_BY_ID,
  type SqlExamSet,
} from '@/lib/sqlExamSets';
import {
  resolveSqlRunnerBaseUrl,
  SqlLabApiError,
  SqlLabClient,
} from '@/lib/sqlLabClient';
import { Button } from '@/components/ui/Button';
import { CodeExample, SqlHighlighted, useReviewSqlWordWrap } from '@/components/ui/CodeExample';
import { Select } from '@/components/ui/FormControls';
import {
  FeedbackMessage,
  QuestionNavigation,
  StatusIndicator,
} from '@/components/ui/FeedbackAndNav';
import { OriginalSourcePanel } from '@/components/ui/OriginalSourcePanel';
import { MathText } from '@/components/ui/MathText';
import { ResizablePanels } from '@/components/ui/ResizablePanels';
import { RoadmapScopeBanner } from '@/components/ui/RoadmapScopeBanner';
import type { RoadmapPracticeScope } from '@/lib/roadmapScope';
import { AnswerPaneFrame, WorkspaceActionToolbar } from '@/components/ui/WorkspaceActionToolbar';
import { ProgressiveHints } from '@/features/practice/ProgressiveHints';
import { Tabs } from '@/components/ui/Tabs';
import { SqlExecutionResults, SqlResultCell } from './SqlExecutionResults';
import {
  getActiveQuestionGrade,
  getGradeVerdictMeta,
  recordGradeError,
  recordGradeSuccess,
  setGradePanelMode,
  shouldCommitAsyncGrade,
  toggleGradePanelCollapse,
  type GradeStateMap,
} from './sqlGradePanelState';
const SqlEditor = lazy(async () => {
  const module = await import('@/features/sql/SqlEditor');
  return { default: module.SqlEditor };
});

export type SqlRunnerConnectionState =
  | 'checking'
  | 'offline'
  | 'mysql_unavailable'
  | 'runtime_error'
  | 'online';

interface SqlWorkspaceProps {
  examSets: SqlExamSet[];
  questions: SqlDemoQuestion[];
  activeQuestionId: string;
  onSelectQuestion: (id: string) => void;
  drafts: Record<string, SqlDraft>;
  onUpdateDraft: (draft: SqlDraft) => void;
  onRunnerStatusChange?: (state: SqlRunnerConnectionState) => void;
  onGradedSqlAttempt?: (
    question: SqlDemoQuestion,
    submittedSql: string,
    response: GradeSqlResponse,
  ) => void;
  onOpenSqlPattern?: (patternId: string) => void;
  roadmapScope?: RoadmapPracticeScope | null;
  onClearRoadmapScope?: () => void;
}

const FIXTURE_STARTER_SQL = `-- Test Fixture: CAULACBO & CAUTHU (MySQL 8.4 Sandbox)
SELECT c.MACLB, c.TENCLB, COUNT(p.MACT) AS SoCauThu
FROM CAULACBO c
LEFT JOIN CAUTHU p ON p.MACLB = c.MACLB
GROUP BY c.MACLB, c.TENCLB
ORDER BY SoCauThu DESC, c.MACLB ASC;`;

const ORIGINAL_DATASET_WARNINGS: Record<string, string> = {
  'qlphico-20212-full': 'Dữ liệu gốc có mã máy bay VN350/VJ189 chưa có trong PHICO. Bản full giữ nguyên dữ liệu và bỏ FK này để khởi tạo được; Schema-only vẫn giữ FK theo thiết kế đề.',
  'qlduan-20212-full': 'Dữ liệu gốc có phân công cho dự án NN.003 chưa có trong DUAN. Bản full giữ nguyên dữ liệu và bỏ FK dự án để khởi tạo được; Schema-only vẫn giữ FK theo thiết kế đề.',
  'qlchuyenbay-full': 'Dữ liệu gốc dùng mã máy bay MAMB001..008 không khớp mã MB001..008 trong MAYBAY. Bản full giữ nguyên dữ liệu và bỏ FK này để khởi tạo được; Schema-only vẫn giữ FK theo thiết kế đề.',
};

function createDefaultSqlDraft(question: SqlDemoQuestion): SqlDraft {
  const defaultCode = question.source.isSynthetic
    ? FIXTURE_STARTER_SQL
    : `-- ${question.section ?? `Question ${question.questionDelimiterIndex}`}: ${question.title}\n`;
  return {
    questionId: question.id,
    code: defaultCode,
    checkedRubricIds: [],
    updatedAt: Date.now(),
  };
}

export function SqlWorkspace({
  examSets,
  questions,
  activeQuestionId,
  onSelectQuestion,
  drafts,
  onUpdateDraft,
  onRunnerStatusChange,
  onGradedSqlAttempt,
  onOpenSqlPattern,
  roadmapScope,
  onClearRoadmapScope,
}: SqlWorkspaceProps) {
  const [editorTheme, setEditorTheme] = useState<ThemeMode>(() =>
    normalizeThemeMode(document.documentElement.getAttribute('data-theme')),
  );
  useEffect(() => {
    const observer = new MutationObserver(() => {
      setEditorTheme(normalizeThemeMode(document.documentElement.getAttribute('data-theme')));
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const clientRef = useRef<SqlLabClient | null>(null);
  if (!clientRef.current) {
    clientRef.current = new SqlLabClient();
  }

  const roadmapIdSet = useMemo(
    () =>
      roadmapScope && roadmapScope.track === 'sql_lab' && roadmapScope.questionIds.length > 0
        ? new Set(roadmapScope.questionIds)
        : null,
    [roadmapScope],
  );
  const activeExamSet =
    examSets.find((s) => s.questions.some((q) => q.id === activeQuestionId)) ?? examSets[0];
  const examQuestions = roadmapIdSet
    ? questions.filter((q) => roadmapIdSet.has(q.id))
    : activeExamSet?.questions ?? questions;
  const activeIndex = Math.max(
    0,
    examQuestions.findIndex((q) => q.id === activeQuestionId),
  );
  const question = examQuestions[activeIndex] ?? examQuestions[0] ?? questions[0];
  const targetDatasetId = resolveSandboxDatasetId(question.datasetId);
  const draft = drafts[question.id] ?? createDefaultSqlDraft(question);

  const [runnerState, setRunnerState] = useState<SqlRunnerConnectionState>('checking');
  const [runnerErrorMessage, setRunnerErrorMessage] = useState<string | null>(null);
  const [healthInfo, setHealthInfo] = useState<HealthResponse | null>(null);
  const [sandbox, setSandbox] = useState<CreateSandboxResponse | null>(null);
  const [liveSchema, setLiveSchema] = useState<SandboxSchemaResponse | null>(null);
  const [liveSchemaSandboxId, setLiveSchemaSandboxId] = useState<string | null>(null);
  const [selectedTableName, setSelectedTableName] = useState<string>('');
  const [labGroupFilter, setLabGroupFilter] = useState<'all' | 'Lab 2' | 'Lab 3' | 'Lab 4'>('all');
  const [kindFilter, setKindFilter] = useState<'all' | 'SELECT' | 'DDL_DML' | 'CONSTRAINT' | 'VIEW' | 'PROCEDURE' | 'TRIGGER'>('all');
  const [examCategoryFilter, setExamCategoryFilter] = useState<'all' | 'final' | 'midterm' | 'sample' | 'lab'>('all');
  const [semesterFilter, setSemesterFilter] = useState<'all' | '20261' | '20252' | '20251' | '20242' | '20212' | '20211' | '20202'>('all');
  const [revealedHintLevel, setRevealedHintLevel] = useState<0 | 1 | 2 | 3>(0);
  const [collapsedHints, setCollapsedHints] = useState<Record<1 | 2 | 3, boolean>>({ 1: false, 2: false, 3: false });
  const [confirmSolutionOpen, setConfirmSolutionOpen] = useState(false);
  const [showFullSolution, setShowFullSolution] = useState(false);
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const [rightTab, setRightTab] = useState<'execution' | 'expected' | 'rubric'>('execution');

  useEffect(() => {
    if (!roadmapScope?.scopeId) return;
    setLabGroupFilter('all');
    setKindFilter('all');
  }, [roadmapScope?.scopeId]);

  useEffect(() => {
    setRevealedHintLevel(0);
    setCollapsedHints({ 1: false, 2: false, 3: false });
    setConfirmSolutionOpen(false);
    setShowFullSolution(false);
    if (rightScrollRef.current) rightScrollRef.current.scrollTop = 0;
  }, [question.id, activeExamSet?.id]);

  const filteredExamSets = useMemo(() => {
    const matched = examSets.filter((s) => {
      if (examCategoryFilter !== 'all' && s.examType !== examCategoryFilter) return false;
      if (semesterFilter !== 'all' && s.semester !== semesterFilter) return false;
      return true;
    });
    return matched.length > 0 ? matched : examSets;
  }, [examCategoryFilter, examSets, semesterFilter]);

  const [isProvisioning, setIsProvisioning] = useState(false);
  const [reviewSqlWordWrap, setReviewSqlWordWrap] = useReviewSqlWordWrap();
  const [isRunning, setIsRunning] = useState(false);
  const [isGrading, setIsGrading] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const rightScrollRef = useRef<HTMLDivElement>(null);
  const editorShellRef = useRef<HTMLDivElement>(null);
  const gradePanelRef = useRef<HTMLElement>(null);
  const reopenGradeBtnRef = useRef<HTMLButtonElement>(null);
  const collapseGradeBtnRef = useRef<HTMLButtonElement>(null);
  const pendingFocusAfterRevealRef = useRef(false);
  const latestDraftRef = useRef<SqlDraft>(draft);
  latestDraftRef.current = draft;
  const activeSandboxIdRef = useRef<string | null>(null);
  activeSandboxIdRef.current = sandbox?.sandboxId ?? null;
  const activeQuestionIdRef = useRef<string>(question.id);
  activeQuestionIdRef.current = question.id;
  const runRequestIdRef = useRef<number>(0);
  const gradeRequestIdRef = useRef<number>(0);
  const [execResult, setExecResult] = useState<SqlExecutionResult | null>(null);
  const [gradeStateByQuestion, setGradeStateByQuestion] = useState<GradeStateMap>({});
  const [gradeRevealSeq, setGradeRevealSeq] = useState(0);
  const [statusNotice, setStatusNotice] = useState<{
    tone: 'info' | 'success' | 'warning' | 'error';
    text: string;
  } | null>(null);

  const activeGrade = useMemo(
    () => getActiveQuestionGrade(gradeStateByQuestion, question.id),
    [gradeStateByQuestion, question.id],
  );
  const gradePanelBodyId = `sql-grade-panel-body-${question.id.replace(/[^a-zA-Z0-9_-]/g, '-')}`;

  const canAutoGrade =
    ['result_set', 'schema', 'state', 'behavior'].includes(question.gradingMode) &&
    question.testCaseIds.length > 0;

  const syncRunnerState = useCallback(
    (next: SqlRunnerConnectionState) => {
      setRunnerState(next);
      onRunnerStatusChange?.(next);
    },
    [onRunnerStatusChange],
  );

  const checkHealth = useCallback(async (forceReconnect = false) => {
    const client = clientRef.current!;
    syncRunnerState('checking');
    setRunnerErrorMessage(null);
    try {
      const h = forceReconnect ? await client.reconnect() : await client.getHealth();
      setHealthInfo(h);
      if (!h.mysqlAvailable) {
        syncRunnerState('mysql_unavailable');
      } else {
        syncRunnerState('online');
      }
    } catch (err) {
      setHealthInfo(null);
      if (
        err instanceof SqlLabApiError &&
        ['RUNTIME_CONFIG_UNAVAILABLE', 'RUNTIME_CONFIG_INVALID', 'RUNNER_IDENTITY_MISMATCH'].includes(err.code)
      ) {
        setRunnerErrorMessage(err.message);
        syncRunnerState('runtime_error');
      } else {
        setRunnerErrorMessage(err instanceof Error ? err.message : null);
        syncRunnerState('offline');
      }
    }
  }, [syncRunnerState]);

  useEffect(() => {
    void checkHealth();
  }, [checkHealth]);

  useEffect(() => {
    runRequestIdRef.current += 1;
    gradeRequestIdRef.current += 1;
    pendingFocusAfterRevealRef.current = false;
    setIsRunning(false);
    setIsGrading(false);
    setExecResult(null);
    setStatusNotice(null);
    if (!liveSchema && question.schema[0]) {
      setSelectedTableName(question.schema[0].name);
    } else if (!liveSchema) {
      setSelectedTableName('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [question.id]);

  useEffect(() => {
    if (gradeRevealSeq === 0) return;
    const shouldFocusPanel = pendingFocusAfterRevealRef.current;
    pendingFocusAfterRevealRef.current = false;
    const frameId = requestAnimationFrame(() => {
      const panelEl = gradePanelRef.current;
      const scrollEl = rightScrollRef.current;
      if (panelEl && scrollEl) {
        const overflowY = getComputedStyle(scrollEl).overflowY;
        const panelRect = panelEl.getBoundingClientRect();
        if (overflowY === 'auto' || overflowY === 'scroll') {
          const scrollRect = scrollEl.getBoundingClientRect();
          if (scrollEl.scrollHeight > scrollEl.clientHeight && panelRect.top > scrollRect.bottom - 120) {
            const panelTopRel = panelRect.top - scrollRect.top + scrollEl.scrollTop;
            const panelBottomRel = panelTopRel + panelRect.height;
            const fitBottomTop = panelBottomRel - scrollEl.clientHeight + 16;
            const alignedTop = Math.min(panelTopRel - 32, fitBottomTop);
            const maxTop = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
            scrollEl.scrollTo({ top: Math.max(0, Math.min(maxTop, alignedTop)), behavior: 'auto' });
          }
        } else if (panelRect.top > window.innerHeight - 120) {
          panelEl.scrollIntoView({ block: 'nearest', behavior: 'auto' });
        }
      }
      if (shouldFocusPanel) {
        collapseGradeBtnRef.current?.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frameId);
  }, [gradeRevealSeq]);

  const isDatasetMismatch = Boolean(sandbox && sandbox.datasetId !== targetDatasetId);
  const isCurrentLiveSchema = Boolean(
    sandbox && liveSchema && liveSchemaSandboxId === sandbox.sandboxId && liveSchema.sandboxId === sandbox.sandboxId,
  );
  const editorTables = useMemo(() => {
    const useLiveSchema = Boolean(isCurrentLiveSchema && sandbox?.datasetId === targetDatasetId && !isDatasetMismatch);
    return useLiveSchema
      ? liveSchema!.tables.map((table) => ({ name: table.name, columns: table.columns.map((column) => ({ name: column.name, type: column.columnType })) }))
      : question.schema.map((table) => ({ name: table.name, columns: table.columns.map((column) => ({ name: column.name, type: column.type })) }));
  // question.schema is stable for a given question and the editor keys providers by schemaKey.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isCurrentLiveSchema, isDatasetMismatch, liveSchema, question.id, sandbox?.datasetId, targetDatasetId]);

  const refreshLiveSchema = useCallback(async (sbx: CreateSandboxResponse) => {
    const client = clientRef.current!;
    const schemaRes = await client.getSchema(sbx.sandboxId, sbx.sandboxToken);
    if (activeSandboxIdRef.current !== sbx.sandboxId) return;
    setLiveSchema(schemaRes);
    setLiveSchemaSandboxId(sbx.sandboxId);
    setSelectedTableName((prev) =>
      schemaRes.tables.some((t) => t.name === prev)
        ? prev
        : (schemaRes.tables[0]?.name ?? ''),
    );
  }, []);

  const handleInitSandbox = async () => {
    const client = clientRef.current!;
    setIsProvisioning(true);
    setStatusNotice(null);
    setExecResult(null);
    try {
      if (sandbox) {
        try {
          await client.deleteSandbox(sandbox.sandboxId, sandbox.sandboxToken);
        } catch {
          // Ignore if already expired
        }
      }
      const created = await client.createSandbox(targetDatasetId);
      activeSandboxIdRef.current = created.sandboxId;
      setSandbox(created);
      await refreshLiveSchema(created);
      syncRunnerState('online');
      setStatusNotice({
        tone: 'success',
        text: `Sandbox ready (${created.sandboxId}) · Dataset: ${created.datasetName}`,
      });
      if (question.source.isSynthetic && !draft.code.trim()) {
        onUpdateDraft({
          ...draft,
          code: FIXTURE_STARTER_SQL,
          updatedAt: Date.now(),
        });
      }
    } catch (err) {
      if (err instanceof SqlLabApiError) {
        if (['RUNTIME_CONFIG_UNAVAILABLE', 'RUNTIME_CONFIG_INVALID', 'RUNNER_IDENTITY_MISMATCH'].includes(err.code)) {
          setRunnerErrorMessage(err.message);
          syncRunnerState('runtime_error');
        } else if (err.code === 'BACKEND_OFFLINE') {
          syncRunnerState('offline');
        } else if (err.code === 'MYSQL_UNAVAILABLE' || err.code === 'MYSQL_SANDBOX_NOT_INITIALIZED') {
          syncRunnerState('mysql_unavailable');
        }
        setStatusNotice({ tone: 'error', text: err.message });
      } else {
        setStatusNotice({ tone: 'error', text: 'Không thể khởi tạo sandbox MySQL.' });
      }
    } finally {
      setIsProvisioning(false);
    }
  };

  const handleRunSql = async () => {
    if (!sandbox || isDatasetMismatch) return;
    const client = clientRef.current!;
    const targetId = sandbox.sandboxId;
    const targetQuestionId = question.id;
    const reqId = ++runRequestIdRef.current;
    setIsRunning(true);
    setStatusNotice(null);
    setRightTab('execution');
    try {
      const response = await client.executeSql(
        targetId,
        sandbox.sandboxToken,
        draft.code,
        'auto',
      );
      if (
        activeSandboxIdRef.current !== targetId ||
        activeQuestionIdRef.current !== targetQuestionId ||
        runRequestIdRef.current !== reqId
      ) {
        return;
      }
      setExecResult(response.result);
      await refreshLiveSchema(sandbox);
    } catch (err) {
      if (
        activeSandboxIdRef.current !== targetId ||
        activeQuestionIdRef.current !== targetQuestionId ||
        runRequestIdRef.current !== reqId
      ) {
        return;
      }
      if (err instanceof SqlLabApiError) {
        if (['RUNTIME_CONFIG_UNAVAILABLE', 'RUNTIME_CONFIG_INVALID', 'RUNNER_IDENTITY_MISMATCH'].includes(err.code)) {
          setRunnerErrorMessage(err.message);
          syncRunnerState('runtime_error');
        } else if (err.code === 'BACKEND_OFFLINE') {
          syncRunnerState('offline');
        } else if (err.code === 'SANDBOX_EXPIRED' || err.code === 'SANDBOX_NOT_FOUND') {
          activeSandboxIdRef.current = null;
          setSandbox(null);
          setLiveSchema(null);
          setLiveSchemaSandboxId(null);
        }
        setStatusNotice({ tone: 'error', text: err.message });
      } else {
        setStatusNotice({ tone: 'error', text: 'Lỗi kết nối khi thực thi SQL.' });
      }
    } finally {
      if (runRequestIdRef.current === reqId) {
        setIsRunning(false);
      }
    }
  };

  const handleGradeSql = async () => {
    if (!canAutoGrade || runnerState !== 'online') return;
    const client = clientRef.current!;
    const gradedQuestion = question;
    const targetQuestionId = gradedQuestion.id;
    const submittedSql = draft.code;
    const reqId = ++gradeRequestIdRef.current;
    setIsGrading(true);
    setRightTab('execution');
    try {
      const response = await client.gradeSql(targetQuestionId, submittedSql);
      if (
        !shouldCommitAsyncGrade(
          activeQuestionIdRef.current,
          targetQuestionId,
          gradeRequestIdRef.current,
          reqId,
        )
      ) {
        return;
      }
      setGradeStateByQuestion((prev) => recordGradeSuccess(prev, targetQuestionId, response));
      setGradeRevealSeq((seq) => seq + 1);
      const currentDraft =
        latestDraftRef.current.questionId === targetQuestionId ? latestDraftRef.current : draft;
      onUpdateDraft({
        ...currentDraft,
        updatedAt: Date.now(),
        lastGradePassed: response.passed,
        lastGradeStatus: response.passed
          ? 'passed'
          : response.status === 'sql_error'
            ? 'sql_error'
            : response.status === 'timeout'
              ? 'timeout'
              : 'incorrect',
        lastGradedAt: Date.now(),
      });
      onGradedSqlAttempt?.(gradedQuestion, submittedSql, response);
    } catch (err) {
      if (
        !shouldCommitAsyncGrade(
          activeQuestionIdRef.current,
          targetQuestionId,
          gradeRequestIdRef.current,
          reqId,
        )
      ) {
        return;
      }
      if (err instanceof SqlLabApiError) {
        if (['RUNTIME_CONFIG_UNAVAILABLE', 'RUNTIME_CONFIG_INVALID', 'RUNNER_IDENTITY_MISMATCH'].includes(err.code)) {
          setRunnerErrorMessage(err.message);
          syncRunnerState('runtime_error');
        } else if (err.code === 'BACKEND_OFFLINE') {
          syncRunnerState('offline');
        } else if (err.code === 'MYSQL_UNAVAILABLE' || err.code === 'MYSQL_SANDBOX_NOT_INITIALIZED') {
          syncRunnerState('mysql_unavailable');
        }
        setGradeStateByQuestion((prev) => recordGradeError(prev, targetQuestionId, err.message));
      } else {
        setGradeStateByQuestion((prev) =>
          recordGradeError(prev, targetQuestionId, 'Lỗi hệ thống chấm bài khi kết nối tới SQL Runner.'),
        );
      }
      setGradeRevealSeq((seq) => seq + 1);
    } finally {
      if (gradeRequestIdRef.current === reqId) {
        setIsGrading(false);
      }
    }
  };

  const handleCloseGradePanel = (viaKeyboard: boolean) => {
    const scrollEl = rightScrollRef.current;
    const editorEl = editorShellRef.current;
    const panelEl = gradePanelRef.current;
    const removedHeight = panelEl ? panelEl.getBoundingClientRect().height : 0;
    const prevScrollTop = scrollEl ? scrollEl.scrollTop : 0;
    const shouldRestoreEditorView = Boolean(
      scrollEl &&
        editorEl &&
        prevScrollTop > 0 &&
        (getComputedStyle(scrollEl).overflowY === 'auto' ||
          getComputedStyle(scrollEl).overflowY === 'scroll') &&
        editorEl.getBoundingClientRect().top < scrollEl.getBoundingClientRect().top,
    );
    setGradeStateByQuestion((prev) => setGradePanelMode(prev, question.id, 'closed'));
    requestAnimationFrame(() => {
      if (shouldRestoreEditorView && rightScrollRef.current) {
        const nextTop = !execResult
          ? 0
          : Math.max(0, prevScrollTop - (removedHeight > 0 ? removedHeight + 12 : 0));
        rightScrollRef.current.scrollTop = nextTop;
      }
      if (viaKeyboard) {
        reopenGradeBtnRef.current?.focus({ preventScroll: true });
      }
    });
  };

  const handleReopenGradePanel = (viaKeyboard: boolean) => {
    if (!activeGrade.hasStoredOutcome) return;
    pendingFocusAfterRevealRef.current = viaKeyboard;
    setRightTab('execution');
    setGradeStateByQuestion((prev) => setGradePanelMode(prev, question.id, 'expanded'));
    setGradeRevealSeq((seq) => seq + 1);
  };

  const handleToggleGradePanelCollapse = () => {
    setGradeStateByQuestion((prev) => toggleGradePanelCollapse(prev, question.id));
  };

  const handleResetSandbox = async () => {
    if (!sandbox) return;
    const client = clientRef.current!;
    setIsResetting(true);
    setStatusNotice(null);
    try {
      const res = await client.resetSandbox(sandbox.sandboxId, sandbox.sandboxToken);
      setExecResult(null);
      await refreshLiveSchema(sandbox);
      setStatusNotice({
        tone: 'success',
        text: `Reset sandbox thành công · ${res.message}`,
      });
    } catch (err) {
      if (err instanceof SqlLabApiError) {
        if (err.code === 'BACKEND_OFFLINE') syncRunnerState('offline');
        setStatusNotice({ tone: 'warning', text: err.message });
      } else {
        setStatusNotice({ tone: 'error', text: 'Không thể reset sandbox.' });
      }
    } finally {
      setIsResetting(false);
    }
  };

  const handleDestroySandbox = async () => {
    if (!sandbox) return;
    const client = clientRef.current!;
    const oldSbx = sandbox;
    activeSandboxIdRef.current = null;
    setSandbox(null);
    setLiveSchema(null);
    setLiveSchemaSandboxId(null);
    setExecResult(null);
    try {
      await client.deleteSandbox(oldSbx.sandboxId, oldSbx.sandboxToken);
    } catch {
      // ignore if already gone
    }
    setStatusNotice({ tone: 'info', text: 'Đã đóng và dọn dẹp sandbox hiện tại.' });
  };

  const patchDraft = (patch: Partial<SqlDraft>) => {
    onUpdateDraft({
      ...draft,
      ...patch,
      updatedAt: Date.now(),
    });
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      patchDraft({
        code: content,
        uploadedFileName: file.name,
      });
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  const toggleRubric = (rubricId: string) => {
    const exists = draft.checkedRubricIds.includes(rubricId);
    const next = exists
      ? draft.checkedRubricIds.filter((id) => id !== rubricId)
      : [...draft.checkedRubricIds, rubricId];
    patchDraft({ checkedRubricIds: next });
  };

  const matchesKindFilter = useCallback(
    (q: SqlDemoQuestion, kind: typeof kindFilter) => {
      if (kind === 'all') return true;
      const sec = q.section ?? '';
      const topics = q.topicIds ?? [];
      if (kind === 'SELECT') return q.gradingMode === 'result_set' || sec.startsWith('Lab 2') || sec === 'Lab 3.a' || sec === 'Lab 3.b';
      if (kind === 'DDL_DML') return topics.some((t) => ['create-table', 'insert-into', 'update', 'delete'].includes(t));
      if (kind === 'CONSTRAINT') return sec === 'Lab 3.c' || topics.some((t) => ['check-constraint', 'alter-table', 'unique-index'].includes(t));
      if (kind === 'VIEW') return sec === 'Lab 3.d' || topics.includes('create-view');
      if (kind === 'PROCEDURE') return sec === 'Lab 4.a' || topics.includes('stored-procedure');
      if (kind === 'TRIGGER') return sec === 'Lab 4.b' || topics.includes('trigger');
      return true;
    },
    [],
  );

  const visibleExamQuestions = useMemo(() => {
    return examQuestions.filter((q) => {
      if (roadmapIdSet) {
        return matchesKindFilter(q, kindFilter);
      }
      const groupOk =
        activeExamSet.id !== 'qlbongda-lab2-3' ||
        labGroupFilter === 'all' ||
        (q.section ?? '').startsWith(labGroupFilter);
      return groupOk && matchesKindFilter(q, kindFilter);
    });
  }, [activeExamSet.id, examQuestions, labGroupFilter, kindFilter, matchesKindFilter, roadmapIdSet]);

  const navItems = visibleExamQuestions.map((q) => {
    const d = drafts[q.id];
    const status = d?.lastGradePassed
      ? ('correct' as const)
      : d?.lastGradeStatus === 'incorrect' || d?.lastGradeStatus === 'sql_error'
        ? ('incorrect' as const)
        : d?.code.trim()
          ? ('in_progress' as const)
          : undefined;
    return {
      id: q.id,
      shortLabel: q.source.questionNumber ?? q.section ?? `Q${q.questionDelimiterIndex}`,
      title: q.title,
      status,
      bookmarked: Boolean(d?.bookmarked),
    };
  });

  const statusBadge = useMemo(() => {
    if (isGrading) {
      return <StatusIndicator tone="info" label="Đang chấm bài..." />;
    }
    if (isRunning) {
      return <StatusIndicator tone="info" label="Query running..." />;
    }
    if (runnerState === 'checking') {
      return <StatusIndicator tone="neutral" label="Đang kiểm tra SQL Runner..." />;
    }
    if (runnerState === 'offline') {
      return <StatusIndicator tone="warning" label="Backend offline (GK2 vẫn hoạt động bình thường)" />;
    }
    if (runnerState === 'runtime_error') {
      return <StatusIndicator tone="error" label="Lỗi cấu hình/danh tính SQL Runner" />;
    }
    if (runnerState === 'mysql_unavailable') {
      return <StatusIndicator tone="error" label="Backend online · MySQL unavailable" />;
    }
    if (sandbox) {
      return <StatusIndicator tone="success" label={`Sandbox ready · ${sandbox.sandboxId}`} />;
    }
    return (
      <StatusIndicator
        tone="info"
        label={`Backend online · MySQL ${healthInfo?.mysqlVersion ?? '8.4'}`}
      />
    );
  }, [healthInfo?.mysqlVersion, isGrading, isRunning, runnerState, sandbox]);

  const activeLiveTable =
    liveSchema?.tables.find((t) => t.name === selectedTableName) ?? liveSchema?.tables[0] ?? null;

  const fallbackTable =
    question.schema.find((t) => t.name === selectedTableName) ?? question.schema[0];

  const filtersBar = (
    <div className="practice-filter-bar" role="region" aria-label="Bộ lọc bài tập SQL Lab">
      <div className="practice-filter-top">
        {examSets.length > 1 && (
          <div className="practice-mode-pills" role="group" aria-label="Lọc loại đề thi SQL">
            {(
              [
                { id: 'all', label: 'Tất cả' },
                { id: 'final', label: 'Đề thi cuối kỳ' },
                { id: 'midterm', label: 'Đề thi giữa kỳ' },
                { id: 'sample', label: 'Đề mẫu' },
                { id: 'lab', label: 'Bài tập Lab' },
              ] as const
            ).map((cat) => (
              <button
                key={cat.id}
                type="button"
                className={`library-filter-pill ${examCategoryFilter === cat.id ? 'library-filter-pill--active' : ''}`.trim()}
                onClick={() => {
                  setExamCategoryFilter(cat.id);
                  setKindFilter('all');
                  const firstMatch = examSets.find(
                    (s) =>
                      (cat.id === 'all' || s.examType === cat.id) &&
                      (semesterFilter === 'all' || s.semester === semesterFilter),
                  );
                  if (firstMatch && firstMatch.id !== activeExamSet.id && firstMatch.questions[0]) {
                    setLabGroupFilter('all');
                    onSelectQuestion(firstMatch.questions[0].id);
                  }
                }}
              >
                {cat.label}
              </button>
            ))}
          </div>
        )}

        <div className="practice-filter-controls">
          {examSets.length > 1 && (
            <div className="practice-filter-search">
              <Select
                id="sql-exam-set-select"
                value={filteredExamSets.some((s) => s.id === activeExamSet.id) ? activeExamSet.id : filteredExamSets[0]?.id ?? activeExamSet.id}
                onChange={(e) => {
                  setLabGroupFilter('all');
                  const nextSet = examSets.find((s) => s.id === e.target.value);
                  if (nextSet?.questions[0]) {
                    onSelectQuestion(nextSet.questions[0].id);
                  }
                }}
                options={filteredExamSets.map((s) => ({
                  value: s.id,
                  label: s.title,
                }))}
              />
            </div>
          )}
          <Button
            variant={filtersExpanded ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => setFiltersExpanded((v) => !v)}
          >
            <Filter size={14} />
            <span>Bộ lọc ({visibleExamQuestions.length})</span>
          </Button>
        </div>
      </div>

      {filtersExpanded && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
          {examSets.length > 1 && (
            <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'center' }} role="group" aria-label="Lọc học kỳ">
              <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>Học kỳ:</span>
              {(['all', '20261', '20252', '20251', '20242', '20212', '20211', '20202'] as const).map((sem) => (
                <button
                  key={sem}
                  type="button"
                  className={`library-filter-pill ${semesterFilter === sem ? 'library-filter-pill--active' : ''}`.trim()}
                  onClick={() => {
                    setSemesterFilter(sem);
                    const firstMatch = examSets.find(
                      (s) =>
                        (examCategoryFilter === 'all' || s.examType === examCategoryFilter) &&
                        (sem === 'all' || s.semester === sem),
                    );
                    if (firstMatch && firstMatch.id !== activeExamSet.id && firstMatch.questions[0]) {
                      setLabGroupFilter('all');
                      onSelectQuestion(firstMatch.questions[0].id);
                    }
                  }}
                >
                  {sem === 'all' ? 'Mọi kỳ' : sem}
                </button>
              ))}
            </div>
          )}

          {activeExamSet.id === 'qlbongda-lab2-3' && (
            <div
              role="group"
              aria-label="Lọc nhóm bài tập QLBongDa theo Lab"
              style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'center' }}
            >
              <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>Nhóm Lab:</span>
              {(
                [
                  { id: 'all', label: `Tất cả (${examQuestions.length})` },
                  {
                    id: 'Lab 2',
                    label: `Lab 2 (${examQuestions.filter((q) => (q.section ?? '').startsWith('Lab 2')).length})`,
                  },
                  {
                    id: 'Lab 3',
                    label: `Lab 3 (${examQuestions.filter((q) => (q.section ?? '').startsWith('Lab 3')).length})`,
                  },
                  {
                    id: 'Lab 4',
                    label: `Lab 4 (${examQuestions.filter((q) => (q.section ?? '').startsWith('Lab 4')).length})`,
                  },
                ] as const
              ).map((grp) => (
                <button
                  key={grp.id}
                  type="button"
                  className={`library-filter-pill ${labGroupFilter === grp.id ? 'library-filter-pill--active' : ''}`.trim()}
                  onClick={() => {
                    setLabGroupFilter(grp.id);
                    const firstMatch = examQuestions.find((q) => {
                      const groupOk = grp.id === 'all' || (q.section ?? '').startsWith(grp.id);
                      return groupOk && matchesKindFilter(q, kindFilter);
                    });
                    if (
                      firstMatch &&
                      grp.id !== 'all' &&
                      !(question.section ?? '').startsWith(grp.id)
                    ) {
                      onSelectQuestion(firstMatch.id);
                    }
                  }}
                >
                  {grp.label}
                </button>
              ))}
            </div>
          )}

          <div
            role="group"
            aria-label="Lọc dạng bài SQL"
            style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'center' }}
          >
            <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>Dạng bài:</span>
            {(
              [
                { id: 'all', label: 'Mọi dạng' },
                { id: 'SELECT', label: 'SELECT' },
                { id: 'DDL_DML', label: 'DDL / DML' },
                { id: 'CONSTRAINT', label: 'CONSTRAINT' },
                { id: 'VIEW', label: 'VIEW' },
                { id: 'PROCEDURE', label: 'PROCEDURE' },
                { id: 'TRIGGER', label: 'TRIGGER' },
              ] as const
            ).map((k) => {
              const count = examQuestions.filter(
                (q) =>
                  (activeExamSet.id !== 'qlbongda-lab2-3' ||
                    labGroupFilter === 'all' ||
                    (q.section ?? '').startsWith(labGroupFilter)) &&
                  matchesKindFilter(q, k.id),
              ).length;
              if (k.id !== 'all' && count === 0) return null;
              return (
                <button
                  key={k.id}
                  type="button"
                  className={`library-filter-pill ${kindFilter === k.id ? 'library-filter-pill--active' : ''}`.trim()}
                  onClick={() => {
                    setKindFilter(k.id);
                    const firstMatch = examQuestions.find((q) => {
                      const groupOk =
                        activeExamSet.id !== 'qlbongda-lab2-3' ||
                        labGroupFilter === 'all' ||
                        (q.section ?? '').startsWith(labGroupFilter);
                      return groupOk && matchesKindFilter(q, k.id);
                    });
                    if (firstMatch && k.id !== 'all' && !matchesKindFilter(question, k.id)) {
                      onSelectQuestion(firstMatch.id);
                    }
                  }}
                >
                  {k.id === 'all' ? k.label : `${k.label} (${count})`}
                </button>
              );
            })}
          </div>

          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
            {activeExamSet.semester && (
              <StatusIndicator tone="info" label={`Kỳ ${activeExamSet.semester}`} dot={false} />
            )}
            {activeExamSet.examCode && (
              <StatusIndicator tone="info" label={activeExamSet.examCode} dot={false} />
            )}
            {activeExamSet.schemaLabel && (
              <StatusIndicator tone="neutral" label={activeExamSet.schemaLabel} dot={false} />
            )}
            {activeExamSet.durationMinutes !== null && (
              <StatusIndicator tone="neutral" label={`${activeExamSet.durationMinutes} phút`} dot={false} />
            )}
            {activeExamSet.totalPoints !== null && (
              <StatusIndicator tone="neutral" label={`Thang ${activeExamSet.totalPoints} điểm`} dot={false} />
            )}
            <StatusIndicator
              tone={activeExamSet.dataProvenance === 'synthetic' ? 'warning' : 'success'}
              label={activeExamSet.dataProvenance === 'synthetic' ? 'Dữ liệu mô phỏng (Synthetic)' : 'Dữ liệu gốc'}
              dot={false}
            />
            <StatusIndicator tone="neutral" label={activeExamSet.originalExamRule} dot={false} />
            <StatusIndicator tone="info" label="Luyện tập: Open-book" dot={false} />
          </div>
        </div>
      )}
    </div>
  );

  const leftPane = (
    <div className="workspace-pane workspace-pane-narrow">
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
        <OriginalSourcePanel
          key={question.id}
          source={question.source}
          discrepancyNote={question.discrepancyNote}
          mode="practice"
        />
        {!canAutoGrade && (
          <StatusIndicator tone="warning" label="Self-Check (chưa chấm tự động)" dot={false} />
        )}
        <StatusIndicator
          tone="neutral"
          label={
            liveSchema && !isDatasetMismatch
              ? `MySQL ${healthInfo?.mysqlVersion ?? '8.4'} · Live Sandbox${question.points !== undefined ? ` · ${question.points}đ` : ''}`
              : `MySQL ${question.mysqlVersion} · ${question.gradingMode}${question.points !== undefined ? ` · ${question.points}đ` : ''}`
          }
          dot={false}
        />
      </div>

      <div>
        <h2>
          {question.section
            ? question.title
            : `Question ${question.questionDelimiterIndex}: ${question.title}`}
        </h2>
      </div>

      <MathText text={question.prompt} />

      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '0.5rem',
          padding: '0.65rem 0.75rem',
          borderRadius: 'var(--radius-sm)',
          border: '1px solid var(--border-default)',
          backgroundColor: 'var(--bg-surface)',
        }}
      >
        <ProgressiveHints
          key={JSON.stringify([activeExamSet?.id, question.id])}
          sqlMode
          hints={question.hints}
          revealedLevel={revealedHintLevel}
          collapsed={collapsedHints}
          onRevealNext={() => setRevealedHintLevel((level) => level === 0 ? 1 : level === 1 ? 2 : 3)}
          onToggleCollapse={(level) => setCollapsedHints((previous) => ({
            ...previous,
            [level]: !previous[level],
          }))}
        />

        {question.openBookGuide && (
          <details key={JSON.stringify(["guide", activeExamSet?.id, question.id])} style={{ marginTop: '0.2rem' }}>
            <summary
              style={{
                cursor: 'pointer',
                fontSize: 'var(--text-xs)',
                fontWeight: 600,
                color: 'var(--text-primary)',
              }}
            >
              Hướng dẫn Open-book
            </summary>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', marginTop: '0.55rem', fontSize: 'var(--text-xs)' }}>
              <div>
                <strong>Nhận diện dạng bài:</strong>{' '}
                <MathText text={question.openBookGuide.patternSummary} />
              </div>

              {question.openBookGuide.patternIds.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                  <strong>Mẫu SQL cần nhớ:</strong>
                  {question.openBookGuide.patternIds.map((pid) => {
                    const pat = SQL_PATTERNS_BY_ID[pid];
                    if (!pat) return null;
                    return (
                      <div
                        key={pid}
                        style={{
                          padding: '0.45rem 0.6rem',
                          borderRadius: 'var(--radius-sm)',
                          border: '1px solid var(--border-default)',
                          backgroundColor: 'var(--bg-code)',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.4rem', marginBottom: '0.2rem' }}>
                          <span style={{ fontWeight: 600 }}>{pat.name}</span>
                          {onOpenSqlPattern && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => onOpenSqlPattern(pid)}
                            >
                              <ExternalLink size={12} />
                              <span>Thư viện SQL</span>
                            </Button>
                          )}
                        </div>
                        <pre className="font-mono" style={{ margin: 0, whiteSpace: 'pre-wrap', lineHeight: 1.45 }}>
                          <SqlHighlighted value={pat.template} />
                        </pre>
                      </div>
                    );
                  })}
                </div>
              )}

              <div>
                <strong>Hướng giải từng bước:</strong>
                <ol style={{ margin: '0.25rem 0 0 1.2rem', padding: 0, display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
                  {question.openBookGuide.stepByStep.map((step, idx) => (
                    <li key={idx}>
                      <MathText text={step} />
                    </li>
                  ))}
                </ol>
              </div>

              <div>
                <strong>Lỗi thường gặp:</strong>
                <ul style={{ margin: '0.25rem 0 0 1.2rem', padding: 0, display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
                  {question.openBookGuide.commonMistakes.map((err, idx) => (
                    <li key={idx}>
                      <MathText text={err} />
                    </li>
                  ))}
                </ul>
              </div>

              <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap', alignItems: 'center' }}>
                <strong>Từ khóa tra cứu:</strong>
                {question.openBookGuide.lookupKeywords.map((kw) => (
                  <span
                    key={kw}
                    className="font-mono"
                    style={{
                      padding: '0.1rem 0.4rem',
                      borderRadius: 'var(--radius-sm)',
                      border: '1px solid var(--border-default)',
                      backgroundColor: 'var(--bg-code)',
                    }}
                  >
                    {kw}
                  </span>
                ))}
              </div>
            </div>
          </details>
        )}
      </div>

      {liveSchema && !isDatasetMismatch && (
        <FeedbackMessage tone="info">
          <strong>
            {liveSchema.isTestFixture ? 'Test Fixture (Dữ liệu tự tạo)' : `Live MySQL 8.4 Sandbox · ${liveSchema.datasetName}`}
          </strong>{' '}
          — Đang kết nối trực tiếp tới sandbox cô lập{' '}
          <span className="font-mono">{liveSchema.sandboxId}</span>. Mọi thao tác DDL/DML chỉ tác
          động trong sandbox này và có thể khôi phục bằng nút <strong>Reset dataset</strong>.
        </FeedbackMessage>
      )}

      {ORIGINAL_DATASET_WARNINGS[targetDatasetId] && (
        <FeedbackMessage tone="warning">{ORIGINAL_DATASET_WARNINGS[targetDatasetId]}</FeedbackMessage>
      )}

      <section aria-label="Trình khám phá lược đồ">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: '0.55rem',
            gap: '0.5rem',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontWeight: 600, fontSize: 'var(--text-sm)' }}>
            <Database size={15} />
            <span>
              {liveSchema
                ? `Schema Explorer (Live MySQL · ${liveSchema.tables.length} bảng/view)`
                : `Schema Explorer · ${question.datasetName}`}
            </span>
          </div>
          <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
            {(liveSchema ? liveSchema.tables : question.schema).map((tbl) => (
              <Button
                key={tbl.name}
                variant={
                  tbl.name === (liveSchema ? activeLiveTable?.name : fallbackTable?.name)
                    ? 'primary'
                    : 'secondary'
                }
                size="sm"
                onClick={() => setSelectedTableName(tbl.name)}
              >
                <Table2 size={13} />
                <span className="font-mono">{tbl.name}</span>
              </Button>
            ))}
          </div>
        </div>

        {liveSchema && !isDatasetMismatch && activeLiveTable ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            <div className="data-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Cột</th>
                    <th>Kiểu dữ liệu</th>
                    <th>Khóa / Ràng buộc</th>
                  </tr>
                </thead>
                <tbody>
                  {activeLiveTable.columns.map((col) => (
                    <tr key={col.name}>
                      <td className="font-mono" style={{ fontWeight: 500 }}>
                        {col.name}
                      </td>
                      <td className="font-mono" style={{ color: 'var(--text-secondary)' }}>
                        {col.columnType}
                        {col.nullable ? ' NULL' : ' NOT NULL'}
                      </td>
                      <td className="font-mono" style={{ fontSize: 'var(--text-xs)' }}>
                        {col.columnKey ? (
                          <StatusIndicator
                            tone={col.columnKey === 'PRI' ? 'info' : 'neutral'}
                            label={
                              col.references
                                ? `${col.columnKey} → ${col.references}`
                                : col.columnKey
                            }
                            dot={false}
                          />
                        ) : col.references ? (
                          <StatusIndicator tone="neutral" label={`FK → ${col.references}`} dot={false} />
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div>
              <div className="section-label">
                Dữ liệu thực tế bảng {activeLiveTable.name} (
                {activeLiveTable.rowCount !== null
                  ? `${activeLiveTable.rowCount} dòng`
                  : 'chưa xác định số dòng'}
                )
              </div>
              <div className="data-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      {activeLiveTable.sampleColumns.map((col, idx) => (
                        <th key={`${col.name}-${idx}`} className="font-mono">
                          {col.name}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {activeLiveTable.sampleRows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={Math.max(1, activeLiveTable.sampleColumns.length)}
                          style={{ color: 'var(--text-secondary)', fontStyle: 'italic' }}
                        >
                          Bảng hiện tại chưa có dòng dữ liệu nào.
                        </td>
                      </tr>
                    ) : (
                      activeLiveTable.sampleRows.map((row, idx) => (
                        <tr key={idx}>
                          {row.map((cell, cIdx) => (
                            <td key={cIdx} className="font-mono">
                              <SqlResultCell value={cell} />
                            </td>
                          ))}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {(liveSchema.routines.length > 0 || liveSchema.triggers.length > 0) && (
              <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                {liveSchema.routines.length > 0 && (
                  <div>
                    Routines:{' '}
                    <span className="font-mono">
                      {liveSchema.routines.map((r) => `${r.type} ${r.name}`).join(', ')}
                    </span>
                  </div>
                )}
                {liveSchema.triggers.length > 0 && (
                  <div>
                    Triggers:{' '}
                    <span className="font-mono">
                      {liveSchema.triggers.map((t) => `${t.name} (${t.timing} ${t.event} ON ${t.table})`).join(', ')}
                    </span>
                  </div>
                )}
              </div>
            )}

            {question.gradingMode === 'state' && fallbackTable && fallbackTable.sampleRows.length > 0 && (
              <div>
                <div className="section-label">
                  Dữ liệu mẫu của đề bài — {fallbackTable.name} ({fallbackTable.sampleRows.length} bản ghi)
                </div>
                <div className="data-table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        {fallbackTable.columns.map((col) => (
                          <th key={col.name} className="font-mono">
                            {col.name}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {fallbackTable.sampleRows.map((row, idx) => (
                        <tr key={idx}>
                          {fallbackTable.columns.map((col) => (
                            <td key={col.name} className="font-mono">
                              {row[col.name] === null || row[col.name] === undefined ? (
                                <span className="sql-null-pill">NULL</span>
                              ) : (
                                String(row[col.name])
                              )}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        ) : (
          fallbackTable ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              <div className="data-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Cột</th>
                      <th>Kiểu dữ liệu</th>
                      <th>Khóa / Tham chiếu</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fallbackTable.columns.map((col) => (
                      <tr key={col.name}>
                        <td className="font-mono" style={{ fontWeight: 500 }}>
                          {col.name}
                        </td>
                        <td className="font-mono" style={{ color: 'var(--text-secondary)' }}>
                          {col.type}
                        </td>
                        <td className="font-mono" style={{ fontSize: 'var(--text-xs)' }}>
                          {col.key ? (
                            <StatusIndicator
                              tone={col.key === 'PK' ? 'info' : 'neutral'}
                              label={col.references ? `${col.key} → ${col.references}` : col.key}
                              dot={false}
                            />
                          ) : (
                            '—'
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {fallbackTable.sampleRows.length > 0 && (
                <div>
                  <div className="section-label">Dữ liệu mẫu bảng {fallbackTable.name}</div>
                  <div className="data-table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          {fallbackTable.columns.map((col) => (
                            <th key={col.name} className="font-mono">
                              {col.name}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {fallbackTable.sampleRows.map((row, idx) => (
                          <tr key={idx}>
                            {fallbackTable.columns.map((col) => (
                              <td key={col.name} className="font-mono">
                                {String(row[col.name] ?? 'NULL')}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <FeedbackMessage tone="info">
              Trạng thái khởi tạo của câu này là <strong>schema trống</strong> (chưa có bảng nào).
              Hãy viết các lệnh <code className="font-mono">CREATE TABLE</code> rồi nhấn{' '}
              <strong>Run SQL</strong>, sau đó Schema Explorer sẽ hiển thị các bảng vừa tạo.
            </FeedbackMessage>
          )
        )}
      </section>
    </div>
  );

  const visibleIndex = visibleExamQuestions.findIndex((q) => q.id === question.id);
  const selectVisibleSqlQuestion = (nextIndex: number) => {
    const nextQ = visibleExamQuestions[nextIndex];
    if (!nextQ) return;
    onSelectQuestion(nextQ.id);
    if (!liveSchema && nextQ.schema[0]) {
      setSelectedTableName(nextQ.schema[0].name);
    }
  };

  const rightPane = (
    <AnswerPaneFrame
      scrollRef={rightScrollRef}
      ariaLabel="Bài làm SQL"
      toolbar={
        <WorkspaceActionToolbar
          title="Bài làm SQL"
          statusBadge={statusBadge}
          statusSlotExtra={
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void checkHealth(true)}
              title="Kiểm tra lại cấu hình runtime và trạng thái local SQL Runner"
            >
              <RefreshCw size={13} />
            </Button>
          }
          currentIndex={visibleIndex}
          totalCount={visibleExamQuestions.length}
          onPrev={() => {
            if (visibleIndex > 0) selectVisibleSqlQuestion(visibleIndex - 1);
          }}
          onNext={() => {
            if (visibleIndex >= 0 && visibleIndex < visibleExamQuestions.length - 1) {
              selectVisibleSqlQuestion(visibleIndex + 1);
            }
          }}
          prevLabel="Câu trước"
          nextLabel="Câu sau"
          toggle={{
            variant: 'bookmark',
            active: Boolean(draft.bookmarked),
            label: 'Đánh dấu ôn lại',
            activeLabel: 'Đã đánh dấu ôn lại',
            onToggle: () => patchDraft({ bookmarked: !draft.bookmarked, bookmarkedUpdatedAt: Date.now() }),
          }}
          extraActions={
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={14} />
                <span>Nạp file .sql</span>
              </Button>
              <Button
                variant={sandbox ? 'secondary' : 'primary'}
                size="sm"
                disabled={runnerState !== 'online' || isProvisioning || isRunning || isResetting}
                onClick={() => void handleInitSandbox()}
              >
                <Database size={14} />
                <span>{isProvisioning ? 'Đang khởi tạo...' : 'Khởi tạo sandbox'}</span>
              </Button>
              {canAutoGrade && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={runnerState !== 'online' || isGrading || isRunning || isProvisioning || isResetting || !draft.code.trim()}
                  onClick={() => void handleGradeSql()}
                >
                  <CheckCircle2 size={14} />
                  <span>{isGrading ? 'Đang chấm...' : 'Chấm bài'}</span>
                </Button>
              )}
              {!isGrading && activeGrade.canReopen && (() => {
                const reopenMeta = activeGrade.result
                  ? getGradeVerdictMeta(activeGrade.result.status)
                  : { label: 'Lỗi hệ thống chấm', tone: 'error' as const };
                const reopenTitle = activeGrade.result
                  ? `Mở lại kết quả chấm bài gần nhất: ${reopenMeta.label} (${activeGrade.result.passedTestCases}/${activeGrade.result.totalTestCases} test case · ${activeGrade.result.earnedPoints}/${activeGrade.result.maxPoints} điểm)`
                  : 'Mở lại thông báo lỗi chấm bài gần nhất';
                return (
                  <button
                    ref={reopenGradeBtnRef}
                    type="button"
                    className={`ui-btn ui-btn--secondary ui-btn--sm sql-grade-reopen-btn sql-grade-reopen-btn--${reopenMeta.tone}`}
                    onClick={(e) => handleReopenGradePanel(e.detail === 0)}
                    title={reopenTitle}
                  >
                    <span className="ui-status-dot" aria-hidden="true" />
                    <span>Xem kết quả chấm bài</span>
                  </button>
                );
              })()}
              <Button
                variant="secondary"
                size="sm"
                disabled={!sandbox || runnerState !== 'online' || isResetting || isProvisioning}
                onClick={() => void handleResetSandbox()}
              >
                <RotateCcw size={14} />
                <span>{isResetting ? 'Đang reset...' : 'Reset dataset'}</span>
              </Button>
              {sandbox && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={isResetting || isProvisioning}
                  onClick={() => void handleDestroySandbox()}
                  aria-label="Đóng sandbox"
                  title="Đóng sandbox hiện tại"
                >
                  <Trash2 size={14} />
                </Button>
              )}
            </>
          }
          primaryAction={{
            label: isRunning ? 'Đang chạy...' : 'Run SQL',
            onClick: () => void handleRunSql(),
            disabled: !sandbox || isDatasetMismatch || runnerState !== 'online' || isRunning || isGrading || isProvisioning || isResetting,
            icon: <Play size={14} />,
          }}
        />
      }
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".sql,text/plain"
        onChange={handleFileUpload}
        style={{ display: 'none' }}
      />

      <div ref={editorShellRef} className="sql-editor-shell">
        <div className="sql-editor-bar">
          <span className="font-mono">
            MySQL 8.4 Sandbox Editor {sandbox ? `· ${sandbox.datasetId}` : '· Chế độ nháp'}
          </span>
          {draft.uploadedFileName && (
            <span className="font-mono" style={{ color: 'var(--accent-text)' }}>
              Đã nạp: {draft.uploadedFileName}
            </span>
          )}
        </div>
        <Suspense fallback={<div className="sql-monaco-editor-loading">Đang tải trình soạn thảo...</div>}>
        <SqlEditor
          value={draft.code}
          onChange={(code) => patchDraft({ code })}
          tables={editorTables}
          theme={editorTheme}
          schemaKey={`${targetDatasetId}:${sandbox?.datasetId === targetDatasetId && !isDatasetMismatch ? sandbox.sandboxId : question.id}`}
          onRun={() => void handleRunSql()}
          runDisabled={!sandbox || isDatasetMismatch || runnerState !== 'online' || isRunning || isGrading || isProvisioning || isResetting}
        />
        </Suspense>
      </div>

      {statusNotice && (
        <FeedbackMessage tone={statusNotice.tone}>{statusNotice.text}</FeedbackMessage>
      )}

      <Tabs
        ariaLabel="Kết quả và đối chiếu SQL"
        activeId={rightTab}
        onChange={setRightTab}
        items={[
          { id: 'execution', label: 'Kết quả MySQL' },
          { id: 'expected', label: activeExamSet.isTestFixture ? 'Kết quả mong đợi (Demo)' : 'Kết quả mong đợi' },
          { id: 'rubric', label: 'Tự kiểm tra & Mẫu' },
        ]}
      />

      {rightTab === 'execution' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          {isDatasetMismatch && sandbox && (
            <FeedbackMessage tone="warning">
              <strong>Dataset sandbox chưa khớp với câu hỏi hiện tại.</strong> Sandbox đang mở là{' '}
              <span className="font-mono">{sandbox.datasetName}</span>, trong khi câu{' '}
              <strong>{question.section ?? `Q${question.questionDelimiterIndex}`}</strong> yêu cầu{' '}
              <span className="font-mono">{question.datasetName}</span>. Bản nháp SQL của bạn vẫn được
              giữ nguyên — hãy nhấn <strong>Khởi tạo sandbox</strong> để chuyển sang đúng trạng thái dữ liệu.
            </FeedbackMessage>
          )}
          {runnerState === 'runtime_error' && (
            <FeedbackMessage tone="error">
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                <div>
                  <strong>Lỗi runtime SQL Runner.</strong>{' '}
                  {runnerErrorMessage ??
                    'Không xác minh được cấu hình / danh tính SQL Runner cho phiên DB Studio hiện tại.'}
                </div>
                <div>
                  <Button size="sm" variant="secondary" onClick={() => void checkHealth(true)}>
                    <RefreshCw size={13} /> Thử kết nối lại
                  </Button>
                </div>
              </div>
            </FeedbackMessage>
          )}
          {runnerState === 'offline' && (
            <FeedbackMessage tone="warning">
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                <div>
                  <strong>Backend offline.</strong>{' '}
                  {resolveSqlRunnerBaseUrl() ? (
                    <>
                      Chưa kết nối được tới local SQL Runner tại{' '}
                      <span className="font-mono">{resolveSqlRunnerBaseUrl().replace(/^https?:\/\//, '')}</span>.
                    </>
                  ) : (
                    <>Chưa nhận được URL SQL Runner từ cấu hình runtime.</>
                  )}{' '}
                  Toàn bộ phần lý thuyết GK2 Chương 4 vẫn hoạt động bình thường.{' '}
                  {import.meta.env.PROD ? (
                    <>Hãy kiểm tra cửa sổ launcher START-DB-STUDIO đang chạy rồi bấm kiểm tra lại.</>
                  ) : (
                    <>
                      Để chạy SQL thật trong môi trường phát triển, khởi động bằng lệnh{' '}
                      <code className="font-mono">npm run mysql:start &amp;&amp; npm run server</code>.
                    </>
                  )}
                </div>
                <div>
                  <Button size="sm" variant="secondary" onClick={() => void checkHealth(true)}>
                    <RefreshCw size={13} /> Kiểm tra lại kết nối
                  </Button>
                </div>
              </div>
            </FeedbackMessage>
          )}

          {runnerState === 'mysql_unavailable' && (
            <FeedbackMessage tone="error">
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                <div>
                  <strong>MySQL unavailable.</strong> SQL Runner đang chạy nhưng instance MySQL 8.4 riêng chưa sẵn sàng.{' '}
                  {import.meta.env.PROD
                    ? 'Hãy kiểm tra log khởi động MySQL trong cửa sổ START-DB-STUDIO.'
                    : <>Hãy chạy <code className="font-mono">npm run mysql:start</code>.</>}
                </div>
                <div>
                  <Button size="sm" variant="secondary" onClick={() => void checkHealth(true)}>
                    <RefreshCw size={13} /> Kiểm tra lại MySQL
                  </Button>
                </div>
              </div>
            </FeedbackMessage>
          )}

          {runnerState === 'online' && !sandbox && !statusNotice && (
            <FeedbackMessage tone="info">
              Backend và MySQL 8.4 đã sẵn sàng. Nhấn <strong>Khởi tạo sandbox</strong> để tạo phiên
              dữ liệu cô lập (<span className="font-mono">{question.datasetName}</span>) và chạy
              truy vấn thật.
            </FeedbackMessage>
          )}

          {isGrading && (
            <FeedbackMessage tone="info">
              <strong>Đang chấm bài...</strong> Hệ thống đang chạy bài làm của bạn trên các bộ dữ liệu kiểm thử độc lập (không làm thay đổi sandbox luyện tập).
            </FeedbackMessage>
          )}

          {!isGrading && activeGrade.isPanelVisible && (() => {
            const currentResult = activeGrade.result;
            const currentError = activeGrade.error;
            const meta = currentResult
              ? getGradeVerdictMeta(currentResult.status)
              : { label: 'Lỗi hệ thống chấm', tone: 'error' as const };
            const VerdictIcon =
              meta.tone === 'success'
                ? CheckCircle2
                : meta.tone === 'warning'
                  ? AlertTriangle
                  : AlertCircle;
            const isCollapsed = activeGrade.isCollapsed;
            return (
              <section
                ref={gradePanelRef}
                className={`sql-grade-panel ${isCollapsed ? 'sql-grade-panel--collapsed' : ''}`.trim()}
                aria-label="Kết quả chấm bài"
                data-grade-panel-state={activeGrade.panelMode}
              >
                <div className={`sql-grade-panel__header sql-grade-panel__header--${meta.tone}`} role="status">
                  <div className="sql-grade-panel__summary">
                    <VerdictIcon size={16} style={{ flexShrink: 0 }} aria-hidden="true" />
                    <strong>{meta.label}</strong>
                    {currentResult && (
                      <span className="sql-grade-panel__score font-mono">
                        Đạt {currentResult.passedTestCases}/{currentResult.totalTestCases} test case ·{' '}
                        {currentResult.earnedPoints}/{currentResult.maxPoints} điểm
                      </span>
                    )}
                  </div>
                  <div className="sql-grade-panel__actions">
                    <button
                      ref={collapseGradeBtnRef}
                      type="button"
                      className="sql-grade-panel__action-btn"
                      aria-expanded={!isCollapsed}
                      aria-controls={gradePanelBodyId}
                      aria-label={isCollapsed ? 'Mở rộng kết quả chấm bài' : 'Thu gọn kết quả chấm bài'}
                      onClick={handleToggleGradePanelCollapse}
                    >
                      {isCollapsed ? (
                        <ChevronDown size={14} aria-hidden="true" />
                      ) : (
                        <ChevronUp size={14} aria-hidden="true" />
                      )}
                      <span>{isCollapsed ? 'Mở rộng' : 'Thu gọn'}</span>
                    </button>
                    <button
                      type="button"
                      className="sql-grade-panel__close-btn"
                      aria-label="Đóng kết quả chấm bài"
                      title="Đóng kết quả chấm bài (vẫn giữ bài làm và kết quả gần nhất)"
                      onClick={(e) => handleCloseGradePanel(e.detail === 0)}
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {!isCollapsed && (
                  <div id={gradePanelBodyId} className="sql-grade-panel__body">
                    {currentResult ? (
                      <>
                        <div className="sql-grade-panel__message">{currentResult.summaryMessage}</div>

                        <div className="sql-grade-panel__cases">
                          {currentResult.testCaseResults.map((tc) => (
                            <div key={tc.testCaseId} className="sql-grade-panel__case">
                              <div className="sql-grade-panel__case-head">
                                <StatusIndicator
                                  tone={tc.passed ? 'success' : tc.status === 'grader_error' ? 'warning' : 'error'}
                                  label={`${tc.label}${tc.passed ? ' · Đạt' : ' · Chưa đạt'}`}
                                  dot={true}
                                />
                                <span className="font-mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                                  {tc.durationMs} ms
                                </span>
                              </div>
                              <div className="sql-grade-panel__case-msg">{tc.message}</div>
                              {tc.diffSummary?.columnMismatch && (
                                <div className="sql-grade-panel__case-diff font-mono">
                                  Cột: {tc.diffSummary.columnMismatch}
                                </div>
                              )}
                              {tc.diffSummary?.rowMismatchHint && (
                                <div className="sql-grade-panel__case-diff font-mono">
                                  Dòng: {tc.diffSummary.rowMismatchHint}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>

                        {question.id === 'lab-ege-a1' && (
                          <FeedbackMessage tone="info">
                            <strong>Phạm vi chấm tự động (A.1):</strong> Hệ thống chỉ chấm cấu trúc 4 bảng, cột,
                            kiểu dữ liệu, khóa chính và khóa ngoại trong MySQL. Phần{' '}
                            <strong>sơ đồ quan hệ (ER/EER Diagram)</strong> chưa có trình biên tập trên SQL Lab
                            nên cần sinh viên tự kiểm tra ở tab <strong>Tự kiểm tra &amp; Mẫu</strong>.
                          </FeedbackMessage>
                        )}
                      </>
                    ) : (
                      <div className="sql-grade-panel__message">{currentError}</div>
                    )}
                  </div>
                )}
              </section>
            );
          })()}

          {isRunning && (
            <FeedbackMessage tone="info">
              <strong>Query running...</strong> Đang thực thi trên MySQL 8.4 sandbox (timeout bảo
              vệ tự động).
            </FeedbackMessage>
          )}

          {!isRunning && execResult && <SqlExecutionResults result={execResult} />}
        </div>
      )}

      {rightTab === 'expected' && (
        question.expectedPreview ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
            {question.expectedPreview.note && (
              <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                {question.expectedPreview.note}
              </div>
            )}
            <div className="data-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    {question.expectedPreview.columns.map((c) => (
                      <th key={c} className="font-mono">
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {question.expectedPreview.rows.map((row, rIdx) => (
                    <tr key={rIdx}>
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} className="font-mono">
                          {cell === null ? 'NULL' : String(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <FeedbackMessage tone="info">
            Câu hỏi này chưa có bảng kết quả mong đợi xem trước. Hãy nhấn <strong>Chấm bài</strong> để
            kiểm tra trực tiếp trên MySQL 8.4 hoặc mở tab <strong>Tự kiểm tra &amp; Mẫu</strong> để đối
            chiếu lời giải tham chiếu.
          </FeedbackMessage>
        )
      )}

      {rightTab === 'rubric' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          <div className="section-block">
            <div className="section-label">Tiêu chí tự kiểm tra (Static Self-Check)</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
              {question.selfCheckRubric.map((item) => {
                const checked = draft.checkedRubricIds.includes(item.id);
                return (
                  <label
                    key={item.id}
                    style={{ display: 'flex', alignItems: 'flex-start', gap: '0.55rem', cursor: 'pointer', fontSize: 'var(--text-sm)' }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleRubric(item.id)}
                      style={{ marginTop: 4 }}
                    />
                    <span>{item.criterion}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="section-block">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', marginBottom: '0.35rem' }}>
              <div className="section-label" style={{ margin: 0 }}>
                Lời giải tham chiếu MySQL 8.4 (chỉ mở khi cần đối chiếu)
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  if (showFullSolution) setShowFullSolution(false);
                  else setConfirmSolutionOpen(true);
                }}
              >
                {showFullSolution ? 'Ẩn lời giải' : 'Mở lời giải tham chiếu'}
              </Button>
            </div>
            {confirmSolutionOpen && (
              <FeedbackMessage tone="warning">
                <span>Bạn muốn mở lời giải tham chiếu?</span>
                <Button size="sm" variant="secondary" onClick={() => setConfirmSolutionOpen(false)}>
                  Chưa mở
                </Button>
                <Button size="sm" variant="primary" onClick={() => {
                  setConfirmSolutionOpen(false);
                  setShowFullSolution(true);
                }}>
                  Xác nhận mở lời giải
                </Button>
              </FeedbackMessage>
            )}
            {showFullSolution ? (
              <CodeExample
                code={question.referenceSolution}
                language="sql"
                dialectBadge="MySQL 8.4"
                compact
                wordWrap={reviewSqlWordWrap}
                onWordWrapChange={setReviewSqlWordWrap}
                expandTitle={`Lời giải tham chiếu — ${question.title}`}
              />
            ) : (
              <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                Lời giải đầy đủ đang được ẩn để bạn tự luyện tập với gợi ý và mẫu SQL Open-book. Nhấn{' '}
                <strong>Mở lời giải tham chiếu</strong> khi muốn đối chiếu.
              </div>
            )}
          </div>
        </div>
      )}
    </AnswerPaneFrame>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, width: '100%' }}>
      {roadmapScope && (
        <RoadmapScopeBanner
          scope={roadmapScope}
          filteredCount={visibleExamQuestions.length}
          onClear={() => onClearRoadmapScope?.()}
        />
      )}
      {filtersBar}
      <div
        className="workspace-mobile-stack"
        style={{ display: 'flex', flex: 1, minHeight: 0, width: '100%' }}
      >
        <QuestionNavigation
          items={navItems}
          activeId={question.id}
          onSelect={(id) => {
            onSelectQuestion(id);
            const nextQ = questions.find((q) => q.id === id);
            if (!liveSchema && nextQ?.schema[0]) {
              setSelectedTableName(nextQ.schema[0].name);
            }
          }}
        />
        <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex' }}>
          <ResizablePanels
            left={leftPane}
            right={rightPane}
            initialLeftPercent={45}
            storageKey="split.sql"
          />
        </div>
      </div>
    </div>
  );
}
