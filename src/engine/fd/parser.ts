import {
  DEFAULT_FD_LIMITS,
  InvalidQuestionError,
  type FD,
  type FdEngineLimits,
  type NormalFormLevel,
  type ParseResult,
} from './types';

export interface AttributeLookup {
  canonical: string[];
  exactSet: Set<string>;
  lowerToCanonical: Map<string, string | null>; // null means case collision in schema
  singleCharLowerSet: Set<string>;
  hasCaseCollision: boolean;
}

const EMPTY_MARKERS = new Set([
  '∅',
  '{}',
  '()',
  '[]',
  'empty',
  'rỗng',
  'rong',
  'không có',
  'khong co',
  '\\emptyset',
  '\\varnothing',
]);

export function resolveLimits(limits?: Partial<FdEngineLimits>): FdEngineLimits {
  return {
    maxClosureIterations: limits?.maxClosureIterations ?? DEFAULT_FD_LIMITS.maxClosureIterations,
    maxKeySearchStates: limits?.maxKeySearchStates ?? DEFAULT_FD_LIMITS.maxKeySearchStates,
    maxProjectionStates: limits?.maxProjectionStates ?? DEFAULT_FD_LIMITS.maxProjectionStates,
    maxSearchNodes: limits?.maxSearchNodes ?? DEFAULT_FD_LIMITS.maxSearchNodes,
    maxChaseIterations: limits?.maxChaseIterations ?? DEFAULT_FD_LIMITS.maxChaseIterations,
    maxChaseCells: limits?.maxChaseCells ?? DEFAULT_FD_LIMITS.maxChaseCells,
    maxChaseTraceCells: limits?.maxChaseTraceCells ?? DEFAULT_FD_LIMITS.maxChaseTraceCells,
    maxTraceEntries: limits?.maxTraceEntries ?? DEFAULT_FD_LIMITS.maxTraceEntries,
  };
}

export function isExplicitEmptyMarker(raw: string): boolean {
  const norm = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  return EMPTY_MARKERS.has(norm);
}

export function buildAttributeLookup(attributes: readonly string[]): AttributeLookup {
  if (!Array.isArray(attributes) || attributes.length === 0) {
    throw new InvalidQuestionError('Tập thuộc tính U của lược đồ phải khác rỗng.');
  }

  const canonical: string[] = [];
  const exactSet = new Set<string>();
  const lowerToCanonical = new Map<string, string | null>();
  const singleCharLowerSet = new Set<string>();
  let hasCaseCollision = false;

  for (const raw of attributes) {
    if (typeof raw !== 'string') {
      throw new InvalidQuestionError('Tên thuộc tính trong U phải là chuỗi ký tự.');
    }
    const attr = raw.trim();
    if (!attr) {
      throw new InvalidQuestionError('Tồn tại tên thuộc tính rỗng trong U.');
    }
    if (exactSet.has(attr)) {
      throw new InvalidQuestionError(`Thuộc tính "${attr}" bị trùng lặp trong U.`);
    }
    exactSet.add(attr);
    canonical.push(attr);

    const lower = attr.toLowerCase();
    if (lowerToCanonical.has(lower)) {
      lowerToCanonical.set(lower, null);
      hasCaseCollision = true;
    } else {
      lowerToCanonical.set(lower, attr);
    }
    if (attr.length === 1) {
      singleCharLowerSet.add(lower);
    }
  }

  return {
    canonical,
    exactSet,
    lowerToCanonical,
    singleCharLowerSet,
    hasCaseCollision,
  };
}

export function resolveCanonicalAttribute(
  token: string,
  lookup: AttributeLookup,
): string | null {
  if (lookup.exactSet.has(token)) {
    return token;
  }
  const ci = lookup.lowerToCanonical.get(token.toLowerCase());
  return ci ?? null;
}

export function canonicalizeAttributeList(
  attrs: readonly string[],
  lookup: AttributeLookup,
  contextLabel: string,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of attrs) {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed) {
      throw new InvalidQuestionError(`Thuộc tính rỗng trong ${contextLabel}.`);
    }
    const resolved = resolveCanonicalAttribute(trimmed, lookup);
    if (!resolved) {
      throw new InvalidQuestionError(
        `Thuộc tính "${trimmed}" trong ${contextLabel} không thuộc tập U.`,
      );
    }
    if (!seen.has(resolved)) {
      seen.add(resolved);
      out.push(resolved);
    }
  }
  return out;
}

