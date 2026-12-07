import type { SqlDatasetDefinition } from './fixtureQlbd.ts';

/**
 * Full QLBongDa dataset (9 tables, 74 rows) normalized for MySQL 8.4 sandbox
 * from the Product Owner's MySQL 8.4.11 backup (`QLBongDa_backup.sql`).
 *
 * Differences vs Baitapthuchanh_So1.pdf:
 * - `TRANDAU.MATRAN=2` has `NGAYTD = '2009-02-12'` in backup (PDF shows `7/2/2009`).
 * - `SANVD.MASAN='PL'` has `'22 Hồ Tùng Mậu, Phường Tây Sơn, TP Pleiku, Gia Lai'` (PDF: `Thống Nhất, Thị xã Pleiku`).
 * - `SANVD.MASAN='LA'` has `'TP Tân An'` (PDF: `Tp Tân An`).
 * - `NGAYSINH` uses `DATE` (Lab 1 text mentions `DateTime`); backup omits `ON UPDATE/DELETE` (defaults to `RESTRICT`).
 * - Backup includes `uq_cauthu_clb_so`, `chk_cauthu_vitri`, `chk_trandau_doi_khac`, and `UNIQUE` on `TENQG`/`TENSAN`/`TENTINH`.
 * - Note: `CAUTHU` has 9 rows (`MACT` skips 3), `BANGXH` has 20 rows (excludes `HAGL`; `SDN` rounds 2-4 have `(2,1,1,0,'2-5',1,5)` in both backup and PDF).
 */
