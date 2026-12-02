# DATA_STORAGE.md — DB Studio Persistent Local Storage Architecture (Phase 5.0.1)

## 1. Strategic Context & Architecture
Per Product Owner decision (Phase 5.0.1):
- **Cloudflare Pages, Supabase, Firebase, Cloud Sync, Authentication, and hosted web deployment are CANCELED.**
- DB Studio runs **100% locally and offline** via cross-platform distributions (GitHub Releases, planned in Phase 5.0.2) with zero operating cost.

### Runtime Data Flow
```text
React UI (http://localhost:5173, strictPort)
  ├── PersistentStorageManager + DataServiceClient
  ├── IndexedDB Cache & Outbox (dbstudio_cache_v5)  [cache, pending writes, conflicts, markers]
  ├── Legacy IndexedDB (dbstudio_phase1, read-only)   [preserved backup & auto-migration source]
  └── HTTP JSON + Session Token (127.0.0.1:3101)
        └── Local Data Service (node:http, pure Node built-ins)
              └── node:sqlite (DatabaseSync + backup)
                    └── <OS Data Dir>/DBStudio/learning-data.sqlite
```

### Separation from SQL Lab MySQL Runner
- **Local Data Service** (`main`, port `127.0.0.1:3101`, `/api/data/v1/*`, `DBStudio/service.lock.json`) persists user learning data in SQLite.
- **MySQL Runner** (`feature/sql-lab`, port `127.0.0.1:3100`, `/api/v1/*`, `.local-mysql/runner.lock.json`) executes and grades SQL lab queries against an isolated MySQL 8.4 sandbox.
- SQLite is **never** used to emulate MySQL or grade SQL lab queries.

---

## 2. `node:sqlite` Evaluation & Compatibility Decision
- **Selected Implementation**: Built-in Node.js `node:sqlite` (`DatabaseSync` + `backup()`), verified on Node `v24.22.3` (SQLite `3.54.1`).
- **Why `node:sqlite` over alternatives**:
  - Compared to `better-sqlite3`: `node:sqlite` requires zero C++ native addon compilation (`node-gyp`), eliminating cross-platform ABI/compiler failures across macOS arm64/x64, Windows x64/arm64, and Linux.
  - Compared to `sql.js`: `node:sqlite` performs real incremental transactional SQLite writes (`WAL` + `FULL` synchronous) instead of re-exporting and rewriting the entire database file on every mutation.
  - `node:sqlite` ships a native `backup()` API for consistent online SQLite hot backups before migrations, resets, and destructive imports.
- **Compatibility Limits**:
  - Requires **Node.js `>= 22.13.0`** for unflagged `node:sqlite` (recommended **Node `>= 24.0`**; tested on `v24.22.3`; Node `< 22.5` is unsupported).
  - Synchronous `DatabaseSync` operations assume single-user local usage protected by a single-writer atomic process lock (`service.lock.json`) and `PRAGMA busy_timeout = 5000`.

---

## 3. OS-Independent Persistent Data Directory
Resolved by `resolveDataPaths()` (`server/src/paths.ts`), independent of release folder name, working directory, Git repo, or `dist/`:

