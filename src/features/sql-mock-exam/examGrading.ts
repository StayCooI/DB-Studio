import type { ExamGradeQuestionResponse, GradeSqlResponse } from '../../../shared/sqlLabContract';
import type { SqlExamSet } from '@/lib/sqlExamSets';
import { splitSqlStatements } from '../../../server/src/sql/sqlSplitter';
import { getEligibleSqlExamSets, type SqlMockExamSession } from './sqlMockExam';
import { buildSqlExamExecutionScript, confirmSqlExamImport, getSqlExamSubmissionTarget, parseSqlExamSubmission, type SqlExamSubmission } from './sqlExamSubmission';

type Mapping = 'mapped' | 'missing' | 'unresolved';
type Assessment = 'automatic' | 'self_check' | 'mixed';

export interface ExamSubmissionQuestion {
  questionId: string;
  datasetId: string;
  title: string;
  prompt: string;
  label: string;
  maxPoints: number | null;
  assessment: Assessment;
  selfCheckRubric: { id: string; criterion: string }[];
  patternIds?: string[];
  mapping: Mapping;
  sql: string;
  inheritedDelimiter?: string;
}

export interface ExamSubmission {
  submissionId: string;
  source: 'mock_exam' | 'imported_sql';
  sessionId?: string;
  deadlineAt?: number;
  pinnedDatasetId?: string;
  examSetId: string;
  title: string;
  examMaximum: number | null;
  mandatorySchemaSetup: boolean;
  submittedAt: number;
  studentId: string | null;
  questions: ExamSubmissionQuestion[];
  imported?: { preview: SqlExamSubmission; originalSql: string };
}

export type ExamGradeStatus =
  | 'graded'
  | 'mixed_sql_passed'
  | 'mixed_sql_failed'
  | 'unanswered'
  | 'self_check'
  | 'unresolved'
  | 'system_error'
  | 'pending';

export interface ExamQuestionGrade {
  status: Exclude<ExamGradeStatus, 'pending'>;
  grade?: GradeSqlResponse;
  message?: string;
  selfAssessment?: { earnedPoints: number; assessedAt: number };
}

export interface ExamGradingRevision {
  revision: number;
  updatedAt: number;
  summary: ExamScoreSummary;
  questions: Record<string, ExamQuestionGrade>;
}

export interface ExamScoreSummary {
  examMaximum: number | null;
  confirmedEarned: number;
  confirmedLost: number;
  selfCheckEarned: number;
  selfCheckLost: number;
  possibleMinimum: number;
  possibleMaximum: number | null;
  unresolvedMaximum: number | null;
  selfCheckMaximum: number | null;
  systemErrorMaximum: number | null;
  pendingMaximum: number | null;
  counts: Record<ExamGradeStatus, number>;
  status: 'pending' | 'incomplete' | 'complete';
  finalScore: number | null;
  needsMappingReview: boolean;
  scoreMetadataMismatch: boolean;
}

export interface ExamGradingResult {
  submissionId: string;
  questions: Record<string, ExamQuestionGrade>;
  summary: ExamScoreSummary;
  updatedAt: number;
  gradingRevisions?: ExamGradingRevision[];
}

export function isManualOrMixedStatus(
  status: ExamGradeStatus,
): status is 'self_check' | 'mixed_sql_passed' | 'mixed_sql_failed' {
  return status === 'self_check' || status === 'mixed_sql_passed' || status === 'mixed_sql_failed';
}

// These prompts require a diagram as well as SQL. The bank specifies a single combined
// maximum and supplies no allocation between the automated and manual components.
const mixedDiagramQuestions = new Set(['lab-ege-a1', 'dkh-20242-a1', 'qlns-20252-q1', 'rr-20242-a1']);

function requireExamSet(id: string, examSet: SqlExamSet) {
  if (id !== examSet.id || !getEligibleSqlExamSets([examSet]).length) {
    throw new Error('Không tìm thấy bộ đề đã xác minh.');
  }
}

function registeredQuestions(examSet: SqlExamSet) {
  const { questions } = getSqlExamSubmissionTarget(examSet.id, examSet.title, examSet.questions);
  return examSet.questions.map((question, index) => ({
    questionId: question.id,
    datasetId: question.datasetId,
    label: questions[index].label,
    title: question.title,
    prompt: question.prompt,
    maxPoints: question.points ?? question.officialPoints ?? null,
    assessment: (mixedDiagramQuestions.has(question.id) ? 'mixed'
      : question.testCaseIds.length ? 'automatic' : 'self_check') as Assessment,
    selfCheckRubric: question.selfCheckRubric,
    patternIds: question.openBookGuide?.patternIds ?? [],
  }));
}

