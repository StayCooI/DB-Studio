import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SyncConflict } from '@shared/localDataContract';
import { loadDataServiceConfig } from '../server/src/config.ts';
import { openAndMigrateDatabase } from '../server/src/db/migrations.ts';
import { buildDataServiceServer } from '../server/src/http/app.ts';
import { ProcessLock } from '../server/src/instanceLock.ts';
import { ensureDataDirectories } from '../server/src/paths.ts';
import { LearningDataRepository } from '../server/src/repository.ts';
import { DataServiceApiError, DataServiceClient } from '../src/storage/dataServiceClient.ts';
import type { CacheMetaState, LocalMigrationMarker, PendingOutboxOp } from '../src/storage/db.ts';
import {
  PersistentStorageManager,
  type OutboxPersistence,
} from '../src/storage/syncManager.ts';
import type { QuestionDraft } from '../src/types/spec.ts';

const tempDirsToClean: string[] = [];

function makeTempDir(prefix = 'dbstudio-safety-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirsToClean.push(dir);
  return dir;
}

function makeDraft(questionId: string, answerInput: string, updatedAt = 1000): QuestionDraft {
  return {
    questionId,
    answerInput,
    scratchpad: '',
    selfCheckedRubricIds: [],
    revealedHintLevel: 0,
    collapsedHints: { 1: false, 2: false, 3: false },
    bookmarked: false,
    updatedAt,
  };
}

