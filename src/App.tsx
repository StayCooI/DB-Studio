import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, X } from 'lucide-react';
import type { GradeSqlResponse } from '@shared/sqlLabContract';
import {
  ALL_VERIFIED_SQL_QUESTIONS,
  SQL_EXAM_SETS,
} from '@/lib/sqlExamSets';
import type { ExamGradingResult } from '@/features/sql-mock-exam/examGrading';
import { SqlLabClient } from '@/lib/sqlLabClient';
import { SqlMockExamScreen } from '@/features/sql-mock-exam/SqlMockExamScreen';
import {
  applySqlMockExamAction,
  getSqlMockExamAssistance,
  type SqlMockExamAction,
  type SqlMockExamSaveStatus,
  type SqlMockExamSession,
} from '@/features/sql-mock-exam/sqlMockExam';
import { ALL_KNOWLEDGE_ARTICLES, KNOWLEDGE_ARTICLES } from '@/data/knowledgeLibrary';
import {
  ALL_FINAL_THEORY_INCLUDING_ARCHIVE_BY_ID,
  FINAL_THEORY_BY_ID,
  FINAL_THEORY_VERIFIED_QUESTIONS,
} from '@/data/finalTheoryBank';
import { resolveLegacyFinalQuestionId } from '@/data/legacyFinalMappings';
import { FinalTheoryWorkspace } from '@/features/final-theory/FinalTheoryWorkspace';
import { FinalMockExamScreen } from '@/features/final-theory/FinalMockExamScreen';
import {
  applyFinalMockExamAction,
  type FinalMockExamAction,
} from '@/features/final-theory/finalMockExam';
import { createFinalMockExamPersistenceController } from '@/features/final-theory/finalMockExamPersistence';
import {
  CH4_BY_ID,
  CH4_VERIFIED_QUESTIONS,
  findCollectionForQuestion,
} from '@/data/questionBank';
import {
  normalizeThemeMode,
  type AppRoute,
  type Chapter4Question,
  type ExamDatesConfig,
  type FinalMockExamSaveStatus,
  type FinalMockExamSession,
  type FinalTheoryQuestion,
  type LessonProgressRecord,
  type MistakeRecord,
  type MockExamSession,
  type QuestionDraft,
  type SqlDemoQuestion,
  type SqlDraft,
  type ThemeMode,
} from '@/types/spec';
import {
  DEFAULT_EXAM_DATES,
  getAllFinalMockExamSessions,
  observeClosedFinalMockExamSessions,
  getAllLessonProgress,
  getAllMistakeRecords,
  getAllMockExamSessions,
  getAllSqlMockExamSessions,
  getAllSqlExamGradingResults,
  observeSqlExamGradingResults,
  observeClosedSqlMockExamSessions,
  observeMistakeRecords,
  getAllSqlDrafts,
  getAllTheoryDrafts,
  getPreference,
  readInitialThemeSync,
  resetAllLocalData,
  saveFinalMockExamSessionAtomic,
  saveLessonProgress,
  saveMistakeRecord,
  saveMockExamSession,
  saveSqlMockExamSession,
  saveSqlDraft,
  saveTheoryDraft,
  setPreference,
  subscribeLocalDbMutations,
} from '@/storage/db';
import {
  flushProgressMirrorNow,
  scheduleProgressMirror,
  syncProgressOnStartup,
} from '@/storage/progressSync';
import {
  invalidateDependentDraft,
  type DemoGradeResult,
} from '@/lib/demoGrader';
import {
  classifySqlMistakeCategory,
  markMistakePracticedCorrect,
  recordMistakeAttempt,
  recordUnifiedMistakeAttempt,
} from '@/lib/mistakeService';
import {
  DEFAULT_PRACTICE_FILTERS,
  filterPracticeQuestions,
  type PracticeFilterState,
} from '@/lib/practiceFilters';
import {
  resolveRoadmapScopeById,
  type RoadmapPracticeScope,
} from '@/lib/roadmapScope';
import { subscribeLayoutPreferences } from '@/lib/layoutPreferences';
import { AppShell } from '@/components/layout/AppShell';
import { RoadmapScreen } from '@/features/roadmap/RoadmapScreen';
import {
  CH4_TYPE_LABELS,
  TheoryWorkspace,
} from '@/features/practice/TheoryWorkspace';
import { PracticeFiltersBar } from '@/features/practice/PracticeFiltersBar';
import { SqlWorkspace, type SqlRunnerConnectionState } from '@/features/sql/SqlWorkspace';
import { SqlKnowledgeLibraryScreen } from '@/features/sql/SqlKnowledgeLibraryScreen';
import { SqlDocumentsScreen } from '@/features/sql/SqlDocumentsScreen';
import { SQL_PATTERNS } from '@/lib/sqlExamSets';
import { KnowledgeLibraryScreen } from '@/features/library/KnowledgeLibraryScreen';
import { MockExamScreen } from '@/features/mock-exam/MockExamScreen';
import { MistakeNotebookScreen } from '@/features/mistakes/MistakeNotebookScreen';
import { CheatSheetScreen } from '@/features/cheat-sheet/CheatSheetScreen';
import { SettingsScreen } from '@/features/settings/SettingsScreen';
import { Dialog } from '@/components/ui/Overlay';
import { DocumentViewerScreen } from '@/features/documents/DocumentViewerScreen';
import { PersonalDocumentLibraryManager } from '@/features/documents/PersonalDocumentLibraryManager';
import {
  PersonalDocumentProvider,
  usePersonalDocuments,
} from '@/features/documents/PersonalDocumentContext';

const THEORY_QUESTIONS: Chapter4Question[] = CH4_VERIFIED_QUESTIONS;
const SQL_QUESTIONS: SqlDemoQuestion[] = ALL_VERIFIED_SQL_QUESTIONS;
const DEFAULT_STUDY_START_DATE = '2026-12-02';

const LEGACY_DEMO_REDIRECT: Record<string, string> = {
  'demo-ch4-closure': 'ch4-khang-p4-q1',
  'demo-ch4-keys': 'ch4-khang-p4-q2',
  'demo-ch4-minimal-cover': 'ch4-khang-p4-q4',
  'demo-ch4-chase': 'ch4-khang-p4-q6',
  'demo-ch4-mcq': 'ch4-khang-2021-2-q3',
};

const VALID_ROUTES: AppRoute[] = [
  'roadmap',
  'practice',
  'final-practice',
  'final-mock-exam',
  'sql',
  'sql-library',
  'sql-documents',
  'sql-mock-exam',
  'library',
  'mock-exam',
  'mistakes',
  'cheat-sheet',
  'settings',
];

function parseHashLocation(): { route: AppRoute; roadmapDayId: string | null } {
  if (typeof window === 'undefined') return { route: 'roadmap', roadmapDayId: null };
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [routePart, queryPart] = raw.split('?');
  const route = VALID_ROUTES.includes(routePart as AppRoute)
    ? (routePart as AppRoute)
    : 'roadmap';
  const params = new URLSearchParams(queryPart ?? '');
  return {
    route,
    roadmapDayId: params.get('roadmapDay'),
  };
}

function readRouteFromHash(): AppRoute {
  return parseHashLocation().route;
}

const mockExamRunner = new SqlLabClient();

function closeMockExamSandbox({ sessionId, deadlineAt }: SqlMockExamSession) {
  // The Runner also cleans up at the original deadline if the browser is offline.
  void mockExamRunner.closeMockExam(sessionId, { deadlineAt }).catch(() => {});
}

