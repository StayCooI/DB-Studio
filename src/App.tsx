import { useCallback, useEffect, useState } from 'react';
import rawTheoryQuestions from '@data/questions/phase1-demo.json';
import rawSqlQuestions from '@data/sql/phase1-demo.json';
import { KNOWLEDGE_ARTICLES } from '@/data/knowledgeLibrary';
import type {
  AppRoute,
  ExamDatesConfig,
  QuestionDraft,
  SqlDemoQuestion,
  SqlDraft,
  ThemeMode,
  TheoryDemoQuestion,
} from '@/types/spec';
import {
  DEFAULT_EXAM_DATES,
  getAllSqlDrafts,
  getAllTheoryDrafts,
  getPreference,
  readInitialThemeSync,
  resetAllLocalData,
  saveSqlDraft,
  saveTheoryDraft,
  setPreference,
} from '@/storage/db';
import { AppShell } from '@/components/layout/AppShell';
import { RoadmapScreen } from '@/features/roadmap/RoadmapScreen';
import { TheoryWorkspace } from '@/features/practice/TheoryWorkspace';
import { SqlWorkspace } from '@/features/sql/SqlWorkspace';
import { KnowledgeLibraryScreen } from '@/features/library/KnowledgeLibraryScreen';
import { MockExamScreen } from '@/features/mock-exam/MockExamScreen';
import { MistakeNotebookScreen } from '@/features/mistakes/MistakeNotebookScreen';
import { CheatSheetScreen } from '@/features/cheat-sheet/CheatSheetScreen';
import { SettingsScreen } from '@/features/settings/SettingsScreen';

const THEORY_QUESTIONS = rawTheoryQuestions as TheoryDemoQuestion[];
const SQL_QUESTIONS = rawSqlQuestions as SqlDemoQuestion[];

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
    const onHashChange = () => setRoute(readRouteFromHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      const [
        savedTheme,
        savedDates,
        savedTheoryId,
        savedSqlId,
        savedSidebar,
        savedCols,
        loadedTheoryDrafts,
        loadedSqlDrafts,
      ] = await Promise.all([
        getPreference<ThemeMode>('theme', readInitialThemeSync()),
        getPreference<ExamDatesConfig>('examDates', DEFAULT_EXAM_DATES),
        getPreference<string>('activeTheoryId', THEORY_QUESTIONS[0]?.id ?? ''),
        getPreference<string>('activeSqlId', SQL_QUESTIONS[0]?.id ?? ''),
        getPreference<'auto' | 'collapsed' | 'expanded'>('sidebarPref', 'auto'),
        getPreference<1 | 2>('cheatColumns', 2),
        getAllTheoryDrafts(),
        getAllSqlDrafts(),
      ]);

      if (!active) return;
      setTheme(savedTheme);
      setExamDates(savedDates);
      if (THEORY_QUESTIONS.some((q) => q.id === savedTheoryId)) {
        setActiveTheoryId(savedTheoryId);
      }
      if (SQL_QUESTIONS.some((q) => q.id === savedSqlId)) {
        setActiveSqlId(savedSqlId);
      }
      setSidebarPref(savedSidebar);
      setCheatColumns(savedCols);
      setTheoryDrafts(loadedTheoryDrafts);
      setSqlDrafts(loadedSqlDrafts);
    })();
    return () => {
      active = false;
    };
  }, []);

  const navigate = useCallback((nextRoute: AppRoute) => {
    setRoute(nextRoute);
    if (nextRoute !== 'practice' && nextRoute !== 'sql') {
      setFocusMode(false);
    }
    if (nextRoute !== 'library') {
      setReturnToPracticeFromLibrary(false);
    }
    window.location.hash = `#/${nextRoute}`;
  }, []);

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

  const handleSelectTheoryQuestion = useCallback((id: string) => {
    setActiveTheoryId(id);
    void setPreference('activeTheoryId', id);
  }, []);

  const handleSelectSqlQuestion = useCallback((id: string) => {
    setActiveSqlId(id);
    void setPreference('activeSqlId', id);
  }, []);

  const handleUpdateTheoryDraft = useCallback((draft: QuestionDraft) => {
    setTheoryDrafts((prev) => ({ ...prev, [draft.questionId]: draft }));
    void saveTheoryDraft(draft);
  }, []);

  const handleUpdateSqlDraft = useCallback((draft: SqlDraft) => {
    setSqlDrafts((prev) => ({ ...prev, [draft.questionId]: draft }));
    void saveSqlDraft(draft);
  }, []);

  const handleOpenQuestionFromAnywhere = useCallback(
    (questionId: string) => {
      if (THEORY_QUESTIONS.some((q) => q.id === questionId)) {
        handleSelectTheoryQuestion(questionId);
      }
      navigate('practice');
    },
    [handleSelectTheoryQuestion, navigate],
  );

  const handleOpenFullLesson = useCallback(
    (articleId: string) => {
      setActiveArticleId(articleId);
      setReturnToPracticeFromLibrary(true);
      setRoute('library');
      setFocusMode(false);
      window.location.hash = '#/library';
    },
    [],
  );

  const handleChangeCheatColumns = useCallback((cols: 1 | 2) => {
    setCheatColumns(cols);
    void setPreference('cheatColumns', cols);
  }, []);

  const handleResetAllData = useCallback(async () => {
    await resetAllLocalData();
    setTheme('ivory');
    setExamDates(DEFAULT_EXAM_DATES);
    setTheoryDrafts({});
    setSqlDrafts({});
    setActiveTheoryId(THEORY_QUESTIONS[0]?.id ?? '');
    setActiveSqlId(SQL_QUESTIONS[0]?.id ?? '');
  }, []);

  const isWorkspaceRoute = route === 'practice' || route === 'sql' || route === 'mock-exam';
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
    >
      {route === 'roadmap' && (
        <RoadmapScreen
          examDates={examDates}
          onUpdateExamDates={handleUpdateExamDates}
          activeTheoryQuestionId={activeTheoryId}
          onOpenQuestion={handleOpenQuestionFromAnywhere}
          onNavigate={navigate}
        />
      )}

      {route === 'practice' && (
        <TheoryWorkspace
          questions={THEORY_QUESTIONS}
          knowledgeArticles={KNOWLEDGE_ARTICLES}
          activeQuestionId={activeTheoryId}
          onSelectQuestion={handleSelectTheoryQuestion}
          drafts={theoryDrafts}
          onUpdateDraft={handleUpdateTheoryDraft}
          onOpenFullLesson={handleOpenFullLesson}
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
          questions={THEORY_QUESTIONS}
          drafts={theoryDrafts}
          onUpdateDraft={handleUpdateTheoryDraft}
        />
      )}

      {route === 'mistakes' && (
        <MistakeNotebookScreen
          questions={THEORY_QUESTIONS}
          drafts={theoryDrafts}
          onOpenQuestion={handleOpenQuestionFromAnywhere}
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
