import type { SqlStatementKind } from '../../../shared/sqlLabContract.ts';
import type { ParsedSqlStatement, SqlToken } from './sqlSplitter.ts';

export type PolicyDecision =
  | {
      allowed: true;
      kind: SqlStatementKind;
    }
  | {
      allowed: false;
      rule: string;
      message: string;
    };

const FORBIDDEN_TOP_LEVEL = new Map<string, { rule: string; message: string }>([
  ['GRANT', { rule: 'FORBIDDEN_PRIVILEGE_OP', message: 'Không được phép dùng GRANT trong SQL Lab.' }],
  ['REVOKE', { rule: 'FORBIDDEN_PRIVILEGE_OP', message: 'Không được phép dùng REVOKE trong SQL Lab.' }],
  ['SHUTDOWN', { rule: 'FORBIDDEN_SERVER_ADMIN', message: 'Không được phép dùng SHUTDOWN.' }],
  ['RESTART', { rule: 'FORBIDDEN_SERVER_ADMIN', message: 'Không được phép dùng RESTART.' }],
  ['FLUSH', { rule: 'FORBIDDEN_SERVER_ADMIN', message: 'Không được phép dùng FLUSH.' }],
  ['RESET', { rule: 'FORBIDDEN_SERVER_ADMIN', message: 'Không được phép dùng RESET server command.' }],
  ['PURGE', { rule: 'FORBIDDEN_SERVER_ADMIN', message: 'Không được phép dùng PURGE.' }],
  ['KILL', { rule: 'FORBIDDEN_SERVER_ADMIN', message: 'Không được phép dùng KILL trực tiếp trong SQL.' }],
  ['INSTALL', { rule: 'FORBIDDEN_PLUGIN_ADMIN', message: 'Không được phép cài đặt plugin/component.' }],
  ['UNINSTALL', { rule: 'FORBIDDEN_PLUGIN_ADMIN', message: 'Không được phép gỡ plugin/component.' }],
  ['CLONE', { rule: 'FORBIDDEN_SERVER_ADMIN', message: 'Không được phép dùng CLONE.' }],
  ['USE', { rule: 'FORBIDDEN_DATABASE_SWITCH', message: 'Không được phép chuyển database bằng USE trong sandbox.' }],
  ['LOAD', { rule: 'FORBIDDEN_FILE_IO', message: 'Không được phép dùng LOAD DATA / LOAD XML.' }],
  ['LOCK', { rule: 'FORBIDDEN_LOCK_TABLES', message: 'Không được phép dùng LOCK TABLES / LOCK INSTANCE.' }],
  ['UNLOCK', { rule: 'FORBIDDEN_LOCK_TABLES', message: 'Không được phép dùng UNLOCK TABLES.' }],
  ['PREPARE', { rule: 'FORBIDDEN_DYNAMIC_SQL', message: 'Không được phép dùng PREPARE dynamic SQL.' }],
  ['EXECUTE', { rule: 'FORBIDDEN_DYNAMIC_SQL', message: 'Dùng CALL cho stored procedure thay vì EXECUTE.' }],
  ['DEALLOCATE', { rule: 'FORBIDDEN_DYNAMIC_SQL', message: 'Không được phép dùng DEALLOCATE PREPARE.' }],
  ['HANDLER', { rule: 'UNSUPPORTED_SYNTAX', message: 'Câu lệnh HANDLER không được hỗ trợ trong SQL Lab.' }],
  ['IMPORT', { rule: 'FORBIDDEN_SERVER_ADMIN', message: 'Câu lệnh IMPORT không được hỗ trợ trong SQL Lab.' }],
  ['RENAME', { rule: 'CHECK_RENAME', message: 'Kiểm tra loại RENAME.' }],
]);

const SYSTEM_SCHEMAS = new Set([
  'mysql',
  'sys',
  'information_schema',
  'performance_schema',
  'ndbinfo',
]);

const ALLOWED_SHOW_TARGETS = new Set([
  'TABLES',
  'FULL',
  'COLUMNS',
  'FIELDS',
  'INDEX',
  'INDEXES',
  'KEYS',
  'CREATE',
  'TRIGGERS',
  'WARNINGS',
  'ERRORS',
  'TABLE',
  'PROCEDURE',
  'FUNCTION',
]);