function PersonalDocumentGlobalDialog() {
  const { managerOpen, closeManagerDialog, managerTargetMaterialId, bundledByMaterialId } =
    usePersonalDocuments();
  const bundledCount = Object.keys(bundledByMaterialId).length;
  return (
    <Dialog
      open={managerOpen}
      onClose={closeManagerDialog}
      title="Kho tài liệu DB Studio"
      description={`${bundledCount}/${bundledCount} tài liệu gốc môn học được tích hợp sẵn để xem offline. Bạn cũng có thể nạp thêm tài liệu cá nhân bổ sung (chỉ lưu cục bộ trong IndexedDB).`}
      wide
    >
      <PersonalDocumentLibraryManager
        key={managerTargetMaterialId ?? 'all'}
        focusMaterialId={managerTargetMaterialId}
      />
    </Dialog>
  );
}

export function App() {
  const [isDocumentViewerHash, setIsDocumentViewerHash] = useState<boolean>(
    () => typeof window !== 'undefined' && window.location.hash.startsWith('#/document-viewer'),
  );
  const [route, setRoute] = useState<AppRoute>(() => readRouteFromHash());
  const [theme, setTheme] = useState<ThemeMode>(() => readInitialThemeSync());
  const [sidebarPref, setSidebarPref] = useState<'auto' | 'collapsed' | 'expanded'>('auto');
  const [isConstrainedViewport, setIsConstrainedViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 1280 : false,
  );
  const [focusMode, setFocusMode] = useState(false);
  const [examDates, setExamDates] = useState<ExamDatesConfig>(DEFAULT_EXAM_DATES);
  const [studyStartDate, setStudyStartDate] = useState<string>(DEFAULT_STUDY_START_DATE);
  const [practiceFilters, setPracticeFilters] = useState<PracticeFilterState>(() => {
    const init = parseHashLocation();
    const initScope = resolveRoadmapScopeById(init.roadmapDayId);
    if (initScope && initScope.track === 'gk2' && init.route === 'practice') {
      return { ...DEFAULT_PRACTICE_FILTERS, studyMode: 'all', topicId: 'all' };
    }
    return DEFAULT_PRACTICE_FILTERS;
  });
  const [activeRoadmapScope, setActiveRoadmapScope] = useState<RoadmapPracticeScope | null>(() => {
    const init = parseHashLocation();
    const scope = resolveRoadmapScopeById(init.roadmapDayId);
    return scope && scope.practiceMode === 'filtered_questions' && scope.targetRoute === init.route
      ? scope
      : null;
  });
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const [progressRestoreNotice, setProgressRestoreNotice] = useState<string | null>(null);
  const [activeTheoryId, setActiveTheoryId] = useState<string>(
    THEORY_QUESTIONS[0]?.id ?? '',
  );
  const [activeFinalTheoryId, setActiveFinalTheoryId] = useState<string>(
    FINAL_THEORY_VERIFIED_QUESTIONS[0]?.id ?? '',
  );
  const [finalMockExamSessions, setFinalMockExamSessions] = useState<FinalMockExamSession[]>([]);
  const [finalMockExamSaveStatuses, setFinalMockExamSaveStatuses] = useState<Record<string, FinalMockExamSaveStatus>>({});
  const [finalMockExamSaveErrors, setFinalMockExamSaveErrors] = useState<Record<string, string | null>>({});
  const [finalMockExamReady, setFinalMockExamReady] = useState(false);
  const finalMockExamCurrent = useRef<FinalMockExamSession[]>([]);
  const finalMockExamResetting = useRef(false);
  const finalMockExamController = useRef<ReturnType<typeof createFinalMockExamPersistenceController> | null>(null);
  if (!finalMockExamController.current) {
    finalMockExamController.current = createFinalMockExamPersistenceController({
      getCurrentSessions: () => finalMockExamCurrent.current,
      setCurrentSessions: (sessions) => {
        finalMockExamCurrent.current = sessions;
        setFinalMockExamSessions(sessions);
      },
      onSaveStatus: (sessionId, status, errorMsg) => {
        setFinalMockExamSaveStatuses((current) => ({ ...current, [sessionId]: status }));
        setFinalMockExamSaveErrors((current) => ({ ...current, [sessionId]: errorMsg }));
      },
      onMistakesUpdated: (updatedMistakes) => {
        setMistakeRecords((prev) => {
          const next = { ...prev };
          for (const rec of updatedMistakes) {
            next[rec.questionId] = rec;
          }
          return next;
        });
      },
      onMistakesReplaced: (all) => setMistakeRecords(all),
      saveAtomic: saveFinalMockExamSessionAtomic,
      loadAllMistakes: getAllMistakeRecords,
      questionsById: ALL_FINAL_THEORY_INCLUDING_ARCHIVE_BY_ID,
    });
  }
  const [activeSqlId, setActiveSqlId] = useState<string>(SQL_QUESTIONS[0]?.id ?? '');
  const [activeSqlPatternId, setActiveSqlPatternId] = useState<string | undefined>(() => {
    try { return window.sessionStorage.getItem('dbstudio.sqlPatternId') ?? undefined; } catch { return undefined; }
  });
  const [activeArticleId, setActiveArticleId] = useState<string>(
    KNOWLEDGE_ARTICLES[0]?.id ?? '',
  );
  const [returnToPracticeFromLibrary, setReturnToPracticeFromLibrary] = useState(false);
  const [cheatColumns, setCheatColumns] = useState<1 | 2>(2);
  const [theoryDrafts, setTheoryDrafts] = useState<Record<string, QuestionDraft>>({});
  const [sqlDrafts, setSqlDrafts] = useState<Record<string, SqlDraft>>({});
  const [mistakeRecords, setMistakeRecords] = useState<Record<string, MistakeRecord>>({});
  const [mockExamSessions, setMockExamSessions] = useState<MockExamSession[]>([]);
  const [sqlMockExamSessions, setSqlMockExamSessions] = useState<SqlMockExamSession[]>([]);
  const [sqlExamGradingResults, setSqlExamGradingResults] = useState<ExamGradingResult[]>([]);
  const [sqlMockExamSaveStatuses, setSqlMockExamSaveStatuses] = useState<Record<string, SqlMockExamSaveStatus>>({});
  const [sqlMockExamReady, setSqlMockExamReady] = useState(false);
  const sqlMockExamCurrent = useRef<SqlMockExamSession[]>([]);
  const sqlMockExamRevisions = useRef(new Map<string, number>());
  const sqlMockExamWriteQueue = useRef(Promise.resolve());
  const sqlMockExamResetting = useRef(false);
  const [lessonProgress, setLessonProgress] = useState<Record<string, LessonProgressRecord>>({});
  const [sqlRunnerStatus, setSqlRunnerStatus] = useState<SqlRunnerConnectionState>('checking');

  const activeInProgressExam = useMemo(
    () => mockExamSessions.find((s) => s.status === 'in_progress') ?? null,
    [mockExamSessions],
  );
  const activeSqlMockExam = useMemo(
    () => sqlMockExamSessions.find((session) =>
      session.status === 'active' && getSqlMockExamAssistance(session, SQL_EXAM_SETS) !== 'open_book') ?? null,
    [sqlMockExamSessions],
  );
  const activeFinalMockExam = useMemo(
    () => finalMockExamSessions.find((s) => s.status === 'in_progress') ?? null,
    [finalMockExamSessions],
  );
  const lockedRoute: AppRoute | null = activeInProgressExam
    ? 'mock-exam'
    : activeFinalMockExam
      ? 'final-mock-exam'
      : activeSqlMockExam
        ? 'sql-mock-exam'
        : null;
  const isExamLocked = lockedRoute !== null;

  const persistFinalMockExamSession = useCallback((session: FinalMockExamSession) => {
    void finalMockExamController.current?.enqueue(session);
  }, []);

  const handleStartFinalMockExamSession = useCallback((session: FinalMockExamSession): boolean => {
    if (!finalMockExamReady || finalMockExamResetting.current) return false;
    if (finalMockExamCurrent.current.some((item) => item.status === 'in_progress' || item.sessionId === session.sessionId)) {
      return false;
    }
    const next: FinalMockExamSession = { ...session, revision: 1 };
    finalMockExamCurrent.current = [next, ...finalMockExamCurrent.current];
    setFinalMockExamSessions(finalMockExamCurrent.current);
    persistFinalMockExamSession(next);
    return true;
  }, [finalMockExamReady, persistFinalMockExamSession]);

  const handleUpdateFinalMockExamSession = useCallback((sessionId: string, action: FinalMockExamAction) => {
    if (finalMockExamResetting.current) return;
    const sessions = finalMockExamCurrent.current;
    const current = sessions.find((item) => item.sessionId === sessionId);
    if (!current) return;
    const updated = applyFinalMockExamAction(current, action, ALL_FINAL_THEORY_INCLUDING_ARCHIVE_BY_ID);
    if (updated === current) return;
    const next: FinalMockExamSession = { ...updated, revision: (current.revision ?? 0) + 1 };
    finalMockExamCurrent.current = sessions.map((item) => (item === current ? next : item));
    setFinalMockExamSessions(finalMockExamCurrent.current);
    persistFinalMockExamSession(next);
  }, [persistFinalMockExamSession]);

  const handleRetryFinalMockExamSave = useCallback((sessionId: string) => {
    if (finalMockExamResetting.current) return;
    void finalMockExamController.current?.retry(sessionId);
  }, []);

  useEffect(() => {
    if (!finalMockExamReady) return;
    return observeClosedFinalMockExamSessions((closedSessions) => {
      if (finalMockExamResetting.current) return;
      const active = finalMockExamCurrent.current.find((session) => session.status === 'in_progress');
      const closed = active && closedSessions.find((session) => session.sessionId === active.sessionId);
      if (!closed) return;
      finalMockExamController.current?.setPersistedRevision(closed.sessionId, closed.revision ?? 0);
      finalMockExamCurrent.current = finalMockExamCurrent.current.map((session) => (session === active ? closed : session));
      setFinalMockExamSessions(finalMockExamCurrent.current);
      setFinalMockExamSaveStatuses((statuses) => ({ ...statuses, [closed.sessionId]: 'saved' }));
      setFinalMockExamSaveErrors((errors) => ({ ...errors, [closed.sessionId]: null }));
    });
  }, [finalMockExamReady]);

  useEffect(() => {
    const expireDueFinalSessions = () => {
      for (const session of finalMockExamCurrent.current) {
        if (session.status === 'in_progress') {
          handleUpdateFinalMockExamSession(session.sessionId, { type: 'expire' });
        }
      }
    };
    const interval = window.setInterval(expireDueFinalSessions, 1000);
    return () => window.clearInterval(interval);
  }, [handleUpdateFinalMockExamSession]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    const onResize = () => {
      setIsConstrainedViewport(window.innerWidth <= 1280);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (isExamLocked && !isDocumentViewerHash) {
      if (route !== lockedRoute) {
        setRoute(lockedRoute!);
        setFocusMode(false);
      }
      if (window.location.hash !== `#/${lockedRoute}`) {
        window.location.hash = `#/${lockedRoute}`;
      }
    }
  }, [isExamLocked, isDocumentViewerHash, lockedRoute, route]);

  const persistSqlMockExamSession = useCallback((session: SqlMockExamSession) => {
    const { sessionId } = session;
    const setStatus = (status: SqlMockExamSaveStatus) => {
      setSqlMockExamSaveStatuses((current) => ({ ...current, [sessionId]: status }));
    };
    const isLatest = () => sqlMockExamCurrent.current.find((item) => item.sessionId === sessionId) === session;
    setStatus('saving');
    sqlMockExamWriteQueue.current = sqlMockExamWriteQueue.current.then(async () => {
      if (!isLatest()) return;
      try {
        const lastSaved = sqlMockExamRevisions.current.get(sessionId) ?? null;
        if (lastSaved !== session.revision) {
          await saveSqlMockExamSession(session, lastSaved);
          sqlMockExamRevisions.current.set(sessionId, session.revision ?? 0);
        }
        if (isLatest()) setStatus('saved');
      } catch {
        if (isLatest()) setStatus('error');
      }
    });
  }, []);

  const handleStartSqlMockExamSession = useCallback((session: SqlMockExamSession): boolean => {
    if (!sqlMockExamReady || sqlMockExamResetting.current) return false;
    if (sqlMockExamCurrent.current.some((item) => item.status === 'active' || item.sessionId === session.sessionId)) return false;
    const next = { ...session, revision: 1 };
    sqlMockExamCurrent.current = [next, ...sqlMockExamCurrent.current];
    setSqlMockExamSessions(sqlMockExamCurrent.current);
    persistSqlMockExamSession(next);
    return true;
  }, [persistSqlMockExamSession, sqlMockExamReady]);

  const handleUpdateSqlMockExamSession = useCallback((sessionId: string, action: SqlMockExamAction) => {
    if (sqlMockExamResetting.current) return;
    const sessions = sqlMockExamCurrent.current;
    const current = sessions.find((item) => item.sessionId === sessionId);
    if (!current) return;
    const updated = applySqlMockExamAction(current, action);
    if (updated === current) return;
    const next = { ...updated, revision: (current.revision ?? 0) + 1 };
    sqlMockExamCurrent.current = sessions.map((item) => item === current ? next : item);
    setSqlMockExamSessions(sqlMockExamCurrent.current);
    persistSqlMockExamSession(next);
    if (current.status === 'active' && next.status !== 'active') closeMockExamSandbox(next);
  }, [persistSqlMockExamSession]);

  const getCurrentSqlMockExamSession = useCallback((id: string) => {
    if (sqlMockExamResetting.current) return;
    return sqlMockExamCurrent.current.find((session) => session.sessionId === id);
  }, []);

  useEffect(() => {
    if (!sqlMockExamReady) return;
    return observeClosedSqlMockExamSessions((closedSessions) => {
      if (sqlMockExamResetting.current) return;
      const active = sqlMockExamCurrent.current.find((session) => session.status === 'active');
      const closed = active && closedSessions.find((session) => session.sessionId === active.sessionId);
      if (!closed) return;
      sqlMockExamRevisions.current.set(closed.sessionId, closed.revision ?? 0);
      sqlMockExamCurrent.current = sqlMockExamCurrent.current.map((session) => session === active ? closed : session);
      setSqlMockExamSessions(sqlMockExamCurrent.current);
      setSqlMockExamSaveStatuses((statuses) => ({ ...statuses, [closed.sessionId]: 'saved' }));
      closeMockExamSandbox(closed);
    });
  }, [sqlMockExamReady]);

  const handleRetrySqlMockExamSave = useCallback((sessionId: string) => {
    if (sqlMockExamResetting.current) return;
    const current = sqlMockExamCurrent.current.find((item) => item.sessionId === sessionId);
    if (current) persistSqlMockExamSession(current);
  }, [persistSqlMockExamSession]);

  useEffect(() => {
    const expireDueSessions = () => {
      for (const session of sqlMockExamCurrent.current) {
        if (session.status === 'active') handleUpdateSqlMockExamSession(session.sessionId, { type: 'expire' });
      }
    };
    const interval = window.setInterval(expireDueSessions, 1000);
    return () => window.clearInterval(interval);
  }, [handleUpdateSqlMockExamSession]);

  useEffect(() => observeSqlExamGradingResults(setSqlExamGradingResults), []);
  useEffect(() => observeMistakeRecords(setMistakeRecords), []);

  useEffect(() => {
    const onHashChange = () => {
      const viewerHash = window.location.hash.startsWith('#/document-viewer');
      setIsDocumentViewerHash(viewerHash);
      if (viewerHash) return;
      const next = readRouteFromHash();
      if (isExamLocked && next !== lockedRoute) {
        setRoute(lockedRoute!);
        window.location.hash = `#/${lockedRoute}`;
        return;
      }
      const parsed = parseHashLocation();
      const nextScope = resolveRoadmapScopeById(parsed.roadmapDayId);
      setActiveRoadmapScope(
        nextScope && nextScope.practiceMode === 'filtered_questions' && nextScope.targetRoute === next
          ? nextScope
          : null,
      );
      setRoute(next);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [isExamLocked, lockedRoute]);

  useEffect(() => {
    const unsubscribe = subscribeLocalDbMutations(() => {
      scheduleProgressMirror();
    });
    const unsubscribeLayout = subscribeLayoutPreferences(() => {
      scheduleProgressMirror();
    });
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        void flushProgressMirrorNow({ keepalive: true });
      }
    };
    const handlePageHide = () => {
      void flushProgressMirrorNow({ keepalive: true });
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      unsubscribe();
      unsubscribeLayout();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      const syncResult = await syncProgressOnStartup();
      if (!active) return;
      if (syncResult.restoredFromDisk) {
        setProgressRestoreNotice(
          syncResult.status.message ??
            `Đã tự động khôi phục ${syncResult.recordsImported} bản ghi tiến trình học tập từ thư mục người dùng cục bộ.`,
        );
      } else if (syncResult.status.mode === 'error') {
        setProgressRestoreNotice(
          syncResult.status.message ??
            'Cảnh báo: Không thể đồng bộ tiến trình với thư mục người dùng trên ổ đĩa.',
        );
      }
      const [
        savedTheme,
        savedDates,
        savedStartDate,
        savedTheoryId,
        savedFinalTheoryId,
        savedSqlId,
        savedSidebar,
        savedCols,
        loadedTheoryDrafts,
        loadedSqlDrafts,
        loadedMistakes,
        loadedExamSessions,
        loadedSqlMockExamSessions,
        loadedSqlExamGradingResults,
        loadedFinalMockExamSessions,
        loadedLessonProgress,
      ] = await Promise.all([
        getPreference<ThemeMode>('theme', readInitialThemeSync()),
        getPreference<ExamDatesConfig>('examDates', DEFAULT_EXAM_DATES),
        getPreference<string>('studyStartDate', DEFAULT_STUDY_START_DATE),
        getPreference<string>('activeTheoryId', THEORY_QUESTIONS[0]?.id ?? ''),
        getPreference<string>('activeFinalTheoryId', FINAL_THEORY_VERIFIED_QUESTIONS[0]?.id ?? ''),
        getPreference<string>('activeSqlId', SQL_QUESTIONS[0]?.id ?? ''),
        getPreference<'auto' | 'collapsed' | 'expanded'>('sidebarPref', 'auto'),
        getPreference<1 | 2>('cheatColumns', 2),
        getAllTheoryDrafts(),
        getAllSqlDrafts(),
        getAllMistakeRecords(),
        getAllMockExamSessions(),
        getAllSqlMockExamSessions(),
        getAllSqlExamGradingResults(),
        getAllFinalMockExamSessions(),
        getAllLessonProgress(),
      ]);

      if (!active) return;
      const normalizedSavedTheme = normalizeThemeMode(savedTheme);
      setTheme(normalizedSavedTheme);
      if ((savedTheme as unknown) === 'obsidian') {
        void setPreference('theme', normalizedSavedTheme);
      }
      setExamDates(savedDates);
      setStudyStartDate(savedStartDate);
      const initParsed = parseHashLocation();
      const initScope = resolveRoadmapScopeById(initParsed.roadmapDayId);
      const validInitScope =
        initScope && initScope.practiceMode === 'filtered_questions' && initScope.targetRoute === initParsed.route
          ? initScope
          : null;

      if (validInitScope?.track === 'gk2') {
        const chosen = validInitScope.questionIds.includes(savedTheoryId)
          ? savedTheoryId
          : validInitScope.questionIds[0];
        if (chosen) setActiveTheoryId(chosen);
        setPracticeFilters({ ...DEFAULT_PRACTICE_FILTERS, studyMode: 'all', topicId: 'all' });
      } else if (CH4_BY_ID[savedTheoryId]) {
        setActiveTheoryId(savedTheoryId);
        const col = findCollectionForQuestion(savedTheoryId);
        setPracticeFilters((prev) => ({
          ...prev,
          studyMode: col === 'synthetic' ? 'synthetic' : col === 'all' ? 'all' : 'by_exam',
          collectionId: col,
        }));
      }
      if (validInitScope?.track === 'final_theory') {
        const chosen = validInitScope.questionIds.includes(savedFinalTheoryId)
          ? savedFinalTheoryId
          : validInitScope.questionIds[0];
        if (chosen) setActiveFinalTheoryId(chosen);
      } else {
        const resolvedFinalId = resolveLegacyFinalQuestionId(savedFinalTheoryId);
        if (FINAL_THEORY_BY_ID[resolvedFinalId]) {
          setActiveFinalTheoryId(resolvedFinalId);
          if (resolvedFinalId !== savedFinalTheoryId) {
            void setPreference('activeFinalTheoryId', resolvedFinalId);
          }
        }
      }
      if (validInitScope?.track === 'sql_lab') {
        const chosen = validInitScope.questionIds.includes(savedSqlId)
          ? savedSqlId
          : validInitScope.questionIds[0];
        if (chosen) setActiveSqlId(chosen);
      } else if (SQL_QUESTIONS.some((q) => q.id === savedSqlId)) {
        setActiveSqlId(savedSqlId);
      }
      setSidebarPref(savedSidebar);
      setCheatColumns(savedCols);
      setTheoryDrafts(loadedTheoryDrafts);
      setSqlDrafts(loadedSqlDrafts);
      setMistakeRecords(loadedMistakes);
      setMockExamSessions(loadedExamSessions);
      sqlMockExamCurrent.current = loadedSqlMockExamSessions;
      sqlMockExamRevisions.current = new Map(loadedSqlMockExamSessions.map(
        (session) => [session.sessionId, session.revision ?? 0],
      ));
      setSqlMockExamSaveStatuses(Object.fromEntries(loadedSqlMockExamSessions.map(
        ({ sessionId }) => [sessionId, 'saved' as const],
      )));
      setSqlMockExamSessions(loadedSqlMockExamSessions);
      setSqlExamGradingResults(loadedSqlExamGradingResults);
      for (const session of loadedSqlMockExamSessions) {
        if (session.status === 'active') handleUpdateSqlMockExamSession(session.sessionId, { type: 'expire' });
      }
      setSqlMockExamReady(true);
      finalMockExamCurrent.current = loadedFinalMockExamSessions;
      finalMockExamController.current?.hydrate(loadedFinalMockExamSessions);
      setFinalMockExamSaveStatuses(Object.fromEntries(loadedFinalMockExamSessions.map(
        ({ sessionId }) => [sessionId, 'saved' as const],
      )));
      setFinalMockExamSessions(loadedFinalMockExamSessions);
      for (const session of loadedFinalMockExamSessions) {
        if (session.status === 'in_progress') {
          handleUpdateFinalMockExamSession(session.sessionId, { type: 'expire' });
        }
      }
      setFinalMockExamReady(true);
      setLessonProgress(loadedLessonProgress);
    })();
    return () => {
      active = false;
    };
  }, [handleUpdateSqlMockExamSession, handleUpdateFinalMockExamSession]);

  const navigate = useCallback(
    (nextRoute: AppRoute) => {
      if (nextRoute !== 'sql-library') setActiveSqlPatternId(undefined);
      if (isExamLocked && nextRoute !== lockedRoute) {
        setRoute(lockedRoute!);
        window.location.hash = `#/${lockedRoute}`;
        return;
      }
      setActiveRoadmapScope(null);
      setRoute(nextRoute);
      if (nextRoute !== 'practice' && nextRoute !== 'sql' && nextRoute !== 'final-practice') {
        setFocusMode(false);
      }
      if (nextRoute !== 'library') {
        setReturnToPracticeFromLibrary(false);
      }
      window.location.hash = `#/${nextRoute}`;
    },
    [isExamLocked, lockedRoute],
  );

  const handleSetTheme = useCallback((nextTheme: ThemeMode) => {
    setTheme(nextTheme);
    void setPreference('theme', nextTheme);
  }, []);

  const handleToggleTheme = useCallback(() => {
    handleSetTheme(theme === 'ivory' ? 'ivory-dark' : 'ivory');
  }, [theme, handleSetTheme]);

  const sidebarCollapsed =
    sidebarPref === 'collapsed'
      ? true
      : sidebarPref === 'expanded'
        ? false
        : isConstrainedViewport;

  const handleToggleSidebar = useCallback(() => {
    const nextPref = sidebarCollapsed ? 'expanded' : 'collapsed';
    setSidebarPref(nextPref);
    void setPreference('sidebarPref', nextPref);
  }, [sidebarCollapsed]);

  const handleUpdateExamDates = useCallback((nextDates: ExamDatesConfig) => {
    setExamDates(nextDates);
    void setPreference('examDates', nextDates);
  }, []);

  const handleUpdateStudyStartDate = useCallback((nextStart: string) => {
    setStudyStartDate(nextStart);
    void setPreference('studyStartDate', nextStart);
  }, []);

  const handleSelectTheoryQuestion = useCallback((id: string) => {
    setActiveTheoryId(id);
    void setPreference('activeTheoryId', id);
  }, []);

  const handleSelectFinalTheoryQuestion = useCallback((id: string) => {
    setActiveFinalTheoryId(id);
    void setPreference('activeFinalTheoryId', id);
  }, []);

  const handleSelectSqlQuestion = useCallback((id: string) => {
    setActiveSqlId(id);
    void setPreference('activeSqlId', id);
  }, []);

  const clearRoadmapScope = useCallback(() => {
    setActiveRoadmapScope(null);
    if (typeof window !== 'undefined' && window.location.hash.includes('roadmapDay=')) {
      window.location.hash = `#/${route}`;
    }
  }, [route]);

  const handleOpenRoadmapDay = useCallback(
    (scopeId: string, preferredQuestionId?: string) => {
      const scope = resolveRoadmapScopeById(scopeId);
      if (!scope) return;
      if (isExamLocked && scope.targetRoute !== lockedRoute) {
        setRoute(lockedRoute!);
        window.location.hash = `#/${lockedRoute}`;
        return;
      }
      if (scope.practiceMode !== 'filtered_questions') {
        setActiveRoadmapScope(null);
        navigate(scope.targetRoute);
        return;
      }

      const targetQid =
        preferredQuestionId && scope.questionIds.includes(preferredQuestionId)
          ? preferredQuestionId
          : scope.questionIds[0];

      setActiveRoadmapScope(scope);
      if (scope.track === 'gk2') {
        setPracticeFilters({ ...DEFAULT_PRACTICE_FILTERS, studyMode: 'all', topicId: 'all' });
        if (targetQid) handleSelectTheoryQuestion(targetQid);
      } else if (scope.track === 'final_theory') {
        if (targetQid) handleSelectFinalTheoryQuestion(targetQid);
      } else if (scope.track === 'sql_lab') {
        if (targetQid) handleSelectSqlQuestion(targetQid);
      }

      setRoute(scope.targetRoute);
      setReturnToPracticeFromLibrary(false);
      window.location.hash = `#/${scope.targetRoute}?roadmapDay=${encodeURIComponent(scope.scopeId)}`;
    },
    [
      handleSelectFinalTheoryQuestion,
      handleSelectSqlQuestion,
      handleSelectTheoryQuestion,
      isExamLocked,
      lockedRoute,
      navigate,
    ],
  );

  const handleOpenSqlPattern = useCallback((patternId: string) => {
    try { window.sessionStorage.setItem('dbstudio.sqlPatternId', patternId); } catch { /* The in-memory state still selects the lesson. */ }
    setActiveSqlPatternId(patternId);
    navigate('sql-library');
  }, [navigate]);

  const handleUpdateTheoryDraft = useCallback((draft: QuestionDraft) => {
    setTheoryDrafts((prev) => {
      const next: Record<string, QuestionDraft> = {
        ...prev,
        [draft.questionId]: draft,
      };
      // Invalidate any dependent question (e.g., Q3.3 when Q3.2 changes)
      for (const q of THEORY_QUESTIONS) {
        if (
          q.type === 'worked_solution' &&
          q.context?.dependsOnQuestionId === draft.questionId &&
          prev[q.id]
        ) {
          const invalidated = invalidateDependentDraft(prev[q.id], draft.answerInput);
          if (invalidated) {
            next[q.id] = invalidated;
            void saveTheoryDraft(invalidated);
          }
        }
      }
      return next;
    });
    void saveTheoryDraft(draft);
  }, []);

  const handleGradedAttempt = useCallback(
    (question: Chapter4Question, draft: QuestionDraft, result: DemoGradeResult) => {
      // Never record syntax errors (`invalid_input`), ungraded, or pure manual review in Mistake Notebook
      if (result.status === 'incorrect') {
        setMistakeRecords((prev) => {
          const nextRec = recordMistakeAttempt(
            prev[question.id],
            question,
            draft.answerInput,
            result.message,
            'practice',
          );
          void saveMistakeRecord(nextRec);
          return { ...prev, [question.id]: nextRec };
        });
      } else if (result.status === 'correct' || result.status === 'partial') {
        setMistakeRecords((prev) => {
          const existing = prev[question.id];
          if (!existing) return prev;
          const updated = markMistakePracticedCorrect(existing);
          void saveMistakeRecord(updated);
          return { ...prev, [question.id]: updated };
        });
      }
    },
    [],
  );

  const handleAddMistakeFromExam = useCallback(
    (question: Chapter4Question, answer: string, feedback: string, sessionId?: string) => {
      setMistakeRecords((prev) => {
        const nextRec = recordMistakeAttempt(
          prev[question.id],
          question,
          answer,
          feedback,
          'mock_exam',
          Date.now(),
          sessionId
            ? { sessionId, attemptKey: `gk2-mock:${sessionId}:${question.id}` }
            : undefined,
        );
        if (nextRec === prev[question.id]) return prev;
        void saveMistakeRecord(nextRec);
        return { ...prev, [question.id]: nextRec };
      });
    },
    [],
  );

  const handleGradedFinalAttempt = useCallback(
    (question: FinalTheoryQuestion, submittedAnswer: string, res: DemoGradeResult) => {
      if (res.status === 'incorrect') {
        setMistakeRecords((prev) => {
          const nextRec = recordUnifiedMistakeAttempt({
            existing: prev[question.id],
            question,
            examTrack: 'final_theory',
            submittedAnswer,
            gradingFeedback: res.message,
            context: 'practice',
          });
          void saveMistakeRecord(nextRec);
          return { ...prev, [question.id]: nextRec };
        });
      } else if (res.status === 'correct') {
        setMistakeRecords((prev) => {
          const existing = prev[question.id];
          if (!existing) return prev;
          const updated = markMistakePracticedCorrect(existing);
          void saveMistakeRecord(updated);
          return { ...prev, [question.id]: updated };
        });
      }
    },
    [],
  );

  const handleGradedSqlAttempt = useCallback(
    (question: SqlDemoQuestion, submittedSql: string, response: GradeSqlResponse) => {
      if (response.passed) {
        setMistakeRecords((prev) => {
          const existing = prev[question.id];
          if (!existing) return prev;
          const updated = markMistakePracticedCorrect(existing);
          void saveMistakeRecord(updated);
          return { ...prev, [question.id]: updated };
        });
        return;
      }
      const category = classifySqlMistakeCategory(response);
      if (!category) return;
      setMistakeRecords((prev) => {
        const nextRec = recordUnifiedMistakeAttempt({
          existing: prev[question.id],
          question,
          examTrack: 'sql_lab',
          submittedAnswer: submittedSql,
          gradingFeedback: response.summaryMessage || 'Chưa đạt yêu cầu kiểm thử SQL.',
          context: 'practice',
          sqlErrorCategory: category,
        });
        void saveMistakeRecord(nextRec);
        return { ...prev, [question.id]: nextRec };
      });
    },
    [],
  );

  const handleUpdateMistake = useCallback((record: MistakeRecord) => {
    setMistakeRecords((prev) => ({ ...prev, [record.questionId]: record }));
    void saveMistakeRecord(record);
  }, []);

  const handleSaveMockExamSession = useCallback((session: MockExamSession) => {
    setMockExamSessions((prev) => {
      const idx = prev.findIndex((s) => s.sessionId === session.sessionId);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = session;
        return copy;
      }
      return [session, ...prev];
    });
    void saveMockExamSession(session);
  }, []);

  const handleToggleMarkLessonRead = useCallback((articleId: string) => {
    setLessonProgress((prev) => {
      const cur = prev[articleId];
      const now = Date.now();
      const nextRec: LessonProgressRecord = cur?.markedReadAt
        ? { articleId, openedAt: cur.openedAt, markedReadAt: undefined, markedReadUpdatedAt: now }
        : { articleId, openedAt: cur?.openedAt ?? now, markedReadAt: now, markedReadUpdatedAt: now };
      void saveLessonProgress(nextRec);
      return { ...prev, [articleId]: nextRec };
    });
  }, []);

  const handleUpdateSqlDraft = useCallback((draft: SqlDraft) => {
    setSqlDrafts((prev) => ({ ...prev, [draft.questionId]: draft }));
    void saveSqlDraft(draft);
  }, []);

  const handleOpenQuestionFromAnywhere = useCallback(
    (questionId: string) => {
      if (isExamLocked) {
        navigate('mock-exam');
        return;
      }
      const resolvedId = resolveLegacyFinalQuestionId(LEGACY_DEMO_REDIRECT[questionId] ?? questionId);
      if (FINAL_THEORY_BY_ID[resolvedId]) {
        handleSelectFinalTheoryQuestion(resolvedId);
        navigate('final-practice');
        return;
      }
      if (SQL_QUESTIONS.some((q) => q.id === resolvedId)) {
        handleSelectSqlQuestion(resolvedId);
        navigate('sql');
        return;
      }
      if (CH4_BY_ID[resolvedId]) {
        // Switch filter pool to include the target question if current filter excludes it
        setPracticeFilters((prev) => {
          const currentMatches = filterPracticeQuestions(
            THEORY_QUESTIONS,
            prev,
            theoryDrafts,
            mistakeRecords,
          );
          if (currentMatches.some((q) => q.id === resolvedId)) return prev;
          return {
            ...DEFAULT_PRACTICE_FILTERS,
            studyMode: 'all',
            collectionId: 'all',
          };
        });
        handleSelectTheoryQuestion(resolvedId);
      }
      navigate('practice');
    },
    [handleSelectFinalTheoryQuestion, handleSelectSqlQuestion, handleSelectTheoryQuestion, isExamLocked, navigate, theoryDrafts, mistakeRecords],
  );

  const handleOpenFullLesson = useCallback(
    (articleId: string) => {
      if (isExamLocked) {
        navigate('mock-exam');
        return;
      }
      setActiveArticleId(articleId);
      setReturnToPracticeFromLibrary(true);
      setRoute('library');
      setFocusMode(false);
      window.location.hash = '#/library';
    },
    [isExamLocked, navigate],
  );

  const handleOpenLessonFromAnywhere = useCallback(
    (articleId: string) => {
      if (isExamLocked) {
        navigate('mock-exam');
        return;
      }
      setActiveArticleId(articleId);
      setReturnToPracticeFromLibrary(false);
      setRoute('library');
      setFocusMode(false);
      window.location.hash = '#/library';
    },
    [isExamLocked, navigate],
  );

  const handleChangeCheatColumns = useCallback((cols: 1 | 2) => {
    setCheatColumns(cols);
    void setPreference('cheatColumns', cols);
  }, []);

  const handleResetAllData = useCallback(async () => {
    sqlMockExamResetting.current = true;
    try {
      await sqlMockExamWriteQueue.current;
      await resetAllLocalData();
      await flushProgressMirrorNow({ force: true, allowEmptyOverwrite: true });
      for (const session of sqlMockExamCurrent.current) {
        if (session.status === 'active') closeMockExamSandbox(session);
      }
      sqlMockExamCurrent.current = [];
      sqlMockExamRevisions.current.clear();
      setSqlMockExamSaveStatuses({});
      setSqlMockExamSessions([]);
      setSqlExamGradingResults([]);
    } finally {
      sqlMockExamResetting.current = false;
    }
    setTheme('ivory');
    setExamDates(DEFAULT_EXAM_DATES);
    setStudyStartDate(DEFAULT_STUDY_START_DATE);
    setTheoryDrafts({});
    setSqlDrafts({});
    setMistakeRecords({});
    setMockExamSessions([]);
    finalMockExamResetting.current = true;
    try {
      await finalMockExamController.current?.clear();
      finalMockExamCurrent.current = [];
      setFinalMockExamSaveStatuses({});
      setFinalMockExamSaveErrors({});
      setFinalMockExamSessions([]);
    } finally {
      finalMockExamResetting.current = false;
    }
    setLessonProgress({});
    setActiveRoadmapScope(null);
    setPracticeFilters(DEFAULT_PRACTICE_FILTERS);
    setActiveTheoryId(THEORY_QUESTIONS[0]?.id ?? '');
    setActiveFinalTheoryId(FINAL_THEORY_VERIFIED_QUESTIONS[0]?.id ?? '');
    setActiveSqlId(SQL_QUESTIONS[0]?.id ?? '');
  }, []);

  const availableTopics = useMemo(
    () =>
      Array.from(new Set(THEORY_QUESTIONS.flatMap((q) => q.topicIds))).sort(),
    [],
  );

  const gk2ScopeQuestionIds =
    activeRoadmapScope?.track === 'gk2' ? activeRoadmapScope.questionIds : null;

  const filteredTheoryQuestions = useMemo(
    () =>
      filterPracticeQuestions(
        THEORY_QUESTIONS,
        practiceFilters,
        theoryDrafts,
        mistakeRecords,
        gk2ScopeQuestionIds,
      ),
    [practiceFilters, theoryDrafts, mistakeRecords, gk2ScopeQuestionIds],
  );

  const handleChangeFilters = useCallback(
    (nextFilters: PracticeFilterState) => {
      const switchedMajorMode =
        Boolean(gk2ScopeQuestionIds) &&
        (nextFilters.studyMode !== practiceFilters.studyMode ||
          nextFilters.collectionId !== practiceFilters.collectionId ||
          nextFilters.topicId !== practiceFilters.topicId);
      const effectiveScopeIds = switchedMajorMode ? null : gk2ScopeQuestionIds;
      if (switchedMajorMode) {
        setActiveRoadmapScope(null);
        if (typeof window !== 'undefined' && window.location.hash.includes('roadmapDay=')) {
          window.location.hash = `#/${route}`;
        }
      }
      setPracticeFilters(nextFilters);
      const nextList = filterPracticeQuestions(
        THEORY_QUESTIONS,
        nextFilters,
        theoryDrafts,
        mistakeRecords,
        effectiveScopeIds,
      );
      if (nextList.length > 0 && !nextList.some((q) => q.id === activeTheoryId)) {
        handleSelectTheoryQuestion(nextList[0].id);
      }
    },
    [
      activeTheoryId,
      gk2ScopeQuestionIds,
      handleSelectTheoryQuestion,
      mistakeRecords,
      practiceFilters.collectionId,
      practiceFilters.studyMode,
      practiceFilters.topicId,
      route,
      theoryDrafts,
    ],
  );

  const statusBadge = useMemo(() => {
    if (isExamLocked) {
      return { label: 'Đang thi thử · Đã khóa điều hướng', tone: 'warning' as const };
    }
    switch (route) {
      case 'practice':
        return { label: `Ngân hàng GK2 · ${CH4_VERIFIED_QUESTIONS.length} câu xác minh`, tone: 'info' as const };
      case 'final-practice':
        return { label: `CK Lý thuyết · ${FINAL_THEORY_VERIFIED_QUESTIONS.length} câu xác minh`, tone: 'info' as const };
      case 'final-mock-exam':
        return { label: 'Thi thử CK Lý thuyết · Offline IndexedDB', tone: 'info' as const };
      case 'mock-exam':
        return { label: 'Thi thử GK2 · Offline IndexedDB', tone: 'info' as const };
      case 'library':
        return { label: `Thư viện Kiến thức · ${ALL_KNOWLEDGE_ARTICLES.length} bài (Ch.1–6)`, tone: 'info' as const };
      case 'mistakes':
        return { label: 'Sổ tay lỗi sai · Tự động lưu', tone: 'info' as const };
      case 'roadmap':
        return { label: 'Lộ trình 30 ngày · GK2 · SQL Lab · CK Lý thuyết', tone: 'success' as const };
      case 'sql':
        if (sqlRunnerStatus === 'online') {
          return { label: 'SQL Lab · Local MySQL Sandbox', tone: 'success' as const };
        }
        if (sqlRunnerStatus === 'mysql_unavailable') {
          return { label: 'SQL Lab · MySQL chưa sẵn sàng', tone: 'error' as const };
        }
        if (sqlRunnerStatus === 'runtime_error') {
          return { label: 'SQL Lab · Lỗi cấu hình/danh tính runtime', tone: 'error' as const };
        }
        return { label: 'SQL Lab · Backend offline (GK2 vẫn hoạt động)', tone: 'warning' as const };
      case 'sql-library':
        return { label: `Thư viện SQL · ${SQL_PATTERNS.length} bài học`, tone: 'info' as const };
      case 'sql-documents':
        return { label: 'Tài liệu SQL · Xem trước và in A4', tone: 'info' as const };
      case 'sql-mock-exam':
        return { label: 'Thi thử SQL · Phiên làm bài được lưu riêng', tone: 'info' as const };
      case 'cheat-sheet':
        return { label: 'SQL Cheat Sheet · CK Lab (MySQL 8.4)', tone: 'neutral' as const };
      case 'settings':
        return { label: 'Cấu hình cục bộ · IndexedDB', tone: 'neutral' as const };
    }
  }, [isExamLocked, route, sqlRunnerStatus]);

  const isWorkspaceRoute =
    route === 'practice' ||
    route === 'final-practice' ||
    route === 'final-mock-exam' ||
    route === 'sql' ||
    route === 'sql-library' ||
    route === 'sql-documents' ||
    route === 'sql-mock-exam' ||
    route === 'mock-exam' ||
    route === 'library';
  const supportsFocusMode = route === 'practice' || route === 'sql' || route === 'final-practice';

  if (isDocumentViewerHash) {
    return (
      <PersonalDocumentProvider>
        <DocumentViewerScreen />
      </PersonalDocumentProvider>
    );
  }

  return (
    <PersonalDocumentProvider>
      <PersonalDocumentGlobalDialog />
      <AppShell
      activeRoute={route}
      onNavigate={navigate}
      theme={theme}
      onToggleTheme={handleToggleTheme}
      sidebarCollapsed={sidebarCollapsed}
      onToggleSidebar={handleToggleSidebar}
      focusMode={focusMode}
      onToggleFocusMode={() => setFocusMode((f) => !f)}
      supportsFocusMode={supportsFocusMode}
      isWorkspaceRoute={isWorkspaceRoute}
      statusBadge={statusBadge}
      examLocked={isExamLocked}
      lockedRoute={lockedRoute ?? undefined}
    >
      {progressRestoreNotice && (
        <div
          role="status"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.75rem',
            padding: '0.6rem 1rem',
            margin: '0.5rem 1.25rem 0',
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
            borderLeft: '3px solid var(--accent-primary)',
            borderRadius: 'var(--radius-sm)',
            fontSize: 'var(--text-sm)',
            color: 'var(--text-primary)',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
            <CheckCircle2 size={16} style={{ color: 'var(--accent-primary)', flexShrink: 0 }} />
            <span>{progressRestoreNotice}</span>
          </span>
          <button
            type="button"
            aria-label="Đóng thông báo khôi phục tiến trình"
            onClick={() => setProgressRestoreNotice(null)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '0.25rem',
              background: 'transparent',
              border: '1px solid transparent',
              borderRadius: 'var(--radius-sm)',
              color: 'var(--text-secondary)',
              cursor: 'pointer',
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}
      {route === 'roadmap' && (
        <RoadmapScreen
          examDates={examDates}
          onUpdateExamDates={handleUpdateExamDates}
          studyStartDate={studyStartDate}
          onUpdateStudyStartDate={handleUpdateStudyStartDate}
          lessonProgress={lessonProgress}
          drafts={theoryDrafts}
          mistakeRecords={mistakeRecords}
          mockExamSessions={mockExamSessions}
          sqlDrafts={sqlDrafts}
          sqlMockExamSessions={sqlMockExamSessions}
          sqlExamGradingResults={sqlExamGradingResults}
          finalMockExamSessions={finalMockExamSessions}
          activeTheoryQuestionId={activeTheoryId}
          onOpenQuestion={handleOpenQuestionFromAnywhere}
          onOpenSqlQuestion={(qid) => {
            handleSelectSqlQuestion(qid);
            navigate('sql');
          }}
          onOpenSqlPattern={handleOpenSqlPattern}
          onOpenFinalQuestion={(qid) => {
            handleSelectFinalTheoryQuestion(qid);
            navigate('final-practice');
          }}
          onOpenRoadmapDay={handleOpenRoadmapDay}
          onOpenArticle={handleOpenLessonFromAnywhere}
          onNavigate={navigate}
        />
      )}

      {route === 'practice' && (
        <TheoryWorkspace
          questions={filteredTheoryQuestions}
          knowledgeArticles={KNOWLEDGE_ARTICLES}
          activeQuestionId={activeTheoryId}
          onSelectQuestion={handleSelectTheoryQuestion}
          drafts={theoryDrafts}
          onUpdateDraft={handleUpdateTheoryDraft}
          onOpenFullLesson={handleOpenFullLesson}
          onGradedAttempt={handleGradedAttempt}
          roadmapScope={activeRoadmapScope?.track === 'gk2' ? activeRoadmapScope : null}
          onClearRoadmapScope={clearRoadmapScope}
          onResetFilters={() => {
            clearRoadmapScope();
            handleChangeFilters(DEFAULT_PRACTICE_FILTERS);
          }}
          filtersHeader={
            <PracticeFiltersBar
              filters={practiceFilters}
              onChangeFilters={handleChangeFilters}
              filteredCount={filteredTheoryQuestions.length}
              totalCount={THEORY_QUESTIONS.length}
              availableTopics={availableTopics}
              typeLabels={CH4_TYPE_LABELS}
              expanded={filtersExpanded}
              onToggleExpanded={() => setFiltersExpanded((v) => !v)}
            />
          }
        />
      )}

      {route === 'final-practice' && (
        <FinalTheoryWorkspace
          questions={FINAL_THEORY_VERIFIED_QUESTIONS}
          knowledgeArticles={ALL_KNOWLEDGE_ARTICLES}
          activeQuestionId={activeFinalTheoryId}
          onSelectQuestion={handleSelectFinalTheoryQuestion}
          drafts={theoryDrafts}
          onUpdateDraft={handleUpdateTheoryDraft}
          onOpenFullLesson={handleOpenFullLesson}
          onGradedAttempt={handleGradedFinalAttempt}
          roadmapScope={activeRoadmapScope?.track === 'final_theory' ? activeRoadmapScope : null}
          onClearRoadmapScope={clearRoadmapScope}
        />
      )}

      {route === 'final-mock-exam' && (
        <FinalMockExamScreen
          sessions={finalMockExamSessions}
          saveStatuses={finalMockExamSaveStatuses}
          saveErrors={finalMockExamSaveErrors}
          onStartSession={handleStartFinalMockExamSession}
          onUpdateSession={handleUpdateFinalMockExamSession}
          onRetrySave={handleRetryFinalMockExamSave}
          onOpenKnowledge={handleOpenFullLesson}
          onRetryQuestion={handleOpenQuestionFromAnywhere}
        />
      )}

      {route === 'sql' && (
        <SqlWorkspace
          examSets={SQL_EXAM_SETS}
          questions={SQL_QUESTIONS}
          activeQuestionId={activeSqlId}
          onSelectQuestion={handleSelectSqlQuestion}
          drafts={sqlDrafts}
          onUpdateDraft={handleUpdateSqlDraft}
          onRunnerStatusChange={setSqlRunnerStatus}
          onGradedSqlAttempt={handleGradedSqlAttempt}
          onOpenSqlPattern={handleOpenSqlPattern}
          roadmapScope={activeRoadmapScope?.track === 'sql_lab' ? activeRoadmapScope : null}
          onClearRoadmapScope={clearRoadmapScope}
        />
      )}

      {route === 'sql-library' && (
        <SqlKnowledgeLibraryScreen
          patterns={SQL_PATTERNS}
          initialPatternId={activeSqlPatternId}
          lessonProgress={lessonProgress}
          onToggleMarkRead={handleToggleMarkLessonRead}
          onOpenSqlQuestion={(qid) => {
            handleSelectSqlQuestion(qid);
            navigate('sql');
          }}
          onOpenDocuments={() => navigate('sql-documents')}
        />
      )}
      {route === 'sql-documents' && <SqlDocumentsScreen patterns={SQL_PATTERNS} />}
      {route === 'sql-mock-exam' && (
        <SqlMockExamScreen
          examSets={SQL_EXAM_SETS}
          sessions={sqlMockExamSessions}
          ready={sqlMockExamReady}
          saveStatuses={sqlMockExamSaveStatuses}
          getSession={getCurrentSqlMockExamSession}
          onStartSession={handleStartSqlMockExamSession}
          onUpdateSession={handleUpdateSqlMockExamSession}
          onRetrySave={handleRetrySqlMockExamSave}
          onOpenLibrary={() => navigate('sql-library')}
          onOpenCheatSheet={() => navigate('cheat-sheet')}
          onOpenPattern={handleOpenSqlPattern}
          onRetryQuestion={(qid) => {
            handleSelectSqlQuestion(qid);
            navigate('sql');
          }}
          onOpenDocuments={() => navigate('sql-documents')}
        />
      )}

      {route === 'library' && (
        <KnowledgeLibraryScreen
          articles={ALL_KNOWLEDGE_ARTICLES}
          activeArticleId={activeArticleId}
          onSelectArticle={setActiveArticleId}
          onOpenQuestion={handleOpenQuestionFromAnywhere}
          lessonProgress={lessonProgress}
          onToggleMarkRead={handleToggleMarkLessonRead}
          returnToPracticeTitle={
            returnToPracticeFromLibrary
              ? THEORY_QUESTIONS.find((q) => q.id === activeTheoryId)?.title ?? null
              : null
          }
          onReturnToPractice={
            returnToPracticeFromLibrary
              ? () => {
                  setReturnToPracticeFromLibrary(false);
                  navigate('practice');
                }
              : undefined
          }
        />
      )}

      {route === 'mock-exam' && (
        <MockExamScreen
          sessions={mockExamSessions}
          onSaveSession={handleSaveMockExamSession}
          onAddMistakeFromExam={handleAddMistakeFromExam}
          onRetryQuestion={handleOpenQuestionFromAnywhere}
        />
      )}

      {route === 'mistakes' && (
        <MistakeNotebookScreen
          questions={[...THEORY_QUESTIONS, ...FINAL_THEORY_VERIFIED_QUESTIONS]}
          sqlQuestions={SQL_QUESTIONS}
          drafts={theoryDrafts}
          sqlDrafts={sqlDrafts}
          mistakeRecords={mistakeRecords}
          onUpdateMistake={handleUpdateMistake}
          onOpenQuestion={handleOpenQuestionFromAnywhere}
          onOpenKnowledge={handleOpenLessonFromAnywhere}
          onOpenSqlPattern={handleOpenSqlPattern}
        />
      )}

      {route === 'cheat-sheet' && (
        <CheatSheetScreen
          columns={cheatColumns}
          onChangeColumns={handleChangeCheatColumns}
        />
      )}

      {route === 'settings' && (
        <SettingsScreen
          theme={theme}
          onSetTheme={handleSetTheme}
          examDates={examDates}
          onUpdateExamDates={handleUpdateExamDates}
          onResetAllData={handleResetAllData}
        />
      )}
      </AppShell>
    </PersonalDocumentProvider>
  );
}

export default App;
