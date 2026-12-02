import { Fragment, useMemo } from 'react';
import katex from 'katex';

interface MathTextProps {
  text: string;
  className?: string;
}

type Segment =
  | { kind: 'text'; value: string }
  | { kind: 'code'; value: string }
  | { kind: 'inline-math'; value: string }
  | { kind: 'block-math'; value: string };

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

/** Parse **bold** spans safely even when wrapping $math$ or `code`. */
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
      const inner = restore(part.slice(2, -2));
      const segs = tokenizeMathAndCode(inner);
      return (
        <strong key={`b-${lineIdx}-${bIdx}`}>
          {renderInlineSegments(segs, lineIdx * 100 + bIdx)}
        </strong>
      );
    }
    if (!part) return null;
    const segs = tokenizeMathAndCode(restore(part));
    return (
      <Fragment key={`t-${lineIdx}-${bIdx}`}>
        {renderInlineSegments(segs, lineIdx * 100 + bIdx)}
      </Fragment>
    );
  });
}

export function MathText({ text, className = '' }: MathTextProps) {
  const lines = useMemo(() => text.split('\n'), [text]);

  return (
    <div className={`math-prose ${className}`.trim()}>
      {lines.map((line, lineIdx) => {
        if (!line.trim()) {
          return <div key={lineIdx} style={{ height: '0.45rem' }} aria-hidden="true" />;
        }
        return (
          <p key={lineIdx} className="math-prose-line">
            {renderLineWithBoldMathAndCode(line, lineIdx)}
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