export function validateRelationSchema(
  attributes: readonly string[],
  fds: readonly FD[],
  options?: { allowEmptyLhs?: boolean },
): { lookup: AttributeLookup; attributes: string[]; fds: FD[] } {
  const lookup = buildAttributeLookup(attributes);
  if (!Array.isArray(fds)) {
    throw new InvalidQuestionError('Danh sách phụ thuộc hàm F không hợp lệ.');
  }

  const normalizedFds: FD[] = [];
  for (let i = 0; i < fds.length; i += 1) {
    const fd = fds[i];
    if (!fd || !Array.isArray(fd.lhs) || !Array.isArray(fd.rhs)) {
      throw new InvalidQuestionError(`Phụ thuộc hàm thứ ${i + 1} không đúng cấu trúc lhs/rhs.`);
    }
    const lhs = canonicalizeAttributeList(fd.lhs, lookup, `vế trái của PTH thứ ${i + 1}`);
    const rhs = canonicalizeAttributeList(fd.rhs, lookup, `vế phải của PTH thứ ${i + 1}`);
    if (lhs.length === 0 && !options?.allowEmptyLhs) {
      throw new InvalidQuestionError(`Vế trái của PTH thứ ${i + 1} không được rỗng.`);
    }
    if (rhs.length === 0) {
      throw new InvalidQuestionError(`Vế phải của PTH thứ ${i + 1} không được rỗng.`);
    }
    normalizedFds.push({ lhs, rhs });
  }

  return { lookup, attributes: [...lookup.canonical], fds: normalizedFds };
}

function checkBalancedBrackets(input: string): boolean {
  const stack: string[] = [];
  const pairs: Record<string, string> = {
    ')': '(',
    '}': '{',
    ']': '[',
  };
  for (const ch of input) {
    if (ch === '(' || ch === '{' || ch === '[') {
      stack.push(ch);
    } else if (ch === ')' || ch === '}' || ch === ']') {
      if (stack.length === 0 || stack[stack.length - 1] !== pairs[ch]) {
        return false;
      }
      stack.pop();
    }
  }
  return stack.length === 0;
}

function stripMatchingOuterPair(text: string, openCh: string, closeCh: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith(openCh) || !trimmed.endsWith(closeCh)) {
    return trimmed;
  }
  let depth = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === openCh) depth += 1;
    else if (ch === closeCh) depth -= 1;
    if (depth === 0 && i < trimmed.length - 1) {
      return trimmed;
    }
  }
  return trimmed.slice(1, -1).trim();
}

function stripOuterContainers(text: string): string {
  let cur = text.trim();
  while (true) {
    const nextBrace = stripMatchingOuterPair(cur, '{', '}');
    if (nextBrace !== cur) {
      cur = nextBrace;
      continue;
    }
    const nextParen = stripMatchingOuterPair(cur, '(', ')');
    if (nextParen !== cur) {
      cur = nextParen;
      continue;
    }
    const nextBracket = stripMatchingOuterPair(cur, '[', ']');
    if (nextBracket !== cur) {
      cur = nextBracket;
      continue;
    }
    return cur;
  }
}

function splitTopLevel(text: string, delimiters: Set<string>): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '(' || ch === '{' || ch === '[') {
      depth += 1;
    } else if (ch === ')' || ch === '}' || ch === ']') {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0 && delimiters.has(ch)) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/**
 * Segments a single non-whitespace, non-comma token against `lookup`.
 * - Direct attribute match always resolves unambiguously to that single attribute.
 * - Concatenated single-letter syntax (e.g. `ABC`) is accepted ONLY when:
 *   1) all resulting segments are 1-character schema attributes, and
 *   2) there is exactly 1 valid segmentation across all schema attributes.
 * - Multi-character attribute names are NEVER split into single letters.
 */
