import type { DraftCheckStatus, FD, TheoryDemoQuestion } from '@/types/spec';
import { gradeFdQuestion, toDemoGradeResult } from '@/engine/fd/grader';
import type { FdQuestion } from '@/engine/fd/types';

export interface DemoGradeResult {
  status: DraftCheckStatus;
  message: string;
}

function normalizeAttrToken(raw: string): string[] {
  const cleaned = raw.replace(/[{}\s]/g, '').toUpperCase();
  if (!cleaned) return [];
  if (cleaned.includes(',')) {
    return cleaned.split(',').filter(Boolean);
  }
  return cleaned.split('');
}

export function parseAttributeSet(input: string): string[] {
  const parts = input
    .replace(/[{}()]/g, '')
    .split(/[\s,;]+/)
    .flatMap((token) => normalizeAttrToken(token))
    .filter(Boolean);
  return Array.from(new Set(parts)).sort();
}

export function parseCandidateKeyList(input: string): string[] {
  const groups = input
    .split(/[,;\n]+/)
    .map((group) => {
      const attrs = Array.from(
        new Set(group.replace(/[{}\s()+]/g, '').toUpperCase().split('').filter(Boolean)),
      ).sort();
      return attrs.join('');
    })
    .filter(Boolean);
  return Array.from(new Set(groups)).sort();
}

export function parseFdList(input: string): FD[] | null {
  const chunks = input
    .split(/[;\n]+/)
    .map((c) => c.trim())
    .filter(Boolean);
  if (chunks.length === 0) return null;

  const result: FD[] = [];
  for (const chunk of chunks) {
    const parts = chunk.split(/->|→/);
    if (parts.length !== 2) return null;
    const lhs = parseAttributeSet(parts[0]);
    const rhs = parseAttributeSet(parts[1]);
    if (lhs.length === 0 || rhs.length === 0) return null;
    result.push({ lhs, rhs });
  }
  return result;
}

export function gradeDemoQuestion(
  question: TheoryDemoQuestion,
  rawInput: string,
): DemoGradeResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      status: 'unverified',
      message: 'Hãy nhập đáp án trước khi kiểm tra.',
    };
  }

  const engineResult = gradeFdQuestion(question as FdQuestion, rawInput, {
    allowSolutionTrace: false,
  });
  return toDemoGradeResult(engineResult, {
    labelSuffix: 'Chấm demo fixture Phase 1 — qua FD Engine',
  });
}
