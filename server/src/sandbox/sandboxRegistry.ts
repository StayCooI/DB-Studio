import { canonicalLocalDir } from '../mysql/instanceIdentity.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type mysql from 'mysql2';
import type {
  CreateSandboxResponse,
  DeleteSandboxResponse,
  ExecuteSqlResponse,
  ResetSandboxResponse,
  SandboxSchemaResponse,
  SandboxTableColumnSchema,
  SandboxTableSchema,
  SqlCellValue,
  SqlColumnMeta,
} from '../../../shared/sqlLabContract.ts';
import type { ServerConfig } from '../config.ts';
import { DATASETS_BY_ID, type SqlDatasetDefinition } from '../datasets/fixtureQlbd.ts';
import { ExecutionSemaphore, measureJsonBytes } from '../limits.ts';
import type {
  MysqlConnectionManager,
  SandboxCredentials,
} from '../mysql/connectionManager.ts';
import { runSqlExecutionPipeline } from '../sql/sqlExecutor.ts';
import { InstanceLock, type PidLivenessChecker } from './instanceLock.ts';

export const SANDBOX_ID_PATTERN = /^sbx_[a-f0-9]{24}$/;
export const SLOT_DB_NAME_PATTERN = /^dbstudio_sbx_(?:0[1-9]|1\d|2[0-4])$/;

const SCHEMA_MAX_TABLES = 20;
const SCHEMA_MAX_COLUMNS_PER_TABLE = 64;
const SCHEMA_MAX_SAMPLE_ROWS = 10;

export type SlotState =
  | 'FREE'
  | 'ALLOCATING'
  | 'READY'
  | 'EXECUTING'
  | 'INSPECTING'
  | 'RESETTING'
  | 'DESTROYING'
  | 'RECOVERING'
  | 'QUARANTINED';

export type QuarantineReasonCode =
  | 'allocation_cleanup_failed'
  | 'destroy_cleanup_failed'
  | 'reset_schema_failed'
  | 'reconcile_cleanup_failed'
  | 'corrupt_active_manifest'
  | 'unconfirmed_query_cancellation'
  | 'unconfirmed_inspection_cancellation'
  | 'unconfirmed_thread_termination_on_destroy'
  | 'unconfirmed_thread_termination_on_reset'
  | 'recovery_termination_unconfirmed'
  | 'recovery_cleanup_failed'
  | 'unexpected_operation_failure';

export interface QuarantineMetadata {
  reason: QuarantineReasonCode | string;
  quarantinedAt: string;
  previousSandboxId: string | null;
  previousGeneration: number;
  knownThreadIds: number[];
  requiresTerminationVerification: boolean;
  recoveryAttempts: number;
  lastRecoveryError: string | null;
}

interface SlotCredentialFileEntry {
  slotIndex: number;
  dbName: string;
  user: string;
  password: string;
}

interface SlotsFileData {
  instanceId: string;
  slots: SlotCredentialFileEntry[];
}

interface InstanceMetadataFile {
  instanceId: string;
  host: string;
  port: number;
  datadir: string;
  slotCount: number;
}

interface PersistedSandboxRecord {
  sandboxId: string;
  slotIndex: number;
  dbName: string;
  datasetId: string;
  state: Exclude<SlotState, 'FREE'>;
  quarantineReason?: string | null;
  quarantineMeta?: QuarantineMetadata | null;
  createdAt: string;
  expiresAt: string;
}

interface ActiveSandboxesManifest {
  instanceId: string;
  port: number;
  sandboxes: PersistedSandboxRecord[];
}

export interface SlotEntry {
  slotIndex: number;
  dbName: string;
  user: string;
  password: string;
  state: SlotState;
  generation: number;
  sandboxId: string | null;
  sandboxToken: string | null;
  dataset: SqlDatasetDefinition | null;
  createdAtMs: number;
  expiresAtMs: number;
  quarantineReason: string | null;
  quarantineMeta: QuarantineMetadata | null;
  knownThreadIds: Set<number>;
  studentConnection: mysql.Connection | null;
  activeOperationId: number | null;
  activeAbortController: AbortController | null;
  activeOperationPromise: Promise<void> | null;
  activeDestroyPromise: Promise<void> | null;
}

export interface SandboxRegistryDeps {
  resetDatabaseSchema?: (dbName: string, seedStatements: string[]) => Promise<void>;
  isPidAlive?: PidLivenessChecker;
}

export class RegistryError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function isValidSandboxId(id: string): boolean {
  return SANDBOX_ID_PATTERN.test(id);
}

export function isAllowedSlotDbName(dbName: string): boolean {
  return SLOT_DB_NAME_PATTERN.test(dbName);
}

