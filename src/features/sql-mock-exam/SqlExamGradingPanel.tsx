import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { liveQuery } from 'dexie';
import { Button } from '@/components/ui/Button';
import { CodeExample, useReviewSqlWordWrap } from '@/components/ui/CodeExample';
import {
  AnswerReviewCard,
  QuestionReviewWorkspace,
  type AnswerCompareMode,
  type ReviewTileStatus,
} from '@/components/ui/ExamReviewPrimitives';
import { ExamResultSummaryStrip, type ExamKpiItem } from '@/components/ui/ExamPrimitives';
import { FeedbackMessage, StatusIndicator, type Tone } from '@/components/ui/FeedbackAndNav';
import { MathText } from '@/components/ui/MathText';
import { OriginalSourcePanel } from '@/components/ui/OriginalSourcePanel';
import { SQL_EXAM_SETS, SQL_PATTERNS_BY_ID } from '@/lib/sqlExamSets';
import { db } from '@/storage/db';
import type { GradeTestCaseDiffSummary } from '../../../shared/sqlLabContract';
import type { ExamGradeStatus, ExamGradingResult, ExamQuestionFilter, ExamQuestionGrade, ExamSubmission } from './examGrading';
import {
  buildLearningRecommendations,
  isManualOrMixedStatus,
  matchesExamQuestionFilter,
  parseSelfAssessmentScore,
  summarizeExam,
} from './examGrading';
import { runStoredExamGrading, saveExamSelfAssessment } from './examGradingStorage';

const labels: Record<ExamGradeStatus, string> = {
  pending: 'Chưa chấm',
  graded: 'Đã chấm',
  mixed_sql_passed: 'Phần SQL đã đạt · cần đối chiếu sơ đồ',
  mixed_sql_failed: 'Phần SQL chưa đạt · cần đối chiếu sơ đồ',
  unanswered: 'Bỏ trống',
  self_check: 'Tự đối chiếu',
  unresolved: 'Cần rà soát ánh xạ',
  system_error: 'Lỗi kết nối / Hệ thống',
};
const formatter = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 12 });
const points = (value: number | null | undefined) => value == null ? 'Chưa xác định' : formatter.format(value);
type Filter = ExamQuestionFilter;

function resolveDisplayStatus(status: ExamGradeStatus, row: ExamQuestionGrade | undefined): ExamGradeStatus {
  if (status === 'self_check' && row?.grade) {
    return row.grade.passed ? 'mixed_sql_passed' : 'mixed_sql_failed';
  }
  return status;
}

function questionLabel(status: ExamGradeStatus, row: ExamQuestionGrade | undefined, max: number | null) {
  const effective = resolveDisplayStatus(status, row);
  if (effective !== 'graded' || !row?.grade) return labels[effective];
  const grade = row.grade;
  if (grade.status === 'sql_error' || grade.testCaseResults.some(({ status: testStatus }) => testStatus === 'sql_error')) return 'Lỗi SQL';
  if (grade.earnedPoints === grade.maxPoints) return 'Chính xác';
  if (grade.earnedPoints > 0) return 'Đạt một phần';
  return max === 0 ? 'Đã chấm · 0 điểm' : 'Sai kết quả';
}

function getReviewTileStatus(
  status: ExamGradeStatus,
  row: ExamQuestionGrade | undefined,
): ReviewTileStatus {
  const effective = resolveDisplayStatus(status, row);
  if (effective === 'pending') return 'pending';
  if (effective === 'unanswered') return 'blank';
  if (effective === 'system_error') return 'error';
  if (effective === 'mixed_sql_passed') return 'partial';
  if (effective === 'mixed_sql_failed') return 'incorrect';
  if (effective === 'self_check' || effective === 'unresolved') return 'manual';
  const grade = row?.grade;
  if (!grade) return 'error';
  if (grade.status === 'sql_error' || grade.status === 'grader_error') return 'incorrect';
  if (grade.earnedPoints === grade.maxPoints && grade.passed) return 'correct';
  if (grade.earnedPoints > 0) return 'partial';
  return 'incorrect';
}

function getBadgeTone(tileStatus: ReviewTileStatus): Tone {
  switch (tileStatus) {
    case 'correct':
      return 'success';
    case 'incorrect':
    case 'error':
      return 'error';
    case 'partial':
    case 'manual':
      return 'warning';
    case 'blank':
    case 'pending':
      return 'neutral';
  }
}

