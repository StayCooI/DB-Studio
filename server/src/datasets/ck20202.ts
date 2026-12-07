import type { SqlDatasetDefinition } from './fixtureQlbd.ts';

const CK20202_CREATE_TABLES_NO_CHECK: string[] = [
  `CREATE TABLE CHUCVU (
    MaChucVu CHAR(5) NOT NULL,
    TenChucVu VARCHAR(50) NOT NULL,
    LuongChucVu INT NOT NULL,
    CONSTRAINT pk_chucvu PRIMARY KEY (MaChucVu)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE PHONGBAN (
    MaPhongBan CHAR(5) NOT NULL,
    TenPhongBan VARCHAR(50) NOT NULL,
    DiaDiemPB VARCHAR(20) NOT NULL,
    CONSTRAINT pk_phongban PRIMARY KEY (MaPhongBan)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE NHANVIEN (
    MaNV CHAR(5) NOT NULL,
    HoTenNV VARCHAR(50) NOT NULL,
    NgaySinh DATE NOT NULL,
    GioiTinh VARCHAR(5) NOT NULL,
    MaPhongBan CHAR(5) NOT NULL,
    MaChucVu CHAR(5) NOT NULL,
    CONSTRAINT pk_nhanvien PRIMARY KEY (MaNV),
    CONSTRAINT fk_nv_pb FOREIGN KEY (MaPhongBan) REFERENCES PHONGBAN(MaPhongBan),
    CONSTRAINT fk_nv_cv FOREIGN KEY (MaChucVu) REFERENCES CHUCVU(MaChucVu)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE DUAN (
    MaDA CHAR(5) NOT NULL,
    TenDuAn VARCHAR(100) NOT NULL,
    KinhPhi INT NOT NULL,
    NgayBD DATE NOT NULL,
    NgayKT DATE NOT NULL,
    CONSTRAINT pk_duan PRIMARY KEY (MaDA)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE PHANCONG (
    MaNV CHAR(5) NOT NULL,
    MaDA CHAR(5) NOT NULL,
    SoNgayCong INT NOT NULL,
    CONSTRAINT pk_phancong PRIMARY KEY (MaNV, MaDA),
    CONSTRAINT fk_pc_nv FOREIGN KEY (MaNV) REFERENCES NHANVIEN(MaNV),
    CONSTRAINT fk_pc_da FOREIGN KEY (MaDA) REFERENCES DUAN(MaDA)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

const CK20202_231_SEED: string[] = [
  `INSERT INTO CHUCVU (MaChucVu, TenChucVu, LuongChucVu) VALUES
    ('GD', 'Giam doc', 2000),
    ('GV', 'Giao Vu', 800),
    ('GV-TS', 'Giang vien TS', 1400),
    ('GVThS', 'Giang vien ThS', 1200),
    ('PTBM', 'Pho Truong BM', 1600),
    ('PV', 'Can bo ky thuat', 1000),
    ('PVT', 'Vien Pho', 1900),
    ('TBM', 'TruongBM', 1500),
    ('VT', 'Vien Truong', 2000)`,

  `INSERT INTO PHONGBAN (MaPhongBan, TenPhongBan, DiaDiemPB) VALUES
    ('CNPM', 'Cong Nghe Phan Mem', 'B1-601'),
    ('HTTT', 'He Thong Thong Tin', 'B1-603'),
    ('KHMT', 'Khoa Hoc May Tinh', 'B1-602'),
    ('KTMT', 'Ky Thuat May Tinh', 'B1-802'),
    ('TTM', 'Truyen Thong MMT', 'B1-901'),
    ('TTMT', 'Trung tam may tinh', 'B1-601'),
    ('VPV', 'Van Phong Vien CNTT', 'B1-505')`,

  `INSERT INTO NHANVIEN (MaNV, HoTenNV, NgaySinh, GioiTinh, MaPhongBan, MaChucVu) VALUES
    ('NV001', 'Tran Thanh Long', '1983-03-01', 'Nam', 'TTMT', 'PV'),
    ('NV002', 'Vo Thanh Huong', '1978-08-08', 'Nu', 'HTTT', 'PTBM'),
    ('NV003', 'Nguyen Phi Le', '1983-10-08', 'Nu', 'CNPM', 'GD'),
    ('NV004', 'Vu Tan Hung', '1968-01-10', 'Nam', 'CNPM', 'GD'),
    ('NV005', 'Nguyen Linh Giang', '1968-01-18', 'Nam', 'TTM', 'TBM'),
    ('NV006', 'Nguyen Viet Sang', '1984-01-04', 'Nam', 'KHMT', 'GV-TS'),
    ('NV007', 'Tran Anh Viet', '1983-01-15', 'Nam', 'TTM', 'GVThS'),
    ('NV008', 'Nguyen Nhat Ha', '1982-01-15', 'Nam', 'KTMT', 'GVThS'),
    ('NV009', 'Bui Lan Anh', '1998-01-15', 'Nu', 'VPV', 'GV'),
    ('NV010', 'Pham Anh Tuyet', '1998-01-15', 'Nu', 'TTMT', 'PV')`,

  `INSERT INTO DUAN (MaDA, TenDuAn, KinhPhi, NgayBD, NgayKT) VALUES
    ('DA001', 'QL Thong tin CSVC ABC', 5000000, '2020-01-01', '2023-01-01'),
    ('DA002', 'QL Thong tin dao tao Tin Chi', 4700000, '2020-01-01', '2023-01-01'),
    ('DA003', 'QL Thong tin Thiet bi Thi Nghiem', 5400000, '2021-01-01', '2024-01-01'),
    ('DA004', 'QL Thong tin Sinh Vien ren Luyen', 8500000, '2021-10-01', '2024-10-01'),
    ('DA005', 'QL Thong tin BHXH Cb', 7500000, '2019-10-01', '2022-10-01')`,

  `INSERT INTO PHANCONG (MaNV, MaDA, SoNgayCong) VALUES
    ('NV001', 'DA001', 250),
    ('NV001', 'DA004', 450),
    ('NV001', 'DA005', 450),
    ('NV002', 'DA003', 370),
    ('NV003', 'DA001', 350),
    ('NV003', 'DA005', 310),
    ('NV004', 'DA002', 450),
    ('NV005', 'DA004', 390),
    ('NV006', 'DA001', 420),
    ('NV006', 'DA003', 350),
    ('NV006', 'DA004', 330),
    ('NV007', 'DA001', 495),
    ('NV007', 'DA004', 450),
    ('NV008', 'DA002', 220),
    ('NV008', 'DA003', 230),
    ('NV009', 'DA002', 450),
    ('NV009', 'DA003', 450),
    ('NV009', 'DA005', 230),
    ('NV010', 'DA002', 380),
    ('NV001', 'DA003', 450),
    ('NV001', 'DA002', 350),
    ('NV002', 'DA001', 450),
    ('NV002', 'DA004', 490),
    ('NV002', 'DA005', 450),
    ('NV003', 'DA002', 470),
    ('NV003', 'DA004', 345),
    ('NV004', 'DA001', 450),
    ('NV004', 'DA003', 435)`,
];

const CK20202_232_SEED: string[] = [
  `INSERT INTO CHUCVU (MaChucVu, TenChucVu, LuongChucVu) VALUES
    ('GD', 'Giam doc', 1000),
    ('GV', 'Giao Vu', 500),
    ('GV-TS', 'Giang vien TS', 900),
    ('GVThS', 'Giang vien ThS', 700),
    ('PTBM', 'Pho Truong BM', 800),
    ('PV', 'Can bo ky thuat', 600),
    ('PVT', 'Vien Pho', 1200),
    ('TBM', 'TruongBM', 1000),
    ('VT', 'Vien Truong', 1500)`,

  `INSERT INTO PHONGBAN (MaPhongBan, TenPhongBan, DiaDiemPB) VALUES
    ('CNPM', 'Cong Nghe Phan Mem', 'B1-601'),
    ('HTTT', 'He Thong Thong Tin', 'B1-603'),
    ('KHMT', 'Khoa Hoc May Tinh', 'B1-602'),
    ('KTMT', 'Ky Thuat May Tinh', 'B1-802'),
    ('TTM', 'Truyen Thong MMT', 'B1-901'),
    ('TTMT', 'Trung tam may tinh', 'B1-601'),
    ('VPV', 'Van Phong Vien CNTT', 'B1-505')`,

  `INSERT INTO NHANVIEN (MaNV, HoTenNV, NgaySinh, GioiTinh, MaPhongBan, MaChucVu) VALUES
    ('NV001', 'Le Thanh Long', '1977-03-01', 'Nam', 'TTMT', 'PV'),
    ('NV002', 'Le Thanh Huong', '1977-08-08', 'Nu', 'HTTT', 'PTBM'),
    ('NV003', 'Nguyen Phi Le', '1982-10-08', 'Nu', 'CNPM', 'GD'),
    ('NV004', 'Le Tan Hung', '1970-01-10', 'Nam', 'CNPM', 'GD'),
    ('NV005', 'Nguyen Linh Giang', '1968-01-18', 'Nam', 'TTM', 'TBM'),
    ('NV006', 'Dinh Viet Sang', '1984-01-04', 'Nam', 'KHMT', 'GV-TS'),
    ('NV007', 'Hoang Anh Viet', '1983-01-15', 'Nam', 'TTM', 'GVThS'),
    ('NV008', 'Nguyen Nhat Hoa', '1982-01-15', 'Nam', 'KTMT', 'GVThS'),
    ('NV009', 'Bui Lan Anh', '1990-01-15', 'Nu', 'VPV', 'GV'),
    ('NV010', 'Pham Anh Tuyet', '1992-01-15', 'Nu', 'TTMT', 'PV')`,

  `INSERT INTO DUAN (MaDA, TenDuAn, KinhPhi, NgayBD, NgayKT) VALUES
    ('DA001', 'Quan ly Thong tin CSVC', 1500000, '2020-01-01', '2022-01-01'),
    ('DA002', 'Quan ly Thong tin dao tao', 2000000, '2020-01-01', '2022-01-01'),
    ('DA003', 'Quan ly Thong tin Thiet bi', 2400000, '2021-01-01', '2023-01-01'),
    ('DA004', 'Quan ly Thong tin Sinh Vien', 2500000, '2021-10-01', '2023-10-01'),
    ('DA005', 'Quan ly Thong tin Luong Cb', 2500000, '2019-10-01', '2021-10-01')`,

  `INSERT INTO PHANCONG (MaNV, MaDA, SoNgayCong) VALUES
    ('NV001', 'DA001', 200),
    ('NV001', 'DA004', 250),
    ('NV001', 'DA005', 290),
    ('NV002', 'DA003', 270),
    ('NV003', 'DA001', 230),
    ('NV003', 'DA005', 270),
    ('NV004', 'DA002', 280),
    ('NV004', 'DA003', 244),
    ('NV004', 'DA004', 295),
    ('NV005', 'DA004', 295),
    ('NV006', 'DA001', 160),
    ('NV006', 'DA003', 250),
    ('NV006', 'DA004', 230),
    ('NV007', 'DA001', 150),
    ('NV007', 'DA004', 235),
    ('NV007', 'DA005', 120),
    ('NV008', 'DA002', 120),
    ('NV008', 'DA003', 230),
    ('NV009', 'DA001', 279),
    ('NV009', 'DA002', 250),
    ('NV009', 'DA003', 150),
    ('NV009', 'DA004', 219),
    ('NV009', 'DA005', 230),
    ('NV010', 'DA002', 280),
    ('NV010', 'DA005', 270),
    ('NV002', 'DA004', 279),
    ('NV003', 'DA004', 295),
    ('NV008', 'DA004', 275)`,
];

export const CK20202_231_EMPTY: SqlDatasetDefinition = {
  id: 'ck20202-231-empty',
  name: 'CK 20202 Đề 231 (Schema trống)',
  description: 'Schema trống cho câu 1 Đề 231 (CK 20202).',
  isTestFixture: false,
  seedStatements: [],
};

export const CK20202_231_SCHEMA_ONLY: SqlDatasetDefinition = {
  id: 'ck20202-231-schema-only',
  name: 'CK 20202 Đề 231 (Chỉ cấu trúc bảng)',
  description: '5 bảng với PK/FK cho Đề 231, chưa có dữ liệu.',
  isTestFixture: false,
  seedStatements: CK20202_CREATE_TABLES_NO_CHECK,
};

export const CK20202_231_FULL: SqlDatasetDefinition = {
  id: 'ck20202-231-full',
  name: 'CK 20202 Đề 231 (Dữ liệu gốc — 59 dòng)',
  description: '5 bảng + 59 dòng dữ liệu gốc từ Đề 231 (CK 20202).',
  isTestFixture: false,
  seedStatements: [...CK20202_CREATE_TABLES_NO_CHECK, ...CK20202_231_SEED],
};

export const CK20202_232_FULL: SqlDatasetDefinition = {
  id: 'ck20202-232-full',
  name: 'CK 20202 Đề 232 (Dữ liệu gốc — 59 dòng)',
  description: '5 bảng + 59 dòng dữ liệu gốc từ Đề 232 (CK 20202).',
  isTestFixture: false,
  seedStatements: [...CK20202_CREATE_TABLES_NO_CHECK, ...CK20202_232_SEED],
};

export const CK20202_231_EDGE: SqlDatasetDefinition = {
  id: 'ck20202-231-grade-edge-v1',
  name: 'CK 20202 Đề 231 (Edge Cases)',
  description: 'Tập dữ liệu biên kiểm thử đồng hạng 4.4 và nhân viên chưa tham gia dự án.',
  isTestFixture: true,
  seedStatements: [
    ...CK20202_CREATE_TABLES_NO_CHECK,
    `INSERT INTO CHUCVU VALUES ('GD', 'Giam doc', 2000), ('GVThS', 'Giang vien ThS', 1200)`,
    `INSERT INTO PHONGBAN VALUES ('CNPM', 'CNPM', 'B1-601'), ('HTTT', 'HTTT', 'B1-603')`,
    `INSERT INTO NHANVIEN VALUES
      ('NV01', 'An', '1985-01-01', 'Nam', 'CNPM', 'GD'),
      ('NV02', 'Binh', '1988-02-02', 'Nu', 'HTTT', 'GVThS'),
      ('NV03', 'Cuong', '1990-03-03', 'Nam', 'CNPM', 'GVThS')`,
    `INSERT INTO DUAN VALUES
      ('DA001', 'Du An 1', 5000000, '2020-01-01', '2023-01-01'),
      ('DA003', 'Du An 3', 6000000, '2020-06-01', '2023-06-01'),
      ('DA004', 'Du An 4', 4000000, '2021-01-01', '2024-01-01')`,
    `INSERT INTO PHANCONG VALUES
      ('NV01', 'DA001', 200),
      ('NV02', 'DA003', 333),
      ('NV02', 'DA004', 200)`,
  ],
};

export const CK20202_DATASETS: SqlDatasetDefinition[] = [
  CK20202_231_EMPTY,
  CK20202_231_SCHEMA_ONLY,
  CK20202_231_FULL,
  CK20202_232_FULL,
];

export const CK20202_GRADING_DATASETS_BY_ID: Record<string, SqlDatasetDefinition> = {
  [CK20202_231_EMPTY.id]: CK20202_231_EMPTY,
  [CK20202_231_SCHEMA_ONLY.id]: CK20202_231_SCHEMA_ONLY,
  [CK20202_231_FULL.id]: CK20202_231_FULL,
  [CK20202_232_FULL.id]: CK20202_232_FULL,
  [CK20202_231_EDGE.id]: CK20202_231_EDGE,
};
