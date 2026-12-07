import type {
  FinalMockExamQuestionSnapshot,
  MockExamOfficialGroupScore,
  MockExamTypeBreakdown,
} from '@/types/spec';

export type Gk2TopicStatusKind = 'passed' | 'incorrect' | 'partial' | 'manual' | 'blank';

export interface Gk2TopicBreakdownItem {
  type: string;
  label: string;
  total: number;
  correct: number;
  incorrect: number;
  partial: number;
  manual: number;
  blank: number;
  tone: 'success' | 'error' | 'warning' | 'neutral';
  statusKind: Gk2TopicStatusKind;
  statusText: string;
  compactLabel: string;
}

/**
 * Builds compact wrapping topic breakdown pills directly from a graded GK2 snapshot.
 * Includes explicit textual status alongside tone so color is never the sole indicator.
 */
export function buildGk2TopicBreakdownItems(
  byType: Record<string, MockExamTypeBreakdown> | undefined,
  typeLabels: Record<string, string>,
): Gk2TopicBreakdownItem[] {
  if (!byType) return [];
  const items: Gk2TopicBreakdownItem[] = [];
  for (const [type, stats] of Object.entries(byType)) {
    if (!stats || stats.total <= 0) continue;
    const label = typeLabels[type] ?? type;
    const incorrectCount = stats.incorrect + (stats.invalid ?? 0);
    let tone: Gk2TopicBreakdownItem['tone'] = 'neutral';
    let statusKind: Gk2TopicStatusKind = 'blank';
    let statusText = 'Bỏ trống';

    if (stats.correct === stats.total) {
      tone = 'success';
      statusKind = 'passed';
      statusText = 'Đạt';
    } else if (incorrectCount > 0) {
      tone = 'error';
      statusKind = 'incorrect';
      statusText = 'Làm sai';
    } else if (stats.partial > 0) {
      tone = 'warning';
      statusKind = 'partial';
      statusText = 'Đúng một phần';
    } else if (stats.manual > 0) {
      tone = 'warning';
      statusKind = 'manual';
      statusText = 'Tự đối chiếu';
    } else if (stats.blank === stats.total) {
      tone = 'neutral';
      statusKind = 'blank';
      statusText = 'Bỏ trống';
    } else {
      tone = 'warning';
      statusKind = 'partial';
      statusText = 'Chưa trọn vẹn';
    }

    const compactLabel =
      stats.manual === stats.total
        ? `${label}: ${stats.total} câu (${statusText})`
        : `${label}: ${stats.correct}/${stats.total} đúng (${statusText})`;

    items.push({
      type,
      label,
      total: stats.total,
      correct: stats.correct,
      incorrect: incorrectCount,
      partial: stats.partial,
      manual: stats.manual,
      blank: stats.blank,
      tone,
      statusKind,
      statusText,
      compactLabel,
    });
  }
  return items;
}

export interface OfficialGroupScoresSummary {
  totalCount: number;
  recordedGroups: MockExamOfficialGroupScore[];
  unprintedGroups: MockExamOfficialGroupScore[];
  allUnprinted: boolean;
}

/**
 * Separates official scoring groups that have printed point values from
 * groups whose original exam paper omitted point weights.
 */
export function summarizeOfficialGroupScores(
  groupScores: readonly MockExamOfficialGroupScore[],
): OfficialGroupScoresSummary {
  const recordedGroups: MockExamOfficialGroupScore[] = [];
  const unprintedGroups: MockExamOfficialGroupScore[] = [];

  for (const grp of groupScores) {
    if (grp.officialPoints !== null && grp.officialPoints !== undefined) {
      recordedGroups.push(grp);
    } else {
      unprintedGroups.push(grp);
    }
  }

  return {
    totalCount: groupScores.length,
    recordedGroups,
    unprintedGroups,
    allUnprinted: groupScores.length > 0 && recordedGroups.length === 0,
  };
}

export interface FinalRetryActionModel {
  wrongIds: string[];
  blankIds: string[];
  firstTargetId: string | null;
  buttonLabel: string | null;
}

/**
 * Computes accurate retry target IDs and label distinguishing wrong answers
 * (`incorrect` / `invalid_input`) from blank questions (`unanswered`).
 */
export function buildFinalRetryActionModel(
  orderedQuestionIds: readonly string[],
  perQuestion?: Record<string, FinalMockExamQuestionSnapshot>,
): FinalRetryActionModel {
  const wrongIds: string[] = [];
  const blankIds: string[] = [];

  if (!perQuestion) {
    return { wrongIds, blankIds, firstTargetId: null, buttonLabel: null };
  }

  for (const qid of orderedQuestionIds) {
    const pq = perQuestion[qid];
    if (!pq) continue;
    if (pq.status === 'incorrect' || pq.status === 'invalid_input') {
      wrongIds.push(qid);
    } else if (pq.status === 'unanswered') {
      blankIds.push(qid);
    }
  }

  if (wrongIds.length > 0 && blankIds.length > 0) {
    return {
      wrongIds,
      blankIds,
      firstTargetId: wrongIds[0],
      buttonLabel: `Làm lại câu sai & bỏ trống (${wrongIds.length} sai · ${blankIds.length} trống)`,
    };
  }
  if (wrongIds.length > 0) {
    return {
      wrongIds,
      blankIds,
      firstTargetId: wrongIds[0],
      buttonLabel: `Làm lại câu sai (${wrongIds.length})`,
    };
  }
  if (blankIds.length > 0) {
    return {
      wrongIds,
      blankIds,
      firstTargetId: blankIds[0],
      buttonLabel: `Làm câu bỏ trống (${blankIds.length})`,
    };
  }

  return { wrongIds, blankIds, firstTargetId: null, buttonLabel: null };
}
