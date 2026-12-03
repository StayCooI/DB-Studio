import type {
  AttemptHistoryRecord,
  BackupExportResponse,
  BackupHistoryEntry,
  BackupImportResponse,
  BackupPreviewResponse,
  DataBootstrapResponse,
  IndexedDbMigrationResponse,
  LearningDataRevisions,
  LearningDataSnapshot,
  MigrationReceiptSummary,
  RecordAttemptRequest,
  RecordMistakeRequest,
  SyncConflict,
  SyncStatus,
  UpdateCheckResult,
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
  type CacheMetaState,
  type LocalMigrationMarker,
  type PendingOutboxOp,
} from './db';
import { DataServiceApiError, DataServiceClient } from './dataServiceClient';

export interface PersistentStorageSnapshot {
  initialized: boolean;
  syncStatus: SyncStatus;
  pendingCount: number;
  conflicts: SyncConflict[];
  clientId: string;
  runtimePlatform: string | null;
  runtimeArch: string | null;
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

export interface OutboxPersistence {
  loadAll(): Promise<{
    meta: CacheMetaState | undefined;
    pendingOps: PendingOutboxOp[];
    conflicts: SyncConflict[];
  }>;
  saveMeta(meta: CacheMetaState): Promise<void>;
  putPendingOp(
    op: PendingOutboxOp,
    meta?: CacheMetaState,
    options?: { allowCrossTabOverwrite?: boolean },
  ): Promise<void>;
  deletePendingOp(opKey: string, expectedOpSeq?: number, expectedOpId?: string): Promise<void>;
  commitConflictAndClearPending(
    opKey: string,
    expectedOpSeq: number | undefined,
    conflict: SyncConflict,
    expectedOpId?: string,
  ): Promise<void>;
  putConflict(conflict: SyncConflict): Promise<void>;
  deleteConflict(conflictId: string): Promise<void>;
  getMigrationMarker(markerKey: string): Promise<LocalMigrationMarker | undefined>;
  putMigrationMarker(marker: LocalMigrationMarker): Promise<void>;
  clearAllAfterReset(meta: CacheMetaState): Promise<void>;
  clearOnReplaceImport(meta: CacheMetaState): Promise<void>;
}

export interface StorageManagerOptions {
  clientId?: string;
  outbox?: OutboxPersistence;
}

export interface DestructiveActionOptions {
  discardPending?: boolean;
}

function isIndexedDbAvailable(): boolean {
  return typeof globalThis !== 'undefined' && typeof globalThis.indexedDB !== 'undefined';
}

function sortPendingOps(ops: PendingOutboxOp[]): PendingOutboxOp[] {
  return ops.sort((a, b) => {
    const seqDiff = (a.opSeq ?? 0) - (b.opSeq ?? 0);
    if (seqDiff !== 0) return seqDiff;
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
    return a.updatedAt - b.updatedAt;
  });
}

function generateClientToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tok_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

function isSnapshotEmpty(data: LearningDataSnapshot): boolean {
  return (
    Object.keys(data.preferences).length === 0 &&
    Object.keys(data.theoryDrafts).length === 0 &&
    Object.keys(data.sqlDrafts).length === 0 &&
    Object.keys(data.mistakeRecords).length === 0 &&
    data.mockExamSessions.length === 0 &&
    Object.keys(data.lessonProgress).length === 0 &&
    data.attemptHistory.length === 0
  );
}

class DexieOutboxPersistence implements OutboxPersistence {
  async loadAll(): Promise<{
    meta: CacheMetaState | undefined;
    pendingOps: PendingOutboxOp[];
    conflicts: SyncConflict[];
  }> {
    if (!isIndexedDbAvailable()) {
      return { meta: undefined, pendingOps: [], conflicts: [] };
    }
    const [meta, pendingOps, conflicts] = await Promise.all([
      cacheDb.cacheMeta.get('state'),
      cacheDb.pendingOps.orderBy('createdAt').toArray(),
      cacheDb.conflicts.orderBy('detectedAt').toArray(),
    ]);
    return {
      meta,
      pendingOps: sortPendingOps(pendingOps),
      conflicts,
    };
  }

  async saveMeta(meta: CacheMetaState): Promise<void> {
    if (!isIndexedDbAvailable()) return;
    await cacheDb.transaction('rw', [cacheDb.cacheMeta], async () => {
      const existing = await cacheDb.cacheMeta.get(meta.key);
      const mergedLastOpSeq = Math.max(existing?.lastOpSeq ?? 0, meta.lastOpSeq ?? 0);
      await cacheDb.cacheMeta.put({
        ...meta,
        lastOpSeq: mergedLastOpSeq,
      });
    });
  }

  async putPendingOp(
    op: PendingOutboxOp,
    meta?: CacheMetaState,
    options: { allowCrossTabOverwrite?: boolean } = {},
  ): Promise<void> {
    if (!isIndexedDbAvailable()) return;
    await cacheDb.transaction('rw', [cacheDb.pendingOps, cacheDb.cacheMeta], async () => {
      const existing = await cacheDb.pendingOps.get(op.opKey);
      if (existing) {
        const sameTab = !existing.tabId || !op.tabId || existing.tabId === op.tabId;
        if (
          sameTab &&
          existing.opSeq !== undefined &&
          op.opSeq !== undefined &&
          existing.opSeq > op.opSeq
        ) {
          return;
        }
        if (!sameTab && options.allowCrossTabOverwrite === false) {
          return;
        }
      }
      await cacheDb.pendingOps.put(op);
      if (meta) {
        const existingMeta = await cacheDb.cacheMeta.get(meta.key);
        await cacheDb.cacheMeta.put({
          ...meta,
          lastOpSeq: Math.max(existingMeta?.lastOpSeq ?? 0, meta.lastOpSeq ?? 0, op.opSeq ?? 0),
        });
      }
    });
  }

  async deletePendingOp(
    opKey: string,
    expectedOpSeq?: number,
    expectedOpId?: string,
  ): Promise<void> {
    if (!isIndexedDbAvailable()) return;
    await cacheDb.transaction('rw', [cacheDb.pendingOps], async () => {
      const existing = await cacheDb.pendingOps.get(opKey);
      if (!existing) return;
      if (
        expectedOpId !== undefined &&
        existing.opId !== undefined &&
        existing.opId !== expectedOpId
      ) {
        return;
      }
      if (
        expectedOpSeq !== undefined &&
        existing.opSeq !== undefined &&
        existing.opSeq !== expectedOpSeq
      ) {
        return;
      }
      await cacheDb.pendingOps.delete(opKey);
    });
  }

  async commitConflictAndClearPending(
    opKey: string,
    expectedOpSeq: number | undefined,
    conflict: SyncConflict,
    expectedOpId?: string,
  ): Promise<void> {
    if (!isIndexedDbAvailable()) return;
    await cacheDb.transaction('rw', [cacheDb.pendingOps, cacheDb.conflicts], async () => {
      const existing = await cacheDb.pendingOps.get(opKey);
      if (
        existing &&
        expectedOpId !== undefined &&
        existing.opId !== undefined &&
        existing.opId !== expectedOpId
      ) {
        throw new Error('NEWER_OP_QUEUED');
      }
      if (
        existing &&
        expectedOpSeq !== undefined &&
        existing.opSeq !== undefined &&
        existing.opSeq !== expectedOpSeq
      ) {
        throw new Error('NEWER_OP_QUEUED');
      }
      await cacheDb.conflicts.put(conflict);
      await cacheDb.pendingOps.delete(opKey);
    });
  }

  async putConflict(conflict: SyncConflict): Promise<void> {
    if (!isIndexedDbAvailable()) return;
    await cacheDb.conflicts.put(conflict);
  }

