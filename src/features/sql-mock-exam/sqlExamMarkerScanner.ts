import { splitSqlStatements } from '../../../server/src/sql/sqlSplitter';

interface MarkerEvent {
  offset: number;
  nextOffset: number;
  line: number;
  marker: string;
  delimiter: string;
  unsafe: boolean;
}

export function scanSqlExamMarkers(input: string, matchMarker: (line: string) => string | undefined) {
  const markers: MarkerEvent[] = [];
  const unsafeLines: number[] = [];
  let delimiter = ';';
  let statementStart = -1;
  let statementLine = 1;
  let line = 1;
  let lineStart = true;
  let i = 0;

  const inspectCreate = (end: number) => {
    if (!/^CREATE\b/i.test(input.slice(statementStart, statementStart + 7))) return null;
    const sql = input.slice(statementStart, end);
    return splitSqlStatements(delimiter === ';' ? sql : `DELIMITER ${delimiter}\n${sql}`);
  };

  while (i < input.length) {
    if (lineStart) {
      const newline = input.indexOf('\n', i);
      const end = newline === -1 ? input.length : newline;
      const text = input.slice(i, end).trim();
      const directive = /^DELIMITER(?:\s+(.*)|$)/i.exec(text);
      if (directive) {
        const next = directive[1];
        if (statementStart !== -1 || !next || /[\s\\]/.test(next)) {
          unsafeLines.push(line);
        } else {
          delimiter = next;
        }
        i = newline === -1 ? end : end + 1;
        line += 1;
        continue;
      }

      const marker = matchMarker(text);
      if (marker) {
        const create = statementStart === -1 ? null : inspectCreate(i);
        const isRoutine = create?.ok
          ? create.statements[0]?.tokens.some(({ type, upper }) =>
            type === 'word' && ['PROCEDURE', 'FUNCTION', 'TRIGGER', 'EVENT'].includes(upper))
          : create?.code === 'UNCLOSED_BLOCK';
        const afterMarker = newline === -1 ? end : end + 1;
        const lastToken = create?.ok ? create.statements[0]?.tokens.at(-1) : undefined;
        const endWithoutDelimiter = lastToken?.type === 'word' && lastToken.upper === 'END'
          && !input.slice(afterMarker).trimStart().startsWith(delimiter);
        if (!isRoutine || endWithoutDelimiter) {
          markers.push({
            offset: i,
            nextOffset: afterMarker,
            line,
            marker,
            delimiter,
            unsafe: statementStart !== -1,
          });
        }
        i = newline === -1 ? end : end + 1;
        line += 1;
        continue;
      }
    }

    const ch = input[i];
    lineStart = ch === '\n';
    if (lineStart) line += 1;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    const pair = input.slice(i, i + 2);
    if (ch === '#' || (pair === '--' && /\s|^$/.test(input[i + 2] ?? ''))) {
      const end = input.indexOf('\n', i);
      i = end === -1 ? input.length : end;
      continue;
    }
    if (pair === '/*' || ch === "'" || ch === '"' || ch === '`') {
      const startLine = line;
      if ((pair !== '/*' || input[i + 2] === '!') && statementStart === -1) {
        statementStart = i;
        statementLine = line;
      }
      let closed = false;
      if (pair === '/*') {
        const end = input.indexOf('*/', i + 2);
        const stop = end === -1 ? input.length : end + 2;
        for (; i < stop; i += 1) if (input[i] === '\n') line += 1;
        closed = end !== -1;
      } else {
        i += 1;
        while (i < input.length) {
          const current = input[i++];
          if (current === '\n') line += 1;
          if (current === '\\' && ch !== '`') {
            if (input[i++] === '\n') line += 1;
          } else if (current === ch) {
            if (input[i] === ch) i += 1;
            else {
              closed = true;
              break;
            }
          }
        }
      }
      if (!closed) unsafeLines.push(startLine);
      continue;
    }

    if (input.startsWith(delimiter, i)) {
      const create = statementStart === -1 ? null : inspectCreate(i + delimiter.length);
      if (create?.ok !== false || create.code !== 'UNCLOSED_BLOCK') statementStart = -1;
      i += delimiter.length;
      continue;
    }

    if (statementStart === -1) {
      statementStart = i;
      statementLine = line;
    }
    i += 1;
  }

  if (statementStart !== -1) {
    const create = inspectCreate(input.length);
    if (delimiter !== ';' || create?.ok === false) unsafeLines.push(statementLine);
  }
  return { markers, unsafeLines };
}
