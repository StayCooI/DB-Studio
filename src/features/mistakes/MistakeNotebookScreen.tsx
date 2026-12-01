import { ArrowRight, Bookmark } from 'lucide-react';
import type { QuestionDraft, TheoryDemoQuestion } from '@/types/spec';
import { Button } from '@/components/ui/Button';
import {
  FeedbackMessage,
  SourceLabel,
  StatusIndicator,
} from '@/components/ui/FeedbackAndNav';

interface MistakeNotebookScreenProps {
  questions: TheoryDemoQuestion[];
  drafts: Record<string, QuestionDraft>;
  onOpenQuestion: (questionId: string) => void;
}

export function MistakeNotebookScreen({
  questions,
  drafts,
  onOpenQuestion,
}: MistakeNotebookScreenProps) {
  const flaggedItems = questions.filter((q) => {
    const d = drafts[q.id];
    return d?.bookmarked || d?.lastCheckStatus === 'incorrect';
  });

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1>Sổ tay lỗi sai & ôn lại</h1>
          <p className="page-subtitle">
            Tự động gom các câu trả lời sai hoặc đã đánh dấu ôn lại từ bộ nhớ cục bộ IndexedDB.
          </p>
        </div>
        <StatusIndicator
          tone="neutral"
          label={`${flaggedItems.length} mục đang theo dõi`}
          dot={false}
        />
      </div>

      {flaggedItems.length === 0 ? (
        <FeedbackMessage tone="info">
          Chưa có câu hỏi nào bị làm sai hoặc đánh dấu ôn lại. Bạn có thể bấm{' '}
          <strong>Đánh dấu ôn lại</strong> trong màn hình Luyện tập để mục xuất hiện tại đây.
        </FeedbackMessage>
      ) : (
        <div style={{ display: 'grid', gap: '0.85rem' }}>
          {flaggedItems.map((q) => {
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
                    {draft?.lastCheckStatus === 'incorrect' && (
                      <StatusIndicator tone="error" label="Trả lời chưa khớp" />
                    )}
                    {draft?.bookmarked && (
                      <StatusIndicator tone="warning" label="Đánh dấu ôn lại" />
                    )}
                  </div>
                  <div style={{ fontWeight: 600, fontFamily: 'var(--font-serif)', fontSize: '1.05rem' }}>
                    {q.title}
                  </div>
                  {draft?.answerInput && (
                    <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                      Lần nhập gần nhất: <code className="inline-code">{draft.answerInput}</code>
                    </div>
                  )}
                </div>

                <Button variant="secondary" size="sm" onClick={() => onOpenQuestion(q.id)}>
                  <Bookmark size={14} />
                  <span>Làm lại câu này</span>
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
