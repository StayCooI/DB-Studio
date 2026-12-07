import { describe, expect, it } from 'vitest';
import finalIndex from '@data/questions/final/index.json';
import { FINAL_THEORY_BATCHES } from '@/data/finalTheoryBank';
import { CH4_ALL_QUESTIONS, CH4_BY_ID } from '@/data/questionBank';

describe('Phase 0.1 Final Theory & Lab Staging Bank Integrity', () => {
  it('validates final theory batches match index.json and preserve unique IDs', () => {
    expect(finalIndex.schemaVersion).toBe(1);
    const batches = FINAL_THEORY_BATCHES;

    const seenIds = new Set<string>(CH4_ALL_QUESTIONS.map((q) => q.id));
    let total = 0;

    for (const meta of finalIndex.batches) {
      const batch = batches[meta.batchId];
      expect(batch, `Missing batch ${meta.batchId}`).toBeDefined();
      expect(batch).toHaveLength(meta.questionCount);
      total += meta.questionCount;

      const verified = batch.filter((q) => q.verification.status === 'verified').length;
      const pending = batch.filter((q) => q.verification.status === 'pending').length;
      const rejected = batch.filter((q) => q.verification.status === 'rejected').length;
      expect(verified).toBe(meta.verifiedCount);
      expect(pending).toBe(meta.pendingCount);
      expect(rejected).toBe(meta.rejectedCount);

      for (const q of batch) {
        expect(q.schemaVersion).toBe(1);
        expect(seenIds.has(q.id), `Duplicate ID ${q.id}`).toBe(false);
        seenIds.add(q.id);
        if (q.verification.status === 'verified' && q.type === 'single_choice') {
          expect(q.answer.correctOptionId).toBeTruthy();
        }
        if (q.deduplicatedFrom && q.deduplicatedFrom.startsWith('ch4-')) {
          expect(CH4_BY_ID[q.deduplicatedFrom], `Missing GK2 link ${q.deduplicatedFrom}`).toBeDefined();
        }
      }
    }

    expect(total).toBe(finalIndex.summary.totalRecords);
    // GK2 bank preserves all 81 original IDs + 10 verified supplementary Ch4 items = 91
    expect(CH4_ALL_QUESTIONS).toHaveLength(91);
  });
});
