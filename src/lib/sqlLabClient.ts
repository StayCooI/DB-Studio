import type {
  ApiErrorResponse,
  CapabilitiesResponse,
  CreateSandboxResponse,
  DeleteSandboxResponse,
  ExecuteMockExamSqlRequest,
  ExamGradeQuestionRequest,
  ExamGradeQuestionResponse,
  ExecuteSqlResponse,
  GradeSqlResponse,
  HealthResponse,
  MockExamDeadlineRequest,
  MockExamSandboxRequest,
  ResetSandboxResponse,
  SandboxSchemaResponse,
  SessionResponse,
} from '@shared/sqlLabContract';

const DEFAULT_RUNNER_BASE_URL = 'http://127.0.0.1:3100';

export type RuntimeDiscoveryStatus =
  | 'uninitialized'
  | 'ready'
  | 'manifest_unavailable'
  | 'manifest_invalid'
  | 'token_mismatch';

export interface RuntimeEnvironmentSummary {
  nodeVersion: string | null;
  nodeSource: string | null;
  mysqlVersion: string | null;
  mysqlSource: string | null;
  offlineReady: boolean;
}

export interface RuntimeDiscoveryState {
  mode: 'release' | 'dev';
  status: RuntimeDiscoveryStatus;
  runnerBaseUrl: string | null;
  instanceToken: string | null;
  buildSha: string | null;
  candidateId: string | null;
  version: string | null;
  webPort: number | null;
  dbPort: number | null;
  lastCheckedAt: number | null;
  errorMessage: string | null;
  runtime?: RuntimeEnvironmentSummary | null;
}

let prodOverrideForTests: boolean | null = null;
let inFlightRuntimeLoad: Promise<RuntimeDiscoveryState> | null = null;
let verifiedIdentityKey: string | null = null;

function isProductionBuild(explicitIsProd?: boolean): boolean {
  if (typeof explicitIsProd === 'boolean') return explicitIsProd;
  if (typeof prodOverrideForTests === 'boolean') return prodOverrideForTests;
  return Boolean(import.meta.env?.PROD);
}

function makeInitialRuntimeState(isProd = isProductionBuild()): RuntimeDiscoveryState {
  return {
    mode: isProd ? 'release' : 'dev',
    status: 'uninitialized',
    runnerBaseUrl: null,
    instanceToken: null,
    buildSha: null,
    candidateId: null,
    version: null,
    webPort: null,
    dbPort: null,
    lastCheckedAt: null,
    errorMessage: null,
    runtime: null,
  };
}

let runtimeState: RuntimeDiscoveryState = makeInitialRuntimeState();

function isLoopbackHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return (
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '[::1]'
    );
  } catch {
    return false;
  }
}

export function getRuntimeDiscoveryState(): RuntimeDiscoveryState {
  return { ...runtimeState };
}

export function setProductionOverrideForTests(isProd: boolean | null): void {
  prodOverrideForTests = isProd;
  runtimeState = {
    ...runtimeState,
    mode: isProductionBuild() ? 'release' : 'dev',
  };
}

export function resetRuntimeConfigForTests(): void {
  prodOverrideForTests = null;
  inFlightRuntimeLoad = null;
  verifiedIdentityKey = null;
  runtimeState = makeInitialRuntimeState(isProductionBuild());
}

export interface LoadRuntimeConfigOptions {
  force?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  isProd?: boolean;
}

async function fetchManifestAttempt(
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ res?: Response; networkError?: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl('/__dbstudio_runtime.json', {
      cache: 'no-store',
      signal: controller.signal,
    });
    return { res };
  } catch (err) {
    return { networkError: err };
  } finally {
    clearTimeout(timer);
  }
}

