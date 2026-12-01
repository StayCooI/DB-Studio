import {
  computeClosureMask,
  encodeSchema,
} from './closure';
import {
  areFdSetsEquivalent,
  deduplicateFds,
  fdSignature,
} from './equivalence';
import { formatFd, resolveLimits, validateRelationSchema } from './parser';
import type {
  CoverTransformStep,
  FD,
  FdEngineOptions,
  MinimalCoverResult,
  MinimalCoverValidation,
  NonRedundantCoverResult,
} from './types';

function cloneFds(fds: readonly FD[]): FD[] {
  return fds.map((fd) => ({ lhs: [...fd.lhs], rhs: [...fd.rhs] }));
}

function isEntailedWithoutIndex(
  attributes: readonly string[],
  fds: readonly FD[],
  indexToSkip: number,
  options?: FdEngineOptions,
): boolean {
  const limits = resolveLimits(options?.limits);
  const without = fds.filter((_, idx) => idx !== indexToSkip);
  const schema = encodeSchema(attributes, without, { allowEmptyLhs: options?.allowEmptyLhs });
  const target = fds[indexToSkip];
  let lhsMask = 0n;
  let rhsMask = 0n;
  for (const a of target.lhs) {
    lhsMask |= schema.attrToBit.get(a) ?? 0n;
  }
  for (const a of target.rhs) {
    rhsMask |= schema.attrToBit.get(a) ?? 0n;
  }
  const closureMask = computeClosureMask(schema.fds, lhsMask, limits, 'coverRedundancyCheck');
  return (closureMask & rhsMask) === rhsMask;
}

/**
 * Algorithm 3 (C4.pdf p.27): Finds a non-redundant cover WITHOUT splitting RHS
 * and WITHOUT stripping extraneous LHS attributes.
 */
export function findNonRedundantCover(
  attributes: readonly string[],
  fds: readonly FD[],
  options?: FdEngineOptions,
): NonRedundantCoverResult {
  const limits = resolveLimits(options?.limits);
  const { attributes: normAttrs, fds: normFds } = validateRelationSchema(attributes, fds, {
    allowEmptyLhs: options?.allowEmptyLhs,
  });

  const orderMap = new Map(normAttrs.map((a, i) => [a, i]));
  const working: FD[] = normFds.map((fd) => ({
    lhs: [...fd.lhs].sort((a, b) => (orderMap.get(a) ?? 0) - (orderMap.get(b) ?? 0)),
    rhs: [...fd.rhs].sort((a, b) => (orderMap.get(a) ?? 0) - (orderMap.get(b) ?? 0)),
  }));
  const removedFds: FD[] = [];
  const steps: CoverTransformStep[] = [];

  for (let i = 0; i < working.length; ) {
    if (isEntailedWithoutIndex(normAttrs, working, i, options)) {
      const [removed] = working.splice(i, 1);
      removedFds.push(removed);
      if (steps.length < limits.maxTraceEntries) {
        steps.push({
          phase: 'remove_redundant',
          description: `Loại phụ thuộc hàm dư thừa ${formatFd(removed)} vì suy diễn được từ các PTH còn lại.`,
          removedFd: removed,
          resultingFds: cloneFds(working),
        });
      }
    } else {
      i += 1;
    }
  }

  return {
    fds: cloneFds(working),
    removedFds,
    steps,
  };
}

/**
 * Algorithm 4 (C4.pdf p.28-31): Finds a minimal cover Fc satisfying:
 * - (Đk1) Single-attribute RHS: X -> A
 * - (Đk2) No extraneous LHS attribute
 * - (Đk3) No redundant FD
 */
