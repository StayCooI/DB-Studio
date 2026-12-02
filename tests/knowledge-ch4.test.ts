import { describe, expect, it } from 'vitest';
import katex from 'katex';
import theoryFixtures from '@data/questions/phase1-demo.json';
import { CH4_VERIFIED_QUESTIONS } from '@/data/questionBank';
import {
  CH4_KNOWLEDGE_INDEX,
  KNOWLEDGE_ARTICLES,
  KNOWLEDGE_BY_ID,
  matchesKnowledgeSearch,
  normalizeVietnameseText,
} from '@/data/knowledgeLibrary';
import {
  areFdSetsEquivalent,
  compareClosureCardinalities,
  computeClosure,
  decomposeToBCNF,
  evaluateNormalForms,
  findAllCandidateKeys,
  findMinimalCover,
  findMinimalKey,
  findNonRedundantCover,
  isFdEntailed,
  projectFds,
  synthesize3NF,
  testBinaryLosslessJoin,
  testDependencyPreservation,
  testLosslessJoinChase,
  validateMinimalCover,
} from '@/engine/fd';
import type { TheoryDemoQuestion } from '@/types/spec';

function assertAllMathRendersCleanly(text: string, context: string) {
  const regex = /(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$)/g;
  for (const match of text.matchAll(regex)) {
    const token = match[0];
    const displayMode = token.startsWith('$$');
    const latex = displayMode ? token.slice(2, -2).trim() : token.slice(1, -1).trim();
    expect(() => katex.renderToString(latex, { displayMode, throwOnError: true, strict: false }), `${context}: ${latex}`).not.toThrow();
  }
}

