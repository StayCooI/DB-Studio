import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import katex from 'katex';
import { describe, expect, it } from 'vitest';
import { ALL_KNOWLEDGE_ARTICLES } from '@/data/knowledgeLibrary';
import { FINAL_THEORY_VERIFIED_QUESTIONS } from '@/data/finalTheoryBank';
import { CH4_ALL_QUESTIONS } from '@/data/questionBank';
import { ALL_VERIFIED_SQL_QUESTIONS, SQL_PATTERNS } from '@/lib/sqlExamSets';
import { MathText } from '@/components/ui/MathText';
import { formatGk2OfficialAnswer } from '@/features/mock-exam/MockExamScreen';

function walkStrings(value: unknown, pathPrefix: string, out: { path: string; text: string }[]) {
  if (typeof value === 'string') {
    out.push({ path: pathPrefix, text: value });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => walkStrings(item, `${pathPrefix}[${idx}]`, out));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      walkStrings(v, `${pathPrefix}.${k}`, out);
    }
  }
}

function stripCodeBlocksAndSpans(input: string): string {
  return input
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`\n]+?`/g, '');
}

const SKIP_PROSE_MATH_KEYS = new Set([
  'referenceSolution',
  'template',
  'exampleSql',
  'visualDiagram',
  'starterSql',
  'pseudocode',
  'expectedResult',
]);

