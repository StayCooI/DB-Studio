import {
  computeClosureMask,
  decodeMask,
  encodeSchema,
  encodeSet,
} from './closure';
import { findAllCandidateKeys, isCandidateKey, isSuperkey } from './keys';
import { canonicalizeAttributeList, formatAttributeSet, formatFd, resolveLimits } from './parser';
import {
  InvalidQuestionError,
  LimitExceededError,
  type FD,
  type FdEngineOptions,
  type NfViolation,
  type NormalFormLevel,
  type NormalFormResult,
  type PartialDependencyViolation,
} from './types';

function findPartialDependenciesForKey(
  schema: ReturnType<typeof encodeSchema>,
  keyAttrs: readonly string[],
  nonPrimeMask: bigint,
  limits: ReturnType<typeof resolveLimits>,
  allowEmptyLhs?: boolean,
): PartialDependencyViolation[] {
  const keyBits = keyAttrs.map((a) => schema.attrToBit.get(a)!);
  const violations: PartialDependencyViolation[] = [];
  // Track minimal (determinantMask, attrBit) pairs so we don't duplicate supersets
  const minimalDetsByAttr = new Map<string, bigint[]>();
  let checkedStates = 0;

  if (allowEmptyLhs && nonPrimeMask !== 0n) {
    const emptyClosure = computeClosureMask(schema.fds, 0n, limits, 'evaluateNormalForms');
    const hitNonPrime = emptyClosure & nonPrimeMask;
    if (hitNonPrime !== 0n) {
      const closureList = decodeMask(emptyClosure, schema.attributes);
      for (const dep of decodeMask(hitNonPrime, schema.attributes)) {
        minimalDetsByAttr.set(dep, [0n]);
        violations.push({
          key: [...keyAttrs],
          determinant: [],
          dependent: dep,
          closure: closureList,
          derivedFromDirectFd: schema.fds.some(
            (efd) => efd.lhsMask === 0n && (efd.rhsMask & schema.attrToBit.get(dep)!) !== 0n,
          ),
        });
      }
    }
  }

  const visitProperSubsets = (
    startIdx: number,
    remaining: number,
    curMask: bigint,
  ): void => {
    if (remaining === 0) {
      checkedStates += 1;
      if (checkedStates > limits.maxKeySearchStates) {
        throw new LimitExceededError(
          'evaluateNormalForms.2NF',
          'maxKeySearchStates',
          limits.maxKeySearchStates,
          checkedStates,
        );
      }

      const closureMask = computeClosureMask(
        schema.fds,
        curMask,
        limits,
        'evaluateNormalForms.2NF',
      );
      const hitNonPrime = closureMask & nonPrimeMask;
      if (hitNonPrime !== 0n) {
        const detAttrs = decodeMask(curMask, schema.attributes);
        const closureAttrs = decodeMask(closureMask, schema.attributes);
        for (const dep of decodeMask(hitNonPrime, schema.attributes)) {
          const prevDets = minimalDetsByAttr.get(dep) ?? [];
          if (prevDets.some((prev) => (curMask & prev) === prev)) {
            continue;
          }
          prevDets.push(curMask);
          minimalDetsByAttr.set(dep, prevDets);
          const depBit = schema.attrToBit.get(dep)!;
          const direct = schema.fds.some(
            (efd) => (efd.lhsMask & curMask) === efd.lhsMask && (efd.rhsMask & depBit) !== 0n,
          );
          violations.push({
            key: [...keyAttrs],
            determinant: detAttrs,
            dependent: dep,
            closure: closureAttrs,
            derivedFromDirectFd: direct,
          });
        }
      }
      return;
    }

    for (let idx = startIdx; idx <= keyBits.length - remaining; idx += 1) {
      visitProperSubsets(idx + 1, remaining - 1, curMask | keyBits[idx]);
    }
  };

  for (let size = 1; size < keyBits.length; size += 1) {
    visitProperSubsets(0, size, 0n);
  }

  return violations;
}

export interface EvaluateNormalFormsOptions extends FdEngineOptions {
  declaredPrimaryKey?: readonly string[];
  assumed1NF?: boolean;
}

/**
 * Evaluates 1NF/2NF/3NF/BCNF and identifies exact violations (including derived 2NF violations).
 */
