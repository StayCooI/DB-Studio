import {
  DATA_SERVICE_DEFAULT_PORT,
  type ApiErrorBody,
  type BackupExportResponse,
  type BackupImportRequest,
  type BackupImportResponse,
  type BackupPreviewRequest,
  type BackupPreviewResponse,
  type DataBootstrapResponse,
  type DataServiceHealthResponse,
  type DataSessionResponse,
  type IndexedDbMigrationRequest,
  type IndexedDbMigrationResponse,
  type RecordAttemptRequest,
  type RecordMistakeRequest,
  type ResetDataRequest,
  type ResetDataResponse,
  type SaveRecordResponse,
  type UpdateCheckResult,
} from '@shared/localDataContract';
import type {
  LessonProgressRecord,
  MistakeRecord,
  MockExamSession,
  QuestionDraft,
  SqlDraft,
} from '@/types/spec';

const DEFAULT_DATA_SERVICE_URL = `http://127.0.0.1:${DATA_SERVICE_DEFAULT_PORT}`;

export function resolveDataServiceBaseUrl(): string {
  const runtimeOverride =
    typeof window !== 'undefined'
      ? (window as Window & { __DBSTUDIO_DATA_SERVICE_URL__?: string }).__DBSTUDIO_DATA_SERVICE_URL__
      : undefined;
  const configured =
    runtimeOverride ||
    (typeof import.meta !== 'undefined' && import.meta.env
      ? import.meta.env.VITE_DATA_SERVICE_URL
      : undefined);
  return (configured && configured.trim() ? configured.trim() : DEFAULT_DATA_SERVICE_URL).replace(
    /\/+$/,
    '',
  );
}

export class DataServiceApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export class DataServiceClient {
  private readonly baseUrl: string;
  private sessionToken: string | null = null;

  constructor(baseUrl = resolveDataServiceBaseUrl()) {
    this.baseUrl = baseUrl;
  }

  private async requestJson<T>(
    path: string,
    init: RequestInit & { timeoutMs?: number } = {},
  ): Promise<T> {
    const controller = new AbortController();
    const timeoutMs = init.timeoutMs ?? 5000;
    const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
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
        const apiErr = (parsed as ApiErrorBody | null)?.error;
        throw new DataServiceApiError(
          response.status,
          apiErr?.code ?? `HTTP_${response.status}`,
          apiErr?.message ?? `Yêu cầu thất bại (HTTP ${response.status}).`,
          apiErr?.details,
        );
      }

