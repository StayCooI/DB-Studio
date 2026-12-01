import type { FD } from '@/types/spec';

/**
 * Independent brute-force reference implementation for small schemas (n <= 7).
 * Used ONLY in tests to cross-check production FD Engine algorithms without circular logic.
 */

export function refClosure(
  attributes: readonly string[],
  fds: readonly FD[],
  seed: readonly string[],
): string[] {
  const cur = new Set(seed);
  let changed = true;
  while (changed) {
    changed = false;
    for (const fd of fds) {
      if (fd.lhs.every((a) => cur.has(a))) {
        for (const r of fd.rhs) {
          if (!cur.has(r)) {
            cur.add(r);
            changed = true;
          }
        }
      }
    }
  }
  return attributes.filter((a) => cur.has(a));
}

function allSubsets(items: readonly string[]): string[][] {
  const res: string[][] = [[]];
  for (const item of items) {
    const len = res.length;
    for (let i = 0; i < len; i += 1) {
      res.push([...res[i], item]);
    }
  }
  return res;
}

function setEq(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sb = new Set(b);
  return a.every((x) => sb.has(x));
}

function isSubset(sub: readonly string[], sup: readonly string[]): boolean {
  const s = new Set(sup);
  return sub.every((x) => s.has(x));
}

export function refAllCandidateKeys(
  attributes: readonly string[],
  fds: readonly FD[],
): string[][] {
  const subsets = allSubsets(attributes);
  const superkeys = subsets.filter((s) =>
    setEq(refClosure(attributes, fds, s), attributes),
  );
  const keys = superkeys.filter(
    (k) => !superkeys.some((other) => other.length < k.length && isSubset(other, k)),
  );
  return keys;
}

export function refFPlusSingletons(
  attributes: readonly string[],
  fds: readonly FD[],
): FD[] {
  const result: FD[] = [];
  for (const subset of allSubsets(attributes)) {
    const cl = refClosure(attributes, fds, subset);
    for (const a of cl) {
      result.push({ lhs: subset, rhs: [a] });
    }
  }
  return result;
}

export function refAreEquivalent(
  attributes: readonly string[],
  fdsA: readonly FD[],
  fdsB: readonly FD[],
): boolean {
  for (const subset of allSubsets(attributes)) {
    const clA = refClosure(attributes, fdsA, subset);
    const clB = refClosure(attributes, fdsB, subset);
    if (!setEq(clA, clB)) return false;
  }
  return true;
}

export function refIsMinimalCover(
  attributes: readonly string[],
  origFds: readonly FD[],
  candFds: readonly FD[],
): boolean {
  if (!refAreEquivalent(attributes, origFds, candFds)) return false;
  for (let i = 0; i < candFds.length; i += 1) {
    const fd = candFds[i];
    if (fd.rhs.length !== 1) return false;
    // Extraneous LHS check
    for (const a of fd.lhs) {
      const reduced = fd.lhs.filter((x) => x !== a);
      if (reduced.length === 0) continue;
      const modified = candFds.map((f, idx) =>
        idx === i ? { lhs: reduced, rhs: f.rhs } : f,
      );
      if (refAreEquivalent(attributes, candFds, modified)) return false;
    }
    // Redundant FD check
    const without = candFds.filter((_, idx) => idx !== i);
    if (refAreEquivalent(attributes, candFds, without)) return false;
  }
  return true;
}

export function refProjectFds(
  attributes: readonly string[],
  fds: readonly FD[],
  subSchema: readonly string[],
): FD[] {
  const subSet = new Set(subSchema);
  return refFPlusSingletons(attributes, fds).filter(
    (fd) =>
      fd.lhs.length > 0 &&
      fd.lhs.every((a) => subSet.has(a)) &&
      fd.rhs.every((a) => subSet.has(a)) &&
      !fd.lhs.includes(fd.rhs[0]),
  );
}

