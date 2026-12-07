import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Play, RotateCcw } from 'lucide-react';
import type { SandboxSchemaResponse, SqlExecutionResult } from '@shared/sqlLabContract';
import { Button } from '@/components/ui/Button';
import { FeedbackMessage, StatusIndicator } from '@/components/ui/FeedbackAndNav';
import { Dialog } from '@/components/ui/Overlay';
import { AnswerPaneFrame, WorkspaceActionToolbar } from '@/components/ui/WorkspaceActionToolbar';
import { SqlExecutionResults } from '@/features/sql/SqlExecutionResults';
import { SqlLabApiError, SqlLabClient } from '@/lib/sqlLabClient';
import type { ThemeMode } from '@/types/spec';
import type { SqlMockExamQuestionSnapshot, SqlMockExamSession } from './sqlMockExam';

const SqlEditor = lazy(async () => ({ default: (await import('@/features/sql/SqlEditor')).SqlEditor }));
const client = new SqlLabClient();

type Operation = 'checking' | 'creating' | 'running' | 'resetting';

interface Props {
  session: SqlMockExamSession;
  question: SqlMockExamQuestionSnapshot;
  datasetId: string | undefined;
  questionDatasetId: string | undefined;
  locked: boolean;
  now: number;
  theme: ThemeMode;
  saveStatus: 'saving' | 'saved' | 'error';
  getSession: (id: string) => SqlMockExamSession | undefined;
  onDraftChange: (sql: string) => void;
  toolbarNav: {
    currentIndex: number;
    totalCount: number;
    onPrev: () => void;
    onNext: () => void;
    flagged: boolean;
    onToggleFlag: () => void;
  };
  environmentControl?: ReactNode;
}

