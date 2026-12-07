import { useMemo, useState } from 'react';
import {
  ArrowRight,
  Bookmark,
  BookOpen,
  CheckCircle2,
  Code2,
  History,
  Search,
  X,
} from 'lucide-react';
import type {
  Chapter4Question,
  ExamTrack,
  FinalTheoryQuestion,
  MistakeRecord,
  QuestionDraft,
  QuestionType,
  SqlDemoQuestion,
  SqlDraft,
  SqlMistakeCategory,
} from '@/types/spec';
import {
  ALL_FINAL_THEORY_INCLUDING_ARCHIVE_BY_ID,
  FINAL_THEORY_BY_ID,
  FINAL_THEORY_TYPE_LABELS,
} from '@/data/finalTheoryBank';
import { resolveLegacyFinalQuestionId } from '@/data/legacyFinalMappings';
import { normalizeVietnameseText } from '@/data/knowledgeLibrary';
import { CH4_BY_ID } from '@/data/questionBank';
import { formatFinalUserAnswer } from '@/lib/finalTheoryGrader';
import { QuestionVisualPanel } from '@/components/ui/QuestionVisualPanel';
import { getDeduplicatedQuestionVisualIds, SharedContextCard } from '@/components/ui/SharedContextCard';
import {
  deriveMistakeDisplayState,
  inferMistakeExamTrack,
  MISTAKE_DISPLAY_STATE_META,
  SQL_ERROR_CATEGORY_LABELS,
  type MistakeDisplayState,
} from '@/lib/mistakeService';
import { formatTopicLabel } from '@/lib/topicLabels';
import { CH4_TYPE_LABELS } from '@/features/practice/TheoryWorkspace';
import { Button } from '@/components/ui/Button';
import { CodeExample, useReviewSqlWordWrap } from '@/components/ui/CodeExample';
import { EmptyState } from '@/components/ui/EmptyState';
import { SourceLabel, StatusIndicator } from '@/components/ui/FeedbackAndNav';
import { Input, Select } from '@/components/ui/FormControls';
import { MathText } from '@/components/ui/MathText';
import { OriginalSourcePanel } from '@/components/ui/OriginalSourcePanel';
import { PageHeader } from '@/components/ui/PageHeader';
import { Tabs } from '@/components/ui/Tabs';

interface MistakeNotebookScreenProps {
  questions: (Chapter4Question | FinalTheoryQuestion)[];
  sqlQuestions?: SqlDemoQuestion[];
  drafts: Record<string, QuestionDraft>;
  sqlDrafts?: Record<string, SqlDraft>;
  mistakeRecords: Record<string, MistakeRecord>;
  onUpdateMistake: (record: MistakeRecord) => void;
  onOpenQuestion: (questionId: string) => void;
  onOpenKnowledge: (articleId: string) => void;
  onOpenSqlPattern?: (patternId: string) => void;
}

const EXAM_TRACK_META: Record<ExamTrack, { label: string; tone: 'info' | 'warning' | 'neutral' }> = {
  gk2: { label: 'GK2 Lý thuyết', tone: 'info' },
  sql_lab: { label: 'CK Lab SQL', tone: 'warning' },
  final_theory: { label: 'CK Lý thuyết', tone: 'neutral' },
};

const ALL_QUESTION_TYPE_LABELS: Partial<Record<QuestionType, string>> = {
  ...CH4_TYPE_LABELS,
  ...FINAL_THEORY_TYPE_LABELS,
  sql: 'Truy vấn SQL (MySQL 8.4)',
};

function formatTopicDisplay(slug: string): string {
  return formatTopicLabel(slug);
}

