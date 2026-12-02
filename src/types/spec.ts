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

export interface WorkedSolutionRubricItem {
  id: string;
  description: string;
  points: number;
  autoCheckType?: 'minimal_cover' | 'candidate_key' | 'attribute_closure' | 'lossless_join';
}

export interface BaseQuestion {
  schemaVersion: 1;
  id: string;
  type: QuestionType;
  chapterId: string;
  topicIds: string[];
  title: string;
  prompt: string;
  parentGroupId?: string;
  difficulty?: 'basic' | 'exam' | 'advanced';
  officialPoints?: number | null;
  manualReviewNote?: string;
  rubric?: WorkedSolutionRubricItem[];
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

export interface ClosureCardinalityOrderQuestion extends BaseQuestion {
  type: 'closure_cardinality_order';
  relation: RelationSchema;
  sets: { label: string; attributes: string[] }[];
  order: 'asc' | 'desc';
  answer: { orderedLabels: string[]; cardinalities: Record<string, number> };
}

export interface CandidateKeyQuestion extends BaseQuestion {
  type: 'candidate_key';
  relation: RelationSchema;
  answer: { validKeys: string[][]; sampleMinimalKey: string[] };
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

export interface FdEquivalenceQuestion extends BaseQuestion {
  type: 'fd_equivalence';
  attributes: string[];
  fdsA: FD[];
  fdsB: FD[];
  answer: { equivalent: boolean; counterexamples?: string[] };
}

export interface MinimalCoverQuestion extends BaseQuestion {
  type: 'minimal_cover';
  attributes: string[];
  fds: FD[];
  requireSteps?: boolean;
  coverVariant?: 'minimal' | 'non_redundant';
  answer: {
    canonicalExamples: FD[][];
    steps?: string[];
  };
}

export interface FdProjectionQuestion extends BaseQuestion {
  type: 'fd_projection';
  relation: RelationSchema;
  subSchema: string[];
  projectionMode?: 'equivalent' | 'minimal_cover' | 'non_redundant' | 'full_closure_non_trivial';
  answer: { projectedFds: FD[] };
}

export interface NormalFormQuestion extends BaseQuestion {
  type: 'normal_form';
  relation: RelationSchema;
  declaredPrimaryKey?: string[];
  assumed1NF?: boolean;
  mode?: 'highest' | '2nf_given_pk' | 'violation_reason';
  answer: {
    highestNf: 'NON_1NF' | '1NF' | '2NF' | '3NF' | 'BCNF';
    candidateKeys: string[][];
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

export interface DependencyPreservationQuestion extends BaseQuestion {
  type: 'dependency_preservation';
  relation: RelationSchema;
  decomposition: string[][];
  answer: { isPreserving: boolean; missingFds?: FD[] };
}

export interface DecompositionQuestion extends BaseQuestion {
  type: 'decomposition';
  relation: RelationSchema;
  targetNf: '3NF' | 'BCNF';
  requireLossless: boolean;
  requireDepPreserving: boolean;
  answer: { sampleSchemas: string[][] };
}

export interface WorkedSolutionQuestion extends BaseQuestion {
  type: 'worked_solution';
  relation?: RelationSchema;
  attributes?: string[];
  fds?: FD[];
  context?: Record<string, unknown>;
  rubric: WorkedSolutionRubricItem[];
  answer: { referenceSteps: string[]; finalSummary: string };
}

export interface SingleChoiceQuestion extends BaseQuestion {
  type: 'single_choice';
  relation?: RelationSchema;
  options: { id: string; text: string }[];
  answer: { correctOptionId: string };
}

export interface MultipleChoiceQuestion extends BaseQuestion {
  type: 'multiple_choice';
  relation?: RelationSchema;
  options: { id: string; text: string }[];
  answer: { correctOptionIds: string[] };
}

export type TheoryDemoQuestion =
  | AttributeClosureQuestion
  | CandidateKeysQuestion
  | MinimalCoverQuestion
  | LosslessJoinQuestion
  | SingleChoiceQuestion;

export type Chapter4Question =
  | AttributeClosureQuestion
  | ClosureCardinalityOrderQuestion
  | CandidateKeyQuestion
  | CandidateKeysQuestion
  | FdEquivalenceQuestion
  | MinimalCoverQuestion
  | FdProjectionQuestion
  | NormalFormQuestion
  | LosslessJoinQuestion
  | DependencyPreservationQuestion
  | DecompositionQuestion
  | WorkedSolutionQuestion
  | SingleChoiceQuestion
  | MultipleChoiceQuestion;

export interface ExamQuestionGroup {
  parentId: string;
  questionNumber: string;
  officialPoints: number | null;
  subQuestionIds: string[];
  note: string | null;
}

export interface ExamManifest {
  schemaVersion: 1;
  examId: string;
  title: string;
  category:
    | 'khang_gk2'
    | 'slide_exercises'
    | 'other_midterm'
    | 'supplementary_exam'
    | 'synthetic_practice';
  source: {
    exam: string | null;
    year: string | null;
    shift: string | null;
    materialId: string | null;
    pages: number[];
    isSynthetic: boolean;
    note: string | null;
  };
  durationMinutes: number | null;
  totalPoints: number | null;
  orderedQuestionIds: string[];
  grouping: ExamQuestionGroup[];
}

export interface QuestionBankBatchMeta {
  batchId: string;
  file: string;
  title: string;
  category:
    | 'khang_gk2'
    | 'slide_exercises'
    | 'other_midterm'
    | 'supplementary_exam'
    | 'synthetic';
  questionCount: number;
  verifiedCount: number;
  pendingCount: number;
  rejectedCount: number;
}

export interface QuestionBankIndex {
  schemaVersion: 1;
  chapterId: string;
  batches: QuestionBankBatchMeta[];
  examManifests: { examId: string; file: string; title: string }[];
}

export interface SourceAuditEntry {
  questionId: string;
  materialId: string | null;
  page: number | null;
  originalQuestionNumber: string | null;
  isSynthetic: boolean;
  derivedFrom: string | null;
  verificationMethod: QuestionVerification['method'];
  verificationStatus: QuestionVerification['status'];
  schemaValidated: boolean;
  mathematicalAnswerVerified: boolean;
  solutionStepsManuallyVerified: boolean;
  autoGradingSupported: 'full' | 'partial_final_only' | 'none';
  manualReviewRequired: boolean;
  notes: string | null;
}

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

export type KnowledgeExamPriority = 'core_exam' | 'supporting_knowledge' | 'supplementary';

export interface KnowledgeFormula {
  label: string;
  latex: string;
}

export interface KnowledgeAlgorithmStep {
  step: string;
  explanation?: string;
}

export interface KnowledgeMethodOrAlgorithm {
  name: string;
  input?: string;
  output?: string;
  stoppingCondition?: string;
  steps: KnowledgeAlgorithmStep[];
  pseudocode?: string;
  conventionNote?: string;
}

export interface KnowledgeExampleTable {
  caption?: string;
  columns: string[];
  rows: string[][];
}

export interface KnowledgeWorkedExample {
  id: string;
  title: string;
  origin: 'slide_example' | 'custom_example';
  difficulty: 'basic' | 'exam_level';
  problem: string;
  relation?: RelationSchema;
  targetSet?: string[];
  decomposition?: string[][];
  subSchema?: string[];
  steps: string[];
  tables?: KnowledgeExampleTable[];
  conclusion: string;
  verificationNote: string;
}

export interface KnowledgeExamTemplate {
  scenario: string;
  templateLines: string[];
  note: string;
}

export interface KnowledgeQuickRevision {
  definition: string;
  formulas: KnowledgeFormula[];
  algorithmSteps: string[];
  keyTips: string[];
}

export interface KnowledgeSourceReference {
  materialId: string;
  title: string;
  pages: number[];
  contentType: 'slide_course' | 'supplementary' | 'exam_scope';
  note?: string;
}

export interface KnowledgeDiscrepancyNote {
  title: string;
  slidePage: number;
  slideClaim: string;
  verifiedTruth: string;
  explanation: string;
}

export interface KnowledgeInteractivePreset {
  label: string;
  attributes: string[];
  fds: FD[];
  targetSet?: string[];
  decomposition?: string[][];
}

export interface KnowledgeInteractiveDemo {
  kind: 'closure' | 'candidate_keys' | 'minimal_cover' | 'chase';
  presets: KnowledgeInteractivePreset[];
}

export interface KnowledgeVerification {
  status: 'verified' | 'pending' | 'rejected';
  method: 'algorithm' | 'manual' | 'combined';
  verifiedByEngine: boolean;
  notes: string;
}

export interface KnowledgeArticle {
  schemaVersion: 1;
  id: string;
  topicId: string;
  chapterId: string;
  chapterTitle: string;
  sectionGroup: string;
  order: number;
  examPriority: KnowledgeExamPriority;
  title: string;
  summary: string;
  keywords?: string[];
  learningObjectives: string[];
  prerequisites: string[];
  intuitiveExplanation: string;
  formalDefinition: {
    text: string;
    formulas: KnowledgeFormula[];
  };
  methodOrAlgorithm?: KnowledgeMethodOrAlgorithm;
  workedExamples: KnowledgeWorkedExample[];
  commonMistakes: string[];
  examAnswerTemplate?: KnowledgeExamTemplate;
  quickRevision: KnowledgeQuickRevision;
  sourceReferences: KnowledgeSourceReference[];
  discrepancyNotes?: KnowledgeDiscrepancyNote[];
  relatedTopicIds: string[];
  relatedQuestionIds: string[];
  interactiveDemo?: KnowledgeInteractiveDemo;
  verification: KnowledgeVerification;
}

export interface KnowledgeChapterIndex {
  schemaVersion: 1;
  chapterId: string;
  chapterTitle: string;
  topics: {
    topicId: string;
    file: string;
    order: number;
    title: string;
    examPriority: KnowledgeExamPriority;
    sectionGroup: string;
  }[];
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

export interface DraftPreviousCheck {
  answerInput: string;
  status: DraftCheckStatus;
  message: string;
  checkedAt: number;
}

export interface QuestionDraft {
  questionId: string;
  answerInput: string;
  scratchpad: string;
  chaseGrid?: string[][];
  tnTgTd?: { tn: string; td: string; tg: string };
  selfCheckedRubricIds?: string[];
  selfAssessmentStatus?: 'passed' | 'needs_review';
  dependentSourceInput?: string;
  revealedHintLevel: 0 | 1 | 2 | 3;
  collapsedHints: Record<1 | 2 | 3, boolean>;
  bookmarked: boolean;
  lastCheckStatus?: DraftCheckStatus;
  lastCheckMessage?: string;
  previousCheck?: DraftPreviousCheck;
  updatedAt: number;
}

export type MistakeReviewStatus = 'unresolved' | 'reviewing' | 'reviewed';

export interface MistakeHistoryEntry {
  answer: string;
  feedback: string;
  timestamp: number;
  context: 'practice' | 'mock_exam';
}

export interface MistakeRecord {
  questionId: string;
  sourceLabel: string;
  topicIds: string[];
  questionType: Chapter4Question['type'];
  difficulty: 'basic' | 'exam' | 'advanced';
  submittedAnswer: string;
  gradingFeedback: string;
  wrongCount: number;
  lastWrongAt: number;
  wrongHistory: MistakeHistoryEntry[];
  reviewStatus: MistakeReviewStatus;
  personalNote: string;
  lastPracticedCorrectAt?: number;
}

export interface MockExamQuestionSnapshot {
  questionId: string;
  answerInput: string;
  status: DraftCheckStatus | 'unanswered';
  feedback: string;
  isPartialFinalOnly: boolean;
  isPureManualReview: boolean;
  dependentSourceInput?: string;
}

export interface MockExamOfficialGroupScore {
  parentId: string;
  questionNumber: string;
  officialPoints: number | null;
  earnedPoints: number | null;
  statusLabel: string;
}

export interface MockExamTypeBreakdown {
  total: number;
  correct: number;
  incorrect: number;
  partial: number;
  manual: number;
  blank: number;
  invalid: number;
}

export interface MockExamSnapshotResult {
  scoringPolicyVersion?: string;
  correctCount: number;
  incorrectCount: number;
  blankCount: number;
  partialCount: number;
  manualReviewCount: number;
  invalidInputCount: number;
  autoGradableTotal: number;
  elapsedSeconds: number;
  determinedEarnedPoints: number | null;
  determinedMaxPoints: number | null;
  recordedOfficialMaxPoints?: number | null;
  undeterminedMaxPoints?: number | null;
  undeterminedNote: string | null;
  groupScores: MockExamOfficialGroupScore[];
  byType: Record<string, MockExamTypeBreakdown>;
  perQuestion: Record<string, MockExamQuestionSnapshot>;
}

export interface MockExamSession {
  sessionId: string;
  examId: string;
  examTitle: string;
  isSynthetic: boolean;
  status: 'in_progress' | 'submitted';
  durationMinutes: number;
  startedAt: number;
  deadlineAt: number;
  submittedAt?: number;
  activeQuestionId: string;
  flaggedQuestionIds: string[];
  answers: Record<string, string>;
  chaseGrids: Record<string, string[][]>;
  scratchpads: Record<string, string>;
  selfCheckedRubrics: Record<string, string[]>;
  selfAssessments?: Record<string, 'passed' | 'needs_review'>;
  snapshot?: MockExamSnapshotResult;
}

export interface LessonProgressRecord {
  articleId: string;
  openedAt: number;
  markedReadAt?: number;
}

export interface SqlDraft {
  questionId: string;
  code: string;
  uploadedFileName?: string;
  checkedRubricIds: string[];
  updatedAt: number;
}
