import { ALL_KNOWLEDGE_BY_ID } from '@/data/knowledgeLibrary';
import { CH4_VERIFIED_QUESTIONS } from '@/data/questionBank';
import { FINAL_THEORY_VERIFIED_QUESTIONS } from '@/data/finalTheoryBank';
import { compareFinalQuestionPriority } from '@/lib/finalQuestionPriority';
import { OFFICIAL_VERIFIED_SQL_QUESTIONS } from '@/lib/sqlExamSets';
import type { SqlDemoQuestion } from '@/types/spec';

export type RoadmapTrack = 'gk2' | 'sql_lab' | 'final_theory';
export type RoadmapPracticeMode = 'filtered_questions' | 'mock_exam' | 'mistakes';

export interface Gk2RoadmapDayConfig {
  day: number;
  title: string;
  subtitle: string;
  knowledgeIds: string[];
  topicIds: string[];
  requiresMockExam?: boolean;
}

export const GK2_ROADMAP_DAYS: Gk2RoadmapDayConfig[] = [
  {
    day: 1,
    title: 'Ngày 1: PTH, Armstrong, bao đóng',
    subtitle: 'Khái niệm phụ thuộc hàm, hệ tiên đề Armstrong và Thuật toán 1 tính X⁺.',
    knowledgeIds: ['k-ch4-fd', 'k-ch4-armstrong', 'k-ch4-closure'],
    topicIds: ['fd-closure', 'armstrong-axioms'],
  },
  {
    day: 2,
    title: 'Ngày 2: Khóa ứng viên, TN/TĐ/TG',
    subtitle: 'Thuật toán 2 tìm 1 khóa tối thiểu và phân hoạch TN/TĐ/TG tìm mọi khóa ứng viên.',
    knowledgeIds: ['k-ch4-keys', 'k-ch4-candidate-keys', 'k-ch4-all-candidate-keys', 'k-ch4-closure-cardinality'],
    topicIds: ['candidate-keys', 'closure-cardinality'],
  },
  {
    day: 3,
    title: 'Ngày 3: Phủ tối thiểu, tương đương PTH',
    subtitle: 'Thuật toán 3 (phủ không dư thừa), Thuật toán 4 (phủ tối thiểu) và kiểm tra F ≡ G.',
    knowledgeIds: ['k-ch4-non-redundant', 'k-ch4-minimal-cover', 'k-ch4-equivalence'],
    topicIds: ['minimal-cover', 'non-redundant-cover', 'fd-equivalence'],
  },
  {
    day: 4,
    title: 'Ngày 4: 1NF, 2NF, 3NF, BCNF',
    subtitle: 'Phân biệt thuộc tính khóa/không khóa, điều kiện vi phạm 2NF, 3NF và BCNF.',
    knowledgeIds: ['k-ch4-nf', 'k-ch4-1nf', 'k-ch4-2nf', 'k-ch4-3nf', 'k-ch4-bcnf'],
    topicIds: ['normal-form-1nf', 'normal-form-2nf', 'normal-form-3nf', 'normal-form-bcnf'],
  },
  {
    day: 5,
    title: 'Ngày 5: Chase, hình chiếu, bảo toàn PTH',
    subtitle: 'Thuật toán 5 (bảng a_j/b_ij), định lý tách đôi, chiếu Π_S(F) và bảo toàn PTH.',
    knowledgeIds: ['k-ch4-projection', 'k-ch4-lossless-join', 'k-ch4-chase', 'k-ch4-dep-preservation'],
    topicIds: ['fd-projection', 'chase-algorithm', 'lossless-join', 'dependency-preservation'],
  },
  {
    day: 6,
    title: 'Ngày 6: Phân rã, tổng hợp 3NF, tự luận',
    subtitle: 'Thuật toán tổng hợp 3NF, phân rã BCNF và luyện trình bày tự luận GK2.',
    knowledgeIds: ['k-ch4-decomposition', 'k-ch4-synthesis-3nf', 'k-ch4-decomposition-bcnf'],
    topicIds: ['synthesis-3nf', 'decomposition'],
  },
  {
    day: 7,
    title: 'Ngày 7: Thi thử, ôn câu sai',
    subtitle: 'Hoàn thành ít nhất 1 đề thi thử GK2 hoàn chỉnh và rà soát Sổ tay lỗi sai.',
    knowledgeIds: [],
    topicIds: [],
    requiresMockExam: true,
  },
];

export type SqlSkillGroup =
  | 'DDL_DML'
  | 'SELECT_JOIN'
  | 'GROUP_SUBQUERY'
  | 'VIEW'
  | 'PROCEDURE'
  | 'TRIGGER_CONSTRAINT';

