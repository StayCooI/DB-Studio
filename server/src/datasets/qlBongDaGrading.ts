import type { SqlDatasetDefinition } from './fixtureQlbd.ts';
import { QLBONGDA_FULL_V1, QLBONGDA_LAB3C_UNCONSTRAINED_V1 } from './qlBongDaFull.ts';

/**
 * Synthetic QLBongDa dataset for grading edge cases:
 * - Club with >2 foreign players (BBD: 3), club with =2 (SDN: 2), club with 0 (HAGL, KKH)
 * - Club with 0 players (KKH)
 * - Coaches without phone in HLV_CLB (HLV01) and not in HLV_CLB (HLV06), VN coach not in HLV_CLB (HLV02)
 * - Home clean sheets in March (both MACLB1 & MACLB2 home), away clean sheet in March (excluded), multi-digit scores ('10-0')
 * - Tied top rank/points/goals/goal-diff at VONG=3 NAM=2009 (BBD & SDN), HANG > 6 & HANG < 3, NAM=2010 distractor
 */
export const QLBONGDA_GRADE_EDGE_V1: SqlDatasetDefinition = {
  id: 'qlbongda-grade-edge-v1',
  name: 'QLBongDa (Kiểm thử biên & đồng hạng)',
  description: 'Dữ liệu kiểm thử tổng hợp cho các bài truy vấn QLBongDa Lab 2 & Lab 3.',
  isTestFixture: true,
  seedStatements: [
    ...QLBONGDA_FULL_V1.seedStatements.slice(0, 9),

    `INSERT INTO QUOCGIA (MAQG, TENQG) VALUES
      ('ANH', 'Anh Quốc'),
      ('BDN', 'Bồ Đào Nha'),
      ('BRA', 'Bra-xin'),
      ('VN', 'Việt Nam')`,

    `INSERT INTO TINH (MATINH, TENTINH) VALUES
      ('BD', 'Bình Dương'),
      ('DN', 'Đà Nẵng'),
      ('GL', 'Gia Lai'),
      ('KH', 'Khánh Hòa')`,

    `INSERT INTO SANVD (MASAN, TENSAN, DIACHI) VALUES
      ('GD', 'Gò Đậu', 'Bình Dương'),
      ('CL', 'Chi Lăng', 'Đà Nẵng'),
      ('PL', 'Pleiku', 'Gia Lai'),
      ('NT', 'Nha Trang', 'Khánh Hòa')`,

    `INSERT INTO CAULACBO (MACLB, TENCLB, MASAN, MATINH) VALUES
      ('BBD', 'BECAMEX BÌNH DƯƠNG', 'GD', 'BD'),
      ('SDN', 'SHB ĐÀ NẴNG', 'CL', 'DN'),
      ('HAGL', 'HOÀNG ANH GIA LAI', 'PL', 'GL'),
      ('KKH', 'KHATOCO KHÁNH HÒA', 'NT', 'KH')`,

    `INSERT INTO CAUTHU (MACT, HOTEN, VITRI, NGAYSINH, DIACHI, MACLB, MAQG, SO) VALUES
      (1, 'Nguyễn Vũ Phong', 'Tiền vệ', '1990-02-20', NULL, 'BBD', 'VN', 17),
      (2, 'Trần Văn Santos', 'Thủ môn', '1990-10-21', NULL, 'BBD', 'BRA', 1),
      (3, 'Vidic', 'Hậu vệ', '1987-10-15', NULL, 'BBD', 'ANH', 3),
      (4, 'Deco', 'Tiền vệ', '1988-05-10', NULL, 'BBD', 'BDN', 20),
      (5, 'Ronaldo', 'Tiền vệ', '1989-12-12', NULL, 'SDN', 'BRA', 7),
      (6, 'Robinho', 'Tiền vệ', '1989-10-12', NULL, 'SDN', 'BRA', 8),
      (7, 'Lê Công Minh', 'Tiền đạo', '1991-06-01', NULL, 'SDN', 'VN', 9),
      (8, 'Nguyễn Công Vinh', 'Tiền đạo', '1992-03-10', NULL, 'HAGL', 'VN', 7),
      (9, 'Nguyễn Minh Công', 'Hậu vệ', '1993-01-15', NULL, 'HAGL', 'VN', 4)`,

    `INSERT INTO HUANLUYENVIEN (MAHLV, TENHLV, NGAYSINH, DIACHI, DIENTHOAI, MAQG) VALUES
      ('HLV01', 'Phạm Minh Đức', '1971-05-20', 'Bình Dương', NULL, 'VN'),
      ('HLV02', 'Nguyễn Hữu Thắng', '1974-05-20', 'Nghệ An', '0901112233', 'VN'),
      ('HLV03', 'Lê Huỳnh Đức', '1969-05-20', 'Đà Nẵng', '0902223344', 'VN'),
      ('HLV04', 'Trần Văn Phúc', '1975-01-01', 'Đà Nẵng', '0903334455', 'VN'),
      ('HLV05', 'Vital', '1971-05-20', 'Gia Lai', '0904445566', 'BDN'),
      ('HLV06', 'Hoàng Anh Tuấn', '1968-04-10', 'Khánh Hòa', NULL, 'VN')`,

    `INSERT INTO HLV_CLB (MAHLV, MACLB, VAITRO) VALUES
      ('HLV01', 'BBD', 'HLV Chính'),
      ('HLV03', 'SDN', 'HLV Chính'),
      ('HLV04', 'SDN', 'HLV thủ môn'),
      ('HLV05', 'HAGL', 'HLV Chính')`,

    `INSERT INTO TRANDAU (MATRAN, NAM, VONG, NGAYTD, MACLB1, MACLB2, MASAN, KETQUA) VALUES
      (1, 2009, 2, '2009-02-16', 'BBD', 'HAGL', 'GD', '10-0'),
      (2, 2009, 3, '2009-03-05', 'BBD', 'SDN', 'GD', '2-0'),
      (3, 2009, 3, '2009-03-10', 'SDN', 'KKH', 'NT', '0-1'),
      (4, 2009, 3, '2009-03-15', 'HAGL', 'BBD', 'PL', '0-2'),
      (5, 2010, 3, '2010-03-05', 'BBD', 'KKH', 'GD', '1-0'),
      (6, 2009, 1, '2009-02-20', 'SDN', 'KKH', 'NT', '0-1')`,

    `INSERT INTO BANGXH (MACLB, NAM, VONG, SOTRAN, THANG, HOA, THUA, HIEUSO, DIEM, HANG) VALUES
      ('BBD', 2009, 3, 3, 2, 1, 0, '12-2', 7, 1),
      ('SDN', 2009, 3, 3, 2, 1, 0, '12-2', 7, 1),
      ('HAGL', 2009, 3, 3, 1, 0, 2, '3-5', 3, 7),
      ('KKH', 2009, 3, 3, 0, 1, 2, '1-8', 1, 8),
      ('HAGL', 2010, 3, 3, 3, 0, 0, '15-0', 9, 1)`,
  ],
};

