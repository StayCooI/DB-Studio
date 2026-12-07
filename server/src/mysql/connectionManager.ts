import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2';
import type {
  SqlBinaryCell,
  SqlCellValue,
  SqlColumnMeta,
  SqlResultSetEntry,
  SqlSingleOutcome,
  SqlStatementKind,
} from '../../../shared/sqlLabContract.ts';
import type { ServerConfig } from '../config.ts';
import { assertMysqlIdentity, IDENTITY_QUERY, readMysqlRuntime, statWithoutLink, type MysqlIdentity } from './instanceIdentity.ts';
import { measureJsonBytes } from '../limits.ts';
import { isMysqlTimeoutError, normalizeMysqlError } from '../sql/errorNormalizer.ts';

export interface SandboxCredentials {
  dbName: string;
  user: string;
  password: string;
}

const MYSQL_TYPE_NAMES: Record<number, string> = {
  0: 'DECIMAL',
  1: 'TINYINT',
  2: 'SMALLINT',
  3: 'INT',
  4: 'FLOAT',
  5: 'DOUBLE',
  6: 'NULL',
  7: 'TIMESTAMP',
  8: 'BIGINT',
  9: 'MEDIUMINT',
  10: 'DATE',
  11: 'TIME',
  12: 'DATETIME',
  13: 'YEAR',
  14: 'NEWDATE',
  15: 'VARCHAR',
  16: 'BIT',
  245: 'JSON',
  246: 'DECIMAL',
  247: 'ENUM',
  248: 'SET',
  249: 'TINYBLOB',
  250: 'MEDIUMBLOB',
  251: 'LONGBLOB',
  252: 'BLOB',
  253: 'VARCHAR',
  254: 'CHAR',
  255: 'GEOMETRY',
};

const STRING_PRESERVED_TYPES = new Set([
  'LONGLONG',
  'DECIMAL',
  'NEWDECIMAL',
  'DATE',
  'NEWDATE',
  'DATETIME',
  'TIMESTAMP',
  'TIME',
  'YEAR',
]);

const STATEMENT_JSON_OVERHEAD_BYTES = 220;
const RESULT_SET_META_OVERHEAD_BYTES = 140;

function toBinaryCell(buf: Buffer): SqlBinaryCell {
  const hex = buf.toString('hex');
  const maxPreviewHex = 32;
  const preview =
    hex.length > maxPreviewHex
      ? `0x${hex.slice(0, maxPreviewHex)}... (${buf.length} bytes)`
      : `0x${hex || '00'} (${buf.length} bytes)`;
  return {
    kind: 'binary',
    byteLength: buf.length,
    hex,
    preview,
  };
}

function readSslConfig(caPath: string, dataDir: string): { ca: string; rejectUnauthorized: boolean } {
  const isolatedCa = path.join(dataDir, 'ca.pem');
  if (!statWithoutLink(isolatedCa)?.isFile() || fs.realpathSync(caPath) !== isolatedCa) {
    throw new Error('CA MySQL không thuộc thư mục dữ liệu DB Studio.');
  }
  return {
    ca: fs.readFileSync(caPath, 'utf8'),
    rejectUnauthorized: true,
  };
}

function createTypeCast() {
  return function typeCast(
    field: {
      type: string;
      string: () => string | null;
      buffer: () => Buffer | null;
    },
    next: () => unknown,
  ): unknown {
    if (field.type === 'NULL') {
      return null;
    }

    if (STRING_PRESERVED_TYPES.has(field.type)) {
      return field.string();
    }

    if (field.type === 'BIT') {
      const buf = field.buffer();
      return buf === null ? null : toBinaryCell(buf);
    }

    const val = next();
    if (val === null || val === undefined) {
      return null;
    }
    if (Buffer.isBuffer(val)) {
      return toBinaryCell(val);
    }
    if (val instanceof Date) {
      return field.string();
    }
    if (typeof val === 'object') {
      return JSON.stringify(val);
    }
    if (typeof val === 'bigint') {
      return String(val);
    }
    return val;
  };
}