export function SqlMockExamRunner({
  session, question, datasetId, questionDatasetId, locked, now, theme, saveStatus, getSession, onDraftChange, toolbarNav, environmentControl,
}: Props) {
  const { sessionId, deadlineAt } = session;
  const storageKey = `dbstudio:mock-sandbox:${sessionId}:${datasetId}`;
  const [schema, setSchema] = useState<SandboxSchemaResponse | null>(null);
  const [operation, setOperation] = useState<Operation | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'creating' | 'resetting' | null>(null);
  const [result, setResult] = useState<{ questionId: string; outcome: SqlExecutionResult } | null>(null);
  const [knownEnvironment, setKnownEnvironment] = useState(() => {
    try {
      return localStorage.getItem(storageKey) === '1';
    } catch {
      return false;
    }
  });
  const mounted = useRef(false);
  const pending = useRef<Operation | null>(null);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const currentActiveSession = useCallback(() => {
    const latest = getSession(sessionId);
    return mounted.current && latest?.status === 'active' && Date.now() < latest.deadlineAt ? latest : undefined;
  }, [getSession, sessionId]);

  const acceptSchema = useCallback((next: SandboxSchemaResponse) => {
    if (!currentActiveSession()) return;
    setSchema(next);
    setKnownEnvironment(true);
    try {
      localStorage.setItem(storageKey, '1');
    } catch {
      // This marker only informs recovery copy. The Runner verifies MySQL state.
    }
  }, [currentActiveSession, storageKey]);

  const reportError = useCallback((error: unknown) => {
    if (!currentActiveSession()) return;
    if (!(error instanceof SqlLabApiError)) {
      setErrorMessage('Không thể kết nối môi trường thi.');
      return;
    }
    if (['MOCK_SANDBOX_MISSING', 'SANDBOX_NOT_FOUND', 'SANDBOX_EXPIRED'].includes(error.code)) {
      setSchema(null);
      setResult(null);
      setErrorMessage(null);
    } else if (error.code !== 'MOCK_EXECUTION_CANCELLED') {
      if (
        error.code === 'BACKEND_OFFLINE' ||
        error.code === 'MOCK_EXAM_CLOSED' ||
        error.code === 'RUNTIME_CONFIG_UNAVAILABLE' ||
        error.code === 'RUNTIME_CONFIG_INVALID' ||
        error.code === 'RUNNER_IDENTITY_MISMATCH'
      ) {
        setSchema(null);
        setResult(null);
      }
      setErrorMessage(error.message);
    }
  }, [currentActiveSession]);

  const perform = useCallback(async (kind: Operation, action: () => Promise<void>) => {
    if (!currentActiveSession() || pending.current || !datasetId) return;
    pending.current = kind;
    setOperation(kind);
    setErrorMessage(null);
    try {
      await action();
    } catch (error) {
      reportError(error);
    } finally {
      pending.current = null;
      if (mounted.current) setOperation(null);
    }
  }, [currentActiveSession, datasetId, reportError]);

  const check = useCallback(() => {
    if (!datasetId) return;
    void perform('checking', async () => acceptSchema(await client.getMockExamSchema(sessionId, datasetId)));
  }, [acceptSchema, datasetId, perform, sessionId]);

  const reconnectAndCheck = useCallback(() => {
    if (!datasetId) return;
    void perform('checking', async () => {
      await client.reconnect();
      acceptSchema(await client.getMockExamSchema(sessionId, datasetId));
    });
  }, [acceptSchema, datasetId, perform, sessionId]);

  useEffect(() => { if (!locked) check(); }, [check, locked]);

  const liveSchema = !locked && schema && Date.parse(schema.expiresAt) > now ? schema : null;
  const tables = useMemo(() => liveSchema
    ? liveSchema.tables.map((table) => ({
      name: table.name, columns: table.columns.map((column) => ({ name: column.name, type: column.columnType })),
    }))
    : (datasetId === questionDatasetId ? question.schema : []).map((table) => ({
      name: table.name, columns: table.columns.map((column) => ({ name: column.name, type: column.type })),
    })), [datasetId, liveSchema, question.schema, questionDatasetId]);
  const draft = session.drafts[question.id] ?? '';
  const runDisabled = locked || Boolean(operation) || !liveSchema || !draft.trim();

  const run = () => {
    const latest = currentActiveSession();
    const sql = latest?.drafts[question.id];
    if (runDisabled || !datasetId || !liveSchema || latest?.activeQuestionId !== question.id
      || !sql?.trim() || Date.now() >= Date.parse(liveSchema.expiresAt)) return;
    const { sandboxId } = liveSchema;
    const canDispatch = () => currentActiveSession()?.activeQuestionId === question.id
      && Date.now() < Date.parse(liveSchema.expiresAt);
    void perform('running', async () => {
      setResult(null);
      const response = await client.executeMockExamSql(sessionId, datasetId, { sandboxId, sql }, canDispatch);
      if (!currentActiveSession()) return;
      if (canDispatch()) setResult({ questionId: question.id, outcome: response.result });
      acceptSchema(await client.getMockExamSchema(sessionId, datasetId));
    });
  };

  const provision = () => {
    if (!datasetId) return;
    void perform('creating', async () => {
      setResult(null);
      // Clear any expired binding left in the Runner before explicitly provisioning a replacement.
      if (knownEnvironment && !liveSchema) {
        try {
          acceptSchema(await client.getMockExamSchema(sessionId, datasetId));
          return;
        } catch (error) {
          if (!(error instanceof SqlLabApiError) || ![404, 410].includes(error.status)) throw error;
        }
      }
      if (!currentActiveSession()) return;
      acceptSchema(await client.createMockExamSandbox(sessionId, datasetId, { deadlineAt }));
    });
  };

  const reset = () => {
    if (!datasetId || !liveSchema) return;
    void perform('resetting', async () => {
      setResult(null);
      await client.resetMockExamSandbox(sessionId, datasetId, { sandboxId: liveSchema.sandboxId });
      if (currentActiveSession()) acceptSchema(await client.getMockExamSchema(sessionId, datasetId));
    });
  };

  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [question.id]);

  const status = { saving: 'Đang lưu…', saved: 'Đã lưu', error: 'Chưa lưu' }[saveStatus];
  const operationLabel = {
    checking: 'Đang kiểm tra môi trường thi…', creating: 'Đang khởi tạo MySQL…',
    running: 'Đang thực thi trên MySQL…', resetting: 'Đang reset môi trường thi…',
  };
  const statusBadgeTone = errorMessage
    ? 'error'
    : operation
      ? 'info'
      : liveSchema
        ? 'success'
        : 'warning';
  const statusBadgeLabel = operation
    ? operationLabel[operation]
    : liveSchema
      ? `Sandbox sẵn sàng · ${liveSchema.datasetName}`
      : !datasetId
        ? 'Chưa hỗ trợ dataset'
        : knownEnvironment
          ? 'Mất kết nối sandbox cũ'
          : 'Chưa có sandbox';

  return (
    <AnswerPaneFrame
      scrollRef={scrollRef}
      ariaLabel="Khu vực bài làm SQL"
      toolbar={
        <WorkspaceActionToolbar
          title="Bài làm SQL"
          statusBadge={<StatusIndicator tone={statusBadgeTone} label={statusBadgeLabel} dot={false} />}
          saveIndicator={
            <StatusIndicator
              tone={saveStatus === 'error' ? 'warning' : saveStatus === 'saved' ? 'success' : 'info'}
              label={status}
              dot={false}
            />
          }
          currentIndex={toolbarNav.currentIndex}
          totalCount={toolbarNav.totalCount}
          onPrev={toolbarNav.onPrev}
          onNext={toolbarNav.onNext}
          prevLabel="Câu trước"
          nextLabel="Câu sau"
          toggle={{
            variant: 'flag',
            active: toolbarNav.flagged,
            label: 'Đánh dấu xem lại',
            activeLabel: 'Bỏ đánh dấu',
            onToggle: toolbarNav.onToggleFlag,
            disabled: locked,
          }}
          extraActions={
            !locked ? (
              <>
                {!liveSchema && datasetId && (
                  <>
                    <Button size="sm" variant="secondary" disabled={Boolean(operation)} onClick={reconnectAndCheck}>
                      Kết nối lại Runner
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={Boolean(operation)}
                      onClick={() => (knownEnvironment ? setConfirm('creating') : provision())}
                    >
                      Khởi tạo sandbox thi
                    </Button>
                  </>
                )}
                {liveSchema && (
                  <Button size="sm" variant="secondary" disabled={Boolean(operation)} onClick={() => setConfirm('resetting')}>
                    <RotateCcw size={14} /> Reset môi trường thi
                  </Button>
                )}
              </>
            ) : null
          }
          primaryAction={{
            label: operation === 'running' ? 'Đang chạy...' : 'Run SQL',
            onClick: run,
            disabled: runDisabled,
            icon: <Play size={14} />,
            title: 'Cmd/Ctrl+Enter',
          }}
        />
      }
    >
      {environmentControl}
      {!locked && !liveSchema && datasetId && knownEnvironment && (
        <FeedbackMessage tone="info">
          Chưa kết nối được sandbox cũ. Sandbox có thể đã hết hạn hoặc Runner đã khởi động lại. Bản nháp SQL vẫn được giữ.
        </FeedbackMessage>
      )}
      {errorMessage && <FeedbackMessage tone="error">{errorMessage}</FeedbackMessage>}
      <details className="sql-mock-exam__schema">
        <summary>Schema Explorer · {liveSchema ? 'Live MySQL' : 'Schema đề'} · {tables.length} bảng/view</summary>
        <div className="sql-mock-exam__schema-tables">
          {tables.map((table) => (
            <div key={table.name}><strong>{table.name}</strong><ul>
              {table.columns.map((column) => <li key={column.name}><code>{column.name}</code><span>{column.type}</span></li>)}
            </ul></div>
          ))}
          {liveSchema?.routines.map((routine) => <div key={routine.name}><strong>{routine.name}</strong><small>{routine.type}</small></div>)}
          {liveSchema?.triggers.map((trigger) => <div key={trigger.name}><strong>{trigger.name}</strong><small>{trigger.timing} {trigger.event} · {trigger.table}</small></div>)}
        </div>
        {liveSchema?.truncated && <p className="sql-mock-exam__runner-status">Schema đã được rút gọn theo giới hạn của Runner.</p>}
      </details>
      <div className={`sql-mock-exam__editor${locked ? ' is-locked' : ''}`}>
        <Suspense fallback={<div className="sql-monaco-editor-loading">Đang tải SQL Editor…</div>}>
          <SqlEditor key={question.id} value={draft} onChange={onDraftChange} tables={tables} theme={theme}
            schemaKey={`mock:${sessionId}:${question.id}:${liveSchema?.sandboxId ?? datasetId ?? ''}`}
            onRun={run} runDisabled={runDisabled} readOnly={locked} />
        </Suspense>
      </div>
      {!locked && result?.questionId === question.id && (
        <section aria-label="Kết quả thực thi" className="sql-mock-exam__results">
          <h3>Kết quả thực thi</h3>
          <SqlExecutionResults result={result.outcome} />
        </section>
      )}
      <Dialog open={Boolean(confirm) && !locked} onClose={() => setConfirm(null)}
        title={confirm === 'resetting' ? 'Reset môi trường thi?' : 'Khởi tạo lại môi trường thi?'}
        description="Nếu cần tạo lại dữ liệu, các thay đổi đã thực thi trong môi trường này sẽ mất. Bản nháp SQL vẫn được giữ."
        footer={<Button variant="primary" onClick={() => {
          if (confirm === 'resetting') reset();
          if (confirm === 'creating') provision();
          setConfirm(null);
        }}>Xác nhận</Button>}>{null}</Dialog>
    </AnswerPaneFrame>
  );
}
