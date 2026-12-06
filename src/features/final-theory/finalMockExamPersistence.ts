import type {
  FinalMockExamSaveStatus,
  FinalMockExamSession,
  FinalTheoryQuestion,
  MistakeRecord,
} from '@/types/spec';
import {
  FinalMockExamConflictError,
  type getAllMistakeRecords,
  type saveFinalMockExamSessionAtomic,
} from '@/storage/db';

export interface FinalMockExamPersistenceDeps {
  getCurrentSessions: () => FinalMockExamSession[];
  setCurrentSessions: (sessions: FinalMockExamSession[]) => void;
  onSaveStatus: (sessionId: string, status: FinalMockExamSaveStatus, errorMsg: string | null) => void;
  onMistakesUpdated: (updated: MistakeRecord[]) => void;
  onMistakesReplaced: (all: Record<string, MistakeRecord>) => void;
  saveAtomic: typeof saveFinalMockExamSessionAtomic;
  loadAllMistakes: typeof getAllMistakeRecords;
  questionsById: Record<string, FinalTheoryQuestion>;
}

export function createFinalMockExamPersistenceController(deps: FinalMockExamPersistenceDeps) {
  const persistedRevisions = new Map<string, number>();
  const persistedSessions = new Map<string, FinalMockExamSession>();
  let writeQueue: Promise<void> = Promise.resolve();

  const getSession = (sessionId: string): FinalMockExamSession | undefined =>
    deps.getCurrentSessions().find((item) => item.sessionId === sessionId);

  const hydrate = (sessions: FinalMockExamSession[]) => {
    persistedRevisions.clear();
    persistedSessions.clear();
    for (const s of sessions) {
      persistedRevisions.set(s.sessionId, s.revision ?? 0);
      persistedSessions.set(s.sessionId, s);
    }
  };

  const setPersistedRevision = (sessionId: string, revision: number) => {
    persistedRevisions.set(sessionId, revision);
  };

  const getPersistedRevision = (sessionId: string): number | null =>
    persistedRevisions.get(sessionId) ?? null;

  const enqueue = (session: FinalMockExamSession): Promise<void> => {
    const { sessionId } = session;
    deps.onSaveStatus(sessionId, 'saving', null);

    const task = writeQueue.then(async () => {
      if (getSession(sessionId) !== session) {
        return;
      }

      try {
        const lastSaved = persistedRevisions.get(sessionId) ?? null;
        if (persistedSessions.get(sessionId) === session) {
          if (getSession(sessionId) === session) {
            deps.onSaveStatus(sessionId, 'saved', null);
          }
          return;
        }

        const { session: savedSession, updatedMistakes } = await deps.saveAtomic(
          session,
          lastSaved,
          deps.questionsById,
        );

        persistedRevisions.set(sessionId, savedSession.revision ?? 0);
        persistedSessions.set(sessionId, savedSession);

        if (updatedMistakes.length > 0) {
          deps.onMistakesUpdated(updatedMistakes);
        }

        const stillLatest = getSession(sessionId) === session;
        if (stillLatest) {
          deps.setCurrentSessions(
            deps.getCurrentSessions().map((item) =>
              item.sessionId === sessionId ? savedSession : item,
            ),
          );
          deps.onSaveStatus(sessionId, 'saved', null);
        }
      } catch (err) {
        if (err instanceof FinalMockExamConflictError && err.storedSession) {
          const stored = err.storedSession;
          persistedRevisions.set(sessionId, stored.revision ?? 0);
          persistedSessions.set(sessionId, stored);
          deps.setCurrentSessions(
            deps.getCurrentSessions().map((item) =>
              item.sessionId === sessionId ? stored : item,
            ),
          );
          if (stored.status === 'submitted') {
            const refreshedMistakes = await deps.loadAllMistakes();
            deps.onMistakesReplaced(refreshedMistakes);
            deps.onSaveStatus(sessionId, 'saved', 'Phiên thi đã được nộp ở cửa sổ khác; đã đồng bộ bản đã lưu.');
          } else {
            deps.onSaveStatus(
              sessionId,
              'error',
              'Xung đột nhiều tab: thay đổi cục bộ chưa được lưu; đã đồng bộ về bản đang lưu trong IndexedDB.',
            );
          }
          return;
        }

        if (getSession(sessionId) === session) {
          const message = err instanceof Error ? err.message : 'Không thể lưu phiên thi vào IndexedDB.';
          deps.onSaveStatus(sessionId, 'error', message);
        }
      }
    });

    writeQueue = task.catch(() => {});
    return task;
  };

  const retry = (sessionId: string): Promise<void> => {
    const current = getSession(sessionId);
    if (!current) return Promise.resolve();
    return enqueue(current);
  };

  const clear = async (): Promise<void> => {
    await writeQueue;
    persistedRevisions.clear();
    persistedSessions.clear();
  };

  return {
    hydrate,
    setPersistedRevision,
    getPersistedRevision,
    enqueue,
    retry,
    clear,
  };
}
