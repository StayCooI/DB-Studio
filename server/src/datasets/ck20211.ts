import type { SqlDatasetDefinition } from './fixtureQlbd.ts';

// ── CK 20211 — ĐỀ 01: QUẢN LÝ CHUYẾN BAY ─────────────────────────────────────
const CK20211_01_CREATE_TABLES: string[] = [
  `CREATE TABLE NHANVIEN (
    MaNV VARCHAR(10) NOT NULL,
    HoTen VARCHAR(50) NOT NULL,
    NhiemVu VARCHAR(30) NOT NULL,
    Luong_Gio INT NOT NULL,
    CONSTRAINT pk_nv211 PRIMARY KEY (MaNV)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE MAYBAY (
    MaMB VARCHAR(10) NOT NULL,
    TenMB VARCHAR(50) NOT NULL,
    SoKhach INT NOT NULL,
    CONSTRAINT pk_mb211 PRIMARY KEY (MaMB)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE CHUYENBAY (
    MaCB VARCHAR(10) NOT NULL,
    MaMB VARCHAR(10) NOT NULL,
    NoiXP VARCHAR(50) NOT NULL,
    NoiDen VARCHAR(50) NOT NULL,
    SoKhach INT NOT NULL,
    NgayBay DATE NOT NULL,
    SoGioBay DOUBLE NOT NULL,
    CONSTRAINT pk_cb211 PRIMARY KEY (MaCB),
    CONSTRAINT fk_cb211_mb FOREIGN KEY (MaMB) REFERENCES MAYBAY(MaMB)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE CHITIETCHUYENBAY (
    MaCB VARCHAR(10) NOT NULL,
    MaNV VARCHAR(10) NOT NULL,
    CONSTRAINT pk_ctcb211 PRIMARY KEY (MaCB, MaNV),
    CONSTRAINT fk_ctcb211_cb FOREIGN KEY (MaCB) REFERENCES CHUYENBAY(MaCB),
    CONSTRAINT fk_ctcb211_nv FOREIGN KEY (MaNV) REFERENCES NHANVIEN(MaNV)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

const CK20211_01_SEED: string[] = [
  `INSERT INTO NHANVIEN (MaNV, HoTen, NhiemVu, Luong_Gio) VALUES
    ('NV0001', 'Hoàng Long', 'Cơ trưởng', 150),
    ('NV0002', 'Trần Nam Anh', 'Phó cơ trưởng', 125),
    ('NV0003', 'LÊ TIẾN ĐẠT', 'Tiếp viên', 100),
    ('NV0004', 'Nguyễn Bình AN', 'Cơ trưởng', 150),
    ('NV0005', 'Đinh Văn Minh', 'Phó cơ trưởng', 125),
    ('NV0006', 'Ngô Lệ Bình', 'Tiếp viên', 100),
    ('NV0007', 'Vũ Tuấn Anh', 'Tiếp viên', 100)`,

  `INSERT INTO MAYBAY (MaMB, TenMB, SoKhach) VALUES
    ('BL750', 'Airbus A320', 450),
    ('QH228', 'Airbus A321', 350),
    ('VJ144', 'Boing A320', 450),
    ('VJ146', 'Boing 146', 540),
    ('VN216', 'Airbus A350', 500),
    ('VN238', 'Boing A321', 450)`,

  `INSERT INTO CHUYENBAY (MaCB, MaMB, NoiXP, NoiDen, SoKhach, NgayBay, SoGioBay) VALUES
    ('CB0001', 'BL750', 'TP HCM', 'HÀ NỘI', 340, '2021-10-10', 5.5),
    ('CB0002', 'QH228', 'Hà Nội', 'NHA TRANG', 300, '2021-12-10', 4.5),
    ('CB0003', 'VJ144', 'TP HCM', 'ĐÀ NẴNG', 400, '2021-11-10', 2),
    ('CB0004', 'VN216', 'Hà Nội', 'Đà Nẵng', 350, '2021-10-15', 3.5),
    ('CB0005', 'VN238', 'TP HCM', 'Hà Nội', 350, '2021-10-20', 5.5)`,

  `INSERT INTO CHITIETCHUYENBAY (MaCB, MaNV) VALUES
    ('CB0001', 'NV0001'), ('CB0001', 'NV0002'), ('CB0001', 'NV0003'), ('CB0001', 'NV0006'),
    ('CB0002', 'NV0004'), ('CB0002', 'NV0005'), ('CB0002', 'NV0006'), ('CB0002', 'NV0007'),
    ('CB0003', 'NV0001'), ('CB0003', 'NV0002'), ('CB0003', 'NV0003'), ('CB0003', 'NV0007'),
    ('CB0004', 'NV0001'), ('CB0004', 'NV0002'), ('CB0004', 'NV0006'), ('CB0004', 'NV0007'),
    ('CB0005', 'NV0002'), ('CB0005', 'NV0003'), ('CB0005', 'NV0004'), ('CB0005', 'NV0005'), ('CB0005', 'NV0006')`,
];

export const CK20211_01_EMPTY: SqlDatasetDefinition = {
  id: 'ck20211-01-empty',
  name: 'CK 20211 Đề 01 (Schema trống)',
  description: 'Schema trống cho câu 1 Đề 01 Quản lý chuyến bay (CK 20211).',
  isTestFixture: false,
  seedStatements: [],
};

export const CK20211_01_SCHEMA_ONLY: SqlDatasetDefinition = {
  id: 'ck20211-01-schema-only',
  name: 'CK 20211 Đề 01 (Chỉ cấu trúc bảng)',
  description: '4 bảng Quản lý chuyến bay (PK/FK), chưa có dữ liệu.',
  isTestFixture: false,
  seedStatements: CK20211_01_CREATE_TABLES,
};

export const CK20211_01_FULL: SqlDatasetDefinition = {
  id: 'ck20211-01-full',
  name: 'CK 20211 Đề 01 — Quản lý chuyến bay (Dữ liệu gốc — 39 dòng)',
  description: '4 bảng + 39 dòng dữ liệu gốc từ Đề 01 (CK 20211).',
  isTestFixture: false,
  seedStatements: [...CK20211_01_CREATE_TABLES, ...CK20211_01_SEED],
};

// ── CK 20211 — ĐỀ 02: QUẢN LÝ BÁN HÀNG ───────────────────────────────────────
const CK20211_02_CREATE_TABLES: string[] = [
  `CREATE TABLE DAILY (
    MaDL VARCHAR(10) NOT NULL,
    TenDL VARCHAR(50) NOT NULL,
    DiaChi VARCHAR(80) NOT NULL,
    DienThoai VARCHAR(15) NOT NULL,
    Email VARCHAR(50) NOT NULL,
    CONSTRAINT pk_dl211 PRIMARY KEY (MaDL)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE SANPHAM (
    MaSP VARCHAR(10) NOT NULL,
    TenSP VARCHAR(80) NOT NULL,
    DonGia DOUBLE NOT NULL,
    CONSTRAINT pk_sp211 PRIMARY KEY (MaSP)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE HOADONXUAT (
    MaHD VARCHAR(10) NOT NULL,
    MaDL VARCHAR(10) NOT NULL,
    NgayLapHD DATE NOT NULL,
    SoTienTT DOUBLE NOT NULL,
    CONSTRAINT pk_hdx211 PRIMARY KEY (MaHD),
    CONSTRAINT fk_hdx211_dl FOREIGN KEY (MaDL) REFERENCES DAILY(MaDL)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE CHITIETHDXUAT (
    MaHD VARCHAR(10) NOT NULL,
    MaSP VARCHAR(10) NOT NULL,
    SoLuong INT NOT NULL,
    CONSTRAINT pk_cthdx211 PRIMARY KEY (MaHD, MaSP),
    CONSTRAINT fk_cthdx211_hd FOREIGN KEY (MaHD) REFERENCES HOADONXUAT(MaHD),
    CONSTRAINT fk_cthdx211_sp FOREIGN KEY (MaSP) REFERENCES SANPHAM(MaSP)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

const CK20211_02_SEED_NO_DL0010: string[] = [
  `INSERT INTO DAILY (MaDL, TenDL, Email, DienThoai, DiaChi) VALUES
    ('DL0001', 'CAFE HOANGNAM', 'namhv@gmail.com', '0914556677', '123, Hoàn Kiếm'),
    ('DL0002', 'CAFE NAMANH', 'anhtn@gmail.com', '0912667788', '146, Ba Đình, Hà Nội'),
    ('DL0003', 'TRÀ SỮA BINHAN', 'annb@gmail.com', '0915334455', '154, Quang Trung, Nghệ An'),
    ('DL0004', 'CAFE MINHLONG', 'longlm@gmail.com', '0913224455', '32, Võ Thị sáu, TP HCM'),
    ('DL0005', 'TRÀ SỮA ANHVU', 'anhvm@gmail.com', '0918336677', '56, Yết Kiêu, Hà Nội')`,

  `INSERT INTO SANPHAM (MaSP, TenSP, DonGia) VALUES
    ('BMM018', 'Máy pha Cafe viên nén Hafele HE', 2445),
    ('EMF205', 'Máy đánh sữa Delonghi', 1949),
    ('KCFCS2', 'Máy pha Cafe KONKA', 549),
    ('SM3016', 'Máy xay Cafe SOKANY', 350),
    ('TA02N1', 'Máy pha Cafe Gia đình Bear 240 ml', 1250),
    ('TS0530', 'Máy xay Cafe Tiross 150W', 519)`,

  `INSERT INTO HOADONXUAT (MaHD, MaDL, NgayLapHD, SoTienTT) VALUES
    ('HD0001', 'DL0005', '2021-10-11', 12340),
    ('HD0002', 'DL0002', '2021-10-15', 15678),
    ('HD0003', 'DL0002', '2021-11-20', 12300),
    ('HD0004', 'DL0004', '2021-11-25', 7689),
    ('HD0005', 'DL0004', '2021-12-05', 5790),
    ('HD0006', 'DL0005', '2021-12-20', 13566),
    ('HD0007', 'DL0005', '2021-11-20', 1000),
    ('HD0008', 'DL0003', '2021-12-15', 2000)`,

  `INSERT INTO CHITIETHDXUAT (MaHD, MaSP, SoLuong) VALUES
    ('HD0001', 'BMM018', 3), ('HD0001', 'EMF205', 5), ('HD0001', 'KCFCS2', 3), ('HD0001', 'TA02N1', 5), ('HD0001', 'TS0530', 2),
    ('HD0002', 'EMF205', 7), ('HD0002', 'KCFCS2', 6), ('HD0002', 'SM3016', 7), ('HD0002', 'TA02N1', 4),
    ('HD0003', 'KCFCS2', 5), ('HD0003', 'SM3016', 4), ('HD0003', 'TS0530', 6),
    ('HD0004', 'BMM018', 5), ('HD0004', 'TA02N1', 8), ('HD0004', 'TS0530', 8),
    ('HD0005', 'BMM018', 4), ('HD0005', 'KCFCS2', 10), ('HD0005', 'SM3016', 12),
    ('HD0006', 'SM3016', 3), ('HD0006', 'TA02N1', 3), ('HD0006', 'TS0530', 5),
    ('HD0007', 'SM3016', 10), ('HD0007', 'TA02N1', 5),
    ('HD0008', 'BMM018', 4), ('HD0008', 'KCFCS2', 6)`,
];

const CK20211_02_SEED_WITH_DL0010: string[] = [
  ...CK20211_02_SEED_NO_DL0010,
  `INSERT INTO DAILY (MaDL, TenDL, Email, DienThoai, DiaChi) VALUES
    ('DL0010', 'Cafe HoaMai', 'hoamai@gmail.com', '0915227788', 'Hải phòng')`,
];

export const CK20211_02_EMPTY: SqlDatasetDefinition = {
  id: 'ck20211-02-empty',
  name: 'CK 20211 Đề 02 (Schema trống)',
  description: 'Schema trống cho câu 1 Đề 02 Quản lý bán hàng (CK 20211).',
  isTestFixture: false,
  seedStatements: [],
};

export const CK20211_02_SCHEMA_ONLY: SqlDatasetDefinition = {
  id: 'ck20211-02-schema-only',
  name: 'CK 20211 Đề 02 (Chỉ cấu trúc bảng)',
  description: '4 bảng Quản lý bán hàng (PK/FK), chưa có dữ liệu.',
  isTestFixture: false,
  seedStatements: CK20211_02_CREATE_TABLES,
};

export const CK20211_02_FULL: SqlDatasetDefinition = {
  id: 'ck20211-02-full',
  name: 'CK 20211 Đề 02 — Quản lý bán hàng (Dữ liệu gốc — 45 dòng)',
  description: '4 bảng + 45 dòng dữ liệu gốc từ Đề 02 (CK 20211).',
  isTestFixture: false,
  seedStatements: [...CK20211_02_CREATE_TABLES, ...CK20211_02_SEED_WITH_DL0010],
};

export const CK20211_02_NO_DL0010: SqlDatasetDefinition = {
  id: 'ck20211-02-no-dl0010',
  name: 'CK 20211 Đề 02 (Chưa có DL0010 — cho câu 5.2)',
  description: 'Dữ liệu gốc chưa có DL0010 để chạy Procedure INSERT DL0010.',
  isTestFixture: true,
  seedStatements: [...CK20211_02_CREATE_TABLES, ...CK20211_02_SEED_NO_DL0010],
};

export const CK20211_DATASETS: SqlDatasetDefinition[] = [
  CK20211_01_EMPTY,
  CK20211_01_SCHEMA_ONLY,
  CK20211_01_FULL,
  CK20211_02_EMPTY,
  CK20211_02_SCHEMA_ONLY,
  CK20211_02_FULL,
];

export const CK20211_GRADING_DATASETS_BY_ID: Record<string, SqlDatasetDefinition> = {
  [CK20211_01_EMPTY.id]: CK20211_01_EMPTY,
  [CK20211_01_SCHEMA_ONLY.id]: CK20211_01_SCHEMA_ONLY,
  [CK20211_01_FULL.id]: CK20211_01_FULL,
  [CK20211_02_EMPTY.id]: CK20211_02_EMPTY,
  [CK20211_02_SCHEMA_ONLY.id]: CK20211_02_SCHEMA_ONLY,
  [CK20211_02_FULL.id]: CK20211_02_FULL,
  [CK20211_02_NO_DL0010.id]: CK20211_02_NO_DL0010,
};
