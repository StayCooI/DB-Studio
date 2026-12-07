import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type mysql from 'mysql2';
import { afterEach, describe, expect, it } from 'vitest';
import { getAllResultSets } from '../shared/sqlLabContract.ts';
import { loadServerConfig, type ServerConfig } from '../server/src/config.ts';
import { measureJsonBytes } from '../server/src/limits.ts';
import { MysqlConnectionManager } from '../server/src/mysql/connectionManager.ts';
import { checkWindowsDirectory } from '../server/src/platform/windows.ts';
import { InstanceLock, InstanceLockError } from '../server/src/sandbox/instanceLock.ts';
import { RegistryError, SandboxRegistry } from '../server/src/sandbox/sandboxRegistry.ts';

function createDeferred<T = void>() {
  let resolve!: (val: T | PromiseLike<T>) => void;
  let reject!: (err?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeTempInstanceDir(slotCount = 4): {
  dir: string;
  config: ServerConfig;
} {
  let dir: string;
  if (process.platform === 'win32') {
    const tmpRoot = fs.realpathSync.native(os.tmpdir());
    dir = path.join(tmpRoot, `dbstudio-conc-${crypto.randomUUID()}`);
    checkWindowsDirectory(dir, true);
  } else {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbstudio-conc-'));
  }
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  const instanceId = `dbstudio-test-${Math.random().toString(16).slice(2, 10)}`;
  fs.writeFileSync(
    path.join(dir, 'instance.json'),
    JSON.stringify({
      instanceId,
      host: '127.0.0.1',
      port: 33071,
      datadir: dataDir,
      slotCount,
    }),
  );

  const slots = Array.from({ length: slotCount }, (_, idx) => {
    const suffix = String(idx + 1).padStart(2, '0');
    return {
      slotIndex: idx + 1,
      dbName: `dbstudio_sbx_${suffix}`,
      user: `dbs_stu_${suffix}`,
      password: `pw_${suffix}`,
    };
  });
  fs.writeFileSync(
    path.join(dir, 'sandbox-slots.json'),
    JSON.stringify({ instanceId, slots }),
  );

  const config = loadServerConfig({
    DB_PORT: '33071',
    DB_LOCAL_DIR: dir,
    DB_SSL_CA_PATH: path.join(dataDir, 'ca.pem'),
    DB_SLOTS_FILE: path.join(dir, 'sandbox-slots.json'),
    DB_ACTIVE_MANIFEST: path.join(dir, 'active-sandboxes.json'),
    DB_INSTANCE_LOCK_PATH: path.join(dir, 'runner.lock.json'),
    DB_PROVISIONER_PASSWORD: 'unit-test-prov-password',
    SQL_QUERY_TIMEOUT_MS: '500',
    SQL_MAX_SCRIPT_DURATION_MS: '2000',
    SQL_MAX_ROWS: '50',
    SQL_MAX_RESPONSE_BYTES: '8192',
    SANDBOX_MAX_CONCURRENT: '3',
    API_MAX_CONCURRENT_EXECUTIONS: '4',
    SANDBOX_TTL_MS: '5000',
  });

  return { dir, config };
}

class FakeMysqlConnection extends EventEmitter {
  threadId = Math.floor(Math.random() * 100000) + 1;
  destroyed = false;
  private readonly queryHandler: (sql: string, emitter: EventEmitter) => void;

  constructor(queryHandler: (sql: string, emitter: EventEmitter) => void) {
    super();
    this.queryHandler = queryHandler;
  }

  promise(): {
    ping: () => Promise<void>;
    end: () => Promise<void>;
    query: (sql: string) => Promise<[unknown[], unknown[]]>;
  } {
    return {
      ping: async () => undefined,
      end: async () => undefined,
      query: async (sql: string): Promise<[unknown[], unknown[]]> => {
        if (sql.startsWith('SET SESSION')) return [[], []];
        return [[], []];
      },
    };
  }

  query(opts: { sql: string }) {
    const emitter = new EventEmitter();
    queueMicrotask(() => {
      this.queryHandler(opts.sql, emitter);
    });
    return emitter;
  }

  destroy() {
    this.destroyed = true;
  }
}

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('Phase 3.1.1 Deterministic Concurrency & Budget Tests (Tests A–N)', { timeout: 30_000 }, () => {
  it('Windows ACL Guard: loadServerConfig rejects unsafe inherited temp directories without private ACLs', () => {
    if (process.platform !== 'win32') return;
    const unsafeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbstudio-unsafe-acl-'));
    tempDirs.push(unsafeDir);
    const unsafeData = path.join(unsafeDir, 'data');
    fs.mkdirSync(unsafeData, { recursive: true });
    expect(() =>
      loadServerConfig({
        DB_PORT: '33071',
        DB_LOCAL_DIR: unsafeDir,
        DB_SSL_CA_PATH: path.join(unsafeData, 'ca.pem'),
        DB_PROVISIONER_PASSWORD: 'unit-test-prov-password',
      }),
    ).toThrow(/CheckDirectory/);
  }, 30_000);

  it('Test A: concurrent createSandbox calls allocate distinct slots and never exceed maxConcurrentSandboxes', async () => {
    const { dir, config } = makeTempInstanceDir(6);
    tempDirs.push(dir);
    config.limits.maxConcurrentSandboxes = 3;

    const healthBarrier = createDeferred();
    const fakeConnMgr = {
      checkHealth: async () => {
        await healthBarrier.promise;
        return { available: true, version: '8.4.11' };
      },
    } as unknown as MysqlConnectionManager;

    const provisionedDbs: string[] = [];
    const registry = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async (dbName, seed) => {
        if (seed.length > 0) provisionedDbs.push(dbName);
      },
    });

    const requests = Array.from({ length: 5 }, () => registry.createSandbox('fixture-qlbd-v1'));
    // Wait a tick so all 5 enter checkHealth/sync checks
    await Promise.resolve();

    // 3 allocating slots must already count toward capacity!
    expect(registry.getActiveCount()).toBe(3);

    healthBarrier.resolve();
    const settled = await Promise.allSettled(requests);

    const fulfilled = settled.filter((r) => r.status === 'fulfilled');
    const rejected = settled.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(3);
    expect(rejected).toHaveLength(2);
    expect(new Set(provisionedDbs).size).toBe(3);
    for (const rej of rejected) {
      expect((rej.reason as RegistryError).statusCode).toBe(429);
    }
  });

  it('Test B: allocation failure releases reservation cleanly when untouched, or cleans/quarantines when dirty', async () => {
    const { dir, config } = makeTempInstanceDir(2);
    tempDirs.push(dir);
    config.limits.maxConcurrentSandboxes = 2;

    let healthy = false;
    const fakeConnMgr = {
      checkHealth: async () => ({ available: healthy, version: healthy ? '8.4.11' : null }),
    } as unknown as MysqlConnectionManager;

    let failSeed = false;
    let failCleanup = false;
    const registry = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async (_dbName, seed) => {
        if (seed.length > 0 && failSeed) throw new Error('Seed failed mid-way');
        if (seed.length === 0 && failCleanup) throw new Error('Cleanup failed');
      },
    });

    // 1. Health failure before touching DB -> slot returns to FREE, zero capacity leak
    await expect(registry.createSandbox('fixture-qlbd-v1')).rejects.toMatchObject({
      statusCode: 503,
      code: 'MYSQL_UNAVAILABLE',
    });
    expect(registry.getActiveCount()).toBe(0);

    // 2. Seed failure + cleanup failure -> slot quarantined, never re-allocated
    healthy = true;
    failSeed = true;
    failCleanup = true;
    await expect(registry.createSandbox('fixture-qlbd-v1')).rejects.toMatchObject({
      statusCode: 503,
      code: 'SANDBOX_PROVISION_FAILED',
    });
    expect(registry.getQuarantinedCount()).toBe(1);
    expect(registry.getSlotStatesSnapshot()[0].state).toBe('QUARANTINED');

    // Next create succeeds ONLY on slot 02 (slot 01 remains QUARANTINED)
    failSeed = false;
    failCleanup = false;
    const sbx2 = await registry.createSandbox('fixture-qlbd-v1');
    expect(sbx2.sandboxId).toMatch(/^sbx_/);
    expect(registry.getSlotStatesSnapshot()[0].state).toBe('QUARANTINED');
    expect(registry.getSlotStatesSnapshot()[1].state).toBe('READY');
  });

  it('Test C: concurrent cleanup and allocation blocks slot reuse until cleanup completes', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);
    config.limits.maxConcurrentSandboxes = 1;

    const cleanupGate = createDeferred();
    let holdCleanups = false;

    const fakeConnMgr = {
      checkHealth: async () => ({ available: true, version: '8.4.11' }),
      killThread: async () => true,
    } as unknown as MysqlConnectionManager;

    const registry = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async (_dbName, seed) => {
        if (seed.length === 0 && holdCleanups) {
          await cleanupGate.promise;
        }
      },
    });

    const sbx1 = await registry.createSandbox('fixture-qlbd-v1');
    holdCleanups = true;

    const delPromise = registry.deleteSandbox(sbx1.sandboxId, sbx1.sandboxToken);
    await Promise.resolve();

    // While DESTROYING is blocked at cleanupGate, slot 01 MUST NOT be reallocated!
    expect(registry.getSlotStatesSnapshot()[0].state).toBe('DESTROYING');
    await expect(registry.createSandbox('fixture-qlbd-v1')).rejects.toMatchObject({
      statusCode: 429,
    });

    cleanupGate.resolve();
    await delPromise;
    expect(registry.getSlotStatesSnapshot()[0].state).toBe('FREE');

    holdCleanups = false;
    const sbx2 = await registry.createSandbox('fixture-qlbd-v1');
    expect(sbx2.sandboxId).not.toBe(sbx1.sandboxId);
  });

  it('Test D: reset vs execute rejects concurrent cross-operations with 409 SANDBOX_BUSY', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);

    const resetGate = createDeferred();
    let holdReset = false;

    const fakeConnMgr = {
      checkHealth: async () => ({ available: true, version: '8.4.11' }),
      killThread: async () => true,
      createStudentConnection: async () =>
        new FakeMysqlConnection((_sql, emitter) => {
          emitter.emit('result', { affectedRows: 0, warningStatus: 0 }, 0);
          emitter.emit('end');
        }) as unknown as mysql.Connection,
      executeStatementWithControls: async () => ({
        outcome: {
          kind: 'statement_result',
          statementIndex: 0,
          statementKind: 'read_query',
          affectedRows: 0,
          insertId: null,
          warningCount: 0,
          message: 'ok',
          durationMs: 1,
        },
        connectionNeedsRecycle: false,
        cancellationConfirmed: true,
        consumedBytes: 100,
      }),
    } as unknown as MysqlConnectionManager;

    const registry = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async (_dbName, seed) => {
        if (seed.length > 0 && holdReset) {
          await resetGate.promise;
        }
      },
    });

    const sbx = await registry.createSandbox('fixture-qlbd-v1');
    holdReset = true;

    const resetPromise = registry.resetSandbox(sbx.sandboxId, sbx.sandboxToken);
    await Promise.resolve();
    expect(registry.getSlotStatesSnapshot()[0].state).toBe('RESETTING');

    await expect(
      registry.executeSql(sbx.sandboxId, sbx.sandboxToken, 'SELECT 1;'),
    ).rejects.toMatchObject({ statusCode: 409, code: 'SANDBOX_BUSY' });

    resetGate.resolve();
    await resetPromise;

    const okRes = await registry.executeSql(sbx.sandboxId, sbx.sandboxToken, 'SELECT 1;');
    expect(okRes.result.kind).toBe('statement_result');
  });

  it('Test E: concurrent delete during multi-statement script cancels remaining statements and prevents stale pipeline from touching new generation', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);

    const stmt0Running = createDeferred();
    const allowStmt0Error = createDeferred();
    const executedIndices: number[] = [];
    let connectionsOpened = 0;

    const fakeConnMgr = {
      checkHealth: async () => ({ available: true, version: '8.4.11' }),
      killThread: async () => {
        allowStmt0Error.resolve();
        return true;
      },
      createStudentConnection: async () => {
        connectionsOpened += 1;
        return new FakeMysqlConnection(() => {}) as unknown as mysql.Connection;
      },
      executeStatementWithControls: async (opts: {
        statementIndex: number;
        abortSignal?: AbortSignal;
      }) => {
        executedIndices.push(opts.statementIndex);
        if (opts.statementIndex === 0) {
          stmt0Running.resolve();
          await allowStmt0Error.promise;
        }
        return {
          outcome: {
            kind: 'execution_error',
            statementIndex: opts.statementIndex,
            code: 'OPERATION_CANCELLED',
            errno: null,
            sqlState: null,
            message: 'cancelled',
            durationMs: 2,
          },
          connectionNeedsRecycle: true,
          cancellationConfirmed: true,
          consumedBytes: 100,
        };
      },
    } as unknown as MysqlConnectionManager;

    const registry = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async () => undefined,
    });

    const sbx1 = await registry.createSandbox('fixture-qlbd-v1');
    const scriptPromise = registry
      .executeSql(sbx1.sandboxId, sbx1.sandboxToken, 'SELECT 1; SELECT 2; SELECT 3;', 'script')
      .catch((e) => e);

    await stmt0Running.promise;
    const delPromise = registry.deleteSandbox(sbx1.sandboxId, sbx1.sandboxToken);

    const [scriptRes, delRes] = await Promise.all([scriptPromise, delPromise]);
    expect(delRes.deleted).toBe(true);
    expect(scriptRes).toBeInstanceOf(RegistryError);
    expect((scriptRes as RegistryError).statusCode).toBe(409);
    // Statements 1 and 2 must NEVER have started
    expect(executedIndices).toEqual([0]);
    expect(connectionsOpened).toBe(1);

    // Slot is cleanly FREE and ready for generation 2
    const sbx2 = await registry.createSandbox('fixture-qlbd-v1');
    expect(sbx2.sandboxId).not.toBe(sbx1.sandboxId);
  });

  it('Test F: expiry vs execute/schema/reset/delete prevents double cleanup and stale connections', async () => {
    const { dir, config } = makeTempInstanceDir(2);
    tempDirs.push(dir);

    const execBarrier = createDeferred();
    let cleanupCallsForDb1 = 0;

    const fakeConnMgr = {
      checkHealth: async () => ({ available: true, version: '8.4.11' }),
      killThread: async () => true,
      createStudentConnection: async () =>
        new FakeMysqlConnection(() => {}) as unknown as mysql.Connection,
      executeStatementWithControls: async () => {
        await execBarrier.promise;
        return {
          outcome: {
            kind: 'statement_result',
            statementIndex: 0,
            statementKind: 'read_query',
            affectedRows: 0,
            insertId: null,
            warningCount: 0,
            message: 'ok',
            durationMs: 1,
          },
          connectionNeedsRecycle: false,
          cancellationConfirmed: true,
          consumedBytes: 100,
        };
      },
    } as unknown as MysqlConnectionManager;

    const registry = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async (dbName, seed) => {
        if (seed.length === 0 && dbName === 'dbstudio_sbx_01') {
          cleanupCallsForDb1 += 1;
        }
      },
    });

    const sbx = await registry.createSandbox('fixture-qlbd-v1');
    const execPromise = registry.executeSql(sbx.sandboxId, sbx.sandboxToken, 'SELECT 1;');
    await Promise.resolve();

    // Force TTL expiry while EXECUTING
    const origNow = Date.now;
    Date.now = () => origNow() + 60000;
    try {
      // Sweep MUST NOT double-clean or tear down EXECUTING slot mid-flight
      const sweptDuringExec = await registry.sweepExpiredSandboxes();
      expect(sweptDuringExec).toBe(0);
      expect(cleanupCallsForDb1).toBe(0);

      execBarrier.resolve();
      await execPromise;

      // Now slot is READY and expired -> concurrent sweep + reset/schema/delete
      const [sweptAfter, s2] = await Promise.all([
        registry.sweepExpiredSandboxes(),
        registry.sweepExpiredSandboxes(),
      ]);
      expect(sweptAfter + s2).toBe(1);
      expect(cleanupCallsForDb1).toBe(1);

      await expect(
        registry.getSchema(sbx.sandboxId, sbx.sandboxToken),
      ).rejects.toMatchObject({ statusCode: 404 });
      await expect(
        registry.resetSandbox(sbx.sandboxId, sbx.sandboxToken),
      ).rejects.toMatchObject({ statusCode: 404 });
      await expect(
        registry.deleteSandbox(sbx.sandboxId, sbx.sandboxToken),
      ).rejects.toMatchObject({ statusCode: 404 });
    } finally {
      Date.now = origNow;
    }
  });

  it('Test G: cleanup failure quarantines slot, retains manifest ownership, and recovery frees only after cleanup succeeds', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);
    config.limits.maxConcurrentSandboxes = 1;

    let failReset = false;
    const fakeConnMgr = {
      checkHealth: async () => ({ available: true, version: '8.4.11' }),
      killThread: async () => true,
      verifySlotConnectionsTerminated: async () => ({ terminated: true, activeThreadIds: [] }),
    } as unknown as MysqlConnectionManager;

    const registry = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async (_dbName, seed) => {
        if (seed.length === 0 && failReset) {
          throw new Error('Disk/MySQL error during cleanup');
        }
      },
    });

    const sbx = await registry.createSandbox('fixture-qlbd-v1');
    failReset = true;

    await expect(
      registry.deleteSandbox(sbx.sandboxId, sbx.sandboxToken),
    ).rejects.toMatchObject({ statusCode: 503, code: 'SANDBOX_QUARANTINED' });

    expect(registry.getQuarantinedCount()).toBe(1);
    const manifest = JSON.parse(fs.readFileSync(config.activeManifestPath, 'utf8'));
    expect(manifest.sandboxes).toHaveLength(1);
    expect(manifest.sandboxes[0].state).toBe('QUARANTINED');

    // Quarantined slot cannot be allocated
    await expect(registry.createSandbox('fixture-qlbd-v1')).rejects.toMatchObject({
      statusCode: 429,
      code: 'NO_FREE_SANDBOX_SLOT',
    });

    // Recovery while cleanup still fails keeps slot QUARANTINED
    const recFail = await registry.recoverQuarantinedSlots();
    expect(recFail).toEqual({ recovered: 0, stillQuarantined: 1 });

    // Recovery after MySQL cleanup succeeds restores slot to FREE
    failReset = false;
    const recOk = await registry.recoverQuarantinedSlots();
    expect(recOk).toEqual({ recovered: 1, stillQuarantined: 0 });
    expect(registry.getSlotStatesSnapshot()[0].state).toBe('FREE');

    const sbx2 = await registry.createSandbox('fixture-qlbd-v1');
    expect(sbx2.sandboxId).not.toBe(sbx.sandboxId);
  });

  it('Test H: old sandbox ID and token cannot access a newly allocated sandbox on the same slot', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);
    config.limits.maxConcurrentSandboxes = 1;

    const fakeConnMgr = {
      checkHealth: async () => ({ available: true, version: '8.4.11' }),
      killThread: async () => true,
    } as unknown as MysqlConnectionManager;

    const registry = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async () => undefined,
    });

    const oldSbx = await registry.createSandbox('fixture-qlbd-v1');
    await registry.deleteSandbox(oldSbx.sandboxId, oldSbx.sandboxToken);

    const newSbx = await registry.createSandbox('fixture-qlbd-v1');
    expect(newSbx.sandboxId).not.toBe(oldSbx.sandboxId);
    expect(newSbx.sandboxToken).not.toBe(oldSbx.sandboxToken);

    // Old sandboxId -> 404
    await expect(
      registry.executeSql(oldSbx.sandboxId, oldSbx.sandboxToken, 'SELECT 1;'),
    ).rejects.toMatchObject({ statusCode: 404 });

    // New sandboxId with old token -> 403
    await expect(
      registry.executeSql(newSbx.sandboxId, oldSbx.sandboxToken, 'SELECT 1;'),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN_SANDBOX_TOKEN' });
  });

  it('Test I: total script deadline cancels slow script, prevents later statements, and keeps backend healthy', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);
    config.limits.queryTimeoutMs = 400;
    config.limits.maxScriptDurationMs = 150;

    let stmtCounter = 0;
    const executedSqls: string[] = [];

    const fakeConnMgr = new MysqlConnectionManager(config);
    fakeConnMgr.checkHealth = async () => ({ available: true, version: '8.4.11' });
    fakeConnMgr.killThread = async () => true;
    fakeConnMgr.createStudentConnection = async () => {
      return new FakeMysqlConnection((sql, emitter) => {
        executedSqls.push(sql);
        stmtCounter += 1;
        // Each statement individually takes ~90ms (< queryTimeoutMs 400ms),
        // so statement #2 exceeds maxScriptDurationMs (150ms)!
        const delay = sql.includes('FAST') ? 5 : 95;
        setTimeout(() => {
          emitter.emit('result', { affectedRows: 0, warningStatus: 0 }, 0);
          emitter.emit('end');
        }, delay);
      }) as unknown as mysql.Connection;
    };

    const registry = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async () => undefined,
    });

    const sbx = await registry.createSandbox('fixture-qlbd-v1');
    const res = await registry.executeSql(
      sbx.sandboxId,
      sbx.sandboxToken,
      'SELECT 1; SELECT 2; SELECT 3; SELECT 4;',
      'script',
    );

    expect(res.result.kind).toBe('script_result');
    if (res.result.kind === 'script_result') {
      expect(res.result.status).toBe('partial_failure');
      expect(res.result.completedStatements).toBe(1);
      expect(res.result.failedStatementIndex).toBe(1);
      const failOutcome = res.result.statements[1];
      expect(failOutcome.kind).toBe('timeout');
      if (failOutcome.kind === 'timeout') {
        expect(failOutcome.reason).toBe('script_deadline');
        expect(failOutcome.partialExecutionNote).toBeTruthy();
      }
      expect(executedSqls).toEqual(['SELECT 1', 'SELECT 2']);
    }

    // Subsequent normal query succeeds
    const fast = await registry.executeSql(sbx.sandboxId, sbx.sandboxToken, 'SELECT "FAST";');
    expect(fast.result.kind).toBe('statement_result');
    expect(stmtCounter).toBe(3);
  });

  it('Test J: strict response budget enforces exact JSON byte cap across scripts, multi-result sets, Unicode, binary, and giant rows', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);
    config.limits.maxResponseBytes = 4096;

    const fakeConnMgr = new MysqlConnectionManager(config);
    fakeConnMgr.checkHealth = async () => ({ available: true, version: '8.4.11' });
    fakeConnMgr.killThread = async () => true;
    fakeConnMgr.createStudentConnection = async () => {
      return new FakeMysqlConnection((sql, emitter) => {
        const fakeField = {
          name: 'txt',
          orgName: 'txt',
          table: 'T',
          columnType: 253,
          encoding: 'utf8',
          characterSet: 45,
        };
        emitter.emit('fields', [fakeField], 0);
        if (sql.includes('GIANT_CELL')) {
          emitter.emit('result', ['"\\\u0007' + 'ă'.repeat(2500)], 0);
        } else if (sql.includes('MANY_UNICODE_ROWS')) {
          for (let i = 0; i < 40; i += 1) {
            emitter.emit('result', [`Dòng ${i}: ${'Tiếng Việt 🚀 '.repeat(12)}`], 0);
          }
        } else if (sql.includes('BINARY_CELL')) {
          emitter.emit(
            'result',
            [{ kind: 'binary', byteLength: 3000, hex: 'aa'.repeat(3000), preview: '0xaa...' }],
            0,
          );
        }
        emitter.emit('end');
      }) as unknown as mysql.Connection;
    };

    const registry = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async () => undefined,
    });
    const sbx = await registry.createSandbox('fixture-qlbd-v1');

    // 1. Single giant cell with JSON escaping & multi-byte UTF-8 > maxResponseBytes
    const giantRes = await registry.executeSql(sbx.sandboxId, sbx.sandboxToken, 'SELECT "GIANT_CELL";');
    expect(giantRes.result.kind).toBe('resource_limit');
    expect(measureJsonBytes(giantRes)).toBeLessThanOrEqual(config.limits.maxResponseBytes);

    // 2. Binary oversized cell > maxResponseBytes
    const binRes = await registry.executeSql(sbx.sandboxId, sbx.sandboxToken, 'SELECT "BINARY_CELL";');
    expect(binRes.result.kind).toBe('resource_limit');
    expect(measureJsonBytes(binRes)).toBeLessThanOrEqual(config.limits.maxResponseBytes);

    // 3. Multi-statement script hitting cumulative response budget (no Math.max(1024) floor!)
    const multiRes = await registry.executeSql(
      sbx.sandboxId,
      sbx.sandboxToken,
      'SELECT "MANY_UNICODE_ROWS"; SELECT "MANY_UNICODE_ROWS"; SELECT "MANY_UNICODE_ROWS";',
      'script',
    );
    expect(measureJsonBytes(multiRes)).toBeLessThanOrEqual(config.limits.maxResponseBytes);
    expect(multiRes.result.kind).toBe('script_result');
    if (multiRes.result.kind === 'script_result') {
      expect(multiRes.result.status).toBe('partial_failure');
    }
  });

  it('Test K: multiple result sets preserve exact order including empty first result set, NULL, DECIMAL, BIGINT, and trailing metadata', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);

    const fakeConnMgr = new MysqlConnectionManager(config);
    fakeConnMgr.checkHealth = async () => ({ available: true, version: '8.4.11' });
    fakeConnMgr.createStudentConnection = async () => {
      return new FakeMysqlConnection((_sql, emitter) => {
        // Result set 0: EMPTY (0 rows)
        emitter.emit(
          'fields',
          [{ name: 'EMPTY_COL', orgName: 'EMPTY_COL', table: 'T', columnType: 3, characterSet: 63 }],
          0,
        );
        // Result set 1: 2 rows with NULL, BIGINT, DECIMAL
        emitter.emit(
          'fields',
          [
            { name: 'BIG', orgName: 'BIG', table: 'T', columnType: 8 },
            { name: 'DEC', orgName: 'DEC', table: 'T', columnType: 246 },
            { name: 'OPT', orgName: 'OPT', table: 'T', columnType: 253 },
          ],
          1,
        );
        emitter.emit('result', ['9223372036854775807', '12345.67', null], 1);
        emitter.emit('result', ['1', '0.00', 'ok'], 1);
        // Trailing CALL OK packet
        emitter.emit('result', { affectedRows: 2, insertId: 0, warningStatus: 1 }, 2);
        emitter.emit('end');
      }) as unknown as mysql.Connection;
    };

    const registry = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async () => undefined,
    });
    const sbx = await registry.createSandbox('fixture-qlbd-v1');
    const res = await registry.executeSql(sbx.sandboxId, sbx.sandboxToken, 'CALL sp_multi();');

    expect(res.result.kind).toBe('result_set');
    if (res.result.kind === 'result_set') {
      const allSets = getAllResultSets(res.result);
      expect(allSets).toHaveLength(2);
      expect(allSets[0].columns[0].name).toBe('EMPTY_COL');
      expect(allSets[0].rows).toEqual([]);
      expect(allSets[1].columns.map((c) => c.name)).toEqual(['BIG', 'DEC', 'OPT']);
      expect(allSets[1].rows).toEqual([
        ['9223372036854775807', '12345.67', null],
        ['1', '0.00', 'ok'],
      ]);
      expect(res.result.statementMeta?.affectedRows).toBe(2);
      expect(res.result.statementMeta?.warningCount).toBe(1);
    }
  });

  it('Test L: InstanceLock blocks second process on same instance and recovers automatically from dead-PID stale lock', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);

    const lock1 = new InstanceLock({
      lockPath: config.instanceLockPath,
      dbPort: config.dbPort,
      httpPort: config.httpPort,
      isPidAlive: () => true,
    });
    lock1.acquire();
    try {
      // Second lock holder rejected while first PID is alive
      const lock2 = new InstanceLock({
        lockPath: config.instanceLockPath,
        dbPort: config.dbPort,
        httpPort: config.httpPort,
        isPidAlive: () => true,
      });
      expect(() => lock2.acquire()).toThrow(InstanceLockError);
    } finally {
      lock1.release();
    }

    // Simulate crashed dead process leaving stale lock file (PID 999999)
    fs.writeFileSync(
      config.instanceLockPath,
      JSON.stringify({
        lockOwnerId: 'dead-owner',
        pid: 999999,
        dbPort: config.dbPort,
        httpPort: config.httpPort,
        acquiredAt: new Date().toISOString(),
      }),
    );

    const recoveredLock = new InstanceLock({
      lockPath: config.instanceLockPath,
      dbPort: config.dbPort,
      httpPort: config.httpPort,
    });
    const meta = recoveredLock.acquire();
    try {
      expect(meta.pid).toBe(process.pid);

      // Real second child Node process trying to acquire same lock must fail cleanly (not timeout/spawn error)
      const lockModuleUrl = pathToFileURL(path.resolve('server/src/sandbox/instanceLock.ts')).href;
      const childStart = Date.now();
      const child = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import { InstanceLock } from ${JSON.stringify(lockModuleUrl)};
           const l = new InstanceLock({ lockPath: ${JSON.stringify(config.instanceLockPath)}, dbPort: 33071, httpPort: 3100 });
           l.acquire();`,
        ],
        { encoding: 'utf8', timeout: 15_000, windowsHide: true },
      );
      const childElapsedMs = Date.now() - childStart;
      const errCode = (child.error as NodeJS.ErrnoException | undefined)?.code ?? 'none';
      const timedOut = errCode === 'ETIMEDOUT';
      const childDiag = [
        `elapsedMs=${childElapsedMs}`,
        `timedOut=${timedOut}`,
        `errCode=${errCode}`,
        `error=${child.error ? String(child.error) : 'none'}`,
        `signal=${String(child.signal)}`,
        `status=${String(child.status)}`,
        `stdout=${child.stdout}`,
        `stderr=${child.stderr}`,
      ].join('\n');

      expect(timedOut, `Child process timed out instead of rejecting lock\n${childDiag}`).toBe(false);
      expect(child.error, `Child spawn error\n${childDiag}`).toBeUndefined();
      expect(child.signal, `Child terminated by signal instead of clean lock rejection\n${childDiag}`).toBeNull();
      expect(typeof child.status, childDiag).toBe('number');
      expect(child.status, childDiag).not.toBe(0);
      expect(child.stderr, childDiag).toContain('BACKEND_ALREADY_RUNNING');
    } finally {
      recoveredLock.release();
    }
  }, 30_000);

  it('Test M: shutdown drains/cancels running execution and failed restart reconciliation quarantines slot safely', async () => {
    const { dir, config } = makeTempInstanceDir(2);
    tempDirs.push(dir);

    // 1. Shutdown during active execution cancels and cleans up before resolving
    const stmtRunning = createDeferred();
    const allowKillFinish = createDeferred();
    let cleanedOnShutdown = false;

    const fakeConnMgr = {
      checkHealth: async () => ({ available: true, version: '8.4.11' }),
      killThread: async () => {
        allowKillFinish.resolve();
        return true;
      },
      verifySlotConnectionsTerminated: async () => ({ terminated: true, activeThreadIds: [] }),
      createStudentConnection: async () =>
        new FakeMysqlConnection(() => {}) as unknown as mysql.Connection,
      executeStatementWithControls: async () => {
        stmtRunning.resolve();
        await allowKillFinish.promise;
        return {
          outcome: {
            kind: 'execution_error',
            statementIndex: 0,
            code: 'OPERATION_CANCELLED',
            errno: null,
            sqlState: null,
            message: 'cancelled',
            durationMs: 1,
          },
          connectionNeedsRecycle: true,
          cancellationConfirmed: true,
          consumedBytes: 100,
        };
      },
    } as unknown as MysqlConnectionManager;

    const reg1 = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async (_dbName, seed) => {
        if (seed.length === 0) cleanedOnShutdown = true;
      },
    });

    const sbx = await reg1.createSandbox('fixture-qlbd-v1');
    const execP = reg1.executeSql(sbx.sandboxId, sbx.sandboxToken, 'SELECT 1;').catch((e) => e);
    await stmtRunning.promise;

    await reg1.destroyAllSandboxes();
    await execP;
    expect(cleanedOnShutdown).toBe(true);
    expect(reg1.getSlotStatesSnapshot()[0].state).toBe('FREE');

    // 2. Restart reconciliation failure keeps abandoned slot QUARANTINED until cleanup succeeds
    const instanceMeta = JSON.parse(fs.readFileSync(config.instanceFilePath, 'utf8'));
    fs.writeFileSync(
      config.activeManifestPath,
      JSON.stringify({
        instanceId: instanceMeta.instanceId,
        port: config.dbPort,
        sandboxes: [
          {
            sandboxId: 'sbx_abcdef0123456789abcdef01',
            slotIndex: 1,
            dbName: 'dbstudio_sbx_01',
            datasetId: 'fixture-qlbd-v1',
            state: 'EXECUTING',
            createdAt: new Date().toISOString(),
            expiresAt: new Date().toISOString(),
          },
        ],
      }),
    );

    let failReconcile = true;
    const reg2 = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async () => {
        if (failReconcile) throw new Error('MySQL offline during reconcile');
      },
    });
    const cleaned = await reg2.reconcileAbandonedSandboxes();
    expect(cleaned).toBe(0);
    expect(reg2.getSlotStatesSnapshot()[0].state).toBe('QUARANTINED');

    // Recover once MySQL returns
    failReconcile = false;
    const rec = await reg2.recoverQuarantinedSlots();
    expect(rec).toEqual({ recovered: 1, stillQuarantined: 0 });
    expect(reg2.getSlotStatesSnapshot()[0].state).toBe('FREE');
  });

  it('Test N: schema inspection enforces lifecycle guard, table cap, timeout rowCount null, and response size limit', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);
    config.limits.maxResponseBytes = 4096;

    const fakeTables = Array.from({ length: 25 }, (_, i) => ({
      TABLE_NAME: `TBL_${i + 1}`,
      TABLE_TYPE: 'BASE TABLE',
    }));

    const fakeConnMgr = new MysqlConnectionManager(config);
    fakeConnMgr.checkHealth = async () => ({ available: true, version: '8.4.11' });
    fakeConnMgr.killThread = async () => true;
    fakeConnMgr.createStudentConnection = async () => {
      const conn = new FakeMysqlConnection((sql, emitter) => {
        if (sql.includes('COUNT(*)')) {
          // Simulate timeout error on COUNT(*)
          emitter.emit('error', { code: 'ER_QUERY_TIMEOUT', errno: 3024, sqlMessage: 'timeout' });
          return;
        }
        emitter.emit(
          'fields',
          [{ name: 'DATA', orgName: 'DATA', table: 'T', columnType: 253 }],
          0,
        );
        emitter.emit('result', ['X'.repeat(600)], 0);
        emitter.emit('end');
      });
      conn.promise = () => ({
        ping: async () => undefined,
        end: async () => undefined,
        query: async (sql: string) => {
          if (sql.includes('INFORMATION_SCHEMA.TABLES')) return [fakeTables, []];
          return [[], []];
        },
      });
      return conn as unknown as mysql.Connection;
    };

    const registry = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async () => undefined,
    });
    const sbx = await registry.createSandbox('fixture-qlbd-v1');
    const schema = await registry.getSchema(sbx.sandboxId, sbx.sandboxToken);

    expect(schema.tables).toHaveLength(20);
    expect(schema.truncated).toBe(true);
    expect(schema.tables[0].rowCount).toBeNull();
    expect(schema.tables[0].rowCountStatus).toBe('unknown_timeout');
    expect(registry.getSlotStatesSnapshot()[0].state).toBe('READY');
  });
});

// ============================================================================
// Phase 3.1.2 Deterministic Operation Race Tests (Pairs A–J)
// ============================================================================

describe('Phase 3.1.2 Deterministic Operation Race Tests (Pairs A–J)', { timeout: 30_000 }, () => {
  it('Pair A: simultaneous execute vs execute from READY allows only one and rejects the second with 409 SANDBOX_BUSY', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);

    const execEntered = createDeferred();
    const execGate = createDeferred();
    let execStarts = 0;

    const fakeConnMgr = {
      checkHealth: async () => ({ available: true, version: '8.4.11' }),
      killThread: async () => true,
      verifySlotConnectionsTerminated: async () => ({ terminated: true, activeThreadIds: [] }),
      createStudentConnection: async () =>
        new FakeMysqlConnection(() => {}) as unknown as mysql.Connection,
      executeStatementWithControls: async () => {
        execStarts += 1;
        execEntered.resolve();
        await execGate.promise;
        return {
          outcome: {
            kind: 'statement_result',
            statementIndex: 0,
            statementKind: 'read_query',
            affectedRows: 0,
            insertId: null,
            warningCount: 0,
            message: 'ok',
            durationMs: 1,
          },
          connectionNeedsRecycle: false,
          cancellationConfirmed: true,
          consumedBytes: 100,
        };
      },
    } as unknown as MysqlConnectionManager;

    const registry = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async () => undefined,
    });
    const sbx = await registry.createSandbox('fixture-qlbd-v1');

    const p1 = registry.executeSql(sbx.sandboxId, sbx.sandboxToken, 'SELECT 1;');
    const p2 = registry.executeSql(sbx.sandboxId, sbx.sandboxToken, 'SELECT 2;');

    await execEntered.promise;
    const r2 = await p2.catch((e) => e);
    expect(r2).toBeInstanceOf(RegistryError);
    expect((r2 as RegistryError).statusCode).toBe(409);
    expect((r2 as RegistryError).code).toBe('SANDBOX_BUSY');
    expect(execStarts).toBe(1);
    expect(registry.getSlotStatesSnapshot()[0].state).toBe('EXECUTING');

    execGate.resolve();
    const r1 = await p1;
    expect(r1.result.kind).toBe('statement_result');
    expect(registry.getSlotStatesSnapshot()[0].state).toBe('READY');
  });

  it('Pair B: simultaneous execute vs reset in both orders enforces mutual exclusion with 409 SANDBOX_BUSY', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);

    const execGate = createDeferred();
    const resetGate = createDeferred();
    let holdReset = false;
    let execCalls = 0;
    let resetSeedCalls = 0;

    const fakeConnMgr = {
      checkHealth: async () => ({ available: true, version: '8.4.11' }),
      killThread: async () => true,
      verifySlotConnectionsTerminated: async () => ({ terminated: true, activeThreadIds: [] }),
      createStudentConnection: async () =>
        new FakeMysqlConnection(() => {}) as unknown as mysql.Connection,
      executeStatementWithControls: async () => {
        execCalls += 1;
        await execGate.promise;
        return {
          outcome: {
            kind: 'statement_result',
            statementIndex: 0,
            statementKind: 'read_query',
            affectedRows: 0,
            insertId: null,
            warningCount: 0,
            message: 'ok',
            durationMs: 1,
          },
          connectionNeedsRecycle: false,
          cancellationConfirmed: true,
          consumedBytes: 100,
        };
      },
    } as unknown as MysqlConnectionManager;

    const registry = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async (_dbName, seed) => {
        if (seed.length > 0 && holdReset) {
          resetSeedCalls += 1;
          await resetGate.promise;
        }
      },
    });
    const sbx = await registry.createSandbox('fixture-qlbd-v1');

    // Order 1: execute starts synchronously first, reset rejected
    const pExec1 = registry.executeSql(sbx.sandboxId, sbx.sandboxToken, 'SELECT 1;');
    const pReset1 = registry.resetSandbox(sbx.sandboxId, sbx.sandboxToken);
    await expect(pReset1).rejects.toMatchObject({ statusCode: 409, code: 'SANDBOX_BUSY' });
    expect(execCalls).toBe(1);
    execGate.resolve();
    await pExec1;
    expect(registry.getSlotStatesSnapshot()[0].state).toBe('READY');

    // Order 2: reset starts synchronously first, execute rejected
    holdReset = true;
    const pReset2 = registry.resetSandbox(sbx.sandboxId, sbx.sandboxToken);
    const pExec2 = registry.executeSql(sbx.sandboxId, sbx.sandboxToken, 'SELECT 2;');
    await expect(pExec2).rejects.toMatchObject({ statusCode: 409, code: 'SANDBOX_BUSY' });
    expect(resetSeedCalls).toBe(1);
    expect(execCalls).toBe(1);
    resetGate.resolve();
    await pReset2;
    expect(registry.getSlotStatesSnapshot()[0].state).toBe('READY');
  });

  it('Pair C: simultaneous execute vs getSchema in both orders allows only one operation at a time', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);

    let activeSchemaGate = createDeferred();
    const execGate = createDeferred();
    let execCalls = 0;
    let schemaQueryCalls = 0;

    const fakeConnMgr = new MysqlConnectionManager(config);
    fakeConnMgr.checkHealth = async () => ({ available: true, version: '8.4.11' });
    fakeConnMgr.killThread = async () => true;
    fakeConnMgr.createStudentConnection = async () => {
      const conn = new FakeMysqlConnection(() => {});
      conn.promise = () => ({
        ping: async () => undefined,
        end: async () => undefined,
        query: async (): Promise<[unknown[], unknown[]]> => {
          schemaQueryCalls += 1;
          await activeSchemaGate.promise;
          return [[], []];
        },
      });
      return conn as unknown as mysql.Connection;
    };
    fakeConnMgr.executeStatementWithControls = async () => {
      execCalls += 1;
      await execGate.promise;
      return {
        outcome: {
          kind: 'statement_result',
          statementIndex: 0,
          statementKind: 'read_query',
          affectedRows: 0,
          insertId: null,
          warningCount: 0,
          message: 'ok',
          durationMs: 1,
        },
        connectionNeedsRecycle: false,
        cancellationConfirmed: true,
        consumedBytes: 100,
      };
    };

    const registry = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async () => undefined,
    });
    const sbx = await registry.createSandbox('fixture-qlbd-v1');

    // Execute vs getSchema
    const pExec = registry.executeSql(sbx.sandboxId, sbx.sandboxToken, 'SELECT 1;');
    const pSchema = registry.getSchema(sbx.sandboxId, sbx.sandboxToken);
    await expect(pSchema).rejects.toMatchObject({ statusCode: 409, code: 'SANDBOX_BUSY' });
    expect(schemaQueryCalls).toBe(0);
    execGate.resolve();
    await pExec;

    // Reverse order: getSchema vs execute (switch gate so cached studentConnection pauses in getSchema)
    activeSchemaGate = createDeferred();
    const execBefore = execCalls;
    const pSchema2 = registry.getSchema(sbx.sandboxId, sbx.sandboxToken);
    const pExec2 = registry.executeSql(sbx.sandboxId, sbx.sandboxToken, 'SELECT 1;');
    await expect(pExec2).rejects.toMatchObject({ statusCode: 409, code: 'SANDBOX_BUSY' });
    expect(execCalls).toBe(execBefore);
    activeSchemaGate.resolve();
    const schemaOut = await pSchema2;
    expect(schemaOut.tables).toEqual([]);
    expect(registry.getSlotStatesSnapshot()[0].state).toBe('READY');
  });

  it('Pair D: simultaneous reset vs reset runs schema reset only once and rejects second with 409 SANDBOX_BUSY', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);

    const resetGate = createDeferred();
    let holdReset = false;
    let resetCount = 0;

    const fakeConnMgr = {
      checkHealth: async () => ({ available: true, version: '8.4.11' }),
      killThread: async () => true,
      verifySlotConnectionsTerminated: async () => ({ terminated: true, activeThreadIds: [] }),
    } as unknown as MysqlConnectionManager;

    const registry = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async (_db, seed) => {
        if (seed.length > 0 && holdReset) {
          resetCount += 1;
          await resetGate.promise;
        }
      },
    });
    const sbx = await registry.createSandbox('fixture-qlbd-v1');
    holdReset = true;

    const r1 = registry.resetSandbox(sbx.sandboxId, sbx.sandboxToken);
    const r2 = registry.resetSandbox(sbx.sandboxId, sbx.sandboxToken);
    await expect(r2).rejects.toMatchObject({ statusCode: 409, code: 'SANDBOX_BUSY' });
    resetGate.resolve();
    await r1;
    expect(resetCount).toBe(1);
    expect(registry.getSlotStatesSnapshot()[0].state).toBe('READY');
  });

  it('Pair E: simultaneous reset vs getSchema in both orders prevents concurrent execution with 409 SANDBOX_BUSY', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);

    const resetGate = createDeferred();
    const schemaGate = createDeferred();
    let holdReset = false;

    const fakeConnMgr = new MysqlConnectionManager(config);
    fakeConnMgr.checkHealth = async () => ({ available: true, version: '8.4.11' });
    fakeConnMgr.killThread = async () => true;
    fakeConnMgr.createStudentConnection = async () => {
      const conn = new FakeMysqlConnection(() => {});
      conn.promise = () => ({
        ping: async () => undefined,
        end: async () => undefined,
        query: async (): Promise<[unknown[], unknown[]]> => {
          await schemaGate.promise;
          return [[], []];
        },
      });
      return conn as unknown as mysql.Connection;
    };

    const registry = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async (_db, seed) => {
        if (seed.length > 0 && holdReset) {
          await resetGate.promise;
        }
      },
    });
    const sbx = await registry.createSandbox('fixture-qlbd-v1');
    holdReset = true;

    const r1 = registry.resetSandbox(sbx.sandboxId, sbx.sandboxToken);
    const s1 = registry.getSchema(sbx.sandboxId, sbx.sandboxToken);
    await expect(s1).rejects.toMatchObject({ statusCode: 409, code: 'SANDBOX_BUSY' });
    resetGate.resolve();
    await r1;

    holdReset = false;
    const s2 = registry.getSchema(sbx.sandboxId, sbx.sandboxToken);
    const r2 = registry.resetSandbox(sbx.sandboxId, sbx.sandboxToken);
    await expect(r2).rejects.toMatchObject({ statusCode: 409, code: 'SANDBOX_BUSY' });
    schemaGate.resolve();
    await s2;
    expect(registry.getSlotStatesSnapshot()[0].state).toBe('READY');
  });

  it('Pair F: execute vs delete in both orders prevents premature cleanup, skips remaining statements, and preserves semaphore count', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);
    config.limits.maxConcurrentExecutions = 1;

    // Case 1: same-tick [executeSql, deleteSandbox] aborts execute cleanly before any SQL statement starts
    const ranStatements: number[] = [];
    let stmt0Entered = createDeferred();
    let stmtUnwound = createDeferred();
    let pipelineFinished = true;
    let cleanupBeforePipelineFinished = false;

    const fakeConnMgr1 = {
      checkHealth: async () => ({ available: true, version: '8.4.11' }),
      killThread: async () => {
        setTimeout(() => {
          pipelineFinished = true;
          stmtUnwound.resolve();
        }, 5);
        return true;
      },
      verifySlotConnectionsTerminated: async () => ({ terminated: true, activeThreadIds: [] }),
      createStudentConnection: async () =>
        new FakeMysqlConnection(() => {}) as unknown as mysql.Connection,
      executeStatementWithControls: async (opts: {
        statementIndex: number;
        abortSignal?: AbortSignal;
      }) => {
        ranStatements.push(opts.statementIndex);
        stmt0Entered.resolve();
        pipelineFinished = false;
        await stmtUnwound.promise;
        if (opts.abortSignal?.aborted) {
          return {
            outcome: {
              kind: 'execution_error',
              statementIndex: opts.statementIndex,
              code: 'OPERATION_CANCELLED',
              errno: null,
              sqlState: null,
              message: 'cancelled',
              durationMs: 5,
            },
            connectionNeedsRecycle: true,
            cancellationConfirmed: true,
            consumedBytes: 100,
          };
        }
        return {
          outcome: {
            kind: 'statement_result',
            statementIndex: opts.statementIndex,
            statementKind: 'read_query',
            affectedRows: 0,
            insertId: null,
            warningCount: 0,
            message: 'ok',
            durationMs: 1,
          },
          connectionNeedsRecycle: false,
          cancellationConfirmed: true,
          consumedBytes: 100,
        };
      },
    } as unknown as MysqlConnectionManager;

    const reg1 = new SandboxRegistry(config, fakeConnMgr1, {
      resetDatabaseSchema: async (_db, seed) => {
        if (seed.length === 0 && !pipelineFinished) {
          cleanupBeforePipelineFinished = true;
        }
      },
    });
    const sbx1 = await reg1.createSandbox('fixture-qlbd-v1');
    const execP = reg1.executeSql(sbx1.sandboxId, sbx1.sandboxToken, 'SELECT 1; SELECT 2;', 'script').catch((e) => e);
    const delP = reg1.deleteSandbox(sbx1.sandboxId, sbx1.sandboxToken);
    const [execRes, delRes] = await Promise.all([execP, delP]);
    expect(delRes.deleted).toBe(true);
    expect(execRes).toBeInstanceOf(RegistryError);
    expect((execRes as RegistryError).statusCode).toBe(409);
    expect(ranStatements).toEqual([]);
    expect(cleanupBeforePipelineFinished).toBe(false);

    // Case 2: delete mid-statement-0 waits for old pipeline unwind BEFORE resetDatabaseSchema and blocks stmt 1
    stmt0Entered = createDeferred();
    stmtUnwound = createDeferred();
    const sbx1b = await reg1.createSandbox('fixture-qlbd-v1');
    const execPb = reg1.executeSql(sbx1b.sandboxId, sbx1b.sandboxToken, 'SELECT 1; SELECT 2;', 'script').catch((e) => e);
    await stmt0Entered.promise;
    const delPb = reg1.deleteSandbox(sbx1b.sandboxId, sbx1b.sandboxToken);
    const [execResb, delResb] = await Promise.all([execPb, delPb]);
    expect(delResb.deleted).toBe(true);
    expect(execResb).toBeInstanceOf(RegistryError);
    expect((execResb as RegistryError).statusCode).toBe(409);
    expect(ranStatements).toEqual([0]);
    expect(cleanupBeforePipelineFinished).toBe(false);

    // Semaphore permit must be free for the next sandbox!
    stmtUnwound = createDeferred();
    stmtUnwound.resolve();
    const sbx1Next = await reg1.createSandbox('fixture-qlbd-v1');
    const okNext = await reg1.executeSql(sbx1Next.sandboxId, sbx1Next.sandboxToken, 'SELECT 99;');
    expect(okNext.result.kind).toBe('statement_result');

    // Case 3: delete starts first synchronously while cleanup gate held, concurrent execute rejects cleanly without acquiring semaphore
    const cleanupGate = createDeferred();
    let holdCleanup = true;
    const reg2 = new SandboxRegistry(config, fakeConnMgr1, {
      resetDatabaseSchema: async (_db, seed) => {
        if (seed.length === 0 && holdCleanup) {
          await cleanupGate.promise;
        }
      },
    });
    holdCleanup = false;
    const sbx2 = await reg2.createSandbox('fixture-qlbd-v1');
    holdCleanup = true;
    const del2 = reg2.deleteSandbox(sbx2.sandboxId, sbx2.sandboxToken);
    const exec2 = reg2.executeSql(sbx2.sandboxId, sbx2.sandboxToken, 'SELECT 1;');
    await expect(exec2).rejects.toMatchObject({ statusCode: 409, code: 'SANDBOX_DESTROYING' });
    expect(ranStatements).toEqual([0, 0]);
    cleanupGate.resolve();
    await del2;
    expect(reg2.getSlotStatesSnapshot()[0].state).toBe('FREE');
  });

  it('Pair G: execute vs TTL expiry prevents double cleanup and rejects expired requests cleanly', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);
    config.limits.maxConcurrentExecutions = 2;

    let execCount = 0;
    let cleanupCount = 0;
    const cleanupGate = createDeferred();

    const fakeConnMgr = {
      checkHealth: async () => ({ available: true, version: '8.4.11' }),
      killThread: async () => true,
      verifySlotConnectionsTerminated: async () => ({ terminated: true, activeThreadIds: [] }),
      createStudentConnection: async () =>
        new FakeMysqlConnection(() => {}) as unknown as mysql.Connection,
      executeStatementWithControls: async () => {
        execCount += 1;
        return {
          outcome: {
            kind: 'statement_result',
            statementIndex: 0,
            statementKind: 'read_query',
            affectedRows: 0,
            insertId: null,
            warningCount: 0,
            message: 'ok',
            durationMs: 1,
          },
          connectionNeedsRecycle: false,
          cancellationConfirmed: true,
          consumedBytes: 100,
        };
      },
    } as unknown as MysqlConnectionManager;

    let blockCleanup = false;
    const registry = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async (_db, seed) => {
        if (seed.length === 0 && blockCleanup) {
          cleanupCount += 1;
          await cleanupGate.promise;
        }
      },
    });
    const sbx = await registry.createSandbox('fixture-qlbd-v1');
    blockCleanup = true;

    const origNow = Date.now;
    Date.now = () => origNow() + 60000;
    try {
      const p1 = registry.executeSql(sbx.sandboxId, sbx.sandboxToken, 'SELECT 1;').catch((e) => e);
      const p2 = registry.executeSql(sbx.sandboxId, sbx.sandboxToken, 'SELECT 2;').catch((e) => e);
      const pSweep = registry.sweepExpiredSandboxes();

      await Promise.resolve();
      expect(cleanupCount).toBe(1);
      cleanupGate.resolve();

      const [r1, r2, swept] = await Promise.all([p1, p2, pSweep]);
      expect(r1).toBeInstanceOf(RegistryError);
      expect(r2).toBeInstanceOf(RegistryError);
      expect([409, 410]).toContain((r1 as RegistryError).statusCode);
      expect([409, 410]).toContain((r2 as RegistryError).statusCode);
      expect(swept).toBe(0);
      expect(execCount).toBe(0);
      expect(cleanupCount).toBe(1);
      expect(registry.getSlotStatesSnapshot()[0].state).toBe('FREE');
    } finally {
      Date.now = origNow;
    }
  });

  it('Pair H: operation reservation vs shutdown drains active ops and rejects post-shutdown calls with 503', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);

    const stmtRunning = createDeferred();
    const allowCancel = createDeferred();
    let shutdownCleaned = false;

    const fakeConnMgr = {
      checkHealth: async () => ({ available: true, version: '8.4.11' }),
      killThread: async () => {
        allowCancel.resolve();
        return true;
      },
      verifySlotConnectionsTerminated: async () => ({ terminated: true, activeThreadIds: [] }),
      createStudentConnection: async () =>
        new FakeMysqlConnection(() => {}) as unknown as mysql.Connection,
      executeStatementWithControls: async () => {
        stmtRunning.resolve();
        await allowCancel.promise;
        return {
          outcome: {
            kind: 'execution_error',
            statementIndex: 0,
            code: 'OPERATION_CANCELLED',
            errno: null,
            sqlState: null,
            message: 'cancelled',
            durationMs: 1,
          },
          connectionNeedsRecycle: true,
          cancellationConfirmed: true,
          consumedBytes: 100,
        };
      },
    } as unknown as MysqlConnectionManager;

    const registry = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async (_db, seed) => {
        if (seed.length === 0) shutdownCleaned = true;
      },
    });
    const sbx = await registry.createSandbox('fixture-qlbd-v1');

    const pExec = registry.executeSql(sbx.sandboxId, sbx.sandboxToken, 'SELECT 1;').catch((e) => e);
    const pShutdown = registry.destroyAllSandboxes();
    const pPostReset = registry.resetSandbox(sbx.sandboxId, sbx.sandboxToken);
    const pPostCreate = registry.createSandbox('fixture-qlbd-v1');

    await expect(pPostReset).rejects.toMatchObject({ statusCode: 503, code: 'SERVER_SHUTTING_DOWN' });
    await expect(pPostCreate).rejects.toMatchObject({ statusCode: 503, code: 'SERVER_SHUTTING_DOWN' });

    await Promise.all([pExec, pShutdown]);
    expect(shutdownCleaned).toBe(true);
    expect(registry.getSlotStatesSnapshot()[0].state).toBe('FREE');
  });

  it('Pair I: stale finally/pipeline settlement from old generation never overwrites new generation state', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);

    const lateSettle = createDeferred();
    let callNum = 0;

    const fakeConnMgr = {
      checkHealth: async () => ({ available: true, version: '8.4.11' }),
      killThread: async () => true,
      verifySlotConnectionsTerminated: async () => ({ terminated: true, activeThreadIds: [] }),
      createStudentConnection: async () =>
        new FakeMysqlConnection(() => {}) as unknown as mysql.Connection,
      executeStatementWithControls: async () => {
        callNum += 1;
        if (callNum === 1) {
          await lateSettle.promise;
        }
        return {
          outcome: {
            kind: 'statement_result',
            statementIndex: 0,
            statementKind: 'read_query',
            affectedRows: 0,
            insertId: null,
            warningCount: 0,
            message: 'ok',
            durationMs: 1,
          },
          connectionNeedsRecycle: false,
          cancellationConfirmed: true,
          consumedBytes: 100,
        };
      },
    } as unknown as MysqlConnectionManager;

    const registry = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async () => undefined,
    });
    const sbx1 = await registry.createSandbox('fixture-qlbd-v1');
    const oldExecP = registry.executeSql(sbx1.sandboxId, sbx1.sandboxToken, 'SELECT 1;').catch((e) => e);

    // Delete old sandbox, unblock late pipeline AFTER generation already incremented and new sandbox created
    const delP = registry.deleteSandbox(sbx1.sandboxId, sbx1.sandboxToken);
    await Promise.resolve();
    lateSettle.resolve();
    const [oldErr, delRes] = await Promise.all([oldExecP, delP]);
    expect(delRes.deleted).toBe(true);
    expect(oldErr).toBeInstanceOf(RegistryError);

    const sbx2 = await registry.createSandbox('fixture-qlbd-v1');
    expect(registry.getSlotStatesSnapshot()[0].state).toBe('READY');
    const newRes = await registry.executeSql(sbx2.sandboxId, sbx2.sandboxToken, 'SELECT 2;');
    expect(newRes.result.kind).toBe('statement_result');
    expect(registry.getSlotStatesSnapshot()[0].state).toBe('READY');
  });

  it('Pair J: delete during full global execution semaphore does not leak or double-release permits', async () => {
    const { dir, config } = makeTempInstanceDir(3);
    tempDirs.push(dir);
    config.limits.maxConcurrentSandboxes = 3;
    config.limits.maxConcurrentExecutions = 2;

    const holdGate = createDeferred();
    let allowHold = true;

    const fakeConnMgr = {
      checkHealth: async () => ({ available: true, version: '8.4.11' }),
      killThread: async () => true,
      verifySlotConnectionsTerminated: async () => ({ terminated: true, activeThreadIds: [] }),
      createStudentConnection: async () =>
        new FakeMysqlConnection(() => {}) as unknown as mysql.Connection,
      executeStatementWithControls: async () => {
        if (allowHold) {
          await holdGate.promise;
        }
        return {
          outcome: {
            kind: 'statement_result',
            statementIndex: 0,
            statementKind: 'read_query',
            affectedRows: 0,
            insertId: null,
            warningCount: 0,
            message: 'ok',
            durationMs: 1,
          },
          connectionNeedsRecycle: false,
          cancellationConfirmed: true,
          consumedBytes: 100,
        };
      },
    } as unknown as MysqlConnectionManager;

    const registry = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async () => undefined,
    });
    const s1 = await registry.createSandbox('fixture-qlbd-v1');
    const s2 = await registry.createSandbox('fixture-qlbd-v1');
    const s3 = await registry.createSandbox('fixture-qlbd-v1');

    const e1 = registry.executeSql(s1.sandboxId, s1.sandboxToken, 'SELECT 1;');
    const e2 = registry.executeSql(s2.sandboxId, s2.sandboxToken, 'SELECT 2;');

    // Semaphore is now 2/2 full; start s3 execute + delete concurrently!
    const [e3, d3] = await Promise.all([
      registry.executeSql(s3.sandboxId, s3.sandboxToken, 'SELECT 3;'),
      registry.deleteSandbox(s3.sandboxId, s3.sandboxToken),
    ]);
    expect(e3.result.kind).toBe('resource_limit');
    expect(d3.deleted).toBe(true);

    holdGate.resolve();
    allowHold = false;
    await Promise.all([e1, e2]);

    // Verify exact semaphore count restored to 0/2 (2 fresh executions both succeed simultaneously, 3rd hits limit)
    const hold2 = createDeferred();
    allowHold = true;
    fakeConnMgr.executeStatementWithControls = async () => {
      if (allowHold) await hold2.promise;
      return {
        outcome: {
          kind: 'statement_result',
          statementIndex: 0,
          statementKind: 'read_query',
          affectedRows: 0,
          insertId: null,
          warningCount: 0,
          message: 'ok',
          durationMs: 1,
        },
        connectionNeedsRecycle: false,
        cancellationConfirmed: true,
        consumedBytes: 100,
      };
    };

    const s3b = await registry.createSandbox('fixture-qlbd-v1');
    const n1 = registry.executeSql(s1.sandboxId, s1.sandboxToken, 'SELECT 1;');
    const n2 = registry.executeSql(s2.sandboxId, s2.sandboxToken, 'SELECT 2;');
    const n3 = await registry.executeSql(s3b.sandboxId, s3b.sandboxToken, 'SELECT 3;');
    expect(n3.result.kind).toBe('resource_limit');
    hold2.resolve();
    allowHold = false;
    expect((await n1).result.kind).toBe('statement_result');
    expect((await n2).result.kind).toBe('statement_result');
  });
});

// ============================================================================
// Phase 3.1.2 Real Multi-Process InstanceLock Tests (Tests A–H)
// ============================================================================

describe('Phase 3.1.2 Multi-Process InstanceLock Tests (Tests A–H)', { timeout: 30_000 }, () => {
  const lockModuleUrl = JSON.stringify(pathToFileURL(path.resolve('server/src/sandbox/instanceLock.ts')).href);
  const spawnedChildren: ReturnType<typeof spawn>[] = [];

  afterEach(() => {
    while (spawnedChildren.length > 0) {
      const ch = spawnedChildren.pop()!;
      if (ch.exitCode === null && ch.signalCode === null) {
        try {
          ch.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    }
  });

  function spawnLockProcess(
    lockPath: string,
    opts: {
      barrierFile?: string;
      releaseSignalFile?: string;
      holdOpenMs?: number;
      releaseAtEnd?: boolean;
      spoofNonOwnerRelease?: boolean;
    } = {},
  ): {
    child: ReturnType<typeof spawn>;
    lines: string[];
    stderrLines: string[];
    events: { atMs: number; stream: 'stdout' | 'stderr'; line: string }[];
    waitForLine: (prefix: string, timeoutMs?: number) => Promise<string>;
    waitForOutcome: (timeoutMs?: number) => Promise<string>;
    waitExit: (timeoutMs?: number) => Promise<number | null>;
  } {
    const script = `
      import fs from 'node:fs';
      import { InstanceLock, InstanceLockError } from ${lockModuleUrl};
      const lockPath = ${JSON.stringify(lockPath)};
      const barrierFile = ${JSON.stringify(opts.barrierFile ?? null)};
      const releaseSignalFile = ${JSON.stringify(opts.releaseSignalFile ?? null)};
      const holdOpenMs = ${opts.holdOpenMs ?? 0};
      const releaseAtEnd = ${opts.releaseAtEnd ?? true};
      const spoofNonOwnerRelease = ${opts.spoofNonOwnerRelease ?? false};

      const lock = new InstanceLock({ lockPath, dbPort: 33071, httpPort: 3100 });
      if (spoofNonOwnerRelease) {
        try { lock.release(); console.log('NON_OWNER_RELEASE_DONE'); } catch (e) { console.log('ERR:' + e.message); }
        process.exit(0);
      }

      if (barrierFile) {
        console.log('AT_BARRIER');
        const deadline = Date.now() + 20000;
        while (!fs.existsSync(barrierFile)) {
          if (Date.now() > deadline) {
            console.log('ERR:BARRIER_TIMEOUT');
            process.exit(2);
          }
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
        }
      }

      try {
        const meta = lock.acquire();
        console.log('ACQUIRED:' + meta.pid + ':' + meta.lockOwnerId);
        if (releaseSignalFile) {
          const timer = setInterval(() => {
            if (fs.existsSync(releaseSignalFile)) {
              clearInterval(timer);
              if (releaseAtEnd) lock.release();
              console.log('RELEASED_AFTER_SIGNAL');
              process.exit(0);
            }
          }, 15);
        } else if (holdOpenMs > 0) {
          setTimeout(() => {
            if (releaseAtEnd) lock.release();
            console.log('RELEASED_AFTER_HOLD');
            process.exit(0);
          }, holdOpenMs);
        } else {
          if (releaseAtEnd) lock.release();
          process.exit(0);
        }
      } catch (err) {
        if (err instanceof InstanceLockError) {
          console.log('ERR:' + err.code + ':' + (err.holderPid ?? 'null'));
        } else {
          console.log('ERR:UNKNOWN:' + String(err));
        }
        process.exit(1);
      }
    `;

    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    spawnedChildren.push(child);

    const startedAt = Date.now();
    const lines: string[] = [];
    const stderrLines: string[] = [];
    const events: { atMs: number; stream: 'stdout' | 'stderr'; line: string }[] = [];
    let buffer = '';
    let stderrBuffer = '';
    const lineWaiters: (() => void)[] = [];

    const flushWaiters = () => {
      for (const w of lineWaiters.splice(0)) w();
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      let idx = buffer.indexOf('\n');
      while (idx >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line) {
          lines.push(line);
          events.push({ atMs: Date.now() - startedAt, stream: 'stdout', line });
          flushWaiters();
        }
        idx = buffer.indexOf('\n');
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBuffer += chunk.toString('utf8');
      let idx = stderrBuffer.indexOf('\n');
      while (idx >= 0) {
        const line = stderrBuffer.slice(0, idx).trim();
        stderrBuffer = stderrBuffer.slice(idx + 1);
        if (line) {
          stderrLines.push(line);
          events.push({ atMs: Date.now() - startedAt, stream: 'stderr', line });
        }
        idx = stderrBuffer.indexOf('\n');
      }
    });

    child.once('exit', () => {
      if (buffer.trim()) {
        lines.push(buffer.trim());
        events.push({ atMs: Date.now() - startedAt, stream: 'stdout', line: buffer.trim() });
        buffer = '';
      }
      if (stderrBuffer.trim()) {
        stderrLines.push(stderrBuffer.trim());
        events.push({ atMs: Date.now() - startedAt, stream: 'stderr', line: stderrBuffer.trim() });
        stderrBuffer = '';
      }
      flushWaiters();
    });

    const waitForLine = (prefix: string, timeoutMs = 20000) =>
      new Promise<string>((resolve, reject) => {
        const existing = lines.find((l) => l.startsWith(prefix));
        if (existing) {
          resolve(existing);
          return;
        }
        const timer = setTimeout(() => {
          reject(new Error(`Timeout waiting for line "${prefix}". Got: ${lines.join(' | ')} stderr=${stderrLines.join(' | ')}`));
        }, timeoutMs);
        const check = () => {
          const found = lines.find((l) => l.startsWith(prefix));
          if (found) {
            clearTimeout(timer);
            resolve(found);
          } else if (child.exitCode !== null || child.signalCode !== null) {
            clearTimeout(timer);
            reject(
              new Error(
                `Child exited (${child.exitCode ?? child.signalCode}) before line "${prefix}". stdout=${lines.join(' | ')} stderr=${stderrLines.join(' | ')}`,
              ),
            );
          } else {
            lineWaiters.push(check);
          }
        };
        lineWaiters.push(check);
      });

    const waitForOutcome = (timeoutMs = 20000) =>
      new Promise<string>((resolve, reject) => {
        const isOutcome = (l: string) => l.startsWith('ACQUIRED:') || l.startsWith('ERR:');
        const existing = lines.find(isOutcome);
        if (existing) {
          resolve(existing);
          return;
        }
        const timer = setTimeout(() => {
          reject(new Error(`Timeout waiting for lock outcome. stdout=${lines.join(' | ')} stderr=${stderrLines.join(' | ')}`));
        }, timeoutMs);
        const check = () => {
          const found = lines.find(isOutcome);
          if (found) {
            clearTimeout(timer);
            resolve(found);
          } else if (child.exitCode !== null || child.signalCode !== null) {
            clearTimeout(timer);
            reject(
              new Error(
                `Child exited (${child.exitCode ?? child.signalCode}) without lock outcome. stdout=${lines.join(' | ')} stderr=${stderrLines.join(' | ')}`,
              ),
            );
          } else {
            lineWaiters.push(check);
          }
        };
        lineWaiters.push(check);
      });

    const waitExit = (timeoutMs = 20000) =>
      new Promise<number | null>((resolve, reject) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve(child.exitCode);
          return;
        }
        const timer = setTimeout(() => {
          reject(new Error(`Child timeout before exit. Lines: ${lines.join(' | ')} stderr=${stderrLines.join(' | ')}`));
        }, timeoutMs);
        child.once('exit', (code) => {
          clearTimeout(timer);
          resolve(code);
        });
      });

    return { child, lines, stderrLines, events, waitForLine, waitForOutcome, waitExit };
  }

  it('Lock Test A: two real processes race from cold start -> strictly one active owner acquires', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);
    const goFile = path.join(dir, 'go.barrier');
    const releaseFile = path.join(dir, 'release-a.signal');

    const p1 = spawnLockProcess(config.instanceLockPath, { barrierFile: goFile, releaseSignalFile: releaseFile, releaseAtEnd: true });
    const p2 = spawnLockProcess(config.instanceLockPath, { barrierFile: goFile, releaseSignalFile: releaseFile, releaseAtEnd: true });

    await Promise.all([p1.waitForLine('AT_BARRIER'), p2.waitForLine('AT_BARRIER')]);
    fs.writeFileSync(goFile, 'GO');

    const winnerReady = Promise.race([p1.waitForLine('ACQUIRED:'), p2.waitForLine('ACQUIRED:')]);
    await winnerReady;
    // Wait until loser has finished failing before releasing winner
    const waitAnyLoser = Promise.race([p1.waitForLine('ERR:'), p2.waitForLine('ERR:')]);
    await waitAnyLoser;
    fs.writeFileSync(releaseFile, 'DONE');

    const [c1, c2] = await Promise.all([p1.waitExit(), p2.waitExit()]);
    const allLines = [...p1.lines, ...p2.lines];
    const acquired = allLines.filter((l) => l.startsWith('ACQUIRED:'));
    const rejected = allLines.filter((l) => l.startsWith('ERR:BACKEND_ALREADY_RUNNING:'));

    expect(acquired).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect([c1, c2].sort()).toEqual([0, 1]);
  }, 30_000);

  it('Lock Test B: four processes simultaneously reclaim stale lock -> strictly one wins without stealing winner lock', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);
    const goFile = path.join(dir, 'go-stale.barrier');
    const releaseFile = path.join(dir, 'release-b.signal');

    fs.writeFileSync(
      config.instanceLockPath,
      JSON.stringify({
        lockOwnerId: 'crashed-owner-id',
        pid: 999999,
        processStartTime: 'Mon Jan  1 00:00:00 2024',
        processCommand: 'node server/src/index.ts',
        dbPort: config.dbPort,
        httpPort: config.httpPort,
        acquiredAt: new Date(Date.now() - 60000).toISOString(),
      }),
    );

    const racers = Array.from({ length: 4 }, () =>
      spawnLockProcess(config.instanceLockPath, {
        barrierFile: goFile,
        releaseSignalFile: releaseFile,
        releaseAtEnd: false,
      }),
    );

    const formatDiag = (exitCodes?: (number | null)[]) =>
      JSON.stringify(
        racers.map((r, idx) => ({
          contender: idx,
          pid: r.child.pid ?? null,
          exitCode: exitCodes ? exitCodes[idx] : r.child.exitCode,
          signalCode: r.child.signalCode,
          lines: r.lines,
          stderrLines: r.stderrLines,
          events: r.events,
        })),
        null,
        2,
      );

    try {
      await Promise.all(racers.map((r) => r.waitForLine('AT_BARRIER', 20_000)));
      fs.writeFileSync(goFile, 'GO');

      await Promise.all(racers.map((r) => r.waitForOutcome(20_000)));

      const winners = racers.filter((r) => r.lines.some((l) => l.startsWith('ACQUIRED:')));
      const losers = racers.filter((r) => r.lines.some((l) => l.startsWith('ERR:BACKEND_ALREADY_RUNNING:')));

      expect(winners, formatDiag()).toHaveLength(1);
      expect(losers, formatDiag()).toHaveLength(3);

      const winner = winners[0];
      const winnerAcqLine = winner.lines.find((l) => l.startsWith('ACQUIRED:'))!;
      const [, winnerPidStr, winnerOwnerId] = winnerAcqLine.split(':');

      // All 3 losers must exit with code 1 while the winner remains alive holding the lock
      const loserCodes = await Promise.all(losers.map((l) => l.waitExit(20_000)));
      expect(loserCodes, formatDiag()).toEqual([1, 1, 1]);
      expect(winner.child.exitCode, `Winner exited prematurely\n${formatDiag()}`).toBeNull();
      expect(winner.child.signalCode, formatDiag()).toBeNull();

      // Verify disk lock metadata and inode while winner is alive
      const liveStat = fs.statSync(config.instanceLockPath);
      const liveDiskMeta = JSON.parse(fs.readFileSync(config.instanceLockPath, 'utf8'));
      expect(liveDiskMeta.pid, formatDiag()).toBe(Number(winnerPidStr));
      expect(liveDiskMeta.lockOwnerId, formatDiag()).toBe(winnerOwnerId);

      // Allow winner to exit cleanly (releaseAtEnd: false) and confirm lock remains untouched
      fs.writeFileSync(releaseFile, 'DONE');
      const winnerCode = await winner.waitExit(20_000);
      expect(winnerCode, formatDiag()).toBe(0);

      const finalStat = fs.statSync(config.instanceLockPath);
      const diskMeta = JSON.parse(fs.readFileSync(config.instanceLockPath, 'utf8'));
      expect(finalStat.ino).toBe(liveStat.ino);
      expect(diskMeta.pid).toBe(Number(winnerPidStr));
      expect(diskMeta.lockOwnerId).toBe(winnerOwnerId);
    } finally {
      try {
        if (!fs.existsSync(releaseFile)) fs.writeFileSync(releaseFile, 'CLEANUP');
      } catch {
        // ignore
      }
      for (const r of racers) {
        if (r.child.exitCode === null && r.child.signalCode === null) {
          try {
            r.child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
      }
    }
  }, 30_000);

  it('Lock Test C: another process creating new lock during reclaim aborts reclaim fail-closed without removing new lock', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);

    fs.writeFileSync(
      config.instanceLockPath,
      JSON.stringify({
        lockOwnerId: 'stale-owner',
        pid: 999999,
        processStartTime: 'Mon Jan  1 00:00:00 2024',
        processCommand: 'node',
        dbPort: config.dbPort,
        httpPort: config.httpPort,
        acquiredAt: new Date().toISOString(),
      }),
    );

    // Simulate external writer swapping lockPath between stale inspection and reclaim
    const lock = new InstanceLock({
      lockPath: config.instanceLockPath,
      dbPort: config.dbPort,
      httpPort: config.httpPort,
      beforeReclaimHook: () => {
        fs.writeFileSync(
          config.instanceLockPath,
          JSON.stringify({
            lockOwnerId: 'new-live-owner-xyz',
            pid: process.pid,
            processStartTime: 'now',
            processCommand: 'node',
            dbPort: config.dbPort,
            httpPort: config.httpPort,
            acquiredAt: new Date().toISOString(),
          }),
        );
      },
    });

    expect(() => lock.acquire()).toThrow(/INSTANCE_LOCK_CONTENTION|thay đổi/);
    const preserved = JSON.parse(fs.readFileSync(config.instanceLockPath, 'utf8'));
    expect(preserved.lockOwnerId).toBe('new-live-owner-xyz');
  }, 30_000);

  it('Lock Test D: active owner lock cannot be stolen by challenger processes across repeated attempts', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);
    const releaseFile = path.join(dir, 'release-d.signal');

    const owner = spawnLockProcess(config.instanceLockPath, { releaseSignalFile: releaseFile, releaseAtEnd: true });
    const acqLine = await owner.waitForLine('ACQUIRED:');
    const [, ownerPid, ownerId] = acqLine.split(':');
    const statBefore = fs.statSync(config.instanceLockPath);

    const challengers = await Promise.all([
      spawnLockProcess(config.instanceLockPath).waitExit(),
      spawnLockProcess(config.instanceLockPath).waitExit(),
      spawnLockProcess(config.instanceLockPath).waitExit(),
    ]);
    expect(challengers).toEqual([1, 1, 1]);

    const statAfter = fs.statSync(config.instanceLockPath);
    const metaAfter = JSON.parse(fs.readFileSync(config.instanceLockPath, 'utf8'));
    expect(statAfter.ino).toBe(statBefore.ino);
    expect(metaAfter.pid).toBe(Number(ownerPid));
    expect(metaAfter.lockOwnerId).toBe(ownerId);

    fs.writeFileSync(releaseFile, 'DONE');
    await owner.waitExit();
    expect(fs.existsSync(config.instanceLockPath)).toBe(false);
  }, 30_000);

  it('Lock Test E: owner killed by SIGKILL leaves stale lock that is recovered safely by next process', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);

    const owner = spawnLockProcess(config.instanceLockPath, { holdOpenMs: 10000, releaseAtEnd: true });
    const acqLine = await owner.waitForLine('ACQUIRED:');
    const [, oldPid] = acqLine.split(':');

    owner.child.kill('SIGKILL');
    await owner.waitExit();
    expect(fs.existsSync(config.instanceLockPath)).toBe(true);

    const successor = spawnLockProcess(config.instanceLockPath, { holdOpenMs: 300, releaseAtEnd: true });
    const nextAcq = await successor.waitForLine('ACQUIRED:');
    const [, newPid] = nextAcq.split(':');
    expect(Number(newPid)).not.toBe(Number(oldPid));
    await successor.waitExit();
  }, 30_000);

  it('Lock Test F: malformed or truncated lock fails closed and never allows two owners', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);

    for (const badPayload of ['{corrupt-json', '', JSON.stringify({ pid: 123 })]) {
      fs.writeFileSync(config.instanceLockPath, badPayload);
      const goFile = path.join(dir, `go-malformed-${Math.random().toString(16).slice(2)}.barrier`);
      const p1 = spawnLockProcess(config.instanceLockPath, { barrierFile: goFile, holdOpenMs: 200 });
      const p2 = spawnLockProcess(config.instanceLockPath, { barrierFile: goFile, holdOpenMs: 200 });
      await Promise.all([p1.waitForLine('AT_BARRIER'), p2.waitForLine('AT_BARRIER')]);
      fs.writeFileSync(goFile, 'GO');
      const [e1, e2] = await Promise.all([p1.waitExit(), p2.waitExit()]);
      expect(e1).toBe(1);
      expect(e2).toBe(1);
      const allLines = [...p1.lines, ...p2.lines];
      expect(allLines.filter((l) => l.startsWith('ACQUIRED:'))).toHaveLength(0);
      expect(allLines.filter((l) => l.startsWith('ERR:MALFORMED_INSTANCE_LOCK:'))).toHaveLength(2);
      expect(fs.readFileSync(config.instanceLockPath, 'utf8')).toBe(badPayload);
    }
  }, 30_000);

  it('Lock Test G: non-owner release does not remove active owner lock file', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);
    const releaseFile = path.join(dir, 'release-g.signal');

    const owner = spawnLockProcess(config.instanceLockPath, { releaseSignalFile: releaseFile, releaseAtEnd: true });
    const acqLine = await owner.waitForLine('ACQUIRED:');
    const [, ownerPid, ownerId] = acqLine.split(':');

    const nonOwnerProc = spawnLockProcess(config.instanceLockPath, { spoofNonOwnerRelease: true });
    expect(await nonOwnerProc.waitExit()).toBe(0);

    // Also try forced in-process non-owner instance
    const attacker = new InstanceLock({
      lockPath: config.instanceLockPath,
      dbPort: config.dbPort,
      httpPort: config.httpPort,
    });
    (attacker as unknown as { acquired: boolean }).acquired = true;
    attacker.release();

    const diskMeta = JSON.parse(fs.readFileSync(config.instanceLockPath, 'utf8'));
    expect(diskMeta.pid).toBe(Number(ownerPid));
    expect(diskMeta.lockOwnerId).toBe(ownerId);

    fs.writeFileSync(releaseFile, 'DONE');
    await owner.waitExit();
  }, 30_000);

  it('Lock Test H: PID reuse and unverified owner identity fail closed without removing lock', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);

    // 1. Live non-runner process holding recycled PID -> INSTANCE_LOCK_PID_REUSED
    let sleepChild: ReturnType<typeof spawn>;
    if (process.platform === 'win32') {
      sleepChild = spawn(
        process.execPath,
        ['-e', 'process.stdout.write("READY\\n"); setTimeout(() => {}, 20000);'],
        { stdio: ['ignore', 'pipe', 'ignore'] },
      );
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('sleepChild READY timeout')), 8000);
        sleepChild.stdout?.once('data', () => {
          clearTimeout(t);
          resolve();
        });
        sleepChild.once('error', (err) => {
          clearTimeout(t);
          reject(err);
        });
      });
    } else {
      sleepChild = spawn('/bin/sleep', ['20'], { stdio: 'ignore' });
    }
    spawnedChildren.push(sleepChild);
    expect(sleepChild.pid).toBeTruthy();

    fs.writeFileSync(
      config.instanceLockPath,
      JSON.stringify({
        lockOwnerId: 'reused-pid-owner',
        pid: sleepChild.pid,
        processStartTime: 'Mon Jan  1 00:00:00 2020',
        processCommand: 'node server/src/index.ts',
        dbPort: config.dbPort,
        httpPort: config.httpPort,
        acquiredAt: new Date().toISOString(),
      }),
    );

    const locker1 = new InstanceLock({
      lockPath: config.instanceLockPath,
      dbPort: config.dbPort,
      httpPort: config.httpPort,
    });
    expect(() => locker1.acquire()).toThrow(InstanceLockError);
    try {
      locker1.acquire();
    } catch (e) {
      expect((e as InstanceLockError).code).toBe('INSTANCE_LOCK_PID_REUSED');
    }
    expect(fs.existsSync(config.instanceLockPath)).toBe(true);
    sleepChild.kill('SIGKILL');

    // 2. Live process whose metadata lacks processStartTime -> INSTANCE_LOCK_IDENTITY_UNVERIFIED
    fs.writeFileSync(
      config.instanceLockPath,
      JSON.stringify({
        lockOwnerId: 'unverified-owner',
        pid: process.pid,
        processStartTime: null,
        processCommand: null,
        dbPort: config.dbPort,
        httpPort: config.httpPort,
        acquiredAt: new Date().toISOString(),
      }),
    );
    const locker2 = new InstanceLock({
      lockPath: config.instanceLockPath,
      dbPort: config.dbPort,
      httpPort: config.httpPort,
    });
    try {
      locker2.acquire();
      throw new Error('Expected failure');
    } catch (e) {
      expect(e).toBeInstanceOf(InstanceLockError);
      expect((e as InstanceLockError).code).toBe('INSTANCE_LOCK_IDENTITY_UNVERIFIED');
    }
    expect(fs.existsSync(config.instanceLockPath)).toBe(true);
  }, 30_000);
});

// ============================================================================
// Phase 3.1.2 Quarantine & Termination Safety Regression Tests (Tests A–J)
// ============================================================================

describe('Phase 3.1.2 Quarantine & Connection Termination Regression Tests (Tests A–J)', { timeout: 30_000 }, () => {
  it('Quarantine Test A & B: confirmed cancellation returns FREE, unconfirmed cancellation stays QUARANTINED with metadata', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);
    config.limits.queryTimeoutMs = 50;

    // A. Confirmed kill -> delete -> FREE
    const fakeConfirmed = new MysqlConnectionManager(config);
    fakeConfirmed.checkHealth = async () => ({ available: true, version: '8.4.11' });
    fakeConfirmed.killThread = async () => true;
    fakeConfirmed.createStudentConnection = async () =>
      new FakeMysqlConnection(() => {}) as unknown as mysql.Connection;
    const regA = new SandboxRegistry(config, fakeConfirmed, { resetDatabaseSchema: async () => undefined });
    const sA = await regA.createSandbox('fixture-qlbd-v1');
    const execAP = regA.executeSql(sA.sandboxId, sA.sandboxToken, 'SELECT 1;').catch((e) => e);
    await Promise.resolve();
    const delA = await regA.deleteSandbox(sA.sandboxId, sA.sandboxToken);
    expect(delA.deleted).toBe(true);
    await execAP;
    expect(regA.getSlotStatesSnapshot()[0].state).toBe('FREE');
    expect(regA.getQuarantinedCount()).toBe(0);

    // B. Unconfirmed cancellation -> QUARANTINED with structured metadata
    const fakeUnconfirmed = new MysqlConnectionManager(config);
    fakeUnconfirmed.checkHealth = async () => ({ available: true, version: '8.4.11' });
    fakeUnconfirmed.killThread = async () => false;
    fakeUnconfirmed.verifySlotConnectionsTerminated = async () => ({
      terminated: false,
      activeThreadIds: [444],
      reason: 'residual_mysql_threads_active',
    });
    fakeUnconfirmed.createStudentConnection = async () => {
      const c = new FakeMysqlConnection(() => {});
      c.threadId = 444;
      return c as unknown as mysql.Connection;
    };
    fakeUnconfirmed.executeStatementWithControls = async () => ({
      outcome: {
        kind: 'timeout',
        reason: 'statement_timeout',
        statementIndex: 0,
        timeoutMs: 50,
        durationMs: 60,
        message: 'timeout',
      },
      connectionNeedsRecycle: true,
      cancellationConfirmed: false,
      consumedBytes: 100,
    });

    const regB = new SandboxRegistry(config, fakeUnconfirmed, { resetDatabaseSchema: async () => undefined });
    const sB = await regB.createSandbox('fixture-qlbd-v1');
    await regB.executeSql(sB.sandboxId, sB.sandboxToken, 'SELECT SLEEP(5);');
    expect(regB.getQuarantinedCount()).toBe(1);
    const report = regB.getQuarantineReport();
    expect(report[0].reason).toBe('unconfirmed_query_cancellation');
    expect(report[0].meta?.knownThreadIds).toContain(444);
    expect(report[0].meta?.requiresTerminationVerification).toBe(true);

    const recFail = await regB.recoverQuarantinedSlots();
    expect(recFail).toEqual({ recovered: 0, stillQuarantined: 1 });
    expect(regB.getSlotStatesSnapshot()[0].state).toBe('QUARANTINED');
  });

  it('Quarantine Test C: schema reset succeeding does NOT free slot if old connection termination is unconfirmed', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);

    let schemaResetCalls = 0;
    const fakeConnMgr = {
      checkHealth: async () => ({ available: true, version: '8.4.11' }),
      killThread: async () => false,
      verifySlotConnectionsTerminated: async () => ({
        terminated: false,
        activeThreadIds: [777],
        reason: 'residual_mysql_threads_active',
      }),
      createStudentConnection: async () => {
        const c = new FakeMysqlConnection(() => {});
        c.threadId = 777;
        return c as unknown as mysql.Connection;
      },
      executeStatementWithControls: async () => ({
        outcome: {
          kind: 'timeout',
          reason: 'statement_timeout',
          statementIndex: 0,
          timeoutMs: 100,
          durationMs: 120,
          message: 'timeout',
        },
        connectionNeedsRecycle: true,
        cancellationConfirmed: false,
        consumedBytes: 100,
      }),
    } as unknown as MysqlConnectionManager;

    const registry = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async (_db, seed) => {
        if (seed.length === 0) schemaResetCalls += 1;
      },
    });
    const sbx = await registry.createSandbox('fixture-qlbd-v1');
    await registry.executeSql(sbx.sandboxId, sbx.sandboxToken, 'SELECT 1;');

    schemaResetCalls = 0;
    const res = await registry.recoverQuarantinedSlots();
    expect(res).toEqual({ recovered: 0, stillQuarantined: 1 });
    // Termination check must block cleanup before resetDatabaseSchema runs and keep slot QUARANTINED
    expect(schemaResetCalls).toBe(0);
    expect(registry.getSlotStatesSnapshot()[0].state).toBe('QUARANTINED');
    expect(registry.getQuarantineReport()[0].meta?.recoveryAttempts).toBe(1);
  });

  it('Quarantine Test D & E & F: concurrent recovery -> single owner, RECOVERING blocks allocation, and shutdown drains safely', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);
    config.limits.maxConcurrentSandboxes = 1;

    const cleanupGate = createDeferred();
    const enteredVerify = createDeferred();
    let verifyCalls = 0;
    let cleanupCalls = 0;

    const fakeConnMgr = {
      checkHealth: async () => ({ available: true, version: '8.4.11' }),
      killThread: async () => false,
      verifySlotConnectionsTerminated: async () => {
        verifyCalls += 1;
        enteredVerify.resolve();
        return { terminated: true, activeThreadIds: [] };
      },
    } as unknown as MysqlConnectionManager;

    let failInitialCleanup = false;
    const reg = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async (_db, seed) => {
        if (seed.length === 0) {
          if (failInitialCleanup) throw new Error('boom');
          cleanupCalls += 1;
          await cleanupGate.promise;
        }
      },
    });

    const sbx = await reg.createSandbox('fixture-qlbd-v1');
    failInitialCleanup = true;
    await expect(reg.deleteSandbox(sbx.sandboxId, sbx.sandboxToken)).rejects.toMatchObject({
      code: 'SANDBOX_QUARANTINED',
    });
    failInitialCleanup = false;

    // Test D & E: start two recoveries concurrently + allocation attempt while paused in RECOVERING
    const rec1 = reg.recoverQuarantinedSlots();
    const rec2 = reg.recoverQuarantinedSlots();
    await enteredVerify.promise;

    expect(reg.getSlotStatesSnapshot()[0].state).toBe('RECOVERING');
    await expect(reg.createSandbox('fixture-qlbd-v1')).rejects.toMatchObject({
      statusCode: 429,
      code: 'NO_FREE_SANDBOX_SLOT',
    });

    cleanupGate.resolve();
    const [out1, out2] = await Promise.all([rec1, rec2]);
    expect(verifyCalls).toBe(1);
    expect(cleanupCalls).toBe(1);
    expect(out1.recovered + out2.recovered).toBe(1);
    expect(reg.getSlotStatesSnapshot()[0].state).toBe('FREE');

    // Test F: recovery vs shutdown keeps fail-closed QUARANTINED & waits before shutdown returns
    const verifyGateF = createDeferred();
    fakeConnMgr.verifySlotConnectionsTerminated = async () => {
      await verifyGateF.promise;
      return { terminated: true, activeThreadIds: [] };
    };
    const sbxF = await reg.createSandbox('fixture-qlbd-v1');
    failInitialCleanup = true;
    await expect(reg.deleteSandbox(sbxF.sandboxId, sbxF.sandboxToken)).rejects.toMatchObject({
      code: 'SANDBOX_QUARANTINED',
    });
    failInitialCleanup = false;

    const recF = reg.recoverQuarantinedSlots();
    const shutdownF = reg.destroyAllSandboxes();
    verifyGateF.resolve();
    await Promise.all([recF, shutdownF]);

    // Interrupted by shutdown before cleanup -> stayed fail-closed QUARANTINED!
    expect(reg.getSlotStatesSnapshot()[0].state).toBe('QUARANTINED');
    await expect(reg.recoverQuarantinedSlots()).rejects.toMatchObject({
      statusCode: 503,
      code: 'SERVER_SHUTTING_DOWN',
    });
  });

  it('Quarantine Test G & H & J: cleanup failure keeps manifest/QUARANTINED; recovery succeeds once terminated; stale callback ignored', async () => {
    const { dir, config } = makeTempInstanceDir(1);
    tempDirs.push(dir);

    let killOk = false;
    let termConfirmed = false;
    let failRecoveryCleanup = true;
    const delayedStaleGate = createDeferred();

    const fakeConnMgr = {
      checkHealth: async () => ({ available: true, version: '8.4.11' }),
      killThread: async () => killOk,
      verifySlotConnectionsTerminated: async () => ({
        terminated: termConfirmed,
        activeThreadIds: termConfirmed ? [] : [888],
      }),
      createStudentConnection: async () => {
        const c = new FakeMysqlConnection(() => {});
        c.threadId = 888;
        return c as unknown as mysql.Connection;
      },
      executeStatementWithControls: async () => {
        return {
          outcome: {
            kind: 'timeout',
            reason: 'statement_timeout',
            statementIndex: 0,
            timeoutMs: 100,
            durationMs: 100,
            message: 'timeout',
          },
          connectionNeedsRecycle: true,
          cancellationConfirmed: false,
          consumedBytes: 100,
        };
      },
    } as unknown as MysqlConnectionManager;

    const reg = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async (_db, seed) => {
        if (seed.length === 0 && failRecoveryCleanup) {
          throw new Error('Cleanup failed on recovery');
        }
      },
    });

    const s1 = await reg.createSandbox('fixture-qlbd-v1');
    await reg.executeSql(s1.sandboxId, s1.sandboxToken, 'SELECT SLEEP(5);');
    expect(reg.getSlotStatesSnapshot()[0].state).toBe('QUARANTINED');

    // Test G: termination confirmed, cleanup fails -> remains QUARANTINED + retains manifest ownership
    termConfirmed = true;
    failRecoveryCleanup = true;
    const resG = await reg.recoverQuarantinedSlots();
    expect(resG).toEqual({ recovered: 0, stillQuarantined: 1 });
    expect(reg.getSlotStatesSnapshot()[0].state).toBe('QUARANTINED');
    const manifestG = JSON.parse(fs.readFileSync(config.activeManifestPath, 'utf8'));
    expect(manifestG.sandboxes).toHaveLength(1);
    expect(manifestG.sandboxes[0].state).toBe('QUARANTINED');

    // Test J: cleanup succeeds after termination confirmed -> FREE and reusable
    failRecoveryCleanup = false;
    killOk = true;
    const resJ = await reg.recoverQuarantinedSlots();
    expect(resJ).toEqual({ recovered: 1, stillQuarantined: 0 });
    expect(reg.getSlotStatesSnapshot()[0].state).toBe('FREE');
    const manifestCleared = JSON.parse(fs.readFileSync(config.activeManifestPath, 'utf8'));
    expect(manifestCleared.sandboxes).toHaveLength(0);

    // Test H: allocate new sandbox, fire stale callback simulation, ensure gen 2 state stays READY
    let execIter = 0;
    fakeConnMgr.executeStatementWithControls = async () => {
      execIter += 1;
      if (execIter === 1) await delayedStaleGate.promise;
      return {
        outcome: {
          kind: 'statement_result',
          statementIndex: 0,
          statementKind: 'read_query',
          affectedRows: 0,
          insertId: null,
          warningCount: 0,
          message: 'ok',
          durationMs: 1,
        },
        connectionNeedsRecycle: false,
        cancellationConfirmed: true,
        consumedBytes: 100,
      };
    };

    const s2 = await reg.createSandbox('fixture-qlbd-v1');
    const execGen2 = reg.executeSql(s2.sandboxId, s2.sandboxToken, 'SELECT 1;').catch((e) => e);
    const delGen2 = reg.deleteSandbox(s2.sandboxId, s2.sandboxToken);
    await Promise.resolve();
    delayedStaleGate.resolve();
    await Promise.all([execGen2, delGen2]);

    const s3 = await reg.createSandbox('fixture-qlbd-v1');
    expect(reg.getSlotStatesSnapshot()[0].state).toBe('READY');
    const s3Ok = await reg.executeSql(s3.sandboxId, s3.sandboxToken, 'SELECT 2;');
    expect(s3Ok.result.kind).toBe('statement_result');
  });

  it('Quarantine Test I: restart reconciliation keeps unconfirmed/abandoned QUARANTINED slots isolated until verified terminated', async () => {
    const { dir, config } = makeTempInstanceDir(2);
    tempDirs.push(dir);
    const instanceMeta = JSON.parse(fs.readFileSync(config.instanceFilePath, 'utf8'));

    fs.writeFileSync(
      config.activeManifestPath,
      JSON.stringify({
        instanceId: instanceMeta.instanceId,
        port: config.dbPort,
        sandboxes: [
          {
            sandboxId: 'sbx_111111111111111111111111',
            slotIndex: 1,
            dbName: 'dbstudio_sbx_01',
            datasetId: 'fixture-qlbd-v1',
            state: 'QUARANTINED',
            quarantineReason: 'unconfirmed_query_cancellation',
            quarantineMeta: {
              reason: 'unconfirmed_query_cancellation',
              quarantinedAt: new Date().toISOString(),
              previousSandboxId: 'sbx_111111111111111111111111',
              previousGeneration: 3,
              knownThreadIds: [555],
              requiresTerminationVerification: true,
              recoveryAttempts: 1,
              lastRecoveryError: 'kill_failed',
            },
            createdAt: new Date().toISOString(),
            expiresAt: new Date().toISOString(),
          },
          {
            sandboxId: 'sbx_222222222222222222222222',
            slotIndex: 2,
            dbName: 'dbstudio_sbx_02',
            datasetId: 'fixture-qlbd-v1',
            state: 'READY',
            createdAt: new Date().toISOString(),
            expiresAt: new Date().toISOString(),
          },
        ],
      }),
    );

    let terminatedDb01 = false;
    const fakeConnMgr = {
      checkHealth: async () => ({ available: true, version: '8.4.11' }),
      killThread: async () => true,
      verifySlotConnectionsTerminated: async (creds: { dbName: string }) => {
        if (creds.dbName === 'dbstudio_sbx_01') {
          return {
            terminated: terminatedDb01,
            activeThreadIds: terminatedDb01 ? [] : [555],
          };
        }
        return { terminated: true, activeThreadIds: [] };
      },
    } as unknown as MysqlConnectionManager;

    const reg = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async () => undefined,
    });
    const cleaned = await reg.reconcileAbandonedSandboxes();
    // Only slot 02 cleaned; slot 01 stays QUARANTINED with original reason!
    expect(cleaned).toBe(1);
    const snap = reg.getSlotStatesSnapshot();
    expect(snap[0].state).toBe('QUARANTINED');
    expect(snap[1].state).toBe('FREE');
    expect(reg.getQuarantineReport()[0].reason).toBe('unconfirmed_query_cancellation');

    // Now thread 555 dies -> recoverQuarantinedSlots frees slot 01
    terminatedDb01 = true;
    const rec = await reg.recoverQuarantinedSlots();
    expect(rec).toEqual({ recovered: 1, stillQuarantined: 0 });
    expect(reg.getSlotStatesSnapshot()[0].state).toBe('FREE');

    // Corrupt manifest quarantines ALL slots cleanly
    fs.writeFileSync(config.activeManifestPath, '{not-valid-json');
    const regCorrupt = new SandboxRegistry(config, fakeConnMgr, {
      resetDatabaseSchema: async () => undefined,
    });
    expect(await regCorrupt.reconcileAbandonedSandboxes()).toBe(0);
    expect(regCorrupt.getQuarantinedCount()).toBe(2);
    expect(regCorrupt.getQuarantineReport().every((r) => r.reason === 'corrupt_active_manifest')).toBe(true);
  });
});
