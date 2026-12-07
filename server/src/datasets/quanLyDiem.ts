import type { SqlDatasetDefinition } from './fixtureQlbd.ts';

const QUANLYDIEM_TABLES_NO_CHECK: string[] = [
  `CREATE TABLE HOCPHAN (
    MAHP VARCHAR(10) NOT NULL,
    TENHP VARCHAR(100) NOT NULL,
    SOTINCHI INT NOT NULL,
    CONSTRAINT pk_hocphan PRIMARY KEY (MAHP)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE SINHVIEN (
    MASV VARCHAR(10) NOT NULL,
    TENSV VARCHAR(100) NOT NULL,
    KHOA VARCHAR(20) NOT NULL,
    EMAIL VARCHAR(120) NULL,
    NGAYSINH DATE NULL,
    CONSTRAINT pk_sinhvien PRIMARY KEY (MASV)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE DIEMHP (
    MASV VARCHAR(10) NOT NULL,
    MAHP VARCHAR(10) NOT NULL,
    LANHOC INT NOT NULL,
    DIEM DECIMAL(4, 2) NOT NULL,
    HOCKY INT NOT NULL,
    NAMHOC VARCHAR(20) NOT NULL,
    CONSTRAINT pk_diemhp PRIMARY KEY (MASV, MAHP, LANHOC),
    CONSTRAINT fk_diemhp_sinhvien FOREIGN KEY (MASV) REFERENCES SINHVIEN(MASV)
      ON UPDATE CASCADE ON DELETE RESTRICT,
    CONSTRAINT fk_diemhp_hocphan FOREIGN KEY (MAHP) REFERENCES HOCPHAN(MAHP)
      ON UPDATE CASCADE ON DELETE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE DIEMRL (
    MASV VARCHAR(10) NOT NULL,
    HOCKY INT NOT NULL,
    NAMHOC VARCHAR(20) NOT NULL,
    DIEM INT NOT NULL,
    CONSTRAINT pk_diemrl PRIMARY KEY (MASV, HOCKY, NAMHOC),
    CONSTRAINT fk_diemrl_sinhvien FOREIGN KEY (MASV) REFERENCES SINHVIEN(MASV)
      ON UPDATE CASCADE ON DELETE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

const QUANLYDIEM_TABLES_WITH_CHECK: string[] = [
  ...QUANLYDIEM_TABLES_NO_CHECK.slice(0, 3),
  `CREATE TABLE DIEMRL (
    MASV VARCHAR(10) NOT NULL,
    HOCKY INT NOT NULL,
    NAMHOC VARCHAR(20) NOT NULL,
    DIEM INT NOT NULL,
    CONSTRAINT pk_diemrl PRIMARY KEY (MASV, HOCKY, NAMHOC),
    CONSTRAINT fk_diemrl_sinhvien FOREIGN KEY (MASV) REFERENCES SINHVIEN(MASV)
      ON UPDATE CASCADE ON DELETE RESTRICT,
    CONSTRAINT chk_diemrl_diem CHECK (DIEM BETWEEN 0 AND 100)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

const QUANLYDIEM_SEED_INSERTS: string[] = [
  `INSERT INTO HOCPHAN (MAHP, TENHP, SOTINCHI) VALUES
    ('HP001', 'Đại số', 3),
    ('HP002', 'Giải tích 1', 3),
    ('HP003', 'Giải tích 2', 2),
    ('HP004', 'Mạng máy tính', 4),
    ('HP005', 'Kinh tế học', 1),
    ('HP006', 'Tiếng Anh', 2),
    ('HP007', 'An toàn thông tin', 3),
    ('HP008', 'Khai phá dữ liệu', 2)`,

  `INSERT INTO SINHVIEN (MASV, TENSV, KHOA, EMAIL, NGAYSINH) VALUES
    ('SV001', 'Nguyễn Thị Linh', 'K64', 'linhNguyeN@gmail.com', '2001-03-15'),
    ('SV002', 'Lê Thị Hạnh', 'K63', 'hanh2000@gmail.com', '2000-05-05'),
    ('SV003', 'Hồ Quang Vinh', 'K60', 'vinh.hoquang@gmail.com', '1998-07-10'),
    ('SV004', 'Vũ Thị Ngọc', 'K61', 'ngoc.vuthi99@yahoo.com', '1999-05-22'),
    ('SV005', 'Phạm Thị Lan', 'K68', 'lan.phamthi@gmail.com', '2005-02-09'),
    ('SV006', 'Nguyễn Hữu Tài', 'K66', 'tai.nguyenhuu@gmail.com', '2002-08-19'),
    ('SV007', 'Ngô Đức Mạnh', 'K60', 'Manhngo@gmail.com', '1997-07-16'),
    ('SV008', 'Hoàng Thị Tuyết', 'K62', 'tuyet.hoang@gmail.com', '1999-12-05'),
    ('SV009', 'Trần Thị Nhung', 'K67', 'tranthinhung@gmail.com', '2004-01-03')`,

  `INSERT INTO DIEMHP (MASV, MAHP, LANHOC, DIEM, HOCKY, NAMHOC) VALUES
    ('SV006', 'HP001', 1, 3.0, 1, '2023-2024'),
    ('SV001', 'HP003', 1, 6.5, 2, '2023-2024'),
    ('SV003', 'HP005', 1, 9.0, 2, '2023-2024'),
    ('SV001', 'HP007', 1, 7.0, 1, '2024-2025'),
    ('SV005', 'HP008', 1, 8.5, 1, '2024-2025'),
    ('SV006', 'HP001', 2, 7.0, 2, '2024-2025')`,

  `INSERT INTO DIEMRL (MASV, HOCKY, NAMHOC, DIEM) VALUES
    ('SV001', 1, '2023-2024', 80),
    ('SV002', 2, '2023-2024', 30),
    ('SV003', 2, '2023-2024', 40),
    ('SV004', 1, '2024-2025', 80),
    ('SV005', 1, '2024-2025', 90),
    ('SV006', 2, '2024-2025', 60)`,
];

export const QUANLYDIEM_EMPTY: SqlDatasetDefinition = {
  id: 'quanlydiem-empty',
  name: 'QuanLyDiem (Schema trống — A.1)',
  description:
    'Sandbox trống (chưa có bảng) để thực hành tạo cấu trúc 4 bảng HOCPHAN, SINHVIEN, DIEMHP, DIEMRL.',
  isTestFixture: false,
  seedStatements: [],
};

export const QUANLYDIEM_SCHEMA_ONLY: SqlDatasetDefinition = {
  id: 'quanlydiem-schema-only',
  name: 'QuanLyDiem (Chưa có dữ liệu — A.2)',
  description:
    'Đã có cấu trúc 4 bảng HOCPHAN, SINHVIEN, DIEMHP, DIEMRL kèm PK/FK nhưng chưa có bản ghi nào.',
  isTestFixture: false,
  seedStatements: QUANLYDIEM_TABLES_NO_CHECK,
};

export const QUANLYDIEM_SEEDED_NO_CHECK: SqlDatasetDefinition = {
  id: 'quanlydiem-seeded-no-check',
  name: 'QuanLyDiem (Chưa có CHECK DIEMRL — B.1)',
  description:
    'Đã có đủ 4 bảng và dữ liệu mẫu gốc (8 học phần, 9 sinh viên, 6 DIEMHP, 6 DIEMRL), chưa có ràng buộc CHECK trên DIEMRL.',
  isTestFixture: false,
  seedStatements: [...QUANLYDIEM_TABLES_NO_CHECK, ...QUANLYDIEM_SEED_INSERTS],
};

export const QUANLYDIEM_FULL: SqlDatasetDefinition = {
  id: 'quanlydiem-full',
  name: 'QuanLyDiem (Đầy đủ — B.2–B.8)',
  description:
    'CSDL QuanLyDiem hoàn chỉnh theo đề Exam_Grade_easy.pdf (4 bảng, PK/FK/CHECK và toàn bộ dữ liệu mẫu gốc).',
  isTestFixture: false,
  seedStatements: [...QUANLYDIEM_TABLES_WITH_CHECK, ...QUANLYDIEM_SEED_INSERTS],
};

export const QUANLYDIEM_DATASETS: SqlDatasetDefinition[] = [
  QUANLYDIEM_EMPTY,
  QUANLYDIEM_SCHEMA_ONLY,
  QUANLYDIEM_SEEDED_NO_CHECK,
  QUANLYDIEM_FULL,
];
