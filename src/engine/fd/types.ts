import type { BaseQuestion, FD, RelationSchema } from '@/types/spec';

export type { BaseQuestion, FD, QuestionType, RelationSchema } from '@/types/spec';

/** Configurable safety budgets for exponential FD Engine algorithms. */
export interface FdEngineLimits {
  maxClosureIterations: number;
  maxKeySearchStates: number;
  maxProjectionStates: number;
  maxSearchNodes: number;
  maxChaseIterations: number;
  maxChaseCells: number;
  maxChaseTraceCells: number;
  maxTraceEntries: number;
}

export const DEFAULT_FD_LIMITS: Readonly<FdEngineLimits> = {
  maxClosureIterations: 10_000,
  maxKeySearchStates: 65_536,
  maxProjectionStates: 65_536,
  maxSearchNodes: 250_000,
  maxChaseIterations: 5_000,
  maxChaseCells: 25_000,
  maxChaseTraceCells: 20_000,
  maxTraceEntries: 1_000,
};

export type FdErrorCode =
  | 'EMPTY_INPUT'
  | 'SYNTAX_ERROR'
  | 'AMBIGUOUS_ATTRIBUTE_SYNTAX'
  | 'AMBIGUOUS_FD_SEPARATOR'
  | 'UNKNOWN_ATTRIBUTE'
  | 'EMPTY_SET_NOT_ALLOWED'
  | 'EMPTY_LHS_NOT_ALLOWED'
  | 'EMPTY_RHS_NOT_ALLOWED'
  | 'INVALID_OPTION'
  | 'INVALID_QUESTION_DATA'
  | 'LIMIT_EXCEEDED'
  | 'UNSUPPORTED_QUESTION_TYPE'
  | 'MATHEMATICAL_MISMATCH'
  | 'PARTIAL_MATCH'
  | 'REQUIRES_MANUAL_RUBRIC';

/** Thrown when a computation exceeds configured complexity or state limits. */
export class LimitExceededError extends Error {
  readonly code = 'LIMIT_EXCEEDED' as const;
  readonly algorithm: string;
  readonly limitName: keyof FdEngineLimits;
  readonly limitValue: number;
  readonly observedValue: number;

  constructor(
    algorithm: string,
    limitName: keyof FdEngineLimits,
    limitValue: number,
    observedValue: number,
    message?: string,
  ) {
    super(
      message ??
        `Thuật toán ${algorithm} vượt giới hạn xử lý (${limitName}: ${observedValue} > ${limitValue}).`,
    );
    this.name = 'LimitExceededError';
    this.algorithm = algorithm;
    this.limitName = limitName;
    this.limitValue = limitValue;
    this.observedValue = observedValue;
  }
}

/** Thrown when input question schema or parameters are mathematically invalid. */
export class InvalidQuestionError extends Error {
  readonly code = 'INVALID_QUESTION_DATA' as const;
  readonly details: string;

  constructor(details: string) {
    super(`Dữ kiện câu hỏi không hợp lệ: ${details}`);
    this.name = 'InvalidQuestionError';
    this.details = details;
  }
}

export interface FdParseError {
  code:
    | 'EMPTY_INPUT'
    | 'SYNTAX_ERROR'
    | 'AMBIGUOUS_ATTRIBUTE_SYNTAX'
    | 'AMBIGUOUS_FD_SEPARATOR'
    | 'UNKNOWN_ATTRIBUTE'
    | 'EMPTY_SET_NOT_ALLOWED'
    | 'EMPTY_LHS_NOT_ALLOWED'
    | 'EMPTY_RHS_NOT_ALLOWED'
    | 'INVALID_OPTION';
  message: string;
  details?: string[];
}

export type ParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: FdParseError };

export interface FdEngineOptions {
  limits?: Partial<FdEngineLimits>;
  allowEmptyLhs?: boolean;
}

/* ---------- Algorithm Result & Trace Types ---------- */

export interface ClosureStep {
  stepIndex: number;
  fdIndex: number;
  fd: FD;
  added: string[];
  closureAfter: string[];
}

export interface ClosureResult {
  initial: string[];
  closure: string[];
  steps: ClosureStep[];
  traceTruncated: boolean;
}