/**
 * Synthetic QLBongDa dataset for SQL division queries (3.b.4 & 3.b.5):
 * - BBD played all 3 other clubs at home in 2009 (passes both 3.b.4 and 3.b.5)
 * - SDN played all 3 other clubs in 2009, mix of home & away (passes 3.b.4 only, not 3.b.5)
 * - HAGL only played BBD and SDN in 2009 (played KKH in 2010 -> fails both in 2009)
 */
export const QLBONGDA_GRADE_DIVISION_V1: SqlDatasetDefinition = {
  id: 'qlbongda-grade-division-v1',
  name: 'QLBongDa (Kiểm thử phép chia SQL)',
  description: 'Dữ liệu kiểm thử phép chia sân nhà và cả sân nhà/sân khách năm 2009.',
  isTestFixture: true,
  seedStatements: [
    ...QLBONGDA_FULL_V1.seedStatements.slice(0, 9),

    `INSERT INTO TINH (MATINH, TENTINH) VALUES
      ('BD', 'Bình Dương'),
      ('DN', 'Đà Nẵng'),
      ('GL', 'Gia Lai'),
      ('KH', 'Khánh Hòa')`,

    `INSERT INTO SANVD (MASAN, TENSAN, DIACHI) VALUES
      ('GD', 'Gò Đậu', 'Bình Dương'),
      ('CL', 'Chi Lăng', 'Đà Nẵng'),
      ('PL', 'Pleiku', 'Gia Lai'),
      ('NT', 'Nha Trang', 'Khánh Hòa')`,

    `INSERT INTO CAULACBO (MACLB, TENCLB, MASAN, MATINH) VALUES
      ('BBD', 'BECAMEX BÌNH DƯƠNG', 'GD', 'BD'),
      ('SDN', 'SHB ĐÀ NẴNG', 'CL', 'DN'),
      ('HAGL', 'HOÀNG ANH GIA LAI', 'PL', 'GL'),
      ('KKH', 'KHATOCO KHÁNH HÒA', 'NT', 'KH')`,

    `INSERT INTO TRANDAU (MATRAN, NAM, VONG, NGAYTD, MACLB1, MACLB2, MASAN, KETQUA) VALUES
      (1, 2009, 1, '2009-02-01', 'BBD', 'SDN', 'GD', '1-0'),
      (2, 2009, 2, '2009-02-08', 'BBD', 'HAGL', 'GD', '2-1'),
      (3, 2009, 3, '2009-02-15', 'BBD', 'KKH', 'GD', '3-0'),
      (4, 2009, 4, '2009-02-22', 'SDN', 'HAGL', 'CL', '1-1'),
      (5, 2009, 5, '2009-03-01', 'KKH', 'SDN', 'NT', '0-2'),
      (6, 2010, 1, '2010-02-01', 'HAGL', 'KKH', 'PL', '1-0')`,
  ],
};

