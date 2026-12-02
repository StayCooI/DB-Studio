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

  // Official Scoring Policy (never fabricate point splits or missing points)
  const groupScores: MockExamOfficialGroupScore[] = [];
  let hasAnyOfficialPoints = false;
  let hasMissingOfficialPoints = false;
  let determinedEarnedPoints = 0;
  let determinedMaxPoints = 0;
  const undeterminedGroups: string[] = [];

  for (const grp of manifest.grouping) {
    if (grp.officialPoints != null) {
      hasAnyOfficialPoints = true;
      determinedMaxPoints += grp.officialPoints;

      const subStatuses = grp.subQuestionIds.map((sid) => perQuestion[sid]?.status);
      const hasManualSub = grp.subQuestionIds.some((sid) => {
        const sq = CH4_BY_ID[sid];
        return sq ? isPartialFinalOnlyQuestion(sq) || isPureManualReviewQuestion(sq) : false;
      });
      const allAutoCorrect = subStatuses.every((st) => st === 'correct');

      if (hasManualSub) {
        groupScores.push({
          parentId: grp.parentId,
          questionNumber: grp.questionNumber,
          officialPoints: grp.officialPoints,
          earnedPoints: null,
          statusLabel: `Chứa phần tự luận/manual review (tối đa ${grp.officialPoints}đ — chưa cộng tự động)`,
        });
      } else if (allAutoCorrect) {
        determinedEarnedPoints += grp.officialPoints;
        groupScores.push({
          parentId: grp.parentId,
          questionNumber: grp.questionNumber,
          officialPoints: grp.officialPoints,
          earnedPoints: grp.officialPoints,
          statusLabel: `Đạt trọn vẹn ${grp.officialPoints}/${grp.officialPoints} điểm`,
        });
      } else {
        const subCount = grp.subQuestionIds.length;
        const correctSubCount = subStatuses.filter((st) => st === 'correct').length;
        groupScores.push({
          parentId: grp.parentId,
          questionNumber: grp.questionNumber,
          officialPoints: grp.officialPoints,
          earnedPoints: 0,
          statusLabel:
            subCount > 1 && correctSubCount > 0
              ? `Đúng ${correctSubCount}/${subCount} ý — đề gốc ghi ${grp.officialPoints}đ chung, không tự chia điểm lẻ`
              : `0/${grp.officialPoints} điểm`,
        });
      }
    } else {
      hasMissingOfficialPoints = true;
      undeterminedGroups.push(grp.questionNumber);
      groupScores.push({
        parentId: grp.parentId,
        questionNumber: grp.questionNumber,
        officialPoints: null,
        earnedPoints: null,
        statusLabel: 'Không ghi điểm trên đề gốc (phần điểm chưa xác định)',
      });
    }
  }

  let undeterminedNote: string | null = null;
  if (!hasAnyOfficialPoints) {
    undeterminedNote =
      'Đề gốc không ghi thang điểm thành phần; tỷ lệ câu đúng bên dưới chỉ mang tính tham khảo tự luyện, không phải điểm thi chính thức.';
  } else if (hasMissingOfficialPoints) {
    undeterminedNote = `Các mục chưa ghi điểm trên đề gốc (${undeterminedGroups.join(', ')}) được giữ nguyên là chưa xác định — hệ thống không tự suy diễn tổng điểm trên thang 10.`;
  }

  return {
    correctCount,
    incorrectCount,
    blankCount,
    partialCount,
    manualReviewCount,
    invalidInputCount,
    autoGradableTotal,
    elapsedSeconds,
    determinedEarnedPoints: hasAnyOfficialPoints ? determinedEarnedPoints : null,
    determinedMaxPoints: hasAnyOfficialPoints ? determinedMaxPoints : null,
    undeterminedNote,
    groupScores,
    byType,
    perQuestion,
  };
}
