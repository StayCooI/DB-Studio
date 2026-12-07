import rawCk20202 from '@data/sql/ck-20202.json';
import rawCk20211 from '@data/sql/ck-20211.json';
import rawCk20212 from '@data/sql/ck-20212.json';
import rawClubMembership from '@data/sql/club-membership-20261.json';
import rawDangKyHoc from '@data/sql/dangkyhoc-20242.json';
import rawExamGradeEasy from '@data/sql/exam-grade-easy.json';
import rawMidtermExams from '@data/sql/midterm-exams.json';
import rawFixtureDemo from '@data/sql/phase1-demo.json';
import rawQlbongdaLab23 from '@data/sql/qlbongda-lab2-3.json';
import rawQlbongdaLab3c4 from '@data/sql/qlbongda-lab3c-4.json';
import rawQlNhaSach from '@data/sql/qlnhasach-20252.json';
import rawRestaurant from '@data/sql/restaurant-20242.json';
import rawSampleExams from '@data/sql/sample-exams.json';
import rawSqlPatterns from '@data/sql/sql-patterns.json';
import type { SqlDemoQuestion, SqlOpenBookPattern, SqlTableSchema } from '@/types/spec';
import { EXTRA_STATIC_SCHEMAS } from './sqlExamSetsExtraSchemas';

export interface SqlExamSet {
  id: string;
  title: string;
  subtitle: string;
  examType: 'final' | 'midterm' | 'sample' | 'lab' | 'fixture';
  semester: string | null;
  examCode?: string | null;
  schemaLabel?: string | null;
  totalPoints: number | null;
  originalExamRule: string;
  dataProvenance: 'original' | 'synthetic';
  isTestFixture: boolean;
  durationMinutes: number | null;
  openBook: boolean;
  mockExamMeta?: {
    durationMinutes: number;
    filename: string;
    marker: string;
    mandatorySchemaSetup: boolean;
    mutatingQuestionLast: boolean;
    pointBreakdown: { basic: number; intermediate: number; advanced: number };
  };
  questions: SqlDemoQuestion[];
}

export const SQL_PATTERNS: SqlOpenBookPattern[] = rawSqlPatterns as SqlOpenBookPattern[];
export const SQL_PATTERNS_BY_ID: Record<string, SqlOpenBookPattern> = Object.fromEntries(
  SQL_PATTERNS.map((p) => [p.id, p]),
);

const QUANLYDIEM_STATIC_SCHEMA: SqlTableSchema[] = [
  {
    name: 'HOCPHAN',
    description: 'Danh sách học phần (8 bản ghi gốc)',
    columns: [
      { name: 'MAHP', type: 'VARCHAR(10)', key: 'PK' },
      { name: 'TENHP', type: 'VARCHAR(100)' },
      { name: 'SOTINCHI', type: 'INT' },
    ],
    sampleRows: [
      { MAHP: 'HP001', TENHP: 'Đại số', SOTINCHI: 3 },
      { MAHP: 'HP002', TENHP: 'Giải tích 1', SOTINCHI: 3 },
      { MAHP: 'HP003', TENHP: 'Giải tích 2', SOTINCHI: 2 },
    ],
  },
  {
    name: 'SINHVIEN',
    description: 'Danh sách sinh viên (9 bản ghi gốc)',
    columns: [
      { name: 'MASV', type: 'VARCHAR(10)', key: 'PK' },
      { name: 'TENSV', type: 'VARCHAR(100)' },
      { name: 'KHOA', type: 'VARCHAR(20)' },
      { name: 'EMAIL', type: 'VARCHAR(120)', nullable: true },
      { name: 'NGAYSINH', type: 'DATE', nullable: true },
    ],
    sampleRows: [
      { MASV: 'SV001', TENSV: 'Nguyễn Thị Linh', KHOA: 'K64', EMAIL: 'linhNguyeN@gmail.com', NGAYSINH: '2001-03-15' },
      { MASV: 'SV002', TENSV: 'Lê Thị Hạnh', KHOA: 'K63', EMAIL: 'hanh2000@gmail.com', NGAYSINH: '2000-05-05' },
      { MASV: 'SV003', TENSV: 'Hồ Quang Vinh', KHOA: 'K60', EMAIL: 'vinh.hoquang@gmail.com', NGAYSINH: '1998-07-10' },
    ],
  },
  {
    name: 'DIEMHP',
    description: 'Kết quả học phần (6 bản ghi gốc)',
    columns: [
      { name: 'MASV', type: 'VARCHAR(10)', key: 'PK', references: 'SINHVIEN.MASV' },
      { name: 'MAHP', type: 'VARCHAR(10)', key: 'PK', references: 'HOCPHAN.MAHP' },
      { name: 'LANHOC', type: 'INT', key: 'PK' },
      { name: 'DIEM', type: 'DECIMAL(4,2)' },
      { name: 'HOCKY', type: 'INT' },
      { name: 'NAMHOC', type: 'VARCHAR(20)' },
    ],
    sampleRows: [
      { MASV: 'SV006', MAHP: 'HP001', LANHOC: 1, DIEM: 3.0, HOCKY: 1, NAMHOC: '2023-2024' },
      { MASV: 'SV001', MAHP: 'HP003', LANHOC: 1, DIEM: 6.5, HOCKY: 2, NAMHOC: '2023-2024' },
      { MASV: 'SV006', MAHP: 'HP001', LANHOC: 2, DIEM: 7.0, HOCKY: 2, NAMHOC: '2024-2025' },
    ],
  },
  {
    name: 'DIEMRL',
    description: 'Điểm rèn luyện (6 bản ghi gốc)',
    columns: [
      { name: 'MASV', type: 'VARCHAR(10)', key: 'PK', references: 'SINHVIEN.MASV' },
      { name: 'HOCKY', type: 'INT', key: 'PK' },
      { name: 'NAMHOC', type: 'VARCHAR(20)', key: 'PK' },
      { name: 'DIEM', type: 'INT' },
    ],
    sampleRows: [
      { MASV: 'SV001', HOCKY: 1, NAMHOC: '2023-2024', DIEM: 80 },
      { MASV: 'SV002', HOCKY: 2, NAMHOC: '2023-2024', DIEM: 30 },
      { MASV: 'SV003', HOCKY: 2, NAMHOC: '2023-2024', DIEM: 40 },
    ],
  },
];

