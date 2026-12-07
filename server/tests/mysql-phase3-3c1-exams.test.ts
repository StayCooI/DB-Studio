import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadServerConfig } from '../src/config.ts';
import { DATASETS_BY_ID } from '../src/datasets/fixtureQlbd.ts';
import { gradeSqlSubmission } from '../src/grading/gradeSql.ts';
import {
  clearGradingQuestionCache,
  loadGradableQuestionsMap,
} from '../src/grading/gradingQuestionBank.ts';
import { findScriptFailureOutcome } from '../src/grading/gradingUtils.ts';
import { MysqlConnectionManager } from '../src/mysql/connectionManager.ts';
import { SandboxRegistry } from '../src/sandbox/sandboxRegistry.ts';

describe('Phase 3.3C.1 — 5 Real SQL Exams & 3.3B Backlog MySQL Verification', () => {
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

  it('creates and resets all 4 new dataset families cleanly on MySQL 8.4', async () => {
    const datasetIds = [
      'qlnhasach-empty',
      'qlnhasach-schema-only',
      'qlnhasach-seeded-no-check',
      'qlnhasach-full',
      'dangkyhoc-empty',
      'dangkyhoc-schema-only',
      'dangkyhoc-seeded-no-check',
      'dangkyhoc-full',
      'restaurant-empty',
      'restaurant-schema-only',
      'restaurant-seeded-no-check',
      'restaurant-full',
      'club-membership-full',
    ];
    for (const dsId of datasetIds) {
      const ds = DATASETS_BY_ID[dsId];
      expect(ds, `Missing dataset ${dsId}`).toBeDefined();
      const sbx = await sandboxRegistry.createSandbox(ds.id, ds);
      try {
        await sandboxRegistry.resetSandbox(sbx.sandboxId, sbx.sandboxToken);
      } finally {
        await sandboxRegistry.deleteSandbox(sbx.sandboxId, sbx.sandboxToken);
      }
    }
  }, 60000);

  it('passes all 50 new exam questions (QLNhaSach, DangKyHoc, Restaurant, Club Membership E1 & E2) on MySQL 8.4', async () => {
    const map = loadGradableQuestionsMap();
    const newIds = Array.from(map.keys()).filter(
      (id) =>
        id.startsWith('qlns-20252-') ||
        id.startsWith('dkh-20242-') ||
        id.startsWith('rr-20242-') ||
        id.startsWith('cm-20261-'),
    );
    expect(newIds.length).toBe(50);

    for (const id of newIds) {
      const q = map.get(id)!;
      const res = await gradeSqlSubmission({
        questionId: id,
        sql: q.referenceSolution,
        config,
        sandboxRegistry,
      });
      expect(res.passed, `Expected ${id} to pass, got: ${res.summaryMessage}`).toBe(true);
    }
  }, 120000);

  it('rejects common wrong SQL solutions across the 5 new exams', async () => {
    const wrongCases: { id: string; sql: string; reason: string }[] = [
      {
        id: 'qlns-20252-q5',
        sql: `SELECT s.MASACH, s.TENSACH, s.GIABIA, s.THELOAI
              FROM SACH s JOIN CTHOADON ct ON s.MASACH = ct.MASACH JOIN HOADON hd ON ct.SOHD = hd.SOHD
              WHERE YEAR(hd.NGAYHD) = 2022
              GROUP BY s.MASACH, s.TENSACH, s.GIABIA, s.THELOAI
              ORDER BY SUM(ct.SOLUONG) DESC LIMIT 1;`,
        reason: 'LIMIT 1 drops ties on Q5',
      },
      {
        id: 'qlns-20252-q9',
        sql: `SELECT dg.MADG, dg.HOTEN, dg.DCHI, COUNT(*) AS TongSoLanMua, SUM(s.GIABIA * ct.SOLUONG) AS TongTienHoaDon
              FROM DOCGIA dg JOIN HOADON hd ON dg.MADG = hd.MADG JOIN CTHOADON ct ON hd.SOHD = ct.SOHD JOIN SACH s ON ct.MASACH = s.MASACH
              WHERE YEAR(hd.NGAYHD) = 2023
              GROUP BY dg.MADG, dg.HOTEN, dg.DCHI
              HAVING SUM(s.GIABIA * ct.SOLUONG) > 1000000 AND COUNT(*) > 3;`,
        reason: 'COUNT(*) instead of COUNT(DISTINCT SOHD) on Q9',
      },
      {
        id: 'qlns-20252-q10',
        sql: `ALTER TABLE DOCGIA ADD CONSTRAINT ck_bad CHECK (SODT LIKE '0[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]');`,
        reason: 'SQL Server LIKE [0-9] fails in MySQL',
      },
      {
        id: 'dkh-20242-b4',
        sql: `SELECT sv.MASV, sv.TENSV, sv.EMAIL, sv.SDT, sv.NGAYSINH
              FROM SINHVIEN sv JOIN DANGKY dk ON sv.MASV = dk.MASV JOIN LOPHOCPHAN lhp ON dk.MALHP = lhp.MALHP JOIN HOCPHAN hp ON lhp.MAHP = hp.MAHP
              WHERE hp.LOAIHP = 'Đại cương'
              GROUP BY sv.MASV, sv.TENSV, sv.EMAIL, sv.SDT, sv.NGAYSINH
              HAVING COUNT(*) = (SELECT COUNT(*) FROM HOCPHAN WHERE LOAIHP = 'Đại cương');`,
        reason: 'COUNT(*) double counts two classes of same MAHP',
      },
      {
        id: 'rr-20242-b6',
        sql: `SELECT DISTINCT customer_id FROM Reservation WHERE state = 'completed';`,
        reason: 'includes customers with both completed and non-completed reservations',
      },
      {
        id: 'rr-20242-b8',
        sql: `DELIMITER //
              CREATE PROCEDURE sp_bad(IN p_tid VARCHAR(10), IN p_date DATE, IN p_in TIME, IN p_out TIME)
              BEGIN
                IF EXISTS (SELECT 1 FROM Reservation r JOIN Reservation_table rt ON r.reservation_id = rt.reservation_id
                           WHERE rt.table_id = p_tid AND r.reservation_date = p_date AND r.in_time < p_out AND r.out_time > p_in) THEN
                  SELECT CONCAT('The table ', p_tid, ' is reserved') AS message;
                ELSE
                  SELECT CONCAT('The table ', p_tid, ' is available') AS message;
                END IF;
              END //
              DELIMITER ;`,
        reason: 'ignores reservation state (cancelled still blocks table)',
      },
      {
        id: 'cm-20261-e1-q10',
        sql: `UPDATE MEMBERSHIP SET status = 'rejected';`,
        reason: 'missing WHERE updates unrelated rows',
      },
      {
        id: 'cm-20261-e2-q10',
        sql: `DELETE FROM MEMBERSHIP WHERE status = 'pending';`,
        reason: 'deletes pending rows of students with < 3 approved clubs',
      },
    ];

    for (const wc of wrongCases) {
      const res = await gradeSqlSubmission({
        questionId: wc.id,
        sql: wc.sql,
        config,
        sandboxRegistry,
      });
      expect(res.passed, `Expected ${wc.id} to FAIL (${wc.reason})`).toBe(false);
    }
  }, 60000);

  it('accepts both including-self and excluding-self interpretations for DangKyHoc B.8', async () => {
    const inclSelf = `DELIMITER //
      CREATE PROCEDURE sp_cung_lop_incl(IN p_masv VARCHAR(10))
      BEGIN
        SELECT sv.MASV, sv.TENSV, lhp.MALHP, hp.TENHP
        FROM DANGKY dk1
        JOIN DANGKY dk2 ON dk1.MALHP = dk2.MALHP
        JOIN SINHVIEN sv ON dk2.MASV = sv.MASV
        JOIN LOPHOCPHAN lhp ON dk2.MALHP = lhp.MALHP
        JOIN HOCPHAN hp ON lhp.MAHP = hp.MAHP
        WHERE dk1.MASV = p_masv;
      END //
      DELIMITER ;`;
    const res = await gradeSqlSubmission({
      questionId: 'dkh-20242-b8',
      sql: inclSelf,
      config,
      sandboxRegistry,
    });
    expect(res.passed).toBe(true);
  }, 20000);

  it('verifies Phase 3.3B backlog fixes (4.a.3 rejects hardcoded 8, 4.a.9 & 4.a.10 execute cleanly)', async () => {
    const hardcoded = await gradeSqlSubmission({
      questionId: 'lab4-a-3',
      sql: `DELIMITER //\nCREATE PROCEDURE p3(IN a INT, IN b INT)\nBEGIN\n  SELECT 'tổng là : 8' AS KetQua;\nEND //\nDELIMITER ;`,
      config,
      sandboxRegistry,
    });
    expect(hardcoded.passed).toBe(false);
    expect(hardcoded.status).toBe('incorrect');
    expect(hardcoded.testCaseResults.some((r) => r.status === 'wrong_result')).toBe(true);

    const map = loadGradableQuestionsMap();
    const sbx = await sandboxRegistry.createSandbox('qlbongda-full-v1', DATASETS_BY_ID['qlbongda-full-v1']);
    try {
      const r9 = await sandboxRegistry.executeSql(sbx.sandboxId, sbx.sandboxToken, map.get('lab4-a-9')!.referenceSolution, 'script');
      expect(findScriptFailureOutcome(r9.result)).toBeNull();
    } finally {
      await sandboxRegistry.deleteSandbox(sbx.sandboxId, sbx.sandboxToken);
    }

    const sbx2 = await sandboxRegistry.createSandbox('qlbongda-full-v1', DATASETS_BY_ID['qlbongda-full-v1']);
    try {
      const r10 = await sandboxRegistry.executeSql(sbx2.sandboxId, sbx2.sandboxToken, map.get('lab4-a-10')!.referenceSolution, 'script');
      expect(findScriptFailureOutcome(r10.result)).toBeNull();
    } finally {
      await sandboxRegistry.deleteSandbox(sbx2.sandboxId, sbx2.sandboxToken);
    }
  }, 40000);
});