function createDeferred<T = void>() {
  let resolve!: (val: T | PromiseLike<T>) => void;
  let reject!: (err?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class InMemoryDurableOutbox implements OutboxPersistence {
  meta: CacheMetaState | undefined;
  pendingOps = new Map<string, PendingOutboxOp>();
  conflicts = new Map<string, SyncConflict>();
  markers = new Map<string, LocalMigrationMarker>();
  failNextConflictCommit: Error | null = null;
  failAllPuts: Error | null = null;

  async loadAll() {
    return {
      meta: this.meta ? structuredClone(this.meta) : undefined,
      pendingOps: Array.from(this.pendingOps.values()).map((op) => structuredClone(op)),
      conflicts: Array.from(this.conflicts.values()).map((c) => structuredClone(c)),
    };
  }

  async saveMeta(meta: CacheMetaState) {
    const mergedSeq = Math.max(this.meta?.lastOpSeq ?? 0, meta.lastOpSeq ?? 0);
    this.meta = structuredClone({ ...meta, lastOpSeq: mergedSeq });
  }

  async putPendingOp(
    op: PendingOutboxOp,
    meta?: CacheMetaState,
    options: { allowCrossTabOverwrite?: boolean } = {},
  ) {
    if (this.failAllPuts) throw this.failAllPuts;
    const existing = this.pendingOps.get(op.opKey);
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
    this.pendingOps.set(op.opKey, structuredClone(op));
    if (meta) {
      const mergedSeq = Math.max(
        this.meta?.lastOpSeq ?? 0,
        meta.lastOpSeq ?? 0,
        op.opSeq ?? 0,
      );
      this.meta = structuredClone({ ...meta, lastOpSeq: mergedSeq });
    }
  }

  async deletePendingOp(opKey: string, expectedOpSeq?: number, expectedOpId?: string) {
    const existing = this.pendingOps.get(opKey);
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
    this.pendingOps.delete(opKey);
  }

  async commitConflictAndClearPending(
    opKey: string,
    expectedOpSeq: number | undefined,
    conflict: SyncConflict,
    expectedOpId?: string,
  ) {
    // Transactional emulation: if conflict commit fails, pendingOps MUST NOT be modified!
    if (this.failNextConflictCommit) {
      const err = this.failNextConflictCommit;
      this.failNextConflictCommit = null;
      throw err;
    }
    const existing = this.pendingOps.get(opKey);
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
    this.conflicts.set(conflict.conflictId, structuredClone(conflict));
    this.pendingOps.delete(opKey);
  }

  async putConflict(conflict: SyncConflict) {
    this.conflicts.set(conflict.conflictId, structuredClone(conflict));
  }

  async deleteConflict(conflictId: string) {
    this.conflicts.delete(conflictId);
  }

  async getMigrationMarker(markerKey: string) {
    const m = this.markers.get(markerKey);
    return m ? structuredClone(m) : undefined;
  }

  async putMigrationMarker(marker: LocalMigrationMarker) {
    this.markers.set(marker.markerKey, structuredClone(marker));
  }

  async clearAllAfterReset(meta: CacheMetaState) {
    this.pendingOps.clear();
    this.conflicts.clear();
    this.meta = structuredClone(meta);
  }

  async clearOnReplaceImport(meta: CacheMetaState) {
    this.pendingOps.clear();
    this.conflicts.clear();
    this.meta = structuredClone(meta);
  }
}

async function createTestServer(baseDir: string, forcedPort = 0) {
  const config = loadDataServiceConfig({
    env: {
      DBSTUDIO_DATA_DIR: baseDir,
      DBSTUDIO_DATA_PORT: String(forcedPort),
      DBSTUDIO_DATA_SESSION_TOKEN: 'safety-test-token-' + Math.random().toString(36).slice(2),
    },
  });
  ensureDataDirectories(config.paths);
  const opened = await openAndMigrateDatabase({
    dbFilePath: config.paths.dbFilePath,
    backupsDir: config.paths.backupsDir,
    platform: config.paths.platform,
  });
  const repo = new LearningDataRepository({
    db: opened.db,
    paths: config.paths,
    schemaStatus: opened.schemaStatus,
    schemaVersion: opened.schemaVersion,
    supportedSchemaVersion: opened.supportedSchemaVersion,
    schemaMessage: opened.schemaMessage,
  });
  const srv = buildDataServiceServer(config, repo);
  const bound = await srv.listen();
  const baseUrl = `http://${bound.host}:${bound.port}`;
  return {
    paths: config.paths,
    opened,
    repo,
    baseUrl,
    port: bound.port,
    close: async () => {
      await srv.close();
      if (opened.db.isOpen) opened.db.close();
    },
  };
}

function installLocalStorageMock() {
  const store = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };
  (globalThis as Record<string, unknown>).window = {
    localStorage: mockLocalStorage,
  };
  return {
    store,
    cleanup: () => {
      delete (globalThis as Record<string, unknown>).window;
    },
  };
}

function runLockWorkerProcess(
  lockFilePath: string,
  opts: { holdMs?: number; release?: boolean; delayMs?: number } = {},
): Promise<{ status: 'acquired' | 'rejected'; message: string; lockToken?: string; pid?: number }> {
  return new Promise((resolve) => {
    const repoRoot = process.cwd();
    const lockModUrl = new URL('../server/src/instanceLock.ts', import.meta.url).href;
    const script = `
      import { ProcessLock } from ${JSON.stringify(lockModUrl)};
      const delay = ${opts.delayMs ?? 0};
      if (delay > 0) await new Promise(r => setTimeout(r, delay));
      const lock = new ProcessLock(${JSON.stringify(lockFilePath)});
      try {
        lock.acquire({ host: '127.0.0.1', port: 3199, dataDir: ${JSON.stringify(path.dirname(lockFilePath))} });
        process.stdout.write(JSON.stringify({ status: 'acquired', message: 'ok', lockToken: lock.lockToken, pid: process.pid }) + '\\n');
        const hold = ${opts.holdMs ?? 150};
        if (hold > 0) await new Promise(r => setTimeout(r, hold));
        ${opts.release === false ? '' : 'lock.release();'}
      } catch (err) {
        process.stdout.write(JSON.stringify({ status: 'rejected', message: err instanceof Error ? err.message : String(err), pid: process.pid }) + '\\n');
        process.exit(1);
      }
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let errOut = '';
    child.stdout?.on('data', (d) => {
      out += String(d);
    });
    child.stderr?.on('data', (d) => {
      errOut += String(d);
    });
    child.on('exit', () => {
      const line = out.trim().split('\n').pop() ?? '';
      try {
        resolve(JSON.parse(line));
      } catch {
        resolve({ status: 'rejected', message: errOut || out || 'worker crashed' });
      }
    });
  });
}

afterEach(() => {
  vi.useRealTimers();
  delete (globalThis as Record<string, unknown>).window;
  while (tempDirsToClean.length > 0) {
    const dir = tempDirsToClean.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Phase 5.0.1.1 — P0.1 Pending Outbox & Conflict Race Safety', () => {
  it('A: A success while B queued rebases B baseRevision durably and commits B next', async () => {
    const dir = makeTempDir();
    const h = await createTestServer(dir);
    try {
      const client = new DataServiceClient(h.baseUrl);
      const outbox = new InMemoryDurableOutbox();
      const manager = new PersistentStorageManager(client, { outbox });
      await manager.initialize();

      const gateA = createDeferred<void>();
      const startedA = createDeferred<void>();
      const origSaveTheory = client.saveTheoryDraft.bind(client);
      let callNum = 0;

      vi.spyOn(client, 'saveTheoryDraft').mockImplementation(async (...args) => {
        callNum += 1;
        if (callNum === 1) {
          startedA.resolve();
          await gateA.promise;
        }
        return origSaveTheory(...args);
      });

      manager.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'ANSWER_A', 1001), { immediate: true });
      await startedA.promise;

      // Queue B while A is paused in-flight
      manager.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'ANSWER_B', 1002), { immediate: true });
      expect(manager.getSnapshot().pendingCount).toBe(1);
      expect(manager.getSnapshot().syncStatus).not.toBe('saved');

      gateA.resolve();
      await manager.flushNow();

      expect(callNum).toBe(2);
      expect(manager.getSnapshot().pendingCount).toBe(0);
      expect(manager.getSnapshot().conflicts).toHaveLength(0);
      expect(manager.getSnapshot().syncStatus).toBe('saved');
      expect(outbox.pendingOps.size).toBe(0);
      expect(h.repo.getBootstrap().data.theoryDrafts['ch4-khang-p4-q1'].answerInput).toBe('ANSWER_B');
      expect(h.repo.getBootstrap().revisions.theoryDrafts['ch4-khang-p4-q1']).toBe(2);
    } finally {
      await h.close();
    }
  });

  it('B: A returns 409 REVISION_CONFLICT while B queued never deletes B and preserves B in conflict (also Active Exam conflict)', async () => {
    const dir = makeTempDir();
    const h = await createTestServer(dir);
    try {
      const client = new DataServiceClient(h.baseUrl);
      const outbox = new InMemoryDurableOutbox();
      const manager = new PersistentStorageManager(client, { outbox });
      await manager.initialize();

      // Another browser bumps revision to 1 first
      h.repo.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'SERVER_OTHER_BROWSER', 2000), 0);

      const gateA = createDeferred<void>();
      const startedA = createDeferred<void>();
      const origSaveTheory = client.saveTheoryDraft.bind(client);
      let callNum = 0;

      vi.spyOn(client, 'saveTheoryDraft').mockImplementation(async (...args) => {
        callNum += 1;
        if (callNum === 1) {
          startedA.resolve();
          await gateA.promise;
        }
        return origSaveTheory(...args);
      });

      manager.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'DRAFT_A_STALE', 2001), { immediate: true });
      await startedA.promise;

      manager.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'DRAFT_B_LATEST', 2002), { immediate: true });
      gateA.resolve();
      await manager.flushNow();

      const snap = manager.getSnapshot();
      expect(snap.syncStatus).toBe('conflict');
      expect(snap.conflicts).toHaveLength(1);
      expect((snap.conflicts[0].localPayload as QuestionDraft).answerInput).toBe('DRAFT_B_LATEST');
      expect(outbox.conflicts.size).toBe(1);
      expect((Array.from(outbox.conflicts.values())[0].localPayload as QuestionDraft).answerInput).toBe(
        'DRAFT_B_LATEST',
      );
      expect(outbox.pendingOps.size).toBe(0);

      // Verify ACTIVE_EXAM_LOCKED_BY_OTHER_BROWSER never deadlocks or deletes newer queued mockExam op
      const otherSess = {
        sessionId: 'sess-lock-race',
        examId: 'exam-1',
        examTitle: 'Exam 1',
        isSynthetic: false,
        status: 'in_progress' as const,
        durationMinutes: 60,
        startedAt: 1000,
        deadlineAt: 4000,
        activeQuestionId: 'ch4-khang-p4-q1',
        flaggedQuestionIds: [],
        answers: {},
        chaseGrids: {},
        scratchpads: {},
        selfCheckedRubrics: {},
        selfAssessments: {},
      };
      h.repo.saveMockExamSession(otherSess, 'other-browser', 0);

      const gateExam = createDeferred<void>();
      const startedExam = createDeferred<void>();
      let examCalls = 0;
      const origSaveExam = client.saveMockExamSession.bind(client);
      vi.spyOn(client, 'saveMockExamSession').mockImplementation(async (...args) => {
        examCalls += 1;
        if (examCalls === 1) {
          startedExam.resolve();
          await gateExam.promise;
          throw new DataServiceApiError(
            409,
            'ACTIVE_EXAM_LOCKED_BY_OTHER_BROWSER',
            'Locked by other browser',
          );
        }
        return origSaveExam(...args);
      });

      manager.saveMockExamSession({ ...otherSess, activeQuestionId: 'q_old' }, { immediate: true });
      await startedExam.promise;
      manager.saveMockExamSession({ ...otherSess, activeQuestionId: 'q_newer' }, { immediate: true });
      gateExam.resolve();

      // Must complete cleanly without deadlock!
      await manager.flushNow();
      expect(examCalls).toBe(2);
    } finally {
      await h.close();
    }
  });

  it('C: A fails with network timeout/error while B is queued preserves B in outbox and recovers later', async () => {
    const dir = makeTempDir();
    const h = await createTestServer(dir);
    try {
      const client = new DataServiceClient(h.baseUrl);
      const outbox = new InMemoryDurableOutbox();
      const manager = new PersistentStorageManager(client, { outbox });
      await manager.initialize();

      const gateA = createDeferred<void>();
      const startedA = createDeferred<void>();
      const origSaveTheory = client.saveTheoryDraft.bind(client);
      let serverOffline = true;
      let calls = 0;
      vi.spyOn(client, 'saveTheoryDraft').mockImplementation(async (...args) => {
        calls += 1;
        if (calls === 1) {
          startedA.resolve();
          await gateA.promise;
        }
        if (serverOffline) {
          throw new DataServiceApiError(0, 'SERVICE_OFFLINE', 'Timeout while flushing A');
        }
        return origSaveTheory(...args);
      });

      manager.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'TIMEOUT_A', 3001), { immediate: true });
      await startedA.promise;
      manager.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'KEEP_B_SAFE', 3002), { immediate: true });
      gateA.resolve();

      await manager.flushNow();
      expect(manager.getSnapshot().syncStatus).toBe('offline');
      expect(manager.getSnapshot().pendingCount).toBe(1);
      expect((outbox.pendingOps.get('theoryDraft:ch4-khang-p4-q1')?.payload as QuestionDraft).answerInput).toBe(
        'KEEP_B_SAFE',
      );

      serverOffline = false;
      await manager.flushNow();
      expect(manager.getSnapshot().syncStatus).toBe('saved');
      expect(manager.getSnapshot().pendingCount).toBe(0);
      expect(h.repo.getBootstrap().data.theoryDrafts['ch4-khang-p4-q1'].answerInput).toBe(
        'KEEP_B_SAFE',
      );
    } finally {
      await h.close();
    }
  });

  it('D: A and B created within the exact same millisecond are distinguished by monotonic opSeq', async () => {
    const dir = makeTempDir();
    const h = await createTestServer(dir);
    try {
      const fixedNow = 1_750_000_000_000;
      vi.spyOn(Date, 'now').mockReturnValue(fixedNow);

      const client = new DataServiceClient(h.baseUrl);
      const outbox = new InMemoryDurableOutbox();
      const manager = new PersistentStorageManager(client, { outbox });
      await manager.initialize();

      const gateA = createDeferred<void>();
      const startedA = createDeferred<void>();
      const origSave = client.saveTheoryDraft.bind(client);
      let calls = 0;
      vi.spyOn(client, 'saveTheoryDraft').mockImplementation(async (...args) => {
        calls += 1;
        if (calls === 1) {
          startedA.resolve();
          await gateA.promise;
        }
        return origSave(...args);
      });

      manager.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'SAME_MS_A', fixedNow), { immediate: true });
      await startedA.promise;
      manager.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'SAME_MS_B', fixedNow), { immediate: true });
      await new Promise((r) => setTimeout(r, 0));

      const queuedOp = outbox.pendingOps.get('theoryDraft:ch4-khang-p4-q1');
      expect(queuedOp?.opSeq).toBe(2);
      expect(queuedOp?.updatedAt).toBe(fixedNow);

      gateA.resolve();
      await manager.flushNow();

      expect(calls).toBe(2);
      expect(h.repo.getBootstrap().data.theoryDrafts['ch4-khang-p4-q1'].answerInput).toBe(
        'SAME_MS_B',
      );
      expect(manager.getSnapshot().syncStatus).toBe('saved');
    } finally {
      vi.restoreAllMocks();
      await h.close();
    }
  });

  it('E: Restart after rebasing operation B (before B is sent) commits B cleanly without false conflict', async () => {
    const dir = makeTempDir();
    const h = await createTestServer(dir);
    try {
      const client1 = new DataServiceClient(h.baseUrl);
      const outbox = new InMemoryDurableOutbox();
      const mgr1 = new PersistentStorageManager(client1, { outbox });
      await mgr1.initialize();

      const gateA = createDeferred<void>();
      const startedA = createDeferred<void>();
      const origSave1 = client1.saveTheoryDraft.bind(client1);
      let callCount = 0;
      vi.spyOn(client1, 'saveTheoryDraft').mockImplementation(async (...args) => {
        callCount += 1;
        if (callCount === 1) {
          startedA.resolve();
          await gateA.promise;
          return origSave1(...args);
        }
        // Simulate abrupt offline / app close right after A committed and B was rebased
        throw new DataServiceApiError(0, 'SERVICE_OFFLINE', 'Tab closed before B dispatched');
      });

      mgr1.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'SAVED_A', 4001), { immediate: true });
      await startedA.promise;
      mgr1.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'REBASED_B', 4002), { immediate: true });
      gateA.resolve();

      await mgr1.flushNow();

      // Rebased B must have baseRevision = 1 persisted in durable outbox BEFORE B succeeded
      const persistedB = outbox.pendingOps.get('theoryDraft:ch4-khang-p4-q1');
      expect(persistedB).toBeDefined();
      expect(persistedB?.baseRevision).toBe(1);
      expect((persistedB?.payload as QuestionDraft).answerInput).toBe('REBASED_B');

      // New manager instance simulates restarting browser from durable outbox
      const client2 = new DataServiceClient(h.baseUrl);
      const mgr2 = new PersistentStorageManager(client2, { outbox });
      await mgr2.initialize();

      expect(mgr2.getSnapshot().conflicts).toHaveLength(0);
      expect(mgr2.getSnapshot().pendingCount).toBe(0);
      expect(mgr2.getSnapshot().syncStatus).toBe('saved');
      expect(h.repo.getBootstrap().data.theoryDrafts['ch4-khang-p4-q1'].answerInput).toBe(
        'REBASED_B',
      );
      expect(h.repo.getBootstrap().revisions.theoryDrafts['ch4-khang-p4-q1']).toBe(2);

      // Next op after restart continues monotonically beyond rebased opSeq
      const lsMock = installLocalStorageMock();
      try {
        mgr2.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'AFTER_RESTART_C', 4003), {
          immediate: false,
        });
        await new Promise((r) => setTimeout(r, 0));
        const opC = outbox.pendingOps.get('theoryDraft:ch4-khang-p4-q1');
        expect((opC?.opSeq ?? 0) > (persistedB?.opSeq ?? 0)).toBe(true);
        await mgr2.flushNow();
      } finally {
        lsMock.cleanup();
      }
    } finally {
      await h.close();
    }
  });

  it('F: Interrupted conflict persistence rolls back transaction and preserves newest payload', async () => {
    const dir = makeTempDir();
    const h = await createTestServer(dir);
    try {
      const client = new DataServiceClient(h.baseUrl);
      const outbox = new InMemoryDurableOutbox();
      const mgr = new PersistentStorageManager(client, { outbox });
      await mgr.initialize();

      // Server moved ahead by another browser
      h.repo.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'REMOTE_V1', 5000), 0);

      outbox.failNextConflictCommit = new Error('Simulated IndexedDB transaction abort');

      mgr.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'NEWEST_UNSAVED', 5001), { immediate: true });
      await mgr.flushNow();

      // Newest payload MUST NOT be lost in outbox, memory, or state.conflicts; NEVER status 'saved'
      expect(mgr.getSnapshot().syncStatus).not.toBe('saved');
      expect(mgr.getSnapshot().pendingCount).toBe(1);
      expect(mgr.getSnapshot().conflicts).toHaveLength(1);
      expect((mgr.getSnapshot().conflicts[0].localPayload as QuestionDraft).answerInput).toBe(
        'NEWEST_UNSAVED',
      );
      const durableOp = outbox.pendingOps.get('theoryDraft:ch4-khang-p4-q1');
      expect(durableOp).toBeDefined();
      expect((durableOp?.payload as QuestionDraft).answerInput).toBe('NEWEST_UNSAVED');

      // Recovering after restart with healthy IDB restores and surfaces conflict cleanly
      const mgrRestart = new PersistentStorageManager(client, { outbox });
      await mgrRestart.initialize();
      expect(mgrRestart.getSnapshot().syncStatus).toBe('conflict');
      expect(
        (mgrRestart.getSnapshot().conflicts[0].localPayload as QuestionDraft).answerInput,
      ).toBe('NEWEST_UNSAVED');
    } finally {
      await h.close();
    }
  });
});

describe('Phase 5.0.1.1 — P0.2 Destructive Operation Safety (Reset, Export, Import)', () => {
  it('A & B: Reset returning 409 or SERVICE_OFFLINE preserves all user data, theme mirror, pendingOps, and conflicts', async () => {
    const dir = makeTempDir();
    const h = await createTestServer(dir);
    const ls = installLocalStorageMock();
    try {
      const client = new DataServiceClient(h.baseUrl);
      const outbox = new InMemoryDurableOutbox();
      const mgr = new PersistentStorageManager(client, { outbox });
      await mgr.initialize();

      mgr.savePreference('theme', 'obsidian', { force: true });
      mgr.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'KEEP_ME', 6000), { immediate: true });
      await mgr.flushNow();
      expect(ls.store.get('dbstudio.theme')).toBe('obsidian');

      // Start an active exam on server so reset gets 409 ACTIVE_EXAM_IN_PROGRESS
      h.repo.saveMockExamSession(
        {
          sessionId: 'sess-active-reset',
          examId: 'exam-1',
          examTitle: 'Exam',
          isSynthetic: false,
          status: 'in_progress',
          durationMinutes: 60,
          startedAt: 1000,
          deadlineAt: 99999,
          activeQuestionId: 'ch4-khang-p4-q1',
          flaggedQuestionIds: [],
          answers: {},
          chaseGrids: {},
          scratchpads: {},
          selfCheckedRubrics: {},
          selfAssessments: {},
        },
        mgr.clientId,
        0,
      );
      await mgr.refreshFromServer(true);

      // A. Reset during active exam returns 409 -> ALL data untouched!
      await expect(mgr.resetAllData()).rejects.toThrow(/phiên thi thử chưa nộp/);
      expect(mgr.getSnapshot().data.theoryDrafts['ch4-khang-p4-q1'].answerInput).toBe('KEEP_ME');
      expect(mgr.getSnapshot().data.preferences.theme).toBe('obsidian');
      expect(ls.store.get('dbstudio.theme')).toBe('obsidian');
      expect(outbox.meta?.snapshot?.theoryDrafts['ch4-khang-p4-q1']?.answerInput).toBe('KEEP_ME');

      // Finish exam so next test isolates offline reset failure cleanly
      const activeSess = h.repo.getBootstrap().data.mockExamSessions[0];
      h.repo.saveMockExamSession(
        { ...activeSess, status: 'submitted', submittedAt: 5000 },
        mgr.clientId,
        1,
      );
      await mgr.refreshFromServer(true);

      // Stop service and queue a pending draft -> Test B
      await h.close();
      mgr.saveTheoryDraft(makeDraft('ch4-khang-p4-q2', 'UNSAVED_OFFLINE', 6005), { immediate: true });
      await mgr.flushNow();

      // Without discardPending -> blocks immediately
      await expect(mgr.resetAllData()).rejects.toThrow(/xác nhận hủy bỏ/);
      // Even WITH discardPending, offline reset FAILS -> MUST NOT wipe local cache/pending/theme or show empty snapshot!
      await expect(mgr.resetAllData({ discardPending: true })).rejects.toThrow(/Không thể kết nối/);

      expect(mgr.getSnapshot().data.theoryDrafts['ch4-khang-p4-q1'].answerInput).toBe('KEEP_ME');
      expect(mgr.getSnapshot().data.theoryDrafts['ch4-khang-p4-q2'].answerInput).toBe('UNSAVED_OFFLINE');
      expect(mgr.getSnapshot().pendingCount).toBe(1);
      expect(outbox.pendingOps.size).toBe(1);
      expect(ls.store.get('dbstudio.theme')).toBe('obsidian');
    } finally {
      ls.cleanup();
      await h.close().catch(() => {});
    }
  });

  it('C, D, E: Failed replace import preserves state; Export rejects pending writes/conflicts; Merge preserves unresolved conflicts', async () => {
    const dir = makeTempDir();
    const h = await createTestServer(dir);
    const ls = installLocalStorageMock();
    try {
      const client = new DataServiceClient(h.baseUrl);
      const outbox = new InMemoryDurableOutbox();
      const mgr = new PersistentStorageManager(client, { outbox });
      await mgr.initialize();

      mgr.savePreference('theme', 'obsidian', { force: true });
      mgr.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'CURRENT_DATA', 7000), { immediate: true });
      await mgr.flushNow();

      const validExport = await mgr.exportBackup();

      // D. Pending write that cannot flush -> exportBackup MUST fail cleanly
      const origSaveTheory = client.saveTheoryDraft.bind(client);
      vi.spyOn(client, 'saveTheoryDraft').mockRejectedValueOnce(
        new DataServiceApiError(0, 'SERVICE_OFFLINE', 'Offline on export'),
      );
      mgr.saveTheoryDraft(makeDraft('ch4-khang-p4-q2', 'UNFLUSHED_FOR_EXPORT', 7001), {
        immediate: false,
      });
      await expect(mgr.exportBackup()).rejects.toThrow(/chưa lưu được xuống SQLite/);

      // Flush q2 cleanly, then create conflict on q1
      vi.spyOn(client, 'saveTheoryDraft').mockImplementation(origSaveTheory);
      await mgr.flushNow();

      h.repo.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'SERVER_FOR_CONFLICT', 7002), 1);
      mgr.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'LOCAL_FOR_CONFLICT', 7003), { immediate: true });
      await mgr.flushNow();
      expect(mgr.getSnapshot().conflicts).toHaveLength(1);
      expect(mgr.getSnapshot().syncStatus).toBe('conflict');

      // D2. Export while unresolved conflict exists -> MUST reject cleanly
      await expect(mgr.exportBackup()).rejects.toThrow(/xung đột/);

      // C1. Replace import while unresolved conflict exists without discardPending -> rejected cleanly
      await expect(mgr.importBackup(validExport.envelope, 'replace', true)).rejects.toThrow(
        /xung đột/,
      );

      // C2. Replace import fails on server (corrupt envelope checksum / 400) -> data, theme, conflicts UNCHANGED
      const corruptEnvelope = {
        ...validExport.envelope,
        checksumSha256: '0000badchecksum',
      };
      await expect(
        mgr.importBackup(corruptEnvelope, 'replace', true, { discardPending: true }),
      ).rejects.toThrow();
      expect(mgr.getSnapshot().conflicts).toHaveLength(1);
      expect(ls.store.get('dbstudio.theme')).toBe('obsidian');
      expect(h.repo.getBootstrap().data.theoryDrafts['ch4-khang-p4-q1'].answerInput).toBe(
        'SERVER_FOR_CONFLICT',
      );

      // E. Merge import when unresolved conflict exists MUST NOT silently clear unresolved conflicts!
      const mergeRes = await mgr.importBackup(validExport.envelope, 'merge', false);
      expect(mergeRes.mode).toBe('merge');
      expect(mgr.getSnapshot().conflicts).toHaveLength(1);
      expect(mgr.getSnapshot().syncStatus).toBe('conflict');
      expect(outbox.conflicts.size).toBe(1);
    } finally {
      ls.cleanup();
      await h.close();
    }
  });

  it('F: Reset that commits on server but drops HTTP response reconciles cleanly and idempotently', async () => {
    const dir = makeTempDir();
    const h = await createTestServer(dir);
    const ls = installLocalStorageMock();
    try {
      const client = new DataServiceClient(h.baseUrl);
      const outbox = new InMemoryDurableOutbox();
      const mgr = new PersistentStorageManager(client, { outbox });
      await mgr.initialize();

      mgr.savePreference('theme', 'obsidian', { force: true });
      mgr.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'BEFORE_LOST_RESET', 8000), {
        immediate: true,
      });
      await mgr.flushNow();

      const origReset = client.resetAllData.bind(client);
      let capturedToken: string | undefined;
      vi.spyOn(client, 'resetAllData').mockImplementation(async (payload) => {
        capturedToken = payload?.resetToken;
        // Server DOES execute & commit reset
        await origReset(payload);
        // Simulate TCP connection drop before HTTP response reaches browser!
        throw new DataServiceApiError(0, 'SERVICE_OFFLINE', 'Response lost after reset');
      });

      await mgr.resetAllData();

      expect(capturedToken).toBeTruthy();
      expect(mgr.getSnapshot().syncStatus).toBe('saved');
      expect(mgr.getSnapshot().data.theoryDrafts).toEqual({});
      expect(ls.store.get('dbstudio.theme')).toBeUndefined();
      expect(h.repo.getBootstrap().data.theoryDrafts).toEqual({});

      // Server-side idempotency with same resetToken does not create duplicate backups
      const idempRes = await origReset({ resetToken: capturedToken });
      expect(idempRes.alreadyCommitted).toBe(true);
    } finally {
      ls.cleanup();
      await h.close();
    }
  });
});

describe('Phase 5.0.1.1 — P1.1 ProcessLock Multi-Process & Stale Recovery Hardening', () => {
  it('A, B, C: Concurrent acquires serialize cleanly; crashes leave recoverable locks; concurrent stale recovery grants at most one winner', async () => {
    const dir = makeTempDir('dbstudio-lock-mp-');
    const lockPath = path.join(dir, 'service.lock.json');

    // A. Two OS processes acquire concurrently -> exactly one wins, other rejects cleanly
    const [r1, r2] = await Promise.all([
      runLockWorkerProcess(lockPath, { holdMs: 350, release: true }),
      runLockWorkerProcess(lockPath, { holdMs: 350, release: true }),
    ]);
    const winsA = [r1, r2].filter((r) => r.status === 'acquired');
    const failsA = [r1, r2].filter((r) => r.status === 'rejected');
    expect(winsA).toHaveLength(1);
    expect(failsA).toHaveLength(1);

    // B. Abrupt crash (SIGKILL / no release) leaves stale dead PID -> next process recovers cleanly
    const crashWorker = await runLockWorkerProcess(lockPath, { holdMs: 10, release: false });
    expect(crashWorker.status).toBe('acquired');
    expect(fs.existsSync(lockPath)).toBe(true);
    const staleBefore = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as { pid: number; lockToken: string };
    // Overwrite PID with guaranteed dead PID to simulate hard crash even if worker exit was slow
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ ...staleBefore, pid: 999_999, processStartTime: 'dead' }, null, 2),
    );

    const recoverSingle = await runLockWorkerProcess(lockPath, { holdMs: 50, release: false });
    expect(recoverSingle.status).toBe('acquired');

    // C. Two OS processes race simultaneously to recover the SAME stale lock -> winner keeps lock intact!
    const deadPayload = {
      pid: 999_998,
      lockToken: 'stale-token-race-1',
      host: '127.0.0.1',
      port: 3101,
      startedAt: new Date(Date.now() - 60_000).toISOString(),
      dataDir: dir,
      processStartTime: 'dead',
    };
    fs.writeFileSync(lockPath, JSON.stringify(deadPayload, null, 2));

    const [c1, c2] = await Promise.all([
      runLockWorkerProcess(lockPath, { holdMs: 400, release: false }),
      runLockWorkerProcess(lockPath, { holdMs: 400, release: false }),
    ]);
    const winsC = [c1, c2].filter((r) => r.status === 'acquired');
    const failsC = [c1, c2].filter((r) => r.status === 'rejected');
    expect(winsC).toHaveLength(1);
    expect(failsC).toHaveLength(1);

    // Winner's lock on disk must belong strictly to winner and not have been unlinked/clobbered
    const finalLock = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as {
      pid: number;
      lockToken: string;
    };
    expect(finalLock.lockToken).toBe(winsC[0].lockToken);
    expect(finalLock.pid).toBe(winsC[0].pid);
  });

  it('D, E, F: Malformed locks fail closed without unlink; PID reuse fails closed when unverifiable; stale holder release preserves new lock', async () => {
    const dir = makeTempDir('dbstudio-lock-edge-');
    const lockPath = path.join(dir, 'service.lock.json');

    // D1. Truncated/malformed JSON older than 60s -> fail closed AND file preserved!
    fs.writeFileSync(lockPath, '{"pid": 999999, "host": ');
    const oldTime = new Date(Date.now() - 120_000);
    fs.utimesSync(lockPath, oldTime, oldTime);

    const lockD1 = new ProcessLock(lockPath);
    expect(() => lockD1.acquire({ host: '127.0.0.1', port: 3101, dataDir: dir })).toThrow(
      /bị hỏng hoặc không thể xác minh/,
    );
    expect(fs.existsSync(lockPath)).toBe(true);
    expect(fs.readFileSync(lockPath, 'utf8')).toBe('{"pid": 999999, "host": ');

    // D2. Lock missing lockToken (cannot verify ownership) -> fail closed!
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999 }));
    expect(() => lockD1.acquire({ host: '127.0.0.1', port: 3101, dataDir: dir })).toThrow(
      /thiếu trường xác minh/,
    );
    expect(fs.existsSync(lockPath)).toBe(true);
    fs.unlinkSync(lockPath);

    // E1. PID belongs to another live unrelated process AND ownership cannot be disproved (no processStartTime) -> fail closed!
    const unrelatedChild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], {
      stdio: 'ignore',
    });
    try {
      const childPid = unrelatedChild.pid!;
      fs.writeFileSync(
        lockPath,
        JSON.stringify({
          pid: childPid,
          lockToken: 'old-crashed-token',
          host: '127.0.0.1',
          port: 3101,
          startedAt: new Date(Date.now() - 3_600_000).toISOString(),
          dataDir: dir,
        }),
      );
      const lockNoVerify = new ProcessLock(lockPath, {
        inspectProcess: () => null,
      });
      expect(() =>
        lockNoVerify.acquire({ host: '127.0.0.1', port: 3101, dataDir: dir }),
      ).toThrow(/đang chạy|xác minh quyền sở hữu/);
      expect(fs.existsSync(lockPath)).toBe(true);

      // E2. When lock recorded processStartTime + commandHint AND OS proves PID reuse (different processStartTime & commandHint), recover safely!
      fs.writeFileSync(
        lockPath,
        JSON.stringify({
          pid: childPid,
          lockToken: 'old-reused-pid-token',
          host: '127.0.0.1',
          port: 3101,
          startedAt: new Date(Date.now() - 3_600_000).toISOString(),
          dataDir: dir,
          processStartTime: 'darwin:Mon Jan 1 00:00:00 1990',
          commandHint: 'node server/src/index.ts',
        }),
      );
      const lockProvenReuse = new ProcessLock(lockPath, {
        inspectProcess: (p) =>
          p === childPid
            ? { pid: childPid, processStartTime: 'darwin:Thu Dec 3 02:20:00 2026', commandHint: 'sleep 60' }
            : { pid: p, processStartTime: 'darwin:Thu Dec 3 02:20:00 2026', commandHint: 'vitest' },
      });
      lockProvenReuse.acquire({ host: '127.0.0.1', port: 3101, dataDir: dir });
      const activeAfterReuse = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as {
        pid: number;
        lockToken: string;
      };
      expect(activeAfterReuse.lockToken).toBe(lockProvenReuse.lockToken);
      lockProvenReuse.release();
    } finally {
      unrelatedChild.kill('SIGKILL');
    }

    // F. Dead/superseded holder's release() NEVER deletes new holder's lock (even under same PID)
    const oldHolder = new ProcessLock(lockPath, { lockToken: 'token-old-holder' });
    oldHolder.acquire({ host: '127.0.0.1', port: 3101, dataDir: dir });

    // Simulate lock file replaced by new owner (same PID or different PID)
    const newOwnerPayload = {
      pid: process.pid,
      lockToken: 'token-new-owner',
      host: '127.0.0.1',
      port: 3102,
      startedAt: new Date().toISOString(),
      dataDir: dir,
    };
    fs.writeFileSync(lockPath, JSON.stringify(newOwnerPayload, null, 2));

    oldHolder.release();
    expect(fs.existsSync(lockPath)).toBe(true);
    const remaining = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as { lockToken: string };
    expect(remaining.lockToken).toBe('token-new-owner');
    fs.unlinkSync(lockPath);
  });
});

describe('Phase 5.0.1.1 — P1.2 DatasetEpoch & Legacy Migration Resurrection Prevention', () => {
  it('A, B, C, D: Enforces expectedDatasetEpoch on server mutations and quarantines stale offline ops after reset or replace import', async () => {
    const dir = makeTempDir();
    const h = await createTestServer(dir);
    try {
      const clientA = new DataServiceClient(h.baseUrl);
      const clientB = new DataServiceClient(h.baseUrl);
      const outboxA = new InMemoryDurableOutbox();
      const mgrA = new PersistentStorageManager(clientA, { clientId: 'browser-A', outbox: outboxA });
      const mgrB = new PersistentStorageManager(clientB, { clientId: 'browser-B' });

      await mgrA.initialize();
      await mgrB.initialize();

      const epoch1 = h.repo.getBootstrap().datasetEpoch;

      mgrA.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'SAVED_BEFORE_OFFLINE', 100), {
        immediate: true,
      });
      await mgrA.flushNow();

      // Browser A queues offline edits (including force preference + attempt + draft) tagged with epoch1
      const origSaveTheory = clientA.saveTheoryDraft.bind(clientA);
      vi.spyOn(clientA, 'saveTheoryDraft').mockRejectedValue(
        new DataServiceApiError(0, 'SERVICE_OFFLINE', 'Browser A offline'),
      );
      vi.spyOn(clientA, 'savePreference').mockRejectedValue(
        new DataServiceApiError(0, 'SERVICE_OFFLINE', 'Browser A offline'),
      );

      mgrA.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'STALE_OFFLINE_DRAFT', 200), {
        immediate: true,
      });
      mgrA.savePreference('theme', 'obsidian', { force: true });
      await mgrA.flushNow();
      expect(mgrA.getSnapshot().pendingCount).toBe(2);

      // Browser B resets the database -> changes datasetEpoch to epoch2
      await mgrB.resetAllData();
      const epoch2 = h.repo.getBootstrap().datasetEpoch;
      expect(epoch2).not.toBe(epoch1);

      // C. Direct request with stale expectedDatasetEpoch rejects cleanly with 409 STALE_DATASET_EPOCH
      vi.restoreAllMocks();
      await expect(
        clientA.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'DIRECT_STALE', 250), 0, true, false, {
          expectedDatasetEpoch: epoch1,
        }),
      ).rejects.toMatchObject({ status: 409, code: 'STALE_DATASET_EPOCH' });
      // Even savePreference with force=true cannot bypass stale datasetEpoch!
      await expect(
        clientA.savePreference('theme', 'obsidian', undefined, true, {
          expectedDatasetEpoch: epoch1,
        }),
      ).rejects.toMatchObject({ status: 409, code: 'STALE_DATASET_EPOCH' });
      await expect(
        clientA.recordAttempt({
          questionId: 'ch4-khang-p4-q1',
          mode: 'practice',
          answerInput: 'OLD',
          status: 'correct',
          feedback: 'ok',
          checkedAt: 260,
          expectedDatasetEpoch: epoch1,
        }),
      ).rejects.toMatchObject({ status: 409, code: 'STALE_DATASET_EPOCH' });

      // D. Also test direct flush catching 409 STALE_DATASET_EPOCH (without prior getBootstrap) for B's replace import!
      // Browser A reconnects -> must quarantine stale epoch ops into explicit stale_dataset_epoch conflicts without writing to DB
      await mgrA.refreshFromServer(true);
      const snapAfterReset = mgrA.getSnapshot();
      expect(snapAfterReset.pendingCount).toBe(0);
      expect(snapAfterReset.syncStatus).toBe('conflict');
      expect(snapAfterReset.conflicts).toHaveLength(2);
      expect(snapAfterReset.conflicts.every((c) => c.kind === 'stale_dataset_epoch')).toBe(true);
      // SQLite remains clean/reset!
      expect(h.repo.getBootstrap().data.theoryDrafts).toEqual({});
      expect(h.repo.getBootstrap().data.preferences).toEqual({});

      // Discard stale conflicts cleanly ("Bỏ thay đổi cũ")
      for (const c of [...snapAfterReset.conflicts]) {
        await mgrA.resolveConflict(c.conflictId, 'server');
      }
      expect(mgrA.getSnapshot().conflicts).toHaveLength(0);
      expect(mgrA.getSnapshot().syncStatus).toBe('saved');

      // B. Now test Browser B REPLACE import -> Browser A offline op under epoch2 fails cleanly onto epoch3
      await mgrB.refreshFromServer(true);
      mgrB.saveTheoryDraft(makeDraft('ch4-khang-p4-q2', 'REPLACED_BACKUP_CONTENT', 500), {
        immediate: true,
      });
      await mgrB.flushNow();
      const backupForReplace = await mgrB.exportBackup();
      // Mutate current state to simulate diverging before replace
      await mgrB.resetAllData();

      await mgrA.refreshFromServer(true);
      // Offline on A under reset epoch (keep mock rejecting while offline!)
      vi.spyOn(clientA, 'saveTheoryDraft').mockRejectedValue(
        new DataServiceApiError(0, 'SERVICE_OFFLINE', 'Offline on A'),
      );
      mgrA.saveTheoryDraft(makeDraft('ch4-khang-p4-q1', 'STALE_BEFORE_REPLACE', 600), {
        immediate: true,
      });
      await mgrA.flushNow();
      expect(mgrA.getSnapshot().pendingCount).toBe(1);

      // Browser B executes replace import -> new epoch
      await mgrB.importBackup(backupForReplace.envelope, 'replace', true);
      vi.spyOn(clientA, 'saveTheoryDraft').mockImplementation(origSaveTheory);

      // Even if mgrA flushes directly before calling getBootstrap, 409 STALE_DATASET_EPOCH catches it!
      await mgrA.flushNow();
      expect(mgrA.getSnapshot().syncStatus).toBe('conflict');
      expect(mgrA.getSnapshot().conflicts[0].kind).toBe('stale_dataset_epoch');
      expect(h.repo.getBootstrap().data.theoryDrafts['ch4-khang-p4-q1']).toBeUndefined();
      expect(h.repo.getBootstrap().data.theoryDrafts['ch4-khang-p4-q2'].answerInput).toBe(
        'REPLACED_BACKUP_CONTENT',
      );
    } finally {
      vi.restoreAllMocks();
      await h.close();
    }
  });

  it('E: Legacy IndexedDB migration never resurrects deleted records after resetAllData or replace import', async () => {
    const dir = makeTempDir();
    const h = await createTestServer(dir);
    try {
      const client = new DataServiceClient(h.baseUrl);
      const mgr = new PersistentStorageManager(client);
      await mgr.initialize();

      const legacyReqOld = {
        sourceOrigin: 'http://localhost:5173',
        sourceDbName: 'dbstudio_phase1',
        sourceSchemaVersion: 2 as const,
        payloadHash: 'legacy_hash_1',
        preferences: { theme: 'obsidian' },
        theoryDrafts: [makeDraft('ch4-khang-p4-q1', 'LEGACY_ZOMBIE', 100)],
        sqlDrafts: [],
        mistakeRecords: [],
        mockExamSessions: [],
        lessonProgress: [],
      };

      // Reset wipes DB and blocks legacy resurrection
      await mgr.resetAllData();
      expect(h.repo.getBootstrap().legacyMigrationBlocked).toBe(true);

      // Direct migrate call with un-receipted legacy payload MUST fail closed with 409 LEGACY_MIGRATION_BLOCKED
      await expect(h.repo.migrateFromIndexedDb(legacyReqOld)).rejects.toMatchObject({
        statusCode: 409,
        code: 'LEGACY_MIGRATION_BLOCKED',
      });
      expect(h.repo.getBootstrap().data.theoryDrafts).toEqual({});

      // Same protection after replace import!
      const dir2 = makeTempDir();
      const h2 = await createTestServer(dir2);
      try {
        h2.repo.saveTheoryDraft(makeDraft('ch4-khang-p4-q2', 'FRESH_REPLACE', 200), 0);
        const exported = h2.repo.exportBackup();
        await h2.repo.importBackup({
          envelope: exported.envelope,
          mode: 'replace',
          confirmReplace: true,
        });
        expect(h2.repo.getBootstrap().legacyMigrationBlocked).toBe(true);
        await expect(h2.repo.migrateFromIndexedDb(legacyReqOld)).rejects.toMatchObject({
          statusCode: 409,
          code: 'LEGACY_MIGRATION_BLOCKED',
        });
        expect(h2.repo.getBootstrap().data.theoryDrafts['ch4-khang-p4-q1']).toBeUndefined();
        expect(h2.repo.getBootstrap().data.theoryDrafts['ch4-khang-p4-q2'].answerInput).toBe(
          'FRESH_REPLACE',
        );
      } finally {
        await h2.close();
      }
    } finally {
      await h.close();
    }
  });
});