export async function loadRuntimeConfig(
  options: LoadRuntimeConfigOptions = {},
): Promise<RuntimeDiscoveryState> {
  const prod = isProductionBuild(options.isProd);
  const fetchImpl = options.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
  if ((typeof window === 'undefined' && !options.fetchImpl) || typeof fetchImpl !== 'function') {
    runtimeState = { ...makeInitialRuntimeState(prod), lastCheckedAt: Date.now() };
    return getRuntimeDiscoveryState();
  }

  if (!options.force && inFlightRuntimeLoad) {
    return inFlightRuntimeLoad;
  }

  const timeoutMs = options.timeoutMs ?? 3500;
  const run = (async (): Promise<RuntimeDiscoveryState> => {
    let attempt = await fetchManifestAttempt(fetchImpl, timeoutMs);
    if (attempt.networkError || (attempt.res && attempt.res.status >= 500)) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      attempt = await fetchManifestAttempt(fetchImpl, timeoutMs);
    }

    const now = Date.now();
    if (attempt.networkError || !attempt.res || !attempt.res.ok) {
      verifiedIdentityKey = null;
      runtimeState = {
        ...makeInitialRuntimeState(prod),
        status: prod ? 'manifest_unavailable' : 'ready',
        lastCheckedAt: now,
        errorMessage: prod
          ? 'Không đọc được cấu hình runtime (/__dbstudio_runtime.json). Không tự kết nối cổng development (:3100). Hãy tải lại trang hoặc mở lại DB Studio bằng START-DB-STUDIO.'
          : null,
      };
      return getRuntimeDiscoveryState();
    }

    const contentType = attempt.res.headers?.get('content-type') ?? '';
    if (contentType && !contentType.includes('application/json')) {
      verifiedIdentityKey = null;
      runtimeState = {
        ...makeInitialRuntimeState(prod),
        status: 'manifest_invalid',
        lastCheckedAt: now,
        errorMessage:
          'Cấu hình runtime (/__dbstudio_runtime.json) trả về định dạng không phải JSON hợp lệ.',
      };
      return getRuntimeDiscoveryState();
    }

    let data: Record<string, unknown>;
    try {
      data = (await attempt.res.json()) as Record<string, unknown>;
    } catch {
      verifiedIdentityKey = null;
      runtimeState = {
        ...makeInitialRuntimeState(prod),
        status: 'manifest_invalid',
        lastCheckedAt: now,
        errorMessage: 'Không phân tích được JSON cấu hình runtime (/__dbstudio_runtime.json).',
      };
      return getRuntimeDiscoveryState();
    }

    const runnerRaw = typeof data?.runnerUrl === 'string' ? data.runnerUrl.trim().replace(/\/+$/, '') : '';
    const tokenRaw = typeof data?.instanceToken === 'string' ? data.instanceToken.trim() : '';
    const hasValidRunnerUrl = Boolean(runnerRaw && isLoopbackHttpUrl(runnerRaw));
    const hasValidToken = Boolean(tokenRaw);

    if (
      data?.app !== 'db-studio' ||
      !hasValidRunnerUrl ||
      (prod && !hasValidToken)
    ) {
      verifiedIdentityKey = null;
      runtimeState = {
        ...makeInitialRuntimeState(prod),
        status: 'manifest_invalid',
        lastCheckedAt: now,
        errorMessage:
          'Cấu hình runtime (/__dbstudio_runtime.json) thiếu app/runnerUrl nội bộ hợp lệ hoặc thiếu instanceToken.',
      };
      return getRuntimeDiscoveryState();
    }

    const nextKey = `${runnerRaw}|${tokenRaw}|${typeof data.buildSha === 'string' ? data.buildSha : ''}`;
    if (verifiedIdentityKey && !verifiedIdentityKey.startsWith(`${runnerRaw}|${tokenRaw}|`)) {
      verifiedIdentityKey = null;
    }
    void nextKey;

    const rawRuntime =
      data.runtime && typeof data.runtime === 'object' && !Array.isArray(data.runtime)
        ? (data.runtime as Record<string, unknown>)
        : null;
    runtimeState = {
      mode: prod ? 'release' : 'dev',
      status: 'ready',
      runnerBaseUrl: runnerRaw,
      instanceToken: tokenRaw || null,
      buildSha: typeof data.buildSha === 'string' && data.buildSha.trim() ? data.buildSha.trim() : null,
      candidateId:
        typeof data.candidateId === 'string' && data.candidateId.trim() ? data.candidateId.trim() : null,
      version: typeof data.version === 'string' && data.version.trim() ? data.version.trim() : null,
      webPort: typeof data.webPort === 'number' ? data.webPort : null,
      dbPort: typeof data.dbPort === 'number' ? data.dbPort : null,
      lastCheckedAt: now,
      errorMessage: null,
      runtime: rawRuntime
        ? {
            nodeVersion: typeof rawRuntime.nodeVersion === 'string' ? rawRuntime.nodeVersion : null,
            nodeSource: typeof rawRuntime.nodeSource === 'string' ? rawRuntime.nodeSource : null,
            mysqlVersion: typeof rawRuntime.mysqlVersion === 'string' ? rawRuntime.mysqlVersion : null,
            mysqlSource: typeof rawRuntime.mysqlSource === 'string' ? rawRuntime.mysqlSource : null,
            offlineReady: Boolean(rawRuntime.offlineReady),
          }
        : null,
    };
    return getRuntimeDiscoveryState();
  })();

  inFlightRuntimeLoad = run;
  try {
    return await run;
  } finally {
    if (inFlightRuntimeLoad === run) {
      inFlightRuntimeLoad = null;
    }
  }
}

