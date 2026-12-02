import type {
  Chapter4Question,
  ExamManifest,
  MockExamOfficialGroupScore,
  MockExamQuestionSnapshot,
  MockExamSnapshotResult,
  MockExamTypeBreakdown,
} from '@/types/spec';
import { CH4_BY_ID } from '@/data/questionBank';
import {
  gradeDemoQuestion,
  isPartialFinalOnlyQuestion,
  isPureManualReviewQuestion,
} from './demoGrader';

export const OFFICIAL_SCORING_POLICY_VERSION = '2.4.1';

export interface OfficialScoringSummary {
  determinedEarnedPoints: number | null;
  determinedMaxPoints: number | null;
  recordedOfficialMaxPoints: number | null;
  undeterminedMaxPoints: number | null;
  undeterminedNote: string | null;
  groupScores: MockExamOfficialGroupScore[];
}

export function computeOfficialScoringSummary(
  manifest: ExamManifest,
  perQuestion: Record<string, MockExamQuestionSnapshot>,
): OfficialScoringSummary {
  const groupScores: MockExamOfficialGroupScore[] = [];
  let hasAnyOfficialPoints = false;
  let hasMissingOfficialPoints = false;
  let hasUndeterminedEarnedGroup = false;
  let determinedEarnedPoints = 0;
  let determinedMaxPoints = 0;
  let recordedOfficialMaxPoints = 0;
  let undeterminedMaxPoints = 0;
  const unprintedGroups: string[] = [];

  for (const grp of manifest.grouping) {
    if (grp.officialPoints != null) {
      hasAnyOfficialPoints = true;
      recordedOfficialMaxPoints += grp.officialPoints;

      const subStatuses = grp.subQuestionIds.map((sid) => perQuestion[sid]?.status);
      const hasManualSub = grp.subQuestionIds.some((sid) => {
        const sq = CH4_BY_ID[sid];
        return sq ? isPartialFinalOnlyQuestion(sq) || isPureManualReviewQuestion(sq) : false;
      });
      const hasPartialOrManualStatus = subStatuses.some(
        (st) => st === 'partial' || st === 'manual_review',
      );
      const allAutoCorrect = subStatuses.every((st) => st === 'correct');
      const subCount = grp.subQuestionIds.length;
      const correctSubCount = subStatuses.filter((st) => st === 'correct').length;

      if (hasManualSub || hasPartialOrManualStatus) {
        hasUndeterminedEarnedGroup = true;
        undeterminedMaxPoints += grp.officialPoints;
        groupScores.push({
          parentId: grp.parentId,
          questionNumber: grp.questionNumber,
          officialPoints: grp.officialPoints,
          earnedPoints: null,
          statusLabel: `Chứa phần tự luận / cần tự đối chiếu — tối đa ${grp.officialPoints} điểm, chưa xác định điểm đạt được`,
        });
      } else if (allAutoCorrect) {
        determinedEarnedPoints += grp.officialPoints;
        determinedMaxPoints += grp.officialPoints;
        groupScores.push({
          parentId: grp.parentId,
          questionNumber: grp.questionNumber,
          officialPoints: grp.officialPoints,
          earnedPoints: grp.officialPoints,
          statusLabel: `Đạt ${grp.officialPoints}/${grp.officialPoints} điểm theo kết quả máy chấm`,
        });
      } else if (subCount > 1 && correctSubCount > 0) {
        // Partial sub-items correct without an official sub-point split -> NEVER fabricate 0 or split points!
        hasUndeterminedEarnedGroup = true;
        undeterminedMaxPoints += grp.officialPoints;
        groupScores.push({
          parentId: grp.parentId,
          questionNumber: grp.questionNumber,
          officialPoints: grp.officialPoints,
          earnedPoints: null,
          statusLabel: `Đúng ${correctSubCount}/${subCount} ý — tối đa ${grp.officialPoints} điểm, chưa xác định điểm đạt được (đề không chia điểm lẻ)`,
        });
      } else {
        // All sub-items wrong, invalid syntax, or blank (no manual review)
        determinedMaxPoints += grp.officialPoints;
        groupScores.push({
          parentId: grp.parentId,
          questionNumber: grp.questionNumber,
          officialPoints: grp.officialPoints,
          earnedPoints: 0,
          statusLabel: `0/${grp.officialPoints} điểm theo kết quả máy chấm (chưa đúng ý nào; đề gốc không kèm barem chi tiết)`,
        });
      }
    } else {
      hasMissingOfficialPoints = true;
      unprintedGroups.push(grp.questionNumber);
      groupScores.push({
        parentId: grp.parentId,
        questionNumber: grp.questionNumber,
        officialPoints: null,
        earnedPoints: null,
        statusLabel: 'Đề gốc không ghi điểm (chưa xác định)',
      });
    }
  }

  let undeterminedNote: string | null = null;
  if (!hasAnyOfficialPoints) {
    undeterminedNote =
      'Đề gốc không ghi thang điểm thành phần; tỷ lệ câu đúng bên dưới chỉ mang tính tham khảo tự luyện, không phải điểm thi chính thức.';
  } else if (hasMissingOfficialPoints || hasUndeterminedEarnedGroup) {
    const parts: string[] = [];
    if (hasUndeterminedEarnedGroup) {
      parts.push(
        `câu có phần đúng một phần/tự đối chiếu (${undeterminedMaxPoints} điểm tối đa chưa xác định điểm đạt được)`,
      );
    }
    if (hasMissingOfficialPoints) {
      parts.push(`mục không ghi điểm trên đề gốc (${unprintedGroups.join(', ')})`);
    }
    undeterminedNote = `Phần điểm còn lại chưa xác định gồm ${parts.join(' và ')}. Hệ thống không tự gán 0 cho phần chưa xác định điểm và không suy diễn tổng điểm trên thang 10.`;
  }

  return {
    determinedEarnedPoints: hasAnyOfficialPoints ? determinedEarnedPoints : null,
    determinedMaxPoints: hasAnyOfficialPoints ? determinedMaxPoints : null,
    recordedOfficialMaxPoints: hasAnyOfficialPoints ? recordedOfficialMaxPoints : null,
    undeterminedMaxPoints: hasAnyOfficialPoints ? undeterminedMaxPoints : null,
    undeterminedNote,
    groupScores,
  };
}

