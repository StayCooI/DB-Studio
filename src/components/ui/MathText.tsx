import { Fragment, useMemo } from 'react';
import katex from 'katex';
import { CodeExample, useReviewSqlWordWrap } from '@/components/ui/CodeExample';

interface MathTextProps {
  text: string;
  className?: string;
  inline?: boolean;
}

type Segment =
  | { kind: 'text'; value: string }
  | { kind: 'code'; value: string }
  | { kind: 'inline-math'; value: string }
  | { kind: 'block-math'; value: string };

type MarkdownBlock =
  | { kind: 'spacer' }
  | { kind: 'heading'; level: 2 | 3 | 4; text: string }
  | { kind: 'hr' }
  | { kind: 'code_block'; language: string; code: string }
  | { kind: 'block_math'; latex: string }
  | { kind: 'table'; headers: string[]; rows: string[][] }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }
  | { kind: 'paragraph'; text: string };

function tokenizeMathAndCode(input: string): Segment[] {
  const segments: Segment[] = [];
  const regex = /(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$|`[^`\n]+?`)/g;
  let lastIndex = 0;

  for (const match of input.matchAll(regex)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      segments.push({ kind: 'text', value: input.slice(lastIndex, idx) });
    }
    const token = match[0];
    if (token.startsWith('$$') && token.endsWith('$$')) {
      segments.push({ kind: 'block-math', value: token.slice(2, -2).trim() });
    } else if (token.startsWith('$') && token.endsWith('$')) {
      segments.push({ kind: 'inline-math', value: token.slice(1, -1).trim() });
    } else if (token.startsWith('`') && token.endsWith('`')) {
      segments.push({ kind: 'code', value: token.slice(1, -1) });
    }
    lastIndex = idx + token.length;
  }

  if (lastIndex < input.length) {
    segments.push({ kind: 'text', value: input.slice(lastIndex) });
  }
  return segments;
}

function renderKatexHtml(latex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(latex, {
      displayMode,
      throwOnError: false,
      strict: false,
    });
  } catch {
    return latex;
  }
}

function renderInlineSegments(segments: Segment[], lineIdx: number): React.ReactNode[] {
  const rendered: React.ReactNode[] = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg.kind === 'inline-math') {
      const next = segments[i + 1];
      const punctMatch = next?.kind === 'text' ? /^([.,;:?!])/.exec(next.value) : null;
      const punct = punctMatch ? punctMatch[1] : '';
      if (punct && next?.kind === 'text') {
        next.value = next.value.slice(1);
      }
      rendered.push(
        <span key={`${lineIdx}-${i}`} style={punct ? { whiteSpace: 'nowrap' } : undefined}>
          <span
            dangerouslySetInnerHTML={{
              __html: renderKatexHtml(seg.value, false),
            }}
          />
          {punct}
        </span>,
      );
      continue;
    }
    if (seg.kind === 'text') {
      if (seg.value) {
        rendered.push(<Fragment key={`${lineIdx}-${i}`}>{seg.value}</Fragment>);
      }
    } else if (seg.kind === 'code') {
      rendered.push(
        <code key={`${lineIdx}-${i}`} className="inline-code">
          {seg.value}
        </code>,
      );
    } else {
      rendered.push(
        <span
          key={`${lineIdx}-${i}`}
          className="math-block-wrap"
          dangerouslySetInnerHTML={{
            __html: renderKatexHtml(seg.value, true),
          }}
        />,
      );
    }
  }
  return rendered;
}

/** Parse **bold** and *italic* spans safely even when wrapping $math$ or `code`. */
function renderItalicAndTokens(
  text: string,
  restore: (str: string) => string,
  keyPrefix: string,
  lineIdx: number,
): React.ReactNode[] {
  const italicParts = text.split(/(\*[^*\n]+?\*)/g);
  return italicParts.map((part, iIdx) => {
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      const inner = restore(part.slice(1, -1));
      const segs = tokenizeMathAndCode(inner);
      return (
        <em key={`${keyPrefix}-i-${iIdx}`}>
          {renderInlineSegments(segs, lineIdx * 1000 + iIdx)}
        </em>
      );
    }
    if (!part) return null;
    const segs = tokenizeMathAndCode(restore(part));
    return (
      <Fragment key={`${keyPrefix}-t-${iIdx}`}>
        {renderInlineSegments(segs, lineIdx * 1000 + iIdx)}
      </Fragment>
    );
  });
}

function renderLineWithBoldMathAndCode(line: string, lineIdx: number): React.ReactNode[] {
  const protectedTokens: string[] = [];
  const masked = line.replace(/(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$|`[^`\n]+?`)/g, (m) => {
    const id = protectedTokens.length;
    protectedTokens.push(m);
    return `\uE000${id}\uE001`;
  });

  const restore = (str: string) =>
    str.replace(/\uE000(\d+)\uE001/g, (_, idxStr: string) => protectedTokens[Number(idxStr)] ?? '');

  const boldParts = masked.split(/(\*\*[^*\n]+?\*\*)/g);
  return boldParts.map((part, bIdx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={`b-${lineIdx}-${bIdx}`}>
          {renderItalicAndTokens(part.slice(2, -2), restore, `b-${lineIdx}-${bIdx}`, lineIdx)}
        </strong>
      );
    }
    if (!part) return null;
    return (
      <Fragment key={`t-${lineIdx}-${bIdx}`}>
        {renderItalicAndTokens(part, restore, `t-${lineIdx}-${bIdx}`, lineIdx)}
      </Fragment>
    );
  });
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  return /^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(trimmed);
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim();
  const inner = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  return inner.split('|').map((cell) => cell.trim());
}

