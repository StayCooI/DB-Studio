# PROGRESS.md — DB Studio Checkpoint

- **Current phase**: Phase 5.0.2 — GitHub Early Release (`DB Studio — GK2 Edition v0.1.0`, public release published)
- **Previous commit**: `1ab5978` (Phase 5.0.1.1; tag `gk2-mvp-v1.0` untouched at `00d6c97`)

## Completed Tasks (Phase 2.4)
- **P0 — Practice Workspace & Multi-Filtering**:
  - Added [PracticeFiltersBar.tsx](src/features/practice/PracticeFiltersBar.tsx) and [practiceFilters.ts](src/lib/practiceFilters.ts) with 6 study modes (`Theo đề gốc`, `Theo chủ đề`, `Câu chưa làm`, `Câu từng làm sai`, `Bài tập biến thể`, `Tất cả`) and 6 filters (topic, type, difficulty, source origin, exam manifest, 6 practice statuses: `unstarted`, `in_progress`, `correct`, `incorrect`, `partial`, `manual_review`).
  - Preserves original exam order when practicing by exam, displays filtered counts (`Hiển thị X/81 câu`), distinguishes real exams vs synthetic variants, displays exact provenance (`exam`, `year`, `page`, `questionNumber` when known), preserves drafts across filter changes, and renders a clear empty state.
- **P0 — Specialized Answer Inputs ([SpecializedAnswerInputs.tsx](src/features/practice/SpecializedAnswerInputs.tsx))**:
  - `AttributeClosureInput` & `CandidateKeyInput`: attribute chips + keyboard input + selected set readout.
  - `CandidateKeysInput`: add/remove key sets + optional `TN / TĐ / TG` inputs when `requireTnTgTd` is true.
  - `FdListStructuredInput`: multi-row LHS → RHS builder + raw text sync (`->` and `→`), syntax feedback, distinguishing `Phủ tối thiểu` vs `Phủ không dư thừa` vs `Hình chiếu PTH`.
  - `ClosureCardinalityOrderInput`: drag-and-drop + Up/Down buttons + keyboard ArrowUp/ArrowDown + equal-cardinality support.
  - `NormalFormInput`: explicit 1NF assumption & exam convention display.
  - `LosslessJoinInput`: single interactive Chase matrix (removed duplicate static table) with `<sub>` subscripts (`a₁`, `b₁₂`), `Lossless/Lossy` toggles, and `any/all/none` row requirement guidance.
  - `DecompositionStructuredInput`: add/remove sub-schema rows + invalid attribute validation against `U`.
  - `WorkedSolutionInput` & `ChoiceQuestionInput`: spacious essay/working area + rubric + keyboard-accessible A–D choice cards.
- **P0 — Grading, Manual Review & Dependent Questions (`Q3.2 -> Q3.3`)**:
  - Updated [grader.ts](src/engine/fd/grader.ts) and [demoGrader.ts](src/lib/demoGrader.ts): preserves `invalid_input` separately from `incorrect`, enforces exact feedback `"Kết quả cuối chính xác. Phần lập luận cần tự đối chiếu."` on `partial_final_only`, keeps pure `manual_review` non-auto-graded with post-solution self-assessment, and invalidates stale checks on answer edits.
  - Implemented dependent evaluation for `ch4-trinh-2025-teste-q3b` → `ch4-trinh-2025-teste-q3c` (`evaluateDependentQuestion` & `invalidateDependentDraft`): reads the learner's real `Q3.2` decomposition (never `referenceDecomposition`), runs `testLosslessJoinChase` and `testDependencyPreservation` independently, prompts to return if `Q3.2` is missing/invalid, and invalidates `Q3.3`'s old check when `Q3.2` changes.
- **P0 — Hint & Rubric Leakage Audit**:
  - Removed leaked answer examples and key hints from `rubric` and `level1` in [trinh-midterms.json](data/questions/ch4/other-midterms/trinh-midterms.json), [khang-gk2-p04.json](data/questions/ch4/khang-gk2-p04.json), [khang-gk2-p05.json](data/questions/ch4/khang-gk2-p05.json), [kim-anh-2024-1.json](data/questions/ch4/other-midterms/kim-anh-2024-1.json), and [slide-exercises.json](data/questions/ch4/slide-exercises.json), and removed student-facing `Phase X` references.
- **P0 — Mock Exam & Official Scoring Policy**:
  - Added [synthetic-ch4-gk2.manifest.json](data/questions/ch4/exams/synthetic-ch4-gk2.manifest.json) (`Đề tổng hợp Chương 4` labeled `Đề tự tạo`), [mockExamScoring.ts](src/lib/mockExamScoring.ts), and full [MockExamScreen.tsx](src/features/mock-exam/MockExamScreen.tsx) (Before / During / After snapshot review).
  - Deadline-based countdown timer persisted in IndexedDB (reload does not reset timer, auto-submits on timeout), hides hints/solutions/Knowledge Drawer/solver tools/check feedback during active exam, and locks frozen submission snapshots.
  - Enforces Official Scoring Policy on `Khang 2021.2` (`C1` 5 pts shared without half-splits, `C2` 4 pts, `C3` undetermined without fabricating `/10`).
