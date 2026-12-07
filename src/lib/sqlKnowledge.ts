import type { SqlOpenBookPattern } from '@/types/spec';

export interface SqlPatternGroup {
  name: string;
  items: SqlOpenBookPattern[];
}

export function normalizeSqlSearch(value: string): string {
  return value.toLocaleLowerCase('vi').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
}

function tokens(value: string): string[] {
  return normalizeSqlSearch(value).match(/[a-z0-9_]+/g) ?? [];
}

export function matchesSqlPattern(pattern: SqlOpenBookPattern, query: string): boolean {
  const queryTokens = tokens(query.trim());
  if (!queryTokens.length) return true;
  const haystack = tokens([
    pattern.name,
    pattern.category,
    pattern.group ?? '',
    pattern.description ?? '',
    pattern.whenToUse,
    pattern.template,
    pattern.syntaxExplanation ?? '',
    pattern.exampleContext ?? '',
    pattern.exampleSql ?? '',
    pattern.exampleExplanation ?? '',
    pattern.expectedResult ?? '',
    ...pattern.lookupKeywords,
    ...(pattern.recognitionKeywords ?? []),
    ...(pattern.commonMistakes ?? []),
  ].join(' '));
  return queryTokens.every((queryToken) => haystack.some((term) => term.startsWith(queryToken)));
}

export function groupSqlPatterns(patterns: SqlOpenBookPattern[]): SqlPatternGroup[] {
  const sorted = [...patterns].sort((a, b) => (a.learningOrder ?? Number.MAX_SAFE_INTEGER) - (b.learningOrder ?? Number.MAX_SAFE_INTEGER));
  const groups = new Map<string, SqlOpenBookPattern[]>();
  for (const pattern of sorted) {
    const name = pattern.group?.trim() || 'Khác';
    const items = groups.get(name) ?? [];
    items.push(pattern);
    groups.set(name, items);
  }
  return [...groups].map(([name, items]) => ({ name, items }));
}
