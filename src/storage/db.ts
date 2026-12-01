import Dexie, { type Table } from 'dexie';
import type {
  ExamDatesConfig,
  QuestionDraft,
  SqlDraft,
  ThemeMode,
} from '@/types/spec';
import { EXAM_MILESTONES } from '@/data/roadmapDemo';

export interface PreferenceRecord {
  key: string;
  value: unknown;
}

class DbStudioDatabase extends Dexie {
  preferences!: Table<PreferenceRecord, string>;
  theoryDrafts!: Table<QuestionDraft, string>;
  sqlDrafts!: Table<SqlDraft, string>;

  constructor() {
    super('dbstudio_phase1');
    this.version(1).stores({
      preferences: 'key',
      theoryDrafts: 'questionId, updatedAt, bookmarked',
      sqlDrafts: 'questionId, updatedAt',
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

export async function resetAllLocalData(): Promise<void> {
  try {
    await Promise.all([
      db.preferences.clear(),
      db.theoryDrafts.clear(),
      db.sqlDrafts.clear(),
    ]);
    window.localStorage.removeItem(THEME_LS_KEY);
  } catch {
    // Ignore
  }
}
