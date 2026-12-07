import { describe, expect, it } from 'vitest';
import {
  areFdSetsEquivalent,
  classifyAttributesTnTdTg,
  compareClosureCardinalities,
  computeClosure,
  decomposeToBCNF,
  evaluateNormalForms,
  findAllCandidateKeys,
  findMinimalCover,
  findMinimalKey,
  findNonRedundantCover,
  getPublicFeedback,
  gradeFdQuestion,
  isCandidateKey,
  isFdEntailed,
  isSuperkey,
  parseAttributeSetInput,
  parseDecompositionInput,
  parseFdListInput,
  parseKeyListInput,
  projectFds,
  synthesize3NF,
  testBinaryLosslessJoin,
  testDependencyPreservation,
  testLosslessJoinChase,
  toDemoGradeResult,
  validateDecomposition,
  validateMinimalCover,
  validateProjectionAnswer,
  type FD,
  type FdQuestion,
} from '@/engine/fd';
import {
  refAllCandidateKeys,
  refAreEquivalent,
  refChaseAlgorithm5,
  refClosure,
  refHighestNormalForm,
  refIsMinimalCover,
  refProjectFds,
  refSemanticJoinCheck,
  refTestDependencyPreservation,
} from './fd-engine-reference';

function deepFreeze<T>(obj: T): T {
  if (obj && typeof obj === 'object') {
    Object.freeze(obj);
    for (const val of Object.values(obj as Record<string, unknown>)) {
      deepFreeze(val);
    }
  }
  return obj;
}

const dummySource = {
  exam: null,
  year: null,
  shift: null,
  questionNumber: null,
  isSynthetic: true,
  note: 'Test fixture',
  materialId: null,
  page: null,
  derivedFrom: null,
};

const dummyHints = { level1: 'h1', level2: 'h2', solution: 'sol' };
const dummyVerif = { status: 'verified' as const, method: 'manual' as const, notes: null };

