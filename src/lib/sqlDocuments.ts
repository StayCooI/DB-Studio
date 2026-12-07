import type { SqlOpenBookPattern } from '@/types/spec';
import { groupSqlPatterns } from '@/lib/sqlKnowledge';

export function getSqlDocumentGroups(patterns: SqlOpenBookPattern[]) {
  return groupSqlPatterns(patterns);
}

export function selectSqlDocumentPatterns(patterns: SqlOpenBookPattern[], selectedGroups: Set<string>) {
  return patterns
    .filter((pattern) => selectedGroups.has(pattern.group ?? pattern.category))
    .sort((a, b) => (a.learningOrder ?? Number.MAX_SAFE_INTEGER) - (b.learningOrder ?? Number.MAX_SAFE_INTEGER));
}