function mapColumns(fields: mysql.FieldPacket[]): SqlColumnMeta[] {
  return fields.map((f) => {
    const raw = f as unknown as {
      name: string;
      orgName?: string;
      table?: string;
      columnType?: number;
      type?: number;
      encoding?: string;
      characterSet?: number;
    };
    const typeCode = raw.columnType ?? raw.type ?? 253;
    const mysqlType = MYSQL_TYPE_NAMES[typeCode] ?? `TYPE_${typeCode}`;
    const isBinary =
      raw.encoding === 'binary' || raw.characterSet === 63 || mysqlType === 'BIT';
    const precisionSafeAsString =
      mysqlType === 'BIGINT' ||
      mysqlType === 'DECIMAL' ||
      mysqlType === 'DATE' ||
      mysqlType === 'DATETIME' ||
      mysqlType === 'TIMESTAMP' ||
      mysqlType === 'TIME';
    return {
      name: raw.name,
      orgName: raw.orgName || raw.name,
      table: raw.table || '',
      mysqlType,
      isBinary,
      precisionSafeAsString,
    };
  });
}

interface ResultSetAccumulator {
  resultSetIndex: number;
  columns: SqlColumnMeta[];
  rows: SqlCellValue[][];
  totalBufferedRows: number;
  truncated: boolean;
  truncationReason: 'row_limit' | 'response_size_limit' | null;
}

export interface ExecuteStatementControlOptions {
  conn: mysql.Connection;
  creds: SandboxCredentials;
  sql: string;
  statementIndex: number;
  statementKind: SqlStatementKind;
  remainingResponseBudgetBytes: number;
  timeoutMs?: number;
  timeoutReason?: 'statement_timeout' | 'script_deadline';
  abortSignal?: AbortSignal;
}

export interface ExecuteStatementControlResult {
  outcome: SqlSingleOutcome;
  connectionNeedsRecycle: boolean;
  cancellationConfirmed: boolean;
  consumedBytes: number;
}

export interface SlotTerminationVerificationResult {
  terminated: boolean;
  activeThreadIds: number[];
  reason?: string;
}

export class MysqlConnectionManager {
  private readonly config: ServerConfig;
  private identity?: MysqlIdentity;
  private readonly connMaxExecMs = new WeakMap<mysql.Connection, number>();

  constructor(config: ServerConfig) {
    this.config = config;
  }

  private async connectVerified(creds: {
    user: string;
    password: string;
    database?: string;
  }): Promise<mysql.Connection> {
    const identity = readMysqlRuntime(this.config.dbLocalDir, this.config.dbPort);
    if (this.identity && (this.identity.pid !== identity.pid ||
        this.identity.socket !== identity.socket || this.identity.uuid !== identity.uuid)) {
      throw new Error('MySQL DB Studio đã đổi tiến trình. Hãy khởi động lại SQL Runner.');
    }
    const conn = mysql.createConnection({
      host: this.config.dbHost,
      port: this.config.dbPort,
      user: creds.user,
      password: creds.password,
      database: creds.database,
      ssl: readSslConfig(this.config.dbSslCaPath, identity.dataDir),
      multipleStatements: false,
      connectTimeout: 3000,
      supportBigNumbers: true,
      bigNumberStrings: true,
      dateStrings: true,
      typeCast: createTypeCast() as never,
    });
    conn.on('error', () => {});
    try {
      await conn.promise().connect();
      const [rows] = await conn.promise().query(IDENTITY_QUERY);
      assertMysqlIdentity(rows, identity);
      this.identity ??= identity;
      return conn;
    } catch (err) {
      conn.destroy();
      throw err;
    }
  }

  async createProvisionerConnection(): Promise<mysql.Connection> {
    return await this.connectVerified({
      user: this.config.provisionerUser,
      password: this.config.provisionerPassword,
    });
  }

  async createStudentConnection(creds: SandboxCredentials): Promise<mysql.Connection> {
    const conn = await this.connectVerified({
      user: creds.user,
      password: creds.password,
      database: creds.dbName,
    });
    const initialMaxExec = this.config.limits.queryTimeoutMs + 250;
    await conn
      .promise()
      .query(`SET SESSION MAX_EXECUTION_TIME = ${initialMaxExec}`);
    this.connMaxExecMs.set(conn, initialMaxExec);
    await conn
      .promise()
      .query(`SET SESSION lock_wait_timeout = ${this.config.limits.lockWaitTimeoutSec}`);
    await conn
      .promise()
      .query(`SET SESSION innodb_lock_wait_timeout = ${this.config.limits.lockWaitTimeoutSec}`);
    await conn.promise().query('SET SESSION cte_max_recursion_depth = 1000');
    return conn;
  }

