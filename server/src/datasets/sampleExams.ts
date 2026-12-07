import type { SqlDatasetDefinition } from './fixtureQlbd.ts';

// ── 1. ĐỀ MẪU QLBONGDA (4 bảng: DOIBONG, CAUTHU, THIDAU, PENELTY — Synthetic) ──
const QLBONGDA_EXAM_CREATE_TABLES: string[] = [
  `CREATE TABLE DOIBONG (
    MaDoi VARCHAR(2) NOT NULL,
    TenDoi VARCHAR(100) NOT NULL,
    NamTL INT NOT NULL,
    CONSTRAINT pk_db_ex PRIMARY KEY (MaDoi)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE CAUTHU (
    MaCauThu VARCHAR(2) NOT NULL,
    TenCauThu VARCHAR(50) NOT NULL,
    Phai TINYINT(1) NOT NULL,
    NgaySinh DATE NOT NULL,
    NoiSinh VARCHAR(50) NOT NULL,
    MaDoi VARCHAR(2) NOT NULL,
    CONSTRAINT pk_ct_ex PRIMARY KEY (MaCauThu),
    CONSTRAINT fk_ct_ex_db FOREIGN KEY (MaDoi) REFERENCES DOIBONG(MaDoi)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE THIDAU (
    MaDoi VARCHAR(2) NOT NULL,
    NgayThiDau DATE NOT NULL,
    HieuSo INT NOT NULL,
    KetQua TINYINT(1) NOT NULL,
    CONSTRAINT pk_td_ex PRIMARY KEY (MaDoi, NgayThiDau),
    CONSTRAINT fk_td_ex_db FOREIGN KEY (MaDoi) REFERENCES DOIBONG(MaDoi)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE PENELTY (
    MaPhat VARCHAR(2) NOT NULL,
    MaCT VARCHAR(2) NOT NULL,
    TienPhat DECIMAL(12,0) NOT NULL,
    LoaiThe VARCHAR(1) NOT NULL,
    NgayPhat DATE NOT NULL,
    CONSTRAINT pk_pen_ex PRIMARY KEY (MaPhat),
    CONSTRAINT fk_pen_ex_ct FOREIGN KEY (MaCT) REFERENCES CAUTHU(MaCauThu)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

const QLBONGDA_EXAM_SYNTHETIC_SEED: string[] = [
  `INSERT INTO DOIBONG (MaDoi, TenDoi, NamTL) VALUES
    ('HN', 'Hà Nội FC', 2006),
    ('HP', 'Hải Phòng FC', 1986),
    ('GL', 'Hoàng Anh Gia Lai', 2001),
    ('NA', 'Sông Lam Nghệ An', 1979),
    ('DN', 'SHB Đà Nẵng', 1995)`,

  `INSERT INTO CAUTHU (MaCauThu, TenCauThu, Phai, NgaySinh, NoiSinh, MaDoi) VALUES
    ('C1', 'Nguyễn Văn Quyết', 1, '1988-07-01', 'Hà Nội', 'HN'),
    ('C2', 'Đỗ Hùng Dũng', 1, '1993-09-08', 'Hà Nội', 'HN'),
    ('C3', 'Nguyễn Thị Huỳnh Như', 0, '1989-11-28', 'Trà Vinh', 'GL'),
    ('C4', 'Phan Văn Đức', 1, '1996-04-11', 'Nghệ An', 'NA'),
    ('C5', 'Lê Công Vinh', 1, '1985-12-10', 'Nghệ An', 'HP'),
    ('C6', 'Trần Thị Kim Thanh', 0, '1990-10-02', 'Long An', 'DN')`,

  `INSERT INTO THIDAU (MaDoi, NgayThiDau, HieuSo, KetQua) VALUES
    ('HN', '2020-03-10', 2, 1),
    ('HN', '2020-04-15', 1, 1),
    ('GL', '2020-03-10', -2, 0),
    ('GL', '2020-04-15', -1, 0),
    ('DN', '2020-03-20', 0, 0),
    ('DN', '2020-04-20', 1, 1),
    ('HP', '2020-05-01', -3, 0),
    ('NA', '2020-05-01', 3, 1)`,

  `INSERT INTO PENELTY (MaPhat, MaCT, TienPhat, LoaiThe, NgayPhat) VALUES
    ('P1', 'C1', 5000000, 'D', '2019-04-10'),
    ('P2', 'C1', 5000000, 'D', '2019-06-15'),
    ('P3', 'C3', 2000000, 'V', '2019-05-20'),
    ('P4', 'C4', 2000000, 'V', '2019-08-12'),
    ('P5', 'C5', 5000000, 'D', '2019-09-01'),
    ('P6', 'C2', 1000000, 'V', '2020-02-14')`,
];

export const QLBONGDA_EXAM_EMPTY: SqlDatasetDefinition = {
  id: 'qlbongda-exam-empty',
  name: 'Đề mẫu QLBongDa (Schema trống)',
  description: 'Schema trống 4 bảng (DOIBONG, CAUTHU, THIDAU, PENELTY) của QLBongDa.pdf.',
  isTestFixture: false,
  seedStatements: [],
};

export const QLBONGDA_EXAM_SCHEMA_ONLY: SqlDatasetDefinition = {
  id: 'qlbongda-exam-schema-only',
  name: 'Đề mẫu QLBongDa (Chỉ cấu trúc bảng)',
  description: '4 bảng đề thi QLBongDa.pdf (DOIBONG, CAUTHU, THIDAU, PENELTY), chưa có dữ liệu.',
  isTestFixture: false,
  seedStatements: QLBONGDA_EXAM_CREATE_TABLES,
};

export const QLBONGDA_EXAM_SYNTHETIC: SqlDatasetDefinition = {
  id: 'qlbongda-exam-synthetic',
  name: 'Đề mẫu QLBongDa — 4 bảng (Dữ liệu mô phỏng Synthetic)',
  description: 'Dữ liệu mô phỏng (Synthetic) cho schema đề thi QLBongDa.pdf (DOIBONG, CAUTHU, THIDAU, PENELTY) — tách biệt hoàn toàn với QLBongDa 9 bảng Lab 1–4.',
  isTestFixture: false,
  seedStatements: [...QLBONGDA_EXAM_CREATE_TABLES, ...QLBONGDA_EXAM_SYNTHETIC_SEED],
};

// ── 2. ĐỀ MẪU QLKHACHHANG (Dữ liệu gốc 40 dòng) ─────────────────────────────────
const QLKH_CREATE_TABLES: string[] = [
  `CREATE TABLE KHACHHANG (
    MAKH VARCHAR(10) NOT NULL,
    HOTEN VARCHAR(50) NOT NULL,
    DCHI VARCHAR(100) NOT NULL,
    SODT VARCHAR(15) NOT NULL,
    NGSINH DATE NOT NULL,
    CONSTRAINT pk_kh PRIMARY KEY (MAKH)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE SANPHAM (
    MASP VARCHAR(20) NOT NULL,
    TENSP VARCHAR(80) NOT NULL,
    DVT VARCHAR(20) NOT NULL,
    NUOCSX VARCHAR(30) NOT NULL,
    DONGIA INT NOT NULL,
    CONSTRAINT pk_sp_kh PRIMARY KEY (MASP)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE HOADON (
    SOHD INT NOT NULL,
    NGAYHD DATE NOT NULL,
    MAKH VARCHAR(10) NOT NULL,
    CONSTRAINT pk_hd_kh PRIMARY KEY (SOHD),
    CONSTRAINT fk_hd_kh FOREIGN KEY (MAKH) REFERENCES KHACHHANG(MAKH)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE CTHOADON (
    SOHD INT NOT NULL,
    MASP VARCHAR(20) NOT NULL,
    SL INT NOT NULL,
    CONSTRAINT pk_cthd_kh PRIMARY KEY (SOHD, MASP),
    CONSTRAINT fk_cthd_hd FOREIGN KEY (SOHD) REFERENCES HOADON(SOHD),
    CONSTRAINT fk_cthd_sp FOREIGN KEY (MASP) REFERENCES SANPHAM(MASP)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

const QLKH_SEED: string[] = [
  `INSERT INTO KHACHHANG (MAKH, HOTEN, DCHI, SODT, NGSINH) VALUES
    ('HDG.001', 'Đào Duy Thịnh', 'Võ Nguyên Giáp', '0915962468', '1984-11-13'),
    ('HDG.002', 'Phạm Thanh Bình', 'Trần Nguyên Hãn', '0944639886', '1986-01-27'),
    ('HDG.003', 'Nguyễn Thành Duy', 'Nguyễn Thái Học', '0913277115', '1991-03-31'),
    ('HDG.004', 'Bùi Trọng Trung', 'Nguyễn Công Trứ', '0946647737', '1987-11-21'),
    ('HDG.005', 'Nguyễn Đức Dũng', 'Hồ Xuân Hương', '0916916995', '1989-05-09'),
    ('HNI.001', 'Nguyễn Thu Hà', 'Định Công', '01696966456', '1980-10-15'),
    ('HNI.002', 'Nguyễn Duy Chung', 'Mỹ Đình', '0914361566', '1980-10-28'),
    ('HNI.003', 'Nguyễn Thị Phương Thu', 'Láng Hạ', '0915111115', '1981-11-27'),
    ('HNI.004', 'Đinh Thế Dũng', 'Gia Lâm', '02439939399', '1991-04-04'),
    ('HNI.005', 'Ngô Tuấn Dũng', 'Hồ Hoàn Kiếm', '0916508272', '1981-09-25')`,

  `INSERT INTO SANPHAM (MASP, TENSP, DVT, NUOCSX, DONGIA) VALUES
    ('RUS.BINHNUOC', 'Bình nước', 'Chiếc', 'NGA', 80000),
    ('RUS.BINHHOA', 'Bình hoa', 'Chiếc', 'NGA', 150000),
    ('USA.MOCKHOA', 'Móc khóa', 'Chiếc', 'MỸ', 75000),
    ('USA.REMOTE', 'Điều khiển từ xa', 'Chiếc', 'MỸ', 125000),
    ('VNM.MOCTREO', 'Móc treo', 'Chiếc', 'VIỆT NAM', 15000),
    ('VNM.KHOACUA', 'Khóa cửa', 'Chiếc', 'VIỆT NAM', 75000),
    ('CAM.KHANRAN', 'Khăn rằn', 'Chiếc', 'CAMPUCHIA', 65000),
    ('MAS.MUBAOHIEM', 'Mũ bảo hiểm', 'Chiếc', 'MALAYSIA', 180000),
    ('MAS.AOBAOHIEM', 'Áo bảo hiểm', 'Chiếc', 'MALAYSIA', 350000),
    ('MAS.GIAYBAOHIEM', 'Giày bảo hiểm', 'Chiếc', 'MALAYSIA', 300000)`,

  `INSERT INTO HOADON (SOHD, NGAYHD, MAKH) VALUES
    (81357, '2017-05-18', 'HDG.001'),
    (81359, '2019-05-19', 'HNI.002'),
    (81361, '2017-05-21', 'HDG.001'),
    (81363, '2017-05-26', 'HDG.004'),
    (81365, '2017-06-18', 'HDG.005'),
    (81366, '2017-06-19', 'HNI.001'),
    (81369, '2017-06-21', 'HNI.002'),
    (81371, '2017-06-29', 'HDG.003'),
    (81373, '2017-07-18', 'HNI.004'),
    (81375, '2017-07-19', 'HNI.005')`,

  `INSERT INTO CTHOADON (SOHD, MASP, SL) VALUES
    (81357, 'RUS.BINHNUOC', 5),
    (81359, 'RUS.BINHHOA', 1),
    (81361, 'USA.MOCKHOA', 2),
    (81363, 'USA.REMOTE', 3),
    (81365, 'VNM.MOCTREO', 10),
    (81366, 'VNM.KHOACUA', 1),
    (81369, 'CAM.KHANRAN', 5),
    (81371, 'MAS.MUBAOHIEM', 1),
    (81373, 'MAS.AOBAOHIEM', 2),
    (81375, 'MAS.GIAYBAOHIEM', 1)`,
];

export const QLKH_EMPTY: SqlDatasetDefinition = {
  id: 'qlkhachhang-empty',
  name: 'Đề mẫu QLKhachHang (Schema trống)',
  description: 'Schema trống 4 bảng QLKhachHang.',
  isTestFixture: false,
  seedStatements: [],
};

export const QLKH_SCHEMA_ONLY: SqlDatasetDefinition = {
  id: 'qlkhachhang-schema-only',
  name: 'Đề mẫu QLKhachHang (Chỉ cấu trúc bảng)',
  description: '4 bảng QLKhachHang (PK/FK), chưa có dữ liệu.',
  isTestFixture: false,
  seedStatements: QLKH_CREATE_TABLES,
};

export const QLKH_FULL: SqlDatasetDefinition = {
  id: 'qlkhachhang-full',
  name: 'Đề mẫu QLKhachHang (Dữ liệu gốc — 40 dòng)',
  description:
    '4 bảng + 40 dòng từ QLKhachHang.pdf (hóa đơn 81359 chỉnh năm 2017 -> 2019-05-19 để khớp câu B.2 trong đề).',
  isTestFixture: false,
  seedStatements: [...QLKH_CREATE_TABLES, ...QLKH_SEED],
};

export const QLKH_EDGE: SqlDatasetDefinition = {
  id: 'qlkhachhang-grade-edge-v1',
  name: 'Đề mẫu QLKhachHang (Edge Cases)',
  description: 'Dữ liệu mở rộng có hóa đơn tháng 8/2017, Q4/2017, đơn > 2,000,000 VNĐ và đồng hạng sản phẩm Việt Nam.',
  isTestFixture: true,
  seedStatements: [
    ...QLKH_CREATE_TABLES,
    ...QLKH_SEED,
    `INSERT INTO HOADON VALUES (81380, '2017-08-10', 'HDG.001'), (81381, '2017-11-15', 'HNI.004')`,
    `INSERT INTO CTHOADON VALUES (81380, 'VNM.MOCTREO', 20), (81381, 'MAS.AOBAOHIEM', 6)`,
  ],
};

// ── 3. ĐỀ MẪU QLCHUYENBAY (Từ 2 ảnh JPEG — chưa rõ học kỳ) ─────────────────────
const QLCB_CREATE_TABLES_NO_FK_MB: string[] = [
  `CREATE TABLE MAYBAY (
    MAMB VARCHAR(10) NOT NULL,
    SOGHE INT NOT NULL,
    HANGSX VARCHAR(30) NOT NULL,
    CONSTRAINT pk_mb_cb PRIMARY KEY (MAMB)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE SANBAY (
    MASB VARCHAR(10) NOT NULL,
    TENSB VARCHAR(50) NOT NULL,
    THANHPHO VARCHAR(50) NOT NULL,
    CONSTRAINT pk_sb_cb PRIMARY KEY (MASB)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE CHUYENBAY (
    MACB VARCHAR(10) NOT NULL,
    MASBDI VARCHAR(10) NOT NULL,
    MASBDEN VARCHAR(10) NOT NULL,
    MAMB VARCHAR(10) NOT NULL,
    GIOCATCANH DATETIME NOT NULL,
    CONSTRAINT pk_cb_cb PRIMARY KEY (MACB),
    CONSTRAINT fk_cb_sbdi FOREIGN KEY (MASBDI) REFERENCES SANBAY(MASB),
    CONSTRAINT fk_cb_sbden FOREIGN KEY (MASBDEN) REFERENCES SANBAY(MASB)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE HANHKHACH (
    MAHK VARCHAR(10) NOT NULL,
    TENHK VARCHAR(50) NOT NULL,
    SDT VARCHAR(15) NOT NULL,
    NGAYSINH DATE NOT NULL,
    CONSTRAINT pk_hk_cb PRIMARY KEY (MAHK)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE DATVE (
    MAHK VARCHAR(10) NOT NULL,
    MACB VARCHAR(10) NOT NULL,
    MAGHE VARCHAR(10) NOT NULL,
    CONSTRAINT pk_dv_cb PRIMARY KEY (MAHK, MACB),
    CONSTRAINT fk_dv_hk FOREIGN KEY (MAHK) REFERENCES HANHKHACH(MAHK),
    CONSTRAINT fk_dv_cb FOREIGN KEY (MACB) REFERENCES CHUYENBAY(MACB)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

const QLCB_SEED: string[] = [
  `INSERT INTO MAYBAY (MAMB, SOGHE, HANGSX) VALUES
    ('MB001', 180, 'Airbus'),
    ('MB002', 200, 'Boeing'),
    ('MB003', 150, 'Boeing'),
    ('MB004', 100, 'Airbus'),
    ('MB005', 120, 'Airbus'),
    ('MB006', 150, 'Embraer'),
    ('MB007', 160, 'Boeing'),
    ('MB008', 100, 'Embraer')`,

  `INSERT INTO SANBAY (MASB, TENSB, THANHPHO) VALUES
    ('SB001', 'Nội Bài', 'Hà Nội'),
    ('SB002', 'Tân Sơn Nhất', 'TP. Hồ Chí Minh'),
    ('SB003', 'Vân Đồn', 'Quảng Ninh'),
    ('SB004', 'Vinh', 'Nghệ An'),
    ('SB005', 'Đồng Hới', 'Quảng Bình'),
    ('SB006', 'Tuy Hòa', 'Phú Yên'),
    ('SB007', 'Cam Ranh', 'Khánh Hoà'),
    ('SB008', 'Cần Thơ', 'Cần Thơ'),
    ('SB009', 'Rạch Giá', 'Kiên Giang')`,

  `INSERT INTO CHUYENBAY (MACB, MASBDI, MASBDEN, MAMB, GIOCATCANH) VALUES
    ('CB222', 'SB001', 'SB002', 'MAMB007', '2025-06-01 08:00:00'),
    ('CB308', 'SB009', 'SB005', 'MAMB006', '2023-01-15 17:00:00'),
    ('CB393', 'SB002', 'SB004', 'MAMB001', '2022-11-30 10:30:00'),
    ('CB423', 'SB003', 'SB002', 'MAMB008', '2022-11-27 20:00:00'),
    ('CB455', 'SB001', 'SB002', 'MAMB005', '2022-10-10 08:00:00'),
    ('CB420', 'SB009', 'SB002', 'MAMB001', '2021-07-29 12:00:00')`,

  `INSERT INTO HANHKHACH (MAHK, TENHK, SDT, NGAYSINH) VALUES
    ('HKVN534', 'Nguyễn Văn Nam', '0901123456', '1988-03-15'),
    ('HKVN552', 'Trần Thị Nhung', '0901987654', '2000-05-05'),
    ('HKVN592', 'Phạm Minh Khoa', '0901234987', '1992-07-10'),
    ('HKVN625', 'Hoàng Văn Dũng', '0901999001', '1980-05-22'),
    ('HKVN758', 'Lê Thị Hạnh', '0901334987', '1990-02-09'),
    ('HKVN803', 'Vũ Minh Hiếu', '0901623455', '2002-08-19'),
    ('HKVN806', 'Nguyễn Thị Linh', '0901989060', '1992-07-16'),
    ('HKVN852', 'Ngô Đức Mạnh', '0901777666', '1999-12-05'),
    ('HKVN942', 'Ngô Thị Hiền', '0901655111', '1988-01-03')`,

  `INSERT INTO DATVE (MAHK, MACB, MAGHE) VALUES
    ('HKVN534', 'CB222', '1A'),
    ('HKVN625', 'CB222', '1B'),
    ('HKVN806', 'CB308', '2A'),
    ('HKVN942', 'CB393', '3B'),
    ('HKVN552', 'CB393', '1A'),
    ('HKVN625', 'CB393', '3A'),
    ('HKVN534', 'CB423', '2B'),
    ('HKVN852', 'CB455', '5A')`,
];

export const QLCB_EMPTY: SqlDatasetDefinition = {
  id: 'qlchuyenbay-empty',
  name: 'Đề mẫu QLChuyenBay (Schema trống)',
  description: 'Schema trống 5 bảng QLChuyenBay.',
  isTestFixture: false,
  seedStatements: [],
};

export const QLCB_SCHEMA_ONLY: SqlDatasetDefinition = {
  id: 'qlchuyenbay-schema-only',
  name: 'Đề mẫu QLChuyenBay (Chỉ cấu trúc bảng)',
  description: '5 bảng QLChuyenBay (PK/FK), chưa có dữ liệu.',
  isTestFixture: false,
  seedStatements: [
    ...QLCB_CREATE_TABLES_NO_FK_MB.slice(0, 2),
    `CREATE TABLE CHUYENBAY (
      MACB VARCHAR(10) NOT NULL,
      MASBDI VARCHAR(10) NOT NULL,
      MASBDEN VARCHAR(10) NOT NULL,
      MAMB VARCHAR(10) NOT NULL,
      GIOCATCANH DATETIME NOT NULL,
      CONSTRAINT pk_cb_cb PRIMARY KEY (MACB),
      CONSTRAINT fk_cb_sbdi FOREIGN KEY (MASBDI) REFERENCES SANBAY(MASB),
      CONSTRAINT fk_cb_sbden FOREIGN KEY (MASBDEN) REFERENCES SANBAY(MASB),
      CONSTRAINT fk_cb_mb FOREIGN KEY (MAMB) REFERENCES MAYBAY(MAMB)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    ...QLCB_CREATE_TABLES_NO_FK_MB.slice(3),
  ],
};

export const QLCB_FULL: SqlDatasetDefinition = {
  id: 'qlchuyenbay-full',
  name: 'Đề mẫu QLChuyenBay (Dữ liệu gốc — 40 dòng)',
  description: '5 bảng + 40 dòng dữ liệu gốc từ ảnh JPEG QLChuyenBay. Lưu ý: bảng CHUYENBAY gốc ghi MAMB001..008 thay vì MB001..008.',
  isTestFixture: false,
  seedStatements: [...QLCB_CREATE_TABLES_NO_FK_MB, ...QLCB_SEED],
};

export const QLCB_EDGE: SqlDatasetDefinition = {
  id: 'qlchuyenbay-grade-edge-v1',
  name: 'Đề mẫu QLChuyenBay (Edge Cases — mốc ngày 2025-06-01)',
  description: 'Dữ liệu chuẩn hóa mã MB001..008, có chuyến bay đặt đủ toàn bộ ghế và chuyến bay ngày 2025-06-01.',
  isTestFixture: true,
  seedStatements: [
    ...QLCB_SCHEMA_ONLY.seedStatements,
    `INSERT INTO MAYBAY VALUES ('MB001', 2, 'Airbus'), ('MB002', 4, 'Boeing')`,
    `INSERT INTO SANBAY VALUES ('SB001', 'Nội Bài', 'Hà Nội'), ('SB002', 'Tân Sơn Nhất', 'TP. Hồ Chí Minh')`,
    `INSERT INTO CHUYENBAY VALUES
      ('CB100', 'SB001', 'SB002', 'MB001', '2025-06-01 08:00:00'),
      ('CB101', 'SB001', 'SB002', 'MB002', '2025-06-01 14:00:00'),
      ('CB102', 'SB002', 'SB001', 'MB001', '2022-11-30 10:30:00')`,
    `INSERT INTO HANHKHACH VALUES
      ('HK01', 'An', '0901', '1990-01-01'),
      ('HK02', 'Bình', '0902', '1990-02-02'),
      ('HK03', 'Cường', '0903', '1995-03-03')`,
    `INSERT INTO DATVE VALUES
      ('HK01', 'CB100', '1A'), ('HK02', 'CB100', '1B'),
      ('HK03', 'CB101', '2A'),
      ('HK01', 'CB102', '1A'), ('HK02', 'CB102', '1B'), ('HK03', 'CB102', '2A')`,
  ],
};

export const SAMPLE_EXAMS_DATASETS: SqlDatasetDefinition[] = [
  QLBONGDA_EXAM_EMPTY,
  QLBONGDA_EXAM_SCHEMA_ONLY,
  QLBONGDA_EXAM_SYNTHETIC,
  QLKH_EMPTY,
  QLKH_SCHEMA_ONLY,
  QLKH_FULL,
  QLCB_EMPTY,
  QLCB_SCHEMA_ONLY,
  QLCB_FULL,
];

export const SAMPLE_EXAMS_GRADING_DATASETS_BY_ID: Record<string, SqlDatasetDefinition> = {
  [QLBONGDA_EXAM_EMPTY.id]: QLBONGDA_EXAM_EMPTY,
  [QLBONGDA_EXAM_SCHEMA_ONLY.id]: QLBONGDA_EXAM_SCHEMA_ONLY,
  [QLBONGDA_EXAM_SYNTHETIC.id]: QLBONGDA_EXAM_SYNTHETIC,
  [QLKH_EMPTY.id]: QLKH_EMPTY,
  [QLKH_SCHEMA_ONLY.id]: QLKH_SCHEMA_ONLY,
  [QLKH_FULL.id]: QLKH_FULL,
  [QLKH_EDGE.id]: QLKH_EDGE,
  [QLCB_EMPTY.id]: QLCB_EMPTY,
  [QLCB_SCHEMA_ONLY.id]: QLCB_SCHEMA_ONLY,
  [QLCB_FULL.id]: QLCB_FULL,
  [QLCB_EDGE.id]: QLCB_EDGE,
};
