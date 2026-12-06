import type { SqlDatasetDefinition } from './fixtureQlbd.ts';

// ── CK 20212 — QL_PHICO (canonical; deduplicated with QLPhiCo.pdf) ────────────
const QLPHICO_CREATE_TABLES_NO_FK_MAPC: string[] = [
  `CREATE TABLE PHICO (
    MAPC VARCHAR(10) NOT NULL,
    TENPHICO VARCHAR(50) NOT NULL,
    KHOANGCACHBAY INT NOT NULL,
    CONSTRAINT pk_phico PRIMARY KEY (MAPC)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE NHANVIEN (
    MANV VARCHAR(10) NOT NULL,
    HOTENNV VARCHAR(60) NOT NULL,
    NGAYSINH DATE NOT NULL,
    DIACHI VARCHAR(100) NOT NULL,
    LUONGCB INT NOT NULL,
    CONSTRAINT pk_nv_pc PRIMARY KEY (MANV)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE CHUYENBAY (
    MACB VARCHAR(15) NOT NULL,
    MAPC VARCHAR(10) NOT NULL,
    NoiXP VARCHAR(40) NOT NULL,
    NoiDen VARCHAR(40) NOT NULL,
    GioXP DATETIME NOT NULL,
    GioDen DATETIME NOT NULL,
    CONSTRAINT pk_cb_pc PRIMARY KEY (MACB)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE CHITIET_CHUYENBAY (
    MACB VARCHAR(15) NOT NULL,
    MANV VARCHAR(10) NOT NULL,
    CONSTRAINT pk_ctcb_pc PRIMARY KEY (MACB, MANV),
    CONSTRAINT fk_ctcb_pc_cb FOREIGN KEY (MACB) REFERENCES CHUYENBAY(MACB),
    CONSTRAINT fk_ctcb_pc_nv FOREIGN KEY (MANV) REFERENCES NHANVIEN(MANV)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

const QLPHICO_SEED: string[] = [
  `INSERT INTO PHICO (MAPC, TENPHICO, KHOANGCACHBAY) VALUES
    ('BL750', 'Airbus B320', 5000),
    ('QH228', 'Airbus B321', 1660),
    ('VJ144', 'Airbus C322', 2300),
    ('VN216', 'Airbus D323', 7000),
    ('VN238', 'Airbus D324', 5700)`,

  `INSERT INTO NHANVIEN (MANV, HOTENNV, NGAYSINH, DIACHI, LUONGCB) VALUES
    ('MPC.001', 'Đào Duy Thịnh', '1985-05-15', '30, Võ Nguyên Giáp', 50000),
    ('MPC.002', 'Phạm Thanh Bình', '1985-05-13', '17, Trần Nguyên Hãn', 70000),
    ('MPC.003', 'Nguyễn Thành Duy', '1904-05-12', '253, Nguyễn Thái Học', 50000),
    ('MPC.004', 'Bùi Trọng Trung', '1981-05-10', '32, Nguyễn Công Trứ', 70000),
    ('MPC.005', 'Nguyễn Đức Dũng', '1987-05-30', '17, Hồ Xuân Hương', 70000),
    ('MTV.001', 'Nguyễn Hà Nam', '1989-05-10', '78, Định Công', 45000),
    ('MTV.002', 'Nguyễn Duy Chung', '1980-10-28', '34, Mỹ Đình', 45000),
    ('MTV.003', 'Nguyễn Đình Thuỷ', '1980-04-27', '178, Láng Hạ', 35000),
    ('MTV.004', 'Đinh Thế Dũng', '1991-06-07', 'Gia Lâm', 35000),
    ('MTV.005', 'Ngô Tuấn Dũng', '1981-05-02', 'Hồ Hoàn Kiếm', 35000)`,

  `INSERT INTO CHUYENBAY (MACB, MAPC, NoiXP, NoiDen, GioXP, GioDen) VALUES
    ('CBND.0001', 'VJ144', 'HANOI', 'TPHCM', '2019-10-24 07:00:00', '2019-10-24 10:00:00'),
    ('CBND.0002', 'QH228', 'HANOI', 'VINH', '2019-10-25 08:00:00', '2019-10-25 09:00:00'),
    ('CBND.0003', 'BL750', 'HANOI', 'DANANG', '2019-11-24 09:00:00', '2019-11-24 11:00:00'),
    ('CBND.0004', 'QH228', 'VINH', 'TPHCM', '2019-11-26 10:00:00', '2019-11-26 14:00:00'),
    ('CBND.0005', 'VN350', 'DANANG', 'VINH', '2019-11-20 11:00:00', '2019-11-20 12:00:00'),
    ('CBQT.0001', 'VN216', 'HANOI', 'TOKYO', '2020-01-24 07:00:00', '2020-01-24 13:00:00'),
    ('CBQT.0002', 'VN238', 'TOKYO', 'TPHCM', '2020-02-25 07:00:00', '2020-02-25 12:00:00'),
    ('CBQT.0003', 'VJ189', 'DANANG', 'TOKYO', '2020-03-24 15:00:00', '2020-03-24 23:00:00'),
    ('CBQT.0004', 'VN350', 'TOKYO', 'HANOI', '2020-03-15 17:00:00', '2020-03-16 02:00:00'),
    ('CBQT.0005', 'VJ189', 'SEOUL', 'HANOI', '2020-01-25 20:00:00', '2020-01-26 08:00:00'),
    ('CBQT.0006', 'VN350', 'HANOI', 'SEOUL', '2020-02-20 07:00:00', '2020-02-20 14:00:00')`,

  `INSERT INTO CHITIET_CHUYENBAY (MACB, MANV) VALUES
    ('CBND.0001', 'MPC.001'),
    ('CBND.0001', 'MTV.001'),
    ('CBND.0003', 'MPC.005'),
    ('CBND.0003', 'MTV.001'),
    ('CBQT.0001', 'MPC.004')`,
];

export const QLPHICO_EMPTY: SqlDatasetDefinition = {
  id: 'qlphico-20212-empty',
  name: 'CK 20212 — QL_PhiCo (Schema trống)',
  description: 'Schema trống cho câu A.1 QL_PhiCo (CK 20212).',
  isTestFixture: false,
  seedStatements: [],
};

export const QLPHICO_SCHEMA_ONLY: SqlDatasetDefinition = {
  id: 'qlphico-20212-schema-only',
  name: 'CK 20212 — QL_PhiCo (Chỉ cấu trúc bảng)',
  description: '4 bảng QL_PhiCo với PK/FK, chưa có dữ liệu.',
  isTestFixture: false,
  seedStatements: [
    ...QLPHICO_CREATE_TABLES_NO_FK_MAPC.slice(0, 2),
    `CREATE TABLE CHUYENBAY (
      MACB VARCHAR(15) NOT NULL,
      MAPC VARCHAR(10) NOT NULL,
      NoiXP VARCHAR(40) NOT NULL,
      NoiDen VARCHAR(40) NOT NULL,
      GioXP DATETIME NOT NULL,
      GioDen DATETIME NOT NULL,
      CONSTRAINT pk_cb_pc PRIMARY KEY (MACB),
      CONSTRAINT fk_cb_pc_pc FOREIGN KEY (MAPC) REFERENCES PHICO(MAPC)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    QLPHICO_CREATE_TABLES_NO_FK_MAPC[3],
  ],
};

