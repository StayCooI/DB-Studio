import { describe, expect, it } from 'vitest';
import katex from 'katex';
import auditManifest from '@data/questions/ch4/audit-manifest.json';
import { KNOWLEDGE_ARTICLES, KNOWLEDGE_BY_ID } from '@/data/knowledgeLibrary';
import {
  CH4_ALL_QUESTIONS,
  CH4_BATCHES,
  CH4_BY_ID,
  CH4_EXAM_MANIFESTS,
  CH4_QUESTION_INDEX,
  CH4_VERIFIED_QUESTIONS,
  getQuestionsByExamManifest,
} from '@/data/questionBank';
import {
  areFdSetsEquivalent,
  compareClosureCardinalities,
  computeClosure,
  evaluateNormalForms,
  findAllCandidateKeys,
  findMinimalCover,
  gradeFdQuestion,
  isCandidateKey,
  testBinaryLosslessJoin,
  testDependencyPreservation,
  testLosslessJoinChase,
  validateDecomposition,
  validateMinimalCover,
  validateNonRedundantCover,
  validateProjectionAnswer,
} from '@/engine/fd';
import type { FdQuestion } from '@/engine/fd/types';
import {
  applyDraftCheckResult,
  gradeDemoQuestion,
  updateDraftAnswerInput,
} from '@/lib/demoGrader';
import type { QuestionDraft, SourceAuditEntry } from '@/types/spec';

function assertAllMathRendersCleanly(text: string, context: string) {
  const regex = /(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$)/g;
  for (const match of text.matchAll(regex)) {
    const token = match[0];
    const displayMode = token.startsWith('$$');
    const latex = displayMode ? token.slice(2, -2).trim() : token.slice(1, -1).trim();
    expect(
      () => katex.renderToString(latex, { displayMode, throwOnError: true, strict: false }),
      `${context}: ${latex}`,
    ).not.toThrow();
  }
}

