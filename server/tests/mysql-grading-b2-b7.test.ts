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

describe('Phase 3.2B — Real MySQL 8.4.11 Result Set Grading Engine (B.2–B.7)', () => {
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
      SQL_RUNNER_PORT: '3101',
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

  it('grades all reference solutions B.2–B.7 as PASS (3/3 test cases)', async () => {
    for (const qId of [
      'lab-ege-b2',
      'lab-ege-b3',
      'lab-ege-b4',
      'lab-ege-b5',
      'lab-ege-b6',
      'lab-ege-b7',
    ]) {
      const sql = refSolutions.get(qId)!;
      const res = await grade(qId, sql);
      expect(res.status, `Expected ${qId} to pass, got: ${res.summaryMessage}`).toBe('correct');
      expect(res.passed).toBe(true);
      expect(res.earnedPoints).toBe(1);
      expect(res.passedTestCases).toBe(3);
      expect(res.totalTestCases).toBe(3);
    }
  });

  it('accepts equivalent solutions (different aliases, LEFT JOIN, DENSE_RANK, GROUP BY)', async () => {
    // B.2 with English alias & different order
    const b2Alt = await grade(
      'lab-ege-b2',
      `SELECT h.MAHP, h.TENHP, h.SOTINCHI, COUNT(DISTINCT d.MASV) AS SoSinhVienDaHoc
       FROM HOCPHAN h LEFT JOIN DIEMHP d ON d.MAHP = h.MAHP
       GROUP BY h.MAHP, h.TENHP, h.SOTINCHI
       ORDER BY h.MAHP DESC`,
    );
    expect(b2Alt.status).toBe('correct');

    // B.4 with LEFT JOIN ... IS NULL
    const b4Alt = await grade(
      'lab-ege-b4',
      `SELECT h.MAHP, h.TENHP FROM HOCPHAN h
       LEFT JOIN DIEMHP d ON d.MAHP = h.MAHP
       WHERE d.MAHP IS NULL`,
    );
    expect(b4Alt.status).toBe('correct');

    // B.5 with CTE + DENSE_RANK()
    const b5Alt = await grade(
      'lab-ege-b5',
      `WITH cnt AS (
         SELECT h.MAHP, h.TENHP, COUNT(DISTINCT d.MASV) AS SoSV
         FROM HOCPHAN h JOIN DIEMHP d ON d.MAHP = h.MAHP
         GROUP BY h.MAHP, h.TENHP
       ), ranked AS (
         SELECT MAHP, TENHP, SoSV, DENSE_RANK() OVER (ORDER BY SoSV DESC) AS rk FROM cnt
       )
       SELECT MAHP, TENHP, SoSV FROM ranked WHERE rk = 1`,
    );
    expect(b5Alt.status).toBe('correct');
  });

  it('rejects common student mistakes across B.2–B.7', async () => {
    // B.2: COUNT(*) instead of COUNT(DISTINCT MASV)
    const b2NoDistinct = await grade(
      'lab-ege-b2',
      `SELECT h.MAHP, h.TENHP, h.SOTINCHI, COUNT(d.MASV) AS SoSV
       FROM HOCPHAN h LEFT JOIN DIEMHP d ON d.MAHP = h.MAHP
       GROUP BY h.MAHP, h.TENHP, h.SOTINCHI`,
    );
    expect(b2NoDistinct.status).toBe('incorrect');
    expect(b2NoDistinct.earnedPoints).toBe(0);

    // B.3: INNER JOIN drops students with 0 courses
    const b3InnerJoin = await grade(
      'lab-ege-b3',
      `SELECT s.MASV, s.TENSV, COUNT(DISTINCT d.MAHP) AS SoHocPhan
       FROM SINHVIEN s JOIN DIEMHP d ON d.MASV = s.MASV
       GROUP BY s.MASV, s.TENSV`,
    );
    expect(b3InnerJoin.status).toBe('incorrect');

    // B.5: LIMIT 1 drops tied courses on tie dataset
    const b5Limit1 = await grade(
      'lab-ege-b5',
      `SELECT h.MAHP, h.TENHP, COUNT(DISTINCT d.MASV) AS SoSV
       FROM HOCPHAN h JOIN DIEMHP d ON d.MAHP = h.MAHP
       GROUP BY h.MAHP, h.TENHP
       ORDER BY SoSV DESC LIMIT 1`,
    );
    expect(b5Limit1.status).toBe('incorrect');

    // B.6: always 0 rows query MUST NOT pass
    const b6ZeroRows = await grade(
      'lab-ege-b6',
      `SELECT MASV, TENSV, KHOA, EMAIL FROM SINHVIEN WHERE 1 = 0`,
    );
    expect(b6ZeroRows.status).toBe('incorrect');
    expect(b6ZeroRows.passedTestCases).toBe(1); // Only passes original dataset (0 rows), fails synthetic!

    // B.6: >= 7 instead of > 7 fails boundary
    const b6Boundary = await grade(
      'lab-ege-b6',
      refSolutions.get('lab-ege-b6')!.replace('d.DIEM <= 7', 'd.DIEM < 7'),
    );
    expect(b6Boundary.status).toBe('incorrect');

    // B.7: always 0 rows query MUST NOT pass
    const b7ZeroRows = await grade(
      'lab-ege-b7',
      `SELECT s.MASV, s.TENSV, s.KHOA, r.DIEM FROM SINHVIEN s JOIN DIEMRL r ON r.MASV = s.MASV WHERE 1 = 0`,
    );
    expect(b7ZeroRows.status).toBe('incorrect');

    // B.7: missing HOCKY = 1 filter
    const b7MissingHk = await grade(
      'lab-ege-b7',
      `SELECT s.MASV, s.TENSV, s.KHOA, r.DIEM
       FROM SINHVIEN s JOIN DIEMRL r ON r.MASV = s.MASV
       WHERE r.NAMHOC = '2023-2024'
         AND r.DIEM < (SELECT AVG(r2.DIEM) FROM DIEMRL r2 WHERE r2.NAMHOC = '2023-2024')`,
    );
    expect(b7MissingHk.status).toBe('incorrect');
  });

  it('returns sql_error on invalid SQL and policy_rejected on DML/DDL/multi-statement', async () => {
    const errRes = await grade('lab-ege-b2', 'SELECT * FROM BANG_KHONG_TON_TAI');
    expect(errRes.status).toBe('sql_error');
    expect(errRes.passed).toBe(false);

    const dmlRes = await grade('lab-ege-b2', "DELETE FROM DIEMHP WHERE MASV = 'SV001'");
    expect(dmlRes.status).toBe('policy_rejected');
    expect(dmlRes.passed).toBe(false);

    const multiRes = await grade('lab-ege-b2', 'SELECT 1; SELECT 2;');
    expect(multiRes.status).toBe('policy_rejected');
    expect(multiRes.passed).toBe(false);
  });

  it('does NOT mutate or depend on the student active practice sandbox', async () => {
    // 1. Create a practice sandbox and delete all DIEMHP rows inside it
    const sbxRes = await apiFetch<CreateSandboxResponse>('/api/v1/sandboxes', {
      method: 'POST',
      body: { datasetId: 'quanlydiem-full' },
    });
    expect(sbxRes.status).toBe(201);
    const sbx = sbxRes.data;

    try {
      const delRes = await apiFetch<ExecuteSqlResponse>(
        `/api/v1/sandboxes/${sbx.sandboxId}/execute`,
        {
          method: 'POST',
          sandboxToken: sbx.sandboxToken,
          body: { sql: 'DELETE FROM DIEMHP;', mode: 'single' },
        },
      );
      expect(delRes.status).toBe(200);
      expect(delRes.data.result.kind).toBe('statement_result');

      // 2. Grade B.2 while practice sandbox is mutated -> B.2 must still PASS on clean grading sandboxes
      const gradeRes = await grade('lab-ege-b2', refSolutions.get('lab-ege-b2')!);
      expect(gradeRes.status).toBe('correct');

      // 3. Verify practice sandbox still has 0 rows in DIEMHP (untouched by grading!)
      const checkRes = await apiFetch<ExecuteSqlResponse>(
        `/api/v1/sandboxes/${sbx.sandboxId}/execute`,
        {
          method: 'POST',
          sandboxToken: sbx.sandboxToken,
          body: { sql: 'SELECT COUNT(*) AS cnt FROM DIEMHP;', mode: 'single' },
        },
      );
      expect(checkRes.data.result.kind).toBe('result_set');
      if (checkRes.data.result.kind === 'result_set') {
        expect(checkRes.data.result.rows[0][0]).toBe('0');
      }
    } finally {
      await apiFetch(`/api/v1/sandboxes/${sbx.sandboxId}`, {
        method: 'DELETE',
        sandboxToken: sbx.sandboxToken,
      });
    }
  });
});
