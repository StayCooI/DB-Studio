import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import {
  APP_IDENTITY,
  AUTO_BACKUP_RETENTION,
  CURRENT_SQLITE_SCHEMA_VERSION,
} from '../../../shared/localDataContract.ts';
import { ensurePrivatePermissions } from '../paths.ts';

export interface MigrationStep {
  version: number;
  name: string;
  up: (db: DatabaseSync) => void;
}

export class DatabaseOpenError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 500) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

export const INITIAL_SCHEMA_MIGRATIONS: MigrationStep[] = [
  {
    version: 1,
    name: 'init_persistent_learning_schema',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at INTEGER NOT NULL,
          checksum TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS app_meta (
          key TEXT PRIMARY KEY,
          value_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS preferences (
          key TEXT PRIMARY KEY,
          value_json TEXT NOT NULL,
          revision INTEGER NOT NULL DEFAULT 1,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS theory_drafts (
          question_id TEXT PRIMARY KEY,
          answer_input TEXT NOT NULL DEFAULT '',
          scratchpad TEXT NOT NULL DEFAULT '',
          chase_grid_json TEXT,
          tn_tg_td_json TEXT,
          self_checked_rubric_ids_json TEXT NOT NULL DEFAULT '[]',
          self_assessment_status TEXT,
          dependent_source_input TEXT,
          revealed_hint_level INTEGER NOT NULL DEFAULT 0,
          collapsed_hints_json TEXT NOT NULL DEFAULT '{"1":false,"2":false,"3":false}',
          bookmarked INTEGER NOT NULL DEFAULT 0,
          last_check_status TEXT,
          last_check_message TEXT,
          previous_check_json TEXT,
          revision INTEGER NOT NULL DEFAULT 1,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS sql_drafts (
          question_id TEXT PRIMARY KEY,
          code TEXT NOT NULL DEFAULT '',
          uploaded_file_name TEXT,
          checked_rubric_ids_json TEXT NOT NULL DEFAULT '[]',
          revision INTEGER NOT NULL DEFAULT 1,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS attempt_history (
          attempt_id TEXT PRIMARY KEY,
          question_id TEXT NOT NULL,
          mode TEXT NOT NULL,
          session_id TEXT,
          answer_input TEXT NOT NULL,
          status TEXT NOT NULL,
          feedback TEXT NOT NULL,
          dependent_source_input TEXT,
          checked_at INTEGER NOT NULL,
          created_at INTEGER NOT NULL,
          dedupe_key TEXT NOT NULL UNIQUE
        );

        CREATE TABLE IF NOT EXISTS mistake_records (
          question_id TEXT PRIMARY KEY,
          source_label TEXT NOT NULL,
          topic_ids_json TEXT NOT NULL,
          question_type TEXT NOT NULL,
          difficulty TEXT NOT NULL,
          submitted_answer TEXT NOT NULL,
          grading_feedback TEXT NOT NULL,
          wrong_count INTEGER NOT NULL DEFAULT 1,
          last_wrong_at INTEGER NOT NULL,
          review_status TEXT NOT NULL DEFAULT 'unresolved',
          personal_note TEXT NOT NULL DEFAULT '',
          last_practiced_correct_at INTEGER,
          revision INTEGER NOT NULL DEFAULT 1,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS mistake_history_entries (
          entry_id TEXT PRIMARY KEY,
          question_id TEXT NOT NULL,
          answer TEXT NOT NULL,
          feedback TEXT NOT NULL,
          timestamp INTEGER NOT NULL,
          context TEXT NOT NULL,
          dedupe_key TEXT NOT NULL UNIQUE,
          FOREIGN KEY (question_id) REFERENCES mistake_records(question_id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS lesson_progress (
          article_id TEXT PRIMARY KEY,
          opened_at INTEGER NOT NULL,
          marked_read_at INTEGER,
          revision INTEGER NOT NULL DEFAULT 1,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS mock_exam_sessions (
          session_id TEXT PRIMARY KEY,
          exam_id TEXT NOT NULL,
          exam_title TEXT NOT NULL,
          is_synthetic INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL,
          duration_minutes INTEGER NOT NULL,
          started_at INTEGER NOT NULL,
          deadline_at INTEGER NOT NULL,
          submitted_at INTEGER,
          active_question_id TEXT NOT NULL,
          flagged_question_ids_json TEXT NOT NULL DEFAULT '[]',
          answers_json TEXT NOT NULL DEFAULT '{}',
          chase_grids_json TEXT NOT NULL DEFAULT '{}',
          scratchpads_json TEXT NOT NULL DEFAULT '{}',
          self_checked_rubrics_json TEXT NOT NULL DEFAULT '{}',
          self_assessments_json TEXT NOT NULL DEFAULT '{}',
          snapshot_json TEXT,
          owner_client_id TEXT,
          revision INTEGER NOT NULL DEFAULT 1,
          updated_at INTEGER NOT NULL
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_single_active_mock_exam
          ON mock_exam_sessions(status)
          WHERE status = 'in_progress';

        CREATE TABLE IF NOT EXISTS migration_receipts (
          receipt_id TEXT PRIMARY KEY,
          source_type TEXT NOT NULL,
          source_origin TEXT NOT NULL,
          source_db_name TEXT NOT NULL,
          records_migrated_json TEXT NOT NULL,
          migrated_at INTEGER NOT NULL,
          verified INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS backup_history (
          backup_id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          file_name TEXT NOT NULL,
          file_size_bytes INTEGER NOT NULL,
          record_summary_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_attempt_question_time
          ON attempt_history(question_id, checked_at DESC);

        CREATE INDEX IF NOT EXISTS idx_mistake_history_q_time
          ON mistake_history_entries(question_id, timestamp DESC);

        CREATE INDEX IF NOT EXISTS idx_mock_exam_started
          ON mock_exam_sessions(started_at DESC);
      `);

      const now = Date.now();
      const upsertMeta = db.prepare(
        `INSERT OR IGNORE INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?)`,
      );
      upsertMeta.run('app_identity', JSON.stringify(APP_IDENTITY), now);
      upsertMeta.run('dataset_epoch', JSON.stringify(crypto.randomUUID()), now);
      upsertMeta.run('last_saved_at', JSON.stringify(null), now);
      upsertMeta.run('last_backup_at', JSON.stringify(null), now);
    },
  },
];

export function formatBackupTimestamp(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return [
    now.getUTCFullYear(),
    pad(now.getUTCMonth() + 1),
    pad(now.getUTCDate()),
    '-',
    pad(now.getUTCHours()),
    pad(now.getUTCMinutes()),
    pad(now.getUTCSeconds()),
    '-',
    String(now.getUTCMilliseconds()).padStart(3, '0'),
  ].join('');
}

export function pruneBackupsByPrefix(
  backupsDir: string,
  prefix: string,
  ext: string,
  keepCount = AUTO_BACKUP_RETENTION,
): void {
  if (!fs.existsSync(backupsDir)) return;
  const matching = fs
    .readdirSync(backupsDir)
    .filter((name) => name.startsWith(prefix) && name.endsWith(ext))
    .map((name) => {
      const fullPath = path.join(backupsDir, name);
      const st = fs.statSync(fullPath);
      return { name, fullPath, mtimeMs: st.mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));

  for (const stale of matching.slice(keepCount)) {
    try {
      fs.unlinkSync(stale.fullPath);
    } catch {
      // Ignore cleanup failures
    }
  }
}

export async function createConsistentSqliteBackup(
  db: DatabaseSync,
  backupsDir: string,
  prefix: string,
  platform: string,
  keepCount = AUTO_BACKUP_RETENTION,
): Promise<{ fileName: string; fullPath: string; fileSizeBytes: number }> {
  if (!fs.existsSync(backupsDir)) {
    fs.mkdirSync(backupsDir, { recursive: true, mode: 0o700 });
  }
  const fileName = `${prefix}-${formatBackupTimestamp()}.sqlite`;
  const fullPath = path.join(backupsDir, fileName);
  await backup(db, fullPath);
  ensurePrivatePermissions(fullPath, 0o600, platform);
  const fileSizeBytes = fs.statSync(fullPath).size;
  pruneBackupsByPrefix(backupsDir, prefix, '.sqlite', keepCount);
  return { fileName, fullPath, fileSizeBytes };
}

function readCurrentSchemaVersion(db: DatabaseSync): number {
  const userVerRow = db.prepare('PRAGMA user_version').get<{ user_version: number }>();
  const pragmaVersion = Number(userVerRow?.user_version ?? 0);

  const hasMigrationsTable = db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'`,
    )
    .get<{ name: string }>();

  if (!hasMigrationsTable) {
    return pragmaVersion;
  }

  const maxRow = db
    .prepare('SELECT COALESCE(MAX(version), 0) AS max_ver FROM schema_migrations')
    .get<{ max_ver: number }>();
  const tableVersion = Number(maxRow?.max_ver ?? 0);
  return Math.max(pragmaVersion, tableVersion);
}

export interface OpenedDatabaseHandle {
  db: DatabaseSync;
  schemaStatus: 'ready' | 'schema_too_new';
  schemaVersion: number;
  supportedSchemaVersion: number;
  schemaMessage?: string;
  preMigrationBackupFile?: string;
}

export interface OpenDatabaseOptions {
  dbFilePath: string;
  backupsDir: string;
  platform: string;
  migrations?: MigrationStep[];
  supportedSchemaVersion?: number;
}

function computeMigrationChecksum(step: MigrationStep): string {
  return crypto
    .createHash('sha256')
    .update(`${step.version}:${step.name}:${step.up.toString()}`)
    .digest('hex');
}

export async function openAndMigrateDatabase(
  options: OpenDatabaseOptions,
): Promise<OpenedDatabaseHandle> {
  const {
    dbFilePath,
    backupsDir,
    platform,
    migrations = INITIAL_SCHEMA_MIGRATIONS,
    supportedSchemaVersion = CURRENT_SQLITE_SCHEMA_VERSION,
  } = options;

  const sortedMigrations = [...migrations]
    .filter((m) => m.version <= supportedSchemaVersion)
    .sort((a, b) => a.version - b.version);

  const existedBefore = fs.existsSync(dbFilePath) && fs.statSync(dbFilePath).size > 0;

  if (existedBefore) {
    let probeDb: DatabaseSync | null = null;
    let existingVersion = 0;
    try {
      probeDb = new DatabaseSync(dbFilePath, { readOnly: true, timeout: 5000 });
      const checkRow = probeDb.prepare('PRAGMA quick_check(1)').get<{ quick_check: string }>();
      if (checkRow?.quick_check !== 'ok') {
        throw new DatabaseOpenError(
          'CORRUPT_DATABASE',
          `Cơ sở dữ liệu hiện có tại "${dbFilePath}" không vượt qua kiểm tra toàn vẹn SQLite (${checkRow?.quick_check ?? 'unknown'}). Đã giữ nguyên file gốc và từ chối ghi đè.`,
          500,
        );
      }
      existingVersion = readCurrentSchemaVersion(probeDb);
    } catch (err) {
      if (probeDb?.isOpen) probeDb.close();
      if (err instanceof DatabaseOpenError) throw err;
      throw new DatabaseOpenError(
        'DATABASE_UNREADABLE',
        `Không thể mở cơ sở dữ liệu học tập hiện có: ${err instanceof Error ? err.message : 'Tệp không hợp lệ'}. Đã giữ nguyên dữ liệu gốc và không tạo lại DB rỗng.`,
        500,
      );
    }

    if (existingVersion > supportedSchemaVersion) {
      // Keep read-only handle open and refuse all writes cleanly
      return {
        db: probeDb,
        schemaStatus: 'schema_too_new',
        schemaVersion: existingVersion,
        supportedSchemaVersion,
        schemaMessage: `Cơ sở dữ liệu trên máy có phiên bản schema v${existingVersion}, mới hơn phiên bản ứng dụng đang mở (chỉ hỗ trợ tối đa v${supportedSchemaVersion}). Để tránh làm hỏng dữ liệu, ứng dụng đã khóa ghi — vui lòng mở phiên bản DB Studio mới hơn.`,
      };
    }

    probeDb.close();
  }

  const parentDir = path.dirname(dbFilePath);
  if (!fs.existsSync(parentDir)) {
    fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  }

  let db: DatabaseSync;
  try {
    db = new DatabaseSync(dbFilePath, { timeout: 5000 });
  } catch (err) {
    throw new DatabaseOpenError(
      'DATABASE_OPEN_FAILED',
      `Không thể khởi tạo kết nối SQLite: ${err instanceof Error ? err.message : String(err)}`,
      500,
    );
  }

  ensurePrivatePermissions(dbFilePath, 0o600, platform);

  try {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = FULL;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 5000;');

    const currentVersion = readCurrentSchemaVersion(db);
    if (currentVersion > supportedSchemaVersion) {
      db.close();
      const roDb = new DatabaseSync(dbFilePath, { readOnly: true, timeout: 5000 });
      return {
        db: roDb,
        schemaStatus: 'schema_too_new',
        schemaVersion: currentVersion,
        supportedSchemaVersion,
        schemaMessage: `Cơ sở dữ liệu trên máy có phiên bản schema v${currentVersion}, mới hơn phiên bản ứng dụng đang mở (tối đa v${supportedSchemaVersion}). Vui lòng mở phiên bản mới hơn.`,
      };
    }

    const pending = sortedMigrations.filter((m) => m.version > currentVersion);
    let preMigrationBackupFile: string | undefined;

    if (pending.length > 0 && existedBefore && currentVersion > 0) {
      const bak = await createConsistentSqliteBackup(
        db,
        backupsDir,
        `pre-migration-v${currentVersion}-to-v${supportedSchemaVersion}`,
        platform,
      );
      preMigrationBackupFile = bak.fileName;
    }

    if (pending.length > 0) {
      db.exec('BEGIN IMMEDIATE;');
      try {
        for (const step of pending) {
          step.up(db);
          const checksum = computeMigrationChecksum(step);
          db.prepare(
            `INSERT OR REPLACE INTO schema_migrations (version, name, applied_at, checksum) VALUES (?, ?, ?, ?)`,
          ).run(step.version, step.name, Date.now(), checksum);
          db.exec(`PRAGMA user_version = ${step.version};`);
        }
        db.exec('COMMIT;');
      } catch (migErr) {
        try {
          db.exec('ROLLBACK;');
        } catch {
          // Ignore rollback secondary errors
        }
        throw new DatabaseOpenError(
          'MIGRATION_FAILED',
          `Nâng cấp schema SQLite thất bại và đã rollback an toàn để giữ nguyên dữ liệu cũ${
            preMigrationBackupFile ? ` (đã sao lưu tại backups/${preMigrationBackupFile})` : ''
          }: ${migErr instanceof Error ? migErr.message : String(migErr)}`,
          500,
        );
      }
    }

    const finalVersion = readCurrentSchemaVersion(db);
    return {
      db,
      schemaStatus: 'ready',
      schemaVersion: finalVersion,
      supportedSchemaVersion,
      preMigrationBackupFile,
    };
  } catch (err) {
    if (db.isOpen) {
      db.close();
    }
    throw err;
  }
}
