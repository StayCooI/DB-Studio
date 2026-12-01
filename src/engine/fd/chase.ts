import { computeClosure } from './closure';
import { areAttributeSetsEqual } from './equivalence';
import { canonicalizeAttributeList, resolveLimits, validateRelationSchema } from './parser';
import {
  InvalidQuestionError,
  LimitExceededError,
  type BinaryLosslessResult,
  type ChaseChange,
  type ChaseResult,
  type ChaseStep,
  type FD,
  type FdEngineOptions,
} from './types';

interface InternalChaseCell {
  isA: boolean;
  /** -1 when isA === true; otherwise initialRow * 100_000 + col for deterministic tie-breaking */
  rank: number;
  label: string;
}

function makeBLabel(row1Based: number, col1Based: number, useUnderscore: boolean): string {
  return useUnderscore ? `b_${row1Based}_${col1Based}` : `b${row1Based}${col1Based}`;
}

function snapshotMatrix(matrix: readonly InternalChaseCell[][]): string[][] {
  return matrix.map((row) => row.map((cell) => cell.label));
}

/**
 * Algorithm 5 (C4.pdf p.35-36): Chase tableau test for lossless join across k sub-schemas.
 * Preserves the exact row order of `decomposition` so 1-based row numbers match exam questions.
 */
export function testLosslessJoinChase(
  attributes: readonly string[],
  fds: readonly FD[],
  decomposition: readonly (readonly string[])[],
  options?: FdEngineOptions,
): ChaseResult {
  const limits = resolveLimits(options?.limits);
  const { lookup, attributes: normAttrs, fds: normFds } = validateRelationSchema(
    attributes,
    fds,
    { allowEmptyLhs: options?.allowEmptyLhs },
  );

  if (!Array.isArray(decomposition) || decomposition.length === 0) {
    throw new InvalidQuestionError('Phép tách phải có ít nhất một lược đồ con.');
  }

  const k = decomposition.length;
  const n = normAttrs.length;
  if (k * n > limits.maxChaseCells) {
    throw new LimitExceededError(
      'testLosslessJoinChase',
      'maxChaseCells',
      limits.maxChaseCells,
      k * n,
    );
  }

  const normalizedDecomp: string[][] = [];
  const decompSets: Set<string>[] = [];
  for (let i = 0; i < k; i += 1) {
    const sub = canonicalizeAttributeList(
      decomposition[i],
      lookup,
      `lược đồ con R_${i + 1}`,
    );
    if (sub.length === 0) {
      throw new InvalidQuestionError(`Lược đồ con R_${i + 1} không được rỗng.`);
    }
    normalizedDecomp.push(sub);
    decompSets.push(new Set(sub));
  }

  const useUnderscore = k >= 10 || n >= 10;
  const attrIndexMap = new Map(normAttrs.map((a, idx) => [a, idx]));

  const matrix: InternalChaseCell[][] = normalizedDecomp.map((_, rowIdx) =>
    normAttrs.map((attr, colIdx) => {
      if (decompSets[rowIdx].has(attr)) {
        return {
          isA: true,
          rank: -1,
          label: `a${colIdx + 1}`,
        };
      }
      return {
        isA: false,
        rank: (rowIdx + 1) * 100_000 + (colIdx + 1),
        label: makeBLabel(rowIdx + 1, colIdx + 1, useUnderscore),
      };
    }),
  );

  const initialMatrix = snapshotMatrix(matrix);
  const steps: ChaseStep[] = [];
  let traceTruncated = false;
  let traceCellsUsed = k * n; // include initialMatrix snapshot footprint
  let iterations = 0;
  let changed = true;

  while (changed) {
    iterations += 1;
    if (iterations > limits.maxChaseIterations) {
      throw new LimitExceededError(
        'testLosslessJoinChase',
        'maxChaseIterations',
        limits.maxChaseIterations,
        iterations,
      );
    }
    changed = false;

    for (const fd of normFds) {
      const lhsIndices = fd.lhs.map((a) => attrIndexMap.get(a)!);
      const rhsIndices = fd.rhs.map((a) => attrIndexMap.get(a)!);

      // Group rows that agree on all LHS columns
      const groups = new Map<string, number[]>();
      for (let r = 0; r < k; r += 1) {
        const key = lhsIndices.map((col) => matrix[r][col].label).join('\u0001');
        const list = groups.get(key);
        if (list) list.push(r);
        else groups.set(key, [r]);
      }

      for (const rowIndices of groups.values()) {
        if (rowIndices.length < 2) continue;

        const stepChanges: ChaseChange[] = [];

        for (const colIdx of rhsIndices) {
          // Determine winning symbol (priority to `a_j`, else smallest deterministic rank)
          let winner = matrix[rowIndices[0]][colIdx];
          const replacedLabels = new Set<string>();
          for (const rIdx of rowIndices) {
            const cell = matrix[rIdx][colIdx];
            if (cell.rank < winner.rank) {
              winner = cell;
            }
            replacedLabels.add(cell.label);
          }

          if (replacedLabels.size <= 1) continue;

          // Unify all occurrences of the equated symbols across column `colIdx`
          for (let r = 0; r < k; r += 1) {
            const cur = matrix[r][colIdx];
            if (cur.label !== winner.label && replacedLabels.has(cur.label)) {
              stepChanges.push({
                row1Based: r + 1,
                colAttribute: normAttrs[colIdx],
                from: cur.label,
                to: winner.label,
              });
              matrix[r][colIdx] = { ...winner };
            }
          }
        }

        if (stepChanges.length > 0) {
          changed = true;
          if (
            !traceTruncated &&
            steps.length < limits.maxTraceEntries &&
            traceCellsUsed + k * n <= limits.maxChaseTraceCells
          ) {
            traceCellsUsed += k * n;
            steps.push({
              stepIndex: steps.length + 1,
              pass: iterations,
              fd: { lhs: [...fd.lhs], rhs: [...fd.rhs] },
              matchedRowIndices1Based: rowIndices.map((r) => r + 1),
              changes: stepChanges,
              matrixSnapshot: snapshotMatrix(matrix),
            });
          } else {
            traceTruncated = true;
          }
        }
      }
    }
  }

  const finalMatrix = snapshotMatrix(matrix);
  const allARowNumbers1Based: number[] = [];
  for (let r = 0; r < k; r += 1) {
    if (matrix[r].every((cell) => cell.isA)) {
      allARowNumbers1Based.push(r + 1);
    }
  }

  return {
    isLossless: allARowNumbers1Based.length > 0,
    allARowNumbers1Based,
    attributes: normAttrs,
    decomposition: normalizedDecomp,
    initialMatrix,
    finalMatrix,
    steps,
    iterations,
    traceTruncated,
  };
}