function formatDiffSummary(diff: GradeTestCaseDiffSummary | undefined): string[] {
  if (!diff) return [];
  const details: string[] = [
    `Dòng: thực tế ${diff.actualRowCount} / chuẩn ${diff.expectedRowCount}`,
    `Cột: thực tế ${diff.actualColumnCount} / chuẩn ${diff.expectedColumnCount}`,
  ];
  if (diff.columnMismatch) details.push(diff.columnMismatch);
  if (diff.rowMismatchHint) details.push(diff.rowMismatchHint);
  if (diff.orderMismatch) details.push('Thứ tự dòng chưa khớp chuẩn');
  return details;
}

export function SqlExamGradingPanel({
  submissionId,
  prepare,
  disabled,
  autoStart = false,
  flaggedCount,
  onOpenPattern,
  onRetryQuestion,
  headerActions,
}: {
  submissionId: string;
  prepare?: () => Promise<unknown>;
  disabled?: boolean;
  autoStart?: boolean;
  flaggedCount?: number;
  onOpenPattern?: (patternId: string) => void;
  onRetryQuestion?: (questionId: string) => void;
  headerActions?: ReactNode;
}) {
  const [data, setData] = useState<{ submission: ExamSubmission | undefined; result: ExamGradingResult | undefined }>();
  const [error, setError] = useState('');
  const [running, setRunning] = useState(false);
  const [currentQuestion, setCurrentQuestion] = useState<string>();
  const [filter, setFilter] = useState<Filter>('all');
  const [selectedQuestionId, setSelectedQuestionId] = useState<string | null>(null);
  const [userCompareModeOverride, setUserCompareModeOverride] = useState<AnswerCompareMode | null>(null);
  const [draftScores, setDraftScores] = useState<Record<string, string>>({});
  const [savingAssessment, setSavingAssessment] = useState<string>();
  const started = useRef(false);
  const autoTriggeredFor = useRef<string | null>(null);
  const [sqlWordWrap, setSqlWordWrap] = useReviewSqlWordWrap();

  useEffect(() => {
    setSelectedQuestionId(null);
    setUserCompareModeOverride(null);
    setFilter('all');
    setError('');
  }, [submissionId]);

  useEffect(() => {
    const observer = liveQuery(async () => {
      const [submission, result] = await Promise.all([
        db.sqlExamSubmissions.get(submissionId), db.sqlExamGradingResults.get(submissionId),
      ]);
      return { submission, result };
    }).subscribe({ next: setData, error: () => setError('Không thể đọc bài làm hoặc kết quả đã lưu.') });
    return () => observer.unsubscribe();
  }, [submissionId]);

  const start = async (regradeWithRevision = false) => {
    if (started.current) return;
    started.current = true; setRunning(true); setError('');
    try {
      await prepare?.();
      await runStoredExamGrading(
        submissionId,
        ({ questionId }) => setCurrentQuestion(questionId),
        { regradeWithRevision },
      );
    }
    catch (err) { setError(err instanceof Error ? err.message : 'Không thể chấm bài.'); }
    finally { started.current = false; setRunning(false); setCurrentQuestion(undefined); }
  };

  const submission = data?.submission;
  const result = data?.result;
  const summary = submission && result ? summarizeExam(submission, result.questions) : undefined;
  const questions = useMemo(() => submission?.questions ?? [], [submission?.questions]);
  const processed = summary ? questions.length - summary.counts.pending : 0;
  const action = !summary ? 'Chấm toàn bộ bài' : summary.counts.pending ? 'Tiếp tục chấm'
    : summary.counts.system_error ? 'Chấm lại câu lỗi hệ thống' : null;
  const progressPct = questions.length > 0 ? Math.min(100, Math.round((processed / questions.length) * 100)) : 0;

  useEffect(() => {
    if (!autoStart || disabled || running || data === undefined) return;
    if (autoTriggeredFor.current === submissionId) return;
    const needsGrading = !data.submission || !data.result || (summary ? summary.counts.pending > 0 : false);
    if (!needsGrading) {
      autoTriggeredFor.current = submissionId;
      return;
    }
    autoTriggeredFor.current = submissionId;
    void start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart, data, disabled, running, submissionId, summary]);

  const examSetMeta = useMemo(
    () => (submission ? SQL_EXAM_SETS.find(({ id }) => id === submission.examSetId) : undefined),
    [submission],
  );

  const recommendations = useMemo(() => {
    if (!submission || !result) return [];
    const withPatterns = { ...submission, questions: submission.questions.map((question) => ({
      ...question, patternIds: question.patternIds ?? examSetMeta?.questions.find(({ id }) => id === question.questionId)?.openBookGuide?.patternIds ?? [],
    })) };
    return buildLearningRecommendations(withPatterns, result.questions);
  }, [examSetMeta, submission, result]);

  const visibleQuestions = questions.filter((question) =>
    matchesExamQuestionFilter(filter, question, result?.questions[question.questionId]));

  const filterOptions = useMemo(() => {
    const countFor = (f: Filter) => questions.filter((q) => matchesExamQuestionFilter(f, q, result?.questions[q.questionId])).length;
    return [
      { id: 'all', label: 'Tất cả', count: questions.length },
      { id: 'lost', label: 'Mất điểm', count: countFor('lost') },
      { id: 'correct', label: 'Đúng', count: countFor('correct') },
      { id: 'blank', label: 'Bỏ trống', count: countFor('blank') },
      { id: 'action', label: 'Cần xử lý', count: countFor('action') },
    ];
  }, [questions, result]);

  const navItems = useMemo(
    () =>
      visibleQuestions.map((question) => {
        const row = result?.questions[question.questionId];
        const status = row?.status ?? 'pending';
        return {
          id: question.questionId,
          indexLabel: `Câu ${question.label}`,
          title: question.title,
          status: getReviewTileStatus(status, row),
        };
      }),
    [result, visibleQuestions],
  );

  const openPattern = (patternId: string) => {
    if (onOpenPattern) onOpenPattern(patternId);
    else {
      sessionStorage.setItem('dbstudio.sqlPatternId', patternId);
      window.location.hash = '#/sql-library';
    }
  };

  const handleSelectNavQuestion = (questionId: string) => {
    setSelectedQuestionId(questionId);
  };

  const saveAssessment = async (questionId: string, maxPoints: number | null) => {
    const savedScore = result?.questions[questionId]?.selfAssessment?.earnedPoints;
    const earned = parseSelfAssessmentScore(draftScores[questionId] ?? (savedScore === undefined ? undefined : String(savedScore)), maxPoints);
    if (earned === null) {
      setError(`Nhập điểm từ 0 đến ${points(maxPoints)}.`); return;
    }
    if (!window.confirm(`Xác nhận điểm tự đánh giá ${points(earned)}/${points(maxPoints)}? Bạn có thể sửa lại sau.`)) return;
    setSavingAssessment(questionId); setError('');
    try {
      await saveExamSelfAssessment(submissionId, questionId, earned, true);
    } catch (err) { setError(err instanceof Error ? err.message : 'Không lưu được điểm tự đánh giá.'); }
    finally { setSavingAssessment(undefined); }
  };

  const unifiedKpiItems = useMemo<ExamKpiItem[]>(() => {
    if (!summary || !result) return [];
    let autoPassed = 0;
    let failedOrError = 0;
    for (const q of questions) {
      const row = result.questions[q.questionId];
      const eff = resolveDisplayStatus(row?.status ?? 'pending', row);
      if (eff === 'graded' && row?.grade?.passed && row.grade.earnedPoints === row.grade.maxPoints) {
        autoPassed += 1;
      } else if (
        eff === 'mixed_sql_failed' ||
        (eff === 'graded' && (!row?.grade?.passed || row.grade.earnedPoints < row.grade.maxPoints))
      ) {
        failedOrError += 1;
      }
    }
    const manualOrMixed =
      summary.counts.mixed_sql_passed +
      summary.counts.mixed_sql_failed +
      summary.counts.self_check +
      summary.counts.unresolved;
    const pendingOrSysError = summary.counts.pending + summary.counts.system_error;
    const items: ExamKpiItem[] = [
      { label: 'Đạt tự động', value: autoPassed, tone: 'success' },
      { label: 'Chưa đạt / Lỗi SQL', value: failedOrError, tone: failedOrError > 0 ? 'error' : 'default' },
      { label: 'Bỏ trống', value: summary.counts.unanswered },
    ];
    if (manualOrMixed > 0) {
      items.push({ label: 'Hỗn hợp / Tự đối chiếu', value: manualOrMixed, tone: 'warning' });
    }
    if (pendingOrSysError > 0) {
      items.push({ label: 'Chưa chấm / Lỗi HT', value: pendingOrSysError, tone: 'warning' });
    }
    if (flaggedCount !== undefined) {
      items.push({ label: 'Đặt cờ xem lại', value: flaggedCount });
    }
    return items;
  }, [flaggedCount, questions, result, summary]);

  return <section className="sql-exam-grading" aria-label="Báo cáo kết quả thi SQL">
    <div className="sql-exam-grading__heading">
      <div><h2>Báo cáo & Chấm bài SQL</h2>{submission && <p>{submission.title} · {submission.source === 'imported_sql'
        ? `Bài nhập ${submission.imported?.preview.fileName ?? 'MSSV.sql'}${submission.studentId ? ` · MSSV ${submission.studentId}` : ''}`
        : 'Bài thi thử đã khóa'}</p>}</div>
      <div className="sql-exam-grading__heading-actions">
        {headerActions}
        {action && <Button variant="primary" size="sm" disabled={disabled || running || (data === undefined && !error)} onClick={() => void start(false)}>
          {running ? 'Đang chấm…' : action}
        </Button>}
        {summary && !action && summary.counts.pending === 0 && (
          <Button
            variant="secondary"
            size="sm"
            disabled={disabled || running}
            onClick={() => void start(true)}
            title="Chạy lại toàn bộ trình chấm tự động và lưu bản ghi kết quả trước vào lịch sử"
          >
            {running ? 'Đang chấm lại…' : 'Chấm lại (lưu lịch sử cũ)'}
          </Button>
        )}
      </div>
    </div>
    {disabled && <FeedbackMessage tone="warning">Đang chờ lưu phiên thi cục bộ trước khi chấm.</FeedbackMessage>}
    {running && (
      <div className="sql-exam-grading__progress" role="status">
        <div className="sql-exam-grading__progress-head">
          <strong>
            {currentQuestion
              ? `Đang chấm câu ${questions.find(({ questionId }) => questionId === currentQuestion)?.label ?? ''} trên MySQL 8.4…`
              : 'Đang chuẩn bị bài làm và MySQL 8.4 sandbox…'}
          </strong>
          <span className="font-mono">{processed}/{questions.length || '…'} câu ({progressPct}%)</span>
        </div>
        <div className="sql-exam-progress-bar" aria-hidden="true">
          <div className="sql-exam-progress-bar__fill" style={{ width: `${progressPct}%` }} />
        </div>
      </div>
    )}
    {error && (
      <FeedbackMessage tone="warning">
        {error} Các câu chưa chấm hoặc gặp sự cố hệ thống không bị tính là làm sai; hãy thử chấm lại khi dịch vụ MySQL sẵn sàng.
      </FeedbackMessage>
    )}
    {summary && !running && summary.counts.system_error > 0 && (
      <FeedbackMessage tone="warning">
        Có {summary.counts.system_error} câu gặp lỗi kết nối/hệ thống MySQL sandbox (KHÔNG bị tính là sai). Hãy bấm «Chấm lại câu lỗi hệ thống» khi dịch vụ sẵn sàng.
      </FeedbackMessage>
    )}
    {summary && !running && summary.counts.pending > 0 && summary.counts.system_error === 0 && (
      <FeedbackMessage tone="info">
        Mới chấm {processed}/{questions.length} câu. Bấm «Tiếp tục chấm» để chấm nốt phần còn lại.
      </FeedbackMessage>
    )}
    {summary && !running && (summary.counts.self_check > 0 || summary.counts.unresolved > 0 || summary.counts.mixed_sql_passed > 0 || summary.counts.mixed_sql_failed > 0) && (
      <FeedbackMessage tone="info">
        {summary.counts.mixed_sql_passed + summary.counts.mixed_sql_failed > 0 && (
          <span>
            Có {summary.counts.mixed_sql_passed + summary.counts.mixed_sql_failed} câu hỗn hợp (SQL + sơ đồ ER): phần SQL đã được MySQL 8.4 chấm tự động
            {summary.counts.mixed_sql_passed > 0 ? ` (${summary.counts.mixed_sql_passed} đạt phần SQL)` : ''}
            {summary.counts.mixed_sql_failed > 0 ? ` (${summary.counts.mixed_sql_failed} chưa đạt phần SQL)` : ''};
            {' '}phần sơ đồ còn lại cần tự đối chiếu.{' '}
          </span>
        )}
        {summary.counts.self_check + summary.counts.unresolved > 0 && (
          <span>
            Có {summary.counts.self_check + summary.counts.unresolved} câu tự đánh giá / cần rà soát theo rubric trước khi chốt điểm cuối cùng.
          </span>
        )}
      </FeedbackMessage>
    )}
    {result?.gradingRevisions && result.gradingRevisions.length > 0 && (
      <div className="font-mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
        Đã lưu {result.gradingRevisions.length} phiên chấm trước đó trong lịch sử (lần gần nhất lúc{' '}
        {new Date(result.gradingRevisions[result.gradingRevisions.length - 1].updatedAt).toLocaleString('vi-VN')}).
      </div>
    )}
    {submission?.mandatorySchemaSetup && <div className="sql-exam-grading__schema">
      <strong>Schema bắt buộc: Chưa xác minh</strong>
      <p>Đề yêu cầu tạo schema (0 điểm). Báo cáo không có bằng chứng thực thi schema đã lưu; 0/0 điểm không xác nhận việc hoàn thành.</p>
    </div>}
    {summary && <>
      {unifiedKpiItems.length > 0 && <ExamResultSummaryStrip items={unifiedKpiItems} />}
      <section className="sql-exam-grading__score" aria-label="Tổng hợp điểm">
        <div className="sql-exam-grading__score-main">
          <strong>{summary.status === 'complete' ? 'Điểm cuối cùng' : 'Điểm đã xác định'} · {points(summary.possibleMinimum)} / tối đa {points(summary.examMaximum)}</strong>
          <span>{summary.status === 'complete' ? 'Đã hoàn tất' : summary.status === 'pending' ? 'Còn câu chưa chấm' : 'Chưa có điểm cuối cùng'}</span>
        </div>
        <p>Điểm tự động {points(summary.confirmedEarned)} · Tự đánh giá {points(summary.selfCheckEarned)} · Điểm mất tự động {points(summary.confirmedLost)} · Điểm mất tự đánh giá {points(summary.selfCheckLost)}</p>
        <p>Chưa xác định tối đa: ánh xạ {points(summary.unresolvedMaximum)} · tự đánh giá còn thiếu {points(summary.selfCheckMaximum)} · lỗi hệ thống {points(summary.systemErrorMaximum)} · chưa chấm {points(summary.pendingMaximum)}</p>
        <p>Khoảng điểm hiện có: {summary.possibleMaximum === null ? 'Chưa xác định' : `${points(summary.possibleMinimum)}–${points(summary.possibleMaximum)}`}</p>
        <div className="sql-exam-grading__bar" role="img" aria-label={`Điểm tự động ${points(summary.confirmedEarned)}, tự đánh giá ${points(summary.selfCheckEarned)}, chưa xác định ${points(summary.possibleMaximum === null ? null : summary.possibleMaximum - summary.possibleMinimum)}`}>
          {summary.examMaximum != null && summary.examMaximum > 0 && <>
            <span className="is-auto" style={{ width: `${Math.min(100, summary.confirmedEarned / summary.examMaximum * 100)}%` }} />
            <span className="is-self" style={{ width: `${Math.min(100, summary.selfCheckEarned / summary.examMaximum * 100)}%` }} />
            <span className="is-open" style={{ width: `${summary.possibleMaximum === null ? 0 : Math.max(0, Math.min(100, (summary.possibleMaximum - summary.possibleMinimum) / summary.examMaximum * 100))}%` }} />
          </>}
        </div>
        <div className="sql-exam-grading__legend"><span>Chấm tự động</span><span>Tự đánh giá</span><span>Chưa xác định</span></div>
        {summary.scoreMetadataMismatch && <FeedbackMessage tone="warning">Tổng điểm câu hỏi không khớp thang điểm đề; khoảng điểm và điểm cuối cùng chưa thể xác nhận.</FeedbackMessage>}
        {summary.needsMappingReview && <FeedbackMessage tone="warning">File còn đoạn SQL chưa ánh xạ hoặc ranh giới chưa rõ. Hãy rà soát marker và nhập lại file đã sửa.</FeedbackMessage>}
      </section>

      <QuestionReviewWorkspace
        title="Điều hướng câu hỏi trong kết quả SQL"
        items={navItems}
        activeId={selectedQuestionId}
        onSelect={handleSelectNavQuestion}
        filter={filter}
        filters={filterOptions}
        onFilterChange={(next) => setFilter(next as Filter)}
        renderActiveQuestion={(qid) => {
          const question =
            visibleQuestions.find((item) => item.questionId === qid) ?? visibleQuestions[0];
          if (!question) return null;
          const row = result?.questions[question.questionId];
          const status = row?.status ?? 'pending';
          const effectiveStatus = resolveDisplayStatus(status, row);
          const tileStatus = getReviewTileStatus(status, row);
          const shownStatus = currentQuestion === question.questionId ? 'Đang chấm…' : questionLabel(status, row, question.maxPoints);
          const known = status === 'graded' ? row?.grade?.earnedPoints : status === 'unanswered' ? 0 : row?.selfAssessment?.earnedPoints;
          const pointsLabelText =
            known !== undefined
              ? `${points(known)} / ${points(question.maxPoints)}đ`
              : effectiveStatus === 'mixed_sql_passed'
                ? `SQL đạt · Chưa tách điểm (tối đa ${points(question.maxPoints)}đ)`
                : effectiveStatus === 'mixed_sql_failed'
                  ? `SQL chưa đạt · Chưa tách điểm (tối đa ${points(question.maxPoints)}đ)`
                  : `Tối đa ${points(question.maxPoints)}đ`;
          const catalogQuestion = examSetMeta?.questions.find((q) => q.id === question.questionId);
          const primaryPatternId = question.patternIds?.[0] ?? catalogQuestion?.openBookGuide?.patternIds?.[0];
          const userTone =
            tileStatus === 'correct'
              ? 'correct'
              : tileStatus === 'incorrect' || tileStatus === 'error'
                ? 'incorrect'
                : tileStatus === 'blank'
                  ? 'blank'
                  : 'neutral';

          return (
            <AnswerReviewCard
              key={question.questionId}
              id={`sql-review-q-${question.questionId}`}
              questionLabel={`Câu ${question.label}`}
              title={question.title}
              statusBadge={{ label: shownStatus, tone: getBadgeTone(tileStatus) }}
              pointsLabel={pointsLabelText}
              actionsSlot={
                <>
                  {onRetryQuestion && (
                    <Button size="sm" variant="secondary" onClick={() => onRetryQuestion(question.questionId)}>
                      Làm lại trong SQL Lab
                    </Button>
                  )}
                  {primaryPatternId && SQL_PATTERNS_BY_ID[primaryPatternId] && (
                    <Button size="sm" variant="secondary" onClick={() => openPattern(primaryPatternId)}>
                      Mở bài học SQL
                    </Button>
                  )}
                </>
              }
              promptSlot={<MathText text={question.prompt} />}
              compareLayout="adaptive_sql"
              compareModeOverride={userCompareModeOverride}
              onCompareModeChange={setUserCompareModeOverride}
              isUserAnswerBlank={!question.sql.trim()}
              blankSummaryLabel="Bài làm: Chưa trả lời (bỏ trống) — đang mở 100% khung đáp án tham khảo."
              userAnswerLabel="SQL đã nộp"
              userAnswerTone={userTone}
              userAnswerSlot={
                question.sql.trim() ? (
                  <CodeExample
                    code={question.sql}
                    language="sql"
                    dialectBadge="Bài nộp"
                    compact
                    copyable
                    wordWrap={sqlWordWrap}
                    onWordWrapChange={setSqlWordWrap}
                    expandTitle={`SQL đã nộp — Câu ${question.label}`}
                  />
                ) : (
                  <p className="sql-exam-grading__empty-note">Không có SQL được nộp.</p>
                )
              }
              officialAnswerLabel="Đáp án SQL tham khảo"
              officialAnswerSlot={
                catalogQuestion?.referenceSolution?.trim() ? (
                  <CodeExample
                    code={catalogQuestion.referenceSolution}
                    language="sql"
                    dialectBadge="MySQL 8.4"
                    compact
                    copyable
                    wordWrap={sqlWordWrap}
                    onWordWrapChange={setSqlWordWrap}
                    expandTitle={`Đáp án SQL tham khảo — Câu ${question.label}`}
                  />
                ) : (
                  <p className="sql-exam-grading__empty-note">Câu này chưa có truy vấn mẫu tham khảo.</p>
                )
              }
              extraSlot={
                <div className="sql-exam-grading__extra">
                  {catalogQuestion && (
                    <OriginalSourcePanel
                      source={catalogQuestion.source}
                      discrepancyNote={catalogQuestion.discrepancyNote}
                      alternateMaterialIds={catalogQuestion.alternateMaterialIds}
                      mode="mock_exam_review"
                    />
                  )}
                  {row?.grade && (
                    <div className="sql-exam-grading__testcase-section">
                      <div className="sql-exam-grading__testcase-summary">
                        <strong>Kết quả kiểm thử MySQL 8.4:</strong> {row.grade.summaryMessage} ·{' '}
                        <span className="font-mono">
                          {points(row.grade.earnedPoints)}/{points(row.grade.maxPoints)}đ ({row.grade.passedTestCases}/{row.grade.totalTestCases} test đạt)
                        </span>
                      </div>
                      {row.grade.testCaseResults.length > 0 && (
                        <div className="sql-exam-grading__testcase-wrap">
                          <table className="sql-exam-grading__testcase-table">
                            <thead>
                              <tr>
                                <th>Bộ kiểm thử</th>
                                <th>Trạng thái</th>
                                <th>Chi tiết &amp; Diff</th>
                              </tr>
                            </thead>
                            <tbody>
                              {row.grade.testCaseResults.map((test) => {
                                const diffLines = formatDiffSummary(test.diffSummary);
                                return (
                                  <tr key={test.testCaseId}>
                                    <td>{test.label}</td>
                                    <td>
                                      <StatusIndicator
                                        tone={test.passed ? 'success' : test.status === 'grader_error' ? 'warning' : 'error'}
                                        label={test.passed ? 'Đạt' : 'Chưa đạt'}
                                        dot={false}
                                      />
                                    </td>
                                    <td>
                                      <div>{test.message}</div>
                                      {diffLines.length > 0 && (
                                        <div className="sql-exam-grading__diff-note font-mono">
                                          {diffLines.join(' · ')}
                                        </div>
                                      )}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}
                  {row?.grade?.derivedSchemaSummary && row.grade.derivedSchemaSummary.tables.length > 0 && (
                    <div className="sql-exam-grading__testcase-section" aria-label="Cấu trúc bảng và quan hệ thực tế trong sandbox">
                      <div className="sql-exam-grading__testcase-summary">
                        <strong>Cấu trúc bảng &amp; khóa suy ra từ metadata MySQL 8.4:</strong>{' '}
                        <span style={{ color: 'var(--text-secondary)' }}>
                          Chỉ dùng để đối chiếu cấu trúc bạn đã tạo trong SQL — không thay thế phần tự vẽ sơ đồ ER trên giấy hoặc công cụ riêng.
                        </span>
                      </div>
                      <div className="sql-exam-grading__testcase-wrap">
                        <table className="sql-exam-grading__testcase-table">
                          <thead>
                            <tr>
                              <th>Bảng</th>
                              <th>Khóa chính (PK)</th>
                              <th>Cột &amp; Kiểu trong MySQL</th>
                            </tr>
                          </thead>
                          <tbody>
                            {row.grade.derivedSchemaSummary.tables.map((tbl) => (
                              <tr key={tbl.name}>
                                <td><code className="font-mono">{tbl.name}</code></td>
                                <td><code className="font-mono">{tbl.primaryKey.length > 0 ? tbl.primaryKey.join(', ') : '(không có PK)'}</code></td>
                                <td><span className="font-mono" style={{ fontSize: 'var(--text-xs)' }}>{tbl.columns.join(', ')}</span></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {row.grade.derivedSchemaSummary.relationships.length > 0 && (
                        <div style={{ marginTop: '0.45rem', fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                          <strong>Quan hệ FK đang hoạt động:</strong>{' '}
                          <span className="font-mono">
                            {row.grade.derivedSchemaSummary.relationships
                              .map((rel) => `${rel.fromTable}.${rel.fromColumn} → ${rel.toTable}.${rel.toColumn}`)
                              .join(' · ')}
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                  {question.selfCheckRubric.length > 0 && (
                    <div className="sql-exam-grading__rubric">
                      <strong>Rubric tự đối chiếu</strong>
                      <ul>
                        {question.selfCheckRubric.map(({ id, criterion }) => (
                          <li key={id}><MathText text={criterion} /></li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {isManualOrMixedStatus(status) && (
                    <div className="sql-exam-grading__assessment">
                      <p>
                        {question.assessment === 'mixed'
                          ? resolveDisplayStatus(status, row) === 'mixed_sql_passed'
                            ? 'Phần SQL đã đạt kiểm thử tự động trên MySQL 8.4. Do đề gốc gộp chung điểm SQL và sơ đồ ER (không chia trọng số), bạn có thể tự đối chiếu phần vẽ sơ đồ bên ngoài rồi nhập điểm toàn câu nếu muốn chốt tổng điểm.'
                            : 'Phần SQL chưa đạt kiểm thử trên MySQL 8.4 (xem chi tiết ở bảng trên). Sau khi đối chiếu cả sơ đồ ER, bạn có thể nhập điểm toàn câu theo rubric.'
                          : 'Tự nhập điểm toàn câu dựa trên rubric.'}
                      </p>
                      <label>
                        Điểm tự đánh giá (0–{points(question.maxPoints)})
                        <input
                          type="number"
                          min="0"
                          max={question.maxPoints ?? undefined}
                          step="any"
                          value={draftScores[question.questionId] ?? (row?.selfAssessment ? String(row.selfAssessment.earnedPoints) : '')}
                          disabled={question.maxPoints === null || savingAssessment === question.questionId}
                          onChange={(event) => setDraftScores((current) => ({ ...current, [question.questionId]: event.target.value }))}
                        />
                      </label>
                      <Button
                        size="sm"
                        disabled={disabled || question.maxPoints === null || savingAssessment === question.questionId}
                        onClick={() => void saveAssessment(question.questionId, question.maxPoints)}
                      >
                        {savingAssessment === question.questionId
                          ? 'Đang lưu…'
                          : row?.selfAssessment
                            ? 'Cập nhật điểm tự đánh giá'
                            : 'Xác nhận điểm tự đánh giá'}
                      </Button>
                    </div>
                  )}
                </div>
              }
              explanationSlot={
                row?.message || catalogQuestion?.hints?.solution ? (
                  <div className="sql-exam-grading__explanation">
                    {row?.message && <p>{row.message}</p>}
                    {catalogQuestion?.hints?.solution && (
                      <MathText text={catalogQuestion.hints.solution} />
                    )}
                  </div>
                ) : undefined
              }
            />
          );
        }}
      />

      {submission?.imported && (
        <details className="sql-exam-grading__original-file">
          <summary>Xem toàn bộ file SQL đã nhập ({submission.imported.preview.fileName})</summary>
          <CodeExample
            code={submission.imported.originalSql}
            language="sql"
            dialectBadge="File đã nhập"
            compact
            copyable
            wordWrap={sqlWordWrap}
            onWordWrapChange={setSqlWordWrap}
            expandTitle={`File SQL đã nhập — ${submission.imported.preview.fileName}`}
          />
        </details>
      )}

      {recommendations.length > 0 && <section className="sql-exam-grading__recommendations">
        <h3>Kiến thức nên ôn lại</h3>
        {recommendations.map(({ patternId, questionIds }) => {
          const pattern = SQL_PATTERNS_BY_ID[patternId];
          if (!pattern) return null;
          const related = questions.filter(({ questionId }) => questionIds.includes(questionId)).map(({ label }) => label);
          return <article key={patternId}><div><strong>{pattern.name}</strong><p>Câu {related.join(', ')}</p></div>
            <Button size="sm" onClick={() => openPattern(patternId)}>Mở bài học</Button></article>;
        })}
      </section>}
    </>}
  </section>;
}