export interface ClosureCardinalityItem {
  label: string;
  attributes: string[];
  closure: string[];
  cardinality: number;
  steps: ClosureStep[];
}

export interface ClosureCardinalityResult {
  order: 'asc' | 'desc';
  items: ClosureCardinalityItem[];
  tieGroups: string[][];
}

export interface TnTdTgPartition {
  leftAttributes: string[];
  rightAttributes: string[];
  tn: string[];
  td: string[];
  tg: string[];
}

export interface MinimalKeyStep {
  stepIndex: number;
  candidateAttribute: string;
  testedSubset: string[];
  closure: string[];
  isSuperkey: boolean;
  kept: string[];
}

export interface MinimalKeyResult {
  key: string[];
  steps: MinimalKeyStep[];
}

export interface AllCandidateKeysResult {
  partition: TnTdTgPartition;
  keys: string[][];
  testedSubsetsCount: number;
  prunedSubsetsCount: number;
  steps: string[];
}

export interface FdEntailmentResult {
  fd: FD;
  entailed: boolean;
  closure: string[];
  missing: string[];
  steps: ClosureStep[];
}

export interface EquivalenceResult {
  equivalent: boolean;
  fEntailsG: boolean;
  gEntailsF: boolean;
  notEntailedByG: FdEntailmentResult[];
  notEntailedByF: FdEntailmentResult[];
}

export interface CoverTransformStep {
  phase: 'split_rhs' | 'reduce_lhs' | 'remove_redundant';
  description: string;
  targetFd?: FD;
  replacementFd?: FD;
  removedAttribute?: string;
  removedFd?: FD;
  resultingFds: FD[];
}

export interface NonRedundantCoverResult {
  fds: FD[];
  removedFds: FD[];
  steps: CoverTransformStep[];
}

export interface MinimalCoverResult {
  splitFds: FD[];
  afterLhsReduction: FD[];
  minimalCover: FD[];
  steps: CoverTransformStep[];
}

export interface MinimalCoverValidation {
  isValid: boolean;
  isMinimalCover: boolean;
  isNonRedundantCover: boolean;
  equivalentToOriginal: boolean;
  equivalence: EquivalenceResult;
  singleRhsOk: boolean;
  singleRhsViolations: FD[];
  extraneousLhsOk: boolean;
  extraneousLhsViolations: { fd: FD; extraneousAttribute: string }[];
  redundantFdOk: boolean;
  redundantFdViolations: FD[];
}

export type ProjectionValidationMode =
  | 'equivalent'
  | 'minimal_cover'
  | 'non_redundant'
  | 'full_closure_non_trivial';

export interface ProjectionResult {
  subSchema: string[];
  fds: FD[];
  minimalBasis: FD[];
  testedSubsetsCount: number;
  prunedSubsetsCount: number;
}

export interface ProjectionValidation {
  isValid: boolean;
  mode: ProjectionValidationMode;
  allAttributesInSubSchema: boolean;
  outOfScopeAttributes: string[];
  equivalentToProjection: boolean;
  equivalence?: EquivalenceResult;
  coverCheck?: MinimalCoverValidation;
}

export type NormalFormLevel = 'NON_1NF' | '1NF' | '2NF' | '3NF' | 'BCNF';

export interface PartialDependencyViolation {
  key: string[];
  determinant: string[];
  dependent: string;
  closure: string[];
  derivedFromDirectFd: boolean;
}

export interface NfViolation {
  fd: FD;
  violatedNf: '2NF' | '3NF' | 'BCNF';
  determinantIsSuperkey: boolean;
  dependentIsPrime: boolean;
  reason: string;
}

export interface NormalFormResult {
  highestNf: NormalFormLevel;
  assumed1NF: boolean;
  oneNfVerified: boolean;
  assumptions: string[];
  candidateKeys: string[][];
  primeAttributes: string[];
  nonPrimeAttributes: string[];
  declaredPrimaryKey?: {
    attributes: string[];
    isSuperkey: boolean;
    isCandidateKey: boolean;
    in2NFWrtDeclaredPk: boolean;
    partialDependenciesOnDeclaredPk: PartialDependencyViolation[];
  };
  in2NF: boolean;
  in3NF: boolean;
  inBCNF: boolean;
  partialDependencies: PartialDependencyViolation[];
  transitiveDependencies: {
    key: string[];
    via: string[];
    dependent: string;
  }[];
  violations3NF: NfViolation[];
  violationsBCNF: NfViolation[];
}

