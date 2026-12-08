import type { GradeSqlResponse } from '@shared/sqlLabContract';

export type GradePanelMode = 'expanded' | 'collapsed' | 'closed';
export type GradeVerdictTone = 'success' | 'error' | 'warning';

export interface QuestionGradeEntry {
  questionId: string;
  result: GradeSqlResponse | null;
  error: string | null;
  panelMode: GradePanelMode;
}

export type GradeStateMap = Record<string, QuestionGradeEntry>;

export interface ActiveQuestionGradeView {
  result: GradeSqlResponse | null;
  error: string | null;
  hasStoredOutcome: boolean;
  panelMode: GradePanelMode;
  isPanelVisible: boolean;
  isCollapsed: boolean;
  canReopen: boolean;
}

export function getGradeVerdictMeta(status: GradeSqlResponse['status']): {
  label: string;
  tone: GradeVerdictTone;
} {
  switch (status) {
    case 'correct':
      return { label: 'Chính xác', tone: 'success' };
    case 'incorrect':
      return { label: 'Chưa chính xác', tone: 'error' };
    case 'sql_error':
      return { label: 'Lỗi SQL', tone: 'error' };
    case 'grader_error':
      return { label: 'Lỗi hệ thống chấm', tone: 'error' };
    case 'timeout':
      return { label: 'Quá thời gian thực thi', tone: 'error' };
    case 'truncated':
      return { label: 'Kết quả bị cắt bớt', tone: 'warning' };
    case 'policy_rejected':
    case 'resource_limit':
      return { label: 'Bị từ chối thực thi', tone: 'warning' };
  }
}

export function shouldCommitAsyncGrade(
  activeQuestionId: string,
  targetQuestionId: string,
  currentRequestId: number,
  requestId: number,
): boolean {
  return activeQuestionId === targetQuestionId && currentRequestId === requestId;
}

export function recordGradeSuccess(
  state: GradeStateMap,
  questionId: string,
  response: GradeSqlResponse,
): GradeStateMap {
  if (!questionId || response.questionId !== questionId) {
    return state;
  }
  return {
    ...state,
    [questionId]: {
      questionId,
      result: response,
      error: null,
      panelMode: 'expanded',
    },
  };
}

export function recordGradeError(
  state: GradeStateMap,
  questionId: string,
  errorMessage: string,
): GradeStateMap {
  if (!questionId) {
    return state;
  }
  return {
    ...state,
    [questionId]: {
      questionId,
      result: null,
      error: errorMessage,
      panelMode: 'expanded',
    },
  };
}

export function setGradePanelMode(
  state: GradeStateMap,
  questionId: string,
  panelMode: GradePanelMode,
): GradeStateMap {
  const existing = state[questionId];
  if (!existing || existing.questionId !== questionId) {
    return state;
  }
  if (existing.panelMode === panelMode) {
    return state;
  }
  return {
    ...state,
    [questionId]: {
      ...existing,
      panelMode,
    },
  };
}

export function toggleGradePanelCollapse(
  state: GradeStateMap,
  questionId: string,
): GradeStateMap {
  const existing = state[questionId];
  if (!existing || existing.questionId !== questionId || existing.panelMode === 'closed') {
    return state;
  }
  const nextMode: GradePanelMode = existing.panelMode === 'expanded' ? 'collapsed' : 'expanded';
  return {
    ...state,
    [questionId]: {
      ...existing,
      panelMode: nextMode,
    },
  };
}

export function getActiveQuestionGrade(
  state: GradeStateMap,
  questionId: string,
): ActiveQuestionGradeView {
  const entry = state[questionId];
  if (!entry || entry.questionId !== questionId) {
    return {
      result: null,
      error: null,
      hasStoredOutcome: false,
      panelMode: 'closed',
      isPanelVisible: false,
      isCollapsed: false,
      canReopen: false,
    };
  }
  const result = entry.result && entry.result.questionId === questionId ? entry.result : null;
  const error = result ? null : entry.error;
  const hasStoredOutcome = Boolean(result || error);
  const panelMode: GradePanelMode = hasStoredOutcome ? entry.panelMode : 'closed';
  return {
    result,
    error,
    hasStoredOutcome,
    panelMode,
    isPanelVisible: hasStoredOutcome && panelMode !== 'closed',
    isCollapsed: hasStoredOutcome && panelMode === 'collapsed',
    canReopen: hasStoredOutcome && panelMode === 'closed',
  };
}
