import { testLosslessJoinChase } from './chase';
import {
  computeClosure,
  computeClosureMask,
  decodeMask,
  encodeSchema,
  encodeSet,
} from './closure';
import { findMinimalKey } from './keys';
import { findMinimalCover } from './minimalCover';
import { evaluateNormalForms } from './normalForms';
import {
  canonicalizeAttributeList,
  formatAttributeSet,
  resolveLimits,
  validateRelationSchema,
} from './parser';
import { projectFds } from './projection';
import {
  InvalidQuestionError,
  type DecompositionResult,
  type DecompositionValidation,
  type DependencyPreservationResult,
  type FD,
  type FdEngineOptions,
  type NormalFormLevel,
  type SubSchemaReport,
} from './types';

function nfMeetsTarget(actual: NormalFormLevel, target: '3NF' | 'BCNF'): boolean {
  if (target === '3NF') {
    return actual === '3NF' || actual === 'BCNF';
  }
  return actual === 'BCNF';
}

/**
 * Checks dependency preservation: (Π_R1(F) U ... U Π_Rk(F))+ = F+
 * using polynomial closure-across-projections (exact without exponential FD enumeration).
 */
export function testDependencyPreservation(
  attributes: readonly string[],
  fds: readonly FD[],
  decomposition: readonly (readonly string[])[],
  options?: FdEngineOptions,
): DependencyPreservationResult {
  const limits = resolveLimits(options?.limits);
  const schema = encodeSchema(attributes, fds, { allowEmptyLhs: options?.allowEmptyLhs });

  if (!Array.isArray(decomposition) || decomposition.length === 0) {
    throw new InvalidQuestionError('Phép tách phải có ít nhất một lược đồ con.');
  }

  const subMasks: bigint[] = [];
  for (let i = 0; i < decomposition.length; i += 1) {
    const sub = canonicalizeAttributeList(
      decomposition[i],
      schema.lookup,
      `lược đồ con R_${i + 1}`,
    );
    if (sub.length === 0) {
      throw new InvalidQuestionError(`Lược đồ con R_${i + 1} không được rỗng.`);
    }
    subMasks.push(encodeSet(sub, schema.attrToBit));
  }

  const missingFds: DependencyPreservationResult['missingFds'] = [];

  for (const efd of schema.fds) {
    let resultMask = efd.lhsMask;
    let changed = true;

    while (changed) {
      changed = false;
      for (const subMask of subMasks) {
        const localClosure = computeClosureMask(
          schema.fds,
          resultMask & subMask,
          limits,
          'testDependencyPreservation',
        );
        const addedOnSub = localClosure & subMask & ~resultMask;
        if (addedOnSub !== 0n) {
          resultMask |= addedOnSub;
          changed = true;
        }
      }
    }

    const missingMask = efd.rhsMask & ~resultMask;
    if (missingMask !== 0n) {
      missingFds.push({
        fd: { lhs: [...efd.fd.lhs], rhs: [...efd.fd.rhs] },
        closureInProjectedUnion: decodeMask(resultMask, schema.attributes),
        missingRhs: decodeMask(missingMask, schema.attributes),
      });
    }
  }

  return {
    isPreserving: missingFds.length === 0,
    missingFds,
    checkedFdsCount: schema.fds.length,
  };
}

function removeSubsumedSchemas(schemas: readonly string[][]): string[][] {
  const sets = schemas.map((s) => new Set(s));
  const kept: string[][] = [];
  for (let i = 0; i < schemas.length; i += 1) {
    const isSubsumed = sets.some((other, j) => {
      if (i === j) return false;
      if (other.size < sets[i].size) return false;
      if (other.size === sets[i].size && j > i) return false; // keep first if equal
      for (const attr of sets[i]) {
        if (!other.has(attr)) return false;
      }
      return true;
    });
    if (!isSubsumed) {
      kept.push(schemas[i]);
    }
  }
  return kept;
}

function buildSubSchemaReports(
  attributes: readonly string[],
  fds: readonly FD[],
  schemas: readonly string[][],
  options?: FdEngineOptions,
): SubSchemaReport[] {
  return schemas.map((sub) => {
    const proj = projectFds(attributes, fds, sub, options);
    const nf = evaluateNormalForms(proj.subSchema, proj.minimalBasis, {
      assumed1NF: true,
      limits: options?.limits,
      allowEmptyLhs: options?.allowEmptyLhs,
    });
    return {
      schema: proj.subSchema,
      projectedFds: proj.minimalBasis,
      highestNf: nf.highestNf,
    };
  });
}

/**
 * 3NF Synthesis (C4.pdf p.46-48):
 * Guarantees attribute preservation, lossless join, dependency preservation, and 3NF on every sub-schema.
 */