| OS | Default Path |
|---|---|
| macOS (`darwin`) | `~/Library/Application Support/DBStudio/` |
| Windows (`win32`) | `%LOCALAPPDATA%\DBStudio\` (fallback `%USERPROFILE%\AppData\Local\DBStudio\`) |
| Linux (`linux` / POSIX) | `$XDG_DATA_HOME/DBStudio/` (fallback `~/.local/share/DBStudio/`) |
| Dev / Automated Tests | `DBSTUDIO_DATA_DIR` override (tests fail fast if override is omitted) |

Directory layout:
```text
DBStudio/
├── learning-data.sqlite   (mode 0600 on POSIX)
├── backups/               (mode 0700; auto SQLite & manual .dbstudio backups, mode 0600)
├── logs/                  (mode 0700; sanitized operational logs, mode 0600)
└── service.lock.json      (mode 0600; single-instance PID lock)
```

---

## 4. Complete IndexedDB → SQLite Mapping

| Legacy Source (`dbstudio_phase1` / `localStorage`) | Target SQLite Table(s) | Preservation Notes |
|---|---|---|
| `localStorage['dbstudio.theme']` | `preferences` (`key='theme'`) | Used as fallback if `preferences.theme` absent |
| `preferences` (`theme`, `examDates`, `studyStartDate`, `activeTheoryId`, `activeSqlId`, `sidebarPref`, `cheatColumns`) | `preferences (key, value_json, revision, updated_at)` | Non-secret user settings only; tokens excluded |
| `theoryDrafts` (`QuestionDraft`: `answerInput`, `scratchpad`, `chaseGrid`, `tnTgTd`, `selfCheckedRubricIds`, `selfAssessmentStatus`, `dependentSourceInput`, `revealedHintLevel`, `collapsedHints`, `bookmarked`, `lastCheckStatus`, `lastCheckMessage`, `previousCheck`, `updatedAt`) | `theory_drafts` + `attempt_history` (from real `previousCheck.checkedAt` if present) | Full draft + stale feedback + bookmark preservation; no fabricated timestamps |
| `sqlDrafts` (`SqlDraft`: `questionId`, `code`, `uploadedFileName`, `checkedRubricIds`, `updatedAt`) | `sql_drafts` | Preserves SQL editor code and checked rubrics |
| `mistakeRecords` (`MistakeRecord` + `wrongHistory[]`) | `mistake_records` + `mistake_history_entries` (FK `ON DELETE CASCADE`) | Additive deduplicated history via `dedupe_key`; v1->v2 backfill applied if source was v1 |
| `lessonProgress` (`LessonProgressRecord`: `articleId`, `openedAt`, `markedReadAt`) | `lesson_progress` | Keeps earliest `openedAt` and tracks `markedReadAt` |
| `mockExamSessions` (`MockExamSession`: `answers`, `chaseGrids`, `scratchpads`, `flaggedQuestionIds`, `selfCheckedRubrics`, `selfAssessments`, `snapshot`, `startedAt`, `deadlineAt`, `submittedAt`) | `mock_exam_sessions` | Preserves immutable `startedAt`/`deadlineAt` and official scoring snapshots |

---

## 5. SQLite Schema & Migration Policy
- **Schema Version**: `CURRENT_SQLITE_SCHEMA_VERSION = 1` (tracked in both `PRAGMA user_version` and `schema_migrations`).
- **Engine Pragmas**: `PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`.
- **Single Active Exam Guard**: Partial unique index `idx_single_active_mock_exam ON mock_exam_sessions(status) WHERE status = 'in_progress'`.
- **Upgrade Migrations**:
  1. Inspect existing DB integrity (`PRAGMA quick_check(1)`). Never overwrite corrupt DB with an empty one.
  2. If DB schema version > app supported version: open **read-only**, surface `SCHEMA_TOO_NEW` in UI/API (`409 SCHEMA_VERSION_UNSUPPORTED`), refuse all writes, and instruct user to open the newer DB Studio release.
  3. If DB schema version < app supported version: create consistent online backup (`pre-migration-vX-to-vY-*.sqlite`) via `node:sqlite` `backup()` BEFORE running migrations sequentially in `BEGIN IMMEDIATE ... COMMIT`.
  4. On migration failure: `ROLLBACK`, keep original DB and backup untouched, and report clear Vietnamese error.

---

## 6. Automatic IndexedDB Migration (`http://localhost:5173`)
1. Vite (`vite.config.ts`) and local production server (`scripts/serve-web.mjs`) strictly bind port `5173` (`strictPort` — never silently switch to `5174`).
2. On startup, `inspectLegacyIndexedDb('dbstudio_phase1')` opens existing `dbstudio_phase1` read-only (aborts creation if absent; supports both Dexie v1 and v2).
3. Sends snapshot to `POST /api/data/v1/migrate/indexeddb`, which creates a `pre-idb-migration` backup if SQLite is non-empty, executes an idempotent merge inside `BEGIN IMMEDIATE`, verifies committed counts, and stores a receipt in `migration_receipts`.
4. Client writes its local marker in `dbstudio_cache_v5.migrationMarkers` **only** after `verified === true`.
5. Legacy `dbstudio_phase1` is **never deleted** during migration and remains as fallback.
6. If SQLite already holds newer records from another browser, older IndexedDB snapshots never overwrite newer records; history entries merge additively without duplication.
7. If a user opens a brand-new browser before migrating from their old browser, Settings displays guidance to open the new version once in the old browser at `http://localhost:5173` or import a `.dbstudio` backup.

---

## 7. Concurrency, Conflict Resolution & Mock Exam Safety
- **Debounced Flush & Offline Outbox**: Continuous typing debounces (`400ms`), discrete actions flush immediately, and `visibilitychange`/`pagehide`/`beforeunload` flush with `keepalive: true`. Offline mutations queue in `dbstudio_cache_v5.pendingOps` with bounded exponential backoff retry (`1s..30s`).
- **Status Honesty**: Topbar shows `"Đã lưu trên máy"` **only** when `pendingCount === 0`, `conflicts.length === 0`, and SQLite confirmed commit. Offline edits show `"Không thể kết nối dịch vụ lưu trữ · Chờ lưu (N)"`.
- **Conflict Detection**: Content writes (`theoryDrafts`, `sqlDrafts`, `mistakeMeta`, `lessonProgress`, `mockExam`, `examDates`, `studyStartDate`) carry `expectedRevision`. Stale writes return `409 REVISION_CONFLICT` with the server item; `SyncConflictDialog` lets the learner keep server, overwrite with local, or merge both. History tables (`attempt_history`, `mistake_history_entries`) merge additively via `dedupe_key`.
- **Mock Exam Safety**:
  - At most one `in_progress` session enforced at SQLite index level.
  - Active session tracks `owner_client_id`; secondary browsers are placed in read-only view with remaining countdown and an explicit `"Tiếp tục phiên thi trên trình duyệt này"` (`POST .../claim`) action.
  - `startedAt`, `deadlineAt`, and submitted `snapshot` are server-immutable once created.
  - Backup import and data reset are blocked (`409 ACTIVE_EXAM_IN_PROGRESS`) during an active exam.

