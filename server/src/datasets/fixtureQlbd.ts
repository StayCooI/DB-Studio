export interface SqlDatasetDefinition {
  id: string;
  name: string;
  description: string;
  isTestFixture: boolean;
  seedStatements: string[];
}

export const FIXTURE_QLBD_V1: SqlDatasetDefinition = {
  id: 'fixture-qlbd-v1',
  name: 'QLBongDa (Test Fixture — Tự tạo)',
  description:
    'Tập dữ liệu kiểm thử tối giản gồm CAULACBO và CAUTHU (có CLB nhiều cầu thủ, CLB 0 cầu thủ, giá trị NULL, giá trị trùng lặp, PK/FK/CHECK). Không phải đề thi thật.',
  isTestFixture: true,
  seedStatements: [
    `CREATE TABLE CAULACBO (
      MACLB VARCHAR(10) NOT NULL,
      TENCLB VARCHAR(100) NOT NULL,
      TINHTHANH VARCHAR(60) NULL,
      NAMTHANHLAP INT NULL,
      CONSTRAINT pk_caulacbo PRIMARY KEY (MACLB)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE CAUTHU (
      MACT INT NOT NULL,
      HOTEN VARCHAR(100) NOT NULL,
      VITRI VARCHAR(40) NOT NULL,
      NGAYSINH DATE NULL,
      DIACHI VARCHAR(120) NULL,
      SOAO INT NOT NULL,
      LUONG DECIMAL(14, 2) NULL,
      MACLB VARCHAR(10) NOT NULL,
      CONSTRAINT pk_cauthu PRIMARY KEY (MACT),
      CONSTRAINT fk_cauthu_clb FOREIGN KEY (MACLB) REFERENCES CAULACBO(MACLB)
        ON UPDATE CASCADE ON DELETE RESTRICT,
      CONSTRAINT chk_cauthu_soao CHECK (SOAO BETWEEN 1 AND 99)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `INSERT INTO CAULACBO (MACLB, TENCLB, TINHTHANH, NAMTHANHLAP) VALUES
      ('HNFC', 'Hà Nội FC', 'Hà Nội', 2006),
      ('HAGL', 'Hoàng Anh Gia Lai', 'Gia Lai', 2001),
      ('SLNA', 'Sông Lam Nghệ An', 'Nghệ An', 1979),
      ('HPFC', 'Hải Phòng FC', 'Hải Phòng', 2001)`,

    `INSERT INTO CAUTHU (MACT, HOTEN, VITRI, NGAYSINH, DIACHI, SOAO, LUONG, MACLB) VALUES
      (101, 'Nguyễn Văn An', 'Tiền đạo', '1999-04-12', 'Hà Nội', 10, 45000000.50, 'HNFC'),
      (102, 'Trần Minh Bình', 'Tiền vệ', '2001-08-23', 'Hà Nội', 8, 32500000.00, 'HNFC'),
      (103, 'Lê Quốc Cường', 'Thủ môn', NULL, NULL, 1, 28000000.75, 'HNFC'),
      (104, 'Phạm Gia Huy', 'Tiền đạo', '2000-11-05', 'Gia Lai', 10, 40000000.00, 'HAGL'),
      (105, 'Vũ Đức Dũng', 'Hậu vệ', '1998-02-19', NULL, 4, NULL, 'HAGL'),
      (106, 'Hoàng Văn Em', 'Tiền vệ', '2002-07-01', 'Nghệ An', 8, 25000000.00, 'SLNA')`,
  ],
};

import { CK20202_DATASETS } from './ck20202.ts';
import { CK20211_DATASETS } from './ck20211.ts';
import { CK20212_DATASETS } from './ck20212.ts';
import { CLUB_MEMBERSHIP_DATASETS } from './clubMembership.ts';
import { DANGKYHOC_DATASETS } from './dangKyHoc.ts';
import { MIDTERM_EXAMS_DATASETS } from './midtermExams.ts';
import { QLBONGDA_FULL_V1, QLBONGDA_LAB3C_UNCONSTRAINED_V1 } from './qlBongDaFull.ts';
import { QLNHASACH_DATASETS } from './qlNhaSach.ts';
import { QUANLYDIEM_DATASETS } from './quanLyDiem.ts';
import { RESTAURANT_DATASETS } from './restaurantReservation.ts';
import { SAMPLE_EXAMS_DATASETS } from './sampleExams.ts';

export const DATASETS_BY_ID: Record<string, SqlDatasetDefinition> = {
  [FIXTURE_QLBD_V1.id]: FIXTURE_QLBD_V1,
  [QLBONGDA_FULL_V1.id]: QLBONGDA_FULL_V1,
  [QLBONGDA_LAB3C_UNCONSTRAINED_V1.id]: QLBONGDA_LAB3C_UNCONSTRAINED_V1,
  ...Object.fromEntries(QUANLYDIEM_DATASETS.map((ds) => [ds.id, ds])),
  ...Object.fromEntries(QLNHASACH_DATASETS.map((ds) => [ds.id, ds])),
  ...Object.fromEntries(DANGKYHOC_DATASETS.map((ds) => [ds.id, ds])),
  ...Object.fromEntries(RESTAURANT_DATASETS.map((ds) => [ds.id, ds])),
  ...Object.fromEntries(CLUB_MEMBERSHIP_DATASETS.map((ds) => [ds.id, ds])),
  ...Object.fromEntries(CK20202_DATASETS.map((ds) => [ds.id, ds])),
  ...Object.fromEntries(CK20211_DATASETS.map((ds) => [ds.id, ds])),
  ...Object.fromEntries(CK20212_DATASETS.map((ds) => [ds.id, ds])),
  ...Object.fromEntries(SAMPLE_EXAMS_DATASETS.map((ds) => [ds.id, ds])),
  ...Object.fromEntries(MIDTERM_EXAMS_DATASETS.map((ds) => [ds.id, ds])),
};

export const AVAILABLE_DATASETS = Object.values(DATASETS_BY_ID).map((ds) => ({
  id: ds.id,
  name: ds.name,
  description: ds.description,
  isTestFixture: ds.isTestFixture,
}));
