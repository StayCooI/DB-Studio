import { useMemo, useState } from 'react';
import { Columns2, Printer, Rows3 } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { CodeExample } from '@/components/ui/CodeExample';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input, Select } from '@/components/ui/FormControls';
import { PageHeader } from '@/components/ui/PageHeader';

interface CheatSheetScreenProps {
  columns: 1 | 2;
  onChangeColumns: (cols: 1 | 2) => void;
}

interface SqlCheatGroup {
  id: string;
  title: string;
  summary: string;
  code: string;
  tips: string[];
}

const SQL_CHEAT_GROUPS: SqlCheatGroup[] = [
  {
    id: 'ddl',
    title: '1. DDL — CREATE TABLE, ALTER TABLE, DROP',
    summary: 'Khởi tạo bảng, khóa chính ghép, khóa ngoài có đặt tên constraint và sửa cấu trúc bảng.',
    code: `CREATE TABLE DangKy (
  MASV VARCHAR(10) NOT NULL,
  MAHP VARCHAR(10) NOT NULL,
  Diem DECIMAL(4,2) NULL,
  NgayDK DATE DEFAULT (CURDATE()),
  PRIMARY KEY (MASV, MAHP),
  CONSTRAINT fk_dk_sv FOREIGN KEY (MASV) REFERENCES SinhVien(MASV)
    ON UPDATE CASCADE ON DELETE RESTRICT
);
ALTER TABLE DangKy ADD COLUMN TrangThai VARCHAR(20) DEFAULT 'Active';
ALTER TABLE DangKy MODIFY COLUMN TrangThai VARCHAR(30) NOT NULL;`,
    tips: [
      'MySQL 8.4 dùng AUTO_INCREMENT (thay IDENTITY) và VARCHAR utf8mb4 (thay NVARCHAR).',
      'Đặt kiểu cột FK (độ dài VARCHAR, UNSIGNED...) KHỚP HỆT cột PK được tham chiếu.',
    ],
  },
  {
    id: 'constraints',
    title: '2. Ràng buộc toàn vẹn & UNIQUE INDEX',
    summary: 'CHECK (hoạt động thật từ MySQL 8.0.16+), UNIQUE, DEFAULT và chỉ mục duy nhất.',
    code: `ALTER TABLE DIEMHP
  ADD CONSTRAINT chk_diem CHECK (DIEM BETWEEN 0 AND 10);
ALTER TABLE PHIEUMUON
  ADD CONSTRAINT chk_ngay CHECK (NGAYHENTRA >= NGAYMUON);
CREATE UNIQUE INDEX uq_sv_email ON SINHVIEN(EMAIL);`,
    tips: [
      'CHECK không được chứa subquery hoặc cột ở bảng khác (cần TRIGGER nếu liên bảng).',
      'UNIQUE INDEX vẫn cho phép nhiều dòng NULL vì NULL != NULL.',
    ],
  },
  {
    id: 'dml',
    title: '3. DML — INSERT, UPDATE JOIN, DELETE an toàn',
    summary: 'Thêm nhiều dòng, chèn từ SELECT, cập nhật kết nối bảng và né lỗi 1093 khi DELETE.',
    code: `INSERT INTO SINHVIEN (MASV, TENSV, KHOA) VALUES
  ('SV01', 'An', 'K64'), ('SV02', 'Bình', 'K63');

-- MySQL: JOIN đặt TRƯỚC SET (ngược thứ tự T-SQL)
UPDATE DIEMHP d
JOIN SINHVIEN sv ON sv.MASV = d.MASV
SET d.DIEM = d.DIEM + 0.5
WHERE sv.KHOA = 'K64';

-- Né lỗi 1093 khi xóa dùng lại cùng bảng
DELETE FROM DIEMHP
WHERE LANHOC = (SELECT x.m FROM (SELECT MIN(LANHOC) m FROM DIEMHP) x);`,
    tips: [
      'Không viết UPDATE a SET ... FROM a JOIN b (sai cú pháp MySQL); phải đặt JOIN trước SET.',
      'DELETE / UPDATE cần subquery chính bảng đích phải bọc thêm 1 lớp (SELECT ... ) AS tmp.',
    ],
  },
  {
    id: 'select-where-null',
    title: '4. SELECT, WHERE, NULL, ORDER BY & LIMIT',
    summary: 'Logic 3 giá trị với NULL, lọc khoảng thời gian nửa mở và phân trang bằng LIMIT.',
    code: `SELECT DISTINCT sv.MASV, sv.TENSV, IFNULL(sv.EMAIL, 'Chưa có') AS Email
FROM SINHVIEN sv
WHERE sv.KHOA IN ('K64', 'K65')
  AND sv.TENSV LIKE 'Nguyễn%'
  AND sv.NGAYSINH >= '2004-01-01' AND sv.NGAYSINH < '2005-01-01'
  AND sv.EMAIL IS NOT NULL
ORDER BY sv.TENSV ASC, sv.MASV ASC
LIMIT 10 OFFSET 0;`,
    tips: [
      'Luôn dùng IS NULL / IS NOT NULL (tuyệt đối KHÔNG dùng = NULL hoặc <> NULL).',
      'MySQL dùng LIMIT N ở cuối truy vấn, KHÔNG có SELECT TOP N như SQL Server.',
    ],
  },
  {
    id: 'joins',
    title: '5. JOIN đa bảng, LEFT JOIN tìm khuyết & Self-Join',
    summary: 'Kết nối trong, tìm đối tượng chưa từng phát sinh bản ghi (anti-join) và ghép cặp cùng bảng.',
    code: `-- Tìm SV chưa có dòng điểm nào (Anti-Join)
SELECT sv.MASV, sv.TENSV
FROM SINHVIEN sv
LEFT JOIN DIEMHP d ON d.MASV = sv.MASV
WHERE d.MASV IS NULL;

-- Ghép cặp SV cùng KHOA không trùng/lật ngược cặp
SELECT a.MASV, b.MASV, a.KHOA
FROM SINHVIEN a
JOIN SINHVIEN b ON a.KHOA = b.KHOA AND a.MASV < b.MASV;`,
    tips: [
      'Điều kiện lọc trên bảng bên phải của LEFT JOIN phải đặt trong ON; chỉ đặt WHERE right.id IS NULL khi muốn tìm dòng không khớp.',
    ],
  },
  {
    id: 'groupby-having',
    title: '6. GROUP BY, HAVING & Thống kê có điều kiện',
    summary: 'Phân biệt COUNT(*)/COUNT(col)/COUNT(DISTINCT col), ONLY_FULL_GROUP_BY và NULLIF.',
    code: `SELECT sv.MASV, sv.TENSV,
       COUNT(d.MAHP) AS SoMon,
       SUM(CASE WHEN d.DIEM >= 5 THEN 1 ELSE 0 END) AS SoMonDat,
       ROUND(100.0 * SUM(CASE WHEN d.DIEM >= 5 THEN 1 ELSE 0 END)
             / NULLIF(COUNT(d.MAHP), 0), 2) AS TyLeDat
FROM SINHVIEN sv
LEFT JOIN DIEMHP d ON d.MASV = sv.MASV
GROUP BY sv.MASV, sv.TENSV
HAVING COUNT(d.MAHP) >= 1
ORDER BY TyLeDat DESC;`,
    tips: [
      'Thứ tự chạy: FROM/JOIN -> WHERE -> GROUP BY -> HAVING -> SELECT -> ORDER BY -> LIMIT.',
      'LEFT JOIN kết hợp COUNT(d.MAHP) thay vì COUNT(*) để SV chưa có dòng điểm trả về 0 chứ không trả về 1.',
    ],
  },
  {
    id: 'subquery-division',
    title: '7. Subquery, NOT EXISTS, Top-N đồng hạng & Phép chia SQL',
    summary: 'Mẫu câu hỏi phân loại cao: Top đồng hạng bằng CTE và Phép chia "tất cả" không sót.',
    code: `-- Top-N đồng hạng (thay SELECT TOP 1 WITH TIES)
WITH TongDiem AS (
  SELECT MASV, SUM(DIEM) AS Tong FROM DIEMHP GROUP BY MASV
)
SELECT MASV, Tong FROM TongDiem
WHERE Tong = (SELECT MAX(Tong) FROM TongDiem);

-- Phép chia: SV học TẤT CẢ học phần thuộc loại Bắt buộc
SELECT sv.MASV, sv.TENSV FROM SINHVIEN sv
WHERE NOT EXISTS (
  SELECT 1 FROM HOCPHAN hp WHERE hp.BATBUOC = 1
    AND NOT EXISTS (
      SELECT 1 FROM DIEMHP d
      WHERE d.MASV = sv.MASV AND d.MAHP = hp.MAHP
    )
);`,
    tips: [
      'Ưu tiên NOT EXISTS thay vì NOT IN nếu cột trả về từ subquery có thể chứa NULL.',
      'Kiểm tra lại tập chia rỗng hoặc bảng đối chiếu có bản ghi trùng trước khi chốt HAVING COUNT(DISTINCT ...).',
    ],
  },
  {
    id: 'string-date-union',
    title: '8. UNION, CASE, Chuỗi & Ngày giờ MySQL 8.4',
    summary: 'Các hàm xử lý chuỗi UTF-8, khoảng ngày và hợp nhiều tập kết quả.',
    code: `SELECT CONCAT(TENSV, ' (', UPPER(KHOA), ')') AS HoSo,
       CHAR_LENGTH(TENSV) AS SoKyTu,
       LENGTH(TENSV) AS SoByteUTF8,
       DATEDIFF(CURDATE(), NGAYSINH) AS SoNgayTuoi
FROM SINHVIEN
WHERE NGAYSINH >= DATE_SUB(CURDATE(), INTERVAL 25 YEAR);`,
    tips: [
      'SQL Server LEN() -> MySQL CHAR_LENGTH() (đừng dùng LENGTH vì đếm byte UTF-8 tiếng Việt sẽ ra nhiều hơn!).',
      'DATEDIFF(d2, d1) trong MySQL chỉ nhận 2 tham số ngày và tính d2 - d1 (ngày sau trừ trước).',
      'UNION loại trùng và sắp xếp ngầm; dùng UNION ALL khi muốn giữ mọi dòng và chạy nhanh hơn.',
    ],
  },
  {
    id: 'view',
    title: '9. Khung nhìn (CREATE OR REPLACE VIEW)',
    summary: 'Tạo view tái sử dụng và ràng buộc cập nhật WITH CHECK OPTION.',
    code: `CREATE OR REPLACE VIEW v_SinhVienGioi AS
SELECT sv.MASV, sv.TENSV, sv.KHOA, ROUND(AVG(d.DIEM), 2) AS DiemTB
FROM SINHVIEN sv
JOIN DIEMHP d ON d.MASV = sv.MASV
GROUP BY sv.MASV, sv.TENSV, sv.KHOA
HAVING AVG(d.DIEM) >= 8.0;

SELECT * FROM v_SinhVienGioi ORDER BY DiemTB DESC;`,
    tips: [
      'Luôn dùng CREATE OR REPLACE VIEW để chạy lại script nhiều lần không lỗi đã tồn tại.',
      'VIEW chỉ là câu SELECT lưu sẵn, không tự nhân bản dữ liệu.',
    ],
  },
  {
    id: 'procedure',
    title: '10. Stored Procedure — DELIMITER, DECLARE, IN/OUT/INOUT',
    summary: 'Thủ tục lưu trữ chuẩn MySQL 8.4: khai báo biến trước lệnh, IF/WHILE và gọi CALL.',
    code: `DROP PROCEDURE IF EXISTS sp_TongKetSV //
CREATE PROCEDURE sp_TongKetSV(
  IN p_masv VARCHAR(10),
  OUT p_soMonDat INT
)
BEGIN
  DECLARE v_nguong DECIMAL(4,2) DEFAULT 5.0;
  SELECT COUNT(*) INTO p_soMonDat
  FROM DIEMHP WHERE MASV = p_masv AND DIEM >= v_nguong;
END //
DELIMITER ;
CALL sp_TongKetSV('SV001', @kq);
SELECT @kq;`,
    tips: [
      'Tất cả DECLARE biến phải đặt ở đầu khối BEGIN trước mọi SET/SELECT/IF.',
      'Kết thúc thân khối bằng END// khi đã đổi DELIMITER //, sau đó trả lại DELIMITER ;.',
    ],
  },
  {
    id: 'trigger',
    title: '11. TRIGGER & SIGNAL + Bảng quy đổi SQL Server → MySQL 8.4',
    summary: 'Kiểm soát nghiệp vụ liên bảng bằng BEFORE/AFTER TRIGGER với NEW/OLD và SIGNAL SQLSTATE.',
    code: `DELIMITER //
CREATE TRIGGER trg_kiemtra_diem
BEFORE INSERT ON DIEMHP
FOR EACH ROW
BEGIN
  IF NEW.DIEM IS NOT NULL AND (NEW.DIEM < 0 OR NEW.DIEM > 10) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Điểm học phần phải nằm trong [0, 10]';
  END IF;
END //
DELIMITER ;`,
    tips: [
      'Dùng BEFORE để chỉnh NEW.col hoặc chặn ngay bằng SIGNAL SQLSTATE \'45000\'.',
      'Dùng AFTER để ghi log sang bảng khác hoặc cập nhật cột đếm tổng hợp (nhớ không sửa chính bảng đang kích hoạt trigger).',
      'SQL Server TOP N -> LIMIT N | GETDATE() -> NOW()/CURDATE() | ISNULL(a,b) -> IFNULL(a,b) | NVARCHAR -> VARCHAR | + nối chuỗi -> CONCAT().',
    ],
  },
];

