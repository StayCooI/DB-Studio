import type { SqlDemoQuestion } from '@/types/spec';
import type { SqlExamSet } from '@/lib/sqlExamSets';

export type SqlMockExamMode = 'open_book' | 'original_rule' | 'closed_book';
export type SqlMockExamAssistance = 'open_book' | 'closed_book' | 'unknown';
export type SqlMockExamSaveStatus = 'saving' | 'saved' | 'error';
export type SqlMockExamStatus = 'active' | 'submitted' | 'expired';

export interface SqlMockExamQuestionSnapshot {
  id: string;
  title: string;
  prompt: string;
  points: number | null;
  section: string | null;
  questionDelimiterIndex: number;
  sourceQuestionNumber?: string | null;
  datasetId?: string;
  datasetName: string;
  schema: SqlDemoQuestion['schema'];
}

export interface SqlMockExamSnapshot {
  title: string;
  semester: string | null;
  examCode: string | null;
  examType: SqlExamSet['examType'];
  totalPoints: number | null;
  durationMinutes: number;
  originalExamRule: string;
  dataProvenance: SqlExamSet['dataProvenance'];
  questions: SqlMockExamQuestionSnapshot[];
}

export interface SqlMockExamSession {
  sessionId: string;
  examSetId: string;
  mode: SqlMockExamMode;
  assistanceRule?: SqlMockExamAssistance;
  revision?: number;
  status: SqlMockExamStatus;
  snapshot: SqlMockExamSnapshot;
  startedAt: number;
  deadlineAt: number;
  activeQuestionId: string;
  pinnedDatasetId?: string;
  drafts: Record<string, string>;
  flaggedQuestionIds: string[];
  submittedAt?: number;
}

const COMPLETE_EXAM_TYPES = new Set<SqlExamSet['examType']>(['final', 'midterm', 'sample']);

export function getEligibleSqlExamSets(examSets: SqlExamSet[]): SqlExamSet[] {
  return examSets.filter(
    (set) =>
      COMPLETE_EXAM_TYPES.has(set.examType) &&
      !set.isTestFixture &&
      set.questions.length > 0 &&
      set.questions.every((question) => question.type === 'sql' && question.verification.status === 'verified'),
  );
}

export function resolveSqlMockExamAssistance(
  mode: SqlMockExamMode,
  examSet?: Pick<SqlExamSet, 'openBook' | 'originalExamRule'>,
): SqlMockExamAssistance {
  if (mode !== 'original_rule') return mode;
  if (!examSet) return 'unknown';
  const rule = examSet.originalExamRule.toLocaleLowerCase('vi');
  // The registry also uses openBook for practice sets with a contrary or unstated original rule.
  if (/không sử dụng tài liệu|no (?:reference )?materials/.test(rule)) return 'closed_book';
  if (/không ghi|chưa rõ|unknown|không xác định|tạo bảng bắt buộc/.test(rule)) return 'unknown';
  if (examSet.openBook === true) return 'open_book';
  if (examSet.openBook === false) return 'closed_book';
  return 'unknown';
}

export function getSqlMockExamAssistance(
  session: SqlMockExamSession,
  examSets: readonly SqlExamSet[],
): SqlMockExamAssistance {
  return session.assistanceRule ?? resolveSqlMockExamAssistance(
    session.mode,
    examSets.find(({ id }) => id === session.examSetId),
  );
}

export function createSqlMockExamSession(
  examSet: SqlExamSet,
  options: { mode: SqlMockExamMode; durationMinutes: number; now?: number; sessionId?: string },
): SqlMockExamSession {
  const durationMinutes = Math.floor(options.durationMinutes);
  if (!Number.isFinite(durationMinutes) || durationMinutes < 1) {
    throw new Error('Thời lượng thi phải từ 1 phút trở lên.');
  }
  if (!getEligibleSqlExamSets([examSet]).length) {
    throw new Error('Bộ đề chưa đủ điều kiện để thi thử.');
  }

  const now = options.now ?? Date.now();
  const questions = examSet.questions.map((question) => ({
    id: question.id,
    title: question.title,
    prompt: question.prompt,
    points: question.points ?? question.officialPoints ?? null,
    section: question.section ?? null,
    questionDelimiterIndex: question.questionDelimiterIndex,
    sourceQuestionNumber: question.source?.questionNumber ?? null,
    datasetId: question.datasetId,
    datasetName: question.datasetName,
    schema: question.schema.map((table) => ({
      ...table,
      columns: table.columns.map((column) => ({ ...column })),
      sampleRows: table.sampleRows.map((row) => ({ ...row })),
    })),
  }));

  return {
    sessionId: options.sessionId ?? crypto.randomUUID(),
    examSetId: examSet.id,
    mode: options.mode,
    assistanceRule: resolveSqlMockExamAssistance(options.mode, examSet),
    status: 'active',
    snapshot: {
      title: examSet.title,
      semester: examSet.semester,
      examCode: examSet.examCode ?? null,
      examType: examSet.examType,
      totalPoints: examSet.totalPoints,
      durationMinutes,
      originalExamRule: examSet.originalExamRule,
      dataProvenance: examSet.dataProvenance,
      questions,
    },
    startedAt: now,
    deadlineAt: now + durationMinutes * 60_000,
    activeQuestionId: questions[0].id,
    drafts: {},
    flaggedQuestionIds: [],
  };
}

export function getSqlMockExamRemainingSeconds(session: SqlMockExamSession, now = Date.now()): number {
  return Math.max(0, Math.ceil((session.deadlineAt - now) / 1_000));
}

export function expireSqlMockExamSessionIfDue(
  session: SqlMockExamSession,
  now = Date.now(),
): SqlMockExamSession | null {
  if (session.status !== 'active' || now < session.deadlineAt) return null;
  return { ...session, status: 'expired' };
}

export type SqlMockExamAction =
  | { type: 'draft'; questionId: string; sql: string }
  | { type: 'flag' | 'select'; questionId: string }
  | { type: 'pinDataset'; datasetId: string | null }
  | { type: 'submit' | 'expire' };

export function applySqlMockExamAction(
  session: SqlMockExamSession,
  action: SqlMockExamAction,
  now = Date.now(),
): SqlMockExamSession {
  const current = expireSqlMockExamSessionIfDue(session, now) ?? session;
  if ('questionId' in action && !current.snapshot.questions.some(({ id }) => id === action.questionId)) return current;

  if (action.type === 'select') {
    return current.activeQuestionId === action.questionId ? current : { ...current, activeQuestionId: action.questionId };
  }
  if (current.status !== 'active') return current;
  switch (action.type) {
    case 'draft':
      return current.drafts[action.questionId] === action.sql
        ? current
        : { ...current, drafts: { ...current.drafts, [action.questionId]: action.sql } };
    case 'flag':
      return {
        ...current,
        flaggedQuestionIds: current.flaggedQuestionIds.includes(action.questionId)
          ? current.flaggedQuestionIds.filter((id) => id !== action.questionId)
          : [...current.flaggedQuestionIds, action.questionId],
      };
    case 'pinDataset':
      return current.pinnedDatasetId === (action.datasetId ?? undefined)
        ? current
        : { ...current, pinnedDatasetId: action.datasetId ?? undefined };
    case 'submit':
      return { ...current, status: 'submitted', submittedAt: now };
    default:
      return current;
  }
}