- **P0 — Real Roadmap & Mistake Notebook**:
  - Implemented [roadmapPlanner.ts](src/lib/roadmapPlanner.ts) and upgraded [RoadmapScreen.tsx](src/features/roadmap/RoadmapScreen.tsx) to track real IndexedDB lesson reads, practice attempts/correctness/self-assessments, and submitted mock exams across the 7-day GK2 plan with configurable start & exam dates (marking Lab/Final phases clearly unavailable).
  - Implemented [mistakeService.ts](src/lib/mistakeService.ts) and upgraded [MistakeNotebookScreen.tsx](src/features/mistakes/MistakeNotebookScreen.tsx) with filters (type, difficulty, review status), wrong history aggregation per `questionId`, personal notes, and history preservation when later answered correctly (never recording `invalid_input` or ungraded/stale items).
- **P0 — Persistence & Migration**:
  - Upgraded Dexie schema in [db.ts](src/storage/db.ts) (`version(1)` → `version(2)`) adding `mistakeRecords`, `mockExamSessions`, and `lessonProgress` while preserving existing v1 data and backfilling prior incorrect drafts.
- **P1 — Learning Tools & UI Backlog**:
  - Added Normal Form Analyzer + custom `(U, F, ρ)` input mode to [KnowledgeInteractivePanel.tsx](src/features/library/KnowledgeInteractivePanel.tsx).
  - Resolved UI backlog: sticky lesson TOC, `*italic*` & verification note Markdown in [MathText.tsx](src/components/ui/MathText.tsx), Chase subscripts, removed duplicate initial Chase table, optimized contextual Knowledge Drawer docking threshold (`>= 1480px`), deduplicated manual-review notices, removed all `Phase 1/2/3` student-facing strings, replaced global header badge with per-screen status badges in [AppShell.tsx](src/components/layout/AppShell.tsx), added mobile bottom navigation, and added inline SVG favicon in [index.html](index.html).

## Tests & Evidence Executed (Phase 2.4)
- `npm run typecheck` -> Exit 0.
- `npm run lint` -> Exit 0 (`ESLint: No issues found`).
- `npm test` -> Exit 0 (`6` files, `59/59` passed, including new `tests/phase2-4.test.ts`).
- `npm run build` -> Exit 0 (`dist/` built cleanly; `0` PDFs or raw images in `dist/`).
- Real browser acceptance flows (`Flows A–G` via Playwright Chromium against `vite preview`): `PASS`, `0` console errors, `0` page errors, `0` `.katex-error`, `0` horizontal overflow at `1440px`, `1280px`, `1024px`, and `390px`.
- 12 screenshots saved in [docs/screenshots/phase2.4/](docs/screenshots/phase2.4/).

## Completed Tasks (Phase 2.4.1 — Final GK2 Correctness Patch)
- **P0 — Mock Exam Isolation ([App.tsx](src/App.tsx), [AppShell.tsx](src/components/layout/AppShell.tsx), [MockExamScreen.tsx](src/features/mock-exam/MockExamScreen.tsx))**:
  - Detected active `in_progress` mock exam session at `App` level (`isExamLocked`), locking desktop sidebar links, mobile drawer links, mobile bottom bar, hash navigation, browser back/forward, and cross-screen jump handlers to `#/mock-exam`.
  - Preserves active timer and drafts across page reload without resetting timer; allows ending via explicit `"Kết thúc phiên thi"` confirmation without losing entered answers, prevents starting a second concurrent session, and provides recovery unlock if manifest data fails to load.
- **P1 — Official Scoring Correctness ([mockExamScoring.ts](src/lib/mockExamScoring.ts), [MockExamScreen.tsx](src/features/mock-exam/MockExamScreen.tsx), [spec.ts](src/types/spec.ts))**:
  - Updated shared-point group policy (`OFFICIAL_SCORING_POLICY_VERSION = '2.4.1'`): partially correct or manual-review groups without official sub-point splits now keep `earnedPoints = null` (never coerced to `0`), and `determinedMaxPoints` sums only determinable groups while distinguishing `recordedOfficialMaxPoints`.
  - Eliminated misleading fractions like `4/9`; UI now reports confirmed score (`4 điểm`) alongside remaining undetermined points (`chưa xác định`) and renders older snapshots under the corrected policy without mutating stored snapshot answers.