export const QLBONGDA_FULL_V1: SqlDatasetDefinition = {
  id: 'qlbongda-full-v1',
  name: 'QLBongDa (Bản đầy đủ — Lab 1–3)',
  description:
    'CSDL QLBongDa đầy đủ gồm 9 bảng, 74 dòng từ bản backup MySQL 8.4.11 của bài thực hành Lab 1 (QUOCGIA 7, TINH 6, SANVD 6, CAULACBO 6, CAUTHU 9, HUANLUYENVIEN 6, HLV_CLB 6, TRANDAU 8, BANGXH 20).',
  isTestFixture: false,
  seedStatements: [
    `CREATE TABLE QUOCGIA (
      MAQG VARCHAR(5) NOT NULL,
      TENQG VARCHAR(60) NOT NULL,
      PRIMARY KEY (MAQG),
      UNIQUE KEY TENQG (TENQG)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE TINH (
      MATINH VARCHAR(5) NOT NULL,
      TENTINH VARCHAR(100) NOT NULL,
      PRIMARY KEY (MATINH),
      UNIQUE KEY TENTINH (TENTINH)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE SANVD (
      MASAN VARCHAR(5) NOT NULL,
      TENSAN VARCHAR(100) NOT NULL,
      DIACHI VARCHAR(200) DEFAULT NULL,
      PRIMARY KEY (MASAN),
      UNIQUE KEY TENSAN (TENSAN)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE CAULACBO (
      MACLB VARCHAR(5) NOT NULL,
      TENCLB VARCHAR(100) NOT NULL,
      MASAN VARCHAR(5) NOT NULL,
      MATINH VARCHAR(5) NOT NULL,
      PRIMARY KEY (MACLB),
      KEY fk_clb_san (MASAN),
      KEY fk_clb_tinh (MATINH),
      CONSTRAINT fk_clb_san FOREIGN KEY (MASAN) REFERENCES SANVD (MASAN),
      CONSTRAINT fk_clb_tinh FOREIGN KEY (MATINH) REFERENCES TINH (MATINH)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE CAUTHU (
      MACT INT NOT NULL AUTO_INCREMENT,
      HOTEN VARCHAR(100) NOT NULL,
      VITRI VARCHAR(20) NOT NULL,
      NGAYSINH DATE DEFAULT NULL,
      DIACHI VARCHAR(200) DEFAULT NULL,
      MACLB VARCHAR(5) NOT NULL,
      MAQG VARCHAR(5) NOT NULL,
      SO INT NOT NULL,
      PRIMARY KEY (MACT),
      UNIQUE KEY uq_cauthu_clb_so (MACLB, SO),
      KEY fk_cauthu_quocgia (MAQG),
      CONSTRAINT fk_cauthu_clb FOREIGN KEY (MACLB) REFERENCES CAULACBO (MACLB),
      CONSTRAINT fk_cauthu_quocgia FOREIGN KEY (MAQG) REFERENCES QUOCGIA (MAQG),
      CONSTRAINT chk_cauthu_vitri CHECK (VITRI IN ('Thủ môn', 'Tiền đạo', 'Tiền vệ', 'Trung vệ', 'Hậu vệ'))
    ) ENGINE=InnoDB AUTO_INCREMENT=11 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE HUANLUYENVIEN (
      MAHLV VARCHAR(5) NOT NULL,
      TENHLV VARCHAR(100) NOT NULL,
      NGAYSINH DATE DEFAULT NULL,
      DIACHI VARCHAR(200) DEFAULT NULL,
      DIENTHOAI VARCHAR(20) DEFAULT NULL,
      MAQG VARCHAR(5) NOT NULL,
      PRIMARY KEY (MAHLV),
      KEY fk_hlv_quocgia (MAQG),
      CONSTRAINT fk_hlv_quocgia FOREIGN KEY (MAQG) REFERENCES QUOCGIA (MAQG)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE HLV_CLB (
      MAHLV VARCHAR(5) NOT NULL,
      MACLB VARCHAR(5) NOT NULL,
      VAITRO VARCHAR(100) NOT NULL,
      PRIMARY KEY (MAHLV, MACLB),
      KEY fk_hlvclb_clb (MACLB),
      CONSTRAINT fk_hlvclb_clb FOREIGN KEY (MACLB) REFERENCES CAULACBO (MACLB),
      CONSTRAINT fk_hlvclb_hlv FOREIGN KEY (MAHLV) REFERENCES HUANLUYENVIEN (MAHLV)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE TRANDAU (
      MATRAN INT NOT NULL AUTO_INCREMENT,
      NAM INT NOT NULL,
      VONG INT NOT NULL,
      NGAYTD DATE NOT NULL,
      MACLB1 VARCHAR(5) NOT NULL,
      MACLB2 VARCHAR(5) NOT NULL,
      MASAN VARCHAR(5) NOT NULL,
      KETQUA VARCHAR(5) NOT NULL,
      PRIMARY KEY (MATRAN),
      KEY fk_trandau_clb1 (MACLB1),
      KEY fk_trandau_clb2 (MACLB2),
      KEY fk_trandau_san (MASAN),
      CONSTRAINT fk_trandau_clb1 FOREIGN KEY (MACLB1) REFERENCES CAULACBO (MACLB),
      CONSTRAINT fk_trandau_clb2 FOREIGN KEY (MACLB2) REFERENCES CAULACBO (MACLB),
      CONSTRAINT fk_trandau_san FOREIGN KEY (MASAN) REFERENCES SANVD (MASAN),
      CONSTRAINT chk_trandau_doi_khac CHECK (MACLB1 <> MACLB2)
    ) ENGINE=InnoDB AUTO_INCREMENT=9 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE BANGXH (
      MACLB VARCHAR(5) NOT NULL,
      NAM INT NOT NULL,
      VONG INT NOT NULL,
      SOTRAN INT NOT NULL,
      THANG INT NOT NULL,
      HOA INT NOT NULL,
      THUA INT NOT NULL,
      HIEUSO VARCHAR(5) NOT NULL,
      DIEM INT NOT NULL,
      HANG INT NOT NULL,
      PRIMARY KEY (MACLB, NAM, VONG),
      CONSTRAINT fk_bangxh_clb FOREIGN KEY (MACLB) REFERENCES CAULACBO (MACLB)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `INSERT INTO QUOCGIA (MAQG, TENQG) VALUES
      ('ANH', 'Anh Quốc'),
      ('BDN', 'Bồ Đào Nha'),
      ('BRA', 'Bra-xin'),
      ('TBN', 'Tây Ban Nha'),
      ('THA', 'Thái Lan'),
      ('VN', 'Việt Nam'),
      ('ITA', 'Ý')`,

    `INSERT INTO TINH (MATINH, TENTINH) VALUES
      ('BD', 'Bình Dương'),
      ('DN', 'Đà Nẵng'),
      ('GL', 'Gia Lai'),
      ('KH', 'Khánh Hòa'),
      ('LA', 'Long An'),
      ('PY', 'Phú Yên')`,

    `INSERT INTO SANVD (MASAN, TENSAN, DIACHI) VALUES
      ('CL', 'Chi Lăng', '127 Võ Văn Tần, Đà Nẵng'),
      ('GD', 'Gò Đậu', '123 QL1, TX Thủ Dầu Một, Bình Dương'),
      ('LA', 'Long An', '102 Hùng Vương, TP Tân An, Long An'),
      ('NT', 'Nha Trang', '128 Phan Chu Trinh, Nha Trang, Khánh Hòa'),
      ('PL', 'Pleiku', '22 Hồ Tùng Mậu, Phường Tây Sơn, TP Pleiku, Gia Lai'),
      ('TH', 'Tuy Hòa', '57 Trường Chinh, Tuy Hòa, Phú Yên')`,

    `INSERT INTO CAULACBO (MACLB, TENCLB, MASAN, MATINH) VALUES
      ('BBD', 'BECAMEX BÌNH DƯƠNG', 'GD', 'BD'),
      ('GDT', 'GẠCH ĐỒNG TÂM LONG AN', 'LA', 'LA'),
      ('HAGL', 'HOÀNG ANH GIA LAI', 'PL', 'GL'),
      ('KKH', 'KHATOCO KHÁNH HÒA', 'NT', 'KH'),
      ('SDN', 'SHB ĐÀ NẴNG', 'CL', 'DN'),
      ('TPY', 'THÉP PHÚ YÊN', 'TH', 'PY')`,

    `INSERT INTO CAUTHU (MACT, HOTEN, VITRI, NGAYSINH, DIACHI, MACLB, MAQG, SO) VALUES
      (1, 'Nguyễn Vũ Phong', 'Tiền vệ', '1990-02-20', NULL, 'BBD', 'VN', 17),
      (2, 'Nguyễn Công Vinh', 'Tiền đạo', '1992-03-10', NULL, 'HAGL', 'VN', 9),
      (4, 'Trần Tấn Tài', 'Tiền vệ', '1989-11-12', NULL, 'BBD', 'VN', 8),
      (5, 'Phan Hồng Sơn', 'Thủ môn', '1991-10-06', NULL, 'HAGL', 'VN', 1),
      (6, 'Ronaldo', 'Tiền vệ', '1989-12-12', NULL, 'SDN', 'BRA', 7),
      (7, 'Robinho', 'Tiền vệ', '1989-10-12', NULL, 'SDN', 'BRA', 8),
      (8, 'Vidic', 'Hậu vệ', '1987-10-15', NULL, 'HAGL', 'ANH', 3),
      (9, 'Trần Văn Santos', 'Thủ môn', '1990-10-21', NULL, 'BBD', 'BRA', 1),
      (10, 'Nguyễn Trường Sơn', 'Hậu vệ', '1993-08-26', NULL, 'BBD', 'VN', 4)`,

    `INSERT INTO HUANLUYENVIEN (MAHLV, TENHLV, NGAYSINH, DIACHI, DIENTHOAI, MAQG) VALUES
      ('HLV01', 'Vital', '1955-10-15', NULL, '0918011075', 'BDN'),
      ('HLV02', 'Lê Huỳnh Đức', '1972-05-20', NULL, '01223456789', 'VN'),
      ('HLV03', 'Kiatisuk', '1970-12-11', NULL, '01990123456', 'THA'),
      ('HLV04', 'Hoàng Anh Tuấn', '1970-06-10', NULL, '0989112233', 'VN'),
      ('HLV05', 'Trần Công Minh', '1973-07-07', NULL, '0909099990', 'VN'),
      ('HLV06', 'Trần Văn Phúc', '1965-03-02', NULL, '01650101234', 'VN')`,

    `INSERT INTO HLV_CLB (MAHLV, MACLB, VAITRO) VALUES
      ('HLV01', 'BBD', 'HLV Chính'),
      ('HLV02', 'SDN', 'HLV Chính'),
      ('HLV03', 'HAGL', 'HLV Chính'),
      ('HLV04', 'KKH', 'HLV Chính'),
      ('HLV05', 'GDT', 'HLV Chính'),
      ('HLV06', 'BBD', 'HLV thủ môn')`,

    `INSERT INTO TRANDAU (MATRAN, NAM, VONG, NGAYTD, MACLB1, MACLB2, MASAN, KETQUA) VALUES
      (1, 2009, 1, '2009-02-07', 'BBD', 'SDN', 'GD', '3-0'),
      (2, 2009, 1, '2009-02-12', 'KKH', 'GDT', 'NT', '1-1'),
      (3, 2009, 2, '2009-02-16', 'SDN', 'KKH', 'CL', '2-2'),
      (4, 2009, 2, '2009-02-16', 'TPY', 'BBD', 'TH', '5-0'),
      (5, 2009, 3, '2009-03-01', 'TPY', 'GDT', 'TH', '0-2'),
      (6, 2009, 3, '2009-03-01', 'KKH', 'BBD', 'NT', '0-1'),
      (7, 2009, 4, '2009-03-07', 'KKH', 'TPY', 'NT', '1-0'),
      (8, 2009, 4, '2009-03-07', 'BBD', 'GDT', 'GD', '2-2')`,

    `INSERT INTO BANGXH (MACLB, NAM, VONG, SOTRAN, THANG, HOA, THUA, HIEUSO, DIEM, HANG) VALUES
      ('BBD', 2009, 1, 1, 1, 0, 0, '3-0', 3, 1),
      ('BBD', 2009, 2, 2, 1, 0, 1, '3-5', 3, 2),
      ('BBD', 2009, 3, 3, 2, 0, 1, '4-5', 6, 1),
      ('BBD', 2009, 4, 4, 2, 1, 1, '6-7', 7, 1),
      ('GDT', 2009, 1, 1, 0, 1, 0, '1-1', 1, 3),
      ('GDT', 2009, 2, 1, 0, 1, 0, '1-1', 1, 4),
      ('GDT', 2009, 3, 2, 1, 1, 0, '3-1', 4, 2),
      ('GDT', 2009, 4, 3, 1, 2, 0, '5-1', 5, 2),
      ('KKH', 2009, 1, 1, 0, 1, 0, '1-1', 1, 2),
      ('KKH', 2009, 2, 2, 0, 2, 0, '3-3', 2, 3),
      ('KKH', 2009, 3, 3, 0, 2, 1, '3-4', 2, 4),
      ('KKH', 2009, 4, 4, 1, 2, 1, '4-4', 5, 3),
      ('SDN', 2009, 1, 1, 0, 0, 1, '0-3', 0, 5),
      ('SDN', 2009, 2, 2, 1, 1, 0, '2-5', 1, 5),
      ('SDN', 2009, 3, 2, 1, 1, 0, '2-5', 1, 5),
      ('SDN', 2009, 4, 2, 1, 1, 0, '2-5', 1, 5),
      ('TPY', 2009, 1, 0, 0, 0, 0, '0-0', 0, 4),
      ('TPY', 2009, 2, 1, 1, 0, 0, '5-0', 3, 1),
      ('TPY', 2009, 3, 2, 1, 0, 1, '5-2', 3, 3),
      ('TPY', 2009, 4, 3, 1, 0, 2, '5-3', 3, 4)`,
  ],
};

/**
 * QLBongDa dataset without pre-baked CHECK/UNIQUE constraints on CAUTHU(VITRI, SO),
 * QUOCGIA(TENQG), and TINH(TENTINH) so Lab 3.c constraint exercises and Lab 4 trigger
 * exercises are not masked by pre-existing backup constraints.
 */
export const QLBONGDA_LAB3C_UNCONSTRAINED_V1: SqlDatasetDefinition = {
  id: 'qlbongda-lab3c-unconstrained-v1',
  name: 'QLBongDa (Lab 3.c & Lab 4 — Chưa cài ràng buộc/trigger)',
  description:
    'Bản QLBongDa 9 bảng, 74 dòng bỏ sẵn CHECK(VITRI), UNIQUE(MACLB, SO), UNIQUE(TENQG), UNIQUE(TENTINH) để sinh viên tự cài đặt Constraint hoặc Trigger.',
  isTestFixture: false,
  seedStatements: [
    `CREATE TABLE QUOCGIA (
      MAQG VARCHAR(5) NOT NULL,
      TENQG VARCHAR(60) NOT NULL,
      PRIMARY KEY (MAQG)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE TINH (
      MATINH VARCHAR(5) NOT NULL,
      TENTINH VARCHAR(100) NOT NULL,
      PRIMARY KEY (MATINH)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    ...QLBONGDA_FULL_V1.seedStatements.slice(2, 4),

    `CREATE TABLE CAUTHU (
      MACT INT NOT NULL AUTO_INCREMENT,
      HOTEN VARCHAR(100) NOT NULL,
      VITRI VARCHAR(20) NOT NULL,
      NGAYSINH DATE DEFAULT NULL,
      DIACHI VARCHAR(200) DEFAULT NULL,
      MACLB VARCHAR(5) NOT NULL,
      MAQG VARCHAR(5) NOT NULL,
      SO INT NOT NULL,
      PRIMARY KEY (MACT),
      KEY fk_cauthu_clb (MACLB),
      KEY fk_cauthu_quocgia (MAQG),
      CONSTRAINT fk_cauthu_clb FOREIGN KEY (MACLB) REFERENCES CAULACBO (MACLB),
      CONSTRAINT fk_cauthu_quocgia FOREIGN KEY (MAQG) REFERENCES QUOCGIA (MAQG)
    ) ENGINE=InnoDB AUTO_INCREMENT=11 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    ...QLBONGDA_FULL_V1.seedStatements.slice(5),
  ],
};