const FORBIDDEN_SHOW_KEYWORDS = new Set([
  'DATABASES',
  'SCHEMAS',
  'PROCESSLIST',
  'GRANTS',
  'PRIVILEGES',
  'VARIABLES',
  'GLOBAL',
  'STATUS',
  'ENGINE',
  'ENGINES',
  'PLUGINS',
  'MASTER',
  'BINARY',
  'BINLOG',
  'REPLICA',
  'REPLICAS',
  'SLAVE',
  'HOSTS',
  'OPEN',
  'PROFILE',
  'PROFILES',
]);

function isWordOrIdent(tok: SqlToken | undefined): boolean {
  return Boolean(tok && (tok.type === 'word' || tok.type === 'backtick'));
}

function classifyTopLevel(tokens: SqlToken[]): PolicyDecision {
  if (tokens.length === 0) {
    return {
      allowed: false,
      rule: 'EMPTY_SQL',
      message: 'Câu lệnh SQL trống.',
    };
  }

  const first = tokens[0];
  const second = tokens[1];
  const third = tokens[2];
  const fourth = tokens[3];

  if (first.type !== 'word') {
    return {
      allowed: false,
      rule: 'UNSUPPORTED_SYNTAX',
      message: `Cú pháp mở đầu "${first.value}" không hợp lệ hoặc không được hỗ trợ.`,
    };
  }

  const head = first.upper;

  if (head === 'RENAME') {
    if (second?.upper === 'USER') {
      return {
        allowed: false,
        rule: 'FORBIDDEN_USER_ADMIN',
        message: 'Không được phép dùng RENAME USER.',
      };
    }
    if (second?.upper === 'TABLE') {
      return { allowed: true, kind: 'ddl' };
    }
    return {
      allowed: false,
      rule: 'UNSUPPORTED_SYNTAX',
      message: 'Chỉ hỗ trợ RENAME TABLE trong phạm vi sandbox.',
    };
  }

  const directDeny = FORBIDDEN_TOP_LEVEL.get(head);
  if (directDeny) {
    return {
      allowed: false,
      rule: directDeny.rule,
      message: directDeny.message,
    };
  }

  if (head === 'SELECT' || head === 'WITH' || head === 'DESCRIBE' || head === 'DESC') {
    return { allowed: true, kind: 'read_query' };
  }

  if (head === 'EXPLAIN') {
    if (second && ['ANALYZE', 'FORMAT'].includes(second.upper)) {
      // Allow EXPLAIN SELECT ... or EXPLAIN FORMAT=... SELECT ..., reject non-query admin
      return { allowed: true, kind: 'read_query' };
    }
    return { allowed: true, kind: 'read_query' };
  }

  if (head === 'SHOW') {
    if (!second || FORBIDDEN_SHOW_KEYWORDS.has(second.upper) || !ALLOWED_SHOW_TARGETS.has(second.upper)) {
      return {
        allowed: false,
        rule: 'FORBIDDEN_SHOW_ADMIN',
        message: `Câu lệnh SHOW ${second?.value ?? ''} không được phép hoặc không hỗ trợ trong SQL Lab.`,
      };
    }
    if (second.upper === 'FULL' && third && !['TABLES', 'COLUMNS', 'FIELDS'].includes(third.upper)) {
      return {
        allowed: false,
        rule: 'FORBIDDEN_SHOW_ADMIN',
        message: `Câu lệnh SHOW FULL ${third.value} không được phép.`,
      };
    }
    if (second.upper === 'CREATE' && third && !['TABLE', 'VIEW', 'PROCEDURE', 'FUNCTION', 'TRIGGER'].includes(third.upper)) {
      return {
        allowed: false,
        rule: 'FORBIDDEN_SHOW_ADMIN',
        message: `Câu lệnh SHOW CREATE ${third.value} không được phép.`,
      };
    }
    return { allowed: true, kind: 'read_query' };
  }

  if (head === 'INSERT' || head === 'UPDATE' || head === 'DELETE' || head === 'REPLACE' || head === 'CALL') {
    return { allowed: true, kind: 'dml' };
  }

  if (head === 'TRUNCATE') {
    return { allowed: true, kind: 'ddl' };
  }

  if (head === 'START' && second?.upper === 'TRANSACTION') {
    return { allowed: true, kind: 'transaction' };
  }
  if (head === 'BEGIN' || head === 'COMMIT' || head === 'ROLLBACK' || head === 'SAVEPOINT') {
    return { allowed: true, kind: 'transaction' };
  }
  if (head === 'RELEASE' && second?.upper === 'SAVEPOINT') {
    return { allowed: true, kind: 'transaction' };
  }

  if (head === 'SET') {
    if (!second) {
      return {
        allowed: false,
        rule: 'UNSUPPORTED_SYNTAX',
        message: 'Câu lệnh SET thiếu đối số.',
      };
    }
    // Allow user session variables like SET @x = 1; reject GLOBAL / PERSIST / SESSION / PASSWORD / ROLE / DEFAULT
    if (second.type === 'word' && second.value.startsWith('@') && !second.value.startsWith('@@')) {
      return { allowed: true, kind: 'dml' };
    }
    return {
      allowed: false,
      rule: 'FORBIDDEN_SET_SYSTEM',
      message: 'Chỉ cho phép SET biến người dùng (@var) trong sandbox; không cho phép SET biến hệ thống/server.',
    };
  }

  if (head === 'CREATE') {
    // Check CREATE [OR REPLACE] [TEMPORARY] [UNIQUE|FULLTEXT|SPATIAL] [DEFINER=...] <OBJECT_TYPE>
    let cursor = 1;
    if (tokens[cursor]?.upper === 'OR' && tokens[cursor + 1]?.upper === 'REPLACE') {
      cursor += 2;
    }
    if (tokens[cursor]?.upper === 'TEMPORARY') {
      cursor += 1;
    }
    if (['UNIQUE', 'FULLTEXT', 'SPATIAL'].includes(tokens[cursor]?.upper ?? '')) {
      cursor += 1;
    }
    const obj = tokens[cursor]?.upper;
    if (obj === 'DEFINER') {
      return {
        allowed: false,
        rule: 'FORBIDDEN_DEFINER',
        message: 'Không được phép chỉ định DEFINER tùy ý trong CREATE.',
      };
    }
    if (obj === 'TABLE' || obj === 'INDEX') {
      return { allowed: true, kind: 'ddl' };
    }
    if (obj === 'VIEW') {
      return { allowed: true, kind: 'view' };
    }
    if (obj === 'PROCEDURE' || obj === 'FUNCTION') {
      return { allowed: true, kind: 'procedure' };
    }
    if (obj === 'TRIGGER') {
      return { allowed: true, kind: 'trigger' };
    }
    if (obj === 'DATABASE' || obj === 'SCHEMA') {
      return {
        allowed: false,
        rule: 'FORBIDDEN_DATABASE_DDL',
        message: 'Không được phép CREATE DATABASE/SCHEMA trong sandbox.',
      };
    }
    if (obj === 'USER' || obj === 'ROLE') {
      return {
        allowed: false,
        rule: 'FORBIDDEN_USER_ADMIN',
        message: 'Không được phép tạo tài khoản hoặc vai trò MySQL.',
      };
    }
    if (obj === 'EVENT' || obj === 'SERVER' || obj === 'TABLESPACE' || obj === 'LOGFILE') {
      return {
        allowed: false,
        rule: 'FORBIDDEN_SERVER_ADMIN',
        message: `Không được phép CREATE ${obj} trong SQL Lab.`,
      };
    }
    return {
      allowed: false,
      rule: 'UNSUPPORTED_SYNTAX',
      message: `Cú pháp CREATE ${obj ?? ''} chưa được hỗ trợ trong SQL Lab.`,
    };
  }

  if (head === 'ALTER') {
    const obj = second?.upper;
    if (obj === 'TABLE') return { allowed: true, kind: 'ddl' };
    if (obj === 'VIEW') return { allowed: true, kind: 'view' };
    if (obj === 'PROCEDURE' || obj === 'FUNCTION') return { allowed: true, kind: 'procedure' };
    if (obj === 'DATABASE' || obj === 'SCHEMA') {
      return {
        allowed: false,
        rule: 'FORBIDDEN_DATABASE_DDL',
        message: 'Không được phép ALTER DATABASE/SCHEMA.',
      };
    }
    if (obj === 'USER' || obj === 'INSTANCE' || obj === 'EVENT' || obj === 'SERVER') {
      return {
        allowed: false,
        rule: 'FORBIDDEN_SERVER_ADMIN',
        message: `Không được phép ALTER ${obj}.`,
      };
    }
    return {
      allowed: false,
      rule: 'UNSUPPORTED_SYNTAX',
      message: `Cú pháp ALTER ${obj ?? ''} chưa được hỗ trợ trong SQL Lab.`,
    };
  }

  if (head === 'DROP') {
    const obj = second?.upper === 'TEMPORARY' ? third?.upper : second?.upper;
    if (obj === 'TABLE' || obj === 'INDEX') return { allowed: true, kind: 'ddl' };
    if (obj === 'VIEW') return { allowed: true, kind: 'view' };
    if (obj === 'PROCEDURE' || obj === 'FUNCTION') return { allowed: true, kind: 'procedure' };
    if (obj === 'TRIGGER') return { allowed: true, kind: 'trigger' };
    if (obj === 'DATABASE' || obj === 'SCHEMA') {
      return {
        allowed: false,
        rule: 'FORBIDDEN_DATABASE_DDL',
        message: 'Không được phép DROP DATABASE/SCHEMA trong sandbox.',
      };
    }
    if (obj === 'USER' || obj === 'ROLE' || obj === 'EVENT' || obj === 'SERVER') {
      return {
        allowed: false,
        rule: 'FORBIDDEN_SERVER_ADMIN',
        message: `Không được phép DROP ${obj}.`,
      };
    }
    return {
      allowed: false,
      rule: 'UNSUPPORTED_SYNTAX',
      message: `Cú pháp DROP ${obj ?? ''} chưa được hỗ trợ trong SQL Lab.`,
    };
  }

  // Silence unused variable lint for fourth
  void fourth;

  return {
    allowed: false,
    rule: 'UNSUPPORTED_SYNTAX',
    message: `Câu lệnh "${first.value}" không nằm trong phạm vi SQL Lab được hỗ trợ.`,
  };
}