  async checkHealth(): Promise<{ available: boolean; version: string | null }> {
    if (!this.config.provisionerPassword) {
      return { available: false, version: null };
    }
    let conn: mysql.Connection | null = null;
    try {
      conn = await this.createProvisionerConnection();
      const [rows] = await conn.promise().query('SELECT VERSION() AS version');
      const first = (rows as { version?: string }[])[0];
      return {
        available: true,
        version: first?.version ? String(first.version) : '8.4',
      };
    } catch {
      return { available: false, version: null };
    } finally {
      if (conn) {
        try {
          await conn.promise().end();
        } catch {
          conn.destroy();
        }
      }
    }
  }

  async killThread(
    creds: SandboxCredentials,
    threadId: number,
    killConnection = false,
  ): Promise<boolean> {
    let killer: mysql.Connection | null = null;
    try {
      killer = await this.connectVerified({
        user: creds.user,
        password: creds.password,
      });
      const cmd = killConnection ? `KILL ${Number(threadId)}` : `KILL QUERY ${Number(threadId)}`;
      await killer.promise().query(cmd);
      return true;
    } catch (err) {
      const errno = (err as { errno?: number }).errno;
      // ER_NO_SUCH_THREAD (1094) means target thread already terminated cleanly
      if (errno === 1094) {
        return true;
      }
      return false;
    } finally {
      if (killer) {
        try {
          await killer.promise().end();
        } catch {
          killer.destroy();
        }
      }
    }
  }

  /**
   * Verifies via the slot's own least-privilege MySQL user (no PROCESS/SUPER/SYSTEM_USER needed)
   * that known threads and any other active MySQL threads owned by `creds.user` have terminated.
   * Fails closed on any connection/query error or residual active thread.
   */
  async verifySlotConnectionsTerminated(
    creds: SandboxCredentials,
    knownThreadIds: number[] = [],
  ): Promise<SlotTerminationVerificationResult> {
    let verifier: mysql.Connection | null = null;
    try {
      const conn = await this.connectVerified({
        user: creds.user,
        password: creds.password,
      });
      verifier = conn;

      const [selfRows] = await conn.promise().query('SELECT CONNECTION_ID() AS selfId');
      const selfIdRaw = (selfRows as { selfId?: number | string | bigint }[])[0]?.selfId;
      const selfId =
        selfIdRaw !== undefined && selfIdRaw !== null
          ? Number(selfIdRaw)
          : (conn.threadId ?? 0);

      for (const tid of knownThreadIds) {
        if (!Number.isInteger(tid) || tid <= 0 || tid === selfId) continue;
        try {
          await conn.promise().query(`KILL ${tid}`);
        } catch (err) {
          const errno = (err as { errno?: number }).errno;
          if (errno !== 1094) {
            // Keep checking SHOW FULL PROCESSLIST so we know whether thread still exists
          }
        }
      }

      const listOtherThreads = async (): Promise<number[]> => {
        const [procRows] = await conn.promise().query('SHOW FULL PROCESSLIST');
        const list = procRows as { Id?: number | string; User?: string }[];
        const activeIds: number[] = [];
        for (const row of list) {
          const idNum = Number(row.Id);
          if (!Number.isInteger(idNum) || idNum <= 0 || idNum === selfId) continue;
          if (!row.User || row.User === creds.user) {
            activeIds.push(idNum);
          }
        }
        return activeIds;
      };

      const firstResidual = await listOtherThreads();
      if (firstResidual.length === 0) {
        return { terminated: true, activeThreadIds: [] };
      }

      for (const tid of firstResidual) {
        try {
          await conn.promise().query(`KILL ${tid}`);
        } catch (err) {
          const errno = (err as { errno?: number }).errno;
          if (errno !== 1094) {
            return {
              terminated: false,
              activeThreadIds: firstResidual,
              reason: 'kill_residual_thread_failed',
            };
          }
        }
      }

      const secondResidual = await listOtherThreads();
      if (secondResidual.length > 0) {
        return {
          terminated: false,
          activeThreadIds: secondResidual,
          reason: 'residual_mysql_threads_active',
        };
      }

      return { terminated: true, activeThreadIds: [] };
    } catch {
      return {
        terminated: false,
        activeThreadIds: knownThreadIds.filter((id) => Number.isInteger(id) && id > 0),
        reason: 'mysql_verification_failed',
      };
    } finally {
      if (verifier) {
        try {
          await verifier.promise().end();
        } catch {
          verifier.destroy();
        }
      }
    }
  }

