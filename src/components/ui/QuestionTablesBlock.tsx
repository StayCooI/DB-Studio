import type { QuestionTableData } from '@/types/spec';

export function QuestionTablesBlock({ tables }: { tables?: QuestionTableData[] }) {
  if (!tables || tables.length === 0) return null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', marginTop: '0.75rem' }}>
      {tables.map((tbl, idx) => (
        <div key={`${tbl.name ?? 'tbl'}-${idx}`} className="data-table-wrap">
          {(tbl.name || tbl.caption) && (
            <div
              style={{
                fontSize: 'var(--text-xs)',
                fontWeight: 600,
                color: 'var(--text-secondary)',
                marginBottom: '0.3rem',
                padding: '0 0.25rem',
              }}
            >
              {tbl.name ? `Quan hệ ${tbl.name}` : ''} {tbl.caption ? `— ${tbl.caption}` : ''}
            </div>
          )}
          <table className="data-table">
            <thead>
              <tr>
                {tbl.columns.map((col) => (
                  <th key={col} className="font-mono">
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tbl.rows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {row.map((cell, cIdx) => (
                    <td key={cIdx} className="font-mono">
                      {cell === null ? 'NULL' : String(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}