function parseMarkdownBlocks(input: string): MarkdownBlock[] {
  const lines = input.split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // 1. Fenced code block
    const fenceMatch = /^```([a-zA-Z0-9_-]*)\s*$/.exec(trimmed);
    if (fenceMatch) {
      const lang = fenceMatch[1] || 'sql';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // skip closing ```
      blocks.push({ kind: 'code_block', language: lang, code: codeLines.join('\n') });
      continue;
    }

    // 2. Multi-line block math $$ ... $$
    if (trimmed === '$$') {
      const mathLines: string[] = [];
      i += 1;
      while (i < lines.length && lines[i].trim() !== '$$') {
        mathLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ kind: 'block_math', latex: mathLines.join('\n').trim() });
      continue;
    }

    // 3. Blank spacer
    if (!trimmed) {
      blocks.push({ kind: 'spacer' });
      i += 1;
      continue;
    }

    // 4. Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ kind: 'hr' });
      i += 1;
      continue;
    }

    // 5. Markdown headings
    const headingMatch = /^(#{2,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = Math.min(4, Math.max(2, headingMatch[1].length)) as 2 | 3 | 4;
      blocks.push({ kind: 'heading', level, text: headingMatch[2] });
      i += 1;
      continue;
    }

    // 6. Markdown table
    if (
      trimmed.startsWith('|') &&
      i + 1 < lines.length &&
      isTableSeparatorLine(lines[i + 1])
    ) {
      const headers = splitTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      blocks.push({ kind: 'table', headers, rows });
      continue;
    }

    // 7. Unordered list (strictly `- item` or `* item` with whitespace after marker)
    const ulMatch = /^\s*[-*]\s+(.+)$/.exec(line);
    if (ulMatch) {
      const items: string[] = [ulMatch[1]];
      i += 1;
      while (i < lines.length) {
        const nextUl = /^\s*[-*]\s+(.+)$/.exec(lines[i]);
        if (!nextUl) break;
        items.push(nextUl[1]);
        i += 1;
      }
      blocks.push({ kind: 'ul', items });
      continue;
    }

    // 8. Ordered list (`1. item`)
    const olMatch = /^\s*\d+\.\s+(.+)$/.exec(line);
    if (olMatch) {
      const items: string[] = [olMatch[1]];
      i += 1;
      while (i < lines.length) {
        const nextOl = /^\s*\d+\.\s+(.+)$/.exec(lines[i]);
        if (!nextOl) break;
        items.push(nextOl[1]);
        i += 1;
      }
      blocks.push({ kind: 'ol', items });
      continue;
    }

    // 9. Standard paragraph line
    blocks.push({ kind: 'paragraph', text: line });
    i += 1;
  }

  return blocks;
}

