import {
  computeClosureMask,
  decodeMask,
  encodeSchema,
  encodeSet,
} from './closure';
import { canonicalizeAttributeList, resolveLimits } from './parser';
import {
  LimitExceededError,
  type AllCandidateKeysResult,
  type FD,
  type FdEngineOptions,
  type MinimalKeyResult,
  type MinimalKeyStep,
  type TnTdTgPartition,
} from './types';

/**
 * Classifies attributes into TN (Source), TĐ (Target), and TG (Intermediate)
 * strictly following C4.pdf p.20-21:
 * - TN = U \ R (includes attributes only on LHS AND attributes absent from F)
 * - TĐ = R \ L (only on RHS)
 * - TG = L ∩ R (both on LHS and RHS)
 */
export function classifyAttributesTnTdTg(
  attributes: readonly string[],
  fds: readonly FD[],
  options?: FdEngineOptions,
): TnTdTgPartition {
  const schema = encodeSchema(attributes, fds, { allowEmptyLhs: options?.allowEmptyLhs });
  let leftMask = 0n;
  let rightMask = 0n;

  for (const efd of schema.fds) {
    leftMask |= efd.lhsMask;
    rightMask |= efd.rhsMask;
  }

  const tnMask = schema.allMask & ~rightMask;
  const tdMask = rightMask & ~leftMask;
  const tgMask = leftMask & rightMask;

  return {
    leftAttributes: decodeMask(leftMask, schema.attributes),
    rightAttributes: decodeMask(rightMask, schema.attributes),
    tn: decodeMask(tnMask, schema.attributes),
    td: decodeMask(tdMask, schema.attributes),
    tg: decodeMask(tgMask, schema.attributes),
  };
}

export function isSuperkey(
  attributes: readonly string[],
  fds: readonly FD[],
  candidate: readonly string[],
  options?: FdEngineOptions,
): boolean {
  const limits = resolveLimits(options?.limits);
  const schema = encodeSchema(attributes, fds, { allowEmptyLhs: options?.allowEmptyLhs });
  const candAttrs = canonicalizeAttributeList(candidate, schema.lookup, 'siêu khóa ứng viên');
  const candMask = encodeSet(candAttrs, schema.attrToBit);
  const closure = computeClosureMask(schema.fds, candMask, limits, 'isSuperkey');
  return closure === schema.allMask;
}

export function isCandidateKey(
  attributes: readonly string[],
  fds: readonly FD[],
  candidate: readonly string[],
  options?: FdEngineOptions,
): boolean {
  const limits = resolveLimits(options?.limits);
  const schema = encodeSchema(attributes, fds, { allowEmptyLhs: options?.allowEmptyLhs });
  const candAttrs = canonicalizeAttributeList(candidate, schema.lookup, 'khóa ứng viên');
  const candMask = encodeSet(candAttrs, schema.attrToBit);
  const fullClosure = computeClosureMask(schema.fds, candMask, limits, 'isCandidateKey');
  if (fullClosure !== schema.allMask) {
    return false;
  }

  for (const attr of candAttrs) {
    const bit = schema.attrToBit.get(attr)!;
    const reducedMask = candMask & ~bit;
    const reducedClosure = computeClosureMask(schema.fds, reducedMask, limits, 'isCandidateKey');
    if (reducedClosure === schema.allMask) {
      return false;
    }
  }

  return true;
}

/**
 * Algorithm 2 (C4.pdf p.18-19): Finds one minimal key by greedily dropping redundant attributes from U.
 */
export function findMinimalKey(
  attributes: readonly string[],
  fds: readonly FD[],
  options?: FdEngineOptions,
): MinimalKeyResult {
  const limits = resolveLimits(options?.limits);
  const schema = encodeSchema(attributes, fds, { allowEmptyLhs: options?.allowEmptyLhs });

  let currentMask = schema.allMask;
  const steps: MinimalKeyStep[] = [];

  for (let i = 0; i < schema.attributes.length; i += 1) {
    const attr = schema.attributes[i];
    const bit = 1n << BigInt(i);
    const testedMask = currentMask & ~bit;
    const closureMask = computeClosureMask(schema.fds, testedMask, limits, 'findMinimalKey');
    const stillSuperkey = closureMask === schema.allMask;

    if (stillSuperkey) {
      currentMask = testedMask;
    }

    if (steps.length < limits.maxTraceEntries) {
      steps.push({
        stepIndex: i + 1,
        candidateAttribute: attr,
        testedSubset: decodeMask(testedMask, schema.attributes),
        closure: decodeMask(closureMask, schema.attributes),
        isSuperkey: stillSuperkey,
        kept: decodeMask(currentMask, schema.attributes),
      });
    }
  }

  return {
    key: decodeMask(currentMask, schema.attributes),
    steps,
  };
}

