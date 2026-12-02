# PROGRESS.md — DB Studio Checkpoint

- **Current phase**: Phase 2.4.1 — Final GK2 Correctness Patch (Completed, awaiting Lead Planner final sign-off)
- **Previous commit**: `5ab3149` (Phase 2.4)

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

## Next Task
- Wait for Lead Planner sign-off on **Phase 2.4.1** before starting **Phase 3 (SQL Lab & Cheat Sheet)**.