export function evaluateNormalForms(
  attributes: readonly string[],
  fds: readonly FD[],
  options?: EvaluateNormalFormsOptions,
): NormalFormResult {
  const limits = resolveLimits(options?.limits);
  const assumed1NF = options?.assumed1NF ?? true;
  const schema = encodeSchema(attributes, fds, { allowEmptyLhs: options?.allowEmptyLhs });

  const keysRes = findAllCandidateKeys(attributes, fds, options);
  const candidateKeys = keysRes.keys;

  let primeMask = 0n;
  for (const key of candidateKeys) {
    primeMask |= encodeSet(key, schema.attrToBit);
  }
  const nonPrimeMask = schema.allMask & ~primeMask;
  const primeAttributes = decodeMask(primeMask, schema.attributes);
  const nonPrimeAttributes = decodeMask(nonPrimeMask, schema.attributes);
  const primeSet = new Set(primeAttributes);

  let declaredPrimaryKeyReport: NormalFormResult['declaredPrimaryKey'];
  if (options?.declaredPrimaryKey !== undefined) {
    const pkCanonical = canonicalizeAttributeList(
      options.declaredPrimaryKey,
      schema.lookup,
      'khóa chính được chỉ định',
    );
    if (pkCanonical.length === 0) {
      throw new InvalidQuestionError('Khóa chính được chỉ định không được rỗng.');
    }
    const pkIsSuper = isSuperkey(attributes, fds, pkCanonical, options);
    const pkIsCand = pkIsSuper && isCandidateKey(attributes, fds, pkCanonical, options);
    if (!pkIsSuper) {
      throw new InvalidQuestionError(
        `Khóa chính được chỉ định ${formatAttributeSet(pkCanonical)} không phải là siêu khóa của lược đồ.`,
      );
    }
    const pkOrderMask = encodeSet(pkCanonical, schema.attrToBit);
    const pkOrdered = decodeMask(pkOrderMask, schema.attributes);
    const pkPartial = findPartialDependenciesForKey(
      schema,
      pkOrdered,
      nonPrimeMask,
      limits,
      options?.allowEmptyLhs,
    );
    declaredPrimaryKeyReport = {
      attributes: pkOrdered,
      isSuperkey: pkIsSuper,
      isCandidateKey: pkIsCand,
      in2NFWrtDeclaredPk: pkPartial.length === 0,
      partialDependenciesOnDeclaredPk: pkPartial,
    };
  }

  // Check 2NF across all candidate keys via closures of proper subsets (catches derived violations)
  const partialDependencies: PartialDependencyViolation[] = [];
  for (const key of candidateKeys) {
    partialDependencies.push(
      ...findPartialDependenciesForKey(
        schema,
        key,
        nonPrimeMask,
        limits,
        options?.allowEmptyLhs,
      ),
    );
  }

  // Check 3NF and BCNF on all non-trivial FDs in F (mathematically complete for F+ as well)
  const violations3NF: NfViolation[] = [];
  const violationsBCNF: NfViolation[] = [];
  const transitiveDependencies: NormalFormResult['transitiveDependencies'] = [];

  for (const efd of schema.fds) {
    const nonTrivialMask = efd.rhsMask & ~efd.lhsMask;
    if (nonTrivialMask === 0n) continue;

    const lhsClosure = computeClosureMask(
      schema.fds,
      efd.lhsMask,
      limits,
      'evaluateNormalForms.3NF_BCNF',
    );
    const lhsIsSuperkey = lhsClosure === schema.allMask;
    const nonTrivialAttrs = decodeMask(nonTrivialMask, schema.attributes);

    if (!lhsIsSuperkey) {
      violationsBCNF.push({
        fd: { lhs: [...efd.fd.lhs], rhs: nonTrivialAttrs },
        violatedNf: 'BCNF',
        determinantIsSuperkey: false,
        dependentIsPrime: nonTrivialAttrs.every((a) => primeSet.has(a)),
        reason: `${formatFd({ lhs: efd.fd.lhs, rhs: nonTrivialAttrs })} có vế trái không phải là siêu khóa.`,
      });

      for (const rhsAttr of nonTrivialAttrs) {
        if (!primeSet.has(rhsAttr)) {
          const singleFd: FD = { lhs: [...efd.fd.lhs], rhs: [rhsAttr] };
          violations3NF.push({
            fd: singleFd,
            violatedNf: '3NF',
            determinantIsSuperkey: false,
            dependentIsPrime: false,
            reason: `${formatFd(singleFd)} có vế trái không phải siêu khóa và ${rhsAttr} là thuộc tính không khóa.`,
          });

          const refKey = declaredPrimaryKeyReport?.attributes ?? candidateKeys[0] ?? [];
          transitiveDependencies.push({
            key: refKey,
            via: [...efd.fd.lhs],
            dependent: rhsAttr,
          });
        }
      }
    }
  }

  const in2NF = assumed1NF && partialDependencies.length === 0;
  const in3NF = in2NF && violations3NF.length === 0;
  const inBCNF = in3NF && violationsBCNF.length === 0;

  let highestNf: NormalFormLevel;
  if (!assumed1NF) {
    highestNf = 'NON_1NF';
  } else if (inBCNF) {
    highestNf = 'BCNF';
  } else if (in3NF) {
    highestNf = '3NF';
  } else if (in2NF) {
    highestNf = '2NF';
  } else {
    highestNf = '1NF';
  }

  const assumptions = assumed1NF
    ? [
        'Giả định lược đồ đã đạt 1NF (thuộc tính nguyên tố) vì chỉ có dữ kiện phụ thuộc hàm, không có thông tin miền giá trị.',
      ]
    : [
        'Lược đồ chưa được xác nhận đạt 1NF (không đủ dữ kiện miền giá trị nguyên tố hoặc được đánh dấu chưa đạt 1NF).',
      ];

  return {
    highestNf,
    assumed1NF,
    oneNfVerified: false,
    assumptions,
    candidateKeys,
    primeAttributes,
    nonPrimeAttributes,
    declaredPrimaryKey: declaredPrimaryKeyReport,
    in2NF,
    in3NF,
    inBCNF,
    partialDependencies,
    transitiveDependencies,
    violations3NF,
    violationsBCNF,
  };
}
