import fs from 'node:fs';
import path from 'node:path';
import katex from 'katex';
import { describe, expect, it } from 'vitest';
import {
  FINAL_SHARED_CONTEXTS,
  FINAL_SHARED_CONTEXTS_BY_ID,
  FINAL_SUPPLEMENT_QUESTIONS,
  FINAL_THEORY_BATCHES,
  FINAL_THEORY_BY_ID,
  FINAL_THEORY_VERIFIED_QUESTIONS,
  FINAL_VARIANT_QUESTIONS,
  LEGACY_ARCHIVED_FINAL_QUESTIONS,
  REAL_FINAL_EXAM_MANIFESTS,
  REAL_FINAL_EXAM_QUESTIONS,
} from '@/data/finalTheoryBank';
import {
  LEGACY_FINAL_MAPPINGS,
  resolveLegacyFinalQuestionId,
} from '@/data/legacyFinalMappings';
import { VISUAL_ASSETS_BY_ID, VISUAL_ASSETS_LIST } from '@/data/visualAssets';
import { CH4_ALL_QUESTIONS } from '@/data/questionBank';
import { ALL_VERIFIED_SQL_QUESTIONS } from '@/lib/sqlExamSets';
import {
  computeClosure,
  evaluateNormalForms,
  findAllCandidateKeys,
  findMinimalCover,
  projectFds,
  synthesize3NF,
  testLosslessJoinChase,
} from '@/engine/fd';
import type { FinalTheoryQuestion, KnowledgeChapterIndex } from '@/types/spec';
import finalIndex from '@data/questions/final/index.json';

function loadAllKnowledgeIds(): Set<string> {
  const ids = new Set<string>();
  for (const ch of ['ch1-2', 'ch3', 'ch4', 'ch5', 'ch6']) {
    const idxPath = path.resolve(process.cwd(), 'data', 'knowledge', ch, 'index.json');
    const idx = JSON.parse(fs.readFileSync(idxPath, 'utf8')) as KnowledgeChapterIndex;
    for (const t of idx.topics) ids.add(t.topicId);
  }
  return ids;
}