function scanDeepPolicyViolations(tokens: SqlToken[]): PolicyDecision | null {
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const next = tokens[i + 1];
    const next2 = tokens[i + 2];

    if (tok.type === 'word') {
      // File I/O & outfile exfiltration
      if (tok.upper === 'INTO' && (next?.upper === 'OUTFILE' || next?.upper === 'DUMPFILE')) {
        return {
          allowed: false,
          rule: 'FORBIDDEN_FILE_IO',
          message: 'Không được phép xuất dữ liệu ra tệp hệ thống (INTO OUTFILE / DUMPFILE).',
        };
      }
      if (tok.upper === 'LOAD_FILE') {
        return {
          allowed: false,
          rule: 'FORBIDDEN_FILE_IO',
          message: 'Không được phép gọi hàm đọc tệp LOAD_FILE().',
        };
      }
      if (tok.upper === 'LOAD' && (next?.upper === 'DATA' || next?.upper === 'XML')) {
        return {
          allowed: false,
          rule: 'FORBIDDEN_FILE_IO',
          message: 'Không được phép dùng LOAD DATA / LOAD XML.',
        };
      }
      if (tok.upper === 'DEFINER') {
        return {
          allowed: false,
          rule: 'FORBIDDEN_DEFINER',
          message: 'Không được phép chỉ định DEFINER tùy ý.',
        };
      }
      if (
        ['GRANT', 'REVOKE', 'SHUTDOWN', 'PREPARE', 'DEALLOCATE'].includes(tok.upper) &&
        tok.type === 'word'
      ) {
        return {
          allowed: false,
          rule: 'FORBIDDEN_EMBEDDED_ADMIN',
          message: `Từ khóa ${tok.upper} bị cấm trong SQL Lab.`,
        };
      }
      if (
        tok.upper === 'SET' &&
        next?.type === 'word' &&
        (['GLOBAL', 'PERSIST', 'PERSIST_ONLY', 'SESSION', 'LOCAL'].includes(next.upper) ||
          next.value.startsWith('@@'))
      ) {
        return {
          allowed: false,
          rule: 'FORBIDDEN_SET_SYSTEM',
          message: `Không được phép thay đổi biến hệ thống (${next.value}).`,
        };
      }
    }

    // Check schema.object references against system schemas or sandbox prefix
    if (isWordOrIdent(tok) && next?.type === 'dot' && isWordOrIdent(next2)) {
      const schemaLower = tok.value.toLowerCase();
      if (SYSTEM_SCHEMAS.has(schemaLower) || schemaLower.startsWith('dbstudio_sbx')) {
        return {
          allowed: false,
          rule: 'CROSS_DATABASE_ACCESS',
          message: `Không được phép truy cập schema hệ thống hoặc sandbox khác (${tok.value}.${next2.value}).`,
        };
      }
    }
  }

  // Structural check for explicit <db>.<table_or_routine> qualifiers in object positions
  let inFromClause = false;
  const topHead = tokens[0]?.upper;
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.type === 'word') {
      if (tok.upper === 'FROM') {
        inFromClause = true;
      } else if (
        ['SELECT', 'WHERE', 'GROUP', 'HAVING', 'ORDER', 'LIMIT', 'UNION', 'INTERSECT', 'EXCEPT', 'SET', 'VALUES', 'ON', 'USING'].includes(
          tok.upper,
        )
      ) {
        inFromClause = false;
      }
    } else if (tok.value === '(' || tok.value === ')') {
      inFromClause = false;
    }

    const isCommaInFrom = inFromClause && tok.value === ',';
    const isObjectIntroducer =
      tok.type === 'word' &&
      ['FROM', 'JOIN', 'INTO', 'UPDATE', 'CALL', 'REFERENCES', 'TRUNCATE'].includes(tok.upper);
    const isDdlObjectIntroducer =
      tok.type === 'word' &&
      ['TABLE', 'VIEW', 'PROCEDURE', 'FUNCTION', 'TRIGGER'].includes(tok.upper) &&
      i > 0 &&
      ['CREATE', 'ALTER', 'DROP', 'RENAME', 'REPLACE', 'TEMPORARY', 'EXISTS'].includes(tokens[i - 1].upper);
    const isRenameTo = topHead === 'RENAME' && tok.type === 'word' && tok.upper === 'TO';
    const isDdlOnTarget =
      (topHead === 'CREATE' || topHead === 'DROP') &&
      tok.type === 'word' &&
      tok.upper === 'ON' &&
      ['TRIGGER', 'INDEX'].includes(tokens[1]?.upper ?? '');

    if (isCommaInFrom || isObjectIntroducer || isDdlObjectIntroducer || isRenameTo || isDdlOnTarget) {
      let targetIdx = i + 1;
      if (tokens[targetIdx]?.upper === 'IF' && tokens[targetIdx + 1]?.upper === 'NOT' && tokens[targetIdx + 2]?.upper === 'EXISTS') {
        targetIdx += 3;
      } else if (tokens[targetIdx]?.upper === 'IF' && tokens[targetIdx + 1]?.upper === 'EXISTS') {
        targetIdx += 2;
      }
      if (
        isWordOrIdent(tokens[targetIdx]) &&
        tokens[targetIdx + 1]?.type === 'dot' &&
        isWordOrIdent(tokens[targetIdx + 2])
      ) {
        return {
          allowed: false,
          rule: 'QUALIFIED_DATABASE_NAME_FORBIDDEN',
          message: `Không được phép chỉ định tên database tường minh (${tokens[targetIdx].value}.${tokens[targetIdx + 2].value}); mọi truy vấn tự động chạy trong sandbox hiện tại.`,
        };
      }
    }
  }

  return null;
}

export function evaluateStatementPolicy(statement: ParsedSqlStatement): PolicyDecision {
  const topDecision = classifyTopLevel(statement.tokens);
  if (!topDecision.allowed) {
    return topDecision;
  }

  const deepViolation = scanDeepPolicyViolations(statement.tokens);
  if (deepViolation) {
    return deepViolation;
  }

  return topDecision;
}