export function classifySqlQuestionSkill(q: SqlDemoQuestion): SqlSkillGroup {
  const ref = (q.referenceSolution ?? '').toUpperCase();
  const prompt = (q.prompt ?? '').toUpperCase();
  const topics = q.topicIds ?? [];
  if (
    q.gradingMode === 'behavior' &&
    (/\bTRIGGER\b/.test(ref) || /\bTRIGGER\b/.test(prompt) || topics.includes('trigger') || topics.includes('sql-trigger'))
  ) {
    return 'TRIGGER_CONSTRAINT';
  }
  if (
    topics.includes('create-view') ||
    topics.includes('sql-view') ||
    /\bCREATE\s+(?:OR\s+REPLACE\s+)?VIEW\b/.test(ref)
  ) {
    return 'VIEW';
  }
  if (q.gradingMode === 'behavior' || /\bPROCEDURE\b|\bFUNCTION\b/.test(ref)) {
    return 'PROCEDURE';
  }
  if (q.gradingMode === 'schema' || q.gradingMode === 'state') {
    return 'DDL_DML';
  }
  if (/\bGROUP\s+BY\b|\bHAVING\b|\bEXISTS\b|\bIN\s*\(\s*SELECT\b/.test(ref)) {
    return 'GROUP_SUBQUERY';
  }
  return 'SELECT_JOIN';
}

export interface SqlRoadmapDayConfig {
  day: number;
  title: string;
  skill?: SqlSkillGroup;
  requiresMockExam?: boolean;
}

export const SQL_ROADMAP_DAY_CONFIGS: SqlRoadmapDayConfig[] = [
  { day: 1, title: 'Ngày 1 (Kế hoạch): Schema, DDL & DML', skill: 'DDL_DML' },
  { day: 2, title: 'Ngày 2 (Kế hoạch): SELECT, JOIN & Lọc điều kiện', skill: 'SELECT_JOIN' },
  { day: 3, title: 'Ngày 3 (Kế hoạch): GROUP BY, HAVING & Subquery', skill: 'GROUP_SUBQUERY' },
  { day: 4, title: 'Ngày 4 (Kế hoạch): VIEW & Truy vấn tổng hợp', skill: 'VIEW' },
  { day: 5, title: 'Ngày 5 (Kế hoạch): Stored Procedure & Function', skill: 'PROCEDURE' },
  { day: 6, title: 'Ngày 6 (Kế hoạch): TRIGGER & Ràng buộc nâng cao', skill: 'TRIGGER_CONSTRAINT' },
  { day: 7, title: 'Ngày 7 (Kế hoạch): Thi thử CK Lab & Ôn lỗi', requiresMockExam: true },
];

export interface FinalTheoryRoadmapDayConfig {
  day: number;
  title: string;
  lessonIds: string[];
  mode: 'filtered_questions' | 'mock_exam' | 'mistakes';
}

export const FINAL_THEORY_DAY_CONFIGS: FinalTheoryRoadmapDayConfig[] = [
  { day: 1, title: 'Ngày 1 (Kế hoạch): Ch.1–2 Tổng quan & Mô hình dữ liệu', lessonIds: ['k-ch12-db-overview', 'k-ch12-data-models'], mode: 'filtered_questions' },
  { day: 2, title: 'Ngày 2 (Kế hoạch): Ch.1–2 Mô hình ER & Chuyển sang Quan hệ', lessonIds: ['k-ch12-er-model', 'k-ch12-er-to-relational'], mode: 'filtered_questions' },
  { day: 3, title: 'Ngày 3 (Kế hoạch): Ch.3 Đại số quan hệ cơ bản', lessonIds: ['k-ch3-ra-basics'], mode: 'filtered_questions' },
  { day: 4, title: 'Ngày 4 (Kế hoạch): Ch.3 Join, Phép chia & Tính trên bảng', lessonIds: ['k-ch3-ra-join-division'], mode: 'filtered_questions' },
  { day: 5, title: 'Ngày 5 (Kế hoạch): Ch.3 SQL nâng cao & Logic 3 giá trị', lessonIds: ['k-ch3-sql-ddl-dml', 'k-ch3-sql-queries'], mode: 'filtered_questions' },
  { day: 6, title: 'Ngày 6 (Kế hoạch): Ch.4 Bao đóng & Tìm tất cả khóa', lessonIds: ['k-ch4-armstrong', 'k-ch4-closure', 'k-ch4-keys'], mode: 'filtered_questions' },
  { day: 7, title: 'Ngày 7 (Kế hoạch): Ch.4 Phủ tối thiểu & Dạng chuẩn', lessonIds: ['k-ch4-minimal-cover', 'k-ch4-non-redundant', 'k-ch4-equivalence', 'k-ch4-1nf', 'k-ch4-2nf', 'k-ch4-3nf', 'k-ch4-nf'], mode: 'filtered_questions' },
  { day: 8, title: 'Ngày 8 (Kế hoạch): Ch.4 Tách Lossless (Chase), 3NF & BCNF', lessonIds: ['k-ch4-lossless-join', 'k-ch4-chase', 'k-ch4-projection', 'k-ch4-dep-preservation', 'k-ch4-synthesis-3nf', 'k-ch4-decomposition-bcnf', 'k-ch4-decomposition'], mode: 'filtered_questions' },
  { day: 9, title: 'Ngày 9 (Kế hoạch): Ch.5 Tổng quan xử lý truy vấn (Ưu tiên)', lessonIds: ['k-ch5-query-processing'], mode: 'filtered_questions' },
  { day: 10, title: 'Ngày 10 (Kế hoạch): Ch.5 Biến đổi tương đương & Pushdown (Ưu tiên)', lessonIds: ['k-ch5-ra-optimization'], mode: 'filtered_questions' },
  { day: 11, title: 'Ngày 11 (Kế hoạch): Ch.5 Cây truy vấn, Thứ tự Join & Chi phí (Ưu tiên)', lessonIds: ['k-ch5-join-cost-trees'], mode: 'filtered_questions' },
  { day: 12, title: 'Ngày 12 (Kế hoạch): Ch.6 Lưu trữ vật lý, Hash & B+Tree (Ưu tiên)', lessonIds: ['k-ch6-storage-indexing'], mode: 'filtered_questions' },
  { day: 13, title: 'Ngày 13 (Kế hoạch): Ch.6 ACID, Lịch biểu, Đồ thị phụ thuộc & 2PL (Ưu tiên)', lessonIds: ['k-ch6-transactions-recovery', 'k-ch6-concurrency-schedules'], mode: 'filtered_questions' },
  { day: 14, title: 'Ngày 14 (Kế hoạch): Ch.6 Log/Checkpoint, Bảo mật & Trigger (Ưu tiên)', lessonIds: ['k-ch6-logging-checkpoint', 'k-ch6-security-views', 'k-ch6-integrity-triggers'], mode: 'filtered_questions' },
  { day: 15, title: 'Ngày 15 (Kế hoạch): Thi thử tổng hợp Ch.1–6', lessonIds: [], mode: 'mock_exam' },
  { day: 16, title: 'Ngày 16 (Kế hoạch): Ôn Sổ tay lỗi sai & Củng cố', lessonIds: [], mode: 'mistakes' },
];

export interface RoadmapPracticeScope {
  scopeId: string;
  track: RoadmapTrack;
  dayNumber: number;
  title: string;
  targetRoute: 'practice' | 'mock-exam' | 'sql' | 'sql-mock-exam' | 'final-practice' | 'final-mock-exam' | 'mistakes';
  practiceMode: RoadmapPracticeMode;
  questionIds: string[];
  topicIds: string[];
  lessonIds: string[];
  expectedCount: number;
  summaryLabel: string;
}

export function buildRoadmapScopeId(track: RoadmapTrack, dayNumber: number): string {
  const prefix = track === 'gk2' ? 'gk2' : track === 'sql_lab' ? 'sql' : 'final';
  return `${prefix}-day-${dayNumber}`;
}

export function resolveRoadmapDayScope(track: RoadmapTrack, dayNumber: number): RoadmapPracticeScope | null {
  if (track === 'gk2') {
    const cfg = GK2_ROADMAP_DAYS.find((d) => d.day === dayNumber);
    if (!cfg) return null;
    if (cfg.requiresMockExam) {
      return {
        scopeId: buildRoadmapScopeId('gk2', cfg.day),
        track: 'gk2',
        dayNumber: cfg.day,
        title: cfg.title,
        targetRoute: 'mock-exam',
        practiceMode: 'mock_exam',
        questionIds: [],
        topicIds: [],
        lessonIds: [],
        expectedCount: 0,
        summaryLabel: 'Thi thử GK2 · 1 đề chuẩn hoàn chỉnh',
      };
    }
    const qIds = CH4_VERIFIED_QUESTIONS.filter((q) =>
      q.topicIds.some((t) => cfg.topicIds.includes(t)),
    ).map((q) => q.id);
    return {
      scopeId: buildRoadmapScopeId('gk2', cfg.day),
      track: 'gk2',
      dayNumber: cfg.day,
      title: cfg.title,
      targetRoute: 'practice',
      practiceMode: 'filtered_questions',
      questionIds: qIds,
      topicIds: cfg.topicIds,
      lessonIds: cfg.knowledgeIds,
      expectedCount: qIds.length,
      summaryLabel: `${qIds.length} câu GK2 thuộc chủ đề Ngày ${cfg.day}`,
    };
  }

  if (track === 'sql_lab') {
    const cfg = SQL_ROADMAP_DAY_CONFIGS.find((d) => d.day === dayNumber);
    if (!cfg) return null;
    if (cfg.requiresMockExam || !cfg.skill) {
      return {
        scopeId: buildRoadmapScopeId('sql_lab', cfg.day),
        track: 'sql_lab',
        dayNumber: cfg.day,
        title: cfg.title,
        targetRoute: 'sql-mock-exam',
        practiceMode: 'mock_exam',
        questionIds: [],
        topicIds: [],
        lessonIds: [],
        expectedCount: 0,
        summaryLabel: 'Thi thử CK Lab · MySQL 8.4',
      };
    }
    const qs = OFFICIAL_VERIFIED_SQL_QUESTIONS.filter((q) => classifySqlQuestionSkill(q) === cfg.skill);
    return {
      scopeId: buildRoadmapScopeId('sql_lab', cfg.day),
      track: 'sql_lab',
      dayNumber: cfg.day,
      title: cfg.title,
      targetRoute: 'sql',
      practiceMode: 'filtered_questions',
      questionIds: qs.map((q) => q.id),
      topicIds: [cfg.skill],
      lessonIds: [],
      expectedCount: qs.length,
      summaryLabel: `${qs.length} câu SQL thuộc kỹ năng Ngày ${cfg.day}`,
    };
  }

  const cfg = FINAL_THEORY_DAY_CONFIGS.find((d) => d.day === dayNumber);
  if (!cfg) return null;
  if (cfg.mode === 'mock_exam') {
    return {
      scopeId: buildRoadmapScopeId('final_theory', cfg.day),
      track: 'final_theory',
      dayNumber: cfg.day,
      title: cfg.title,
      targetRoute: 'final-mock-exam',
      practiceMode: 'mock_exam',
      questionIds: [],
      topicIds: [],
      lessonIds: [],
      expectedCount: 0,
      summaryLabel: 'Thi thử tổng hợp Ch.1–6',
    };
  }
  if (cfg.mode === 'mistakes') {
    return {
      scopeId: buildRoadmapScopeId('final_theory', cfg.day),
      track: 'final_theory',
      dayNumber: cfg.day,
      title: cfg.title,
      targetRoute: 'mistakes',
      practiceMode: 'mistakes',
      questionIds: [],
      topicIds: [],
      lessonIds: [],
      expectedCount: 0,
      summaryLabel: 'Sổ tay lỗi sai & củng cố',
    };
  }
  const lidSet = new Set(cfg.lessonIds);
  const dayChapters = new Set(
    cfg.lessonIds
      .map((id) => ALL_KNOWLEDGE_BY_ID[id]?.chapterId)
      .filter((ch): ch is string => Boolean(ch)),
  );
  const allDayQs = FINAL_THEORY_VERIFIED_QUESTIONS.filter(
    (q) =>
      (dayChapters.size === 0 || dayChapters.has(q.chapterId)) &&
      q.relatedKnowledgeIds.some((kid) => lidSet.has(kid)),
  ).sort(compareFinalQuestionPriority);
  const realAndVariants = allDayQs.filter((q) => q.bankRole !== 'optional_supplement');
  const qs = realAndVariants.length >= 5 ? realAndVariants : allDayQs;
  const topicIds = Array.from(new Set(qs.flatMap((q) => q.topicIds ?? [])));
  return {
    scopeId: buildRoadmapScopeId('final_theory', cfg.day),
    track: 'final_theory',
    dayNumber: cfg.day,
    title: cfg.title,
    targetRoute: 'final-practice',
    practiceMode: 'filtered_questions',
    questionIds: qs.map((q) => q.id),
    topicIds: topicIds.length > 0 ? topicIds : cfg.lessonIds.filter((id) => Boolean(ALL_KNOWLEDGE_BY_ID[id])),
    lessonIds: cfg.lessonIds,
    expectedCount: qs.length,
    summaryLabel: `${qs.length} câu CK Lý thuyết thuộc Ngày ${cfg.day}`,
  };
}

export function resolveRoadmapScopeById(scopeId: string | null | undefined): RoadmapPracticeScope | null {
  if (!scopeId) return null;
  const match = /^(gk2|sql|final)-day-(\d+)$/.exec(scopeId.trim());
  if (!match) return null;
  const track: RoadmapTrack = match[1] === 'gk2' ? 'gk2' : match[1] === 'sql' ? 'sql_lab' : 'final_theory';
  return resolveRoadmapDayScope(track, Number(match[2]));
}

export function listAllRoadmapScopes(): RoadmapPracticeScope[] {
  return [
    ...GK2_ROADMAP_DAYS.map((d) => resolveRoadmapDayScope('gk2', d.day)!),
    ...SQL_ROADMAP_DAY_CONFIGS.map((d) => resolveRoadmapDayScope('sql_lab', d.day)!),
    ...FINAL_THEORY_DAY_CONFIGS.map((d) => resolveRoadmapDayScope('final_theory', d.day)!),
  ];
}
