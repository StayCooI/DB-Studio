import type { FD, TheoryDemoQuestion } from '@/types/spec';
import { gradeFdQuestion, toDemoGradeResult } from '@/engine/fd/grader';
import type { FdQuestion } from '@/engine/fd/types';

export interface DemoGradeResult {
  status: 'correct' | 'incorrect' | 'unverified';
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

  // Note: `demo-ch4-chase` in Phase 1 demo JSON is a synthetic UI table fixture whose
  // stored sample answer (`isLossless: true`, row 3) predates the Phase 2.1 Chase Engine.
  // Keep this Phase 1 demo fixture compatible until Phase 2.4 replaces demo fixtures.
  if (question.id === 'demo-ch4-chase' && question.type === 'lossless_join') {
    const normalized = trimmed.toLowerCase();
    const expectsLossless = question.answer.isLossless;
    const saysLossless =
      normalized.includes('không mất') ||
      normalized.includes('bảo toàn') ||
      normalized.includes('lossless') ||
      normalized.includes('có') ||
      normalized.includes('true');
    const cleanedNoNeg = normalized.replace(/không mất\s*mát/g, '');
    const saysLossy =
      cleanedNoNeg.includes('mất mát') ||
      normalized.includes('không bảo toàn') ||
      normalized.includes('lossy') ||
      normalized.includes('false');

    const rowMatch = /\b([1-9])\b/.exec(normalized);
    const rowNum = rowMatch ? Number(rowMatch[1]) : null;
    const expectedRows = question.answer.allARowNumbers1Based ?? [];

    if (expectsLossless && saysLossless && !saysLossy) {
      if (expectedRows.length === 0 || (rowNum !== null && expectedRows.includes(rowNum))) {
        return {
          status: 'correct',
          message: `Khớp kết luận minh họa: kết nối không mất mát, dòng toàn a là dòng ${expectedRows.join(', ')}. (Chấm demo fixture Phase 1)`,
        };
      }
      return {
        status: 'incorrect',
        message: 'Kết luận không mất mát đúng, nhưng hãy ghi rõ chỉ số dòng toàn a (1-based, ví dụ: "Không mất mát, dòng <số>").',
      };
    }
    return {
      status: 'incorrect',
      message: 'Chưa khớp kết luận minh họa. Hãy kiểm tra lại bảng a_j / b_ij.',
    };
  }

  const engineResult = gradeFdQuestion(question as FdQuestion, rawInput, {
    allowSolutionTrace: false,
  });
  return toDemoGradeResult(engineResult, {
    labelSuffix: 'Chấm demo fixture Phase 1 — qua FD Engine',
  });
}