export interface ChaseChange {
  row1Based: number;
  colAttribute: string;
  from: string;
  to: string;
}

export interface ChaseStep {
  stepIndex: number;
  pass: number;
  fd: FD;
  matchedRowIndices1Based: number[];
  changes: ChaseChange[];
  matrixSnapshot: string[][];
}

export interface ChaseResult {
  isLossless: boolean;
  allARowNumbers1Based: number[];
  attributes: string[];
  decomposition: string[][];
  initialMatrix: string[][];
  finalMatrix: string[][];
  steps: ChaseStep[];
  iterations: number;
  traceTruncated: boolean;
}

export interface BinaryLosslessResult {
  coversAllAttributes: boolean;
  intersection: string[];
  leftDiff: string[];
  rightDiff: string[];
  intersectionClosure: string[];
  satisfiesLeft: boolean;
  satisfiesRight: boolean;
  isLossless: boolean;
}

export interface DependencyPreservationResult {
  isPreserving: boolean;
  missingFds: {
    fd: FD;
    closureInProjectedUnion: string[];
    missingRhs: string[];
  }[];
  checkedFdsCount: number;
}

export interface SubSchemaReport {
  schema: string[];
  projectedFds: FD[];
  highestNf: NormalFormLevel;
}

export interface DecompositionResult {
  targetNf: '3NF' | 'BCNF';
  schemas: string[][];
  steps: string[];
  coversAllAttributes: boolean;
  isLossless: boolean;
  isDepPreserving: boolean;
  allSubSchemasSatisfyTargetNf: boolean;
  subSchemaReports: SubSchemaReport[];
}

export interface DecompositionValidation {
  isValid: boolean;
  coversAllAttributes: boolean;
  missingAttributes: string[];
  extraAttributes: string[];
  hasEmptySubSchema: boolean;
  isLossless: boolean;
  isDepPreserving: boolean;
  allSubSchemasSatisfyTargetNf: boolean;
  violatingSubSchemas: SubSchemaReport[];
}

/* ---------- Full Chapter 4 Question Union (SPEC-06) ---------- */

export interface EngineAttributeClosureQuestion extends BaseQuestion {
  type: 'attribute_closure';
  relation: RelationSchema;
  targetSet: string[];
  answer?: { closure: string[] };
}

export interface EngineClosureCardinalityOrderQuestion extends BaseQuestion {
  type: 'closure_cardinality_order';
  relation: RelationSchema;
  sets: { label: string; attributes: string[] }[];
  order: 'asc' | 'desc';
  answer?: { orderedLabels: string[]; cardinalities: Record<string, number> };
}

export interface EngineCandidateKeyQuestion extends BaseQuestion {
  type: 'candidate_key';
  relation: RelationSchema;
  answer?: { validKeys?: string[][]; sampleMinimalKey?: string[] };
}

export interface EngineCandidateKeysQuestion extends BaseQuestion {
  type: 'candidate_keys';
  relation: RelationSchema;
  requireTnTgTd?: boolean;
  answer?: {
    keys: string[][];
    tn?: string[];
    td?: string[];
    tg?: string[];
  };
}

export interface EngineFdEquivalenceQuestion extends BaseQuestion {
  type: 'fd_equivalence';
  attributes: string[];
  fdsA: FD[];
  fdsB: FD[];
  answer?: { equivalent: boolean; counterexamples?: string[] };
}

export interface EngineMinimalCoverQuestion extends BaseQuestion {
  type: 'minimal_cover';
  attributes: string[];
  fds: FD[];
  requireSteps?: boolean;
  coverVariant?: 'minimal' | 'non_redundant';
  answer?: { canonicalExamples?: FD[][]; steps?: string[] };
}

export interface EngineFdProjectionQuestion extends BaseQuestion {
  type: 'fd_projection';
  relation: RelationSchema;
  subSchema: string[];
  projectionMode?: ProjectionValidationMode;
  answer?: { projectedFds: FD[] };
}