---

## 8. Portable Backup Format (`.dbstudio`)
- UTF-8 JSON envelope (`formatId: 'db-studio-backup'`, `backupFormatVersion: 1` — independent from SQLite `schemaVersion`).
- Includes `appVersion`, `appIdentity`, `exportedAt`, `recordSummary`, `checksumSha256` (canonical SHA-256 over `data`), and all 7 user learning collections.
- **Excluded**: session tokens, credentials, OS file paths, raw `materials/`, question bank/knowledge JSONs, MySQL dumps.
- **Import Protections**: 10 MB size cap, 10,000 records/table & 25,000 total cap, runtime schema & checksum verification, preview with unknown ID count (unknown IDs are preserved safely in SQLite without silent deletion), safe `merge` default, explicit confirmation + automatic `pre-replace-import` SQLite backup for `replace`, transactional rollback on any failure. Retention keeps 5 latest backups per auto-backup prefix & manual export.

---

## 9. Local Data API Security (`127.0.0.1:3101`)
- Binds strictly to `127.0.0.1` (refuses `0.0.0.0` or public hosts).
- Validates `Host` header against loopback hosts (blocks DNS rebinding).
- Enforces strict loopback `Origin` allowlist (`http://localhost:5173`, `http://127.0.0.1:5173`, `http://localhost:4173`, `http://127.0.0.1:4173`) — wildcard `*` is forbidden. Blocks `Sec-Fetch-Site: cross-site` requests without a valid allowlisted Origin.
- Handshake `POST /api/data/v1/session` requires `Content-Type: application/json` + `X-DBStudio-Client: db-studio-web`. All data routes require timing-safe `X-DBStudio-Session` token (ephemeral per process, memory-only).
- Rejects `__proto__`/`constructor`/`prototype` keys, path separators in IDs, oversized payloads, and arbitrary SQL/file paths. `/api/data/v1/health` exposes no paths, tokens, or user data.

---

## 10. Upgrade Guide & Error Recovery
- **Normal Upgrade**: Download the new release into a new folder, close the old app, run the new app on `http://localhost:5173`. Progress loads automatically from `DBStudio/learning-data.sqlite`, and the old release folder may be deleted safely.
- **Recovering from Corruption / Mistake**:
  1. Stop DB Studio.
  2. Inspect `DBStudio/backups/` (`pre-migration-*`, `pre-idb-migration-*`, `pre-replace-import-*`, `pre-reset-*`, `manual-export-*.dbstudio`).
  3. Copy the desired `.sqlite` backup over `learning-data.sqlite` (removing stale `-wal`/`-shm` sidecars) or import a `.dbstudio` file in Settings.
- **If DB Version > App Version**: Close the older app build and launch the newer release.

---

## 11. Known Unresolved Limits & Integration Plan with `feature/sql-lab`
- **Unresolved Limits**:
  - Actual Windows and Linux runtime execution was not tested natively in this macOS session (only path resolution logic was unit-tested for `win32`/`linux`).
  - Browser testing covered Google Chrome, Playwright Firefox, and Playwright WebKit; Microsoft Edge and desktop Safari.app were not directly launched.
  - Native release binaries/installers and auto-updater belong to Phase 5.0.2.
- **Integration Plan with `feature/sql-lab` (Post Sign-Off)**:
  1. Merge `main` (Phase 5.0.1) and `feature/sql-lab` cleanly: both services occupy non-overlapping ports (`3101` Local Data Service vs `3100` MySQL Runner) and route prefixes (`/api/data/v1/*` vs `/api/v1/*`).
  2. Reuse `sql_drafts` + `attempt_history` (`mode='sql_practice'`) already defined in SQLite schema v1, and add SQLite schema migration `v2` (with automatic `pre-migration` backup) when adding SQL submission grades or Final Exam question banks.
  3. Unified local launcher script will start Local Data Service (`3101`), optional MySQL 8.4 Runner (`3100`), and web UI (`5173`).
