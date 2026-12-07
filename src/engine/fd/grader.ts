import { testBinaryLosslessJoin, testLosslessJoinChase } from './chase';
import { compareClosureCardinalities, computeClosure } from './closure';
import { testDependencyPreservation, validateDecomposition } from './decomposition';
import { areAttributeSetsEqual, areFdSetsEquivalent } from './equivalence';
import { findAllCandidateKeys, isCandidateKey, isSuperkey } from './keys';
import {
  findMinimalCover,
  findNonRedundantCover,
  validateMinimalCover,
  validateNonRedundantCover,
} from './minimalCover';
import { evaluateNormalForms } from './normalForms';
import {
  canonicalizeAttributeList,
  formatAttributeSet,
  parseAttributeSetInput,
  parseBooleanInput,
  parseCardinalityOrderInput,
  parseDecompositionInput,
  parseFdListInput,
  parseKeyListInput,
  parseLosslessJoinInput,
  parseNormalFormInput,
  validateRelationSchema,
} from './parser';
import { projectFds, validateProjectionAnswer } from './projection';
import {
  InvalidQuestionError,
  LimitExceededError,
  type ChaseRowRequirement,
  type EngineWorkedSolutionQuestion,
  type FdCriterionResult,
  type FdEngineOptions,
  type FdGradeResult,
  type FdGradeStatus,
  type FdParseError,
  type FdQuestion,
  type GradeOptions,
} from './types';

export interface LegacyDemoGradeResult {
  status: FdGradeStatus | 'unverified';
  message: string;
}

function parseErrorToGradeResult(err: FdParseError): FdGradeResult {
  return {
    status: 'invalid_input',
    scoreRatio: null,
    errorCode: err.code,
    feedback: err.message,
    criteria: [],
    trace: null,
    needsReview: false,
  };
}

function canonicalKeySignature(attrs: readonly string[], orderMap: Map<string, number>): string {
  return [...attrs]
    .sort((a, b) => (orderMap.get(a) ?? 0) - (orderMap.get(b) ?? 0))
    .join('\u0001');
}

function validateDistinctSets(sets: readonly string[][], orderMap: Map<string, number>): string[][] {
  const seen = new Set<string>();
  const out: string[][] = [];
  for (const s of sets) {
    const sorted = [...s].sort((a, b) => (orderMap.get(a) ?? 0) - (orderMap.get(b) ?? 0));
    const sig = sorted.join('\u0001');
    if (!seen.has(sig)) {
      seen.add(sig);
      out.push(sorted);
    }
  }
  return out;
}

function gradeWorkedSolution(
  question: EngineWorkedSolutionQuestion,
  rawInput: string,
  options?: GradeOptions,
): FdGradeResult {
  const trimmed = rawInput.trim();
  const structuredText = (options?.structuredFinalAnswer ?? trimmed).trim();
  if (!trimmed && !structuredText) {
    return {
      status: 'invalid_input',
      scoreRatio: null,
      errorCode: 'EMPTY_INPUT',
      feedback: 'Hãy nhập phần trình bày hoặc kết quả cuối cùng trước khi kiểm tra.',
      criteria: [],
      trace: null,
      needsReview: false,
    };
  }

  const criteria: FdCriterionResult[] = [];
  const autoItems = question.rubric.filter((r) => Boolean(r.autoCheckType));
  const attrs = question.relation?.attributes ?? question.attributes;
  const fds = question.relation?.fds ?? question.fds;

  let autoCheckedPassed = 0;
  let autoCheckedTotal = 0;
  let autoTrace: unknown = null;

  if (autoItems.length > 0 && attrs && fds) {
    for (const item of autoItems) {
      if (item.autoCheckType === 'minimal_cover') {
        autoCheckedTotal += 1;
        const parsed = parseFdListInput(structuredText, attrs, {
          allowEmptyFdSet: true,
          allowEmptyLhs: options?.allowEmptyLhs,
        });
        if (!parsed.ok) {
          return parseErrorToGradeResult(parsed.error);
        } else {
          const check = validateMinimalCover(attrs, fds, parsed.value, options);
          autoTrace = findMinimalCover(attrs, fds, options);
          criteria.push({
            id: item.id,
            label: item.description,
            passed: check.isMinimalCover,
          });
          if (check.isMinimalCover) autoCheckedPassed += 1;
        }
      } else if (item.autoCheckType === 'candidate_key') {
        autoCheckedTotal += 1;
        const parsed = parseAttributeSetInput(structuredText, attrs, {
          allowEmpty: Boolean(options?.allowEmptyLhs),
        });
        if (!parsed.ok) {
          return parseErrorToGradeResult(parsed.error);
        } else {
          const ok = isCandidateKey(attrs, fds, parsed.value, options);
          autoTrace = findAllCandidateKeys(attrs, fds, options);
          criteria.push({ id: item.id, label: item.description, passed: ok });
          if (ok) autoCheckedPassed += 1;
        }
      } else if (
        item.autoCheckType === 'attribute_closure' &&
        Array.isArray(question.context?.targetSet)
      ) {
        autoCheckedTotal += 1;
        const targetSet = question.context.targetSet as string[];
        const parsed = parseAttributeSetInput(structuredText, attrs, {
          allowEmpty: targetSet.length === 0,
        });
        if (!parsed.ok) {
          return parseErrorToGradeResult(parsed.error);
        } else {
          const closureRes = computeClosure(attrs, fds, targetSet, options);
          autoTrace = closureRes;
          const ok = areAttributeSetsEqual(parsed.value, closureRes.closure);
          criteria.push({ id: item.id, label: item.description, passed: ok });
          if (ok) autoCheckedPassed += 1;
        }
      } else if (
        item.autoCheckType === 'lossless_join' &&
        Array.isArray(question.context?.decomposition)
      ) {
        autoCheckedTotal += 1;
        const decomp = question.context.decomposition as string[][];
        const parsed = parseLosslessJoinInput(structuredText);
        if (!parsed.ok) {
          return parseErrorToGradeResult(parsed.error);
        } else {
          const chase = testLosslessJoinChase(attrs, fds, decomp, options);
          autoTrace = chase;
          const ok =
            parsed.value.isLossless === chase.isLossless &&
            (!chase.isLossless ||
              parsed.value.rowNumbers.length === 0 ||
              parsed.value.rowNumbers.every((r) => chase.allARowNumbers1Based.includes(r)));
          criteria.push({ id: item.id, label: item.description, passed: ok });
          if (ok) autoCheckedPassed += 1;
        }
      }
    }
  }

  const selfChecked = new Set(options?.selfCheckedRubricIds ?? []);
  const manualItems = question.rubric.filter((r) => !r.autoCheckType);
  for (const item of manualItems) {
    criteria.push({
      id: item.id,
      label: item.description,
      passed: selfChecked.has(item.id),
    });
  }

  const totalPoints = question.rubric.reduce((sum, r) => sum + r.points, 0);
  const earnedPoints = question.rubric.reduce((sum, r) => {
    const c = criteria.find((x) => x.id === r.id);
    return sum + (c?.passed ? r.points : 0);
  }, 0);

  if (autoCheckedTotal > 0 && autoCheckedPassed === 0) {
    return {
      status: 'incorrect',
      scoreRatio: 0,
      errorCode: 'MATHEMATICAL_MISMATCH',
      feedback: 'Kết quả cuối chưa chính xác. Hãy kiểm tra lại các bước tính toán và đối chiếu rubric.',
      criteria,
      trace: options?.allowSolutionTrace ? autoTrace : null,
      needsReview: true,
      reviewReason: 'Kết quả cuối chưa khớp; cần sửa lại đáp án và đối chiếu cách trình bày.',
    };
  }

  return {
    status: 'manual_review',
    scoreRatio: totalPoints > 0 ? earnedPoints / totalPoints : null,
    errorCode: 'REQUIRES_MANUAL_RUBRIC',
    feedback:
      autoCheckedTotal > 0
        ? autoCheckedPassed === autoCheckedTotal
          ? 'Kết quả cuối chính xác. Phần lập luận cần tự đối chiếu.'
          : `Kết quả cuối tự động kiểm tra đạt ${autoCheckedPassed}/${autoCheckedTotal} tiêu chí; phần lập luận cần tự đối chiếu.`
        : 'Câu tự luận dài cần tự đối chiếu từng bước theo rubric hoặc lời giải sau khi mở đáp án.',
    criteria,
    trace: options?.allowSolutionTrace ? autoTrace : null,
    needsReview: true,
    reviewReason: 'Bài tự luận trình bày tự do không thể chấm chính xác hoàn toàn chỉ bằng chuỗi văn bản.',
  };
}

