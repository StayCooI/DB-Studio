import type { SqlExecutionErrorOutcome } from '../../../shared/sqlLabContract.ts';

interface MysqlLikeError {
  code?: unknown;
  errno?: unknown;
  sqlState?: unknown;
  sqlMessage?: unknown;
  message?: unknown;
}

export function sanitizeDatabaseText(raw: string, internalDbName?: string): string {
  let clean = raw;
  if (internalDbName) {
    clean = clean.replaceAll(internalDbName, 'sandbox');
  }
  // Mask internal slot/user names if MySQL echoes them in error messages
  clean = clean.replace(/\b(?:dbstudio_sbx|dbs_stu)_\d{2}\b/g, 'sandbox');
  clean = clean.replace(/'(?:dbstudio_prov|dbs_stu_\d{2})'@'[^']*'/g, "'sandbox_user'");
  // Never leak local filesystem paths
  clean = clean.replace(/\/Users\/[^\s:'"]+/g, '<local-path>');
  return clean;
}

export function normalizeMysqlError(
  err: unknown,
  statementIndex: number,
  durationMs: number,
  internalDbName?: string,
): SqlExecutionErrorOutcome {
  const e = (err ?? {}) as MysqlLikeError;
  const code = typeof e.code === 'string' && e.code ? e.code : 'MYSQL_ERROR';
  const errno = typeof e.errno === 'number' && Number.isFinite(e.errno) ? e.errno : null;
  const sqlState = typeof e.sqlState === 'string' && e.sqlState ? e.sqlState : null;
  const rawMessage =
    typeof e.sqlMessage === 'string' && e.sqlMessage
      ? e.sqlMessage
      : typeof e.message === 'string' && e.message
        ? e.message
        : 'Lỗi thực thi SQL trên MySQL.';

  return {
    kind: 'execution_error',
    statementIndex,
    code,
    errno,
    sqlState,
    message: sanitizeDatabaseText(rawMessage, internalDbName),
    durationMs,
  };
}

export function isMysqlTimeoutError(err: unknown): boolean {
  const e = (err ?? {}) as MysqlLikeError;
  return (
    e.errno === 3024 || // ER_QUERY_TIMEOUT
    e.errno === 1317 || // ER_QUERY_INTERRUPTED
    e.code === 'ER_QUERY_TIMEOUT' ||
    e.code === 'ER_QUERY_INTERRUPTED'
  );
}