function hasSqlContent(sql: string): boolean {
  if (!sql.trim()) return false;
  const split = splitSqlStatements(sql);
  return split.ok || split.code !== 'EMPTY_SQL';
}

export function buildMockExamSubmission(session: SqlMockExamSession, examSet: SqlExamSet): ExamSubmission {
  if (session.status === 'active') throw new Error('Phiên thi phải được khóa trước khi chấm.');
  requireExamSet(session.examSetId, examSet);
  const registered = registeredQuestions(examSet);
  const snapshots = new Map(session.snapshot.questions.map((q) => [q.id, q]));
  if (session.snapshot.questions.length !== registered.length || snapshots.size !== registered.length
    || registered.some((q) => !snapshots.has(q.questionId))) {
    throw new Error('Danh sách câu của phiên thi không khớp với bộ đề đã xác minh.');
  }
  if (registered.some((question) => {
    const snapshot = snapshots.get(question.questionId)!;
    return (snapshot.datasetId !== undefined && snapshot.datasetId !== question.datasetId)
      || (snapshot.points != null && snapshot.points !== question.maxPoints);
  }) || (session.snapshot.totalPoints != null && session.snapshot.totalPoints !== examSet.totalPoints)) {
    throw new Error('Dataset hoặc thang điểm của phiên thi đã thay đổi so với bộ đề.');
  }
  return {
    submissionId: session.sessionId, source: 'mock_exam', sessionId: session.sessionId,
    deadlineAt: session.deadlineAt, pinnedDatasetId: session.pinnedDatasetId, examSetId: examSet.id, title: session.snapshot.title,
    examMaximum: examSet.totalPoints, mandatorySchemaSetup: examSet.mockExamMeta?.mandatorySchemaSetup ?? false,
    submittedAt: session.submittedAt ?? session.deadlineAt, studentId: null,
    questions: session.snapshot.questions.map((snapshot) => {
      const question = registered.find(({ questionId }) => questionId === snapshot.id)!;
      const sql = session.drafts[question.questionId] ?? '';
      return { ...question, title: snapshot.title, prompt: snapshot.prompt, sql, mapping: hasSqlContent(sql) ? 'mapped' : 'missing' };
    }),
  };
}

function importNeedsMappingReview(preview: SqlExamSubmission): boolean {
  return preview.warnings.some(({ code }) => code === 'unsafe')
    || preview.unassigned.some((section) => hasSqlContent(buildSqlExamExecutionScript(section)));
}

export function buildImportedExamSubmission(
  confirmed: SqlExamSubmission, examSet: SqlExamSet, originalSql: string,
): ExamSubmission {
  requireExamSet(confirmed.examSetId, examSet);
  // Reparse the original against the registered question IDs and marker aliases. Persist
  // the complete file and the same mapping evidence used to construct executable answers.
  if (confirmed.status !== 'confirmed') throw new Error('Hãy xác nhận ánh xạ trước khi lưu bài nhập.');
  const target = getSqlExamSubmissionTarget(examSet.id, examSet.title, examSet.questions);
  const parsed = parseSqlExamSubmission(target, originalSql, confirmed.fileName);
  if (!parsed.answers.some(({ marker }) => marker !== null)
    || parsed.warnings.some(({ code }) => code === 'invalid_frame' || code === 'exam_mismatch')) {
    throw new Error('File SQL chưa có ánh xạ có thể xác nhận.');
  }
  const preview = confirmSqlExamImport(parsed);
  const missingCouldBeUnassigned = importNeedsMappingReview(preview);
  return {
    submissionId: crypto.randomUUID(), source: 'imported_sql', examSetId: examSet.id, title: examSet.title,
    examMaximum: examSet.totalPoints, mandatorySchemaSetup: examSet.mockExamMeta?.mandatorySchemaSetup ?? false,
    submittedAt: Date.now(), studentId: preview.studentId, imported: { preview, originalSql },
    questions: registeredQuestions(examSet).map((question) => {
      const answer = preview.answers.find(({ questionId }) => questionId === question.questionId);
      const mapping = answer?.status === 'unresolved' || (!answer?.marker && missingCouldBeUnassigned)
        ? 'unresolved' : answer?.status ?? 'unresolved';
      return { ...question, sql: answer?.sql ?? '', inheritedDelimiter: answer?.inheritedDelimiter, mapping };
    }),
  };
}

