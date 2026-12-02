import type {
  AttemptHistoryRecord,
  BackupExportResponse,
  BackupHistoryEntry,
  BackupImportResponse,
  BackupPreviewResponse,
  IndexedDbMigrationResponse,
  LearningDataRevisions,
  LearningDataSnapshot,
  MigrationReceiptSummary,
  RecordAttemptRequest,
  RecordMistakeRequest,
  SyncConflict,
  SyncStatus,
} from '@shared/localDataContract';
import type {
  LessonProgressRecord,
  MistakeRecord,
  MockExamSession,
  QuestionDraft,
  SqlDraft,
} from '@/types/spec';
import {
  cacheDb,
  clearThemeMirrorSync,
  getOrCreateClientProfileId,
  inspectLegacyIndexedDb,
  writeThemeMirrorSync,
  type PendingOutboxOp,
} from './db';
import { DataServiceApiError, DataServiceClient } from './dataServiceClient';

export interface PersistentStorageSnapshot {
  initialized: boolean;
  syncStatus: SyncStatus;
  pendingCount: number;
  conflicts: SyncConflict[];
  clientId: string;
  dataDir: string | null;
  dbFilePath: string | null;
  backupsDir: string | null;
  lastSavedAt: number | null;
  lastBackupAt: number | null;
  schemaVersion: number;
  supportedSchemaVersion: number;
  statusMessage: string | null;
  lastMigrationResult: IndexedDbMigrationResponse | null;
  hasLegacyIdbData: boolean;
  migrationReceipts: MigrationReceiptSummary[];
  backupHistory: BackupHistoryEntry[];
  data: LearningDataSnapshot;
}

function createEmptySnapshot(): LearningDataSnapshot {
  return {
    preferences: {},
    theoryDrafts: {},
    sqlDrafts: {},
    mistakeRecords: {},
    mockExamSessions: [],
    lessonProgress: {},
    attemptHistory: [],
  };
}

function createEmptyRevisions(): LearningDataRevisions {
  return {
    preferences: {},
    theoryDrafts: {},
    sqlDrafts: {},
    mistakeRecords: {},
    mockExamSessions: {},
    lessonProgress: {},
  };
}

const RETRY_BACKOFF_MS = [1000, 2000, 4000, 8000, 15000, 30000];
const DEBOUNCE_DELAY_MS = 400;
const FOCUS_REFRESH_THROTTLE_MS = 800;

export class PersistentStorageManager {
  private readonly client: DataServiceClient;
  readonly clientId: string;

  private listeners = new Set<(state: PersistentStorageSnapshot) => void>();
  private state: PersistentStorageSnapshot;
  private revisions: LearningDataRevisions = createEmptyRevisions();
  private datasetEpoch: string | undefined;
  private pendingOps = new Map<string, PendingOutboxOp>();
  private debounceTimers = new Map<string, number>();
  private flushInFlight: Promise<void> | null = null;
  private newOpDuringFlush = false;
  private retryTimer: number | null = null;
  private retryAttempt = 0;
  private lastFocusRefreshAt = 0;
  private refreshInFlight = false;

  constructor(client = new DataServiceClient()) {
    this.client = client;
    this.clientId = getOrCreateClientProfileId();
    this.state = {
      initialized: false,
      syncStatus: 'connecting',
      pendingCount: 0,
      conflicts: [],
      clientId: this.clientId,
      dataDir: null,
      dbFilePath: null,
      backupsDir: null,
      lastSavedAt: null,
      lastBackupAt: null,
      schemaVersion: 1,
      supportedSchemaVersion: 1,
      statusMessage: null,
      lastMigrationResult: null,
      hasLegacyIdbData: false,
      migrationReceipts: [],
      backupHistory: [],
      data: createEmptySnapshot(),
    };
  }

