import type { SqlExamSet } from '@/lib/sqlExamSets';
import { ALL_VERIFIED_SQL_QUESTIONS } from '@/lib/sqlExamSets';
import {
  classifySqlMistakeCategory,
  markMistakePracticedCorrect,
  recordUnifiedMistakeAttempt,
} from '@/lib/mistakeService';
import { SqlLabClient } from '@/lib/sqlLabClient';
import { db, type DbStudioDatabase } from '@/storage/db';
import {
  applySelfAssessment,
  buildMockExamSubmission,
  gradeExam,
  isManualOrMixedStatus,
  summarizeExam,
  type ExamGradingResult,
  type ExamSubmissionQuestion,
} from './examGrading';

const runner = new SqlLabClient();
const SQL_QUESTION_BY_ID = Object.fromEntries(ALL_VERIFIED_SQL_QUESTIONS.map((q) => [q.id, q]));

export async function getOrStoreMockSubmission(sessionId: string, examSet: SqlExamSet, storage = db) {
  return storage.transaction('rw', storage.sqlMockExamSessions, storage.sqlExamSubmissions, async () => {
    const session = await storage.sqlMockExamSessions.get(sessionId);
    if (!session || session.status === 'active') throw new Error('Cần lưu phiên đã khóa trước khi chấm.');
    const existing = await storage.sqlExamSubmissions.get(sessionId);
    if (existing) return existing;
    const submission = buildMockExamSubmission(session, examSet);
    await storage.sqlExamSubmissions.add(submission);
    return submission;
  });
}

export async function saveExamGradingResult(result: ExamGradingResult, storage: DbStudioDatabase = db) {
  await storage.transaction(
    'rw',
    storage.sqlExamSubmissions,
    storage.sqlExamGradingResults,
    storage.mistakeRecords,
    async () => {
      const submission = await storage.sqlExamSubmissions.get(result.submissionId);
      if (!submission) {
        throw new Error('Bài đã bị xóa khỏi bộ nhớ cục bộ.');
      }
      const current = await storage.sqlExamGradingResults.get(result.submissionId);
      const questions = { ...result.questions };
      for (const [questionId, currentQuestion] of Object.entries(current?.questions ?? {})) {
        if (isManualOrMixedStatus(currentQuestion.status) && currentQuestion.selfAssessment) {
          const checkpointQuestion = questions[questionId];
          if (checkpointQuestion && isManualOrMixedStatus(checkpointQuestion.status)) {
            questions[questionId] = { ...checkpointQuestion, selfAssessment: currentQuestion.selfAssessment };
          }
        }
      }
      const gradingRevisions = result.gradingRevisions ?? current?.gradingRevisions;
      await storage.sqlExamGradingResults.put({
        ...result,
        questions,
        summary: summarizeExam(submission, questions),
        ...(gradingRevisions?.length ? { gradingRevisions } : {}),
      });

      // Sync educational SQL grading outcomes into Mistake Notebook (never infra/timeout/unanswered)
      const sqlByQuestionId = new Map(submission.questions.map((q) => [q.questionId, q.sql]));
      for (const [questionId, row] of Object.entries(questions)) {
        if (!(row.status === 'graded' || row.status === 'mixed_sql_passed' || row.status === 'mixed_sql_failed' || (row.status === 'self_check' && row.grade)) || !row.grade) {
          continue;
        }
        const sqlQuestion = SQL_QUESTION_BY_ID[questionId];
        if (!sqlQuestion) continue;

        const existing = await storage.mistakeRecords.get(questionId);
        if (row.grade.passed) {
          if (existing) {
            await storage.mistakeRecords.put(markMistakePracticedCorrect(existing, result.updatedAt));
          }
          continue;
        }

        const category = classifySqlMistakeCategory(row.grade);
        if (!category) continue;

        const nextRec = recordUnifiedMistakeAttempt({
          existing,
          question: sqlQuestion,
          examTrack: 'sql_lab',
          submittedAnswer: sqlByQuestionId.get(questionId) ?? '',
          gradingFeedback: row.grade.summaryMessage || 'Chưa đạt yêu cầu kiểm thử SQL.',
          context: 'mock_exam',
          sessionId: submission.submissionId,
          attemptKey: `sql-mock:${submission.submissionId}:${questionId}`,
          sqlErrorCategory: category,
          now: result.updatedAt,
        });
        if (nextRec !== existing) {
          await storage.mistakeRecords.put(nextRec);
        }
      }
    },
  );
}

export async function saveExamSelfAssessment(
  submissionId: string, questionId: string, earnedPoints: number, confirmed: boolean, storage: DbStudioDatabase = db,
) {
  if (!confirmed) throw new Error('Xác nhận trước khi lưu điểm tự đánh giá.');
  return storage.transaction('rw', storage.sqlExamSubmissions, storage.sqlExamGradingResults, async () => {
    const [submission, current] = await Promise.all([
      storage.sqlExamSubmissions.get(submissionId), storage.sqlExamGradingResults.get(submissionId),
    ]);
    if (!submission || !current) throw new Error('Không tìm thấy bài thi đã lưu để tự đánh giá.');
    const next = applySelfAssessment(submission, current, questionId, earnedPoints);
    await storage.sqlExamGradingResults.put(next);
    return next;
  });
}

export async function runStoredExamGrading(
  submissionId: string,
  onQuestion: (question: ExamSubmissionQuestion) => void,
  options: { regradeWithRevision?: boolean } = {},
) {
  if (!navigator.locks) {
    throw new Error('Trình duyệt hiện tại chưa hỗ trợ khóa chấm liên tab.');
  }
  return navigator.locks.request(`dbstudio:sql-exam-grading:${submissionId}`, { ifAvailable: true }, async (lock) => {
    if (!lock) throw new Error('Bài này đang được chấm ở cửa sổ khác.');
    const submission = await db.sqlExamSubmissions.get(submissionId);
    if (!submission) throw new Error('Không tìm thấy bài làm đã lưu.');
    const { sessionId, deadlineAt } = submission;
    return gradeExam(submission, {
      load: () => db.sqlExamGradingResults.get(submissionId),
      save: async (record) => {
        try {
          await saveExamGradingResult(record);
        } catch {
          throw new Error('Không thể lưu tiến độ chấm. Hãy thử lại từ kết quả đã lưu gần nhất.');
        }
      },
      beforeRun: sessionId && deadlineAt !== undefined
        ? () => runner.closeMockExam(sessionId, { deadlineAt }).catch((err) => {
            // Do not fail re-grading an already closed mock session if runner restarted cleanly
            if (!(err instanceof Error && /không tìm thấy|closed/i.test(err.message))) throw err;
          })
        : undefined,
      onQuestion,
      grade: ({ questionId, datasetId, maxPoints }, sql) => runner.gradeExamQuestion(
        submissionId, submission.source === 'mock_exam', { questionId, datasetId, maxPoints, sql },
      ),
    }, options);
  });
}
