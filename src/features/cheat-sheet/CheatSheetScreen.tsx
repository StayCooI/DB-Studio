import { useState } from 'react';
import { Columns2, Printer, Rows3 } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/FormControls';
import { KatexFormula } from '@/components/ui/MathText';

interface CheatSheetScreenProps {
  columns: 1 | 2;
  onChangeColumns: (cols: 1 | 2) => void;
}

const TOPICS = [
  { value: 'all', label: 'Tất cả (Ch.4 + SQL MySQL 8.4)' },
  { value: 'ch4', label: 'Chương 4: Phụ thuộc hàm & Chuẩn hóa' },
  { value: 'sql', label: 'SQL Lab: MySQL 8.4 & Bẫy thường gặp' },
];

export function CheatSheetScreen({ columns, onChangeColumns }: CheatSheetScreenProps) {
  const [topic, setTopic] = useState<'all' | 'ch4' | 'sql'>('all');

  const showCh4 = topic === 'all' || topic === 'ch4';
  const showSql = topic === 'all' || topic === 'sql';

  return (
    <div className="page-container">
      <div className="page-header no-print">
        <div>
          <h1>Cheat Sheet khổ A4</h1>
          <p className="page-subtitle">
            Bản tóm tắt công thức và cú pháp tối ưu cho chế độ in A4 (@page portrait, tự ẩn thanh
            điều hướng khi in).
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'flex-end', gap: '0.55rem', flexWrap: 'wrap' }}>
          <div style={{ minWidth: 220 }}>
            <Select
              id="cheat-topic-select"
              label="Chủ đề hiển thị"
              value={topic}
              onChange={(e) => setTopic(e.target.value as 'all' | 'ch4' | 'sql')}
              options={TOPICS}
            />
          </div>
          <Button
            variant={columns === 1 ? 'primary' : 'secondary'}
            size="md"
            onClick={() => onChangeColumns(1)}
          >
            <Rows3 size={15} />
            <span>1 cột</span>
          </Button>
          <Button
            variant={columns === 2 ? 'primary' : 'secondary'}
            size="md"
            onClick={() => onChangeColumns(2)}
          >
            <Columns2 size={15} />
            <span>2 cột</span>
          </Button>
          <Button variant="primary" size="md" onClick={() => window.print()}>
            <Printer size={15} />
            <span>In / Xuất PDF A4</span>
          </Button>
        </div>
      </div>

      <section className="cheat-sheet-page" aria-label="Xem trước bản in A4">
        <header
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'baseline',
            borderBottom: '1px solid var(--border-strong)',
            paddingBottom: '0.5rem',
            marginBottom: '0.9rem',
          }}
        >
          <h2 style={{ fontSize: '1.15rem' }}>DB Studio — Phiếu tra cứu nhanh A4 (Mẫu Phase 1)</h2>
          <span className="font-mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
            IT3090 / IT3290E · MySQL 8.4
          </span>
        </header>

        <div className={`cheat-sheet-grid cheat-sheet-grid--${columns}`}>
          {showCh4 && (
            <>
              <div className="cheat-sheet-block">
                <h3 style={{ fontSize: '0.95rem', marginBottom: 4 }}>1. Bao đóng & Siêu khóa</h3>
                <p>
                  <KatexFormula latex="X \to Y \in F^+ \iff Y \subseteq X^+_F" />
                </p>
                <p style={{ marginTop: 4 }}>
                  <KatexFormula latex="K \text{ là khóa} \iff K^+ = U \land \forall A \in K, (K\setminus\{A\})^+ \neq U" />
                </p>
              </div>

              <div className="cheat-sheet-block">
                <h3 style={{ fontSize: '0.95rem', marginBottom: 4 }}>2. Phân hoạch TN / TD / TG</h3>
                <ul style={{ margin: 0, paddingLeft: '1.1rem' }}>
                  <li>TN: không nằm ở vế phải nào → luôn nằm trong mọi khóa.</li>
                  <li>TD: chỉ nằm ở vế phải → không nằm trong khóa nào.</li>
                  <li>TG: xuất hiện ở cả hai vế → thử kết hợp với TN.</li>
                </ul>
              </div>

              <div className="cheat-sheet-block">
                <h3 style={{ fontSize: '0.95rem', marginBottom: 4 }}>3. Ba bước tìm phủ tối thiểu Fc</h3>
                <ol style={{ margin: 0, paddingLeft: '1.1rem' }}>
                  <li>Tách vế phải thành 1 thuộc tính.</li>
                  <li>Loại thuộc tính dư ở vế trái: <KatexFormula latex="B \in (X \setminus \{A\})^+_F" />.</li>
                  <li>Loại PTH dư: <KatexFormula latex="B \in X^+_{F \setminus \{X \to B\}}" />.</li>
                </ol>
              </div>

              <div className="cheat-sheet-block">
                <h3 style={{ fontSize: '0.95rem', marginBottom: 4 }}>4. Dạng chuẩn & Thuật toán 5</h3>
                <p>
                  3NF: mọi <KatexFormula latex="X \to A" /> có <KatexFormula latex="X" /> siêu khóa hoặc{' '}
                  <KatexFormula latex="A" /> là thuộc tính khóa.
                </p>
                <p style={{ marginTop: 4 }}>
                  BCNF: mọi <KatexFormula latex="X \to A" /> (<KatexFormula latex="A \notin X" />) buộc{' '}
                  <KatexFormula latex="X" /> là siêu khóa.
                </p>
              </div>
            </>
          )}

          {showSql && (
            <>
              <div className="cheat-sheet-block">
                <h3 style={{ fontSize: '0.95rem', marginBottom: 4 }}>5. MySQL 8.4 vs SQL Server</h3>
                <pre className="font-mono" style={{ margin: 0, fontSize: '0.78rem', whiteSpace: 'pre-wrap' }}>
{`-- T-SQL -> MySQL 8.4
TOP N         -> LIMIT N
LEN(s)        -> CHAR_LENGTH(s)
[Ten Cot]     -> \`Ten Cot\`
'DD/MM/YYYY'  -> 'YYYY-MM-DD'`}
                </pre>
              </div>

              <div className="cheat-sheet-block">
                <h3 style={{ fontSize: '0.95rem', marginBottom: 4 }}>6. Mẫu Phép chia (NOT EXISTS)</h3>
                <pre className="font-mono" style={{ margin: 0, fontSize: '0.78rem', whiteSpace: 'pre-wrap' }}>
{`SELECT a.Id FROM A a
WHERE NOT EXISTS (
  SELECT 1 FROM B b
  WHERE NOT EXISTS (
    SELECT 1 FROM AB ab
    WHERE ab.Id = a.Id AND ab.BId = b.Id
  )
);`}
                </pre>
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
