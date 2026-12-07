import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadServerConfig } from '../src/config.ts';
import { gradeSqlSubmission } from '../src/grading/gradeSql.ts';
import {
  clearGradingQuestionCache,
  loadGradableQuestionsMap,
} from '../src/grading/gradingQuestionBank.ts';
import { MysqlConnectionManager } from '../src/mysql/connectionManager.ts';
import { SandboxRegistry } from '../src/sandbox/sandboxRegistry.ts';

describe('SQL Grader Rigor — Equivalent Alternatives, Plausible Mistakes & 267-Question Sweep', () => {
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
    if (sandboxRegistry) {
      sandboxRegistry.stopExpirySweep();
      await sandboxRegistry.destroyAllSandboxes();
    }
  }, 30000);

  it('passes all 267 official auto-gradable reference solutions across all 12 SQL banks without error', async () => {
    const map = loadGradableQuestionsMap();
    const autoQuestions = [...map.values()].filter((q) => q.testCases.length > 0);
    expect(autoQuestions).toHaveLength(267);

    for (const q of autoQuestions) {
      const res = await gradeSqlSubmission({
        questionId: q.id,
        sql: q.referenceSolution,
        config,
        sandboxRegistry,
      });
      expect(
        res.passed,
        `Question ${q.id} (${q.gradingMode}) failed: ${res.summaryMessage} | ${JSON.stringify(res.testCaseResults)}`,
      ).toBe(true);
    }
  }, 240000);

  it('accepts semantically equivalent SQL alternatives without false negatives', async () => {
    const equivalents: { id: string; construct: string; sql: string }[] = [
      // DDL: unnamed FKs, table-level PRIMARY KEY, VARCHAR length flexibility
      {
        id: 'dkh-20242-a1',
        construct: 'DDL',
        sql: `
          CREATE TABLE HOCPHAN (
            MAHP CHAR(10) PRIMARY KEY,
            TENHP VARCHAR(120) NOT NULL,
            LOAIHP VARCHAR(40) NOT NULL,
            SOTINCHI TINYINT NOT NULL
          );
          CREATE TABLE LOPHOCPHAN (
            MALHP VARCHAR(12) PRIMARY KEY,
            MAHP CHAR(10) NOT NULL,
            HOCKY INT NOT NULL,
            NAMHOC VARCHAR(20) NOT NULL,
            FOREIGN KEY (MAHP) REFERENCES HOCPHAN(MAHP)
          );
          CREATE TABLE SINHVIEN (
            MASV VARCHAR(12) PRIMARY KEY,
            TENSV VARCHAR(120) NOT NULL,
            EMAIL VARCHAR(150),
            SDT VARCHAR(20),
            NGAYSINH DATE
          );
          CREATE TABLE DANGKY (
            MASV VARCHAR(12),
            MALHP VARCHAR(12),
            PRIMARY KEY (MASV, MALHP),
            FOREIGN KEY (MASV) REFERENCES SINHVIEN(MASV),
            FOREIGN KEY (MALHP) REFERENCES LOPHOCPHAN(MALHP)
          );
        `,
      },
      // DML (DELETE): EXISTS instead of IN derived table
      {
        id: 'cm-20261-e2-q10',
        construct: 'DML',
        sql: `
          DELETE m
          FROM MEMBERSHIP m
          WHERE m.status = 'pending'
            AND EXISTS (
              SELECT 1
              FROM (
                SELECT student_id
                FROM MEMBERSHIP
                WHERE status = 'approved'
                GROUP BY student_id
                HAVING COUNT(DISTINCT club_id) >= 3
              ) AS busy
              WHERE busy.student_id = m.student_id
            );
        `,
      },
      // SELECT + DISTINCT via EXISTS instead of JOIN DISTINCT
      {
        id: 'qlns-20252-q3',
        construct: 'SELECT',
        sql: `
          SELECT reader.MADG, reader.HOTEN, reader.DCHI, reader.SODT
          FROM DOCGIA reader
          WHERE EXISTS (
            SELECT 1
            FROM HOADON h
            INNER JOIN CTHOADON ct ON ct.SOHD = h.SOHD
            INNER JOIN SACH b ON b.MASACH = ct.MASACH
            WHERE h.MADG = reader.MADG
              AND h.NGAYHD >= '2022-01-01'
              AND h.NGAYHD < '2023-01-01'
              AND b.THELOAI = 'IT'
          );
        `,
      },
      // JOIN + alias equivalence
      {
        id: 'ck20202-232-q4-1',
        construct: 'JOIN',
        sql: `
          SELECT e.HoTenNV AS EmployeeName, r.TenChucVu AS RoleName, a.SoNgayCong, r.LuongChucVu,
                 a.SoNgayCong * r.LuongChucVu AS Salary
          FROM PHANCONG a
          INNER JOIN NHANVIEN e ON e.MaNV = a.MaNV
          INNER JOIN CHUCVU r ON r.MaChucVu = e.MaChucVu
          WHERE a.MaDA = 'DA004'
          ORDER BY Salary DESC;
        `,
      },
      // GROUP BY / HAVING using CTE instead of nested subquery
      {
        id: 'qlns-20252-q5',
        construct: 'GROUP BY/HAVING',
        sql: `
          WITH Sales2022 AS (
            SELECT s.MASACH, s.TENSACH, s.GIABIA, s.THELOAI, SUM(ct.SOLUONG) AS Qty
            FROM SACH s
            JOIN CTHOADON ct ON s.MASACH = ct.MASACH
            JOIN HOADON hd ON ct.SOHD = hd.SOHD
            WHERE YEAR(hd.NGAYHD) = 2022
            GROUP BY s.MASACH, s.TENSACH, s.GIABIA, s.THELOAI
          )
          SELECT MASACH, TENSACH, GIABIA, THELOAI
          FROM Sales2022
          WHERE Qty = (SELECT MAX(Qty) FROM Sales2022);
        `,
      },
      // Subquery: relational division via correlated double NOT EXISTS instead of HAVING COUNT(DISTINCT)
      {
        id: 'dkh-20242-b4',
        construct: 'Subquery',
        sql: `
          SELECT sv.MASV, sv.TENSV, sv.EMAIL, sv.SDT, sv.NGAYSINH
          FROM SINHVIEN sv
          WHERE EXISTS (SELECT 1 FROM HOCPHAN WHERE LOAIHP = 'Đại cương')
            AND NOT EXISTS (
              SELECT 1
              FROM HOCPHAN hp
              WHERE hp.LOAIHP = 'Đại cương'
                AND NOT EXISTS (
                  SELECT 1
                  FROM DANGKY dk
                  JOIN LOPHOCPHAN lhp ON dk.MALHP = lhp.MALHP
                  WHERE dk.MASV = sv.MASV AND lhp.MAHP = hp.MAHP
                )
            );
        `,
      },
      // EXISTS/NOT EXISTS alternative using LEFT JOIN ... IS NULL
      {
        id: 'qlns-20252-q7',
        construct: 'EXISTS/NOT EXISTS',
        sql: `
          SELECT dg.MADG, dg.HOTEN, dg.DCHI, dg.SODT
          FROM DOCGIA dg
          LEFT JOIN (
            SELECT DISTINCT hd.MADG
            FROM HOADON hd
            JOIN CTHOADON ct ON hd.SOHD = ct.SOHD
            JOIN SACH s ON ct.MASACH = s.MASACH
            WHERE s.THELOAI = 'KHTN'
          ) khtn ON khtn.MADG = dg.MADG
          WHERE khtn.MADG IS NULL;
        `,
      },
      // VIEW with arbitrary view name and CREATE OR REPLACE
      {
        id: 'lab3-d-1',
        construct: 'VIEW',
        sql: `
          CREATE OR REPLACE VIEW v_shb_brazil_alt AS
          SELECT ct.MACT, ct.HOTEN, ct.NGAYSINH, ct.DIACHI, ct.VITRI
          FROM CAUTHU ct
          INNER JOIN CAULACBO c ON ct.MACLB = c.MACLB
          INNER JOIN QUOCGIA q ON ct.MAQG = q.MAQG
          WHERE c.TENCLB = 'SHB Đà Nẵng' AND q.TENQG = 'Bra-xin';
        `,
      },
      // CHECK / Constraints using OR predicates instead of IN
      {
        id: 'dkh-20242-b1',
        construct: 'CHECK/Constraints',
        sql: `
          ALTER TABLE HOCPHAN
          ADD CONSTRAINT chk_hp_type_alt
          CHECK (
            LOAIHP = 'Đại cương'
            OR LOAIHP = 'Cơ sở'
            OR LOAIHP = 'Chuyên ngành'
            OR LOAIHP = 'Tự chọn'
          );
        `,
      },
      // Stored Procedure with arbitrary proc/param/var names
      {
        id: 'lab4-a-3',
        construct: 'Stored Procedure',
        sql: `
          DELIMITER $$
          CREATE PROCEDURE sp_alt_sum(IN x INT, IN y INT)
          BEGIN
            SELECT CONCAT('tổng là : ', x + y) AS OutMsg;
          END $$
          DELIMITER ;
        `,
      },
      // Trigger with arbitrary name and CASE/IF + custom SIGNAL message
      {
        id: 'lab4-b-1',
        construct: 'Trigger',
        sql: `
          DELIMITER $$
          CREATE TRIGGER trg_alt_check_pos BEFORE INSERT ON CAUTHU
          FOR EACH ROW
          BEGIN
            IF NEW.VITRI <> 'Thủ môn'
              AND NEW.VITRI <> 'Tiền đạo'
              AND NEW.VITRI <> 'Tiền vệ'
              AND NEW.VITRI <> 'Trung vệ'
              AND NEW.VITRI <> 'Hậu vệ' THEN
              SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid position';
            END IF;
          END $$
          DELIMITER ;
        `,
      },
    ];

    for (const item of equivalents) {
      const res = await gradeSqlSubmission({
        questionId: item.id,
        sql: item.sql,
        config,
        sandboxRegistry,
      });
      expect(
        res.passed,
        `Equivalent ${item.construct} for ${item.id} failed: ${res.summaryMessage}`,
      ).toBe(true);
    }
  }, 90000);

  it('rejects plausible wrong SQL submissions across all 11 SQL constructs (no false positives)', async () => {
    const wrongCases: { id: string; construct: string; sql: string }[] = [
      // DDL missing Foreign Key
      {
        id: 'dkh-20242-a1',
        construct: 'DDL',
        sql: `
          CREATE TABLE HOCPHAN (MAHP VARCHAR(10) PRIMARY KEY, TENHP VARCHAR(100) NOT NULL, LOAIHP VARCHAR(30) NOT NULL, SOTINCHI INT NOT NULL);
          CREATE TABLE LOPHOCPHAN (MALHP VARCHAR(10) PRIMARY KEY, MAHP VARCHAR(10) NOT NULL, HOCKY INT NOT NULL, NAMHOC VARCHAR(20) NOT NULL);
          CREATE TABLE SINHVIEN (MASV VARCHAR(10) PRIMARY KEY, TENSV VARCHAR(100) NOT NULL, EMAIL VARCHAR(120), SDT VARCHAR(15), NGAYSINH DATE);
          CREATE TABLE DANGKY (MASV VARCHAR(10), MALHP VARCHAR(10), PRIMARY KEY (MASV, MALHP));
        `,
      },
      // DML deleting wrong status
      {
        id: 'cm-20261-e2-q10',
        construct: 'DML',
        sql: `DELETE FROM MEMBERSHIP WHERE status = 'pending';`,
      },
      // SELECT missing DISTINCT (produces duplicate rows when multiple IT books bought)
      {
        id: 'qlns-20252-q3',
        construct: 'SELECT',
        sql: `
          SELECT dg.MADG, dg.HOTEN, dg.DCHI, dg.SODT
          FROM DOCGIA dg
          JOIN HOADON hd ON dg.MADG = hd.MADG
          JOIN CTHOADON ct ON hd.SOHD = ct.SOHD
          JOIN SACH s ON ct.MASACH = s.MASACH
          WHERE YEAR(hd.NGAYHD) = 2022 AND s.THELOAI = 'IT';
        `,
      },
      // JOIN missing WHERE filter or wrong order
      {
        id: 'ck20202-232-q4-1',
        construct: 'JOIN',
        sql: `
          SELECT nv.HoTenNV, cv.TenChucVu, pc.SoNgayCong, cv.LuongChucVu,
                 (pc.SoNgayCong * cv.LuongChucVu) AS TienLuong
          FROM NHANVIEN nv
          JOIN CHUCVU cv ON nv.MaChucVu = cv.MaChucVu
          JOIN PHANCONG pc ON nv.MaNV = pc.MaNV
          WHERE pc.MaDA = 'DA004'
          ORDER BY TienLuong ASC;
        `,
      },
      // GROUP BY / HAVING missing HAVING filter (>= 5)
      {
        id: 'cm-20261-e1-q3',
        construct: 'GROUP BY/HAVING',
        sql: `
          SELECT c.club_name, COUNT(m.student_id) AS approved_count
          FROM CLUB c
          JOIN MEMBERSHIP m ON c.club_id = m.club_id
          WHERE m.status = 'approved'
          GROUP BY c.club_id, c.club_name
          ORDER BY approved_count DESC, c.club_name ASC;
        `,
      },
      // Subquery missing DISTINCT inside COUNT(DISTINCT hp.MAHP) causing retake inflation
      {
        id: 'dkh-20242-b4',
        construct: 'Subquery',
        sql: `
          SELECT sv.MASV, sv.TENSV, sv.EMAIL, sv.SDT, sv.NGAYSINH
          FROM SINHVIEN sv
          JOIN DANGKY dk ON sv.MASV = dk.MASV
          JOIN LOPHOCPHAN lhp ON dk.MALHP = lhp.MALHP
          JOIN HOCPHAN hp ON lhp.MAHP = hp.MAHP
          WHERE hp.LOAIHP = 'Đại cương'
          GROUP BY sv.MASV, sv.TENSV, sv.EMAIL, sv.SDT, sv.NGAYSINH
          HAVING COUNT(hp.MAHP) = (SELECT COUNT(*) FROM HOCPHAN WHERE LOAIHP = 'Đại cương');
        `,
      },
      // EXISTS/NOT EXISTS wrong negation (returns readers who DID buy KHTN instead of NEVER bought KHTN)
      {
        id: 'qlns-20252-q7',
        construct: 'EXISTS/NOT EXISTS',
        sql: `
          SELECT dg.MADG, dg.HOTEN, dg.DCHI, dg.SODT
          FROM DOCGIA dg
          JOIN HOADON hd ON dg.MADG = hd.MADG
          JOIN CTHOADON ct ON hd.SOHD = ct.SOHD
          JOIN SACH s ON ct.MASACH = s.MASACH
          WHERE s.THELOAI <> 'KHTN';
        `,
      },
      // VIEW wrong country predicate
      {
        id: 'lab3-d-1',
        construct: 'VIEW',
        sql: `
          CREATE VIEW v_wrong AS
          SELECT ct.MACT, ct.HOTEN, ct.NGAYSINH, ct.DIACHI, ct.VITRI
          FROM CAUTHU ct
          JOIN CAULACBO clb ON ct.MACLB = clb.MACLB
          WHERE clb.TENCLB = 'SHB Đà Nẵng';
        `,
      },
      // CHECK excluding a valid allowed value ('Tự chọn')
      {
        id: 'dkh-20242-b1',
        construct: 'CHECK/Constraints',
        sql: `
          ALTER TABLE HOCPHAN
          ADD CONSTRAINT chk_hp_incomplete
          CHECK (LOAIHP IN ('Đại cương', 'Cơ sở', 'Chuyên ngành'));
        `,
      },
      // Stored Procedure missing month filter (11)
      {
        id: 'ck20211-02-q5-3',
        construct: 'Stored Procedure',
        sql: `
          DELIMITER //
          CREATE PROCEDURE sp_wrong_month()
          BEGIN
            SELECT dl.MaDL, dl.TenDL, SUM(ct.SoLuong) AS TongSL, SUM(ct.SoLuong * sp.DonGia) AS TongTien
            FROM DAILY dl
            JOIN HOADONXUAT hd ON dl.MaDL = hd.MaDL
            JOIN CHITIETHDXUAT ct ON hd.MaHD = ct.MaHD
            JOIN SANPHAM sp ON ct.MaSP = sp.MaSP
            WHERE (dl.DiaChi LIKE '%Hà Nội%' OR dl.DiaChi LIKE '%TP HCM%')
              AND YEAR(hd.NgayLapHD) = 2021
            GROUP BY dl.MaDL, dl.TenDL;
          END //
          DELIMITER ;
        `,
      },
      // Trigger rejecting even valid positions or acting as no-op
      {
        id: 'lab4-b-1',
        construct: 'Trigger',
        sql: `
          DELIMITER //
          CREATE TRIGGER trg_wrong_noop BEFORE INSERT ON CAUTHU
          FOR EACH ROW
          BEGIN
            SET NEW.VITRI = NEW.VITRI;
          END //
          DELIMITER ;
        `,
      },
    ];

    for (const item of wrongCases) {
      const res = await gradeSqlSubmission({
        questionId: item.id,
        sql: item.sql,
        config,
        sandboxRegistry,
      });
      expect(
        res.passed,
        `Plausible wrong ${item.construct} for ${item.id} unexpectedly PASSED!`,
      ).toBe(false);
    }
  }, 90000);
});
