import {
  computeClosureMask,
  decodeMask,
  encodeSchema,
  encodeSet,
  type EncodedFd,
} from './closure';
import { areFdSetsEquivalent } from './equivalence';
import { findMinimalCover, validateMinimalCover, validateNonRedundantCover } from './minimalCover';
import { canonicalizeAttributeList, resolveLimits } from './parser';
import {
  InvalidQuestionError,
  LimitExceededError,
  type FD,
  type FdEngineOptions,
  type ProjectionResult,
  type ProjectionValidation,
  type ProjectionValidationMode,
} from './types';

/**
 * Computes the true projection Π_S(F) = { X -> Y ∈ F+ | XY ⊆ S }.
 * Discovers indirect FDs derived through attributes outside S.
 */
export function projectFds(
  attributes: readonly string[],
  fds: readonly FD[],
  subSchema: readonly string[],
  options?: FdEngineOptions,
): ProjectionResult {
  const limits = resolveLimits(options?.limits);
  const schema = encodeSchema(attributes, fds, { allowEmptyLhs: options?.allowEmptyLhs });
  const subAttrs = canonicalizeAttributeList(subSchema, schema.lookup, 'lược đồ con S');
  if (subAttrs.length === 0) {
    throw new InvalidQuestionError('Lược đồ con S để tính hình chiếu phải khác rỗng.');
  }

  const subMask = encodeSet(subAttrs, schema.attrToBit);
  const orderedSub = decodeMask(subMask, schema.attributes);
  const subBits = orderedSub.map((a) => schema.attrToBit.get(a)!);

  const projectedEncoded: EncodedFd[] = [];
  const rawBasis: FD[] = [];
  const superkeysOfSMasks: bigint[] = [];
  let testedSubsetsCount = 0;
  let prunedSubsetsCount = 0;
  let visitedNodes = 0;

  // Handle empty LHS if explicitly allowed
  if (options?.allowEmptyLhs) {
    testedSubsetsCount += 1;
    const emptyClosureOnS =
      computeClosureMask(schema.fds, 0n, limits, 'projectFds') & subMask;
    if (emptyClosureOnS !== 0n) {
      const rhsAttrs = decodeMask(emptyClosureOnS, schema.attributes);
      for (const a of rhsAttrs) {
        const fd: FD = { lhs: [], rhs: [a] };
        rawBasis.push(fd);
        projectedEncoded.push({ lhsMask: 0n, rhsMask: schema.attrToBit.get(a)!, fd });
      }
      if (emptyClosureOnS === subMask) {
        superkeysOfSMasks.push(0n);
      }
    }
  }

  const visitSubsets = (startIdx: number, remaining: number, curMask: bigint): void => {
    visitedNodes += 1;
    if (visitedNodes > limits.maxSearchNodes) {
      throw new LimitExceededError(
        'projectFds',
        'maxSearchNodes',
        limits.maxSearchNodes,
        visitedNodes,
      );
    }

    if (superkeysOfSMasks.some((sk) => (curMask & sk) === sk)) {
      prunedSubsetsCount += 1;
      return;
    }

    if (remaining === 0) {
      testedSubsetsCount += 1;
      if (testedSubsetsCount > limits.maxProjectionStates) {
        throw new LimitExceededError(
          'projectFds',
          'maxProjectionStates',
          limits.maxProjectionStates,
          testedSubsetsCount,
        );
      }

      const closureOnS =
        computeClosureMask(schema.fds, curMask, limits, 'projectFds') & subMask;
      const projClosure = computeClosureMask(
        projectedEncoded,
        curMask,
        limits,
        'projectFds.basis',
      );
      const newMask = closureOnS & ~projClosure;

      if (newMask !== 0n) {
        const lhsAttrs = decodeMask(curMask, schema.attributes);
        const addedAttrs = decodeMask(newMask, schema.attributes);
        for (const a of addedAttrs) {
          const fd: FD = { lhs: lhsAttrs, rhs: [a] };
          rawBasis.push(fd);
          projectedEncoded.push({
            lhsMask: curMask,
            rhsMask: schema.attrToBit.get(a)!,
            fd,
          });
        }
      }

      if (closureOnS === subMask) {
        superkeysOfSMasks.push(curMask);
      }
      return;
    }

    for (let idx = startIdx; idx <= subBits.length - remaining; idx += 1) {
      visitSubsets(idx + 1, remaining - 1, curMask | subBits[idx]);
    }
  };

  for (let size = 1; size < subBits.length; size += 1) {
    visitSubsets(0, size, 0n);
  }

  const minimalBasis =
    rawBasis.length > 0
      ? findMinimalCover(orderedSub, rawBasis, options).minimalCover
      : [];

  return {
    subSchema: orderedSub,
    fds: rawBasis,
    minimalBasis,
    testedSubsetsCount,
    prunedSubsetsCount,
  };
}

/**
 * Checks whether a student-submitted FD set on S is valid for Π_S(F) under the requested mode.
 */