- **P1 — IndexedDB Migration Runtime Test**:
  - Executed real Chromium IndexedDB `v1 → v2` migration test against an isolated temporary DB (`dbstudio_migration_test_v1_*`, never touching user `dbstudio_phase1`) verifying preservation of preferences, custom exam dates, theme, correct/incorrect/ungraded drafts, SQL drafts, bookmarks, single selective backfill of valid incorrect records into `mistakeRecords`, zero duplicates on reopen, and operational `lessonProgress` & `mockExamSessions` stores.
- **P2 — Roadmap Progress Accuracy ([roadmapPlanner.ts](src/lib/roadmapPlanner.ts), [RoadmapScreen.tsx](src/features/roadmap/RoadmapScreen.tsx), [dateUtils.ts](src/lib/dateUtils.ts))**:
  - Separated `in_progress` (drafts/bookmarks without grading) from graded/completed counts across per-day and global KPI strips (`Đang làm (chưa chấm)` vs `Đã chấm/nộp`).
  - Added local timezone calendar helper `getLocalDateString` so day pacing no longer shifts across UTC midnight.

## Tests & Evidence Executed (Phase 2.4.1)
- `npm run typecheck` -> Exit 0 (`tsc -b --noEmit`).
- `npm run lint` -> Exit 0 (`ESLint: No issues found`).
- `npm test` -> Exit 0 (`6` files, `59/59` tests passed).
- `npm run build` -> Exit 0 (`dist/` built cleanly).
- Real Chromium browser acceptance (`Flows A–F` + runtime `v1 → v2` IndexedDB migration via Playwright): `PASS`, `0` console errors, `0` page errors, `0` `.katex-error`, `0` horizontal overflow.
- 3 verification screenshots saved in [docs/screenshots/phase2.4.1/](docs/screenshots/phase2.4.1/).

## Completed Tasks (Phase 2.4.2 — Scroll Architecture & Study UX Patch)
- **Root Cause & Scroll Architecture Before → After**:
  - **Before**: Non-workspace routes (including `/library`) omitted `.app-shell--workspace` (`height: 100dvh; overflow: hidden`), causing `.app-shell` and `.app-content` to expand to full article height (`8859px` on Chase lesson) while `document.documentElement` (`window`) scrolled. Because `.app-content` declared `overflow-y: auto`, it acted as a non-scrolling sticky ancestor for `.library-sidebar` and `.library-toc--sticky`, pulling main sidebar, topbar, page header, TOC, and section chips off-screen (`top: -5780px` at `windowScrollY = 6000`).
  - **After (Desktop `> 960px`)**: `.app-shell` locks to `100dvh` (`overflow: hidden`) across all routes; `.app-sidebar` (`overflow-y: auto; overscroll-behavior-y: contain`) and `.app-topbar` (`flex-shrink: 0`) stay pinned. Simple routes (`roadmap`, `mistakes`, `cheat-sheet`, `settings`) scroll inside a single `.app-content` container (`overscroll-behavior-y: contain`). Workspace routes (`library`, `practice`, `sql`, `mock-exam`) use `.app-content--workspace` (`overflow: hidden`) with explicit scroll ownership:
    - **Knowledge Library**: `.library-header-bar` pinned above `.library-layout`; left `.library-sidebar` pins search + priority pills above `.library-toc-scroll` (`overflow-y: auto; overscroll-behavior-y: contain`); right `.library-article-card` pins `.library-article-topbar` (active lesson title, mark-read action, section quick-jump chips) above `.library-article-scroll` (`overflow-y: auto; overscroll-behavior-y: contain`).
    - **Practice & Mock Exam**: `.q-rail`, `.split-left-pane`, `.workspace-right-body`, `.knowledge-context-body`, and `.ui-drawer-body` each own independent `overflow-y: auto` + `overscroll-behavior-y: contain`. `.workspace-sticky-actions` sits as a `flex-shrink: 0` footer outside `.workspace-right-body` on desktop so it never obscures scrolled content. `.workspace-scroll-page` wraps Mock Exam View 1 & View 3 so pre/post exam pages scroll cleanly inside `.app-content--workspace`.
- **Scroll Restoration & Sticky Policy**:
  - Switching lessons resets `.library-article-scroll` to `scrollTop = 0` while preserving `.library-toc-scroll` position (only calling `scrollIntoView({ block: 'nearest' })` if the active item is outside the TOC viewport). Returning to the *same* active lesson from another screen restores the session reading position.
  - Switching Practice questions resets `.split-left-pane` and `.workspace-right-body` to `0`, whereas typing drafts, checking answers, opening hints/feedback, or opening/closing Knowledge Drawer preserves scroll position and drafts (`preventScroll: true` focus restoration in [Overlay.tsx](src/components/ui/Overlay.tsx)).
