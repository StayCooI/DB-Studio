import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  Filter,
  RotateCcw,
  Save,
} from 'lucide-react';
import type {
  FinalTheoryQuestion,
  KnowledgeArticle,
  QuestionDraft,
} from '@/types/spec';
import {
  FINAL_THEORY_BATCH_LABELS,
  FINAL_THEORY_CHAPTER_LABELS,
  FINAL_THEORY_QUESTION_BATCH,
  FINAL_THEORY_TYPE_LABELS,
} from '@/data/finalTheoryBank';
import { normalizeVietnameseText } from '@/data/knowledgeLibrary';
import { compareFinalQuestionPriority } from '@/lib/finalQuestionPriority';
import {
  formatFinalCorrectAnswer,
  gradeFinalTheoryQuestion,
  parseMultiChoiceInput,
  serializeMultiChoiceInput,
} from '@/lib/finalTheoryGrader';
import { getPracticeOptions } from '@/lib/finalOptionOrder';
import {
  applyDraftCheckResult,
  type DemoGradeResult,
  updateDraftAnswerInput,
} from '@/lib/demoGrader';
import { Button } from '@/components/ui/Button';
import { CollapsibleScratchpad } from '@/components/ui/CollapsibleScratchpad';
import { Input, Select } from '@/components/ui/FormControls';
import {
  FeedbackMessage,
  QuestionNavigation,
  type QuestionNavItem,
  StatusIndicator,
} from '@/components/ui/FeedbackAndNav';
import { OriginalSourcePanel } from '@/components/ui/OriginalSourcePanel';
import { MathText } from '@/components/ui/MathText';
import { QuestionTablesBlock } from '@/components/ui/QuestionTablesBlock';
import { OptionVisualInline, QuestionVisualPanel } from '@/components/ui/QuestionVisualPanel';
import { getDeduplicatedQuestionVisualIds, SharedContextCard } from '@/components/ui/SharedContextCard';
import { ResizablePanels } from '@/components/ui/ResizablePanels';
import { RoadmapScopeBanner } from '@/components/ui/RoadmapScopeBanner';
import type { RoadmapPracticeScope } from '@/lib/roadmapScope';
import { Tabs } from '@/components/ui/Tabs';
import { AnswerPaneFrame, WorkspaceActionToolbar } from '@/components/ui/WorkspaceActionToolbar';
import { ProgressiveHints } from '@/features/practice/ProgressiveHints';
import { KnowledgeDrawer } from '@/features/practice/KnowledgeDrawer';

interface FinalTheoryWorkspaceProps {
  questions: FinalTheoryQuestion[];
  knowledgeArticles: KnowledgeArticle[];
  activeQuestionId: string;
  onSelectQuestion: (id: string) => void;
  drafts: Record<string, QuestionDraft>;
  onUpdateDraft: (draft: QuestionDraft) => void;
  onOpenFullLesson: (articleId: string) => void;
  onGradedAttempt?: (question: FinalTheoryQuestion, answerInput: string, result: DemoGradeResult) => void;
  roadmapScope?: RoadmapPracticeScope | null;
  onClearRoadmapScope?: () => void;
}

function createDefaultDraft(
  questionId: string,
  answerContractVersion = 1,
  contentRevision = 1,
): QuestionDraft {
  return {
    questionId,
    answerInput: '',
    scratchpad: '',
    revealedHintLevel: 0,
    collapsedHints: { 1: true, 2: true, 3: true },
    bookmarked: false,
    answerContractVersion,
    contentRevision,
    updatedAt: Date.now(),
  };
}

const ROLE_BADGE_LABELS: Record<string, string> = {
  active_real: 'Đề thật',
  active_variant: 'Biến thể',
  optional_supplement: 'Bổ trợ',
};

const CHAPTER_SHORT_PILLS: { id: string; label: string }[] = [
  { id: 'all', label: 'Tất cả' },
  { id: 'ch1-2', label: 'Ch.1–2' },
  { id: 'ch3', label: 'Ch.3' },
  { id: 'ch4', label: 'Ch.4' },
  { id: 'ch5', label: 'Ch.5' },
  { id: 'ch6', label: 'Ch.6' },
];

