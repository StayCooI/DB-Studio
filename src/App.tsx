import { useCallback, useEffect, useMemo, useState } from 'react';
import rawSqlQuestions from '@data/sql/phase1-demo.json';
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
  getAllLessonProgress,
  getAllMistakeRecords,
  getAllMockExamSessions,
  getAllSqlDrafts,
  getAllTheoryDrafts,
  getPreference,
  readInitialThemeSync,
  resetAllLocalData,
  saveLessonProgress,
  saveMistakeRecord,
  saveMockExamSession,
  saveSqlDraft,
  saveTheoryDraft,
  setPreference,
} from '@/storage/db';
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
  const [route, setRoute] = useState<AppRoute>(() => readRouteFromHash());
  const [theme, setTheme] = useState<ThemeMode>(() => readInitialThemeSync());
  const [sidebarPref, setSidebarPref] = useState<'auto' | 'collapsed' | 'expanded'>('auto');
  const [isConstrainedViewport, setIsConstrainedViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 1280 : false,
  );
  const [focusMode, setFocusMode] = useState(false);
  const [examDates, setExamDates] = useState<ExamDatesConfig>(DEFAULT_EXAM_DATES);
  const [studyStartDate, setStudyStartDate] = useState<string>(DEFAULT_STUDY_START_DATE);
  const [practiceFilters, setPracticeFilters] = useState<PracticeFilterState>(
    DEFAULT_PRACTICE_FILTERS,
  );
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const [activeTheoryId, setActiveTheoryId] = useState<string>(
    THEORY_QUESTIONS[0]?.id ?? '',
  );
  const [activeSqlId, setActiveSqlId] = useState<string>(SQL_QUESTIONS[0]?.id ?? '');
  const [activeArticleId, setActiveArticleId] = useState<string>(
    KNOWLEDGE_ARTICLES[0]?.id ?? '',
  );
  const [returnToPracticeFromLibrary, setReturnToPracticeFromLibrary] = useState(false);
  const [cheatColumns, setCheatColumns] = useState<1 | 2>(2);
  const [theoryDrafts, setTheoryDrafts] = useState<Record<string, QuestionDraft>>({});
  const [sqlDrafts, setSqlDrafts] = useState<Record<string, SqlDraft>>({});
  const [mistakeRecords, setMistakeRecords] = useState<Record<string, MistakeRecord>>({});
  const [mockExamSessions, setMockExamSessions] = useState<MockExamSession[]>([]);
  const [lessonProgress, setLessonProgress] = useState<Record<string, LessonProgressRecord>>({});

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

  useEffect(() => {
    let active = true;
    (async () => {
      const [
        savedTheme,
        savedDates,
        savedStartDate,
        savedTheoryId,
        savedSqlId,
        savedSidebar,
        savedCols,
        loadedTheoryDrafts,
        loadedSqlDrafts,
        loadedMistakes,
        loadedExamSessions,
        loadedLessonProgress,
      ] = await Promise.all([
        getPreference<ThemeMode>('theme', readInitialThemeSync()),
        getPreference<ExamDatesConfig>('examDates', DEFAULT_EXAM_DATES),
        getPreference<string>('studyStartDate', DEFAULT_STUDY_START_DATE),
        getPreference<string>('activeTheoryId', THEORY_QUESTIONS[0]?.id ?? ''),
        getPreference<string>('activeSqlId', SQL_QUESTIONS[0]?.id ?? ''),
        getPreference<'auto' | 'collapsed' | 'expanded'>('sidebarPref', 'auto'),
        getPreference<1 | 2>('cheatColumns', 2),
        getAllTheoryDrafts(),
        getAllSqlDrafts(),
        getAllMistakeRecords(),
        getAllMockExamSessions(),
        getAllLessonProgress(),
      ]);

      if (!active) return;
      setTheme(savedTheme);
      setExamDates(savedDates);
      setStudyStartDate(savedStartDate);
      if (CH4_BY_ID[savedTheoryId]) {
        setActiveTheoryId(savedTheoryId);
        const col = findCollectionForQuestion(savedTheoryId);
        setPracticeFilters((prev) => ({
          ...prev,
          studyMode: col === 'synthetic' ? 'synthetic' : col === 'all' ? 'all' : 'by_exam',
          collectionId: col,
        }));
      }
      if (SQL_QUESTIONS.some((q) => q.id === savedSqlId)) {
        setActiveSqlId(savedSqlId);
      }
      setSidebarPref(savedSidebar);
      setCheatColumns(savedCols);
      setTheoryDrafts(loadedTheoryDrafts);
      setSqlDrafts(loadedSqlDrafts);
      setMistakeRecords(loadedMistakes);
      setMockExamSessions(loadedExamSessions);
      setLessonProgress(loadedLessonProgress);
    })();
    return () => {
      active = false;
    };
  }, []);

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

  const handleSetTheme = useCallback((nextTheme: ThemeMode) => {
    setTheme(nextTheme);
    void setPreference('theme', nextTheme);
  }, []);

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

  const handleSelectSqlQuestion = useCallback((id: string) => {
    setActiveSqlId(id);
    void setPreference('activeSqlId', id);
  }, []);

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
    (question: Chapter4Question, answer: string, feedback: string) => {
      setMistakeRecords((prev) => {
        const nextRec = recordMistakeAttempt(
          prev[question.id],
          question,
          answer,
          feedback,
          'mock_exam',
        );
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
        ? { articleId, openedAt: cur.openedAt, markedReadAt: undefined }
        : { articleId, openedAt: cur?.openedAt ?? now, markedReadAt: now };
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
      const resolvedId = LEGACY_DEMO_REDIRECT[questionId] ?? questionId;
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

  const handleChangeCheatColumns = useCallback((cols: 1 | 2) => {
    setCheatColumns(cols);
    void setPreference('cheatColumns', cols);
  }, []);

  const handleResetAllData = useCallback(async () => {
    await resetAllLocalData();
    setTheme('ivory');
    setExamDates(DEFAULT_EXAM_DATES);
    setStudyStartDate(DEFAULT_STUDY_START_DATE);
    setTheoryDrafts({});
    setSqlDrafts({});
    setMistakeRecords({});
    setMockExamSessions([]);
    setLessonProgress({});
    setPracticeFilters(DEFAULT_PRACTICE_FILTERS);
    setActiveTheoryId(THEORY_QUESTIONS[0]?.id ?? '');
    setActiveSqlId(SQL_QUESTIONS[0]?.id ?? '');
  }, []);

  const availableTopics = useMemo(
    () =>
      Array.from(new Set(THEORY_QUESTIONS.flatMap((q) => q.topicIds))).sort(),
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
        return { label: 'Thi thử GK2 · Offline IndexedDB', tone: 'info' as const };
      case 'library':
        return { label: 'Thư viện Chương 4 · 19 chủ đề', tone: 'info' as const };
      case 'mistakes':
        return { label: 'Sổ tay lỗi sai · Tự động lưu', tone: 'info' as const };
      case 'roadmap':
        return { label: 'Lộ trình GK2 · Dữ liệu thực tế', tone: 'success' as const };
      case 'sql':
        return { label: 'SQL Lab · Chưa khả dụng (ngoài phạm vi GK2)', tone: 'warning' as const };
      case 'cheat-sheet':
        return { label: 'Phiếu tra cứu A4 · Hỗ trợ in PDF', tone: 'neutral' as const };
      case 'settings':
        return { label: 'Cấu hình cục bộ · IndexedDB', tone: 'neutral' as const };
    }
  }, [isExamLocked, route]);

  const isWorkspaceRoute =
    route === 'practice' ||
    route === 'sql' ||
    route === 'mock-exam' ||
    route === 'library';
  const supportsFocusMode = route === 'practice' || route === 'sql';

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
      examLocked={isExamLocked}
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

      {route === 'sql' && (
        <SqlWorkspace
          questions={SQL_QUESTIONS}
          activeQuestionId={activeSqlId}
          onSelectQuestion={handleSelectSqlQuestion}
          drafts={sqlDrafts}
          onUpdateDraft={handleUpdateSqlDraft}
        />
      )}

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
        />
      )}
    </AppShell>
  );
}

export default App;
