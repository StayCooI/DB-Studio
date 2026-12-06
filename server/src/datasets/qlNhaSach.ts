import type { SqlDatasetDefinition } from './fixtureQlbd.ts';

const QLN_CREATE_TABLES_NO_CHECK = [
  `CREATE TABLE SACH (
    MASACH VARCHAR(10) NOT NULL,
    TENSACH VARCHAR(200) NOT NULL,
    TACGIA VARCHAR(100) NULL,
    THELOAI VARCHAR(50) NULL,
    GIABIA DECIMAL(10, 0) NULL,
    NXB VARCHAR(100) NULL,
    CONSTRAINT pk_sach PRIMARY KEY (MASACH)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE DOCGIA (
    MADG VARCHAR(10) NOT NULL,
    HOTEN VARCHAR(100) NOT NULL,
    DCHI VARCHAR(200) NULL,
    SODT VARCHAR(15) NULL,
    NGSINH DATE NULL,
    LOAI VARCHAR(10) NULL,
    CONSTRAINT pk_docgia PRIMARY KEY (MADG)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE HOADON (
    SOHD VARCHAR(10) NOT NULL,
    NGAYHD DATE NULL,
    MADG VARCHAR(10) NULL,
    CONSTRAINT pk_hoadon PRIMARY KEY (SOHD),
    CONSTRAINT fk_hoadon_docgia FOREIGN KEY (MADG) REFERENCES DOCGIA(MADG)
      ON UPDATE CASCADE ON DELETE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE CTHOADON (
    SOHD VARCHAR(10) NOT NULL,
    MASACH VARCHAR(10) NOT NULL,
    SOLUONG INT NULL,
    CONSTRAINT pk_cthoadon PRIMARY KEY (SOHD, MASACH),
    CONSTRAINT fk_cthoadon_hoadon FOREIGN KEY (SOHD) REFERENCES HOADON(SOHD)
      ON UPDATE CASCADE ON DELETE RESTRICT,
    CONSTRAINT fk_cthoadon_sach FOREIGN KEY (MASACH) REFERENCES SACH(MASACH)
      ON UPDATE CASCADE ON DELETE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

const QLN_SEED_STATEMENTS = [
  `INSERT INTO SACH (MASACH, TENSACH, TACGIA, THELOAI, GIABIA, NXB) VALUES
    ('S001', 'Lập trình Python cơ bản', 'Nguyễn Văn A', 'IT', 150000, 'NXB Trẻ'),
    ('S002', 'Toán cao cấp tập 1', 'Trần Thị B', 'Toán', 85000, 'NXB GD'),
    ('S003', 'Văn học Việt Nam', 'Lê Văn C', 'Văn', 60000, 'NXB VH'),
    ('S004', 'Lập trình Java nâng cao', 'Nguyễn Văn A', 'IT', 200000, 'NXB Trẻ'),
    ('S005', 'Vật lý đại cương', 'Phạm Thị D', 'KHTN', 95000, 'NXB GD'),
    ('S006', 'Kỹ thuật lập trình C++', 'Trần Văn E', 'IT', 175000, 'NXB ĐHQG'),
    ('S007', 'Lịch sử Việt Nam', 'Lê Thị F', 'Sử', 70000, 'NXB VH'),
    ('S008', 'Nhập môn AI', 'Nguyễn Văn A', 'IT', 220000, 'NXB Trẻ')`,

  `INSERT INTO DOCGIA (MADG, HOTEN, DCHI, SODT, NGSINH, LOAI) VALUES
    ('DG001', 'Nguyễn Minh Khoa', '12 Lê Lợi, HN', '0912345678', '2000-03-05', 'SV'),
    ('DG002', 'Trần Thu Hương', '34 Bà Triệu, HN', '0923456789', '1999-07-12', 'SV'),
    ('DG003', 'Lê Đức Anh', '56 Nguyễn Trãi, HN', '0934567890', '1990-11-20', 'GV'),
    ('DG004', 'Phạm Quỳnh Nga', '78 Hoàng Hoa Thám, HN', '0945678901', '2002-09-08', 'SV'),
    ('DG005', 'Bùi Văn Hải', '90 Đội Cấn, HN', '0956789012', '1985-04-15', 'GV'),
    ('DG006', 'Hoàng Thị Mai', '22 Cầu Giấy, HN', '0967890123', '2001-06-30', 'SV')`,

  `INSERT INTO HOADON (SOHD, NGAYHD, MADG) VALUES
    ('HD001', '2022-03-10', 'DG001'),
    ('HD002', '2022-03-15', 'DG002'),
    ('HD003', '2022-03-22', 'DG001'),
    ('HD004', '2022-05-05', 'DG003'),
    ('HD005', '2022-05-10', 'DG004'),
    ('HD006', '2022-06-20', 'DG002'),
    ('HD007', '2022-07-15', 'DG001'),
    ('HD008', '2023-09-20', 'DG005'),
    ('HD009', '2023-10-10', 'DG006'),
    ('HD010', '2023-11-25', 'DG003')`,

  `INSERT INTO CTHOADON (SOHD, MASACH, SOLUONG) VALUES
    ('HD001', 'S001', 2),
    ('HD001', 'S004', 1),
    ('HD002', 'S002', 3),
    ('HD002', 'S005', 2),
    ('HD003', 'S001', 1),
    ('HD003', 'S006', 1),
    ('HD004', 'S003', 2),
    ('HD005', 'S004', 2),
    ('HD006', 'S002', 1),
    ('HD006', 'S007', 3),
    ('HD007', 'S001', 1),
    ('HD007', 'S008', 1),
    ('HD008', 'S005', 2),
    ('HD009', 'S001', 3),
    ('HD010', 'S003', 1),
    ('HD010', 'S008', 2)`,
];

export const QLNHASACH_EMPTY: SqlDatasetDefinition = {
  id: 'qlnhasach-empty',
  name: 'QLNhaSach (Schema trống — Câu 1)',
  description: 'CSDL trống dùng cho câu 1 (tạo cấu trúc 4 bảng SACH, DOCGIA, HOADON, CTHOADON).',
  isTestFixture: false,
  seedStatements: [],
};

export const QLNHASACH_SCHEMA_ONLY: SqlDatasetDefinition = {
  id: 'qlnhasach-schema-only',
  name: 'QLNhaSach (Chỉ có bảng — Câu 2)',
  description: 'Đã tạo sẵn 4 bảng và PK/FK (0 bản ghi) dùng cho câu 2 (INSERT dữ liệu).',
  isTestFixture: false,
  seedStatements: [...QLN_CREATE_TABLES_NO_CHECK],
};

export const QLNHASACH_SEEDED_NO_CHECK: SqlDatasetDefinition = {
  id: 'qlnhasach-seeded-no-check',
  name: 'QLNhaSach (Dữ liệu gốc, chưa CHECK SĐT — Câu 10)',
  description: '4 bảng + 40 dòng dữ liệu gốc từ đề CK 20252, chưa có CHECK số điện thoại trên DOCGIA.',
  isTestFixture: false,
  seedStatements: [...QLN_CREATE_TABLES_NO_CHECK, ...QLN_SEED_STATEMENTS],
};

export const QLNHASACH_FULL: SqlDatasetDefinition = {
  id: 'qlnhasach-full',
  name: 'QLNhaSach (Dữ liệu gốc đầy đủ — CK 20252)',
  description: '4 bảng + 40 dòng dữ liệu gốc từ đề CK 20252 (8 sách, 6 độc giả, 10 hóa đơn, 16 chi tiết).',
  isTestFixture: false,
  seedStatements: [
    ...QLN_CREATE_TABLES_NO_CHECK,
    `ALTER TABLE DOCGIA ADD CONSTRAINT chk_docgia_sodt CHECK (SODT IS NULL OR SODT REGEXP '^0[0-9]{9}$')`,
    ...QLN_SEED_STATEMENTS,
  ],
};

export const QLNHASACH_GRADE_EDGE_V1: SqlDatasetDefinition = {
  id: 'qlnhasach-grade-edge-v1',
  name: 'QLNhaSach (Kiểm thử biên, đồng hạng, VIP)',
  description: 'Dataset kiểm thử mở rộng: đồng hạng sách bán chạy 2022, độc giả chưa mua KHTN, VIP >3 hóa đơn vs >3 dòng chi tiết.',
  isTestFixture: true,
  seedStatements: [
    ...QLN_CREATE_TABLES_NO_CHECK,
    `INSERT INTO SACH (MASACH, TENSACH, TACGIA, THELOAI, GIABIA, NXB) VALUES
      ('S001', 'Lập trình Python cơ bản', 'Nguyễn Văn A', 'IT', 150000, 'NXB Trẻ'),
      ('S002', 'Toán cao cấp tập 1', 'Trần Thị B', 'Toán', 85000, 'NXB GD'),
      ('S003', 'Vật lý đại cương', 'Phạm Thị D', 'KHTN', 95000, 'NXB GD'),
      ('S004', 'Nhập môn AI', 'Nguyễn Văn A', 'IT', 300000, 'NXB Trẻ'),
      ('S005', 'Kinh tế lượng', 'Lê Văn C', 'Kinh tế', 120000, 'NXB GD')`,
    `INSERT INTO DOCGIA (MADG, HOTEN, DCHI, SODT, NGSINH, LOAI) VALUES
      ('DG001', 'Nguyễn Minh Khoa', '12 Lê Lợi, HN', '0912345678', '2000-03-05', 'SV'),
      ('DG002', 'Trần Thu Hương', '34 Bà Triệu, HN', '0923456789', '1999-07-12', 'SV'),
      ('DG003', 'Lê Đức Anh', '56 Nguyễn Trãi, HN', '0934567890', '1990-11-20', 'GV'),
      ('DG004', 'Phạm Quỳnh Nga', '78 Hoàng Hoa Thám, HN', '0945678901', '2002-09-08', 'SV'),
      ('DG005', 'Đặng Tuấn Kiệt', '10 Giải Phóng, HN', NULL, '2001-01-10', 'SV')`,
    `INSERT INTO HOADON (SOHD, NGAYHD, MADG) VALUES
      ('HD001', '2022-04-01', 'DG001'),
      ('HD002', '2022-06-01', 'DG002'),
      ('HD003', '2023-01-10', 'DG001'),
      ('HD004', '2023-02-10', 'DG001'),
      ('HD005', '2023-03-10', 'DG001'),
      ('HD006', '2023-04-10', 'DG001'),
      ('HD007', '2023-05-15', 'DG002'),
      ('HD008', '2023-06-20', 'DG003')`,
    `INSERT INTO CTHOADON (SOHD, MASACH, SOLUONG) VALUES
      ('HD001', 'S001', 4),
      ('HD002', 'S002', 4),
      ('HD002', 'S003', 1),
      ('HD003', 'S004', 1),
      ('HD004', 'S004', 1),
      ('HD005', 'S004', 1),
      ('HD006', 'S004', 1),
      ('HD007', 'S001', 1),
      ('HD007', 'S002', 2),
      ('HD007', 'S004', 3),
      ('HD007', 'S005', 1),
      ('HD008', 'S005', 2)`,
  ],
};

export const QLNHASACH_DATASETS: SqlDatasetDefinition[] = [
  QLNHASACH_EMPTY,
  QLNHASACH_SCHEMA_ONLY,
  QLNHASACH_SEEDED_NO_CHECK,
  QLNHASACH_FULL,
];

export const QLNHASACH_GRADING_DATASETS_BY_ID: Record<string, SqlDatasetDefinition> = {
  [QLNHASACH_EMPTY.id]: QLNHASACH_EMPTY,
  [QLNHASACH_SCHEMA_ONLY.id]: QLNHASACH_SCHEMA_ONLY,
  [QLNHASACH_SEEDED_NO_CHECK.id]: QLNHASACH_SEEDED_NO_CHECK,
  [QLNHASACH_FULL.id]: QLNHASACH_FULL,
  [QLNHASACH_GRADE_EDGE_V1.id]: QLNHASACH_GRADE_EDGE_V1,
};
