import { DATASETS_BY_ID, type SqlDatasetDefinition } from './fixtureQlbd.ts';
import { QUANLYDIEM_FULL } from './quanLyDiem.ts';

// Reuse exact schema DDL from QUANLYDIEM_FULL (first 4 statements are CREATE TABLE)
const QUANLYDIEM_SCHEMA_DDL = QUANLYDIEM_FULL.seedStatements.slice(0, 4);

/**
 * Synthetic grading dataset #1 (`quanlydiem-grade-edge-v1`):
 * - Students with retakes (SV004 takes HP002 4 times -> COUNT(*)=4 vs COUNT(DISTINCT MASV)=1)
 * - Students with 0 courses (SV007, SV008)
 * - Courses with 0 students (HP005, HP006)
 * - Unique leader for B.5 (HP001 has 3 distinct students)
 * - B.6 positive (SV001, even with failing 2024-2025 course) & boundary negatives (7.0, 70, partial fail, no courses in 2023-2024, wrong year DIEMRL)
 * - B.7 HK1 2023-2024 AVG = 70.00 with below (50, 60), equal (70), above (75, 80, 85), plus other semester/year noise
 */
export const QUANLYDIEM_GRADE_EDGE_V1: SqlDatasetDefinition = {
  id: 'quanlydiem-grade-edge-v1',
  name: 'QuanLyDiem (Kiểm thử biên tổng hợp)',
  description:
    'Dataset kiểm thử tổng hợp cho B.2–B.7: học lại nhiều lần, SV chưa học môn nào, HP chưa có SV, ngưỡng 7/70, nhiều năm học, trung bình điểm rèn luyện.',
  isTestFixture: true,
  seedStatements: [
    ...QUANLYDIEM_SCHEMA_DDL,
    `INSERT INTO HOCPHAN (MAHP, TENHP, SOTINCHI) VALUES
      ('HP001', 'Đại số', 3),
      ('HP002', 'Giải tích 1', 3),
      ('HP003', 'Giải tích 2', 2),
      ('HP004', 'Mạng máy tính', 4),
      ('HP005', 'Kinh tế học', 1),
      ('HP006', 'Tiếng Anh', 2)`,

    `INSERT INTO SINHVIEN (MASV, TENSV, KHOA, EMAIL, NGAYSINH) VALUES
      ('SV001', 'Nguyễn Thị Linh', 'K64', 'linh@gmail.com', '2001-03-15'),
      ('SV002', 'Lê Thị Hạnh', 'K63', 'hanh@gmail.com', '2000-05-05'),
      ('SV003', 'Hồ Quang Vinh', 'K60', 'vinh@gmail.com', '1998-07-10'),
      ('SV004', 'Vũ Thị Ngọc', 'K61', 'ngoc@yahoo.com', '1999-05-22'),
      ('SV005', 'Phạm Thị Lan', 'K68', 'lan@gmail.com', '2005-02-09'),
      ('SV006', 'Nguyễn Hữu Tài', 'K66', 'tai@gmail.com', '2002-08-19'),
      ('SV007', 'Ngô Đức Mạnh', 'K60', 'manh@gmail.com', '1997-07-16'),
      ('SV008', 'Hoàng Thị Tuyết', 'K62', NULL, '1999-12-05')`,

    `INSERT INTO DIEMHP (MASV, MAHP, LANHOC, DIEM, HOCKY, NAMHOC) VALUES
      ('SV001', 'HP001', 1, 7.50, 1, '2023-2024'),
      ('SV001', 'HP003', 1, 8.50, 2, '2023-2024'),
      ('SV001', 'HP002', 1, 5.00, 1, '2024-2025'),
      ('SV002', 'HP001', 1, 7.00, 1, '2023-2024'),
      ('SV002', 'HP003', 1, 9.00, 2, '2023-2024'),
      ('SV003', 'HP001', 1, 8.50, 1, '2023-2024'),
      ('SV004', 'HP002', 1, 6.00, 1, '2023-2024'),
      ('SV004', 'HP003', 1, 8.50, 2, '2023-2024'),
      ('SV004', 'HP002', 2, 7.50, 1, '2024-2025'),
      ('SV004', 'HP002', 3, 8.00, 2, '2024-2025'),
      ('SV004', 'HP002', 4, 8.50, 1, '2025-2026'),
      ('SV005', 'HP004', 1, 9.00, 1, '2024-2025'),
      ('SV006', 'HP004', 1, 8.50, 1, '2023-2024')`,

    `INSERT INTO DIEMRL (MASV, HOCKY, NAMHOC, DIEM) VALUES
      ('SV001', 1, '2023-2024', 75),
      ('SV001', 2, '2023-2024', 85),
      ('SV002', 1, '2023-2024', 85),
      ('SV003', 1, '2023-2024', 70),
      ('SV004', 1, '2023-2024', 50),
      ('SV005', 2, '2023-2024', 95),
      ('SV006', 1, '2023-2024', 60),
      ('SV006', 1, '2024-2025', 90),
      ('SV007', 1, '2023-2024', 60),
      ('SV008', 1, '2023-2024', 80)`,
  ],
};