function addPoints(points: number[]): number {
  // Add the decimal representations, so e.g. 0.3 + 0.4 and 1 - 0.65
  // survive repeated checkpointing without binary floating-point artifacts.
  const decimals = points.map((point) => {
    const [mantissa, exponent = '0'] = String(point).split('e');
    const places = (mantissa.split('.')[1]?.length ?? 0) - Number(exponent);
    return { digits: BigInt(mantissa.replace('.', '')), places };
  });
  const scale = Math.max(0, ...decimals.map(({ places }) => places));
  const units = decimals.reduce((sum, { digits, places }) => sum + digits * 10n ** BigInt(scale - places), 0n);
  return Number(`${units}e-${scale}`);
}

export function summarizeExam(submission: ExamSubmission, results: ExamGradingResult['questions']): ExamScoreSummary {
  const counts: Record<ExamGradeStatus, number> = {
    graded: 0,
    mixed_sql_passed: 0,
    mixed_sql_failed: 0,
    unanswered: 0,
    self_check: 0,
    unresolved: 0,
    system_error: 0,
    pending: 0,
  };
  const outstanding: Record<'unresolved' | 'self_check' | 'system_error' | 'pending', (number | null)[]> = {
    unresolved: [], self_check: [], system_error: [], pending: [],
  };
  const earned: number[] = [];
  const selfEarned: number[] = [];
  const lost: number[] = [];
  const selfLost: number[] = [];
  const maxima = submission.questions.map(({ maxPoints }) => maxPoints);
  const total = maxima.includes(null) ? null : addPoints(maxima.map((points) => points ?? 0));
  const examMaximum = submission.examMaximum ?? total;
  const scoreMetadataMismatch = examMaximum === null || total !== examMaximum;
  const needsMappingReview = submission.imported ? importNeedsMappingReview(submission.imported.preview) : false;
  for (const { questionId, maxPoints } of submission.questions) {
    const row = results[questionId];
    const status = row?.status ?? 'pending';
    counts[status] += 1;
    if (isManualOrMixedStatus(status)) {
      if (row?.selfAssessment && maxPoints !== null) {
        selfEarned.push(row.selfAssessment.earnedPoints);
        selfLost.push(maxPoints, -row.selfAssessment.earnedPoints);
      } else outstanding.self_check.push(maxPoints);
    } else if (status === 'graded' || status === 'unanswered') {
      const score = status === 'graded' ? row.grade!.earnedPoints : 0;
      earned.push(score);
      if (maxPoints !== null) lost.push(maxPoints, -score);
    } else {
      outstanding[status].push(maxPoints);
    }
  }
  const maximum = (key: keyof typeof outstanding) =>
    outstanding[key].includes(null) ? null : addPoints(outstanding[key].map((points) => points ?? 0));
  const confirmedEarned = addPoints(earned);
  const selfCheckEarned = addPoints(selfEarned);
  const status = counts.pending ? 'pending'
    : counts.unresolved || outstanding.self_check.length || counts.system_error || needsMappingReview || scoreMetadataMismatch
      ? 'incomplete' : 'complete';
  const possibleMinimum = addPoints([confirmedEarned, selfCheckEarned]);
  const possibleMaximum = scoreMetadataMismatch || ['unresolved', 'self_check', 'system_error', 'pending'].some((key) => outstanding[key as keyof typeof outstanding].includes(null))
    ? null
    : addPoints([possibleMinimum, ...(['unresolved', 'self_check', 'system_error', 'pending'] as const)
      .flatMap((key) => outstanding[key].map((points) => points ?? 0))]);
  return {
    examMaximum, confirmedEarned, confirmedLost: addPoints(lost), selfCheckEarned, selfCheckLost: addPoints(selfLost),
    possibleMinimum, possibleMaximum, counts, status,
    unresolvedMaximum: maximum('unresolved'), selfCheckMaximum: maximum('self_check'),
    systemErrorMaximum: maximum('system_error'), pendingMaximum: maximum('pending'),
    finalScore: status === 'complete' ? possibleMinimum : null, needsMappingReview, scoreMetadataMismatch,
  };
}

export type ExamQuestionFilter = 'all' | 'lost' | 'correct' | 'blank' | 'action';

