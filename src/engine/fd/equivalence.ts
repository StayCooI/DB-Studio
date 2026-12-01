import {
  computeClosure,
  computeClosureMask,
  decodeMask,
  encodeSchema,
  encodeSet,
} from './closure';
import { resolveLimits, validateRelationSchema } from './parser';
import type {
  EquivalenceResult,
  FD,
  FdEngineOptions,
  FdEntailmentResult,
} from './types';

export function canonicalizeFd(
  fd: FD,
  attrOrderMap: Map<string, number>,
): FD {
  const sortFn = (a: string, b: string) =>
    (attrOrderMap.get(a) ?? 0) - (attrOrderMap.get(b) ?? 0);
  return {
    lhs: Array.from(new Set(fd.lhs)).sort(sortFn),
    rhs: Array.from(new Set(fd.rhs)).sort(sortFn),
  };
}

export function fdSignature(fd: FD): string {
  return `${fd.lhs.join('\u0001')}->${fd.rhs.join('\u0001')}`;
}

export function deduplicateFds(
  fds: readonly FD[],
  attributes: readonly string[],
): FD[] {
  const orderMap = new Map(attributes.map((a, i) => [a, i]));
  const seen = new Set<string>();
  const result: FD[] = [];
  for (const fd of fds) {
    const canon = canonicalizeFd(fd, orderMap);
    const sig = fdSignature(canon);
    if (!seen.has(sig)) {
      seen.add(sig);
      result.push(canon);
    }
  }
  return result;
}

export function areAttributeSetsEqual(
  a: readonly string[],
  b: readonly string[],
): boolean {
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size !== setB.size) return false;
  for (const x of setA) {
    if (!setB.has(x)) return false;
  }
  return true;
}

/**
 * Checks whether `fd` (X -> Y) is entailed by `fds` (i.e. Y ⊆ X+_fds).
 */
export function isFdEntailed(
  attributes: readonly string[],
  fds: readonly FD[],
  fd: FD,
  options?: FdEngineOptions,
): FdEntailmentResult {
  const { fds: checkedSingle } = validateRelationSchema(attributes, [fd], {
    allowEmptyLhs: options?.allowEmptyLhs,
  });
  const targetFd = checkedSingle[0];
  const closureRes = computeClosure(attributes, fds, targetFd.lhs, options);
  const closureSet = new Set(closureRes.closure);
  const missing = targetFd.rhs.filter((attr) => !closureSet.has(attr));

  return {
    fd: targetFd,
    entailed: missing.length === 0,
    closure: closureRes.closure,
    missing,
    steps: closureRes.steps,
  };
}

/** Fast boolean check for FD entailment without trace allocation. */
export function isFdEntailedFast(
  attributes: readonly string[],
  fds: readonly FD[],
  fd: FD,
  options?: FdEngineOptions,
): boolean {
  const limits = resolveLimits(options?.limits);
  const schema = encodeSchema(attributes, fds, { allowEmptyLhs: options?.allowEmptyLhs });
  const lhsMask = encodeSet(fd.lhs, schema.attrToBit);
  const rhsMask = encodeSet(fd.rhs, schema.attrToBit);
  const closureMask = computeClosureMask(schema.fds, lhsMask, limits, 'isFdEntailed');
  return (closureMask & rhsMask) === rhsMask;
}

/**
 * Algorithm (C4.pdf p.25-26): Two-way entailment check for F ≡ G.
 */
export function areFdSetsEquivalent(
  attributes: readonly string[],
  fdsA: readonly FD[],
  fdsB: readonly FD[],
  options?: FdEngineOptions,
): EquivalenceResult {
  const { fds: normA } = validateRelationSchema(attributes, fdsA, {
    allowEmptyLhs: options?.allowEmptyLhs,
  });
  const { fds: normB } = validateRelationSchema(attributes, fdsB, {
    allowEmptyLhs: options?.allowEmptyLhs,
  });

  const notEntailedByG: FdEntailmentResult[] = [];
  for (const fa of normA) {
    const res = isFdEntailed(attributes, normB, fa, options);
    if (!res.entailed) {
      notEntailedByG.push(res);
    }
  }

  const notEntailedByF: FdEntailmentResult[] = [];
  for (const fb of normB) {
    const res = isFdEntailed(attributes, normA, fb, options);
    if (!res.entailed) {
      notEntailedByF.push(res);
    }
  }

  const gEntailsF = notEntailedByG.length === 0;
  const fEntailsG = notEntailedByF.length === 0;

  return {
    equivalent: fEntailsG && gEntailsF,
    fEntailsG,
    gEntailsF,
    notEntailedByG,
    notEntailedByF,
  };
}

/** Fast bitmask-based check if `targetFd` is entailed by encoded FDs. */
export function isEncodedFdEntailed(
  schemaFds: ReturnType<typeof encodeSchema>['fds'],
  lhsMask: bigint,
  rhsMask: bigint,
  options?: FdEngineOptions,
): boolean {
  const limits = resolveLimits(options?.limits);
  const closure = computeClosureMask(schemaFds, lhsMask, limits, 'isEncodedFdEntailed');
  return (closure & rhsMask) === rhsMask;
}

export function decodeFd(
  lhsMask: bigint,
  rhsMask: bigint,
  attributes: readonly string[],
): FD {
  return {
    lhs: decodeMask(lhsMask, attributes),
    rhs: decodeMask(rhsMask, attributes),
  };
}