function segmentTokenWithSchema(
  rawToken: string,
  lookup: AttributeLookup,
): ParseResult<string[]> {
  const token = rawToken.trim();
  if (!token) {
    return { ok: true, value: [] };
  }

  // Reject characters that clearly indicate unparsed syntax noise
  if (/[^A-Za-z0-9_À-ỹ]/u.test(token)) {
    return {
      ok: false,
      error: {
        code: 'SYNTAX_ERROR',
        message: `Ký tự không hợp lệ trong tên thuộc tính: "${token}".`,
        details: [token],
      },
    };
  }

  const direct = resolveCanonicalAttribute(token, lookup);
  if (direct !== null) {
    return { ok: true, value: [direct] };
  }

  // Try segmenting concatenated tokens across schema attributes using DP
  const n = token.length;
  // Store up to 2 segmentations per position to detect ambiguity
  const dp: (string[][] | null)[] = new Array(n + 1).fill(null);
  dp[0] = [[]];

  for (let i = 0; i < n; i += 1) {
    const prefixes = dp[i];
    if (!prefixes) continue;

    for (const attr of lookup.canonical) {
      const len = attr.length;
      if (i + len > n) continue;
      const slice = token.slice(i, i + len);
      const matchesExact = slice === attr;
      const matchesCi =
        !lookup.hasCaseCollision &&
        lookup.lowerToCanonical.get(attr.toLowerCase()) === attr &&
        slice.toLowerCase() === attr.toLowerCase();

      if (!matchesExact && !matchesCi) continue;

      const target = dp[i + len] ?? [];
      for (const prefix of prefixes) {
        if (target.length >= 2) break;
        target.push([...prefix, attr]);
      }
      dp[i + len] = target;
    }
  }

  const solutions = dp[n] ?? [];
  if (solutions.length === 0) {
    return {
      ok: false,
      error: {
        code: 'UNKNOWN_ATTRIBUTE',
        message: `Thuộc tính "${token}" không tồn tại trong lược đồ U = {${lookup.canonical.join(', ')}}.`,
        details: [token],
      },
    };
  }

  if (solutions.length > 1) {
    return {
      ok: false,
      error: {
        code: 'AMBIGUOUS_ATTRIBUTE_SYNTAX',
        message: `Cú pháp viết liền "${token}" gây mơ hồ trên lược đồ hiện tại; hãy ngăn cách các thuộc tính bằng dấu phẩy hoặc khoảng trắng.`,
        details: [token],
      },
    };
  }

  const [onlySeg] = solutions;
  // Disallow silent concatenation of multi-char attributes without separators
  if (onlySeg.some((attr) => attr.length > 1)) {
    return {
      ok: false,
      error: {
        code: 'SYNTAX_ERROR',
        message: `Thuộc tính nhiều ký tự trong "${token}" cần được ngăn cách rõ ràng bằng dấu phẩy hoặc khoảng trắng.`,
        details: [token],
      },
    };
  }

  return { ok: true, value: onlySeg };
}

export interface ParseAttributeSetOptions {
  allowEmpty?: boolean;
  splitSingleCharWithoutSchema?: boolean;
  preserveInputOrder?: boolean;
}

