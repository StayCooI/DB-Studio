import type { FinalTheoryQuestion } from '@/types/spec';
import type { DemoGradeResult } from '@/lib/demoGrader';
import { normalizeVietnameseText } from '@/data/knowledgeLibrary';

export function parseMultiChoiceInput(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ).sort();
}

export function serializeMultiChoiceInput(ids: string[]): string {
  return Array.from(new Set(ids.filter(Boolean))).sort().join(',');
}

function normalizeShortAnswerText(input: string, caseSensitive: boolean): string {
  const collapsed = input.trim().replace(/\s+/g, ' ');
  return caseSensitive ? collapsed : collapsed.toLowerCase();
}

function normalizeSqlExprText(input: string, caseSensitive: boolean): string {
  const collapsed = input
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\s*([(),.])\s*/g, '$1')
    .replace(/;+$/, '');
  return caseSensitive ? collapsed : collapsed.toLowerCase();
}

function canonicalAttributeSetKey(input: string, caseSensitive: boolean): string | null {
  const stripped = input.trim().replace(/^[\s{[(]+|[\s}\])]+$/g, '');
  if (!stripped) return null;
  const hasSep = /[\s,;]/.test(stripped);
  let tokens: string[];
  if (hasSep) {
    tokens = stripped
      .split(/[\s,;]+/)
      .map((t) => t.trim())
      .filter(Boolean);
  } else {
    if (!/^[A-Za-z0-9_]+$/.test(stripped)) return null;
    tokens = stripped.split('');
  }
  if (tokens.length === 0 || tokens.some((t) => !/^[A-Za-z0-9_]+$/.test(t))) return null;
  const normed = tokens.map((t) => (caseSensitive ? t : t.toUpperCase()));
  return Array.from(new Set(normed)).sort().join('|');
}

function canonicalSingleFdKey(input: string, caseSensitive: boolean): string | null {
  const cleaned = input.trim().replace(/^[\s{[(]+|[\s}\])]+$/g, '');
  const arrowParts = cleaned.split(/\s*(?:-->|->|→|\\to)\s*/);
  if (arrowParts.length !== 2) return null;
  const lhs = canonicalAttributeSetKey(arrowParts[0], caseSensitive);
  const rhs = canonicalAttributeSetKey(arrowParts[1], caseSensitive);
  if (!lhs || !rhs) return null;
  return `${lhs}->${rhs}`;
}

export function gradeFinalTheoryQuestion(
  question: FinalTheoryQuestion,
  rawInput: string,
): DemoGradeResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      status: 'invalid_input',
      message: 'Vui lòng chọn hoặc nhập câu trả lời trước khi kiểm tra.',
    };
  }

  switch (question.type) {
    case 'single_choice': {
      const ok = trimmed === question.answer.correctOptionId;
      return ok
        ? { status: 'correct', message: 'Chính xác.' }
        : { status: 'incorrect', message: 'Chưa chính xác. Hãy xem lại gợi ý hoặc lời giải.' };
    }

    case 'multiple_choice': {
      const submitted = parseMultiChoiceInput(trimmed);
      if (submitted.length === 0) {
        return {
          status: 'invalid_input',
          message: 'Vui lòng chọn ít nhất một phương án.',
        };
      }
      const expected = [...question.answer.correctOptionIds].sort();
      const exact =
        submitted.length === expected.length &&
        submitted.every((val, idx) => val === expected[idx]);
      if (exact) {
        return { status: 'correct', message: 'Chính xác tất cả các phương án.' };
      }
      const matched = submitted.filter((id) => expected.includes(id)).length;
      return {
        status: 'incorrect',
        message: `Chưa chính xác (đã chọn đúng ${matched}/${expected.length} phương án chuẩn, cần chọn đúng đủ tất cả).`,
      };
    }

    case 'numeric_answer': {
      const normalized = trimmed.replace(/,/g, '.');
      if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(normalized)) {
        return {
          status: 'invalid_input',
          message: 'Vui lòng nhập một giá trị số hợp lệ.',
        };
      }
      const parsed = Number(normalized);
      if (!Number.isFinite(parsed)) {
        return {
          status: 'invalid_input',
          message: 'Giá trị số không hợp lệ.',
        };
      }
      const tol = question.answer.tolerance ?? 0;
      const ok = Math.abs(parsed - question.answer.value) <= tol;
      return ok
        ? { status: 'correct', message: 'Chính xác.' }
        : { status: 'incorrect', message: 'Giá trị số chưa chính xác.' };
    }

    case 'short_answer': {
      const caseSensitive = Boolean(question.answer.caseSensitive);
      const semantic = question.answer.semanticMatch;
      const normUser = normalizeShortAnswerText(trimmed, caseSensitive);
      const normUserNoAccent = normalizeVietnameseText(trimmed);

      const ok = question.answer.acceptedAnswers.some((acc) => {
        if (semantic === 'attribute_set') {
          const uKey = canonicalAttributeSetKey(trimmed, caseSensitive);
          const aKey = canonicalAttributeSetKey(acc, caseSensitive);
          if (uKey && aKey && uKey === aKey) return true;
        }
        if (semantic === 'single_fd') {
          const uFd = canonicalSingleFdKey(trimmed, caseSensitive);
          const aFd = canonicalSingleFdKey(acc, caseSensitive);
          if (uFd && aFd && uFd === aFd) return true;
        }
        if (semantic === 'sql_expr') {
          if (normalizeSqlExprText(trimmed, caseSensitive) === normalizeSqlExprText(acc, caseSensitive)) {
            return true;
          }
        }
        const normAcc = normalizeShortAnswerText(acc, caseSensitive);
        if (normUser === normAcc) return true;
        if (!caseSensitive && normUserNoAccent === normalizeVietnameseText(acc)) return true;
        return false;
      });
      return ok
        ? { status: 'correct', message: 'Chính xác.' }
        : { status: 'incorrect', message: 'Câu trả lời chưa khớp với đáp án chuẩn.' };
    }

    case 'structured_answer':
    case 'worked_solution': {
      return {
        status: 'manual_review',
        message: 'Câu hỏi tự luận/cấu trúc cần tự đối chiếu với đáp án chuẩn và các bước giải.',
      };
    }
  }
}

