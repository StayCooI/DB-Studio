export interface SqlToken {
  type: 'word' | 'number' | 'string' | 'backtick' | 'operator' | 'punct' | 'dot';
  value: string;
  upper: string;
  fromExecutableComment: boolean;
  offset: number;
}

export interface ParsedSqlStatement {
  index: number;
  sql: string;
  tokens: SqlToken[];
  containsExecutableComment: boolean;
  startLine: number;
}

export interface SqlSplitError {
  ok: false;
  code: 'UNCLOSED_STRING' | 'UNCLOSED_IDENTIFIER' | 'UNCLOSED_COMMENT' | 'UNCLOSED_BLOCK' | 'INVALID_DELIMITER' | 'EMPTY_SQL';
  message: string;
  line: number;
}

export interface SqlSplitSuccess {
  ok: true;
  statements: ParsedSqlStatement[];
}

export type SqlSplitResult = SqlSplitSuccess | SqlSplitError;

function isWordStart(ch: string): boolean {
  return /[a-zA-Z_@$]/.test(ch);
}

function isWordContinue(ch: string): boolean {
  return /[a-zA-Z0-9_@$]/.test(ch);
}

function isRoutineHeaderTokens(tokens: SqlToken[]): boolean {
  if (tokens.length < 2) return false;
  if (tokens[0]?.upper !== 'CREATE') return false;
  for (let i = 1; i < tokens.length; i += 1) {
    const u = tokens[i].upper;
    if (u === 'PROCEDURE' || u === 'FUNCTION' || u === 'TRIGGER') {
      return true;
    }
    if (u === 'TABLE' || u === 'VIEW' || u === 'INDEX' || u === 'DATABASE' || u === 'SCHEMA') {
      return false;
    }
  }
  return false;
}