function makeBaseQuestion(id: string, type: FdQuestion['type']) {
  return {
    schemaVersion: 1 as const,
    id,
    type,
    chapterId: 'ch4',
    topicIds: ['test'],
    title: id,
    prompt: id,
    source: dummySource,
    hints: dummyHints,
    relatedKnowledgeIds: [],
    verification: dummyVerif,
  };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('FD Parser & Schema Validation', () => {
  it('parses single-char, multi-char, arrows, whitespace, and empty sets cleanly', () => {
    const attrs = ['A', 'B', 'C', 'D'];
    expect(parseAttributeSetInput(' { d, b , A } ', attrs)).toEqual({
      ok: true,
      value: ['A', 'B', 'D'],
    });
    expect(parseAttributeSetInput('CBA', attrs)).toEqual({
      ok: true,
      value: ['A', 'B', 'C'],
    });
    expect(parseAttributeSetInput('∅', attrs, { allowEmpty: true })).toEqual({
      ok: true,
      value: [],
    });
    expect(parseAttributeSetInput('∅', attrs, { allowEmpty: false })).toMatchObject({
      ok: false,
      error: { code: 'EMPTY_SET_NOT_ALLOWED' },
    });

    const multiAttrs = ['StudentID', 'Name', 'Birthday', 'Age', 'CourseID'];
    expect(parseAttributeSetInput('studentid, birthday', multiAttrs)).toEqual({
      ok: true,
      value: ['StudentID', 'Birthday'],
    });
    // Never splits multi-char typo into letters
    expect(parseAttributeSetInput('Sid', multiAttrs)).toMatchObject({
      ok: false,
      error: { code: 'UNKNOWN_ATTRIBUTE' },
    });
    // Rejects concatenated multi-char tokens without separator
    expect(parseAttributeSetInput('StudentIDName', multiAttrs)).toMatchObject({
      ok: false,
      error: { code: 'SYNTAX_ERROR' },
    });
  });

  it('rejects ambiguous concatenated syntax and distinguishes syntax vs unknown errors', () => {
    const ambiguousSchema = ['A', 'B', 'C', 'AB'];
    expect(parseAttributeSetInput('AB', ambiguousSchema)).toEqual({
      ok: true,
      value: ['AB'],
    });
    expect(parseAttributeSetInput('A, B, C', ambiguousSchema)).toEqual({
      ok: true,
      value: ['A', 'B', 'C'],
    });
    expect(parseAttributeSetInput('ABC', ambiguousSchema)).toMatchObject({
      ok: false,
      error: { code: 'AMBIGUOUS_ATTRIBUTE_SYNTAX' },
    });
    expect(parseAttributeSetInput('ABX', ambiguousSchema)).toMatchObject({
      ok: false,
      error: { code: 'UNKNOWN_ATTRIBUTE' },
    });
    expect(parseAttributeSetInput('{A, B', ambiguousSchema)).toMatchObject({
      ok: false,
      error: { code: 'SYNTAX_ERROR' },
    });
  });

  it('parses FD lists with -> and →, multi-char RHS lists, and catches ambiguous commas', () => {
    const attrs = ['student', 'name', 'birthday', 'age', 'advisor', 'department'];
    const res = parseFdListInput(
      'student → name, birthday, age; advisor -> department',
      attrs,
    );
    expect(res).toEqual({
      ok: true,
      value: [
        { lhs: ['student'], rhs: ['name', 'birthday', 'age'] },
        { lhs: ['advisor'], rhs: ['department'] },
      ],
    });

    const singleChar = ['A', 'B', 'C', 'D'];
    expect(parseFdListInput('A -> BC, B -> D', singleChar)).toEqual({
      ok: true,
      value: [
        { lhs: ['A'], rhs: ['B', 'C'] },
        { lhs: ['B'], rhs: ['D'] },
      ],
    });
    expect(parseFdListInput('A -> B, C, D -> A', singleChar)).toMatchObject({
      ok: false,
      error: { code: 'AMBIGUOUS_FD_SEPARATOR' },
    });
    expect(parseFdListInput('∅', singleChar, { allowEmptyFdSet: true })).toEqual({
      ok: true,
      value: [],
    });
  });

  it('parses key lists and decompositions in multiple notations', () => {
    const attrs = ['StudentID', 'CourseID', 'Email', 'Name'];
    expect(parseKeyListInput('(StudentID, CourseID), (Email)', attrs)).toEqual({
      ok: true,
      value: [['StudentID', 'CourseID'], ['Email']],
    });
    expect(
      parseDecompositionInput('R1(StudentID, Name), R2(StudentID, CourseID)', attrs),
    ).toEqual({
      ok: true,
      value: [
        ['StudentID', 'Name'],
        ['StudentID', 'CourseID'],
      ],
    });
    expect(parseDecompositionInput('ρ = (ADEH, ABC, CEG)', ['A', 'B', 'C', 'D', 'E', 'G', 'H'])).toEqual({
      ok: true,
      value: [
        ['A', 'D', 'E', 'H'],
        ['A', 'B', 'C'],
        ['C', 'E', 'G'],
      ],
    });
  });
});

describe('Algorithm 1: Attribute Closure & Armstrong Properties', () => {
  it('matches Co so du lieu C4.pdf p.15 example with exact step trace', () => {
    const attrs = deepFreeze(['A', 'B', 'C', 'D', 'E', 'F']);
    const fds: FD[] = deepFreeze([
      { lhs: ['A', 'B'], rhs: ['C'] },
      { lhs: ['B', 'C'], rhs: ['A', 'D'] },
      { lhs: ['D'], rhs: ['E'] },
      { lhs: ['C', 'F'], rhs: ['B'] },
    ]);

    const ab = computeClosure(attrs, fds, ['A', 'B']);
    expect(ab.closure).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect(ab.steps.map((s) => s.added)).toEqual([['C'], ['D'], ['E']]);

    const bc = computeClosure(attrs, fds, ['B', 'C']);
    expect(bc.closure).toEqual(['A', 'B', 'C', 'D', 'E']);

    const cd = computeClosure(attrs, fds, ['C', 'D']);
    expect(cd.closure).toEqual(['C', 'D', 'E']);
  });

  it('handles empty closure, cycles, redundant FDs, and unreferenced attributes without mutation', () => {
    const attrs = deepFreeze(['A', 'B', 'C', 'Z']);
    const fds: FD[] = deepFreeze([
      { lhs: ['A'], rhs: ['B'] },
      { lhs: ['B'], rhs: ['C'] },
      { lhs: ['C'], rhs: ['A'] },
      { lhs: ['A'], rhs: ['C'] },
    ]);

    expect(computeClosure(attrs, fds, []).closure).toEqual([]);
    expect(computeClosure(attrs, fds, ['B']).closure).toEqual(['A', 'B', 'C']);
    expect(computeClosure(attrs, fds, ['Z']).closure).toEqual(['Z']);
  });

  it('satisfies Armstrong axioms on closures', () => {
    const attrs = ['A', 'B', 'C', 'D', 'E'];
    const fds: FD[] = [
      { lhs: ['A'], rhs: ['B'] },
      { lhs: ['B', 'C'], rhs: ['D'] },
      { lhs: ['D'], rhs: ['E'] },
    ];
    // Reflexivity: X ⊆ X+
    expect(isFdEntailed(attrs, fds, { lhs: ['A', 'C'], rhs: ['A'] }).entailed).toBe(true);
    // Augmentation: A -> B => AC -> BC
    expect(isFdEntailed(attrs, fds, { lhs: ['A', 'C'], rhs: ['B', 'C'] }).entailed).toBe(true);
    // Pseudo-transitivity: A -> B & BC -> D => AC -> D
    expect(isFdEntailed(attrs, fds, { lhs: ['A', 'C'], rhs: ['D'] }).entailed).toBe(true);
    // Transitivity: AC -> D & D -> E => AC -> E
    expect(isFdEntailed(attrs, fds, { lhs: ['A', 'C'], rhs: ['E'] }).entailed).toBe(true);
  });
});

describe('Algorithm 2 & TN/TĐ/TG: Candidate Keys', () => {
  it('matches C4.pdf p.19 minimal key and p.21 TN/TĐ/TG classification', () => {
    const attrs = ['A', 'B', 'C', 'D', 'E'];
    const fds: FD[] = [
      { lhs: ['A', 'B'], rhs: ['C'] },
      { lhs: ['A', 'C'], rhs: ['B'] },
      { lhs: ['B', 'C'], rhs: ['D', 'E'] },
    ];

    const minKey = findMinimalKey(attrs, fds);
    expect(minKey.key).toEqual(['A', 'C']);

    const part = classifyAttributesTnTdTg(attrs, fds);
    expect(part.tn).toEqual(['A']);
    expect(part.td).toEqual(['D', 'E']);
    expect(part.tg).toEqual(['B', 'C']);
  });

  it('includes attributes absent from F in TN (C4.pdf p.21) and matches C4.pdf p.23', () => {
    // C4.pdf p.23
    const p23 = findAllCandidateKeys(
      ['A', 'B', 'C'],
      [
        { lhs: ['A', 'B'], rhs: ['C'] },
        { lhs: ['C'], rhs: ['A'] },
      ],
    );
    expect(p23.partition.tn).toEqual(['B']);
    expect(p23.partition.tg).toEqual(['A', 'C']);
    expect(p23.keys).toEqual([
      ['A', 'B'],
      ['B', 'C'],
    ]);

    // Attribute Z absent from F must be in TN and in every key
    const withUnref = findAllCandidateKeys(
      ['A', 'B', 'C', 'Z'],
      [
        { lhs: ['A', 'B'], rhs: ['C'] },
        { lhs: ['C'], rhs: ['A'] },
      ],
    );
    expect(withUnref.partition.tn).toEqual(['B', 'Z']);
    expect(withUnref.keys).toEqual([
      ['A', 'B', 'Z'],
      ['B', 'C', 'Z'],
    ]);
    expect(isSuperkey(['A', 'B', 'C', 'Z'], [{ lhs: ['C'], rhs: ['A'] }], ['A', 'B', 'C', 'Z'])).toBe(true);
    expect(isCandidateKey(['A', 'B', 'C', 'Z'], [{ lhs: ['A', 'B'], rhs: ['C'] }, { lhs: ['C'], rhs: ['A'] }], ['A', 'B', 'C', 'Z'])).toBe(false);
  });
});

describe('Equivalence, Non-Redundant Cover (Alg 3) & Minimal Cover (Alg 4)', () => {
  it('verifies C4.pdf p.26 non-equivalence and p.53 Bai 6 equivalence', () => {
    const p26 = areFdSetsEquivalent(
      ['A', 'B', 'C', 'D', 'E', 'F'],
      [
        { lhs: ['A', 'B'], rhs: ['C'] },
        { lhs: ['D'], rhs: ['E', 'F'] },
        { lhs: ['C'], rhs: ['B', 'D'] },
      ],
      [
        { lhs: ['A', 'C'], rhs: ['B'] },
        { lhs: ['D'], rhs: ['E', 'F'] },
        { lhs: ['B'], rhs: ['C', 'D'] },
      ],
    );
    expect(p26.equivalent).toBe(false);
    expect(p26.notEntailedByG.length).toBeGreaterThan(0);

    const b6 = areFdSetsEquivalent(
      ['A', 'B', 'C', 'D', 'E'],
      [
        { lhs: ['A'], rhs: ['B', 'C'] },
        { lhs: ['A'], rhs: ['D'] },
        { lhs: ['C', 'D'], rhs: ['E'] },
      ],
      [
        { lhs: ['A'], rhs: ['B', 'C', 'E'] },
        { lhs: ['A'], rhs: ['A', 'B', 'D'] },
        { lhs: ['C', 'D'], rhs: ['E'] },
      ],
    );
    expect(b6.equivalent).toBe(true);
  });

  it('distinguishes non-redundant cover (Alg 3) from minimal cover (Alg 4)', () => {
    const attrs = ['A', 'B', 'C'];
    const fds: FD[] = [
      { lhs: ['A'], rhs: ['B', 'C'] },
      { lhs: ['A', 'B'], rhs: ['C'] },
    ];
    const nonRed = findNonRedundantCover(attrs, fds);
    // Keeps multi-attribute RHS `A -> BC` while dropping redundant `AB -> C`
    expect(nonRed.fds).toEqual([{ lhs: ['A'], rhs: ['B', 'C'] }]);

    const minCov = findMinimalCover(attrs, fds);
    expect(minCov.minimalCover).toEqual([
      { lhs: ['A'], rhs: ['B'] },
      { lhs: ['A'], rhs: ['C'] },
    ]);
  });

  it('matches C4.pdf p.30 Ex1 & p.31 Ex2 minimal covers and accepts alternative minimal covers', () => {
    const ex1 = findMinimalCover(
      ['A', 'B', 'C'],
      [
        { lhs: ['A'], rhs: ['B', 'C'] },
        { lhs: ['B'], rhs: ['C'] },
        { lhs: ['A'], rhs: ['B'] },
        { lhs: ['A', 'B'], rhs: ['C'] },
      ],
    );
    expect(validateMinimalCover(['A', 'B', 'C'], [
      { lhs: ['A'], rhs: ['B', 'C'] },
      { lhs: ['B'], rhs: ['C'] },
    ], ex1.minimalCover).isMinimalCover).toBe(true);
    expect(ex1.minimalCover).toEqual([
      { lhs: ['A'], rhs: ['B'] },
      { lhs: ['B'], rhs: ['C'] },
    ]);

    const ex2Fds: FD[] = [
      { lhs: ['A'], rhs: ['B'] },
      { lhs: ['A', 'B', 'C', 'D'], rhs: ['E'] },
      { lhs: ['E', 'F'], rhs: ['G'] },
      { lhs: ['A', 'C', 'D', 'F'], rhs: ['E', 'G'] },
    ];
    const ex2 = findMinimalCover(['A', 'B', 'C', 'D', 'E', 'F', 'G'], ex2Fds);
    expect(ex2.minimalCover).toEqual([
      { lhs: ['A'], rhs: ['B'] },
      { lhs: ['A', 'C', 'D'], rhs: ['E'] },
      { lhs: ['E', 'F'], rhs: ['G'] },
    ]);

    // Alternative minimal covers for symmetric cycle {A -> B, B -> A, B -> C, C -> A, A -> C, C -> B}
    const symAttrs = ['A', 'B', 'C'];
    const symOrig: FD[] = [
      { lhs: ['A'], rhs: ['B', 'C'] },
      { lhs: ['B'], rhs: ['A', 'C'] },
      { lhs: ['C'], rhs: ['A', 'B'] },
    ];
    const cover1: FD[] = [
      { lhs: ['A'], rhs: ['B'] },
      { lhs: ['B'], rhs: ['C'] },
      { lhs: ['C'], rhs: ['A'] },
    ];
    const cover2: FD[] = [
      { lhs: ['A'], rhs: ['C'] },
      { lhs: ['C'], rhs: ['B'] },
      { lhs: ['B'], rhs: ['A'] },
    ];
    expect(validateMinimalCover(symAttrs, symOrig, cover1).isMinimalCover).toBe(true);
    expect(validateMinimalCover(symAttrs, symOrig, cover2).isMinimalCover).toBe(true);
  });
});

describe('FD Projection & Normal Forms', () => {
  it('discovers indirect FDs in projection (F={A->B, B->C}, S={A,C} => A->C) and C4.pdf p.38 Ex1', () => {
    const p1 = projectFds(
      ['A', 'B', 'C'],
      [
        { lhs: ['A'], rhs: ['B'] },
        { lhs: ['B'], rhs: ['C'] },
      ],
      ['A', 'C'],
    );
    expect(p1.minimalBasis).toEqual([{ lhs: ['A'], rhs: ['C'] }]);

    // C4.pdf p.38 Ex1: R={A,B,C}, F={A->B, B->C, C->A}, S1={A,B}
    const p2 = projectFds(
      ['A', 'B', 'C'],
      [
        { lhs: ['A'], rhs: ['B'] },
        { lhs: ['B'], rhs: ['C'] },
        { lhs: ['C'], rhs: ['A'] },
      ],
      ['A', 'B'],
    );
    expect(
      validateProjectionAnswer(
        ['A', 'B', 'C'],
        [
          { lhs: ['A'], rhs: ['B'] },
          { lhs: ['B'], rhs: ['C'] },
          { lhs: ['C'], rhs: ['A'] },
        ],
        ['A', 'B'],
        [
          { lhs: ['A'], rhs: ['B'] },
          { lhs: ['B'], rhs: ['A'] },
        ],
      ).isValid,
    ).toBe(true);
    expect(p2.minimalBasis.length).toBe(2);
  });

  it('detects derived 2NF partial dependency not explicitly written in F (regression)', () => {
    // Keys: AB, BC, BD. Non-prime: E.
    // F has A->CD (prime!) and CD->E (CD not subset of any key),
    // yet A->E ∈ F+ is a partial dependency on key AB!
    const attrs = ['A', 'B', 'C', 'D', 'E'];
    const fds: FD[] = [
      { lhs: ['A'], rhs: ['C', 'D'] },
      { lhs: ['C', 'D'], rhs: ['E'] },
      { lhs: ['B', 'C'], rhs: ['A'] },
      { lhs: ['B', 'D'], rhs: ['A'] },
    ];
    const nf = evaluateNormalForms(attrs, fds);
    expect(nf.candidateKeys).toEqual([
      ['A', 'B'],
      ['B', 'C'],
      ['B', 'D'],
    ]);
    expect(nf.in2NF).toBe(false);
    expect(nf.highestNf).toBe('1NF');
    expect(nf.partialDependencies.some((v) => v.dependent === 'E' && v.derivedFromDirectFd === false)).toBe(true);
    expect(nf.assumptions[0]).toContain('1NF');
  });

  it('distinguishes 2NF vs 3NF vs BCNF cleanly and refuses to infer 1NF when assumed1NF=false', () => {
    // 2NF but not 3NF (C4.pdf p.45 Ex2: ItemInfo(item, price, discount))
    const nf2 = evaluateNormalForms(
      ['item', 'price', 'discount'],
      [
        { lhs: ['item'], rhs: ['price'] },
        { lhs: ['price'], rhs: ['discount'] },
      ],
    );
    expect(nf2.highestNf).toBe('2NF');
    expect(nf2.violations3NF.length).toBe(1);

    // 3NF but not BCNF: R(A,B,C), F={AB->C, C->B}
    const nf3 = evaluateNormalForms(
      ['A', 'B', 'C'],
      [
        { lhs: ['A', 'B'], rhs: ['C'] },
        { lhs: ['C'], rhs: ['B'] },
      ],
    );
    expect(nf3.highestNf).toBe('3NF');
    expect(nf3.inBCNF).toBe(false);
    expect(nf3.violationsBCNF.length).toBe(1);

    // Explicitly not assumed 1NF
    const non1 = evaluateNormalForms(['A', 'B'], [{ lhs: ['A'], rhs: ['B'] }], {
      assumed1NF: false,
    });
    expect(non1.highestNf).toBe('NON_1NF');
    expect(non1.oneNfVerified).toBe(false);
  });
});

describe('Algorithm 5 (Chase), Dependency Preservation & Decomposition', () => {
  it('matches C4.pdf p.36 Chase example and returns ALL all-a rows [1, 3]', () => {
    const res = testLosslessJoinChase(
      ['A', 'B', 'C', 'D'],
      [
        { lhs: ['A'], rhs: ['C'] },
        { lhs: ['B'], rhs: ['C'] },
        { lhs: ['C', 'D'], rhs: ['B'] },
        { lhs: ['C'], rhs: ['D'] },
      ],
      [
        ['A', 'B'],
        ['B', 'D'],
        ['A', 'B', 'C'],
        ['B', 'C', 'D'],
      ],
    );
    expect(res.isLossless).toBe(true);
    expect(res.allARowNumbers1Based).toEqual([1, 3]);
    expect(res.steps.length).toBeGreaterThan(0);
  });

  it('matches C4.pdf p.38 Ex2 & Ex3 and p.54 Bai 7 & Bai 8', () => {
    // p.38 Ex2: R(ABC), F={AB->C, B->A}, (AB, BC) -> lossless AND dep-preserving
    const ex2Chase = testLosslessJoinChase(
      ['A', 'B', 'C'],
      [
        { lhs: ['A', 'B'], rhs: ['C'] },
        { lhs: ['B'], rhs: ['A'] },
      ],
      [
        ['A', 'B'],
        ['B', 'C'],
      ],
    );
    const ex2Dep = testDependencyPreservation(
      ['A', 'B', 'C'],
      [
        { lhs: ['A', 'B'], rhs: ['C'] },
        { lhs: ['B'], rhs: ['A'] },
      ],
      [
        ['A', 'B'],
        ['B', 'C'],
      ],
    );
    expect(ex2Chase.isLossless).toBe(true);
    expect(ex2Dep.isPreserving).toBe(true);

    // p.38 Ex3: R(ABCD), F={A->B, C->D}, (AB, CD) -> lossy BUT dep-preserving
    const ex3Chase = testLosslessJoinChase(
      ['A', 'B', 'C', 'D'],
      [
        { lhs: ['A'], rhs: ['B'] },
        { lhs: ['C'], rhs: ['D'] },
      ],
      [
        ['A', 'B'],
        ['C', 'D'],
      ],
    );
    const ex3Dep = testDependencyPreservation(
      ['A', 'B', 'C', 'D'],
      [
        { lhs: ['A'], rhs: ['B'] },
        { lhs: ['C'], rhs: ['D'] },
      ],
      [
        ['A', 'B'],
        ['C', 'D'],
      ],
    );
    expect(ex3Chase.isLossless).toBe(false);
    expect(ex3Chase.allARowNumbers1Based).toEqual([]);
    expect(ex3Dep.isPreserving).toBe(true);

    // C4.pdf p.54 Bai 7: lossless at row 4
    const b7 = testLosslessJoinChase(
      ['A', 'B', 'C', 'D', 'E', 'F'],
      [
        { lhs: ['A', 'B'], rhs: ['C'] },
        { lhs: ['C'], rhs: ['B'] },
        { lhs: ['A', 'B', 'D'], rhs: ['E'] },
        { lhs: ['F'], rhs: ['A'] },
      ],
      [
        ['B', 'C'],
        ['A', 'C'],
        ['A', 'B', 'D', 'E'],
        ['A', 'B', 'D', 'F'],
      ],
    );
    expect(b7.isLossless).toBe(true);
    expect(b7.allARowNumbers1Based).toEqual([4]);

    // C4.pdf p.54 Bai 8: lossy
    const b8 = testLosslessJoinChase(
      ['A', 'B', 'C', 'D', 'E'],
      [
        { lhs: ['A', 'B'], rhs: ['C', 'E'] },
        { lhs: ['C'], rhs: ['E', 'D'] },
      ],
      [
        ['A', 'B', 'C'],
        ['A', 'D'],
        ['D', 'E'],
      ],
    );
    expect(b8.isLossless).toBe(false);
    expect(b8.allARowNumbers1Based).toEqual([]);
  });

  it('synthesizes 3NF (C4.pdf p.49 & p.55 Bai 12) and decomposes BCNF (without requiring dep-preservation)', () => {
    // C4.pdf p.49
    const p49 = synthesize3NF(
      ['A', 'B', 'C', 'D', 'E', 'F', 'G'],
      [
        { lhs: ['A'], rhs: ['B'] },
        { lhs: ['A', 'C', 'D'], rhs: ['E'] },
        { lhs: ['E', 'F'], rhs: ['G'] },
      ],
    );
    expect(p49.coversAllAttributes).toBe(true);
    expect(p49.isLossless).toBe(true);
    expect(p49.isDepPreserving).toBe(true);
    expect(p49.allSubSchemasSatisfyTargetNf).toBe(true);
    expect(p49.schemas).toEqual([
      ['A', 'B'],
      ['A', 'C', 'D', 'E'],
      ['E', 'F', 'G'],
      ['A', 'C', 'D', 'F'],
    ]);

    // C4.pdf p.55 Bai 12 (contains H absent from F)
    const b12 = synthesize3NF(
      ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'],
      [
        { lhs: ['A', 'B'], rhs: ['C', 'D', 'E'] },
        { lhs: ['C', 'D'], rhs: ['E'] },
        { lhs: ['A', 'B', 'C'], rhs: ['F', 'G'] },
      ],
    );
    expect(b12.coversAllAttributes).toBe(true);
    expect(b12.isLossless).toBe(true);
    expect(b12.isDepPreserving).toBe(true);
    expect(b12.allSubSchemasSatisfyTargetNf).toBe(true);

    // Classic BCNF schema that cannot preserve dependencies: R(A,B,C), F={AB->C, C->B}
    const bcnf = decomposeToBCNF(
      ['A', 'B', 'C'],
      [
        { lhs: ['A', 'B'], rhs: ['C'] },
        { lhs: ['C'], rhs: ['B'] },
      ],
    );
    expect(bcnf.coversAllAttributes).toBe(true);
    expect(bcnf.isLossless).toBe(true);
    expect(bcnf.allSubSchemasSatisfyTargetNf).toBe(true);
    expect(bcnf.isDepPreserving).toBe(false);
    expect(
      validateDecomposition(
        ['A', 'B', 'C'],
        [
          { lhs: ['A', 'B'], rhs: ['C'] },
          { lhs: ['C'], rhs: ['B'] },
        ],
        [
          ['B', 'C'],
          ['A', 'C'],
        ],
        { targetNf: 'BCNF', requireLossless: true, requireDepPreserving: false },
      ).isValid,
    ).toBe(true);
  });
});

describe('Verified GK2 Test Fixtures (Database - giữa kì thầy Khang.pdf, pages 4, 5, 8 — test-only)', () => {
  it('verifies GK2 Page 4 Q1..Q8', () => {
    // Source: Database - giữa kì thầy Khang.pdf, trang 4, Câu 1
    const q1Attrs = ['A', 'B', 'C', 'D', 'E', 'G', 'H'];
    const q1Fds: FD[] = [
      { lhs: ['A', 'B'], rhs: ['H'] },
      { lhs: ['B', 'C'], rhs: ['D'] },
      { lhs: ['C', 'D'], rhs: ['H'] },
      { lhs: ['A', 'E'], rhs: ['D'] },
      { lhs: ['A', 'B'], rhs: ['E'] },
      { lhs: ['B', 'D'], rhs: ['G'] },
    ];
    expect(computeClosure(q1Attrs, q1Fds, ['B', 'D']).closure).toEqual(['B', 'D', 'G']);

    // Source: Database - giữa kì thầy Khang.pdf, trang 4, Câu 2
    const q2Attrs = ['A', 'B', 'C', 'D', 'E', 'G', 'H', 'K'];
    const q2Fds: FD[] = [
      { lhs: ['A', 'B', 'G'], rhs: ['C', 'H'] },
      { lhs: ['A', 'B'], rhs: ['G', 'H'] },
      { lhs: ['B', 'E'], rhs: ['A', 'C', 'K'] },
      { lhs: ['B', 'C', 'D'], rhs: ['G', 'K'] },
    ];
    const q2Key = findMinimalKey(q2Attrs, q2Fds).key;
    expect(isCandidateKey(q2Attrs, q2Fds, q2Key)).toBe(true);
    expect(isCandidateKey(q2Attrs, q2Fds, ['B', 'D', 'E'])).toBe(true);

    // Source: Database - giữa kì thầy Khang.pdf, trang 4, Câu 3
    const q3Attrs = ['A', 'B', 'C', 'D', 'E', 'G', 'H', 'K'];
    const q3Fds: FD[] = [
      { lhs: ['A'], rhs: ['D'] },
      { lhs: ['A', 'B'], rhs: ['D', 'E'] },
      { lhs: ['C', 'E'], rhs: ['G'] },
      { lhs: ['A', 'E'], rhs: ['H'] },
      { lhs: ['A', 'D'], rhs: ['E'] },
    ];
    const q3Card = compareClosureCardinalities(
      q3Attrs,
      q3Fds,
      [
        { label: 'V1', attributes: ['B', 'C', 'K'] },
        { label: 'V2', attributes: ['A', 'B'] },
        { label: 'V3', attributes: ['A', 'C'] },
        { label: 'V4', attributes: ['A', 'D'] },
      ],
      'desc',
    );
    expect(q3Card.items.map((x) => `${x.label}:${x.cardinality}`)).toEqual([
      'V3:6',
      'V2:5',
      'V4:4',
      'V1:3',
    ]);

    // Source: Database - giữa kì thầy Khang.pdf, trang 4, Câu 4
    const q4Attrs = ['A', 'B', 'C', 'D', 'E'];
    const q4Fds: FD[] = [
      { lhs: ['B', 'D'], rhs: ['A', 'C'] },
      { lhs: ['C'], rhs: ['E'] },
      { lhs: ['D'], rhs: ['B'] },
      { lhs: ['E'], rhs: ['A'] },
    ];
    const q4Mc = findMinimalCover(q4Attrs, q4Fds);
    expect(validateMinimalCover(q4Attrs, q4Fds, q4Mc.minimalCover).isMinimalCover).toBe(true);
    expect(q4Mc.minimalCover).toEqual([
      { lhs: ['D'], rhs: ['C'] },
      { lhs: ['C'], rhs: ['E'] },
      { lhs: ['D'], rhs: ['B'] },
      { lhs: ['E'], rhs: ['A'] },
    ]);

    // Source: Database - giữa kì thầy Khang.pdf, trang 4, Câu 5
    expect(
      evaluateNormalForms(
        ['A', 'B', 'C', 'D'],
        [
          { lhs: ['A', 'B'], rhs: ['C'] },
          { lhs: ['B'], rhs: ['A'] },
          { lhs: ['B', 'C'], rhs: ['D'] },
        ],
      ).highestNf,
    ).toBe('BCNF');

    // Source: Database - giữa kì thầy Khang.pdf, trang 4, Câu 6 (R(ABCDEGH))
    const q6Chase = testLosslessJoinChase(q1Attrs, q3Fds, [
      ['A', 'D', 'E', 'H'],
      ['A', 'B', 'C'],
      ['C', 'E', 'G'],
    ]);
    expect(q6Chase.isLossless).toBe(true);
    expect(q6Chase.allARowNumbers1Based).toEqual([2]);

    // Source: Database - giữa kì thầy Khang.pdf, trang 4, Câu 7 (R(ABCDEGH))
    const q7Proj = projectFds(q1Attrs, q3Fds, ['A', 'E', 'G']);
    expect(q7Proj.minimalBasis).toEqual([{ lhs: ['A'], rhs: ['E'] }]);

    // Source: Database - giữa kì thầy Khang.pdf, trang 4, Câu 8
    // Note: DK -> G is redundant via DK -> H and HK -> G, leaving 7 FDs
    const q8Fds: FD[] = [
      { lhs: ['C', 'H', 'K'], rhs: ['A', 'G'] },
      { lhs: ['H', 'K'], rhs: ['A', 'C'] },
      { lhs: ['D', 'K'], rhs: ['B', 'G', 'H'] },
      { lhs: ['E', 'G', 'K'], rhs: ['B', 'C'] },
    ];
    const q8Mc = findMinimalCover(q2Attrs, q8Fds);
    expect(validateMinimalCover(q2Attrs, q8Fds, q8Mc.minimalCover).isMinimalCover).toBe(true);
    expect(refIsMinimalCover(q2Attrs, q8Fds, q8Mc.minimalCover)).toBe(true);
    expect(q8Mc.minimalCover).toEqual([
      { lhs: ['H', 'K'], rhs: ['A'] },
      { lhs: ['H', 'K'], rhs: ['G'] },
      { lhs: ['H', 'K'], rhs: ['C'] },
      { lhs: ['D', 'K'], rhs: ['B'] },
      { lhs: ['D', 'K'], rhs: ['H'] },
      { lhs: ['E', 'G', 'K'], rhs: ['B'] },
      { lhs: ['E', 'G', 'K'], rhs: ['C'] },
    ]);
  });

  it('verifies GK2 Page 5 Q1, Q4, Q5, Q6, Q7 & Page 8 IT3090 2021.2 Q1..Q3', () => {
    // Page 5 Q1
    expect(
      computeClosure(
        ['A', 'B', 'C', 'D', 'E', 'G', 'H'],
        [
          { lhs: ['A', 'B'], rhs: ['H'] },
          { lhs: ['B', 'C'], rhs: ['D'] },
          { lhs: ['C', 'D'], rhs: ['H'] },
          { lhs: ['A', 'E'], rhs: ['D'] },
          { lhs: ['A', 'B'], rhs: ['E'] },
          { lhs: ['B', 'D'], rhs: ['G'] },
        ],
        ['C', 'D'],
      ).closure,
    ).toEqual(['C', 'D', 'H']);

    // Page 5 Q5: R(ABCD), F={AB->C, BC->A, AC->B, BC->D}, PK=AB
    const p5q5 = evaluateNormalForms(
      ['A', 'B', 'C', 'D'],
      [
        { lhs: ['A', 'B'], rhs: ['C'] },
        { lhs: ['B', 'C'], rhs: ['A'] },
        { lhs: ['A', 'C'], rhs: ['B'] },
        { lhs: ['B', 'C'], rhs: ['D'] },
      ],
      { declaredPrimaryKey: ['A', 'B'] },
    );
    expect(p5q5.highestNf).toBe('BCNF');
    expect(p5q5.declaredPrimaryKey?.in2NFWrtDeclaredPk).toBe(true);

    // Page 5 Q6: swapped order (ADEH, CEG, ABC) -> row 3!
    const p5q6 = testLosslessJoinChase(
      ['A', 'B', 'C', 'D', 'E', 'G', 'H'],
      [
        { lhs: ['A'], rhs: ['D'] },
        { lhs: ['A', 'B'], rhs: ['D', 'E'] },
        { lhs: ['C', 'E'], rhs: ['G'] },
        { lhs: ['A', 'E'], rhs: ['H'] },
        { lhs: ['A', 'D'], rhs: ['E'] },
      ],
      [
        ['A', 'D', 'E', 'H'],
        ['C', 'E', 'G'],
        ['A', 'B', 'C'],
      ],
    );
    expect(p5q6.allARowNumbers1Based).toEqual([3]);

    // Page 5 Q7: S(AEH) -> A->E, A->H
    const p5q7 = projectFds(
      ['A', 'B', 'C', 'D', 'E', 'G', 'H'],
      [
        { lhs: ['A'], rhs: ['D'] },
        { lhs: ['A', 'B'], rhs: ['D', 'E'] },
        { lhs: ['C', 'E'], rhs: ['G'] },
        { lhs: ['A', 'E'], rhs: ['H'] },
        { lhs: ['A', 'D'], rhs: ['E'] },
      ],
      ['A', 'E', 'H'],
    );
    expect(p5q7.minimalBasis).toEqual([
      { lhs: ['A'], rhs: ['E'] },
      { lhs: ['A'], rhs: ['H'] },
    ]);

    // Page 8 Q1: U={A,B,C,D,E,G,H,K}, F={AB->CGH, DG->CH, AD->BGH, BG->CK}
    const p8Attrs = ['A', 'B', 'C', 'D', 'E', 'G', 'H', 'K'];
    const p8q1Fds: FD[] = [
      { lhs: ['A', 'B'], rhs: ['C', 'G', 'H'] },
      { lhs: ['D', 'G'], rhs: ['C', 'H'] },
      { lhs: ['A', 'D'], rhs: ['B', 'G', 'H'] },
      { lhs: ['B', 'G'], rhs: ['C', 'K'] },
    ];
    expect(findAllCandidateKeys(p8Attrs, p8q1Fds).keys).toEqual([['A', 'D', 'E']]);

    // Page 8 Q2: Lossless check on 5 sub-schemas
    const p8q2Chase = testLosslessJoinChase(
      p8Attrs,
      [
        { lhs: ['A', 'B', 'K'], rhs: ['E', 'G', 'H'] },
        { lhs: ['D', 'G'], rhs: ['C', 'H', 'K'] },
        { lhs: ['A', 'D'], rhs: ['G', 'H'] },
        { lhs: ['B', 'K'], rhs: ['E', 'C'] },
      ],
      [
        ['A', 'B', 'G', 'H', 'K'],
        ['C', 'D', 'G', 'H', 'K'],
        ['A', 'D', 'G'],
        ['A', 'B', 'D'],
        ['B', 'C', 'E', 'K'],
      ],
    );
    expect(p8q2Chase.isLossless).toBe(true);
    expect(p8q2Chase.allARowNumbers1Based).toEqual([4]);

    // Page 8 Q3: R(ABCDE), F={AB->CD, A->B, C->E, E->DC}, R1(ABC), R2(CE), R3(DE)
    const p8q3Chase = testLosslessJoinChase(
      ['A', 'B', 'C', 'D', 'E'],
      [
        { lhs: ['A', 'B'], rhs: ['C', 'D'] },
        { lhs: ['A'], rhs: ['B'] },
        { lhs: ['C'], rhs: ['E'] },
        { lhs: ['E'], rhs: ['D', 'C'] },
      ],
      [
        ['A', 'B', 'C'],
        ['C', 'E'],
        ['D', 'E'],
      ],
    );
    const p8q3Dep = testDependencyPreservation(
      ['A', 'B', 'C', 'D', 'E'],
      [
        { lhs: ['A', 'B'], rhs: ['C', 'D'] },
        { lhs: ['A'], rhs: ['B'] },
        { lhs: ['C'], rhs: ['E'] },
        { lhs: ['E'], rhs: ['D', 'C'] },
      ],
      [
        ['A', 'B', 'C'],
        ['C', 'E'],
        ['D', 'E'],
      ],
    );
    expect(p8q3Chase.isLossless).toBe(true);
    expect(p8q3Dep.isPreserving).toBe(true);
  });
});

describe('Grader Contract, Multi-Answer Acceptance, Error Distinction & Limits', () => {
  it('grades all question types, hides trace until allowed, and distinguishes invalid vs incorrect vs limit', () => {
    // 1. Closure cardinality order with ties
    const qCard: FdQuestion = {
      ...makeBaseQuestion('q-card', 'closure_cardinality_order'),
      type: 'closure_cardinality_order',
      relation: {
        attributes: ['A', 'B', 'C', 'D'],
        fds: [
          { lhs: ['A'], rhs: ['B'] },
          { lhs: ['C'], rhs: ['D'] },
        ],
      },
      sets: [
        { label: 'V1', attributes: ['A'] }, // closure AB (2)
        { label: 'V2', attributes: ['C'] }, // closure CD (2)
        { label: 'V3', attributes: ['A', 'C'] }, // closure ABCD (4)
      ],
      order: 'desc',
    };
    expect(gradeFdQuestion(qCard, 'V3, V1, V2').status).toBe('correct');
    expect(gradeFdQuestion(qCard, 'V3 > V2 = V1').status).toBe('correct');
    expect(gradeFdQuestion(qCard, 'V1, V2, V3').status).toBe('incorrect');
    expect(gradeFdQuestion(qCard, 'V3 < V1').status).toBe('invalid_input');

    // 2. Single candidate key accepts any valid minimal key
    const qOneKey: FdQuestion = {
      ...makeBaseQuestion('q-one-key', 'candidate_key'),
      type: 'candidate_key',
      relation: {
        attributes: ['A', 'B', 'C'],
        fds: [
          { lhs: ['A', 'B'], rhs: ['C'] },
          { lhs: ['C'], rhs: ['A'] },
        ],
      },
    };
    expect(gradeFdQuestion(qOneKey, 'AB').status).toBe('correct');
    expect(gradeFdQuestion(qOneKey, 'BC').status).toBe('correct');
    expect(gradeFdQuestion(qOneKey, 'ABC').status).toBe('incorrect'); // non-minimal superkey
    expect(gradeFdQuestion(qOneKey, 'AC').status).toBe('incorrect'); // missing B

    // 3. Minimal cover accepts multiple valid covers and never leaks solution in feedback
    const qMc: FdQuestion = {
      ...makeBaseQuestion('q-mc', 'minimal_cover'),
      type: 'minimal_cover',
      attributes: ['A', 'B', 'C'],
      fds: [
        { lhs: ['A'], rhs: ['B', 'C'] },
        { lhs: ['B'], rhs: ['A', 'C'] },
        { lhs: ['C'], rhs: ['A', 'B'] },
      ],
    };
    expect(gradeFdQuestion(qMc, 'A -> B; B -> C; C -> A').status).toBe('correct');
    expect(gradeFdQuestion(qMc, 'A -> C; C -> B; B -> A').status).toBe('correct');
    const badMc = gradeFdQuestion(qMc, 'A -> BC; B -> A; C -> A');
    expect(badMc.status).toBe('incorrect');
    expect(badMc.trace).toBeNull();
    expect(badMc.feedback).not.toContain('B -> C');
    expect(getPublicFeedback(gradeFdQuestion(qMc, 'A -> B; B -> C; C -> A', { allowSolutionTrace: true }), { allowSolutionTrace: false }).trace).toBeNull();

    // 4. Projection accepts equivalent generating sets
    const qProj: FdQuestion = {
      ...makeBaseQuestion('q-proj', 'fd_projection'),
      type: 'fd_projection',
      relation: {
        attributes: ['A', 'B', 'C', 'D'],
        fds: [
          { lhs: ['A'], rhs: ['B'] },
          { lhs: ['B'], rhs: ['C'] },
          { lhs: ['C'], rhs: ['D'] },
        ],
      },
      subSchema: ['A', 'C', 'D'],
    };
    expect(gradeFdQuestion(qProj, 'A -> C; C -> D').status).toBe('correct');
    expect(gradeFdQuestion(qProj, 'A -> CD; C -> D').status).toBe('correct');
    const outOfSubSchema = gradeFdQuestion(qProj, 'A -> B');
    expect(outOfSubSchema.status).toBe('incorrect');
    expect(outOfSubSchema.errorCode).toBe('MATHEMATICAL_MISMATCH');
    const unknownAttr = gradeFdQuestion(qProj, 'A -> Z');
    expect(unknownAttr.status).toBe('invalid_input');
    expect(unknownAttr.errorCode).toBe('UNKNOWN_ATTRIBUTE');

    // 5. Worked solution returns manual_review with rubric check
    const qWorked: FdQuestion = {
      ...makeBaseQuestion('q-worked', 'worked_solution'),
      type: 'worked_solution',
      attributes: ['A', 'B', 'C'],
      fds: [
        { lhs: ['A'], rhs: ['B', 'C'] },
        { lhs: ['B'], rhs: ['C'] },
      ],
      rubric: [
        { id: 'r1', description: 'Tách vế phải', points: 1 },
        { id: 'r2', description: 'Kết quả Fc', points: 2, autoCheckType: 'minimal_cover' },
      ],
    };
    const workedRes = gradeFdQuestion(qWorked, 'Trình bày tự do', {
      structuredFinalAnswer: 'A -> B; B -> C',
      selfCheckedRubricIds: ['r1'],
    });
    expect(workedRes.status).toBe('manual_review');
    expect(workedRes.scoreRatio).toBe(1);

    // 6. Invalid question data and computational limit exceeded
    const qInvalid: FdQuestion = {
      ...makeBaseQuestion('q-bad', 'attribute_closure'),
      type: 'attribute_closure',
      relation: {
        attributes: ['A', 'B'],
        fds: [{ lhs: ['Z'], rhs: ['A'] }],
      },
      targetSet: ['A'],
    };
    const invalidRes = gradeFdQuestion(qInvalid, 'A');
    expect(invalidRes.status).toBe('unsupported');
    expect(invalidRes.errorCode).toBe('INVALID_QUESTION_DATA');

    const qLimit: FdQuestion = {
      ...makeBaseQuestion('q-lim', 'candidate_keys'),
      type: 'candidate_keys',
      relation: {
        attributes: ['A', 'B', 'C', 'D', 'E'],
        fds: [
          { lhs: ['A'], rhs: ['B'] },
          { lhs: ['B'], rhs: ['A'] },
          { lhs: ['C'], rhs: ['D'] },
          { lhs: ['D'], rhs: ['C'] },
          { lhs: ['E'], rhs: ['A'] },
        ],
      },
    };
    const limRes = gradeFdQuestion(qLimit, 'AE', {
      limits: { maxKeySearchStates: 1 },
    });
    expect(limRes.status).toBe('manual_review');
    expect(limRes.errorCode).toBe('LIMIT_EXCEEDED');

    const projLim = gradeFdQuestion(qProj, 'A -> C; C -> D', {
      limits: { maxProjectionStates: 1 },
    });
    expect(projLim.status).toBe('manual_review');
    expect(projLim.errorCode).toBe('LIMIT_EXCEEDED');

    // 7. Equivalence, Normal Form, Dep-Preservation, Decomposition, Multiple-Choice & Lossless multi-row grading
    const qEq: FdQuestion = {
      ...makeBaseQuestion('q-eq', 'fd_equivalence'),
      type: 'fd_equivalence',
      attributes: ['A', 'B', 'C'],
      fdsA: [{ lhs: ['A'], rhs: ['B', 'C'] }],
      fdsB: [
        { lhs: ['A'], rhs: ['B'] },
        { lhs: ['A'], rhs: ['C'] },
      ],
    };
    expect(gradeFdQuestion(qEq, 'Có, tương đương').status).toBe('correct');
    expect(gradeFdQuestion(qEq, 'Không').status).toBe('incorrect');

    const qNf: FdQuestion = {
      ...makeBaseQuestion('q-nf', 'normal_form'),
      type: 'normal_form',
      relation: {
        attributes: ['A', 'B', 'C'],
        fds: [
          { lhs: ['A', 'B'], rhs: ['C'] },
          { lhs: ['C'], rhs: ['B'] },
        ],
      },
    };
    expect(gradeFdQuestion(qNf, '3NF').status).toBe('correct');
    expect(gradeFdQuestion(qNf, 'BCNF').status).toBe('incorrect');

    const qDep: FdQuestion = {
      ...makeBaseQuestion('q-dep', 'dependency_preservation'),
      type: 'dependency_preservation',
      relation: {
        attributes: ['A', 'B', 'C'],
        fds: [
          { lhs: ['A'], rhs: ['B'] },
          { lhs: ['B'], rhs: ['C'] },
          { lhs: ['C'], rhs: ['A'] },
        ],
      },
      decomposition: [
        ['A', 'B'],
        ['B', 'C'],
      ],
    };
    expect(gradeFdQuestion(qDep, 'Có').status).toBe('correct');

    const qDecomp: FdQuestion = {
      ...makeBaseQuestion('q-decomp', 'decomposition'),
      type: 'decomposition',
      relation: {
        attributes: ['A', 'B', 'C'],
        fds: [
          { lhs: ['A'], rhs: ['B'] },
          { lhs: ['B'], rhs: ['C'] },
        ],
      },
      targetNf: '3NF',
      requireLossless: true,
      requireDepPreserving: true,
    };
    expect(gradeFdQuestion(qDecomp, 'R1(A, B), R2(B, C)').status).toBe('correct');
    expect(gradeFdQuestion(qDecomp, 'R1(A, B)').status).toBe('incorrect');

    const qChaseMultiRow: FdQuestion = {
      ...makeBaseQuestion('q-chase-multi', 'lossless_join'),
      type: 'lossless_join',
      relation: {
        attributes: ['A', 'B', 'C', 'D'],
        fds: [
          { lhs: ['A'], rhs: ['C'] },
          { lhs: ['B'], rhs: ['C'] },
          { lhs: ['C', 'D'], rhs: ['B'] },
          { lhs: ['C'], rhs: ['D'] },
        ],
      },
      decomposition: [
        ['A', 'B'],
        ['B', 'D'],
        ['A', 'B', 'C'],
        ['B', 'C', 'D'],
      ],
      method: 'chase_algorithm_5',
    };
    expect(gradeFdQuestion(qChaseMultiRow, 'Không mất mát, dòng 1').status).toBe('correct');
    expect(gradeFdQuestion(qChaseMultiRow, 'Không mất mát, dòng 3').status).toBe('correct');
    expect(gradeFdQuestion(qChaseMultiRow, 'Không mất mát, dòng 1, 3').status).toBe('correct');
    expect(gradeFdQuestion(qChaseMultiRow, 'Không mất mát, dòng 2').status).toBe('incorrect');
    expect(gradeFdQuestion(qChaseMultiRow, 'Không mất mát').status).toBe('partial');

    const qMultiMcq: FdQuestion = {
      ...makeBaseQuestion('q-mmcq', 'multiple_choice'),
      type: 'multiple_choice',
      options: [
        { id: 'o1', text: '1' },
        { id: 'o2', text: '2' },
        { id: 'o3', text: '3' },
      ],
      answer: { correctOptionIds: ['o1', 'o3'] },
    };
    expect(gradeFdQuestion(qMultiMcq, 'A, C').status).toBe('correct');
    expect(gradeFdQuestion(qMultiMcq, 'A, B').status).toBe('incorrect');

    // 8. SQL unsupported in FD Engine
    const qSql: FdQuestion = {
      ...makeBaseQuestion('q-sql', 'sql'),
      type: 'sql',
    };
    expect(gradeFdQuestion(qSql, 'SELECT 1').status).toBe('unsupported');
  });
});

describe('Independent Brute-Force Property Tests (Seeded PRNG)', () => {
  it('cross-checks all core algorithms against brute-force reference on 40 randomized schemas', () => {
    const rng = mulberry32(20261202);
    const alphabet = ['A', 'B', 'C', 'D', 'E'];

    for (let trial = 0; trial < 40; trial += 1) {
      const n = 4 + Math.floor(rng() * 2); // 4 or 5 attributes
      const attrs = alphabet.slice(0, n);
      const fdCount = 2 + Math.floor(rng() * 5);
      const fds: FD[] = [];
      for (let f = 0; f < fdCount; f += 1) {
        const lhs = attrs.filter(() => rng() < 0.4);
        const rhs = attrs.filter(() => rng() < 0.35);
        const safeLhs = lhs.length > 0 ? lhs : [attrs[Math.floor(rng() * n)]];
        const safeRhs = rhs.length > 0 ? rhs : [attrs[Math.floor(rng() * n)]];
        fds.push({ lhs: safeLhs, rhs: safeRhs });
      }

      // 1. Closure vs reference
      const seed = attrs.filter(() => rng() < 0.35);
      expect(computeClosure(attrs, fds, seed).closure).toEqual(
        refClosure(attrs, fds, seed),
      );

      // 2. All candidate keys vs brute-force 2^n reference
      const engineKeys = findAllCandidateKeys(attrs, fds).keys.map((k) => k.join(''));
      const refKeys = refAllCandidateKeys(attrs, fds).map((k) => k.join(''));
      expect(new Set(engineKeys)).toEqual(new Set(refKeys));

      // 3. Minimal cover validated by brute-force reference
      const mc = findMinimalCover(attrs, fds).minimalCover;
      expect(refIsMinimalCover(attrs, fds, mc)).toBe(true);

      // 4. Projection onto random 3-attr subset vs full F+ filter
      const subSchema = attrs.slice(0, 3);
      const proj = projectFds(attrs, fds, subSchema);
      const refProj = refProjectFds(attrs, fds, subSchema);
      expect(refAreEquivalent(subSchema, proj.minimalBasis, refProj)).toBe(true);

      // 5. Normal form evaluation vs full F+ definition checker
      const nf = evaluateNormalForms(attrs, fds);
      expect(nf.highestNf).toBe(refHighestNormalForm(attrs, fds));

      // 6. 3NF synthesis & BCNF decomposition properties +Chase semantic relation check
      const syn3 = synthesize3NF(attrs, fds);
      expect(syn3.coversAllAttributes).toBe(true);
      expect(syn3.isLossless).toBe(true);
      expect(syn3.isDepPreserving).toBe(true);
      expect(syn3.allSubSchemasSatisfyTargetNf).toBe(true);
      expect(refTestDependencyPreservation(attrs, fds, syn3.schemas)).toBe(true);

      const bcnf = decomposeToBCNF(attrs, fds);
      expect(bcnf.coversAllAttributes).toBe(true);
      expect(bcnf.isLossless).toBe(true);
      expect(bcnf.allSubSchemasSatisfyTargetNf).toBe(true);

      // 7. Chase vs independent refChaseAlgorithm5, binary theorem & semantic natural-join check
      const splitIdx = 1 + Math.floor(rng() * (n - 1));
      const r1 = attrs.slice(0, Math.min(n, splitIdx + 1));
      const r2 = attrs.slice(Math.max(0, splitIdx - 1));
      const chaseBin = testLosslessJoinChase(attrs, fds, [r1, r2]);
      const refBin = refChaseAlgorithm5(attrs, fds, [r1, r2]);
      const thmBin = testBinaryLosslessJoin(attrs, fds, r1, r2);
      expect(chaseBin.isLossless).toBe(thmBin.isLossless);
      expect(chaseBin.isLossless).toBe(refBin.isLossless);
      expect(chaseBin.allARowNumbers1Based).toEqual(refBin.allARowNumbers1Based);

      // Also verify 3-way decomposition against independent refChaseAlgorithm5 + semantic check
      const r3a = attrs.slice(0, Math.max(1, Math.floor(n / 2)));
      const r3b = attrs.slice(Math.max(0, Math.floor(n / 2) - 1), n - 1);
      const r3c = attrs.slice(Math.max(0, n - 2));
      const chase3 = testLosslessJoinChase(attrs, fds, [r3a, r3b, r3c]);
      const ref3 = refChaseAlgorithm5(attrs, fds, [r3a, r3b, r3c]);
      expect(chase3.isLossless).toBe(ref3.isLossless);
      expect(chase3.allARowNumbers1Based).toEqual(ref3.allARowNumbers1Based);

      const semanticRef = refSemanticJoinCheck(
        attrs,
        fds,
        [r3a, r3b, r3c],
        ref3.finalMatrix,
      );
      expect(semanticRef.relationSatisfiesAllFds).toBe(true);
      expect(semanticRef.joinContainsAllATuple).toBe(true);
      expect(semanticRef.allATupleInRelation).toBe(ref3.isLossless);

      // 8. Determinism check
      const mcAgain = findMinimalCover(attrs, fds).minimalCover;
      expect(mcAgain).toEqual(mc);
    }
  });
});

describe('Phase 2.1.1 Correctness Patch Regression Tests', () => {
  it('distinguishes Chase rowNumberRequirement: none vs any vs all on [1, 3], duplicates, out-of-range, and lossy', () => {
    const baseChase = {
      ...makeBaseQuestion('q-chase-req', 'lossless_join'),
      type: 'lossless_join' as const,
      relation: {
        attributes: ['A', 'B', 'C', 'D'],
        fds: [
          { lhs: ['A'], rhs: ['C'] },
          { lhs: ['B'], rhs: ['C'] },
          { lhs: ['C', 'D'], rhs: ['B'] },
          { lhs: ['C'], rhs: ['D'] },
        ],
      },
      decomposition: [
        ['A', 'B'],
        ['B', 'D'],
        ['A', 'B', 'C'],
        ['B', 'C', 'D'],
      ],
      method: 'chase_algorithm_5' as const,
    };

    // mode = 'any': [1], [3], [1,3] valid; [1,2] invalid; no row -> partial with scoreRatio null
    const qAny: FdQuestion = { ...baseChase, rowNumberRequirement: 'any' };
    expect(gradeFdQuestion(qAny, 'Không mất mát, dòng 1').status).toBe('correct');
    expect(gradeFdQuestion(qAny, 'Không mất mát, dòng 3').status).toBe('correct');
    expect(gradeFdQuestion(qAny, 'Không mất mát, dòng 1, 3').status).toBe('correct');
    expect(gradeFdQuestion(qAny, 'Không mất mát, dòng 1, 2').status).toBe('incorrect');
    const partialAny = gradeFdQuestion(qAny, 'Không mất mát');
    expect(partialAny.status).toBe('partial');
    expect(partialAny.scoreRatio).toBeNull();
    expect(gradeFdQuestion(qAny, 'Không mất mát, dòng 1, 1').status).toBe('invalid_input');
    expect(gradeFdQuestion(qAny, 'Không mất mát, dòng 5').status).toBe('invalid_input');

    // mode = 'all': only [1,3] (or [3,1]) is correct; [1] or [3] is partial (scoreRatio null); [1,2] incorrect
    const qAll: FdQuestion = { ...baseChase, rowNumberRequirement: 'all' };
    expect(gradeFdQuestion(qAll, 'Không mất mát, dòng 1, 3').status).toBe('correct');
    expect(gradeFdQuestion(qAll, 'Không mất mát, dòng 3, 1').status).toBe('correct');
    const partialAll1 = gradeFdQuestion(qAll, 'Không mất mát, dòng 1');
    expect(partialAll1.status).toBe('partial');
    expect(partialAll1.scoreRatio).toBeNull();
    const partialAll3 = gradeFdQuestion(qAll, 'Không mất mát, dòng 3');
    expect(partialAll3.status).toBe('partial');
    expect(partialAll3.scoreRatio).toBeNull();
    expect(gradeFdQuestion(qAll, 'Không mất mát, dòng 1, 2').status).toBe('incorrect');
    expect(gradeFdQuestion(qAll, 'Không mất mát, dòng 1, 1').status).toBe('invalid_input');
    expect(gradeFdQuestion(qAll, 'Không mất mát, dòng 0').status).toBe('invalid_input');

    // mode = 'none': conclusion only is sufficient
    const qNone: FdQuestion = { ...baseChase, rowNumberRequirement: 'none' };
    expect(gradeFdQuestion(qNone, 'Không mất mát').status).toBe('correct');
    expect(gradeFdQuestion(qNone, 'Mất mát').status).toBe('incorrect');

    // lossy decomposition: 'Mất mát' without rows -> correct; with row number -> incorrect
    const qLossy: FdQuestion = {
      ...baseChase,
      relation: {
        attributes: ['A', 'B', 'C', 'D'],
        fds: [
          { lhs: ['A'], rhs: ['B'] },
          { lhs: ['C'], rhs: ['D'] },
        ],
      },
      decomposition: [
        ['A', 'B'],
        ['C', 'D'],
      ],
      rowNumberRequirement: 'all',
    };
    expect(gradeFdQuestion(qLossy, 'Mất mát').status).toBe('correct');
    expect(gradeFdQuestion(qLossy, 'Mất mát, dòng 1').status).toBe('incorrect');
    expect(gradeFdQuestion(qLossy, 'Không mất mát').status).toBe('incorrect');
  });

  it('handles binary lossless join with empty intersection when allowEmptyLhs is enabled vs empty F', () => {
    // R(A,B), F = {∅ -> A}, decomp = [A, B], allowEmptyLhs = true -> lossless
    const attrs = ['A', 'B'];
    const fdsEmptyLhs: FD[] = [{ lhs: [], rhs: ['A'] }];
    const binRes = testBinaryLosslessJoin(attrs, fdsEmptyLhs, ['A'], ['B'], {
      allowEmptyLhs: true,
    });
    const chaseRes = testLosslessJoinChase(attrs, fdsEmptyLhs, [['A'], ['B']], {
      allowEmptyLhs: true,
    });
    expect(binRes.intersection).toEqual([]);
    expect(binRes.intersectionClosure).toEqual(['A']);
    expect(binRes.isLossless).toBe(true);
    expect(chaseRes.isLossless).toBe(true);
    expect(chaseRes.allARowNumbers1Based).toEqual([2]);

    // Empty F with empty intersection -> lossy
    const binEmptyF = testBinaryLosslessJoin(attrs, [], ['A'], ['B'], {
      allowEmptyLhs: true,
    });
    const chaseEmptyF = testLosslessJoinChase(attrs, [], [['A'], ['B']], {
      allowEmptyLhs: true,
    });
    expect(binEmptyF.isLossless).toBe(false);
    expect(chaseEmptyF.isLossless).toBe(false);
  });

  it('checks empty determinant in full_closure_non_trivial projection validation when allowEmptyLhs=true', () => {
    const attrs = ['A', 'B', 'C'];
    const fds: FD[] = [
      { lhs: [], rhs: ['A'] },
      { lhs: ['A'], rhs: ['B'] },
    ];
    const subSchema = ['A', 'B', 'C'];

    // equivalent accepts {∅ -> A, A -> B}; minimal_cover reduces A -> B to ∅ -> B because ∅ -> A
    expect(
      validateProjectionAnswer(attrs, fds, subSchema, fds, 'equivalent', {
        allowEmptyLhs: true,
      }).isValid,
    ).toBe(true);
    expect(
      validateProjectionAnswer(attrs, fds, subSchema, fds, 'minimal_cover', {
        allowEmptyLhs: true,
      }).isValid,
    ).toBe(false);
    expect(
      validateProjectionAnswer(
        attrs,
        fds,
        subSchema,
        [
          { lhs: [], rhs: ['A'] },
          { lhs: [], rhs: ['B'] },
        ],
        'minimal_cover',
        { allowEmptyLhs: true },
      ).isValid,
    ).toBe(true);

    // full_closure_non_trivial MUST reject {∅ -> A, A -> B} because ∅ -> B (and others) are missing
    expect(
      validateProjectionAnswer(attrs, fds, subSchema, fds, 'full_closure_non_trivial', {
        allowEmptyLhs: true,
      }).isValid,
    ).toBe(false);

    // Even if all non-empty-LHS non-trivial FDs are listed, missing ∅ -> B must still fail!
    const missingEmptyLhsClosure: FD[] = [
      { lhs: [], rhs: ['A'] }, // missing ∅ -> B!
      { lhs: ['A'], rhs: ['B'] },
      { lhs: ['B'], rhs: ['A'] },
      { lhs: ['C'], rhs: ['A', 'B'] },
      { lhs: ['A', 'C'], rhs: ['B'] },
      { lhs: ['B', 'C'], rhs: ['A'] },
    ];
    expect(
      validateProjectionAnswer(
        attrs,
        fds,
        subSchema,
        missingEmptyLhsClosure,
        'full_closure_non_trivial',
        { allowEmptyLhs: true },
      ).isValid,
    ).toBe(false);

    // Including ∅ -> B completes full_closure_non_trivial
    const completeNonTrivial: FD[] = [
      { lhs: [], rhs: ['A', 'B'] },
      { lhs: ['A'], rhs: ['B'] },
      { lhs: ['B'], rhs: ['A'] },
      { lhs: ['C'], rhs: ['A', 'B'] },
      { lhs: ['A', 'C'], rhs: ['B'] },
      { lhs: ['B', 'C'], rhs: ['A'] },
    ];
    expect(
      validateProjectionAnswer(
        attrs,
        fds,
        subSchema,
        completeNonTrivial,
        'full_closure_non_trivial',
        { allowEmptyLhs: true },
      ).isValid,
    ).toBe(true);
  });

  it('preserves Chase invariance under FD permutations and maps row indices under decomposition permutations', () => {
    const attrs = ['A', 'B', 'C', 'D', 'E', 'G', 'H', 'K'];
    const fds: FD[] = [
      { lhs: ['A', 'B', 'K'], rhs: ['E', 'G', 'H'] },
      { lhs: ['D', 'G'], rhs: ['C', 'H', 'K'] },
      { lhs: ['A', 'D'], rhs: ['G', 'H'] },
      { lhs: ['B', 'K'], rhs: ['E', 'C'] },
    ];
    const decomp = [
      ['A', 'B', 'G', 'H', 'K'],
      ['C', 'D', 'G', 'H', 'K'],
      ['A', 'D', 'G'],
      ['A', 'B', 'D'],
      ['B', 'C', 'E', 'K'],
    ];

    const base = testLosslessJoinChase(attrs, fds, decomp);
    const reversedFds = testLosslessJoinChase(attrs, [...fds].reverse(), decomp);
    expect(reversedFds.isLossless).toBe(base.isLossless);
    expect(reversedFds.allARowNumbers1Based).toEqual(base.allARowNumbers1Based);

    // Permute decomposition: [R5, R4, R3, R1, R2] -> old R4 (index 4) moves to index 2
    const perm = [4, 3, 2, 0, 1];
    const permutedDecomp = perm.map((idx) => decomp[idx]);
    const permRes = testLosslessJoinChase(attrs, fds, permutedDecomp);
    const refPermRes = refChaseAlgorithm5(attrs, fds, permutedDecomp);
    expect(permRes.isLossless).toBe(true);
    expect(permRes.allARowNumbers1Based).toEqual([2]);
    expect(refPermRes.allARowNumbers1Based).toEqual([2]);
  });

  it('enforces grading contract: no arbitrary scoreRatio, non-1NF feedback, and distinct adapter statuses', () => {
    // candidate_keys partial must NOT assign arbitrary scoreRatio
    const qKeys: FdQuestion = {
      ...makeBaseQuestion('q-keys-partial', 'candidate_keys'),
      type: 'candidate_keys',
      relation: {
        attributes: ['A', 'B', 'C'],
        fds: [
          { lhs: ['A', 'B'], rhs: ['C'] },
          { lhs: ['C'], rhs: ['A'] },
        ],
      },
    };
    const partialKeys = gradeFdQuestion(qKeys, 'AB');
    expect(partialKeys.status).toBe('partial');
    expect(partialKeys.scoreRatio).toBeNull();

    // normal_form with assumed1NF = false must not assert "giả định lược đồ đã ở 1NF"
    const qNon1Nf: FdQuestion = {
      ...makeBaseQuestion('q-non1nf', 'normal_form'),
      type: 'normal_form',
      relation: {
        attributes: ['A', 'B'],
        fds: [{ lhs: ['A'], rhs: ['B'] }],
      },
      assumed1NF: false,
    };
    const non1Ok = gradeFdQuestion(qNon1Nf, 'NON_1NF');
    expect(non1Ok.status).toBe('correct');
    expect(non1Ok.feedback).not.toContain('giả định lược đồ đã ở 1NF');
    const non1Bad = gradeFdQuestion(qNon1Nf, 'BCNF');
    expect(non1Bad.status).toBe('incorrect');
    expect(non1Bad.feedback).toContain('không giả định');

    // Adapter preserves invalid_input, partial, manual_review, unsupported distinctly from incorrect
    const syntaxErr = gradeFdQuestion(qKeys, 'AB, Z');
    expect(syntaxErr.status).toBe('invalid_input');
    expect(toDemoGradeResult(syntaxErr).status).toBe('invalid_input');
    expect(toDemoGradeResult(partialKeys).status).toBe('partial');
  });

  it('respects Chase trace cell budget (traceTruncated=true with exact result) and maxChaseCells LimitExceededError', () => {
    const attrs = ['A', 'B', 'C', 'D'];
    const fds: FD[] = [
      { lhs: ['A'], rhs: ['C'] },
      { lhs: ['B'], rhs: ['C'] },
      { lhs: ['C', 'D'], rhs: ['B'] },
      { lhs: ['C'], rhs: ['D'] },
    ];
    const decomp = [
      ['A', 'B'],
      ['B', 'D'],
      ['A', 'B', 'C'],
      ['B', 'C', 'D'],
    ];

    // Trace cell budget stops snapshot storage while still producing exact mathematical output
    const boundedTrace = testLosslessJoinChase(attrs, fds, decomp, {
      limits: { maxChaseTraceCells: 32 },
    });
    expect(boundedTrace.traceTruncated).toBe(true);
    expect(boundedTrace.steps.length).toBeLessThanOrEqual(1);
    expect(boundedTrace.isLossless).toBe(true);
    expect(boundedTrace.allARowNumbers1Based).toEqual([1, 3]);

    // Tableau cell budget exceeded -> LimitExceededError -> grader manual_review (not incorrect!)
    const qChaseLim: FdQuestion = {
      ...makeBaseQuestion('q-chase-lim', 'lossless_join'),
      type: 'lossless_join',
      relation: { attributes: attrs, fds },
      decomposition: decomp,
      method: 'chase_algorithm_5',
    };
    const limGrade = gradeFdQuestion(qChaseLim, 'Không mất mát, dòng 1', {
      limits: { maxChaseCells: 8 },
    });
    expect(limGrade.status).toBe('manual_review');
    expect(limGrade.errorCode).toBe('LIMIT_EXCEEDED');
  });

  it('handles edge cases: empty F, unreferenced attributes, trivial FDs, multiple candidate keys, equivalent minimal covers, and alternative decompositions', () => {
    // 1. Empty F & attributes absent from F
    const attrsEmpty = ['A', 'B', 'C'];
    expect(computeClosure(attrsEmpty, [], ['A']).closure).toEqual(['A']);
    expect(findAllCandidateKeys(attrsEmpty, []).keys).toEqual([['A', 'B', 'C']]);
    expect(evaluateNormalForms(attrsEmpty, []).highestNf).toBe('BCNF');
    expect(findMinimalCover(attrsEmpty, [{ lhs: ['A'], rhs: ['A'] }]).minimalCover).toEqual([]);

    // 2. Attributes absent from F + multiple candidate keys + trivial FDs
    const attrsMulti = ['A', 'B', 'C', 'D', 'Z'];
    const fdsMulti: FD[] = [
      { lhs: ['A'], rhs: ['B'] },
      { lhs: ['B'], rhs: ['C'] },
      { lhs: ['C'], rhs: ['A'] },
      { lhs: ['D'], rhs: ['D'] }, // trivial FD
    ];
    expect(findAllCandidateKeys(attrsMulti, fdsMulti).keys).toEqual([
      ['A', 'D', 'Z'],
      ['B', 'D', 'Z'],
      ['C', 'D', 'Z'],
    ]);

    // 3. Multiple equivalent minimal covers accepted regardless of presentation order
    const mcAttrs = ['A', 'B', 'C'];
    const mcFds: FD[] = [
      { lhs: ['A'], rhs: ['B'] },
      { lhs: ['B'], rhs: ['A'] },
      { lhs: ['A'], rhs: ['C'] },
      { lhs: ['B'], rhs: ['C'] },
    ];
    expect(
      validateMinimalCover(mcAttrs, mcFds, [
        { lhs: ['B'], rhs: ['A'] },
        { lhs: ['A'], rhs: ['B'] },
        { lhs: ['B'], rhs: ['C'] },
      ]).isMinimalCover,
    ).toBe(true);
    expect(
      validateMinimalCover(mcAttrs, mcFds, [
        { lhs: ['A'], rhs: ['B'] },
        { lhs: ['B'], rhs: ['A'] },
        { lhs: ['A'], rhs: ['C'] },
      ]).isMinimalCover,
    ).toBe(true);

    // 4. Alternative lossless + dep-preserving 3NF decompositions accepted
    const dAttrs = ['A', 'B', 'C', 'D'];
    const dFds: FD[] = [
      { lhs: ['A'], rhs: ['B'] },
      { lhs: ['B'], rhs: ['A'] },
      { lhs: ['B'], rhs: ['C'] },
    ];
    expect(
      validateDecomposition(dAttrs, dFds, [
        ['A', 'B'],
        ['B', 'C'],
        ['A', 'D'],
      ], { targetNf: '3NF', requireLossless: true, requireDepPreserving: true }).isValid,
    ).toBe(true);
    expect(
      validateDecomposition(dAttrs, dFds, [
        ['A', 'B'],
        ['A', 'C'],
        ['B', 'D'],
      ], { targetNf: '3NF', requireLossless: true, requireDepPreserving: true }).isValid,
    ).toBe(true);
  });
});