export function synthesize3NF(
  attributes: readonly string[],
  fds: readonly FD[],
  options?: FdEngineOptions,
): DecompositionResult {
  const limits = resolveLimits(options?.limits);
  const { attributes: normAttrs, fds: normFds } = validateRelationSchema(attributes, fds, {
    allowEmptyLhs: options?.allowEmptyLhs,
  });

  const mcRes = findMinimalCover(normAttrs, normFds, options);
  const mc = mcRes.minimalCover;
  const steps: string[] = [];
  steps.push(`Bước 1: Tìm phủ tối thiểu Fc gồm ${mc.length} phụ thuộc hàm.`);

  // Group by identical LHS
  const orderMap = new Map(normAttrs.map((a, i) => [a, i]));
  const grouped = new Map<string, Set<string>>();
  for (const fd of mc) {
    const key = fd.lhs.join('\u0001');
    const bucket = grouped.get(key) ?? new Set(fd.lhs);
    for (const r of fd.rhs) bucket.add(r);
    grouped.set(key, bucket);
  }

  let schemas: string[][] = Array.from(grouped.values()).map((set) =>
    Array.from(set).sort((a, b) => (orderMap.get(a) ?? 0) - (orderMap.get(b) ?? 0)),
  );
  schemas = removeSubsumedSchemas(schemas);
  steps.push(
    `Bước 2: Nhóm các PTH cùng vế trái trong Fc tạo ${schemas.length} lược đồ con.`,
  );

  // Check if any schema already contains a candidate key (equivalently is a superkey of U)
  const enc = encodeSchema(normAttrs, normFds, { allowEmptyLhs: options?.allowEmptyLhs });
  const hasKeySchema = schemas.some((sub) => {
    const mask = encodeSet(sub, enc.attrToBit);
    return computeClosureMask(enc.fds, mask, limits, 'synthesize3NF') === enc.allMask;
  });

  if (!hasKeySchema) {
    const minKey = findMinimalKey(normAttrs, normFds, options).key;
    schemas.push(minKey);
    schemas = removeSubsumedSchemas(schemas);
    steps.push(
      `Bước 3: Chưa có lược đồ con nào chứa khóa của R, bổ sung lược đồ chứa khóa tối thiểu ${formatAttributeSet(minKey)}.`,
    );
  } else {
    steps.push('Bước 3: Đã có lược đồ con chứa khóa tối thiểu của R, giữ nguyên phép tách.');
  }

  const unionSet = new Set(schemas.flat());
  const coversAllAttributes = normAttrs.every((a) => unionSet.has(a));
  const lossless = testLosslessJoinChase(normAttrs, normFds, schemas, options);
  const depPres = testDependencyPreservation(normAttrs, normFds, schemas, options);
  const subSchemaReports = buildSubSchemaReports(normAttrs, normFds, schemas, options);
  const allSubSchemasSatisfyTargetNf = subSchemaReports.every((r) =>
    nfMeetsTarget(r.highestNf, '3NF'),
  );

  return {
    targetNf: '3NF',
    schemas,
    steps,
    coversAllAttributes,
    isLossless: lossless.isLossless,
    isDepPreserving: depPres.isPreserving,
    allSubSchemasSatisfyTargetNf,
    subSchemaReports,
  };
}

/**
 * BCNF Decomposition (C4.pdf p.34 binary lossless split loop).
 * Guarantees lossless join and BCNF on every sub-schema (dependency preservation is NOT always possible).
 */
export function decomposeToBCNF(
  attributes: readonly string[],
  fds: readonly FD[],
  options?: FdEngineOptions,
): DecompositionResult {
  const { attributes: normAttrs, fds: normFds } = validateRelationSchema(attributes, fds, {
    allowEmptyLhs: options?.allowEmptyLhs,
  });

  const orderMap = new Map(normAttrs.map((a, i) => [a, i]));
  const queue: string[][] = [[...normAttrs]];
  const finished: string[][] = [];
  const steps: string[] = [];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const proj = projectFds(normAttrs, normFds, cur, options);
    const nf = evaluateNormalForms(proj.subSchema, proj.minimalBasis, {
      assumed1NF: true,
      limits: options?.limits,
      allowEmptyLhs: options?.allowEmptyLhs,
    });

    if (nf.inBCNF || nf.violationsBCNF.length === 0) {
      finished.push(proj.subSchema);
      continue;
    }

    // Pick deterministic violation (shortest LHS first)
    const sortedViolations = [...nf.violationsBCNF].sort(
      (a, b) => a.fd.lhs.length - b.fd.lhs.length,
    );
    const chosen = sortedViolations[0];
    const closureOnCur = computeClosure(
      proj.subSchema,
      proj.minimalBasis,
      chosen.fd.lhs,
      options,
    ).closure;

    const lhsSet = new Set(chosen.fd.lhs);
    const closureSet = new Set(closureOnCur);
    const s1 = proj.subSchema.filter((a) => closureSet.has(a));
    const s2 = proj.subSchema.filter((a) => lhsSet.has(a) || !closureSet.has(a));

    steps.push(
      `Tách ${formatAttributeSet(proj.subSchema)} theo vi phạm BCNF ${formatAttributeSet(chosen.fd.lhs)} → ${formatAttributeSet(chosen.fd.rhs)} thành R₁=${formatAttributeSet(s1)} và R₂=${formatAttributeSet(s2)}.`,
    );

    queue.push(s1, s2);
  }

  const orderedFinished = finished.map((s) =>
    [...s].sort((a, b) => (orderMap.get(a) ?? 0) - (orderMap.get(b) ?? 0)),
  );
  const schemas = removeSubsumedSchemas(orderedFinished);

  const unionSet = new Set(schemas.flat());
  const coversAllAttributes = normAttrs.every((a) => unionSet.has(a));
  const lossless = testLosslessJoinChase(normAttrs, normFds, schemas, options);
  const depPres = testDependencyPreservation(normAttrs, normFds, schemas, options);
  const subSchemaReports = buildSubSchemaReports(normAttrs, normFds, schemas, options);
  const allSubSchemasSatisfyTargetNf = subSchemaReports.every((r) =>
    nfMeetsTarget(r.highestNf, 'BCNF'),
  );

  return {
    targetNf: 'BCNF',
    schemas,
    steps,
    coversAllAttributes,
    isLossless: lossless.isLossless,
    isDepPreserving: depPres.isPreserving,
    allSubSchemasSatisfyTargetNf,
    subSchemaReports,
  };
}