const QLBONGDA_FULL_STATIC_SCHEMA: SqlTableSchema[] = [
  {
    name: 'QUOCGIA',
    description: 'Danh sách quốc gia (7 dòng)',
    columns: [
      { name: 'MAQG', type: 'VARCHAR(5)', key: 'PK' },
      { name: 'TENQG', type: 'VARCHAR(60)' },
    ],
    sampleRows: [
      { MAQG: 'VN', TENQG: 'Việt Nam' },
      { MAQG: 'BRA', TENQG: 'Bra-xin' },
      { MAQG: 'ANH', TENQG: 'Anh Quốc' },
    ],
  },
  {
    name: 'TINH',
    description: 'Danh sách tỉnh/thành phố (6 dòng)',
    columns: [
      { name: 'MATINH', type: 'VARCHAR(5)', key: 'PK' },
      { name: 'TENTINH', type: 'VARCHAR(100)' },
    ],
    sampleRows: [
      { MATINH: 'BD', TENTINH: 'Bình Dương' },
      { MATINH: 'DN', TENTINH: 'Đà Nẵng' },
      { MATINH: 'GL', TENTINH: 'Gia Lai' },
    ],
  },
  {
    name: 'SANVD',
    description: 'Danh sách sân vận động (6 dòng)',
    columns: [
      { name: 'MASAN', type: 'VARCHAR(5)', key: 'PK' },
      { name: 'TENSAN', type: 'VARCHAR(100)' },
      { name: 'DIACHI', type: 'VARCHAR(200)', nullable: true },
    ],
    sampleRows: [
      { MASAN: 'GD', TENSAN: 'Gò Đậu', DIACHI: '123 QL1, TX Thủ Dầu Một, Bình Dương' },
      { MASAN: 'CL', TENSAN: 'Chi Lăng', DIACHI: '127 Võ Văn Tần, Đà Nẵng' },
    ],
  },
  {
    name: 'CAULACBO',
    description: 'Danh sách câu lạc bộ (6 dòng)',
    columns: [
      { name: 'MACLB', type: 'VARCHAR(5)', key: 'PK' },
      { name: 'TENCLB', type: 'VARCHAR(100)' },
      { name: 'MASAN', type: 'VARCHAR(5)', references: 'SANVD.MASAN' },
      { name: 'MATINH', type: 'VARCHAR(5)', references: 'TINH.MATINH' },
    ],
    sampleRows: [
      { MACLB: 'BBD', TENCLB: 'BECAMEX BÌNH DƯƠNG', MASAN: 'GD', MATINH: 'BD' },
      { MACLB: 'SDN', TENCLB: 'SHB ĐÀ NẴNG', MASAN: 'CL', MATINH: 'DN' },
      { MACLB: 'HAGL', TENCLB: 'HOÀNG ANH GIA LAI', MASAN: 'PL', MATINH: 'GL' },
    ],
  },
  {
    name: 'CAUTHU',
    description: 'Danh sách cầu thủ (9 dòng)',
    columns: [
      { name: 'MACT', type: 'INT', key: 'PK' },
      { name: 'HOTEN', type: 'VARCHAR(100)' },
      { name: 'VITRI', type: 'VARCHAR(20)' },
      { name: 'NGAYSINH', type: 'DATE', nullable: true },
      { name: 'DIACHI', type: 'VARCHAR(200)', nullable: true },
      { name: 'MACLB', type: 'VARCHAR(5)', references: 'CAULACBO.MACLB' },
      { name: 'MAQG', type: 'VARCHAR(5)', references: 'QUOCGIA.MAQG' },
      { name: 'SO', type: 'INT' },
    ],
    sampleRows: [
      { MACT: 1, HOTEN: 'Nguyễn Vũ Phong', VITRI: 'Tiền vệ', NGAYSINH: '1990-02-20', DIACHI: null, MACLB: 'BBD', MAQG: 'VN', SO: 17 },
      { MACT: 2, HOTEN: 'Nguyễn Công Vinh', VITRI: 'Tiền đạo', NGAYSINH: '1992-03-10', DIACHI: null, MACLB: 'HAGL', MAQG: 'VN', SO: 9 },
      { MACT: 6, HOTEN: 'Ronaldo', VITRI: 'Tiền vệ', NGAYSINH: '1989-12-12', DIACHI: null, MACLB: 'SDN', MAQG: 'BRA', SO: 7 },
    ],
  },
  {
    name: 'HUANLUYENVIEN',
    description: 'Danh sách huấn luyện viên (6 dòng)',
    columns: [
      { name: 'MAHLV', type: 'VARCHAR(5)', key: 'PK' },
      { name: 'TENHLV', type: 'VARCHAR(100)' },
      { name: 'NGAYSINH', type: 'DATE', nullable: true },
      { name: 'DIACHI', type: 'VARCHAR(200)', nullable: true },
      { name: 'DIENTHOAI', type: 'VARCHAR(20)', nullable: true },
      { name: 'MAQG', type: 'VARCHAR(5)', references: 'QUOCGIA.MAQG' },
    ],
    sampleRows: [
      { MAHLV: 'HLV01', TENHLV: 'Vital', NGAYSINH: '1955-10-15', DIACHI: null, DIENTHOAI: '0918011075', MAQG: 'BDN' },
      { MAHLV: 'HLV02', TENHLV: 'Lê Huỳnh Đức', NGAYSINH: '1972-05-20', DIACHI: null, DIENTHOAI: '01223456789', MAQG: 'VN' },
    ],
  },
  {
    name: 'HLV_CLB',
    description: 'Phân công HLV - CLB (6 dòng)',
    columns: [
      { name: 'MAHLV', type: 'VARCHAR(5)', key: 'PK', references: 'HUANLUYENVIEN.MAHLV' },
      { name: 'MACLB', type: 'VARCHAR(5)', key: 'PK', references: 'CAULACBO.MACLB' },
      { name: 'VAITRO', type: 'VARCHAR(100)' },
    ],
    sampleRows: [
      { MAHLV: 'HLV01', MACLB: 'BBD', VAITRO: 'HLV Chính' },
      { MAHLV: 'HLV02', MACLB: 'SDN', VAITRO: 'HLV Chính' },
    ],
  },
  {
    name: 'TRANDAU',
    description: 'Danh sách trận đấu (8 dòng)',
    columns: [
      { name: 'MATRAN', type: 'INT', key: 'PK' },
      { name: 'NAM', type: 'INT' },
      { name: 'VONG', type: 'INT' },
      { name: 'NGAYTD', type: 'DATE' },
      { name: 'MACLB1', type: 'VARCHAR(5)', references: 'CAULACBO.MACLB' },
      { name: 'MACLB2', type: 'VARCHAR(5)', references: 'CAULACBO.MACLB' },
      { name: 'MASAN', type: 'VARCHAR(5)', references: 'SANVD.MASAN' },
      { name: 'KETQUA', type: 'VARCHAR(5)' },
    ],
    sampleRows: [
      { MATRAN: 1, NAM: 2009, VONG: 1, NGAYTD: '2009-02-07', MACLB1: 'BBD', MACLB2: 'SDN', MASAN: 'GD', KETQUA: '3-0' },
      { MATRAN: 7, NAM: 2009, VONG: 4, NGAYTD: '2009-03-07', MACLB1: 'KKH', MACLB2: 'TPY', MASAN: 'NT', KETQUA: '1-0' },
    ],
  },
  {
    name: 'BANGXH',
    description: 'Bảng xếp hạng theo vòng (20 dòng)',
    columns: [
      { name: 'MACLB', type: 'VARCHAR(5)', key: 'PK', references: 'CAULACBO.MACLB' },
      { name: 'NAM', type: 'INT', key: 'PK' },
      { name: 'VONG', type: 'INT', key: 'PK' },
      { name: 'SOTRAN', type: 'INT' },
      { name: 'THANG', type: 'INT' },
      { name: 'HOA', type: 'INT' },
      { name: 'THUA', type: 'INT' },
      { name: 'HIEUSO', type: 'VARCHAR(5)' },
      { name: 'DIEM', type: 'INT' },
      { name: 'HANG', type: 'INT' },
    ],
    sampleRows: [
      { MACLB: 'BBD', NAM: 2009, VONG: 3, SOTRAN: 3, THANG: 2, HOA: 0, THUA: 1, HIEUSO: '4-5', DIEM: 6, HANG: 1 },
      { MACLB: 'GDT', NAM: 2009, VONG: 3, SOTRAN: 2, THANG: 1, HOA: 1, THUA: 0, HIEUSO: '3-1', DIEM: 4, HANG: 2 },
    ],
  },
];