export const QLPHICO_FULL: SqlDatasetDefinition = {
  id: 'qlphico-20212-full',
  name: 'CK 20212 — QL_PhiCo (Dữ liệu gốc — 31 dòng)',
  description: '4 bảng + 31 dòng dữ liệu gốc từ QL_PhiCo (CK 20212). Lưu ý: dữ liệu gốc có VN350/VJ189 ở CHUYENBAY chưa có trong PHICO.',
  isTestFixture: false,
  seedStatements: [...QLPHICO_CREATE_TABLES_NO_FK_MAPC, ...QLPHICO_SEED],
};

export const QLPHICO_EDGE: SqlDatasetDefinition = {
  id: 'qlphico-20212-grade-edge-v1',
  name: 'CK 20212 — QL_PhiCo (Edge Cases)',
  description: 'Tập dữ liệu biên kiểm thử phi cơ chưa bay 2012–2020, phép chia 2019 và nhân viên trẻ ít chuyến nhất.',
  isTestFixture: true,
  seedStatements: [
    ...QLPHICO_SCHEMA_ONLY.seedStatements,
    `INSERT INTO PHICO VALUES
      ('BL750', 'Airbus B320', 5000),
      ('QH228', 'Airbus B321', 1660),
      ('VJ999', 'Airbus Idle', 3200)`,
    `INSERT INTO NHANVIEN VALUES
      ('MPC.001', 'Đào Duy Thịnh', '1985-05-15', 'Hà Nội', 50000),
      ('MPC.002', 'Phạm Thanh Bình', '1986-05-13', 'Hải Phòng', 70000),
      ('MTV.001', 'Nguyễn Hà Nam', '1989-05-10', 'Đà Nẵng', 45000)`,
    `INSERT INTO CHUYENBAY VALUES
      ('CB19_1', 'BL750', 'HANOI', 'TPHCM', '2019-05-01 07:00:00', '2019-05-01 09:00:00'),
      ('CB19_2', 'QH228', 'HANOI', 'VINH', '2019-06-01 08:00:00', '2019-06-01 09:00:00'),
      ('CB20_1', 'BL750', 'HANOI', 'TOKYO', '2020-02-01 07:00:00', '2020-02-01 13:00:00')`,
    `INSERT INTO CHITIET_CHUYENBAY VALUES
      ('CB19_1', 'MPC.001'), ('CB19_2', 'MPC.001'),
      ('CB19_1', 'MPC.002'), ('CB20_1', 'MPC.002'),
      ('CB19_1', 'MTV.001')`,
  ],
};

