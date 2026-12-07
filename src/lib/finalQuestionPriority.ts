import type { FinalBankRole, FinalPriorityTier, FinalTheoryQuestion } from '@/types/spec';

const BANK_ROLE_RANK: Record<FinalBankRole, number> = {
  active_real: 0,
  active_variant: 1,
  optional_supplement: 2,
  archived: 3,
};

const TIER_RANK: Record<FinalPriorityTier, number> = {
  S: 0,
  A: 1,
  B: 2,
  C: 3,
};

/**
 * Sorts Final Theory questions so real repeated exam clusters surface before variants and supplements.
 */
export function compareFinalQuestionPriority(
  a: FinalTheoryQuestion,
  b: FinalTheoryQuestion,
): number {
  const roleDiff =
    (a.bankRole ? BANK_ROLE_RANK[a.bankRole] : 9) -
    (b.bankRole ? BANK_ROLE_RANK[b.bankRole] : 9);
  if (roleDiff !== 0) return roleDiff;

  const tierDiff =
    (a.priorityTier ? TIER_RANK[a.priorityTier] : 9) -
    (b.priorityTier ? TIER_RANK[b.priorityTier] : 9);
  if (tierDiff !== 0) return tierDiff;

  const freqDiff = (b.independentExamFrequency ?? 1) - (a.independentExamFrequency ?? 1);
  if (freqDiff !== 0) return freqDiff;

  return a.id.localeCompare(b.id);
}