  subscribe(listener: (state: PersistentStorageSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(patch: Partial<PersistentStorageSnapshot> = {}): void {
    this.state = {
      ...this.state,
      ...patch,
      pendingCount: this.pendingOps.size,
    };
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  getSnapshot(): PersistentStorageSnapshot {
    return this.state;
  }

  private computeEffectiveStatus(base?: SyncStatus): SyncStatus {
    if (this.state.syncStatus === 'schema_unsupported') return 'schema_unsupported';
    if (this.state.conflicts.length > 0) return 'conflict';
    if (base === 'offline') return 'offline';
    if (base === 'saving') return 'saving';
    if (this.pendingOps.size > 0 || this.debounceTimers.size > 0) return 'pending';
    return base ?? 'saved';
  }

  private async persistCacheMeta(): Promise<void> {
    try {
      await cacheDb.cacheMeta.put({
        key: 'state',
        datasetEpoch: this.datasetEpoch,
        dataDir: this.state.dataDir ?? undefined,
        lastSavedAt: this.state.lastSavedAt,
        lastBackupAt: this.state.lastBackupAt,
        snapshot: this.state.data,
        revisions: this.revisions,
        migrationReceipts: this.state.migrationReceipts,
        backupHistory: this.state.backupHistory,
        updatedAt: Date.now(),
      });
    } catch {
      // Ignore IndexedDB errors in test environments
    }
  }

  private async loadCacheStateFromIdb(): Promise<void> {
    try {
      const [meta, ops, conflicts] = await Promise.all([
        cacheDb.cacheMeta.get('state'),
        cacheDb.pendingOps.orderBy('createdAt').toArray(),
        cacheDb.conflicts.orderBy('detectedAt').toArray(),
      ]);

      this.pendingOps.clear();
      for (const op of ops) {
        this.pendingOps.set(op.opKey, op);
      }

      if (meta?.snapshot) {
        this.datasetEpoch = meta.datasetEpoch;
        this.revisions = meta.revisions ?? createEmptyRevisions();
        const mergedData = this.overlayPendingOpsOnData(meta.snapshot);
        this.emit({
          initialized: true,
          data: mergedData,
          dataDir: meta.dataDir ?? null,
          lastSavedAt: meta.lastSavedAt ?? null,
          lastBackupAt: meta.lastBackupAt ?? null,
          migrationReceipts: meta.migrationReceipts ?? [],
          backupHistory: meta.backupHistory ?? [],
          conflicts,
          syncStatus: conflicts.length > 0 ? 'conflict' : ops.length > 0 ? 'pending' : 'connecting',
        });
      } else if (conflicts.length > 0 || ops.length > 0) {
        this.emit({
          conflicts,
          syncStatus: conflicts.length > 0 ? 'conflict' : 'pending',
        });
      }
    } catch {
      // Ignore IndexedDB unavailable in Vitest
    }
  }

  private overlayPendingOpsOnData(serverData: LearningDataSnapshot): LearningDataSnapshot {
    const next: LearningDataSnapshot = {
      preferences: { ...serverData.preferences },
      theoryDrafts: { ...serverData.theoryDrafts },
      sqlDrafts: { ...serverData.sqlDrafts },
      mistakeRecords: { ...serverData.mistakeRecords },
      mockExamSessions: [...serverData.mockExamSessions],
      lessonProgress: { ...serverData.lessonProgress },
      attemptHistory: [...serverData.attemptHistory],
    };

    for (const op of this.pendingOps.values()) {
      switch (op.entityType) {
        case 'preference':
          next.preferences[op.entityKey] = op.payload;
          break;
        case 'theoryDraft':
          next.theoryDrafts[op.entityKey] = op.payload as QuestionDraft;
          break;
        case 'sqlDraft':
          next.sqlDrafts[op.entityKey] = op.payload as SqlDraft;
          break;
        case 'mistakeMeta':
          next.mistakeRecords[op.entityKey] = op.payload as MistakeRecord;
          break;
        case 'lessonProgress':
          next.lessonProgress[op.entityKey] = op.payload as LessonProgressRecord;
          break;
        case 'mockExam': {
          const sess = op.payload as MockExamSession;
          const idx = next.mockExamSessions.findIndex((s) => s.sessionId === sess.sessionId);
          if (idx >= 0) {
            next.mockExamSessions[idx] = sess;
          } else {
            next.mockExamSessions = [sess, ...next.mockExamSessions];
          }
          break;
        }
      }
    }

    return next;
  }

  private applyServerBootstrap(bootstrap: Awaited<ReturnType<DataServiceClient['getBootstrap']>>): void {
    const epochChanged =
      Boolean(this.datasetEpoch) &&
      bootstrap.datasetEpoch !== this.datasetEpoch &&
      this.pendingOps.size === 0;

    this.datasetEpoch = bootstrap.datasetEpoch;
    this.revisions = bootstrap.revisions;

    const mergedData = epochChanged
      ? bootstrap.data
      : this.overlayPendingOpsOnData(bootstrap.data);

    const themePref = mergedData.preferences.theme;
    if (themePref === 'ivory' || themePref === 'obsidian') {
      writeThemeMirrorSync(themePref);
    }

    this.emit({
      initialized: true,
      data: mergedData,
      dataDir: bootstrap.dataDir,
      dbFilePath: bootstrap.dbFilePath,
      backupsDir: bootstrap.backupsDir,
      lastSavedAt: bootstrap.lastSavedAt,
      lastBackupAt: bootstrap.lastBackupAt,
      schemaVersion: bootstrap.schemaVersion,
      supportedSchemaVersion: bootstrap.supportedSchemaVersion,
      migrationReceipts: bootstrap.migrationReceipts,
      backupHistory: bootstrap.backupHistory,
      statusMessage: bootstrap.schemaMessage ?? null,
    });
    void this.persistCacheMeta();
  }

  async initialize(): Promise<void> {
    await this.loadCacheStateFromIdb();
    const legacySnapshot = await inspectLegacyIndexedDb();
    this.emit({ hasLegacyIdbData: Boolean(legacySnapshot) });

    try {
      const health = await this.client.getHealth();
      if (health.schemaStatus === 'schema_too_new') {
        this.emit({
          initialized: true,
          syncStatus: 'schema_unsupported',
          schemaVersion: health.schemaVersion,
          supportedSchemaVersion: health.supportedSchemaVersion,
          statusMessage:
            health.message ??
            `Schema SQLite v${health.schemaVersion} mới hơn ứng dụng hiện tại.`,
        });
        return;
      }

      let bootstrap = await this.client.getBootstrap();

      if (legacySnapshot) {
        const receiptId = `idb:${legacySnapshot.sourceOrigin}:${legacySnapshot.sourceDbName}:${legacySnapshot.payloadHash}`;
        const localMarker = await cacheDb.migrationMarkers
          .get(receiptId)
          .catch(() => undefined);
        const serverHasReceipt = bootstrap.migrationReceipts.some(
          (r) => r.receiptId === receiptId && r.verified,
        );

        if (!localMarker || !serverHasReceipt) {
          const migResult = await this.client.migrateIndexedDb(legacySnapshot);
          if (migResult.verified) {
            await cacheDb.migrationMarkers
              .put({
                markerKey: receiptId,
                origin: legacySnapshot.sourceOrigin,
                dbName: legacySnapshot.sourceDbName,
                payloadHash: legacySnapshot.payloadHash,
                receiptId: migResult.receiptId,
                migratedAt: migResult.migratedAt,
              })
              .catch(() => {});
            this.emit({ lastMigrationResult: migResult });
            bootstrap = await this.client.getBootstrap();
          }
        }
      }

      // Check for conflicts on dirty items whose server revision moved ahead while offline
      this.detectOfflineDirtyConflicts(bootstrap.data, bootstrap.revisions);
      this.applyServerBootstrap(bootstrap);

      if (this.pendingOps.size > 0) {
        await this.flushPendingOps();
      } else {
        this.emit({
          syncStatus: this.state.conflicts.length > 0 ? 'conflict' : 'saved',
          statusMessage: null,
        });
      }
      this.retryAttempt = 0;
    } catch (err) {
      // Seed offline UI from legacy IndexedDB if cache had nothing yet
      if (legacySnapshot && Object.keys(this.state.data.theoryDrafts).length === 0 && Object.keys(this.state.data.preferences).length === 0) {
        const seededData: LearningDataSnapshot = {
          preferences: {
            ...legacySnapshot.preferences,
            ...(legacySnapshot.localStorageTheme && legacySnapshot.preferences.theme === undefined
              ? { theme: legacySnapshot.localStorageTheme }
              : {}),
          },
          theoryDrafts: Object.fromEntries(
            legacySnapshot.theoryDrafts.map((d) => [d.questionId, d]),
          ),
          sqlDrafts: Object.fromEntries(legacySnapshot.sqlDrafts.map((d) => [d.questionId, d])),
          mistakeRecords: Object.fromEntries(
            legacySnapshot.mistakeRecords.map((m) => [m.questionId, m]),
          ),
          mockExamSessions: legacySnapshot.mockExamSessions,
          lessonProgress: Object.fromEntries(
            legacySnapshot.lessonProgress.map((l) => [l.articleId, l]),
          ),
          attemptHistory: [],
        };
        this.emit({ initialized: true, data: seededData });
      } else {
        this.emit({ initialized: true });
      }

      const message =
        err instanceof DataServiceApiError
          ? err.message
          : 'Không thể kết nối dịch vụ lưu trữ dữ liệu cục bộ trên máy.';
      this.emit({
        syncStatus: this.state.conflicts.length > 0 ? 'conflict' : 'offline',
        statusMessage: message,
      });
      this.scheduleRetry();
    }
  }

  private detectOfflineDirtyConflicts(
    serverData: LearningDataSnapshot,
    serverRevs: LearningDataRevisions,
  ): void {
    const newConflicts: SyncConflict[] = [];
    for (const op of this.pendingOps.values()) {
      if (op.baseRevision === undefined) continue;
      if (op.entityType === 'theoryDraft') {
        const srvRev = serverRevs.theoryDrafts[op.entityKey] ?? 0;
        const srvItem = serverData.theoryDrafts[op.entityKey];
        if (srvItem && srvRev > op.baseRevision) {
          newConflicts.push({
            conflictId: `conflict:theoryDraft:${op.entityKey}`,
            entityType: 'theoryDraft',
            entityKey: op.entityKey,
            label: `Bài nháp câu ${op.entityKey}`,
            localPayload: op.payload,
            serverPayload: srvItem,
            expectedRevision: op.baseRevision,
            actualRevision: srvRev,
            detectedAt: Date.now(),
          });
          this.pendingOps.delete(op.opKey);
          void cacheDb.pendingOps.delete(op.opKey).catch(() => {});
        }
      } else if (op.entityType === 'sqlDraft') {
        const srvRev = serverRevs.sqlDrafts[op.entityKey] ?? 0;
        const srvItem = serverData.sqlDrafts[op.entityKey];
        if (srvItem && srvRev > op.baseRevision) {
          newConflicts.push({
            conflictId: `conflict:sqlDraft:${op.entityKey}`,
            entityType: 'sqlDraft',
            entityKey: op.entityKey,
            label: `Bài nháp SQL ${op.entityKey}`,
            localPayload: op.payload,
            serverPayload: srvItem,
            expectedRevision: op.baseRevision,
            actualRevision: srvRev,
            detectedAt: Date.now(),
          });
          this.pendingOps.delete(op.opKey);
          void cacheDb.pendingOps.delete(op.opKey).catch(() => {});
        }
      }
    }

    if (newConflicts.length > 0) {
      const merged = [...this.state.conflicts];
      for (const c of newConflicts) {
        if (!merged.some((e) => e.conflictId === c.conflictId)) {
          merged.push(c);
          void cacheDb.conflicts.put(c).catch(() => {});
        }
      }
      this.emit({ conflicts: merged });
    }
  }

  async refreshFromServer(force = false): Promise<void> {
    if (this.state.syncStatus === 'schema_unsupported') return;
    const now = Date.now();
    if (!force && (this.refreshInFlight || now - this.lastFocusRefreshAt < FOCUS_REFRESH_THROTTLE_MS)) {
      return;
    }
    this.lastFocusRefreshAt = now;
    this.refreshInFlight = true;
    try {
      if (this.state.syncStatus === 'offline') {
        this.client.invalidateSession();
      }
      if (this.pendingOps.size > 0 && this.state.syncStatus === 'offline') {
        await this.flushPendingOps();
      }
      const bootstrap = await this.client.getBootstrap();
      if (bootstrap.schemaStatus === 'schema_too_new') {
        this.emit({
          syncStatus: 'schema_unsupported',
          statusMessage: bootstrap.schemaMessage ?? null,
        });
        return;
      }
      this.detectOfflineDirtyConflicts(bootstrap.data, bootstrap.revisions);
      this.applyServerBootstrap(bootstrap);
      if (this.pendingOps.size > 0) {
        await this.flushPendingOps();
      } else {
        this.emit({
          syncStatus: this.state.conflicts.length > 0 ? 'conflict' : 'saved',
          statusMessage: null,
        });
      }
      this.retryAttempt = 0;
    } catch {
      this.emit({ syncStatus: this.state.conflicts.length > 0 ? 'conflict' : 'offline' });
    } finally {
      this.refreshInFlight = false;
    }
  }

  private scheduleRetry(): void {
    if (typeof window === 'undefined' || this.retryTimer !== null) return;
    if (this.pendingOps.size === 0 && this.state.syncStatus !== 'offline') return;
    const delay = RETRY_BACKOFF_MS[Math.min(this.retryAttempt, RETRY_BACKOFF_MS.length - 1)];
    this.retryAttempt += 1;
    this.retryTimer = globalThis.setTimeout(() => {
      this.retryTimer = null;
      if (this.pendingOps.size > 0) {
        void this.flushPendingOps();
      } else {
        void this.refreshFromServer(true);
      }
    }, delay) as unknown as number;
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      globalThis.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private enqueueOp(op: PendingOutboxOp, immediate = false): void {
    if (this.state.syncStatus === 'schema_unsupported') {
      return;
    }
    this.pendingOps.set(op.opKey, op);
    if (this.flushInFlight) {
      this.newOpDuringFlush = true;
    }
    void cacheDb.pendingOps.put(op).catch(() => {});
    void this.persistCacheMeta();

    const existingTimer = this.debounceTimers.get(op.opKey);
    if (existingTimer !== undefined) {
      globalThis.clearTimeout(existingTimer);
      this.debounceTimers.delete(op.opKey);
    }

    if (immediate || typeof window === 'undefined') {
      this.emit({ syncStatus: this.computeEffectiveStatus('saving') });
      void this.flushPendingOps();
      return;
    }

    this.emit({
      syncStatus: this.state.syncStatus === 'offline' ? 'offline' : 'pending',
    });

    const timer = globalThis.setTimeout(() => {
      this.debounceTimers.delete(op.opKey);
      void this.flushPendingOps();
    }, DEBOUNCE_DELAY_MS) as unknown as number;
    this.debounceTimers.set(op.opKey, timer);
  }

  async flushNow(options: { keepalive?: boolean } = {}): Promise<void> {
    for (const timer of this.debounceTimers.values()) {
      globalThis.clearTimeout(timer);
    }
    this.debounceTimers.clear();
    await this.flushPendingOps(options.keepalive ?? false);
  }

  private async flushPendingOps(keepalive = false): Promise<void> {
    if (this.flushInFlight) {
      return this.flushInFlight;
    }
    if (this.pendingOps.size === 0) return;

    this.newOpDuringFlush = false;
    this.flushInFlight = (async () => {
      this.clearRetryTimer();
      this.emit({ syncStatus: this.computeEffectiveStatus('saving') });

      const ops = Array.from(this.pendingOps.values()).sort((a, b) => a.createdAt - b.createdAt);
      for (const op of ops) {
        try {
          const sentUpdatedAt = op.updatedAt;
          await this.dispatchSingleOp(op, keepalive);
          const currentPending = this.pendingOps.get(op.opKey);
          if (!currentPending || currentPending.updatedAt === sentUpdatedAt) {
            this.pendingOps.delete(op.opKey);
            await cacheDb.pendingOps.delete(op.opKey).catch(() => {});
          } else {
            // User continued editing while this op was in flight; carry forward committed revision
            const latestRev = this.getCurrentRevision(currentPending.entityType, currentPending.entityKey);
            this.pendingOps.set(op.opKey, {
              ...currentPending,
              baseRevision: latestRev,
            });
            this.newOpDuringFlush = true;
          }
        } catch (err) {
          if (err instanceof DataServiceApiError) {
            if (err.status === 409 && err.code === 'REVISION_CONFLICT') {
              const details = err.details ?? {};
              const conflict: SyncConflict = {
                conflictId: `conflict:${op.entityType}:${op.entityKey}`,
                entityType:
                  (details.entityType as SyncConflict['entityType']) ??
                  (op.entityType as SyncConflict['entityType']),
                entityKey: op.entityKey,
                label: this.formatConflictLabel(op.entityType, op.entityKey),
                localPayload: op.payload,
                serverPayload: details.serverItem ?? null,
                expectedRevision: Number(details.expectedRevision ?? op.baseRevision ?? 0),
                actualRevision: Number(details.actualRevision ?? 0),
                detectedAt: Date.now(),
              };
              this.pendingOps.delete(op.opKey);
              await cacheDb.pendingOps.delete(op.opKey).catch(() => {});
              await cacheDb.conflicts.put(conflict).catch(() => {});
              const nextConflicts = [
                ...this.state.conflicts.filter((c) => c.conflictId !== conflict.conflictId),
                conflict,
              ];
              this.emit({ conflicts: nextConflicts, syncStatus: 'conflict' });
              continue;
            }

            if (err.status === 409 && err.code === 'SCHEMA_VERSION_UNSUPPORTED') {
              this.emit({
                syncStatus: 'schema_unsupported',
                statusMessage: err.message,
              });
              return;
            }

            if (
              err.status === 409 &&
              (err.code === 'ACTIVE_EXAM_LOCKED_BY_OTHER_BROWSER' ||
                err.code === 'ACTIVE_EXAM_CONFLICT')
            ) {
              this.pendingOps.delete(op.opKey);
              await cacheDb.pendingOps.delete(op.opKey).catch(() => {});
              this.emit({ statusMessage: err.message });
              await this.refreshFromServer(true);
              continue;
            }

            if (err.status === 0 || err.status === 503) {
              this.client.invalidateSession();
              this.emit({
                syncStatus: this.state.conflicts.length > 0 ? 'conflict' : 'offline',
                statusMessage: err.message,
              });
              this.scheduleRetry();
              return;
            }
          }

          this.emit({
            syncStatus: this.state.conflicts.length > 0 ? 'conflict' : 'offline',
          });
          this.scheduleRetry();
          return;
        }
      }

      this.retryAttempt = 0;
      await this.persistCacheMeta();
      this.emit({
        syncStatus: this.computeEffectiveStatus('saved'),
        statusMessage: null,
      });
    })();

    try {
      await this.flushInFlight;
    } finally {
      this.flushInFlight = null;
      if (this.newOpDuringFlush && this.pendingOps.size > 0 && this.debounceTimers.size === 0) {
        this.newOpDuringFlush = false;
        void this.flushPendingOps();
      }
    }
  }

  private getCurrentRevision(entityType: PendingOutboxOp['entityType'], entityKey: string): number {
    switch (entityType) {
      case 'preference':
        return this.revisions.preferences[entityKey] ?? 0;
      case 'theoryDraft':
        return this.revisions.theoryDrafts[entityKey] ?? 0;
      case 'sqlDraft':
        return this.revisions.sqlDrafts[entityKey] ?? 0;
      case 'mistakeMeta':
      case 'mistakeRecord':
        return this.revisions.mistakeRecords[entityKey] ?? 0;
      case 'lessonProgress':
        return this.revisions.lessonProgress[entityKey] ?? 0;
      case 'mockExam':
        return this.revisions.mockExamSessions[entityKey] ?? 0;
      default:
        return 0;
    }
  }

  private formatConflictLabel(entityType: string, entityKey: string): string {
    switch (entityType) {
      case 'theoryDraft':
        return `Bài nháp câu ${entityKey}`;
      case 'sqlDraft':
        return `Bài nháp SQL ${entityKey}`;
      case 'lessonProgress':
        return `Tiến độ bài học ${entityKey}`;
      case 'mistakeMeta':
        return `Sổ tay lỗi sai ${entityKey}`;
      case 'preference':
        return `Cài đặt "${entityKey}"`;
      case 'mockExam':
        return `Phiên thi thử ${entityKey}`;
      default:
        return entityKey;
    }
  }

  private async dispatchSingleOp(op: PendingOutboxOp, keepalive: boolean): Promise<void> {
    switch (op.entityType) {
      case 'preference': {
        const res = await this.client.savePreference(
          op.entityKey,
          op.payload,
          op.force ? undefined : op.baseRevision,
          Boolean(op.force),
        );
        this.revisions.preferences[op.entityKey] = res.revision;
        this.datasetEpoch = res.datasetEpoch;
        this.emit({ lastSavedAt: res.savedAt });
        break;
      }
      case 'theoryDraft': {
        const res = await this.client.saveTheoryDraft(
          op.payload as QuestionDraft,
          op.baseRevision,
          false,
          keepalive,
        );
        this.revisions.theoryDrafts[op.entityKey] = res.revision;
        this.datasetEpoch = res.datasetEpoch;
        this.emit({ lastSavedAt: res.savedAt });
        break;
      }
      case 'sqlDraft': {
        const res = await this.client.saveSqlDraft(
          op.payload as SqlDraft,
          op.baseRevision,
          false,
          keepalive,
        );
        this.revisions.sqlDrafts[op.entityKey] = res.revision;
        this.datasetEpoch = res.datasetEpoch;
        this.emit({ lastSavedAt: res.savedAt });
        break;
      }
      case 'attempt': {
        const res = await this.client.recordAttempt(op.payload as RecordAttemptRequest);
        this.emit({ lastSavedAt: res.savedAt });
        break;
      }
      case 'mistakeRecord': {
        const res = await this.client.recordMistake(op.payload as RecordMistakeRequest);
        this.revisions.mistakeRecords[res.item.questionId] = res.revision;
        this.datasetEpoch = res.datasetEpoch;
        this.emit({
          lastSavedAt: res.savedAt,
          data: {
            ...this.state.data,
            mistakeRecords: {
              ...this.state.data.mistakeRecords,
              [res.item.questionId]: res.item,
            },
          },
        });
        break;
      }
      case 'mistakeMeta': {
        const res = await this.client.updateMistakeMeta(
          op.payload as MistakeRecord,
          op.baseRevision,
        );
        this.revisions.mistakeRecords[op.entityKey] = res.revision;
        this.datasetEpoch = res.datasetEpoch;
        this.emit({ lastSavedAt: res.savedAt });
        break;
      }
      case 'lessonProgress': {
        const res = await this.client.saveLessonProgress(
          op.payload as LessonProgressRecord,
          op.baseRevision,
        );
        this.revisions.lessonProgress[op.entityKey] = res.revision;
        this.datasetEpoch = res.datasetEpoch;
        this.emit({ lastSavedAt: res.savedAt });
        break;
      }
      case 'mockExam': {
        const res = await this.client.saveMockExamSession(
          op.payload as MockExamSession,
          this.clientId,
          op.baseRevision,
          false,
          keepalive,
        );
        this.revisions.mockExamSessions[op.entityKey] = res.revision;
        this.datasetEpoch = res.datasetEpoch;
        const sessions = [...this.state.data.mockExamSessions];
        const idx = sessions.findIndex((s) => s.sessionId === res.item.sessionId);
        if (idx >= 0) sessions[idx] = res.item;
        else sessions.unshift(res.item);
        this.emit({
          lastSavedAt: res.savedAt,
          data: { ...this.state.data, mockExamSessions: sessions },
        });
        break;
      }
    }
  }

  savePreference(key: string, value: unknown, options: { force?: boolean } = {}): void {
    if (key === 'theme' && (value === 'ivory' || value === 'obsidian')) {
      writeThemeMirrorSync(value);
    }
    const nextPrefs = { ...this.state.data.preferences, [key]: value };
    this.emit({ data: { ...this.state.data, preferences: nextPrefs } });
    const opKey = `preference:${key}`;
    const existingOp = this.pendingOps.get(opKey);
    const now = Date.now();
    this.enqueueOp(
      {
        opKey,
        entityType: 'preference',
        entityKey: key,
        payload: value,
        baseRevision: existingOp?.baseRevision ?? this.revisions.preferences[key] ?? 0,
        force: options.force ?? existingOp?.force,
        createdAt: existingOp?.createdAt ?? now,
        updatedAt: now,
      },
      true,
    );
  }

  saveTheoryDraft(draft: QuestionDraft, options: { immediate?: boolean } = {}): void {
    const nextDrafts = { ...this.state.data.theoryDrafts, [draft.questionId]: draft };
    this.emit({ data: { ...this.state.data, theoryDrafts: nextDrafts } });
    const opKey = `theoryDraft:${draft.questionId}`;
    const existingOp = this.pendingOps.get(opKey);
    const now = Date.now();
    this.enqueueOp(
      {
        opKey,
        entityType: 'theoryDraft',
        entityKey: draft.questionId,
        payload: draft,
        baseRevision:
          existingOp?.baseRevision ?? this.revisions.theoryDrafts[draft.questionId] ?? 0,
        createdAt: existingOp?.createdAt ?? now,
        updatedAt: now,
      },
      Boolean(options.immediate),
    );
  }

  saveSqlDraft(draft: SqlDraft, options: { immediate?: boolean } = {}): void {
    const nextDrafts = { ...this.state.data.sqlDrafts, [draft.questionId]: draft };
    this.emit({ data: { ...this.state.data, sqlDrafts: nextDrafts } });
    const opKey = `sqlDraft:${draft.questionId}`;
    const existingOp = this.pendingOps.get(opKey);
    const now = Date.now();
    this.enqueueOp(
      {
        opKey,
        entityType: 'sqlDraft',
        entityKey: draft.questionId,
        payload: draft,
        baseRevision: existingOp?.baseRevision ?? this.revisions.sqlDrafts[draft.questionId] ?? 0,
        createdAt: existingOp?.createdAt ?? now,
        updatedAt: now,
      },
      Boolean(options.immediate),
    );
  }

  recordAttempt(attempt: RecordAttemptRequest): void {
    const attemptId =
      attempt.attemptId || `att_${attempt.questionId}_${attempt.checkedAt}_${Math.random().toString(36).slice(2, 8)}`;
    const record: AttemptHistoryRecord = {
      ...attempt,
      attemptId,
      createdAt: Date.now(),
    };
    this.emit({
      data: {
        ...this.state.data,
        attemptHistory: [record, ...this.state.data.attemptHistory].slice(0, 2000),
      },
    });
    const now = Date.now();
    this.enqueueOp(
      {
        opKey: `attempt:${attemptId}`,
        entityType: 'attempt',
        entityKey: attemptId,
        payload: { ...attempt, attemptId },
        createdAt: now,
        updatedAt: now,
      },
      true,
    );
  }

  recordMistake(payload: RecordMistakeRequest, optimisticRecord: MistakeRecord): void {
    this.emit({
      data: {
        ...this.state.data,
        mistakeRecords: {
          ...this.state.data.mistakeRecords,
          [optimisticRecord.questionId]: optimisticRecord,
        },
      },
    });
    const now = Date.now();
    this.enqueueOp(
      {
        opKey: `mistakeRecord:${payload.questionId}:${payload.timestamp}`,
        entityType: 'mistakeRecord',
        entityKey: payload.questionId,
        payload,
        createdAt: now,
        updatedAt: now,
      },
      true,
    );
  }

  updateMistakeMeta(record: MistakeRecord, options: { immediate?: boolean } = {}): void {
    this.emit({
      data: {
        ...this.state.data,
        mistakeRecords: {
          ...this.state.data.mistakeRecords,
          [record.questionId]: record,
        },
      },
    });
    const opKey = `mistakeMeta:${record.questionId}`;
    const existingOp = this.pendingOps.get(opKey);
    const now = Date.now();
    this.enqueueOp(
      {
        opKey,
        entityType: 'mistakeMeta',
        entityKey: record.questionId,
        payload: record,
        baseRevision:
          existingOp?.baseRevision ?? this.revisions.mistakeRecords[record.questionId] ?? 0,
        createdAt: existingOp?.createdAt ?? now,
        updatedAt: now,
      },
      Boolean(options.immediate),
    );
  }

  saveLessonProgress(record: LessonProgressRecord): void {
    this.emit({
      data: {
        ...this.state.data,
        lessonProgress: {
          ...this.state.data.lessonProgress,
          [record.articleId]: record,
        },
      },
    });
    const opKey = `lessonProgress:${record.articleId}`;
    const existingOp = this.pendingOps.get(opKey);
    const now = Date.now();
    this.enqueueOp(
      {
        opKey,
        entityType: 'lessonProgress',
        entityKey: record.articleId,
        payload: record,
        baseRevision:
          existingOp?.baseRevision ?? this.revisions.lessonProgress[record.articleId] ?? 0,
        createdAt: existingOp?.createdAt ?? now,
        updatedAt: now,
      },
      true,
    );
  }

  saveMockExamSession(
    session: MockExamSession,
    options: { immediate?: boolean } = {},
  ): void {
    const existingList = [...this.state.data.mockExamSessions];
    const idx = existingList.findIndex((s) => s.sessionId === session.sessionId);
    const withOwner =
      session.status === 'in_progress' && !(session as MockExamSession & { ownerClientId?: string }).ownerClientId
        ? ({ ...session, ownerClientId: this.clientId } as MockExamSession)
        : session;
    if (idx >= 0) existingList[idx] = withOwner;
    else existingList.unshift(withOwner);

    this.emit({
      data: {
        ...this.state.data,
        mockExamSessions: existingList,
      },
    });

    const opKey = `mockExam:${session.sessionId}`;
    const existingOp = this.pendingOps.get(opKey);
    const now = Date.now();
    this.enqueueOp(
      {
        opKey,
        entityType: 'mockExam',
        entityKey: session.sessionId,
        payload: withOwner,
        baseRevision:
          existingOp?.baseRevision ?? this.revisions.mockExamSessions[session.sessionId] ?? 0,
        createdAt: existingOp?.createdAt ?? now,
        updatedAt: now,
      },
      Boolean(options.immediate),
    );
  }

  async claimMockExamSession(sessionId: string): Promise<void> {
    const rev = this.revisions.mockExamSessions[sessionId];
    const res = await this.client.claimMockExamSession(sessionId, this.clientId, rev);
    this.revisions.mockExamSessions[sessionId] = res.revision;
    this.datasetEpoch = res.datasetEpoch;
    const nextList = this.state.data.mockExamSessions.map((s) =>
      s.sessionId === sessionId ? res.item : s,
    );
    this.emit({
      lastSavedAt: res.savedAt,
      data: { ...this.state.data, mockExamSessions: nextList },
      syncStatus: this.computeEffectiveStatus('saved'),
    });
    await this.persistCacheMeta();
  }

  async resolveConflict(
    conflictId: string,
    choice: 'server' | 'local' | 'merge',
  ): Promise<void> {
    const conflict = this.state.conflicts.find((c) => c.conflictId === conflictId);
    if (!conflict) return;

    if (choice === 'server') {
      if (conflict.serverPayload) {
        this.applySingleServerPayload(conflict, conflict.serverPayload, conflict.actualRevision);
      }
      await this.removeConflict(conflictId);
      return;
    }

    const payloadToWrite =
      choice === 'merge' ? this.mergeConflictedPayloads(conflict) : conflict.localPayload;

    switch (conflict.entityType) {
      case 'theoryDraft': {
        const res = await this.client.saveTheoryDraft(
          payloadToWrite as QuestionDraft,
          undefined,
          true,
        );
        this.revisions.theoryDrafts[conflict.entityKey] = res.revision;
        this.applySingleServerPayload(conflict, res.item, res.revision);
        break;
      }
      case 'sqlDraft': {
        const res = await this.client.saveSqlDraft(
          payloadToWrite as SqlDraft,
          undefined,
          true,
        );
        this.revisions.sqlDrafts[conflict.entityKey] = res.revision;
        this.applySingleServerPayload(conflict, res.item, res.revision);
        break;
      }
      case 'mistakeMeta': {
        const res = await this.client.updateMistakeMeta(
          payloadToWrite as MistakeRecord,
          undefined,
          true,
        );
        this.revisions.mistakeRecords[conflict.entityKey] = res.revision;
        this.applySingleServerPayload(conflict, res.item, res.revision);
        break;
      }
      case 'lessonProgress': {
        const res = await this.client.saveLessonProgress(
          payloadToWrite as LessonProgressRecord,
          undefined,
          true,
        );
        this.revisions.lessonProgress[conflict.entityKey] = res.revision;
        this.applySingleServerPayload(conflict, res.item, res.revision);
        break;
      }
      case 'preference': {
        const res = await this.client.savePreference(
          conflict.entityKey,
          payloadToWrite,
          undefined,
          true,
        );
        this.revisions.preferences[conflict.entityKey] = res.revision;
        this.applySingleServerPayload(conflict, res.item.value, res.revision);
        break;
      }
      case 'mockExam': {
        const res = await this.client.saveMockExamSession(
          payloadToWrite as MockExamSession,
          this.clientId,
          undefined,
          true,
        );
        this.revisions.mockExamSessions[conflict.entityKey] = res.revision;
        this.applySingleServerPayload(conflict, res.item, res.revision);
        break;
      }
    }

    await this.removeConflict(conflictId);
  }

  private mergeConflictedPayloads(conflict: SyncConflict): unknown {
    if (conflict.entityType === 'theoryDraft' && conflict.serverPayload) {
      const local = conflict.localPayload as QuestionDraft;
      const server = conflict.serverPayload as QuestionDraft;
      const mergedScratch =
        local.scratchpad && server.scratchpad && local.scratchpad !== server.scratchpad
          ? `${server.scratchpad}\n---\n${local.scratchpad}`
          : local.scratchpad || server.scratchpad;
      return {
        ...server,
        ...local,
        answerInput: local.answerInput.trim() ? local.answerInput : server.answerInput,
        scratchpad: mergedScratch,
        bookmarked: local.bookmarked || server.bookmarked,
        revealedHintLevel: Math.max(local.revealedHintLevel, server.revealedHintLevel) as
          | 0
          | 1
          | 2
          | 3,
        updatedAt: Math.max(local.updatedAt, server.updatedAt, Date.now()),
      };
    }
    if (conflict.entityType === 'mistakeMeta' && conflict.serverPayload) {
      const local = conflict.localPayload as MistakeRecord;
      const server = conflict.serverPayload as MistakeRecord;
      const mergedNote =
        local.personalNote && server.personalNote && local.personalNote !== server.personalNote
          ? `${server.personalNote}\n${local.personalNote}`
          : local.personalNote || server.personalNote;
      return {
        ...server,
        personalNote: mergedNote,
        reviewStatus: local.reviewStatus,
      };
    }
    return conflict.localPayload;
  }

  private applySingleServerPayload(
    conflict: SyncConflict,
    item: unknown,
    revision: number,
  ): void {
    const nextData = { ...this.state.data };
    switch (conflict.entityType) {
      case 'theoryDraft':
        nextData.theoryDrafts = {
          ...nextData.theoryDrafts,
          [conflict.entityKey]: item as QuestionDraft,
        };
        this.revisions.theoryDrafts[conflict.entityKey] = revision;
        break;
      case 'sqlDraft':
        nextData.sqlDrafts = { ...nextData.sqlDrafts, [conflict.entityKey]: item as SqlDraft };
        this.revisions.sqlDrafts[conflict.entityKey] = revision;
        break;
      case 'mistakeMeta':
        nextData.mistakeRecords = {
          ...nextData.mistakeRecords,
          [conflict.entityKey]: item as MistakeRecord,
        };
        this.revisions.mistakeRecords[conflict.entityKey] = revision;
        break;
      case 'lessonProgress':
        nextData.lessonProgress = {
          ...nextData.lessonProgress,
          [conflict.entityKey]: item as LessonProgressRecord,
        };
        this.revisions.lessonProgress[conflict.entityKey] = revision;
        break;
      case 'preference':
        nextData.preferences = { ...nextData.preferences, [conflict.entityKey]: item };
        this.revisions.preferences[conflict.entityKey] = revision;
        break;
      case 'mockExam': {
        const s = item as MockExamSession;
        nextData.mockExamSessions = nextData.mockExamSessions.map((cur) =>
          cur.sessionId === s.sessionId ? s : cur,
        );
        this.revisions.mockExamSessions[conflict.entityKey] = revision;
        break;
      }
    }
    this.emit({ data: nextData, lastSavedAt: Date.now() });
    void this.persistCacheMeta();
  }

  private async removeConflict(conflictId: string): Promise<void> {
    await cacheDb.conflicts.delete(conflictId).catch(() => {});
    const remaining = this.state.conflicts.filter((c) => c.conflictId !== conflictId);
    this.emit({
      conflicts: remaining,
      syncStatus: remaining.length > 0 ? 'conflict' : this.computeEffectiveStatus('saved'),
    });
  }

  async exportBackup(): Promise<BackupExportResponse> {
    await this.flushNow();
    const res = await this.client.exportBackup();
    await this.refreshFromServer(true);
    return res;
  }

  async previewBackup(
    envelope: unknown,
    knownIds?: {
      theoryQuestionIds?: string[];
      sqlQuestionIds?: string[];
      lessonArticleIds?: string[];
    },
  ): Promise<BackupPreviewResponse> {
    return await this.client.previewBackup({ envelope, knownIds });
  }

  async importBackup(
    envelope: unknown,
    mode: 'merge' | 'replace',
    confirmReplace = false,
  ): Promise<BackupImportResponse> {
    await this.flushNow();
    const res = await this.client.importBackup({ envelope, mode, confirmReplace });
    if (mode === 'replace') {
      this.pendingOps.clear();
      await cacheDb.pendingOps.clear().catch(() => {});
      await cacheDb.conflicts.clear().catch(() => {});
    }
    const bootstrap = await this.client.getBootstrap();
    this.datasetEpoch = bootstrap.datasetEpoch;
    this.applyServerBootstrap(bootstrap);
    this.emit({ syncStatus: 'saved', conflicts: [] });
    return res;
  }

  async resetAllData(): Promise<void> {
    for (const timer of this.debounceTimers.values()) {
      globalThis.clearTimeout(timer);
    }
    this.debounceTimers.clear();
    this.pendingOps.clear();
    await Promise.all([
      cacheDb.pendingOps.clear().catch(() => {}),
      cacheDb.conflicts.clear().catch(() => {}),
      cacheDb.cacheMeta.clear().catch(() => {}),
    ]);
    clearThemeMirrorSync();

    try {
      const res = await this.client.resetAllData();
      this.datasetEpoch = res.datasetEpoch;
      const bootstrap = await this.client.getBootstrap();
      this.applyServerBootstrap(bootstrap);
      this.emit({ syncStatus: 'saved', conflicts: [] });
    } catch (err) {
      if (err instanceof DataServiceApiError && err.status === 409) {
        throw err;
      }
      this.revisions = createEmptyRevisions();
      this.emit({
        data: createEmptySnapshot(),
        conflicts: [],
        syncStatus: 'offline',
      });
    }
  }
}