// ── CK 20212 — QL_DUAN (also shared with Đề mẫu QLDA.pdf p.2) ──────────────────
const QLDUAN_CREATE_TABLES_NO_FK_DA: string[] = [
  `CREATE TABLE CHUCVU (
    MACHUCVU VARCHAR(10) NOT NULL,
    TENCHUCVU VARCHAR(50) NOT NULL,
    LUONGNC INT NOT NULL,
    CONSTRAINT pk_cv_da PRIMARY KEY (MACHUCVU)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE NHANVIEN (
    MANV VARCHAR(15) NOT NULL,
    HOTENNV VARCHAR(60) NOT NULL,
    NGAYSINH DATE NOT NULL,
    GIOITINH VARCHAR(10) NOT NULL,
    MACHUCVU VARCHAR(10) NOT NULL,
    CONSTRAINT pk_nv_da PRIMARY KEY (MANV),
    CONSTRAINT fk_nv_da_cv FOREIGN KEY (MACHUCVU) REFERENCES CHUCVU(MACHUCVU)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE DUAN (
    MADUAN VARCHAR(15) NOT NULL,
    TENDUAN VARCHAR(100) NOT NULL,
    KINHPHI INT NOT NULL,
    TGBD DATE NOT NULL,
    TGKT DATE NOT NULL,
    CONSTRAINT pk_da_da PRIMARY KEY (MADUAN)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE PHANCONG (
    MADUAN VARCHAR(15) NOT NULL,
    MANV VARCHAR(15) NOT NULL,
    SONGAYCONG INT NOT NULL,
    CONSTRAINT pk_pc_da PRIMARY KEY (MADUAN, MANV),
    CONSTRAINT fk_pc_da_nv FOREIGN KEY (MANV) REFERENCES NHANVIEN(MANV)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

const QLDUAN_SEED: string[] = [
  `INSERT INTO CHUCVU (MACHUCVU, TENCHUCVU, LUONGNC) VALUES
    ('CN', 'Chủ nhiệm', 750),
    ('TVC', 'Thành viên chính', 550),
    ('TV', 'Thành viên', 450),
    ('KTV', 'Kỹ thuật viên', 300)`,

  `INSERT INTO NHANVIEN (MANV, HOTENNV, NGAYSINH, GIOITINH, MACHUCVU) VALUES
    ('GV.0001', 'Lưu Thành Long', '1985-01-10', 'Nam', 'TV'),
    ('GV.0002', 'Lê Thanh Tuấn', '1984-05-15', 'Nam', 'TV'),
    ('GC.0001', 'Nguyễn Văn Nam', '1978-02-15', 'Nam', 'CN'),
    ('GC.0002', 'Nguyễn Lan Hương', '1988-07-18', 'Nữ', 'CN'),
    ('GV.0003', 'Đinh Thu Hằng', '1988-10-19', 'Nữ', 'TV'),
    ('KT.0001', 'Trần Nam Anh', '1979-10-16', 'Nam', 'KTV'),
    ('KT.0002', 'Lê Văn Đồng', '1989-10-20', 'Nam', 'KTV'),
    ('GV.0004', 'Vũ Hồng Hạnh', '1988-10-16', 'Nữ', 'TVC'),
    ('GC.0003', 'Lê Thanh Tùng', '1982-10-23', 'Nam', 'TVC')`,

  `INSERT INTO DUAN (MADUAN, TENDUAN, KINHPHI, TGBD, TGKT) VALUES
    ('CB.001', 'Quốc lộ 1A - Ninh Bình', 50000, '2015-01-01', '2018-01-01'),
    ('CB.002', 'Quốc lộ 1A - Nghệ An', 75000, '2015-10-05', '2018-10-05'),
    ('CB.003', 'Quốc lộ 1A - Hà Tĩnh', 56000, '2016-12-12', '2019-12-12'),
    ('CT.001', 'Thông tin CSVC', 2300, '2018-12-12', '2019-12-12'),
    ('CT.002', 'Thông tin phòng TN', 4300, '2017-01-01', '2018-01-01'),
    ('CT.003', 'Thông tin khoa học', 5400, '2018-01-05', '2019-01-05'),
    ('NN.001', 'Cao tốc Hải Phòng', 45000, '2017-05-05', '2019-05-05'),
    ('NN.002', 'Cao tốc Pháp Vân', 55000, '2018-10-09', '2019-10-05'),
    ('DN.001', 'Trạm thu phí Cầu giẽ', 42000, '2017-01-12', '2019-01-12'),
    ('DN.002', 'Đèo Hải Vân', 17000, '2018-01-12', '2020-01-12')`,

  `INSERT INTO PHANCONG (MADUAN, MANV, SONGAYCONG) VALUES
    ('CB.001', 'GC.0001', 120),
    ('CB.001', 'GV.0001', 150),
    ('CB.001', 'GV.0004', 200),
    ('CB.001', 'GV.0002', 200),
    ('CB.001', 'KT.0001', 150),
    ('CT.001', 'GC.0002', 130),
    ('CT.001', 'GV.0004', 130),
    ('CT.001', 'GV.0002', 180),
    ('CT.001', 'GV.0003', 150),
    ('CT.001', 'KT.0001', 200),
    ('CT.001', 'KT.0002', 230),
    ('NN.002', 'GC.0001', 200),
    ('NN.002', 'GC.0003', 250),
    ('NN.003', 'GC.0002', 150),
    ('NN.003', 'GV.0004', 200),
    ('NN.003', 'GV.0003', 300)`,
];

export const QLDUAN_EMPTY: SqlDatasetDefinition = {
  id: 'qlduan-20212-empty',
  name: 'CK 20212 — QL_Duan / QLDA (Schema trống)',
  description: 'Schema trống cho câu A.1 QL_Duan (CK 20212) và Đề mẫu QLDA.',
  isTestFixture: false,
  seedStatements: [],
};

export const QLDUAN_SCHEMA_ONLY: SqlDatasetDefinition = {
  id: 'qlduan-20212-schema-only',
  name: 'CK 20212 — QL_Duan / QLDA (Chỉ cấu trúc bảng)',
  description: '4 bảng QL_Duan với PK/FK, chưa có dữ liệu.',
  isTestFixture: false,
  seedStatements: [
    ...QLDUAN_CREATE_TABLES_NO_FK_DA.slice(0, 3),
    `CREATE TABLE PHANCONG (
      MADUAN VARCHAR(15) NOT NULL,
      MANV VARCHAR(15) NOT NULL,
      SONGAYCONG INT NOT NULL,
      CONSTRAINT pk_pc_da PRIMARY KEY (MADUAN, MANV),
      CONSTRAINT fk_pc_da_da FOREIGN KEY (MADUAN) REFERENCES DUAN(MADUAN),
      CONSTRAINT fk_pc_da_nv FOREIGN KEY (MANV) REFERENCES NHANVIEN(MANV)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  ],
};

