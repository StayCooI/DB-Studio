import { describe, expect, it } from 'vitest';
import { CH4_BY_ID, CH4_VERIFIED_QUESTIONS } from '@/data/questionBank';
import { ALL_KNOWLEDGE_ARTICLES } from '@/data/knowledgeLibrary';
import { FINAL_THEORY_BY_ID, FINAL_THEORY_VERIFIED_QUESTIONS } from '@/data/finalTheoryBank';
import { OFFICIAL_VERIFIED_SQL_QUESTIONS } from '@/lib/sqlExamSets';
import { DEFAULT_PRACTICE_FILTERS, filterPracticeQuestions } from '@/lib/practiceFilters';
import {
  computeFinalTheoryRoadmapDays,
  computeGk2RoadmapProgress,
  computeSqlLabRoadmapDays,
} from '@/lib/roadmapPlanner';
import {
  listAllRoadmapScopes,
  resolveRoadmapDayScope,
  resolveRoadmapScopeById,
} from '@/lib/roadmapScope';
import { resolveQuestionSourceProvenance } from '@/lib/sourceProvenance';
import { formatDerivedFromLabel, formatTopicLabel } from '@/lib/topicLabels';

describe('Roadmap -> Practice Scope & Topic Labels (30 Days)', () => {
  it('resolves all 30 days (7 GK2 + 7 SQL Lab + 16 Final Theory) with exact planner parity', () => {
    const scopes = listAllRoadmapScopes();
    expect(scopes).toHaveLength(30);

    const gk2Days = computeGk2RoadmapProgress({
      lessonProgress: {},
      drafts: {},
      mistakeRecords: {},
      mockExamSessions: [],
    });
    const sqlDays = computeSqlLabRoadmapDays({
      sqlDrafts: {},
      sqlMockExamSessions: [],
    });
    const finalDays = computeFinalTheoryRoadmapDays({
      lessonProgress: {},
      theoryDrafts: {},
      finalMockExamSessions: [],
    });

    // GK2 7 days: Days 1-6 non-empty practice filter parity; Day 7 -> mock-exam
    for (const day of gk2Days) {
      const scope = resolveRoadmapDayScope('gk2', day.config.day);
      expect(scope).not.toBeNull();
      expect(scope?.scopeId).toBe(day.scopeId);
      if (day.config.requiresMockExam) {
        expect(scope?.practiceMode).toBe('mock_exam');
        expect(scope?.targetRoute).toBe('mock-exam');
      } else {
        expect(scope?.practiceMode).toBe('filtered_questions');
        expect(scope?.targetRoute).toBe('practice');
        expect(scope?.expectedCount).toBeGreaterThan(0);
        expect(scope?.expectedCount).toBe(day.questionsTotal);
        expect(scope?.questionIds).toEqual(day.questionIds);

        const filtered = filterPracticeQuestions(
          CH4_VERIFIED_QUESTIONS,
          { ...DEFAULT_PRACTICE_FILTERS, studyMode: 'all', topicId: 'all' },
          {},
          {},
          scope?.questionIds,
        );
        expect(filtered).toHaveLength(scope!.expectedCount);
      }
    }

    // SQL Lab 7 days: Days 1-6 skill filter parity; Day 7 -> sql-mock-exam
    const sqlIdSet = new Set(OFFICIAL_VERIFIED_SQL_QUESTIONS.map((q) => q.id));
    for (const day of sqlDays) {
      const scope = resolveRoadmapDayScope('sql_lab', day.day);
      expect(scope).not.toBeNull();
      expect(scope?.scopeId).toBe(day.scopeId);
      if (day.day === 7) {
        expect(scope?.practiceMode).toBe('mock_exam');
        expect(scope?.targetRoute).toBe('sql-mock-exam');
      } else {
        expect(scope?.practiceMode).toBe('filtered_questions');
        expect(scope?.targetRoute).toBe('sql');
        expect(scope?.expectedCount).toBeGreaterThan(0);
        expect(scope?.expectedCount).toBe(day.totalCount);
        expect(scope?.questionIds).toEqual(day.questionIds);
        for (const qid of scope!.questionIds) {
          expect(sqlIdSet.has(qid)).toBe(true);
        }
      }
    }

    // Final Theory 16 days: Days 1-14 non-empty; Day 15 -> mock-exam; Day 16 -> mistakes
    const finalIdSet = new Set(FINAL_THEORY_VERIFIED_QUESTIONS.map((q) => q.id));
    for (const day of finalDays) {
      const scope = resolveRoadmapDayScope('final_theory', day.day);
      expect(scope).not.toBeNull();
      expect(scope?.scopeId).toBe(day.scopeId);
      if (day.day === 15) {
        expect(scope?.practiceMode).toBe('mock_exam');
        expect(scope?.targetRoute).toBe('final-mock-exam');
      } else if (day.day === 16) {
        expect(scope?.practiceMode).toBe('mistakes');
        expect(scope?.targetRoute).toBe('mistakes');
      } else {
        expect(scope?.practiceMode).toBe('filtered_questions');
        expect(scope?.targetRoute).toBe('final-practice');
        expect(scope?.expectedCount).toBeGreaterThan(0);
        expect(scope?.expectedCount).toBe(day.totalCount);
        expect(scope?.questionIds).toEqual(day.questionIds);
        for (const qid of scope!.questionIds) {
          expect(finalIdSet.has(qid)).toBe(true);
        }
      }
    }

    // Hash round-trip ID resolution
    expect(resolveRoadmapScopeById('gk2-day-1')?.dayNumber).toBe(1);
    expect(resolveRoadmapScopeById('sql-day-6')?.targetRoute).toBe('sql');
    expect(resolveRoadmapScopeById('final-day-14')?.targetRoute).toBe('final-practice');
    expect(resolveRoadmapScopeById('invalid-day')).toBeNull();
  });

  it('formats all bank topic IDs and syllabus/derivedFrom labels without raw slug or syllabus: prefix leaks', () => {
    const allTopics = new Set<string>();
    for (const q of CH4_VERIFIED_QUESTIONS) (q.topicIds ?? []).forEach((t) => allTopics.add(t));
    for (const q of FINAL_THEORY_VERIFIED_QUESTIONS) (q.topicIds ?? []).forEach((t) => allTopics.add(t));
    for (const q of OFFICIAL_VERIFIED_SQL_QUESTIONS) (q.topicIds ?? []).forEach((t) => allTopics.add(t));
    for (const k of ALL_KNOWLEDGE_ARTICLES) allTopics.add(k.id);

    for (const tid of allTopics) {
      const label = formatTopicLabel(tid);
      expect(label).toBeTruthy();
      expect(label).not.toContain('syllabus:');
      if (!tid.startsWith('k-')) {
        expect(label, `Raw unmapped topic slug: ${tid}`).not.toBe(tid);
      }
    }

    // Resolved provenance messages must never expose raw syllabus: prefix or bare IDs
    const synFinal = FINAL_THEORY_VERIFIED_QUESTIONS.find((q) => q.source.derivedFrom?.startsWith('syllabus:'))!;
    expect(synFinal).toBeDefined();
    expect(formatDerivedFromLabel(synFinal.source.derivedFrom!)).not.toContain('syllabus:');
    const resolved = resolveQuestionSourceProvenance({ source: synFinal.source }, { mode: 'practice' });
    expect(resolved.statusMessage).not.toContain('syllabus:');
  });

  it('audits actual Question IDs across ALL 30 roadmap days for domain accuracy, uniqueness, and zero cross-track leakage', () => {
    const scopes = listAllRoadmapScopes();
    expect(new Set(scopes.map((s) => s.scopeId)).size).toBe(30);

    const gk2IdSet = new Set(CH4_VERIFIED_QUESTIONS.map((q) => q.id));
    const sqlIdSet = new Set(OFFICIAL_VERIFIED_SQL_QUESTIONS.map((q) => q.id));
    const finalIdSet = new Set(FINAL_THEORY_VERIFIED_QUESTIONS.map((q) => q.id));
    const sqlById = new Map(OFFICIAL_VERIFIED_SQL_QUESTIONS.map((q) => [q.id, q]));

    for (const scope of scopes) {
      expect(new Set(scope.questionIds).size).toBe(scope.questionIds.length);
      if (scope.track === 'gk2' && scope.practiceMode === 'filtered_questions') {
        for (const qid of scope.questionIds) {
          expect(gk2IdSet.has(qid), `${scope.scopeId} leaked non-GK2 id ${qid}`).toBe(true);
          expect(sqlIdSet.has(qid)).toBe(false);
          expect(finalIdSet.has(qid)).toBe(false);
        }
      } else if (scope.track === 'sql_lab' && scope.practiceMode === 'filtered_questions') {
        for (const qid of scope.questionIds) {
          expect(sqlIdSet.has(qid), `${scope.scopeId} leaked non-SQL id ${qid}`).toBe(true);
          expect(gk2IdSet.has(qid)).toBe(false);
          expect(finalIdSet.has(qid)).toBe(false);
        }
      } else if (scope.track === 'final_theory' && scope.practiceMode === 'filtered_questions') {
        for (const qid of scope.questionIds) {
          expect(finalIdSet.has(qid), `${scope.scopeId} leaked non-Final id ${qid}`).toBe(true);
          expect(gk2IdSet.has(qid)).toBe(false);
          expect(sqlIdSet.has(qid)).toBe(false);
        }
      }
    }

    // Spot-check critical day domain fidelity across all 3 tracks
    const gk2Day4Topics = new Set([
      'normal-form-1nf',
      'normal-form-2nf',
      'normal-form-3nf',
      'normal-form-bcnf',
    ]);
    const gk2Day4Knowledge = new Set(['k-ch4-nf', 'k-ch4-1nf', 'k-ch4-2nf', 'k-ch4-3nf', 'k-ch4-bcnf']);
    const gk2Day4 = resolveRoadmapScopeById('gk2-day-4');
    expect(gk2Day4?.questionIds).toHaveLength(9);
    for (const qid of gk2Day4!.questionIds) {
      const q = CH4_BY_ID[qid];
      expect(q).toBeDefined();
      const matchesTopic = (q.topicIds ?? []).some((t) => gk2Day4Topics.has(t));
      const matchesKnowledge = (q.relatedKnowledgeIds ?? []).some((k) => gk2Day4Knowledge.has(k));
      expect(matchesTopic || matchesKnowledge, `${qid} does not belong to GK2 Day 4`).toBe(true);
    }

    const sqlDay3 = resolveRoadmapScopeById('sql-day-3');
    const sqlDay4 = resolveRoadmapScopeById('sql-day-4');
    expect(sqlDay3?.questionIds.length).toBeGreaterThan(0);
    expect(sqlDay4?.questionIds.length).toBeGreaterThan(0);
    for (const qid of sqlDay3!.questionIds) {
      expect(sqlById.get(qid)).toBeDefined();
    }
    const day3Set = new Set(sqlDay3!.questionIds);
    expect(sqlDay4!.questionIds.some((qid) => !day3Set.has(qid))).toBe(true);

    const finalDay3 = resolveRoadmapScopeById('final-day-3');
    expect(finalDay3?.questionIds.length).toBeGreaterThan(0);
    for (const qid of finalDay3!.questionIds) {
      const fq = FINAL_THEORY_BY_ID[qid];
      expect(fq).toBeDefined();
      expect(fq.chapterId).toBe('ch3');
    }
  });
});
