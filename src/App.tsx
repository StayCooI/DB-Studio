import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import rawSqlQuestions from '@data/sql/phase1-demo.json';
import type { UpdateCheckResult } from '@shared/localDataContract';
import { shouldRunDailyUpdateCheck } from '@shared/updateChecker';
import { RELEASE_PROFILE } from '@/config/releaseProfile';
import { KNOWLEDGE_ARTICLES } from '@/data/knowledgeLibrary';
import {
  CH4_BY_ID,
  CH4_VERIFIED_QUESTIONS,
  findCollectionForQuestion,
} from '@/data/questionBank';
import type {
  AppRoute,
  Chapter4Question,
  ExamDatesConfig,
  LessonProgressRecord,
  MistakeRecord,
  MockExamSession,
  QuestionDraft,
  SqlDemoQuestion,
  SqlDraft,
  ThemeMode,
} from '@/types/spec';
import {
  DEFAULT_EXAM_DATES,
  readInitialThemeSync,
} from '@/storage/db';
import {
  PersistentStorageManager,
  type PersistentStorageSnapshot,
} from '@/storage/syncManager';
import {
  invalidateDependentDraft,
  type DemoGradeResult,
} from '@/lib/demoGrader';
import {
  markMistakePracticedCorrect,
  recordMistakeAttempt,
} from '@/lib/mistakeService';
import {
  DEFAULT_PRACTICE_FILTERS,
  filterPracticeQuestions,
  type PracticeFilterState,
} from '@/lib/practiceFilters';
import { AppShell } from '@/components/layout/AppShell';
import { SyncConflictDialog } from '@/components/storage/SyncConflictDialog';
import { RoadmapScreen } from '@/features/roadmap/RoadmapScreen';
import {
  CH4_TYPE_LABELS,
  TheoryWorkspace,
} from '@/features/practice/TheoryWorkspace';
import { PracticeFiltersBar } from '@/features/practice/PracticeFiltersBar';
import { SqlWorkspace } from '@/features/sql/SqlWorkspace';
import { KnowledgeLibraryScreen } from '@/features/library/KnowledgeLibraryScreen';
import { MockExamScreen } from '@/features/mock-exam/MockExamScreen';
import { MistakeNotebookScreen } from '@/features/mistakes/MistakeNotebookScreen';
import { CheatSheetScreen } from '@/features/cheat-sheet/CheatSheetScreen';
import { SettingsScreen } from '@/features/settings/SettingsScreen';
import { Button } from '@/components/ui/Button';

const THEORY_QUESTIONS: Chapter4Question[] = CH4_VERIFIED_QUESTIONS;
const SQL_QUESTIONS = rawSqlQuestions as SqlDemoQuestion[];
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
  'sql',
  'library',
  'mock-exam',
  'mistakes',
  'cheat-sheet',
  'settings',
];