export const QLDUAN_FULL: SqlDatasetDefinition = {
  id: 'qlduan-20212-full',
  name: 'CK 20212 — QL_Duan / QLDA (Dữ liệu gốc — 39 dòng)',
  description: '4 bảng + 39 dòng dữ liệu gốc từ QL_Duan (CK 20212) & QLDA.pdf. Lưu ý: PHANCONG có mã NN.003 chưa có trong DUAN gốc.',
  isTestFixture: false,
  seedStatements: [...QLDUAN_CREATE_TABLES_NO_FK_DA, ...QLDUAN_SEED],
};

export const QLDUAN_EDGE: SqlDatasetDefinition = {
  id: 'qlduan-20212-grade-edge-v1',
  name: 'CK 20212 — QL_Duan / QLDA (Edge Cases)',
  description: 'Tập dữ liệu biên kiểm thử dự án năm 2012, đồng hạng lương và dự án Cao tốc Hải Phòng.',
  isTestFixture: true,
  seedStatements: [
    ...QLDUAN_SCHEMA_ONLY.seedStatements,
    `INSERT INTO CHUCVU VALUES ('CN', 'Chủ nhiệm', 750), ('TV', 'Thành viên', 450)`,
    `INSERT INTO NHANVIEN VALUES
      ('NV01', 'Nguyễn Văn A', '1980-01-01', 'Nam', 'CN'),
      ('NV02', 'Trần Thị B', '1985-05-05', 'Nữ', 'TV'),
      ('NV03', 'Lê Văn C', '1990-03-03', 'Nam', 'TV')`,
    `INSERT INTO DUAN VALUES
      ('DA12_1', 'Dự án 2012 A', 10000, '2012-02-01', '2014-02-01'),
      ('DA12_2', 'Dự án 2012 B', 12000, '2012-06-01', '2015-06-01'),
      ('DA_HP', 'Cao tốc Hải Phòng', 45000, '2018-01-01', '2020-06-01'),
      ('DA_2020', 'Dự án 2020', 30000, '2019-01-01', '2020-12-01')`,
    `INSERT INTO PHANCONG VALUES
      ('DA12_1', 'NV01', 100), ('DA12_2', 'NV01', 120),
      ('DA12_1', 'NV02', 80),
      ('DA_HP', 'NV01', 100), ('DA_HP', 'NV02', 200),
      ('DA_2020', 'NV02', 150), ('DA_2020', 'NV03', 150)`,
  ],
};

export const CK20212_DATASETS: SqlDatasetDefinition[] = [
  QLPHICO_EMPTY,
  QLPHICO_SCHEMA_ONLY,
  QLPHICO_FULL,
  QLDUAN_EMPTY,
  QLDUAN_SCHEMA_ONLY,
  QLDUAN_FULL,
];

export const CK20212_GRADING_DATASETS_BY_ID: Record<string, SqlDatasetDefinition> = {
  [QLPHICO_EMPTY.id]: QLPHICO_EMPTY,
  [QLPHICO_SCHEMA_ONLY.id]: QLPHICO_SCHEMA_ONLY,
  [QLPHICO_FULL.id]: QLPHICO_FULL,
  [QLPHICO_EDGE.id]: QLPHICO_EDGE,
  [QLDUAN_EMPTY.id]: QLDUAN_EMPTY,
  [QLDUAN_SCHEMA_ONLY.id]: QLDUAN_SCHEMA_ONLY,
  [QLDUAN_FULL.id]: QLDUAN_FULL,
  [QLDUAN_EDGE.id]: QLDUAN_EDGE,
};