describe('MathText Markdown & KaTeX Renderer', () => {
  it('renders fenced SQL code blocks, pipe tables, lists, and preserves *Lưu ý* italics and SQL operators', () => {
    const md = [
      '## Ví dụ truy vấn',
      '',
      'Viết câu lệnh với `WHERE salary >= 1000 AND count <> 0`.',
      '',
      '*Lưu ý:* không dùng `SELECT *` khi không cần thiết.',
      '',
      '- Kiểm tra khóa chính',
      '- Kiểm tra điều kiện $A \\rightarrow B$',
      '',
      '| Cột | Kiểu |',
      '| --- | --- |',
      '| id | INT |',
      '',
      '```sql',
      'SELECT * FROM Employee WHERE a < b AND c > d;',
      '```',
    ].join('\n');

    const html = renderToStaticMarkup(createElement(MathText, { text: md }));

    expect(html).toContain('ui-code-card');
    expect(html).toContain('SELECT');
    expect(html).toContain('WHERE');
    expect(html).toContain('sql-token--operator');
    const plainCode = html.replace(/<[^>]+>/g, '');
    expect(plainCode).toContain('a &lt; b');
    expect(plainCode).toContain('c &gt; d;');
    expect(html).toContain('<table class="data-table"');
    expect(html).toContain('class="math-prose-list"');
    expect(html).toContain('<em>Lưu ý:</em>');
    expect(html).toContain('class="katex"');
  });

  it('escapes raw HTML/script payloads cleanly without executing tags', () => {
    const xss = 'Text <script>alert(1)</script> và `SELECT 1`.';
    const html = renderToStaticMarkup(createElement(MathText, { text: xss }));
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('renders inline MathText without block <p> wrapper and renders GK2 closure_cardinality_order official answers with KaTeX', () => {
    const inlineHtml = renderToStaticMarkup(
      createElement(MathText, { text: 'Tính bao đóng $X^+$ của $V_3$', inline: true }),
    );
    expect(inlineHtml).not.toContain('<p>');
    expect(inlineHtml).toContain('class="katex"');

    const cardQ = CH4_ALL_QUESTIONS.find((q) => q.id === 'ch4-khang-p4-q3') ?? CH4_ALL_QUESTIONS.find((q) => q.type === 'closure_cardinality_order');
    expect(cardQ).toBeDefined();
    const formatted = formatGk2OfficialAnswer(cardQ!);
    expect(formatted).toBeTruthy();
    expect(formatted).toContain('|V_{3}| = 6 > |V_{2}| = 5 > |V_{4}| = 4 > |V_{1}| = 3');
    expect(formatted).not.toMatch(/V_\{?\d+\}?\^\+/);
    const rendered = renderToStaticMarkup(createElement(MathText, { text: formatted!, inline: true }));
    expect(rendered).toContain('class="katex"');
    expect(rendered).not.toMatch(/V_?\d+\^\+/);
  });

  it('validates 100% of active content banks (91 GK2 + 278 Final + 276 SQL + 36 Knowledge + 38 SQL Patterns) for zero control chars, zero unwrapped LaTeX, zero unbalanced $, and valid KaTeX formulas', () => {
    const officialSql = ALL_VERIFIED_SQL_QUESTIONS.filter((q) => !q.id.startsWith('demo-sql-'));
    expect(CH4_ALL_QUESTIONS).toHaveLength(91);
    expect(FINAL_THEORY_VERIFIED_QUESTIONS).toHaveLength(278);
    expect(officialSql).toHaveLength(276);
    expect(ALL_KNOWLEDGE_ARTICLES).toHaveLength(36);
    expect(SQL_PATTERNS).toHaveLength(38);

    const strings: { path: string; text: string }[] = [];
    walkStrings(CH4_ALL_QUESTIONS, 'gk2', strings);
    walkStrings(FINAL_THEORY_VERIFIED_QUESTIONS, 'final', strings);
    walkStrings(officialSql, 'sql', strings);
    walkStrings(ALL_KNOWLEDGE_ARTICLES, 'knowledge', strings);
    walkStrings(SQL_PATTERNS, 'sqlPatterns', strings);

    const rawLatexOutsideMathRe =
      /\\(?:to|rightarrow|leftarrow|leftrightarrow|Rightarrow|frac|sigma|pi|bowtie|subset|subseteq|cup|cap|emptyset|ge|geq|le|leq|ne|neq|text|mathrm|mathbf|times|cdot|alpha|beta|gamma|rho)\b/;

    for (const entry of strings) {
      // 1. No corrupted ASCII control characters or literal \t + latex fragments
      expect(
        // eslint-disable-next-line no-control-regex
        /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(entry.text) || /\t(?:ext|o\b|imes|op\b)/.test(entry.text),
        `Control char / mangled \\t detected at ${entry.path}: ${JSON.stringify(entry.text)}`,
      ).toBe(false);

      const leafKey = entry.path.split('.').pop()?.replace(/\[\d+\]$/, '') ?? '';

      // Direct LaTeX formula objects in knowledge articles
      if (leafKey === 'latex') {
        expect(() =>
          katex.renderToString(entry.text, { displayMode: true, throwOnError: true, strict: false }),
        ).not.toThrow();
        continue;
      }

      if (SKIP_PROSE_MATH_KEYS.has(leafKey)) continue;

      // 2. Strip code blocks and inline code spans before scanning prose math delimiters
      const withoutCode = stripCodeBlocksAndSpans(entry.text);

      // Verify every $$...$$ block compiles strictly with KaTeX
      for (const m of withoutCode.matchAll(/\$\$([\s\S]+?)\$\$/g)) {
        expect(
          () => katex.renderToString(m[1].trim(), { displayMode: true, throwOnError: true, strict: false }),
          `KaTeX block formula error at ${entry.path}: ${m[1]}`,
        ).not.toThrow();
      }
      const withoutBlock = withoutCode.replace(/\$\$[\s\S]+?\$\$/g, '');

      // Verify every $...$ inline formula compiles strictly with KaTeX
      for (const m of withoutBlock.matchAll(/\$([^$\n]+?)\$/g)) {
        expect(
          () => katex.renderToString(m[1].trim(), { displayMode: false, throwOnError: true, strict: false }),
          `KaTeX inline formula error at ${entry.path}: ${m[1]}`,
        ).not.toThrow();
      }
      const remainder = withoutBlock.replace(/\$[^$\n]+?\$/g, '');

      // 3. No unbalanced literal $ in prose outside code/math
      expect(
        remainder.includes('$'),
        `Unbalanced $ delimiter outside code/math at ${entry.path}: ${JSON.stringify(remainder)}`,
      ).toBe(false);

      // 4. No raw unwrapped LaTeX commands outside math/code
      expect(
        rawLatexOutsideMathRe.test(remainder),
        `Unwrapped LaTeX command outside math/code at ${entry.path}: ${JSON.stringify(remainder)}`,
      ).toBe(false);
    }
  }, 20_000);
});