export function FinalTheoryWorkspace({
  questions,
  knowledgeArticles,
  activeQuestionId,
  onSelectQuestion,
  drafts,
  onUpdateDraft,
  onOpenFullLesson,
  onGradedAttempt,
  roadmapScope,
  onClearRoadmapScope,
}: FinalTheoryWorkspaceProps) {
  const [chapterFilter, setChapterFilter] = useState<string>('all');
  const [batchFilter, setBatchFilter] = useState<string>('all');
  const [roleFilter, setRoleFilter] = useState<string>('active_real');
  const [tierFilter, setTierFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [filtersExpanded, setFiltersExpanded] = useState<boolean>(false);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [drawerArticleId, setDrawerArticleId] = useState<string | undefined>(undefined);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);
  const [mobileTab, setMobileTab] = useState<'prompt' | 'answer' | 'hints'>('prompt');
  const [isMobileStack, setIsMobileStack] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 960 : false,
  );

  const leftPaneRef = useRef<HTMLDivElement>(null);
  const rightBodyRef = useRef<HTMLDivElement>(null);
  const workspaceStackRef = useRef<HTMLDivElement>(null);
  const prevQuestionIdRef = useRef<string | null>(null);

  useEffect(() => {
    const onResize = () => setIsMobileStack(window.innerWidth <= 960);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!roadmapScope?.scopeId) return;
    setChapterFilter('all');
    setBatchFilter('all');
    setRoleFilter('all');
    setTierFilter('all');
    setTypeFilter('all');
    setStatusFilter('all');
    setSearchQuery('');
  }, [roadmapScope?.scopeId]);

  const roadmapIdSet = useMemo(
    () =>
      roadmapScope && roadmapScope.track === 'final_theory' && roadmapScope.questionIds.length > 0
        ? new Set(roadmapScope.questionIds)
        : null,
    [roadmapScope],
  );

  const filteredQuestions = useMemo(() => {
    const qNorm = normalizeVietnameseText(searchQuery);
    const list = questions.filter((q) => {
      if (roadmapIdSet && !roadmapIdSet.has(q.id)) return false;
      if (chapterFilter !== 'all' && q.chapterId !== chapterFilter) return false;
      if (batchFilter !== 'all' && FINAL_THEORY_QUESTION_BATCH[q.id] !== batchFilter) return false;
      if (roleFilter === 'real_and_variants') {
        if (q.bankRole === 'optional_supplement') return false;
      } else if (roleFilter !== 'all' && q.bankRole !== roleFilter) {
        return false;
      }
      if (tierFilter !== 'all' && q.priorityTier !== tierFilter) return false;
      if (typeFilter !== 'all' && q.type !== typeFilter) return false;
      const d = drafts[q.id];
      if (statusFilter === 'bookmarked' && !d?.bookmarked) return false;
      if (statusFilter === 'unstarted' && (d?.answerInput.trim() || d?.lastCheckStatus)) return false;
      if (statusFilter === 'correct' && d?.lastCheckStatus !== 'correct') return false;
      if (statusFilter === 'incorrect' && d?.lastCheckStatus !== 'incorrect') return false;
      if (qNorm) {
        const hay = normalizeVietnameseText(`${q.title ?? ''} ${q.prompt} ${q.source.exam ?? ''}`);
        if (!qNorm.split(' ').filter(Boolean).every((t) => hay.includes(t))) return false;
      }
      return true;
    });
    return list.sort(compareFinalQuestionPriority);
  }, [questions, roadmapIdSet, chapterFilter, batchFilter, roleFilter, tierFilter, typeFilter, statusFilter, searchQuery, drafts]);

  const activeIndex = Math.max(
    0,
    filteredQuestions.findIndex((q) => q.id === activeQuestionId),
  );
  const activeQuestion =
    filteredQuestions.find((q) => q.id === activeQuestionId) ?? filteredQuestions[0];

  useEffect(() => {
    if (activeQuestion && activeQuestion.id !== activeQuestionId) {
      onSelectQuestion(activeQuestion.id);
    }
  }, [activeQuestion, activeQuestionId, onSelectQuestion]);

  useEffect(() => {
    if (!activeQuestion) return;
    if (prevQuestionIdRef.current !== null && prevQuestionIdRef.current !== activeQuestion.id) {
      if (leftPaneRef.current) leftPaneRef.current.scrollTop = 0;
      if (rightBodyRef.current) rightBodyRef.current.scrollTop = 0;
      if (isMobileStack && workspaceStackRef.current) {
        workspaceStackRef.current.scrollIntoView({ block: 'start', behavior: 'auto' });
      }
      setSaveFeedback(null);
      setDrawerArticleId(activeQuestion.relatedKnowledgeIds[0]);
    }
    prevQuestionIdRef.current = activeQuestion.id;
  }, [activeQuestion, isMobileStack]);

  const draft = activeQuestion
    ? drafts[activeQuestion.id] ??
      createDefaultDraft(
        activeQuestion.id,
        activeQuestion.answerContractVersion ?? 1,
        activeQuestion.contentRevision ?? 1,
      )
    : createDefaultDraft('');

  const stampContract = (next: QuestionDraft): QuestionDraft =>
    activeQuestion
      ? {
          ...next,
          answerContractVersion: Math.max(
            next.answerContractVersion ?? 1,
            activeQuestion.answerContractVersion ?? 1,
          ),
          contentRevision: Math.max(
            next.contentRevision ?? 1,
            activeQuestion.contentRevision ?? 1,
          ),
        }
      : next;

  const handleAnswerChange = (nextInput: string) => {
    if (!activeQuestion) return;
    onUpdateDraft(stampContract(updateDraftAnswerInput(draft, nextInput)));
    setSaveFeedback(null);
  };

  const handleCheck = () => {
    if (!activeQuestion) return;
    const res = gradeFinalTheoryQuestion(activeQuestion, draft.answerInput);
    const nextDraft = stampContract(applyDraftCheckResult(draft, draft.answerInput, res));
    onUpdateDraft(nextDraft);
    onGradedAttempt?.(activeQuestion, draft.answerInput, res);
  };

  const handleToggleBookmark = () => {
    if (!activeQuestion) return;
    const now = Date.now();
    onUpdateDraft(
      stampContract({
        ...draft,
        bookmarked: !draft.bookmarked,
        bookmarkedUpdatedAt: now,
        updatedAt: now,
      }),
    );
  };

  const resetFilters = () => {
    setChapterFilter('all');
    setBatchFilter('all');
    setRoleFilter('active_real');
    setTierFilter('all');
    setTypeFilter('all');
    setStatusFilter('all');
    setSearchQuery('');
  };

  const hasFilters =
    chapterFilter !== 'all' ||
    batchFilter !== 'all' ||
    roleFilter !== 'active_real' ||
    tierFilter !== 'all' ||
    typeFilter !== 'all' ||
    statusFilter !== 'all' ||
    searchQuery.trim().length > 0;

  const navItems: QuestionNavItem[] = useMemo(
    () =>
      filteredQuestions.map((q, idx) => {
        const d = drafts[q.id];
        const status: QuestionNavItem['status'] = d?.lastCheckStatus
          ? d.lastCheckStatus
          : d?.answerInput.trim()
            ? 'in_progress'
            : undefined;
        return {
          id: q.id,
          shortLabel: String(idx + 1),
          title: q.title,
          status,
          bookmarked: Boolean(d?.bookmarked),
        };
      }),
    [filteredQuestions, drafts],
  );

  const relatedArticles = useMemo(() => {
    if (!activeQuestion) return [];
    const byId = new Map(knowledgeArticles.map((a) => [a.id, a]));
    return activeQuestion.relatedKnowledgeIds
      .map((id) => byId.get(id))
      .filter((a): a is KnowledgeArticle => Boolean(a));
  }, [activeQuestion, knowledgeArticles]);

  const activeDrawerArticle =
    relatedArticles.find((a) => a.id === drawerArticleId) ??
    relatedArticles[0] ??
    null;

  const filtersBar = (
    <div className="practice-filter-bar" role="region" aria-label="Bộ lọc bài tập Cuối kỳ Lý thuyết">
      <div className="practice-filter-top">
        <div className="practice-mode-pills" role="group" aria-label="Lọc nhanh theo chương">
          {CHAPTER_SHORT_PILLS.map((ch) => (
            <button
              key={ch.id}
              type="button"
              className={`library-filter-pill ${chapterFilter === ch.id ? 'library-filter-pill--active' : ''}`.trim()}
              onClick={() => setChapterFilter(ch.id)}
            >
              {ch.label}
            </button>
          ))}
        </div>

        <div className="practice-mode-pills" role="group" aria-label="Phạm vi đề thi thật">
          {(
            [
              { id: 'active_real', label: 'Đề thi thật' },
              { id: 'real_and_variants', label: 'Đề thật + Biến thể' },
              { id: 'all', label: `Toàn bộ (${questions.length})` },
              { id: 'optional_supplement', label: 'Bổ trợ' },
            ] as const
          ).map((scopeOpt) => (
            <button
              key={scopeOpt.id}
              type="button"
              className={`library-filter-pill ${roleFilter === scopeOpt.id ? 'library-filter-pill--active' : ''}`.trim()}
              onClick={() => setRoleFilter(scopeOpt.id)}
            >
              {scopeOpt.label}
            </button>
          ))}
        </div>

        <div className="practice-filter-controls">
          <div className="practice-filter-search">
            <Input
              id="final-practice-search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Tìm câu hỏi (có/không dấu)..."
            />
          </div>
          <div className="practice-filter-actions">
            <Button
              variant={filtersExpanded ? 'primary' : 'secondary'}
              size="sm"
              onClick={() => setFiltersExpanded((v) => !v)}
            >
              <Filter size={14} />
              <span>Bộ lọc</span>
            </Button>
            {hasFilters && (
              <Button variant="ghost" size="sm" onClick={resetFilters}>
                <RotateCcw size={13} />
                <span>Xóa lọc</span>
              </Button>
            )}
            <StatusIndicator
              tone="info"
              label={`${filteredQuestions.length}/${questions.length} câu`}
              dot={false}
            />
          </div>
        </div>
      </div>

      {filtersExpanded && (
        <div className="practice-filter-grid">
          <Select
            id="final-filter-chapter"
            label="Chương"
            value={chapterFilter}
            onChange={(e) => setChapterFilter(e.target.value)}
            options={[
              { value: 'all', label: 'Tất cả chương (Ch.1–6)' },
              ...Object.entries(FINAL_THEORY_CHAPTER_LABELS).map(([value, label]) => ({
                value,
                label,
              })),
            ]}
          />
          <Select
            id="final-filter-batch"
            label="Nguồn đề"
            value={batchFilter}
            onChange={(e) => setBatchFilter(e.target.value)}
            options={[
              { value: 'all', label: 'Tất cả nguồn đã xác minh' },
              ...Object.entries(FINAL_THEORY_BATCH_LABELS).map(([value, label]) => ({
                value,
                label,
              })),
            ]}
          />
          <Select
            id="final-filter-role"
            label="Mức ưu tiên đề thật"
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
            options={[
              { value: 'active_real', label: 'Chỉ Đề thi thật (mặc định)' },
              { value: 'real_and_variants', label: 'Đề thật + Biến thể trọng tâm' },
              { value: 'all', label: 'Tất cả (Đề thật · Biến thể · Bổ trợ)' },
              { value: 'optional_supplement', label: 'Kiến thức bổ trợ' },
            ]}
          />
          <Select
            id="final-filter-tier"
            label="Tier trọng tâm"
            value={tierFilter}
            onChange={(e) => setTierFilter(e.target.value)}
            options={[
              { value: 'all', label: 'Tất cả Tier (S–C)' },
              { value: 'S', label: 'Tier S (Xuất hiện nhiều kỳ / Đề 2025)' },
              { value: 'A', label: 'Tier A (Đề thật gần đây)' },
              { value: 'B', label: 'Tier B (Đề thật lưu trữ / Biến thể)' },
              { value: 'C', label: 'Tier C (Bổ trợ nền tảng)' },
            ]}
          />
          <Select
            id="final-filter-type"
            label="Dạng câu hỏi"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            options={[
              { value: 'all', label: 'Tất cả trắc nghiệm (1 hoặc nhiều đáp án)' },
              { value: 'single_choice', label: FINAL_THEORY_TYPE_LABELS.single_choice ?? 'Trắc nghiệm 1 đáp án' },
              { value: 'multiple_choice', label: FINAL_THEORY_TYPE_LABELS.multiple_choice ?? 'Nhiều lựa chọn' },
            ]}
          />
          <Select
            id="final-filter-status"
            label="Trạng thái"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            options={[
              { value: 'all', label: 'Tất cả trạng thái' },
              { value: 'unstarted', label: 'Chưa làm' },
              { value: 'correct', label: 'Làm đúng' },
              { value: 'incorrect', label: 'Làm sai' },
              { value: 'bookmarked', label: 'Đã đánh dấu ôn lại' },
            ]}
          />
        </div>
      )}
    </div>
  );

  if (!activeQuestion) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, width: '100%' }}>
        {roadmapScope && (
          <RoadmapScopeBanner
            scope={roadmapScope}
            filteredCount={filteredQuestions.length}
            onClear={() => onClearRoadmapScope?.()}
          />
        )}
        {filtersBar}
        <div className="page-container" style={{ maxWidth: 680 }}>
          <div className="section-block" style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
            <h2>Không tìm thấy câu hỏi phù hợp</h2>
            <p style={{ color: 'var(--text-secondary)', fontSize: 'var(--text-sm)' }}>
              Bộ lọc hiện tại không khớp với câu hỏi nào trong ngân hàng Cuối kỳ Ch.1–6.
              Các bài nháp của bạn vẫn được giữ nguyên.
            </p>
            <div>
              <Button variant="secondary" onClick={resetFilters}>
                Đặt lại bộ lọc
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const hintsSection = (
    <ProgressiveHints
      key={activeQuestion.id}
      hints={activeQuestion.hints}
      revealedLevel={draft.revealedHintLevel}
      collapsed={draft.collapsedHints}
      onRevealNext={() => {
        const nextLvl = Math.min(3, draft.revealedHintLevel + 1) as 0 | 1 | 2 | 3;
        onUpdateDraft({
          ...draft,
          revealedHintLevel: nextLvl,
          collapsedHints: { ...draft.collapsedHints, [nextLvl]: false },
          updatedAt: Date.now(),
        });
      }}
      onToggleCollapse={(lvl) =>
        onUpdateDraft({
          ...draft,
          collapsedHints: {
            ...draft.collapsedHints,
            [lvl]: !draft.collapsedHints[lvl],
          },
          updatedAt: Date.now(),
        })
      }
    />
  );

  const leftPane = (
    <article className="workspace-pane workspace-pane-narrow">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.5rem',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
          <StatusIndicator
            tone="neutral"
            label={`Câu ${activeIndex + 1}/${filteredQuestions.length}`}
            dot={false}
          />
          <OriginalSourcePanel
            key={activeQuestion.id}
            source={activeQuestion.source}
            discrepancyNote={activeQuestion.discrepancyNote}
            alternateMaterialIds={activeQuestion.alternateMaterialIds}
            relatedKnowledgeIds={activeQuestion.relatedKnowledgeIds}
            mode="practice"
          />
        </div>

        <Button
          variant={drawerOpen ? 'primary' : 'secondary'}
          size="sm"
          onClick={() => {
            if (!drawerOpen) setDrawerArticleId(activeQuestion.relatedKnowledgeIds[0]);
            setDrawerOpen((v) => !v);
          }}
        >
          <BookOpen size={14} />
          <span>{drawerOpen ? 'Ẩn kiến thức' : `Xem lại kiến thức (${relatedArticles.length})`}</span>
        </Button>
      </div>

      <div>
        <h2 className="practice-question-title">
          <MathText text={activeQuestion.title} inline />
        </h2>
        <p className="practice-meta-inline">
          {FINAL_THEORY_CHAPTER_LABELS[activeQuestion.chapterId] ?? activeQuestion.chapterId} ·{' '}
          {FINAL_THEORY_TYPE_LABELS[activeQuestion.type] ?? activeQuestion.type}
        </p>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap', marginTop: '0.35rem' }}>
          {activeQuestion.bankRole && (
            <span className="priority-pill">
              {ROLE_BADGE_LABELS[activeQuestion.bankRole] ?? activeQuestion.bankRole}
            </span>
          )}
          {activeQuestion.priorityTier && (
            <span className={`priority-pill priority-pill--${activeQuestion.priorityTier}`}>
              Tier {activeQuestion.priorityTier}
            </span>
          )}
          {(activeQuestion.independentExamFrequency ?? 1) >= 2 && (
            <span className="priority-pill priority-pill--S">
              Xuất hiện {activeQuestion.independentExamFrequency} kỳ
            </span>
          )}
        </div>
        {activeQuestion.sourceOccurrences && activeQuestion.sourceOccurrences.length > 1 && (
          <div className="source-occurrences-strip">
            <span>Nguồn xuất hiện:</span>
            {activeQuestion.sourceOccurrences.map((occ) => (
              <span key={`${occ.examId}-${occ.originalQuestionNumber}`} className="question-visual-card__page">
                {occ.semester} {occ.originalQuestionNumber}
              </span>
            ))}
          </div>
        )}
      </div>

      <SharedContextCard contextId={activeQuestion.sharedContextId} />

      <MathText text={activeQuestion.prompt} />

      <QuestionVisualPanel
        assetIds={getDeduplicatedQuestionVisualIds(
          activeQuestion.visualAssetIds,
          activeQuestion.sharedContextId,
        )}
      />

      <QuestionTablesBlock tables={activeQuestion.tableData} />

      {Boolean(draft.lastCheckStatus) && activeQuestion.discrepancyNote && (
        <FeedbackMessage tone="info">
          Lưu ý đối chiếu nguồn: {activeQuestion.discrepancyNote}
        </FeedbackMessage>
      )}

      {!isMobileStack && hintsSection}
    </article>
  );

  const rightPane = (
    <AnswerPaneFrame
      scrollRef={rightBodyRef}
      ariaLabel="Bài làm của bạn"
      toolbar={
        <WorkspaceActionToolbar
          title="Bài làm của bạn"
          currentIndex={activeIndex}
          totalCount={filteredQuestions.length}
          onPrev={() => {
            if (activeIndex > 0) onSelectQuestion(filteredQuestions[activeIndex - 1].id);
          }}
          onNext={() => {
            if (activeIndex >= 0 && activeIndex < filteredQuestions.length - 1) {
              onSelectQuestion(filteredQuestions[activeIndex + 1].id);
            }
          }}
          prevLabel="Câu trước"
          nextLabel="Câu tiếp"
          toggle={{
            variant: 'bookmark',
            active: Boolean(draft.bookmarked),
            label: 'Đánh dấu ôn lại',
            activeLabel: 'Đã đánh dấu ôn lại',
            onToggle: handleToggleBookmark,
          }}
          extraActions={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                onUpdateDraft({ ...draft, updatedAt: Date.now() });
                setSaveFeedback('Đã lưu nháp cục bộ.');
              }}
            >
              <Save size={14} />
              <span>Lưu nháp</span>
            </Button>
          }
          primaryAction={{
            label: 'Kiểm tra đáp án',
            onClick: handleCheck,
            icon: <Check size={14} />,
          }}
        />
      }
    >

        {activeQuestion.type === 'single_choice' && (
          <div className="choice-list" role="radiogroup" aria-label="Chọn một đáp án">
            {getPracticeOptions(
              activeQuestion.id,
              activeQuestion.options,
              activeQuestion.disableOptionShuffle,
            ).map((opt, idx) => {
              const selected = draft.answerInput === opt.id;
              const letter = String.fromCharCode(65 + idx);
              const optVisualId = activeQuestion.optionVisualAssets?.[opt.id];
              const sharedStyle = {
                textAlign: 'left' as const,
                padding: '0.7rem 0.85rem',
                borderRadius: 'var(--radius-md)',
                border: selected ? '1.5px solid var(--accent)' : '1px solid var(--border-default)',
                backgroundColor: selected ? 'var(--accent-tint)' : 'var(--bg-surface)',
                color: 'var(--text-primary)',
                cursor: 'pointer',
                display: 'flex',
                gap: '0.65rem',
                alignItems: 'flex-start',
                width: '100%',
              };
              const innerContent = (
                <>
                  <strong className="font-mono" style={{ minWidth: 22 }}>{letter}.</strong>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <MathText text={opt.text} />
                    {optVisualId && <OptionVisualInline assetId={optVisualId} />}
                  </div>
                </>
              );
              return optVisualId ? (
                <div
                  key={opt.id}
                  role="radio"
                  aria-checked={selected}
                  tabIndex={0}
                  onClick={() => handleAnswerChange(opt.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleAnswerChange(opt.id);
                    }
                  }}
                  className={`choice-item ${selected ? 'choice-item--selected' : ''}`.trim()}
                  style={sharedStyle}
                >
                  {innerContent}
                </div>
              ) : (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleAnswerChange(opt.id)}
                  aria-pressed={selected}
                  className={`choice-item ${selected ? 'choice-item--selected' : ''}`.trim()}
                  style={sharedStyle}
                >
                  {innerContent}
                </button>
              );
            })}
          </div>
        )}

        {activeQuestion.type === 'multiple_choice' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', margin: 0 }}>
              Chọn tất cả các phương án đúng:
            </p>
            {getPracticeOptions(
              activeQuestion.id,
              activeQuestion.options,
              activeQuestion.disableOptionShuffle,
            ).map((opt, idx) => {
              const selectedIds = parseMultiChoiceInput(draft.answerInput);
              const selected = selectedIds.includes(opt.id);
              const letter = String.fromCharCode(65 + idx);
              const optVisualId = activeQuestion.optionVisualAssets?.[opt.id];
              return (
                <label
                  key={opt.id}
                  style={{
                    padding: '0.7rem 0.85rem',
                    borderRadius: 'var(--radius-md)',
                    border: selected ? '1.5px solid var(--accent)' : '1px solid var(--border-default)',
                    backgroundColor: selected ? 'var(--accent-tint)' : 'var(--bg-surface)',
                    cursor: 'pointer',
                    display: 'flex',
                    gap: '0.65rem',
                    alignItems: 'flex-start',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={selected}
                    onChange={() => {
                      const next = selected
                        ? selectedIds.filter((x) => x !== opt.id)
                        : [...selectedIds, opt.id];
                      handleAnswerChange(serializeMultiChoiceInput(next));
                    }}
                    style={{ marginTop: '0.25rem' }}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <strong className="font-mono" style={{ marginRight: 6 }}>{letter}.</strong>
                    <MathText text={opt.text} />
                    {optVisualId && <OptionVisualInline assetId={optVisualId} />}
                  </div>
                </label>
              );
            })}
          </div>
        )}

        {activeQuestion.type === 'numeric_answer' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', maxWidth: 340 }}>
            <Input
              id="final-numeric-input"
              label={activeQuestion.inputHint ?? 'Nhập giá trị số'}
              value={draft.answerInput}
              onChange={(e) => handleAnswerChange(e.target.value)}
              placeholder="Ví dụ: 5"
            />
            {activeQuestion.answer.unit && (
              <span style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', paddingTop: '1.35rem' }}>
                {activeQuestion.answer.unit}
              </span>
            )}
          </div>
        )}

        {activeQuestion.type === 'short_answer' && (
          <div style={{ maxWidth: 460 }}>
            <Input
              id="final-short-input"
              label={activeQuestion.inputHint ?? 'Nhập câu trả lời ngắn'}
              value={draft.answerInput}
              onChange={(e) => handleAnswerChange(e.target.value)}
              placeholder="Nhập đáp án..."
            />
          </div>
        )}

        {(activeQuestion.type === 'structured_answer' ||
          activeQuestion.type === 'worked_solution') && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
            {activeQuestion.type === 'structured_answer' && (
              <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                Định dạng mong đợi: <code className="inline-code">{activeQuestion.expectedFormat}</code>
              </div>
            )}
            <textarea
              className="ui-textarea font-mono"
              rows={7}
              value={draft.answerInput}
              onChange={(e) => handleAnswerChange(e.target.value)}
              placeholder="Trình bày kết quả các bảng / bước giải của bạn tại đây..."
            />
          </div>
        )}

        {(activeQuestion.type === 'numeric_answer' ||
          activeQuestion.type === 'short_answer' ||
          activeQuestion.type === 'single_choice' ||
          activeQuestion.type === 'multiple_choice') && (
          <CollapsibleScratchpad
            id={`final-scratch-${activeQuestion.id}`}
            label="Vùng nháp tính toán (lưu tự động)"
            value={draft.scratchpad}
            onChange={(val) =>
              onUpdateDraft({ ...draft, scratchpad: val, updatedAt: Date.now() })
            }
            placeholder="Ghi công thức trung gian, tính Disk I/O, hay khóa ứng viên..."
          />
        )}

        {draft.legacyHistoricalAnswers && draft.legacyHistoricalAnswers.length > 0 && (
          <details
            style={{
              fontSize: 'var(--text-xs)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-sm)',
              padding: '0.5rem 0.7rem',
              backgroundColor: 'var(--bg-subtle)',
            }}
          >
            <summary style={{ cursor: 'pointer', fontWeight: 600, color: 'var(--text-secondary)' }}>
              Lịch sử bài làm trước nâng cấp ({draft.legacyHistoricalAnswers.length} bản ghi)
            </summary>
            <div style={{ display: 'grid', gap: '0.35rem', marginTop: '0.45rem' }}>
              {draft.legacyHistoricalAnswers.map((item, idx) => (
                <div key={`${item.legacyQuestionId}-${idx}`} style={{ color: 'var(--text-secondary)' }}>
                  <span className="font-mono">
                    [{item.legacyQuestionId} · {item.previousType} → {item.targetQuestionId}]
                  </span>{' '}
                  Đáp án cũ: <code className="inline-code">{item.answerInput}</code>
                  {item.lastCheckMessage ? ` (${item.lastCheckMessage})` : ''}
                </div>
              ))}
            </div>
          </details>
        )}

        {saveFeedback && (
          <FeedbackMessage tone="info">{saveFeedback}</FeedbackMessage>
        )}

        {draft.lastCheckStatus && draft.lastCheckMessage && (
          <FeedbackMessage
            tone={
              draft.lastCheckStatus === 'correct'
                ? 'success'
                : draft.lastCheckStatus === 'incorrect'
                  ? 'error'
                  : draft.lastCheckStatus === 'manual_review'
                    ? 'info'
                    : 'warning'
            }
          >
            <MathText text={draft.lastCheckMessage} />
          </FeedbackMessage>
        )}

        {draft.lastCheckStatus === 'manual_review' && activeQuestion.type === 'structured_answer' && (
          <div
            style={{
              padding: '0.85rem',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--border-default)',
              backgroundColor: 'var(--bg-canvas)',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.6rem',
            }}
          >
            <div style={{ fontWeight: 600, fontSize: 'var(--text-sm)' }}>Đáp án chuẩn để tự đối chiếu</div>
            <div
              style={{
                padding: '0.65rem 0.75rem',
                borderRadius: 'var(--radius-sm)',
                backgroundColor: 'var(--bg-code)',
                border: '1px solid var(--border-default)',
                fontSize: 'var(--text-sm)',
                lineHeight: 1.6,
              }}
            >
              <MathText text={formatFinalCorrectAnswer(activeQuestion)} />
            </div>
            {activeQuestion.answer.sampleSteps && activeQuestion.answer.sampleSteps.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: 'var(--text-xs)' }}>
                <strong>Các bước tham khảo:</strong>
                {activeQuestion.answer.sampleSteps.map((step, sIdx) => (
                  <MathText key={sIdx} text={`${sIdx + 1}. ${step}`} />
                ))}
              </div>
            )}
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <Button
                size="sm"
                variant={draft.selfAssessmentStatus === 'passed' ? 'primary' : 'secondary'}
                onClick={() =>
                  onUpdateDraft({
                    ...draft,
                    selfAssessmentStatus: 'passed',
                    updatedAt: Date.now(),
                  })
                }
              >
                <CheckCircle2 size={14} />
                <span>Tự đánh giá: Đạt</span>
              </Button>
              <Button
                size="sm"
                variant={draft.selfAssessmentStatus === 'needs_review' ? 'primary' : 'secondary'}
                onClick={() =>
                  onUpdateDraft({
                    ...draft,
                    selfAssessmentStatus: 'needs_review',
                    updatedAt: Date.now(),
                  })
                }
              >
                <AlertTriangle size={13} />
                <span>Cần ôn lại</span>
              </Button>
            </div>
          </div>
        )}
    </AnswerPaneFrame>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, width: '100%' }}>
      {roadmapScope && (
        <RoadmapScopeBanner
          scope={roadmapScope}
          filteredCount={filteredQuestions.length}
          onClear={() => onClearRoadmapScope?.()}
        />
      )}
      {filtersBar}
      <div
        ref={workspaceStackRef}
        className="workspace-mobile-stack"
        style={{ display: 'flex', flex: 1, minHeight: 0, width: '100%' }}
      >
        <QuestionNavigation
          items={navItems}
          activeId={activeQuestion.id}
          onSelect={onSelectQuestion}
        />

        {isMobileStack ? (
          <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
            <div className="mobile-workspace-tabs">
              <Tabs
                ariaLabel="Chuyển nhanh phần bài tập Cuối kỳ"
                activeId={mobileTab}
                onChange={setMobileTab}
                items={[
                  { id: 'prompt', label: 'Đề bài' },
                  { id: 'answer', label: 'Trả lời' },
                  { id: 'hints', label: `Gợi ý (${draft.revealedHintLevel}/3)` },
                ]}
              />
            </div>
            {mobileTab === 'prompt' && leftPane}
            {mobileTab === 'answer' && rightPane}
            {mobileTab === 'hints' && <div className="workspace-pane">{hintsSection}</div>}
          </div>
        ) : (
          <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex' }}>
            <div style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
              <ResizablePanels
                left={leftPane}
                right={rightPane}
                initialLeftPercent={46}
                storageKey="split.final-theory"
                leftPaneRef={leftPaneRef}
              />
            </div>
            <KnowledgeDrawer
              open={drawerOpen}
              onClose={() => setDrawerOpen(false)}
              article={activeDrawerArticle}
              relatedArticles={relatedArticles}
              onSelectArticle={(id) => setDrawerArticleId(id)}
              onOpenFullLesson={(id) => {
                setDrawerOpen(false);
                onOpenFullLesson(id);
              }}
            />
          </div>
        )}

        {isMobileStack && (
          <KnowledgeDrawer
            open={drawerOpen}
            onClose={() => setDrawerOpen(false)}
            article={activeDrawerArticle}
            relatedArticles={relatedArticles}
            onSelectArticle={(id) => setDrawerArticleId(id)}
            onOpenFullLesson={(id) => {
              setDrawerOpen(false);
              onOpenFullLesson(id);
            }}
          />
        )}
      </div>
    </div>
  );
}