  async deleteConflict(conflictId: string): Promise<void> {
    if (!isIndexedDbAvailable()) return;
    await cacheDb.conflicts.delete(conflictId);
  }

  async getMigrationMarker(markerKey: string): Promise<LocalMigrationMarker | undefined> {
    if (!isIndexedDbAvailable()) return undefined;
    return await cacheDb.migrationMarkers.get(markerKey);
  }

  async putMigrationMarker(marker: LocalMigrationMarker): Promise<void> {
    if (!isIndexedDbAvailable()) return;
    await cacheDb.migrationMarkers.put(marker);
  }

  async clearAllAfterReset(meta: CacheMetaState): Promise<void> {
    if (!isIndexedDbAvailable()) return;
    await cacheDb.transaction(
      'rw',
      [cacheDb.pendingOps, cacheDb.conflicts, cacheDb.cacheMeta],
      async () => {
        await cacheDb.pendingOps.clear();
        await cacheDb.conflicts.clear();
        await cacheDb.cacheMeta.put(meta);
      },
    );
  }

  async clearOnReplaceImport(meta: CacheMetaState): Promise<void> {
    if (!isIndexedDbAvailable()) return;
    await cacheDb.transaction(
      'rw',
      [cacheDb.pendingOps, cacheDb.conflicts, cacheDb.cacheMeta],
      async () => {
        await cacheDb.pendingOps.clear();
        await cacheDb.conflicts.clear();
        await cacheDb.cacheMeta.put(meta);
      },
    );
  }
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
  private readonly outbox: OutboxPersistence;
  readonly clientId: string;
  readonly tabId: string = generateClientToken();

  private listeners = new Set<(state: PersistentStorageSnapshot) => void>();
  private state: PersistentStorageSnapshot;
  private revisions: LearningDataRevisions = createEmptyRevisions();
  private datasetEpoch: string | undefined;
  private legacyMigrationBlocked = false;
  private nextOpSeq = 1;
  private pendingOps = new Map<string, PendingOutboxOp>();
  private debounceTimers = new Map<string, number>();
  private flushInFlight: Promise<void> | null = null;
  private refreshInFlightPromise: Promise<void> | null = null;
  private destructiveInFlight = false;
  private retryTimer: number | null = null;
  private retryAttempt = 0;
  private lastFocusRefreshAt = 0;
  private persistChain: Promise<void> = Promise.resolve();
  private outboxPersistenceError: string | null = null;