const QLNHASACH_STATIC_SCHEMA: SqlTableSchema[] = [
  {
    name: 'SACH',
    description: 'Danh mục sách (8 bản ghi gốc CK 20252)',
    columns: [
      { name: 'MASACH', type: 'VARCHAR(10)', key: 'PK' },
      { name: 'TENSACH', type: 'VARCHAR(200)' },
      { name: 'TACGIA', type: 'VARCHAR(100)', nullable: true },
      { name: 'THELOAI', type: 'VARCHAR(50)', nullable: true },
      { name: 'GIABIA', type: 'DECIMAL(10,0)', nullable: true },
      { name: 'NXB', type: 'VARCHAR(100)', nullable: true },
    ],
    sampleRows: [
      { MASACH: 'S001', TENSACH: 'Lập trình Python cơ bản', TACGIA: 'Nguyễn Văn A', THELOAI: 'IT', GIABIA: 150000, NXB: 'NXB Trẻ' },
      { MASACH: 'S005', TENSACH: 'Vật lý đại cương', TACGIA: 'Phạm Thị D', THELOAI: 'KHTN', GIABIA: 95000, NXB: 'NXB GD' },
    ],
  },
  {
    name: 'DOCGIA',
    description: 'Danh sách độc giả (6 bản ghi gốc CK 20252)',
    columns: [
      { name: 'MADG', type: 'VARCHAR(10)', key: 'PK' },
      { name: 'HOTEN', type: 'VARCHAR(100)' },
      { name: 'DCHI', type: 'VARCHAR(200)', nullable: true },
      { name: 'SODT', type: 'VARCHAR(15)', nullable: true },
      { name: 'NGSINH', type: 'DATE', nullable: true },
      { name: 'LOAI', type: 'VARCHAR(10)', nullable: true },
    ],
    sampleRows: [
      { MADG: 'DG001', HOTEN: 'Nguyễn Minh Khoa', DCHI: '12 Lê Lợi, HN', SODT: '0912345678', NGSINH: '2000-03-05', LOAI: 'SV' },
      { MADG: 'DG003', HOTEN: 'Lê Đức Anh', DCHI: '56 Nguyễn Trãi, HN', SODT: '0934567890', NGSINH: '1990-11-20', LOAI: 'GV' },
    ],
  },
  {
    name: 'HOADON',
    description: 'Hóa đơn bán sách (10 bản ghi gốc CK 20252)',
    columns: [
      { name: 'SOHD', type: 'VARCHAR(10)', key: 'PK' },
      { name: 'NGAYHD', type: 'DATE', nullable: true },
      { name: 'MADG', type: 'VARCHAR(10)', key: 'FK', references: 'DOCGIA.MADG', nullable: true },
    ],
    sampleRows: [
      { SOHD: 'HD001', NGAYHD: '2022-03-10', MADG: 'DG001' },
      { SOHD: 'HD009', NGAYHD: '2023-10-10', MADG: 'DG006' },
    ],
  },
  {
    name: 'CTHOADON',
    description: 'Chi tiết hóa đơn (16 bản ghi gốc CK 20252)',
    columns: [
      { name: 'SOHD', type: 'VARCHAR(10)', key: 'PK', references: 'HOADON.SOHD' },
      { name: 'MASACH', type: 'VARCHAR(10)', key: 'PK', references: 'SACH.MASACH' },
      { name: 'SOLUONG', type: 'INT', nullable: true },
    ],
    sampleRows: [
      { SOHD: 'HD001', MASACH: 'S001', SOLUONG: 2 },
      { SOHD: 'HD009', MASACH: 'S001', SOLUONG: 3 },
    ],
  },
];