export function matchesExamQuestionFilter(
  filter: ExamQuestionFilter,
  question: ExamSubmissionQuestion,
  row: ExamQuestionGrade | undefined,
): boolean {
  const status = row?.status ?? 'pending';
  if (filter === 'correct') {
    if (status === 'graded') {
      return Boolean(row?.grade?.passed && row.grade.earnedPoints === row.grade.maxPoints);
    }
    if (isManualOrMixedStatus(status) && row?.selfAssessment !== undefined && question.maxPoints !== null) {
      return row.selfAssessment.earnedPoints >= question.maxPoints;
    }
    return false;
  }
  if (filter === 'lost') {
    return status === 'unanswered'
      || status === 'mixed_sql_failed'
      || (status === 'graded' && (row?.grade?.earnedPoints ?? 0) < (question.maxPoints ?? 0))
      || (isManualOrMixedStatus(status) && row?.selfAssessment !== undefined
        && row.selfAssessment.earnedPoints < (question.maxPoints ?? 0));
  }
  if (filter === 'blank') return status === 'unanswered';
  if (filter === 'action') {
    return status === 'unresolved' || status === 'system_error' || status === 'pending'
      || status === 'mixed_sql_failed'
      || (isManualOrMixedStatus(status) && row?.selfAssessment === undefined);
  }
  return true;
}

export function parseSelfAssessmentScore(value: string | undefined, maxPoints: number | null): number | null {
  if (maxPoints === null || value === undefined || value.trim() === '') return null;
  const earned = Number(value);
  return Number.isFinite(earned) && earned >= 0 && earned <= maxPoints ? earned : null;
}

export function applySelfAssessment(
  submission: ExamSubmission, result: ExamGradingResult, questionId: string, earnedPoints: number,
): ExamGradingResult {
  const question = submission.questions.find((item) => item.questionId === questionId);
  if (!question || question.assessment === 'automatic' || question.maxPoints === null) {
    throw new Error('Câu này không hỗ trợ tự đánh giá hoặc chưa rõ điểm tối đa.');
  }
  if (!Number.isFinite(earnedPoints) || earnedPoints < 0 || earnedPoints > question.maxPoints) {
    throw new Error(`Điểm tự đánh giá phải từ 0 đến ${question.maxPoints}.`);
  }
  if (!isManualOrMixedStatus(result.questions[questionId]?.status ?? 'pending')) {
    throw new Error('Câu này không ở trạng thái tự đánh giá hoặc câu hỗn hợp.');
  }
  const questions = { ...result.questions, [questionId]: {
    ...result.questions[questionId], selfAssessment: { earnedPoints, assessedAt: Date.now() },
  } };
  return { ...result, questions, summary: summarizeExam(submission, questions), updatedAt: Date.now() };
}

export function buildLearningRecommendations(
  submission: ExamSubmission, results: ExamGradingResult['questions'],
): { patternId: string; questionIds: string[] }[] {
  const grouped = new Map<string, string[]>();
  for (const question of submission.questions) {
    const row = results[question.questionId];
    const needsReview = row?.status === 'unanswered'
      || row?.status === 'mixed_sql_failed'
      || (row?.status === 'graded' && (row.grade?.earnedPoints ?? 0) < (question.maxPoints ?? 0))
      || (row && isManualOrMixedStatus(row.status) && row.selfAssessment !== undefined
        && row.selfAssessment.earnedPoints < (question.maxPoints ?? 0));
    if (!needsReview) continue;
    for (const patternId of new Set(question.patternIds ?? [])) {
      const ids = grouped.get(patternId) ?? [];
      if (!ids.includes(question.questionId)) ids.push(question.questionId);
      grouped.set(patternId, ids);
    }
  }
  return [...grouped].map(([patternId, questionIds]) => ({ patternId, questionIds }));
}

interface GradingPorts {
  load: () => Promise<ExamGradingResult | undefined>;
  save: (result: ExamGradingResult) => Promise<void>;
  grade: (question: ExamSubmissionQuestion, script: string) => Promise<ExamGradeQuestionResponse>;
  beforeRun?: () => Promise<void>;
  onQuestion?: (question: ExamSubmissionQuestion) => void;
}

