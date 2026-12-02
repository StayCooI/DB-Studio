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
  gradeFdQuestion,
  isCandidateKey,
  isFdEntailed,
  parseFdListInput,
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

  it('validates audit-manifest.json covers every question cleanly with honest coverage flags', () => {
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
      expect(e!.schemaValidated).toBe(true);
      expect(e!.mathematicalAnswerVerified).toBe(true);
      expect(e!.solutionStepsManuallyVerified).toBe(true);
      expect(['full', 'partial_final_only', 'none']).toContain(e!.autoGradingSupported);
      expect(e!.manualReviewRequired).toBe(e!.autoGradingSupported !== 'full');
    }
  });

  it('verifies every question answer mathematically using FD Engine with zero silent skips', () => {
    const mathematicallyCheckedIds = new Set<string>();

    for (const q of CH4_VERIFIED_QUESTIONS) {
      switch (q.type) {
        case 'attribute_closure': {
          const res = computeClosure(q.relation.attributes, q.relation.fds, q.targetSet);
          expect([...res.closure].sort(), q.id).toEqual([...q.answer.closure].sort());
          mathematicallyCheckedIds.add(q.id);
          break;
        }
        case 'closure_cardinality_order': {
          const res = compareClosureCardinalities(q.relation.attributes, q.relation.fds, q.sets, q.order);
          expect(res.items.map((i) => i.label), q.id).toEqual(q.answer.orderedLabels);
          for (const item of res.items) {
            expect(item.cardinality, `${q.id}:${item.label}`).toBe(q.answer.cardinalities[item.label]);
          }
          mathematicallyCheckedIds.add(q.id);
          break;
        }
        case 'candidate_key': {
          const all = findAllCandidateKeys(q.relation.attributes, q.relation.fds);
          const allSigs = all.keys.map((k) => [...k].sort().join('+')).sort();
          const ansSigs = q.answer.validKeys.map((k) => [...k].sort().join('+')).sort();
          expect(allSigs, q.id).toEqual(ansSigs);
          expect(isCandidateKey(q.relation.attributes, q.relation.fds, q.answer.sampleMinimalKey), q.id).toBe(true);
          mathematicallyCheckedIds.add(q.id);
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
          mathematicallyCheckedIds.add(q.id);
          break;
        }
        case 'fd_equivalence': {
          const res = areFdSetsEquivalent(q.attributes, q.fdsA, q.fdsB);
          expect(res.equivalent, q.id).toBe(q.answer.equivalent);
          mathematicallyCheckedIds.add(q.id);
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
          mathematicallyCheckedIds.add(q.id);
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
          mathematicallyCheckedIds.add(q.id);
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
          mathematicallyCheckedIds.add(q.id);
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
          mathematicallyCheckedIds.add(q.id);
          break;
        }
        case 'dependency_preservation': {
          const dep = testDependencyPreservation(q.relation.attributes, q.relation.fds, q.decomposition);
          expect(dep.isPreserving, q.id).toBe(q.answer.isPreserving);
          mathematicallyCheckedIds.add(q.id);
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
          mathematicallyCheckedIds.add(q.id);
          break;
        }
        case 'worked_solution': {
          if (q.id === 'ch4-khang-p4-q8' || q.id === 'ch4-khang-p5-q8') {
            // Verify the STORED finalSummary (not freshly generated engine output)
            const braceMatch = q.answer.finalSummary.match(/\{([^}]+)\}/);
            expect(braceMatch, q.id).toBeTruthy();
            const storedText = braceMatch![1].replace(/,\s*/g, '\n');
            const parsedStored = parseFdListInput(storedText, q.attributes!);
            expect(parsedStored.ok, q.id).toBe(true);
            if (parsedStored.ok) {
              expect(
                validateMinimalCover(q.attributes!, q.fds!, parsedStored.value).isMinimalCover,
                q.id,
              ).toBe(true);
              const graded = gradeFdQuestion(q as FdQuestion, storedText, {
                structuredFinalAnswer: storedText,
              });
              expect(graded.status).toBe('manual_review');
              expect(graded.criteria.find((c) => c.id === 'final-minimal-cover')?.passed, q.id).toBe(true);
            }
            mathematicallyCheckedIds.add(q.id);
          } else if (q.id === 'ch4-slide-c4-b3' && q.relation) {
            expect(
              isFdEntailed(q.relation.attributes, q.relation.fds, { lhs: ['a', 'b'], rhs: ['e'] }).entailed,
            ).toBe(true);
            expect(
              isFdEntailed(q.relation.attributes, q.relation.fds, { lhs: ['a', 'b'], rhs: ['g'] }).entailed,
            ).toBe(true);
            const closure = computeClosure(q.relation.attributes, q.relation.fds, ['a', 'b']).closure;
            expect([...closure].sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'g', 'h']);
            const graded = gradeFdQuestion(q as FdQuestion, 'a, b, c, d, e, g, h');
            expect(graded.status).toBe('manual_review');
            expect(graded.criteria.find((c) => c.id === 'b3-closure-check')?.passed).toBe(true);
            mathematicallyCheckedIds.add(q.id);
          } else if (q.id === 'ch4-slide-c4-b10b' && q.relation) {
            const sampleSchemas = [
              ['student', 'name', 'birthday', 'advisor'],
              ['birthday', 'age'],
              ['advisor', 'department'],
              ['student', 'semester', 'course', 'grade'],
            ];
            expect(
              testLosslessJoinChase(q.relation.attributes, q.relation.fds, sampleSchemas).isLossless,
            ).toBe(true);
            expect(
              validateDecomposition(q.relation.attributes, q.relation.fds, sampleSchemas, {
                targetNf: '3NF',
                requireLossless: true,
                requireDepPreserving: true,
              }).isValid,
            ).toBe(true);
            mathematicallyCheckedIds.add(q.id);
          } else if (q.id === 'ch4-trinh-20232-q2' && q.relation) {
            const sampleFds = parseFdListInput(
              'AC -> D\nAC -> BD\nAC -> BCD\nAC -> ABCD\nABC -> CD\nABC -> D\nAC -> AB\nAC -> AD',
              q.relation.attributes,
            );
            expect(sampleFds.ok).toBe(true);
            if (sampleFds.ok) {
              for (const fd of sampleFds.value) {
                expect(
                  isFdEntailed(q.relation.attributes, q.relation.fds, fd).entailed,
                  `${q.id}:${fd.lhs.join('')}->${fd.rhs.join('')}`,
                ).toBe(true);
              }
            }
            mathematicallyCheckedIds.add(q.id);
          } else if (q.id === 'ch4-trinh-2025-teste-q2b' && q.relation) {
            const sampleFds = parseFdListInput(
              'A -> B\nC -> D\nA -> D\nA -> E\nE -> C\nE -> D',
              q.relation.attributes,
            );
            expect(sampleFds.ok).toBe(true);
            if (sampleFds.ok) {
              for (const fd of sampleFds.value) {
                const isTrivial = fd.rhs.every((a) => fd.lhs.includes(a));
                expect(isTrivial).toBe(false);
                expect(
                  isFdEntailed(q.relation.attributes, q.relation.fds, fd).entailed,
                  `${q.id}:${fd.lhs.join('')}->${fd.rhs.join('')}`,
                ).toBe(true);
              }
            }
            mathematicallyCheckedIds.add(q.id);
          } else if (q.id === 'ch4-trinh-2025-teste-q3c' && q.relation) {
            const refDecomp = q.context?.referenceDecomposition as string[][];
            expect(Array.isArray(refDecomp)).toBe(true);
            expect(testLosslessJoinChase(q.relation.attributes, q.relation.fds, refDecomp).isLossless).toBe(true);
            expect(testDependencyPreservation(q.relation.attributes, q.relation.fds, refDecomp).isPreserving).toBe(true);
            expect(gradeFdQuestion(q as FdQuestion, 'Bảo toàn thông tin và bảo toàn PTH').status).toBe('manual_review');
            mathematicallyCheckedIds.add(q.id);
          }
          break;
        }
        case 'single_choice': {
          const correctOpt = q.options.find((o) => o.id === q.answer.correctOptionId);
          expect(correctOpt, q.id).toBeDefined();
          if (q.id === 'ch4-khang-2021-2-q3' && q.relation) {
            const decomp = [['A', 'B', 'C'], ['C', 'E'], ['D', 'E']];
            expect(testLosslessJoinChase(q.relation.attributes, q.relation.fds, decomp).isLossless).toBe(true);
            expect(testDependencyPreservation(q.relation.attributes, q.relation.fds, decomp).isPreserving).toBe(true);
            expect(q.answer.correctOptionId).toBe('opt-d');
            mathematicallyCheckedIds.add(q.id);
          } else if (q.id === 'ch4-slide-c4-b5b' && q.relation) {
            expect(
              isFdEntailed(q.relation.attributes, q.relation.fds, { lhs: ['B', 'G'], rhs: ['C'] }).entailed,
            ).toBe(true);
            expect(q.answer.correctOptionId).toBe('opt-yes');
            mathematicallyCheckedIds.add(q.id);
          } else if (q.id === 'ch4-syn-mcq-preserve' && q.relation) {
            const decomp = [['A', 'C'], ['B', 'C']];
            expect(
              testBinaryLosslessJoin(q.relation.attributes, q.relation.fds, decomp[0], decomp[1]).isLossless,
            ).toBe(true);
            expect(testDependencyPreservation(q.relation.attributes, q.relation.fds, decomp).isPreserving).toBe(false);
            expect(q.answer.correctOptionId).toBe('opt-b');
            mathematicallyCheckedIds.add(q.id);
          } else if (q.id === 'ch4-moodle-ck-2020-q5' && q.relation) {
            const nf = evaluateNormalForms(q.relation.attributes, q.relation.fds);
            expect(nf.highestNf).toBe('2NF');
            expect(q.answer.correctOptionId).toBe('opt-c');
            mathematicallyCheckedIds.add(q.id);
          } else if (q.id === 'ch4-moodle-ck-2020-q17' && q.relation) {
            const closure = computeClosure(q.relation.attributes, q.relation.fds, ['A', 'D']).closure;
            expect([...closure].sort()).toEqual(['A', 'C', 'D', 'E']);
            expect(q.answer.correctOptionId).toBe('opt-c');
            mathematicallyCheckedIds.add(q.id);
          }
          break;
        }
      }
    }

    expect(mathematicallyCheckedIds.size).toBe(CH4_VERIFIED_QUESTIONS.length);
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

  it('Phase 2.3.1 regression: preserves Trinh Test E Q2.1, Q3.1, Q3.2, Q3.3 requirements without leaking Q3.2 answer', () => {
    const q2a = CH4_BY_ID['ch4-trinh-2025-teste-q2a'];
    expect(q2a.prompt).toContain('trình bày từng bước');
    expect(q2a.manualReviewNote).toBeTruthy();
    expect(q2a.rubric?.length).toBeGreaterThanOrEqual(2);
    expect(gradeDemoQuestion(q2a, 'A, B, C, D, E').status).toBe('correct');

    const q3a = CH4_BY_ID['ch4-trinh-2025-teste-q3a'];
    expect(q3a.prompt).toContain('giải thích rõ lập luận');
    expect(q3a.manualReviewNote).toBeTruthy();
    expect(gradeDemoQuestion(q3a, 'AB').status).toBe('correct');

    const q3b = CH4_BY_ID['ch4-trinh-2025-teste-q3b'];
    expect(q3b.prompt).toContain('khóa chính');
    expect(q3b.prompt).toContain('khóa ngoại');
    expect(q3b.manualReviewNote).toContain('manual review');
    expect(q3b.rubric?.some((r) => r.id === 'tr-2025-q3b-pk')).toBe(true);
    expect(q3b.rubric?.some((r) => r.id === 'tr-2025-q3b-fk')).toBe(true);
    for (const item of q3b.rubric ?? []) {
      expect(item.description).not.toContain('EFG');
      expect(item.description).not.toContain('R_7');
    }
    expect(q3b.hints.solution).toContain('R_5.E');
    expect(gradeDemoQuestion(q3b, 'AD; DE; BC; CF; EFG; GH; AB').status).toBe('correct');

    const q3c = CH4_BY_ID['ch4-trinh-2025-teste-q3c'];
    expect(q3c.prompt).toContain('Question 3.2');
    expect(q3c.prompt).toContain('bảo toàn tập phụ thuộc hàm');
    expect(q3c.prompt).toContain('không mất mát thông tin');
    // Must NOT leak Q3.2 decomposition in prompt, rubric, level1, level2, or context.decomposition
    for (const visibleText of [
      q3c.prompt,
      q3c.hints.level1,
      q3c.hints.level2,
      ...(q3c.type === 'worked_solution' ? q3c.rubric.map((r) => r.description) : []),
    ]) {
      expect(visibleText).not.toContain('EFG');
      expect(visibleText).not.toContain('R_7(AB)');
      expect(visibleText).not.toContain('AD, DE');
    }
    if (q3c.type === 'worked_solution') {
      expect(q3c.context?.decomposition).toBeUndefined();
      expect(q3c.context?.dependsOnQuestionId).toBe('ch4-trinh-2025-teste-q3b');
      expect(q3c.hints.solution).toContain('EFG');
    }
    expect(gradeDemoQuestion(q3c, 'Bảo toàn thông tin và bảo toàn PTH').status).toBe('manual_review');
  });

  it('Phase 2.3.1 regression: validates Armstrong axiom vs derived rule accuracy in ch4-trinh-20232-q2', () => {
    const q2 = CH4_BY_ID['ch4-trinh-20232-q2'];
    expect(q2.type).toBe('worked_solution');
    if (q2.type === 'worked_solution') {
      const joined = [...q2.answer.referenceSteps, q2.hints.solution].join('\n');
      expect(joined).toContain('ABC -> CD');
      expect(joined).toContain('Phân rã');
      expect(joined).toContain('ABC -> D');
      expect(joined).toContain('AC -> AB');
      expect(joined).toContain('AC -> AD');
      expect(joined).toContain('tiên đề');
      expect(joined).toContain('luật dẫn xuất');
    }
  });

  it('Phase 2.4.2 regression: verifies 91 GK2 questions (81 baseline + 10 supplementary) and clean cohort metadata', () => {
    expect(CH4_ALL_QUESTIONS).toHaveLength(91);
    expect(CH4_VERIFIED_QUESTIONS).toHaveLength(91);
    const supplementary = CH4_BATCHES['supplementary-exams-ch4'];
    expect(supplementary).toHaveLength(10);
    for (const q of supplementary) {
      expect(q.verification.status).toBe('verified');
      expect(CH4_BY_ID[q.id]).toBeDefined();
      // Never fabricate exam year from student cohort like K53/K55/K56
      if (q.source.year) {
        expect(q.source.year).not.toMatch(/^K\d+$/i);
      }
    }
    expect(getQuestionsByExamManifest('supplementary-ch4-exams')).toHaveLength(10);
  });
});