  constructor(client = new DataServiceClient(), options: StorageManagerOptions = {}) {
    this.client = client;
    this.outbox = options.outbox ?? new DexieOutboxPersistence();
    this.clientId = options.clientId ?? getOrCreateClientProfileId();
    this.state = {
      initialized: false,
      syncStatus: 'connecting',
      pendingCount: 0,
      conflicts: [],
      clientId: this.clientId,
      runtimePlatform: null,
      runtimeArch: null,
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
    const nextConflicts = patch.conflicts ?? this.state.conflicts;
    const nextState: PersistentStorageSnapshot = {
      ...this.state,
      ...patch,
      conflicts: nextConflicts,
      pendingCount: this.pendingOps.size,
    };
    if (
      (this.pendingOps.size > 0 || this.debounceTimers.size > 0 || this.outboxPersistenceError) &&
      nextState.syncStatus === 'saved'
    ) {
      nextState.syncStatus = nextConflicts.length > 0 ? 'conflict' : 'pending';
    }
    this.state = nextState;
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  getSnapshot(): PersistentStorageSnapshot {
    return this.state;
  }

  private computeEffectiveStatus(base?: SyncStatus, conflictsOverride?: SyncConflict[]): SyncStatus {
    if (this.state.syncStatus === 'schema_unsupported') return 'schema_unsupported';
    const activeConflicts = conflictsOverride ?? this.state.conflicts;
    if (activeConflicts.length > 0) return 'conflict';
    if (base === 'offline') return 'offline';
    if (base === 'saving') return 'saving';
    if (this.pendingOps.size > 0 || this.debounceTimers.size > 0) return 'pending';
    if (this.outboxPersistenceError) return 'pending';
    return base ?? 'saved';
  }

  private buildCacheMeta(snapshotOverride?: LearningDataSnapshot): CacheMetaState {
    return {
      key: 'state',
      datasetEpoch: this.datasetEpoch,
      legacyMigrationBlocked: this.legacyMigrationBlocked,
      lastOpSeq: Math.max(0, this.nextOpSeq - 1),
      dataDir: this.state.dataDir ?? undefined,
      lastSavedAt: this.state.lastSavedAt,
      lastBackupAt: this.state.lastBackupAt,
      snapshot: snapshotOverride ?? this.state.data,
      revisions: this.revisions,
      migrationReceipts: this.state.migrationReceipts,
      backupHistory: this.state.backupHistory,
      updatedAt: Date.now(),
    };
  }

  private enqueuePersistTask<T>(task: () => Promise<T>): Promise<T> {
    const run = this.persistChain.then(task, task);
    this.persistChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async persistCacheMeta(): Promise<void> {
    try {
      await this.enqueuePersistTask(() => this.outbox.saveMeta(this.buildCacheMeta()));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Lỗi ghi cacheMeta.';
      this.outboxPersistenceError = msg;
      this.emit({
        syncStatus: this.computeEffectiveStatus(this.state.syncStatus),
        statusMessage: `Cảnh báo bộ nhớ trình duyệt: ${msg}`,
      });
    }
  }

  private async loadCacheStateFromIdb(): Promise<void> {
    try {
      const { meta, pendingOps, conflicts } = await this.outbox.loadAll();

      this.pendingOps.clear();
      let maxSeq = meta?.lastOpSeq ?? 0;
      for (const op of sortPendingOps(pendingOps)) {
        this.pendingOps.set(op.opKey, op);
        if (typeof op.opSeq === 'number' && op.opSeq > maxSeq) {
          maxSeq = op.opSeq;
        }
      }
      this.nextOpSeq = Math.max(this.nextOpSeq, maxSeq + 1);
      if (meta?.legacyMigrationBlocked) {
        this.legacyMigrationBlocked = true;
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
          syncStatus: conflicts.length > 0 ? 'conflict' : pendingOps.length > 0 ? 'pending' : 'connecting',
        });
      } else if (conflicts.length > 0 || pendingOps.length > 0) {
        this.emit({
          conflicts,
          syncStatus: conflicts.length > 0 ? 'conflict' : 'pending',
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Không thể đọc bộ nhớ trình duyệt (IndexedDB).';
      this.outboxPersistenceError = msg;
      this.emit({
        statusMessage: msg,
      });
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

  private applyServerBootstrap(bootstrap: DataBootstrapResponse): void {
    const epochChanged =
      Boolean(this.datasetEpoch) &&
      bootstrap.datasetEpoch !== this.datasetEpoch &&
      this.pendingOps.size === 0;

    this.datasetEpoch = bootstrap.datasetEpoch;
    if (bootstrap.legacyMigrationBlocked !== undefined) {
      this.legacyMigrationBlocked = Boolean(bootstrap.legacyMigrationBlocked);
    }
    this.revisions = bootstrap.revisions;

    const mergedData = epochChanged
      ? bootstrap.data
      : this.overlayPendingOpsOnData(bootstrap.data);

    const themePref = mergedData.preferences.theme;
    if (themePref === 'ivory' || themePref === 'obsidian') {
      writeThemeMirrorSync(themePref);
    } else if (epochChanged) {
      clearThemeMirrorSync();
    }

    this.emit({
      initialized: true,
      data: mergedData,
      runtimePlatform: bootstrap.runtimePlatform ?? this.state.runtimePlatform,
      runtimeArch: bootstrap.runtimeArch ?? this.state.runtimeArch,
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
      this.legacyMigrationBlocked = Boolean(bootstrap.legacyMigrationBlocked);

      if (legacySnapshot && !bootstrap.legacyMigrationBlocked && !this.legacyMigrationBlocked) {
        const receiptId = `idb:${legacySnapshot.sourceOrigin}:${legacySnapshot.sourceDbName}:${legacySnapshot.payloadHash}`;
        const localMarker = await this.outbox.getMigrationMarker(receiptId).catch(() => undefined);
        const serverHasReceipt = bootstrap.migrationReceipts.some(
          (r) => r.receiptId === receiptId && r.verified,
        );

        if (!localMarker || !serverHasReceipt) {
          try {
            const migResult = await this.client.migrateIndexedDb(legacySnapshot);
            if (migResult.verified) {
              await this.outbox
                .putMigrationMarker({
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
          } catch (migErr) {
            if (migErr instanceof DataServiceApiError && migErr.code === 'LEGACY_MIGRATION_BLOCKED') {
              this.legacyMigrationBlocked = true;
            } else {
              throw migErr;
            }
          }
        }
      }

      await this.reconcilePendingOpsWithBootstrap(bootstrap);
      this.applyServerBootstrap(bootstrap);

      if (this.pendingOps.size > 0 && Array.from(this.pendingOps.keys()).some((k) => !this.debounceTimers.has(k))) {
        await this.flushPendingOps();
      } else {
        this.emit({
          syncStatus: this.computeEffectiveStatus('saved'),
          statusMessage: this.outboxPersistenceError,
        });
      }
      this.retryAttempt = 0;
    } catch (err) {
      // Seed offline UI from legacy IndexedDB ONLY if not suppressed after a prior reset/replace
      if (
        !this.legacyMigrationBlocked &&
        legacySnapshot &&
        Object.keys(this.state.data.theoryDrafts).length === 0 &&
        Object.keys(this.state.data.preferences).length === 0
      ) {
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

  private findServerPayloadForEntity(
    serverData: LearningDataSnapshot,
    entityType: PendingOutboxOp['entityType'],
    entityKey: string,
  ): unknown {
    switch (entityType) {
      case 'preference':
        return entityKey in serverData.preferences
          ? { key: entityKey, value: serverData.preferences[entityKey] }
          : null;
      case 'theoryDraft':
        return serverData.theoryDrafts[entityKey] ?? null;
      case 'sqlDraft':
        return serverData.sqlDrafts[entityKey] ?? null;
      case 'mistakeMeta':
      case 'mistakeRecord':
        return serverData.mistakeRecords[entityKey] ?? null;
      case 'lessonProgress':
        return serverData.lessonProgress[entityKey] ?? null;
      case 'mockExam':
        return serverData.mockExamSessions.find((s) => s.sessionId === entityKey) ?? null;
      default:
        return null;
    }
  }

  private getRevisionFromMap(
    serverRevs: LearningDataRevisions,
    entityType: PendingOutboxOp['entityType'],
    entityKey: string,
  ): number {
    switch (entityType) {
      case 'preference':
        return serverRevs.preferences[entityKey] ?? 0;
      case 'theoryDraft':
        return serverRevs.theoryDrafts[entityKey] ?? 0;
      case 'sqlDraft':
        return serverRevs.sqlDrafts[entityKey] ?? 0;
      case 'mistakeMeta':
      case 'mistakeRecord':
        return serverRevs.mistakeRecords[entityKey] ?? 0;
      case 'lessonProgress':
        return serverRevs.lessonProgress[entityKey] ?? 0;
      case 'mockExam':
        return serverRevs.mockExamSessions[entityKey] ?? 0;
      default:
        return 0;
    }
  }

  private async movePendingOpToConflict(
    op: PendingOutboxOp,
    conflict: SyncConflict,
  ): Promise<boolean> {
    const expectedSeq = op.opSeq;
    const expectedId = op.opId;
    try {
      await this.enqueuePersistTask(() =>
        this.outbox.commitConflictAndClearPending(op.opKey, expectedSeq, conflict, expectedId),
      );
      const currentPending = this.pendingOps.get(op.opKey);
      if (
        currentPending &&
        ((expectedId !== undefined && currentPending.opId !== expectedId) ||
          (expectedSeq !== undefined && currentPending.opSeq !== expectedSeq))
      ) {
        // Newer edit queued while IDB transaction was running; keep newer op!
        return false;
      }
      this.pendingOps.delete(op.opKey);
      const nextConflicts = [
        ...this.state.conflicts.filter((c) => c.conflictId !== conflict.conflictId),
        conflict,
      ];
      this.outboxPersistenceError = null;
      this.emit({ conflicts: nextConflicts, syncStatus: 'conflict' });
      return true;
    } catch (persistErr) {
      if (persistErr instanceof Error && persistErr.message === 'NEWER_OP_QUEUED') {
        return false;
      }
      // Interrupted conflict persistence: NEVER delete latest payload from pendingOps!
      const msg = persistErr instanceof Error ? persistErr.message : 'Lỗi lưu xung đột xuống IndexedDB.';
      this.outboxPersistenceError = msg;
      const nextConflicts = [
        ...this.state.conflicts.filter((c) => c.conflictId !== conflict.conflictId),
        conflict,
      ];
      this.emit({
        conflicts: nextConflicts,
        syncStatus: 'conflict',
        statusMessage: `Không thể ghi xung đột xuống IndexedDB (${msg}); bản nháp mới nhất vẫn được giữ an toàn trong hàng đợi.`,
      });
      return false;
    }
  }

  private async reconcilePendingOpsWithBootstrap(bootstrap: DataBootstrapResponse): Promise<void> {
    const snapshotOps = sortPendingOps(Array.from(this.pendingOps.values()));

    for (const op of snapshotOps) {
      const liveOp = this.pendingOps.get(op.opKey);
      if (!liveOp || liveOp.opSeq !== op.opSeq) continue;

      // 1. Stale dataset epoch check (after reset or replace backup from another tab/browser)
      if (liveOp.datasetEpoch && liveOp.datasetEpoch !== bootstrap.datasetEpoch) {
        const timer = this.debounceTimers.get(liveOp.opKey);
        if (timer !== undefined) {
          globalThis.clearTimeout(timer);
          this.debounceTimers.delete(liveOp.opKey);
        }
        const srvItem = this.findServerPayloadForEntity(
          bootstrap.data,
          liveOp.entityType,
          liveOp.entityKey,
        );
        const srvRev = this.getRevisionFromMap(
          bootstrap.revisions,
          liveOp.entityType,
          liveOp.entityKey,
        );
        const conflict: SyncConflict = {
          conflictId: `conflict:epoch:${liveOp.entityType}:${liveOp.entityKey}`,
          kind: 'stale_dataset_epoch',
          entityType: liveOp.entityType,
          entityKey: liveOp.entityKey,
          label: this.formatConflictLabel(liveOp.entityType, liveOp.entityKey),
          localPayload: liveOp.payload,
          serverPayload: srvItem,
          expectedRevision: liveOp.baseRevision ?? 0,
          actualRevision: srvRev,
          expectedDatasetEpoch: liveOp.datasetEpoch,
          actualDatasetEpoch: bootstrap.datasetEpoch,
          detectedAt: Date.now(),
        };
        await this.movePendingOpToConflict(liveOp, conflict);
        continue;
      }

      // 2. Revision conflict check while offline (same epoch, server moved ahead)
      if (
        !liveOp.force &&
        liveOp.baseRevision !== undefined &&
        liveOp.entityType !== 'attempt' &&
        liveOp.entityType !== 'mistakeRecord'
      ) {
        const srvRev = this.getRevisionFromMap(
          bootstrap.revisions,
          liveOp.entityType,
          liveOp.entityKey,
        );
        const srvItem = this.findServerPayloadForEntity(
          bootstrap.data,
          liveOp.entityType,
          liveOp.entityKey,
        );
        const diverged =
          srvRev > liveOp.baseRevision || (liveOp.baseRevision > 0 && srvRev === 0);
        if (diverged) {
          const timer = this.debounceTimers.get(liveOp.opKey);
          if (timer !== undefined) {
            globalThis.clearTimeout(timer);
            this.debounceTimers.delete(liveOp.opKey);
          }
          const conflict: SyncConflict = {
            conflictId: `conflict:${liveOp.entityType}:${liveOp.entityKey}`,
            kind: 'revision_conflict',
            entityType: liveOp.entityType,
            entityKey: liveOp.entityKey,
            label: this.formatConflictLabel(liveOp.entityType, liveOp.entityKey),
            localPayload: liveOp.payload,
            serverPayload: srvItem,
            expectedRevision: liveOp.baseRevision,
            actualRevision: srvRev,
            expectedDatasetEpoch: liveOp.datasetEpoch,
            actualDatasetEpoch: bootstrap.datasetEpoch,
            detectedAt: Date.now(),
          };
          await this.movePendingOpToConflict(liveOp, conflict);
        }
      }
    }
  }

  private async syncBootstrapOnly(): Promise<DataBootstrapResponse | null> {
    const bootstrap = await this.client.getBootstrap();
    if (bootstrap.schemaStatus === 'schema_too_new') {
      this.emit({
        syncStatus: 'schema_unsupported',
        statusMessage: bootstrap.schemaMessage ?? null,
      });
      return null;
    }
    await this.reconcilePendingOpsWithBootstrap(bootstrap);
    this.applyServerBootstrap(bootstrap);
    return bootstrap;
  }

  async refreshFromServer(force = false): Promise<void> {
    if (this.state.syncStatus === 'schema_unsupported') return;
    if (this.refreshInFlightPromise) {
      return this.refreshInFlightPromise;
    }
    const now = Date.now();
    if (!force && now - this.lastFocusRefreshAt < FOCUS_REFRESH_THROTTLE_MS) {
      return;
    }
    this.lastFocusRefreshAt = now;

    this.refreshInFlightPromise = (async () => {
      try {
        if (this.flushInFlight) {
          await this.flushInFlight.catch(() => {});
        }
        if (this.state.syncStatus === 'offline') {
          this.client.invalidateSession();
        }
        const bootstrap = await this.syncBootstrapOnly();
        if (!bootstrap) return;

        const hasImmediatePending = Array.from(this.pendingOps.keys()).some(
          (k) => !this.debounceTimers.has(k),
        );
        if (hasImmediatePending) {
          await this.flushPendingOps();
        } else {
          this.emit({
            syncStatus: this.computeEffectiveStatus('saved'),
            statusMessage: this.outboxPersistenceError,
          });
        }
        this.retryAttempt = 0;
      } catch {
        this.emit({ syncStatus: this.state.conflicts.length > 0 ? 'conflict' : 'offline' });
      }
    })();

    try {
      await this.refreshInFlightPromise;
    } finally {
      this.refreshInFlightPromise = null;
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
    if (this.state.syncStatus === 'schema_unsupported' || this.destructiveInFlight) {
      return;
    }
    const opSeq = this.nextOpSeq;
    this.nextOpSeq += 1;
    const assignedOp: PendingOutboxOp = {
      ...op,
      opId: op.opId ?? generateClientToken(),
      tabId: this.tabId,
      opSeq,
      datasetEpoch: op.datasetEpoch ?? this.datasetEpoch,
    };

    this.pendingOps.set(assignedOp.opKey, assignedOp);

    const metaSnapshot = this.buildCacheMeta();
    void this.enqueuePersistTask(async () => {
      try {
        await this.outbox.putPendingOp(assignedOp, metaSnapshot);
        this.outboxPersistenceError = null;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Không thể lưu hàng đợi IndexedDB.';
        this.outboxPersistenceError = msg;
        this.emit({
          syncStatus: this.computeEffectiveStatus(this.state.syncStatus),
          statusMessage: `Cảnh báo: không thể ghi hàng đợi IndexedDB (${msg}). Dữ liệu vẫn giữ tạm trên bộ nhớ.`,
        });
      }
    });

    const existingTimer = this.debounceTimers.get(assignedOp.opKey);
    if (existingTimer !== undefined) {
      globalThis.clearTimeout(existingTimer);
      this.debounceTimers.delete(assignedOp.opKey);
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
      this.debounceTimers.delete(assignedOp.opKey);
      void this.flushPendingOps();
    }, DEBOUNCE_DELAY_MS) as unknown as number;
    this.debounceTimers.set(assignedOp.opKey, timer);
  }

  async flushNow(options: { keepalive?: boolean } = {}): Promise<void> {
    for (const timer of this.debounceTimers.values()) {
      globalThis.clearTimeout(timer);
    }
    this.debounceTimers.clear();
    await this.persistChain;
    await this.flushPendingOps(options.keepalive ?? false);
    await this.persistChain;
  }

  private async flushPendingOps(keepalive = false): Promise<void> {
    if (this.flushInFlight) {
      return this.flushInFlight;
    }
    if (this.pendingOps.size === 0 || this.destructiveInFlight) return;

    let needsServerResyncAfterFlush = false;

    this.flushInFlight = (async () => {
      this.clearRetryTimer();
      this.emit({ syncStatus: this.computeEffectiveStatus('saving') });

      while (true) {
        const eligibleOps = sortPendingOps(
          Array.from(this.pendingOps.values()).filter((op) => !this.debounceTimers.has(op.opKey)),
        );
        if (eligibleOps.length === 0) {
          break;
        }

        let stopLoop = false;

        for (const queuedOp of eligibleOps) {
          if (this.debounceTimers.has(queuedOp.opKey)) {
            continue;
          }
          const liveOp = this.pendingOps.get(queuedOp.opKey);
          if (
            !liveOp ||
            liveOp.opSeq !== queuedOp.opSeq ||
            (queuedOp.opId !== undefined && liveOp.opId !== queuedOp.opId)
          ) {
            continue;
          }

          const sentOpSeq = liveOp.opSeq;
          const sentOpId = liveOp.opId;
          const isSameInFlightOp = (candidate: PendingOutboxOp | undefined) =>
            Boolean(
              candidate &&
                candidate.opSeq === sentOpSeq &&
                (sentOpId === undefined || candidate.opId === sentOpId),
            );
          try {
            const dispatched = await this.dispatchSingleOp(liveOp, keepalive);
            const currentPending = this.pendingOps.get(liveOp.opKey);

            if (!currentPending) {
              // No-op
            } else if (isSameInFlightOp(currentPending)) {
              try {
                await this.enqueuePersistTask(() =>
                  this.outbox.deletePendingOp(liveOp.opKey, sentOpSeq, sentOpId),
                );
                const afterDelete = this.pendingOps.get(liveOp.opKey);
                if (isSameInFlightOp(afterDelete)) {
                  this.pendingOps.delete(liveOp.opKey);
                } else if (afterDelete) {
                  await this.rebasePendingOpAndPersist(
                    afterDelete,
                    dispatched.revision,
                    dispatched.datasetEpoch,
                  );
                }
              } catch (persistErr) {
                const msg =
                  persistErr instanceof Error ? persistErr.message : 'Lỗi xóa hàng đợi IndexedDB.';
                this.outboxPersistenceError = msg;
                this.emit({
                  syncStatus: this.computeEffectiveStatus('pending'),
                  statusMessage: msg,
                });
                stopLoop = true;
                break;
              }
            } else {
              // User continued editing while op A was in flight: carry forward revision & epoch to B
              await this.rebasePendingOpAndPersist(
                currentPending,
                dispatched.revision,
                dispatched.datasetEpoch,
              );
            }
          } catch (err) {
            if (err instanceof DataServiceApiError) {
              if (err.status === 409 && err.code === 'REVISION_CONFLICT') {
                const details = err.details ?? {};
                const currentPending = this.pendingOps.get(liveOp.opKey);

                if (currentPending && !isSameInFlightOp(currentPending)) {
                  // A is obsolete; newer op B is queued — NEVER delete B!
                  // Let B flush next (preserving B.payload cleanly for save or conflict).
                  continue;
                }

                const conflict: SyncConflict = {
                  conflictId: `conflict:${liveOp.entityType}:${liveOp.entityKey}`,
                  kind: 'revision_conflict',
                  entityType:
                    (details.entityType as SyncConflict['entityType']) ?? liveOp.entityType,
                  entityKey: liveOp.entityKey,
                  label: this.formatConflictLabel(liveOp.entityType, liveOp.entityKey),
                  localPayload: liveOp.payload,
                  serverPayload: details.serverItem ?? null,
                  expectedRevision: Number(details.expectedRevision ?? liveOp.baseRevision ?? 0),
                  actualRevision: Number(details.actualRevision ?? 0),
                  expectedDatasetEpoch: liveOp.datasetEpoch,
                  actualDatasetEpoch: this.datasetEpoch,
                  detectedAt: Date.now(),
                };
                const committed = await this.movePendingOpToConflict(liveOp, conflict);
                if (!committed && this.outboxPersistenceError) {
                  stopLoop = true;
                  break;
                }
                continue;
              }

              if (err.status === 409 && err.code === 'STALE_DATASET_EPOCH') {
                const details = err.details ?? {};
                const actualEpoch =
                  typeof details.actualDatasetEpoch === 'string'
                    ? details.actualDatasetEpoch
                    : undefined;
                const currentPending = this.pendingOps.get(liveOp.opKey);

                if (
                  currentPending &&
                  !isSameInFlightOp(currentPending) &&
                  actualEpoch &&
                  currentPending.datasetEpoch === actualEpoch
                ) {
                  // Newer op B was already created under the new dataset epoch
                  continue;
                }

                const latestStaleOp = currentPending ?? liveOp;
                const conflict: SyncConflict = {
                  conflictId: `conflict:epoch:${latestStaleOp.entityType}:${latestStaleOp.entityKey}`,
                  kind: 'stale_dataset_epoch',
                  entityType: latestStaleOp.entityType,
                  entityKey: latestStaleOp.entityKey,
                  label: this.formatConflictLabel(
                    latestStaleOp.entityType,
                    latestStaleOp.entityKey,
                  ),
                  localPayload: latestStaleOp.payload,
                  serverPayload: details.serverItem ?? null,
                  expectedRevision: latestStaleOp.baseRevision ?? 0,
                  actualRevision: Number(details.actualRevision ?? 0),
                  expectedDatasetEpoch:
                    latestStaleOp.datasetEpoch ?? String(details.expectedDatasetEpoch ?? ''),
                  actualDatasetEpoch: actualEpoch,
                  detectedAt: Date.now(),
                };
                needsServerResyncAfterFlush = true;
                const committed = await this.movePendingOpToConflict(latestStaleOp, conflict);
                if (!committed && this.outboxPersistenceError) {
                  stopLoop = true;
                  break;
                }
                continue;
              }

              if (err.status === 409 && err.code === 'SCHEMA_VERSION_UNSUPPORTED') {
                this.emit({
                  syncStatus: 'schema_unsupported',
                  statusMessage: err.message,
                });
                stopLoop = true;
                break;
              }

              if (
                err.status === 409 &&
                (err.code === 'ACTIVE_EXAM_LOCKED_BY_OTHER_BROWSER' ||
                  err.code === 'ACTIVE_EXAM_CONFLICT' ||
                  err.code === 'EXAM_ALREADY_SUBMITTED')
              ) {
                const currentPending = this.pendingOps.get(liveOp.opKey);
                if (currentPending && !isSameInFlightOp(currentPending)) {
                  // Never delete a newer queued op when an old request returns an active-exam conflict
                  continue;
                }
                try {
                  await this.enqueuePersistTask(() =>
                    this.outbox.deletePendingOp(liveOp.opKey, sentOpSeq, sentOpId),
                  );
                  const afterDel = this.pendingOps.get(liveOp.opKey);
                  if (isSameInFlightOp(afterDel)) {
                    this.pendingOps.delete(liveOp.opKey);
                  }
                } catch (persistErr) {
                  const msg =
                    persistErr instanceof Error ? persistErr.message : 'Lỗi cập nhật hàng đợi IndexedDB.';
                  this.outboxPersistenceError = msg;
                  this.emit({
                    syncStatus: this.computeEffectiveStatus('pending'),
                    statusMessage: msg,
                  });
                  stopLoop = true;
                  break;
                }
                needsServerResyncAfterFlush = true;
                this.emit({ statusMessage: err.message });
                continue;
              }

              if (err.status === 0 || err.status === 503 || err.status === 401 || err.status === 408 || err.status === 429) {
                this.client.invalidateSession();
                this.emit({
                  syncStatus: this.state.conflicts.length > 0 ? 'conflict' : 'offline',
                  statusMessage: err.message,
                });
                this.scheduleRetry();
                stopLoop = true;
                break;
              }
            }

            this.emit({
              syncStatus: this.state.conflicts.length > 0 ? 'conflict' : 'offline',
              statusMessage: err instanceof Error ? err.message : undefined,
            });
            this.scheduleRetry();
            stopLoop = true;
            break;
          }
        }

        if (stopLoop) {
          return;
        }

        const hasRemainingReady = Array.from(this.pendingOps.keys()).some(
          (k) => !this.debounceTimers.has(k),
        );
        if (!hasRemainingReady) {
          break;
        }
      }

      this.retryAttempt = 0;
      await this.persistCacheMeta();
      this.emit({
        syncStatus: this.computeEffectiveStatus('saved'),
        statusMessage: this.outboxPersistenceError,
      });
    })();

    try {
      await this.flushInFlight;
    } finally {
      this.flushInFlight = null;
    }

    if (needsServerResyncAfterFlush) {
      await this.syncBootstrapOnly().catch(() => {});
      this.emit({
        syncStatus: this.computeEffectiveStatus(
          this.pendingOps.size > 0 ? 'pending' : 'saved',
        ),
      });
    }
  }

  private async rebasePendingOpAndPersist(
    currentPending: PendingOutboxOp,
    committedRevision?: number,
    committedEpoch?: string,
  ): Promise<void> {
    const nextBaseRev =
      committedRevision !== undefined
        ? committedRevision
        : this.getCurrentRevision(currentPending.entityType, currentPending.entityKey);
    const rebased: PendingOutboxOp = {
      ...currentPending,
      baseRevision: nextBaseRev,
      datasetEpoch: committedEpoch ?? this.datasetEpoch ?? currentPending.datasetEpoch,
    };
    this.pendingOps.set(rebased.opKey, rebased);

    const metaSnapshot = this.buildCacheMeta();
    try {
      await this.enqueuePersistTask(() =>
        this.outbox.putPendingOp(rebased, metaSnapshot, { allowCrossTabOverwrite: false }),
      );
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Không thể cập nhật baseRevision xuống IndexedDB.';
      this.outboxPersistenceError = msg;
      this.emit({
        syncStatus: this.computeEffectiveStatus('pending'),
        statusMessage: `Không thể ghi bản rebase vào IndexedDB (${msg}); thay đổi mới nhất vẫn giữ trong bộ nhớ.`,
      });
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
      case 'mistakeRecord':
        return `Sổ tay lỗi sai ${entityKey}`;
      case 'attempt':
        return `Lịch sử chấm bài ${entityKey}`;
      case 'preference':
        return `Cài đặt "${entityKey}"`;
      case 'mockExam':
        return `Phiên thi thử ${entityKey}`;
      default:
        return entityKey;
    }
  }

  private async dispatchSingleOp(
    op: PendingOutboxOp,
    keepalive: boolean,
  ): Promise<{ revision?: number; datasetEpoch?: string }> {
    const epochOpt = { expectedDatasetEpoch: op.datasetEpoch ?? this.datasetEpoch };
    switch (op.entityType) {
      case 'preference': {
        const res = await this.client.savePreference(
          op.entityKey,
          op.payload,
          op.force ? undefined : op.baseRevision,
          Boolean(op.force),
          epochOpt,
        );
        this.revisions.preferences[op.entityKey] = res.revision;
        this.datasetEpoch = res.datasetEpoch;
        this.emit({ lastSavedAt: res.savedAt });
        return { revision: res.revision, datasetEpoch: res.datasetEpoch };
      }
      case 'theoryDraft': {
        const res = await this.client.saveTheoryDraft(
          op.payload as QuestionDraft,
          op.baseRevision,
          false,
          keepalive,
          epochOpt,
        );
        this.revisions.theoryDrafts[op.entityKey] = res.revision;
        this.datasetEpoch = res.datasetEpoch;
        this.emit({ lastSavedAt: res.savedAt });
        return { revision: res.revision, datasetEpoch: res.datasetEpoch };
      }
      case 'sqlDraft': {
        const res = await this.client.saveSqlDraft(
          op.payload as SqlDraft,
          op.baseRevision,
          false,
          keepalive,
          epochOpt,
        );
        this.revisions.sqlDrafts[op.entityKey] = res.revision;
        this.datasetEpoch = res.datasetEpoch;
        this.emit({ lastSavedAt: res.savedAt });
        return { revision: res.revision, datasetEpoch: res.datasetEpoch };
      }
      case 'attempt': {
        const payload = op.payload as RecordAttemptRequest;
        const res = await this.client.recordAttempt({
          ...payload,
          expectedDatasetEpoch: epochOpt.expectedDatasetEpoch,
        });
        if (res.datasetEpoch) {
          this.datasetEpoch = res.datasetEpoch;
        }
        this.emit({ lastSavedAt: res.savedAt });
        return { datasetEpoch: res.datasetEpoch };
      }
      case 'mistakeRecord': {
        const payload = op.payload as RecordMistakeRequest;
        const res = await this.client.recordMistake({
          ...payload,
          expectedDatasetEpoch: epochOpt.expectedDatasetEpoch,
        });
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
        return { revision: res.revision, datasetEpoch: res.datasetEpoch };
      }
      case 'mistakeMeta': {
        const res = await this.client.updateMistakeMeta(
          op.payload as MistakeRecord,
          op.baseRevision,
          false,
          epochOpt,
        );
        this.revisions.mistakeRecords[op.entityKey] = res.revision;
        this.datasetEpoch = res.datasetEpoch;
        this.emit({ lastSavedAt: res.savedAt });
        return { revision: res.revision, datasetEpoch: res.datasetEpoch };
      }
      case 'lessonProgress': {
        const res = await this.client.saveLessonProgress(
          op.payload as LessonProgressRecord,
          op.baseRevision,
          false,
          epochOpt,
        );
        this.revisions.lessonProgress[op.entityKey] = res.revision;
        this.datasetEpoch = res.datasetEpoch;
        this.emit({ lastSavedAt: res.savedAt });
        return { revision: res.revision, datasetEpoch: res.datasetEpoch };
      }
      case 'mockExam': {
        const res = await this.client.saveMockExamSession(
          op.payload as MockExamSession,
          this.clientId,
          op.baseRevision,
          false,
          keepalive,
          epochOpt,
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
        return { revision: res.revision, datasetEpoch: res.datasetEpoch };
      }
    }
  }

  savePreference(key: string, value: unknown, options: { force?: boolean } = {}): void {
    if (this.state.syncStatus === 'schema_unsupported' || this.destructiveInFlight) return;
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
        datasetEpoch: existingOp?.datasetEpoch ?? this.datasetEpoch,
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
    if (this.state.syncStatus === 'schema_unsupported' || this.destructiveInFlight) return;
    const nextDrafts = { ...this.state.data.theoryDrafts, [draft.questionId]: draft };
    this.emit({ data: { ...this.state.data, theoryDrafts: nextDrafts } });
    const opKey = `theoryDraft:${draft.questionId}`;
    const existingOp = this.pendingOps.get(opKey);
    const now = Date.now();
    this.enqueueOp(
      {
        opKey,
        datasetEpoch: existingOp?.datasetEpoch ?? this.datasetEpoch,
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
    if (this.state.syncStatus === 'schema_unsupported' || this.destructiveInFlight) return;
    const nextDrafts = { ...this.state.data.sqlDrafts, [draft.questionId]: draft };
    this.emit({ data: { ...this.state.data, sqlDrafts: nextDrafts } });
    const opKey = `sqlDraft:${draft.questionId}`;
    const existingOp = this.pendingOps.get(opKey);
    const now = Date.now();
    this.enqueueOp(
      {
        opKey,
        datasetEpoch: existingOp?.datasetEpoch ?? this.datasetEpoch,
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
    if (this.state.syncStatus === 'schema_unsupported' || this.destructiveInFlight) return;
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
        datasetEpoch: this.datasetEpoch,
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
    if (this.state.syncStatus === 'schema_unsupported' || this.destructiveInFlight) return;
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
        datasetEpoch: this.datasetEpoch,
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
    if (this.state.syncStatus === 'schema_unsupported' || this.destructiveInFlight) return;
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
        datasetEpoch: existingOp?.datasetEpoch ?? this.datasetEpoch,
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
    if (this.state.syncStatus === 'schema_unsupported' || this.destructiveInFlight) return;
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
        datasetEpoch: existingOp?.datasetEpoch ?? this.datasetEpoch,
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
    if (this.state.syncStatus === 'schema_unsupported' || this.destructiveInFlight) return;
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
        datasetEpoch: existingOp?.datasetEpoch ?? this.datasetEpoch,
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
    const res = await this.client.claimMockExamSession(sessionId, this.clientId, rev, {
      expectedDatasetEpoch: this.datasetEpoch,
    });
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
      } else {
        this.removeDeletedEntityFromSnapshot(conflict);
      }
      await this.removeConflict(conflictId);
      return;
    }

    const payloadToWrite =
      choice === 'merge' ? this.mergeConflictedPayloads(conflict) : conflict.localPayload;
    const forceEpoch = conflict.kind === 'stale_dataset_epoch';
    const writeOpts = { expectedDatasetEpoch: this.datasetEpoch, forceEpoch };

    switch (conflict.entityType) {
      case 'theoryDraft': {
        const res = await this.client.saveTheoryDraft(
          payloadToWrite as QuestionDraft,
          undefined,
          true,
          false,
          writeOpts,
        );
        this.revisions.theoryDrafts[conflict.entityKey] = res.revision;
        this.datasetEpoch = res.datasetEpoch;
        this.applySingleServerPayload(conflict, res.item, res.revision);
        break;
      }
      case 'sqlDraft': {
        const res = await this.client.saveSqlDraft(
          payloadToWrite as SqlDraft,
          undefined,
          true,
          false,
          writeOpts,
        );
        this.revisions.sqlDrafts[conflict.entityKey] = res.revision;
        this.datasetEpoch = res.datasetEpoch;
        this.applySingleServerPayload(conflict, res.item, res.revision);
        break;
      }
      case 'mistakeMeta': {
        const res = await this.client.updateMistakeMeta(
          payloadToWrite as MistakeRecord,
          undefined,
          true,
          writeOpts,
        );
        this.revisions.mistakeRecords[conflict.entityKey] = res.revision;
        this.datasetEpoch = res.datasetEpoch;
        this.applySingleServerPayload(conflict, res.item, res.revision);
        break;
      }
      case 'mistakeRecord': {
        const res = await this.client.recordMistake({
          ...(payloadToWrite as RecordMistakeRequest),
          expectedDatasetEpoch: this.datasetEpoch,
          forceEpoch: true,
        });
        this.revisions.mistakeRecords[res.item.questionId] = res.revision;
        this.datasetEpoch = res.datasetEpoch;
        this.applySingleServerPayload(conflict, res.item, res.revision);
        break;
      }
      case 'attempt': {
        const res = await this.client.recordAttempt({
          ...(payloadToWrite as RecordAttemptRequest),
          expectedDatasetEpoch: this.datasetEpoch,
          forceEpoch: true,
        });
        if (res.datasetEpoch) this.datasetEpoch = res.datasetEpoch;
        const bootstrap = await this.client.getBootstrap();
        this.applyServerBootstrap(bootstrap);
        break;
      }
      case 'lessonProgress': {
        const res = await this.client.saveLessonProgress(
          payloadToWrite as LessonProgressRecord,
          undefined,
          true,
          writeOpts,
        );
        this.revisions.lessonProgress[conflict.entityKey] = res.revision;
        this.datasetEpoch = res.datasetEpoch;
        this.applySingleServerPayload(conflict, res.item, res.revision);
        break;
      }
      case 'preference': {
        const res = await this.client.savePreference(
          conflict.entityKey,
          payloadToWrite,
          undefined,
          true,
          writeOpts,
        );
        this.revisions.preferences[conflict.entityKey] = res.revision;
        this.datasetEpoch = res.datasetEpoch;
        this.applySingleServerPayload(conflict, res.item.value, res.revision);
        break;
      }
      case 'mockExam': {
        const res = await this.client.saveMockExamSession(
          payloadToWrite as MockExamSession,
          this.clientId,
          undefined,
          true,
          false,
          writeOpts,
        );
        this.revisions.mockExamSessions[conflict.entityKey] = res.revision;
        this.datasetEpoch = res.datasetEpoch;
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

  private removeDeletedEntityFromSnapshot(conflict: SyncConflict): void {
    const nextData = { ...this.state.data };
    switch (conflict.entityType) {
      case 'theoryDraft': {
        const next = { ...nextData.theoryDrafts };
        delete next[conflict.entityKey];
        nextData.theoryDrafts = next;
        delete this.revisions.theoryDrafts[conflict.entityKey];
        break;
      }
      case 'sqlDraft': {
        const next = { ...nextData.sqlDrafts };
        delete next[conflict.entityKey];
        nextData.sqlDrafts = next;
        delete this.revisions.sqlDrafts[conflict.entityKey];
        break;
      }
      case 'mistakeMeta':
      case 'mistakeRecord': {
        const next = { ...nextData.mistakeRecords };
        delete next[conflict.entityKey];
        nextData.mistakeRecords = next;
        delete this.revisions.mistakeRecords[conflict.entityKey];
        break;
      }
      case 'lessonProgress': {
        const next = { ...nextData.lessonProgress };
        delete next[conflict.entityKey];
        nextData.lessonProgress = next;
        delete this.revisions.lessonProgress[conflict.entityKey];
        break;
      }
      case 'preference': {
        const next = { ...nextData.preferences };
        delete next[conflict.entityKey];
        nextData.preferences = next;
        delete this.revisions.preferences[conflict.entityKey];
        if (conflict.entityKey === 'theme') {
          clearThemeMirrorSync();
        }
        break;
      }
      case 'mockExam': {
        nextData.mockExamSessions = nextData.mockExamSessions.filter(
          (s) => s.sessionId !== conflict.entityKey,
        );
        delete this.revisions.mockExamSessions[conflict.entityKey];
        break;
      }
    }
    this.emit({ data: nextData });
    void this.persistCacheMeta();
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
      case 'mistakeRecord':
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
      case 'preference': {
        const unwrapped =
          item && typeof item === 'object' && 'value' in (item as Record<string, unknown>) && 'key' in (item as Record<string, unknown>)
            ? (item as { value: unknown }).value
            : item;
        nextData.preferences = { ...nextData.preferences, [conflict.entityKey]: unwrapped };
        this.revisions.preferences[conflict.entityKey] = revision;
        if (conflict.entityKey === 'theme' && (unwrapped === 'ivory' || unwrapped === 'obsidian')) {
          writeThemeMirrorSync(unwrapped);
        }
        break;
      }
      case 'mockExam': {
        const s = item as MockExamSession;
        const idx = nextData.mockExamSessions.findIndex((cur) => cur.sessionId === s.sessionId);
        if (idx >= 0) {
          nextData.mockExamSessions = nextData.mockExamSessions.map((cur) =>
            cur.sessionId === s.sessionId ? s : cur,
          );
        } else {
          nextData.mockExamSessions = [s, ...nextData.mockExamSessions];
        }
        this.revisions.mockExamSessions[conflict.entityKey] = revision;
        break;
      }
    }
    this.emit({ data: nextData, lastSavedAt: Date.now() });
    void this.persistCacheMeta();
  }

  private async removeConflict(conflictId: string): Promise<void> {
    await this.enqueuePersistTask(() => this.outbox.deleteConflict(conflictId));
    const remaining = this.state.conflicts.filter((c) => c.conflictId !== conflictId);
    this.outboxPersistenceError = null;
    this.emit({
      conflicts: remaining,
      syncStatus: remaining.length > 0 ? 'conflict' : this.computeEffectiveStatus('saved', remaining),
    });
  }

  async exportBackup(): Promise<BackupExportResponse> {
    if (this.destructiveInFlight) {
      throw new Error('Đang thực hiện thao tác đặt lại/nhập sao lưu, vui lòng thử lại sau.');
    }
    await this.flushNow();

    if (this.pendingOps.size > 0 || this.debounceTimers.size > 0) {
      throw new Error(
        `Không thể xuất bản sao lưu đầy đủ vì còn ${this.pendingOps.size} thay đổi chưa lưu được xuống SQLite. Hãy kiểm tra kết nối dịch vụ cục bộ và thử lại.`,
      );
    }
    if (this.state.conflicts.length > 0) {
      throw new Error(
        `Không thể xuất bản sao lưu đầy đủ vì đang có ${this.state.conflicts.length} xung đột dữ liệu chưa giải quyết.`,
      );
    }
    if (this.outboxPersistenceError) {
      throw new Error(
        `Không thể xuất bản sao lưu đầy đủ vì hàng đợi cục bộ đang gặp lỗi: ${this.outboxPersistenceError}`,
      );
    }

    const res = await this.client.exportBackup();
    await this.syncBootstrapOnly().catch(() => {});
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
    options: DestructiveActionOptions = {},
  ): Promise<BackupImportResponse> {
    if (this.destructiveInFlight) {
      throw new Error('Đang thực hiện thao tác đặt lại/thay thế dữ liệu khác.');
    }
    this.destructiveInFlight = true;
    try {
      if (mode === 'replace') {
        if (!options.discardPending) {
          await this.flushNow().catch(() => {});
        }
        if (
          !options.discardPending &&
          (this.pendingOps.size > 0 ||
            this.debounceTimers.size > 0 ||
            this.state.conflicts.length > 0)
        ) {
          throw new Error(
            `Hiện còn ${this.pendingOps.size} thay đổi chưa đồng bộ và ${this.state.conflicts.length} xung đột chưa xử lý. Hãy giải quyết hoặc xác nhận hủy bỏ trước khi thay thế toàn bộ dữ liệu.`,
          );
        }

        // Wait for DB confirmation BEFORE modifying any local cache, theme, or outbox!
        const importToken = generateClientToken();
        const beforeReplaceEpoch = this.datasetEpoch;
        let res: BackupImportResponse | null = null;
        let committedBootstrap: DataBootstrapResponse | null = null;

        try {
          res = await this.client.importBackup({
            envelope,
            mode,
            confirmReplace,
            importToken,
            expectedDatasetEpoch: beforeReplaceEpoch,
          });
        } catch (err) {
          // Reconcile lost-response case: server may have committed replace import before HTTP dropped
          if (err instanceof DataServiceApiError && err.status === 0) {
            try {
              const probe = await this.client.getBootstrap();
              if (probe.lastReplaceImportToken === importToken) {
                committedBootstrap = probe;
                res = probe.lastReplaceImportResult
                  ? { ...probe.lastReplaceImportResult, alreadyCommitted: true }
                  : {
                      importedAt: Date.now(),
                      mode: 'replace',
                      counts: {
                        inserted: {},
                        updated: {},
                        mergedHistoryEntries: 0,
                        skipped: {},
                      },
                      preservedUnknownIdsCount: 0,
                      datasetEpoch: probe.datasetEpoch,
                      alreadyCommitted: true,
                    };
              } else {
                throw err;
              }
            } catch {
              throw err;
            }
          } else {
            throw err;
          }
        }

        const bootstrap = committedBootstrap ?? (await this.client.getBootstrap());

        for (const timer of this.debounceTimers.values()) {
          globalThis.clearTimeout(timer);
        }
        this.debounceTimers.clear();
        this.pendingOps.clear();
        this.legacyMigrationBlocked = Boolean(bootstrap.legacyMigrationBlocked ?? true);
        this.outboxPersistenceError = null;
        this.datasetEpoch = bootstrap.datasetEpoch;
        this.revisions = bootstrap.revisions;

        const themePref = bootstrap.data.preferences.theme;
        if (themePref === 'ivory' || themePref === 'obsidian') {
          writeThemeMirrorSync(themePref);
        } else {
          clearThemeMirrorSync();
        }

        await this.enqueuePersistTask(() =>
          this.outbox.clearOnReplaceImport(this.buildCacheMeta(bootstrap.data)),
        );
        this.applyServerBootstrap(bootstrap);
        this.emit({
          conflicts: [],
          syncStatus: 'saved',
          statusMessage: null,
        });
        return res;
      }

      // mode === 'merge'
      await this.flushNow().catch(() => {});
      if (this.pendingOps.size > 0 || this.debounceTimers.size > 0) {
        throw new Error(
          `Hiện còn ${this.pendingOps.size} thay đổi chưa lưu được xuống SQLite. Hãy kết nối dịch vụ và đồng bộ xong trước khi gộp bản sao lưu.`,
        );
      }

      const existingConflicts = [...this.state.conflicts];
      const res = await this.client.importBackup({ envelope, mode, confirmReplace: false });
      const bootstrap = await this.client.getBootstrap();
      this.datasetEpoch = bootstrap.datasetEpoch;
      this.legacyMigrationBlocked = Boolean(bootstrap.legacyMigrationBlocked);

      // Preserve unresolved conflicts on merge import and refresh their server view cleanly
      const preservedConflicts = existingConflicts.map((conflict) => {
        const latestServer = this.findServerPayloadForEntity(
          bootstrap.data,
          conflict.entityType,
          conflict.entityKey,
        );
        const latestRev = this.getRevisionFromMap(
          bootstrap.revisions,
          conflict.entityType,
          conflict.entityKey,
        );
        return {
          ...conflict,
          serverPayload: latestServer,
          actualRevision: latestRev,
          actualDatasetEpoch: bootstrap.datasetEpoch,
        };
      });

      this.applyServerBootstrap(bootstrap);
      for (const conflict of preservedConflicts) {
        await this.enqueuePersistTask(() => this.outbox.putConflict(conflict)).catch(() => {});
      }
      this.emit({
        conflicts: preservedConflicts,
        syncStatus: preservedConflicts.length > 0 ? 'conflict' : this.computeEffectiveStatus('saved'),
      });
      return res;
    } finally {
      this.destructiveInFlight = false;
    }
  }

  async resetAllData(options: DestructiveActionOptions = {}): Promise<void> {
    if (this.destructiveInFlight) {
      throw new Error('Đang thực hiện thao tác đặt lại/thay thế dữ liệu khác.');
    }
    this.destructiveInFlight = true;
    try {
      if (!options.discardPending) {
        await this.flushNow().catch(() => {});
        if (
          this.pendingOps.size > 0 ||
          this.debounceTimers.size > 0 ||
          this.state.conflicts.length > 0
        ) {
          throw new Error(
            `Hiện còn ${this.pendingOps.size} thay đổi chưa lưu và ${this.state.conflicts.length} xung đột chưa xử lý. Vui lòng đồng bộ xong hoặc xác nhận hủy bỏ thay đổi trước khi đặt lại dữ liệu.`,
          );
        }
      }

      await this.persistChain;
      const resetToken = generateClientToken();
      const beforeResetEpoch = this.datasetEpoch;

      let committedBootstrap: DataBootstrapResponse | null = null;
      try {
        const res = await this.client.resetAllData({
          resetToken,
          expectedDatasetEpoch: beforeResetEpoch,
        });
        this.datasetEpoch = res.datasetEpoch;
      } catch (err) {
        // Reconcile lost-response case: server may have committed reset cleanly before HTTP dropped
        if (err instanceof DataServiceApiError && err.status === 0) {
          try {
            const probe = await this.client.getBootstrap();
            const committedViaToken = probe.lastResetToken === resetToken;
            const committedViaEmptyEpochChange =
              Boolean(beforeResetEpoch) &&
              probe.datasetEpoch !== beforeResetEpoch &&
              isSnapshotEmpty(probe.data);
            if (committedViaToken || committedViaEmptyEpochChange) {
              committedBootstrap = probe;
            } else {
              throw err;
            }
          } catch {
            throw err;
          }
        } else {
          throw err;
        }
      }

      const bootstrap = committedBootstrap ?? (await this.client.getBootstrap());

      // ONLY wipe local outbox, cache, conflicts, and theme AFTER server reset is confirmed!
      for (const timer of this.debounceTimers.values()) {
        globalThis.clearTimeout(timer);
      }
      this.debounceTimers.clear();
      this.pendingOps.clear();
      this.clearRetryTimer();
      this.legacyMigrationBlocked = true;
      this.outboxPersistenceError = null;
      this.datasetEpoch = bootstrap.datasetEpoch;
      this.revisions = bootstrap.revisions;
      clearThemeMirrorSync();

      await this.enqueuePersistTask(() =>
        this.outbox.clearAllAfterReset(this.buildCacheMeta(bootstrap.data)),
      );
      this.applyServerBootstrap(bootstrap);
      this.emit({
        data: bootstrap.data,
        conflicts: [],
        syncStatus: 'saved',
        statusMessage: null,
      });
    } finally {
      this.destructiveInFlight = false;
    }
  }

  async checkForUpdates(): Promise<UpdateCheckResult> {
    return await this.client.checkForUpdates();
  }
}