export interface EngineNormalFormQuestion extends BaseQuestion {
  type: 'normal_form';
  relation: RelationSchema;
  declaredPrimaryKey?: string[];
  assumed1NF?: boolean;
  mode?: 'highest' | '2nf_given_pk' | 'violation_reason';
  answer?: {
    highestNf: 'NON_1NF' | '1NF' | '2NF' | '3NF' | 'BCNF';
    candidateKeys?: string[][];
  };
}

export type ChaseRowRequirement = 'none' | 'any' | 'all';

export interface EngineLosslessJoinQuestion extends BaseQuestion {
  type: 'lossless_join';
  relation: RelationSchema;
  decomposition: string[][];
  method: 'chase_algorithm_5' | 'binary_theorem';
  rowNumberRequirement?: ChaseRowRequirement;
  sampleTableData?: {
    columns: string[];
    rows: string[][];
    caption?: string;
  };
  answer?: {
    isLossless: boolean;
    allARowNumbers1Based?: number[];
    chaseTrace?: string[][];
  };
}

export interface EngineDependencyPreservationQuestion extends BaseQuestion {
  type: 'dependency_preservation';
  relation: RelationSchema;
  decomposition: string[][];
  answer?: { isPreserving: boolean; missingFds?: FD[] };
}

export interface EngineDecompositionQuestion extends BaseQuestion {
  type: 'decomposition';
  relation: RelationSchema;
  targetNf: '3NF' | 'BCNF';
  requireLossless: boolean;
  requireDepPreserving: boolean;
  answer?: { sampleSchemas: string[][] };
}

export interface EngineWorkedSolutionRubricItem {
  id: string;
  description: string;
  points: number;
  autoCheckType?: 'minimal_cover' | 'candidate_key' | 'attribute_closure' | 'lossless_join';
}

export interface EngineWorkedSolutionQuestion extends BaseQuestion {
  type: 'worked_solution';
  relation?: RelationSchema;
  attributes?: string[];
  fds?: FD[];
  context?: Record<string, unknown>;
  rubric: EngineWorkedSolutionRubricItem[];
  answer?: { referenceSteps: string[]; finalSummary: string };
}

export interface EngineSingleChoiceQuestion extends BaseQuestion {
  type: 'single_choice';
  relation?: RelationSchema;
  options: { id: string; text: string }[];
  answer: { correctOptionId: string };
}

export interface EngineMultipleChoiceQuestion extends BaseQuestion {
  type: 'multiple_choice';
  relation?: RelationSchema;
  options: { id: string; text: string }[];
  answer: { correctOptionIds: string[] };
}

export interface EngineSqlPlaceholderQuestion extends BaseQuestion {
  type: 'sql';
}

export type FdQuestion =
  | EngineAttributeClosureQuestion
  | EngineClosureCardinalityOrderQuestion
  | EngineCandidateKeyQuestion
  | EngineCandidateKeysQuestion
  | EngineFdEquivalenceQuestion
  | EngineMinimalCoverQuestion
  | EngineFdProjectionQuestion
  | EngineNormalFormQuestion
  | EngineLosslessJoinQuestion
  | EngineDependencyPreservationQuestion
  | EngineDecompositionQuestion
  | EngineWorkedSolutionQuestion
  | EngineSingleChoiceQuestion
  | EngineMultipleChoiceQuestion
  | EngineSqlPlaceholderQuestion;

/* ---------- Grading Contract ---------- */

export type FdGradeStatus =
  | 'correct'
  | 'incorrect'
  | 'partial'
  | 'invalid_input'
  | 'manual_review'
  | 'unsupported';

export interface FdCriterionResult {
  id: string;
  label: string;
  passed: boolean;
  detail?: string;
}

export interface FdGradeResult {
  status: FdGradeStatus;
  scoreRatio: number | null;
  errorCode: FdErrorCode | null;
  feedback: string;
  criteria: FdCriterionResult[];
  trace: unknown | null;
  needsReview: boolean;
  reviewReason?: string;
}

export interface GradeOptions {
  limits?: Partial<FdEngineLimits>;
  allowSolutionTrace?: boolean;
  allowEmptyLhs?: boolean;
  selfCheckedRubricIds?: string[];
  structuredFinalAnswer?: string;
  tnTgTdInput?: {
    tn?: string;
    td?: string;
    tg?: string;
  };
}
