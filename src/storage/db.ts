import Dexie, { type Table } from 'dexie';
import type {
  ExamDatesConfig,
  LessonProgressRecord,
  MistakeRecord,
  MockExamSession,
  QuestionDraft,
  SqlDraft,
  ThemeMode,
} from '@/types/spec';
import { EXAM_MILESTONES } from '@/data/roadmapDemo';
import { CH4_BY_ID } from '@/data/questionBank';

export interface PreferenceRecord {
  key: string;
  value: unknown;
}

export class DbStudioDatabase extends Dexie {
  preferences!: Table<PreferenceRecord, string>;
  theoryDrafts!: Table<QuestionDraft, string>;
  sqlDrafts!: Table<SqlDraft, string>;
  mistakeRecords!: Table<MistakeRecord, string>;
  mockExamSessions!: Table<MockExamSession, string>;
  lessonProgress!: Table<LessonProgressRecord, string>;

  constructor(dbName = 'dbstudio_phase1') {
    super(dbName);
    this.version(1).stores({
      preferences: 'key',
      theoryDrafts: 'questionId, updatedAt, bookmarked',
      sqlDrafts: 'questionId, updatedAt',
    });
    this.version(2)
      .stores({
        preferences: 'key',
        theoryDrafts: 'questionId, updatedAt, bookmarked',
        sqlDrafts: 'questionId, updatedAt',
        mistakeRecords: 'questionId, reviewStatus, lastWrongAt, questionType',
        mockExamSessions: 'sessionId, examId, status, startedAt',
        lessonProgress: 'articleId, markedReadAt',
      })
      .upgrade(async (tx) => {
        const drafts = await tx.table<QuestionDraft, string>('theoryDrafts').toArray();
        const mistakesTable = tx.table<MistakeRecord, string>('mistakeRecords');
        for (const d of drafts) {
          if (d.lastCheckStatus === 'incorrect' && d.answerInput.trim()) {
            const q = CH4_BY_ID[d.questionId];
            if (!q) continue;
            const existing = await mistakesTable.get(d.questionId);
            if (!existing) {
              const sourceParts = [q.source.exam, q.source.year, q.source.questionNumber].filter(Boolean);
              await mistakesTable.put({
                questionId: d.questionId,
                sourceLabel: sourceParts.length > 0 ? sourceParts.join(' · ') : 'Biến thể luyện tập',
                topicIds: q.topicIds,
                questionType: q.type,
                difficulty: q.difficulty ?? 'exam',
                submittedAnswer: d.answerInput,
                gradingFeedback: d.lastCheckMessage ?? 'Đáp án chưa chính xác.',
                wrongCount: 1,
                lastWrongAt: d.updatedAt,
                wrongHistory: [
                  {
                    answer: d.answerInput,
                    feedback: d.lastCheckMessage ?? 'Đáp án chưa chính xác.',
                    timestamp: d.updatedAt,
                    context: 'practice',
                  },
                ],
                reviewStatus: 'unresolved',
                personalNote: '',
              });
            }
          }
        }
      });
  }
}

export const db = new DbStudioDatabase();

export const DEFAULT_EXAM_DATES: ExamDatesConfig = {
  gk2: EXAM_MILESTONES[0].defaultDate,
  lab: EXAM_MILESTONES[1].defaultDate,
  final: EXAM_MILESTONES[2].defaultDate,
};

const THEME_LS_KEY = 'dbstudio.theme';

export function readInitialThemeSync(): ThemeMode {
  try {
    const stored = window.localStorage.getItem(THEME_LS_KEY);
    if (stored === 'ivory' || stored === 'obsidian') {
      return stored;
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return 'ivory';
}

export async function getPreference<T>(key: string, fallback: T): Promise<T> {
  try {
    const row = await db.preferences.get(key);
    return row ? (row.value as T) : fallback;
  } catch {
    return fallback;
  }
}

export async function setPreference<T>(key: string, value: T): Promise<void> {
  if (key === 'theme' && (value === 'ivory' || value === 'obsidian')) {
    try {
      window.localStorage.setItem(THEME_LS_KEY, String(value));
    } catch {
      // Ignore
    }
  }
  try {
    await db.preferences.put({ key, value });
  } catch {
    // Ignore IndexedDB unavailable errors in unit tests
  }
}

export async function getAllTheoryDrafts(): Promise<Record<string, QuestionDraft>> {
  try {
    const rows = await db.theoryDrafts.toArray();
    return Object.fromEntries(rows.map((r) => [r.questionId, r]));
  } catch {
    return {};
  }
}

export async function saveTheoryDraft(draft: QuestionDraft): Promise<void> {
  try {
    await db.theoryDrafts.put(draft);
  } catch {
    // Ignore IndexedDB unavailable errors
  }
}

export async function getAllSqlDrafts(): Promise<Record<string, SqlDraft>> {
  try {
    const rows = await db.sqlDrafts.toArray();
    return Object.fromEntries(rows.map((r) => [r.questionId, r]));
  } catch {
    return {};
  }
}

export async function saveSqlDraft(draft: SqlDraft): Promise<void> {
  try {
    await db.sqlDrafts.put(draft);
  } catch {
    // Ignore IndexedDB unavailable errors
  }
}

export async function getAllMistakeRecords(): Promise<Record<string, MistakeRecord>> {
  try {
    const rows = await db.mistakeRecords.toArray();
    return Object.fromEntries(rows.map((r) => [r.questionId, r]));
  } catch {
    return {};
  }
}

export async function saveMistakeRecord(record: MistakeRecord): Promise<void> {
  try {
    await db.mistakeRecords.put(record);
  } catch {
    // Ignore IndexedDB unavailable errors
  }
}

export async function getAllMockExamSessions(): Promise<MockExamSession[]> {
  try {
    const rows = await db.mockExamSessions.orderBy('startedAt').reverse().toArray();
    return rows;
  } catch {
    return [];
  }
}

export async function saveMockExamSession(session: MockExamSession): Promise<void> {
  try {
    await db.mockExamSessions.put(session);
  } catch {
    // Ignore IndexedDB unavailable errors
  }
}

export async function getAllLessonProgress(): Promise<Record<string, LessonProgressRecord>> {
  try {
    const rows = await db.lessonProgress.toArray();
    return Object.fromEntries(rows.map((r) => [r.articleId, r]));
  } catch {
    return {};
  }
}

export async function saveLessonProgress(record: LessonProgressRecord): Promise<void> {
  try {
    await db.lessonProgress.put(record);
  } catch {
    // Ignore IndexedDB unavailable errors
  }
}

export async function resetAllLocalData(): Promise<void> {
  try {
    await Promise.all([
      db.preferences.clear(),
      db.theoryDrafts.clear(),
      db.sqlDrafts.clear(),
      db.mistakeRecords.clear(),
      db.mockExamSessions.clear(),
      db.lessonProgress.clear(),
    ]);
    window.localStorage.removeItem(THEME_LS_KEY);
  } catch {
    // Ignore
  }
}
