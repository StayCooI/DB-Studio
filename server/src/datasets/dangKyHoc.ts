import type { SqlDatasetDefinition } from './fixtureQlbd.ts';

const DKH_CREATE_TABLES_NO_CHECK = [
  `CREATE TABLE HOCPHAN (
    MAHP VARCHAR(10) NOT NULL,
    TENHP VARCHAR(100) NOT NULL,
    LOAIHP VARCHAR(30) NOT NULL,
    SOTINCHI INT NOT NULL,
    CONSTRAINT pk_dkh_hocphan PRIMARY KEY (MAHP)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE LOPHOCPHAN (
    MALHP VARCHAR(10) NOT NULL,
    MAHP VARCHAR(10) NOT NULL,
    HOCKY INT NOT NULL,
    NAMHOC VARCHAR(20) NOT NULL,
    CONSTRAINT pk_dkh_lophocphan PRIMARY KEY (MALHP),
    CONSTRAINT fk_dkh_lhp_hp FOREIGN KEY (MAHP) REFERENCES HOCPHAN(MAHP)
      ON UPDATE CASCADE ON DELETE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE SINHVIEN (
    MASV VARCHAR(10) NOT NULL,
    TENSV VARCHAR(100) NOT NULL,
    EMAIL VARCHAR(120) NULL,
    SDT VARCHAR(15) NULL,
    NGAYSINH DATE NULL,
    CONSTRAINT pk_dkh_sinhvien PRIMARY KEY (MASV)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE DANGKY (
    MASV VARCHAR(10) NOT NULL,
    MALHP VARCHAR(10) NOT NULL,
    CONSTRAINT pk_dkh_dangky PRIMARY KEY (MASV, MALHP),
    CONSTRAINT fk_dkh_dk_sv FOREIGN KEY (MASV) REFERENCES SINHVIEN(MASV)
      ON UPDATE CASCADE ON DELETE RESTRICT,
    CONSTRAINT fk_dkh_dk_lhp FOREIGN KEY (MALHP) REFERENCES LOPHOCPHAN(MALHP)
      ON UPDATE CASCADE ON DELETE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

const DKH_SEED_STATEMENTS = [
  `INSERT INTO HOCPHAN (MAHP, TENHP, LOAIHP, SOTINCHI) VALUES
    ('HP001', 'Đại số', 'Đại cương', 3),
    ('HP002', 'Giải tích 1', 'Đại cương', 3),
    ('HP003', 'Giải tích 2', 'Đại cương', 2),
    ('HP004', 'Mạng máy tính', 'Cơ sở', 4),
    ('HP005', 'Kinh tế học', 'Tự chọn', 1),
    ('HP006', 'Tiếng Anh', 'Tự chọn', 2),
    ('HP007', 'An toàn thông tin', 'Chuyên ngành', 3),
    ('HP008', 'Khai phá dữ liệu', 'Chuyên ngành', 2)`,

  `INSERT INTO LOPHOCPHAN (MALHP, MAHP, HOCKY, NAMHOC) VALUES
    ('23110', 'HP001', 1, '2023-2024'),
    ('23211', 'HP001', 2, '2023-2024'),
    ('23251', 'HP005', 2, '2023-2024'),
    ('24170', 'HP007', 1, '2024-2025'),
    ('24181', 'HP008', 1, '2024-2025'),
    ('24280', 'HP008', 2, '2024-2025')`,

  `INSERT INTO SINHVIEN (MASV, TENSV, EMAIL, SDT, NGAYSINH) VALUES
    ('SV001', 'Nguyễn Văn Nam', 'nvn@gmail.com', '0901123456', '2001-03-15'),
    ('SV002', 'Trần Thị Nhung', 'ttn@gmail.com', '0901987654', '2000-05-05'),
    ('SV003', 'Phạm Minh Khoa', 'pmk@gmail.com', '0901234987', '1998-07-10'),
    ('SV004', 'Hoàng Văn Dũng', 'hvd@gmail.com', '0901999001', '1999-05-22'),
    ('SV005', 'Lê Thị Hạnh', 'lth@gmail.com', '0901334987', '2005-02-09'),
    ('SV006', 'Vũ Minh Hiếu', 'vmh@gmail.com', '0901623455', '2002-08-19'),
    ('SV007', 'Nguyễn Thị Linh', 'ntl@gmail.com', '0901989060', '1997-07-16'),
    ('SV008', 'Ngô Đức Mạnh', 'ndm@gmail.com', '0901777666', '1999-12-05'),
    ('SV009', 'Ngô Thị Hiền', 'nth@gmail.com', '0901655111', '2004-01-03')`,

  `INSERT INTO DANGKY (MASV, MALHP) VALUES
    ('SV005', '23110'),
    ('SV006', '23110'),
    ('SV006', '23251'),
    ('SV009', '23251'),
    ('SV001', '23110'),
    ('SV001', '24170'),
    ('SV001', '24181'),
    ('SV001', '24280')`,
];

export const DANGKYHOC_EMPTY: SqlDatasetDefinition = {
  id: 'dangkyhoc-empty',
  name: 'DangKyHoc (Schema trống — A.1)',
  description: 'CSDL trống dùng cho câu A.1 (tạo 4 bảng HOCPHAN, LOPHOCPHAN, SINHVIEN, DANGKY).',
  isTestFixture: false,
  seedStatements: [],
};

export const DANGKYHOC_SCHEMA_ONLY: SqlDatasetDefinition = {
  id: 'dangkyhoc-schema-only',
  name: 'DangKyHoc (Chỉ có bảng — A.2)',
  description: 'Đã tạo sẵn 4 bảng và PK/FK (0 bản ghi) dùng cho câu A.2.',
  isTestFixture: false,
  seedStatements: [...DKH_CREATE_TABLES_NO_CHECK],
};

export const DANGKYHOC_SEEDED_NO_CHECK: SqlDatasetDefinition = {
  id: 'dangkyhoc-seeded-no-check',
  name: 'DangKyHoc (Chưa CHECK LOAIHP — B.1)',
  description: '4 bảng + 31 dòng dữ liệu gốc CK 20242, chưa có CHECK LOAIHP.',
  isTestFixture: false,
  seedStatements: [...DKH_CREATE_TABLES_NO_CHECK, ...DKH_SEED_STATEMENTS],
};

export const DANGKYHOC_FULL: SqlDatasetDefinition = {
  id: 'dangkyhoc-full',
  name: 'DangKyHoc (Dữ liệu gốc đầy đủ — CK 20242)',
  description: '4 bảng + 31 dòng dữ liệu gốc CK 20242 (8 học phần, 6 lớp, 9 sinh viên, 8 đăng ký).',
  isTestFixture: false,
  seedStatements: [
    ...DKH_CREATE_TABLES_NO_CHECK,
    `ALTER TABLE HOCPHAN ADD CONSTRAINT chk_dkh_loaihp CHECK (LOAIHP IN ('Đại cương', 'Cơ sở', 'Chuyên ngành', 'Tự chọn'))`,
    ...DKH_SEED_STATEMENTS,
  ],
};

export const DANGKYHOC_GRADE_EDGE_V1: SqlDatasetDefinition = {
  id: 'dangkyhoc-grade-edge-v1',
  name: 'DangKyHoc (Kiểm thử phép chia, trùng lớp, >24 tín chỉ)',
  description: 'Dataset kiểm thử mở rộng cho DangKyHoc: phép chia Đại cương, đăng ký nhiều lớp cùng MAHP, tổng tín chỉ > 24, chuyên ngành.',
  isTestFixture: true,
  seedStatements: [
    ...DKH_CREATE_TABLES_NO_CHECK,
    `INSERT INTO HOCPHAN (MAHP, TENHP, LOAIHP, SOTINCHI) VALUES
      ('HP001', 'Đại số', 'Đại cương', 10),
      ('HP002', 'Giải tích 1', 'Đại cương', 10),
      ('HP003', 'Vật lý', 'Cơ sở', 5),
      ('HP004', 'An toàn thông tin', 'Chuyên ngành', 3),
      ('HP005', 'Khai phá dữ liệu', 'Chuyên ngành', 3)`,
    `INSERT INTO LOPHOCPHAN (MALHP, MAHP, HOCKY, NAMHOC) VALUES
      ('23101', 'HP001', 1, '2023-2024'),
      ('23201', 'HP001', 2, '2023-2024'),
      ('23202', 'HP002', 2, '2023-2024'),
      ('23203', 'HP003', 2, '2023-2024'),
      ('24104', 'HP004', 1, '2024-2025'),
      ('24204', 'HP004', 2, '2024-2025'),
      ('24205', 'HP005', 2, '2024-2025')`,
    `INSERT INTO SINHVIEN (MASV, TENSV, EMAIL, SDT, NGAYSINH) VALUES
      ('SV001', 'Nguyễn Văn Nam', 'nvn@gmail.com', '0901123456', '2001-03-15'),
      ('SV002', 'Trần Thị Nhung', 'ttn@gmail.com', '0901987654', '2000-05-05'),
      ('SV003', 'Phạm Minh Khoa', 'pmk@gmail.com', '0901234987', '1998-07-10'),
      ('SV004', 'Hoàng Văn Dũng', 'hvd@gmail.com', '0901999001', '1999-05-22')`,
    `INSERT INTO DANGKY (MASV, MALHP) VALUES
      ('SV001', '23101'),
      ('SV001', '23201'),
      ('SV001', '23202'),
      ('SV001', '23203'),
      ('SV001', '24104'),
      ('SV001', '24204'),
      ('SV002', '23201'),
      ('SV002', '23202'),
      ('SV002', '24205'),
      ('SV003', '23101'),
      ('SV003', '23201')`,
  ],
};

export const DANGKYHOC_DATASETS: SqlDatasetDefinition[] = [
  DANGKYHOC_EMPTY,
  DANGKYHOC_SCHEMA_ONLY,
  DANGKYHOC_SEEDED_NO_CHECK,
  DANGKYHOC_FULL,
];

export const DANGKYHOC_GRADING_DATASETS_BY_ID: Record<string, SqlDatasetDefinition> = {
  [DANGKYHOC_EMPTY.id]: DANGKYHOC_EMPTY,
  [DANGKYHOC_SCHEMA_ONLY.id]: DANGKYHOC_SCHEMA_ONLY,
  [DANGKYHOC_SEEDED_NO_CHECK.id]: DANGKYHOC_SEEDED_NO_CHECK,
  [DANGKYHOC_FULL.id]: DANGKYHOC_FULL,
  [DANGKYHOC_GRADE_EDGE_V1.id]: DANGKYHOC_GRADE_EDGE_V1,
};