- **Mobile (`<= 960px` / `<= 768px`)**:
  - Reverts `.app-shell` and `.app-content` to a single main document scroll (`height: auto; overflow: visible`); `.library-sidebar` hides in favor of a slide-over TOC `Drawer` (`Mục lục (X/19)`); `.q-rail` becomes a compact single-row horizontal rail (`flex-wrap: nowrap; overflow-x: auto`); `.workspace-sticky-actions` clears `.mobile-bottom-nav` using `bottom: calc(56px + env(safe-area-inset-bottom, 0px))` and reverts to `position: static` on ultra-short viewports (`max-height: 620px`) so `320×568` never traps or crowds content.
- **Supplementary GK2 Integration (`81 → 91` verified questions) & Minor UI Backlog**:
  - Selectively integrated 10 verified Chapter 4 questions (`ch4-k53-ck-*`, `ch4-k56-ck-*`, `ch4-k55-ck-*`, `ch4-moodle-ck-2020-*`) from Phase 0.1 (`d1c7754`) via [supplementary-exams-ch4.json](data/questions/ch4/supplementary-exams-ch4.json), [supplementary-ch4-exams.manifest.json](data/questions/ch4/exams/supplementary-ch4-exams.manifest.json), updated [index.json](data/questions/ch4/index.json), [audit-manifest.json](data/questions/ch4/audit-manifest.json), and bidirectional `relatedQuestionIds` across 13 knowledge articles without pulling staging/final banks or MySQL backend into `main`.
  - Fixed `"year": "K53"` metadata issue (set `year: null` on K53 items and guarded cohort/ISO-date formatting in `formatYearMetadata` across [FeedbackAndNav.tsx](src/components/ui/FeedbackAndNav.tsx) and [mistakeService.ts](src/lib/mistakeService.ts)), and eliminated duplicate `Câu X:` prefix in [TheoryWorkspace.tsx](src/features/practice/TheoryWorkspace.tsx).

## Tests & Evidence Executed (Phase 2.4.2)
- **`main` (`phase-2.4.2` merged)**: `npm run typecheck`, `npm run lint`, `npm test` (`6` files, `60/60` passed), `npm run build` (clean `dist/`, zero PDFs/secrets).
- **`feature/sql-lab` (`e733873`)**: `npm run typecheck`, `npm run lint`, `npm test` (`9` files, `90/90` passed: `89` baseline + Phase 2.4.2 regression), `npm run build`, plus browser sanity on `sql`, `library`, `practice` (`1440×900`, `390×844`).
- **Playwright Chromium Acceptance (`Flows A–J` & Viewport Matrix)**: Reproduced Flow A (`windowScrollY = 6000`, `libSidebar.top = -5780`); verified Flows B–J and `36` viewport×route checks (`1920×1080`, `1440×900`, `1280×800`, `1024×768`, `390×844`, `320×568`) with `0` console errors, `0` page errors, `0` `.katex-error`, `0` horizontal overflow, and `0` scroll traps.
- **Screenshots**: 9 screenshots saved in [docs/screenshots/phase2.4.2/](docs/screenshots/phase2.4.2/).
- **Git Integration Strategy**: Two clean commits on `main` (`Phase 2.4.2a` for 10 GK2 questions, `Phase 2.4.2b` for scroll & UX patch); cherry-picked `Phase 2.4.2b` cleanly onto `feature/sql-lab` plus synced K53 metadata & regression check without duplicate IDs or touching Phase 3.1.1 backend / 448 staging records.

## Known Limitations & Backend Phase 3.1.2 Backlog (Do Not Implement Yet)
- **Known Limitations**: Session lesson scroll restoration is in-memory per browser tab session; `print.css` overrides height/overflow back to `visible` for A4 printing.
- **Phase 3.1.2 Backend Backlog (recorded for `feature/sql-lab` next phase)**:
  - Atomic `READY`-to-operation transition in sandbox lifecycle.
  - Stale instance lock recovery race condition.
  - Quarantine recovery must confirm prior connection termination and synchronize recovery state.

## Completed Tasks (Phase 5.0.1 — Persistent Local Storage & Upgrade Safety)
- **Strategic Decision & Cloudflare Inventory**:
  - Marked Cloudflare Pages, Supabase, Firebase, Cloud Sync, Authentication, and hosted web deployment as **CANCELED** in [SPEC.md](docs/SPEC.md) per Product Owner directive.
  - Audited both `main` (`aeb34b1`) and `feature/sql-lab` (`2162f51`): `0` partial Cloudflare/Wrangler/Supabase/Firebase implementation files existed in code (`rg` confirmed 0 matches), so no source removal was required.