export function MistakeNotebookScreen({
  questions,
  sqlQuestions = [],
  drafts,
  sqlDrafts = {},
  mistakeRecords,
  onUpdateMistake,
  onOpenQuestion,
  onOpenKnowledge,
  onOpenSqlPattern,
}: MistakeNotebookScreenProps) {
  const [trackTab, setTrackTab] = useState<'all' | ExamTrack>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [topicFilter, setTopicFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState<'all' | QuestionType>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | MistakeDisplayState | 'bookmarked'>('all');
  const [sqlCategoryFilter, setSqlCategoryFilter] = useState<'all' | SqlMistakeCategory>('all');
  const [expandedHistoryId, setExpandedHistoryId] = useState<string | null>(null);
  const [reviewSqlWordWrap, setReviewSqlWordWrap] = useReviewSqlWordWrap();

  const trackSets = useMemo(
    () => ({
      ch4Ids: new Set(Object.keys(CH4_BY_ID)),
      finalIds: new Set(Object.keys(ALL_FINAL_THEORY_INCLUDING_ARCHIVE_BY_ID)),
      sqlIds: new Set(sqlQuestions.map((q) => q.id)),
    }),
    [sqlQuestions],
  );

  const qById = useMemo(() => {
    const map: Record<string, Chapter4Question | FinalTheoryQuestion | SqlDemoQuestion> = {
      ...ALL_FINAL_THEORY_INCLUDING_ARCHIVE_BY_ID,
    };
    for (const q of questions) map[q.id] = q;
    for (const q of sqlQuestions) map[q.id] = q;
    return map;
  }, [questions, sqlQuestions]);

  const records = useMemo(() => {
    return Object.values(mistakeRecords)
      .filter((r) => Boolean(qById[r.questionId]))
      .map((r) => ({
        rec: r,
        track: inferMistakeExamTrack(r, trackSets),
        displayState: deriveMistakeDisplayState(r),
      }))
      .sort((a, b) => b.rec.lastWrongAt - a.rec.lastWrongAt);
  }, [mistakeRecords, qById, trackSets]);

  const bookmarkedOnly = useMemo(() => {
    const out: Array<{
      question: Chapter4Question | FinalTheoryQuestion | SqlDemoQuestion;
      track: ExamTrack;
      draftPreview: string;
    }> = [];
    for (const q of questions) {
      if (drafts[q.id]?.bookmarked && !mistakeRecords[q.id]) {
        const track: ExamTrack = FINAL_THEORY_BY_ID[q.id] ? 'final_theory' : 'gk2';
        out.push({
          question: q,
          track,
          draftPreview: drafts[q.id]?.answerInput ?? '',
        });
      }
    }
    for (const q of sqlQuestions) {
      if (sqlDrafts[q.id]?.bookmarked && !mistakeRecords[q.id]) {
        out.push({
          question: q,
          track: 'sql_lab',
          draftPreview: sqlDrafts[q.id]?.code ?? '',
        });
      }
    }
    return out;
  }, [questions, sqlQuestions, drafts, sqlDrafts, mistakeRecords]);

  const tabCounts = useMemo(() => {
    const counts: Record<'all' | ExamTrack, number> = {
      all: records.length + bookmarkedOnly.length,
      gk2: 0,
      sql_lab: 0,
      final_theory: 0,
    };
    for (const item of records) counts[item.track] += 1;
    for (const item of bookmarkedOnly) counts[item.track] += 1;
    return counts;
  }, [records, bookmarkedOnly]);

  const availableTopics = useMemo(() => {
    const slugs = new Set<string>();
    for (const item of records) {
      if (trackTab !== 'all' && item.track !== trackTab) continue;
      for (const t of item.rec.topicIds ?? []) slugs.add(t);
    }
    for (const item of bookmarkedOnly) {
      if (trackTab !== 'all' && item.track !== trackTab) continue;
      for (const t of item.question.topicIds ?? []) slugs.add(t);
    }
    return Array.from(slugs)
      .map((id) => ({ value: id, label: formatTopicDisplay(id) }))
      .sort((a, b) => a.label.localeCompare(b.label, 'vi'));
  }, [records, bookmarkedOnly, trackTab]);

  const availableTypes = useMemo(() => {
    const types = new Set<QuestionType>();
    for (const item of records) {
      if (trackTab === 'all' || item.track === trackTab) {
        types.add(item.rec.questionType);
      }
    }
    for (const item of bookmarkedOnly) {
      if (trackTab === 'all' || item.track === trackTab) {
        types.add(item.question.type);
      }
    }
    return Array.from(types).map((t) => ({
      value: t,
      label: ALL_QUESTION_TYPE_LABELS[t] ?? 'Bài tập khác',
    }));
  }, [records, bookmarkedOnly, trackTab]);

  const normalizedQuery = normalizeVietnameseText(searchQuery);

  const filteredRecords = useMemo(() => {
    if (statusFilter === 'bookmarked') return [];
    return records.filter(({ rec, track, displayState }) => {
      if (trackTab !== 'all' && track !== trackTab) return false;
      if (typeFilter !== 'all' && rec.questionType !== typeFilter) return false;
      if (topicFilter !== 'all' && !(rec.topicIds ?? []).includes(topicFilter)) return false;
      if (statusFilter !== 'all' && displayState !== statusFilter) return false;
      if (sqlCategoryFilter !== 'all' && rec.sqlErrorCategory !== sqlCategoryFilter) return false;
      if (normalizedQuery) {
        const q = qById[rec.questionId];
        const haystack = normalizeVietnameseText(
          [
            q?.title ?? '',
            q?.prompt ?? '',
            rec.sourceLabel,
            rec.gradingFeedback,
            rec.personalNote,
            ...(rec.topicIds ?? []).map(formatTopicDisplay),
            rec.sqlErrorCategory ? SQL_ERROR_CATEGORY_LABELS[rec.sqlErrorCategory] : '',
          ].join(' '),
        );
        const tokens = normalizedQuery.split(' ').filter(Boolean);
        if (!tokens.every((tok) => haystack.includes(tok))) return false;
      }
      return true;
    });
  }, [
    records,
    qById,
    trackTab,
    typeFilter,
    topicFilter,
    statusFilter,
    sqlCategoryFilter,
    normalizedQuery,
  ]);

  const filteredBookmarkedOnly = useMemo(() => {
    if (statusFilter !== 'all' && statusFilter !== 'bookmarked') return [];
    if (sqlCategoryFilter !== 'all') return [];
    return bookmarkedOnly.filter(({ question, track }) => {
      if (trackTab !== 'all' && track !== trackTab) return false;
      if (typeFilter !== 'all' && question.type !== typeFilter) return false;
      if (topicFilter !== 'all' && !(question.topicIds ?? []).includes(topicFilter)) return false;
      if (normalizedQuery) {
        const haystack = normalizeVietnameseText(
          [
            question.title,
            question.prompt,
            ...(question.topicIds ?? []).map(formatTopicDisplay),
          ].join(' '),
        );
        const tokens = normalizedQuery.split(' ').filter(Boolean);
        if (!tokens.every((tok) => haystack.includes(tok))) return false;
      }
      return true;
    });
  }, [bookmarkedOnly, trackTab, typeFilter, topicFilter, statusFilter, sqlCategoryFilter, normalizedQuery]);

  const showSqlCategoryFilter = trackTab === 'all' || trackTab === 'sql_lab';

  return (
    <div className="page-container">
      <PageHeader
        title="Sổ tay lỗi sai & Ôn lại"
        subtitle="Tổng hợp tự động câu làm sai từ cả 6 luồng (Luyện tập & Thi thử của GK2, CK Lab MySQL 8.4 và CK Lý thuyết). Không ghi lỗi kết nối/timeout hay câu bỏ trống; giữ toàn bộ lịch sử sai kể cả khi bạn làm đúng lại."
        actions={
          <>
            <StatusIndicator tone="error" label={`${records.length} câu từng sai`} dot={false} />
            <StatusIndicator tone="warning" label={`${bookmarkedOnly.length} câu đánh dấu`} dot={false} />
          </>
        }
      />

      <div style={{ marginBottom: '0.85rem' }}>
        <Tabs<'all' | ExamTrack>
          ariaLabel="Phân loại sổ tay lỗi sai theo kỳ thi"
          activeId={trackTab}
          onChange={(next) => {
            setTrackTab(next);
            setTopicFilter('all');
            setTypeFilter('all');
            if (next !== 'sql_lab' && next !== 'all') {
              setSqlCategoryFilter('all');
            }
          }}
          items={[
            { id: 'all', label: `Tất cả (${tabCounts.all})` },
            { id: 'gk2', label: `GK2 Lý thuyết (${tabCounts.gk2})` },
            { id: 'sql_lab', label: `CK Lab SQL (${tabCounts.sql_lab})` },
            { id: 'final_theory', label: `CK Lý thuyết (${tabCounts.final_theory})` },
          ]}
        />
      </div>

      <section
        className="section-block"
        style={{ marginBottom: '1.1rem', display: 'grid', gap: '0.75rem' }}
        aria-label="Bộ lọc sổ tay lỗi sai"
      >
        <div className="ui-field">
          <label className="ui-field-label" htmlFor="mistake-search">
            Tìm nhanh theo tiêu đề, nhận xét hoặc ghi chú
          </label>
          <div className="library-search-wrap">
            <Search size={14} className="library-search-icon" aria-hidden="true" />
            <input
              id="mistake-search"
              className="ui-input library-search-input"
              placeholder="Nhập từ khóa (VD: khóa ứng viên, JOIN, EXISTS, B+Tree, trigger...)"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery && (
              <button
                type="button"
                className="library-search-clear"
                aria-label="Xóa từ khóa tìm kiếm"
                onClick={() => setSearchQuery('')}
              >
                <X size={13} />
              </button>
            )}
          </div>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
            gap: '0.7rem',
          }}
        >
          <Select
            id="mistake-filter-topic"
            label="Chủ đề"
            value={topicFilter}
            options={[
              { value: 'all', label: 'Mọi chủ đề' },
              ...availableTopics,
            ]}
            onChange={(e) => setTopicFilter(e.target.value)}
          />
          <Select
            id="mistake-filter-type"
            label="Dạng bài"
            value={typeFilter}
            options={[
              { value: 'all', label: 'Tất cả dạng bài' },
              ...availableTypes,
            ]}
            onChange={(e) => setTypeFilter(e.target.value as typeof typeFilter)}
          />
          <Select
            id="mistake-filter-status"
            label="Trạng thái ôn"
            value={statusFilter}
            options={[
              { value: 'all', label: 'Tất cả trạng thái' },
              { value: 'unresolved', label: 'Chưa ôn' },
              { value: 'reattempted', label: 'Đã làm lại' },
              { value: 'self_reviewed', label: 'Đã tự đánh dấu ôn' },
              { value: 'practiced_correct', label: 'Đã chấm đúng' },
              { value: 'mastered', label: 'Đã khắc phục' },
              { value: 'bookmarked', label: 'Chỉ đánh dấu ôn lại' },
            ]}
            onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
          />
          {showSqlCategoryFilter && (
            <Select
              id="mistake-filter-sql-category"
              label="Nhóm lỗi SQL"
              value={sqlCategoryFilter}
              options={[
                { value: 'all', label: 'Mọi lỗi SQL' },
                ...(Object.entries(SQL_ERROR_CATEGORY_LABELS) as [SqlMistakeCategory, string][]).map(
                  ([value, label]) => ({ value, label }),
                ),
              ]}
              onChange={(e) => setSqlCategoryFilter(e.target.value as typeof sqlCategoryFilter)}
            />
          )}
        </div>
      </section>

      {filteredRecords.length === 0 && filteredBookmarkedOnly.length === 0 ? (
        <EmptyState
          title="Chưa có mục nào khớp bộ lọc hiện tại"
          description="Khi bạn bấm Kiểm tra / Chấm bài ở Luyện tập hoặc chấm bài Thi thử (GK2, CK Lab SQL, CK Lý thuyết), các câu chưa đạt yêu cầu học thuật sẽ tự động lưu tại đây. Lỗi kết nối MySQL hoặc timeout không làm tăng số lần sai."
        />
      ) : (
        <div style={{ display: 'grid', gap: '0.95rem' }}>
          {filteredRecords.map(({ rec, track, displayState }) => {
            const q = qById[rec.questionId];
            if (!q) return null;
            const stateMeta = MISTAKE_DISPLAY_STATE_META[displayState];
            const trackMeta = EXAM_TRACK_META[track];
            const showHistory = expandedHistoryId === rec.questionId;
            const isSelfReviewed = rec.reviewStatus === 'reviewed';
            const readableTopics = (rec.topicIds ?? []).map(formatTopicDisplay);
            const firstSqlPatternId =
              q.type === 'sql' ? q.openBookGuide?.patternIds?.[0] : undefined;

            return (
              <article
                key={rec.questionId}
                className="section-block"
                style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    gap: '0.75rem',
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', flex: '1 1 320px' }}>
                    <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
                      <StatusIndicator tone={trackMeta.tone} label={trackMeta.label} dot={false} />
                      <SourceLabel source={q.source} />
                      <StatusIndicator tone={stateMeta.tone} label={stateMeta.label} />
                      {rec.sqlErrorCategory && (
                        <StatusIndicator
                          tone="warning"
                          label={SQL_ERROR_CATEGORY_LABELS[rec.sqlErrorCategory]}
                          dot={false}
                        />
                      )}
                      <StatusIndicator tone="neutral" label={`Sai ${rec.wrongCount} lần`} dot={false} />
                    </div>

                    <h2 style={{ fontFamily: 'var(--font-serif)', fontSize: '1.08rem', margin: 0 }}>
                      <MathText text={q.title} inline />
                    </h2>

                    <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                      {ALL_QUESTION_TYPE_LABELS[rec.questionType] ?? 'Bài tập'}
                      {readableTopics.length > 0 && <> · Chủ đề: {readableTopics.join(', ')}</>}
                      <> · Lần sai gần nhất: {new Date(rec.lastWrongAt).toLocaleString('vi-VN')}</>
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() =>
                        onOpenQuestion(
                          track === 'final_theory' ? resolveLegacyFinalQuestionId(q.id) : q.id,
                        )
                      }
                    >
                      <span>Làm lại câu này</span>
                      <ArrowRight size={14} />
                    </Button>
                    {q.relatedKnowledgeIds[0] && (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => onOpenKnowledge(q.relatedKnowledgeIds[0])}
                      >
                        <BookOpen size={14} />
                        <span>Kiến thức</span>
                      </Button>
                    )}
                    {firstSqlPatternId && onOpenSqlPattern && (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => onOpenSqlPattern(firstSqlPatternId)}
                      >
                        <Code2 size={14} />
                        <span>Thư viện SQL</span>
                      </Button>
                    )}
                    <Button
                      variant={isSelfReviewed ? 'secondary' : 'ghost'}
                      size="sm"
                      onClick={() =>
                        onUpdateMistake({
                          ...rec,
                          reviewStatus: isSelfReviewed ? 'reviewing' : 'reviewed',
                          selfMarkedReviewedAt: isSelfReviewed ? undefined : Date.now(),
                        })
                      }
                    >
                      <CheckCircle2 size={14} />
                      <span>{isSelfReviewed ? 'Bỏ đánh dấu đã ôn' : 'Đánh dấu đã ôn'}</span>
                    </Button>
                  </div>
                </div>

                <div
                  style={{
                    padding: '0.65rem 0.8rem',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-default)',
                    backgroundColor: 'var(--bg-canvas)',
                    fontSize: 'var(--text-xs)',
                    display: 'grid',
                    gap: '0.45rem',
                  }}
                >
                  <div>
                    <strong>Bài làm đã nộp:</strong>{' '}
                    {q.type === 'sql' ? (
                      <div style={{ marginTop: '0.35rem' }}>
                        <CodeExample
                          code={rec.submittedAnswer.trim() || '-- (Chưa nhập SQL)'}
                          language="sql"
                          compact
                          wordWrap={reviewSqlWordWrap}
                          onWordWrapChange={setReviewSqlWordWrap}
                        />
                      </div>
                    ) : FINAL_THEORY_BY_ID[rec.questionId] ?? ALL_FINAL_THEORY_INCLUDING_ARCHIVE_BY_ID[rec.questionId] ? (
                      <MathText
                        text={formatFinalUserAnswer(
                          FINAL_THEORY_BY_ID[rec.questionId] ?? ALL_FINAL_THEORY_INCLUDING_ARCHIVE_BY_ID[rec.questionId],
                          rec.submittedAnswer,
                        )}
                      />
                    ) : (
                      <code className="inline-code">{rec.submittedAnswer || '(Trống)'}</code>
                    )}
                  </div>
                  <div style={{ color: 'var(--error-fg)' }}>
                    <strong>Phản hồi chấm:</strong> <MathText text={rec.gradingFeedback} />
                  </div>
                </div>

                {track === 'final_theory' && (() => {
                  const fq =
                    FINAL_THEORY_BY_ID[rec.questionId] ??
                    ALL_FINAL_THEORY_INCLUDING_ARCHIVE_BY_ID[rec.questionId];
                  if (!fq) return null;
                  const visIds = getDeduplicatedQuestionVisualIds(
                    fq.visualAssetIds,
                    fq.sharedContextId,
                  );
                  if (!fq.sharedContextId && visIds.length === 0) return null;
                  return (
                    <div>
                      <SharedContextCard
                        contextId={fq.sharedContextId}
                        compact
                        defaultCollapsed
                      />
                      <QuestionVisualPanel assetIds={visIds} compact />
                    </div>
                  );
                })()}

                <OriginalSourcePanel
                  source={q.source}
                  discrepancyNote={q.discrepancyNote}
                  mode="practice"
                  alternateMaterialIds={q.alternateMaterialIds}
                  relatedKnowledgeIds={q.relatedKnowledgeIds}
                />

                <div style={{ display: 'flex', gap: '0.65rem', alignItems: 'flex-end', flexWrap: 'wrap' }}>
                  <div style={{ flex: '1 1 280px' }}>
                    <Input
                      id={`mistake-note-${rec.questionId}`}
                      label="Ghi chú cá nhân (nguyên nhân sai để tránh lặp lại)"
                      placeholder="VD: Quên kiểm tra NULL trong NOT IN, thiếu nhóm HAVING, hoặc sót dòng toàn a..."
                      value={rec.personalNote}
                      onChange={(e) =>
                        onUpdateMistake({ ...rec, personalNote: e.target.value })
                      }
                    />
                  </div>
                  {rec.wrongHistory.length > 0 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        setExpandedHistoryId(showHistory ? null : rec.questionId)
                      }
                    >
                      <History size={14} />
                      <span>
                        {showHistory ? 'Ẩn lịch sử sai' : `Lịch sử (${rec.wrongHistory.length} lần)`}
                      </span>
                    </Button>
                  )}
                </div>

                {showHistory && (
                  <div
                    style={{
                      padding: '0.6rem 0.75rem',
                      borderRadius: 'var(--radius-sm)',
                      border: '1px dashed var(--border-strong)',
                      fontSize: 'var(--text-xs)',
                      display: 'grid',
                      gap: '0.5rem',
                    }}
                  >
                    {rec.lastPracticedCorrectAt && (
                      <div style={{ color: 'var(--success-fg)', fontWeight: 500 }}>
                        Đã chấm đúng lại lúc:{' '}
                        {new Date(rec.lastPracticedCorrectAt).toLocaleString('vi-VN')} (lịch sử sai
                        trước đó vẫn được giữ).
                      </div>
                    )}
                    {(rec.wrongHistory ?? []).map((h, idx) => (
                      <div
                        key={`${h.timestamp}-${idx}`}
                        style={{ display: 'grid', gap: '0.25rem' }}
                      >
                        <div>
                          <span className="font-mono" style={{ color: 'var(--text-secondary)' }}>
                            [{new Date(h.timestamp).toLocaleString('vi-VN')} ·{' '}
                            {h.context === 'mock_exam' ? 'Thi thử' : 'Luyện tập'}
                            {h.sqlErrorCategory
                              ? ` · ${SQL_ERROR_CATEGORY_LABELS[h.sqlErrorCategory]}`
                              : ''}
                            ]
                          </span>{' '}
                          — {h.feedback}
                        </div>
                        {q.type === 'sql' ? (
                          <CodeExample
                            code={h.answer.trim() || '-- (Trống)'}
                            language="sql"
                            compact
                            wordWrap={reviewSqlWordWrap}
                            onWordWrapChange={setReviewSqlWordWrap}
                          />
                        ) : (
                          <div>
                            <code className="inline-code">{h.answer || '(Trống)'}</code>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </article>
            );
          })}

          {filteredBookmarkedOnly.map(({ question: q, track, draftPreview }) => {
            const trackMeta = EXAM_TRACK_META[track];
            return (
              <article
                key={q.id}
                className="section-block"
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  justifyContent: 'space-between',
                  gap: '1rem',
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', flex: '1 1 320px' }}>
                  <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <StatusIndicator tone={trackMeta.tone} label={trackMeta.label} dot={false} />
                    <SourceLabel source={q.source} />
                    <StatusIndicator tone="warning" label="Đánh dấu ôn lại" />
                  </div>
                  <h2 style={{ fontFamily: 'var(--font-serif)', fontSize: '1.05rem', margin: 0 }}>
                    <MathText text={q.title} inline />
                  </h2>
                  {draftPreview.trim() && (
                    <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                      Nháp hiện tại:{' '}
                      {q.type === 'sql' ? (
                        <div style={{ marginTop: '0.3rem' }}>
                          <CodeExample
                            code={draftPreview}
                            language="sql"
                            compact
                            wordWrap={reviewSqlWordWrap}
                            onWordWrapChange={setReviewSqlWordWrap}
                          />
                        </div>
                      ) : (
                        <code className="inline-code">{draftPreview}</code>
                      )}
                    </div>
                  )}
                  <OriginalSourcePanel
                    source={q.source}
                    discrepancyNote={q.discrepancyNote}
                    mode="practice"
                    alternateMaterialIds={q.alternateMaterialIds}
                    relatedKnowledgeIds={q.relatedKnowledgeIds}
                  />
                </div>

                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    onOpenQuestion(
                      track === 'final_theory' ? resolveLegacyFinalQuestionId(q.id) : q.id,
                    )
                  }
                >
                  <Bookmark size={14} />
                  <span>Mở câu này</span>
                  <ArrowRight size={14} />
                </Button>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
