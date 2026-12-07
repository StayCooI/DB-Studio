import { getAllResultSets, type SqlBinaryCell, type SqlCellValue, type SqlExecutionResult, type SqlSingleOutcome } from '@shared/sqlLabContract';
import { FeedbackMessage, StatusIndicator } from '@/components/ui/FeedbackAndNav';

function isBinaryCell(value: SqlCellValue): value is SqlBinaryCell {
  return typeof value === 'object' && value !== null && value.kind === 'binary';
}

export function SqlResultCell({ value: cell }: { value: SqlCellValue }) {
  if (cell === null) {
    return <span className="sql-null-pill">NULL</span>;
  }
  if (isBinaryCell(cell)) {
    return <span className="sql-binary-pill">{cell.preview}</span>;
  }
  if (typeof cell === 'string' && cell === '') {
    return <span style={{ color: 'var(--text-secondary)', fontStyle: 'italic' }}>(chuỗi rỗng)</span>;
  }
  return String(cell);
}

function renderSingleOutcome(outcome: SqlSingleOutcome, compact = false) {
  if (outcome.kind === 'result_set') {
    const resultSets = getAllResultSets(outcome);
    const hasMultiple = resultSets.length > 1;
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
        <div className="sql-result-meta">
          <StatusIndicator
            tone="success"
            label={
              hasMultiple
                ? `Execution success · ${resultSets.length} bảng kết quả`
                : `Execution success · ${outcome.rowCount} dòng`
            }
            dot={false}
          />
          <span className="font-mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
            {outcome.durationMs} ms · {outcome.statementKind}
          </span>
          {outcome.statementMeta && (
            <span className="font-mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
              · Affected rows: {outcome.statementMeta.affectedRows} · Warnings: {outcome.statementMeta.warningCount}
            </span>
          )}
          {outcome.truncated && (
            <StatusIndicator
              tone="warning"
              label={`Đã cắt bớt kết quả (${outcome.truncationReason === 'row_limit' ? 'giới hạn số dòng' : 'giới hạn kích thước'})`}
              dot={false}
            />
          )}
        </div>

        {resultSets.map((rs, rsIdx) => (
          <div key={rsIdx} style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
            {hasMultiple && (
              <div className="sql-result-meta">
                <span className="section-label" style={{ marginBottom: 0 }}>
                  Kết quả {rsIdx + 1} ({rs.rowCount} dòng)
                </span>
                {rs.truncated && (
                  <StatusIndicator
                    tone="warning"
                    label={`Cắt bớt (${rs.truncationReason === 'row_limit' ? 'row_limit' : 'response_size_limit'})`}
                    dot={false}
                  />
                )}
              </div>
            )}
            {rs.columns.length > 0 && (
              <div className="data-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      {rs.columns.map((col, idx) => (
                        <th key={`${col.name}-${idx}`} className="font-mono">
                          <span>{col.name}</span>
                          {!compact && (
                            <span className="sql-type-tag">{col.mysqlType}</span>
                          )}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rs.rows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={rs.columns.length}
                          style={{ color: 'var(--text-secondary)', fontStyle: 'italic' }}
                        >
                          Truy vấn hợp lệ nhưng không có dòng kết quả (0 rows).
                        </td>
                      </tr>
                    ) : (
                      rs.rows.map((row, rIdx) => (
                        <tr key={rIdx}>
                          {row.map((cell, cIdx) => (
                            <td key={cIdx} className="font-mono">
                              <SqlResultCell value={cell} />
                            </td>
                          ))}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ))}
      </div>
    );
  }

  if (outcome.kind === 'statement_result') {
    return (
      <FeedbackMessage tone="success">
        <strong>Execution success ({outcome.statementKind})</strong> — Affected rows:{' '}
        <span className="font-mono">{outcome.affectedRows}</span>
        {outcome.insertId ? (
          <>
            {' '}· Insert ID: <span className="font-mono">{outcome.insertId}</span>
          </>
        ) : null}
        {' '}· Warnings: <span className="font-mono">{outcome.warningCount}</span> ·{' '}
        <span className="font-mono">{outcome.durationMs} ms</span>
        <div style={{ marginTop: '0.2rem', fontSize: 'var(--text-xs)' }}>{outcome.message}</div>
      </FeedbackMessage>
    );
  }

  if (outcome.kind === 'execution_error') {
    return (
      <FeedbackMessage tone="error">
        <strong>
          Execution error ({outcome.code}
          {outcome.errno !== null ? ` #${outcome.errno}` : ''})
        </strong>
        {outcome.sqlState ? (
          <span className="font-mono" style={{ marginLeft: '0.4rem', fontSize: 'var(--text-xs)' }}>
            SQLSTATE {outcome.sqlState}
          </span>
        ) : null}
        <div className="font-mono" style={{ marginTop: '0.25rem', fontSize: 'var(--text-xs)' }}>
          {outcome.message}
        </div>
      </FeedbackMessage>
    );
  }

  if (outcome.kind === 'timeout') {
    const label =
      outcome.reason === 'script_deadline'
        ? `Script deadline (${outcome.timeoutMs} ms)`
        : `Timeout (${outcome.timeoutMs} ms)`;
    return (
      <FeedbackMessage tone="error">
        <strong>{label}</strong> — {outcome.message}{' '}
        <span className="font-mono">({outcome.durationMs} ms)</span>
        {outcome.partialExecutionNote ? (
          <div style={{ marginTop: '0.25rem', fontSize: 'var(--text-xs)' }}>
            {outcome.partialExecutionNote}
          </div>
        ) : null}
      </FeedbackMessage>
    );
  }

  if (outcome.kind === 'rejected_by_policy') {
    return (
      <FeedbackMessage tone="warning">
        <strong>Bị từ chối bởi SQL Policy ({outcome.rule})</strong> — {outcome.message}
      </FeedbackMessage>
    );
  }

  return (
    <FeedbackMessage tone="warning">
      <strong>Vượt giới hạn tài nguyên ({outcome.limitType})</strong> — {outcome.message}
    </FeedbackMessage>
  );
}

export function SqlExecutionResults({ result: execResult }: { result: SqlExecutionResult }) {
  if (execResult.kind !== 'script_result') return <div>{renderSingleOutcome(execResult)}</div>;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <FeedbackMessage
        tone={execResult.status === 'completed' ? 'success' : 'error'}
      >
        <strong>
          Script {execResult.status === 'completed' ? 'hoàn tất' : 'dừng do lỗi'}
        </strong>{' '}
        — Thực thi{' '}
        <span className="font-mono">
          {execResult.completedStatements}/{execResult.totalStatements}
        </span>{' '}
        câu lệnh trong <span className="font-mono">{execResult.durationMs} ms</span>
        {execResult.failedStatementIndex !== null
          ? ` (lỗi tại lệnh #${execResult.failedStatementIndex + 1})`
          : ''}
        .
      </FeedbackMessage>
      {execResult.statements.map((stmtOutcome, idx) => (
        <div key={idx} className="sql-script-item">
          <div className="section-label" style={{ marginBottom: '0.35rem' }}>
            Lệnh #{stmtOutcome.statementIndex !== null ? stmtOutcome.statementIndex + 1 : idx + 1}
          </div>
          {renderSingleOutcome(stmtOutcome, true)}
        </div>
      ))}
    </div>
  );
}