export function tryResolveSqlRunnerBaseUrl(options?: {
  isProd?: boolean;
  allowDevFallback?: boolean;
}): string | null {
  if (runtimeState.runnerBaseUrl) {
    return runtimeState.runnerBaseUrl;
  }
  const prod = isProductionBuild(options?.isProd);
  if (prod && !options?.allowDevFallback) {
    return null;
  }
  const configured = import.meta.env?.VITE_SQL_RUNNER_URL;
  if (configured && configured.trim()) {
    return configured.trim().replace(/\/+$/, '');
  }
  return DEFAULT_RUNNER_BASE_URL;
}

export function resolveSqlRunnerBaseUrl(options?: {
  isProd?: boolean;
  allowDevFallback?: boolean;
}): string {
  return tryResolveSqlRunnerBaseUrl(options) ?? '';
}

export class SqlLabApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export class SqlLabClient {
  private readonly explicitBaseUrl: string | null;
  private readonly isProdOverride: boolean | undefined;
  private sessionToken: string | null = null;

  constructor(baseUrl?: string, options?: { isProd?: boolean }) {
    this.explicitBaseUrl = baseUrl ? baseUrl.replace(/\/+$/, '') : null;
    this.isProdOverride = options?.isProd;
  }

  private isProd(): boolean {
    return isProductionBuild(this.isProdOverride);
  }

  private get baseUrl(): string {
    return (
      this.explicitBaseUrl ??
      (tryResolveSqlRunnerBaseUrl({ isProd: this.isProd() }) || '')
    );
  }

  private async ensureTargetBaseUrl(): Promise<string> {
    if (this.explicitBaseUrl) return this.explicitBaseUrl;
    const prod = this.isProd();
    if (!prod) {
      if (runtimeState.runnerBaseUrl) {
        return runtimeState.runnerBaseUrl;
      }
      const configured = import.meta.env?.VITE_SQL_RUNNER_URL;
      if (configured && configured.trim()) {
        return configured.trim().replace(/\/+$/, '');
      }
    }

    if (
      runtimeState.status === 'uninitialized' ||
      runtimeState.runnerBaseUrl === null
    ) {
      await loadRuntimeConfig({
        force: runtimeState.status !== 'uninitialized',
        isProd: prod,
      });
    }

    const resolved = tryResolveSqlRunnerBaseUrl({ isProd: prod });
    if (!resolved) {
      throw new SqlLabApiError(
        503,
        runtimeState.status === 'manifest_invalid'
          ? 'RUNTIME_CONFIG_INVALID'
          : 'RUNTIME_CONFIG_UNAVAILABLE',
        runtimeState.errorMessage ||
          'Chưa xác định được cổng SQL Runner từ /__dbstudio_runtime.json (không tự fallback về :3100). Hãy tải lại trang hoặc mở lại bằng START-DB-STUDIO.',
      );
    }
    return resolved;
  }

