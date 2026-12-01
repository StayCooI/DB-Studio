import { useEffect, useState } from 'react';
import { Clock, Send } from 'lucide-react';
import type { QuestionDraft, TheoryDemoQuestion } from '@/types/spec';
import { gradeDemoQuestion } from '@/lib/demoGrader';
import { Button } from '@/components/ui/Button';
import {
  FeedbackMessage,
  StatusIndicator,
} from '@/components/ui/FeedbackAndNav';
import { TheoryWorkspace } from '@/features/practice/TheoryWorkspace';

interface MockExamScreenProps {
  questions: TheoryDemoQuestion[];
  drafts: Record<string, QuestionDraft>;
  onUpdateDraft: (draft: QuestionDraft) => void;
}

function formatTimer(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function MockExamScreen({
  questions,
  drafts,
  onUpdateDraft,
}: MockExamScreenProps) {
  const [activeId, setActiveId] = useState(questions[0]?.id ?? '');
  const [secondsLeft, setSecondsLeft] = useState(45 * 60);
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    if (submitted) return;
    const timer = window.setInterval(() => {
      setSecondsLeft((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [submitted]);

  const answeredCount = questions.filter(
    (q) => (drafts[q.id]?.answerInput ?? '').trim().length > 0,
  ).length;

  const examScore = submitted
    ? questions.filter(
        (q) => gradeDemoQuestion(q, drafts[q.id]?.answerInput ?? '').status === 'correct',
      ).length
    : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, width: '100%' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.75rem',
          padding: '0.65rem 1.25rem',
          borderBottom: '1px solid var(--border-default)',
          backgroundColor: 'var(--bg-subtle)',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
          <StatusIndicator tone="info" label="Chế độ Thi thử (ẩn gợi ý & ngăn kiến thức)" dot={false} />
          <span className="font-mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
            Đã nhập: {answeredCount}/{questions.length} câu
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
          <span
            className="font-mono"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.35rem',
              padding: '0.28rem 0.6rem',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--border-default)',
              backgroundColor: 'var(--bg-surface)',
              fontSize: 'var(--text-sm)',
              fontWeight: 600,
            }}
          >
            <Clock size={14} />
            <span>{formatTimer(secondsLeft)}</span>
          </span>

          <Button
            variant="primary"
            size="sm"
            onClick={() => setSubmitted(true)}
            disabled={submitted}
          >
            <Send size={14} />
            <span>{submitted ? 'Đã nộp bài (Demo)' : 'Nộp bài'}</span>
          </Button>
        </div>
      </div>

      {submitted && examScore !== null && (
        <div style={{ padding: '0.75rem 1.25rem', borderBottom: '1px solid var(--border-default)' }}>
          <FeedbackMessage tone={examScore === questions.length ? 'success' : 'info'}>
            Kết quả đối chiếu fixture Phase 1: <strong>{examScore}/{questions.length}</strong> câu
            khớp đáp án mẫu. (Chấm thi chính thức với ngân hàng GK2/CK sẽ hoạt động từ Phase 2).
          </FeedbackMessage>
        </div>
      )}

      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        <TheoryWorkspace
          questions={questions}
          knowledgeArticles={[]}
          activeQuestionId={activeId}
          onSelectQuestion={setActiveId}
          drafts={drafts}
          onUpdateDraft={onUpdateDraft}
          onOpenFullLesson={() => {}}
          examMode
        />
      </div>
    </div>
  );
}
