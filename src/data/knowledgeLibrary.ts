import type { KnowledgeArticle, KnowledgeChapterIndex } from '@/types/spec';
import ch4Index from '@data/knowledge/ch4/index.json';
import fdArticle from '@data/knowledge/ch4/functional-dependencies.json';
import armstrongArticle from '@data/knowledge/ch4/armstrong.json';
import closureArticle from '@data/knowledge/ch4/attribute-closure.json';
import candidateKeysArticle from '@data/knowledge/ch4/candidate-keys.json';
import allKeysArticle from '@data/knowledge/ch4/all-candidate-keys.json';
import equivalenceArticle from '@data/knowledge/ch4/fd-equivalence.json';
import nonRedundantArticle from '@data/knowledge/ch4/non-redundant-cover.json';
import minimalCoverArticle from '@data/knowledge/ch4/minimal-cover.json';
import decompositionArticle from '@data/knowledge/ch4/decomposition.json';
import losslessJoinArticle from '@data/knowledge/ch4/lossless-join.json';
import chaseArticle from '@data/knowledge/ch4/chase.json';
import projectionArticle from '@data/knowledge/ch4/fd-projection.json';
import depPreservationArticle from '@data/knowledge/ch4/dependency-preservation.json';
import nf1Article from '@data/knowledge/ch4/normal-form-1nf.json';
import nf2Article from '@data/knowledge/ch4/normal-form-2nf.json';
import nf3Article from '@data/knowledge/ch4/normal-form-3nf.json';
import nfBcnfArticle from '@data/knowledge/ch4/normal-form-bcnf.json';
import synthesis3nfArticle from '@data/knowledge/ch4/synthesis-3nf.json';
import decompBcnfArticle from '@data/knowledge/ch4/decomposition-bcnf.json';

export const CH4_KNOWLEDGE_INDEX = ch4Index as KnowledgeChapterIndex;

export const KNOWLEDGE_ARTICLES: KnowledgeArticle[] = ([
  fdArticle,
  armstrongArticle,
  closureArticle,
  candidateKeysArticle,
  allKeysArticle,
  equivalenceArticle,
  nonRedundantArticle,
  minimalCoverArticle,
  decompositionArticle,
  losslessJoinArticle,
  chaseArticle,
  projectionArticle,
  depPreservationArticle,
  nf1Article,
  nf2Article,
  nf3Article,
  nfBcnfArticle,
  synthesis3nfArticle,
  decompBcnfArticle,
] as KnowledgeArticle[]).sort((a, b) => a.order - b.order);

export const KNOWLEDGE_BY_ID: Record<string, KnowledgeArticle> = Object.fromEntries(
  KNOWLEDGE_ARTICLES.map((article) => [article.id, article]),
);

/** Normalize Vietnamese text (strip accents + map đ/Đ -> d) for search. */
export function normalizeVietnameseText(input: string): string {
  return input
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function matchesKnowledgeSearch(article: KnowledgeArticle, rawQuery: string): boolean {
  const query = normalizeVietnameseText(rawQuery);
  if (!query) return true;
  const haystack = normalizeVietnameseText(
    [
      article.title,
      article.summary,
      article.sectionGroup,
      article.intuitiveExplanation,
      ...(article.keywords ?? []),
      ...(article.learningObjectives ?? []),
    ].join(' '),
  );
  const tokens = query.split(' ').filter(Boolean);
  return tokens.every((token) => haystack.includes(token));
}