  private verifyRunnerIdentity(targetBaseUrl: string, health: HealthResponse): void {
    if (health?.service !== 'db-studio-sql-runner') {
      throw new SqlLabApiError(
        503,
        'RUNNER_IDENTITY_MISMATCH',
        `Dịch vụ tại ${targetBaseUrl} không phải DB Studio SQL Runner.`,
      );
    }
    if (this.explicitBaseUrl) return;

    const expectedToken = runtimeState.instanceToken;
    if (expectedToken) {
      if (!health.instanceToken || health.instanceToken !== expectedToken) {
        const msg =
          'SQL Runner tại cổng hiện tại không khớp instanceToken với frontend DB Studio. Có thể cổng đang bị phiên bản DB Studio khác sử dụng.';
        this.sessionToken = null;
        verifiedIdentityKey = null;
        runtimeState = {
          ...runtimeState,
          status: 'token_mismatch',
          errorMessage: msg,
        };
        throw new SqlLabApiError(503, 'RUNNER_IDENTITY_MISMATCH', msg);
      }
      if (
        runtimeState.buildSha &&
        health.buildSha &&
        runtimeState.buildSha !== health.buildSha
      ) {
        const msg = `Phiên bản build không khớp giữa giao diện (${runtimeState.buildSha}) và SQL Runner (${health.buildSha}).`;
        this.sessionToken = null;
        verifiedIdentityKey = null;
        runtimeState = {
          ...runtimeState,
          status: 'token_mismatch',
          errorMessage: msg,
        };
        throw new SqlLabApiError(503, 'RUNNER_IDENTITY_MISMATCH', msg);
      }
    }

    verifiedIdentityKey = `${targetBaseUrl}|${expectedToken ?? ''}|${runtimeState.buildSha ?? ''}`;
  }