export function findMinimalCover(
  attributes: readonly string[],
  fds: readonly FD[],
  options?: FdEngineOptions,
): MinimalCoverResult {
  const limits = resolveLimits(options?.limits);
  const { attributes: normAttrs, fds: normFds } = validateRelationSchema(attributes, fds, {
    allowEmptyLhs: options?.allowEmptyLhs,
  });

  const steps: CoverTransformStep[] = [];

  // B.1: Split RHS into singleton attributes
  const rawSplit: FD[] = [];
  for (const fd of normFds) {
    for (const rhsAttr of fd.rhs) {
      rawSplit.push({ lhs: [...fd.lhs], rhs: [rhsAttr] });
    }
  }
  const splitFds = deduplicateFds(rawSplit, normAttrs);
  if (steps.length < limits.maxTraceEntries) {
    steps.push({
      phase: 'split_rhs',
      description: `Bước 1 (Tách vế phải đơn): thu được ${splitFds.length} phụ thuộc hàm dạng X → A.`,
      resultingFds: cloneFds(splitFds),
    });
  }

  // B.2: Reduce extraneous LHS attributes iteratively until fixpoint
  let working = cloneFds(splitFds);
  let lhsChanged = true;
  while (lhsChanged) {
    lhsChanged = false;
    for (let i = 0; i < working.length; i += 1) {
      const fd = working[i];
      const minLhsLen = options?.allowEmptyLhs ? 0 : 1;
      if (fd.lhs.length <= minLhsLen) continue;

      for (let j = 0; j < working[i].lhs.length; ) {
        const curFd = working[i];
        if (curFd.lhs.length <= minLhsLen) break;

        const candidateAttr = curFd.lhs[j];
        const reducedLhs = curFd.lhs.filter((_, idx) => idx !== j);

        // Equivalent to testing (F \ {X->A}) U {(X\B)->A} ≡ F
        const schema = encodeSchema(normAttrs, working, {
          allowEmptyLhs: options?.allowEmptyLhs,
        });
        let reducedMask = 0n;
        for (const a of reducedLhs) {
          reducedMask |= schema.attrToBit.get(a) ?? 0n;
        }
        const rhsBit = schema.attrToBit.get(curFd.rhs[0]) ?? 0n;
        const closureMask = computeClosureMask(
          schema.fds,
          reducedMask,
          limits,
          'findMinimalCover.reduceLhs',
        );

        if ((closureMask & rhsBit) === rhsBit) {
          const replacement: FD = { lhs: reducedLhs, rhs: [...curFd.rhs] };
          working[i] = replacement;
          working = deduplicateFds(working, normAttrs);
          lhsChanged = true;

          if (steps.length < limits.maxTraceEntries) {
            steps.push({
              phase: 'reduce_lhs',
              description: `Bước 2: Loại thuộc tính thừa ${candidateAttr} ở vế trái của ${formatFd(curFd)}, còn ${formatFd(replacement)}.`,
              targetFd: curFd,
              replacementFd: replacement,
              removedAttribute: candidateAttr,
              resultingFds: cloneFds(working),
            });
          }

          // Re-align i after deduplication
          const newIdx = working.findIndex(
            (item) => fdSignature(item) === fdSignature(replacement),
          );
          if (newIdx === -1 || newIdx !== i) {
            i = Math.max(-1, (newIdx === -1 ? i : newIdx) - 1);
            break;
          }
          // Same index, keep j at same position because element was removed
        } else {
          j += 1;
        }
      }
    }
  }

  const afterLhsReduction = cloneFds(working);

  // B.3: Remove redundant FDs
  for (let i = 0; i < working.length; ) {
    if (isEntailedWithoutIndex(normAttrs, working, i, options)) {
      const [removed] = working.splice(i, 1);
      if (steps.length < limits.maxTraceEntries) {
        steps.push({
          phase: 'remove_redundant',
          description: `Bước 3: Loại phụ thuộc hàm dư thừa ${formatFd(removed)}.`,
          removedFd: removed,
          resultingFds: cloneFds(working),
        });
      }
    } else {
      i += 1;
    }
  }

  return {
    splitFds,
    afterLhsReduction,
    minimalCover: cloneFds(working),
    steps,
  };
}

/**
 * Validates any candidate minimal cover semantically (C4.pdf p.28 Đk1, Đk2, Đk3 + equivalence).
 */
export function validateMinimalCover(
  attributes: readonly string[],
  originalFds: readonly FD[],
  candidateCover: readonly FD[],
  options?: FdEngineOptions,
): MinimalCoverValidation {
  const limits = resolveLimits(options?.limits);
  const { attributes: normAttrs, fds: normOrig } = validateRelationSchema(
    attributes,
    originalFds,
    { allowEmptyLhs: options?.allowEmptyLhs },
  );
  const { fds: normCand } = validateRelationSchema(attributes, candidateCover, {
    allowEmptyLhs: options?.allowEmptyLhs,
  });

  const equivalence = areFdSetsEquivalent(normAttrs, normOrig, normCand, options);

  // Đk1: Single-attribute RHS
  const singleRhsViolations = normCand.filter((fd) => fd.rhs.length !== 1);

  // Đk2: No extraneous LHS attribute
  const extraneousLhsViolations: { fd: FD; extraneousAttribute: string }[] = [];
  const minLhsLen = options?.allowEmptyLhs ? 0 : 1;
  const candSchema = encodeSchema(normAttrs, normCand, {
    allowEmptyLhs: options?.allowEmptyLhs,
  });

  for (const fd of normCand) {
    if (fd.lhs.length <= minLhsLen) continue;
    for (const attr of fd.lhs) {
      const reducedLhs = fd.lhs.filter((a) => a !== attr);
      let reducedMask = 0n;
      for (const a of reducedLhs) {
        reducedMask |= candSchema.attrToBit.get(a) ?? 0n;
      }
      let rhsMask = 0n;
      for (const a of fd.rhs) {
        rhsMask |= candSchema.attrToBit.get(a) ?? 0n;
      }
      const closureMask = computeClosureMask(
        candSchema.fds,
        reducedMask,
        limits,
        'validateMinimalCover.extraneousLhs',
      );
      if ((closureMask & rhsMask) === rhsMask) {
        extraneousLhsViolations.push({ fd, extraneousAttribute: attr });
      }
    }
  }

  // Đk3: No redundant FD (including duplicates or trivial FDs)
  const redundantFdViolations: FD[] = [];
  for (let i = 0; i < normCand.length; i += 1) {
    if (isEntailedWithoutIndex(normAttrs, normCand, i, options)) {
      redundantFdViolations.push(normCand[i]);
    }
  }

  const singleRhsOk = singleRhsViolations.length === 0;
  const extraneousLhsOk = extraneousLhsViolations.length === 0;
  const redundantFdOk = redundantFdViolations.length === 0;
  const isNonRedundantCover = equivalence.equivalent && redundantFdOk;
  const isMinimalCover =
    equivalence.equivalent && singleRhsOk && extraneousLhsOk && redundantFdOk;

  return {
    isValid: isMinimalCover,
    isMinimalCover,
    isNonRedundantCover,
    equivalentToOriginal: equivalence.equivalent,
    equivalence,
    singleRhsOk,
    singleRhsViolations,
    extraneousLhsOk,
    extraneousLhsViolations,
    redundantFdOk,
    redundantFdViolations,
  };
}

export function validateNonRedundantCover(
  attributes: readonly string[],
  originalFds: readonly FD[],
  candidateCover: readonly FD[],
  options?: FdEngineOptions,
): MinimalCoverValidation {
  const full = validateMinimalCover(attributes, originalFds, candidateCover, options);
  return {
    ...full,
    isValid: full.isNonRedundantCover,
  };
}