export function parseAttributeSetInput(
  input: string,
  schemaAttributes?: readonly string[],
  options?: ParseAttributeSetOptions,
): ParseResult<string[]> {
  const trimmed = input.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: {
        code: 'EMPTY_INPUT',
        message: 'Hãy nhập tập thuộc tính trước khi kiểm tra.',
      },
    };
  }

  if (!checkBalancedBrackets(trimmed)) {
    return {
      ok: false,
      error: {
        code: 'SYNTAX_ERROR',
        message: 'Dấu ngoặc `{}` hoặc `()` không cân đối.',
      },
    };
  }

  if (/->|→/.test(trimmed)) {
    return {
      ok: false,
      error: {
        code: 'SYNTAX_ERROR',
        message: 'Tập thuộc tính không được chứa dấu mũi tên phụ thuộc hàm.',
      },
    };
  }

  const lookup = schemaAttributes ? buildAttributeLookup(schemaAttributes) : null;

  if (isExplicitEmptyMarker(trimmed)) {
    if (lookup && resolveCanonicalAttribute(trimmed, lookup)) {
      // Exact schema attribute happens to share name with an empty word
    } else if (options?.allowEmpty) {
      return { ok: true, value: [] };
    } else {
      return {
        ok: false,
        error: {
          code: 'EMPTY_SET_NOT_ALLOWED',
          message: 'Bài toán không cho phép tập thuộc tính rỗng ở vị trí này.',
        },
      };
    }
  }

  const inner = stripOuterContainers(trimmed);
  if (!inner) {
    if (options?.allowEmpty) {
      return { ok: true, value: [] };
    }
    return {
      ok: false,
      error: {
        code: 'EMPTY_SET_NOT_ALLOWED',
        message: 'Tập thuộc tính không được rỗng.',
      },
    };
  }

  if (/[{}()[\]]/.test(inner)) {
    return {
      ok: false,
      error: {
        code: 'SYNTAX_ERROR',
        message: 'Cú pháp dấu ngoặc trong tập thuộc tính chưa hợp lệ.',
      },
    };
  }

  const rawTokens = inner
    .split(/[\s,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  if (rawTokens.length === 0) {
    return options?.allowEmpty
      ? { ok: true, value: [] }
      : {
          ok: false,
          error: {
            code: 'EMPTY_SET_NOT_ALLOWED',
            message: 'Tập thuộc tính không được rỗng.',
          },
        };
  }

  const collected: string[] = [];
  const seen = new Set<string>();

  for (const tok of rawTokens) {
    if (lookup) {
      const segRes = segmentTokenWithSchema(tok, lookup);
      if (!segRes.ok) return segRes;
      for (const attr of segRes.value) {
        if (!seen.has(attr)) {
          seen.add(attr);
          collected.push(attr);
        }
      }
    } else {
      if (/[^A-Za-z0-9_À-ỹ]/u.test(tok)) {
        return {
          ok: false,
          error: {
            code: 'SYNTAX_ERROR',
            message: `Ký tự không hợp lệ trong tên thuộc tính: "${tok}".`,
          },
        };
      }
      const parts = options?.splitSingleCharWithoutSchema ? tok.split('') : [tok];
      for (const attr of parts) {
        if (!seen.has(attr)) {
          seen.add(attr);
          collected.push(attr);
        }
      }
    }
  }

  if (!options?.preserveInputOrder && lookup) {
    const orderIdx = new Map(lookup.canonical.map((a, idx) => [a, idx]));
    collected.sort((a, b) => (orderIdx.get(a) ?? 0) - (orderIdx.get(b) ?? 0));
  }

  return { ok: true, value: collected };
}

export function parseKeyListInput(
  input: string,
  schemaAttributes?: readonly string[],
): ParseResult<string[][]> {
  const trimmed = input.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: {
        code: 'EMPTY_INPUT',
        message: 'Hãy nhập danh sách khóa trước khi kiểm tra.',
      },
    };
  }

  if (!checkBalancedBrackets(trimmed)) {
    return {
      ok: false,
      error: {
        code: 'SYNTAX_ERROR',
        message: 'Dấu ngoặc `{}` hoặc `()` không cân đối.',
      },
    };
  }

  // Strip a single outer container ONLY if it wraps multiple groups or simple list like `{AB, AC}`
  let body = trimmed;
  const unwrapped = stripMatchingOuterPair(body, '{', '}');
  if (unwrapped !== body) {
    body = unwrapped;
  } else {
    const unwrappedArr = stripMatchingOuterPair(body, '[', ']');
    if (unwrappedArr !== body) {
      body = unwrappedArr;
    }
  }

  const rawGroups = splitTopLevel(body, new Set([',', ';', '\n']))
    .map((g) => g.trim())
    .filter(Boolean);

  if (rawGroups.length === 0) {
    return {
      ok: false,
      error: {
        code: 'SYNTAX_ERROR',
        message: 'Không đọc được khóa ứng viên hợp lệ.',
      },
    };
  }

  const parsedKeys: string[][] = [];
  for (const group of rawGroups) {
    const normalizedGroup = group.replace(/\+/g, ' ');
    const parsed = parseAttributeSetInput(normalizedGroup, schemaAttributes, {
      allowEmpty: false,
    });
    if (!parsed.ok) return parsed;
    parsedKeys.push(parsed.value);
  }

  return { ok: true, value: parsedKeys };
}

