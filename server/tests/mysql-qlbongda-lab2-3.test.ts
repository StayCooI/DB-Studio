import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadServerConfig } from '../src/config.ts';
import { DATASETS_BY_ID } from '../src/datasets/fixtureQlbd.ts';
import { QLBONGDA_FULL_V1 } from '../src/datasets/qlBongDaFull.ts';
import { gradeSqlSubmission } from '../src/grading/gradeSql.ts';
import {
  clearGradingQuestionCache,
  loadGradableQuestionsMap,
} from '../src/grading/gradingQuestionBank.ts';
import { MysqlConnectionManager } from '../src/mysql/connectionManager.ts';
import { SandboxRegistry } from '../src/sandbox/sandboxRegistry.ts';

describe('Phase 3.3A — QLBongDa Dataset, 29 Verified Questions & 3.2C Backlog', () => {
  const config = loadServerConfig({
    SQL_QUERY_TIMEOUT_MS: '2000',
    SQL_MAX_ROWS: '200',
    SANDBOX_TTL_MS: '60000',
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
  });

  afterAll(async () => {
    if (sandboxRegistry) {
      sandboxRegistry.stopExpirySweep();
      await sandboxRegistry.destroyAllSandboxes();
    }
  });

  it('initializes and resets qlbongda-full-v1 with exact 9 tables and 74 rows', async () => {
    const sbx = await sandboxRegistry.createSandbox('qlbongda-full-v1', QLBONGDA_FULL_V1);
    try {
      const expectedCounts: Record<string, number> = {
        QUOCGIA: 7,
        TINH: 6,
        SANVD: 6,
        CAULACBO: 6,
        CAUTHU: 9,
        HUANLUYENVIEN: 6,
        HLV_CLB: 6,
        TRANDAU: 8,
        BANGXH: 20,
      };
      let total = 0;
      for (const [table, expected] of Object.entries(expectedCounts)) {
        const res = await sandboxRegistry.executeSql(
          sbx.sandboxId,
          sbx.sandboxToken,
          `SELECT COUNT(*) AS cnt FROM ${table}`,
          'single',
        );
        expect(res.result.kind).toBe('result_set');
        if (res.result.kind === 'result_set') {
          const cnt = Number(res.result.rows[0][0]);
          expect(cnt).toBe(expected);
          total += cnt;
        }
      }
      expect(total).toBe(74);

      // Mutate and reset
      await sandboxRegistry.executeSql(
        sbx.sandboxId,
        sbx.sandboxToken,
        `INSERT INTO TINH (MATINH, TENTINH) VALUES ('HN', 'Hà Nội')`,
        'single',
      );
      await sandboxRegistry.resetSandbox(sbx.sandboxId, sbx.sandboxToken);
      const afterReset = await sandboxRegistry.executeSql(
        sbx.sandboxId,
        sbx.sandboxToken,
        `SELECT COUNT(*) AS cnt FROM TINH`,
        'single',
      );
      expect(afterReset.result.kind).toBe('result_set');
      if (afterReset.result.kind === 'result_set') {
        expect(Number(afterReset.result.rows[0][0])).toBe(6);
      }
    } finally {
      await sandboxRegistry.deleteSandbox(sbx.sandboxId, sbx.sandboxToken);
    }
  });

  it('grades all 29 verified QLBongDa reference solutions as correct', async () => {
    const map = loadGradableQuestionsMap();
    const qlbdQuestions = [...map.values()].filter(
      (q) => q.id.startsWith('lab2-') || q.id.startsWith('lab3-a-') || q.id.startsWith('lab3-b-'),
    );
    expect(qlbdQuestions).toHaveLength(29);
    expect(map.has('lab2-b-2')).toBe(false); // pending

    for (const q of qlbdQuestions) {
      const res = await gradeSqlSubmission({
        questionId: q.id,
        sql: q.referenceSolution,
        config,
        sandboxRegistry,
      });
      expect(res.passed, `Expected ${q.id} to pass, got: ${res.summaryMessage}`).toBe(true);
      expect(res.status).toBe('correct');
    }
  }, 60000);

  it('catches common student mistakes across Lab 2 and Lab 3', async () => {
    // 2.b.5 LIMIT 1 fails tie on edge dataset
    const b5Limit = await gradeSqlSubmission({
      questionId: 'lab2-b-5',
      sql: `SELECT clb.TENCLB, t.TENTINH FROM CAULACBO clb JOIN TINH t ON clb.MATINH = t.MATINH JOIN BANGXH bxh ON clb.MACLB = bxh.MACLB WHERE bxh.VONG = 3 AND bxh.NAM = 2009 ORDER BY bxh.HANG ASC LIMIT 1`,
      config,
      sandboxRegistry,
    });
    expect(b5Limit.passed).toBe(false);

    // 3.a.1 missing parentheses around OR
    const a1Parens = await gradeSqlSubmission({
      questionId: 'lab3-a-1',
      sql: `SELECT td.NGAYTD, clb1.TENCLB AS TENCLB1, clb2.TENCLB AS TENCLB2, td.KETQUA FROM TRANDAU td JOIN CAULACBO clb1 ON td.MACLB1 = clb1.MACLB JOIN CAULACBO clb2 ON td.MACLB2 = clb2.MACLB WHERE MONTH(td.NGAYTD) = 3 AND td.MASAN = clb1.MASAN AND SUBSTRING_INDEX(td.KETQUA, '-', -1) = '0' OR td.MASAN = clb2.MASAN AND SUBSTRING_INDEX(td.KETQUA, '-', 1) = '0'`,
      config,
      sandboxRegistry,
    });
    expect(a1Parens.passed).toBe(false);

    // 3.a.2 %Công% matches given name 'Nguyễn Minh Công'
    const a2Wildcard = await gradeSqlSubmission({
      questionId: 'lab3-a-2',
      sql: `SELECT MACT, HOTEN, NGAYSINH FROM CAUTHU WHERE HOTEN LIKE '%Công%'`,
      config,
      sandboxRegistry,
    });
    expect(a2Wildcard.passed).toBe(false);

    // 3.a.6 single-char SUBSTRING breaks on '12-2'
    const a6Substr = await gradeSqlSubmission({
      questionId: 'lab3-a-6',
      sql: `SELECT clb.TENCLB, t.TENTINH FROM CAULACBO clb JOIN TINH t ON clb.MATINH = t.MATINH JOIN BANGXH bxh ON clb.MACLB = bxh.MACLB WHERE bxh.NAM = 2009 AND bxh.VONG = 3 AND SUBSTRING(bxh.HIEUSO, 1, 1) = (SELECT MAX(SUBSTRING(HIEUSO, 1, 1)) FROM BANGXH WHERE NAM = 2009 AND VONG = 3)`,
      config,
      sandboxRegistry,
    });
    expect(a6Substr.passed).toBe(false);

    // 3.b.5 using home+away instead of home-only
    const b5HomeAway = await gradeSqlSubmission({
      questionId: 'lab3-b-5',
      sql: loadGradableQuestionsMap().get('lab3-b-4')!.referenceSolution,
      config,
      sandboxRegistry,
    });
    expect(b5HomeAway.passed).toBe(false);
  }, 30000);

  it('enforces Phase 3.2C backlog fixes (B.1 content integrity & A.2 column integrity)', async () => {
    // B.1: add CHECK but tamper with a row in HOCPHAN -> must fail
    const b1Tampered = await gradeSqlSubmission({
      questionId: 'lab-ege-b1',
      sql: `
        ALTER TABLE DIEMRL ADD CONSTRAINT chk_diemrl CHECK (DIEM BETWEEN 0 AND 100);
        UPDATE HOCPHAN SET TENHP = 'Tampered' WHERE MAHP = 'HP001';
      `,
      config,
      sandboxRegistry,
    });
    expect(b1Tampered.passed).toBe(false);

    // A.2: insert rows into all 4 tables, but drop non-PK/FK column SOTINCHI -> must fail
    const a2DroppedCol = await gradeSqlSubmission({
      questionId: 'lab-ege-a2',
      sql: `
        INSERT INTO HOCPHAN VALUES ('HP1', 'Mon 1', 3);
        INSERT INTO SINHVIEN VALUES ('SV1', 'Sinh Vien 1', 'K65', NULL, NULL);
        INSERT INTO DIEMHP VALUES ('SV1', 'HP1', 1, 8.00, 1, '2024-2025');
        INSERT INTO DIEMRL VALUES ('SV1', 1, '2024-2025', 80);
        ALTER TABLE HOCPHAN DROP COLUMN SOTINCHI;
      `,
      config,
      sandboxRegistry,
    });
    expect(a2DroppedCol.passed).toBe(false);
    expect(DATASETS_BY_ID['qlbongda-full-v1']).toBeDefined();
  }, 20000);

  it('throws explicitly on invalid testCaseId instead of silently ignoring', () => {
    const tmpJson = path.join(os.tmpdir(), `invalid-tc-${Date.now()}.json`);
    fs.writeFileSync(
      tmpJson,
      JSON.stringify([
        {
          id: 'bad-q',
          type: 'sql',
          verification: { status: 'verified' },
          testCaseIds: ['tc-does-not-exist'],
        },
      ]),
    );
    try {
      expect(() => loadGradableQuestionsMap(tmpJson)).toThrow(/Invalid testCaseId "tc-does-not-exist"/);
    } finally {
      fs.rmSync(tmpJson, { force: true });
    }
  });
});
