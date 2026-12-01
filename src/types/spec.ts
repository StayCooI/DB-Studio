export interface FD {
  lhs: string[];
  rhs: string[];
}

export interface RelationSchema {
  name?: string;
  attributes: string[];
  fds: FD[];
}

export interface QuestionSource {
  exam: string | null;
  year: string | null;
  shift: string | null;
  questionNumber: string | null;
  isSynthetic: boolean;
  note: string | null;
  materialId: string | null;
  page: number | null;
  derivedFrom: string | null;
}

export interface QuestionHints {
  level1: string;
  level2: string;
  solution: string;
}

export interface QuestionVerification {
  status: 'pending' | 'verified' | 'rejected';
  method: 'algorithm' | 'mysql' | 'manual' | 'combined';
  notes: string | null;
}

export type QuestionType =
  | 'attribute_closure'
  | 'closure_cardinality_order'
  | 'candidate_key'
  | 'candidate_keys'
  | 'fd_equivalence'
  | 'minimal_cover'
  | 'fd_projection'
  | 'normal_form'
  | 'lossless_join'
  | 'dependency_preservation'
  | 'decomposition'
  | 'worked_solution'
  | 'single_choice'
  | 'multiple_choice'
  | 'sql';

export interface BaseQuestion {
  schemaVersion: 1;
  id: string;
  type: QuestionType;
  chapterId: string;
  topicIds: string[];
  title: string;
  prompt: string;
  source: QuestionSource;
  hints: QuestionHints;
  relatedKnowledgeIds: string[];
  verification: QuestionVerification;
}

export interface AttributeClosureQuestion extends BaseQuestion {
  type: 'attribute_closure';
  relation: RelationSchema;
  targetSet: string[];
  answer: { closure: string[] };
}

export interface CandidateKeysQuestion extends BaseQuestion {
  type: 'candidate_keys';
  relation: RelationSchema;
  requireTnTgTd?: boolean;
  answer: {
    keys: string[][];
    tn?: string[];
    td?: string[];
    tg?: string[];
  };
}

export interface MinimalCoverQuestion extends BaseQuestion {
  type: 'minimal_cover';
  attributes: string[];
  fds: FD[];
  requireSteps?: boolean;
  answer: {
    canonicalExamples: FD[][];
    steps?: string[];
  };
}

export interface LosslessJoinQuestion extends BaseQuestion {
  type: 'lossless_join';
  relation: RelationSchema;
  decomposition: string[][];
  method: 'chase_algorithm_5' | 'binary_theorem';
  rowNumberRequirement?: 'none' | 'any' | 'all';
  sampleTableData?: {
    columns: string[];
    rows: string[][];
    caption?: string;
  };
  answer: {
    isLossless: boolean;
    allARowNumbers1Based?: number[];
    chaseTrace?: string[][];
  };
}

export interface SingleChoiceQuestion extends BaseQuestion {
  type: 'single_choice';
  relation?: RelationSchema;
  options: { id: string; text: string }[];
  answer: { correctOptionId: string };
}

export type TheoryDemoQuestion =
  | AttributeClosureQuestion
  | CandidateKeysQuestion
  | MinimalCoverQuestion
  | LosslessJoinQuestion
  | SingleChoiceQuestion;

export interface SqlTableSchema {
  name: string;
  description: string;
  columns: {
    name: string;
    type: string;
    key?: 'PK' | 'FK';
    references?: string;
    nullable?: boolean;
  }[];
  sampleRows: Record<string, string | number | null>[];
}

export interface SqlDemoQuestion extends BaseQuestion {
  type: 'sql';
  datasetId: string;
  datasetName: string;
  questionDelimiterIndex: number;
  mysqlVersion: '8.4';
  gradingMode: 'result_set' | 'schema' | 'state' | 'behavior';
  columnNamePolicy: 'exact' | 'case_insensitive' | 'ignore';
  rowOrderPolicy: 'ordered' | 'unordered';
  numericTolerance: number | null;
  referenceSolution: string;
  testCaseIds: string[];
  selfCheckRubric: { id: string; criterion: string }[];
  expectedPreview: {
    columns: string[];
    rows: (string | number | null)[][];
    note: string;
  };
  schema: SqlTableSchema[];
}

export interface KnowledgeArticle {
  id: string;
  chapterId: string;
  chapterTitle: string;
  title: string;
  summary: string;
  definition: string;
  formulas: { label: string; latex: string }[];
  algorithmSteps: string[];
  example: {
    title: string;
    body: string;
    latex?: string;
  };
  commonMistakes: string[];
  linkedQuestionIds: string[];
}

export interface ExamMilestone {
  id: 'gk2' | 'lab' | 'final';
  label: string;
  shortLabel: string;
  scope: string;
  defaultDate: string; // YYYY-MM-DD
}

export type DayStatus = 'unstarted' | 'in_progress' | 'completed';

export interface RoadmapDayDemo {
  day: number;
  milestoneId: ExamMilestone['id'];
  topic: string;
  status: DayStatus;
  targetQuestionId?: string;
  targetRoute: AppRoute;
}

export type AppRoute =
  | 'roadmap'
  | 'practice'
  | 'sql'
  | 'library'
  | 'mock-exam'
  | 'mistakes'
  | 'cheat-sheet'
  | 'settings';

export type ThemeMode = 'ivory' | 'obsidian';

export interface ExamDatesConfig {
  gk2: string;
  lab: string;
  final: string;
}

export type DraftCheckStatus =
  | 'correct'
  | 'incorrect'
  | 'partial'
  | 'invalid_input'
  | 'manual_review'
  | 'unsupported'
  | 'unverified';

export interface QuestionDraft {
  questionId: string;
  answerInput: string;
  scratchpad: string;
  chaseGrid?: string[][];
  revealedHintLevel: 0 | 1 | 2 | 3;
  collapsedHints: Record<1 | 2 | 3, boolean>;
  bookmarked: boolean;
  lastCheckStatus?: DraftCheckStatus;
  lastCheckMessage?: string;
  updatedAt: number;
}

export interface SqlDraft {
  questionId: string;
  code: string;
  uploadedFileName?: string;
  checkedRubricIds: string[];
  updatedAt: number;
}