const DANGKYHOC_STATIC_SCHEMA: SqlTableSchema[] = [
  {
    name: 'HOCPHAN',
    description: 'Học phần (8 bản ghi gốc CK 20242)',
    columns: [
      { name: 'MAHP', type: 'VARCHAR(10)', key: 'PK' },
      { name: 'TENHP', type: 'VARCHAR(100)' },
      { name: 'LOAIHP', type: 'VARCHAR(30)' },
      { name: 'SOTINCHI', type: 'INT' },
    ],
    sampleRows: [
      { MAHP: 'HP001', TENHP: 'Đại số', LOAIHP: 'Đại cương', SOTINCHI: 3 },
      { MAHP: 'HP007', TENHP: 'An toàn thông tin', LOAIHP: 'Chuyên ngành', SOTINCHI: 3 },
    ],
  },
  {
    name: 'LOPHOCPHAN',
    description: 'Lớp học phần (6 bản ghi gốc CK 20242)',
    columns: [
      { name: 'MALHP', type: 'VARCHAR(10)', key: 'PK' },
      { name: 'MAHP', type: 'VARCHAR(10)', key: 'FK', references: 'HOCPHAN.MAHP' },
      { name: 'HOCKY', type: 'INT' },
      { name: 'NAMHOC', type: 'VARCHAR(20)' },
    ],
    sampleRows: [
      { MALHP: '23110', MAHP: 'HP001', HOCKY: 1, NAMHOC: '2023-2024' },
      { MALHP: '24170', MAHP: 'HP007', HOCKY: 1, NAMHOC: '2024-2025' },
    ],
  },
  {
    name: 'SINHVIEN',
    description: 'Sinh viên (9 bản ghi gốc CK 20242)',
    columns: [
      { name: 'MASV', type: 'VARCHAR(10)', key: 'PK' },
      { name: 'TENSV', type: 'VARCHAR(100)' },
      { name: 'EMAIL', type: 'VARCHAR(120)', nullable: true },
      { name: 'SDT', type: 'VARCHAR(15)', nullable: true },
      { name: 'NGAYSINH', type: 'DATE', nullable: true },
    ],
    sampleRows: [
      { MASV: 'SV001', TENSV: 'Nguyễn Văn Nam', EMAIL: 'nvn@gmail.com', SDT: '0901123456', NGAYSINH: '2001-03-15' },
      { MASV: 'SV005', TENSV: 'Lê Thị Hạnh', EMAIL: 'lth@gmail.com', SDT: '0901334987', NGAYSINH: '2005-02-09' },
    ],
  },
  {
    name: 'DANGKY',
    description: 'Đăng ký lớp học phần (8 bản ghi gốc CK 20242)',
    columns: [
      { name: 'MASV', type: 'VARCHAR(10)', key: 'PK', references: 'SINHVIEN.MASV' },
      { name: 'MALHP', type: 'VARCHAR(10)', key: 'PK', references: 'LOPHOCPHAN.MALHP' },
    ],
    sampleRows: [
      { MASV: 'SV005', MALHP: '23110' },
      { MASV: 'SV001', MALHP: '24170' },
    ],
  },
];

const RESTAURANT_STATIC_SCHEMA: SqlTableSchema[] = [
  {
    name: 'Table',
    description: 'Restaurant tables (8 original rows CK 20242)',
    columns: [
      { name: 'table_id', type: 'VARCHAR(10)', key: 'PK' },
      { name: 'seating_capacity', type: 'INT' },
      { name: 'floor', type: 'INT' },
    ],
    sampleRows: [
      { table_id: 'T1', seating_capacity: 2, floor: 1 },
      { table_id: 'T7', seating_capacity: 2, floor: 2 },
    ],
  },
  {
    name: 'Customer',
    description: 'Customers (6 original rows CK 20242)',
    columns: [
      { name: 'customer_id', type: 'VARCHAR(10)', key: 'PK' },
      { name: 'customer_name', type: 'VARCHAR(100)' },
      { name: 'phone', type: 'VARCHAR(20)', nullable: true },
      { name: 'birthday', type: 'DATE', nullable: true },
    ],
    sampleRows: [
      { customer_id: 'C001', customer_name: 'Trần Thị Nhung', phone: '0901334987', birthday: '2000-05-05' },
      { customer_id: 'C005', customer_name: 'Michael Johnson', phone: '0801655118', birthday: '2002-08-19' },
    ],
  },
  {
    name: 'Reservation',
    description: 'Reservations (6 original rows CK 20242)',
    columns: [
      { name: 'reservation_id', type: 'VARCHAR(10)', key: 'PK' },
      { name: 'customer_id', type: 'VARCHAR(10)', key: 'FK', references: 'Customer.customer_id' },
      { name: 'requested_seats', type: 'INT' },
      { name: 'reservation_date', type: 'DATE' },
      { name: 'in_time', type: 'TIME' },
      { name: 'out_time', type: 'TIME' },
      { name: 'state', type: 'VARCHAR(20)' },
    ],
    sampleRows: [
      { reservation_id: 'R002', customer_id: 'C001', requested_seats: 6, reservation_date: '2025-05-30', in_time: '16:30:00', out_time: '20:00:00', state: 'completed' },
      { reservation_id: 'R004', customer_id: 'C005', requested_seats: 10, reservation_date: '2025-06-10', in_time: '19:00:00', out_time: '21:30:00', state: 'booked' },
    ],
  },
  {
    name: 'Reservation_table',
    description: 'Table assignments (10 original rows CK 20242)',
    columns: [
      { name: 'reservation_id', type: 'VARCHAR(10)', key: 'PK', references: 'Reservation.reservation_id' },
      { name: 'table_id', type: 'VARCHAR(10)', key: 'PK', references: 'Table.table_id' },
    ],
    sampleRows: [
      { reservation_id: 'R004', table_id: 'T3' },
      { reservation_id: 'R004', table_id: 'T6' },
    ],
  },
];

