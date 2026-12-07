import fs from 'node:fs';
import path from 'node:path';
import katex from 'katex';
import { describe, expect, it } from 'vitest';
import type { KnowledgeArticle, KnowledgeChapterIndex } from '@/types/spec';
import { CH4_BY_ID } from '@/data/questionBank';
import { FINAL_THEORY_VERIFIED_QUESTIONS } from '@/data/finalTheoryBank';

const CHAPTER_DIRS = ['ch1-2', 'ch3', 'ch4', 'ch5', 'ch6'] as const;

describe('Full Ch.1-6 Knowledge Library Integrity', () => {
  it('validates all 5 chapter indexes and 36 knowledge articles', () => {
    const allArticles: KnowledgeArticle[] = [];
    const seenIds = new Set<string>();

    for (const ch of CHAPTER_DIRS) {
      const dir = path.resolve(process.cwd(), 'data', 'knowledge', ch);
      const indexData = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')) as KnowledgeChapterIndex;
      expect(indexData.schemaVersion).toBe(1);
      expect(indexData.chapterId).toBe(ch);
      expect(indexData.topics.length).toBeGreaterThan(0);

      for (const topic of indexData.topics) {
        const art = JSON.parse(fs.readFileSync(path.join(dir, topic.file), 'utf8')) as KnowledgeArticle;
        expect(art.schemaVersion).toBe(1);
        expect(art.id).toBe(topic.topicId);
        expect(art.topicId).toBe(topic.topicId);
        expect(art.chapterId).toBe(ch);
        expect(seenIds.has(art.id)).toBe(false);
        seenIds.add(art.id);

        expect(art.summary.trim().length).toBeGreaterThan(0);
        expect(art.intuitiveExplanation.trim().length).toBeGreaterThan(0);
        expect(art.formalDefinition.text.trim().length).toBeGreaterThan(0);
        expect(art.quickRevision.definition.trim().length).toBeGreaterThan(0);
        expect(art.workedExamples.length).toBeGreaterThan(0);
        expect(art.sourceReferences.length).toBeGreaterThan(0);
        expect(art.verification.status).toBe('verified');

        allArticles.push(art);
      }
    }

    expect(allArticles).toHaveLength(36);

    const verifiedFinalIds = new Set<string>(
      FINAL_THEORY_VERIFIED_QUESTIONS.map((q) => q.id),
    );

    for (const art of allArticles) {
      for (const f of art.formalDefinition.formulas) {
        expect(() => katex.renderToString(f.latex, { displayMode: true, throwOnError: true, strict: false }), `${art.id}: ${f.latex}`).not.toThrow();
      }
      for (const relTopic of art.relatedTopicIds) {
        expect(seenIds.has(relTopic), `Missing relatedTopicId ${relTopic} in ${art.id}`).toBe(true);
      }
      for (const relQ of art.relatedQuestionIds) {
        const existsVerified = Boolean(CH4_BY_ID[relQ]) || verifiedFinalIds.has(relQ);
        expect(existsVerified, `Invalid or unverified relatedQuestionId ${relQ} in ${art.id}`).toBe(true);
      }
    }
  });
});
