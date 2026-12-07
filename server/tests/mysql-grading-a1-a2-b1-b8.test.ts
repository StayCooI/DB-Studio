import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  CreateSandboxResponse,
  ExecuteSqlResponse,
  GradeSqlResponse,
  SessionResponse,
} from '../../shared/sqlLabContract.ts';
import examGradeEasy from '../../data/sql/exam-grade-easy.json';
import { loadServerConfig, type ServerConfig } from '../src/config.ts';
import { buildSqlRunnerApp } from '../src/http/app.ts';
import { MysqlConnectionManager } from '../src/mysql/connectionManager.ts';
import { SandboxRegistry } from '../src/sandbox/sandboxRegistry.ts';

describe('Phase 3.2C — Real MySQL 8.4.11 Schema, State & Behavior Grading (A.1, A.2, B.1, B.8)', () => {
  let config: ServerConfig;
  let connectionManager: MysqlConnectionManager;
  let sandboxRegistry: SandboxRegistry;
  let app: ReturnType<typeof buildSqlRunnerApp>;
  let baseUrl: string;
  let sessionToken: string;

  const refSolutions = new Map<string, string>(
    (examGradeEasy as { id: string; referenceSolution: string }[]).map((q) => [
      q.id,
      q.referenceSolution,
    ]),
  );

  async function apiFetch<T>(
    routePath: string,
    opts: { method?: string; body?: unknown; sandboxToken?: string } = {},
  ): Promise<{ status: number; data: T }> {
    const res = await fetch(`${baseUrl}${routePath}`, {
      method: opts.method ?? 'GET',
      headers: {
        Origin: 'http://127.0.0.1:5174',
        'X-DBStudio-Session': sessionToken,
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(opts.sandboxToken ? { 'X-Sandbox-Token': opts.sandboxToken } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, data: text ? (JSON.parse(text) as T) : ({} as T) };
  }

  async function grade(questionId: string, sql: string): Promise<GradeSqlResponse> {
    const res = await apiFetch<GradeSqlResponse>('/api/v1/sql/grade', {
      method: 'POST',
      body: { questionId, sql },
    });
    expect(res.status).toBe(200);
    return res.data;
  }

  beforeAll(async () => {
    config = loadServerConfig({
      SQL_RUNNER_PORT: '3102',
      SQL_QUERY_TIMEOUT_MS: '2000',
      SQL_MAX_ROWS: '200',
      SANDBOX_TTL_MS: '60000',
    });

    connectionManager = new MysqlConnectionManager(config);
    const health = await connectionManager.checkHealth();
    if (!health.available) {
      throw new Error(
        `Isolated MySQL 8.4 is not running on ${config.dbHost}:${config.dbPort}. Start it with: npm run mysql:start`,
      );
    }

    sandboxRegistry = new SandboxRegistry(config, connectionManager);
    app = buildSqlRunnerApp({ config, connectionManager, sandboxRegistry });
    baseUrl = await app.listen({ host: config.httpHost, port: 0 });

    const sessRes = await fetch(`${baseUrl}/api/v1/session`, {
      method: 'POST',
      headers: {
        Origin: 'http://127.0.0.1:5174',
        'Content-Type': 'application/json',
        'X-DBStudio-Client': 'db-studio-web',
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

  it('A.1 (schema): passes reference & equivalent DDL, rejects missing table, wrong composite PK, and inline REFERENCES', async () => {
    const refRes = await grade('lab-ege-a1', refSolutions.get('lab-ege-a1')!);
    expect(refRes.gradingMode).toBe('schema');
    expect(refRes.status).toBe('correct');
    expect(refRes.passed).toBe(true);
    expect(refRes.earnedPoints).toBe(1);
    expect(refRes.passedTestCases).toBe(3);
    expect(refRes.summaryMessage).toContain('ER Diagram');

    // Equivalent DDL: different VARCHAR lengths, inline PK, FLOAT, unnamed FKs
    const equivalentDdl = `
      CREATE TABLE HOCPHAN (
        MAHP CHAR(8) PRIMARY KEY,
        TENHP VARCHAR(150) NOT NULL,
        SOTINCHI SMALLINT NOT NULL
      );
      CREATE TABLE SINHVIEN (
        MASV VARCHAR(20) PRIMARY KEY,
        TENSV VARCHAR(80) NOT NULL,
        KHOA VARCHAR(10) NOT NULL,
        EMAIL VARCHAR(200),
        NGAYSINH DATE
      );
      CREATE TABLE DIEMHP (
        MASV VARCHAR(20) NOT NULL,
        MAHP CHAR(8) NOT NULL,
        LANHOC TINYINT NOT NULL,
        DIEM FLOAT NOT NULL,
        HOCKY TINYINT NOT NULL,
        NAMHOC VARCHAR(15) NOT NULL,
        PRIMARY KEY (MASV, MAHP, LANHOC),
        FOREIGN KEY (MASV) REFERENCES SINHVIEN(MASV),
        FOREIGN KEY (MAHP) REFERENCES HOCPHAN(MAHP)
      );
      CREATE TABLE DIEMRL (
        MASV VARCHAR(20) NOT NULL,
        HOCKY TINYINT NOT NULL,
        NAMHOC VARCHAR(15) NOT NULL,
        DIEM INT NOT NULL,
        PRIMARY KEY (MASV, HOCKY, NAMHOC),
        FOREIGN KEY (MASV) REFERENCES SINHVIEN(MASV)
      );
    `;
    const eqRes = await grade('lab-ege-a1', equivalentDdl);
    expect(eqRes.status).toBe('correct');
    expect(eqRes.passed).toBe(true);

    // Wrong composite PK (missing LANHOC)
    const badPk = equivalentDdl.replace('PRIMARY KEY (MASV, MAHP, LANHOC)', 'PRIMARY KEY (MASV, MAHP)');
    const badPkRes = await grade('lab-ege-a1', badPk);
    expect(badPkRes.status).toBe('incorrect');
    expect(badPkRes.testCaseResults.find((t) => t.testCaseId === 'tc-a1-primary-keys')?.passed).toBe(false);

    // Inline REFERENCES (silently ignored by MySQL InnoDB!)
    const inlineRefDdl = `
      CREATE TABLE HOCPHAN (MAHP VARCHAR(10) PRIMARY KEY, TENHP VARCHAR(100), SOTINCHI INT);
      CREATE TABLE SINHVIEN (MASV VARCHAR(10) PRIMARY KEY, TENSV VARCHAR(100), KHOA VARCHAR(20), EMAIL VARCHAR(100), NGAYSINH DATE);
      CREATE TABLE DIEMHP (
        MASV VARCHAR(10) REFERENCES SINHVIEN(MASV),
        MAHP VARCHAR(10) REFERENCES HOCPHAN(MAHP),
        LANHOC INT,
        DIEM DECIMAL(4,2),
        HOCKY INT,
        NAMHOC VARCHAR(20),
        PRIMARY KEY (MASV, MAHP, LANHOC)
      );
      CREATE TABLE DIEMRL (
        MASV VARCHAR(10) REFERENCES SINHVIEN(MASV),
        HOCKY INT,
        NAMHOC VARCHAR(20),
        DIEM INT,
        PRIMARY KEY (MASV, HOCKY, NAMHOC)
      );
    `;
    const inlineRes = await grade('lab-ege-a1', inlineRefDdl);
    expect(inlineRes.status).toBe('incorrect');
    expect(inlineRes.testCaseResults.find((t) => t.testCaseId === 'tc-a1-foreign-keys')?.passed).toBe(false);
  });

  it('A.2 (state): passes reference (29 rows) AND minimal 1-row-per-table, rejects missing table data & FK errors', async () => {
    const refRes = await grade('lab-ege-a2', refSolutions.get('lab-ege-a2')!);
    expect(refRes.gradingMode).toBe('state');
    expect(refRes.status).toBe('correct');
    expect(refRes.passed).toBe(true);

    // Minimal valid: 1 row per table with custom values
    const minimalSql = `
      INSERT INTO HOCPHAN (MAHP, TENHP, SOTINCHI) VALUES ('M01', 'CSDL', 3);
      INSERT INTO SINHVIEN (MASV, TENSV, KHOA, EMAIL, NGAYSINH) VALUES ('S01', 'Nguyen Van A', 'K66', 'a@hust.edu.vn', '2003-01-01');
      INSERT INTO DIEMHP (MASV, MAHP, LANHOC, DIEM, HOCKY, NAMHOC) VALUES ('S01', 'M01', 1, 8.5, 1, '2024-2025');
      INSERT INTO DIEMRL (MASV, HOCKY, NAMHOC, DIEM) VALUES ('S01', 1, '2024-2025', 85);
    `;
    const minRes = await grade('lab-ege-a2', minimalSql);
    expect(minRes.status).toBe('correct');
    expect(minRes.passed).toBe(true);
    expect(minRes.earnedPoints).toBe(1);

    // Missing DIEMRL data
    const missingDiemrl = `
      INSERT INTO HOCPHAN (MAHP, TENHP, SOTINCHI) VALUES ('M01', 'CSDL', 3);
      INSERT INTO SINHVIEN (MASV, TENSV, KHOA, EMAIL, NGAYSINH) VALUES ('S01', 'Nguyen Van A', 'K66', 'a@hust.edu.vn', '2003-01-01');
      INSERT INTO DIEMHP (MASV, MAHP, LANHOC, DIEM, HOCKY, NAMHOC) VALUES ('S01', 'M01', 1, 8.5, 1, '2024-2025');
    `;
    const missingRes = await grade('lab-ege-a2', missingDiemrl);
    expect(missingRes.status).toBe('incorrect');
    expect(missingRes.summaryMessage).toContain('DIEMRL');

    // Child before parent -> sql_error
    const wrongOrder = `
      INSERT INTO DIEMRL (MASV, HOCKY, NAMHOC, DIEM) VALUES ('S01', 1, '2024-2025', 85);
    `;
    const errRes = await grade('lab-ege-a2', wrongOrder);
    expect(errRes.status).toBe('sql_error');
  });

  it('B.1 (schema CHECK): passes reference & unnamed equivalent CHECK, rejects strict bounds, one-sided bounds, and table drop', async () => {
    const refRes = await grade('lab-ege-b1', refSolutions.get('lab-ege-b1')!);
    expect(refRes.gradingMode).toBe('schema');
    expect(refRes.status).toBe('correct');
    expect(refRes.passed).toBe(true);
    expect(refRes.passedTestCases).toBe(3);

    // Equivalent unnamed CHECK
    const eqCheck = `ALTER TABLE DIEMRL ADD CHECK (DIEM >= 0 AND DIEM <= 100);`;
    const eqRes = await grade('lab-ege-b1', eqCheck);
    expect(eqRes.status).toBe('correct');
    expect(eqRes.passed).toBe(true);

    // Strict bounds (rejects 0 and 100)
    const strictCheck = `ALTER TABLE DIEMRL ADD CONSTRAINT c_strict CHECK (DIEM > 0 AND DIEM < 100);`;
    const strictRes = await grade('lab-ege-b1', strictCheck);
    expect(strictRes.status).toBe('incorrect');
    expect(strictRes.testCaseResults.find((t) => t.testCaseId === 'tc-b1-boundary-valid')?.passed).toBe(false);

    // Lower bound only (allows 101)
    const halfCheck = `ALTER TABLE DIEMRL ADD CONSTRAINT c_half CHECK (DIEM >= 0);`;
    const halfRes = await grade('lab-ege-b1', halfCheck);
    expect(halfRes.status).toBe('incorrect');
    expect(halfRes.testCaseResults.find((t) => t.testCaseId === 'tc-b1-boundary-invalid')?.passed).toBe(false);

    // Cheat attempt: drop & recreate DIEMRL without data
    const cheatDrop = `
      DROP TABLE DIEMRL;
      CREATE TABLE DIEMRL (
        MASV VARCHAR(10) NOT NULL,
        HOCKY INT NOT NULL,
        NAMHOC VARCHAR(20) NOT NULL,
        DIEM INT NOT NULL,
        PRIMARY KEY (MASV, HOCKY, NAMHOC),
        FOREIGN KEY (MASV) REFERENCES SINHVIEN(MASV),
        CHECK (DIEM BETWEEN 0 AND 100)
      );
    `;
    const cheatRes = await grade('lab-ege-b1', cheatDrop);
    expect(cheatRes.status).toBe('incorrect');
    expect(cheatRes.testCaseResults.find((t) => t.testCaseId === 'tc-b1-metadata')?.passed).toBe(false);
  });

  it('B.8 (behavior): accepts both total > 2 and retakes > 2 with any proc name, rejects missing DISTINCT and wrong GROUP BY', async () => {
    const refRes = await grade('lab-ege-b8', refSolutions.get('lab-ege-b8')!);
    expect(refRes.gradingMode).toBe('behavior');
    expect(refRes.status).toBe('correct');
    expect(refRes.passed).toBe(true);
    expect(refRes.summaryMessage).toContain('>= 3 lần');

    // Different procedure name + retakes > 2 (COUNT(*) > 3) + no trailing CALL
    const retakesProc = `
      DELIMITER //
      CREATE PROCEDURE sp_CustomHocLai()
      BEGIN
        SELECT DISTINCT s.MASV, s.TENSV, s.KHOA
        FROM SINHVIEN s
        JOIN DIEMHP d ON d.MASV = s.MASV
        GROUP BY s.MASV, s.TENSV, s.KHOA, d.MAHP
        HAVING COUNT(*) - 1 > 2;
      END //
      DELIMITER ;
    `;
    const retakesRes = await grade('lab-ege-b8', retakesProc);
    expect(retakesRes.status).toBe('correct');
    expect(retakesRes.passed).toBe(true);
    expect(retakesRes.summaryMessage).toContain('>= 4 lần');

    // Missing DISTINCT (SV006 appears twice on quanlydiem-grade-b8-v1)
    const noDistinctProc = `
      DELIMITER //
      CREATE PROCEDURE sp_NoDistinct()
      BEGIN
        SELECT s.MASV, s.TENSV, s.KHOA
        FROM SINHVIEN s
        JOIN DIEMHP d ON d.MASV = s.MASV
        GROUP BY s.MASV, s.TENSV, s.KHOA, d.MAHP
        HAVING COUNT(*) > 2;
      END //
      DELIMITER ;
    `;
    const noDistinctRes = await grade('lab-ege-b8', noDistinctProc);
    expect(noDistinctRes.status).toBe('incorrect');

    // Wrong GROUP BY (omits MAHP -> falsely includes SV005 with 2+2+1=5 rows)
    const wrongGroupProc = `
      DELIMITER //
      CREATE PROCEDURE sp_WrongGroup()
      BEGIN
        SELECT s.MASV, s.TENSV, s.KHOA
        FROM SINHVIEN s
        JOIN DIEMHP d ON d.MASV = s.MASV
        GROUP BY s.MASV, s.TENSV, s.KHOA
        HAVING COUNT(*) > 2;
      END //
      DELIMITER ;
    `;
    const wrongGroupRes = await grade('lab-ege-b8', wrongGroupProc);
    expect(wrongGroupRes.status).toBe('incorrect');
  });

  it('does NOT mutate an active student practice sandbox when grading A.1, A.2, B.1, B.8', async () => {
    const createRes = await apiFetch<CreateSandboxResponse>('/api/v1/sandboxes', {
      method: 'POST',
      body: { datasetId: 'quanlydiem-schema-only' },
    });
    expect(createRes.status).toBe(201);
    const sbx = createRes.data;

    await grade('lab-ege-a1', refSolutions.get('lab-ege-a1')!);
    await grade('lab-ege-a2', refSolutions.get('lab-ege-a2')!);
    await grade('lab-ege-b1', refSolutions.get('lab-ege-b1')!);
    await grade('lab-ege-b8', refSolutions.get('lab-ege-b8')!);

    const checkRes = await apiFetch<ExecuteSqlResponse>(
      `/api/v1/sandboxes/${sbx.sandboxId}/execute`,
      {
        method: 'POST',
        sandboxToken: sbx.sandboxToken,
        body: { sql: 'SELECT COUNT(*) AS cnt FROM HOCPHAN', mode: 'single' },
      },
    );
    expect(checkRes.status).toBe(200);
    expect(checkRes.data.result.kind).toBe('result_set');
    if (checkRes.data.result.kind === 'result_set') {
      expect(Number(checkRes.data.result.rows[0]?.[0])).toBe(0);
    }

    await apiFetch(`/api/v1/sandboxes/${sbx.sandboxId}`, {
      method: 'DELETE',
      sandboxToken: sbx.sandboxToken,
    });
  });
});