const CLUB_MEMBERSHIP_STATIC_SCHEMA: SqlTableSchema[] = [
  {
    name: 'STUDENT',
    description: 'Students (13 synthetic/practice rows GK 20261)',
    columns: [
      { name: 'student_id', type: 'INT', key: 'PK' },
      { name: 'full_name', type: 'VARCHAR(100)' },
      { name: 'faculty', type: 'VARCHAR(100)' },
      { name: 'year', type: 'INT' },
    ],
    sampleRows: [
      { student_id: 101, full_name: 'Nguyen Van An', faculty: 'Computer Science', year: 1 },
      { student_id: 103, full_name: 'Le Minh Chau', faculty: 'Computer Science', year: 3 },
    ],
  },
  {
    name: 'CLUB',
    description: 'University clubs (8 synthetic/practice rows GK 20261)',
    columns: [
      { name: 'club_id', type: 'INT', key: 'PK' },
      { name: 'club_name', type: 'VARCHAR(150)' },
      { name: 'category', type: 'VARCHAR(100)' },
      { name: 'founded_date', type: 'DATE' },
    ],
    sampleRows: [
      { club_id: 1, club_name: 'AI Research Club', category: 'Academic', founded_date: '2020-09-10' },
      { club_id: 3, club_name: 'English Club', category: 'Language', founded_date: '2018-03-15' },
    ],
  },
  {
    name: 'MEMBERSHIP',
    description: 'Club registrations (32 synthetic/practice rows GK 20261)',
    columns: [
      { name: 'membership_id', type: 'INT', key: 'PK' },
      { name: 'student_id', type: 'INT', key: 'FK', references: 'STUDENT.student_id' },
      { name: 'club_id', type: 'INT', key: 'FK', references: 'CLUB.club_id' },
      { name: 'registered_date', type: 'DATE' },
      { name: 'status', type: 'VARCHAR(20)' },
    ],
    sampleRows: [
      { membership_id: 1, student_id: 101, club_id: 1, registered_date: '2025-02-10', status: 'approved' },
      { membership_id: 25, student_id: 108, club_id: 7, registered_date: '2026-03-01', status: 'pending' },
    ],
  },
];

function normalizeVerifiedQuestions(raw: unknown): SqlDemoQuestion[] {
  const list = Array.isArray(raw) ? (raw as SqlDemoQuestion[]) : [];
  return list
    .filter((q) => q.type === 'sql' && q.verification?.status === 'verified')
    .map((q) => {
      if (q.schema.length === 0 && q.datasetId.startsWith('quanlydiem-') && q.datasetId !== 'quanlydiem-empty') {
        return { ...q, schema: QUANLYDIEM_STATIC_SCHEMA };
      }
      if (q.schema.length === 0 && q.datasetId.startsWith('qlbongda-exam-')) {
        return q.datasetId.endsWith('-empty') ? q : { ...q, schema: EXTRA_STATIC_SCHEMAS['qlbongda-exam'] };
      }
      if (q.schema.length === 0 && q.datasetId.startsWith('qlbongda-')) {
        return { ...q, schema: QLBONGDA_FULL_STATIC_SCHEMA };
      }
      if (q.schema.length === 0 && q.datasetId.startsWith('ck20202-') && !q.datasetId.endsWith('-empty')) {
        return { ...q, schema: EXTRA_STATIC_SCHEMAS.ck20202 };
      }
      if (q.schema.length === 0 && q.datasetId.startsWith('ck20211-01-') && !q.datasetId.endsWith('-empty')) {
        return { ...q, schema: EXTRA_STATIC_SCHEMAS['ck20211-01'] };
      }
      if (q.schema.length === 0 && q.datasetId.startsWith('ck20211-02-') && !q.datasetId.endsWith('-empty')) {
        return { ...q, schema: EXTRA_STATIC_SCHEMAS['ck20211-02'] };
      }
      if (q.schema.length === 0 && q.datasetId.startsWith('qlphico-') && !q.datasetId.endsWith('-empty')) {
        return { ...q, schema: EXTRA_STATIC_SCHEMAS.qlphico };
      }
      if (q.schema.length === 0 && q.datasetId.startsWith('qlduan-') && !q.datasetId.endsWith('-empty')) {
        return { ...q, schema: EXTRA_STATIC_SCHEMAS.qlduan };
      }
      if (q.schema.length === 0 && q.datasetId.startsWith('qlkhachhang-') && !q.datasetId.endsWith('-empty')) {
        return { ...q, schema: EXTRA_STATIC_SCHEMAS.qlkhachhang };
      }
      if (q.schema.length === 0 && q.datasetId.startsWith('qlchuyenbay-') && !q.datasetId.endsWith('-empty')) {
        return { ...q, schema: EXTRA_STATIC_SCHEMAS.qlchuyenbay };
      }
      if (q.schema.length === 0 && q.datasetId.startsWith('lms-') && !q.datasetId.endsWith('-empty')) {
        return { ...q, schema: EXTRA_STATIC_SCHEMAS.lms };
      }
      if (q.schema.length === 0 && q.datasetId.startsWith('bookstore-') && !q.datasetId.endsWith('-empty')) {
        return { ...q, schema: EXTRA_STATIC_SCHEMAS.bookstore };
      }
      if (q.schema.length === 0 && q.datasetId.startsWith('english-') && !q.datasetId.endsWith('-empty')) {
        return { ...q, schema: EXTRA_STATIC_SCHEMAS.english };
      }
      if (q.schema.length === 0 && q.datasetId.startsWith('interview-') && !q.datasetId.endsWith('-empty')) {
        return { ...q, schema: EXTRA_STATIC_SCHEMAS.interview };
      }
      if (q.schema.length === 0 && q.datasetId.startsWith('testevent-') && !q.datasetId.endsWith('-empty')) {
        return { ...q, schema: EXTRA_STATIC_SCHEMAS.testevent };
      }
      if (q.schema.length === 0 && q.datasetId.startsWith('qlnhasach-') && q.datasetId !== 'qlnhasach-empty') {
        return { ...q, schema: QLNHASACH_STATIC_SCHEMA };
      }
      if (q.schema.length === 0 && q.datasetId.startsWith('dangkyhoc-') && q.datasetId !== 'dangkyhoc-empty') {
        return { ...q, schema: DANGKYHOC_STATIC_SCHEMA };
      }
      if (q.schema.length === 0 && q.datasetId.startsWith('restaurant-') && q.datasetId !== 'restaurant-empty') {
        return { ...q, schema: RESTAURANT_STATIC_SCHEMA };
      }
      if (q.schema.length === 0 && q.datasetId.startsWith('club-membership-')) {
        return { ...q, schema: CLUB_MEMBERSHIP_STATIC_SCHEMA };
      }
      return q;
    });
}

const allClubQuestions = normalizeVerifiedQuestions(rawClubMembership);
const allCk20202Questions = normalizeVerifiedQuestions(rawCk20202);
const allCk20211Questions = normalizeVerifiedQuestions(rawCk20211);
const allCk20212Questions = normalizeVerifiedQuestions(rawCk20212);
const allSampleQuestions = normalizeVerifiedQuestions(rawSampleExams);
const allMidtermQuestions = normalizeVerifiedQuestions(rawMidtermExams);