function tokenizeSnippet(
  snippet: string,
  fromExecutableComment: boolean,
  baseOffset: number,
): { tokens: SqlToken[]; error?: { code: SqlSplitError['code']; message: string } } {
  const tokens: SqlToken[] = [];
  let i = 0;
  const len = snippet.length;

  while (i < len) {
    const ch = snippet[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // Line comments: -- <whitespace|EOF> or #
    if (ch === '#') {
      while (i < len && snippet[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '-' && snippet[i + 1] === '-' && (i + 2 >= len || /[\s]/.test(snippet[i + 2]))) {
      i += 2;
      while (i < len && snippet[i] !== '\n') i += 1;
      continue;
    }

    // Block comments & MySQL executable comments /*! ... */
    if (ch === '/' && snippet[i + 1] === '*') {
      const isExec = snippet[i + 2] === '!';
      const end = snippet.indexOf('*/', i + 2);
      if (end === -1) {
        return {
          tokens,
          error: {
            code: 'UNCLOSED_COMMENT',
            message: 'Block comment /* ... */ chưa được đóng.',
          },
        };
      }
      if (isExec) {
        let inner = snippet.slice(i + 3, end);
        // Strip optional 5-digit MySQL version guard like /*!50003 ... */
        const versionMatch = inner.match(/^(\d{5})([\s\S]*)$/);
        if (versionMatch) {
          inner = versionMatch[2];
        }
        const innerRes = tokenizeSnippet(inner, true, baseOffset + i + 3);
        if (innerRes.error) return innerRes;
        tokens.push(...innerRes.tokens);
      }
      i = end + 2;
      continue;
    }

    // Quoted strings: '...' or "..."
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      i += 1;
      let closed = false;
      while (i < len) {
        const cur = snippet[i];
        if (cur === '\\') {
          i += 2;
          continue;
        }
        if (cur === quote) {
          if (snippet[i + 1] === quote) {
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        return {
          tokens,
          error: {
            code: 'UNCLOSED_STRING',
            message: `Chuỗi ký tự ${quote}...${quote} chưa được đóng.`,
          },
        };
      }
      const raw = snippet.slice(start, i);
      tokens.push({
        type: 'string',
        value: raw,
        upper: raw,
        fromExecutableComment,
        offset: baseOffset + start,
      });
      continue;
    }

    // Backtick identifiers: `...`
    if (ch === '`') {
      const start = i;
      i += 1;
      let closed = false;
      let ident = '';
      while (i < len) {
        const cur = snippet[i];
        if (cur === '`') {
          if (snippet[i + 1] === '`') {
            ident += '`';
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        ident += cur;
        i += 1;
      }
      if (!closed) {
        return {
          tokens,
          error: {
            code: 'UNCLOSED_IDENTIFIER',
            message: 'Định danh backtick `...` chưa được đóng.',
          },
        };
      }
      tokens.push({
        type: 'backtick',
        value: ident,
        upper: ident.toUpperCase(),
        fromExecutableComment,
        offset: baseOffset + start,
      });
      continue;
    }

    if (ch === '.') {
      tokens.push({
        type: 'dot',
        value: '.',
        upper: '.',
        fromExecutableComment,
        offset: baseOffset + i,
      });
      i += 1;
      continue;
    }

    if (/[0-9]/.test(ch)) {
      const start = i;
      while (i < len && /[0-9._eExXa-fA-F]/.test(snippet[i])) i += 1;
      const raw = snippet.slice(start, i);
      tokens.push({
        type: 'number',
        value: raw,
        upper: raw.toUpperCase(),
        fromExecutableComment,
        offset: baseOffset + start,
      });
      continue;
    }

    if (isWordStart(ch)) {
      const start = i;
      i += 1;
      while (i < len && isWordContinue(snippet[i])) i += 1;
      const raw = snippet.slice(start, i);
      tokens.push({
        type: 'word',
        value: raw,
        upper: raw.toUpperCase(),
        fromExecutableComment,
        offset: baseOffset + start,
      });
      continue;
    }

    if (/[(),;*]/.test(ch)) {
      tokens.push({
        type: 'punct',
        value: ch,
        upper: ch,
        fromExecutableComment,
        offset: baseOffset + i,
      });
      i += 1;
      continue;
    }

    const two = snippet.slice(i, i + 2);
    if (['<=', '>=', '<>', '!=', ':=', '||', '&&'].includes(two)) {
      tokens.push({
        type: 'operator',
        value: two,
        upper: two,
        fromExecutableComment,
        offset: baseOffset + i,
      });
      i += 2;
      continue;
    }

    tokens.push({
      type: 'operator',
      value: ch,
      upper: ch,
      fromExecutableComment,
      offset: baseOffset + i,
    });
    i += 1;
  }

  return { tokens };
}

function updateCompoundDepth(
  tokens: SqlToken[],
  currentTokenCountBefore: number,
  depthState: { isRoutine: boolean; compoundDepth: number },
): void {
  if (!depthState.isRoutine && isRoutineHeaderTokens(tokens)) {
    depthState.isRoutine = true;
  }
  if (!depthState.isRoutine) return;

  for (let idx = currentTokenCountBefore; idx < tokens.length; idx += 1) {
    const tok = tokens[idx];
    if (tok.type !== 'word') continue;
    const prev = idx > 0 ? tokens[idx - 1] : undefined;
    const next = idx + 1 < tokens.length ? tokens[idx + 1] : undefined;

    if (tok.upper === 'BEGIN') {
      // Ignore BEGIN WORK / START TRANSACTION style if ever encountered before body,
      // though inside CREATE PROCEDURE/FUNCTION/TRIGGER BEGIN opens a block.
      depthState.compoundDepth += 1;
    } else if (tok.upper === 'CASE' && prev?.upper !== 'END') {
      depthState.compoundDepth += 1;
    } else if (tok.upper === 'END') {
      const nextUpper = next?.upper;
      if (
        nextUpper !== 'IF' &&
        nextUpper !== 'LOOP' &&
        nextUpper !== 'WHILE' &&
        nextUpper !== 'REPEAT'
      ) {
        depthState.compoundDepth = Math.max(0, depthState.compoundDepth - 1);
      }
    }
  }
}

export function splitSqlStatements(rawSql: string): SqlSplitResult {
  const input = rawSql ?? '';
  if (!input.trim()) {
    return {
      ok: false,
      code: 'EMPTY_SQL',
      message: 'Vui lòng nhập câu lệnh SQL trước khi thực thi.',
      line: 1,
    };
  }

  const statements: ParsedSqlStatement[] = [];
  let delimiter = ';';
  let i = 0;
  let line = 1;
  let stmtStartLine = 1;
  let buffer = '';
  const len = input.length;

  const isAtLineStart = (idx: number): boolean => {
    let k = idx - 1;
    while (k >= 0 && (input[k] === ' ' || input[k] === '\t')) k -= 1;
    return k < 0 || input[k] === '\n' || input[k] === '\r';
  };

  // State across current buffer for compound BEGIN...END detection when delimiter is ';'
  let inCompoundRoutine = false;
  let compoundDepth = 0;

  const resetStatementBuffer = (nextLine: number) => {
    buffer = '';
    stmtStartLine = nextLine;
    inCompoundRoutine = false;
    compoundDepth = 0;
  };

  const flushStatement = (rawSegment: string, startLine: number): SqlSplitError | null => {
    const trimmed = rawSegment.trim();
    if (!trimmed) return null;

    const tokRes = tokenizeSnippet(trimmed, false, 0);
    if (tokRes.error) {
      return {
        ok: false,
        code: tokRes.error.code,
        message: tokRes.error.message,
        line: startLine,
      };
    }

    if (tokRes.tokens.length === 0) {
      // Pure comment block — skip silently inside multi-statement scripts
      return null;
    }

    // Check unclosed BEGIN...END inside routine definitions
    const depthCheck = { isRoutine: false, compoundDepth: 0 };
    updateCompoundDepth(tokRes.tokens, 0, depthCheck);
    if (depthCheck.isRoutine && depthCheck.compoundDepth > 0) {
      return {
        ok: false,
        code: 'UNCLOSED_BLOCK',
        message: 'Khối lệnh BEGIN ... END trong thủ tục/hàm/trigger chưa được đóng đủ END.',
        line: startLine,
      };
    }

    const containsExecutableComment = tokRes.tokens.some((t) => t.fromExecutableComment);

    statements.push({
      index: statements.length,
      sql: trimmed,
      tokens: tokRes.tokens,
      containsExecutableComment,
      startLine,
    });
    return null;
  };

  while (i < len) {
    const ch = input[i];

    // Handle DELIMITER directive when at statement boundary (buffer only whitespace/comments)
    if (isAtLineStart(i)) {
      const restOfLineEnd = input.indexOf('\n', i);
      const lineEnd = restOfLineEnd === -1 ? len : restOfLineEnd;
      const lineText = input.slice(i, lineEnd).replace(/\r$/, '');
      if (/^[ \t]*DELIMITER\b/i.test(lineText)) {
        const preCheck = tokenizeSnippet(buffer, false, 0);
        if (preCheck.error) {
          return {
            ok: false,
            code: preCheck.error.code,
            message: preCheck.error.message,
            line: stmtStartLine,
          };
        }
        if (preCheck.tokens.length === 0) {
          const match = lineText.match(/^[ \t]*DELIMITER[ \t]+([^\s]+)[ \t]*$/i);
          if (!match) {
            return {
              ok: false,
              code: 'INVALID_DELIMITER',
              message: 'Cú pháp DELIMITER không hợp lệ (ví dụ hợp lệ: DELIMITER // hoặc DELIMITER ;).',
              line,
            };
          }
          const nextDelim = match[1];
          if (
            nextDelim.length > 16 ||
            nextDelim.includes("'") ||
            nextDelim.includes('"') ||
            nextDelim.includes('`')
          ) {
            return {
              ok: false,
              code: 'INVALID_DELIMITER',
              message: `DELIMITER "${nextDelim}" không được hỗ trợ.`,
              line,
            };
          }
          delimiter = nextDelim;
          i = restOfLineEnd === -1 ? len : lineEnd + 1;
          if (restOfLineEnd !== -1) line += 1;
          resetStatementBuffer(line);
          continue;
        }
      }
    }

    // Track newlines
    if (ch === '\n') {
      buffer += ch;
      i += 1;
      line += 1;
      continue;
    }

    // Line comment # or --
    if (ch === '#') {
      const end = input.indexOf('\n', i);
      const stop = end === -1 ? len : end;
      buffer += input.slice(i, stop);
      i = stop;
      continue;
    }
    if (ch === '-' && input[i + 1] === '-' && (i + 2 >= len || /\s/.test(input[i + 2]))) {
      const end = input.indexOf('\n', i);
      const stop = end === -1 ? len : end;
      buffer += input.slice(i, stop);
      i = stop;
      continue;
    }

    // Block comment /* ... */ or /*! ... */
    if (ch === '/' && input[i + 1] === '*') {
      const end = input.indexOf('*/', i + 2);
      if (end === -1) {
        return {
          ok: false,
          code: 'UNCLOSED_COMMENT',
          message: 'Block comment /* ... */ chưa được đóng.',
          line,
        };
      }
      const segment = input.slice(i, end + 2);
      for (const c of segment) {
        if (c === '\n') line += 1;
      }
      buffer += segment;
      i = end + 2;
      continue;
    }

    // Quoted strings '...' or "..."
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      const startLine = line;
      i += 1;
      let closed = false;
      while (i < len) {
        const cur = input[i];
        if (cur === '\\') {
          if (input[i + 1] === '\n') line += 1;
          i += 2;
          continue;
        }
        if (cur === quote) {
          if (input[i + 1] === quote) {
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        if (cur === '\n') line += 1;
        i += 1;
      }
      if (!closed) {
        return {
          ok: false,
          code: 'UNCLOSED_STRING',
          message: `Chuỗi ký tự ${quote}...${quote} chưa được đóng.`,
          line: startLine,
        };
      }
      buffer += input.slice(start, i);
      continue;
    }

    // Backtick identifiers `...`
    if (ch === '`') {
      const start = i;
      const startLine = line;
      i += 1;
      let closed = false;
      while (i < len) {
        const cur = input[i];
        if (cur === '`') {
          if (input[i + 1] === '`') {
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        if (cur === '\n') line += 1;
        i += 1;
      }
      if (!closed) {
        return {
          ok: false,
          code: 'UNCLOSED_IDENTIFIER',
          message: 'Định danh backtick `...` chưa được đóng.',
          line: startLine,
        };
      }
      buffer += input.slice(start, i);
      continue;
    }

    // Check active delimiter match
    if (input.startsWith(delimiter, i)) {
      if (delimiter === ';') {
        const snap = tokenizeSnippet(buffer, false, 0);
        if (snap.error) {
          return {
            ok: false,
            code: snap.error.code,
            message: snap.error.message,
            line: stmtStartLine,
          };
        }
        const depthInfo = { isRoutine: false, compoundDepth: 0 };
        updateCompoundDepth(snap.tokens, 0, depthInfo);
        inCompoundRoutine = depthInfo.isRoutine;
        compoundDepth = depthInfo.compoundDepth;

        if (inCompoundRoutine && compoundDepth > 0) {
          buffer += ';';
          i += 1;
          continue;
        }
      }

      const flushErr = flushStatement(buffer, stmtStartLine);
      if (flushErr) return flushErr;
      i += delimiter.length;
      resetStatementBuffer(line);
      continue;
    }

    if (!buffer.trim() && /\s/.test(ch)) {
      // Keep advancing start line cleanly before non-whitespace starts
      buffer += ch;
      if (buffer.trim() === '') {
        stmtStartLine = line;
      }
      i += 1;
      continue;
    }

    buffer += ch;
    i += 1;
  }

  // Flush trailing statement
  if (buffer.trim()) {
    const flushErr = flushStatement(buffer, stmtStartLine);
    if (flushErr) return flushErr;
  }

  if (statements.length === 0) {
    return {
      ok: false,
      code: 'EMPTY_SQL',
      message: 'Không có câu lệnh SQL thực thi (chỉ có khoảng trắng hoặc chú thích).',
      line: 1,
    };
  }

  return { ok: true, statements };
}