export interface ParseFdListOptions {
  allowEmptyFdSet?: boolean;
  allowEmptyLhs?: boolean;
  allowEmptyRhs?: boolean;
}

function splitChunkIntoRawFds(chunk: string): ParseResult<string[]> {
  const arrowMatches = chunk.match(/->|→/g);
  const arrowCount = arrowMatches ? arrowMatches.length : 0;
  if (arrowCount === 0) {
    return {
      ok: false,
      error: {
        code: 'SYNTAX_ERROR',
        message: `Phụ thuộc hàm "${chunk.trim()}" thiếu mũi tên "->" hoặc "→".`,
      },
    };
  }
  if (arrowCount === 1) {
    return { ok: true, value: [chunk.trim()] };
  }

  // Multiple arrows on the same line/semicolon chunk: allow comma separation ONLY if unambiguous
  const commaParts = splitTopLevel(chunk, new Set([','])).map((p) => p.trim());
  if (commaParts.some((p) => !p)) {
    return {
      ok: false,
      error: {
        code: 'SYNTAX_ERROR',
        message: `Dấu phẩy dư thừa trong "${chunk.trim()}".`,
      },
    };
  }

  const allSingleArrow = commaParts.every((p) => {
    const m = p.match(/->|→/g);
    return (m ? m.length : 0) === 1;
  });

  if (!allSingleArrow) {
    return {
      ok: false,
      error: {
        code: 'AMBIGUOUS_FD_SEPARATOR',
        message:
          'Không rõ ranh giới giữa các phụ thuộc hàm chứa dấu phẩy. Hãy ngăn cách các phụ thuộc hàm bằng dấu ";" hoặc xuống dòng.',
      },
    };
  }

  return { ok: true, value: commaParts };
}