describe('Phase 2.2 Chapter 4 Knowledge Library Integrity', () => {
  it('matches index.json 19 topics with unique IDs and valid cross-links', () => {
    expect(CH4_KNOWLEDGE_INDEX.schemaVersion).toBe(1);
    expect(CH4_KNOWLEDGE_INDEX.topics).toHaveLength(19);
    expect(KNOWLEDGE_ARTICLES).toHaveLength(19);

    const seenIds = new Set<string>();
    const seenExampleIds = new Set<string>();
    const validQuestionIds = new Set([
      ...(theoryFixtures as TheoryDemoQuestion[]).map((q) => q.id),
      ...CH4_VERIFIED_QUESTIONS.map((q) => q.id),
    ]);

    for (const indexItem of CH4_KNOWLEDGE_INDEX.topics) {
      const article = KNOWLEDGE_BY_ID[indexItem.topicId];
      expect(article, `Missing article for ${indexItem.topicId}`).toBeDefined();
      expect(article.order).toBe(indexItem.order);
      expect(article.title).toBe(indexItem.title);
      expect(article.examPriority).toBe(indexItem.examPriority);
    }

    for (const article of KNOWLEDGE_ARTICLES) {
      expect(article.schemaVersion).toBe(1);
      expect(article.id).toBe(article.topicId);
      expect(seenIds.has(article.id)).toBe(false);
      seenIds.add(article.id);

      expect(article.learningObjectives.length).toBeGreaterThan(0);
      expect(article.intuitiveExplanation.trim().length).toBeGreaterThan(20);
      expect(article.formalDefinition.text.trim().length).toBeGreaterThan(20);
      expect(article.commonMistakes.length).toBeGreaterThan(0);
      expect(article.quickRevision.definition.trim().length).toBeGreaterThan(10);
      expect(article.sourceReferences.length).toBeGreaterThan(0);
      expect(article.verification.status).toBe('verified');

      for (const ref of article.sourceReferences) {
        expect(ref.materialId.trim().length).toBeGreaterThan(0);
        expect(ref.title.trim().length).toBeGreaterThan(0);
        expect(ref.pages.length).toBeGreaterThan(0);
        for (const p of ref.pages) {
          expect(Number.isInteger(p) && p > 0).toBe(true);
        }
      }

      for (const preId of article.prerequisites) {
        expect(KNOWLEDGE_BY_ID[preId], `Broken prerequisite ${preId} in ${article.id}`).toBeDefined();
      }
      for (const relId of article.relatedTopicIds) {
        expect(KNOWLEDGE_BY_ID[relId], `Broken relatedTopicId ${relId} in ${article.id}`).toBeDefined();
      }
      for (const qId of article.relatedQuestionIds) {
        expect(validQuestionIds.has(qId), `Fake/missing questionId ${qId} in ${article.id}`).toBe(true);
      }

      for (const ex of article.workedExamples) {
        expect(seenExampleIds.has(ex.id), `Duplicate example id ${ex.id}`).toBe(false);
        seenExampleIds.add(ex.id);
        expect(ex.steps.length).toBeGreaterThan(0);
        expect(ex.conclusion.trim().length).toBeGreaterThan(0);
        expect(ex.verificationNote.trim().length).toBeGreaterThan(0);
      }
    }

    // Ensure Khang's exam scope is not falsely attached to supplementary BCNF decomposition
    const bcnfDecomp = KNOWLEDGE_BY_ID['k-ch4-decomposition-bcnf'];
    expect(bcnfDecomp.examPriority).toBe('supplementary');
    expect(bcnfDecomp.sourceReferences.some((r) => r.materialId === 'exam-khang-gk')).toBe(false);
  });

  it('contains no draft/placeholder markers and renders every KaTeX formula cleanly', () => {
    const forbidden = /\b(TODO|TBD|FIXME|placeholder)\b|Khoan —/i;

    for (const article of KNOWLEDGE_ARTICLES) {
      const texts: string[] = [
        article.title,
        article.summary,
        article.intuitiveExplanation,
        article.formalDefinition.text,
        ...article.learningObjectives,
        ...article.commonMistakes,
        article.quickRevision.definition,
        ...article.quickRevision.algorithmSteps,
        ...article.quickRevision.keyTips,
      ];

      if (article.methodOrAlgorithm) {
        texts.push(
          article.methodOrAlgorithm.name,
          article.methodOrAlgorithm.input ?? '',
          article.methodOrAlgorithm.output ?? '',
          article.methodOrAlgorithm.stoppingCondition ?? '',
          article.methodOrAlgorithm.conventionNote ?? '',
          ...article.methodOrAlgorithm.steps.flatMap((s) => [s.step, s.explanation ?? '']),
        );
      }

      if (article.examAnswerTemplate) {
        texts.push(
          article.examAnswerTemplate.scenario,
          article.examAnswerTemplate.note,
          ...article.examAnswerTemplate.templateLines,
        );
      }

      for (const ex of article.workedExamples) {
        texts.push(ex.title, ex.problem, ex.conclusion, ex.verificationNote, ...ex.steps);
      }

      for (const t of texts) {
        expect(forbidden.test(t), `Found forbidden text in ${article.id}: ${t}`).toBe(false);
        assertAllMathRendersCleanly(t, article.id);
      }

      for (const f of [...article.formalDefinition.formulas, ...article.quickRevision.formulas]) {
        expect(() => katex.renderToString(f.latex, { displayMode: true, throwOnError: true, strict: false }), `${article.id} formula ${f.label}`).not.toThrow();
      }
    }
  });

  it('supports Vietnamese accented and unaccented search queries', () => {
    expect(normalizeVietnameseText('Phủ tối thiểu & Đệ quy')).toBe('phu toi thieu & de quy');

    const minimalCover = KNOWLEDGE_BY_ID['k-ch4-minimal-cover'];
    expect(matchesKnowledgeSearch(minimalCover, 'phủ tối thiểu')).toBe(true);
    expect(matchesKnowledgeSearch(minimalCover, 'phu toi thieu')).toBe(true);
    expect(matchesKnowledgeSearch(minimalCover, 'thuat toan 4')).toBe(true);

    const chase = KNOWLEDGE_BY_ID['k-ch4-chase'];
    expect(matchesKnowledgeSearch(chase, 'khong mat mat')).toBe(true);
    expect(matchesKnowledgeSearch(chase, 'bang a b')).toBe(true);

    const allKeys = KNOWLEDGE_BY_ID['k-ch4-keys'];
    expect(matchesKnowledgeSearch(allKeys, 'tap dich')).toBe(true);
  });

  it('verifies every computational worked example against the FD Engine', () => {
    // Topic 2: Armstrong Bài 3 p.53
    expect(
      isFdEntailed(
        ['A', 'B', 'C', 'D', 'E', 'G', 'H'],
        [
          { lhs: ['A', 'B'], rhs: ['C'] },
          { lhs: ['B'], rhs: ['D'] },
          { lhs: ['D', 'C'], rhs: ['E'] },
          { lhs: ['C', 'E'], rhs: ['G', 'H'] },
          { lhs: ['G'], rhs: ['A'] },
        ],
        { lhs: ['A', 'B'], rhs: ['G'] },
      ).entailed,
    ).toBe(true);

    // Topic 3: Closure p.15 & Cardinality order
    const p15Fds = [
      { lhs: ['A', 'B'], rhs: ['C'] },
      { lhs: ['B', 'C'], rhs: ['A', 'D'] },
      { lhs: ['D'], rhs: ['E'] },
      { lhs: ['C', 'F'], rhs: ['B'] },
    ];
    expect(computeClosure(['A', 'B', 'C', 'D', 'E', 'F'], p15Fds, ['A', 'B']).closure).toEqual([
      'A',
      'B',
      'C',
      'D',
      'E',
    ]);
    expect(computeClosure(['A', 'B', 'C', 'D', 'E', 'F'], p15Fds, ['C', 'D']).closure).toEqual([
      'C',
      'D',
      'E',
    ]);

    const cardRes = compareClosureCardinalities(
      ['A', 'B', 'C', 'D', 'E', 'G', 'H'],
      [
        { lhs: ['A'], rhs: ['C'] },
        { lhs: ['B', 'C'], rhs: ['D'] },
        { lhs: ['D'], rhs: ['E'] },
        { lhs: ['A', 'E'], rhs: ['G', 'H'] },
      ],
      [
        { label: 'V1', attributes: ['D'] },
        { label: 'V2', attributes: ['B'] },
        { label: 'V3', attributes: ['A', 'B'] },
        { label: 'V4', attributes: ['A', 'D'] },
      ],
      'desc',
    );
    expect(cardRes.items.map((i) => i.label)).toEqual(['V3', 'V4', 'V1', 'V2']);

    // Topic 4: Minimal key p.19
    expect(
      findMinimalKey(
        ['A', 'B', 'C', 'D', 'E'],
        [
          { lhs: ['A', 'B'], rhs: ['C'] },
          { lhs: ['A', 'C'], rhs: ['B'] },
          { lhs: ['B', 'C'], rhs: ['D', 'E'] },
        ],
      ).key,
    ).toEqual(['A', 'C']);

    // Topic 5: All candidate keys p.23 & isolated H
    expect(
      findAllCandidateKeys(
        ['A', 'B', 'C'],
        [
          { lhs: ['A', 'B'], rhs: ['C'] },
          { lhs: ['C'], rhs: ['A'] },
        ],
      ).keys,
    ).toEqual([
      ['A', 'B'],
      ['B', 'C'],
    ]);
    const isolatedRes = findAllCandidateKeys(
      ['A', 'B', 'C', 'D', 'E', 'H'],
      [
        { lhs: ['A', 'B'], rhs: ['C'] },
        { lhs: ['C'], rhs: ['D'] },
        { lhs: ['D'], rhs: ['B'] },
        { lhs: ['A', 'D'], rhs: ['E'] },
      ],
    );
    expect(isolatedRes.partition.tn).toEqual(['A', 'H']);
    expect(isolatedRes.keys).toEqual([
      ['A', 'B', 'H'],
      ['A', 'C', 'H'],
      ['A', 'D', 'H'],
    ]);

    // Topic 6: Equivalence p.26 & Bài 6 p.53
    expect(
      areFdSetsEquivalent(
        ['A', 'B', 'C', 'D', 'E', 'F'],
        [
          { lhs: ['A', 'B'], rhs: ['C'] },
          { lhs: ['D'], rhs: ['E', 'F'] },
          { lhs: ['C'], rhs: ['B', 'D'] },
        ],
        [
          { lhs: ['A', 'C'], rhs: ['B'] },
          { lhs: ['D'], rhs: ['E', 'F'] },
          { lhs: ['B'], rhs: ['C', 'D'] },
        ],
      ).equivalent,
    ).toBe(false);
    expect(
      areFdSetsEquivalent(
        ['A', 'B', 'C', 'D', 'E'],
        [
          { lhs: ['A'], rhs: ['B', 'C'] },
          { lhs: ['A'], rhs: ['D'] },
          { lhs: ['C', 'D'], rhs: ['E'] },
        ],
        [
          { lhs: ['A'], rhs: ['B', 'C', 'E'] },
          { lhs: ['A'], rhs: ['A', 'B', 'D'] },
          { lhs: ['C', 'D'], rhs: ['E'] },
        ],
      ).equivalent,
    ).toBe(true);

    // Topic 7 & 8: Non-redundant cover & Minimal cover
    expect(
      findNonRedundantCover(
        ['A', 'B', 'C'],
        [
          { lhs: ['A'], rhs: ['B', 'C'] },
          { lhs: ['A', 'B'], rhs: ['C'] },
          { lhs: ['B'], rhs: ['C'] },
        ],
      ).fds,
    ).toEqual([
      { lhs: ['A'], rhs: ['B', 'C'] },
      { lhs: ['B'], rhs: ['C'] },
    ]);

    const p31Fds = [
      { lhs: ['A'], rhs: ['B'] },
      { lhs: ['A', 'B', 'C', 'D'], rhs: ['E'] },
      { lhs: ['E', 'F'], rhs: ['G'] },
      { lhs: ['A', 'C', 'D', 'F'], rhs: ['E', 'G'] },
    ];
    expect(findMinimalCover(['A', 'B', 'C', 'D', 'E', 'F', 'G'], p31Fds).minimalCover).toEqual([
      { lhs: ['A'], rhs: ['B'] },
      { lhs: ['A', 'C', 'D'], rhs: ['E'] },
      { lhs: ['E', 'F'], rhs: ['G'] },
    ]);

    const circFds = [
      { lhs: ['A'], rhs: ['B'] },
      { lhs: ['B'], rhs: ['C'] },
      { lhs: ['C'], rhs: ['A'] },
      { lhs: ['A'], rhs: ['C'] },
      { lhs: ['B'], rhs: ['A'] },
      { lhs: ['C'], rhs: ['B'] },
    ];
    expect(
      validateMinimalCover(
        ['A', 'B', 'C'],
        circFds,
        [
          { lhs: ['A'], rhs: ['B'] },
          { lhs: ['B'], rhs: ['C'] },
          { lhs: ['C'], rhs: ['A'] },
        ],
      ).isMinimalCover,
    ).toBe(true);
    expect(
      validateMinimalCover(
        ['A', 'B', 'C'],
        circFds,
        [
          { lhs: ['A'], rhs: ['C'] },
          { lhs: ['C'], rhs: ['B'] },
          { lhs: ['B'], rhs: ['A'] },
        ],
      ).isMinimalCover,
    ).toBe(true);

    // Topic 10 & 11: Binary lossless & Chase p.36 (rows 1 & 3!) & b-unify custom & Bài 8 lossy
    expect(
      testBinaryLosslessJoin(
        ['A', 'B', 'C', 'D'],
        [
          { lhs: ['A'], rhs: ['C'] },
          { lhs: ['B'], rhs: ['D'] },
        ],
        ['A', 'C'],
        ['A', 'B', 'D'],
      ).isLossless,
    ).toBe(true);

    const chaseSlide = testLosslessJoinChase(
      ['A', 'B', 'C', 'D'],
      [
        { lhs: ['A'], rhs: ['C'] },
        { lhs: ['B'], rhs: ['C'] },
        { lhs: ['C', 'D'], rhs: ['B'] },
        { lhs: ['C'], rhs: ['D'] },
      ],
      [
        ['A', 'B'],
        ['B', 'D'],
        ['A', 'B', 'C'],
        ['B', 'C', 'D'],
      ],
    );
    expect(chaseSlide.isLossless).toBe(true);
    expect(chaseSlide.allARowNumbers1Based).toEqual([1, 3]);

    const chaseCustom = testLosslessJoinChase(
      ['A', 'B', 'C', 'D', 'E'],
      [
        { lhs: ['A'], rhs: ['B'] },
        { lhs: ['B'], rhs: ['E'] },
        { lhs: ['E'], rhs: ['D'] },
        { lhs: ['D'], rhs: ['C'] },
        { lhs: ['C', 'D'], rhs: ['B'] },
      ],
      [
        ['A', 'C'],
        ['A', 'E'],
        ['E', 'D'],
        ['B', 'D'],
      ],
    );
    expect(chaseCustom.isLossless).toBe(true);
    expect(chaseCustom.allARowNumbers1Based).toEqual([1, 2]);
    expect(chaseCustom.steps[0].changes[0]).toMatchObject({
      row1Based: 2,
      colAttribute: 'B',
      from: 'b22',
      to: 'b12',
    });

    // Topic 12 & 13: Projection & Dep preservation
    expect(
      projectFds(
        ['A', 'B', 'C', 'D', 'E', 'G'],
        [
          { lhs: ['A'], rhs: ['B'] },
          { lhs: ['B', 'C'], rhs: ['D'] },
          { lhs: ['D'], rhs: ['E'] },
          { lhs: ['B', 'E'], rhs: ['G'] },
        ],
        ['A', 'C', 'E', 'G'],
      ).minimalBasis,
    ).toEqual([
      { lhs: ['A', 'C'], rhs: ['E'] },
      { lhs: ['A', 'E'], rhs: ['G'] },
    ]);

    expect(
      testDependencyPreservation(
        ['A', 'B', 'C'],
        [
          { lhs: ['A', 'B'], rhs: ['C'] },
          { lhs: ['C'], rhs: ['B'] },
        ],
        [
          ['A', 'C'],
          ['B', 'C'],
        ],
      ).isPreserving,
    ).toBe(false);

    // Topic 15, 16, 17: Normal Forms (1NF, 2NF, 3NF, BCNF)
    expect(
      evaluateNormalForms(
        ['A', 'B', 'C', 'D'],
        [
          { lhs: ['A', 'B'], rhs: ['C', 'D'] },
          { lhs: ['B'], rhs: ['C'] },
        ],
      ).highestNf,
    ).toBe('1NF');
    expect(
      evaluateNormalForms(
        ['A', 'B', 'C', 'D'],
        [
          { lhs: ['A', 'B'], rhs: ['C'] },
          { lhs: ['C'], rhs: ['D'] },
          { lhs: ['A', 'B'], rhs: ['D'] },
        ],
      ).highestNf,
    ).toBe('2NF');
    expect(
      evaluateNormalForms(
        ['A', 'B', 'C'],
        [
          { lhs: ['A', 'B'], rhs: ['C'] },
          { lhs: ['C'], rhs: ['B'] },
        ],
      ).highestNf,
    ).toBe('3NF');

    // Topic 18 & 19: 3NF Synthesis & BCNF Decomposition
    const synthB12 = synthesize3NF(
      ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'],
      [
        { lhs: ['A', 'B'], rhs: ['C', 'D', 'E'] },
        { lhs: ['C', 'D'], rhs: ['E'] },
        { lhs: ['A', 'B', 'C'], rhs: ['F', 'G'] },
      ],
    );
    expect(synthB12.isLossless).toBe(true);
    expect(synthB12.isDepPreserving).toBe(true);
    expect(synthB12.schemas).toEqual([
      ['A', 'B', 'C', 'D', 'F', 'G'],
      ['C', 'D', 'E'],
      ['A', 'B', 'H'],
    ]);

    const bcnfEx1 = decomposeToBCNF(
      ['A', 'B', 'C'],
      [
        { lhs: ['A', 'B'], rhs: ['C'] },
        { lhs: ['C'], rhs: ['B'] },
      ],
    );
    expect(bcnfEx1.isLossless).toBe(true);
    expect(bcnfEx1.isDepPreserving).toBe(false);
    expect(bcnfEx1.allSubSchemasSatisfyTargetNf).toBe(true);
  });
});