function readRouteFromHash(): AppRoute {
  const hash = window.location.hash.replace(/^#\/?/, '') as AppRoute;
  return VALID_ROUTES.includes(hash) ? hash : 'roadmap';
}

export function App() {
  const storageRef = useRef<PersistentStorageManager | null>(null);
  if (!storageRef.current) {
    storageRef.current = new PersistentStorageManager();
  }
  const storage = storageRef.current;

  const [storageState, setStorageState] = useState<PersistentStorageSnapshot>(() =>
    storage.getSnapshot(),
  );
  const [conflictDialogOpen, setConflictDialogOpen] = useState(false);

  const [route, setRoute] = useState<AppRoute>(() => readRouteFromHash());
  const [isConstrainedViewport, setIsConstrainedViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 1280 : false,
  );
  const [focusMode, setFocusMode] = useState(false);
  const [practiceFilters, setPracticeFilters] = useState<PracticeFilterState>(
    DEFAULT_PRACTICE_FILTERS,
  );
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const [selectedTheoryIdOverride, setSelectedTheoryIdOverride] = useState<string | null>(null);
  const [selectedSqlIdOverride, setSelectedSqlIdOverride] = useState<string | null>(null);
  const [activeArticleId, setActiveArticleId] = useState<string>(
    KNOWLEDGE_ARTICLES[0]?.id ?? '',
  );
  const [returnToPracticeFromLibrary, setReturnToPracticeFromLibrary] = useState(false);
  const [updateCheckResult, setUpdateCheckResult] = useState<UpdateCheckResult | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const appliedInitialFilterRef = useRef(false);
  const autoUpdateCheckedRef = useRef(false);

  useEffect(() => {
    const unsub = storage.subscribe(setStorageState);
    void storage.initialize();

    const onFocus = () => {
      void storage.refreshFromServer();
    };
    const onOnline = () => {
      void storage.refreshFromServer(true);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        void storage.flushNow({ keepalive: true });
      } else if (document.visibilityState === 'visible') {
        void storage.refreshFromServer();
      }
    };
    const onPageHide = () => {
      void storage.flushNow({ keepalive: true });
    };

    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onPageHide);

    return () => {
      unsub();
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onPageHide);
    };
  }, [storage]);

  const prefs = storageState.data.preferences;
  const theme: ThemeMode =
    prefs.theme === 'ivory' || prefs.theme === 'obsidian'
      ? prefs.theme
      : readInitialThemeSync();
  const sidebarPref: 'auto' | 'collapsed' | 'expanded' =
    prefs.sidebarPref === 'collapsed' || prefs.sidebarPref === 'expanded'
      ? prefs.sidebarPref
      : 'auto';
  const examDates: ExamDatesConfig =
    prefs.examDates && typeof prefs.examDates === 'object'
      ? (prefs.examDates as ExamDatesConfig)
      : DEFAULT_EXAM_DATES;
  const studyStartDate: string =
    typeof prefs.studyStartDate === 'string' && prefs.studyStartDate
      ? prefs.studyStartDate
      : DEFAULT_STUDY_START_DATE;
  const cheatColumns: 1 | 2 = prefs.cheatColumns === 1 ? 1 : 2;
  const autoCheckUpdates = prefs.autoCheckUpdates === true;

  const savedTheoryPref =
    typeof prefs.activeTheoryId === 'string' && CH4_BY_ID[prefs.activeTheoryId]
      ? prefs.activeTheoryId
      : THEORY_QUESTIONS[0]?.id ?? '';
  const activeTheoryId = selectedTheoryIdOverride ?? savedTheoryPref;

  const savedSqlPref =
    typeof prefs.activeSqlId === 'string' &&
    SQL_QUESTIONS.some((q) => q.id === prefs.activeSqlId)
      ? prefs.activeSqlId
      : SQL_QUESTIONS[0]?.id ?? '';
  const activeSqlId = selectedSqlIdOverride ?? savedSqlPref;

  const theoryDrafts = storageState.data.theoryDrafts;
  const sqlDrafts = storageState.data.sqlDrafts;
  const mistakeRecords = storageState.data.mistakeRecords;
  const mockExamSessions = storageState.data.mockExamSessions;
  const lessonProgress = storageState.data.lessonProgress;

  useEffect(() => {
    if (
      !appliedInitialFilterRef.current &&
      storageState.initialized &&
      typeof prefs.activeTheoryId === 'string' &&
      CH4_BY_ID[prefs.activeTheoryId]
    ) {
      appliedInitialFilterRef.current = true;
      const col = findCollectionForQuestion(prefs.activeTheoryId);
      setPracticeFilters((prev) => ({
        ...prev,
        studyMode: col === 'synthetic' ? 'synthetic' : col === 'all' ? 'all' : 'by_exam',
        collectionId: col,
      }));
    }
  }, [storageState.initialized, prefs.activeTheoryId]);

  const activeInProgressExam = useMemo(
    () => mockExamSessions.find((s) => s.status === 'in_progress') ?? null,
    [mockExamSessions],
  );
  const isExamLocked = Boolean(activeInProgressExam);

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
    if (isExamLocked) {
      if (route !== 'mock-exam') {
        setRoute('mock-exam');
        setFocusMode(false);
      }
      if (window.location.hash !== '#/mock-exam') {
        window.location.hash = '#/mock-exam';
      }
    }
  }, [isExamLocked, route]);

  useEffect(() => {
    const onHashChange = () => {
      const next = readRouteFromHash();
      if (isExamLocked && next !== 'mock-exam') {
        setRoute('mock-exam');
        window.location.hash = '#/mock-exam';
        return;
      }
      setRoute(next);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [isExamLocked]);

  const navigate = useCallback(
    (nextRoute: AppRoute) => {
      if (isExamLocked && nextRoute !== 'mock-exam') {
        setRoute('mock-exam');
        window.location.hash = '#/mock-exam';
        return;
      }
      setRoute(nextRoute);
      if (nextRoute !== 'practice' && nextRoute !== 'sql') {
        setFocusMode(false);
      }
      if (nextRoute !== 'library') {
        setReturnToPracticeFromLibrary(false);
      }
      window.location.hash = `#/${nextRoute}`;
    },
    [isExamLocked],
  );

  const handleSetTheme = useCallback(
    (nextTheme: ThemeMode) => {
      storage.savePreference('theme', nextTheme, { force: true });
    },
    [storage],
  );

  const handleToggleTheme = useCallback(() => {
    handleSetTheme(theme === 'ivory' ? 'obsidian' : 'ivory');
  }, [theme, handleSetTheme]);

  const sidebarCollapsed =
    sidebarPref === 'collapsed'
      ? true
      : sidebarPref === 'expanded'
        ? false
        : isConstrainedViewport;

  const handleToggleSidebar = useCallback(() => {
    const nextPref = sidebarCollapsed ? 'expanded' : 'collapsed';
    storage.savePreference('sidebarPref', nextPref, { force: true });
  }, [sidebarCollapsed, storage]);

  const handleUpdateExamDates = useCallback(
    (nextDates: ExamDatesConfig) => {
      storage.savePreference('examDates', nextDates);
    },
    [storage],
  );

  const handleUpdateStudyStartDate = useCallback(
    (nextStart: string) => {
      storage.savePreference('studyStartDate', nextStart);
    },
    [storage],
  );

  const handleSelectTheoryQuestion = useCallback(
    (id: string) => {
      setSelectedTheoryIdOverride(id);
      storage.savePreference('activeTheoryId', id, { force: true });
    },
    [storage],
  );

  const handleSelectSqlQuestion = useCallback(
    (id: string) => {
      setSelectedSqlIdOverride(id);
      storage.savePreference('activeSqlId', id, { force: true });
    },
    [storage],
  );

  const handleUpdateTheoryDraft = useCallback(
    (draft: QuestionDraft) => {
      const prevMap = storage.getSnapshot().data.theoryDrafts;
      const prev = prevMap[draft.questionId];
      const isDiscrete =
        !prev ||
        prev.bookmarked !== draft.bookmarked ||
        prev.revealedHintLevel !== draft.revealedHintLevel ||
        prev.lastCheckStatus !== draft.lastCheckStatus ||
        prev.selfAssessmentStatus !== draft.selfAssessmentStatus ||
        JSON.stringify(prev.selfCheckedRubricIds ?? []) !==
          JSON.stringify(draft.selfCheckedRubricIds ?? []);

      storage.saveTheoryDraft(draft, { immediate: isDiscrete });

      // Invalidate any dependent question (e.g., Q3.3 when Q3.2 changes)
      for (const q of THEORY_QUESTIONS) {
        if (
          q.type === 'worked_solution' &&
          q.context?.dependsOnQuestionId === draft.questionId &&
          prevMap[q.id]
        ) {
          const invalidated = invalidateDependentDraft(prevMap[q.id], draft.answerInput);
          if (invalidated) {
            storage.saveTheoryDraft(invalidated, { immediate: isDiscrete });
          }
        }
      }
    },
    [storage],
  );

  const handleGradedAttempt = useCallback(
    (question: Chapter4Question, draft: QuestionDraft, result: DemoGradeResult) => {
      const checkedAt = draft.previousCheck?.checkedAt ?? Date.now();
      storage.recordAttempt({
        questionId: question.id,
        mode: 'practice',
        answerInput: draft.answerInput,
        status: result.status,
        feedback: result.message,
        dependentSourceInput: draft.dependentSourceInput ?? null,
        checkedAt,
      });

      // Never record syntax errors (`invalid_input`), ungraded, or pure manual review in Mistake Notebook
      if (result.status === 'incorrect') {
        const curMistakes = storage.getSnapshot().data.mistakeRecords;
        const optimistic = recordMistakeAttempt(
          curMistakes[question.id],
          question,
          draft.answerInput,
          result.message,
          'practice',
          checkedAt,
        );
        storage.recordMistake(
          {
            questionId: question.id,
            sourceLabel: optimistic.sourceLabel,
            topicIds: question.topicIds,
            questionType: question.type,
            difficulty: question.difficulty ?? 'exam',
            submittedAnswer: draft.answerInput,
            gradingFeedback: result.message,
            context: 'practice',
            timestamp: checkedAt,
          },
          optimistic,
        );
      } else if (result.status === 'correct' || result.status === 'partial') {
        const existing = storage.getSnapshot().data.mistakeRecords[question.id];
        if (existing) {
          storage.updateMistakeMeta(markMistakePracticedCorrect(existing), { immediate: true });
        }
      }
    },
    [storage],
  );

  const handleAddMistakeFromExam = useCallback(
    (question: Chapter4Question, answer: string, feedback: string) => {
      const ts = Date.now();
      const curMistakes = storage.getSnapshot().data.mistakeRecords;
      const optimistic = recordMistakeAttempt(
        curMistakes[question.id],
        question,
        answer,
        feedback,
        'mock_exam',
        ts,
      );
      storage.recordMistake(
        {
          questionId: question.id,
          sourceLabel: optimistic.sourceLabel,
          topicIds: question.topicIds,
          questionType: question.type,
          difficulty: question.difficulty ?? 'exam',
          submittedAnswer: answer,
          gradingFeedback: feedback,
          context: 'mock_exam',
          timestamp: ts,
        },
        optimistic,
      );
    },
    [storage],
  );

  const handleUpdateMistake = useCallback(
    (record: MistakeRecord) => {
      const prev = storage.getSnapshot().data.mistakeRecords[record.questionId];
      const isStatusChange = prev?.reviewStatus !== record.reviewStatus;
      storage.updateMistakeMeta(record, { immediate: isStatusChange });
    },
    [storage],
  );

  const handleSaveMockExamSession = useCallback(
    (session: MockExamSession, options?: { immediate?: boolean }) => {
      storage.saveMockExamSession(session, options);
    },
    [storage],
  );

  const handleClaimMockExamSession = useCallback(
    async (sessionId: string) => {
      await storage.claimMockExamSession(sessionId);
    },
    [storage],
  );

  const handleToggleMarkLessonRead = useCallback(
    (articleId: string) => {
      const cur = storage.getSnapshot().data.lessonProgress[articleId];
      const now = Date.now();
      const nextRec: LessonProgressRecord = cur?.markedReadAt
        ? { articleId, openedAt: cur.openedAt, markedReadAt: undefined }
        : { articleId, openedAt: cur?.openedAt ?? now, markedReadAt: now };
      storage.saveLessonProgress(nextRec);
    },
    [storage],
  );

  const handleUpdateSqlDraft = useCallback(
    (draft: SqlDraft) => {
      const prev = storage.getSnapshot().data.sqlDrafts[draft.questionId];
      const isDiscrete =
        !prev ||
        prev.uploadedFileName !== draft.uploadedFileName ||
        JSON.stringify(prev.checkedRubricIds) !== JSON.stringify(draft.checkedRubricIds);
      storage.saveSqlDraft(draft, { immediate: isDiscrete });
    },
    [storage],
  );

  const handleOpenQuestionFromAnywhere = useCallback(
    (questionId: string) => {
      if (isExamLocked) {
        navigate('mock-exam');
        return;
      }
      const resolvedId = LEGACY_DEMO_REDIRECT[questionId] ?? questionId;
      if (CH4_BY_ID[resolvedId]) {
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
    [handleSelectTheoryQuestion, isExamLocked, navigate, theoryDrafts, mistakeRecords],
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

  const handleChangeCheatColumns = useCallback(
    (cols: 1 | 2) => {
      storage.savePreference('cheatColumns', cols, { force: true });
    },
    [storage],
  );

  const handleToggleAutoCheckUpdates = useCallback(
    (enabled: boolean) => {
      storage.savePreference('autoCheckUpdates', enabled, { force: true });
    },
    [storage],
  );

  const handleCheckForUpdates = useCallback(async () => {
    setCheckingUpdates(true);
    try {
      const result = await storage.checkForUpdates();
      setUpdateCheckResult(result);
      try {
        window.localStorage.setItem('dbstudio.lastUpdateCheckAt', String(result.checkedAt));
      } catch {
        // Ignore restricted localStorage
      }
      return result;
    } catch {
      const fallback: UpdateCheckResult = {
        status: 'offline_or_unreachable',
        currentVersion: RELEASE_PROFILE.version,
        platform: storageState.runtimePlatform ?? 'unknown',
        arch: storageState.runtimeArch ?? 'unknown',
        targetLabel: null,
        latestVersion: null,
        releaseName: null,
        releaseNotes: null,
        releaseUrl: null,
        assetName: null,
        assetDownloadUrl: null,
        assetSizeBytes: null,
        publishedAt: null,
        checkedAt: Date.now(),
        message: 'Không thể kiểm tra cập nhật do Local Data Service chưa kết nối hoặc đang ngoại tuyến.',
      };
      setUpdateCheckResult(fallback);
      return fallback;
    } finally {
      setCheckingUpdates(false);
    }
  }, [storage, storageState.runtimeArch, storageState.runtimePlatform]);

  useEffect(() => {
    if (
      !storageState.initialized ||
      storageState.syncStatus === 'offline' ||
      storageState.syncStatus === 'connecting' ||
      !autoCheckUpdates ||
      autoUpdateCheckedRef.current
    ) {
      return;
    }
    let lastCheckedAt = 0;
    try {
      lastCheckedAt = Number(window.localStorage.getItem('dbstudio.lastUpdateCheckAt') || '0');
    } catch {
      lastCheckedAt = 0;
    }
    if (!shouldRunDailyUpdateCheck(lastCheckedAt)) {
      autoUpdateCheckedRef.current = true;
      return;
    }
    autoUpdateCheckedRef.current = true;
    void handleCheckForUpdates();
  }, [
    autoCheckUpdates,
    handleCheckForUpdates,
    storageState.initialized,
    storageState.syncStatus,
  ]);

  const handleResetAllData = useCallback(
    async (options?: { discardPending?: boolean }) => {
      await storage.resetAllData(options);
      setPracticeFilters(DEFAULT_PRACTICE_FILTERS);
      setSelectedTheoryIdOverride(THEORY_QUESTIONS[0]?.id ?? '');
      setSelectedSqlIdOverride(SQL_QUESTIONS[0]?.id ?? '');
    },
    [storage],
  );

  const availableTopics = useMemo(
    () => Array.from(new Set(THEORY_QUESTIONS.flatMap((q) => q.topicIds))).sort(),
    [],
  );

  const filteredTheoryQuestions = useMemo(
    () =>
      filterPracticeQuestions(
        THEORY_QUESTIONS,
        practiceFilters,
        theoryDrafts,
        mistakeRecords,
      ),
    [practiceFilters, theoryDrafts, mistakeRecords],
  );

  const handleChangeFilters = useCallback(
    (nextFilters: PracticeFilterState) => {
      setPracticeFilters(nextFilters);
      const nextList = filterPracticeQuestions(
        THEORY_QUESTIONS,
        nextFilters,
        theoryDrafts,
        mistakeRecords,
      );
      if (nextList.length > 0 && !nextList.some((q) => q.id === activeTheoryId)) {
        handleSelectTheoryQuestion(nextList[0].id);
      }
    },
    [activeTheoryId, handleSelectTheoryQuestion, theoryDrafts, mistakeRecords],
  );

  const statusBadge = useMemo(() => {
    if (isExamLocked) {
      return { label: 'Đang thi thử · Đã khóa điều hướng', tone: 'warning' as const };
    }
    switch (route) {
      case 'practice':
        return { label: `Ngân hàng GK2 · ${CH4_VERIFIED_QUESTIONS.length} câu xác minh`, tone: 'info' as const };
      case 'mock-exam':
        return { label: 'Thi thử GK2 · Lưu cục bộ', tone: 'info' as const };
      case 'library':
        return { label: 'Thư viện Chương 4 · 19 chủ đề', tone: 'info' as const };
      case 'mistakes':
        return { label: 'Sổ tay lỗi sai · Tự động lưu', tone: 'info' as const };
      case 'roadmap':
        return { label: 'Lộ trình GK2 · Dữ liệu thực tế', tone: 'success' as const };
      case 'sql':
        return {
          label: RELEASE_PROFILE.sqlLabEnabled
            ? 'SQL Lab · Chế độ nháp'
            : 'SQL Lab · Chưa mở trong GK2 Edition',
          tone: 'neutral' as const,
        };
      case 'cheat-sheet':
        return { label: 'Phiếu tra cứu A4 · Hỗ trợ in PDF', tone: 'neutral' as const };
      case 'settings':
        return { label: 'Cài đặt & Dữ liệu học tập', tone: 'neutral' as const };
    }
  }, [isExamLocked, route]);

  const isWorkspaceRoute =
    route === 'practice' ||
    (route === 'sql' && RELEASE_PROFILE.sqlLabEnabled) ||
    route === 'mock-exam' ||
    route === 'library';
  const supportsFocusMode =
    route === 'practice' || (route === 'sql' && RELEASE_PROFILE.sqlLabEnabled);

  return (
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
      storageSync={{
        status: storageState.syncStatus,
        pendingCount: storageState.pendingCount,
        conflictCount: storageState.conflicts.length,
        onOpenConflictDialog: () => setConflictDialogOpen(true),
        onOpenStorageSettings: () => navigate('settings'),
      }}
      examLocked={isExamLocked}
      updateAvailableVersion={
        updateCheckResult?.status === 'update_available'
          ? updateCheckResult.latestVersion
          : null
      }
    >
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
          activeTheoryQuestionId={activeTheoryId}
          onOpenQuestion={handleOpenQuestionFromAnywhere}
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
          onResetFilters={() => handleChangeFilters(DEFAULT_PRACTICE_FILTERS)}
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

      {route === 'sql' &&
        (RELEASE_PROFILE.sqlLabEnabled ? (
          <SqlWorkspace
            questions={SQL_QUESTIONS}
            activeQuestionId={activeSqlId}
            onSelectQuestion={handleSelectSqlQuestion}
            drafts={sqlDrafts}
            onUpdateDraft={handleUpdateSqlDraft}
          />
        ) : (
          <div className="page-container">
            <div className="page-header">
              <div>
                <h1>SQL Lab chưa mở trong bản GK2 Edition</h1>
                <p className="page-subtitle">
                  {RELEASE_PROFILE.editionName} (v{RELEASE_PROFILE.version}) tập trung trọn vẹn cho
                  kỳ thi Giữa kỳ 2 (Chương 4) và không yêu cầu cài đặt MySQL.
                </p>
              </div>
            </div>
            <section
              className="section-block"
              style={{ maxWidth: 680, display: 'grid', gap: '0.85rem' }}
            >
              <p style={{ margin: 0, lineHeight: 1.7 }}>
                Phân hệ <strong>SQL Lab (MySQL 8.4)</strong> và chấm bài thực hành SQL sẽ được phát
                hành ở phiên bản tiếp theo. Trong bản GK2 Edition này, bạn có đầy đủ 91 câu hỏi Chương
                4, 19 bài kiến thức, Thi thử GK2, Sổ tay lỗi sai và Cheat Sheet A4.
              </p>
              <p
                style={{
                  margin: 0,
                  fontSize: 'var(--text-sm)',
                  color: 'var(--text-secondary)',
                }}
              >
                Nếu bạn từng lưu bài nháp SQL ở phiên bản trước, dữ liệu nháp vẫn được giữ nguyên an
                toàn trong kho dữ liệu cục bộ trên máy và trong các bản sao lưu{' '}
                <code className="inline-code">.dbstudio</code>.
              </p>
              <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
                <Button variant="primary" onClick={() => navigate('practice')}>
                  Đi tới Luyện tập GK2
                </Button>
                <Button variant="secondary" onClick={() => navigate('roadmap')}>
                  Về Lộ trình học
                </Button>
              </div>
            </section>
          </div>
        ))}

      {route === 'library' && (
        <KnowledgeLibraryScreen
          articles={KNOWLEDGE_ARTICLES}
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
          clientId={storageState.clientId}
          onClaimSession={handleClaimMockExamSession}
        />
      )}

      {route === 'mistakes' && (
        <MistakeNotebookScreen
          questions={THEORY_QUESTIONS}
          drafts={theoryDrafts}
          mistakeRecords={mistakeRecords}
          onUpdateMistake={handleUpdateMistake}
          onOpenQuestion={handleOpenQuestionFromAnywhere}
          onOpenKnowledge={handleOpenLessonFromAnywhere}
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
          storageState={storageState}
          onExportBackup={() => storage.exportBackup()}
          onPreviewBackup={(env) =>
            storage.previewBackup(env, {
              theoryQuestionIds: THEORY_QUESTIONS.map((q) => q.id),
              sqlQuestionIds: SQL_QUESTIONS.map((q) => q.id),
              lessonArticleIds: KNOWLEDGE_ARTICLES.map((a) => a.id),
            })
          }
          onImportBackup={(env, mode, confirmReplace, options) =>
            storage.importBackup(env, mode, confirmReplace, options)
          }
          onOpenConflicts={() => setConflictDialogOpen(true)}
          examLocked={isExamLocked}
          updateCheckResult={updateCheckResult}
          checkingUpdates={checkingUpdates}
          autoCheckUpdates={autoCheckUpdates}
          onCheckForUpdates={handleCheckForUpdates}
          onToggleAutoCheckUpdates={handleToggleAutoCheckUpdates}
        />
      )}

      <SyncConflictDialog
        open={conflictDialogOpen}
        onClose={() => setConflictDialogOpen(false)}
        conflicts={storageState.conflicts}
        onResolve={(conflictId, choice) => storage.resolveConflict(conflictId, choice)}
      />
    </AppShell>
  );
}

export default App;
