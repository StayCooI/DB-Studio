import { useMemo, useState } from 'react';
import {
  ArrowRight,
  Bookmark,
  BookOpen,
  CheckCircle2,
  History,
} from 'lucide-react';
import type {
  Chapter4Question,
  MistakeRecord,
  MistakeReviewStatus,
  QuestionDraft,
} from '@/types/spec';
import { PRACTICE_TOPIC_LABELS } from '@/lib/practiceFilters';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/FormControls';
import {
  FeedbackMessage,
  SourceLabel,
  StatusIndicator,
} from '@/components/ui/FeedbackAndNav';
import { CH4_TYPE_LABELS } from '@/features/practice/TheoryWorkspace';

interface MistakeNotebookScreenProps {
  questions: Chapter4Question[];
  drafts: Record<string, QuestionDraft>;
  mistakeRecords: Record<string, MistakeRecord>;
  onUpdateMistake: (record: MistakeRecord) => void;
  onOpenQuestion: (questionId: string) => void;
  onOpenKnowledge: (articleId: string) => void;
}

const REVIEW_STATUS_META: Record<
  MistakeReviewStatus,
  { label: string; tone: 'error' | 'warning' | 'success' }
> = {
  unresolved: { label: 'Chưa ôn lại', tone: 'error' },
  reviewing: { label: 'Đang ôn lại', tone: 'warning' },
  reviewed: { label: 'Đã ôn', tone: 'success' },
};