/**
 * Synthetic grading dataset #2 (`quanlydiem-grade-tie-v1`):
 * - Specifically tests tied top-N courses in B.5 (HP001 & HP003 tied at 2 distinct students, HP002 has 1 student with 3 retakes)
 * - Also provides a second non-empty dataset for B.2–B.7
 */
export const QUANLYDIEM_GRADE_TIE_V1: SqlDatasetDefinition = {
  id: 'quanlydiem-grade-tie-v1',
  name: 'QuanLyDiem (Kiểm thử đồng hạng)',
  description:
    'Dataset kiểm thử đồng hạng cho B.5 (HP001 và HP003 cùng dẫn đầu với 2 sinh viên; HP002 có 1 sinh viên học 3 lần).',
  isTestFixture: true,
  seedStatements: [
    ...QUANLYDIEM_SCHEMA_DDL,
    `INSERT INTO HOCPHAN (MAHP, TENHP, SOTINCHI) VALUES
      ('HP001', 'Đại số', 3),
      ('HP002', 'Giải tích 1', 3),
      ('HP003', 'Giải tích 2', 2),
      ('HP004', 'Mạng máy tính', 4)`,

    `INSERT INTO SINHVIEN (MASV, TENSV, KHOA, EMAIL, NGAYSINH) VALUES
      ('SV001', 'Nguyễn Thị Linh', 'K64', 'linh@gmail.com', '2001-03-15'),
      ('SV002', 'Lê Thị Hạnh', 'K63', 'hanh@gmail.com', '2000-05-05'),
      ('SV003', 'Hồ Quang Vinh', 'K60', 'vinh@gmail.com', '1998-07-10'),
      ('SV004', 'Vũ Thị Ngọc', 'K61', 'ngoc@yahoo.com', '1999-05-22')`,

    `INSERT INTO DIEMHP (MASV, MAHP, LANHOC, DIEM, HOCKY, NAMHOC) VALUES
      ('SV001', 'HP001', 1, 8.00, 1, '2023-2024'),
      ('SV002', 'HP001', 1, 6.50, 1, '2023-2024'),
      ('SV001', 'HP003', 1, 9.00, 2, '2023-2024'),
      ('SV003', 'HP003', 1, 8.50, 2, '2023-2024'),
      ('SV004', 'HP002', 1, 4.00, 1, '2023-2024'),
      ('SV004', 'HP002', 2, 5.50, 2, '2023-2024'),
      ('SV004', 'HP002', 3, 7.50, 1, '2024-2025')`,

    `INSERT INTO DIEMRL (MASV, HOCKY, NAMHOC, DIEM) VALUES
      ('SV001', 1, '2023-2024', 90),
      ('SV002', 1, '2023-2024', 80),
      ('SV003', 1, '2023-2024', 50),
      ('SV004', 1, '2023-2024', 60)`,
  ],
};

/**
 * Synthetic grading dataset #3 (`quanlydiem-grade-b8-v1`):
 * Specifically tests B.8 ("đã học lại hơn 2 lần"):
 * - SV001: 1 course, 1 time (negative under both interpretations)
 * - SV002: 1 course, 2 times (negative under both interpretations)
 * - SV003: 1 course (HP002), 3 times (positive under total > 2; negative under retakes > 2)
 * - SV004: 1 course (HP003), 4 times (positive under both interpretations)
 * - SV005: 3 different courses, 2 + 2 + 1 = 5 total DIEMHP rows, max 2 per course (negative - catches GROUP BY MASV without MAHP)
 * - SV006: 2 courses (HP001 x4 and HP004 x4) satisfying both interpretations (tests DISTINCT deduplication)
 */