export function formatFinalUserAnswer(
  question: FinalTheoryQuestion,
  rawInput: string,
  displayOptions?: readonly { id: string; text: string }[],
): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return '';
  if (question.type === 'single_choice') {
    const opts = displayOptions ?? question.options;
    const idx = opts.findIndex((o) => o.id === trimmed);
    if (idx >= 0) {
      return `${String.fromCharCode(65 + idx)}. ${opts[idx].text}`;
    }
    return trimmed;
  }
  if (question.type === 'multiple_choice') {
    const opts = displayOptions ?? question.options;
    const ids = new Set(parseMultiChoiceInput(trimmed));
    const matched = opts
      .map((o, idx) => (ids.has(o.id) ? `- ${String.fromCharCode(65 + idx)}. ${o.text}` : null))
      .filter((x): x is string => x !== null);
    return matched.length > 0 ? matched.join('\n') : trimmed;
  }
  return trimmed;
}

export function formatFinalCorrectAnswer(
  question: FinalTheoryQuestion,
  displayOptions?: readonly { id: string; text: string }[],
): string {
  switch (question.type) {
    case 'single_choice': {
      const opts = displayOptions ?? question.options;
      const idx = opts.findIndex((o) => o.id === question.answer.correctOptionId);
      if (idx >= 0) {
        return `${String.fromCharCode(65 + idx)}. ${opts[idx].text}`;
      }
      return question.answer.correctOptionId;
    }
    case 'multiple_choice': {
      const opts = displayOptions ?? question.options;
      return opts
        .map((o, idx) =>
          question.answer.correctOptionIds.includes(o.id)
            ? `- ${String.fromCharCode(65 + idx)}. ${o.text}`
            : null,
        )
        .filter((x): x is string => x !== null)
        .join('\n');
    }
    case 'numeric_answer':
      return `${question.answer.value}${question.answer.unit ? ` ${question.answer.unit}` : ''}`;
    case 'short_answer':
      return question.answer.acceptedAnswers[0] ?? '';
    case 'structured_answer': {
      const formatVal = (val: unknown): string => {
        if (val === null || val === undefined) return '';
        if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return String(val);
        if (Array.isArray(val)) return val.map(formatVal).join(', ');
        if (typeof val === 'object') {
          return Object.entries(val as Record<string, unknown>)
            .map(([k, v]) => `${k}: ${formatVal(v)}`)
            .join('; ');
        }
        return String(val);
      };
      return formatVal(question.answer.referenceAnswer);
    }
    case 'worked_solution':
      return question.answer.finalSummary;
  }
}
