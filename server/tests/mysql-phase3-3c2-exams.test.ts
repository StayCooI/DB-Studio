import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadServerConfig } from '../src/config.ts';
import { ALL_GRADING_DATASETS_BY_ID } from '../src/datasets/allGradingDatasets.ts';
import { DATASETS_BY_ID } from '../src/datasets/fixtureQlbd.ts';
import { clearGradingQuestionCache, loadGradableQuestionsMap } from '../src/grading/gradingQuestionBank.ts';
import { gradeSqlSubmission } from '../src/grading/gradeSql.ts';
import { MysqlConnectionManager } from '../src/mysql/connectionManager.ts';
import { SandboxRegistry } from '../src/sandbox/sandboxRegistry.ts';

describe('Phase 3.3C.2 — Complete Real SQL Exam Bank (MySQL 8.4.11)', () => {
  const config = loadServerConfig({
    SQL_QUERY_TIMEOUT_MS: '5000',
    SQL_MAX_ROWS: '200',
    SANDBOX_TTL_MS: '180000',
  });
  let connectionManager: MysqlConnectionManager;
  let sandboxRegistry: SandboxRegistry;

  beforeAll(async () => {
    clearGradingQuestionCache();
    connectionManager = new MysqlConnectionManager(config);
    const health = await connectionManager.checkHealth();
    if (!health.available) {
      throw new Error('Isolated MySQL 8.4 is not running');
    }
    sandboxRegistry = new SandboxRegistry(config, connectionManager);
  }, 30000);

  afterAll(async () => {
    await sandboxRegistry.destroyAllSandboxes();
  }, 30000);

  it('initializes and resets all new Phase 3.3C.2 datasets cleanly', async () => {
    const newIds = [
      'ck20202-231-full',
      'ck20202-232-full',
      'ck20211-01-full',
      'ck20211-02-full',
      'qlphico-20212-full',
      'qlduan-20212-full',
      'qlbongda-exam-synthetic',
      'qlkhachhang-full',
      'qlchuyenbay-full',
      'lms-20212-synthetic',
      'bookstore-20212-synthetic',
      'english-20251-synthetic',
      'interview-20252-synthetic',
      'testevent-20252-synthetic',
    ];
    for (const dsId of newIds) {
      const ds = DATASETS_BY_ID[dsId];
      expect(ds, `Missing dataset ${dsId}`).toBeDefined();
      const sbx = await sandboxRegistry.createSandbox(ds.id, ds);
      try {
        const schema = await sandboxRegistry.getSchema(sbx.sandboxId, sbx.sandboxToken);
        expect(schema.tables.length).toBeGreaterThanOrEqual(3);
        await sandboxRegistry.resetSandbox(sbx.sandboxId, sbx.sandboxToken);
      } finally {
        await sandboxRegistry.deleteSandbox(sbx.sandboxId, sbx.sandboxToken);
      }
    }
  }, 60000);

  it('verifies all 146 auto-gradable Phase 3.3C.2 questions pass with their referenceSolution', async () => {
    const map = loadGradableQuestionsMap();
    const prefixes = ['ck20202-', 'ck20211-', 'ck20212-', 'sample-', 'gk20212-', 'gk20251-', 'gk20252-'];
    const targetQuestions = [...map.values()].filter((q) => prefixes.some((p) => q.id.startsWith(p)));
    const autoGradable = targetQuestions.filter((q) => q.testCases.length > 0);
    expect(autoGradable.length).toBe(146);

    for (const q of autoGradable) {
      const res = await gradeSqlSubmission({
        questionId: q.id,
        sql: q.referenceSolution,
        config,
        sandboxRegistry,
      });
      expect(res.passed, `Question ${q.id} failed: ${res.summaryMessage} | ${JSON.stringify(res.testCaseResults)}`).toBe(true);
    }
  }, 180000);

  it('verifies Restaurant B.3 tie handling and rejects LIMIT 1 on edge dataset', async () => {
    const passRes = await gradeSqlSubmission({
      questionId: 'rr-20242-b3',
      sql: `SELECT customer_id, customer_name, phone, birthday
FROM Customer
WHERE MONTH(birthday) = MONTH('2025-06-10')
  AND DAY(birthday) = (
    SELECT MIN(DAY(birthday))
    FROM Customer
    WHERE MONTH(birthday) = MONTH('2025-06-10')
      AND DAY(birthday) >= DAY('2025-06-10')
  );`,
      config,
      sandboxRegistry,
    });
    expect(passRes.passed).toBe(true);

    const limitOneRes = await gradeSqlSubmission({
      questionId: 'rr-20242-b3',
      sql: `SELECT customer_id, customer_name, phone, birthday
FROM Customer
WHERE MONTH(birthday) = MONTH('2025-06-10')
  AND DAY(birthday) >= DAY('2025-06-10')
ORDER BY DAY(birthday) ASC
LIMIT 1;`,
      config,
      sandboxRegistry,
    });
    expect(limitOneRes.passed).toBe(false);
  }, 30000);

  it('rejects common SQL mistakes across new exams', async () => {
    // 1. Wrong relational division (count all instead of distinct)
    const wrongDiv = await gradeSqlSubmission({
      questionId: 'ck20212-pc-b5',
      sql: `SELECT nv.MANV, nv.HOTENNV, nv.NGAYSINH FROM NHANVIEN nv LIMIT 1;`,
      config,
      sandboxRegistry,
    });
    expect(wrongDiv.passed).toBe(false);

    // 2. Wrong CHECK boundary
    const wrongCheck = await gradeSqlSubmission({
      questionId: 'ck20211-02-q2-2',
      sql: `ALTER TABLE SANPHAM ADD CONSTRAINT chk_sp CHECK (DonGia BETWEEN 400 AND 2500);`,
      config,
      sandboxRegistry,
    });
    expect(wrongCheck.passed).toBe(false);

    // 3. Wrong DML (deletes nothing)
    const wrongDel = await gradeSqlSubmission({
      questionId: 'gk20251-eng-b10',
      sql: `DELETE FROM Take WHERE TestID = 9999;`,
      config,
      sandboxRegistry,
    });
    expect(wrongDel.passed).toBe(false);

    // 4. Wrong Trigger (does not block invalid)
    const wrongTrg = await gradeSqlSubmission({
      questionId: 'gk20212-bs-c5',
      sql: `DELIMITER //\nCREATE TRIGGER trg_noop BEFORE INSERT ON OrderDetails FOR EACH ROW BEGIN END //\nDELIMITER ;`,
      config,
      sandboxRegistry,
    });
    expect(wrongTrg.passed).toBe(false);

    // Verify ALL_GRADING_DATASETS_BY_ID has all new datasets
    expect(ALL_GRADING_DATASETS_BY_ID['qlbongda-exam-synthetic']).toBeDefined();
  }, 30000);
});
