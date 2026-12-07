import { ALL_KNOWLEDGE_BY_ID } from '@/data/knowledgeLibrary';
import { CH4_BY_ID } from '@/data/questionBank';
import { FINAL_THEORY_BY_ID } from '@/data/finalTheoryBank';

export const TOPIC_LABELS: Record<string, string> = {
  // Chapters
  'ch1-2': 'Ch.1–2: Tổng quan & Mô hình ER',
  ch3: 'Ch.3: Đại số quan hệ & SQL',
  ch4: 'Ch.4: Phụ thuộc hàm & Chuẩn hóa',
  ch5: 'Ch.5: Xử lý & Tối ưu truy vấn',
  ch6: 'Ch.6: Lưu trữ, Giao dịch & Bảo mật',
  lab: 'Thực hành SQL (MySQL 8.4)',

  // Chapter 4 (GK2 + Final)
  'fd-closure': 'Bao đóng tập thuộc tính',
  'armstrong-axioms': 'Tiên đề Armstrong & Suy diễn',
  'candidate-keys': 'Khóa ứng viên (TN / TĐ / TG)',
  'all-candidate-keys': 'Tìm mọi khóa ứng viên',
  'closure-cardinality': 'So sánh lực lượng bao đóng',
  'fd-equivalence': 'Tương đương tập PTH',
  'minimal-cover': 'Phủ tối thiểu',
  'non-redundant-cover': 'Phủ không dư thừa',
  'fd-projection': 'Hình chiếu tập PTH',
  'normal-form-1nf': 'Dạng chuẩn 1NF',
  'normal-form-2nf': 'Dạng chuẩn 2NF',
  'normal-form-3nf': 'Dạng chuẩn 3NF',
  'normal-form-bcnf': 'Dạng chuẩn BCNF',
  'normal-forms': 'Dạng chuẩn 1NF–BCNF',
  'chase-algorithm': 'Thuật toán 5 (Chase)',
  'chase-algorithm-5': 'Thuật toán 5 (Chase)',
  'lossless-join': 'Bảo toàn thông tin',
  'dependency-preservation': 'Bảo toàn tập PTH',
  'synthesis-3nf': 'Tổng hợp 3NF (Bernstein)',
  decomposition: 'Phân rã chuẩn hóa',
  'decomposition-bcnf': 'Phân rã BCNF',

  // Final Theory Ch.1-2, Ch.3, Ch.5, Ch.6
  'er-model': 'Mô hình Thực thể – Liên kết (ER)',
  'er-to-relational': 'Chuyển đổi ER sang Quan hệ',
  'ra-basics': 'Đại số quan hệ cơ bản',
  'ra-join-division': 'Join & Phép chia ĐSQH',
  'ra-optimization': 'Biến đổi tương đương ĐSQH',
  'null-logic': 'Logic 3 giá trị (NULL)',
  'sql-queries': 'Truy vấn SQL & Tập hợp',
  'storage-indexing': 'Lưu trữ, Hash & B+Tree',
  'transactions-recovery': 'Giao dịch, 2PL & Phục hồi Log',
  'security-views': 'Bảo mật, Phân quyền, View & Trigger',

  // SQL Lab topics
  'create-table': 'Tạo bảng (CREATE TABLE)',
  'alter-table': 'Sửa cấu trúc bảng (ALTER TABLE)',
  'primary-key': 'Khóa chính (PRIMARY KEY)',
  'foreign-key': 'Khóa ngoại (FOREIGN KEY)',
  'check-constraint': 'Ràng buộc CHECK',
  'unique-index': 'Ràng buộc UNIQUE',
  'insert-into': 'Thêm dữ liệu (INSERT)',
  update: 'Cập nhật (UPDATE)',
  delete: 'Xóa dữ liệu (DELETE)',
  'inner-join': 'Kết nối bảng (INNER JOIN)',
  'left-join': 'Kết nối ngoài (LEFT JOIN)',
  'self-join': 'Tự kết nối (SELF JOIN)',
  where: 'Điều kiện lọc WHERE',
  distinct: 'Loại trùng (DISTINCT)',
  'order-by': 'Sắp xếp (ORDER BY)',
  'group-by': 'Gom nhóm (GROUP BY)',
  having: 'Lọc nhóm (HAVING)',
  'count-distinct': 'Đếm phân biệt (COUNT DISTINCT)',
  'case-when': 'Biểu thức điều kiện (CASE WHEN)',
  'date-functions': 'Hàm ngày giờ (DATE / YEAR)',
  'date-range': 'Lọc khoảng thời gian',
  'time-overlap': 'Xử lý giao khoảng thời gian',
  'string-functions': 'Hàm xử lý chuỗi',
  'percentage-rounding': 'Tính tỷ lệ & Làm tròn',
  subquery: 'Truy vấn con (Subquery)',
  exists: 'Kiểm tra tồn tại (EXISTS)',
  'not-exists': 'Phủ định tồn tại (NOT EXISTS)',
  'relational-division': 'Phép chia quan hệ (ALL)',
  'top-n': 'Top-N (LIMIT / RANK)',
  ties: 'Xử lý đồng hạng (Ties)',
  'create-view': 'Khung nhìn (CREATE VIEW)',
  'stored-procedure': 'Thủ tục lưu trữ (PROCEDURE)',
  trigger: 'Trigger & SIGNAL SQLSTATE',
  'sql-ddl': 'Định nghĩa dữ liệu (DDL)',
  'sql-dml': 'Thao tác dữ liệu (DML)',
  'sql-constraint': 'Ràng buộc toàn vẹn SQL',
  'sql-constraints': 'Ràng buộc toàn vẹn SQL',
  'sql-select-basic': 'Truy vấn SELECT cơ bản',
  'sql-where': 'Mệnh đề WHERE & Điều kiện',
  'sql-null': 'Xử lý giá trị NULL',
  'sql-order-limit': 'Sắp xếp & Giới hạn (ORDER / LIMIT)',
  'sql-join': 'Kết nối bảng (JOIN)',
  'sql-left-join': 'Kết nối trái (LEFT JOIN)',
  'sql-self-join': 'Tự kết nối (SELF JOIN)',
  'sql-aggregation': 'Hàm gộp thống kê (AGGREGATE)',
  'sql-group-by': 'Gom nhóm GROUP BY',
  'sql-having': 'Lọc nhóm HAVING',
  'sql-subquery': 'Truy vấn con (Subquery)',
  'sql-division': 'Phép chia quan hệ SQL',
  'sql-universal-quantifier': 'Lượng từ với mọi (FOR ALL)',
  'sql-top-n': 'Truy vấn Top-N',
  'sql-string-date': 'Hàm chuỗi & Ngày giờ SQL',
  'sql-view': 'Khung nhìn (VIEW)',
  'sql-procedure': 'Thủ tục lưu trữ (Stored Procedure)',
  'sql-trigger': 'Trigger & Ràng buộc hành vi',

  // SQL Skill Buckets
  DDL_DML: 'Schema, DDL & DML',
  SELECT_JOIN: 'SELECT, JOIN & WHERE',
  GROUP_SUBQUERY: 'GROUP BY, HAVING & Subquery',
  VIEW: 'VIEW & Báo cáo tổng hợp',
  PROCEDURE: 'Stored Procedure & Function',
  TRIGGER_CONSTRAINT: 'TRIGGER & Ràng buộc',
};

