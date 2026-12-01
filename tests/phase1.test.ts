import { describe, expect, it } from 'vitest';
import theoryFixtures from '@data/questions/phase1-demo.json';
import knowledgeFixtures from '@data/knowledge/phase1-demo.json';
import sqlFixtures from '@data/sql/phase1-demo.json';
import type { KnowledgeArticle, SqlDemoQuestion, TheoryDemoQuestion } from '@/types/spec';
import {
  daysUntilDate,
  formatCountdownLabel,
  formatVietnameseDate,
} from '@/lib/dateUtils';
import {
  gradeDemoQuestion,
  parseAttributeSet,
  parseCandidateKeyList,
} from '@/lib/demoGrader';

describe('dateUtils', () => {
  it('computes dynamic day differences without hardcoded countdowns', () => {
    const now = new Date(2026, 11, 2, 15, 30, 0); // 2026-12-02
    expect(daysUntilDate('2026-12-16', now)).toBe(14);
    expect(daysUntilDate('2026-12-02', now)).toBe(0);
    expect(daysUntilDate('2026-11-30', now)).toBe(-2);
    expect(daysUntilDate('invalid-date', now)).toBeNull();
  });

  it('formats Vietnamese countdowns and dates cleanly', () => {
    expect(formatCountdownLabel(14)).toBe('Còn 14 ngày');
    expect(formatCountdownLabel(0)).toBe('Thi hôm nay');
    expect(formatCountdownLabel(-2)).toBe('Đã qua 2 ngày');
    expect(formatCountdownLabel(null)).toBe('Chưa đặt ngày');
    expect(formatVietnameseDate('2026-12-16')).toBe('16/12/2026');
  });
});

describe('demoGrader', () => {
  const questions = theoryFixtures as TheoryDemoQuestion[];

  it('parses attribute sets and candidate keys regardless of whitespace or braces', () => {
    expect(parseAttributeSet('{g, a, b, c, d, e}')).toEqual(['A', 'B', 'C', 'D', 'E', 'G']);
    expect(parseAttributeSet('ABCDEFG')).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G']);
    expect(parseCandidateKeyList('ba, ca')).toEqual(['AB', 'AC']);
  });

  it('grades all 5 demo question patterns accurately', () => {
    const qClosure = questions.find((q) => q.id === 'demo-ch4-closure')!;
    expect(gradeDemoQuestion(qClosure, 'A, B, C, D, E, G').status).toBe('correct');
    expect(gradeDemoQuestion(qClosure, 'A, B, C').status).toBe('incorrect');

    const qKeys = questions.find((q) => q.id === 'demo-ch4-keys')!;
    expect(gradeDemoQuestion(qKeys, 'AC, AB').status).toBe('correct');
    expect(gradeDemoQuestion(qKeys, 'AB').status).toBe('partial');
    expect(gradeDemoQuestion(qKeys, 'AD').status).toBe('incorrect');

    const qFc = questions.find((q) => q.id === 'demo-ch4-minimal-cover')!;
    expect(gradeDemoQuestion(qFc, 'A -> B\nB -> C\nC -> D').status).toBe('correct');
    expect(gradeDemoQuestion(qFc, 'A -> BC').status).toBe('incorrect');
    expect(gradeDemoQuestion(qFc, 'A ->').status).toBe('invalid_input');

    const qChase = questions.find((q) => q.id === 'demo-ch4-chase')!;
    expect(gradeDemoQuestion(qChase, 'Mất mát').status).toBe('correct');
    expect(gradeDemoQuestion(qChase, 'Không mất mát, dòng 3').status).toBe('incorrect');

    const qMcq = questions.find((q) => q.id === 'demo-ch4-mcq')!;
    expect(gradeDemoQuestion(qMcq, 'opt-b').status).toBe('correct');
    expect(gradeDemoQuestion(qMcq, 'opt-a').status).toBe('incorrect');
  });
});

describe('Phase 1 fixture integrity', () => {
  it('ensures no fabricated exam metadata and valid knowledge references', () => {
    const theory = theoryFixtures as TheoryDemoQuestion[];
    const sql = sqlFixtures as SqlDemoQuestion[];
    const knowledge = knowledgeFixtures as KnowledgeArticle[];
    const knowledgeIds = new Set(knowledge.map((k) => k.id));

    for (const q of [...theory, ...sql]) {
      expect(q.schemaVersion).toBe(1);
      expect(q.source.isSynthetic).toBe(true);
      expect(q.source.exam).toBeNull();
      for (const kid of q.relatedKnowledgeIds) {
        expect(knowledgeIds.has(kid)).toBe(true);
      }
    }
  });
});