export function evaluateMockExamSubmission(
  manifest: ExamManifest,
  answers: Record<string, string>,
  elapsedSeconds: number,
): MockExamSnapshotResult {
  const perQuestion: Record<string, MockExamQuestionSnapshot> = {};
  const byType: Record<string, MockExamTypeBreakdown> = {};

  let correctCount = 0;
  let incorrectCount = 0;
  let blankCount = 0;
  let partialCount = 0;
  let manualReviewCount = 0;
  let invalidInputCount = 0;
  let autoGradableTotal = 0;

  const questions = manifest.orderedQuestionIds
    .map((id) => CH4_BY_ID[id])
    .filter((q): q is Chapter4Question => Boolean(q));

  for (const q of questions) {
    const raw = answers[q.id] ?? '';
    const trimmed = raw.trim();
    const isPartial = isPartialFinalOnlyQuestion(q);
    const isManual = isPureManualReviewQuestion(q);

    if (!byType[q.type]) {
      byType[q.type] = {
        total: 0,
        correct: 0,
        incorrect: 0,
        partial: 0,
        manual: 0,
        blank: 0,
        invalid: 0,
      };
    }
    byType[q.type].total += 1;

    if (!isManual) {
      autoGradableTotal += 1;
    }

    if (!trimmed) {
      blankCount += 1;
      byType[q.type].blank += 1;
      perQuestion[q.id] = {
        questionId: q.id,
        answerInput: raw,
        status: 'unanswered',
        feedback: 'Bỏ trống chưa trả lời.',
        isPartialFinalOnly: isPartial,
        isPureManualReview: isManual,
      };
      continue;
    }

    const depId =
      q.type === 'worked_solution' && typeof q.context?.dependsOnQuestionId === 'string'
        ? q.context.dependsOnQuestionId
        : null;
    const depInput = depId ? answers[depId] ?? '' : undefined;

    const graded = gradeDemoQuestion(q, raw, {
      dependentSourceInput: depInput,
    });

    if (graded.status === 'invalid_input') {
      invalidInputCount += 1;
      byType[q.type].invalid += 1;
      perQuestion[q.id] = {
        questionId: q.id,
        answerInput: raw,
        status: 'invalid_input',
        feedback: graded.message,
        isPartialFinalOnly: isPartial,
        isPureManualReview: isManual,
        dependentSourceInput: depInput,
      };
      continue;
    }

    if (graded.status === 'incorrect') {
      incorrectCount += 1;
      byType[q.type].incorrect += 1;
      perQuestion[q.id] = {
        questionId: q.id,
        answerInput: raw,
        status: 'incorrect',
        feedback: graded.message,
        isPartialFinalOnly: isPartial,
        isPureManualReview: isManual,
        dependentSourceInput: depInput,
      };
      continue;
    }

    if (isPartial && (graded.status === 'correct' || graded.status === 'manual_review')) {
      partialCount += 1;
      byType[q.type].partial += 1;
      perQuestion[q.id] = {
        questionId: q.id,
        answerInput: raw,
        status: 'partial',
        feedback: 'Kết quả cuối chính xác. Phần lập luận cần tự đối chiếu.',
        isPartialFinalOnly: true,
        isPureManualReview: false,
        dependentSourceInput: depInput,
      };
      continue;
    }

    if (isManual || graded.status === 'manual_review') {
      manualReviewCount += 1;
      byType[q.type].manual += 1;
      perQuestion[q.id] = {
        questionId: q.id,
        answerInput: raw,
        status: 'manual_review',
        feedback: graded.message,
        isPartialFinalOnly: isPartial,
        isPureManualReview: isManual,
        dependentSourceInput: depInput,
      };
      continue;
    }

    if (graded.status === 'correct') {
      correctCount += 1;
      byType[q.type].correct += 1;
      perQuestion[q.id] = {
        questionId: q.id,
        answerInput: raw,
        status: 'correct',
        feedback: graded.message,
        isPartialFinalOnly: false,
        isPureManualReview: false,
        dependentSourceInput: depInput,
      };
    } else {
      manualReviewCount += 1;
      byType[q.type].manual += 1;
      perQuestion[q.id] = {
        questionId: q.id,
        answerInput: raw,
        status: graded.status,
        feedback: graded.message,
        isPartialFinalOnly: isPartial,
        isPureManualReview: isManual,
        dependentSourceInput: depInput,
      };
    }
  }

  const official = computeOfficialScoringSummary(manifest, perQuestion);

  return {
    scoringPolicyVersion: OFFICIAL_SCORING_POLICY_VERSION,
    correctCount,
    incorrectCount,
    blankCount,
    partialCount,
    manualReviewCount,
    invalidInputCount,
    autoGradableTotal,
    elapsedSeconds,
    determinedEarnedPoints: official.determinedEarnedPoints,
    determinedMaxPoints: official.determinedMaxPoints,
    recordedOfficialMaxPoints: official.recordedOfficialMaxPoints,
    undeterminedMaxPoints: official.undeterminedMaxPoints,
    undeterminedNote: official.undeterminedNote,
    groupScores: official.groupScores,
    byType,
    perQuestion,
  };
}