- **OS-Independent Persistent Storage & `node:sqlite` Decision ([paths.ts](server/src/paths.ts), [migrations.ts](server/src/db/migrations.ts))**:
  - Evaluated and selected built-in `node:sqlite` (`DatabaseSync` + `backup()`) on Node `v24.22.3` (SQLite `3.54.1`): zero native `node-gyp` compilation across macOS/Windows/Linux, incremental ACID transactions (`WAL`, `FULL`, `FOREIGN KEY`, `busy_timeout = 5000`), and non-blocking consistent hot backups without external dependencies. Compatibility requirement: Node.js `>= 22.13.0` (recommended `>= 24.0`).
  - Implemented cross-platform OS data directory resolution (`~/Library/Application Support/DBStudio/`, `%LOCALAPPDATA%\DBStudio\`, `$XDG_DATA_HOME/DBStudio/` fallback `~/.local/share/DBStudio/`) with `DBSTUDIO_DATA_DIR` override and a Vitest safety guard refusing real user data directories during automated tests.
- **SQLite Schema, Migration Policy & Local Data Service ([repository.ts](server/src/repository.ts), [app.ts](server/src/http/app.ts), [security.ts](server/src/http/security.ts))**:
  - Implemented `schema_version = 1` across 12 tables (`schema_migrations`, `app_meta`, `preferences`, `theory_drafts`, `sql_drafts`, `attempt_history`, `mistake_records`, `mistake_history_entries` with FK cascade, `lesson_progress`, `mock_exam_sessions` with partial unique single-active-exam index, `migration_receipts`, `backup_history`).
  - Implemented transactional versioned migrations with automatic `pre-migration` online SQLite backups, clean rollback on failure, and write-refusal (`409 SCHEMA_VERSION_UNSUPPORTED`) when opening a DB newer than app support.
  - Built zero-dependency Local Data Service (`127.0.0.1:3101`, strictly decoupled from `feature/sql-lab` MySQL Runner on `3100`) with atomic `ProcessLock` (`service.lock.json`), loopback `Host`/`Origin` allowlist, `Sec-Fetch-Site` check, timing-safe `X-DBStudio-Session` token, runtime payload validation, body size caps, and sanitized error responses.
- **Automatic IndexedDB Migration, Cross-Browser Sync, Mock Exam Safety & Backup `.dbstudio` ([db.ts](src/storage/db.ts), [syncManager.ts](src/storage/syncManager.ts), [SettingsScreen.tsx](src/features/settings/SettingsScreen.tsx), [MockExamScreen.tsx](src/features/mock-exam/MockExamScreen.tsx))**:
  - Preserved legacy `dbstudio_phase1` (v1/v2) untouched as fallback and introduced `dbstudio_cache_v5` cache/outbox with idempotent receipt-verified migration on `http://localhost:5173` (`strictPort: true`).
  - Added debounced flushing, bounded exponential backoff recovery, focus/visibility cross-browser sync, revision conflict detection & resolution ([SyncConflictDialog.tsx](src/components/storage/SyncConflictDialog.tsx)), cross-browser active mock exam ownership (`owner_client_id` + explicit claim without resetting `startedAt`/`deadlineAt`), and `.dbstudio` export/preview/import (SHA-256 integrity, unknown ID preservation, merge/replace with automatic backup, retention = 5).
  - Updated compact topbar sync indicator (`Đã lưu trên máy`, `Đang lưu`, `Đang chờ lưu`, `Không thể kết nối dịch vụ lưu trữ`, `Có xung đột cần xử lý`) and Settings `"Dữ liệu học tập"` panel while keeping Ivory Studio & Obsidian Lab intact.

## Tests & Evidence Executed (Phase 5.0.1)
- `npm run typecheck` -> Exit 0 (`tsc -b --noEmit`).
- `npm run lint` -> Exit 0 (`ESLint: No issues found`).
- `npm test` -> Exit 0 (`7` files, `71/71` passed: `60` baseline GK2 tests + `11` Phase 5.0.1 unit/integration test suites covering A–P).
- `npm run build` -> Exit 0 (`dist/` clean, `0` PDFs/SQLite/secrets/materials).
- **Real Browser Acceptance (`Scenarios 1–9` across Google Chrome, Firefox, WebKit)**: `9/9 PASS` (`0` console errors, `0` page errors, `0` `.katex-error`), including legacy `aeb34b1` migration, Chrome/Firefox/WebKit sync, release folder upgrade + deletion, service restart, browser site data removal, `.dbstudio` portability, offline pending recovery, evil-origin rejection, and mock exam timer/lock/snapshot.
- **Screenshots**: 6 screenshots saved in [docs/screenshots/phase5.0.1/](docs/screenshots/phase5.0.1/).
- **SQL Lab Worktree (`feature/sql-lab`)**: Verified untouched and clean at `2162f51` (`113/113` prior checkpoint, not merged or modified).

## Completed Tasks (Phase 5.0.1.1 — Storage Safety Patch)
- **P0.1 — Outbox Race, Monotonic `opSeq`, Rebase Durability & Transactional Conflicts ([db.ts](src/storage/db.ts), [syncManager.ts](src/storage/syncManager.ts))**:
  - Added monotonic `opSeq` per enqueued operation (persisted via `CacheMetaState.lastOpSeq`) so concurrent same-millisecond updates never collide or lose ordering across restarts.
  - Hardened `flushPendingOps()` (`REVISION_CONFLICT`, `STALE_DATASET_EPOCH`, `ACTIVE_EXAM_LOCKED_BY_OTHER_BROWSER`, `ACTIVE_EXAM_CONFLICT`, `EXAM_ALREADY_SUBMITTED`, and success/error handlers) to compare `currentPending.opSeq === sentOpSeq` before removing queued ops; newer operations queued mid-flight (`B`) are never deleted when stale request `A` settles.
  - Persisted carried-forward `baseRevision` and `datasetEpoch` directly into durable outbox storage on rebase before dispatching `B`; wrapped conflict creation + pending-op deletion inside a single Dexie `'rw'` transaction (`commitConflictAndClearPending`) with roll-back preservation on persistence interruption and non-`'saved'` error reporting.
  - Eliminated the `flushPendingOps()` ↔ `refreshFromServer()` circular deadlock by decoupling server resync into `syncBootstrapOnly()` executed outside `flushInFlight`, and fixed `removeConflict()` passing `remaining` into `computeEffectiveStatus()` so resolving the last conflict transitions cleanly to `'saved'`.
- **P0.2 — Destructive Operation Guards & Lost-Response Reset Reconciliation ([syncManager.ts](src/storage/syncManager.ts), [SettingsScreen.tsx](src/features/settings/SettingsScreen.tsx), [repository.ts](server/src/repository.ts))**:
  - Fixed `resetAllData()` and `importBackup('replace')` so local IndexedDB cache, pending outbox, conflicts, and theme mirror are NEVER cleared prior to server confirmation; blocked failed resets/replaces from rendering empty snapshots.
  - Added `destructiveInFlight` concurrency guard, explicit confirmation checkboxes in [SettingsScreen.tsx](src/features/settings/SettingsScreen.tsx) before discarding pending ops/conflicts, idempotent `resetToken` + lost-response `bootstrap` reconciliation in `resetAllData()`, complete-backup guards in `exportBackup()` (rejects if pending ops, unresolved conflicts, or outbox errors remain), and preserved unresolved conflicts across `merge` imports.
- **P1.1 — Cross-Platform `ProcessLock` Hardening ([instanceLock.ts](server/src/instanceLock.ts), [node-builtins.d.ts](server/node-builtins.d.ts))**:
  - Serialized lock inspection, stale recovery, create, and `release()` behind a cross-platform directory mutex (`service.lock.json.mutex` + atomic `owner.json` + `reap.<token>.lock`), atomic staging `linkSync` publishing, unique `lockToken` + process metadata verification (`ps` on macOS, `/proc` on Linux), fail-closed preservation of malformed/truncated/symlink/unverifiable locks (no blind timeout deletion), PID-reuse protection, and token-verified `release()`.
- **P1.2 — `datasetEpoch` Enforcement & Post-Reset Legacy Migration Suppression ([localDataContract.ts](shared/localDataContract.ts), [validation.ts](server/src/validation.ts), [app.ts](server/src/http/app.ts), [dataServiceClient.ts](src/storage/dataServiceClient.ts), [SyncConflictDialog.tsx](src/components/storage/SyncConflictDialog.tsx))**:
  - Propagated `expectedDatasetEpoch` through `PendingOutboxOp`, `DataServiceClient`, HTTP validation, and SQLite `BEGIN IMMEDIATE` mutations (`409 STALE_DATASET_EPOCH` on epoch mismatch, even for `force` preference saves).
  - Reconciled stale-epoch offline pending ops into explicit `stale_dataset_epoch` conflicts in [SyncConflictDialog.tsx](src/components/storage/SyncConflictDialog.tsx) instead of silently applying or resurrecting deleted data after reset/replace.
  - Recorded `legacy_migration_blocked_since` on `resetAllData()` and `replace` imports so legacy `dbstudio_phase1` cannot resurrect deleted data automatically or via `POST /api/data/v1/migrate/indexeddb` (`409 LEGACY_MIGRATION_BLOCKED`).

## Tests & Evidence Executed (Phase 5.0.1.1)
- `npm run typecheck` -> Exit 0 (`tsc -b --noEmit`).
- `npm run lint` -> Exit 0 (`ESLint: No issues found`).
- `npm test` -> Exit 0 (`8` files, `84/84` passed: `71` baseline + `13` new storage safety tests in [tests/phase5-0-1-storage-safety.test.ts](tests/phase5-0-1-storage-safety.test.ts) covering deferred-barrier outbox cases A–F, reset/export/import safety A–F, multi-process `ProcessLock` cases A–F, and `datasetEpoch` / legacy migration cases A–E).
- `npm run build` -> Exit 0 (`dist/` clean, zero PDFs/SQLite/secrets/materials).
- **Real Browser Acceptance (`Scenarios 1–13` across Chrome, Firefox, WebKit)**: `13/13 PASS` (`0` console errors, `0` page errors, `0` `.katex-error`), including concurrent in-flight 409 conflict with newer edit (`B`), offline browser restart outbox recovery, failed reset/active-exam guards, stale-epoch browser reconnect, and legacy IndexedDB non-resurrection.
- **Screenshots**: 3 new verification screenshots saved in [docs/screenshots/phase5.0.1.1/](docs/screenshots/phase5.0.1.1/).
- **SQL Lab Worktree (`feature/sql-lab`)**: Verified untouched at `2162f51`.

## Completed Tasks (Phase 5.0.2 — GitHub Early Release)
- **Storage Safety Audit (Section 8 A/B/C)**:
  - **8.A Cross-tab IndexedDB Outbox ([db.ts](src/storage/db.ts), [syncManager.ts](src/storage/syncManager.ts))**: Confirmed collision risk when two tabs in the same browser profile start with identical `lastOpSeq` and assign identical `(opKey, opSeq)`. Added per-operation UUID `opId` + per-tab `tabId`, transaction-safe `opId` + `opSeq` compare-and-delete/conflict-commit, cross-tab rebase overwrite protection (`allowCrossTabOverwrite: false`), and monotonic `Math.max` `lastOpSeq` merging in `saveMeta`.
  - **8.B Replace Import Lost-Response Idempotency ([localDataContract.ts](shared/localDataContract.ts), [validation.ts](server/src/validation.ts), [repository.ts](server/src/repository.ts), [syncManager.ts](src/storage/syncManager.ts))**: Added `importToken` + `expectedDatasetEpoch` to `BackupImportRequest`, transactional `last_replace_import_token`/`last_replace_import_result` persistence in `app_meta`, idempotent retry (`alreadyCommitted: true` without duplicate backups), and client-side lost-response (`status === 0`) reconciliation via `bootstrap`.
  - **8.C Release `ProcessLock` Verification ([index.ts](server/src/index.ts))**: Verified concurrent launcher startup, `SIGKILL` recovery, external-app port occupancy (added clear Vietnamese `EADDRINUSE` error & lock cleanup), and malformed lock fail-closed behavior.
- **GK2 Edition Release Profile & SemVer Update Checker ([releaseProfile.ts](src/config/releaseProfile.ts), [AppShell.tsx](src/components/layout/AppShell.tsx), [App.tsx](src/App.tsx), [SettingsScreen.tsx](src/features/settings/SettingsScreen.tsx), [updateChecker.ts](shared/updateChecker.ts), [app.ts](server/src/http/app.ts))**:
  - Aligned `APP_VERSION = '0.1.0'` and `APP_EDITION_NAME = 'DB Studio — GK2 Edition'`.
  - Hid unfinished SQL Lab from navigation while keeping `SqlWorkspace.tsx` and user `sqlDrafts` intact; direct `#/sql` route renders a clear GK2 scope notice without MySQL prompts or errors.
  - Added `GET /api/data/v1/updates/check` using SemVer comparison, stable-only filtering (`!draft && !prerelease`), OS/arch asset matching (`runtimePlatform`/`runtimeArch`), fallback release page link, 3.5s timeout, zero stored PATs, manual check button + opt-in daily check toggle (default off so zero unsolicited cloud requests occur during study).
- **Cross-Platform Release Packaging, Launchers & CI ([build-release.mjs](scripts/build-release.mjs), [audit-release.mjs](scripts/audit-release.mjs), [launcher.mjs](scripts/launcher.mjs), [serve-web.mjs](scripts/serve-web.mjs), [release-build.yml](.github/workflows/release-build.yml))**:
  - Bundled `server/src/index.ts` via `esbuild` (`185.4 KB`, zero `node_modules` in ZIPs) + generated `app/known-content-ids.json` + Vite `dist/` (`91` GK2 questions, `19` lessons).
  - Pinned official Node.js `v24.22.3` with SHA-256 verification against official `nodejs.org` checksums across `windows-x64`, `macos-arm64`, `macos-x64`, and `linux-x64`.
  - Built OS launchers (`Start-DB-Studio.bat`, `Start-DB-Studio.command`, `Start-DB-Studio.sh`) delegating to bundled `app/launcher.mjs` (relative paths, spaces/Vietnamese paths, non-root guard, fixed `5173`/`3101` ports, DB Studio vs external app detection, child-only cleanup).
  - Created user-facing Vietnamese [README-RELEASE.md](scripts/release-assets/README-RELEASE.md), [RELEASE_NOTES.md](scripts/release-assets/RELEASE_NOTES.md), [THIRD_PARTY_NOTICES.txt](scripts/release-assets/THIRD_PARTY_NOTICES.txt), and [RELEASE.md](docs/RELEASE.md).

## Tests & Evidence Executed (Phase 5.0.2)
- `npm run typecheck` -> Exit 0 (`tsc -b --noEmit`).
- `npm run lint` -> Exit 0 (`ESLint: No issues found`).
- `npm test` -> Exit 0 (`9` files, `91/91` passed: `84` baseline + `7` new tests in [tests/phase5-0-2-release.test.ts](tests/phase5-0-2-release.test.ts)).
- The `test` script excludes `_extracted/` review/build staging so Vitest only discovers project tests, not copied test files from generated review packages.
- `npm run build` -> Exit 0 (`dist/` clean, zero PDFs/SQLite/secrets/materials).
- `node scripts/audit-release.mjs` -> Exit 0 (`4/4` ZIPs passed SHA-256 + forbidden-path + POSIX `0o755` permission audit; verified `data-service.mjs`, `dist/`, `launcher.mjs`, `serve-web.mjs` match current workspace byte-for-byte).
- **Native `macos-arm64` Smoke Suite (`scripts/smoke-release.mjs`)**: `25/25 PASS` against extracted `DB-Studio-v0.1.0-macos-arm64.zip` in isolated Vietnamese+space temp folder, stripped `PATH` (no system `node`/`npm`), isolated `DBSTUDIO_DATA_DIR` (never touching PO's real `~/Library/Application Support/DBStudio/`).
- **Real Release Browser Acceptance (`Chrome` + `Firefox` on `macos-arm64`)**: `10/10 PASS` (7 GK2 nav items, `#/sql` scope notice, Settings version/dataDir, Update available banner against local mock feed, zero external cloud requests, upgrade + old folder deletion + cross-browser restore, `0` console/page errors) + **Supplementary Release Browser Verification (`15/15 PASS`, `normalConsole=0`, `pageErrors=0`, `expected409In8A=1`)**: real 2-tab Chromium IndexedDB `8.A` (`TAB2_NEWER_EDIT` preserved), FD grader wrong (`Chưa khớp bao đóng`) + right (`BDG`), 19-lesson Library mark-read (`0` `.katex-error`), Mock Exam start + reload persistence + submit, Mistake Notebook record, Cheat Sheet A4 (`0` `.katex-error`), Settings `.dbstudio` export + merge import, and Update Checker timeout (`>3.5s`) / invalid JSON / 404 private / `v0.2.0` detection.
- **Platform Verification Matrix**:
  - `DB-Studio-v0.1.0-macos-arm64.zip` (`40.09 MiB`): **NATIVE VERIFIED** (`BUILT` + `SMOKE TESTED` + `NATIVE VERIFIED`).
  - `DB-Studio-v0.1.0-windows-x64.zip` (`35.95 MiB`), `DB-Studio-v0.1.0-macos-x64.zip` (`41.39 MiB`), `DB-Studio-v0.1.0-linux-x64.zip` (`45.18 MiB`): **BUILT** & **AUDITED** (ZIP integrity, SHA-256, `0o755` permissions); runtime **UNVERIFIED** natively on this macOS ARM64 host.
- **Screenshots & Logs**: 11 screenshots + `browser-acceptance.json` + `browser-extra-checks.json` saved in [docs/screenshots/phase5.0.2/](docs/screenshots/phase5.0.2/).
- **Public GitHub Release**: [`StayCooI/DB-Studio v0.1.0`](https://github.com/StayCooI/DB-Studio/releases/tag/v0.1.0), published from tag `v0.1.0` at source commit `3558368d481c3ab10729470775a0d875cc4de5c8`. Five assets uploaded: four target ZIPs plus `SHA256SUMS.txt`; GitHub's reported SHA-256 digests match the generated manifest.
- **Source commits**: `288f58c` (Phase 5.0.2) and `3558368` (public update channel + deterministic smoke fixture), pushed to `main`.
- **SQL Lab Worktree (`feature/sql-lab`)**: Untouched at `2162f51`; not merged.

## Next Task
- Run `.github/workflows/release-build.yml` manually to obtain native CI smoke results for Windows x64, macOS ARM64/Intel x64, and Linux x64; keep unverified runtime labels until target-OS jobs pass.