/**
 * Strips solution traces unless explicitly allowed after user reveals hints/solution.
 */
export function getPublicFeedback(
  result: FdGradeResult,
  options?: { allowSolutionTrace?: boolean },
): FdGradeResult {
  return {
    ...result,
    trace: options?.allowSolutionTrace ? result.trace : null,
  };
}

/**
 * Grades any Chapter 4 / theory question against mathematical FD Engine semantics.
 * Never reveals the full answer or solution trace in `feedback`.
 */
export function gradeFdQuestion(
  question: FdQuestion,
  rawInput: string,
  options?: GradeOptions,
): FdGradeResult {
  const engineOpts: FdEngineOptions = {
    limits: options?.limits,
    allowEmptyLhs: options?.allowEmptyLhs,
  };
  const allowTrace = Boolean(options?.allowSolutionTrace);

  try {
    switch (question.type) {
      case 'attribute_closure': {
        const { attributes, fds } = validateRelationSchema(
          question.relation.attributes,
          question.relation.fds,
          engineOpts,
        );
        const parsed = parseAttributeSetInput(rawInput, attributes, {
          allowEmpty: question.targetSet.length === 0,
        });
        if (!parsed.ok) return parseErrorToGradeResult(parsed.error);

        const actual = computeClosure(attributes, fds, question.targetSet, engineOpts);
        const matched = areAttributeSetsEqual(parsed.value, actual.closure);

        return {
          status: matched ? 'correct' : 'incorrect',
          scoreRatio: matched ? 1 : 0,
          errorCode: matched ? null : 'MATHEMATICAL_MISMATCH',
          feedback: matched
            ? `Chính xác: $X^+ = ${formatAttributeSet(actual.closure)}$.`
            : `Chưa khớp bao đóng $X^+$ (bạn nhập ${parsed.value.length} thuộc tính). Hãy kiểm tra lại thứ tự áp dụng các phụ thuộc hàm.`,
          criteria: [
            {
              id: 'closure-equality',
              label: 'Bao đóng $X^+$ khớp tập thuộc tính đúng',
              passed: matched,
            },
          ],
          trace: allowTrace ? actual : null,
          needsReview: false,
        };
      }

      case 'closure_cardinality_order': {
        const { attributes, fds } = validateRelationSchema(
          question.relation.attributes,
          question.relation.fds,
          engineOpts,
        );
        const expected = compareClosureCardinalities(
          attributes,
          fds,
          question.sets,
          question.order,
          engineOpts,
        );
        const validLabels = expected.items.map((i) => i.label);
        const parsed = parseCardinalityOrderInput(rawInput, validLabels, question.order);
        if (!parsed.ok) return parseErrorToGradeResult(parsed.error);

        const submitted = parsed.value;
        const uniqueSubmitted = new Set(submitted);
        if (
          submitted.length !== validLabels.length ||
          uniqueSubmitted.size !== validLabels.length
        ) {
          return {
            status: 'invalid_input',
            scoreRatio: null,
            errorCode: 'SYNTAX_ERROR',
            feedback: `Cần liệt kê đủ và không trùng lặp cả ${validLabels.length} tập: ${validLabels.join(', ')}.`,
            criteria: [],
            trace: null,
            needsReview: false,
          };
        }

        const cardMap = new Map(expected.items.map((i) => [i.label, i.cardinality]));
        let monotonic = true;
        for (let i = 1; i < submitted.length; i += 1) {
          const prev = cardMap.get(submitted[i - 1])!;
          const curr = cardMap.get(submitted[i])!;
          if (question.order === 'desc' ? prev < curr : prev > curr) {
            monotonic = false;
            break;
          }
        }

        return {
          status: monotonic ? 'correct' : 'incorrect',
          scoreRatio: monotonic ? 1 : 0,
          errorCode: monotonic ? null : 'MATHEMATICAL_MISMATCH',
          feedback: monotonic
            ? `Chính xác: thứ tự ${submitted.join(', ')} thỏa mãn lực lượng ${question.order === 'desc' ? 'giảm dần' : 'tăng dần'} (chấp nhận hoán vị các tập cùng lực lượng).`
            : `Thứ tự lực lượng bao đóng chưa đúng chiều ${question.order === 'desc' ? 'giảm dần' : 'tăng dần'}. Hãy tính lại từng bao đóng $V_i$.`,
          criteria: [
            {
              id: 'cardinality-order',
              label: 'Thứ tự lực lượng bao đóng đúng (kể cả đồng hạng)',
              passed: monotonic,
            },
          ],
          trace: allowTrace ? expected : null,
          needsReview: false,
        };
      }

      case 'candidate_key': {
        const { attributes, fds } = validateRelationSchema(
          question.relation.attributes,
          question.relation.fds,
          engineOpts,
        );
        const parsed = parseAttributeSetInput(rawInput, attributes, {
          allowEmpty: Boolean(options?.allowEmptyLhs),
        });
        if (!parsed.ok) return parseErrorToGradeResult(parsed.error);

        const superkeyOk = isSuperkey(attributes, fds, parsed.value, engineOpts);
        const minimalOk = superkeyOk && isCandidateKey(attributes, fds, parsed.value, engineOpts);

        let feedback: string;
        if (minimalOk) {
          feedback = `Chính xác: ${formatAttributeSet(parsed.value)} là một khóa tối thiểu hợp lệ của R.`;
        } else if (!superkeyOk) {
          feedback = `Chưa chính xác: tập ${formatAttributeSet(parsed.value)} chưa phải là siêu khóa (bao đóng chưa bằng toàn bộ U).`;
        } else {
          feedback = `Chưa tối thiểu: ${formatAttributeSet(parsed.value)} là siêu khóa nhưng vẫn còn thuộc tính dư có thể loại bỏ.`;
        }

        return {
          status: minimalOk ? 'correct' : 'incorrect',
          scoreRatio: minimalOk ? 1 : 0,
          errorCode: minimalOk ? null : 'MATHEMATICAL_MISMATCH',
          feedback,
          criteria: [
            { id: 'superkey', label: 'Là siêu khóa (K⁺ = U)', passed: superkeyOk },
            { id: 'minimal', label: 'Là khóa tối thiểu (không dư thuộc tính)', passed: minimalOk },
          ],
          trace: allowTrace ? findAllCandidateKeys(attributes, fds, engineOpts) : null,
          needsReview: false,
        };
      }

      case 'candidate_keys': {
        const { attributes, fds } = validateRelationSchema(
          question.relation.attributes,
          question.relation.fds,
          engineOpts,
        );
        const parsed = parseKeyListInput(rawInput, attributes);
        if (!parsed.ok) return parseErrorToGradeResult(parsed.error);

        const allKeysRes = findAllCandidateKeys(attributes, fds, engineOpts);
        const orderMap = new Map(attributes.map((a, i) => [a, i]));
        const submittedUnique = validateDistinctSets(parsed.value, orderMap);
        const expectedSigs = new Set(
          allKeysRes.keys.map((k) => canonicalKeySignature(k, orderMap)),
        );

        const validSubmitted: string[][] = [];
        const invalidSubmitted: string[][] = [];
        for (const k of submittedUnique) {
          if (isCandidateKey(attributes, fds, k, engineOpts)) {
            validSubmitted.push(k);
          } else {
            invalidSubmitted.push(k);
          }
        }

        const extraCriteria: FdCriterionResult[] = [];
        let tnTgTdOk = true;
        if (options?.tnTgTdInput) {
          const checkGroup = (
            id: string,
            label: string,
            raw: string | undefined,
            expected: string[],
          ) => {
            if (raw === undefined) return;
            const parsedGroup = parseAttributeSetInput(raw, attributes, { allowEmpty: true });
            const ok = parsedGroup.ok && areAttributeSetsEqual(parsedGroup.value, expected);
            if (!ok) tnTgTdOk = false;
            extraCriteria.push({ id, label, passed: ok });
          };
          checkGroup('tn-match', 'Phân hoạch tập nguồn TN chính xác', options.tnTgTdInput.tn, allKeysRes.partition.tn);
          checkGroup('td-match', 'Phân hoạch tập đích TĐ chính xác', options.tnTgTdInput.td, allKeysRes.partition.td);
          checkGroup('tg-match', 'Phân hoạch tập trung gian TG chính xác', options.tnTgTdInput.tg, allKeysRes.partition.tg);
        }

        const allSubmittedValid = invalidSubmitted.length === 0;
        const complete =
          allSubmittedValid &&
          tnTgTdOk &&
          validSubmitted.length === expectedSigs.size &&
          validSubmitted.every((k) => expectedSigs.has(canonicalKeySignature(k, orderMap)));

        if (complete) {
          return {
            status: 'correct',
            scoreRatio: 1,
            errorCode: null,
            feedback: `Chính xác: đã tìm đủ toàn bộ ${allKeysRes.keys.length} khóa ứng viên của lược đồ.`,
            criteria: [
              ...extraCriteria,
              { id: 'all-keys-sound', label: 'Mọi khóa đã nhập đều là khóa tối thiểu', passed: true },
              { id: 'all-keys-complete', label: 'Đầy đủ toàn bộ tập khóa ứng viên', passed: true },
            ],
            trace: allowTrace ? allKeysRes : null,
            needsReview: false,
          };
        }

        const isPartial =
          allSubmittedValid &&
          validSubmitted.length > 0 &&
          (validSubmitted.length < expectedSigs.size || !tnTgTdOk);

        return {
          status: isPartial ? 'partial' : 'incorrect',
          scoreRatio: isPartial ? null : 0,
          errorCode: isPartial ? 'PARTIAL_MATCH' : 'MATHEMATICAL_MISMATCH',
          feedback: isPartial
            ? !tnTgTdOk && validSubmitted.length === expectedSigs.size
              ? 'Tập khóa đúng nhưng phần phân hoạch TN / TD / TG chưa khớp.'
              : `Bạn mới tìm được ${validSubmitted.length} khóa hợp lệ nhưng vẫn còn thiếu khóa ứng viên khác từ tập trung gian TG.`
            : invalidSubmitted.length > 0
              ? `Có khóa chưa hợp lệ hoặc chưa tối thiểu (${invalidSubmitted.map(formatAttributeSet).join(', ')}). Hãy kiểm tra lại phân hoạch TN / TD / TG.`
              : 'Tập khóa chưa khớp đáp án đúng.',
          criteria: [
            ...extraCriteria,
            {
              id: 'all-keys-sound',
              label: 'Mọi khóa đã nhập đều là khóa tối thiểu',
              passed: allSubmittedValid,
            },
            {
              id: 'all-keys-complete',
              label: 'Đầy đủ toàn bộ tập khóa ứng viên',
              passed:
                validSubmitted.length === expectedSigs.size &&
                validSubmitted.every((k) => expectedSigs.has(canonicalKeySignature(k, orderMap))),
            },
          ],
          trace: allowTrace ? allKeysRes : null,
          needsReview: false,
        };
      }

      case 'fd_equivalence': {
        validateRelationSchema(question.attributes, question.fdsA, engineOpts);
        validateRelationSchema(question.attributes, question.fdsB, engineOpts);
        const parsed = parseBooleanInput(rawInput);
        if (!parsed.ok) return parseErrorToGradeResult(parsed.error);

        const eq = areFdSetsEquivalent(
          question.attributes,
          question.fdsA,
          question.fdsB,
          engineOpts,
        );
        const matched = parsed.value === eq.equivalent;

        return {
          status: matched ? 'correct' : 'incorrect',
          scoreRatio: matched ? 1 : 0,
          errorCode: matched ? null : 'MATHEMATICAL_MISMATCH',
          feedback: matched
            ? 'Chính xác kết luận về tính tương đương hai tập phụ thuộc hàm.'
            : 'Kết luận chưa chính xác. Hãy kiểm tra suy diễn hai chiều F ⊆ G⁺ và G ⊆ F⁺.',
          criteria: [
            {
              id: 'equivalence-boolean',
              label: 'Kết luận F ≅ G đúng về toán học',
              passed: matched,
            },
          ],
          trace: allowTrace ? eq : null,
          needsReview: false,
        };
      }

      case 'minimal_cover': {
        const { attributes, fds } = validateRelationSchema(
          question.attributes,
          question.fds,
          engineOpts,
        );
        const parsed = parseFdListInput(rawInput, attributes, {
          allowEmptyFdSet: true,
          allowEmptyLhs: options?.allowEmptyLhs,
        });
        if (!parsed.ok) return parseErrorToGradeResult(parsed.error);

        const isNonRedundantVariant = question.coverVariant === 'non_redundant';
        const val = isNonRedundantVariant
          ? validateNonRedundantCover(attributes, fds, parsed.value, engineOpts)
          : validateMinimalCover(attributes, fds, parsed.value, engineOpts);

        const traceData = allowTrace
          ? isNonRedundantVariant
            ? findNonRedundantCover(attributes, fds, engineOpts)
            : findMinimalCover(attributes, fds, engineOpts)
          : null;

        if (val.isValid) {
          return {
            status: 'correct',
            scoreRatio: 1,
            errorCode: null,
            feedback: isNonRedundantVariant
              ? 'Chính xác: tập phụ thuộc hàm tương đương F và không còn phụ thuộc hàm dư thừa.'
              : 'Chính xác: tập phụ thuộc hàm thỏa mãn đầy đủ tính tương đương và 3 điều kiện phủ tối thiểu (đơn vế phải, tối giản vế trái, không dư PTH).',
            criteria: [
              { id: 'equiv', label: 'Tương đương với F gốc', passed: val.equivalentToOriginal },
              ...(isNonRedundantVariant
                ? []
                : [
                    { id: 'dk1', label: 'Đk1: Vế phải mỗi PTH gồm 1 thuộc tính', passed: val.singleRhsOk },
                    { id: 'dk2', label: 'Đk2: Không dư thuộc tính ở vế trái', passed: val.extraneousLhsOk },
                  ]),
              { id: 'dk3', label: 'Không có phụ thuộc hàm dư thừa', passed: val.redundantFdOk },
            ],
            trace: traceData,
            needsReview: false,
          };
        }

        const issues: string[] = [];
        if (!val.equivalentToOriginal) issues.push('chưa tương đương với tập F gốc');
        if (!isNonRedundantVariant && !val.singleRhsOk) issues.push('còn vế phải có nhiều hơn 1 thuộc tính (Đk1)');
        if (!isNonRedundantVariant && !val.extraneousLhsOk) issues.push('vẫn còn thuộc tính thừa ở vế trái (Đk2)');
        if (!val.redundantFdOk) issues.push('vẫn còn phụ thuộc hàm dư thừa (Đk3)');

        return {
          status: 'incorrect',
          scoreRatio: 0,
          errorCode: 'MATHEMATICAL_MISMATCH',
          feedback: `Chưa đạt phủ ${isNonRedundantVariant ? 'không dư thừa' : 'tối thiểu'}: ${issues.join('; ')}.`,
          criteria: [
            { id: 'equiv', label: 'Tương đương với F gốc', passed: val.equivalentToOriginal },
            ...(isNonRedundantVariant
              ? []
              : [
                  { id: 'dk1', label: 'Đk1: Vế phải mỗi PTH gồm 1 thuộc tính', passed: val.singleRhsOk },
                  { id: 'dk2', label: 'Đk2: Không dư thuộc tính ở vế trái', passed: val.extraneousLhsOk },
                ]),
            { id: 'dk3', label: 'Không có phụ thuộc hàm dư thừa', passed: val.redundantFdOk },
          ],
          trace: traceData,
          needsReview: false,
        };
      }

      case 'fd_projection': {
        const { attributes, fds, lookup } = validateRelationSchema(
          question.relation.attributes,
          question.relation.fds,
          engineOpts,
        );
        const subSchema = canonicalizeAttributeList(question.subSchema, lookup, 'lược đồ con S');
        if (subSchema.length === 0) {
          throw new InvalidQuestionError('Lược đồ con S phải khác rỗng.');
        }

        const parsed = parseFdListInput(rawInput, attributes, {
          allowEmptyFdSet: true,
          allowEmptyLhs: options?.allowEmptyLhs,
        });
        if (!parsed.ok) return parseErrorToGradeResult(parsed.error);

        const mode = question.projectionMode ?? 'equivalent';
        const val = validateProjectionAnswer(
          attributes,
          fds,
          subSchema,
          parsed.value,
          mode,
          engineOpts,
        );

        let feedback: string;
        if (val.isValid) {
          feedback = `Chính xác: tập phụ thuộc hàm tương đương với hình chiếu trên S = ${formatAttributeSet(subSchema)}.`;
        } else if (!val.allAttributesInSubSchema) {
          feedback = `Có thuộc tính nằm ngoài lược đồ con S: ${val.outOfScopeAttributes.join(', ')}.`;
        } else if (!val.equivalentToProjection) {
          feedback =
            'Tập phụ thuộc hàm chưa tương đương với hình chiếu Π_S(F). Hãy kiểm tra cả các phụ thuộc hàm suy diễn bắc cầu qua thuộc tính ngoài S.';
        } else {
          feedback =
            mode === 'minimal_cover'
              ? 'Hình chiếu tương đương về ngữ nghĩa nhưng chưa ở dạng phủ tối thiểu trên S.'
              : 'Hình chiếu tương đương về ngữ nghĩa nhưng chưa đúng dạng biểu diễn yêu cầu của đề.';
        }

        return {
          status: val.isValid ? 'correct' : 'incorrect',
          scoreRatio: val.isValid ? 1 : 0,
          errorCode: val.isValid ? null : 'MATHEMATICAL_MISMATCH',
          feedback,
          criteria: [
            {
              id: 'in-subschema',
              label: 'Mọi thuộc tính đều thuộc S',
              passed: val.allAttributesInSubSchema,
            },
            {
              id: 'proj-equiv',
              label: 'Tương đương với Π_S(F)',
              passed: val.equivalentToProjection,
            },
          ],
          trace: allowTrace ? projectFds(attributes, fds, subSchema, engineOpts) : null,
          needsReview: false,
        };
      }

      case 'normal_form': {
        const { attributes, fds } = validateRelationSchema(
          question.relation.attributes,
          question.relation.fds,
          engineOpts,
        );
        const parsed = parseNormalFormInput(rawInput);
        if (!parsed.ok) return parseErrorToGradeResult(parsed.error);

        const nf = evaluateNormalForms(attributes, fds, {
          ...engineOpts,
          declaredPrimaryKey: question.declaredPrimaryKey,
          assumed1NF: question.assumed1NF ?? true,
        });

        const matched = parsed.value === nf.highestNf;
        let feedback: string;
        if (nf.assumed1NF) {
          feedback = matched
            ? `Chính xác: dạng chuẩn cao nhất là ${nf.highestNf} (với giả định lược đồ đã ở 1NF).`
            : 'Chưa chính xác. Hãy tìm toàn bộ khóa ứng viên, phân biệt thuộc tính khóa/không khóa và kiểm tra từng điều kiện 2NF, 3NF, BCNF.';
        } else {
          feedback = matched
            ? 'Chính xác: bài toán không giả định 1NF nên không thể kết luận lược đồ đạt các dạng chuẩn cao hơn từ tập PTH.'
            : 'Chưa chính xác. Lưu ý bài toán không giả định lược đồ đã đạt 1NF (thiếu thông tin miền giá trị nguyên tố).';
        }
        return {
          status: matched ? 'correct' : 'incorrect',
          scoreRatio: matched ? 1 : 0,
          errorCode: matched ? null : 'MATHEMATICAL_MISMATCH',
          feedback,
          criteria: [
            {
              id: 'highest-nf',
              label: 'Xác định đúng dạng chuẩn cao nhất',
              passed: matched,
            },
          ],
          trace: allowTrace ? nf : null,
          needsReview: false,
        };
      }

      case 'lossless_join': {
        const { attributes, fds } = validateRelationSchema(
          question.relation.attributes,
          question.relation.fds,
          engineOpts,
        );
        const parsed = parseLosslessJoinInput(rawInput);
        if (!parsed.ok) return parseErrorToGradeResult(parsed.error);

        if (parsed.value.duplicateRowNumbers.length > 0) {
          return {
            status: 'invalid_input',
            scoreRatio: null,
            errorCode: 'SYNTAX_ERROR',
            feedback: `Chỉ số dòng bị trùng lặp (${parsed.value.duplicateRowNumbers.join(', ')}). Hãy nhập mỗi dòng một lần.`,
            criteria: [],
            trace: null,
            needsReview: false,
          };
        }

        const maxRow = question.decomposition.length;
        const outOfRangeRows = parsed.value.rowNumbers.filter((r) => r < 1 || r > maxRow);
        if (outOfRangeRows.length > 0) {
          return {
            status: 'invalid_input',
            scoreRatio: null,
            errorCode: 'INVALID_OPTION',
            feedback: `Chỉ số dòng (${outOfRangeRows.join(', ')}) nằm ngoài phạm vi 1..${maxRow} của phép tách.`,
            criteria: [],
            trace: null,
            needsReview: false,
          };
        }

        if (question.method === 'binary_theorem') {
          if (question.decomposition.length !== 2) {
            throw new InvalidQuestionError(
              'Phương pháp binary_theorem chỉ áp dụng cho phép tách gồm đúng 2 lược đồ con.',
            );
          }
          const bin = testBinaryLosslessJoin(
            attributes,
            fds,
            question.decomposition[0],
            question.decomposition[1],
            engineOpts,
          );
          const matched = parsed.value.isLossless === bin.isLossless;
          return {
            status: matched ? 'correct' : 'incorrect',
            scoreRatio: matched ? 1 : 0,
            errorCode: matched ? null : 'MATHEMATICAL_MISMATCH',
            feedback: matched
              ? 'Chính xác kết luận theo định lý tách đôi.'
              : 'Kết luận chưa chính xác. Hãy kiểm tra (U₁ ∩ U₂)⁺ có chứa (U₁ \\ U₂) hoặc (U₂ \\ U₁) hay không.',
            criteria: [
              { id: 'binary-lossless', label: 'Kết luận bảo toàn thông tin', passed: matched },
            ],
            trace: allowTrace ? bin : null,
            needsReview: false,
          };
        }

        const chase = testLosslessJoinChase(
          attributes,
          fds,
          question.decomposition,
          engineOpts,
        );

        if (parsed.value.isLossless !== chase.isLossless) {
          return {
            status: 'incorrect',
            scoreRatio: 0,
            errorCode: 'MATHEMATICAL_MISMATCH',
            feedback: 'Kết luận bảo toàn / mất mát thông tin chưa đúng theo Thuật toán 5 (Chase).',
            criteria: [
              { id: 'lossless-bool', label: 'Kết luận đúng tính chất không mất mát', passed: false },
            ],
            trace: allowTrace ? chase : null,
            needsReview: false,
          };
        }

        if (!chase.isLossless) {
          const invalidRowsGiven = parsed.value.rowNumbers.length > 0;
          return {
            status: invalidRowsGiven ? 'incorrect' : 'correct',
            scoreRatio: invalidRowsGiven ? 0 : 1,
            errorCode: invalidRowsGiven ? 'MATHEMATICAL_MISMATCH' : null,
            feedback: invalidRowsGiven
              ? 'Kết luận mất mát đúng nhưng không có dòng nào toàn ký hiệu a.'
              : 'Chính xác: phép tách làm mất mát thông tin (không tồn tại dòng toàn a).',
            criteria: [
              { id: 'lossless-bool', label: 'Kết luận mất mát thông tin', passed: true },
              { id: 'no-all-a-row', label: 'Không chỉ định dòng toàn a sai', passed: !invalidRowsGiven },
            ],
            trace: allowTrace ? chase : null,
            needsReview: false,
          };
        }

        const requirement: ChaseRowRequirement =
          question.rowNumberRequirement ??
          (question.method === 'chase_algorithm_5' ? 'any' : 'none');

        if (requirement === 'none') {
          const optionalRowsOk = parsed.value.rowNumbers.every((r) =>
            chase.allARowNumbers1Based.includes(r),
          );
          return {
            status: optionalRowsOk ? 'correct' : 'incorrect',
            scoreRatio: optionalRowsOk ? 1 : 0,
            errorCode: optionalRowsOk ? null : 'MATHEMATICAL_MISMATCH',
            feedback: optionalRowsOk
              ? 'Chính xác: phép tách không mất mát thông tin.'
              : 'Kết luận không mất mát đúng nhưng chỉ số dòng toàn a kèm theo chưa chính xác.',
            criteria: [
              { id: 'lossless-bool', label: 'Kết luận không mất mát thông tin', passed: true },
              ...(parsed.value.rowNumbers.length > 0
                ? [{ id: 'all-a-row', label: 'Chỉ số dòng toàn a hợp lệ', passed: optionalRowsOk }]
                : []),
            ],
            trace: allowTrace ? chase : null,
            needsReview: false,
          };
        }

        if (parsed.value.rowNumbers.length === 0) {
          return {
            status: 'partial',
            scoreRatio: null,
            errorCode: 'PARTIAL_MATCH',
            feedback:
              requirement === 'all'
                ? 'Kết luận không mất mát đúng, nhưng cần liệt kê đầy đủ các chỉ số dòng toàn a (đánh số từ 1).'
                : 'Kết luận không mất mát đúng, nhưng cần ghi rõ chỉ số dòng toàn a (đánh số từ 1).',
            criteria: [
              { id: 'lossless-bool', label: 'Kết luận không mất mát thông tin', passed: true },
              {
                id: 'all-a-row',
                label:
                  requirement === 'all'
                    ? 'Chỉ ra đầy đủ tất cả các dòng toàn a'
                    : 'Chỉ ra ít nhất một dòng toàn a hợp lệ',
                passed: false,
              },
            ],
            trace: allowTrace ? chase : null,
            needsReview: false,
          };
        }

        const allRowsValid = parsed.value.rowNumbers.every((r) =>
          chase.allARowNumbers1Based.includes(r),
        );

        if (!allRowsValid) {
          return {
            status: 'incorrect',
            scoreRatio: 0,
            errorCode: 'MATHEMATICAL_MISMATCH',
            feedback:
              'Kết luận không mất mát đúng nhưng có chỉ số dòng toàn a chưa chính xác (lưu ý đánh số dòng từ 1 theo thứ tự phép tách).',
            criteria: [
              { id: 'lossless-bool', label: 'Kết luận không mất mát thông tin', passed: true },
              { id: 'all-a-row-valid', label: 'Mọi dòng đã nhập đều toàn a', passed: false },
            ],
            trace: allowTrace ? chase : null,
            needsReview: false,
          };
        }

        if (
          requirement === 'all' &&
          parsed.value.rowNumbers.length < chase.allARowNumbers1Based.length
        ) {
          return {
            status: 'partial',
            scoreRatio: null,
            errorCode: 'PARTIAL_MATCH',
            feedback:
              'Kết luận không mất mát và dòng đã nêu đều đúng, nhưng chưa liệt kê đủ tất cả các dòng toàn a.',
            criteria: [
              { id: 'lossless-bool', label: 'Kết luận không mất mát thông tin', passed: true },
              { id: 'all-a-row-valid', label: 'Mọi dòng đã nhập đều toàn a', passed: true },
              { id: 'all-a-row-complete', label: 'Đầy đủ tất cả các dòng toàn a', passed: false },
            ],
            trace: allowTrace ? chase : null,
            needsReview: false,
          };
        }

        return {
          status: 'correct',
          scoreRatio: 1,
          errorCode: null,
          feedback: 'Chính xác kết luận không mất mát và chỉ số dòng toàn a.',
          criteria: [
            { id: 'lossless-bool', label: 'Kết luận không mất mát thông tin', passed: true },
            {
              id: 'all-a-row',
              label:
                requirement === 'all'
                  ? 'Chỉ ra đầy đủ tất cả các dòng toàn a'
                  : 'Chỉ ra dòng toàn a hợp lệ',
              passed: true,
            },
          ],
          trace: allowTrace ? chase : null,
          needsReview: false,
        };
      }

      case 'dependency_preservation': {
        const { attributes, fds } = validateRelationSchema(
          question.relation.attributes,
          question.relation.fds,
          engineOpts,
        );
        const parsed = parseBooleanInput(rawInput);
        if (!parsed.ok) return parseErrorToGradeResult(parsed.error);

        const res = testDependencyPreservation(
          attributes,
          fds,
          question.decomposition,
          engineOpts,
        );
        const matched = parsed.value === res.isPreserving;

        return {
          status: matched ? 'correct' : 'incorrect',
          scoreRatio: matched ? 1 : 0,
          errorCode: matched ? null : 'MATHEMATICAL_MISMATCH',
          feedback: matched
            ? 'Chính xác kết luận về tính bảo toàn tập phụ thuộc hàm.'
            : 'Chưa chính xác. Lưu ý kiểm tra trên hợp các hình chiếu (F₁ ∪ ... ∪ Fₖ)⁺ chứ không chỉ lọc trực tiếp từng PTH trong F.',
          criteria: [
            { id: 'dep-pres', label: 'Kết luận bảo toàn phụ thuộc hàm', passed: matched },
          ],
          trace: allowTrace ? res : null,
          needsReview: false,
        };
      }

      case 'decomposition': {
        const { attributes, fds } = validateRelationSchema(
          question.relation.attributes,
          question.relation.fds,
          engineOpts,
        );
        const parsed = parseDecompositionInput(rawInput, attributes);
        if (!parsed.ok) return parseErrorToGradeResult(parsed.error);

        const val = validateDecomposition(
          attributes,
          fds,
          parsed.value,
          {
            targetNf: question.targetNf,
            requireLossless: question.requireLossless,
            requireDepPreserving: question.requireDepPreserving,
          },
          engineOpts,
        );

        const issues: string[] = [];
        if (!val.coversAllAttributes) issues.push('chưa bảo toàn đủ tập thuộc tính U');
        if (question.requireLossless && !val.isLossless) issues.push('bị mất mát thông tin');
        if (question.requireDepPreserving && !val.isDepPreserving) {
          issues.push('không bảo toàn tập phụ thuộc hàm');
        }
        if (!val.allSubSchemasSatisfyTargetNf) {
          issues.push(`còn lược đồ con chưa đạt ${question.targetNf}`);
        }

        return {
          status: val.isValid ? 'correct' : 'incorrect',
          scoreRatio: val.isValid ? 1 : 0,
          errorCode: val.isValid ? null : 'MATHEMATICAL_MISMATCH',
          feedback: val.isValid
            ? `Chính xác: phép tách thỏa mãn chuẩn ${question.targetNf} và đầy đủ các điều kiện yêu cầu.`
            : `Phép tách chưa đạt yêu cầu: ${issues.join(', ')}.`,
          criteria: [
            { id: 'cover-attrs', label: 'Bảo toàn tập thuộc tính U', passed: val.coversAllAttributes },
            { id: 'target-nf', label: `Mọi lược đồ con đạt ${question.targetNf}`, passed: val.allSubSchemasSatisfyTargetNf },
            ...(question.requireLossless
              ? [{ id: 'lossless', label: 'Kết nối không mất mát thông tin', passed: val.isLossless }]
              : []),
            ...(question.requireDepPreserving
              ? [{ id: 'dep-pres', label: 'Bảo toàn tập phụ thuộc hàm', passed: val.isDepPreserving }]
              : []),
          ],
          trace: allowTrace ? val : null,
          needsReview: false,
        };
      }

      case 'worked_solution':
        return gradeWorkedSolution(question, rawInput, options);

      case 'single_choice': {
        const trimmed = rawInput.trim();
        if (!trimmed) {
          return {
            status: 'invalid_input',
            scoreRatio: null,
            errorCode: 'EMPTY_INPUT',
            feedback: 'Hãy chọn một phương án trước khi kiểm tra.',
            criteria: [],
            trace: null,
            needsReview: false,
          };
        }

        const optionIds = new Set(question.options.map((o) => o.id));
        let chosenId = optionIds.has(trimmed) ? trimmed : null;
        if (!chosenId && /^[A-Za-z]$/.test(trimmed)) {
          const idx = trimmed.toUpperCase().charCodeAt(0) - 65;
          if (idx >= 0 && idx < question.options.length) {
            chosenId = question.options[idx].id;
          }
        }
        if (!chosenId) {
          return {
            status: 'invalid_input',
            scoreRatio: null,
            errorCode: 'INVALID_OPTION',
            feedback: 'Phương án lựa chọn không tồn tại trong danh sách đáp án.',
            criteria: [],
            trace: null,
            needsReview: false,
          };
        }

        const matched = chosenId === question.answer.correctOptionId;
        return {
          status: matched ? 'correct' : 'incorrect',
          scoreRatio: matched ? 1 : 0,
          errorCode: matched ? null : 'MATHEMATICAL_MISMATCH',
          feedback: matched
            ? 'Chính xác.'
            : 'Phương án chưa chính xác. Hãy rà soát lại điều kiện của bài toán.',
          criteria: [{ id: 'mcq-single', label: 'Chọn đúng phương án', passed: matched }],
          trace: null,
          needsReview: false,
        };
      }

      case 'multiple_choice': {
        const trimmed = rawInput.trim();
        if (!trimmed) {
          return {
            status: 'invalid_input',
            scoreRatio: null,
            errorCode: 'EMPTY_INPUT',
            feedback: 'Hãy chọn các phương án đúng trước khi kiểm tra.',
            criteria: [],
            trace: null,
            needsReview: false,
          };
        }

        const optionIds = new Set(question.options.map((o) => o.id));
        const rawTokens = trimmed.split(/[\s,;]+/).filter(Boolean);
        const chosenIds: string[] = [];
        for (const tok of rawTokens) {
          if (optionIds.has(tok)) {
            if (!chosenIds.includes(tok)) chosenIds.push(tok);
          } else if (/^[A-Za-z]$/.test(tok)) {
            const idx = tok.toUpperCase().charCodeAt(0) - 65;
            if (idx >= 0 && idx < question.options.length) {
              const id = question.options[idx].id;
              if (!chosenIds.includes(id)) chosenIds.push(id);
            } else {
              return {
                status: 'invalid_input',
                scoreRatio: null,
                errorCode: 'INVALID_OPTION',
                feedback: `Phương án "${tok}" không tồn tại.`,
                criteria: [],
                trace: null,
                needsReview: false,
              };
            }
          } else {
            return {
              status: 'invalid_input',
              scoreRatio: null,
              errorCode: 'INVALID_OPTION',
              feedback: `Phương án "${tok}" không hợp lệ.`,
              criteria: [],
              trace: null,
              needsReview: false,
            };
          }
        }

        const matched = areAttributeSetsEqual(chosenIds, question.answer.correctOptionIds);
        return {
          status: matched ? 'correct' : 'incorrect',
          scoreRatio: matched ? 1 : 0,
          errorCode: matched ? null : 'MATHEMATICAL_MISMATCH',
          feedback: matched
            ? 'Chính xác.'
            : 'Tập phương án lựa chọn chưa khớp hoàn toàn.',
          criteria: [{ id: 'mcq-multi', label: 'Chọn đủ và đúng các phương án', passed: matched }],
          trace: null,
          needsReview: false,
        };
      }

      case 'sql':
        return {
          status: 'unsupported',
          scoreRatio: null,
          errorCode: 'UNSUPPORTED_QUESTION_TYPE',
          feedback: 'FD Engine không chấm câu hỏi SQL (được xử lý bởi SQL Grader ở Phase 3).',
          criteria: [],
          trace: null,
          needsReview: true,
        };
    }
  } catch (err) {
    if (err instanceof InvalidQuestionError) {
      return {
        status: 'unsupported',
        scoreRatio: null,
        errorCode: 'INVALID_QUESTION_DATA',
        feedback: err.message,
        criteria: [],
        trace: null,
        needsReview: true,
        reviewReason: err.details,
      };
    }
    if (err instanceof LimitExceededError) {
      return {
        status: 'manual_review',
        scoreRatio: null,
        errorCode: 'LIMIT_EXCEEDED',
        feedback: err.message,
        criteria: [],
        trace: null,
        needsReview: true,
        reviewReason: err.message,
      };
    }
    throw err;
  }
}

/**
 * Adapter mapping FD Engine's structured result to the UI `DemoGradeResult` contract.
 * Preserves `invalid_input`, `partial`, `manual_review`, and `unsupported` distinctly
 * from `incorrect` so syntax errors or ungraded items never count as knowledge mistakes.
 */
export function toDemoGradeResult(
  result: FdGradeResult,
  options?: { labelSuffix?: string },
): LegacyDemoGradeResult {
  const suffix = options?.labelSuffix ? ` (${options.labelSuffix})` : '';
  if (result.status === 'correct') {
    return { status: 'correct', message: `${result.feedback}${suffix}` };
  }
  if (result.status === 'invalid_input' && result.errorCode === 'EMPTY_INPUT') {
    return { status: 'unverified', message: result.feedback };
  }
  return { status: result.status, message: result.feedback };
}
