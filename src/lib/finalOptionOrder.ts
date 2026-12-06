/**
 * Deterministic option ordering for Final Theory single_choice and multiple_choice questions.
 * Preserves original option IDs so grading remains strictly ID-based.
 */

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function getDeterministicOptionOrder<T extends { id: string }>(
  options: readonly T[],
  seed: string,
): T[] {
  const copy = [...options];
  if (copy.length <= 1) return copy;
  const rand = mulberry32(fnv1a32(seed));
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function getPracticeOptions<T extends { id: string }>(
  questionId: string,
  options: readonly T[],
  disableShuffle = false,
): T[] {
  if (disableShuffle) return [...options];
  return getDeterministicOptionOrder(options, `practice:${questionId}`);
}

export function getMockExamOptions<T extends { id: string }>(
  sessionId: string,
  questionId: string,
  options: readonly T[],
  disableShuffle = false,
): T[] {
  if (disableShuffle) return [...options];
  return getDeterministicOptionOrder(options, `mock:${sessionId}:${questionId}`);
}