export function CheatSheetScreen({ columns, onChangeColumns }: CheatSheetScreenProps) {
  const [groupFilter, setGroupFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const normQuery = searchQuery.trim().toLowerCase();
  const visibleGroups = useMemo(() => {
    return SQL_CHEAT_GROUPS.filter((g) => {
      if (groupFilter !== 'all' && g.id !== groupFilter) return false;
      if (!normQuery) return true;
      const hay = `${g.title} ${g.summary} ${g.code} ${g.tips.join(' ')}`.toLowerCase();
      return hay.includes(normQuery);
    });
  }, [groupFilter, normQuery]);

  return (
    <div className="page-container">
      <div className="no-print">
        <PageHeader
          eyebrow="CK LAB · MYSQL 8.4"
          title="SQL Cheat Sheet — CK Lab (MySQL 8.4)"
          subtitle="Phiếu tra cứu nhanh 100% cú pháp MySQL 8.4 và bẫy chuyển đổi từ SQL Server cho chế độ Open-book và in khổ A4."
          actions={
            <>
              <Button
                variant={columns === 1 ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => onChangeColumns(1)}
              >
                <Rows3 size={15} />
                <span>1 cột</span>
              </Button>
              <Button
                variant={columns === 2 ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => onChangeColumns(2)}
              >
                <Columns2 size={15} />
                <span>2 cột</span>
              </Button>
              <Button variant="primary" size="sm" onClick={() => window.print()}>
                <Printer size={15} />
                <span>In / Xuất PDF A4</span>
              </Button>
            </>
          }
        />

        <div
          style={{
            display: 'flex',
            gap: '0.75rem',
            flexWrap: 'wrap',
            alignItems: 'flex-end',
            marginBottom: '1.1rem',
          }}
        >
          <div style={{ minWidth: 220, flex: '1 1 240px', maxWidth: 340 }}>
            <Input
              id="cheat-search"
              label="Tìm nhanh cú pháp SQL"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="LIMIT, JOIN, DELIMITER, SIGNAL, lỗi 1093..."
            />
          </div>
          <div style={{ minWidth: 260, flex: '1 1 260px', maxWidth: 380 }}>
            <Select
              id="cheat-topic-select"
              label="Nhóm lệnh MySQL 8.4"
              value={groupFilter}
              onChange={(e) => setGroupFilter(e.target.value)}
              options={[
                { value: 'all', label: `Tất cả (${SQL_CHEAT_GROUPS.length} nhóm lệnh)` },
                ...SQL_CHEAT_GROUPS.map((g) => ({ value: g.id, label: g.title })),
              ]}
            />
          </div>
        </div>
      </div>

      <section className="cheat-sheet-page" aria-label="Bản in A4 SQL Cheat Sheet">
        <header
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'baseline',
            borderBottom: '1px solid var(--border-strong)',
            paddingBottom: '0.5rem',
            marginBottom: '0.9rem',
            gap: '0.5rem',
            flexWrap: 'wrap',
          }}
        >
          <h2 style={{ fontSize: '1.12rem', margin: 0 }}>DB Studio — SQL Cheat Sheet (MySQL 8.4)</h2>
          <span className="font-mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
            CK Thực hành CSDL · IT3090 / IT3290E
          </span>
        </header>

        {visibleGroups.length === 0 ? (
          <EmptyState
            title="Không tìm thấy nhóm lệnh phù hợp"
            description="Thử từ khóa khác như JOIN, GROUP BY, PROCEDURE, TRIGGER hoặc đặt lại bộ lọc."
          />
        ) : (
          <div className={`cheat-sheet-grid cheat-sheet-grid--${columns}`}>
            {visibleGroups.map((group) => (
              <div key={group.id} className="cheat-card">
                <h3>{group.title}</h3>
                <p>{group.summary}</p>
                <div style={{ margin: '0.55rem 0' }}>
                  <CodeExample code={group.code} language="sql" compact />
                </div>
                <ul className="library-bullet-list" style={{ fontSize: 'var(--text-xs)' }}>
                  {group.tips.map((tip) => (
                    <li key={tip}>{tip}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