/**
 * Finds all candidate keys using TN / TĐ / TG partitioning (C4.pdf p.20-23)
 * with BFS level-order generation and minimality pruning.
 */
export function findAllCandidateKeys(
  attributes: readonly string[],
  fds: readonly FD[],
  options?: FdEngineOptions,
): AllCandidateKeysResult {
  const limits = resolveLimits(options?.limits);
  const schema = encodeSchema(attributes, fds, { allowEmptyLhs: options?.allowEmptyLhs });
  const partition = classifyAttributesTnTdTg(attributes, fds, options);

  const tnMask = encodeSet(partition.tn, schema.attrToBit);
  const tgBits = partition.tg.map((a) => schema.attrToBit.get(a)!);

  const steps: string[] = [];
  steps.push(
    `Phân hoạch: TN = {${partition.tn.join(', ')}}, TĐ = {${partition.td.join(', ')}}, TG = {${partition.tg.join(', ')}}.`,
  );

  let testedSubsetsCount = 1;
  let prunedSubsetsCount = 0;

  const tnClosure = computeClosureMask(schema.fds, tnMask, limits, 'findAllCandidateKeys');
  if (tnClosure === schema.allMask) {
    steps.push('Kiểm tra TN⁺ = U, kết luận khóa duy nhất là TN.');
    return {
      partition,
      keys: [decodeMask(tnMask, schema.attributes)],
      testedSubsetsCount,
      prunedSubsetsCount,
      steps,
    };
  }

  if (tgBits.length === 0) {
    // Should only ever occur if invalid question schema, but handled safely
    return {
      partition,
      keys: [],
      testedSubsetsCount,
      prunedSubsetsCount,
      steps,
    };
  }

  const foundKeyTgMasks: bigint[] = [];
  let visitedNodes = 0;

  const searchLevel = (startIdx: number, remaining: number, currentTgMask: bigint): void => {
    visitedNodes += 1;
    if (visitedNodes > limits.maxSearchNodes) {
      throw new LimitExceededError(
        'findAllCandidateKeys',
        'maxSearchNodes',
        limits.maxSearchNodes,
        visitedNodes,
      );
    }

    if (foundKeyTgMasks.some((kMask) => (currentTgMask & kMask) === kMask)) {
      prunedSubsetsCount += 1;
      return;
    }

    if (remaining === 0) {
      testedSubsetsCount += 1;
      if (testedSubsetsCount > limits.maxKeySearchStates) {
        throw new LimitExceededError(
          'findAllCandidateKeys',
          'maxKeySearchStates',
          limits.maxKeySearchStates,
          testedSubsetsCount,
        );
      }
      const fullMask = tnMask | currentTgMask;
      const closure = computeClosureMask(schema.fds, fullMask, limits, 'findAllCandidateKeys');
      if (closure === schema.allMask) {
        foundKeyTgMasks.push(currentTgMask);
        if (steps.length < limits.maxTraceEntries) {
          const decoded = decodeMask(fullMask, schema.attributes);
          steps.push(`Tìm thấy khóa ứng viên: {${decoded.join(', ')}} (bao đóng bằng U).`);
        }
      }
      return;
    }

    for (let idx = startIdx; idx <= tgBits.length - remaining; idx += 1) {
      searchLevel(idx + 1, remaining - 1, currentTgMask | tgBits[idx]);
    }
  };

  for (let size = 1; size <= tgBits.length; size += 1) {
    searchLevel(0, size, 0n);
  }

  const indexByAttr = new Map(schema.attributes.map((a, i) => [a, i]));
  const keys = foundKeyTgMasks
    .map((tgSub) => decodeMask(tnMask | tgSub, schema.attributes))
    .sort((a, b) => {
      if (a.length !== b.length) return a.length - b.length;
      for (let i = 0; i < a.length; i += 1) {
        const diff = (indexByAttr.get(a[i]) ?? 0) - (indexByAttr.get(b[i]) ?? 0);
        if (diff !== 0) return diff;
      }
      return 0;
    });

  return {
    partition,
    keys,
    testedSubsetsCount,
    prunedSubsetsCount,
    steps,
  };
}