export function formatTopicLabel(rawId: string): string {
  const id = rawId.trim();
  if (!id) return 'Chủ đề khác';

  if (TOPIC_LABELS[id]) return TOPIC_LABELS[id];

  if (id.startsWith('syllabus:')) {
    const kId = id.slice('syllabus:'.length);
    return ALL_KNOWLEDGE_BY_ID[kId]?.title ?? 'Chủ đề theo đề cương HUST';
  }

  if (ALL_KNOWLEDGE_BY_ID[id]) {
    return ALL_KNOWLEDGE_BY_ID[id].title;
  }

  return id
    .replace(/^(sql|ch\d+|k-ch\d+)-/i, '')
    .split('-')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export function formatDerivedFromLabel(derivedFrom: string): string {
  const clean = derivedFrom.trim();
  if (!clean) return 'tài liệu chuẩn hóa HUST';

  if (clean.startsWith('syllabus:')) {
    const kId = clean.slice('syllabus:'.length);
    return ALL_KNOWLEDGE_BY_ID[kId]?.title ?? 'Chuyên đề kiến thức HUST';
  }

  if (ALL_KNOWLEDGE_BY_ID[clean]) {
    return ALL_KNOWLEDGE_BY_ID[clean].title;
  }

  const ch4Question = CH4_BY_ID[clean];
  if (ch4Question) {
    return ch4Question.source.exam
      ? `${ch4Question.source.exam}${ch4Question.source.questionNumber ? ` — ${ch4Question.source.questionNumber}` : ''}`
      : ch4Question.title;
  }

  const finalQuestion = FINAL_THEORY_BY_ID[clean];
  if (finalQuestion) {
    return finalQuestion.title || formatTopicLabel(finalQuestion.chapterId);
  }

  if (TOPIC_LABELS[clean]) {
    return TOPIC_LABELS[clean];
  }

  return clean
    .replace(/^ch4-/i, 'Ch.4 ')
    .replace(/^final-/i, 'CK ')
    .replace(/-/g, ' ');
}
