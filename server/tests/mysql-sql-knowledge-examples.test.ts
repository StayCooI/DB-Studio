import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadServerConfig } from '../src/config.ts';
import { MysqlConnectionManager } from '../src/mysql/connectionManager.ts';
import { SandboxRegistry } from '../src/sandbox/sandboxRegistry.ts';
import { SQL_PATTERNS, SQL_PATTERNS_BY_ID } from '../../src/lib/sqlExamSets.ts';
import type { SqlDatasetDefinition } from '../src/datasets/fixtureQlbd.ts';
import type { ExecuteSqlResponse, SqlExecutionResult, SqlSingleOutcome } from '../../shared/sqlLabContract.ts';

describe('SQL knowledge examples on isolated MySQL 8.4 sandboxes', () => {
  const config = loadServerConfig({ SQL_QUERY_TIMEOUT_MS: '5000', SANDBOX_TTL_MS: '120000' });
  let registry: SandboxRegistry;

  beforeAll(async () => {
    const manager = new MysqlConnectionManager(config);
    const health = await manager.checkHealth();
    if (!health.available) throw new Error('Isolated MySQL 8.4 is not running');
    registry = new SandboxRegistry(config, manager);
  }, 30000);

  afterAll(async () => registry?.destroyAllSandboxes(), 30000);

  const schema = [
    `CREATE TABLE SINHVIEN (MASV VARCHAR(10) PRIMARY KEY, TENSV VARCHAR(100) NOT NULL, KHOA VARCHAR(20) NOT NULL, EMAIL VARCHAR(120) NULL, NGAYSINH DATE NULL)`,
    `CREATE TABLE HOCPHAN (MAHP VARCHAR(10) PRIMARY KEY, TENHP VARCHAR(100) NOT NULL, SOTINCHI INT NOT NULL)`,
    `CREATE TABLE DIEMHP (MASV VARCHAR(10) NOT NULL, MAHP VARCHAR(10) NOT NULL, LANHOC INT NOT NULL, DIEM DECIMAL(4,2) NULL, HOCKY INT NOT NULL, NAMHOC VARCHAR(20) NOT NULL, PRIMARY KEY (MASV, MAHP, LANHOC), FOREIGN KEY (MASV) REFERENCES SINHVIEN(MASV), FOREIGN KEY (MAHP) REFERENCES HOCPHAN(MAHP))`,
  ];

  async function inSandbox(seedStatements: string[], action: (sandbox: { sandboxId: string; sandboxToken: string }) => Promise<void>) {
    const dataset: SqlDatasetDefinition = {
      id: 'sql-knowledge-examples',
      name: 'SQL knowledge example verification',
      description: 'Temporary isolated schema for SQL lesson examples.',
      isTestFixture: true,
      seedStatements,
    };
    const sandbox = await registry.createSandbox(dataset.id, dataset);
    try {
      await action(sandbox);
    } finally {
      await registry.deleteSandbox(sandbox.sandboxId, sandbox.sandboxToken);
    }
  }

  async function execute(sandbox: { sandboxId: string; sandboxToken: string }, sql: string, mode: 'single' | 'script' = 'single'): Promise<SqlExecutionResult> {
    const response: ExecuteSqlResponse = await registry.executeSql(sandbox.sandboxId, sandbox.sandboxToken, sql, mode);
    return response.result;
  }

  function completedStatements(result: SqlExecutionResult): SqlSingleOutcome[] {
    if (result.kind === 'script_result') {
      expect(result.status).toBe('completed');
      return result.statements;
    }
    return [result];
  }

  it('has 38 patterns all with non-empty templates and runnable exampleSql', () => {
    expect(SQL_PATTERNS).toHaveLength(38);
    for (const pat of SQL_PATTERNS) {
      expect(pat.template.trim().length, `${pat.id} missing template`).toBeGreaterThan(5);
      expect((pat.exampleSql ?? '').trim().length, `${pat.id} missing exampleSql`).toBeGreaterThan(5);
    }
  });

  it('runs the grouped percentage example and preserves NULL for a group with no rows', async () => {
    await inSandbox([
      ...schema,
      `INSERT INTO SINHVIEN VALUES ('SV001','Nguyễn Thị Linh','K64',NULL,'2001-03-15'), ('SV002','Lê Thị Hạnh','K63',NULL,'2000-05-05')`,
      `INSERT INTO HOCPHAN VALUES ('HP001','Đại số',3), ('HP002','Giải tích 1',3)`,
      `INSERT INTO DIEMHP VALUES ('SV001','HP001',1,8.50,1,'2024-2025'), ('SV001','HP002',1,4.00,1,'2024-2025')`,
    ], async (sandbox) => {
      const result = await execute(sandbox, SQL_PATTERNS_BY_ID['conditional-aggregation'].exampleSql!, 'single');
      expect(result.kind).toBe('result_set');
      if (result.kind !== 'result_set') return;
      expect(result.rows).toHaveLength(2);
      expect(result.rows.find((row) => row[0] === 'SV001')).toEqual(['SV001', '2', '1', '50.00']);
      expect(result.rows.find((row) => row[0] === 'SV002')).toEqual(['SV002', '0', '0', null]);
    });
  }, 30000);

  it('runs the UPDATE JOIN example without reading the target table in a subquery', async () => {
    await inSandbox([
      ...schema,
      `INSERT INTO SINHVIEN VALUES ('SV001','Nguyễn Thị Linh','K64',NULL,'2001-03-15')`,
      `INSERT INTO HOCPHAN VALUES ('HP001','Đại số',3)`,
      `INSERT INTO DIEMHP VALUES ('SV001','HP001',1,NULL,1,'2024-2025')`,
    ], async (sandbox) => {
      const result = await execute(sandbox, SQL_PATTERNS_BY_ID['update-join'].exampleSql!, 'single');
      expect(result.kind).toBe('statement_result');
      const check = await execute(sandbox, `SELECT DIEM FROM DIEMHP WHERE MASV = 'SV001'`);
      expect(check.kind).toBe('result_set');
      if (check.kind === 'result_set') expect(check.rows).toEqual([['0.00']]);
    });
  }, 30000);

  it('runs the IN, OUT and INOUT procedure example and returns both values', async () => {
    await inSandbox([], async (sandbox) => {
      const result = await execute(sandbox, SQL_PATTERNS_BY_ID['procedure-out-inout'].exampleSql!, 'script');
      const statements = completedStatements(result);
      expect(statements.some((statement) => statement.kind === 'execution_error')).toBe(false);
      const output = statements.find((statement) => statement.kind === 'result_set');
      expect(output?.kind).toBe('result_set');
      if (output?.kind === 'result_set') expect(output.rows).toEqual([['9', '5']]);
    });
  }, 30000);

  it('creates the trigger and rejects an out-of-range score', async () => {
    await inSandbox([
      ...schema,
      `INSERT INTO SINHVIEN VALUES ('SV001','Nguyễn Thị Linh','K64',NULL,'2001-03-15')`,
      `INSERT INTO HOCPHAN VALUES ('HP001','Đại số',3)`,
    ], async (sandbox) => {
      const created = await execute(sandbox, SQL_PATTERNS_BY_ID['create-trigger'].exampleSql!, 'script');
      expect(completedStatements(created).some((statement) => statement.kind === 'execution_error')).toBe(false);
      const rejected = await execute(sandbox, `INSERT INTO DIEMHP VALUES ('SV001','HP001',1,11,1,'2024-2025')`);
      expect(rejected.kind).toBe('execution_error');
      if (rejected.kind === 'execution_error') expect(rejected.sqlState).toBe('45000');
    });
  }, 30000);

  it('executes core SELECT/JOIN/GROUP BY/Subquery/Division/CTE/UNION/DELETE/VIEW/Procedure/CHECK SQL pattern examples accurately on MySQL 8.4', async () => {
    await inSandbox([
      ...schema,
      `INSERT INTO SINHVIEN VALUES
        ('SV001','Nguyễn Thị Linh','K64',NULL,'2001-03-15'),
        ('SV002','Lê Thị Hạnh','K63','lth@gmail.com','2000-05-05'),
        ('SV003','Trần Văn Bình','K64','tvb@gmail.com','2001-06-20')`,
      `INSERT INTO HOCPHAN VALUES ('HP001','Đại số',3), ('HP002','Giải tích 1',3), ('HP003','Giải tích 2',2)`,
      `INSERT INTO DIEMHP VALUES
        ('SV001','HP001',1,8.50,1,'2024-2025'),
        ('SV001','HP003',1,7.00,1,'2024-2025'),
        ('SV002','HP001',1,5.50,1,'2024-2025'),
        ('SV002','HP001',2,4.00,2,'2024-2025')`,
    ], async (sandbox) => {
      const topN = await execute(sandbox, SQL_PATTERNS_BY_ID['top-n-ties'].exampleSql!, 'single');
      expect(topN.kind).toBe('result_set');
      if (topN.kind === 'result_set') expect(topN.rows).toEqual([['SV001', '15.50']]);

      const div = await execute(sandbox, SQL_PATTERNS_BY_ID['relational-division'].exampleSql!, 'single');
      expect(div.kind).toBe('result_set');
      if (div.kind === 'result_set') expect(div.rows).toEqual([['SV001', 'Nguyễn Thị Linh']]);

      const leftJoinNull = await execute(sandbox, SQL_PATTERNS_BY_ID['left-join-null'].exampleSql!, 'single');
      expect(leftJoinNull.kind).toBe('result_set');
      if (leftJoinNull.kind === 'result_set') {
        expect(leftJoinNull.rows).toEqual([['SV003', 'Trần Văn Bình']]);
      }

      const selfJoin = await execute(sandbox, SQL_PATTERNS_BY_ID['self-join'].exampleSql!, 'single');
      expect(selfJoin.kind).toBe('result_set');
      if (selfJoin.kind === 'result_set') expect(selfJoin.rows).toEqual([['SV001', 'SV003', 'K64']]);

      const logical = await execute(sandbox, SQL_PATTERNS_BY_ID['logical-operators'].exampleSql!, 'single');
      expect(logical.kind).toBe('result_set');
      if (logical.kind === 'result_set') expect(logical.rows).toEqual([['SV001', 'Nguyễn Thị Linh']]);

      const viewExec = await execute(sandbox, SQL_PATTERNS_BY_ID['create-view'].exampleSql!, 'script');
      const viewStmts = completedStatements(viewExec);
      const viewOut = viewStmts.find((s) => s.kind === 'result_set');
      expect(viewOut?.kind).toBe('result_set');
      if (viewOut?.kind === 'result_set') expect(viewOut.rows).toHaveLength(2);

      const procFlow = await execute(sandbox, SQL_PATTERNS_BY_ID['procedure-control-flow'].exampleSql!, 'script');
      const flowOut = completedStatements(procFlow).find((s) => s.kind === 'result_set');
      expect(flowOut?.kind).toBe('result_set');
      if (flowOut?.kind === 'result_set') expect(flowOut.rows).toEqual([['6']]);

      const procVar = await execute(sandbox, SQL_PATTERNS_BY_ID['procedure-variables'].exampleSql!, 'script');
      const varOut = completedStatements(procVar).find((s) => s.kind === 'result_set');
      expect(varOut?.kind).toBe('result_set');
      if (varOut?.kind === 'result_set') expect(varOut.rows).toEqual([['5']]);

      const delSub = await execute(sandbox, SQL_PATTERNS_BY_ID['delete-subquery'].exampleSql!, 'single');
      expect(delSub.kind).toBe('statement_result');
      const checkDel = await execute(sandbox, `SELECT LANHOC FROM DIEMHP WHERE MASV = 'SV002'`);
      expect(checkDel.kind).toBe('result_set');
      if (checkDel.kind === 'result_set') expect(checkDel.rows).toEqual([[2]]);
    });

    await inSandbox([
      `CREATE TABLE PHIEUMUON (ID INT PRIMARY KEY, NGAYMUON DATE NOT NULL, NGAYHENTRA DATE NOT NULL)`,
      `CREATE TABLE LICHTHI (NGAYGIO DATETIME NOT NULL)`,
      `INSERT INTO LICHTHI VALUES ('2025-06-10 09:00:00'), ('2025-06-11 00:00:00')`,
      `CREATE TABLE DatBan (Ngay DATE, BatDau TIME, KetThuc TIME, TrangThai VARCHAR(20))`,
      `INSERT INTO DatBan VALUES ('2025-06-10', '09:00:00', '10:00:00', 'booked')`,
    ], async (sandbox) => {
      const chk = await execute(sandbox, SQL_PATTERNS_BY_ID['business-rule-check'].exampleSql!, 'single');
      expect(chk.kind).toBe('statement_result');
      const badInsert = await execute(sandbox, `INSERT INTO PHIEUMUON VALUES (1, '2025-06-10', '2025-06-09')`);
      expect(badInsert.kind).toBe('execution_error');

      const dt = await execute(sandbox, SQL_PATTERNS_BY_ID['date-functions'].exampleSql!, 'single');
      expect(dt.kind).toBe('result_set');
      if (dt.kind === 'result_set') expect(dt.rows).toHaveLength(1);

      const ov = await execute(sandbox, SQL_PATTERNS_BY_ID['time-overlap'].exampleSql!, 'single');
      expect(ov.kind).toBe('result_set');
      if (ov.kind === 'result_set') expect(ov.rows).toEqual([['1']]);
    });
  }, 30000);
});