describe('Final Theory Question Bank Integrity (278 Real-Exam Mastery MCQs)', () => {
  const allBatches: FinalTheoryQuestion[] = Object.values(FINAL_THEORY_BATCHES).flat();

  it('has zero duplicate IDs across GK2, SQL Lab, and Final Theory', () => {
    const gk2AndSqlIds = new Set<string>([
      ...CH4_ALL_QUESTIONS.map((q) => q.id),
      ...ALL_VERIFIED_SQL_QUESTIONS.map((q) => q.id),
    ]);
    const finalIds = new Set<string>();
    for (const q of allBatches) {
      expect(gk2AndSqlIds.has(q.id), `Collision with GK2/SQL ID: ${q.id}`).toBe(false);
      expect(finalIds.has(q.id), `Duplicate Final Theory ID: ${q.id}`).toBe(false);
      finalIds.add(q.id);
    }
    expect(allBatches).toHaveLength(finalIndex.summary.totalRecords);
  });

  it('has zero pending or rejected items in Final Theory, GK2, and SQL Lab banks', () => {
    expect(finalIndex.summary.byStatus.pending).toBe(0);
    expect(finalIndex.summary.byStatus.rejected).toBe(0);
    expect(allBatches.every((q) => q.verification.status === 'verified')).toBe(true);
    expect(CH4_ALL_QUESTIONS.every((q) => q.verification.status === 'verified')).toBe(true);
    expect(ALL_VERIFIED_SQL_QUESTIONS.every((q) => q.verification.status === 'verified')).toBe(true);
  });

  it('covers all 5 chapters, 100% MCQ format (259 single + 19 multi), real-exam clusters, legacy mappings, shared contexts, and verified visual assets', () => {
    const verified = allBatches.filter((q) => q.verification.status === 'verified');
    expect(verified).toHaveLength(278);
    expect(verified.length).toBe(finalIndex.summary.byStatus.verified);

    const chapters = new Set(verified.map((q) => q.chapterId));
    expect(chapters).toEqual(new Set(['ch1-2', 'ch3', 'ch4', 'ch5', 'ch6']));

    const types = new Set(verified.map((q) => q.type));
    expect(types).toEqual(new Set(['single_choice', 'multiple_choice']));
    expect(verified.filter((q) => q.type === 'single_choice')).toHaveLength(259);
    expect(verified.filter((q) => q.type === 'multiple_choice')).toHaveLength(19);

    expect(REAL_FINAL_EXAM_QUESTIONS).toHaveLength(167);
    expect(FINAL_VARIANT_QUESTIONS).toHaveLength(84);
    expect(FINAL_SUPPLEMENT_QUESTIONS).toHaveLength(27);
    expect(LEGACY_ARCHIVED_FINAL_QUESTIONS).toHaveLength(15);
    expect(REAL_FINAL_EXAM_MANIFESTS).toHaveLength(9);
    expect(FINAL_SHARED_CONTEXTS).toHaveLength(6);
    expect(VISUAL_ASSETS_LIST).toHaveLength(14);
    expect(VISUAL_ASSETS_LIST.every((v) => v.fidelityStatus === 'verified')).toBe(true);

    expect(LEGACY_FINAL_MAPPINGS).toHaveLength(126);
    for (const m of LEGACY_FINAL_MAPPINGS) {
      const resolved = resolveLegacyFinalQuestionId(m.legacyId);
      expect(FINAL_THEORY_BY_ID[resolved], `Broken legacy target ${m.legacyId} -> ${resolved}`).toBeDefined();
    }
  });

  it('validates every verified question has valid answer, 3-level hints, and valid relatedKnowledgeIds', () => {
    const knowledgeIds = loadAllKnowledgeIds();
    const verified = allBatches.filter((q) => q.verification.status === 'verified');

    for (const q of verified) {
      expect(q.hints.level1.trim().length, `Missing level1 hint on ${q.id}`).toBeGreaterThan(0);
      expect(q.hints.level2.trim().length, `Missing level2 hint on ${q.id}`).toBeGreaterThan(0);
      expect(q.hints.solution.trim().length, `Too short solution on ${q.id}`).toBeGreaterThanOrEqual(40);
      expect(
        /^((Đáp án đúng là|Chọn)\s*\*\*opt-[a-d]\*\*\.?)$/i.test(q.hints.solution.trim()),
        `Placeholder opt-x solution on ${q.id}`,
      ).toBe(false);
      if (q.type === 'short_answer') {
        const lowerPrompt = q.prompt.toLowerCase();
        for (const ans of q.answer.acceptedAnswers) {
          if (ans.length >= 4) {
            expect(lowerPrompt.includes(ans.toLowerCase()), `Answer leak "${ans}" in prompt of ${q.id}`).toBe(false);
          }
        }
      }
      expect(q.topicIds.length, `Missing topicIds on ${q.id}`).toBeGreaterThan(0);
      for (const tid of q.topicIds) {
        expect(knowledgeIds.has(tid), `Unknown topicId ${tid} on ${q.id}`).toBe(true);
      }
      expect(q.relatedKnowledgeIds.length, `Missing relatedKnowledgeIds on ${q.id}`).toBeGreaterThan(0);
      for (const kid of q.relatedKnowledgeIds) {
        expect(knowledgeIds.has(kid), `Unknown knowledgeId ${kid} on ${q.id}`).toBe(true);
      }
      if (q.sharedContextId) {
        expect(FINAL_SHARED_CONTEXTS_BY_ID[q.sharedContextId], `Missing sharedContextId ${q.sharedContextId}`).toBeDefined();
      }
      for (const vid of q.visualAssetIds ?? []) {
        expect(VISUAL_ASSETS_BY_ID[vid], `Missing visualAssetId ${vid} on ${q.id}`).toBeDefined();
        expect(VISUAL_ASSETS_BY_ID[vid].fidelityStatus).toBe('verified');
      }
      for (const vid of Object.values(q.optionVisualAssets ?? {})) {
        expect(VISUAL_ASSETS_BY_ID[vid], `Missing optionVisualAsset ${vid} on ${q.id}`).toBeDefined();
        expect(VISUAL_ASSETS_BY_ID[vid].fidelityStatus).toBe('verified');
      }
      if (q.source.isSynthetic) {
        expect(q.source.derivedFrom, `Missing derivedFrom on synthetic ${q.id}`).toBeTruthy();
      }

      if (q.type === 'single_choice') {
        expect(q.options.some((o) => o.id === q.answer.correctOptionId), `Invalid correctOptionId on ${q.id}`).toBe(true);
      } else if (q.type === 'multiple_choice') {
        expect(q.answer.correctOptionIds.length).toBeGreaterThan(0);
        for (const oid of q.answer.correctOptionIds) {
          expect(q.options.some((o) => o.id === oid), `Invalid correctOptionIds on ${q.id}`).toBe(true);
        }
      }
    }

    const rawHtmlRe = /<\/?(?:b|i|u|br|span|div|table|tr|td|p|sup|sub)(?=\s+[a-zA-Z-]+=|\s*\/?>)/i;
    const leakRe = /(\*\((?:from|top edge|displayed|blank)[^*]*?\)\*|\(`p\d+`[^)\n]*\):|\[FIG-|\n---\s*$)/im;
    for (const q of verified) {
      const texts = [
        q.prompt,
        q.hints.level1,
        q.hints.level2,
        q.hints.solution,
        ...('options' in q ? q.options.map((o) => o.text) : []),
      ];
      for (const t of texts) {
        expect(rawHtmlRe.test(t), `Raw HTML leak on ${q.id}: ${t}`).toBe(false);
        expect(leakRe.test(t), `Editorial/placeholder leak on ${q.id}: ${t}`).toBe(false);
      }
    }
  });

  it('cross-checks Ch.4 algorithmic closure question with FD Engine', () => {
    const q = allBatches.find((item) => item.id === 'final-syn-num-04');
    expect(q?.type).toBe('single_choice');
    if (q?.type === 'single_choice') {
      const closure = computeClosure(
        ['A', 'B', 'C', 'D', 'E', 'G'],
        [
          { lhs: ['A'], rhs: ['B'] },
          { lhs: ['B', 'C'], rhs: ['D'] },
          { lhs: ['D'], rhs: ['E'] },
        ],
        ['A', 'C'],
      );
      const correctOpt = q.options.find((o) => o.id === q.answer.correctOptionId);
      expect(correctOpt?.text).toContain(String(closure.closure.length));
    }
  });

  it('cross-checks all authored Ch.4 algorithmic questions with FD Engine', () => {
    const ch402 = computeClosure(
      ['A', 'B', 'C', 'D', 'E'],
      [
        { lhs: ['A'], rhs: ['B'] },
        { lhs: ['B', 'C'], rhs: ['D'] },
        { lhs: ['D'], rhs: ['E'] },
      ],
      ['A', 'C'],
    );
    expect(ch402.closure.slice().sort().join('')).toBe('ABCDE');

    const ch403 = findAllCandidateKeys(
      ['A', 'B', 'C', 'D'],
      [
        { lhs: ['A'], rhs: ['B'] },
        { lhs: ['B'], rhs: ['C'] },
        { lhs: ['C'], rhs: ['A'] },
      ],
    );
    expect(ch403.keys).toHaveLength(3);

    const ch404 = findMinimalCover(['A', 'B', 'C'], [
      { lhs: ['A'], rhs: ['B', 'C'] },
      { lhs: ['B'], rhs: ['C'] },
      { lhs: ['A'], rhs: ['B'] },
      { lhs: ['A', 'B'], rhs: ['C'] },
    ]);
    expect(ch404.minimalCover).toHaveLength(2);

    const ch405 = evaluateNormalForms(
      ['A', 'B', 'C', 'D'],
      [
        { lhs: ['A', 'B'], rhs: ['C'] },
        { lhs: ['B'], rhs: ['D'] },
      ],
    );
    expect(ch405.highestNf).toBe('1NF');

    const ch406 = evaluateNormalForms(
      ['A', 'B', 'C'],
      [
        { lhs: ['A', 'B'], rhs: ['C'] },
        { lhs: ['C'], rhs: ['B'] },
      ],
    );
    expect(ch406.highestNf).toBe('3NF');

    const ch407 = testLosslessJoinChase(
      ['A', 'B', 'C'],
      [{ lhs: ['A'], rhs: ['B'] }],
      [['A', 'B'], ['A', 'C']],
    );
    expect(ch407.isLossless).toBe(true);

    const ch410 = synthesize3NF(
      ['A', 'B', 'C', 'D'],
      [
        { lhs: ['A'], rhs: ['B'] },
        { lhs: ['B'], rhs: ['C'] },
        { lhs: ['C'], rhs: ['D'] },
      ],
    );
    expect(ch410.schemas).toHaveLength(3);

    const ch412 = projectFds(
      ['A', 'B', 'C'],
      [
        { lhs: ['A'], rhs: ['B'] },
        { lhs: ['B'], rhs: ['C'] },
      ],
      ['A', 'C'],
    );
    expect(ch412.fds.some((fd) => fd.lhs.join('') === 'A' && fd.rhs.includes('C'))).toBe(true);
  });

  it('exposes non-empty normalized display titles for every verified Final Theory question', () => {
    expect(FINAL_THEORY_VERIFIED_QUESTIONS).toHaveLength(finalIndex.summary.byStatus.verified);
    for (const q of FINAL_THEORY_VERIFIED_QUESTIONS) {
      expect(typeof q.title).toBe('string');
      expect(q.title.trim().length, `Missing normalized title on ${q.id}`).toBeGreaterThan(0);
      expect(q.title).not.toContain('undefined');
    }
  });

  it('has zero ASCII control characters and renders every KaTeX formula cleanly across all 278 questions', () => {
    // eslint-disable-next-line no-control-regex
    const ctrlRegex = /[\x00-\x08\x0b\x0c\x0e-\x1f]/;
    const checkStrings = (val: unknown, ctx: string) => {
      if (typeof val === 'string') {
        expect(ctrlRegex.test(val), `Control char in ${ctx}`).toBe(false);
        const withoutCode = val.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]+?`/g, '');
        for (const m of withoutCode.matchAll(/\$\$([\s\S]+?)\$\$/g)) {
          katex.renderToString(m[1].trim(), { displayMode: true, throwOnError: true, strict: false });
        }
        const withoutBlock = withoutCode.replace(/\$\$[\s\S]+?\$\$/g, '');
        for (const m of withoutBlock.matchAll(/\$([^$\n]+?)\$/g)) {
          katex.renderToString(m[1].trim(), { displayMode: false, throwOnError: true, strict: false });
        }
      } else if (Array.isArray(val)) {
        val.forEach((item, i) => checkStrings(item, `${ctx}[${i}]`));
      } else if (val && typeof val === 'object') {
        for (const [k, v] of Object.entries(val)) checkStrings(v, `${ctx}.${k}`);
      }
    };
    for (const q of allBatches) {
      checkStrings(q.prompt, `${q.id}.prompt`);
      checkStrings(q.hints, `${q.id}.hints`);
      if ('options' in q && Array.isArray(q.options)) {
        checkStrings(q.options, `${q.id}.options`);
      }
    }
  });
});