export const SQL_EXAM_SETS: SqlExamSet[] = [
  {
    id: 'qlnhasach-20252',
    title: 'Đề CK 20252 — QLNhaSach',
    subtitle: 'Đề cuối kỳ · 10 câu (65 phút · 10 điểm) · Dữ liệu gốc 40 dòng · Quy định gốc: Closed-book',
    examType: 'final',
    semester: '20252',
    totalPoints: 10,
    originalExamRule: 'Đề gốc: Không sử dụng tài liệu',
    dataProvenance: 'original',
    isTestFixture: false,
    durationMinutes: 65,
    openBook: true,
    questions: normalizeVerifiedQuestions(rawQlNhaSach),
  },
  {
    id: 'dangkyhoc-20242',
    title: 'Đề CK 20242 — DangKyHoc',
    subtitle: 'Đề cuối kỳ · 10 câu (60 phút · 10 điểm) · Dữ liệu gốc 31 dòng · Quy định gốc: Open-book',
    examType: 'final',
    semester: '20242',
    totalPoints: 10,
    originalExamRule: 'Đề gốc: Được phép sử dụng tài liệu',
    dataProvenance: 'original',
    isTestFixture: false,
    durationMinutes: 60,
    openBook: true,
    questions: normalizeVerifiedQuestions(rawDangKyHoc),
  },
  {
    id: 'restaurant-20242',
    title: 'Đề CK 20242 — RestaurantReservationDB',
    subtitle: 'Đề cuối kỳ (EN/VI) · 10 câu (60 phút · 10 điểm) · Dữ liệu gốc 30 dòng · Quy định gốc: Open-book',
    examType: 'final',
    semester: '20242',
    totalPoints: 10,
    originalExamRule: 'Đề gốc: Được phép sử dụng tài liệu',
    dataProvenance: 'original',
    isTestFixture: false,
    durationMinutes: 60,
    openBook: true,
    questions: normalizeVerifiedQuestions(rawRestaurant),
  },
  {
    id: 'exam-grade-easy',
    title: 'Đề CK Lab — QuanLyDiem_MSSV (Exam_Grade_easy)',
    subtitle: 'Đề cuối kỳ · 10 câu (A.1–A.2, B.1–B.8) · 60 phút · Dữ liệu gốc 29 dòng',
    examType: 'final',
    semester: null,
    totalPoints: 10,
    originalExamRule: 'Đề gốc: Tài liệu giấy',
    dataProvenance: 'original',
    isTestFixture: false,
    durationMinutes: 60,
    openBook: true,
    questions: normalizeVerifiedQuestions(rawExamGradeEasy),
  },
  {
    id: 'club-membership-20261-e1',
    title: 'Đề GK 20261 — Club Membership (Exam 1)',
    subtitle: 'Đề giữa kỳ · 10 câu (90 phút · 10 điểm) · Dữ liệu mô phỏng (synthetic)',
    examType: 'midterm',
    semester: '20261',
    totalPoints: 10,
    originalExamRule: 'Đề gốc: Tạo bảng bắt buộc (0đ), 10 câu tính điểm',
    dataProvenance: 'synthetic',
    isTestFixture: false,
    durationMinutes: 90,
    openBook: true,
    mockExamMeta: {
      durationMinutes: 90,
      filename: 'StudentID.sql',
      marker: '-- Question n',
      mandatorySchemaSetup: true,
      mutatingQuestionLast: true,
      pointBreakdown: { basic: 4, intermediate: 3, advanced: 3 },
    },
    questions: allClubQuestions.filter((q) => q.id.startsWith('cm-20261-e1-')),
  },
  {
    id: 'club-membership-20261-e2',
    title: 'Đề GK 20261 — Club Membership (Exam 2)',
    subtitle: 'Đề giữa kỳ · 10 câu (90 phút · 10 điểm) · Dữ liệu mô phỏng (synthetic)',
    examType: 'midterm',
    semester: '20261',
    totalPoints: 10,
    originalExamRule: 'Đề gốc: Tạo bảng bắt buộc (0đ), 10 câu tính điểm',
    dataProvenance: 'synthetic',
    isTestFixture: false,
    durationMinutes: 90,
    openBook: true,
    mockExamMeta: {
      durationMinutes: 90,
      filename: 'StudentID.sql',
      marker: '-- Question n',
      mandatorySchemaSetup: true,
      mutatingQuestionLast: true,
      pointBreakdown: { basic: 4, intermediate: 3, advanced: 3 },
    },
    questions: allClubQuestions.filter((q) => q.id.startsWith('cm-20261-e2-')),
  },
  {
    id: 'qlbongda-lab2-3',
    title: 'Bài tập thực hành — QLBongDa (Lab 2, 3 & 4)',
    subtitle: '66 câu đã kiểm chứng (Lab 2: 18 · Lab 3: 28 · Lab 4: 20) · MySQL 8.4',
    examType: 'lab',
    semester: null,
    totalPoints: null,
    originalExamRule: 'Bài tập thực hành theo Lab',
    dataProvenance: 'original',
    isTestFixture: false,
    durationMinutes: null,
    openBook: true,
    questions: [
      ...normalizeVerifiedQuestions(rawQlbongdaLab23),
      ...normalizeVerifiedQuestions(rawQlbongdaLab3c4),
    ],
    schemaLabel: '9 bảng (Lab 1–4)',
  },
  // ── Phase 3.3C.2: CK 20202, 20211, 20212 ───────────────────────────────────
  {
    id: 'ck-20202-231',
    title: 'Đề CK 20202 — Đề 231 (QLDA / Nhân viên)',
    subtitle: 'Đề cuối kỳ · 10 câu (70 phút · 10 điểm) · Dữ liệu gốc 59 dòng',
    examType: 'final',
    semester: '20202',
    examCode: 'Đề 231',
    schemaLabel: '5 bảng (CHUCVU, PHONGBAN, NHANVIEN, DUAN, PHANCONG)',
    totalPoints: 10,
    originalExamRule: 'Đề gốc: Không ghi quy định tài liệu',
    dataProvenance: 'original',
    isTestFixture: false,
    durationMinutes: 70,
    openBook: true,
    questions: allCk20202Questions.filter((q) => q.id.startsWith('ck20202-231-')),
  },
  {
    id: 'ck-20202-232',
    title: 'Đề CK 20202 — Đề 232 (QLDA / Nhân viên)',
    subtitle: 'Đề cuối kỳ · 10 câu (75 phút · 10 điểm) · Dữ liệu gốc 59 dòng',
    examType: 'final',
    semester: '20202',
    examCode: 'Đề 232',
    schemaLabel: '5 bảng (CHUCVU, PHONGBAN, NHANVIEN, DUAN, PHANCONG)',
    totalPoints: 10,
    originalExamRule: 'Đề gốc: Không ghi quy định tài liệu',
    dataProvenance: 'original',
    isTestFixture: false,
    durationMinutes: 75,
    openBook: true,
    questions: allCk20202Questions.filter((q) => q.id.startsWith('ck20202-232-')),
  },
  {
    id: 'ck-20211-01',
    title: 'Đề CK 20211 — Đề 01 (Quản lý chuyến bay)',
    subtitle: 'Đề cuối kỳ · 11 câu (90 phút · 10 điểm) · Dữ liệu gốc 39 dòng',
    examType: 'final',
    semester: '20211',
    examCode: 'Đề 01',
    schemaLabel: '4 bảng (NHANVIEN, MAYBAY, CHUYENBAY, CHITIETCHUYENBAY)',
    totalPoints: 10,
    originalExamRule: 'Đề gốc: Không sử dụng tài liệu',
    dataProvenance: 'original',
    isTestFixture: false,
    durationMinutes: 90,
    openBook: true,
    questions: allCk20211Questions.filter((q) => q.id.startsWith('ck20211-01-')),
  },
  {
    id: 'ck-20211-02',
    title: 'Đề CK 20211 — Đề 02 (Quản lý bán hàng)',
    subtitle: 'Đề cuối kỳ · 11 câu (90 phút · 10 điểm) · Dữ liệu gốc 45 dòng',
    examType: 'final',
    semester: '20211',
    examCode: 'Đề 02',
    schemaLabel: '4 bảng (DAILY, SANPHAM, HOADONXUAT, CHITIETHDXUAT)',
    totalPoints: 10,
    originalExamRule: 'Đề gốc: Không sử dụng tài liệu',
    dataProvenance: 'original',
    isTestFixture: false,
    durationMinutes: 90,
    openBook: true,
    questions: allCk20211Questions.filter((q) => q.id.startsWith('ck20211-02-')),
  },
  {
    id: 'ck-20212-qlphico',
    title: 'Đề CK 20212 — QL_PhiCo (Canonical)',
    subtitle: 'Đề cuối kỳ · 9 câu (60 phút · 10 điểm) · Dữ liệu gốc 31 dòng (đã gộp trùng QLPhiCo.pdf)',
    examType: 'final',
    semester: '20212',
    examCode: 'QL_PhiCo',
    schemaLabel: '4 bảng (PHICO, NHANVIEN, CHUYENBAY, CHITIET_CHUYENBAY)',
    totalPoints: 10,
    originalExamRule: 'Đề gốc: Được phép sử dụng tài liệu',
    dataProvenance: 'original',
    isTestFixture: false,
    durationMinutes: 60,
    openBook: true,
    questions: allCk20212Questions.filter((q) => q.id.startsWith('ck20212-pc-')),
  },
  {
    id: 'ck-20212-qlduan',
    title: 'Đề CK 20212 — QL_Duan',
    subtitle: 'Đề cuối kỳ · 9 câu (10 điểm) · Dữ liệu gốc 39 dòng',
    examType: 'final',
    semester: '20212',
    examCode: 'QL_Duan',
    schemaLabel: '4 bảng (CHUCVU, NHANVIEN, DUAN, PHANCONG)',
    totalPoints: 10,
    originalExamRule: 'Đề gốc: Được phép sử dụng tài liệu',
    dataProvenance: 'original',
    isTestFixture: false,
    durationMinutes: null,
    openBook: true,
    questions: allCk20212Questions.filter((q) => q.id.startsWith('ck20212-da-')),
  },
  // ── Phase 3.3C.2: Đề mẫu ───────────────────────────────────────────────────
  {
    id: 'sample-qlbongda-exam',
    title: 'Đề mẫu — QLBongDa (Schema 4 bảng đề thi)',
    subtitle: 'Đề mẫu · 8 câu (50 phút · 7 điểm ghi nhận) · Dữ liệu mô phỏng (Synthetic)',
    examType: 'sample',
    semester: null,
    examCode: 'QLBongDa (4 bảng)',
    schemaLabel: '4 bảng đề thi (DOIBONG, CAUTHU, THIDAU, PENELTY)',
    totalPoints: 7,
    originalExamRule: 'Đề gốc: Được phép sử dụng tài liệu',
    dataProvenance: 'synthetic',
    isTestFixture: false,
    durationMinutes: 50,
    openBook: true,
    questions: allSampleQuestions.filter((q) => q.id.startsWith('sample-qlbd-')),
  },
  {
    id: 'sample-qlda',
    title: 'Đề mẫu — QLDA',
    subtitle: 'Đề mẫu · 8 câu (50 phút · 7 điểm ghi nhận) · Dữ liệu gốc 39 dòng',
    examType: 'sample',
    semester: null,
    examCode: 'QLDA',
    schemaLabel: '4 bảng (CHUCVU, NHANVIEN, DUAN, PHANCONG)',
    totalPoints: 7,
    originalExamRule: 'Đề gốc: Được phép sử dụng tài liệu',
    dataProvenance: 'original',
    isTestFixture: false,
    durationMinutes: 50,
    openBook: true,
    questions: allSampleQuestions.filter((q) => q.id.startsWith('sample-qlda-')),
  },
  {
    id: 'sample-qlkhachhang',
    title: 'Đề mẫu — QLKhachHang',
    subtitle: 'Đề mẫu · 9 câu (50 phút · 10 điểm) · Dữ liệu gốc 40 dòng',
    examType: 'sample',
    semester: null,
    examCode: 'QLKhachHang',
    schemaLabel: '4 bảng (KHACHHANG, SANPHAM, HOADON, CTHOADON)',
    totalPoints: 10,
    originalExamRule: 'Đề gốc: Được phép sử dụng tài liệu',
    dataProvenance: 'original',
    isTestFixture: false,
    durationMinutes: 50,
    openBook: true,
    questions: allSampleQuestions.filter((q) => q.id.startsWith('sample-qlkh-')),
  },
  {
    id: 'sample-qlchuyenbay',
    title: 'Đề mẫu — QLChuyenBay (chưa rõ học kỳ)',
    subtitle: 'Đề mẫu · 10 câu (60 phút · 10 điểm) · Dữ liệu gốc 40 dòng',
    examType: 'sample',
    semester: null,
    examCode: 'QLChuyenBay',
    schemaLabel: '5 bảng (MAYBAY, SANBAY, CHUYENBAY, HANHKHACH, DATVE)',
    totalPoints: 10,
    originalExamRule: 'Đề gốc: Được phép sử dụng tài liệu',
    dataProvenance: 'original',
    isTestFixture: false,
    durationMinutes: 60,
    openBook: true,
    questions: allSampleQuestions.filter((q) => q.id.startsWith('sample-qlcb-')),
  },
  // ── Phase 3.3C.2: Đề giữa kỳ (20212 IT3290E, 20251, 20252) ─────────────────
  {
    id: 'gk-20212-lms',
    title: 'Đề GK 20212 (IT3290E) — Learning Management System',
    subtitle: 'Đề giữa kỳ (EN) · 11 câu (120 phút) · Dữ liệu mô phỏng (Synthetic)',
    examType: 'midterm',
    semester: '20212',
    examCode: 'IT3290E-LMS',
    schemaLabel: '3 bảng (Students, Subjects, Enrollments)',
    totalPoints: 10,
    originalExamRule: 'Đề gốc: Paper-based materials allowed',
    dataProvenance: 'synthetic',
    isTestFixture: false,
    durationMinutes: 120,
    openBook: true,
    questions: allMidtermQuestions.filter((q) => q.id.startsWith('gk20212-lms-')),
  },
  {
    id: 'gk-20212-bookstore',
    title: 'Đề GK 20212 (IT3290E) — Bookstore Management',
    subtitle: 'Đề giữa kỳ (EN) · 11 câu (120 phút) · Dữ liệu mô phỏng (Synthetic)',
    examType: 'midterm',
    semester: '20212',
    examCode: 'IT3290E-Bookstore',
    schemaLabel: '3 bảng (Books, Orders, OrderDetails)',
    totalPoints: 10,
    originalExamRule: 'Đề gốc: Paper-based materials allowed',
    dataProvenance: 'synthetic',
    isTestFixture: false,
    durationMinutes: 120,
    openBook: true,
    questions: allMidtermQuestions.filter((q) => q.id.startsWith('gk20212-bs-')),
  },
  {
    id: 'gk-20251-english',
    title: 'Đề GK 20251 — English Test (Luyện Khí Tầng 12)',
    subtitle: 'Đề giữa kỳ · 11 câu (80 phút) · Dữ liệu mô phỏng (Synthetic)',
    examType: 'midterm',
    semester: '20251',
    examCode: 'Luyện Khí Tầng 12',
    schemaLabel: '3 bảng (Candidate, Take, Test)',
    totalPoints: 10,
    originalExamRule: 'Đề gốc: Không ghi quy định tài liệu',
    dataProvenance: 'synthetic',
    isTestFixture: false,
    durationMinutes: 80,
    openBook: true,
    questions: allMidtermQuestions.filter((q) => q.id.startsWith('gk20251-eng-')),
  },
  {
    id: 'gk-20252-interview',
    title: 'Đề GK 20252 — Đề 1: Applicant / Result / Interview',
    subtitle: 'Đề giữa kỳ · 11 câu (70 phút) · Dữ liệu mô phỏng (Synthetic)',
    examType: 'midterm',
    semester: '20252',
    examCode: 'Đề 1 (Interview)',
    schemaLabel: '3 bảng (Applicant, Result, Interview)',
    totalPoints: 10,
    originalExamRule: 'Đề gốc: Không ghi quy định tài liệu',
    dataProvenance: 'synthetic',
    isTestFixture: false,
    durationMinutes: 70,
    openBook: true,
    questions: allMidtermQuestions.filter((q) => q.id.startsWith('gk20252-int-')),
  },
  {
    id: 'gk-20252-testevent',
    title: 'Đề GK 20252 — Đề 2: Learner / TakePart / TestEvent',
    subtitle: 'Đề giữa kỳ · 11 câu (70 phút) · Dữ liệu mô phỏng (Synthetic)',
    examType: 'midterm',
    semester: '20252',
    examCode: 'Đề 2 (TestEvent)',
    schemaLabel: '3 bảng (Learner, TakePart, TestEvent)',
    totalPoints: 10,
    originalExamRule: 'Đề gốc: Không ghi quy định tài liệu',
    dataProvenance: 'synthetic',
    isTestFixture: false,
    durationMinutes: 70,
    openBook: true,
    questions: allMidtermQuestions.filter((q) => q.id.startsWith('gk20252-lrn-')),
  },
  {
    id: 'fixture-qlbd-demo',
    title: 'Test Fixture — QLBongDa (Kiểm thử nội bộ)',
    subtitle: '2 câu mẫu dùng kiểm thử MySQL Sandbox',
    examType: 'fixture',
    semester: null,
    totalPoints: null,
    originalExamRule: 'Kiểm thử nội bộ',
    dataProvenance: 'synthetic',
    isTestFixture: true,
    durationMinutes: null,
    openBook: true,
    questions: normalizeVerifiedQuestions(rawFixtureDemo),
  },
];

export const ALL_VERIFIED_SQL_QUESTIONS: SqlDemoQuestion[] = SQL_EXAM_SETS.flatMap(
  (set) => set.questions,
);

export const OFFICIAL_VERIFIED_SQL_QUESTIONS: SqlDemoQuestion[] = SQL_EXAM_SETS.filter(
  (set) => !set.isTestFixture,
).flatMap((set) => set.questions);

export function findExamSetByQuestionId(questionId: string): SqlExamSet {
  return (
    SQL_EXAM_SETS.find((set) => set.questions.some((q) => q.id === questionId)) ??
    SQL_EXAM_SETS[0]
  );
}

export function resolveSandboxDatasetId(questionDatasetId: string): string {
  if (questionDatasetId === 'demo-qlbd') {
    return 'fixture-qlbd-v1';
  }
  return questionDatasetId;
}