export function refHighestNormalForm(
  attributes: readonly string[],
  fds: readonly FD[],
): '1NF' | '2NF' | '3NF' | 'BCNF' {
  const keys = refAllCandidateKeys(attributes, fds);
  const prime = new Set(keys.flat());
  const nonPrime = attributes.filter((a) => !prime.has(a));
  const fPlus = refFPlusSingletons(attributes, fds);

  const isSuperkey = (x: readonly string[]) =>
    setEq(refClosure(attributes, fds, x), attributes);

  let isBcnf = true;
  let is3nf = true;
  let is2nf = true;

  for (const fd of fPlus) {
    const rhs = fd.rhs[0];
    if (fd.lhs.includes(rhs)) continue; // trivial
    const sk = isSuperkey(fd.lhs);
    const rhsPrime = prime.has(rhs);
    if (!sk) {
      isBcnf = false;
      if (!rhsPrime) {
        is3nf = false;
      }
    }
    if (nonPrime.includes(rhs)) {
      const isPartial = keys.some(
        (k) => fd.lhs.length < k.length && isSubset(fd.lhs, k),
      );
      if (isPartial) {
        is2nf = false;
      }
    }
  }

  if (isBcnf) return 'BCNF';
  if (is3nf) return '3NF';
  if (is2nf) return '2NF';
  return '1NF';
}

export function refTestDependencyPreservation(
  attributes: readonly string[],
  fds: readonly FD[],
  decomposition: readonly (readonly string[])[],
): boolean {
  const projectedUnion: FD[] = [];
  for (const sub of decomposition) {
    projectedUnion.push(...refProjectFds(attributes, fds, sub));
  }
  return refAreEquivalent(attributes, fds, projectedUnion);
}

/**
 * Completely independent string-grid reference implementation of Chase (Algorithm 5).
 * Uses naive pairwise row scans and lexicographic `a` / `b` symbol comparison without
 * sharing any code with `src/engine/fd/chase.ts`.
 */
