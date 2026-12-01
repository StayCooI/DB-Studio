import { describe, expect, it } from 'vitest';
import {
  computeClosure,
  evaluateNormalForms,
  findAllCandidateKeys,
  findMinimalCover,
  projectFds,
  testLosslessJoinChase,
  type FD,
} from '@/engine/fd';

interface BenchmarkCase {
  label: string;
  attributes: string[];
  fds: FD[];
  closureSeed: string[];
  subSchema: string[];
  decomposition: string[][];
}

const BENCHMARK_CASES: BenchmarkCase[] = [
  {
    label: '5 attributes (GK2 Q4 style)',
    attributes: ['A', 'B', 'C', 'D', 'E'],
    fds: [
      { lhs: ['B', 'D'], rhs: ['A', 'C'] },
      { lhs: ['C'], rhs: ['E'] },
      { lhs: ['D'], rhs: ['B'] },
      { lhs: ['E'], rhs: ['A'] },
      { lhs: ['A', 'B'], rhs: ['C', 'D'] },
    ],
    closureSeed: ['B', 'D'],
    subSchema: ['A', 'C', 'E'],
    decomposition: [
      ['A', 'B', 'C'],
      ['C', 'D', 'E'],
      ['A', 'D'],
    ],
  },
  {
    label: '8 attributes (GK2 2021.2 style)',
    attributes: ['A', 'B', 'C', 'D', 'E', 'G', 'H', 'K'],
    fds: [
      { lhs: ['A', 'B', 'K'], rhs: ['E', 'G', 'H'] },
      { lhs: ['D', 'G'], rhs: ['C', 'H', 'K'] },
      { lhs: ['A', 'D'], rhs: ['G', 'H'] },
      { lhs: ['B', 'K'], rhs: ['E', 'C'] },
      { lhs: ['C', 'H'], rhs: ['A', 'B'] },
    ],
    closureSeed: ['A', 'D'],
    subSchema: ['A', 'C', 'E', 'G', 'H'],
    decomposition: [
      ['A', 'B', 'G', 'H', 'K'],
      ['C', 'D', 'G', 'H', 'K'],
      ['A', 'D', 'G'],
      ['A', 'B', 'D'],
      ['B', 'C', 'E', 'K'],
    ],
  },
  {
    label: '10 attributes (multi-key TG chain)',
    attributes: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9', 'A10'],
    fds: [
      { lhs: ['A1', 'A2'], rhs: ['A3', 'A4'] },
      { lhs: ['A3', 'A4'], rhs: ['A5', 'A6'] },
      { lhs: ['A5', 'A2'], rhs: ['A1', 'A7'] },
      { lhs: ['A6', 'A7'], rhs: ['A8', 'A9'] },
      { lhs: ['A8'], rhs: ['A10'] },
      { lhs: ['A9', 'A10'], rhs: ['A3'] },
    ],
    closureSeed: ['A1', 'A2'],
    subSchema: ['A1', 'A3', 'A5', 'A7', 'A9', 'A10'],
    decomposition: [
      ['A1', 'A2', 'A3', 'A4'],
      ['A3', 'A4', 'A5', 'A6'],
      ['A5', 'A2', 'A7'],
      ['A6', 'A7', 'A8', 'A9', 'A10'],
    ],
  },
  {
    label: '14 attributes (stress case with cycles + 5 sub-schemas)',
    attributes: [
      'A1',
      'A2',
      'A3',
      'A4',
      'A5',
      'A6',
      'A7',
      'A8',
      'A9',
      'A10',
      'A11',
      'A12',
      'A13',
      'A14',
    ],
    fds: [
      { lhs: ['A1', 'A2'], rhs: ['A3', 'A4'] },
      { lhs: ['A3'], rhs: ['A5'] },
      { lhs: ['A4', 'A5'], rhs: ['A6', 'A7'] },
      { lhs: ['A6'], rhs: ['A3'] },
      { lhs: ['A7', 'A8'], rhs: ['A9', 'A10'] },
      { lhs: ['A9'], rhs: ['A11'] },
      { lhs: ['A10', 'A11'], rhs: ['A12'] },
      { lhs: ['A12'], rhs: ['A8'] },
      { lhs: ['A11', 'A12'], rhs: ['A13', 'A14'] },
      { lhs: ['A13', 'A14'], rhs: ['A1'] },
    ],
    closureSeed: ['A1', 'A2', 'A8'],
    subSchema: ['A1', 'A3', 'A5', 'A7', 'A9', 'A11', 'A13', 'A14'],
    decomposition: [
      ['A1', 'A2', 'A3', 'A4', 'A5'],
      ['A4', 'A5', 'A6', 'A7'],
      ['A7', 'A8', 'A9', 'A10', 'A11'],
      ['A10', 'A11', 'A12'],
      ['A11', 'A12', 'A13', 'A14'],
    ],
  },
  {
    label: '12 attributes worst-case (6 pairwise cycles = 64 keys, 10-attr projection)',
    attributes: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9', 'A10', 'A11', 'A12'],
    fds: [
      { lhs: ['A1'], rhs: ['A2'] },
      { lhs: ['A2'], rhs: ['A1'] },
      { lhs: ['A3'], rhs: ['A4'] },
      { lhs: ['A4'], rhs: ['A3'] },
      { lhs: ['A5'], rhs: ['A6'] },
      { lhs: ['A6'], rhs: ['A5'] },
      { lhs: ['A7'], rhs: ['A8'] },
      { lhs: ['A8'], rhs: ['A7'] },
      { lhs: ['A9'], rhs: ['A10'] },
      { lhs: ['A10'], rhs: ['A9'] },
      { lhs: ['A11'], rhs: ['A12'] },
      { lhs: ['A12'], rhs: ['A11'] },
    ],
    closureSeed: ['A1', 'A3', 'A5'],
    subSchema: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9', 'A10'],
    decomposition: [
      ['A1', 'A2', 'A3', 'A4'],
      ['A3', 'A4', 'A5', 'A6'],
      ['A5', 'A6', 'A7', 'A8'],
      ['A7', 'A8', 'A9', 'A10'],
      ['A9', 'A10', 'A11', 'A12'],
    ],
  },
];

