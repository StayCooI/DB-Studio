import type { KnowledgeArticle, KnowledgeChapterIndex } from '@/types/spec';
import ch12Index from '@data/knowledge/ch1-2/index.json';
import ch12DbOverview from '@data/knowledge/ch1-2/db-overview.json';
import ch12DataModels from '@data/knowledge/ch1-2/data-models.json';
import ch12ErModel from '@data/knowledge/ch1-2/er-model.json';
import ch12ErToRel from '@data/knowledge/ch1-2/er-to-relational.json';

import ch3Index from '@data/knowledge/ch3/index.json';
import ch3RaBasics from '@data/knowledge/ch3/ra-basics.json';
import ch3RaJoinDiv from '@data/knowledge/ch3/ra-join-division.json';
import ch3SqlDdlDml from '@data/knowledge/ch3/sql-ddl-dml.json';
import ch3SqlQueries from '@data/knowledge/ch3/sql-queries.json';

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

import ch5Index from '@data/knowledge/ch5/index.json';
import ch5QueryProc from '@data/knowledge/ch5/query-processing.json';
import ch5RaOpt from '@data/knowledge/ch5/ra-optimization.json';
import ch5JoinCost from '@data/knowledge/ch5/join-cost-trees.json';

import ch6Index from '@data/knowledge/ch6/index.json';
import ch6SecViews from '@data/knowledge/ch6/security-views.json';
import ch6IntTrig from '@data/knowledge/ch6/integrity-triggers.json';
import ch6TxRec from '@data/knowledge/ch6/transactions-recovery.json';
import ch6StorageIdx from '@data/knowledge/ch6/storage-indexing.json';
import ch6ConcSched from '@data/knowledge/ch6/concurrency-schedules.json';
import ch6LogCkpt from '@data/knowledge/ch6/logging-checkpoint.json';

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

export const ALL_KNOWLEDGE_CHAPTERS: KnowledgeChapterIndex[] = [
  ch12Index as KnowledgeChapterIndex,
  ch3Index as KnowledgeChapterIndex,
  ch4Index as KnowledgeChapterIndex,
  ch5Index as KnowledgeChapterIndex,
  ch6Index as KnowledgeChapterIndex,
];

export const ALL_KNOWLEDGE_ARTICLES: KnowledgeArticle[] = [
  ...([ch12DbOverview, ch12DataModels, ch12ErModel, ch12ErToRel] as KnowledgeArticle[]).sort((a, b) => a.order - b.order),
  ...([ch3RaBasics, ch3RaJoinDiv, ch3SqlDdlDml, ch3SqlQueries] as KnowledgeArticle[]).sort((a, b) => a.order - b.order),
  ...KNOWLEDGE_ARTICLES,
  ...([ch5QueryProc, ch5RaOpt, ch5JoinCost] as KnowledgeArticle[]).sort((a, b) => a.order - b.order),
  ...([ch6SecViews, ch6IntTrig, ch6TxRec, ch6StorageIdx, ch6ConcSched, ch6LogCkpt] as KnowledgeArticle[]).sort((a, b) => a.order - b.order),
];

export const ALL_KNOWLEDGE_BY_ID: Record<string, KnowledgeArticle> = Object.fromEntries(
  ALL_KNOWLEDGE_ARTICLES.map((article) => [article.id, article]),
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