export const QUANLYDIEM_GRADE_B8_V1: SqlDatasetDefinition = {
  id: 'quanlydiem-grade-b8-v1',
  name: 'QuanLyDiem (Kiểm thử Stored Procedure B.8)',
  description:
    'Dataset kiểm thử tổng hợp cho B.8: 1/2/3/4 lần học cùng môn, nhiều môn nhưng không đủ lần học lại, và SV thỏa mãn trên nhiều môn (kiểm tra DISTINCT).',
  isTestFixture: true,
  seedStatements: [
    ...QUANLYDIEM_SCHEMA_DDL,
    `INSERT INTO HOCPHAN (MAHP, TENHP, SOTINCHI) VALUES
      ('HP001', 'Đại số', 3),
      ('HP002', 'Giải tích 1', 3),
      ('HP003', 'Giải tích 2', 2),
      ('HP004', 'Mạng máy tính', 4)`,

    `INSERT INTO SINHVIEN (MASV, TENSV, KHOA, EMAIL, NGAYSINH) VALUES
      ('SV001', 'Nguyễn Văn An', 'K64', 'an@gmail.com', '2001-01-10'),
      ('SV002', 'Trần Thị Bình', 'K64', 'binh@gmail.com', '2001-02-11'),
      ('SV003', 'Lê Hoàng Cường', 'K65', 'cuong@gmail.com', '2002-03-12'),
      ('SV004', 'Phạm Minh Dũng', 'K65', 'dung@gmail.com', '2002-04-13'),
      ('SV005', 'Hoàng Lan Anh', 'K66', 'lananh@gmail.com', '2003-05-14'),
      ('SV006', 'Vũ Đức Hải', 'K66', 'hai@gmail.com', '2003-06-15')`,

    `INSERT INTO DIEMHP (MASV, MAHP, LANHOC, DIEM, HOCKY, NAMHOC) VALUES
      ('SV001', 'HP001', 1, 8.00, 1, '2023-2024'),

      ('SV002', 'HP001', 1, 4.00, 1, '2023-2024'),
      ('SV002', 'HP001', 2, 7.50, 2, '2023-2024'),

      ('SV003', 'HP002', 1, 3.00, 1, '2022-2023'),
      ('SV003', 'HP002', 2, 4.50, 2, '2022-2023'),
      ('SV003', 'HP002', 3, 7.00, 1, '2023-2024'),

      ('SV004', 'HP003', 1, 2.50, 1, '2022-2023'),
      ('SV004', 'HP003', 2, 3.50, 2, '2022-2023'),
      ('SV004', 'HP003', 3, 4.00, 1, '2023-2024'),
      ('SV004', 'HP003', 4, 6.50, 2, '2023-2024'),

      ('SV005', 'HP001', 1, 4.00, 1, '2022-2023'),
      ('SV005', 'HP001', 2, 6.00, 2, '2022-2023'),
      ('SV005', 'HP002', 1, 4.50, 1, '2023-2024'),
      ('SV005', 'HP002', 2, 7.00, 2, '2023-2024'),
      ('SV005', 'HP003', 1, 8.00, 1, '2024-2025'),

      ('SV006', 'HP001', 1, 2.00, 1, '2022-2023'),
      ('SV006', 'HP001', 2, 3.00, 2, '2022-2023'),
      ('SV006', 'HP001', 3, 4.00, 1, '2023-2024'),
      ('SV006', 'HP001', 4, 6.50, 2, '2023-2024'),
      ('SV006', 'HP004', 1, 3.00, 1, '2022-2023'),
      ('SV006', 'HP004', 2, 3.50, 2, '2022-2023'),
      ('SV006', 'HP004', 3, 4.50, 1, '2023-2024'),
      ('SV006', 'HP004', 4, 7.50, 2, '2023-2024')`,
  ],
};

export const GRADING_DATASETS_BY_ID: Record<string, SqlDatasetDefinition> = {
  ...DATASETS_BY_ID,
  [QUANLYDIEM_GRADE_EDGE_V1.id]: QUANLYDIEM_GRADE_EDGE_V1,
  [QUANLYDIEM_GRADE_TIE_V1.id]: QUANLYDIEM_GRADE_TIE_V1,
  [QUANLYDIEM_GRADE_B8_V1.id]: QUANLYDIEM_GRADE_B8_V1,
};
