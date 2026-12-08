import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { GradeSqlResponse } from '@shared/sqlLabContract';
import {
  getActiveQuestionGrade,
  getGradeVerdictMeta,
  recordGradeError,
  recordGradeSuccess,
  setGradePanelMode,
  shouldCommitAsyncGrade,
  toggleGradePanelCollapse,
  type GradeStateMap,
} from '@/features/sql/sqlGradePanelState';

function makeResponse(overrides: Partial<GradeSqlResponse> = {}): GradeSqlResponse {
  return {
    questionId: 'dkh-20242-b2',
    gradingMode: 'result_set',
    passed: false,
    status: 'incorrect',
    earnedPoints: 0,
    maxPoints: 1,
    passedTestCases: 0,
    totalTestCases: 2,
    summaryMessage: 'Chưa khớp kết quả chuẩn.',
    gradedAt: '2026-12-08T08:00:00.000Z',
    testCaseResults: [
      {
        testCaseId: 'tc-1',
        label: 'Dữ liệu gốc',
        required: true,
        passed: false,
        status: 'wrong_result',
        durationMs: 2,
        message: 'Sai số dòng.',
      },
    ],
    ...overrides,
  };
}

describe('SQL Lab UX Hotfix (H1-01 & H1-02)', () => {
  it('prevents flex shrinking inside AnswerPaneFrame scroll container and SqlEditor shell (H1-01 CSS contract)', () => {
    const root = process.cwd();
    const componentsCss = readFileSync(path.join(root, 'src/styles/components.css'), 'utf8');
    const layoutCss = readFileSync(path.join(root, 'src/styles/layout.css'), 'utf8');

    expect(componentsCss).toMatch(/\.answer-pane-frame__scroll\s*>\s*\*\s*\{[^}]*flex-shrink:\s*0\s*;/);
    expect(layoutCss).toMatch(/\.sql-editor-shell\s*\{[^}]*flex-shrink:\s*0\s*;/);
    expect(layoutCss).toMatch(/\.sql-grade-panel\s*\{[^}]*flex-shrink:\s*0\s*;/);
  });

  it('decouples panel visibility from stored grading result on close, reopen, collapse, and expand', () => {
    const q1 = 'dkh-20242-b2';
    const failResp = makeResponse({ questionId: q1, passed: false, status: 'incorrect' });

    let state: GradeStateMap = {};
    expect(getActiveQuestionGrade(state, q1)).toMatchObject({
      hasStoredOutcome: false,
      isPanelVisible: false,
      canReopen: false,
    });

    state = recordGradeSuccess(state, q1, failResp);
    expect(getActiveQuestionGrade(state, q1)).toMatchObject({
      hasStoredOutcome: true,
      panelMode: 'expanded',
      isPanelVisible: true,
      isCollapsed: false,
      canReopen: false,
      result: failResp,
    });

    // Collapse preserves result
    state = toggleGradePanelCollapse(state, q1);
    expect(getActiveQuestionGrade(state, q1)).toMatchObject({
      panelMode: 'collapsed',
      isPanelVisible: true,
      isCollapsed: true,
      canReopen: false,
      result: failResp,
    });

    // Expand back preserves result
    state = toggleGradePanelCollapse(state, q1);
    expect(getActiveQuestionGrade(state, q1).panelMode).toBe('expanded');

    // Close hides panel without deleting stored result
    state = setGradePanelMode(state, q1, 'closed');
    const closedView = getActiveQuestionGrade(state, q1);
    expect(closedView.isPanelVisible).toBe(false);
    expect(closedView.canReopen).toBe(true);
    expect(closedView.result).toEqual(failResp);

    // Toggle collapse while closed is a safe no-op
    expect(toggleGradePanelCollapse(state, q1)).toBe(state);

    // Reopen restores exact result without losing details
    state = setGradePanelMode(state, q1, 'expanded');
    const reopenedView = getActiveQuestionGrade(state, q1);
    expect(reopenedView.isPanelVisible).toBe(true);
    expect(reopenedView.canReopen).toBe(false);
    expect(reopenedView.result).toEqual(failResp);
  });

  it('auto-expands newest result when grading again after closing or collapsing', () => {
    const q1 = 'dkh-20242-b2';
    let state = recordGradeSuccess(
      {},
      q1,
      makeResponse({ questionId: q1, passed: false, status: 'incorrect' }),
    );
    state = setGradePanelMode(state, q1, 'closed');

    const passResp = makeResponse({
      questionId: q1,
      passed: true,
      status: 'correct',
      earnedPoints: 1,
      passedTestCases: 2,
      summaryMessage: 'Chính xác! Đạt 2/2.',
    });
    state = recordGradeSuccess(state, q1, passResp);
    expect(getActiveQuestionGrade(state, q1)).toMatchObject({
      panelMode: 'expanded',
      isPanelVisible: true,
      canReopen: false,
      result: passResp,
    });
  });

  it('supports dismissing and reopening grading errors, clearing errors on subsequent success', () => {
    const q1 = 'dkh-20242-b2';
    let state = recordGradeError({}, q1, 'Mất kết nối SQL Runner');
    expect(getActiveQuestionGrade(state, q1)).toMatchObject({
      hasStoredOutcome: true,
      isPanelVisible: true,
      error: 'Mất kết nối SQL Runner',
      result: null,
    });

    state = setGradePanelMode(state, q1, 'closed');
    expect(getActiveQuestionGrade(state, q1)).toMatchObject({
      hasStoredOutcome: true,
      isPanelVisible: false,
      canReopen: true,
      error: 'Mất kết nối SQL Runner',
    });

    const passResp = makeResponse({ questionId: q1, passed: true, status: 'correct' });
    state = recordGradeSuccess(state, q1, passResp);
    expect(getActiveQuestionGrade(state, q1)).toMatchObject({
      error: null,
      result: passResp,
      isPanelVisible: true,
    });
  });

  it('isolates grading state per question and rejects mismatched payloads or stale async requests', () => {
    const q1 = 'dkh-20242-b2';
    const q2 = 'dkh-20242-b3';
    const r1 = makeResponse({ questionId: q1, passed: true, status: 'correct' });

    // Mismatched response.questionId must be ignored
    expect(recordGradeSuccess({}, q2, r1)).toEqual({});

    let state = recordGradeSuccess({}, q1, r1);
    state = setGradePanelMode(state, q1, 'closed');

    // Switching to ungraded q2 exposes nothing
    expect(getActiveQuestionGrade(state, q2)).toMatchObject({
      hasStoredOutcome: false,
      isPanelVisible: false,
      canReopen: false,
      result: null,
    });

    // Corrupted map entry with wrong inner questionId is filtered out defensively
    const corrupted: GradeStateMap = {
      [q2]: { questionId: q2, result: r1, error: null, panelMode: 'expanded' },
    };
    expect(getActiveQuestionGrade(corrupted, q2)).toMatchObject({
      hasStoredOutcome: false,
      isPanelVisible: false,
      canReopen: false,
      result: null,
    });

    // Async race guard
    expect(shouldCommitAsyncGrade(q1, q1, 3, 3)).toBe(true);
    expect(shouldCommitAsyncGrade(q2, q1, 3, 3)).toBe(false);
    expect(shouldCommitAsyncGrade(q1, q1, 4, 3)).toBe(false);
  });

  it('maps every GradeSqlResponse status to expected Vietnamese verdict label and semantic tone', () => {
    expect(getGradeVerdictMeta('correct')).toEqual({ label: 'Chính xác', tone: 'success' });
    expect(getGradeVerdictMeta('incorrect')).toEqual({ label: 'Chưa chính xác', tone: 'error' });
    expect(getGradeVerdictMeta('sql_error')).toEqual({ label: 'Lỗi SQL', tone: 'error' });
    expect(getGradeVerdictMeta('grader_error')).toEqual({ label: 'Lỗi hệ thống chấm', tone: 'error' });
    expect(getGradeVerdictMeta('timeout')).toEqual({ label: 'Quá thời gian thực thi', tone: 'error' });
    expect(getGradeVerdictMeta('truncated')).toEqual({ label: 'Kết quả bị cắt bớt', tone: 'warning' });
    expect(getGradeVerdictMeta('policy_rejected')).toEqual({ label: 'Bị từ chối thực thi', tone: 'warning' });
    expect(getGradeVerdictMeta('resource_limit')).toEqual({ label: 'Bị từ chối thực thi', tone: 'warning' });
  });
});