function SqlFencedCodeBlock({ code, language }: { code: string; language: string }) {
  const [wrapped, setWrapped] = useReviewSqlWordWrap();
  return (
    <CodeExample
      code={code}
      language={language}
      compact
      wordWrap={wrapped}
      onWordWrapChange={setWrapped}
    />
  );
}

export function MathText({ text, className = '', inline = false }: MathTextProps) {
  const blocks = useMemo(() => parseMarkdownBlocks(text), [text]);

  if (inline) {
    return (
      <span className={`math-prose-inline ${className}`.trim()}>
        {renderLineWithBoldMathAndCode(text, 0)}
      </span>
    );
  }

  return (
    <div className={`math-prose ${className}`.trim()}>
      {blocks.map((block, blockIdx) => {
        if (block.kind === 'spacer') {
          return <div key={blockIdx} style={{ height: '0.4rem' }} aria-hidden="true" />;
        }
        if (block.kind === 'hr') {
          return <hr key={blockIdx} className="math-prose-hr" />;
        }
        if (block.kind === 'heading') {
          const Tag = block.level === 2 ? 'h3' : 'h4';
          return (
            <Tag key={blockIdx} className="math-prose-heading">
              {renderLineWithBoldMathAndCode(block.text, blockIdx)}
            </Tag>
          );
        }
        if (block.kind === 'code_block') {
          const isSqlBlock = /^(sql|mysql)$/i.test(block.language);
          return isSqlBlock ? (
            <SqlFencedCodeBlock key={blockIdx} code={block.code} language={block.language} />
          ) : (
            <CodeExample
              key={blockIdx}
              code={block.code}
              language={block.language}
              compact
            />
          );
        }
        if (block.kind === 'block_math') {
          return (
            <div
              key={blockIdx}
              className="math-block-wrap"
              dangerouslySetInnerHTML={{
                __html: renderKatexHtml(block.latex, true),
              }}
            />
          );
        }
        if (block.kind === 'table') {
          return (
            <div key={blockIdx} className="data-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    {block.headers.map((h, hIdx) => (
                      <th key={hIdx}>{renderLineWithBoldMathAndCode(h, blockIdx * 100 + hIdx)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rIdx) => (
                    <tr key={rIdx}>
                      {block.headers.map((_, cIdx) => (
                        <td key={cIdx}>
                          {renderLineWithBoldMathAndCode(
                            row[cIdx] ?? '',
                            blockIdx * 1000 + rIdx * 20 + cIdx,
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        if (block.kind === 'ul') {
          return (
            <ul key={blockIdx} className="math-prose-list">
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx}>
                  {renderLineWithBoldMathAndCode(item, blockIdx * 100 + itemIdx)}
                </li>
              ))}
            </ul>
          );
        }
        if (block.kind === 'ol') {
          return (
            <ol key={blockIdx} className="math-prose-list">
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx}>
                  {renderLineWithBoldMathAndCode(item, blockIdx * 100 + itemIdx)}
                </li>
              ))}
            </ol>
          );
        }
        return (
          <p key={blockIdx} className="math-prose-line">
            {renderLineWithBoldMathAndCode(block.text, blockIdx)}
          </p>
        );
      })}
    </div>
  );
}

export function KatexFormula({ latex, display = false }: { latex: string; display?: boolean }) {
  const html = useMemo(() => renderKatexHtml(latex, display), [latex, display]);
  return <span dangerouslySetInnerHTML={{ __html: html }} />;
}