export function refChaseAlgorithm5(
  attributes: readonly string[],
  fds: readonly FD[],
  decomposition: readonly (readonly string[])[],
): {
  isLossless: boolean;
  allARowNumbers1Based: number[];
  finalMatrix: string[][];
} {
  const attrIdx = new Map(attributes.map((a, i) => [a, i]));
  const grid: string[][] = decomposition.map((sub, rIdx) => {
    const subSet = new Set(sub);
    return attributes.map((attr, cIdx) =>
      subSet.has(attr) ? `a:${cIdx + 1}` : `b:${rIdx + 1}:${cIdx + 1}`,
    );
  });

  const pickWinner = (sym1: string, sym2: string): string => {
    const isA1 = sym1.startsWith('a:');
    const isA2 = sym2.startsWith('a:');
    if (isA1) return sym1;
    if (isA2) return sym2;
    const [, r1, c1] = sym1.split(':').map(Number);
    const [, r2, c2] = sym2.split(':').map(Number);
    if (r1 !== r2) return r1 < r2 ? sym1 : sym2;
    return c1 <= c2 ? sym1 : sym2;
  };

  let changed = true;
  while (changed) {
    changed = false;
    for (const fd of fds) {
      const lhsCols = fd.lhs.map((a) => attrIdx.get(a)!);
      const rhsCols = fd.rhs.map((a) => attrIdx.get(a)!);
      for (let i = 0; i < grid.length; i += 1) {
        for (let j = i + 1; j < grid.length; j += 1) {
          const agree = lhsCols.every((c) => grid[i][c] === grid[j][c]);
          if (!agree) continue;
          for (const c of rhsCols) {
            if (grid[i][c] !== grid[j][c]) {
              const sOld1 = grid[i][c];
              const sOld2 = grid[j][c];
              const winner = pickWinner(sOld1, sOld2);
              for (let r = 0; r < grid.length; r += 1) {
                if (grid[r][c] === sOld1 || grid[r][c] === sOld2) {
                  if (grid[r][c] !== winner) {
                    grid[r][c] = winner;
                    changed = true;
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  const normalizedMatrix = grid.map((row) =>
    row.map((cell) => {
      if (cell.startsWith('a:')) return `a${cell.slice(2)}`;
      const [, r, c] = cell.split(':');
      return grid.length >= 10 || attributes.length >= 10 ? `b_${r}_${c}` : `b${r}${c}`;
    }),
  );

  const allARowNumbers1Based: number[] = [];
  for (let r = 0; r < grid.length; r += 1) {
    if (grid[r].every((cell) => cell.startsWith('a:'))) {
      allARowNumbers1Based.push(r + 1);
    }
  }

  return {
    isLossless: allARowNumbers1Based.length > 0,
    allARowNumbers1Based,
    finalMatrix: normalizedMatrix,
  };
}

/**
 * Semantic verification for lossless join:
 * Builds a concrete relation instance `r` from a Chase final matrix (replacing each distinct symbol
 * with a distinct integer), checks that `r` satisfies ALL FDs in F, computes the natural join
 * of projections Π_{R_i}(r), and verifies whether the all-`a` tuple exists in `r` (lossless) or is
 * spurious (lossy).
 */
export function refSemanticJoinCheck(
  attributes: readonly string[],
  fds: readonly FD[],
  decomposition: readonly (readonly string[])[],
  finalChaseMatrix: readonly (readonly string[])[],
): {
  relationSatisfiesAllFds: boolean;
  joinContainsAllATuple: boolean;
  allATupleInRelation: boolean;
} {
  // Map every symbol in finalChaseMatrix to an integer, assigning 0 to `a_j` in column j
  const symToInt = new Map<string, number>();
  let nextVal = 1;

  const tuples: number[][] = finalChaseMatrix.map((row) =>
    row.map((cell, colIdx) => {
      if (cell === `a${colIdx + 1}`) return 0;
      const key = `${colIdx}:${cell}`;
      let v = symToInt.get(key);
      if (v === undefined) {
        v = nextVal;
        nextVal += 1;
        symToInt.set(key, v);
      }
      return v;
    }),
  );

  // Check if `tuples` satisfies every FD in F
  const attrIndex = new Map(attributes.map((a, i) => [a, i]));
  let relationSatisfiesAllFds = true;
  for (const fd of fds) {
    for (let i = 0; i < tuples.length; i += 1) {
      for (let j = i + 1; j < tuples.length; j += 1) {
        const sameLhs = fd.lhs.every(
          (a) => tuples[i][attrIndex.get(a)!] === tuples[j][attrIndex.get(a)!],
        );
        if (sameLhs) {
          const sameRhs = fd.rhs.every(
            (a) => tuples[i][attrIndex.get(a)!] === tuples[j][attrIndex.get(a)!],
          );
          if (!sameRhs) relationSatisfiesAllFds = false;
        }
      }
    }
  }

  // Natural join of Π_{R_i}(r) starting from tuple set on first sub-schema
  const subIdxLists = decomposition.map((sub) => sub.map((a) => attrIndex.get(a)!));
  let joined: (number | null)[][] = [];
  // Seed from R1 tuples
  for (const t of tuples) {
    const row: (number | null)[] = new Array(attributes.length).fill(null);
    for (const c of subIdxLists[0]) row[c] = t[c];
    joined.push(row);
  }

  for (let s = 1; s < subIdxLists.length; s += 1) {
    const cols = subIdxLists[s];
    const nextJoined: (number | null)[][] = [];
    for (const leftRow of joined) {
      for (const rightTuple of tuples) {
        let compatible = true;
        for (const c of cols) {
          if (leftRow[c] !== null && leftRow[c] !== rightTuple[c]) {
            compatible = false;
            break;
          }
        }
        if (compatible) {
          const merged = [...leftRow];
          for (const c of cols) merged[c] = rightTuple[c];
          nextJoined.push(merged);
        }
      }
    }
    // Deduplicate
    const seen = new Set<string>();
    joined = nextJoined.filter((r) => {
      const k = r.join(',');
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  const joinContainsAllATuple = joined.some((row) => row.every((v) => v === 0));
  const allATupleInRelation = tuples.some((row) => row.every((v) => v === 0));

  return {
    relationSatisfiesAllFds,
    joinContainsAllATuple,
    allATupleInRelation,
  };
}