describe('Phase 2.3 Chapter 4 Question Bank Integrity & Verification', () => {
  it('matches index.json batch counts and has globally unique stable IDs', () => {
    expect(CH4_QUESTION_INDEX.schemaVersion).toBe(1);
    expect(CH4_QUESTION_INDEX.chapterId).toBe('ch4');

    const seenIds = new Set<string>();
    let totalFromIndex = 0;

    for (const batchMeta of CH4_QUESTION_INDEX.batches) {
      const batch = CH4_BATCHES[batchMeta.batchId];
      expect(batch, `Missing batch ${batchMeta.batchId}`).toBeDefined();
      expect(batch).toHaveLength(batchMeta.questionCount);
      totalFromIndex += batchMeta.questionCount;

      const verifiedCount = batch.filter((q) => q.verification.status === 'verified').length;
      const pendingCount = batch.filter((q) => q.verification.status === 'pending').length;
      const rejectedCount = batch.filter((q) => q.verification.status === 'rejected').length;
      expect(verifiedCount).toBe(batchMeta.verifiedCount);
      expect(pendingCount).toBe(batchMeta.pendingCount);
      expect(rejectedCount).toBe(batchMeta.rejectedCount);

      for (const q of batch) {
        expect(seenIds.has(q.id), `Duplicate question id ${q.id}`).toBe(false);
        seenIds.add(q.id);
      }
    }

    expect(CH4_ALL_QUESTIONS).toHaveLength(totalFromIndex);
    // Priority A: 8 (p4) + 8 (p5) + 4 (2021.2 p8) = 20 sub-requirements (19 parent questions)
    expect(CH4_BATCHES['khang-gk2-p04']).toHaveLength(8);
    expect(CH4_BATCHES['khang-gk2-p05']).toHaveLength(8);
    expect(CH4_BATCHES['khang-gk2-2021-2']).toHaveLength(4);
  });

  it('never publishes pending or rejected questions in official bank or exam manifests', () => {
    for (const q of CH4_VERIFIED_QUESTIONS) {
      expect(q.verification.status).toBe('verified');
      expect(CH4_BY_ID[q.id]).toBeDefined();
    }

    for (const manifest of CH4_EXAM_MANIFESTS) {
      const resolved = getQuestionsByExamManifest(manifest.examId);
      expect(resolved.length).toBe(manifest.orderedQuestionIds.length);
      for (const q of resolved) {
        expect(q.verification.status).toBe('verified');
      }
    }
  });

  it('validates exam manifest grouping, provenance integrity, and no fabricated metadata', () => {
    expect(CH4_EXAM_MANIFESTS.length).toBe(CH4_QUESTION_INDEX.examManifests.length);

    for (const manifest of CH4_EXAM_MANIFESTS) {
      expect(manifest.schemaVersion).toBe(1);
      const groupedSubIds: string[] = [];
      for (const grp of manifest.grouping) {
        expect(grp.subQuestionIds.length).toBeGreaterThan(0);
        for (const subId of grp.subQuestionIds) {
          expect(CH4_BY_ID[subId], `Missing grouped subQuestion ${subId}`).toBeDefined();
          groupedSubIds.push(subId);
        }
      }
      expect(groupedSubIds).toEqual(manifest.orderedQuestionIds);
    }

    // Khang GK2 2021.2 specific grouping: C1 (5pt, 2 sub-items, no fabricated split), C2 (4pt), C3 (null pt)
    const m2021 = CH4_EXAM_MANIFESTS.find((m) => m.examId === 'exam-khang-gk2-2021-2')!;
    expect(m2021.source.year).toBe('2021.2');
    expect(m2021.grouping).toHaveLength(3);
    expect(m2021.grouping[0].officialPoints).toBe(5);
    expect(m2021.grouping[0].subQuestionIds).toEqual([
      'ch4-khang-2021-2-q1a',
      'ch4-khang-2021-2-q1b',
    ]);
    expect(m2021.grouping[1].officialPoints).toBe(4);
    expect(m2021.grouping[2].officialPoints).toBeNull();
    expect(CH4_BY_ID['ch4-khang-2021-2-q1a'].officialPoints).toBeNull();
    expect(CH4_BY_ID['ch4-khang-2021-2-q1b'].officialPoints).toBeNull();

    // Khang p4 and p5 have null year/shift/points
    for (const id of [...getQuestionsByExamManifest('exam-khang-gk2-p04'), ...getQuestionsByExamManifest('exam-khang-gk2-p05')]) {
      expect(id.source.year).toBeNull();
      expect(id.source.shift).toBeNull();
      expect(id.officialPoints).toBeNull();
      expect(id.source.isSynthetic).toBe(false);
    }

    // Source metadata checks across every question
    for (const q of CH4_ALL_QUESTIONS) {
      expect(q.schemaVersion).toBe(1);
      expect(q.chapterId).toBe('ch4');
      if (q.source.isSynthetic) {
        expect(q.source.exam).toBeNull();
        expect(q.source.year).toBeNull();
        expect(q.source.shift).toBeNull();
        expect(q.source.questionNumber).toBeNull();
        expect(q.source.materialId).toBeNull();
        expect(q.source.page).toBeNull();
        expect(q.source.derivedFrom).toBeTruthy();
        expect(CH4_BY_ID[q.source.derivedFrom!], `Invalid derivedFrom ${q.source.derivedFrom}`).toBeDefined();
      } else {
        expect(q.source.materialId).toBeTruthy();
        expect(typeof q.source.page).toBe('number');
        expect(q.source.questionNumber).toBeTruthy();
      }
    }
  });

  it('keeps bidirectional knowledge links strictly valid and symmetric', () => {
    for (const q of CH4_VERIFIED_QUESTIONS) {
      expect(q.relatedKnowledgeIds.length).toBeGreaterThan(0);
      for (const kid of q.relatedKnowledgeIds) {
        const article = KNOWLEDGE_BY_ID[kid];
        expect(article, `Broken relatedKnowledgeId ${kid} on ${q.id}`).toBeDefined();
        expect(
          article.relatedQuestionIds.includes(q.id),
          `Missing reverse link ${q.id} in ${kid}.relatedQuestionIds`,
        ).toBe(true);
      }
    }

    for (const article of KNOWLEDGE_ARTICLES) {
      expect(article.relatedQuestionIds.length).toBeGreaterThan(0);
      for (const qid of article.relatedQuestionIds) {
        const q = CH4_BY_ID[qid];
        expect(q, `Broken relatedQuestionId ${qid} in ${article.id}`).toBeDefined();
        expect(
          q.relatedKnowledgeIds.includes(article.id),
          `Missing forward link ${article.id} in ${qid}.relatedKnowledgeIds`,
        ).toBe(true);
      }
    }
  });

  it('validates audit-manifest.json covers every question cleanly', () => {
    const entries = auditManifest as SourceAuditEntry[];
    expect(entries).toHaveLength(CH4_ALL_QUESTIONS.length);
    const byId = new Map(entries.map((e) => [e.questionId, e]));
    for (const q of CH4_ALL_QUESTIONS) {
      const e = byId.get(q.id);
      expect(e, `Missing audit entry for ${q.id}`).toBeDefined();
      expect(e!.materialId).toBe(q.source.materialId);
      expect(e!.page).toBe(q.source.page);
      expect(e!.originalQuestionNumber).toBe(q.source.questionNumber);
      expect(e!.verificationStatus).toBe(q.verification.status);
    }
  });

  it('verifies every question answer mathematically using FD Engine', () => {
    for (const q of CH4_VERIFIED_QUESTIONS) {
      switch (q.type) {
        case 'attribute_closure': {
          const res = computeClosure(q.relation.attributes, q.relation.fds, q.targetSet);
          expect([...res.closure].sort(), q.id).toEqual([...q.answer.closure].sort());
          break;
        }
        case 'closure_cardinality_order': {
          const res = compareClosureCardinalities(q.relation.attributes, q.relation.fds, q.sets, q.order);
          expect(res.items.map((i) => i.label), q.id).toEqual(q.answer.orderedLabels);
          for (const item of res.items) {
            expect(item.cardinality, `${q.id}:${item.label}`).toBe(q.answer.cardinalities[item.label]);
          }
          break;
        }
        case 'candidate_key': {
          const all = findAllCandidateKeys(q.relation.attributes, q.relation.fds);
          const allSigs = all.keys.map((k) => [...k].sort().join('+')).sort();
          const ansSigs = q.answer.validKeys.map((k) => [...k].sort().join('+')).sort();
          expect(allSigs, q.id).toEqual(ansSigs);
          expect(isCandidateKey(q.relation.attributes, q.relation.fds, q.answer.sampleMinimalKey), q.id).toBe(true);
          break;
        }
        case 'candidate_keys': {
          const all = findAllCandidateKeys(q.relation.attributes, q.relation.fds);
          const allSigs = all.keys.map((k) => [...k].sort().join('+')).sort();
          const ansSigs = q.answer.keys.map((k) => [...k].sort().join('+')).sort();
          expect(allSigs, q.id).toEqual(ansSigs);
          if (q.answer.tn) expect([...all.partition.tn].sort()).toEqual([...q.answer.tn].sort());
          if (q.answer.td) expect([...all.partition.td].sort()).toEqual([...q.answer.td].sort());
          if (q.answer.tg) expect([...all.partition.tg].sort()).toEqual([...q.answer.tg].sort());
          break;
        }
        case 'fd_equivalence': {
          const res = areFdSetsEquivalent(q.attributes, q.fdsA, q.fdsB);
          expect(res.equivalent, q.id).toBe(q.answer.equivalent);
          break;
        }
        case 'minimal_cover': {
          for (const ex of q.answer.canonicalExamples) {
            if (q.coverVariant === 'non_redundant') {
              expect(validateNonRedundantCover(q.attributes, q.fds, ex).isValid, q.id).toBe(true);
            } else {
              expect(validateMinimalCover(q.attributes, q.fds, ex).isMinimalCover, q.id).toBe(true);
            }
          }
          break;
        }
        case 'fd_projection': {
          const mode = q.projectionMode ?? 'equivalent';
          const val = validateProjectionAnswer(
            q.relation.attributes,
            q.relation.fds,
            q.subSchema,
            q.answer.projectedFds,
            mode,
          );
          expect(val.isValid, q.id).toBe(true);
          break;
        }
        case 'normal_form': {
          const nf = evaluateNormalForms(q.relation.attributes, q.relation.fds, {
            declaredPrimaryKey: q.declaredPrimaryKey,
            assumed1NF: q.assumed1NF ?? true,
          });
          expect(nf.highestNf, q.id).toBe(q.answer.highestNf);
          const engineKeys = nf.candidateKeys.map((k) => [...k].sort().join('+')).sort();
          const ansKeys = q.answer.candidateKeys.map((k) => [...k].sort().join('+')).sort();
          expect(engineKeys, q.id).toEqual(ansKeys);
          break;
        }
        case 'lossless_join': {
          if (q.method === 'binary_theorem') {
            const bin = testBinaryLosslessJoin(
              q.relation.attributes,
              q.relation.fds,
              q.decomposition[0],
              q.decomposition[1],
            );
            expect(bin.isLossless, q.id).toBe(q.answer.isLossless);
          } else {
            const chase = testLosslessJoinChase(q.relation.attributes, q.relation.fds, q.decomposition);
            expect(chase.isLossless, q.id).toBe(q.answer.isLossless);
            if (q.answer.allARowNumbers1Based) {
              expect(chase.allARowNumbers1Based, q.id).toEqual(q.answer.allARowNumbers1Based);
            }
          }
          break;
        }
        case 'dependency_preservation': {
          const dep = testDependencyPreservation(q.relation.attributes, q.relation.fds, q.decomposition);
          expect(dep.isPreserving, q.id).toBe(q.answer.isPreserving);
          break;
        }
        case 'decomposition': {
          const val = validateDecomposition(
            q.relation.attributes,
            q.relation.fds,
            q.answer.sampleSchemas,
            {
              targetNf: q.targetNf,
              requireLossless: q.requireLossless,
              requireDepPreserving: q.requireDepPreserving,
            },
          );
          expect(val.isValid, q.id).toBe(true);
          break;
        }
        case 'worked_solution': {
          const autoItem = q.rubric.find((r) => r.autoCheckType === 'minimal_cover');
          if (autoItem && q.attributes && q.fds) {
            const fc = findMinimalCover(q.attributes, q.fds).minimalCover;
            const formatted = fc.map((f) => `${f.lhs.join('')} -> ${f.rhs.join('')}`).join('\n');
            const graded = gradeFdQuestion(q as FdQuestion, formatted, {
              structuredFinalAnswer: formatted,
            });
            expect(graded.criteria.find((c) => c.id === autoItem.id)?.passed, q.id).toBe(true);
          }
          break;
        }
        case 'single_choice': {
          expect(q.options.some((o) => o.id === q.answer.correctOptionId), q.id).toBe(true);
          if (q.id === 'ch4-khang-2021-2-q3' && q.relation) {
            const decomp = [['A', 'B', 'C'], ['C', 'E'], ['D', 'E']];
            expect(testLosslessJoinChase(q.relation.attributes, q.relation.fds, decomp).isLossless).toBe(true);
            expect(testDependencyPreservation(q.relation.attributes, q.relation.fds, decomp).isPreserving).toBe(true);
          }
          break;
        }
      }
    }
  });

  it('prevents Level 1 hints from leaking final answers and renders all KaTeX cleanly', () => {
    for (const q of CH4_VERIFIED_QUESTIONS) {
      assertAllMathRendersCleanly(q.prompt, `${q.id}:prompt`);
      assertAllMathRendersCleanly(q.hints.level1, `${q.id}:level1`);
      assertAllMathRendersCleanly(q.hints.level2, `${q.id}:level2`);
      assertAllMathRendersCleanly(q.hints.solution, `${q.id}:solution`);
      if (q.type === 'single_choice' || q.type === 'multiple_choice') {
        for (const opt of q.options) {
          assertAllMathRendersCleanly(opt.text, `${q.id}:${opt.id}`);
        }
      }

      const l1 = q.hints.level1;
      if (q.type === 'closure_cardinality_order') {
        expect(l1.includes(q.answer.orderedLabels.join(', '))).toBe(false);
        expect(l1.includes(q.answer.orderedLabels.join('>'))).toBe(false);
      }
      if (q.type === 'single_choice') {
        expect(/\bĐáp án (đúng )?là [A-D]\b/i.test(l1)).toBe(false);
      }
      if (q.type === 'lossless_join' && q.answer.allARowNumbers1Based?.length) {
        for (const r of q.answer.allARowNumbers1Based) {
          expect(new RegExp(`hàng\\s*(số\\s*)?${r}\\s*toàn\\s*a`, 'i').test(l1)).toBe(false);
        }
      }
    }
  });

  it('accepts multiple valid answers for minimal_cover, candidate_key, and fd_projection', () => {
    const qFc = CH4_BY_ID['ch4-syn-fc-exam'];
    expect(gradeDemoQuestion(qFc, 'A->B\nB->A\nB->C\nB->D\nCD->E').status).toBe('correct');
    expect(gradeDemoQuestion(qFc, 'A->B\nB->A\nA->C\nB->D\nCD->E').status).toBe('correct');

    const qKey = CH4_BY_ID['ch4-syn-key-single'];
    expect(gradeDemoQuestion(qKey, 'AC').status).toBe('correct');
    expect(gradeDemoQuestion(qKey, 'AG').status).toBe('correct');
    expect(gradeDemoQuestion(qKey, 'ABD').status).toBe('correct');

    const qProj = CH4_BY_ID['ch4-khang-p5-q7'];
    expect(gradeDemoQuestion(qProj, 'A -> E\nA -> H').status).toBe('correct');
    expect(gradeDemoQuestion(qProj, 'A -> EH').status).toBe('correct');
  });

  it('invalidates stale grading feedback when editing answerInput (regression test for Phase 2.2 Screenshot 07)', () => {
    const q = CH4_BY_ID['ch4-khang-p4-q1']; // (BD)+ = BDG
    let draft: QuestionDraft = {
      questionId: q.id,
      answerInput: 'B, D, G',
      scratchpad: '',
      revealedHintLevel: 0,
      collapsedHints: { 1: false, 2: false, 3: false },
      bookmarked: false,
      updatedAt: 1000,
    };

    const firstRes = gradeDemoQuestion(q, draft.answerInput);
    expect(firstRes.status).toBe('correct');
    draft = applyDraftCheckResult(draft, draft.answerInput, firstRes, 1100);
    expect(draft.lastCheckStatus).toBe('correct');
    expect(draft.lastCheckMessage).toContain('B, D, G');

    // User edits answerInput to an incomplete/wrong value
    draft = updateDraftAnswerInput(draft, 'B, D', 1200);
    expect(draft.answerInput).toBe('B, D');
    expect(draft.lastCheckStatus).toBeUndefined();
    expect(draft.lastCheckMessage).toBeUndefined();
    expect(draft.previousCheck?.answerInput).toBe('B, D, G');
    expect(draft.previousCheck?.status).toBe('correct');

    // Re-checking grades the current input accurately as incorrect
    const secondRes = gradeDemoQuestion(q, draft.answerInput);
    expect(secondRes.status).toBe('incorrect');
    draft = applyDraftCheckResult(draft, draft.answerInput, secondRes, 1300);
    expect(draft.lastCheckStatus).toBe('incorrect');
  });

  it('verifies updated Chase p.36 discrepancy wording in knowledge library', () => {
    const chase = KNOWLEDGE_BY_ID['k-ch4-chase'];
    const note = chase.discrepancyNotes?.[0];
    expect(note).toBeDefined();
    expect(note!.slidePage).toBe(36);
    expect(note!.verifiedTruth).toContain('Kết luận bảo toàn thông tin của slide là đúng');
    expect(note!.verifiedTruth).toContain('HÀNG 1');
    expect(note!.verifiedTruth).toContain('HÀNG 3');
  });
});