export function parseFdListInput(
  input: string,
  schemaAttributes?: readonly string[],
  options?: ParseFdListOptions,
): ParseResult<FD[]> {
  const trimmed = input.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: {
        code: 'EMPTY_INPUT',
        message: 'Hãy nhập tập phụ thuộc hàm trước khi kiểm tra.',
      },
    };
  }

  if (!checkBalancedBrackets(trimmed)) {
    return {
      ok: false,
      error: {
        code: 'SYNTAX_ERROR',
        message: 'Dấu ngoặc `{}` hoặc `()` trong tập phụ thuộc hàm không cân đối.',
      },
    };
  }

  if (isExplicitEmptyMarker(trimmed)) {
    if (options?.allowEmptyFdSet) {
      return { ok: true, value: [] };
    }
    return {
      ok: false,
      error: {
        code: 'EMPTY_SET_NOT_ALLOWED',
        message: 'Tập phụ thuộc hàm không được rỗng.',
      },
    };
  }

  let body = trimmed;
  // Strip optional leading `F =` or `Fc =`
  body = body.replace(/^[A-Za-z][A-Za-z0-9_']*?\s*=\s*/, '');
  body = stripMatchingOuterPair(body, '{', '}');

  if (isExplicitEmptyMarker(body) || body === '') {
    if (options?.allowEmptyFdSet) {
      return { ok: true, value: [] };
    }
    return {
      ok: false,
      error: {
        code: 'EMPTY_SET_NOT_ALLOWED',
        message: 'Tập phụ thuộc hàm không được rỗng.',
      },
    };
  }

  const majorChunks = splitTopLevel(body, new Set([';', '\n']))
    .map((c) => c.trim())
    .filter(Boolean);

  const rawFds: string[] = [];
  for (const chunk of majorChunks) {
    const splitRes = splitChunkIntoRawFds(chunk);
    if (!splitRes.ok) return splitRes;
    rawFds.push(...splitRes.value);
  }

  if (rawFds.length === 0) {
    return options?.allowEmptyFdSet
      ? { ok: true, value: [] }
      : {
          ok: false,
          error: {
            code: 'SYNTAX_ERROR',
            message: 'Không tìm thấy phụ thuộc hàm hợp lệ.',
          },
        };
  }

  const result: FD[] = [];
  for (const rawFd of rawFds) {
    const sides = rawFd.split(/->|→/);
    if (sides.length !== 2) {
      return {
        ok: false,
        error: {
          code: 'SYNTAX_ERROR',
          message: `Phụ thuộc hàm "${rawFd}" phải có đúng một mũi tên "->" hoặc "→".`,
        },
      };
    }

    const lhsRes = parseAttributeSetInput(sides[0], schemaAttributes, {
      allowEmpty: options?.allowEmptyLhs ?? false,
    });
    if (!lhsRes.ok) {
      if (lhsRes.error.code === 'EMPTY_INPUT' || lhsRes.error.code === 'EMPTY_SET_NOT_ALLOWED') {
        return {
          ok: false,
          error: {
            code: 'EMPTY_LHS_NOT_ALLOWED',
            message: `Vế trái của "${rawFd}" không được để trống.`,
          },
        };
      }
      return lhsRes;
    }

    const rhsRes = parseAttributeSetInput(sides[1], schemaAttributes, {
      allowEmpty: options?.allowEmptyRhs ?? false,
    });
    if (!rhsRes.ok) {
      if (rhsRes.error.code === 'EMPTY_INPUT' || rhsRes.error.code === 'EMPTY_SET_NOT_ALLOWED') {
        return {
          ok: false,
          error: {
            code: 'EMPTY_RHS_NOT_ALLOWED',
            message: `Vế phải của "${rawFd}" không được để trống.`,
          },
        };
      }
      return rhsRes;
    }

    result.push({ lhs: lhsRes.value, rhs: rhsRes.value });
  }

  return { ok: true, value: result };
}

export function parseDecompositionInput(
  input: string,
  schemaAttributes: readonly string[],
): ParseResult<string[][]> {
  const trimmed = input.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: {
        code: 'EMPTY_INPUT',
        message: 'Hãy nhập phép tách các lược đồ con trước khi kiểm tra.',
      },
    };
  }

  if (!checkBalancedBrackets(trimmed)) {
    return {
      ok: false,
      error: {
        code: 'SYNTAX_ERROR',
        message: 'Dấu ngoặc trong phép tách không cân đối.',
      },
    };
  }

  const lookup = buildAttributeLookup(schemaAttributes);

  let body = trimmed.replace(/^(?:ρ|rho|D)\s*=\s*/iu, '').trim();
  body = stripOuterContainers(body);

  const rawParts = splitTopLevel(body, new Set([',', ';', '\n']))
    .map((p) => p.trim())
    .filter(Boolean);

  if (rawParts.length === 0) {
    return {
      ok: false,
      error: {
        code: 'SYNTAX_ERROR',
        message: 'Không tìm thấy lược đồ con nào trong phép tách.',
      },
    };
  }

  const schemas: string[][] = [];
  for (const part of rawParts) {
    let attrsText = part;
    // Match `R1 = AB` or `S = {sid, name}`
    const eqMatch = /^([A-Za-z_][A-Za-z0-9_']*)\s*=\s*(.+)$/.exec(attrsText);
    if (eqMatch && !resolveCanonicalAttribute(eqMatch[1], lookup)) {
      attrsText = eqMatch[2].trim();
    } else {
      // Match `R1(A, B)` or `Sales(sid, item)` — only treat prefix as relation name if it's not a standalone attr list
      const fnMatch = /^([A-Za-z_][A-Za-z0-9_']*)\s*\(([^()]+)\)$/.exec(attrsText);
      if (fnMatch) {
        attrsText = fnMatch[2].trim();
      }
    }

    const parsed = parseAttributeSetInput(attrsText, schemaAttributes, { allowEmpty: false });
    if (!parsed.ok) return parsed;
    schemas.push(parsed.value);
  }

  return { ok: true, value: schemas };
}

export function parseCardinalityOrderInput(
  input: string,
  validLabels: readonly string[],
  expectedDirection: 'asc' | 'desc',
): ParseResult<string[]> {
  const trimmed = input.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: {
        code: 'EMPTY_INPUT',
        message: 'Hãy nhập thứ tự các tập thuộc tính trước khi kiểm tra.',
      },
    };
  }

  // Reject contradictory directional operators
  if (expectedDirection === 'desc' && /</.test(trimmed)) {
    return {
      ok: false,
      error: {
        code: 'SYNTAX_ERROR',
        message: 'Đề yêu cầu sắp xếp giảm dần nhưng biểu thức lại chứa dấu `<`.',
      },
    };
  }
  if (expectedDirection === 'asc' && />/.test(trimmed)) {
    return {
      ok: false,
      error: {
        code: 'SYNTAX_ERROR',
        message: 'Đề yêu cầu sắp xếp tăng dần nhưng biểu thức lại chứa dấu `>`.',
      },
    };
  }

  const labelMap = new Map(validLabels.map((l) => [l.toLowerCase(), l]));
  const rawTokens = trimmed
    .replace(/[>=<≥≤]/g, ' ')
    .split(/[\s,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  if (rawTokens.length === 0) {
    return {
      ok: false,
      error: {
        code: 'SYNTAX_ERROR',
        message: 'Không đọc được danh sách nhãn tập hợp.',
      },
    };
  }

  const labels: string[] = [];
  for (const tok of rawTokens) {
    const resolved = labelMap.get(tok.toLowerCase());
    if (!resolved) {
      return {
        ok: false,
        error: {
          code: 'UNKNOWN_ATTRIBUTE',
          message: `Nhãn "${tok}" không hợp lệ. Các nhãn hợp lệ: ${validLabels.join(', ')}.`,
          details: [tok],
        },
      };
    }
    labels.push(resolved);
  }

  return { ok: true, value: labels };
}

export function parseNormalFormInput(input: string): ParseResult<NormalFormLevel> {
  const trimmed = input.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: {
        code: 'EMPTY_INPUT',
        message: 'Hãy nhập dạng chuẩn cao nhất (1NF, 2NF, 3NF hoặc BCNF).',
      },
    };
  }

  const norm = trimmed.toLowerCase().replace(/\s+/g, ' ');
  if (
    norm === 'non_1nf' ||
    norm === 'non-1nf' ||
    norm === '0nf' ||
    norm.includes('chưa đạt 1nf') ||
    norm.includes('chua dat 1nf') ||
    norm.includes('không đạt 1nf') ||
    norm.includes('khong dat 1nf')
  ) {
    return { ok: true, value: 'NON_1NF' };
  }
  if (norm === 'bcnf' || norm === 'bc' || norm.includes('boyce')) {
    return { ok: true, value: 'BCNF' };
  }
  if (/^(?:3nf|3|dạng chuẩn 3|dang chuan 3|chuẩn 3|chuan 3)$/.test(norm)) {
    return { ok: true, value: '3NF' };
  }
  if (/^(?:2nf|2|dạng chuẩn 2|dang chuan 2|chuẩn 2|chuan 2)$/.test(norm)) {
    return { ok: true, value: '2NF' };
  }
  if (/^(?:1nf|1|dạng chuẩn 1|dang chuan 1|chuẩn 1|chuan 1)$/.test(norm)) {
    return { ok: true, value: '1NF' };
  }

  return {
    ok: false,
    error: {
      code: 'SYNTAX_ERROR',
      message: 'Không nhận diện được dạng chuẩn. Hãy nhập `1NF`, `2NF`, `3NF` hoặc `BCNF`.',
    },
  };
}

export interface ParsedLosslessJoinAnswer {
  isLossless: boolean;
  rowNumbers: number[];
  duplicateRowNumbers: number[];
}

export function parseLosslessJoinInput(input: string): ParseResult<ParsedLosslessJoinAnswer> {
  const trimmed = input.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: {
        code: 'EMPTY_INPUT',
        message: 'Hãy nhập kết luận (Không mất mát / Mất mát) và dòng toàn a nếu có.',
      },
    };
  }

  const lower = trimmed.toLowerCase();
  const saysLossless =
    lower.includes('không mất') ||
    lower.includes('khong mat') ||
    lower.includes('lossless') ||
    /(?<!không\s)(?<!khong\s)bảo toàn/.test(lower) ||
    /(?<!không\s)(?<!khong\s)bao toan/.test(lower) ||
    /\bcó\b/.test(lower) ||
    /\btrue\b/.test(lower);

  const withoutKhongMat = lower
    .replace(/không mất\s*(mát)?/g, '')
    .replace(/khong mat\s*(mat)?/g, '');
  const saysLossy =
    withoutKhongMat.includes('mất mát') ||
    withoutKhongMat.includes('mat mat') ||
    lower.includes('không bảo toàn') ||
    lower.includes('khong bao toan') ||
    lower.includes('lossy') ||
    /\bfalse\b/.test(lower) ||
    (/^(?:không|khong)\b/.test(lower) && !saysLossless);

  if ((saysLossless && saysLossy) || (!saysLossless && !saysLossy)) {
    return {
      ok: false,
      error: {
        code: 'SYNTAX_ERROR',
        message:
          'Không xác định rõ kết luận bảo toàn/mất mát thông tin. Hãy ghi rõ "Không mất mát, dòng <số>" hoặc "Mất mát".',
      },
    };
  }

  // Extract 1-based row numbers; avoid capturing `a1`/`R1` prefixes by stripping `a\d+`/`b\d+` unless preceded by row keyword
  const rowNumbers: number[] = [];
  const duplicateRowNumbers: number[] = [];
  const seen = new Set<number>();
  const cleanedForRows = lower
    .replace(/\b[ab]\d+\b/g, ' ')
    .replace(/\b(?:dòng|dong|hàng|hang|row)\s*/g, ' row ');

  const rowSection = /\brow\b/.test(cleanedForRows)
    ? cleanedForRows.slice(cleanedForRows.indexOf('row'))
    : cleanedForRows;

  const numMatches = rowSection.match(/\b[0-9]+\b/g) ?? [];
  for (const m of numMatches) {
    const val = Number(m);
    if (Number.isInteger(val)) {
      if (seen.has(val)) {
        if (!duplicateRowNumbers.includes(val)) {
          duplicateRowNumbers.push(val);
        }
      } else {
        seen.add(val);
        rowNumbers.push(val);
      }
    }
  }

  return {
    ok: true,
    value: {
      isLossless: saysLossless && !saysLossy,
      rowNumbers,
      duplicateRowNumbers,
    },
  };
}