export function MistakeNotebookScreen({
  questions,
  drafts,
  mistakeRecords,
  onUpdateMistake,
  onOpenQuestion,
  onOpenKnowledge,
}: MistakeNotebookScreenProps) {
  const [typeFilter, setTypeFilter] = useState<'all' | Chapter4Question['type']>('all');
  const [diffFilter, setDiffFilter] = useState<'all' | 'basic' | 'exam' | 'advanced'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | MistakeReviewStatus | 'bookmarked'>('all');
  const [expandedHistoryId, setExpandedHistoryId] = useState<string | null>(null);

  const qById = useMemo(
    () => Object.fromEntries(questions.map((q) => [q.id, q])),
    [questions],
  );

  const records = useMemo(() => {
    return Object.values(mistakeRecords)
      .filter((r) => Boolean(qById[r.questionId]))
      .sort((a, b) => b.lastWrongAt - a.lastWrongAt);
  }, [mistakeRecords, qById]);

  const bookmarkedOnly = useMemo(() => {
    return questions.filter(
      (q) => drafts[q.id]?.bookmarked && !mistakeRecords[q.id],
    );
  }, [questions, drafts, mistakeRecords]);

  const filteredRecords = useMemo(() => {
    if (statusFilter === 'bookmarked') return [];
    return records.filter((rec) => {
      if (typeFilter !== 'all' && rec.questionType !== typeFilter) return false;
      if (diffFilter !== 'all' && rec.difficulty !== diffFilter) return false;
      if (statusFilter !== 'all' && rec.reviewStatus !== statusFilter) return false;
      return true;
    });
  }, [records, typeFilter, diffFilter, statusFilter]);

  const filteredBookmarkedOnly = useMemo(() => {
    if (statusFilter !== 'all' && statusFilter !== 'bookmarked') return [];
    return bookmarkedOnly.filter((q) => {
      if (typeFilter !== 'all' && q.type !== typeFilter) return false;
      if (diffFilter !== 'all' && (q.difficulty ?? 'exam') !== diffFilter) return false;
      return true;
    });
  }, [bookmarkedOnly, typeFilter, diffFilter, statusFilter]);

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1>Sổ tay lỗi sai & Ôn lại</h1>
          <p className="page-subtitle">
            Tự động ghi nhận lỗi sai toán học sau khi chấm bài (không ghi lỗi cú pháp hoặc câu chưa
            chấm). Lịch sử lần sai được giữ lại kể cả khi bạn làm đúng lại.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
          <StatusIndicator tone="error" label={`${records.length} câu từng sai`} dot={false} />
          <StatusIndicator tone="warning" label={`${bookmarkedOnly.length} câu đánh dấu`} dot={false} />
        </div>
      </div>

      <section
        className="section-block"
        style={{
          marginBottom: '1.15rem',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
          gap: '0.75rem',
        }}
        aria-label="Bộ lọc sổ tay lỗi sai"
      >
        <Select
          id="mistake-filter-type"
          label="Lọc theo dạng bài"
          value={typeFilter}
          options={[
            { value: 'all', label: 'Tất cả dạng bài' },
            ...Object.entries(CH4_TYPE_LABELS).map(([k, v]) => ({ value: k, label: v })),
          ]}
          onChange={(e) => setTypeFilter(e.target.value as typeof typeFilter)}
        />
        <Select
          id="mistake-filter-diff"
          label="Lọc theo độ khó"
          value={diffFilter}
          options={[
            { value: 'all', label: 'Mọi mức độ' },
            { value: 'basic', label: 'Cơ bản' },
            { value: 'exam', label: 'Mức đề thi' },
            { value: 'advanced', label: 'Nâng cao' },
          ]}
          onChange={(e) => setDiffFilter(e.target.value as typeof diffFilter)}
        />
        <Select
          id="mistake-filter-status"
          label="Lọc theo trạng thái ôn"
          value={statusFilter}
          options={[
            { value: 'all', label: 'Tất cả mục' },
            { value: 'unresolved', label: 'Chưa ôn lại' },
            { value: 'reviewing', label: 'Đang ôn lại' },
            { value: 'reviewed', label: 'Đã ôn' },
            { value: 'bookmarked', label: 'Chỉ đánh dấu ôn lại' },
          ]}
          onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
        />
      </section>

      {filteredRecords.length === 0 && filteredBookmarkedOnly.length === 0 ? (
        <FeedbackMessage tone="info">
          Không có mục nào khớp bộ lọc hiện tại. Các lỗi sai toán học mới sẽ tự động xuất hiện ở đây
          sau khi bạn bấm <strong>Kiểm tra</strong> hoặc nộp bài <strong>Thi thử</strong>.
        </FeedbackMessage>
      ) : (
        <div style={{ display: 'grid', gap: '0.9rem' }}>
          {filteredRecords.map((rec) => {
            const q = qById[rec.questionId];
            if (!q) return null;
            const rMeta = REVIEW_STATUS_META[rec.reviewStatus];
            const showHistory = expandedHistoryId === rec.questionId;
            return (
              <div
                key={rec.questionId}
                className="section-block"
                style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.75rem', flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', flex: '1 1 320px' }}>
                    <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
                      <span className="font-mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                        {rec.questionId}
                      </span>
                      <SourceLabel source={q.source} />
                      <StatusIndicator tone={rMeta.tone} label={rMeta.label} />
                      <StatusIndicator tone="neutral" label={`Sai ${rec.wrongCount} lần`} dot={false} />
                      {rec.lastPracticedCorrectAt && (
                        <StatusIndicator
                          tone="success"
                          label="Đã làm đúng lại gần đây (giữ lịch sử)"
                          dot={false}
                        />
                      )}
                    </div>

                    <div style={{ fontWeight: 600, fontFamily: 'var(--font-serif)', fontSize: '1.05rem' }}>
                      {q.title}
                    </div>

                    <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                      Chủ đề: {rec.topicIds.map((t) => PRACTICE_TOPIC_LABELS[t] ?? t).join(', ')} ·
                      Lần sai gần nhất: {new Date(rec.lastWrongAt).toLocaleString('vi-VN')}
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                    <Button variant="primary" size="sm" onClick={() => onOpenQuestion(q.id)}>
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
                    <Button
                      variant={rec.reviewStatus === 'reviewed' ? 'secondary' : 'ghost'}
                      size="sm"
                      onClick={() =>
                        onUpdateMistake({
                          ...rec,
                          reviewStatus:
                            rec.reviewStatus === 'reviewed' ? 'reviewing' : 'reviewed',
                        })
                      }
                    >
                      <CheckCircle2 size={14} />
                      <span>{rec.reviewStatus === 'reviewed' ? 'Bỏ đánh dấu đã ôn' : 'Đánh dấu đã ôn'}</span>
                    </Button>
                  </div>
                </div>

                <div
                  style={{
                    padding: '0.6rem 0.75rem',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-default)',
                    backgroundColor: 'var(--bg-canvas)',
                    fontSize: 'var(--text-xs)',
                    display: 'grid',
                    gap: '0.3rem',
                  }}
                >
                  <div>
                    <strong>Đáp án đã nộp:</strong>{' '}
                    <code className="inline-code">{rec.submittedAnswer}</code>
                  </div>
                  <div style={{ color: 'var(--error-fg)' }}>
                    <strong>Phản hồi chấm:</strong> {rec.gradingFeedback}
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '0.65rem', alignItems: 'flex-end', flexWrap: 'wrap' }}>
                  <div style={{ flex: '1 1 280px' }}>
                    <Input
                      id={`mistake-note-${rec.questionId}`}
                      label="Ghi chú cá nhân (nguyên nhân sai để tránh lặp lại)"
                      placeholder="VD: Quên kiểm tra thuộc tính đứng ngoài F, hoặc bỏ sót dòng toàn a..."
                      value={rec.personalNote}
                      onChange={(e) =>
                        onUpdateMistake({ ...rec, personalNote: e.target.value })
                      }
                    />
                  </div>
                  {rec.wrongHistory.length > 1 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        setExpandedHistoryId(showHistory ? null : rec.questionId)
                      }
                    >
                      <History size={14} />
                      <span>{showHistory ? 'Ẩn lịch sử sai' : `Lịch sử (${rec.wrongHistory.length} lần)`}</span>
                    </Button>
                  )}
                </div>

                {showHistory && (
                  <div
                    style={{
                      padding: '0.55rem 0.75rem',
                      borderRadius: 'var(--radius-sm)',
                      border: '1px dashed var(--border-strong)',
                      fontSize: 'var(--text-xs)',
                      display: 'grid',
                      gap: '0.3rem',
                    }}
                  >
                    {rec.wrongHistory.map((h, idx) => (
                      <div key={idx}>
                        <span className="font-mono" style={{ color: 'var(--text-secondary)' }}>
                          [{new Date(h.timestamp).toLocaleString('vi-VN')} · {h.context === 'mock_exam' ? 'Thi thử' : 'Luyện tập'}]
                        </span>{' '}
                        <code className="inline-code">{h.answer}</code> — {h.feedback}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}

          {filteredBookmarkedOnly.map((q) => {
            const draft = drafts[q.id];
            return (
              <div
                key={q.id}
                className="section-block"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '1rem',
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                  <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <SourceLabel source={q.source} />
                    <StatusIndicator tone="warning" label="Đánh dấu ôn lại" />
                  </div>
                  <div style={{ fontWeight: 600, fontFamily: 'var(--font-serif)', fontSize: '1.05rem' }}>
                    {q.title}
                  </div>
                  {draft?.answerInput && (
                    <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                      Nháp hiện tại: <code className="inline-code">{draft.answerInput}</code>
                    </div>
                  )}
                </div>

                <Button variant="secondary" size="sm" onClick={() => onOpenQuestion(q.id)}>
                  <Bookmark size={14} />
                  <span>Mở câu này</span>
                  <ArrowRight size={14} />
                </Button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
