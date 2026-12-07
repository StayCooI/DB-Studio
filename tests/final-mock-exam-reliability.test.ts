import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import {
  applyFinalMockExamAction,
  createFinalMockExamSession,
  evaluateFinalMockExamSession,
} from '@/features/final-theory/finalMockExam';
import { createFinalMockExamPersistenceController } from '@/features/final-theory/finalMockExamPersistence';
import { FINAL_THEORY_BY_ID } from '@/data/finalTheoryBank';
import type {
  FinalMockExamSaveStatus,
  FinalMockExamSession,
  FinalTheoryQuestion,
  MistakeRecord,
  NumericAnswerQuestion,
  StructuredAnswerQuestion,
} from '@/types/spec';
import {
  db,
  FinalMockExamConflictError,
  saveFinalMockExamSession,
  saveFinalMockExamSessionAtomic,
} from '@/storage/db';

describe('Final Theory Mock Exam Reliability & Persistence', () => {
  it('propagates IndexedDB errors instead of swallowing them in saveFinalMockExamSession', async () => {
    const spy = vi.spyOn(db.finalMockExamSessions, 'put').mockRejectedValueOnce(new Error('QuotaExceededError'));
    const session = createFinalMockExamSession({
      presetId: 'custom-final-theory',
      examTitle: 'Test',
      isConfigurableCustom: true,
      config: { chapterIds: ['ch1-2'], questionCount: 2, durationMinutes: 15, includeInputTypes: true },
      orderedQuestionIds: ['final-syn-num-01'],
      now: 1_000_000,
    });
    session.revision = 1;

    await expect(saveFinalMockExamSession(session, null)).rejects.toThrow('QuotaExceededError');
    spy.mockRestore();
  });

  it('rejects stale revision writes and protects submitted sessions from being overwritten', async () => {
    const base = createFinalMockExamSession({
      presetId: 'custom-final-theory',
      examTitle: 'Test Revision',
      isConfigurableCustom: true,
      config: { chapterIds: ['ch1-2'], questionCount: 1, durationMinutes: 15, includeInputTypes: true },
      orderedQuestionIds: ['final-syn-num-01'],
      now: 2_000_000,
    });
    const rev1 = { ...base, revision: 1 };
    await saveFinalMockExamSession(rev1, null);

    // Stale expectedRevision (null instead of 1) must reject
    await expect(saveFinalMockExamSession({ ...rev1, revision: 2 }, null)).rejects.toThrow();

    // Submit at revision 2
    const submitted = applyFinalMockExamAction(rev1, { type: 'submit' }, FINAL_THEORY_BY_ID, 2_005_000);
    await saveFinalMockExamSession({ ...submitted, revision: 2 }, 1);

    // Attempting to overwrite submitted session with in_progress must reject
    await expect(
      saveFinalMockExamSession({ ...rev1, status: 'in_progress', revision: 3 }, 2),
    ).rejects.toThrow();
  });

  it('blocks answers after deadline, auto-finalizes at deadlineAt, and is idempotent', () => {
    const start = 10_000_000;
    const session = createFinalMockExamSession({
      presetId: 'custom-final-theory',
      examTitle: 'Test Deadline',
      isConfigurableCustom: true,
      config: { chapterIds: ['ch1-2'], questionCount: 1, durationMinutes: 10, includeInputTypes: true },
      orderedQuestionIds: ['final-syn-num-01'],
      now: start,
    });

    // Answer before deadline succeeds
    const s1 = applyFinalMockExamAction(
      session,
      { type: 'answer', questionId: 'final-syn-num-01', value: 'opt-c' },
      FINAL_THEORY_BY_ID,
      start + 5_000,
    );
    expect(s1.answers['final-syn-num-01']).toBe('opt-c');
    expect(s1.status).toBe('in_progress');

    // Answer AFTER deadline is ignored and session finalizes at deadlineAt
    const afterDeadline = session.deadlineAt + 1_000;
    const s2 = applyFinalMockExamAction(
      s1,
      { type: 'answer', questionId: 'final-syn-num-01', value: 'opt-a' },
      FINAL_THEORY_BY_ID,
      afterDeadline,
    );
    expect(s2.status).toBe('submitted');
    expect(s2.submittedAt).toBe(session.deadlineAt);
    expect(s2.answers['final-syn-num-01']).toBe('opt-c');
    expect(s2.snapshot?.correctCount).toBe(1);

    // Subsequent submit or expire is idempotent (returns exact same reference)
    const s3 = applyFinalMockExamAction(s2, { type: 'submit' }, FINAL_THEORY_BY_ID, afterDeadline + 5_000);
    const s4 = applyFinalMockExamAction(s2, { type: 'expire' }, FINAL_THEORY_BY_ID, afterDeadline + 5_000);
    expect(s3).toBe(s2);
    expect(s4).toBe(s2);
  });

  it('reconciles invalidInputCount, manualReviewCount, blankCount, correctCount, and incorrectCount', () => {
    const fixtureNumInvalid: NumericAnswerQuestion = {
      schemaVersion: 1,
      id: 'fixture-num-invalid',
      type: 'numeric_answer',
      chapterId: 'ch1-2',
      topicIds: ['k-ch12-er-to-relational'],
      title: 'Numeric invalid input fixture',
      prompt: 'Cardinality?',
      hints: { level1: 'h1', level2: 'h2', solution: '56' },
      relatedKnowledgeIds: ['k-ch12-er-to-relational'],
      source: {
        exam: null,
        year: null,
        shift: null,
        questionNumber: null,
        isSynthetic: true,
        note: 'Fixture',
        materialId: null,
        page: null,
        derivedFrom: null,
      },
      verification: { status: 'verified', method: 'manual', notes: 'Fixture' },
      answer: { value: 56, tolerance: 0 },
    };
    const fixtureStManual: StructuredAnswerQuestion = {
      schemaVersion: 1,
      id: 'fixture-st-manual',
      type: 'structured_answer',
      chapterId: 'ch3',
      topicIds: ['k-ch3-sql-queries'],
      title: 'Structured manual review fixture',
      prompt: 'Write SQL',
      expectedFormat: 'SQL',
      hints: { level1: 'h1', level2: 'h2', solution: 'SELECT 1;' },
      relatedKnowledgeIds: ['k-ch3-sql-queries'],
      source: {
        exam: null,
        year: null,
        shift: null,
        questionNumber: null,
        isSynthetic: true,
        note: 'Fixture',
        materialId: null,
        page: null,
        derivedFrom: null,
      },
      verification: { status: 'verified', method: 'manual', notes: 'Fixture' },
      answer: { referenceAnswer: 'SELECT 1;' },
    };
    const questionMap: Record<string, FinalTheoryQuestion> = {
      ...FINAL_THEORY_BY_ID,
      [fixtureNumInvalid.id]: fixtureNumInvalid,
      [fixtureStManual.id]: fixtureStManual,
    };

    const ordered = [
      'final-syn-num-01', // single_choice: opt-c -> correct
      fixtureNumInvalid.id, // numeric_answer -> 'abc' -> invalid_input
      'final-syn-short-03', // unanswered -> blank
      fixtureStManual.id, // structured_answer -> manual_review
      'final-auth-ch12-01', // single_choice -> 'opt-d' -> incorrect
    ];
    const session = createFinalMockExamSession({
      presetId: 'custom-final-theory',
      examTitle: 'Reconciliation',
      isConfigurableCustom: true,
      config: { chapterIds: ['ch1-2', 'ch3', 'ch4'], questionCount: 5, durationMinutes: 30, includeInputTypes: true },
      orderedQuestionIds: ordered,
      now: 50_000_000,
    });
    session.answers = {
      'final-syn-num-01': 'opt-c',
      [fixtureNumInvalid.id]: 'abc',
      [fixtureStManual.id]: 'My manual answer',
      'final-auth-ch12-01': 'opt-d',
    };

    const snap = evaluateFinalMockExamSession(session, questionMap, 50_060_000);
    expect(snap.totalQuestions).toBe(5);
    expect(snap.correctCount).toBe(1);
    expect(snap.invalidInputCount).toBe(1);
    expect(snap.blankCount).toBe(1);
    expect(snap.manualReviewCount).toBe(1);
    expect(snap.incorrectCount).toBe(1);
    expect(
      snap.correctCount + snap.incorrectCount + snap.invalidInputCount + snap.blankCount + snap.manualReviewCount,
    ).toBe(snap.totalQuestions);
  });

  it('rolls back mistakes atomically when session persistence fails, and succeeds on retry without duplicates', async () => {
    const start = 70_000_000;
    const base = createFinalMockExamSession({
      presetId: 'custom-final-theory',
      examTitle: 'Atomic Rollback & Retry',
      isConfigurableCustom: true,
      config: { chapterIds: ['ch3'], questionCount: 1, durationMinutes: 15, includeInputTypes: true },
      orderedQuestionIds: ['final-auth-ch12-01'],
      now: start,
    });
    const rev1 = { ...base, revision: 1 };
    await saveFinalMockExamSessionAtomic(rev1, null, FINAL_THEORY_BY_ID);

    const submitted = {
      ...applyFinalMockExamAction(
        { ...rev1, answers: { 'final-auth-ch12-01': 'opt-d' } },
        { type: 'submit' },
        FINAL_THEORY_BY_ID,
        start + 10_000,
      ),
      revision: 2,
    };

    // Simulate IndexedDB failure on session put during submit
    const spy = vi.spyOn(db.finalMockExamSessions, 'put').mockRejectedValueOnce(new Error('QuotaExceededError'));
    await expect(saveFinalMockExamSessionAtomic(submitted, 1, FINAL_THEORY_BY_ID)).rejects.toThrow('QuotaExceededError');
    spy.mockRestore();

    // Mistake must NOT be persisted if session failed to save
    const mistakeAfterFail = await db.mistakeRecords.get('final-auth-ch12-01');
    expect(mistakeAfterFail).toBeUndefined();

    // Retry succeeds atomically
    const { session: saved, updatedMistakes } = await saveFinalMockExamSessionAtomic(
      submitted,
      1,
      FINAL_THEORY_BY_ID,
    );
    expect(saved.status).toBe('submitted');
    expect(saved.mistakesSynced).toBe(true);
    expect(updatedMistakes).toHaveLength(1);
    const mistakeAfterRetry = await db.mistakeRecords.get('final-auth-ch12-01');
    expect(mistakeAfterRetry?.wrongCount).toBe(1);
    expect(mistakeAfterRetry?.wrongHistory).toHaveLength(1);

    // Concurrent / duplicate submit with stale revision throws FinalMockExamConflictError and does not duplicate mistakes
    await expect(
      saveFinalMockExamSessionAtomic({ ...submitted, revision: 2 }, 1, FINAL_THEORY_BY_ID),
    ).rejects.toBeInstanceOf(FinalMockExamConflictError);

    const mistakeAfterConflict = await db.mistakeRecords.get('final-auth-ch12-01');
    expect(mistakeAfterConflict?.wrongCount).toBe(1);
    expect(mistakeAfterConflict?.wrongHistory).toHaveLength(1);
  });
});

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('Final Mock Exam Async Persistence Orchestration (Regression)', () => {
  it('does not overwrite pending N+1 with stale save N and only emits saved after N+1 completes', async () => {
    const start = 80_000_000;
    const base = createFinalMockExamSession({
      presetId: 'custom-final-theory',
      examTitle: 'Async Race Regression',
      isConfigurableCustom: true,
      config: { chapterIds: ['ch1-2'], questionCount: 1, durationMinutes: 15, includeInputTypes: true },
      orderedQuestionIds: ['final-syn-num-01'],
      now: start,
    });
    const rev1: FinalMockExamSession = { ...base, revision: 1 };
    let currentSessions: FinalMockExamSession[] = [rev1];
    const statusHistory: FinalMockExamSaveStatus[] = [];

    const d1 = createDeferred<{ session: FinalMockExamSession; updatedMistakes: MistakeRecord[] }>();
    const d2 = createDeferred<{ session: FinalMockExamSession; updatedMistakes: MistakeRecord[] }>();
    const saveCalls: { revision: number | undefined; expectedRevision: number | null }[] = [];

    const controller = createFinalMockExamPersistenceController({
      getCurrentSessions: () => currentSessions,
      setCurrentSessions: (next) => {
        currentSessions = next;
      },
      onSaveStatus: (_id, status) => {
        statusHistory.push(status);
      },
      onMistakesUpdated: () => {},
      onMistakesReplaced: () => {},
      saveAtomic: async (session, expectedRevision) => {
        saveCalls.push({ revision: session.revision, expectedRevision });
        if (saveCalls.length === 1) return d1.promise;
        return d2.promise;
      },
      loadAllMistakes: async () => ({}),
      questionsById: FINAL_THEORY_BY_ID,
    });

    // Enqueue save N (revision 1) and flush microtask so save N enters saveAtomic
    const p1 = controller.enqueue(rev1);
    await Promise.resolve();
    expect(saveCalls).toHaveLength(1);
    expect(saveCalls[0]).toEqual({ revision: 1, expectedRevision: null });

    // While save N is awaiting saveAtomic, user answers -> N+1 (revision 2)
    const rev2: FinalMockExamSession = {
      ...applyFinalMockExamAction(rev1, { type: 'answer', questionId: 'final-syn-num-01', value: '5' }, FINAL_THEORY_BY_ID, start + 1_000),
      revision: 2,
    };
    currentSessions = [rev2];
    const p2 = controller.enqueue(rev2);

    // Release save N
    d1.resolve({ session: rev1, updatedMistakes: [] });
    await p1;

    // State MUST still be rev2 (not overwritten by rev1), persisted revision is 1, and 'saved' must NOT be emitted yet
    expect(currentSessions[0]).toBe(rev2);
    expect(controller.getPersistedRevision(rev1.sessionId)).toBe(1);
    expect(statusHistory.includes('saved')).toBe(false);

    // Release save N+1
    await Promise.resolve();
    expect(saveCalls).toHaveLength(2);
    expect(saveCalls[1]).toEqual({ revision: 2, expectedRevision: 1 });
    d2.resolve({ session: rev2, updatedMistakes: [] });
    await p2;

    expect(controller.getPersistedRevision(rev1.sessionId)).toBe(2);
    expect(statusHistory[statusHistory.length - 1]).toBe('saved');
  });

  it('preserves submit (N+1) while save N is pending and syncs mistakes only after N+1 commits', async () => {
    const start = 90_000_000;
    const base = createFinalMockExamSession({
      presetId: 'custom-final-theory',
      examTitle: 'Submit While Saving',
      isConfigurableCustom: true,
      config: { chapterIds: ['ch3'], questionCount: 1, durationMinutes: 15, includeInputTypes: true },
      orderedQuestionIds: ['final-auth-ch12-01'],
      now: start,
    });
    const rev1: FinalMockExamSession = { ...base, answers: { 'final-auth-ch12-01': 'opt-d' }, revision: 1 };
    let currentSessions: FinalMockExamSession[] = [rev1];
    const statusHistory: FinalMockExamSaveStatus[] = [];
    let recordedMistakes: MistakeRecord[] = [];

    const d1 = createDeferred<{ session: FinalMockExamSession; updatedMistakes: MistakeRecord[] }>();
    const d2 = createDeferred<{ session: FinalMockExamSession; updatedMistakes: MistakeRecord[] }>();
    let callIdx = 0;

    const controller = createFinalMockExamPersistenceController({
      getCurrentSessions: () => currentSessions,
      setCurrentSessions: (next) => {
        currentSessions = next;
      },
      onSaveStatus: (_id, status) => {
        statusHistory.push(status);
      },
      onMistakesUpdated: (updated) => {
        recordedMistakes = updated;
      },
      onMistakesReplaced: () => {},
      saveAtomic: async () => {
        callIdx += 1;
        return callIdx === 1 ? d1.promise : d2.promise;
      },
      loadAllMistakes: async () => ({}),
      questionsById: FINAL_THEORY_BY_ID,
    });

    const p1 = controller.enqueue(rev1);
    await Promise.resolve();

    // Submit while rev1 is in flight
    const rev2: FinalMockExamSession = {
      ...applyFinalMockExamAction(rev1, { type: 'submit' }, FINAL_THEORY_BY_ID, start + 5_000),
      revision: 2,
    };
    currentSessions = [rev2];
    const p2 = controller.enqueue(rev2);

    d1.resolve({ session: rev1, updatedMistakes: [] });
    await p1;

    // Must still be submitted, no 'saved' yet, no mistakes yet
    expect(currentSessions[0].status).toBe('submitted');
    expect(statusHistory.includes('saved')).toBe(false);
    expect(recordedMistakes).toHaveLength(0);

    const committedRev2: FinalMockExamSession = { ...rev2, mistakesSynced: true };
    const fakeMistake = { questionId: 'final-auth-ch12-01' } as MistakeRecord;
    d2.resolve({ session: committedRev2, updatedMistakes: [fakeMistake] });
    await p2;

    expect(currentSessions[0].mistakesSynced).toBe(true);
    expect(recordedMistakes).toHaveLength(1);
    expect(statusHistory[statusHistory.length - 1]).toBe('saved');
  });

  it('handles persistence failure and recovers cleanly on retry', async () => {
    const start = 95_000_000;
    const base = createFinalMockExamSession({
      presetId: 'custom-final-theory',
      examTitle: 'Failure Retry & Conflict',
      isConfigurableCustom: true,
      config: { chapterIds: ['ch1-2'], questionCount: 1, durationMinutes: 15, includeInputTypes: true },
      orderedQuestionIds: ['final-syn-num-01'],
      now: start,
    });
    const rev1: FinalMockExamSession = { ...base, revision: 1 };
    let currentSessions: FinalMockExamSession[] = [rev1];
    let lastStatus: FinalMockExamSaveStatus = 'idle';
    let lastError: string | null = null;
    let attempt = 0;

    const controller = createFinalMockExamPersistenceController({
      getCurrentSessions: () => currentSessions,
      setCurrentSessions: (next) => {
        currentSessions = next;
      },
      onSaveStatus: (_id, status, err) => {
        lastStatus = status;
        lastError = err;
      },
      onMistakesUpdated: () => {},
      onMistakesReplaced: () => {},
      saveAtomic: async (session) => {
        attempt += 1;
        if (attempt === 1) throw new Error('QuotaExceededError');
        return { session, updatedMistakes: [] };
      },
      loadAllMistakes: async () => ({}),
      questionsById: FINAL_THEORY_BY_ID,
    });

    await controller.enqueue(rev1);
    expect(lastStatus).toBe('error');
    expect(lastError).toContain('QuotaExceededError');
    expect(controller.getPersistedRevision(rev1.sessionId)).toBeNull();

    await controller.retry(rev1.sessionId);
    expect(lastStatus).toBe('saved');
    expect(lastError).toBeNull();
    expect(controller.getPersistedRevision(rev1.sessionId)).toBe(1);
  });

  it('syncs to stored in_progress session and warns (never reports saved) on same-revision different-content conflict', async () => {
    const start = 96_000_000;
    const base = createFinalMockExamSession({
      presetId: 'custom-final-theory',
      examTitle: 'Same Revision Conflict',
      isConfigurableCustom: true,
      config: { chapterIds: ['ch1-2'], questionCount: 1, durationMinutes: 15, includeInputTypes: true },
      orderedQuestionIds: ['final-syn-num-01'],
      now: start,
    });
    const rev1Local: FinalMockExamSession = { ...base, revision: 1 };
    const rev2Local: FinalMockExamSession = {
      ...applyFinalMockExamAction(rev1Local, { type: 'answer', questionId: 'final-syn-num-01', value: '5' }, FINAL_THEORY_BY_ID, start + 1_000),
      revision: 2,
    };
    const rev2OtherTab: FinalMockExamSession = {
      ...applyFinalMockExamAction(rev1Local, { type: 'answer', questionId: 'final-syn-num-01', value: '99' }, FINAL_THEORY_BY_ID, start + 1_500),
      revision: 2,
    };

    let currentSessions: FinalMockExamSession[] = [rev1Local];
    const statusHistory: FinalMockExamSaveStatus[] = [];
    let lastError: string | null = null;
    const d1 = createDeferred<{ session: FinalMockExamSession; updatedMistakes: MistakeRecord[] }>();
    let saveCallCount = 0;

    const controller = createFinalMockExamPersistenceController({
      getCurrentSessions: () => currentSessions,
      setCurrentSessions: (next) => {
        currentSessions = next;
      },
      onSaveStatus: (_id, status, err) => {
        statusHistory.push(status);
        lastError = err;
      },
      onMistakesUpdated: () => {},
      onMistakesReplaced: () => {},
      saveAtomic: async () => {
        saveCallCount += 1;
        return d1.promise;
      },
      loadAllMistakes: async () => ({}),
      questionsById: FINAL_THEORY_BY_ID,
    });

    const p1 = controller.enqueue(rev1Local);
    await Promise.resolve();

    // Local advances to revision 2 while save 1 is in flight
    currentSessions = [rev2Local];
    const p2 = controller.enqueue(rev2Local);

    // IndexedDB rejects with conflict carrying another tab's revision 2 (different content)
    d1.reject(new FinalMockExamConflictError('conflict', rev2OtherTab));
    await p1;
    await p2;

    expect(saveCallCount).toBe(1);
    expect(currentSessions[0]).toBe(rev2OtherTab);
    expect(statusHistory.includes('saved')).toBe(false);
    expect(statusHistory[statusHistory.length - 1]).toBe('error');
    expect(lastError).toContain('thay đổi cục bộ chưa được lưu');
  });

  it('syncs to stored submitted session and refreshes mistakes on terminal conflict', async () => {
    const start = 97_000_000;
    const base = createFinalMockExamSession({
      presetId: 'custom-final-theory',
      examTitle: 'Terminal Conflict',
      isConfigurableCustom: true,
      config: { chapterIds: ['ch3'], questionCount: 1, durationMinutes: 15, includeInputTypes: true },
      orderedQuestionIds: ['final-auth-ch12-01'],
      now: start,
    });
    const localDraft: FinalMockExamSession = { ...base, revision: 1 };
    const storedSubmitted: FinalMockExamSession = {
      ...applyFinalMockExamAction(base, { type: 'submit' }, FINAL_THEORY_BY_ID, start + 2_000),
      revision: 2,
      mistakesSynced: true,
    };

    let currentSessions: FinalMockExamSession[] = [localDraft];
    let lastStatus: FinalMockExamSaveStatus = 'idle';
    let replacedMistakes: Record<string, MistakeRecord> = {};
    const fakeMistake = { questionId: 'final-auth-ch12-01' } as MistakeRecord;

    const controller = createFinalMockExamPersistenceController({
      getCurrentSessions: () => currentSessions,
      setCurrentSessions: (next) => {
        currentSessions = next;
      },
      onSaveStatus: (_id, status) => {
        lastStatus = status;
      },
      onMistakesUpdated: () => {},
      onMistakesReplaced: (all) => {
        replacedMistakes = all;
      },
      saveAtomic: async () => {
        throw new FinalMockExamConflictError('submitted elsewhere', storedSubmitted);
      },
      loadAllMistakes: async () => ({ 'final-auth-ch12-01': fakeMistake }),
      questionsById: FINAL_THEORY_BY_ID,
    });

    await controller.enqueue(localDraft);
    expect(currentSessions[0]).toBe(storedSubmitted);
    expect(replacedMistakes['final-auth-ch12-01']).toBe(fakeMistake);
    expect(lastStatus).toBe('saved');
  });
});