function measureMs(fn: () => void, iterations = 20): number {
  // Warmup
  fn();
  const start = performance.now();
  for (let i = 0; i < iterations; i += 1) {
    fn();
  }
  return (performance.now() - start) / iterations;
}

describe('FD Engine Performance Benchmarks', () => {
  it('benchmarks 5, 8, 10, and 14 attribute schemas within responsive client budgets', () => {
    const rows: Record<string, Record<string, string>> = {};

    for (const c of BENCHMARK_CASES) {
      const iters = c.attributes.length >= 14 ? 5 : 20;
      const closureMs = measureMs(
        () => computeClosure(c.attributes, c.fds, c.closureSeed),
        iters,
      );
      const keysMs = measureMs(
        () => findAllCandidateKeys(c.attributes, c.fds),
        iters,
      );
      const mcMs = measureMs(() => findMinimalCover(c.attributes, c.fds), iters);
      const projMs = measureMs(
        () => projectFds(c.attributes, c.fds, c.subSchema),
        iters,
      );
      const nfMs = measureMs(
        () => evaluateNormalForms(c.attributes, c.fds),
        iters,
      );
      const chaseMs = measureMs(
        () => testLosslessJoinChase(c.attributes, c.fds, c.decomposition),
        iters,
      );

      rows[c.label] = {
        closure: `${closureMs.toFixed(3)} ms`,
        allKeys: `${keysMs.toFixed(3)} ms`,
        minimalCover: `${mcMs.toFixed(3)} ms`,
        projection: `${projMs.toFixed(3)} ms`,
        normalForm: `${nfMs.toFixed(3)} ms`,
        chase: `${chaseMs.toFixed(3)} ms`,
      };

      // Every operation on exam/stress schemas must complete well under 250ms
      expect(closureMs).toBeLessThan(50);
      expect(keysMs).toBeLessThan(250);
      expect(mcMs).toBeLessThan(100);
      expect(projMs).toBeLessThan(250);
      expect(nfMs).toBeLessThan(250);
      expect(chaseMs).toBeLessThan(100);
    }

    console.info('FD_BENCHMARK_RESULTS_JSON=' + JSON.stringify(rows));
  });
});