function timingSafeTokenMatch(expected: string | null, actual: string | undefined): boolean {
  if (!expected || !actual) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function escapeMysqlIdentifier(ident: string): string {
  if (!/^[a-zA-Z0-9_]+$/.test(ident)) {
    throw new RegistryError(400, 'INVALID_IDENTIFIER', `Invalid SQL identifier: ${ident}`);
  }
  return `\`${ident}\``;
}

export interface GradingMetadataSnapshot {
  tables: { name: string; tableType: 'BASE TABLE' | 'VIEW' }[];
  columns: {
    tableName: string;
    columnName: string;
    dataType: string;
    columnType: string;
    nullable: boolean;
    columnKey: string;
  }[];
  primaryKeys: { tableName: string; columnName: string; ordinalPosition: number }[];
  foreignKeys: {
    constraintName: string;
    tableName: string;
    columnName: string;
    referencedTableName: string;
    referencedColumnName: string;
  }[];
  checkConstraints: {
    constraintName: string;
    tableName: string;
    checkClause: string;
  }[];
  routines: {
    name: string;
    type: 'PROCEDURE' | 'FUNCTION';
    parameterCount: number;
  }[];
  routineParameters: {
    routineName: string;
    ordinalPosition: number;
    mode: 'IN' | 'OUT' | 'INOUT';
    name: string;
    dataType: string;
  }[];
  triggers: {
    name: string;
    tableName: string;
    event: string;
    timing: string;
  }[];
  tableRowCounts: Record<string, number>;
}

export class SandboxRegistry {
  private readonly config: ServerConfig;
  private readonly connectionManager: MysqlConnectionManager;
  private readonly executionSemaphore: ExecutionSemaphore;
  private readonly instanceLock: InstanceLock;
  private readonly resetDbOverride?: (dbName: string, seedStatements: string[]) => Promise<void>;

  private slots: SlotEntry[] | null = null;
  private instanceMeta: InstanceMetadataFile | null = null;
  private readonly sandboxIdToSlot = new Map<string, SlotEntry>();
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private reconcilePromise: Promise<number> | null = null;
  private readonly activeRecoveryPromises = new Set<Promise<void>>();
  private nextOperationId = 1;
  private shuttingDown = false;

  constructor(
    config: ServerConfig,
    connectionManager: MysqlConnectionManager,
    deps: SandboxRegistryDeps = {},
  ) {
    this.config = config;
    this.connectionManager = connectionManager;
    this.executionSemaphore = new ExecutionSemaphore(config.limits.maxConcurrentExecutions);
    this.resetDbOverride = deps.resetDatabaseSchema;
    this.instanceLock = new InstanceLock({
      lockPath: config.instanceLockPath,
      dbPort: config.dbPort,
      httpPort: config.httpPort,
      isPidAlive: deps.isPidAlive,
    });
  }

  acquireInstanceLock(): void {
    this.instanceLock.acquire();
  }

  releaseInstanceLock(): void {
    this.instanceLock.release();
  }

  private ensureSlotsLoaded(): {
    instance: InstanceMetadataFile;
    slots: SlotEntry[];
  } {
    if (this.slots && this.instanceMeta) {
      return { instance: this.instanceMeta, slots: this.slots };
    }

    if (!fs.existsSync(this.config.instanceFilePath) || !fs.existsSync(this.config.slotsFilePath)) {
      throw new RegistryError(
        503,
        'MYSQL_SANDBOX_NOT_INITIALIZED',
        'Instance MySQL riêng của DB Studio chưa được khởi tạo. Hãy chạy npm run mysql:start.',
      );
    }

    const instance = JSON.parse(
      fs.readFileSync(this.config.instanceFilePath, 'utf8'),
    ) as InstanceMetadataFile;
    const slotsData = JSON.parse(
      fs.readFileSync(this.config.slotsFilePath, 'utf8'),
    ) as SlotsFileData;

    if (instance.instanceId !== slotsData.instanceId) {
      throw new RegistryError(
        500,
        'INSTANCE_MISMATCH',
        'Instance metadata và danh sách slot không khớp nhau.',
      );
    }

    if (
      instance.port !== this.config.dbPort ||
      canonicalLocalDir(path.resolve(instance.datadir)) !== path.resolve(this.config.dbLocalDir, 'data')
    ) {
      throw new RegistryError(
        500,
        'INSTANCE_SAFETY_CHECK_FAILED',
        'Cấu hình port/datadir không khớp với instance riêng của DB Studio.',
      );
    }

    const loaded: SlotEntry[] = [];
    for (const rawSlot of slotsData.slots) {
      if (!isAllowedSlotDbName(rawSlot.dbName)) {
        throw new RegistryError(
          500,
          'INVALID_SLOT_CONFIGURATION',
          `Tên schema slot không hợp lệ: ${rawSlot.dbName}`,
        );
      }
      loaded.push({
        slotIndex: rawSlot.slotIndex,
        dbName: rawSlot.dbName,
        user: rawSlot.user,
        password: rawSlot.password,
        state: 'FREE',
        generation: 0,
        sandboxId: null,
        sandboxToken: null,
        dataset: null,
        createdAtMs: 0,
        expiresAtMs: 0,
        quarantineReason: null,
        quarantineMeta: null,
        knownThreadIds: new Set<number>(),
        studentConnection: null,
        activeOperationId: null,
        activeAbortController: null,
        activeOperationPromise: null,
        activeDestroyPromise: null,
      });
    }

    this.instanceMeta = instance;
    this.slots = loaded;
    return { instance, slots: loaded };
  }

  private persistManifest(): void {
    if (!this.instanceMeta || !this.slots) return;
    const activeEntries: PersistedSandboxRecord[] = [];
    for (const slot of this.slots) {
      if (slot.state === 'FREE') continue;
      const serializedMeta: QuarantineMetadata | null = slot.quarantineMeta
        ? {
            ...slot.quarantineMeta,
            knownThreadIds: Array.from(
              new Set([
                ...slot.quarantineMeta.knownThreadIds,
                ...Array.from(slot.knownThreadIds),
              ]),
            ),
          }
        : null;
      activeEntries.push({
        sandboxId: slot.sandboxId ?? `quarantined_slot_${slot.slotIndex}`,
        slotIndex: slot.slotIndex,
        dbName: slot.dbName,
        datasetId: slot.dataset?.id ?? 'unknown',
        state: slot.state,
        ...(slot.quarantineReason ? { quarantineReason: slot.quarantineReason } : {}),
        ...(serializedMeta ? { quarantineMeta: serializedMeta } : {}),
        createdAt: new Date(slot.createdAtMs || Date.now()).toISOString(),
        expiresAt: new Date(slot.expiresAtMs || Date.now()).toISOString(),
      });
    }

    const manifest: ActiveSandboxesManifest = {
      instanceId: this.instanceMeta.instanceId,
      port: this.config.dbPort,
      sandboxes: activeEntries,
    };
    fs.mkdirSync(path.dirname(this.config.activeManifestPath), { recursive: true, mode: 0o700 });
    const tmpPath = `${this.config.activeManifestPath}.tmp.${process.pid}`;
    fs.writeFileSync(tmpPath, JSON.stringify(manifest, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.renameSync(tmpPath, this.config.activeManifestPath);
  }

  private async resetDatabaseSchema(
    dbName: string,
    seedStatements: string[],
  ): Promise<void> {
    if (!isAllowedSlotDbName(dbName)) {
      throw new RegistryError(
        500,
        'UNSAFE_SCHEMA_TARGET',
        `Từ chối thao tác trên database ngoài allowlist sandbox: ${dbName}`,
      );
    }

    if (this.resetDbOverride) {
      await this.resetDbOverride(dbName, seedStatements);
      return;
    }

    const provConn = await this.connectionManager.createProvisionerConnection();
    try {
      const p = provConn.promise();
      await p.query(`DROP DATABASE IF EXISTS ${escapeMysqlIdentifier(dbName)}`);
      await p.query(
        `CREATE DATABASE ${escapeMysqlIdentifier(dbName)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
      );
      if (seedStatements.length > 0) {
        await p.query(`USE ${escapeMysqlIdentifier(dbName)}`);
        for (const stmt of seedStatements) {
          await p.query(stmt);
        }
      }
    } finally {
      try {
        await provConn.promise().end();
      } catch {
        provConn.destroy();
      }
    }
  }

  async reconcileAbandonedSandboxes(): Promise<number> {
    if (this.reconcilePromise) {
      return await this.reconcilePromise;
    }
    const run = this.reconcileAbandonedSandboxesInternal();
    this.reconcilePromise = run;
    try {
      return await run;
    } finally {
      this.reconcilePromise = null;
    }
  }

  private buildQuarantineMeta(
    slot: SlotEntry,
    reason: QuarantineReasonCode | string,
    opts: {
      requiresTerminationVerification: boolean;
      lastRecoveryError?: string | null;
      recoveryAttempts?: number;
      knownThreadIds?: number[];
    },
  ): QuarantineMetadata {
    const mergedThreads = Array.from(
      new Set([
        ...(slot.quarantineMeta?.knownThreadIds ?? []),
        ...Array.from(slot.knownThreadIds),
        ...(opts.knownThreadIds ?? []),
      ]),
    ).filter((id) => Number.isInteger(id) && id > 0);

    return {
      reason,
      quarantinedAt: slot.quarantineMeta?.quarantinedAt ?? new Date().toISOString(),
      previousSandboxId: slot.quarantineMeta?.previousSandboxId ?? slot.sandboxId,
      previousGeneration: slot.quarantineMeta?.previousGeneration ?? slot.generation,
      knownThreadIds: mergedThreads,
      requiresTerminationVerification:
        opts.requiresTerminationVerification ||
        Boolean(slot.quarantineMeta?.requiresTerminationVerification),
      recoveryAttempts: opts.recoveryAttempts ?? slot.quarantineMeta?.recoveryAttempts ?? 0,
      lastRecoveryError: opts.lastRecoveryError ?? null,
    };
  }

  private async verifySlotThreadsTerminatedStrict(
    slot: SlotEntry,
    extraThreadIds: number[] = [],
  ): Promise<{ terminated: boolean; activeThreadIds: number[]; reason?: string }> {
    const known = Array.from(
      new Set([
        ...Array.from(slot.knownThreadIds),
        ...(slot.quarantineMeta?.knownThreadIds ?? []),
        ...extraThreadIds,
      ]),
    ).filter((id) => Number.isInteger(id) && id > 0);

    if (typeof this.connectionManager.verifySlotConnectionsTerminated !== 'function') {
      return {
        terminated: false,
        activeThreadIds: known,
        reason: 'termination_verifier_unavailable',
      };
    }

    try {
      return await this.connectionManager.verifySlotConnectionsTerminated(this.toCreds(slot), known);
    } catch {
      return {
        terminated: false,
        activeThreadIds: known,
        reason: 'termination_verification_threw',
      };
    }
  }

  private async reconcileAbandonedSandboxesInternal(): Promise<number> {
    if (!fs.existsSync(this.config.activeManifestPath)) {
      return 0;
    }

    let cleaned = 0;
    const { instance, slots } = this.ensureSlotsLoaded();
    let manifest: ActiveSandboxesManifest;
    try {
      const raw = fs.readFileSync(this.config.activeManifestPath, 'utf8');
      manifest = JSON.parse(raw) as ActiveSandboxesManifest;
    } catch {
      // Corrupt manifest: quarantine all slots until explicit recovery verifies clean state
      for (const slot of slots) {
        slot.generation += 1;
        slot.state = 'QUARANTINED';
        slot.quarantineReason = 'corrupt_active_manifest';
        slot.quarantineMeta = this.buildQuarantineMeta(slot, 'corrupt_active_manifest', {
          requiresTerminationVerification: true,
          lastRecoveryError: 'active_manifest_parse_error',
        });
      }
      this.persistManifest();
      return 0;
    }

    // Only touch schemas verified to belong to THIS exact isolated instance
    if (manifest.instanceId !== instance.instanceId || manifest.port !== this.config.dbPort) {
      return 0;
    }

    const slotByDb = new Map(slots.map((s) => [s.dbName, s]));
    for (const item of manifest.sandboxes ?? []) {
      const slot = slotByDb.get(item.dbName);
      if (!slot || slot.slotIndex !== item.slotIndex) continue;

      const inheritedMeta = item.quarantineMeta ?? null;
      const inheritedThreads = inheritedMeta?.knownThreadIds ?? [];
      for (const tid of inheritedThreads) {
        if (Number.isInteger(tid) && tid > 0) slot.knownThreadIds.add(tid);
      }
      slot.quarantineMeta = inheritedMeta;
      slot.state = item.state === 'QUARANTINED' ? 'RECOVERING' : 'DESTROYING';
      slot.generation += 1;
      slot.sandboxId = item.sandboxId;

      const term = await this.verifySlotThreadsTerminatedStrict(slot, inheritedThreads);
      if (!term.terminated) {
        const reason =
          item.state === 'QUARANTINED' && item.quarantineReason
            ? item.quarantineReason
            : 'recovery_termination_unconfirmed';
        slot.state = 'QUARANTINED';
        slot.quarantineReason = reason;
        slot.quarantineMeta = this.buildQuarantineMeta(slot, reason, {
          requiresTerminationVerification: true,
          lastRecoveryError: term.reason ?? 'unconfirmed_thread_termination_on_reconcile',
          knownThreadIds: term.activeThreadIds,
        });
        continue;
      }

      try {
        await this.resetDatabaseSchema(slot.dbName, []);
        slot.state = 'FREE';
        slot.sandboxId = null;
        slot.sandboxToken = null;
        slot.dataset = null;
        slot.quarantineReason = null;
        slot.quarantineMeta = null;
        slot.knownThreadIds.clear();
        cleaned += 1;
      } catch {
        // Cleanup failed during reconciliation -> keep QUARANTINED and retain ownership in manifest
        const reason =
          item.state === 'QUARANTINED' && item.quarantineReason
            ? item.quarantineReason
            : 'reconcile_cleanup_failed';
        slot.state = 'QUARANTINED';
        slot.quarantineReason = reason;
        slot.quarantineMeta = this.buildQuarantineMeta(slot, reason, {
          requiresTerminationVerification: Boolean(inheritedMeta?.requiresTerminationVerification),
          lastRecoveryError: 'reconcile_schema_cleanup_failed',
        });
      }
    }

    this.persistManifest();
    return cleaned;
  }

  async recoverQuarantinedSlots(sandboxIds?: ReadonlySet<string>): Promise<{ recovered: number; stillQuarantined: number }> {
    if (this.shuttingDown) {
      throw new RegistryError(
        503,
        'SERVER_SHUTTING_DOWN',
        'SQL Runner đang tắt; không thể phục hồi slot cách ly.',
      );
    }

    const { slots } = this.ensureSlotsLoaded();
    let recovered = 0;
    let stillQuarantined = 0;

    interface ClaimedRecovery {
      slot: SlotEntry;
      recGen: number;
      opId: number;
      opPromise: Promise<void>;
      resolveOp: () => void;
      priorReason: string;
    }

    // Synchronously claim QUARANTINED -> RECOVERING BEFORE any await so concurrent recovery/allocation cannot race
    const claimed: ClaimedRecovery[] = [];
    for (const slot of slots) {
      if (slot.state !== 'QUARANTINED') continue;
      if (sandboxIds && !sandboxIds.has(slot.quarantineMeta?.previousSandboxId ?? '')) continue;
      if (slot.activeOperationPromise || slot.activeDestroyPromise) {
        stillQuarantined += 1;
        continue;
      }

      const priorReason = slot.quarantineReason ?? slot.quarantineMeta?.reason ?? 'unknown_quarantine';
      slot.state = 'RECOVERING';
      slot.generation += 1;
      const recGen = slot.generation;
      const opId = ++this.nextOperationId;
      slot.activeOperationId = opId;

      let resolveOp!: () => void;
      const opPromise = new Promise<void>((res) => {
        resolveOp = res;
      });
      slot.activeOperationPromise = opPromise;
      this.activeRecoveryPromises.add(opPromise);
      claimed.push({ slot, recGen, opId, opPromise, resolveOp, priorReason });
    }

    if (claimed.length === 0) {
      return { recovered: 0, stillQuarantined };
    }

    this.persistManifest();

    for (const entry of claimed) {
      const { slot, recGen, opId, opPromise, resolveOp, priorReason } = entry;
      const failBackToQuarantined = (errMsg: string, activeThreads: number[] = []) => {
        if (slot.generation === recGen && slot.activeOperationId === opId && slot.state === 'RECOVERING') {
          slot.state = 'QUARANTINED';
          slot.quarantineReason = priorReason;
          slot.quarantineMeta = this.buildQuarantineMeta(slot, priorReason, {
            requiresTerminationVerification: true,
            recoveryAttempts: (slot.quarantineMeta?.recoveryAttempts ?? 0) + 1,
            lastRecoveryError: errMsg,
            knownThreadIds: activeThreads,
          });
        }
        stillQuarantined += 1;
      };

      try {
        // 1. Ensure local JS handle is closed cleanly (with KILL if still open)
        if (slot.studentConnection) {
          const localClosed = await this.closeStudentConnection(slot);
          if (!localClosed) {
            failBackToQuarantined('local_student_connection_kill_failed');
            continue;
          }
        }

        if (this.shuttingDown || slot.generation !== recGen || slot.state !== 'RECOVERING') {
          failBackToQuarantined('recovery_interrupted_by_shutdown');
          continue;
        }

        // 2. Verify old MySQL connections/threads for this slot are actually terminated BEFORE schema reset
        const term = await this.verifySlotThreadsTerminatedStrict(slot);
        if (!term.terminated) {
          failBackToQuarantined(
            term.reason ?? 'old_mysql_connection_not_terminated',
            term.activeThreadIds,
          );
          continue;
        }

        if (
          this.shuttingDown ||
          slot.generation !== recGen ||
          slot.state !== 'RECOVERING' ||
          slot.studentConnection !== null ||
          slot.activeDestroyPromise !== null ||
          slot.activeAbortController !== null
        ) {
          failBackToQuarantined('recovery_aborted_before_cleanup');
          continue;
        }

        // 3. Only after old pipeline exit + connection termination proof, reset schema cleanly
        try {
          await this.resetDatabaseSchema(slot.dbName, []);
        } catch {
          failBackToQuarantined('recovery_schema_cleanup_failed');
          continue;
        }

        if (slot.generation === recGen && slot.state === 'RECOVERING') {
          if (this.shuttingDown) {
            failBackToQuarantined('recovery_interrupted_on_shutdown');
            continue;
          }
          slot.generation += 1;
          this.releaseSlotToFree(slot);
          recovered += 1;
        } else {
          stillQuarantined += 1;
        }
      } finally {
        if (slot.activeOperationId === opId) {
          slot.activeOperationId = null;
        }
        if (slot.activeOperationPromise === opPromise) {
          slot.activeOperationPromise = null;
        }
        resolveOp();
        this.activeRecoveryPromises.delete(opPromise);
      }
    }

    this.persistManifest();
    return { recovered, stillQuarantined };
  }

  startExpirySweep(intervalMs = 15000): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => {
      void this.sweepExpiredSandboxes();
    }, intervalMs);
    this.sweepTimer.unref();
  }

  stopExpirySweep(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  async sweepExpiredSandboxes(): Promise<number> {
    if (!this.slots || this.shuttingDown) return 0;
    const now = Date.now();
    const expiredTargets: { slot: SlotEntry; gen: number }[] = [];

    for (const slot of this.slots) {
      if (slot.state === 'READY' && slot.expiresAtMs <= now) {
        expiredTargets.push({ slot, gen: slot.generation });
      }
    }

    let swept = 0;
    for (const { slot, gen } of expiredTargets) {
      const destroyed = await this.destroySlotInternal(slot, gen, false);
      if (destroyed) swept += 1;
    }
    return swept;
  }

  getActiveCount(): number {
    if (!this.slots) return 0;
    return this.slots.filter(
      (s) => s.state !== 'FREE' && s.state !== 'QUARANTINED' && s.state !== 'RECOVERING',
    ).length;
  }

  getQuarantinedCount(): number {
    if (!this.slots) return 0;
    return this.slots.filter((s) => s.state === 'QUARANTINED' || s.state === 'RECOVERING').length;
  }

  getReadinessInfo(): { initialized: boolean; freeSlots: number; maxConcurrentSandboxes: number } {
    const initialized =
      fs.existsSync(this.config.instanceFilePath) && fs.existsSync(this.config.slotsFilePath);
    if (!initialized) {
      return {
        initialized: false,
        freeSlots: 0,
        maxConcurrentSandboxes: this.config.limits.maxConcurrentSandboxes,
      };
    }
    if (this.slots) {
      const freeSlots = this.slots.filter((s) => s.state === 'FREE').length;
      return {
        initialized: true,
        freeSlots,
        maxConcurrentSandboxes: this.config.limits.maxConcurrentSandboxes,
      };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.config.slotsFilePath, 'utf8')) as SlotsFileData;
      const totalSlots = Array.isArray(parsed.slots) ? parsed.slots.length : 0;
      return {
        initialized: totalSlots > 0,
        freeSlots: Math.max(0, totalSlots - this.getActiveCount() - this.getQuarantinedCount()),
        maxConcurrentSandboxes: this.config.limits.maxConcurrentSandboxes,
      };
    } catch {
      return {
        initialized: false,
        freeSlots: 0,
        maxConcurrentSandboxes: this.config.limits.maxConcurrentSandboxes,
      };
    }
  }

  getQuarantineReport(): {
    slotIndex: number;
    dbName: string;
    state: SlotState;
    reason: string | null;
    meta: QuarantineMetadata | null;
  }[] {
    if (!this.slots) return [];
    return this.slots
      .filter((s) => s.state === 'QUARANTINED' || s.state === 'RECOVERING')
      .map((s) => ({
        slotIndex: s.slotIndex,
        dbName: s.dbName,
        state: s.state,
        reason: s.quarantineReason,
        meta: s.quarantineMeta,
      }));
  }

  getSlotStatesSnapshot(): { slotIndex: number; dbName: string; state: SlotState; generation: number }[] {
    if (!this.slots) return [];
    return this.slots.map((s) => ({
      slotIndex: s.slotIndex,
      dbName: s.dbName,
      state: s.state,
      generation: s.generation,
    }));
  }

  async destroyAllSandboxes(): Promise<void> {
    this.shuttingDown = true;
    this.stopExpirySweep();

    if (this.reconcilePromise) {
      try {
        await this.reconcilePromise;
      } catch {
        // ignore
      }
    }

    if (this.activeRecoveryPromises.size > 0) {
      await Promise.allSettled(Array.from(this.activeRecoveryPromises));
    }

    if (!this.slots) return;

    const cleanupPromises: Promise<void>[] = [];
    for (const slot of this.slots) {
      if (slot.state === 'FREE' || slot.state === 'QUARANTINED') continue;
      if (slot.state === 'RECOVERING') {
        const opWait = slot.activeOperationPromise;
        if (opWait) cleanupPromises.push(opWait.catch(() => {}));
        continue;
      }
      if (slot.state === 'DESTROYING' && slot.activeDestroyPromise) {
        cleanupPromises.push(slot.activeDestroyPromise);
        continue;
      }
      if (slot.state === 'ALLOCATING' || slot.state === 'RESETTING') {
        const opWait = slot.activeOperationPromise;
        cleanupPromises.push(
          (async () => {
            if (opWait) await opWait.catch(() => {});
            if (slot.state !== 'FREE' && slot.state !== 'QUARANTINED' && slot.state !== 'RECOVERING') {
              await this.destroySlotInternal(slot, slot.generation, false);
            }
          })(),
        );
        continue;
      }
      cleanupPromises.push(
        this.destroySlotInternal(slot, slot.generation, false).then(() => undefined),
      );
    }

    await Promise.all(cleanupPromises);
  }

  private toCreds(slot: SlotEntry): SandboxCredentials {
    return {
      dbName: slot.dbName,
      user: slot.user,
      password: slot.password,
    };
  }

  private async closeStudentConnection(slot: SlotEntry): Promise<boolean> {
    const conn = slot.studentConnection;
    slot.studentConnection = null;
    if (!conn) return true;

    const tid = conn.threadId;
    if (tid) {
      slot.knownThreadIds.add(tid);
    }

    let killOk = true;
    if (tid) {
      killOk = await this.connectionManager.killThread(this.toCreds(slot), tid, true);
      if (killOk) {
        slot.knownThreadIds.delete(tid);
      }
    }
    try {
      conn.destroy();
    } catch {
      // ignore
    }
    return killOk;
  }

  private async getOrOpenStudentConnection(
    slot: SlotEntry,
    expectedGen: number,
  ): Promise<mysql.Connection> {
    if (
      this.shuttingDown ||
      slot.generation !== expectedGen ||
      (slot.state !== 'EXECUTING' && slot.state !== 'INSPECTING')
    ) {
      throw new RegistryError(
        409,
        'SANDBOX_LIFECYCLE_ABORTED',
        'Phiên sandbox đã bị thu hồi hoặc hết hạn trước khi kết nối MySQL.',
      );
    }

    if (slot.studentConnection) {
      try {
        await slot.studentConnection.promise().ping();
        if (
          this.shuttingDown ||
          slot.generation !== expectedGen ||
          (slot.state !== 'EXECUTING' && slot.state !== 'INSPECTING')
        ) {
          throw new RegistryError(
            409,
            'SANDBOX_LIFECYCLE_ABORTED',
            'Phiên sandbox đã bị đóng trong khi kiểm tra kết nối.',
          );
        }
        return slot.studentConnection;
      } catch (err) {
        if (err instanceof RegistryError) throw err;
        try {
          slot.studentConnection.destroy();
        } catch {
          // ignore
        }
        slot.studentConnection = null;
      }
    }

    const conn = await this.connectionManager.createStudentConnection(this.toCreds(slot));
    if (
      this.shuttingDown ||
      slot.generation !== expectedGen ||
      (slot.state !== 'EXECUTING' && slot.state !== 'INSPECTING')
    ) {
      if (conn.threadId) {
        await this.connectionManager.killThread(this.toCreds(slot), conn.threadId, true).catch(() => false);
      }
      try {
        conn.destroy();
      } catch {
        // ignore
      }
      throw new RegistryError(
        409,
        'SANDBOX_LIFECYCLE_ABORTED',
        'Phiên sandbox đã kết thúc trong khi mở kết nối.',
      );
    }

    if (conn.threadId) {
      slot.knownThreadIds.add(conn.threadId);
    }
    slot.studentConnection = conn;
    return conn;
  }

  private markQuarantined(
    slot: SlotEntry,
    reason: QuarantineReasonCode | string,
    opts: {
      requiresTerminationVerification?: boolean;
      lastRecoveryError?: string | null;
    } = {},
  ): void {
    const prevSandboxId = slot.sandboxId;
    const prevGen = slot.generation;
    if (prevSandboxId) {
      this.sandboxIdToSlot.delete(prevSandboxId);
    }
    if (slot.activeAbortController && !slot.activeAbortController.signal.aborted) {
      slot.activeAbortController.abort(new Error(`SANDBOX_QUARANTINED:${reason}`));
    }
    slot.generation += 1;
    slot.state = 'QUARANTINED';
    slot.quarantineReason = reason;
    slot.quarantineMeta = {
      ...this.buildQuarantineMeta(slot, reason, {
        requiresTerminationVerification: opts.requiresTerminationVerification ?? false,
        lastRecoveryError: opts.lastRecoveryError ?? null,
      }),
      previousSandboxId: slot.quarantineMeta?.previousSandboxId ?? prevSandboxId,
      previousGeneration: slot.quarantineMeta?.previousGeneration ?? prevGen,
    };
    slot.sandboxToken = null;
    slot.dataset = null;
    slot.activeAbortController = null;
    this.persistManifest();
  }

  private releaseSlotToFree(slot: SlotEntry): void {
    if (slot.sandboxId) {
      this.sandboxIdToSlot.delete(slot.sandboxId);
    }
    slot.state = 'FREE';
    slot.sandboxId = null;
    slot.sandboxToken = null;
    slot.dataset = null;
    slot.createdAtMs = 0;
    slot.expiresAtMs = 0;
    slot.quarantineReason = null;
    slot.quarantineMeta = null;
    slot.knownThreadIds.clear();
    slot.activeOperationId = null;
    slot.activeAbortController = null;
    slot.activeOperationPromise = null;
    slot.activeDestroyPromise = null;
    this.persistManifest();
  }

  private async destroySlotInternal(
    slot: SlotEntry,
    expectedGen: number,
    throwOnCleanupFailure: boolean,
  ): Promise<boolean> {
    if (slot.generation !== expectedGen) return false;
    if (
      slot.state === 'FREE' ||
      slot.state === 'QUARANTINED' ||
      slot.state === 'DESTROYING' ||
      slot.state === 'RECOVERING'
    ) {
      return false;
    }

    // Synchronous transition BEFORE any await prevents concurrent double-cleanup or new ops
    const activeOp = slot.activeOperationPromise;
    const abortCtrl = slot.activeAbortController;

    slot.state = 'DESTROYING';
    slot.generation += 1;
    this.persistManifest();

    const destroyWork = (async (): Promise<boolean> => {
      if (abortCtrl && !abortCtrl.signal.aborted) {
        abortCtrl.abort(new Error('SANDBOX_DESTROYING'));
      }
      let killOk = await this.closeStudentConnection(slot);
      if (activeOp) {
        await activeOp.catch(() => {});
      }
      // Re-check in case the cancelling operation opened a connection right before unwinding
      if (slot.studentConnection) {
        const secondCloseOk = await this.closeStudentConnection(slot);
        if (!secondCloseOk) killOk = false;
      }
      for (const residualTid of Array.from(slot.knownThreadIds)) {
        const tidKillOk = await this.connectionManager.killThread(this.toCreds(slot), residualTid, true);
        if (tidKillOk) {
          slot.knownThreadIds.delete(residualTid);
        } else {
          killOk = false;
        }
      }

      if (!killOk) {
        this.markQuarantined(slot, 'unconfirmed_thread_termination_on_destroy', {
          requiresTerminationVerification: true,
          lastRecoveryError: 'kill_thread_unconfirmed_on_destroy',
        });
        if (throwOnCleanupFailure) {
          throw new RegistryError(
            503,
            'SANDBOX_QUARANTINED',
            'Không thể xác nhận truy vấn cũ đã dừng; slot đã được cách ly.',
          );
        }
        return false;
      }

      try {
        await this.resetDatabaseSchema(slot.dbName, []);
        this.releaseSlotToFree(slot);
        return true;
      } catch {
        this.markQuarantined(slot, 'destroy_cleanup_failed', {
          requiresTerminationVerification: false,
          lastRecoveryError: 'destroy_schema_reset_failed',
        });
        if (throwOnCleanupFailure) {
          throw new RegistryError(
            503,
            'SANDBOX_QUARANTINED',
            'Dọn dẹp database sandbox thất bại; slot đã được chuyển sang QUARANTINED.',
          );
        }
        return false;
      }
    })();

    slot.activeDestroyPromise = destroyWork.then(
      () => undefined,
      () => undefined,
    );
    try {
      return await destroyWork;
    } finally {
      slot.activeDestroyPromise = null;
    }
  }

  private requireAuthorizedSlot(sandboxId: string, sandboxToken: string | undefined): SlotEntry {
    if (this.shuttingDown) {
      throw new RegistryError(
        503,
        'SERVER_SHUTTING_DOWN',
        'SQL Runner đang tắt; không nhận thao tác mới.',
      );
    }

    if (!isValidSandboxId(sandboxId)) {
      throw new RegistryError(400, 'INVALID_SANDBOX_ID', 'Sandbox ID không đúng định dạng.');
    }

    const slot = this.sandboxIdToSlot.get(sandboxId);
    if (!slot || slot.sandboxId !== sandboxId) {
      throw new RegistryError(404, 'SANDBOX_NOT_FOUND', 'Sandbox không tồn tại hoặc đã bị xóa.');
    }

    if (!timingSafeTokenMatch(slot.sandboxToken, sandboxToken)) {
      throw new RegistryError(
        403,
        'FORBIDDEN_SANDBOX_TOKEN',
        'Token xác thực sandbox không hợp lệ.',
      );
    }

    return slot;
  }

  // Strictly SYNCHRONOUS reservation helper: ZERO await between READY/expiry check and slot reservation
  private reserveSlotOperationSync(
    sandboxId: string,
    sandboxToken: string | undefined,
    targetState: 'EXECUTING' | 'INSPECTING' | 'RESETTING',
  ):
    | {
        kind: 'reserved';
        slot: SlotEntry;
        opGen: number;
        opId: number;
        abortCtrl: AbortController;
        opPromise: Promise<void>;
        resolveOp: () => void;
      }
    | {
        kind: 'expired';
        destroyPromise: Promise<boolean>;
      }
    | {
        kind: 'semaphore_full';
        responseMeta: { sandboxId: string; datasetId: string; expiresAt: string };
      } {
    const slot = this.requireAuthorizedSlot(sandboxId, sandboxToken);

    if (slot.state === 'DESTROYING') {
      throw new RegistryError(409, 'SANDBOX_DESTROYING', 'Sandbox đang được đóng và dọn dẹp.');
    }
    if (slot.state === 'FREE' || slot.state === 'QUARANTINED' || slot.state === 'RECOVERING') {
      throw new RegistryError(404, 'SANDBOX_NOT_FOUND', 'Sandbox không tồn tại hoặc đã bị cách ly.');
    }
    if (slot.state !== 'READY') {
      throw new RegistryError(
        409,
        'SANDBOX_BUSY',
        `Sandbox đang ở trạng thái ${slot.state}. Vui lòng đợi hoàn tất.`,
      );
    }

    if (slot.expiresAtMs <= Date.now()) {
      // Initiate destruction synchronously BEFORE returning promise so no parallel request can see READY
      const destroyPromise = this.destroySlotInternal(slot, slot.generation, false);
      return { kind: 'expired', destroyPromise };
    }

    if (targetState === 'EXECUTING' && !this.executionSemaphore.tryAcquire()) {
      return {
        kind: 'semaphore_full',
        responseMeta: {
          sandboxId: slot.sandboxId!,
          datasetId: slot.dataset!.id,
          expiresAt: new Date(slot.expiresAtMs).toISOString(),
        },
      };
    }

    // Synchronous state + generation + ownership reservation (NO await allowed)
    slot.state = targetState;
    slot.generation += 1;
    const opGen = slot.generation;
    const opId = ++this.nextOperationId;
    slot.activeOperationId = opId;

    const abortCtrl = new AbortController();
    slot.activeAbortController = abortCtrl;

    let resolveOp!: () => void;
    const opPromise = new Promise<void>((res) => {
      resolveOp = res;
    });
    slot.activeOperationPromise = opPromise;

    return {
      kind: 'reserved',
      slot,
      opGen,
      opId,
      abortCtrl,
      opPromise,
      resolveOp,
    };
  }

  async createSandbox(
    datasetId: string,
    datasetOverride?: SqlDatasetDefinition,
  ): Promise<CreateSandboxResponse> {
    if (this.shuttingDown) {
      throw new RegistryError(
        503,
        'SERVER_SHUTTING_DOWN',
        'SQL Runner đang tắt; không thể khởi tạo sandbox mới.',
      );
    }

    const dataset = datasetOverride ?? DATASETS_BY_ID[datasetId];
    if (!dataset) {
      throw new RegistryError(
        400,
        'UNKNOWN_DATASET',
        `Dataset "${datasetId}" không tồn tại hoặc chưa được hỗ trợ.`,
      );
    }

    const { slots } = this.ensureSlotsLoaded();
    if (this.reconcilePromise) {
      await this.reconcilePromise;
    }
    if (this.shuttingDown) {
      throw new RegistryError(503, 'SERVER_SHUTTING_DOWN', 'SQL Runner đang tắt.');
    }

    // Reclaim any expired READY slots only when capacity or free slots appear full
    const hasExpiredReady = slots.some(
      (s) => s.state === 'READY' && s.expiresAtMs <= Date.now(),
    );
    if (hasExpiredReady) {
      await this.sweepExpiredSandboxes();
      if (this.shuttingDown) {
        throw new RegistryError(503, 'SERVER_SHUTTING_DOWN', 'SQL Runner đang tắt.');
      }
    }

    // SYNCHRONOUS atomic capacity check + reservation BEFORE any await!
    const occupiedCount = slots.filter(
      (s) => s.state !== 'FREE' && s.state !== 'QUARANTINED' && s.state !== 'RECOVERING',
    ).length;
    if (occupiedCount >= this.config.limits.maxConcurrentSandboxes) {
      throw new RegistryError(
        429,
        'SANDBOX_LIMIT_REACHED',
        `Đã đạt giới hạn ${this.config.limits.maxConcurrentSandboxes} sandbox hoạt động đồng thời.`,
      );
    }

    const freeSlot = slots.find((s) => s.state === 'FREE');
    if (!freeSlot) {
      throw new RegistryError(
        429,
        'NO_FREE_SANDBOX_SLOT',
        'Không còn slot sandbox trống trong instance MySQL.',
      );
    }

    const sandboxId = `sbx_${crypto.randomBytes(12).toString('hex')}`;
    const sandboxToken = crypto.randomBytes(24).toString('hex');
    const nowMs = Date.now();
    const allocOpId = ++this.nextOperationId;
    freeSlot.state = 'ALLOCATING';
    freeSlot.generation += 1;
    const allocGen = freeSlot.generation;
    freeSlot.sandboxId = sandboxId;
    freeSlot.sandboxToken = sandboxToken;
    freeSlot.dataset = dataset;
    freeSlot.createdAtMs = nowMs;
    freeSlot.expiresAtMs = nowMs + this.config.limits.sandboxTtlMs;
    freeSlot.quarantineReason = null;
    freeSlot.quarantineMeta = null;
    freeSlot.knownThreadIds.clear();
    freeSlot.activeOperationId = allocOpId;
    this.persistManifest();

    let resolveAllocDone!: () => void;
    const allocDonePromise = new Promise<void>((res) => {
      resolveAllocDone = res;
    });
    freeSlot.activeOperationPromise = allocDonePromise;

    let dbTouched = false;
    try {
      const health = await this.connectionManager.checkHealth();
      if (!health.available) {
        throw new RegistryError(
          503,
          'MYSQL_UNAVAILABLE',
          'Instance MySQL riêng chưa sẵn sàng. Hãy khởi động MySQL sandbox trước.',
        );
      }

      if (this.shuttingDown || freeSlot.generation !== allocGen) {
        throw new RegistryError(503, 'SERVER_SHUTTING_DOWN', 'SQL Runner đang tắt.');
      }

      dbTouched = true;
      await this.resetDatabaseSchema(freeSlot.dbName, dataset.seedStatements);

      if (this.shuttingDown || freeSlot.generation !== allocGen) {
        throw new RegistryError(503, 'SERVER_SHUTTING_DOWN', 'SQL Runner đang tắt.');
      }

      const readyAtMs = Date.now();
      freeSlot.state = 'READY';
      freeSlot.createdAtMs = readyAtMs;
      freeSlot.expiresAtMs = readyAtMs + this.config.limits.sandboxTtlMs;
      this.sandboxIdToSlot.set(sandboxId, freeSlot);
      this.persistManifest();

      return {
        sandboxId,
        sandboxToken,
        datasetId: dataset.id,
        datasetName: dataset.name,
        isTestFixture: dataset.isTestFixture,
        createdAt: new Date(readyAtMs).toISOString(),
        expiresAt: new Date(freeSlot.expiresAtMs).toISOString(),
      };
    } catch (err) {
      if (freeSlot.generation === allocGen && freeSlot.state === 'ALLOCATING') {
        if (!dbTouched) {
          this.releaseSlotToFree(freeSlot);
        } else {
          try {
            await this.resetDatabaseSchema(freeSlot.dbName, []);
            this.releaseSlotToFree(freeSlot);
          } catch {
            this.markQuarantined(freeSlot, 'allocation_cleanup_failed', {
              requiresTerminationVerification: false,
              lastRecoveryError: 'allocation_rollback_cleanup_failed',
            });
          }
        }
      }
      if (err instanceof RegistryError) throw err;
      throw new RegistryError(
        503,
        'SANDBOX_PROVISION_FAILED',
        'Không thể khởi tạo dữ liệu cho sandbox MySQL.',
      );
    } finally {
      if (freeSlot.activeOperationId === allocOpId) {
        freeSlot.activeOperationId = null;
      }
      if (freeSlot.activeOperationPromise === allocDonePromise) {
        freeSlot.activeOperationPromise = null;
      }
      resolveAllocDone();
    }
  }

  async getSchema(
    sandboxId: string,
    sandboxToken: string | undefined,
  ): Promise<SandboxSchemaResponse> {
    const reservation = this.reserveSlotOperationSync(sandboxId, sandboxToken, 'INSPECTING');
    if (reservation.kind === 'expired') {
      await reservation.destroyPromise;
      throw new RegistryError(
        410,
        'SANDBOX_EXPIRED',
        'Phiên sandbox đã hết hạn. Vui lòng khởi tạo lại.',
      );
    }
    if (reservation.kind !== 'reserved') {
      throw new RegistryError(500, 'INTERNAL_RESERVATION_ERROR', 'Trạng thái cấp quyền không hợp lệ.');
    }

    const { slot, opGen, opId, abortCtrl, opPromise, resolveOp } = reservation;
    let unexpectedError = false;
    let cancellationUnconfirmed = false;
    const inspectionTimeoutMs = Math.min(
      this.config.limits.maxScriptDurationMs,
      Math.max(this.config.limits.queryTimeoutMs * 2, 2000),
    );
    const inspectionDeadlineMono = performance.now() + inspectionTimeoutMs;
    const schemaMaxBytes = Math.min(this.config.limits.maxResponseBytes, 262144);
    let remainingSchemaBytes = Math.max(0, schemaMaxBytes - 1024);

    const checkStillActive = () => {
      if (this.shuttingDown || slot.generation !== opGen || abortCtrl.signal.aborted) {
        throw new RegistryError(
          409,
          'SANDBOX_LIFECYCLE_ABORTED',
          'Phiên sandbox đã bị hủy trong quá trình kiểm tra lược đồ.',
        );
      }
    };

    try {
      const conn = await this.getOrOpenStudentConnection(slot, opGen);
      checkStillActive();

      const runMetaQuery = async (sql: string) => {
        const remMs = Math.floor(inspectionDeadlineMono - performance.now());
        if (remMs <= 0) {
          throw new RegistryError(504, 'SCHEMA_INSPECTION_TIMEOUT', 'Kiểm tra lược đồ vượt quá thời gian cho phép.');
        }
        const res = await this.connectionManager.executeStatementWithControls({
          conn,
          creds: this.toCreds(slot),
          sql,
          statementIndex: 0,
          statementKind: 'read_query',
          remainingResponseBudgetBytes: Math.min(remainingSchemaBytes, 65536),
          timeoutMs: Math.min(this.config.limits.queryTimeoutMs, remMs),
          abortSignal: abortCtrl.signal,
        });
        if (!res.cancellationConfirmed) {
          cancellationUnconfirmed = true;
        }
        if (res.connectionNeedsRecycle) {
          const recycledOk = await this.closeStudentConnection(slot);
          if (!recycledOk) cancellationUnconfirmed = true;
        }
        checkStillActive();
        if (res.outcome.kind === 'timeout') {
          throw new RegistryError(504, 'SCHEMA_INSPECTION_TIMEOUT', res.outcome.message);
        }
        if (res.outcome.kind === 'execution_error') {
          throw new RegistryError(500, 'SCHEMA_INSPECTION_FAILED', res.outcome.message);
        }
        return res.outcome;
      };

      const p = conn.promise();
      const [tableRows] = await p.query(
        `SELECT TABLE_NAME, TABLE_TYPE
         FROM INFORMATION_SCHEMA.TABLES
         WHERE TABLE_SCHEMA = DATABASE()
         ORDER BY TABLE_TYPE ASC, TABLE_NAME ASC`,
      );
      checkStillActive();

      const [columnRows] = await p.query(
        `SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, COLUMN_DEFAULT
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
         ORDER BY TABLE_NAME ASC, ORDINAL_POSITION ASC`,
      );
      checkStillActive();

      const [fkRows] = await p.query(
        `SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
         FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE
         WHERE TABLE_SCHEMA = DATABASE()
           AND REFERENCED_TABLE_NAME IS NOT NULL`,
      );
      const [routineRows] = await p.query(
        `SELECT ROUTINE_NAME, ROUTINE_TYPE
         FROM INFORMATION_SCHEMA.ROUTINES
         WHERE ROUTINE_SCHEMA = DATABASE()
         ORDER BY ROUTINE_NAME ASC`,
      );
      const [triggerRows] = await p.query(
        `SELECT TRIGGER_NAME, EVENT_OBJECT_TABLE, EVENT_MANIPULATION, ACTION_TIMING
         FROM INFORMATION_SCHEMA.TRIGGERS
         WHERE TRIGGER_SCHEMA = DATABASE()
         ORDER BY TRIGGER_NAME ASC`,
      );
      checkStillActive();

      const fkLookup = new Map<string, string>();
      for (const row of fkRows as {
        TABLE_NAME: string;
        COLUMN_NAME: string;
        REFERENCED_TABLE_NAME: string;
        REFERENCED_COLUMN_NAME: string;
      }[]) {
        fkLookup.set(
          `${row.TABLE_NAME}.${row.COLUMN_NAME}`,
          `${row.REFERENCED_TABLE_NAME}.${row.REFERENCED_COLUMN_NAME}`,
        );
      }

      const columnsByTable = new Map<string, SandboxTableColumnSchema[]>();
      for (const col of columnRows as {
        TABLE_NAME: string;
        COLUMN_NAME: string;
        DATA_TYPE: string;
        COLUMN_TYPE: string;
        IS_NULLABLE: string;
        COLUMN_KEY: string;
        COLUMN_DEFAULT: string | null;
      }[]) {
        const list = columnsByTable.get(col.TABLE_NAME) ?? [];
        if (list.length < SCHEMA_MAX_COLUMNS_PER_TABLE) {
          list.push({
            name: col.COLUMN_NAME,
            dataType: col.DATA_TYPE,
            columnType: col.COLUMN_TYPE,
            nullable: col.IS_NULLABLE === 'YES',
            columnKey: col.COLUMN_KEY,
            defaultValue: col.COLUMN_DEFAULT !== null ? String(col.COLUMN_DEFAULT) : null,
            references: fkLookup.get(`${col.TABLE_NAME}.${col.COLUMN_NAME}`) ?? null,
          });
        }
        columnsByTable.set(col.TABLE_NAME, list);
      }

      const allTables = tableRows as { TABLE_NAME: string; TABLE_TYPE: string }[];
      const tablesTruncated = allTables.length > SCHEMA_MAX_TABLES;
      const limitedTables = allTables.slice(0, SCHEMA_MAX_TABLES);

      const tables: SandboxTableSchema[] = [];
      const views: string[] = [];

      for (const tbl of limitedTables) {
        checkStillActive();
        const tableType = tbl.TABLE_TYPE === 'VIEW' ? 'VIEW' : 'BASE TABLE';
        if (tableType === 'VIEW') views.push(tbl.TABLE_NAME);

        const safeIdent = escapeMysqlIdentifier(tbl.TABLE_NAME);
        const colsMeta = columnsByTable.get(tbl.TABLE_NAME) ?? [];
        remainingSchemaBytes = Math.max(0, remainingSchemaBytes - measureJsonBytes(colsMeta) - 128);

        let sampleColumns: SqlColumnMeta[] = [];
        let sampleRows: SqlCellValue[][] = [];
        let rowCount: number | null = null;
        let rowCountStatus: SandboxTableSchema['rowCountStatus'] = 'skipped_budget';
        let sampleTruncated = false;

        const remMsBeforeCount = Math.floor(inspectionDeadlineMono - performance.now());
        if (remMsBeforeCount > 50 && remainingSchemaBytes > 512) {
          try {
            const countOutcome = await runMetaQuery(`SELECT COUNT(*) AS cnt FROM ${safeIdent}`);
            if (countOutcome.kind === 'result_set' && countOutcome.rows[0]?.[0] !== undefined) {
              rowCount = Number(countOutcome.rows[0][0]);
              rowCountStatus = Number.isFinite(rowCount) ? 'exact' : 'unknown_timeout';
            }
          } catch (err) {
            if (err instanceof RegistryError && err.code === 'SANDBOX_LIFECYCLE_ABORTED') {
              throw err;
            }
            rowCount = null;
            rowCountStatus = 'unknown_timeout';
          }
        }

        const remMsBeforeSample = Math.floor(inspectionDeadlineMono - performance.now());
        if (remMsBeforeSample > 50 && remainingSchemaBytes > 512) {
          try {
            const activeConn = await this.getOrOpenStudentConnection(slot, opGen);
            const sampleRes = await this.connectionManager.executeStatementWithControls({
              conn: activeConn,
              creds: this.toCreds(slot),
              sql: `SELECT * FROM ${safeIdent} LIMIT ${SCHEMA_MAX_SAMPLE_ROWS}`,
              statementIndex: 0,
              statementKind: 'read_query',
              remainingResponseBudgetBytes: remainingSchemaBytes,
              timeoutMs: Math.min(this.config.limits.queryTimeoutMs, remMsBeforeSample),
              abortSignal: abortCtrl.signal,
            });
            if (!sampleRes.cancellationConfirmed) cancellationUnconfirmed = true;
            if (sampleRes.connectionNeedsRecycle) {
              const ok = await this.closeStudentConnection(slot);
              if (!ok) cancellationUnconfirmed = true;
            }
            checkStillActive();
            if (sampleRes.outcome.kind === 'result_set') {
              sampleColumns = sampleRes.outcome.columns;
              sampleRows = sampleRes.outcome.rows;
              sampleTruncated = sampleRes.outcome.truncated;
              remainingSchemaBytes = Math.max(
                0,
                remainingSchemaBytes - measureJsonBytes(sampleRows) - measureJsonBytes(sampleColumns),
              );
            }
          } catch (err) {
            if (err instanceof RegistryError && err.code === 'SANDBOX_LIFECYCLE_ABORTED') {
              throw err;
            }
            sampleTruncated = true;
          }
        } else {
          sampleTruncated = true;
        }

        tables.push({
          name: tbl.TABLE_NAME,
          tableType,
          columns: colsMeta,
          sampleColumns,
          sampleRows,
          rowCount,
          rowCountStatus,
          ...(sampleTruncated ? { sampleTruncated } : {}),
        });
      }

      checkStillActive();
      const dataset = slot.dataset!;
      return {
        sandboxId: slot.sandboxId!,
        datasetId: dataset.id,
        datasetName: dataset.name,
        isTestFixture: dataset.isTestFixture,
        expiresAt: new Date(slot.expiresAtMs).toISOString(),
        tables,
        views,
        routines: (routineRows as { ROUTINE_NAME: string; ROUTINE_TYPE: 'PROCEDURE' | 'FUNCTION' }[]).map(
          (r) => ({ name: r.ROUTINE_NAME, type: r.ROUTINE_TYPE }),
        ),
        triggers: (
          triggerRows as {
            TRIGGER_NAME: string;
            EVENT_OBJECT_TABLE: string;
            EVENT_MANIPULATION: string;
            ACTION_TIMING: string;
          }[]
        ).map((t) => ({
          name: t.TRIGGER_NAME,
          table: t.EVENT_OBJECT_TABLE,
          event: t.EVENT_MANIPULATION,
          timing: t.ACTION_TIMING,
        })),
        ...(tablesTruncated ? { truncated: true } : {}),
      };
    } catch (err) {
      if (!(err instanceof RegistryError)) {
        unexpectedError = true;
        if (slot.generation === opGen && slot.activeOperationId === opId && slot.studentConnection) {
          const closedOk = await this.closeStudentConnection(slot);
          if (!closedOk) cancellationUnconfirmed = true;
        }
      }
      throw err;
    } finally {
      if (slot.activeOperationId === opId) {
        slot.activeOperationId = null;
      }
      if (slot.activeAbortController === abortCtrl) {
        slot.activeAbortController = null;
      }
      if (slot.activeOperationPromise === opPromise) {
        slot.activeOperationPromise = null;
      }
      resolveOp();

      if (slot.generation === opGen && slot.state === 'INSPECTING') {
        if (cancellationUnconfirmed) {
          this.markQuarantined(slot, 'unconfirmed_inspection_cancellation', {
            requiresTerminationVerification: true,
            lastRecoveryError: 'unconfirmed_inspection_cancellation',
          });
        } else if (unexpectedError) {
          this.markQuarantined(slot, 'unexpected_operation_failure', {
            requiresTerminationVerification: true,
            lastRecoveryError: 'unexpected_schema_inspection_exception',
          });
        } else {
          slot.state = 'READY';
        }
      }
    }
  }

  /**
   * Internal metadata & row-count inspection used exclusively by the grading engine
   * on temporary grading sandboxes (never exposed to student SQL).
   */
  async inspectGradingMetadata(
    sandboxId: string,
    sandboxToken: string | undefined,
    options?: { countTables?: string[] },
  ): Promise<GradingMetadataSnapshot> {
    const reservation = this.reserveSlotOperationSync(sandboxId, sandboxToken, 'INSPECTING');
    if (reservation.kind === 'expired') {
      await reservation.destroyPromise;
      throw new RegistryError(
        410,
        'SANDBOX_EXPIRED',
        'Phiên sandbox chấm bài đã hết hạn.',
      );
    }
    if (reservation.kind !== 'reserved') {
      throw new RegistryError(500, 'INTERNAL_RESERVATION_ERROR', 'Trạng thái cấp quyền không hợp lệ.');
    }

    const { slot, opGen, opId, abortCtrl, opPromise, resolveOp } = reservation;
    let unexpectedError = false;
    let cancellationUnconfirmed = false;

    const checkStillActive = () => {
      if (this.shuttingDown || slot.generation !== opGen || abortCtrl.signal.aborted) {
        throw new RegistryError(
          409,
          'SANDBOX_LIFECYCLE_ABORTED',
          'Phiên sandbox đã bị hủy trong quá trình kiểm tra metadata.',
        );
      }
    };

    try {
      const conn = await this.getOrOpenStudentConnection(slot, opGen);
      checkStillActive();
      const p = conn.promise();

      const [tableRows] = await p.query(
        `SELECT TABLE_NAME, TABLE_TYPE
         FROM INFORMATION_SCHEMA.TABLES
         WHERE TABLE_SCHEMA = DATABASE()
         ORDER BY TABLE_TYPE ASC, TABLE_NAME ASC`,
      );
      checkStillActive();

      const [columnRows] = await p.query(
        `SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
         ORDER BY TABLE_NAME ASC, ORDINAL_POSITION ASC`,
      );
      checkStillActive();

      const [pkRows] = await p.query(
        `SELECT kcu.TABLE_NAME, kcu.COLUMN_NAME, kcu.ORDINAL_POSITION
         FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
         JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu
           ON tc.CONSTRAINT_SCHEMA = kcu.CONSTRAINT_SCHEMA
          AND tc.TABLE_NAME = kcu.TABLE_NAME
          AND tc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
         WHERE tc.TABLE_SCHEMA = DATABASE()
           AND tc.CONSTRAINT_TYPE = 'PRIMARY KEY'
         ORDER BY kcu.TABLE_NAME ASC, kcu.ORDINAL_POSITION ASC`,
      );

      const [fkRows] = await p.query(
        `SELECT CONSTRAINT_NAME, TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
         FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE
         WHERE TABLE_SCHEMA = DATABASE()
           AND REFERENCED_TABLE_NAME IS NOT NULL
         ORDER BY TABLE_NAME ASC, ORDINAL_POSITION ASC`,
      );

      const [checkRows] = await p.query(
        `SELECT tc.CONSTRAINT_NAME, tc.TABLE_NAME, cc.CHECK_CLAUSE
         FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
         JOIN INFORMATION_SCHEMA.CHECK_CONSTRAINTS cc
           ON tc.CONSTRAINT_SCHEMA = cc.CONSTRAINT_SCHEMA
          AND tc.CONSTRAINT_NAME = cc.CONSTRAINT_NAME
         WHERE tc.TABLE_SCHEMA = DATABASE()
           AND tc.CONSTRAINT_TYPE = 'CHECK'
         ORDER BY tc.TABLE_NAME ASC, tc.CONSTRAINT_NAME ASC`,
      );

      const [routineRows] = await p.query(
        `SELECT r.ROUTINE_NAME, r.ROUTINE_TYPE,
                (SELECT COUNT(*)
                 FROM INFORMATION_SCHEMA.PARAMETERS pr
                 WHERE pr.SPECIFIC_SCHEMA = r.ROUTINE_SCHEMA
                   AND pr.SPECIFIC_NAME = r.ROUTINE_NAME
                   AND pr.ORDINAL_POSITION > 0) AS PARAM_COUNT
         FROM INFORMATION_SCHEMA.ROUTINES r
         WHERE r.ROUTINE_SCHEMA = DATABASE()
         ORDER BY r.ROUTINE_NAME ASC`,
      );
      checkStillActive();

      const [paramRows] = await p.query(
        `SELECT SPECIFIC_NAME, ORDINAL_POSITION, PARAMETER_MODE, PARAMETER_NAME, DATA_TYPE
         FROM INFORMATION_SCHEMA.PARAMETERS
         WHERE SPECIFIC_SCHEMA = DATABASE()
           AND ORDINAL_POSITION > 0
         ORDER BY SPECIFIC_NAME ASC, ORDINAL_POSITION ASC`,
      );
      checkStillActive();

      const [triggerRows] = await p.query(
        `SELECT TRIGGER_NAME, EVENT_OBJECT_TABLE, EVENT_MANIPULATION, ACTION_TIMING
         FROM INFORMATION_SCHEMA.TRIGGERS
         WHERE TRIGGER_SCHEMA = DATABASE()
         ORDER BY TRIGGER_NAME ASC`,
      );
      checkStillActive();

      const tables = (tableRows as { TABLE_NAME: string; TABLE_TYPE: string }[]).map((t) => ({
        name: t.TABLE_NAME,
        tableType: (t.TABLE_TYPE === 'VIEW' ? 'VIEW' : 'BASE TABLE') as 'BASE TABLE' | 'VIEW',
      }));

      const tableRowCounts: Record<string, number> = {};
      if (options?.countTables && options.countTables.length > 0) {
        const wantUpper = new Set(options.countTables.map((t) => t.toUpperCase()));
        for (const tbl of tables) {
          if (tbl.tableType !== 'BASE TABLE' || !wantUpper.has(tbl.name.toUpperCase())) continue;
          const safeIdent = escapeMysqlIdentifier(tbl.name);
          const [cntRows] = await p.query(`SELECT COUNT(*) AS cnt FROM ${safeIdent}`);
          checkStillActive();
          const rawCnt = (cntRows as { cnt: number | string }[])[0]?.cnt ?? 0;
          tableRowCounts[tbl.name.toUpperCase()] = Number(rawCnt);
        }
      }

      return {
        tables,
        columns: (
          columnRows as {
            TABLE_NAME: string;
            COLUMN_NAME: string;
            DATA_TYPE: string;
            COLUMN_TYPE: string;
            IS_NULLABLE: string;
            COLUMN_KEY: string;
          }[]
        ).map((c) => ({
          tableName: c.TABLE_NAME,
          columnName: c.COLUMN_NAME,
          dataType: c.DATA_TYPE,
          columnType: c.COLUMN_TYPE,
          nullable: c.IS_NULLABLE === 'YES',
          columnKey: c.COLUMN_KEY,
        })),
        primaryKeys: (
          pkRows as { TABLE_NAME: string; COLUMN_NAME: string; ORDINAL_POSITION: number }[]
        ).map((pk) => ({
          tableName: pk.TABLE_NAME,
          columnName: pk.COLUMN_NAME,
          ordinalPosition: Number(pk.ORDINAL_POSITION),
        })),
        foreignKeys: (
          fkRows as {
            CONSTRAINT_NAME: string;
            TABLE_NAME: string;
            COLUMN_NAME: string;
            REFERENCED_TABLE_NAME: string;
            REFERENCED_COLUMN_NAME: string;
          }[]
        ).map((fk) => ({
          constraintName: fk.CONSTRAINT_NAME,
          tableName: fk.TABLE_NAME,
          columnName: fk.COLUMN_NAME,
          referencedTableName: fk.REFERENCED_TABLE_NAME,
          referencedColumnName: fk.REFERENCED_COLUMN_NAME,
        })),
        checkConstraints: (
          checkRows as { CONSTRAINT_NAME: string; TABLE_NAME: string; CHECK_CLAUSE: string }[]
        ).map((cc) => ({
          constraintName: cc.CONSTRAINT_NAME,
          tableName: cc.TABLE_NAME,
          checkClause: cc.CHECK_CLAUSE,
        })),
        routines: (
          routineRows as { ROUTINE_NAME: string; ROUTINE_TYPE: string; PARAM_COUNT: number | string }[]
        ).map((r) => ({
          name: r.ROUTINE_NAME,
          type: (r.ROUTINE_TYPE === 'FUNCTION' ? 'FUNCTION' : 'PROCEDURE') as 'PROCEDURE' | 'FUNCTION',
          parameterCount: Number(r.PARAM_COUNT),
        })),
        routineParameters: (
          paramRows as {
            SPECIFIC_NAME: string;
            ORDINAL_POSITION: number | string;
            PARAMETER_MODE: string | null;
            PARAMETER_NAME: string | null;
            DATA_TYPE: string;
          }[]
        ).map((pr) => ({
          routineName: pr.SPECIFIC_NAME,
          ordinalPosition: Number(pr.ORDINAL_POSITION),
          mode: (pr.PARAMETER_MODE === 'OUT'
            ? 'OUT'
            : pr.PARAMETER_MODE === 'INOUT'
              ? 'INOUT'
              : 'IN') as 'IN' | 'OUT' | 'INOUT',
          name: pr.PARAMETER_NAME ?? '',
          dataType: pr.DATA_TYPE,
        })),
        triggers: (
          triggerRows as {
            TRIGGER_NAME: string;
            EVENT_OBJECT_TABLE: string;
            EVENT_MANIPULATION: string;
            ACTION_TIMING: string;
          }[]
        ).map((tr) => ({
          name: tr.TRIGGER_NAME,
          tableName: tr.EVENT_OBJECT_TABLE,
          event: tr.EVENT_MANIPULATION,
          timing: tr.ACTION_TIMING,
        })),
        tableRowCounts,
      };
    } catch (err) {
      if (!(err instanceof RegistryError)) {
        unexpectedError = true;
        if (slot.generation === opGen && slot.activeOperationId === opId && slot.studentConnection) {
          const closedOk = await this.closeStudentConnection(slot);
          if (!closedOk) cancellationUnconfirmed = true;
        }
      }
      throw err;
    } finally {
      if (slot.activeOperationId === opId) {
        slot.activeOperationId = null;
      }
      if (slot.activeAbortController === abortCtrl) {
        slot.activeAbortController = null;
      }
      if (slot.activeOperationPromise === opPromise) {
        slot.activeOperationPromise = null;
      }
      resolveOp();

      if (slot.generation === opGen && slot.state === 'INSPECTING') {
        if (cancellationUnconfirmed) {
          this.markQuarantined(slot, 'unconfirmed_inspection_cancellation', {
            requiresTerminationVerification: true,
            lastRecoveryError: 'unconfirmed_inspection_cancellation',
          });
        } else if (unexpectedError) {
          this.markQuarantined(slot, 'unexpected_operation_failure', {
            requiresTerminationVerification: true,
            lastRecoveryError: 'unexpected_grading_metadata_inspection_exception',
          });
        } else {
          slot.state = 'READY';
        }
      }
    }
  }

  async executeSql(
    sandboxId: string,
    sandboxToken: string | undefined,
    rawSql: string,
    mode: 'auto' | 'single' | 'script' = 'auto',
  ): Promise<ExecuteSqlResponse> {
    const reservation = this.reserveSlotOperationSync(sandboxId, sandboxToken, 'EXECUTING');
    if (reservation.kind === 'expired') {
      await reservation.destroyPromise;
      throw new RegistryError(
        410,
        'SANDBOX_EXPIRED',
        'Phiên sandbox đã hết hạn. Vui lòng khởi tạo lại.',
      );
    }
    if (reservation.kind === 'semaphore_full') {
      return {
        sandboxId: reservation.responseMeta.sandboxId,
        datasetId: reservation.responseMeta.datasetId,
        executedAt: new Date().toISOString(),
        expiresAt: reservation.responseMeta.expiresAt,
        result: {
          kind: 'resource_limit',
          statementIndex: null,
          limitType: 'concurrent_executions',
          limit: this.config.limits.maxConcurrentExecutions,
          actual: this.config.limits.maxConcurrentExecutions + 1,
          message: `Hệ thống đang xử lý tối đa ${this.config.limits.maxConcurrentExecutions} truy vấn đồng thời.`,
        },
      };
    }

    const { slot, opGen, opId, abortCtrl, opPromise, resolveOp } = reservation;
    let semaphoreHeld = true;
    let cancellationUnconfirmed = false;
    let unexpectedError = false;

    try {
      const pipelineOut = await runSqlExecutionPipeline({
        rawSql,
        mode,
        config: this.config,
        connectionManager: this.connectionManager,
        creds: this.toCreds(slot),
        getConnection: () => this.getOrOpenStudentConnection(slot, opGen),
        recycleConnection: () => this.closeStudentConnection(slot),
        abortSignal: abortCtrl.signal,
        isStale: () => this.shuttingDown || slot.generation !== opGen || abortCtrl.signal.aborted,
      });

      cancellationUnconfirmed = pipelineOut.cancellationUnconfirmed;

      if (this.shuttingDown || slot.generation !== opGen || abortCtrl.signal.aborted) {
        throw new RegistryError(
          409,
          'SANDBOX_LIFECYCLE_ABORTED',
          'Phiên sandbox đã bị thu hồi trong khi thực thi.',
        );
      }

      const response: ExecuteSqlResponse = {
        sandboxId: slot.sandboxId!,
        datasetId: slot.dataset!.id,
        executedAt: new Date().toISOString(),
        expiresAt: new Date(slot.expiresAtMs).toISOString(),
        result: pipelineOut.result,
        ...(cancellationUnconfirmed ? { cancellationUnconfirmed: true } : {}),
      };

      // Final hard serialized payload invariant guard
      if (measureJsonBytes(response) > this.config.limits.maxResponseBytes) {
        response.result = {
          kind: 'resource_limit',
          statementIndex: null,
          limitType: 'response_size',
          limit: this.config.limits.maxResponseBytes,
          actual: measureJsonBytes(response),
          message: `Tổng phản hồi vượt quá giới hạn cứng ${this.config.limits.maxResponseBytes} bytes.`,
        };
      }

      return response;
    } catch (err) {
      if (!(err instanceof RegistryError && err.code === 'SANDBOX_LIFECYCLE_ABORTED')) {
        unexpectedError = true;
        if (slot.generation === opGen && slot.activeOperationId === opId && slot.studentConnection) {
          const closedOk = await this.closeStudentConnection(slot);
          if (!closedOk) cancellationUnconfirmed = true;
        }
      }
      throw err;
    } finally {
      if (semaphoreHeld) {
        semaphoreHeld = false;
        this.executionSemaphore.release();
      }
      if (slot.activeOperationId === opId) {
        slot.activeOperationId = null;
      }
      if (slot.activeAbortController === abortCtrl) {
        slot.activeAbortController = null;
      }
      if (slot.activeOperationPromise === opPromise) {
        slot.activeOperationPromise = null;
      }
      resolveOp();

      if (slot.generation === opGen && slot.state === 'EXECUTING') {
        if (cancellationUnconfirmed) {
          this.markQuarantined(slot, 'unconfirmed_query_cancellation', {
            requiresTerminationVerification: true,
            lastRecoveryError: 'unconfirmed_query_cancellation',
          });
        } else if (unexpectedError) {
          this.markQuarantined(slot, 'unexpected_operation_failure', {
            requiresTerminationVerification: true,
            lastRecoveryError: 'unexpected_execute_exception',
          });
        } else {
          slot.state = 'READY';
        }
      }
    }
  }

  async resetSandbox(
    sandboxId: string,
    sandboxToken: string | undefined,
  ): Promise<ResetSandboxResponse> {
    const reservation = this.reserveSlotOperationSync(sandboxId, sandboxToken, 'RESETTING');
    if (reservation.kind === 'expired') {
      await reservation.destroyPromise;
      throw new RegistryError(
        410,
        'SANDBOX_EXPIRED',
        'Phiên sandbox đã hết hạn. Vui lòng khởi tạo lại.',
      );
    }
    if (reservation.kind !== 'reserved') {
      throw new RegistryError(500, 'INTERNAL_RESERVATION_ERROR', 'Trạng thái cấp quyền không hợp lệ.');
    }

    const { slot, opGen: resetGen, opId, abortCtrl, opPromise, resolveOp } = reservation;
    let resetCompleted = false;

    try {
      const killOk = await this.closeStudentConnection(slot);
      if (!killOk) {
        this.markQuarantined(slot, 'unconfirmed_thread_termination_on_reset', {
          requiresTerminationVerification: true,
          lastRecoveryError: 'kill_thread_unconfirmed_on_reset',
        });
        throw new RegistryError(
          503,
          'SANDBOX_QUARANTINED',
          'Không thể đóng kết nối cũ an toàn; slot đã chuyển sang QUARANTINED.',
        );
      }

      const dataset = slot.dataset!;
      try {
        await this.resetDatabaseSchema(slot.dbName, dataset.seedStatements);
      } catch {
        this.markQuarantined(slot, 'reset_schema_failed', {
          requiresTerminationVerification: false,
          lastRecoveryError: 'reset_schema_failed',
        });
        throw new RegistryError(
          503,
          'SANDBOX_RESET_FAILED',
          'Reset dữ liệu sandbox thất bại; slot đã được cách ly sang QUARANTINED.',
        );
      }

      if (this.shuttingDown || slot.generation !== resetGen || slot.state !== 'RESETTING') {
        throw new RegistryError(
          503,
          'SERVER_SHUTTING_DOWN',
          'SQL Runner đang tắt trong khi reset sandbox.',
        );
      }

      slot.expiresAtMs = Date.now() + this.config.limits.sandboxTtlMs;
      slot.state = 'READY';
      resetCompleted = true;
      this.persistManifest();

      return {
        sandboxId: slot.sandboxId!,
        datasetId: dataset.id,
        resetAt: new Date().toISOString(),
        expiresAt: new Date(slot.expiresAtMs).toISOString(),
        message: `Đã khôi phục dữ liệu ban đầu cho ${dataset.name}.`,
      };
    } finally {
      if (slot.activeOperationId === opId) {
        slot.activeOperationId = null;
      }
      if (slot.activeAbortController === abortCtrl) {
        slot.activeAbortController = null;
      }
      if (slot.activeOperationPromise === opPromise) {
        slot.activeOperationPromise = null;
      }
      resolveOp();

      if (!resetCompleted && !this.shuttingDown && slot.generation === resetGen && slot.state === 'RESETTING') {
        this.markQuarantined(slot, 'reset_schema_failed', {
          requiresTerminationVerification: true,
          lastRecoveryError: 'reset_aborted_unexpectedly',
        });
      }
    }
  }

  async reclaimMockExamSandbox(sandboxId: string, sandboxToken: string): Promise<void> {
    const slot = this.sandboxIdToSlot.get(sandboxId);
    if (slot?.state === 'DESTROYING') {
      this.requireAuthorizedSlot(sandboxId, sandboxToken);
      await slot.activeDestroyPromise;
    }
    const isQuarantined = () => this.getQuarantineReport().some(({ meta }) => meta?.previousSandboxId === sandboxId);
    if (isQuarantined()) {
      await this.recoverQuarantinedSlots(new Set([sandboxId]));
      if (isQuarantined()) {
        throw new RegistryError(503, 'SANDBOX_QUARANTINED', 'Slot thi đang cách ly và chờ phục hồi.');
      }
      return;
    }
    try {
      await this.deleteSandbox(sandboxId, sandboxToken);
    } catch (error) {
      if (!(error instanceof RegistryError && ['SANDBOX_NOT_FOUND', 'SANDBOX_EXPIRED'].includes(error.code))) {
        throw error;
      }
    }
  }

  async deleteSandbox(
    sandboxId: string,
    sandboxToken: string | undefined,
  ): Promise<DeleteSandboxResponse> {
    const slot = this.requireAuthorizedSlot(sandboxId, sandboxToken);

    if (slot.state === 'DESTROYING') {
      throw new RegistryError(
        409,
        'SANDBOX_DESTROYING',
        'Sandbox đang trong quá trình hủy và dọn dẹp.',
      );
    }
    if (slot.state === 'RESETTING' || slot.state === 'ALLOCATING') {
      throw new RegistryError(
        409,
        'SANDBOX_BUSY',
        `Không thể xóa sandbox khi đang ở trạng thái ${slot.state}.`,
      );
    }
    if (slot.state === 'FREE' || slot.state === 'QUARANTINED' || slot.state === 'RECOVERING') {
      throw new RegistryError(404, 'SANDBOX_NOT_FOUND', 'Sandbox không tồn tại hoặc đã bị xóa.');
    }

    await this.destroySlotInternal(slot, slot.generation, true);
    return {
      sandboxId,
      deleted: true,
      deletedAt: new Date().toISOString(),
    };
  }
}
