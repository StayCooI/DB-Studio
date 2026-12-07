import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  getAllResultSets,
  type CreateSandboxResponse,
  type ExecuteSqlResponse,
  type HealthResponse,
  type SandboxSchemaResponse,
  type SessionResponse,
} from '../../shared/sqlLabContract.ts';
import { loadServerConfig, type ServerConfig } from '../src/config.ts';
import { buildSqlRunnerApp } from '../src/http/app.ts';
import { measureJsonBytes } from '../src/limits.ts';
import { MysqlConnectionManager } from '../src/mysql/connectionManager.ts';
import { SandboxRegistry } from '../src/sandbox/sandboxRegistry.ts';

describe('Phase 3.1 Real MySQL 8.4 Integration & Security Suite', () => {
  let config: ServerConfig;
  let connectionManager: MysqlConnectionManager;
  let sandboxRegistry: SandboxRegistry;
  let baseUrl: string;
  let app: ReturnType<typeof buildSqlRunnerApp>;
  let sessionToken: string;

  const createdSandboxes: CreateSandboxResponse[] = [];

  async function apiFetch<T>(
    routePath: string,
    opts: {
      method?: string;
      headers?: Record<string, string>;
      body?: unknown;
      sandboxToken?: string;
      omitSession?: boolean;
    } = {},
  ): Promise<{ status: number; headers: Headers; data: T }> {
    const headers: Record<string, string> = {
      Origin: 'http://127.0.0.1:5173',
      ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(!opts.omitSession ? { 'X-DBStudio-Session': sessionToken } : {}),
      ...(opts.sandboxToken ? { 'X-Sandbox-Token': opts.sandboxToken } : {}),
      ...(opts.headers ?? {}),
    };

    const res = await fetch(`${baseUrl}${routePath}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    const data = text ? (JSON.parse(text) as T) : ({} as T);
    return { status: res.status, headers: res.headers, data };
  }

  async function createSandbox(): Promise<CreateSandboxResponse> {
    const res = await apiFetch<CreateSandboxResponse>('/api/v1/sandboxes', {
      method: 'POST',
      body: { datasetId: 'fixture-qlbd-v1' },
    });
    expect(res.status).toBe(201);
    createdSandboxes.push(res.data);
    return res.data;
  }

  async function execSql(
    sbx: CreateSandboxResponse,
    sql: string,
    mode: 'auto' | 'single' | 'script' = 'auto',
  ): Promise<ExecuteSqlResponse> {
    const res = await apiFetch<ExecuteSqlResponse>(
      `/api/v1/sandboxes/${sbx.sandboxId}/execute`,
      {
        method: 'POST',
        sandboxToken: sbx.sandboxToken,
        body: { sql, mode },
      },
    );
    expect(res.status).toBe(200);
    return res.data;
  }

  beforeAll(async () => {
    config = loadServerConfig({
      SQL_RUNNER_PORT: '3100',
      SQL_QUERY_TIMEOUT_MS: '1200',
      SQL_MAX_ROWS: '15',
      SANDBOX_TTL_MS: '60000',
    });

    if (config.dbPort === 3306) {
      throw new Error('Refusing to run integration tests on port 3306.');
    }

    connectionManager = new MysqlConnectionManager(config);
    const health = await connectionManager.checkHealth();
    if (!health.available) {
      throw new Error(
        `Isolated MySQL 8.4 is not running on ${config.dbHost}:${config.dbPort}. Start it with: npm run mysql:start`,
      );
    }

    sandboxRegistry = new SandboxRegistry(config, connectionManager);
    app = buildSqlRunnerApp({ config, connectionManager, sandboxRegistry });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    baseUrl = address;

    const sessRes = await fetch(`${baseUrl}/api/v1/session`, {
      method: 'POST',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        'Content-Type': 'application/json',
        'X-DBStudio-Client': 'db-studio-test',
      },
      body: '{}',
    });
    expect(sessRes.status).toBe(200);
    const sessData = (await sessRes.json()) as SessionResponse;
    sessionToken = sessData.sessionToken;
  });

  afterAll(async () => {
    if (sandboxRegistry) {
      sandboxRegistry.stopExpirySweep();
      await sandboxRegistry.destroyAllSandboxes();
    }
    if (app) {
      await app.close();
    }
  });

  it('reports real MySQL 8.4 health and capabilities', async () => {
    const res = await apiFetch<HealthResponse>('/api/v1/health', { omitSession: true });
    expect(res.status).toBe(200);
    expect(res.data.status).toBe('ok');
    expect(res.data.mysqlAvailable).toBe(true);
    expect(res.data.mysqlVersion).toContain('8.4');
  });

  it('keeps Mock Exam state isolated, reconnects it and rejects execution after close', async () => {
    const practice = await createSandbox();
    const sessionId = crypto.randomUUID();
    const deadlineAt = Date.now() + 60_000;
    const sessionPath = `/api/v1/mock-exams/${sessionId}`;
    const examPath = `${sessionPath}/sandboxes/fixture-qlbd-v1`;
    try {
      const provisioned = await apiFetch<SandboxSchemaResponse>(examPath, { method: 'POST', body: { deadlineAt } });
      expect(provisioned.status).toBe(201);
      const sandboxId = provisioned.data.sandboxId;
      expect(sandboxId).not.toBe(practice.sandboxId);
      const run = (sql: string) => apiFetch<ExecuteSqlResponse>(`${examPath}/execute`, {
        method: 'POST', body: { sandboxId, sql },
      });
      const bootstrap = await run([
        'CREATE TABLE exam_marker (id INT PRIMARY KEY);',
        'DELIMITER $$',
        'CREATE PROCEDURE exam_p() BEGIN SELECT COUNT(*) AS total FROM exam_marker; END$$',
        'DELIMITER ;',
        'INSERT INTO exam_marker VALUES (1);',
        'CALL exam_p();',
      ].join('\n'));
      expect(bootstrap.data.result).toMatchObject({ kind: 'script_result', status: 'completed' });
      const read = await run('SELECT id FROM exam_marker;');
      expect(read.data.result).toMatchObject({ kind: 'result_set', rows: [[1]] });
      const reconnect = await apiFetch<SandboxSchemaResponse>(`${examPath}/schema`);
      expect(reconnect.data).toMatchObject({
        sandboxId, tables: expect.arrayContaining([expect.objectContaining({ name: 'exam_marker' })]),
        routines: expect.arrayContaining([expect.objectContaining({ name: 'exam_p' })]),
      });
      const other = await apiFetch(`/api/v1/mock-exams/${crypto.randomUUID()}/sandboxes/fixture-qlbd-v1/schema`);
      expect(other.status).toBe(404);
      const wrongSandbox = await apiFetch(`${examPath}/execute`, {
        method: 'POST', body: { sandboxId: practice.sandboxId, sql: 'SELECT 1' },
      });
      expect(wrongSandbox.status).toBe(404);
      const practiceRead = await execSql(practice, 'SELECT id FROM exam_marker;');
      expect(practiceRead.result).toMatchObject({ kind: 'execution_error', code: 'ER_NO_SUCH_TABLE' });

      expect((await apiFetch(`${examPath}/reset`, { method: 'POST', body: { sandboxId } })).status).toBe(200);
      expect((await run('SELECT id FROM exam_marker;')).data.result).toMatchObject({ kind: 'execution_error' });
      expect((await apiFetch(`${sessionPath}/close`, { method: 'POST', body: { deadlineAt } })).status).toBe(204);
      expect((await run('SELECT 1')).status).toBe(410);
      expect((await apiFetch(examPath, { method: 'POST', body: { deadlineAt } })).status).toBe(410);
      expect((await execSql(practice, 'SELECT 1')).result).toMatchObject({ kind: 'result_set', rows: [['1']] });
    } finally {
      await apiFetch(`${sessionPath}/close`, { method: 'POST', body: { deadlineAt } });
      await apiFetch(`/api/v1/sandboxes/${practice.sandboxId}`, { method: 'DELETE', sandboxToken: practice.sandboxToken });
    }
  });

  it('cancels Mock Exam SQL in flight before recycling its slot', async () => {
    const sessionPath = `/api/v1/mock-exams/${crypto.randomUUID()}`;
    const examPath = `${sessionPath}/sandboxes/fixture-qlbd-v1`;
    const deadlineAt = Date.now() + 60_000;
    const originalSlots = sandboxRegistry.getActiveCount();
    const { status, data } = await apiFetch<SandboxSchemaResponse>(examPath, { method: 'POST', body: { deadlineAt } });
    expect(status).toBe(201);
    const running = apiFetch(`${examPath}/execute`, {
      method: 'POST',
      body: { sandboxId: data.sandboxId, sql: 'SELECT SLEEP(4);' },
    });
    try {
      await expect.poll(async () => (await apiFetch(`${examPath}/schema`)).status, { timeout: 1000 }).toBe(409);
      expect((await apiFetch(`${sessionPath}/close`, { method: 'POST', body: { deadlineAt } })).status).toBe(204);
      expect((await running).status).toBe(410);
      expect(sandboxRegistry.getActiveCount()).toBe(originalSlots);
    } finally {
      await apiFetch(`${sessionPath}/close`, { method: 'POST', body: { deadlineAt } });
      await running;
    }
  });

  it.each([
    ['ck20211-02-no-dl0010', "SELECT COUNT(*) AS total FROM DAILY WHERE MaDL = 'DL0010';", '0'],
    ['qlchuyenbay-edge', "SELECT COUNT(*) AS total FROM CHUYENBAY WHERE MACB = 'CB101';", '1'],
  ])('provisions the question-specific Mock Exam seed %s', async (datasetId, sql, total) => {
    const sessionPath = `/api/v1/mock-exams/${crypto.randomUUID()}`;
    const examPath = `${sessionPath}/sandboxes/${datasetId}`;
    const deadlineAt = Date.now() + 60_000;
    try {
      const provisioned = await apiFetch<SandboxSchemaResponse>(examPath, { method: 'POST', body: { deadlineAt } });
      expect(provisioned.status).toBe(201);
      expect(provisioned.data.datasetId).toBe(datasetId);
      const query = await apiFetch<ExecuteSqlResponse>(`${examPath}/execute`, {
        method: 'POST', body: { sandboxId: provisioned.data.sandboxId, sql },
      });
      expect(query.data.result).toMatchObject({ kind: 'result_set', rows: [[total]] });
    } finally {
      await apiFetch(`${sessionPath}/close`, { method: 'POST', body: { deadlineAt } });
    }
  });

  it('closes an expired Mock Exam on the server without a browser request', async () => {
    const originalSlots = sandboxRegistry.getActiveCount();
    const deadlineAt = Date.now() + 1000;
    const examPath = `/api/v1/mock-exams/${crypto.randomUUID()}/sandboxes/fixture-qlbd-v1`;
    const provisioned = await apiFetch<SandboxSchemaResponse>(examPath, { method: 'POST', body: { deadlineAt } });
    expect(provisioned.status).toBe(201);
    await expect.poll(() => sandboxRegistry.getActiveCount(), { timeout: 2300 }).toBe(originalSlots);
    const expired = await apiFetch(`${examPath}/execute`, {
      method: 'POST', body: { sandboxId: provisioned.data.sandboxId, sql: 'SELECT 1' },
    });
    expect(expired.status).toBe(410);
  });

  it('1-3: executes SELECT, JOIN, GROUP BY/HAVING and preserves NULL, DECIMAL, BIGINT, DATE, DATETIME, TIMESTAMP, Binary', async () => {
    const sbx = await createSandbox();

    // 1. SELECT + NULL + DECIMAL + DATE
    const q1 = await execSql(
      sbx,
      'SELECT MACT, HOTEN, NGAYSINH, LUONG FROM CAUTHU WHERE MACT IN (101, 103, 105) ORDER BY MACT;',
    );
    expect(q1.result.kind).toBe('result_set');
    if (q1.result.kind === 'result_set') {
      expect(q1.result.rowCount).toBe(3);
      expect(q1.result.rows[0]).toEqual([101, 'Nguyễn Văn An', '1999-04-12', '45000000.50']);
      expect(q1.result.rows[1]).toEqual([103, 'Lê Quốc Cường', null, '28000000.75']);
      expect(q1.result.rows[2]).toEqual([105, 'Vũ Đức Dũng', '1998-02-19', null]);
    }

    // 2. LEFT JOIN including club with 0 players (HPFC)
    const q2 = await execSql(
      sbx,
      `SELECT c.MACLB, c.TENCLB, COUNT(p.MACT) AS SoCauThu
       FROM CAULACBO c
       LEFT JOIN CAUTHU p ON p.MACLB = c.MACLB
       GROUP BY c.MACLB, c.TENCLB
       ORDER BY SoCauThu ASC, c.MACLB ASC;`,
    );
    expect(q2.result.kind).toBe('result_set');
    if (q2.result.kind === 'result_set') {
      expect(q2.result.rows[0]).toEqual(['HPFC', 'Hải Phòng FC', '0']);
    }

    // 3. GROUP BY / HAVING
    const q3 = await execSql(
      sbx,
      `SELECT MACLB, COUNT(*) AS Cnt
       FROM CAUTHU
       GROUP BY MACLB
       HAVING COUNT(*) >= 2
       ORDER BY Cnt DESC;`,
    );
    expect(q3.result.kind).toBe('result_set');
    if (q3.result.kind === 'result_set') {
      expect(q3.result.rows).toEqual([
        ['HNFC', '3'],
        ['HAGL', '2'],
      ]);
    }

    // Exact type fidelity test: BIGINT, DECIMAL(30,8), DATE, DATETIME, TIMESTAMP, VARBINARY, BLOB, NULL
    const typeRes = await execSql(
      sbx,
      `CREATE TABLE TYPE_TEST (
         id INT PRIMARY KEY,
         big_val BIGINT,
         dec_val DECIMAL(30, 8),
         d_val DATE,
         dt_val DATETIME(3),
         ts_val TIMESTAMP NULL,
         bin_val VARBINARY(16),
         blob_val BLOB
       );
       INSERT INTO TYPE_TEST VALUES (
         1,
         9223372036854775807,
         12345678901234567890.12345678,
         '2026-12-02',
         '2026-12-02 16:45:30.123',
         '2026-12-02 09:30:00',
         UNHEX('DEADBEEF'),
         UNHEX('CAFEBABE')
       );
       INSERT INTO TYPE_TEST (id) VALUES (2);
       SELECT * FROM TYPE_TEST ORDER BY id;`,
    );
    expect(typeRes.result.kind).toBe('script_result');
    if (typeRes.result.kind === 'script_result') {
      expect(typeRes.result.status).toBe('completed');
      const last = typeRes.result.statements[3];
      expect(last.kind).toBe('result_set');
      if (last.kind === 'result_set') {
        expect(last.rows[0][1]).toBe('9223372036854775807');
        expect(last.rows[0][2]).toBe('12345678901234567890.12345678');
        expect(last.rows[0][3]).toBe('2026-12-02');
        expect(last.rows[0][4]).toBe('2026-12-02 16:45:30.123');
        expect(last.rows[0][5]).toBe('2026-12-02 09:30:00');
        expect(last.rows[0][6]).toEqual({
          kind: 'binary',
          byteLength: 4,
          hex: 'deadbeef',
          preview: '0xdeadbeef (4 bytes)',
        });
        expect(last.rows[0][7]).toEqual({
          kind: 'binary',
          byteLength: 4,
          hex: 'cafebabe',
          preview: '0xcafebabe (4 bytes)',
        });
        expect(last.rows[1]).toEqual([2, null, null, null, null, null, null, null]);
      }
    }
  });

  it('4-13: verifies INSERT, UPDATE, DELETE, CREATE TABLE, PK/FK, CHECK, VIEW, Stored Procedure, Trigger, and deterministic Reset', async () => {
    const sbx = await createSandbox();

    // 4-6. INSERT, UPDATE, DELETE
    const ins = await execSql(
      sbx,
      "INSERT INTO CAULACBO VALUES ('DNFC', 'Đà Nẵng FC', 'Đà Nẵng', 1976);",
    );
    expect(ins.result.kind).toBe('statement_result');
    if (ins.result.kind === 'statement_result') expect(ins.result.affectedRows).toBe(1);

    const upd = await execSql(
      sbx,
      "UPDATE CAULACBO SET TENCLB = 'SHB Đà Nẵng' WHERE MACLB = 'DNFC';",
    );
    expect(upd.result.kind).toBe('statement_result');
    if (upd.result.kind === 'statement_result') expect(upd.result.affectedRows).toBe(1);

    const del = await execSql(sbx, "DELETE FROM CAULACBO WHERE MACLB = 'DNFC';");
    expect(del.result.kind).toBe('statement_result');
    if (del.result.kind === 'statement_result') expect(del.result.affectedRows).toBe(1);

    // 7-9. CREATE TABLE with PK, FK, CHECK + constraint enforcement
    const ddl = await execSql(
      sbx,
      `CREATE TABLE HOPDONG (
         MAHD INT PRIMARY KEY,
         MACT INT NOT NULL,
         LUONGCB DECIMAL(12, 2) NOT NULL,
         CONSTRAINT fk_hd_ct FOREIGN KEY (MACT) REFERENCES CAUTHU(MACT),
         CONSTRAINT chk_hd_luong CHECK (LUONGCB > 0)
       );`,
    );
    expect(ddl.result.kind).toBe('statement_result');

    const fkErr = await execSql(sbx, 'INSERT INTO HOPDONG VALUES (1, 9999, 1000.00);');
    expect(fkErr.result.kind).toBe('execution_error');
    if (fkErr.result.kind === 'execution_error') {
      expect(fkErr.result.errno).toBe(1452);
    }

    const chkErr = await execSql(sbx, 'INSERT INTO HOPDONG VALUES (2, 101, -500.00);');
    expect(chkErr.result.kind).toBe('execution_error');
    if (chkErr.result.kind === 'execution_error') {
      expect(chkErr.result.errno).toBe(3819);
    }

    // 10. VIEW
    const viewRes = await execSql(
      sbx,
      `CREATE VIEW V_TIENDAO AS
       SELECT MACT, HOTEN, MACLB FROM CAUTHU WHERE VITRI = 'Tiền đạo';
       SELECT * FROM V_TIENDAO ORDER BY MACT;`,
    );
    expect(viewRes.result.kind).toBe('script_result');
    if (viewRes.result.kind === 'script_result') {
      expect(viewRes.result.status).toBe('completed');
      const sel = viewRes.result.statements[1];
      expect(sel.kind).toBe('result_set');
      if (sel.kind === 'result_set') expect(sel.rowCount).toBe(2);
    }

    // 11 & 20. Stored Procedure with DELIMITER // and semicolons inside strings & body
    const procRes = await execSql(
      sbx,
      `DELIMITER //
       CREATE PROCEDURE sp_them_clb(IN p_ma VARCHAR(10), IN p_ten VARCHAR(100))
       BEGIN
         DECLARE v_note VARCHAR(100) DEFAULT 'a;b;c';
         IF p_ma IS NOT NULL THEN
           INSERT INTO CAULACBO (MACLB, TENCLB, TINHTHANH, NAMTHANHLAP)
           VALUES (p_ma, p_ten, v_note, 2024);
         END IF;
         SELECT MACLB, TENCLB, TINHTHANH FROM CAULACBO WHERE MACLB = p_ma;
       END //
       DELIMITER ;
       CALL sp_them_clb('BDFC', 'Bình Định FC');`,
    );
    expect(procRes.result.kind).toBe('script_result');
    if (procRes.result.kind === 'script_result') {
      expect(procRes.result.status).toBe('completed');
      const callOut = procRes.result.statements[1];
      expect(callOut.kind).toBe('result_set');
      if (callOut.kind === 'result_set') {
        expect(callOut.rows).toEqual([['BDFC', 'Bình Định FC', 'a;b;c']]);
      }
    }

    // 12. Trigger (works on isolated MySQL without granting SUPER)
    const trigRes = await execSql(
      sbx,
      `CREATE TABLE AUDIT_LOG (ID INT AUTO_INCREMENT PRIMARY KEY, MACLB VARCHAR(10));
       DELIMITER //
       CREATE TRIGGER tr_after_clb_insert
       AFTER INSERT ON CAULACBO
       FOR EACH ROW
       BEGIN
         INSERT INTO AUDIT_LOG (MACLB) VALUES (NEW.MACLB);
       END //
       DELIMITER ;
       INSERT INTO CAULACBO VALUES ('QNK', 'Quảng Nam FC', 'Quảng Nam', 1997);
       SELECT MACLB FROM AUDIT_LOG;`,
    );
    expect(trigRes.result.kind).toBe('script_result');
    if (trigRes.result.kind === 'script_result') {
      expect(trigRes.result.status).toBe('completed');
      const auditSel = trigRes.result.statements[3];
      expect(auditSel.kind).toBe('result_set');
      if (auditSel.kind === 'result_set') {
        expect(auditSel.rows).toEqual([['QNK']]);
      }
    }

    // 13. Deterministic Reset restores CAULACBO=4, CAUTHU=6 and drops custom tables/views/triggers/procs
    const resetRes = await apiFetch(`/api/v1/sandboxes/${sbx.sandboxId}/reset`, {
      method: 'POST',
      sandboxToken: sbx.sandboxToken,
      body: {},
    });
    expect(resetRes.status).toBe(200);

    const schemaAfterReset = await apiFetch<SandboxSchemaResponse>(
      `/api/v1/sandboxes/${sbx.sandboxId}/schema`,
      { sandboxToken: sbx.sandboxToken },
    );
    expect(schemaAfterReset.status).toBe(200);
    expect(schemaAfterReset.data.tables.map((t) => t.name)).toEqual(['CAULACBO', 'CAUTHU']);
    expect(schemaAfterReset.data.tables[0].rowCount).toBe(4);
    expect(schemaAfterReset.data.tables[1].rowCount).toBe(6);
    expect(schemaAfterReset.data.routines).toHaveLength(0);
    expect(schemaAfterReset.data.triggers).toHaveLength(0);
  });

  it('14-16 & 21: handles syntax errors, real query timeout/cancellation, row truncation, and keeps backend healthy afterwards', async () => {
    const sbx = await createSandbox();

    // 14. Syntax error (real MySQL ER_PARSE_ERROR)
    const synErr = await execSql(sbx, 'SELECT * FORM CAULACBO;');
    expect(synErr.result.kind).toBe('execution_error');
    if (synErr.result.kind === 'execution_error') {
      expect(synErr.result.code).toBe('ER_PARSE_ERROR');
    }

    // Partial failure in multi-statement script
    const partialScript = await execSql(
      sbx,
      `SELECT COUNT(*) FROM CAULACBO;
       SELECT * FROM TABLE_DOES_NOT_EXIST;
       SELECT 999;`,
      'script',
    );
    expect(partialScript.result.kind).toBe('script_result');
    if (partialScript.result.kind === 'script_result') {
      expect(partialScript.result.status).toBe('partial_failure');
      expect(partialScript.result.failedStatementIndex).toBe(1);
      expect(partialScript.result.completedStatements).toBe(1);
      expect(partialScript.result.statements).toHaveLength(2);
    }

    // 15. Query timeout + real cancellation (SLEEP and stored procedure infinite loop)
    const sleepTimeout = await execSql(sbx, 'SELECT SLEEP(8);');
    expect(sleepTimeout.result.kind).toBe('timeout');

    const procTimeout = await execSql(
      sbx,
      `DELIMITER //
       CREATE PROCEDURE sp_spin()
       BEGIN
         DECLARE i INT DEFAULT 0;
         WHILE i >= 0 DO
           SET i = i + 1;
         END WHILE;
       END //
       DELIMITER ;
       CALL sp_spin();`,
    );
    expect(procTimeout.result.kind).toBe('script_result');
    if (procTimeout.result.kind === 'script_result') {
      expect(procTimeout.result.status).toBe('partial_failure');
      expect(procTimeout.result.failedStatementIndex).toBe(1);
      expect(procTimeout.result.statements[1].kind).toBe('timeout');
    }

    // Verify backend & sandbox continue operating immediately after timeout
    const afterTimeout = await execSql(sbx, 'SELECT COUNT(*) AS total FROM CAULACBO;');
    expect(afterTimeout.result.kind).toBe('result_set');
    if (afterTimeout.result.kind === 'result_set') {
      expect(afterTimeout.result.rows).toEqual([['4']]);
    }

    // 16. Result truncation (limit configured to 15 rows for this test suite)
    const truncRes = await execSql(
      sbx,
      `WITH RECURSIVE seq(n) AS (
         SELECT 1
         UNION ALL
         SELECT n + 1 FROM seq WHERE n < 30
       )
       SELECT n FROM seq;`,
    );
    expect(truncRes.result.kind).toBe('result_set');
    if (truncRes.result.kind === 'result_set') {
      expect(truncRes.result.rowCount).toBe(15);
      expect(truncRes.result.truncated).toBe(true);
      expect(truncRes.result.truncationReason).toBe('row_limit');
    }
  });

  it('17-19: isolates sandboxes from each other, external DBs, and admin privileges at both API and MySQL kernel level', async () => {
    const sbxA = await createSandbox();
    const sbxB = await createSandbox();

    // Modify sbxA only
    await execSql(sbxA, "INSERT INTO CAULACBO VALUES ('ONLY_A', 'Only A', NULL, 2026);");
    const checkB = await execSql(sbxB, "SELECT COUNT(*) FROM CAULACBO WHERE MACLB = 'ONLY_A';");
    expect(checkB.result.kind).toBe('result_set');
    if (checkB.result.kind === 'result_set') {
      expect(checkB.result.rows).toEqual([['0']]);
    }

    // Policy rejects cross-DB and admin SQL via API
    for (const badSql of [
      'SELECT * FROM dbstudio_sbx_02.CAUTHU;',
      'SELECT * FROM mysql.user;',
      'SELECT * FROM performance_schema.threads;',
      'SHOW PROCESSLIST;',
      'GRANT ALL ON *.* TO root@localhost;',
      'SHUTDOWN;',
      "SELECT LOAD_FILE('/etc/passwd');",
    ]) {
      const res = await execSql(sbxA, badSql);
      expect(res.result.kind, `Expected policy rejection for ${badSql}`).toBe('rejected_by_policy');
    }

    // Direct MySQL kernel privilege check using slot credentials
    const slotsRaw = JSON.parse(fs.readFileSync(config.slotsFilePath, 'utf8')) as {
      slots: { slotIndex: number; dbName: string; user: string; password: string }[];
    };
    const slot1 = slotsRaw.slots[0];
    const slot2 = slotsRaw.slots[1];
    const ca = fs.readFileSync(config.dbSslCaPath, 'utf8');

    const stuConn = await mysql.createConnection({
      host: config.dbHost,
      port: config.dbPort,
      user: slot1.user,
      password: slot1.password,
      database: slot1.dbName,
      ssl: { ca, rejectUnauthorized: false },
    });

    try {
      const [grants] = await stuConn.query('SHOW GRANTS FOR CURRENT_USER()');
      const grantsText = JSON.stringify(grants);
      for (const forbiddenPriv of [
        'FILE',
        'PROCESS',
        'SUPER',
        'SYSTEM_USER',
        'CREATE USER',
        'GRANT OPTION',
        'SHUTDOWN',
      ]) {
        expect(grantsText).not.toContain(forbiddenPriv);
      }

      const assertMysqlDenied = async (queryText: string) => {
        let failed = false;
        try {
          await stuConn.query(queryText);
        } catch (err) {
          failed = true;
          const code = (err as { code?: string }).code;
          expect(code).toBeTruthy();
        }
        expect(failed, `Expected MySQL kernel denial for: ${queryText}`).toBe(true);
      };

      // Direct kernel-level cross-sandbox & external DB denial
      await assertMysqlDenied(`SELECT * FROM \`${slot2.dbName}\`.CAUTHU`);
      await assertMysqlDenied('SELECT * FROM mysql.user');
      await assertMysqlDenied('SELECT * FROM performance_schema.threads');
      await assertMysqlDenied('CREATE DATABASE evil_db');
      await assertMysqlDenied("GRANT ALL ON *.* TO 'root'@'localhost'");
      await assertMysqlDenied("CREATE USER 'hacker'@'127.0.0.1' IDENTIFIED BY 'pw'");
      await assertMysqlDenied('SHUTDOWN');
      await assertMysqlDenied("SELECT * INTO OUTFILE '/tmp/dbstudio_leak.txt' FROM CAUTHU");

      // SHOW PROCESSLIST without PROCESS privilege only exposes the current slot user's own connection
      const [procRows] = await stuConn.query('SHOW PROCESSLIST');
      const visibleUsers = (procRows as { User: string }[]).map((r) => r.User);
      expect(visibleUsers.every((u) => u === slot1.user)).toBe(true);

      // LOAD_FILE blocked by --secure-file-priv=NULL + zero FILE privilege
      const [lfRows] = await stuConn.query("SELECT LOAD_FILE('/etc/passwd') AS lf");
      expect((lfRows as { lf: unknown }[])[0].lf).toBeNull();
    } finally {
      await stuConn.end();
    }

    // Verify provisioner account also has zero global admin privileges
    const provConn = await connectionManager.createProvisionerConnection();
    try {
      const [provGrants] = await provConn.promise().query('SHOW GRANTS FOR CURRENT_USER()');
      const provGrantsText = JSON.stringify(provGrants);
      for (const forbiddenPriv of [
        'FILE',
        'PROCESS',
        'SUPER',
        'SYSTEM_USER',
        'CREATE USER',
        'GRANT OPTION',
        'SHUTDOWN',
      ]) {
        expect(provGrantsText).not.toContain(forbiddenPriv);
      }
    } finally {
      await provConn.promise().end();
    }
  });

  it('22-23: rejects disallowed Origin & wrong sandbox tokens, verifies expiry and safe reconciliation', async () => {
    const sbx = await createSandbox();

    // 23. Disallowed Origin rejected
    const badOriginRes = await apiFetch('/api/v1/sandboxes', {
      method: 'POST',
      headers: { Origin: 'https://malicious.example' },
      body: { datasetId: 'fixture-qlbd-v1' },
    });
    expect(badOriginRes.status).toBe(403);
    expect(badOriginRes.headers.get('access-control-allow-origin')).toBeNull();

    // Wrong sandbox token rejected
    const wrongTokRes = await apiFetch(`/api/v1/sandboxes/${sbx.sandboxId}/execute`, {
      method: 'POST',
      sandboxToken: 'wrong-token',
      body: { sql: 'SELECT 1;' },
    });
    expect(wrongTokRes.status).toBe(403);

    // 22. Safe reconciliation ignores foreign instance manifests
    const foreignManifestPath = path.join(config.dbLocalDir, 'test-foreign-manifest.json');
    fs.writeFileSync(
      foreignManifestPath,
      JSON.stringify({
        instanceId: 'foreign-instance-id',
        port: config.dbPort,
        sandboxes: [
          {
            sandboxId: 'sbx_0123456789abcdef01234567',
            slotIndex: 1,
            dbName: 'dbstudio_sbx_01',
            datasetId: 'fixture-qlbd-v1',
            createdAt: new Date().toISOString(),
            expiresAt: new Date().toISOString(),
          },
        ],
      }),
    );
    try {
      const foreignConfig: ServerConfig = {
        ...config,
        activeManifestPath: foreignManifestPath,
      };
      const foreignReg = new SandboxRegistry(foreignConfig, connectionManager);
      const cleanedCount = await foreignReg.reconcileAbandonedSandboxes();
      expect(cleanedCount).toBe(0);
    } finally {
      fs.rmSync(foreignManifestPath, { force: true });
    }

    // Sandbox expiration lifecycle (short-lived TTL config on isolated manifest)
    const expManifest = path.join(config.dbLocalDir, 'test-exp-manifest.json');
    const expConfig: ServerConfig = {
      ...config,
      activeManifestPath: expManifest,
      limits: {
        ...config.limits,
        sandboxTtlMs: 300,
      },
    };
    const expRegistry = new SandboxRegistry(expConfig, connectionManager);
    try {
      const shortSbx = await expRegistry.createSandbox('fixture-qlbd-v1');
      await new Promise((r) => setTimeout(r, 380));
      await expect(
        expRegistry.executeSql(shortSbx.sandboxId, shortSbx.sandboxToken, 'SELECT 1;'),
      ).rejects.toMatchObject({ statusCode: 410, code: 'SANDBOX_EXPIRED' });
      expect(expRegistry.getActiveCount()).toBe(0);
    } finally {
      await expRegistry.destroyAllSandboxes();
      fs.rmSync(expManifest, { force: true });
    }
  });

  it('24-27: verifies FUNCTION, multi-result-set stored procedure, script deadline, strict response budget, and real MySQL concurrency', async () => {
    const sbx = await createSandbox();

    // 24. Stored FUNCTION + Multiple Result Sets (including empty 1st result set)
    const multiProcRes = await execSql(
      sbx,
      `DELIMITER //
       CREATE FUNCTION fn_tinh_nam_tuoi(p_nam INT) RETURNS INT DETERMINISTIC
       BEGIN
         RETURN 2026 - p_nam;
       END //
       CREATE PROCEDURE sp_multi_rs()
       BEGIN
         SELECT MACT, HOTEN FROM CAUTHU WHERE MACT = -1;
         SELECT MACLB, TENCLB, fn_tinh_nam_tuoi(NAMTHANHLAP) AS TuoiCLB
         FROM CAULACBO
         ORDER BY MACLB;
         SELECT CAST(9223372036854775807 AS SIGNED) AS big_v,
                CAST(12345.67 AS DECIMAL(10, 2)) AS dec_v,
                NULL AS nil_v;
       END //
       DELIMITER ;
       CALL sp_multi_rs();`,
    );

    expect(multiProcRes.result.kind).toBe('script_result');
    if (multiProcRes.result.kind === 'script_result') {
      expect(multiProcRes.result.status).toBe('completed');
      const callOutcome = multiProcRes.result.statements[2];
      expect(callOutcome.kind).toBe('result_set');
      if (callOutcome.kind === 'result_set') {
        const sets = getAllResultSets(callOutcome);
        expect(sets).toHaveLength(3);
        expect(sets[0].columns.map((c) => c.name)).toEqual(['MACT', 'HOTEN']);
        expect(sets[0].rows).toEqual([]);
        expect(sets[1].rows[0]).toEqual(['HAGL', 'Hoàng Anh Gia Lai', 25]);
        expect(sets[2].rows[0]).toEqual(['9223372036854775807', '12345.67', null]);
      }
    }

    // 25. Real conflict (409) on Reset while executing + cancellation via DELETE while running
    const longQueryPromise = apiFetch<ExecuteSqlResponse>(
      `/api/v1/sandboxes/${sbx.sandboxId}/execute`,
      {
        method: 'POST',
        sandboxToken: sbx.sandboxToken,
        body: { sql: 'SELECT SLEEP(4); SELECT 999;', mode: 'script' },
      },
    );
    await new Promise((r) => setTimeout(r, 150));

    const resetConflict = await apiFetch(
      `/api/v1/sandboxes/${sbx.sandboxId}/reset`,
      {
        method: 'POST',
        sandboxToken: sbx.sandboxToken,
        body: {},
      },
    );
    expect(resetConflict.status).toBe(409);

    const deleteWhileRunning = await apiFetch<{ deleted: boolean }>(
      `/api/v1/sandboxes/${sbx.sandboxId}`,
      {
        method: 'DELETE',
        sandboxToken: sbx.sandboxToken,
      },
    );
    expect(deleteWhileRunning.status).toBe(200);
    expect(deleteWhileRunning.data.deleted).toBe(true);

    const abortedExec = await longQueryPromise;
    expect(abortedExec.status).toBe(409);

    // 26. Total script execution deadline + strict response budget on dedicated real MySQL instance
    const budgetManifest = path.join(config.dbLocalDir, 'test-budget-manifest.json');
    const budgetConfig: ServerConfig = {
      ...config,
      activeManifestPath: budgetManifest,
      limits: {
        ...config.limits,
        queryTimeoutMs: 1200,
        maxScriptDurationMs: 700,
        maxResponseBytes: 4096,
        maxConcurrentSandboxes: 2,
      },
    };
    const budgetConnMgr = new MysqlConnectionManager(budgetConfig);
    const budgetReg = new SandboxRegistry(budgetConfig, budgetConnMgr);
    try {
      // Concurrent allocation: 4 parallel createSandbox calls -> 2 succeed on distinct slots, 2 get 429
      const parallelCreates = await Promise.allSettled([
        budgetReg.createSandbox('fixture-qlbd-v1'),
        budgetReg.createSandbox('fixture-qlbd-v1'),
        budgetReg.createSandbox('fixture-qlbd-v1'),
        budgetReg.createSandbox('fixture-qlbd-v1'),
      ]);
      const okCreates = parallelCreates.filter((r) => r.status === 'fulfilled');
      const errCreates = parallelCreates.filter((r) => r.status === 'rejected');
      expect(okCreates).toHaveLength(2);
      expect(errCreates).toHaveLength(2);
      expect(budgetReg.getActiveCount()).toBe(2);

      const bSbx = (okCreates[0] as PromiseFulfilledResult<CreateSandboxResponse>).value;

      // Total script deadline: 3 * SLEEP(0.45) = 1.35s > maxScriptDurationMs 700ms
      const deadlineRes = await budgetReg.executeSql(
        bSbx.sandboxId,
        bSbx.sandboxToken,
        'SELECT SLEEP(0.45); SELECT SLEEP(0.45); SELECT 42;',
        'script',
      );
      expect(deadlineRes.result.kind).toBe('script_result');
      if (deadlineRes.result.kind === 'script_result') {
        expect(deadlineRes.result.status).toBe('partial_failure');
        expect(deadlineRes.result.failedStatementIndex).toBe(1);
        const st1 = deadlineRes.result.statements[1];
        expect(st1.kind).toBe('timeout');
        if (st1.kind === 'timeout') {
          expect(st1.reason).toBe('script_deadline');
        }
      }

      // Single oversized multi-byte Unicode cell (> 4096 byte response cap)
      const unicodeBig = await budgetReg.executeSql(
        bSbx.sandboxId,
        bSbx.sandboxToken,
        "SELECT REPEAT('ă', 2000) AS big_txt;",
      );
      expect(unicodeBig.result.kind).toBe('resource_limit');
      expect(measureJsonBytes(unicodeBig)).toBeLessThanOrEqual(4096);
    } finally {
      await budgetReg.destroyAllSandboxes();
      fs.rmSync(budgetManifest, { force: true });
    }
  });

  it('27-28: Phase 3.1.2 real MySQL concurrency pairs, slot reuse, dual isolation, and least-privilege termination verification', async () => {
    // 1. Simultaneous HTTP execute vs getSchema + timeout recovery on main app registry
    const httpSbx = await createSandbox();
    const [httpEx, httpSchema] = await Promise.all([
      apiFetch<ExecuteSqlResponse>(`/api/v1/sandboxes/${httpSbx.sandboxId}/execute`, {
        method: 'POST',
        sandboxToken: httpSbx.sandboxToken,
        body: { sql: 'SELECT SLEEP(0.35);' },
      }),
      apiFetch<SandboxSchemaResponse | { error: { code: string } }>(
        `/api/v1/sandboxes/${httpSbx.sandboxId}/schema`,
        { sandboxToken: httpSbx.sandboxToken },
      ),
    ]);
    expect([httpEx.status, httpSchema.status].sort()).toEqual([200, 409]);

    const timeoutOut = await execSql(httpSbx, 'SELECT SLEEP(3);');
    expect(timeoutOut.result.kind).toBe('timeout');
    const healthyAfter = await execSql(httpSbx, 'SELECT 40 + 2 AS answer;');
    expect(healthyAfter.result.kind).toBe('result_set');
    if (healthyAfter.result.kind === 'result_set') {
      expect(healthyAfter.result.rows[0]).toEqual(['42']);
    }

    // Drain active sandboxes in main registry before running isolated sub-registries
    for (const prev of createdSandboxes.splice(0)) {
      await apiFetch(`/api/v1/sandboxes/${prev.sandboxId}`, {
        method: 'DELETE',
        sandboxToken: prev.sandboxToken,
      }).catch(() => undefined);
    }

    const concManifest = path.join(config.dbLocalDir, 'test-p312-manifest.json');
    const concConfig: ServerConfig = {
      ...config,
      activeManifestPath: concManifest,
      limits: {
        ...config.limits,
        queryTimeoutMs: 1200,
        maxScriptDurationMs: 5000,
        maxConcurrentSandboxes: 3,
      },
    };
    const concConnMgr = new MysqlConnectionManager(concConfig);

    // 2. Concurrent execution pairs & dual-sandbox isolation
    const concReg = new SandboxRegistry(concConfig, concConnMgr);
    try {
      const [s1, s2] = await Promise.all([
        concReg.createSandbox('fixture-qlbd-v1'),
        concReg.createSandbox('fixture-qlbd-v1'),
      ]);
      expect(s1.sandboxId).not.toBe(s2.sandboxId);

      await Promise.all([
        concReg.executeSql(s1.sandboxId, s1.sandboxToken, 'CREATE TABLE ISO_ONLY_A (v INT); INSERT INTO ISO_ONLY_A VALUES (1);', 'script'),
        concReg.executeSql(s2.sandboxId, s2.sandboxToken, 'CREATE TABLE ISO_ONLY_B (v INT); INSERT INTO ISO_ONLY_B VALUES (2);', 'script'),
      ]);
      const checkIso = await concReg.executeSql(s1.sandboxId, s1.sandboxToken, 'SELECT * FROM ISO_ONLY_B;');
      expect(checkIso.result.kind).toBe('execution_error');

      // Same-tick concurrent execute vs execute on s1 -> 1 succeeds, 1 gets 409 SANDBOX_BUSY
      const [exA, exB] = await Promise.allSettled([
        concReg.executeSql(s1.sandboxId, s1.sandboxToken, 'SELECT SLEEP(0.35), 1 AS tag;'),
        concReg.executeSql(s1.sandboxId, s1.sandboxToken, 'SELECT 2 AS tag;'),
      ]);
      expect([exA, exB].filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect([exA, exB].filter((r) => r.status === 'rejected')).toHaveLength(1);
      expect(
        ([exA, exB].find((r) => r.status === 'rejected') as PromiseRejectedResult).reason,
      ).toMatchObject({ statusCode: 409, code: 'SANDBOX_BUSY' });

      // Same-tick concurrent execute vs reset on s1 -> 1 succeeds, 1 gets 409 SANDBOX_BUSY
      const [erA, erB] = await Promise.allSettled([
        concReg.executeSql(s1.sandboxId, s1.sandboxToken, 'SELECT SLEEP(0.35);'),
        concReg.resetSandbox(s1.sandboxId, s1.sandboxToken),
      ]);
      expect([erA, erB].filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect([erA, erB].filter((r) => r.status === 'rejected')).toHaveLength(1);
      expect(
        ([erA, erB].find((r) => r.status === 'rejected') as PromiseRejectedResult).reason,
      ).toMatchObject({ statusCode: 409, code: 'SANDBOX_BUSY' });
    } finally {
      await concReg.destroyAllSandboxes();
      fs.rmSync(concManifest, { force: true });
    }

    // 3. Real slot reuse with maxConcurrentSandboxes: 1 & delete during slow DDL script
    const reuseManifest = path.join(config.dbLocalDir, 'test-p312-reuse-manifest.json');
    const reuseReg = new SandboxRegistry(
      {
        ...concConfig,
        activeManifestPath: reuseManifest,
        limits: { ...concConfig.limits, maxConcurrentSandboxes: 1 },
      },
      concConnMgr,
    );
    try {
      const r1 = await reuseReg.createSandbox('fixture-qlbd-v1');
      await reuseReg.executeSql(r1.sandboxId, r1.sandboxToken, 'CREATE TABLE LEAK_CHECK (x INT);');
      const slowScriptP = reuseReg
        .executeSql(
          r1.sandboxId,
          r1.sandboxToken,
          'SELECT SLEEP(4); CREATE TABLE NEVER_CREATED (y INT);',
          'script',
        )
        .catch((e) => e);
      await new Promise((r) => setTimeout(r, 100));
      const delR1 = await reuseReg.deleteSandbox(r1.sandboxId, r1.sandboxToken);
      expect(delR1.deleted).toBe(true);
      expect((await slowScriptP) as Error).toBeInstanceOf(Error);

      const r2 = await reuseReg.createSandbox('fixture-qlbd-v1');
      const schemaR2 = await reuseReg.getSchema(r2.sandboxId, r2.sandboxToken);
      expect(schemaR2.tables.map((t) => t.name)).not.toContain('LEAK_CHECK');
      expect(schemaR2.tables.map((t) => t.name)).not.toContain('NEVER_CREATED');
    } finally {
      await reuseReg.destroyAllSandboxes();
      fs.rmSync(reuseManifest, { force: true });
    }

    // 4. Real MySQL least-privilege active query + connection termination & quarantine recovery verification
    const slotsFile = JSON.parse(fs.readFileSync(concConfig.slotsFilePath, 'utf8')) as {
      slots: { slotIndex: number; dbName: string; user: string; password: string }[];
    };
    const slot24 = slotsFile.slots[slotsFile.slots.length - 1];
    const orphanConn = await mysql.createConnection({
      host: concConfig.dbHost,
      port: concConfig.dbPort,
      user: slot24.user,
      password: slot24.password,
      database: slot24.dbName,
      ssl: fs.existsSync(concConfig.dbSslCaPath)
        ? { ca: fs.readFileSync(concConfig.dbSslCaPath, 'utf8'), rejectUnauthorized: false }
        : undefined,
    });
    const orphanSleepPromise = orphanConn.query('SELECT SLEEP(10)').catch(() => undefined);
    await new Promise((r) => setTimeout(r, 50));

    const orphanTid = orphanConn.threadId!;
    expect(orphanTid).toBeGreaterThan(0);
    const termCheck = await concConnMgr.verifySlotConnectionsTerminated(
      { dbName: slot24.dbName, user: slot24.user, password: slot24.password },
      [orphanTid],
    );
    expect(termCheck.terminated).toBe(true);
    expect(termCheck.activeThreadIds).toEqual([]);
    await orphanSleepPromise;
    try {
      orphanConn.destroy();
    } catch {
      // already killed on MySQL side
    }

    // Trigger controlled cleanup failure -> quarantine on real MySQL, then recover safely
    const qManifest = path.join(config.dbLocalDir, 'test-p312-quarantine-manifest.json');
    const qConfig: ServerConfig = { ...concConfig, activeManifestPath: qManifest };
    let failRealResetOnce = true;
    const realResetDelegate = new SandboxRegistry(qConfig, concConnMgr);
    const qReg = new SandboxRegistry(qConfig, concConnMgr, {
      resetDatabaseSchema: async (dbName, seed) => {
        if (seed.length === 0 && failRealResetOnce) {
          failRealResetOnce = false;
          throw new Error('Injected transient schema drop error');
        }
        await (realResetDelegate as unknown as {
          resetDatabaseSchema: (db: string, s: string[]) => Promise<void>;
        }).resetDatabaseSchema(dbName, seed);
      },
    });
    try {
      const qSbx = await qReg.createSandbox('fixture-qlbd-v1');
      await expect(qReg.deleteSandbox(qSbx.sandboxId, qSbx.sandboxToken)).rejects.toMatchObject({
        code: 'SANDBOX_QUARANTINED',
      });
      expect(qReg.getQuarantinedCount()).toBe(1);

      const recOut = await qReg.recoverQuarantinedSlots();
      expect(recOut).toEqual({ recovered: 1, stillQuarantined: 0 });
      expect(qReg.getSlotStatesSnapshot()[0].state).toBe('FREE');

      const qSbx2 = await qReg.createSandbox('fixture-qlbd-v1');
      const reusableOut = await qReg.executeSql(qSbx2.sandboxId, qSbx2.sandboxToken, 'SELECT COUNT(*) AS cnt FROM CAULACBO;');
      expect(reusableOut.result.kind).toBe('result_set');
    } finally {
      await qReg.destroyAllSandboxes();
      fs.rmSync(qManifest, { force: true });
    }
  });
});
