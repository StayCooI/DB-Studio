import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadServerConfig } from '../src/config.ts';
import { gradeSqlSubmission } from '../src/grading/gradeSql.ts';
import {
  clearGradingQuestionCache,
  loadGradableQuestionsMap,
} from '../src/grading/gradingQuestionBank.ts';
import { MysqlConnectionManager } from '../src/mysql/connectionManager.ts';
import { SandboxRegistry } from '../src/sandbox/sandboxRegistry.ts';

describe('WP2 — Real MySQL 8.4 Grading Reliability (Mixed, Semantic Equivalence & Edge Cases)', () => {
  const config = loadServerConfig({
    SQL_QUERY_TIMEOUT_MS: '4000',
    SQL_MAX_ROWS: '200',
    SANDBOX_TTL_MS: '120000',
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

  it('QLNhaSach 20252 Q1 passes valid equivalent DDL (alternate order, constraint names, compatible types) and returns derivedSchemaSummary', async () => {
    const altValidSql = `
      CREATE TABLE DOCGIA (
        MADG CHAR(10) PRIMARY KEY,
        HOTEN TEXT NOT NULL,
        DCHI TINYTEXT,
        SODT VARCHAR(15),
        NGSINH DATETIME,
        LOAI VARCHAR(20)
      );
      CREATE TABLE SACH (
        MASACH VARCHAR(10) PRIMARY KEY,
        TENSACH VARCHAR(200) NOT NULL,
        TACGIA TINYTEXT,
        THELOAI VARCHAR(50),
        GIABIA INT,
        NXB TEXT
      );
      CREATE TABLE HOADON (
        SOHD VARCHAR(10),
        NGAYHD TIMESTAMP NULL,
        MADG CHAR(10),
        PRIMARY KEY (SOHD),
        FOREIGN KEY (MADG) REFERENCES DOCGIA(MADG)
      );
      CREATE TABLE CTHOADON (
        SOHD VARCHAR(10),
        MASACH VARCHAR(10),
        SOLUONG SMALLINT,
        CONSTRAINT pk_ct_custom PRIMARY KEY (MASACH, SOHD),
        CONSTRAINT fk_custom_1 FOREIGN KEY (SOHD) REFERENCES HOADON(SOHD),
        CONSTRAINT fk_custom_2 FOREIGN KEY (MASACH) REFERENCES SACH(MASACH)
      );
    `;
    const res = await gradeSqlSubmission({
      questionId: 'qlns-20252-q1',
      sql: altValidSql,
      config,
      sandboxRegistry,
    });
    expect(res.passed, res.summaryMessage).toBe(true);
    expect(res.earnedPoints).toBe(1);
    expect(res.derivedSchemaSummary?.tables).toHaveLength(4);
    expect(res.derivedSchemaSummary?.relationships).toHaveLength(3);
  }, 30000);

  it('QLNhaSach 20252 Q1 rejects missing table, missing PK, and inline MySQL FK trap', async () => {
    const missingPkAndInlineFk = `
      CREATE TABLE SACH (MASACH VARCHAR(10) PRIMARY KEY, TENSACH VARCHAR(200), TACGIA VARCHAR(100), THELOAI VARCHAR(50), GIABIA DECIMAL(10,0), NXB VARCHAR(100));
      CREATE TABLE DOCGIA (MADG VARCHAR(10) PRIMARY KEY, HOTEN VARCHAR(100), DCHI VARCHAR(200), SODT VARCHAR(15), NGSINH DATE, LOAI VARCHAR(10));
      CREATE TABLE HOADON (
        SOHD VARCHAR(10) PRIMARY KEY,
        NGAYHD DATE,
        MADG VARCHAR(10) REFERENCES DOCGIA(MADG)
      );
      CREATE TABLE CTHOADON (
        SOHD VARCHAR(10),
        MASACH VARCHAR(10),
        SOLUONG INT,
        PRIMARY KEY (SOHD)
      );
    `;
    const res = await gradeSqlSubmission({
      questionId: 'qlns-20252-q1',
      sql: missingPkAndInlineFk,
      config,
      sandboxRegistry,
    });
    expect(res.passed).toBe(false);
    expect(res.testCaseResults.find((tc) => tc.testCaseId === 'tc-schema-pks')?.passed).toBe(false);
    expect(res.testCaseResults.find((tc) => tc.testCaseId === 'tc-schema-fks')?.passed).toBe(false);

    const missingTable = `CREATE TABLE SACH (MASACH VARCHAR(10) PRIMARY KEY);`;
    const resMissing = await gradeSqlSubmission({
      questionId: 'qlns-20252-q1',
      sql: missingTable,
      config,
      sandboxRegistry,
    });
    expect(resMissing.passed).toBe(false);
    expect(resMissing.testCaseResults.find((tc) => tc.testCaseId === 'tc-schema-tables')?.passed).toBe(false);
  }, 30000);

  it('DangKyHoc 20242 A.1 passes valid DDL with derivedSchemaSummary and catches missing FK to LOPHOCPHAN', async () => {
    const map = loadGradableQuestionsMap();
    const valid = await gradeSqlSubmission({
      questionId: 'dkh-20242-a1',
      sql: map.get('dkh-20242-a1')!.referenceSolution,
      config,
      sandboxRegistry,
    });
    expect(valid.passed, valid.summaryMessage).toBe(true);
    expect(valid.derivedSchemaSummary?.tables.map((t) => t.name.toUpperCase()).sort()).toEqual([
      'DANGKY',
      'HOCPHAN',
      'LOPHOCPHAN',
      'SINHVIEN',
    ]);
    expect(valid.derivedSchemaSummary?.relationships).toHaveLength(3);

    const badFk = `
      CREATE TABLE HOCPHAN (MAHP VARCHAR(10) PRIMARY KEY, TENHP VARCHAR(100), LOAIHP VARCHAR(30), SOTINCHI INT);
      CREATE TABLE LOPHOCPHAN (MALHP VARCHAR(10) PRIMARY KEY, MAHP VARCHAR(10), HOCKY INT, NAMHOC VARCHAR(20), FOREIGN KEY (MAHP) REFERENCES HOCPHAN(MAHP));
      CREATE TABLE SINHVIEN (MASV VARCHAR(10) PRIMARY KEY, TENSV VARCHAR(100), EMAIL VARCHAR(120), SDT VARCHAR(15), NGAYSINH DATE);
      CREATE TABLE DANGKY (MASV VARCHAR(10), MALHP VARCHAR(10), PRIMARY KEY (MASV, MALHP), FOREIGN KEY (MASV) REFERENCES SINHVIEN(MASV));
    `;
    const failed = await gradeSqlSubmission({
      questionId: 'dkh-20242-a1',
      sql: badFk,
      config,
      sandboxRegistry,
    });
    expect(failed.passed).toBe(false);
    expect(failed.testCaseResults.find((tc) => tc.testCaseId === 'tc-schema-fks')?.passed).toBe(false);
  }, 30000);

  it('accepts equivalent CTE / subquery SELECTs and rejects semantically wrong SELECTs (duplicates/ties)', async () => {
    // Alternative NOT IN (handling NULL safely) / LEFT JOIN IS NULL equivalent to qlns-20252-q7
    const altLeftJoinNotExists = `
      WITH khtn_dg AS (
        SELECT DISTINCT hd.MADG
        FROM HOADON hd
        JOIN CTHOADON ct ON hd.SOHD = ct.SOHD
        JOIN SACH s ON ct.MASACH = s.MASACH
        WHERE s.THELOAI = 'KHTN'
      )
      SELECT dg.MADG, dg.HOTEN, dg.DCHI, dg.SODT
      FROM DOCGIA dg
      LEFT JOIN khtn_dg k ON dg.MADG = k.MADG
      WHERE k.MADG IS NULL;
    `;
    const eqRes = await gradeSqlSubmission({
      questionId: 'qlns-20252-q7',
      sql: altLeftJoinNotExists,
      config,
      sandboxRegistry,
    });
    expect(eqRes.passed, eqRes.summaryMessage).toBe(true);

    // Semantically wrong LIMIT 1 on tie-sensitive qlns-20252-q5 vs valid CTE DENSE_RANK tie handling
    const wrongLimit1 = `
      SELECT s.MASACH, s.TENSACH, s.GIABIA, s.THELOAI
      FROM SACH s
      JOIN CTHOADON ct ON s.MASACH = ct.MASACH
      JOIN HOADON hd ON ct.SOHD = hd.SOHD
      WHERE YEAR(hd.NGAYHD) = 2022
      GROUP BY s.MASACH, s.TENSACH, s.GIABIA, s.THELOAI
      ORDER BY SUM(ct.SOLUONG) DESC
      LIMIT 1;
    `;
    const wrongTieRes = await gradeSqlSubmission({
      questionId: 'qlns-20252-q5',
      sql: wrongLimit1,
      config,
      sandboxRegistry,
    });
    expect(wrongTieRes.passed).toBe(false);

    const validDenseRankCte = `
      WITH ranked AS (
        SELECT s.MASACH, s.TENSACH, s.GIABIA, s.THELOAI,
               DENSE_RANK() OVER (ORDER BY SUM(ct.SOLUONG) DESC) AS rk
        FROM SACH s
        JOIN CTHOADON ct ON s.MASACH = ct.MASACH
        JOIN HOADON hd ON ct.SOHD = hd.SOHD
        WHERE YEAR(hd.NGAYHD) = 2022
        GROUP BY s.MASACH, s.TENSACH, s.GIABIA, s.THELOAI
      )
      SELECT MASACH, TENSACH, GIABIA, THELOAI FROM ranked WHERE rk = 1;
    `;
    const eqTieRes = await gradeSqlSubmission({
      questionId: 'qlns-20252-q5',
      sql: validDenseRankCte,
      config,
      sandboxRegistry,
    });
    expect(eqTieRes.passed, eqTieRes.summaryMessage).toBe(true);
  }, 45000);

  it('verifies DML state, VIEW, Stored Procedure, Trigger, and CHECK constraints on real MySQL 8.4', async () => {
    const map = loadGradableQuestionsMap();
    for (const qid of ['qlns-20252-q2', 'lab3-d-1', 'dkh-20242-b8', 'lab3-c-3', 'qlns-20252-q10']) {
      const q = map.get(qid)!;
      const res = await gradeSqlSubmission({
        questionId: qid,
        sql: q.referenceSolution,
        config,
        sandboxRegistry,
      });
      expect(res.passed, `${qid}: ${res.summaryMessage}`).toBe(true);
    }

    // Wrong CHECK using SQL Server pattern fails on real MySQL 8.4
    const sqlServerLikeTrap = `
      ALTER TABLE DOCGIA ADD CONSTRAINT chk_bad CHECK (SODT LIKE '0[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]');
    `;
    const badCheckRes = await gradeSqlSubmission({
      questionId: 'qlns-20252-q10',
      sql: sqlServerLikeTrap,
      config,
      sandboxRegistry,
    });
    expect(badCheckRes.passed).toBe(false);
  }, 60000);
});