/**
 * Synthetic QLBongDa dataset for trigger limit tests (4.b.4 max 8 foreign players, 4.b.8 max 2 head coaches):
 * - BBD has 8 foreign players (MAQG <> 'VN') and 2 'HLV Chính' (HLV01, HLV06)
 * - SDN has 2 foreign players and 1 'HLV Chính' (HLV02); HLV05 is free for assignment
 */
export const QLBONGDA_LAB4_FOREIGN8_V1: SqlDatasetDefinition = {
  id: 'qlbongda-lab4-foreign8-v1',
  name: 'QLBongDa (Kiểm thử giới hạn 8 ngoại binh & 2 HLV chính)',
  description: 'Dữ liệu kiểm thử trigger giới hạn số cầu thủ nước ngoài (8) và HLV chính (2).',
  isTestFixture: true,
  seedStatements: [
    ...QLBONGDA_LAB3C_UNCONSTRAINED_V1.seedStatements.slice(0, 9),
    ...QLBONGDA_LAB3C_UNCONSTRAINED_V1.seedStatements.slice(9, 13),

    `INSERT INTO CAUTHU (MACT, HOTEN, VITRI, NGAYSINH, DIACHI, MACLB, MAQG, SO) VALUES
      (1, 'Nguyễn Vũ Phong', 'Tiền vệ', '1990-02-20', NULL, 'BBD', 'VN', 17),
      (2, 'Foreign BBD 1', 'Tiền đạo', '1992-03-10', NULL, 'BBD', 'BRA', 11),
      (3, 'Foreign BBD 2', 'Tiền vệ', '1991-03-10', NULL, 'BBD', 'BRA', 12),
      (4, 'Foreign BBD 3', 'Hậu vệ', '1990-03-10', NULL, 'BBD', 'ANH', 13),
      (5, 'Foreign BBD 4', 'Trung vệ', '1989-03-10', NULL, 'BBD', 'BDN', 14),
      (6, 'Foreign BBD 5', 'Thủ môn', '1988-03-10', NULL, 'BBD', 'TBN', 15),
      (7, 'Foreign BBD 6', 'Tiền vệ', '1993-03-10', NULL, 'BBD', 'THA', 16),
      (8, 'Foreign BBD 7', 'Tiền đạo', '1994-03-10', NULL, 'BBD', 'ITA', 18),
      (9, 'Foreign BBD 8', 'Hậu vệ', '1995-03-10', NULL, 'BBD', 'BRA', 19),
      (10, 'Ronaldo', 'Tiền vệ', '1989-12-12', NULL, 'SDN', 'BRA', 7),
      (11, 'Robinho', 'Tiền vệ', '1989-10-12', NULL, 'SDN', 'BRA', 8)`,

    ...QLBONGDA_LAB3C_UNCONSTRAINED_V1.seedStatements.slice(14, 15),

    `INSERT INTO HLV_CLB (MAHLV, MACLB, VAITRO) VALUES
      ('HLV01', 'BBD', 'HLV Chính'),
      ('HLV06', 'BBD', 'HLV Chính'),
      ('HLV02', 'SDN', 'HLV Chính'),
      ('HLV03', 'HAGL', 'HLV Chính'),
      ('HLV04', 'KKH', 'HLV Chính')`,
  ],
};

export const QLBONGDA_GRADING_DATASETS: SqlDatasetDefinition[] = [
  QLBONGDA_FULL_V1,
  QLBONGDA_LAB3C_UNCONSTRAINED_V1,
  QLBONGDA_GRADE_EDGE_V1,
  QLBONGDA_GRADE_DIVISION_V1,
  QLBONGDA_LAB4_FOREIGN8_V1,
];

export const QLBONGDA_GRADING_DATASETS_BY_ID: Record<string, SqlDatasetDefinition> =
  Object.fromEntries(QLBONGDA_GRADING_DATASETS.map((ds) => [ds.id, ds]));