export function validateProjectionAnswer(
  attributes: readonly string[],
  fds: readonly FD[],
  subSchema: readonly string[],
  submittedFds: readonly FD[],
  mode: ProjectionValidationMode = 'equivalent',
  options?: FdEngineOptions,
): ProjectionValidation {
  const proj = projectFds(attributes, fds, subSchema, options);
  const subSet = new Set(proj.subSchema);
  const outOfScope = new Set<string>();

  for (const fd of submittedFds) {
    for (const a of [...fd.lhs, ...fd.rhs]) {
      if (!subSet.has(a)) {
        outOfScope.add(a);
      }
    }
  }

  const outOfScopeAttributes = Array.from(outOfScope);
  if (outOfScopeAttributes.length > 0) {
    return {
      isValid: false,
      mode,
      allAttributesInSubSchema: false,
      outOfScopeAttributes,
      equivalentToProjection: false,
    };
  }

  const equivalence = areFdSetsEquivalent(
    proj.subSchema,
    proj.minimalBasis,
    submittedFds,
    options,
  );

  if (!equivalence.equivalent) {
    return {
      isValid: false,
      mode,
      allAttributesInSubSchema: true,
      outOfScopeAttributes: [],
      equivalentToProjection: false,
      equivalence,
    };
  }

  if (mode === 'equivalent') {
    return {
      isValid: true,
      mode,
      allAttributesInSubSchema: true,
      outOfScopeAttributes: [],
      equivalentToProjection: true,
      equivalence,
    };
  }

  if (mode === 'minimal_cover') {
    const coverCheck = validateMinimalCover(
      proj.subSchema,
      proj.minimalBasis,
      submittedFds,
      options,
    );
    return {
      isValid: coverCheck.isMinimalCover,
      mode,
      allAttributesInSubSchema: true,
      outOfScopeAttributes: [],
      equivalentToProjection: true,
      equivalence,
      coverCheck,
    };
  }

  if (mode === 'non_redundant') {
    const coverCheck = validateNonRedundantCover(
      proj.subSchema,
      proj.minimalBasis,
      submittedFds,
      options,
    );
    return {
      isValid: coverCheck.isNonRedundantCover,
      mode,
      allAttributesInSubSchema: true,
      outOfScopeAttributes: [],
      equivalentToProjection: true,
      equivalence,
      coverCheck,
    };
  }

  // 'full_closure_non_trivial': every non-trivial X -> A in Π_S(F) must appear directly
  const schemaOnS = encodeSchema(proj.subSchema, submittedFds, {
    allowEmptyLhs: options?.allowEmptyLhs,
  });
  const limits = resolveLimits(options?.limits);
  const directPairs = new Set<string>();
  for (const fd of submittedFds) {
    const lhsKey = [...new Set(fd.lhs)]
      .sort((a, b) => proj.subSchema.indexOf(a) - proj.subSchema.indexOf(b))
      .join('\u0001');
    for (const r of fd.rhs) {
      if (!fd.lhs.includes(r)) {
        directPairs.add(`${lhsKey}->${r}`);
      }
    }
  }

  // Verify every subset X ⊂ S has all derived non-trivial attributes in directPairs
  let allFullPresent = true;
  const subMask = schemaOnS.allMask;
  const subBits = proj.subSchema.map((a) => schemaOnS.attrToBit.get(a)!);
  let checked = 0;

  const checkAllSubsets = (startIdx: number, remaining: number, curMask: bigint): void => {
    if (!allFullPresent) return;
    if (remaining === 0) {
      checked += 1;
      if (checked > limits.maxProjectionStates) {
        throw new LimitExceededError(
          'validateProjectionAnswer',
          'maxProjectionStates',
          limits.maxProjectionStates,
          checked,
        );
      }
      const closureMask =
        computeClosureMask(schemaOnS.fds, curMask, limits, 'validateProjectionAnswer') &
        subMask;
      const nonTrivialMask = closureMask & ~curMask;
      if (nonTrivialMask !== 0n) {
        const lhsAttrs = decodeMask(curMask, proj.subSchema);
        const lhsKey = lhsAttrs.join('\u0001');
        const rhsAttrs = decodeMask(nonTrivialMask, proj.subSchema);
        for (const r of rhsAttrs) {
          if (!directPairs.has(`${lhsKey}->${r}`)) {
            allFullPresent = false;
            return;
          }
        }
      }
      return;
    }
    for (let idx = startIdx; idx <= subBits.length - remaining; idx += 1) {
      checkAllSubsets(idx + 1, remaining - 1, curMask | subBits[idx]);
    }
  };

  const startSize = options?.allowEmptyLhs ? 0 : 1;
  for (let size = startSize; size < subBits.length && allFullPresent; size += 1) {
    checkAllSubsets(0, size, 0n);
  }

  return {
    isValid: allFullPresent,
    mode,
    allAttributesInSubSchema: true,
    outOfScopeAttributes: [],
    equivalentToProjection: true,
    equivalence,
  };
}
