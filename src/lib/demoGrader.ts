import type { FD, TheoryDemoQuestion } from '@/types/spec';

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

function serializeFdSet(fds: FD[]): string[] {
  return fds
    .map((fd) => `${[...fd.lhs].sort().join('')}->${[...fd.rhs].sort().join('')}`)
    .sort();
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

  switch (question.type) {
    case 'attribute_closure': {
      const actual = parseAttributeSet(trimmed);
      const expected = [...question.answer.closure].map((x) => x.toUpperCase()).sort();
      const matched =
        actual.length === expected.length &&
        actual.every((attr, idx) => attr === expected[idx]);
      return matched
        ? {
            status: 'correct',
            message: `Chính xác trên dữ liệu minh họa: X⁺ = {${expected.join(', ')}}. (Chấm demo fixture Phase 1)`,
          }
        : {
            status: 'incorrect',
            message: `Chưa khớp đáp án mẫu ({${actual.join(', ') || '∅'}}). Gợi ý: kiểm tra lại thứ tự kích hoạt phụ thuộc hàm.`,
          };
    }

    case 'candidate_keys': {
      const actual = parseCandidateKeyList(trimmed);
      const expected = question.answer.keys
        .map((k) => [...k].map((x) => x.toUpperCase()).sort().join(''))
        .sort();
      const matched =
        actual.length === expected.length &&
        actual.every((k, idx) => k === expected[idx]);
      return matched
        ? {
            status: 'correct',
            message: `Chính xác trên dữ liệu minh họa: tập khóa là {${expected.join(', ')}}. (Chấm demo fixture Phase 1)`,
          }
        : {
            status: 'incorrect',
            message: `Chưa khớp tập khóa mẫu (${actual.join(', ') || 'trống'}). Kiểm tra lại xem khóa đã tối tiểu chưa hoặc còn thiếu khóa từ TG không.`,
          };
    }

    case 'minimal_cover': {
      const parsed = parseFdList(trimmed);
      if (!parsed) {
        return {
          status: 'incorrect',
          message: 'Định dạng chưa hợp lệ. Hãy viết mỗi phụ thuộc hàm dạng A -> B, cách nhau bởi dấu ";" hoặc xuống dòng.',
        };
      }
      const actualSerialized = serializeFdSet(parsed);
      const matched = question.answer.canonicalExamples.some((example) => {
        const expectedSerialized = serializeFdSet(example);
        return (
          actualSerialized.length === expectedSerialized.length &&
          actualSerialized.every((item, idx) => item === expectedSerialized[idx])
        );
      });
      return matched
        ? {
            status: 'correct',
            message: 'Khớp phủ tối thiểu mẫu Fc. (Lưu ý: chấm đối chiếu mẫu fixture Phase 1; kiểm tra tương đương tổng quát sẽ có ở Phase 2)',
          }
        : {
            status: 'incorrect',
            message: 'Chưa khớp phủ tối thiểu mẫu Fc. Hãy kiểm tra lại bước loại thuộc tính dư ở vế trái và bước loại PTH dư.',
          };
    }

    case 'lossless_join': {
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
          message: 'Kết luận không mất mát đúng, nhưng hãy ghi rõ chỉ số dòng toàn a (1-based, ví dụ: "Không mất mát, dòng 3").',
        };
      }
      return {
        status: 'incorrect',
        message: 'Chưa khớp kết luận mẫu. Hãy điền dạng "Không mất mát, dòng 3" và kiểm tra bảng a_j / b_ij.',
      };
    }

    case 'single_choice': {
      const matched = trimmed === question.answer.correctOptionId;
      return matched
        ? {
            status: 'correct',
            message: 'Chính xác: BCNF yêu cầu mọi vế trái của phụ thuộc hàm không tầm thường đều là siêu khóa.',
          }
        : {
            status: 'incorrect',
            message: 'Chưa đúng. Hãy so sánh ngoại lệ "thuộc tính khóa ở vế phải" giữa 3NF và BCNF.',
          };
    }
  }
}
