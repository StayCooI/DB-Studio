import { describe, expect, it } from 'vitest';
import rawPatterns from '@data/sql/sql-patterns.json';
import rawExamGradeEasy from '@data/sql/exam-grade-easy.json';
import rawQlbongdaLab23 from '@data/sql/qlbongda-lab2-3.json';
import rawQlbongdaLab34 from '@data/sql/qlbongda-lab3c-4.json';
import type { SqlOpenBookPattern } from '@/types/spec';
import { SQL_EXAM_SETS } from '@/lib/sqlExamSets';
import { groupSqlPatterns, matchesSqlPattern } from '@/lib/sqlKnowledge';

const patterns = rawPatterns as SqlOpenBookPattern[];

describe('SQL knowledge library', () => {
  it('keeps all legacy IDs and requires complete lesson metadata', () => {
    const legacyIds = ['create-table', 'select-basics', 'insert-into', 'where-conditions', 'check-constraint', 'logical-operators', 'inner-join', 'null-check', 'left-join-null', 'distinct', 'group-by-having', 'order-limit', 'conditional-aggregation', 'mysql-data-types', 'top-n-ties', 'table-constraints', 'not-exists', 'alter-table', 'relational-division', 'update-delete-basics', 'date-functions', 'aggregate-functions', 'time-overlap', 'subqueries-basics', 'stored-procedure', 'union', 'update-join', 'case-when', 'delete-subquery', 'procedure-control-flow', 'create-view', 'procedure-variables', 'create-trigger', 'unique-index', 'string-functions', 'self-join', 'procedure-out-inout', 'business-rule-check'];
    const ids = patterns.map((pattern) => pattern.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining(legacyIds));
    for (const pattern of patterns) {
      expect(pattern.name).toBeTruthy();
      expect(pattern.group).toBeTruthy();
      expect(['cơ bản', 'trung bình', 'nâng cao']).toContain(pattern.level);
      expect(pattern.description).toBeTruthy();
      expect(pattern.whenToUse).toBeTruthy();
      expect(pattern.template).toBeTruthy();
      expect(pattern.recognitionKeywords?.length ?? 0).toBeGreaterThan(0);
      expect(pattern.syntaxExplanation).toBeTruthy();
      expect(pattern.exampleContext).toBeTruthy();
      expect(pattern.exampleSql).toBeTruthy();
      expect(pattern.exampleExplanation).toBeTruthy();
      expect(pattern.expectedResult).toBeTruthy();
      expect(pattern.commonMistakes?.length ?? 0).toBeGreaterThan(0);
      expect(['template', 'example']).toContain(pattern.templateKind);
      if (/<[^>]+>|\.\.\./.test(pattern.template)) expect(pattern.templateKind).toBe('template');
    }
    expect(groupSqlPatterns(patterns).flatMap((group) => group.items)).toHaveLength(patterns.length);
    expect(ids).toHaveLength(38);
    const mistakeLists = patterns.map((pattern) => pattern.commonMistakes ?? []);
    expect(mistakeLists.every((mistakes) => mistakes.length >= 2)).toBe(true);
    expect(new Set(mistakeLists.flat()).size).toBe(mistakeLists.flat().length);
  });

  it('keeps reviewed lesson examples internally consistent and handles MySQL string and NULL semantics', () => {
    const byId = Object.fromEntries(patterns.map((pattern) => [pattern.id, pattern]));
    expect(byId['insert-into'].exampleSql).toContain('SV004');
    expect(byId['insert-into'].expectedResult).toContain('SV004');
    expect(byId['create-table'].template).toContain('<TenBang>');
    expect(byId['create-table'].template).toContain('FOREIGN KEY');
    expect(byId['create-table'].template).toContain('PRIMARY KEY');
    expect(byId['stored-procedure'].exampleContext).toContain('SV001');
    expect(byId['stored-procedure'].exampleSql).toContain("'SV001'");
    expect(byId['stored-procedure'].expectedResult).toContain('SV001');
    for (const fn of ['CONCAT', 'LEFT', 'RIGHT', 'SUBSTRING', 'LENGTH', 'CHAR_LENGTH', 'TRIM', 'UPPER', 'LOWER']) {
      expect(byId['string-functions'].template).toContain(fn);
      expect(byId['string-functions'].exampleSql).toContain(fn);
    }
    expect(byId['string-functions'].syntaxExplanation).toContain('byte');
    expect(byId['string-functions'].syntaxExplanation).toContain('ký tự');
    expect(byId['case-when'].syntaxExplanation).toContain('NULL');
    expect(byId['case-when'].exampleSql).toContain('DIEM IS NULL');
  });

  it('groups every pattern from metadata and gives unknown groups a fallback', () => {
    const grouped = groupSqlPatterns([{ ...patterns[0], group: 'DDL riêng' }, { ...patterns[1], group: '' }]);
    expect(grouped.map((group) => group.name)).toEqual(['Khác', 'DDL riêng']);
    expect(grouped.flatMap((group) => group.items)).toHaveLength(2);
  });

  it('provides specific complete guides for every verified legacy SQL question', () => {
    const targetQuestions = [
      ...(rawExamGradeEasy as { id: string; verification: { status: string }; openBookGuide?: { patternSummary: string; patternIds: string[]; stepByStep: string[]; commonMistakes: string[]; lookupKeywords: string[] } }[]),
      ...(rawQlbongdaLab23 as { id: string; verification: { status: string }; openBookGuide?: { patternSummary: string; patternIds: string[]; stepByStep: string[]; commonMistakes: string[]; lookupKeywords: string[] } }[]),
      ...(rawQlbongdaLab34 as { id: string; verification: { status: string }; openBookGuide?: { patternSummary: string; patternIds: string[]; stepByStep: string[]; commonMistakes: string[]; lookupKeywords: string[] } }[]),
    ].filter((question) => question.verification.status === 'verified');
    const validPatternIds = new Set(patterns.map((pattern) => pattern.id));

    expect(targetQuestions).toHaveLength(76);
    for (const question of targetQuestions) {
      const guide = question.openBookGuide;
      expect(guide, question.id).toBeTruthy();
      expect(guide?.patternSummary.trim(), question.id).toBeTruthy();
      expect(guide?.patternIds.length, question.id).toBeGreaterThan(0);
      expect(guide?.stepByStep.length, question.id).toBeGreaterThanOrEqual(3);
      expect(guide?.commonMistakes.length, question.id).toBeGreaterThanOrEqual(2);
      expect(guide?.lookupKeywords.length, question.id).toBeGreaterThanOrEqual(2);
      expect(guide?.patternIds.every((id) => validPatternIds.has(id)), question.id).toBe(true);
    }
    expect(new Set(targetQuestions.map((question) => question.openBookGuide?.patternSummary)).size).toBe(76);
    expect((rawQlbongdaLab23 as { id: string; verification: { status: string } }[]).filter((question) => question.verification.status === 'pending')).toEqual([]);
  });

  it('keeps a complete guide on every verified question in the exam registry', () => {
    const verifiedQuestions = SQL_EXAM_SETS
      .filter((set) => !set.isTestFixture)
      .flatMap((set) => set.questions)
      .filter((question) => question.verification.status === 'verified');
    const validPatternIds = new Set(patterns.map((pattern) => pattern.id));

    expect(verifiedQuestions).toHaveLength(276);
    for (const question of verifiedQuestions) {
      const guide = question.openBookGuide;
      expect(guide, question.id).toBeTruthy();
      expect(guide?.patternSummary.trim(), question.id).toBeTruthy();
      expect(guide?.patternIds.length, question.id).toBeGreaterThan(0);
      expect(guide?.stepByStep.length, question.id).toBeGreaterThan(0);
      expect(guide?.commonMistakes.length, question.id).toBeGreaterThan(0);
      expect(guide?.lookupKeywords.length, question.id).toBeGreaterThan(0);
      expect(guide?.patternIds.every((id) => validPatternIds.has(id)), question.id).toBe(true);
    }
  });

  it('checks the persisted match date before a trigger update in lab4-b-7 guidance', () => {
    const question = (rawQlbongdaLab34 as { id: string; openBookGuide?: { stepByStep: string[] } }[])
      .find((item) => item.id === 'lab4-b-7');
    expect(question?.openBookGuide?.stepByStep.join(' ')).toContain('OLD.NGAYTD < CURDATE()');
    expect(question?.openBookGuide?.stepByStep.join(' ')).toContain('tránh để cùng một UPDATE đổi ngày và kết quả');
  });

  it('searches accent-insensitively across learning text and accepts unfinished prefixes', () => {
    const pattern = { ...patterns[0], name: 'Khóa ngoại bắt buộc', description: 'Ràng buộc tham chiếu', recognitionKeywords: ['khóa chính', 'primary key'] };
    expect(matchesSqlPattern(pattern, 'khoa ngo')).toBe(true);
    expect(matchesSqlPattern(pattern, 'tham chieu')).toBe(true);
    expect(matchesSqlPattern(pattern, 'khong co lien quan')).toBe(false);
  });
});
