import {
  canonicalizeAttributeList,
  resolveLimits,
  validateRelationSchema,
  type AttributeLookup,
} from './parser';
import {
  InvalidQuestionError,
  LimitExceededError,
  type ClosureCardinalityItem,
  type ClosureCardinalityResult,
  type ClosureResult,
  type ClosureStep,
  type FD,
  type FdEngineLimits,
  type FdEngineOptions,
} from './types';

export interface EncodedFd {
  lhsMask: bigint;
  rhsMask: bigint;
  fd: FD;
}

export interface EncodedSchema {
  attributes: string[];
  lookup: AttributeLookup;
  attrToBit: Map<string, bigint>;
  allMask: bigint;
  fds: EncodedFd[];
}

export function encodeSet(attrs: readonly string[], attrToBit: Map<string, bigint>): bigint {
  let mask = 0n;
  for (const a of attrs) {
    const bit = attrToBit.get(a);
    if (bit !== undefined) mask |= bit;
  }
  return mask;
}

export function decodeMask(mask: bigint, attributes: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < attributes.length; i += 1) {
    if ((mask & (1n << BigInt(i))) !== 0n) {
      out.push(attributes[i]);
    }
  }
  return out;
}

export function popcountMask(mask: bigint): number {
  let count = 0;
  let cur = mask;
  while (cur > 0n) {
    cur &= cur - 1n;
    count += 1;
  }
  return count;
}

export function encodeSchema(
  attributes: readonly string[],
  fds: readonly FD[],
  options?: { allowEmptyLhs?: boolean },
): EncodedSchema {
  const { lookup, attributes: normAttrs, fds: normFds } = validateRelationSchema(
    attributes,
    fds,
    options,
  );
  const attrToBit = new Map<string, bigint>();
  let allMask = 0n;
  for (let i = 0; i < normAttrs.length; i += 1) {
    const bit = 1n << BigInt(i);
    attrToBit.set(normAttrs[i], bit);
    allMask |= bit;
  }

  const encodedFds: EncodedFd[] = normFds.map((fd) => ({
    lhsMask: encodeSet(fd.lhs, attrToBit),
    rhsMask: encodeSet(fd.rhs, attrToBit),
    fd,
  }));

  return {
    attributes: normAttrs,
    lookup,
    attrToBit,
    allMask,
    fds: encodedFds,
  };
}

/** Fast internal bitmask closure for search loops (pure, zero mutation). */
export function computeClosureMask(
  encodedFds: readonly EncodedFd[],
  initialMask: bigint,
  limits: FdEngineLimits,
  algorithmName = 'computeClosure',
): bigint {
  let closure = initialMask;
  let iterations = 0;
  let changed = true;

  while (changed) {
    iterations += 1;
    if (iterations > limits.maxClosureIterations) {
      throw new LimitExceededError(
        algorithmName,
        'maxClosureIterations',
        limits.maxClosureIterations,
        iterations,
      );
    }
    changed = false;
    for (let i = 0; i < encodedFds.length; i += 1) {
      const fd = encodedFds[i];
      if ((closure & fd.lhsMask) === fd.lhsMask) {
        const next = closure | fd.rhsMask;
        if (next !== closure) {
          closure = next;
          changed = true;
        }
      }
    }
  }

  return closure;
}

/**
 * Algorithm 1 (C4.pdf p.14-15): Computes X+ under F with step-by-step trace.
 */
export function computeClosure(
  attributes: readonly string[],
  fds: readonly FD[],
  targetSet: readonly string[],
  options?: FdEngineOptions,
): ClosureResult {
  const limits = resolveLimits(options?.limits);
  const schema = encodeSchema(attributes, fds, { allowEmptyLhs: options?.allowEmptyLhs });
  const initialAttrs = canonicalizeAttributeList(
    targetSet,
    schema.lookup,
    'tập thuộc tính cần tính bao đóng',
  );
  // Canonicalize initialAttrs in schema attribute order without mutating input
  const initialMask = encodeSet(initialAttrs, schema.attrToBit);
  const canonicalInitial = decodeMask(initialMask, schema.attributes);

  let currentMask = initialMask;
  const steps: ClosureStep[] = [];
  let traceTruncated = false;
  let iterations = 0;
  let changed = true;

  while (changed) {
    iterations += 1;
    if (iterations > limits.maxClosureIterations) {
      throw new LimitExceededError(
        'computeClosure',
        'maxClosureIterations',
        limits.maxClosureIterations,
        iterations,
      );
    }
    changed = false;

    for (let i = 0; i < schema.fds.length; i += 1) {
      const efd = schema.fds[i];
      if ((currentMask & efd.lhsMask) === efd.lhsMask) {
        const diff = efd.rhsMask & ~currentMask;
        if (diff !== 0n) {
          currentMask |= diff;
          changed = true;
          if (steps.length < limits.maxTraceEntries) {
            steps.push({
              stepIndex: steps.length + 1,
              fdIndex: i,
              fd: { lhs: [...efd.fd.lhs], rhs: [...efd.fd.rhs] },
              added: decodeMask(diff, schema.attributes),
              closureAfter: decodeMask(currentMask, schema.attributes),
            });
          } else {
            traceTruncated = true;
          }
        }
      }
    }
  }

  return {
    initial: canonicalInitial,
    closure: decodeMask(currentMask, schema.attributes),
    steps,
    traceTruncated,
  };
}

/**
 * Computes closures for named sets V_i and orders them by cardinality (with tie groups).
 */
export function compareClosureCardinalities(
  attributes: readonly string[],
  fds: readonly FD[],
  sets: readonly { label: string; attributes: readonly string[] }[],
  order: 'asc' | 'desc',
  options?: FdEngineOptions,
): ClosureCardinalityResult {
  if (!Array.isArray(sets) || sets.length === 0) {
    throw new InvalidQuestionError('Danh sách tập V_i để so sánh lực lượng phải khác rỗng.');
  }

  const seenLabels = new Set<string>();
  const items: ClosureCardinalityItem[] = [];

  for (let i = 0; i < sets.length; i += 1) {
    const item = sets[i];
    const label = typeof item?.label === 'string' ? item.label.trim() : '';
    if (!label) {
      throw new InvalidQuestionError(`Nhãn tập V_${i + 1} không hợp lệ.`);
    }
    if (seenLabels.has(label)) {
      throw new InvalidQuestionError(`Nhãn "${label}" bị trùng lặp.`);
    }
    seenLabels.add(label);

    const res = computeClosure(attributes, fds, item.attributes, options);
    items.push({
      label,
      attributes: res.initial,
      closure: res.closure,
      cardinality: res.closure.length,
      steps: res.steps,
    });
  }

  const sorted = [...items].sort((a, b) =>
    order === 'desc' ? b.cardinality - a.cardinality : a.cardinality - b.cardinality,
  );

  const tieGroups: string[][] = [];
  for (const item of sorted) {
    const lastGroup = tieGroups[tieGroups.length - 1];
    if (lastGroup) {
      const ref = sorted.find((x) => x.label === lastGroup[0]);
      if (ref && ref.cardinality === item.cardinality) {
        lastGroup.push(item.label);
        continue;
      }
    }
    tieGroups.push([item.label]);
  }

  return {
    order,
    items: sorted,
    tieGroups,
  };
}