/**
 * Validates any student-proposed decomposition against coverage, lossless join,
 * dependency preservation (if required), and target normal form (on Π_{Ri}(F)).
 */
export function validateDecomposition(
  attributes: readonly string[],
  fds: readonly FD[],
  submittedSchemas: readonly (readonly string[])[],
  requirements: {
    targetNf: '3NF' | 'BCNF';
    requireLossless: boolean;
    requireDepPreserving: boolean;
  },
  options?: FdEngineOptions,
): DecompositionValidation {
  const { lookup, attributes: normAttrs, fds: normFds } = validateRelationSchema(
    attributes,
    fds,
    { allowEmptyLhs: options?.allowEmptyLhs },
  );

  if (!Array.isArray(submittedSchemas) || submittedSchemas.length === 0) {
    return {
      isValid: false,
      coversAllAttributes: false,
      missingAttributes: [...normAttrs],
      extraAttributes: [],
      hasEmptySubSchema: true,
      isLossless: false,
      isDepPreserving: false,
      allSubSchemasSatisfyTargetNf: false,
      violatingSubSchemas: [],
    };
  }

  const canonicalSubs: string[][] = [];
  const extraSet = new Set<string>();
  let hasEmptySubSchema = false;

  for (const sub of submittedSchemas) {
    if (!Array.isArray(sub) || sub.length === 0) {
      hasEmptySubSchema = true;
      continue;
    }
    const validSub: string[] = [];
    for (const raw of sub) {
      const resolved = lookup.exactSet.has(raw)
        ? raw
        : lookup.lowerToCanonical.get(raw.toLowerCase()) ?? null;
      if (!resolved) {
        extraSet.add(raw);
      } else if (!validSub.includes(resolved)) {
        validSub.push(resolved);
      }
    }
    if (validSub.length === 0) {
      hasEmptySubSchema = true;
    } else {
      canonicalSubs.push(validSub);
    }
  }

  const coveredSet = new Set(canonicalSubs.flat());
  const missingAttributes = normAttrs.filter((a) => !coveredSet.has(a));
  const extraAttributes = Array.from(extraSet);
  const coversAllAttributes =
    !hasEmptySubSchema && missingAttributes.length === 0 && extraAttributes.length === 0;

  if (!coversAllAttributes) {
    return {
      isValid: false,
      coversAllAttributes: false,
      missingAttributes,
      extraAttributes,
      hasEmptySubSchema,
      isLossless: false,
      isDepPreserving: false,
      allSubSchemasSatisfyTargetNf: false,
      violatingSubSchemas: [],
    };
  }

  const lossless = testLosslessJoinChase(normAttrs, normFds, canonicalSubs, options);
  const depPres = testDependencyPreservation(normAttrs, normFds, canonicalSubs, options);
  const subSchemaReports = buildSubSchemaReports(normAttrs, normFds, canonicalSubs, options);
  const violatingSubSchemas = subSchemaReports.filter(
    (r) => !nfMeetsTarget(r.highestNf, requirements.targetNf),
  );
  const allSubSchemasSatisfyTargetNf = violatingSubSchemas.length === 0;

  const isValid =
    coversAllAttributes &&
    allSubSchemasSatisfyTargetNf &&
    (!requirements.requireLossless || lossless.isLossless) &&
    (!requirements.requireDepPreserving || depPres.isPreserving);

  return {
    isValid,
    coversAllAttributes,
    missingAttributes,
    extraAttributes,
    hasEmptySubSchema,
    isLossless: lossless.isLossless,
    isDepPreserving: depPres.isPreserving,
    allSubSchemasSatisfyTargetNf,
    violatingSubSchemas,
  };
}