  private async requestJson<T>(
    path: string,
    init: RequestInit & { timeoutMs?: number } = {},
    retriedDiscovery = false,
  ): Promise<T> {
    const targetBaseUrl = await this.ensureTargetBaseUrl();
    const controller = new AbortController();
    const timeoutMs = init.timeoutMs ?? 8000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(`${targetBaseUrl}${path}`, {
        ...init,
        signal: controller.signal,
      });

      const text = await response.text();
      let parsed: unknown = null;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = null;
        }
      }

      if (!response.ok) {
        const apiErr = (parsed as ApiErrorResponse | null)?.error;
        throw new SqlLabApiError(
          response.status,
          apiErr?.code ?? `HTTP_${response.status}`,
          apiErr?.message ?? `Yêu cầu thất bại (HTTP ${response.status}).`,
        );
      }

      return parsed as T;
    } catch (err) {
      if (err instanceof SqlLabApiError) throw err;

      if (!this.explicitBaseUrl && !retriedDiscovery) {
        const refreshed = await loadRuntimeConfig({
          force: true,
          isProd: this.isProd(),
        });
        if (refreshed.runnerBaseUrl && refreshed.runnerBaseUrl !== targetBaseUrl) {
          this.sessionToken = null;
          verifiedIdentityKey = null;
          return await this.requestJson<T>(path, init, true);
        }
      }

      const displayUrl = targetBaseUrl || this.baseUrl || '(chưa xác định runtime URL)';
      const diagHint =
        runtimeState.status !== 'ready' && this.isProd()
          ? 'Cấu hình runtime (/__dbstudio_runtime.json) chưa sẵn sàng.'
          : `SQL Runner chưa phản hồi tại ${displayUrl} (có thể tiến trình Runner vừa dừng hoặc đang khởi động lại). Mở Cài đặt → Chẩn đoán hệ thống hoặc khởi động lại qua START-DB-STUDIO.`;
      throw new SqlLabApiError(
        0,
        'BACKEND_OFFLINE',
        diagHint,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async getHealth(): Promise<HealthResponse> {
    const health = await this.requestJson<HealthResponse>('/api/v1/health', {
      method: 'GET',
      timeoutMs: 2500,
    });
    const targetBaseUrl = await this.ensureTargetBaseUrl();
    this.verifyRunnerIdentity(targetBaseUrl, health);
    return health;
  }

  async reconnect(): Promise<HealthResponse> {
    this.sessionToken = null;
    verifiedIdentityKey = null;
    if (!this.explicitBaseUrl) {
      await loadRuntimeConfig({ force: true, isProd: this.isProd() });
    }
    return await this.getHealth();
  }

  async ensureSession(forceRefresh = false): Promise<string> {
    const targetBaseUrl = await this.ensureTargetBaseUrl();
    if (!this.explicitBaseUrl && runtimeState.instanceToken) {
      const expectedKey = `${targetBaseUrl}|${runtimeState.instanceToken}|${runtimeState.buildSha ?? ''}`;
      if (forceRefresh || verifiedIdentityKey !== expectedKey) {
        await this.getHealth();
      }
    }

    if (this.sessionToken && !forceRefresh) {
      return this.sessionToken;
    }
    const res = await this.requestJson<SessionResponse>('/api/v1/session', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-DBStudio-Client': 'db-studio-web',
      },
      body: '{}',
      timeoutMs: 3000,
    });
    this.sessionToken = res.sessionToken;
    return res.sessionToken;
  }

  private async authedRequest<T>(
    path: string,
    init: RequestInit & { timeoutMs?: number; sandboxToken?: string; canDispatch?: () => boolean } = {},
  ): Promise<T> {
    const { canDispatch, sandboxToken, ...requestInit } = init;
    const token = await this.ensureSession();
    const buildHeaders = (sessionTok: string) => ({
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      'X-DBStudio-Session': sessionTok,
      ...(sandboxToken ? { 'X-Sandbox-Token': sandboxToken } : {}),
      ...(init.headers ?? {}),
    });

    const send = (sessionToken: string) => {
      if (canDispatch && !canDispatch()) {
        throw new SqlLabApiError(410, 'MOCK_EXECUTION_CANCELLED', 'Phiên thi hoặc câu đang làm đã thay đổi.');
      }
      return this.requestJson<T>(path, { ...requestInit, headers: buildHeaders(sessionToken) });
    };
    try {
      return await send(token);
    } catch (err) {
      // Retry once if backend restarted and issued a fresh session token
      if (err instanceof SqlLabApiError && err.status === 401) {
        this.sessionToken = null;
        const refreshed = await this.ensureSession(true);
        return await send(refreshed);
      }
      throw err;
    }
  }

  async getCapabilities(): Promise<CapabilitiesResponse> {
    return await this.authedRequest<CapabilitiesResponse>('/api/v1/capabilities', {
      method: 'GET',
    });
  }

  async createSandbox(datasetId = 'fixture-qlbd-v1'): Promise<CreateSandboxResponse> {
    return await this.authedRequest<CreateSandboxResponse>('/api/v1/sandboxes', {
      method: 'POST',
      body: JSON.stringify({ datasetId }),
      timeoutMs: 10000,
    });
  }

  async getSchema(sandboxId: string, sandboxToken: string): Promise<SandboxSchemaResponse> {
    return await this.authedRequest<SandboxSchemaResponse>(
      `/api/v1/sandboxes/${encodeURIComponent(sandboxId)}/schema`,
      {
        method: 'GET',
        sandboxToken,
        timeoutMs: 8000,
      },
    );
  }

  async executeSql(
    sandboxId: string,
    sandboxToken: string,
    sql: string,
    mode: 'auto' | 'single' | 'script' = 'auto',
  ): Promise<ExecuteSqlResponse> {
    return await this.authedRequest<ExecuteSqlResponse>(
      `/api/v1/sandboxes/${encodeURIComponent(sandboxId)}/execute`,
      {
        method: 'POST',
        sandboxToken,
        body: JSON.stringify({ sql, mode }),
        timeoutMs: 15000,
      },
    );
  }

  async resetSandbox(sandboxId: string, sandboxToken: string): Promise<ResetSandboxResponse> {
    return await this.authedRequest<ResetSandboxResponse>(
      `/api/v1/sandboxes/${encodeURIComponent(sandboxId)}/reset`,
      {
        method: 'POST',
        sandboxToken,
        body: '{}',
        timeoutMs: 10000,
      },
    );
  }

  async deleteSandbox(sandboxId: string, sandboxToken: string): Promise<DeleteSandboxResponse> {
    return await this.authedRequest<DeleteSandboxResponse>(
      `/api/v1/sandboxes/${encodeURIComponent(sandboxId)}`,
      {
        method: 'DELETE',
        sandboxToken,
        timeoutMs: 5000,
      },
    );
  }

  private mockExamPath(sessionId: string, datasetId?: string): string {
    const path = `/api/v1/mock-exams/${encodeURIComponent(sessionId)}`;
    return datasetId ? `${path}/sandboxes/${encodeURIComponent(datasetId)}` : path;
  }

  getMockExamSchema(sessionId: string, datasetId: string): Promise<SandboxSchemaResponse> {
    return this.authedRequest(`${this.mockExamPath(sessionId, datasetId)}/schema`);
  }

  createMockExamSandbox(sessionId: string, datasetId: string, body: MockExamDeadlineRequest) {
    return this.authedRequest<SandboxSchemaResponse>(this.mockExamPath(sessionId, datasetId), {
      method: 'POST', body: JSON.stringify(body), timeoutMs: 15000,
    });
  }

  executeMockExamSql(sessionId: string, datasetId: string, body: ExecuteMockExamSqlRequest, canDispatch: () => boolean) {
    return this.authedRequest<ExecuteSqlResponse>(`${this.mockExamPath(sessionId, datasetId)}/execute`, {
      method: 'POST', body: JSON.stringify(body), timeoutMs: 15000, canDispatch,
    });
  }

  resetMockExamSandbox(sessionId: string, datasetId: string, body: MockExamSandboxRequest) {
    return this.authedRequest<ResetSandboxResponse>(`${this.mockExamPath(sessionId, datasetId)}/reset`, {
      method: 'POST', body: JSON.stringify(body), timeoutMs: 15000,
    });
  }

  closeMockExam(sessionId: string, body: MockExamDeadlineRequest) {
    return this.authedRequest<void>(`${this.mockExamPath(sessionId)}/close`, {
      method: 'POST', body: JSON.stringify(body), timeoutMs: 15000,
    });
  }

  gradeExamQuestion(submissionId: string, mockExam: boolean, body: ExamGradeQuestionRequest) {
    const group = mockExam ? 'mock-exams' : 'exam-grading';
    return this.authedRequest<ExamGradeQuestionResponse>(`/api/v1/${group}/${encodeURIComponent(submissionId)}/grade`, {
      method: 'POST', body: JSON.stringify(body), timeoutMs: 60_000,
    });
  }

  async gradeSql(questionId: string, sql: string): Promise<GradeSqlResponse> {
    return await this.authedRequest<GradeSqlResponse>('/api/v1/sql/grade', {
      method: 'POST',
      body: JSON.stringify({ questionId, sql }),
      timeoutMs: 30000,
    });
  }
}