/**
 * Binary Lossless Join Theorem (C4.pdf p.34) for 2 sub-schemas R1(U1), R2(U2).
 */
export function testBinaryLosslessJoin(
  attributes: readonly string[],
  fds: readonly FD[],
  r1: readonly string[],
  r2: readonly string[],
  options?: FdEngineOptions,
): BinaryLosslessResult {
  const { lookup, attributes: normAttrs, fds: normFds } = validateRelationSchema(
    attributes,
    fds,
    { allowEmptyLhs: options?.allowEmptyLhs },
  );
  const u1 = canonicalizeAttributeList(r1, lookup, 'lược đồ con R1');
  const u2 = canonicalizeAttributeList(r2, lookup, 'lược đồ con R2');
  if (u1.length === 0 || u2.length === 0) {
    throw new InvalidQuestionError('Hai lược đồ con R1 và R2 phải khác rỗng.');
  }

  const set1 = new Set(u1);
  const set2 = new Set(u2);
  const unionAttrs = normAttrs.filter((a) => set1.has(a) || set2.has(a));
  const coversAllAttributes = areAttributeSetsEqual(unionAttrs, normAttrs);

  const intersection = normAttrs.filter((a) => set1.has(a) && set2.has(a));
  const leftDiff = normAttrs.filter((a) => set1.has(a) && !set2.has(a));
  const rightDiff = normAttrs.filter((a) => set2.has(a) && !set1.has(a));

  if (!coversAllAttributes) {
    return {
      coversAllAttributes,
      intersection,
      leftDiff,
      rightDiff,
      intersectionClosure: [...intersection],
      satisfiesLeft: false,
      satisfiesRight: false,
      isLossless: false,
    };
  }

  // Compute (U1 ∩ U2)+ even when intersection is empty (supports allowEmptyLhs: true)
  const closureRes = computeClosure(normAttrs, normFds, intersection, options);
  const closureSet = new Set(closureRes.closure);
  const satisfiesLeft = leftDiff.every((a) => closureSet.has(a));
  const satisfiesRight = rightDiff.every((a) => closureSet.has(a));

  return {
    coversAllAttributes,
    intersection,
    leftDiff,
    rightDiff,
    intersectionClosure: closureRes.closure,
    satisfiesLeft,
    satisfiesRight,
    isLossless: satisfiesLeft || satisfiesRight,
  };
}