      return parsed as T;
    } catch (err) {
      if (err instanceof DataServiceApiError) throw err;
      throw new DataServiceApiError(
        0,
        'SERVICE_OFFLINE',
        'Không thể kết nối dịch vụ lưu trữ dữ liệu cục bộ trên máy.',
      );
    } finally {
      globalThis.clearTimeout(timer);
    }
  }

  async getHealth(): Promise<DataServiceHealthResponse> {
    return await this.requestJson<DataServiceHealthResponse>('/api/data/v1/health', {
      method: 'GET',
      timeoutMs: 2500,
    });
  }

  invalidateSession(): void {
    this.sessionToken = null;
  }

  async ensureSession(forceRefresh = false): Promise<string> {
    if (this.sessionToken && !forceRefresh) {
      return this.sessionToken;
    }
    const res = await this.requestJson<DataSessionResponse>('/api/data/v1/session', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-DBStudio-Client': 'db-studio-web',
      },
      body: '{}',
      timeoutMs: 2500,
    });
    this.sessionToken = res.sessionToken;
    return res.sessionToken;
  }

  private async authedRequest<T>(
    path: string,
    init: RequestInit & { timeoutMs?: number } = {},
  ): Promise<T> {
    const token = await this.ensureSession();
    const buildHeaders = (sessionTok: string) => ({
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      'X-DBStudio-Session': sessionTok,
      ...(init.headers ?? {}),
    });

    try {
      return await this.requestJson<T>(path, {
        ...init,
        headers: buildHeaders(token),
      });
    } catch (err) {
      if (err instanceof DataServiceApiError && err.status === 401) {
        const refreshed = await this.ensureSession(true);
        return await this.requestJson<T>(path, {
          ...init,
          headers: buildHeaders(refreshed),
        });
      }
      throw err;
    }
  }

  async getBootstrap(): Promise<DataBootstrapResponse> {
    return await this.authedRequest<DataBootstrapResponse>('/api/data/v1/bootstrap', {
      method: 'GET',
      timeoutMs: 6000,
    });
  }

  async savePreference(
    key: string,
    value: unknown,
    expectedRevision?: number,
    force = false,
    options: { expectedDatasetEpoch?: string; forceEpoch?: boolean } = {},
  ): Promise<SaveRecordResponse<{ key: string; value: unknown }>> {
    return await this.authedRequest(`/api/data/v1/preferences/${encodeURIComponent(key)}`, {
      method: 'PUT',
      body: JSON.stringify({
        value,
        expectedRevision,
        force,
        expectedDatasetEpoch: options.expectedDatasetEpoch,
        forceEpoch: options.forceEpoch,
      }),
    });
  }

  async saveTheoryDraft(
    item: QuestionDraft,
    expectedRevision?: number,
    force = false,
    keepalive = false,
    options: { expectedDatasetEpoch?: string; forceEpoch?: boolean } = {},
  ): Promise<SaveRecordResponse<QuestionDraft>> {
    return await this.authedRequest(
      `/api/data/v1/drafts/theory/${encodeURIComponent(item.questionId)}`,
      {
        method: 'PUT',
        body: JSON.stringify({
          item,
          expectedRevision,
          force,
          expectedDatasetEpoch: options.expectedDatasetEpoch,
          forceEpoch: options.forceEpoch,
        }),
        keepalive,
      },
    );
  }

  async saveSqlDraft(
    item: SqlDraft,
    expectedRevision?: number,
    force = false,
    keepalive = false,
    options: { expectedDatasetEpoch?: string; forceEpoch?: boolean } = {},
  ): Promise<SaveRecordResponse<SqlDraft>> {
    return await this.authedRequest(
      `/api/data/v1/drafts/sql/${encodeURIComponent(item.questionId)}`,
      {
        method: 'PUT',
        body: JSON.stringify({
          item,
          expectedRevision,
          force,
          expectedDatasetEpoch: options.expectedDatasetEpoch,
          forceEpoch: options.forceEpoch,
        }),
        keepalive,
      },
    );
  }

  async recordAttempt(payload: RecordAttemptRequest): Promise<{
    attemptId: string;
    inserted: boolean;
    savedAt: number;
    datasetEpoch?: string;
  }> {
    return await this.authedRequest('/api/data/v1/attempts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async recordMistake(payload: RecordMistakeRequest): Promise<SaveRecordResponse<MistakeRecord>> {
    return await this.authedRequest('/api/data/v1/mistakes/record', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateMistakeMeta(
    item: MistakeRecord,
    expectedRevision?: number,
    force = false,
    options: { expectedDatasetEpoch?: string; forceEpoch?: boolean } = {},
  ): Promise<SaveRecordResponse<MistakeRecord>> {
    return await this.authedRequest(
      `/api/data/v1/mistakes/${encodeURIComponent(item.questionId)}`,
      {
        method: 'PUT',
        body: JSON.stringify({
          item,
          expectedRevision,
          force,
          expectedDatasetEpoch: options.expectedDatasetEpoch,
          forceEpoch: options.forceEpoch,
        }),
      },
    );
  }

  async saveLessonProgress(
    item: LessonProgressRecord,
    expectedRevision?: number,
    force = false,
    options: { expectedDatasetEpoch?: string; forceEpoch?: boolean } = {},
  ): Promise<SaveRecordResponse<LessonProgressRecord>> {
    return await this.authedRequest(
      `/api/data/v1/lessons/${encodeURIComponent(item.articleId)}`,
      {
        method: 'PUT',
        body: JSON.stringify({
          item,
          expectedRevision,
          force,
          expectedDatasetEpoch: options.expectedDatasetEpoch,
          forceEpoch: options.forceEpoch,
        }),
      },
    );
  }

  async saveMockExamSession(
    session: MockExamSession,
    clientId: string,
    expectedRevision?: number,
    force = false,
    keepalive = false,
    options: { expectedDatasetEpoch?: string; forceEpoch?: boolean } = {},
  ): Promise<SaveRecordResponse<MockExamSession & { ownerClientId?: string }>> {
    return await this.authedRequest(
      `/api/data/v1/mock-exams/${encodeURIComponent(session.sessionId)}`,
      {
        method: 'PUT',
        body: JSON.stringify({
          session,
          clientId,
          expectedRevision,
          force,
          expectedDatasetEpoch: options.expectedDatasetEpoch,
          forceEpoch: options.forceEpoch,
        }),
        keepalive,
      },
    );
  }

  async claimMockExamSession(
    sessionId: string,
    clientId: string,
    expectedRevision?: number,
    options: { expectedDatasetEpoch?: string; forceEpoch?: boolean } = {},
  ): Promise<SaveRecordResponse<MockExamSession & { ownerClientId?: string }>> {
    return await this.authedRequest(
      `/api/data/v1/mock-exams/${encodeURIComponent(sessionId)}/claim`,
      {
        method: 'POST',
        body: JSON.stringify({
          clientId,
          expectedRevision,
          expectedDatasetEpoch: options.expectedDatasetEpoch,
          forceEpoch: options.forceEpoch,
        }),
      },
    );
  }

  async migrateIndexedDb(payload: IndexedDbMigrationRequest): Promise<IndexedDbMigrationResponse> {
    return await this.authedRequest<IndexedDbMigrationResponse>('/api/data/v1/migrate/indexeddb', {
      method: 'POST',
      body: JSON.stringify(payload),
      timeoutMs: 15_000,
    });
  }

  async exportBackup(): Promise<BackupExportResponse> {
    return await this.authedRequest<BackupExportResponse>('/api/data/v1/backup/export', {
      method: 'POST',
      body: '{}',
      timeoutMs: 15_000,
    });
  }

  async previewBackup(payload: BackupPreviewRequest): Promise<BackupPreviewResponse> {
    return await this.authedRequest<BackupPreviewResponse>('/api/data/v1/backup/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
      timeoutMs: 15_000,
    });
  }

  async importBackup(payload: BackupImportRequest): Promise<BackupImportResponse> {
    return await this.authedRequest<BackupImportResponse>('/api/data/v1/backup/import', {
      method: 'POST',
      body: JSON.stringify(payload),
      timeoutMs: 20_000,
    });
  }

  async resetAllData(payload: ResetDataRequest = {}): Promise<ResetDataResponse> {
    return await this.authedRequest('/api/data/v1/reset', {
      method: 'POST',
      body: JSON.stringify(payload),
      timeoutMs: 15_000,
    });
  }

  async checkForUpdates(): Promise<UpdateCheckResult> {
    return await this.authedRequest<UpdateCheckResult>('/api/data/v1/updates/check', {
      method: 'GET',
      timeoutMs: 5_000,
    });
  }
}