  async executeStatementWithControls(
    opts: ExecuteStatementControlOptions,
  ): Promise<ExecuteStatementControlResult> {
    const {
      conn,
      creds,
      sql,
      statementIndex,
      statementKind,
      remainingResponseBudgetBytes,
      abortSignal,
    } = opts;
    const { maxRows } = this.config.limits;
    const effectiveTimeoutMs = opts.timeoutMs ?? this.config.limits.queryTimeoutMs;
    const timeoutReason = opts.timeoutReason ?? 'statement_timeout';

    if (abortSignal?.aborted) {
      return {
        outcome: {
          kind: 'execution_error',
          statementIndex,
          code: 'OPERATION_CANCELLED',
          errno: null,
          sqlState: null,
          message: 'Phiên thực thi đã bị hủy.',
          durationMs: 0,
        },
        connectionNeedsRecycle: true,
        cancellationConfirmed: true,
        consumedBytes: STATEMENT_JSON_OVERHEAD_BYTES,
      };
    }

    if (remainingResponseBudgetBytes <= STATEMENT_JSON_OVERHEAD_BYTES) {
      return {
        outcome: {
          kind: 'resource_limit',
          statementIndex,
          limitType: 'response_size',
          limit: this.config.limits.maxResponseBytes,
          actual: this.config.limits.maxResponseBytes,
          message: `Ngân sách kích thước phản hồi (${this.config.limits.maxResponseBytes} bytes) đã hết.`,
        },
        connectionNeedsRecycle: false,
        cancellationConfirmed: true,
        consumedBytes: 0,
      };
    }

    const desiredMaxExec = Math.max(50, effectiveTimeoutMs + 250);
    if (this.connMaxExecMs.get(conn) !== desiredMaxExec) {
      try {
        await conn
          .promise()
          .query(`SET SESSION MAX_EXECUTION_TIME = ${desiredMaxExec}`);
        this.connMaxExecMs.set(conn, desiredMaxExec);
      } catch {
        // Proceed with Node timer + KILL QUERY if session hint fails
      }
    }

    const startedAt = performance.now();
    const threadId = conn.threadId;

    let abortReason:
      | 'none'
      | 'timeout'
      | 'external_abort'
      | 'row_limit'
      | 'response_size_limit'
      | 'single_row_too_large' = 'none';
    let needsRecycle = false;
    let cancellationConfirmed = true;
    let forceKillExecuted = false;
    let killExplicitlyFailed = false;
    let externalAbortKillCompleted = false;
    let statementBytesUsed = STATEMENT_JSON_OVERHEAD_BYTES;
    let singleRowActualBytes = 0;

    const accumulators: ResultSetAccumulator[] = [];
    let activeAcc: ResultSetAccumulator | null = null;
    const okPacketByResultIndex = new Map<
      number,
      { affectedRows: number; insertId: string | null; warningCount: number; message: string }
    >();

    const triggerKill = async (reason: typeof abortReason, forceKillConn = false): Promise<boolean> => {
      const alreadyAborted = abortReason !== 'none';
      if (alreadyAborted && (!forceKillConn || forceKillExecuted)) {
        return cancellationConfirmed;
      }
      if (!alreadyAborted || reason === 'external_abort') {
        abortReason = reason;
      }
      needsRecycle = true;
      if (forceKillConn) {
        forceKillExecuted = true;
      }
      cancellationConfirmed = false;
      if (threadId) {
        const killed = await this.killThread(creds, threadId, forceKillConn);
        if (!killed) {
          killExplicitlyFailed = true;
        }
        cancellationConfirmed = killed;
      } else {
        cancellationConfirmed = true;
      }
      if (forceKillConn) {
        conn.destroy();
      }
      return cancellationConfirmed;
    };

    const buildTimeoutOutcome = (durationMs: number): SqlSingleOutcome => ({
      kind: 'timeout',
      reason: timeoutReason,
      statementIndex,
      timeoutMs: effectiveTimeoutMs,
      durationMs,
      message:
        timeoutReason === 'script_deadline'
          ? `Script vượt quá tổng thời gian cho phép (${this.config.limits.maxScriptDurationMs} ms) và đã bị hủy trên MySQL.`
          : `Truy vấn vượt quá giới hạn ${effectiveTimeoutMs} ms và đã bị hủy trên MySQL.`,
      partialExecutionNote:
        'Các câu lệnh DDL/DML đã hoàn tất trước thời điểm hủy có thể không được tự động rollback.',
    });

    return await new Promise((resolve) => {
      let settled = false;
      let forceKillTimer: ReturnType<typeof setTimeout> | null = null;
      let hardDeadlineTimer: ReturnType<typeof setTimeout> | null = null;

      const onExternalAbort = () => {
        if (settled) return;
        // Schedule hard bound synchronously before awaiting killThread so a hung killer never stalls abort
        if (!hardDeadlineTimer) {
          hardDeadlineTimer = setTimeout(() => {
            if (settled) return;
            needsRecycle = true;
            cancellationConfirmed = false;
            conn.destroy();
            const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
            finish(
              {
                kind: 'execution_error',
                statementIndex,
                code: 'OPERATION_CANCELLED',
                errno: null,
                sqlState: null,
                message: 'Phiên sandbox đã bị đóng hoặc hủy trong khi thực thi.',
                durationMs,
              },
              STATEMENT_JSON_OVERHEAD_BYTES,
            );
          }, 2000);
        }

        void (async () => {
          const ok = await triggerKill('external_abort', true);
          externalAbortKillCompleted = true;
          cancellationConfirmed = ok;
          const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
          finish(
            {
              kind: 'execution_error',
              statementIndex,
              code: 'OPERATION_CANCELLED',
              errno: null,
              sqlState: null,
              message: 'Phiên sandbox đã bị đóng hoặc hủy trong khi thực thi.',
              durationMs,
            },
            STATEMENT_JSON_OVERHEAD_BYTES,
          );
        })();
      };

      if (abortSignal) {
        abortSignal.addEventListener('abort', onExternalAbort, { once: true });
      }

      const finish = (outcome: SqlSingleOutcome, exactConsumedBytes: number) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutTimer);
        if (forceKillTimer) clearTimeout(forceKillTimer);
        if (hardDeadlineTimer) clearTimeout(hardDeadlineTimer);
        if (abortSignal) {
          abortSignal.removeEventListener('abort', onExternalAbort);
        }
        resolve({
          outcome,
          connectionNeedsRecycle: needsRecycle,
          cancellationConfirmed,
          consumedBytes: exactConsumedBytes,
        });
      };

      const timeoutTimer = setTimeout(() => {
        if (settled) return;
        // Register hard deadline synchronously before awaiting triggerKill
        hardDeadlineTimer = setTimeout(() => {
          if (settled) return;
          needsRecycle = true;
          cancellationConfirmed = false;
          conn.destroy();
          const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
          finish(buildTimeoutOutcome(durationMs), STATEMENT_JSON_OVERHEAD_BYTES);
        }, 2000);

        forceKillTimer = setTimeout(() => {
          void (async () => {
            if (settled) return;
            needsRecycle = true;
            let connKillOk = cancellationConfirmed;
            if (threadId && !forceKillExecuted) {
              forceKillExecuted = true;
              connKillOk = await this.killThread(creds, threadId, true);
            }
            cancellationConfirmed = connKillOk;
            conn.destroy();
            const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
            finish(buildTimeoutOutcome(durationMs), STATEMENT_JSON_OVERHEAD_BYTES);
          })();
        }, 300);

        void triggerKill('timeout', false);
      }, effectiveTimeoutMs);

      const query = conn.query({
        sql,
        rowsAsArray: true,
      });

      query.on('fields', (fields: mysql.FieldPacket[] | undefined) => {
        if (abortReason !== 'none') return;
        if (!Array.isArray(fields) || fields.length === 0) {
          return;
        }
        const colsMeta = mapColumns(fields);
        const metaBytes = measureJsonBytes(colsMeta) + RESULT_SET_META_OVERHEAD_BYTES;

        if (statementBytesUsed + metaBytes > remainingResponseBudgetBytes) {
          singleRowActualBytes = statementBytesUsed + metaBytes;
          if (accumulators.length === 0) {
            void triggerKill('single_row_too_large', true);
          } else {
            const last = accumulators[accumulators.length - 1];
            if (last && !last.truncated) {
              last.truncated = true;
              last.truncationReason = 'response_size_limit';
            }
            void triggerKill('response_size_limit', false);
          }
          return;
        }

        statementBytesUsed += metaBytes;
        const nextAcc: ResultSetAccumulator = {
          resultSetIndex: accumulators.length,
          columns: colsMeta,
          rows: [],
          totalBufferedRows: 0,
          truncated: false,
          truncationReason: null,
        };
        accumulators.push(nextAcc);
        activeAcc = nextAcc;
      });

      query.on('result', (rowOrOk: unknown, resultIndex = 0) => {
        if (abortReason !== 'none') return;

        if (Array.isArray(rowOrOk)) {
          const row = rowOrOk as SqlCellValue[];
          const acc = activeAcc;
          if (!acc) return;

          acc.totalBufferedRows += 1;
          const rowBytes = measureJsonBytes(row) + 1;

          if (acc.rows.length === 0 && accumulators.length === 1 && statementBytesUsed + rowBytes > remainingResponseBudgetBytes) {
            singleRowActualBytes = rowBytes;
            void triggerKill('single_row_too_large', true);
            return;
          }

          if (acc.rows.length >= maxRows) {
            acc.truncated = true;
            acc.truncationReason = 'row_limit';
            void triggerKill('row_limit', false);
            return;
          }

          if (statementBytesUsed + rowBytes > remainingResponseBudgetBytes) {
            acc.truncated = true;
            acc.truncationReason = 'response_size_limit';
            void triggerKill('response_size_limit', false);
            return;
          }

          statementBytesUsed += rowBytes;
          acc.rows.push(row);
        } else if (rowOrOk && typeof rowOrOk === 'object') {
          activeAcc = null;
          const ok = rowOrOk as {
            affectedRows?: number;
            insertId?: number | bigint | string;
            warningStatus?: number;
            info?: string;
            message?: string;
          };
          okPacketByResultIndex.set(resultIndex, {
            affectedRows: typeof ok.affectedRows === 'number' ? ok.affectedRows : 0,
            insertId:
              ok.insertId !== undefined && ok.insertId !== null && Number(ok.insertId) > 0
                ? String(ok.insertId)
                : null,
            warningCount: typeof ok.warningStatus === 'number' ? ok.warningStatus : 0,
            message:
              typeof ok.message === 'string' && ok.message
                ? ok.message
                : typeof ok.info === 'string' && ok.info
                  ? ok.info
                  : 'Thực thi thành công.',
          });
        }
      });

      const buildResultSetOutcome = (durationMs: number): SqlSingleOutcome => {
        const primary = accumulators[0];
        const anyTruncated = accumulators.some((a) => a.truncated);
        const firstReason = accumulators.find((a) => a.truncationReason !== null)?.truncationReason ?? null;

        const extraResultSets: SqlResultSetEntry[] | undefined =
          accumulators.length > 1
            ? accumulators.slice(1).map((acc) => ({
                resultSetIndex: acc.resultSetIndex,
                columns: acc.columns,
                rows: acc.rows,
                rowCount: acc.rows.length,
                totalBufferedRows: acc.totalBufferedRows,
                truncated: acc.truncated,
                truncationReason: acc.truncationReason,
              }))
            : undefined;

        const okPackets = Array.from(okPacketByResultIndex.values());
        const lastOk = okPackets[okPackets.length - 1];
        const statementMeta =
          lastOk && (lastOk.affectedRows > 0 || lastOk.warningCount > 0 || lastOk.insertId !== null)
            ? {
                affectedRows: lastOk.affectedRows,
                insertId: lastOk.insertId,
                warningCount: lastOk.warningCount,
              }
            : undefined;

        return {
          kind: 'result_set',
          statementIndex,
          statementKind,
          columns: primary.columns,
          rows: primary.rows,
          rowCount: primary.rows.length,
          totalBufferedRows: primary.totalBufferedRows,
          truncated: anyTruncated,
          truncationReason: firstReason,
          ...(extraResultSets ? { extraResultSets } : {}),
          ...(statementMeta ? { statementMeta } : {}),
          durationMs,
        };
      };

      query.on('error', (err: unknown) => {
        const durationMs = Math.max(0, Math.round(performance.now() - startedAt));

        if (abortReason === 'external_abort') {
          if (!externalAbortKillCompleted) {
            return;
          }
          finish(
            {
              kind: 'execution_error',
              statementIndex,
              code: 'OPERATION_CANCELLED',
              errno: null,
              sqlState: null,
              message: 'Phiên sandbox đã bị đóng hoặc hủy trong khi thực thi.',
              durationMs,
            },
            STATEMENT_JSON_OVERHEAD_BYTES,
          );
          return;
        }

        if (abortReason === 'timeout' || isMysqlTimeoutError(err)) {
          needsRecycle = true;
          cancellationConfirmed = isMysqlTimeoutError(err) || !killExplicitlyFailed;
          finish(buildTimeoutOutcome(durationMs), STATEMENT_JSON_OVERHEAD_BYTES);
          return;
        }

        if (abortReason === 'single_row_too_large') {
          cancellationConfirmed = true;
          finish(
            {
              kind: 'resource_limit',
              statementIndex,
              limitType: 'response_size',
              limit: this.config.limits.maxResponseBytes,
              actual: singleRowActualBytes,
              message: `Kích thước dòng kết quả vượt quá giới hạn phản hồi (${this.config.limits.maxResponseBytes} bytes).`,
            },
            STATEMENT_JSON_OVERHEAD_BYTES,
          );
          return;
        }

        if (abortReason === 'row_limit' || abortReason === 'response_size_limit') {
          cancellationConfirmed = true;
          const out = buildResultSetOutcome(durationMs);
          finish(out, measureJsonBytes(out));
          return;
        }

        const errOut = normalizeMysqlError(err, statementIndex, durationMs, creds.dbName);
        finish(errOut, measureJsonBytes(errOut));
      });

      query.on('end', () => {
        const durationMs = Math.max(0, Math.round(performance.now() - startedAt));

        if (abortReason === 'external_abort') {
          if (!externalAbortKillCompleted) {
            return;
          }
          finish(
            {
              kind: 'execution_error',
              statementIndex,
              code: 'OPERATION_CANCELLED',
              errno: null,
              sqlState: null,
              message: 'Phiên sandbox đã bị đóng hoặc hủy trong khi thực thi.',
              durationMs,
            },
            STATEMENT_JSON_OVERHEAD_BYTES,
          );
          return;
        }

        if (abortReason === 'timeout') {
          needsRecycle = true;
          cancellationConfirmed = !killExplicitlyFailed;
          finish(buildTimeoutOutcome(durationMs), STATEMENT_JSON_OVERHEAD_BYTES);
          return;
        }

        if (abortReason === 'single_row_too_large') {
          cancellationConfirmed = true;
          finish(
            {
              kind: 'resource_limit',
              statementIndex,
              limitType: 'response_size',
              limit: this.config.limits.maxResponseBytes,
              actual: singleRowActualBytes,
              message: `Kích thước dòng kết quả vượt quá giới hạn phản hồi (${this.config.limits.maxResponseBytes} bytes).`,
            },
            STATEMENT_JSON_OVERHEAD_BYTES,
          );
          return;
        }

        if (accumulators.length > 0) {
          const out = buildResultSetOutcome(durationMs);
          finish(out, measureJsonBytes(out));
          return;
        }

        const okPackets = Array.from(okPacketByResultIndex.values());
        const lastOk = okPackets[okPackets.length - 1] ?? {
          affectedRows: 0,
          insertId: null,
          warningCount: 0,
          message: 'Thực thi thành công.',
        };
        const stmtOut: SqlSingleOutcome = {
          kind: 'statement_result',
          statementIndex,
          statementKind,
          affectedRows: lastOk.affectedRows,
          insertId: lastOk.insertId,
          warningCount: lastOk.warningCount,
          message: lastOk.message,
          durationMs,
        };
        finish(stmtOut, measureJsonBytes(stmtOut));
      });
    });
  }
}