export async function gradeExam(
  submission: ExamSubmission,
  ports: GradingPorts,
  options: { regradeWithRevision?: boolean } = {},
): Promise<ExamGradingResult> {
  const restored = await ports.load();
  const existingRevisions = [...(restored?.gradingRevisions ?? [])];
  let baseQuestions: Record<string, ExamQuestionGrade> = { ...restored?.questions };
  let baseRevisions = existingRevisions;

  if (options.regradeWithRevision && restored && Object.keys(restored.questions).length > 0) {
    baseRevisions = [
      ...existingRevisions,
      {
        revision: existingRevisions.length + 1,
        updatedAt: restored.updatedAt,
        summary: restored.summary,
        questions: structuredClone(restored.questions),
      },
    ];
    // Preserve manual self-assessments while clearing machine-graded slots for a fresh run
    const cleared: Record<string, ExamQuestionGrade> = {};
    for (const [qid, row] of Object.entries(restored.questions)) {
      if (row.selfAssessment) {
        cleared[qid] = { status: 'self_check', selfAssessment: row.selfAssessment };
      }
    }
    baseQuestions = options.regradeWithRevision ? {} : cleared;
    for (const [qid, row] of Object.entries(restored.questions)) {
      if (row.selfAssessment) {
        baseQuestions[qid] = { status: row.status, selfAssessment: row.selfAssessment };
      }
    }
  }

  const questions = { ...baseQuestions };
  const result = (): ExamGradingResult => ({
    submissionId: submission.submissionId,
    questions: { ...questions },
    summary: summarizeExam(submission, questions),
    updatedAt: Date.now(),
    ...(baseRevisions.length > 0 ? { gradingRevisions: baseRevisions } : {}),
  });
  const todo = submission.questions.filter(({ questionId }) =>
    options.regradeWithRevision || !questions[questionId] || questions[questionId].status === 'system_error');
  let checkpoint = restored && !options.regradeWithRevision
    ? {
        ...restored,
        summary: summarizeExam(submission, questions),
        ...(baseRevisions.length > 0 ? { gradingRevisions: baseRevisions } : {}),
      }
    : result();
  if (!restored || options.regradeWithRevision) await ports.save(checkpoint);
  if (todo.length) await ports.beforeRun?.();
  for (const question of todo) {
    ports.onQuestion?.(question);
    const prevSelf = questions[question.questionId]?.selfAssessment;
    const nextRow = await gradeQuestion(question, ports.grade);
    questions[question.questionId] = prevSelf && isManualOrMixedStatus(nextRow.status)
      ? { ...nextRow, selfAssessment: prevSelf }
      : nextRow;
    checkpoint = result();
    await ports.save(checkpoint);
  }
  return checkpoint;
}

async function gradeQuestion(question: ExamSubmissionQuestion, grade: GradingPorts['grade']): Promise<ExamQuestionGrade> {
  if (question.mapping === 'unresolved') return { status: 'unresolved', message: 'Cần rà soát ánh xạ trước khi chấm.' };
  if (question.assessment === 'self_check') return { status: 'self_check', message: 'Câu này dùng tiêu chí tự đánh giá.' };
  const script = buildSqlExamExecutionScript(question);
  if (!hasSqlContent(script)) {
    return question.assessment === 'mixed'
      ? { status: 'unanswered', message: 'Chưa nộp bài SQL. Phần SQL và phần sơ đồ quan hệ đều chưa được thực hiện.' }
      : { status: 'unanswered' };
  }
  try {
    const response = await grade(question, script);
    const graded = response.grade;
    if (response.infrastructureError || graded.status === 'grader_error'
      || graded.testCaseResults.some(({ status }) => status === 'grader_error')) {
      return { status: 'system_error', grade: graded, message: response.infrastructureError ?? graded.summaryMessage };
    }
    if (graded.questionId !== question.questionId || graded.maxPoints !== question.maxPoints
      || !Number.isFinite(graded.earnedPoints) || graded.earnedPoints < 0 || graded.earnedPoints > graded.maxPoints) {
      return { status: 'system_error', grade: graded, message: 'Kết quả Grader không khớp metadata điểm của câu.' };
    }
    if (question.assessment === 'mixed') {
      if (graded.passed) {
        return {
          status: 'mixed_sql_passed',
          grade: graded,
          message:
            'Phần SQL đã đạt đầy đủ kiểm thử trên MySQL 8.4. Phần sơ đồ quan hệ chưa chấm tự động được và đề gốc không tách riêng trọng số hai phần.',
        };
      }
      return {
        status: 'mixed_sql_failed',
        grade: graded,
        message:
          'Phần SQL chưa đạt kiểm thử trên MySQL 8.4 (xem chi tiết bảng/cột/PK/FK bên dưới). Phần sơ đồ quan hệ vẫn cần tự đối chiếu.',
      };
    }
    return { status: 'graded', grade: graded };
  } catch (error) {
    return { status: 'system_error', message: error instanceof Error ? error.message : 'Lỗi hệ thống chấm SQL.' };
  }
}