export function parseBooleanInput(input: string): ParseResult<boolean> {
  const trimmed = input.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: {
        code: 'EMPTY_INPUT',
        message: 'Hãy nhập câu trả lời (Có / Không) trước khi kiểm tra.',
      },
    };
  }

  const lower = trimmed.toLowerCase();
  const isFalse =
    lower.includes('không') ||
    lower.includes('khong') ||
    lower === 'no' ||
    lower === 'false' ||
    lower === 'sai' ||
    lower.includes('≠') ||
    lower.includes('≇');

  const isTrue =
    !isFalse &&
    (lower === 'có' ||
      lower === 'co' ||
      lower === 'yes' ||
      lower === 'true' ||
      lower === 'đúng' ||
      lower === 'dung' ||
      lower.includes('tương đương') ||
      lower.includes('tuong duong') ||
      lower.includes('bảo toàn') ||
      lower.includes('bao toan') ||
      lower === '=' ||
      lower === '≅');

  if (isTrue === isFalse) {
    return {
      ok: false,
      error: {
        code: 'SYNTAX_ERROR',
        message: 'Không nhận diện được đáp án Có / Không hợp lệ.',
      },
    };
  }

  return { ok: true, value: isTrue };
}

export function formatAttributeSet(attrs: readonly string[]): string {
  return `{${attrs.join(', ')}}`;
}

export function formatFd(fd: FD): string {
  const lhs = fd.lhs.every((a) => a.length === 1) ? fd.lhs.join('') : fd.lhs.join(', ');
  const rhs = fd.rhs.every((a) => a.length === 1) ? fd.rhs.join('') : fd.rhs.join(', ');
  return `${lhs} → ${rhs}`;
}

export function formatFdSet(fds: readonly FD[]): string {
  return `{${fds.map(formatFd).join('; ')}}`;
}
