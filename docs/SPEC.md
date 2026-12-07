# DB Studio — Unified Specification (v1.0)

Status: Phase 0 Discovery & Compact Spec (baseline date: `2026-12-02`).

---

## SPEC-01: Product Scope

**DB Studio** is a focused exam-preparation web application for **Cơ sở dữ liệu (IT3090 / IT3290E)** at **HUST**.

### Target Exam Milestones (Dynamically Configurable)
Dates must be stored in editable user settings (`IndexedDB`), defaulting relative to baseline `2026-12-02`:
1. **Midterm 2 (+7 days, default `2026-12-09`)**: Theory Midterm 2 (Thầy Khang), strictly Chapter 4 (Relational DB Design & Functional Dependencies), closed-book.
2. **Final Lab (+14 days, default `2026-12-16`)**: MySQL Workbench Practical Exam, open paper materials (`được mang tài liệu giấy`), includes A4 printable Cheat Sheet support.
3. **Final Theory (+30 days, default `2027-01-01`)**: Full-course computer-based exam covering all chapters (confirmed primarily MCQ; may include answer-input questions; exact input format, count, duration, and scoring policy remain unconfirmed).

### Dual Usage Modes (Single Codebase)
1. **Static Web (Shareable Link)**: Zero-backend browser app deployable to static hosting so classmates can open a single URL and practice all theory, Chapter 4 algorithmic grading, SQL authoring with self-check rubrics, mock exams, mistake notebook, and A4 Cheat Sheet.
2. **Local MySQL Mode**: Same frontend paired with a local Node.js backend executing and grading SQL submissions against an isolated real **MySQL 8.x** sandbox.

---

## SPEC-02: Verified Exam Requirements

Grounded in `docs/MATERIAL_INVENTORY.md` (`76` valid files, `60` PDFs / `1,232` pages, `8` raster images, `1` DOCX, `2` SQL, `4` TXT, `1` `.bak`, `0` unreadable; `2` exact SHA-256 duplicates excluded from `Data bổ sung cho dự án.zip`) and Phase 0 / Phase 0.1 verification:

### 1. Midterm 2 — Chapter 4 (Priority 1)
- **Primary sources**: `Co so du lieu C4.pdf` (55 pages, `pdf_mixed`) and `Database - giữa kì thầy Khang.pdf` (8 pages, `pdf_scan`).
- **Page verification on Khang's Midterm PDF**:
  - **Pages 4, 5, 8 = GK2 (Chapter 4)**; Pages 1, 2, 3, 6, 7 = GK1 (Chapters 2–3: Relational Algebra, SQL, ER).
  - **Standard GK2 template (Pages 4 & 5)**: 7 short-answer questions (`Viết kết quả vào đây`) + 1 long worked question (`Câu 8: hãy tính phủ tối thiểu của F`, full derivation on paper/back).
  - **Alternate GK2 format (Page 8, IT3090 2021.2)**: 3 questions — Q1 (5pt: one minimal key + minimal cover), Q2 (4pt: lossless join check on 5 sub-schemas), Q3 (MCQ A/B/C/D on lossless join & dependency preservation).
- **Required problem types**:
  - Attribute closure $X^+$ (`Thuật toán 1`).
  - Find one minimal key (`Thuật toán 2`).
  - Find all candidate keys via Source ($TN$), Target ($TĐ$), Intermediate ($TG$) sets.
  - Compare closure cardinalities $|V_i|$ (ascending/descending order).
  - Check equivalence of two FD sets ($F \equiv G$).
  - Non-redundant cover (`Thuật toán 3`).
  - Minimal cover (`Thuật toán 4` — split RHS, remove extraneous LHS attributes, remove redundant FDs).
  - FD projection onto sub-schema $S \subseteq U$ ($\Pi_S(F)$).
  - Highest normal form check (`1NF`, `2NF`, `3NF`, `BCNF`).
  - Lossless join test via `Thuật toán 5` chase matrix ($a_j / b_{ij}$ rows, identifying which row becomes all-$a$, or binary lossless theorem).
  - Dependency preservation check.
  - Decomposition into `3NF` (lossless + dependency-preserving) and `BCNF` (lossless).

### 2. Final Lab — MySQL Workbench (Priority 2)
- **Primary sources**: 9 lab exercise PDFs (`Baitapthuchanh_So1` both editions, `So2..4`, `CSDL lab02/03`, `IT3090_Lab2..4`), 3 lab guides (`Huongdanthuchanh_So1..3`), 6 lab final exams (`20202`, `20211`, `20212`, `20242`, `20252`, `Exam_Grade_easy.pdf` 60-min `QuanLyDiem_MSSV`), 3 lab midterms (`20251.jpg`, `20252`, `20261`), 2 unclassified lab exam images, 6 reference T-SQL solution scripts (`Dapanthamkhao1/2.sql`, `Key Lab CSDL - TVH 20202/lab1..4.txt`), 4 schema-exam PDFs (`QLBongDa.pdf`, `QLDA.pdf`, `QLKhachHang.pdf`, `QLPhiCo.pdf`), and `QuanLyBongDa.bak` (SQL Server 2012 MTF backup matching `QLBongDa` tables, `pending` inspection).
- **Required SQL capabilities**:
  - DDL & constraints: `CREATE TABLE`, `PRIMARY KEY`, `FOREIGN KEY`, `CHECK`, `UNIQUE`, `NOT NULL`, `ALTER TABLE`.
  - Queries: `SELECT`, `INNER/LEFT/RIGHT JOIN`, `GROUP BY`, `HAVING`.
  - Subqueries, `NOT IN` / `NOT EXISTS`, SQL relational division.
  - `CASE WHEN`, `COUNT(DISTINCT ...)`.
  - Top-1 per group and tie handling (including equal-max subquery / window rank).
  - DML: `UPDATE`, `DELETE`.
  - Programmability: `VIEW`, `STORED PROCEDURE`, `TRIGGER`.
  - Submission format: `StudentID.sql` supporting `-- Question n` (and `-- Câu n`) section delimiters.
- **Dialect normalization finding (verified on `Database - thi thực hành kì 20252.pdf`)**:
  - Source answer keys use SQL Server constructs: inline `REFERENCES` without `FOREIGN KEY` (silently ignored by MySQL InnoDB!), `NVARCHAR`, `N'...'`, bracketed aliases `[Tong so lan mua]`, `LEN()`, `LIKE '0[0-9]...'`, and `DD/MM/YYYY` dates.
  - All schemas, seed scripts, and reference solutions MUST be normalized to **MySQL 8.4** (`FOREIGN KEY (...) REFERENCES ...`, backticks `` `...` ``, `CHAR_LENGTH()`, `REGEXP`, `YYYY-MM-DD`) and executed on real MySQL before `verified` status.

### 3. Final Theory — Full Course (Priority 3)
- **Primary sources**: Thầy Khang slides (`C1-2` 75p, `C3` 71p, `C4` 55p, `C5-6` 99p), `it3090(e)_15 slide hust` (11 decks present), 15 theory final exams/photos (`20191`–`20252`, `Moodle-CK.pdf`, `K53`, `K56-v1`, `K55` photos), 8 theory midterms (`Kim Anh`, `Oanh`, `Trinh`, `Khang`, `Phương`, `GK20171`, `K55 GK`, `IMG_7138.JPG` = 2021.2 GK2), and 3 online MCQ reference files (`co-so-du-lieu_nguyen-hong-phuong_trac-nghiem-csdl` DOCX + PDF, `on-tn-loan.pdf`).
- **Final Exam Format — Confirmed vs Unconfirmed (Phase 0.1)**:
  - **Confirmed (Product Owner)**:
    - Cuối kỳ lớp lý thuyết thi **trên máy tính**.
    - Hình thức **chủ yếu là trắc nghiệm** (tương đồng giao diện Moodle Quiz trong `Moodle-CK.pdf`).
    - Có khả năng xuất hiện **một số câu yêu cầu nhập đáp án** (không mặc định toàn bộ đề là single-choice).
  - **Unconfirmed (Chưa xác nhận — không suy diễn)**:
    - Dạng câu nhập đáp án cụ thể (`numeric_answer`, `short_answer`, hay `structured_answer`).
    - Số lượng câu hỏi chính xác (trong ảnh `Moodle-CK.pdf` ngày `3/1/2020` có 30 câu, nhưng cấu trúc đề kỳ hiện tại chưa xác nhận).
    - Thời lượng thi chính thức và cách tính điểm chi tiết (trọng số, làm tròn, điểm trừ nếu có).
- **Phase 4 Required Capabilities (Design Target — Not Yet Implemented in UI)**:
  - Hỗ trợ đầy đủ `single_choice`, `multiple_choice`, `numeric_answer`, `short_answer`, `structured_answer` (khi phù hợp nội dung đề), và câu hỏi kèm hình ảnh, sơ đồ ER hoặc bảng dữ liệu.
  - Mock Exam cuối kỳ hướng tới trải nghiệm thi trên máy tính: question navigator, timer, flag for review (`Đặt cờ`), autosave, submit confirmation, và answer input tương ứng từng loại câu hỏi.
- **Verified topic coverage**:
  - Ch.1–2: Database concepts, hierarchical/network/relational/OO models, ER modeling & ER-to-Relational mapping.
  - Ch.3: Relational Algebra (set ops, $\sigma, \pi, \times, \bowtie$, outer join, division, schema/degree/cardinality of expressions) & SQL.
  - Ch.4: FDs, keys, covers, normalization, decomposition.
  - Ch.5 (`C5-6` p2–26, `11_query_processing`): Query processing steps, RA equivalence rules, heuristic optimization (push $\sigma$/$\pi$).
  - Ch.6 (`C5-6` p27–99, `10_storage_index`, `13_Constraints_and_Triggers`, `13_Security`): Security (`VIEW`, `GRANT`, `REVOKE`), Integrity (`CHECK`, assertions, ECA triggers), Transactions (`ACID`, states, concurrency anomalies, locking `LS`/`LX`, isolation levels, Undo/Redo logging & checkpoints), Physical storage (heap, hash, indexed files, B-tree).

---

## SPEC-03: Architecture

- **Pattern**: Static-first monorepo/workspace, single React frontend codebase, two execution modes.
- **Frontend Stack (Static Web & Local UI)**:
  - React + TypeScript + Vite.
  - Pure TypeScript **FD Engine** running 100% client-side.
  - Local persistence via **IndexedDB + Dexie** (progress, attempts, mistake notebook, exam date config, bookmarks, saved SQL drafts).
  - **Monaco Editor** for SQL authoring; static mode provides schema explorer, dialect tips, and self-check rubric + MySQL reference solution.
  - **KaTeX** for mathematical/RA/FD notation; print stylesheet (`@media print`) for A4 Cheat Sheet.
  - Zero backend required for theory, zero user accounts, zero paid AI APIs.
- **Local MySQL Backend (Local MySQL Mode)**:
  - Node.js + Fastify + `mysql2` (ESM/TypeScript under `server/` + shared contract in `shared/sqlLabContract.ts`).
  - Connects ONLY to a dedicated isolated sandbox MySQL 8.4.11 instance (`127.0.0.1:33070`, `.local-mysql/data`, `--no-defaults`, `--mysqlx=0`, `--local-infile=0`, `--secure-file-priv=NULL`, `--skip-log-bin`, `--log-bin-trust-function-creators=1` so triggers/routines run without `SUPER`) — completely separate from the host's main MySQL (`3306`).
  - Account separation: `dbstudio_prov` (provisioner) + 24 pre-provisioned 1-to-1 isolated slots (`dbstudio_sbx_01..24` bound to `dbs_stu_01..24`), giving zero global privileges (`FILE`, `PROCESS`, `SUPER`, `SYSTEM_USER`, `CREATE USER`, `GRANT OPTION`, `SHUTDOWN`) to any runtime account while guaranteeing MySQL kernel-level cross-sandbox isolation.
  - Lifecycle & concurrency hardening (Phase 3.1.1): atomic synchronous slot reservation (`FREE | ALLOCATING | READY | EXECUTING | INSPECTING | RESETTING | DESTROYING | QUARANTINED`), monotonic per-slot `generation` counter guarding connections/callbacks, `InstanceLock` (`runner.lock.json`) preventing multi-process pool contention, manifest-verified startup reconciliation, quarantine + explicit recovery on cleanup/cancellation failure, and graceful drain on shutdown.
  - Execution & schema budgets: per-statement `SQL_QUERY_TIMEOUT_MS` (default 3s) + monotonic total script budget `SQL_MAX_SCRIPT_DURATION_MS` (default 15s, distinguishing `statement_timeout` vs `script_deadline` with non-rollback warning), strict JSON-measured `SQL_MAX_RESPONSE_BYTES` (default 512 KB, zero artificial floor), ordered multiple result sets (`extraResultSets` + `getAllResultSets()` preserving empty leading result sets), and bounded `getSchema` inspection (20 tables / 64 cols / 10 sample rows, `rowCount: null` on budget/timeout); automated SQL grading (`SPEC-07`) remains Phase 3.2.
  - Cross-platform startup scripts (`scripts/mysql-sandbox.mjs`, `scripts/dev-local.sh`, npm scripts) supporting local MySQL 8.4 (`/usr/local/mysql/bin/mysqld` v8.4.11) plus an optional `docker-compose.yml` template for environments with Docker in Phase 5.
- **Explicit Non-Goals (MVP)**:
  - No SQLite pretending to be MySQL in MVP. If a browser SQLite fallback is ever added later, UI must clearly label compatibility caveats and never record it as official MySQL grading.
  - No Electron, Tauri, microservices, authentication, or cloud database.

---

## SPEC-04: Design System — Ivory Studio + Obsidian Lab

- **Aesthetic**: Editorial minimalism inspired by Craft, Linear, Brilliant, and Raycast. High legibility, quiet surfaces, crisp borders, zero visual noise.
- **Light Mode — Ivory Studio**:
  - Canvas: `#F5F4EF` | Surface: `#FFFEFB` | Border: `#E2E3DA`
  - Text Primary: `#242824` | Text Secondary: `#6B706A` | Accent: `#37664E`
  - Semantic: Success `#285B3B` / `#E7F0E6`, Error `#963C32` / `#F9E8E5`, Warning `#8A641C` / `#F8F0DC`, Info `#495D89` / `#ECEEF5`
- **Dark Mode — Obsidian Lab**:
  - Canvas: `#101114` | Surface: `#191B20` | Border: `#2B2E36`
  - Text Primary: `#E7E9EF` | Text Secondary: `#959BA8` | Accent: `#A49AF5`
- **Typography (Self-hosted local fonts with full Vietnamese glyphs)**:
  - UI & body: `Be Vietnam Pro` (`15–16px`, `line-height: 1.7–1.75`).
  - Headings: `Lora`.
  - Code / SQL / FD expressions: `JetBrains Mono` (`14px`).
  - Metadata / badges / captions: `12px`.
  - Math / RA / closures: `KaTeX`.
- **Layout & Restraint Rules**:
  - Desktop-first, responsive breakpoints, persistent light/dark theme toggle.
  - Forbidden: decorative gradients, glassmorphism, nested card clutter, heavy drop shadows, emoji icons (use clean SVG icons), generic AI chat/dashboard chrome.

---

## SPEC-05: Screen Requirements

1. **30-Day Roadmap (`/`)**: Dynamic countdown to the 3 configurable exam dates, daily study plan segmented by milestone (Days 1–7 GK2 Ch.4, Days 8–14 Lab MySQL, Days 15–30 Final Theory), mastery indicators.
2. **Practice Split Workspace (`/practice/...`)**: Resizable `45% / 55%` split pane (problem statement + source badge + 3-level progressive hints on left; interactive answer workspace on right), top/side **Question Navigation**, slide-over **Knowledge Drawer** for quick theory lookup without leaving the problem.
3. **SQL Lab Workspace (`/sql/...`)**: Resizable split with schema/ER summary + sample rows + question requirements on left; **Monaco Editor** (`-- Question n` multi-question script or single-question mode), mode indicator (`Local MySQL Connected` vs `Static Self-Check`), execution result table / diff / rubric checklist on right.
4. **Knowledge Library (`/library`)**: Structured notes synced with HUST slides (`C1-2`, `C3`, `C4`, `C5-6`, `it3090(e)`), search, interactive examples, linked practice questions.
5. **Mock Exam (`/mock-exam`)**: Timed exam simulator matching real formats (e.g., Khang 7+1 GK2, Lab 65-min SQL script, Final Theory computer-based simulator with question navigator, deadline timer, flag for review, autosave, submit confirmation, and per-type answer inputs), score breakdown, review mode.
6. **Mistake Notebook (`/mistakes`)**: Auto-captured wrong/flagged attempts from IndexedDB with error tags, notes, and spaced retry queue.
7. **A4 Cheat Sheet (`/cheat-sheet`)**: Dense, clean, `@media print`-tuned multi-column A4 reference sheet for the open-paper Lab exam (SQL syntax, MySQL 8 vs SQL Server gotchas, Top-1/ties, division, triggers/procedures, FD quick rules).

---

## SPEC-06: Data Contract (Schema Version 1)

Question bank files are JSON modules stored under `data/questions/<batch>.json`, separated from code.

### Common Fields (Required on Every Question)
```ts
export interface QuestionSource {
  exam: string | null;           // e.g. "GK2 Thầy Khang", "CK Lab 20252"
  year: string | null;           // e.g. "2021.2", "20252"
  shift: string | null;          // e.g. "Ca 1", "Đề 231", null if unknown
  questionNumber: string | null; // e.g. "Câu 4", "B.5"
  isSynthetic: boolean;
  note: string | null;
  materialId: string | null;     // links to inventory record / source doc ID
  page: number | null;
  derivedFrom: string | null;    // parent questionId or materialId when synthetic
}

export interface QuestionHints {
  level1: string;   // Hướng tư duy
  level2: string;   // Phương pháp giải
  solution: string; // Lời giải chi tiết (step-by-step)
}

export interface QuestionVerification {
  status: "pending" | "verified" | "rejected";
  method: "algorithm" | "mysql" | "manual" | "combined";
  notes: string | null;
}

export interface BaseQuestion {
  schemaVersion: 1;
  id: string;                    // e.g. "ch4-khang-p4-q1"
  type: QuestionType;
  chapterId: string;             // e.g. "ch4", "lab", "ch1-2", "ch3", "ch5", "ch6"
  topicIds: string[];
  title: string;
  prompt: string;                // Markdown + KaTeX
  source: QuestionSource;
  hints: QuestionHints;
  relatedKnowledgeIds: string[];
  verification: QuestionVerification;
}
```

### Discriminated Union by `type` (15 Core Types + Phase 4 Final Extensions)
Every `Question` is `BaseQuestion & PayloadByType` (optional backward-compatible metadata on `BaseQuestion`: `sourceReliability`, `alternateMaterialIds`, `sourceMarkedAnswer`, `discrepancyNote`, `deduplicatedFrom`, `mediaAttachments`, `tableData`):

1. `attribute_closure`:
   - `relation: { attributes: string[]; fds: FD[] }`, `targetSet: string[]`
   - `answer: { closure: string[] }` | grading: normalized attribute set equality.
2. `closure_cardinality_order`:
   - `relation`, `sets: { label: string; attributes: string[] }[]`, `order: "asc" | "desc"`
   - `answer: { orderedLabels: string[]; cardinalities: Record<string, number> }` | grading: ordered sequence equality (accepting tied pairs if equal cardinality).
3. `candidate_key`:
   - `relation`
   - `answer: { validKeys: string[][]; sampleMinimalKey: string[] }` | grading: algorithmic check that submitted $K$ satisfies $K^+ = U$ and $\forall A \in K, (K \setminus \{A\})^+ \neq U$.
4. `candidate_keys`:
   - `relation`, `requireTnTgTd?: boolean`
   - `answer: { keys: string[][]; tn?: string[]; td?: string[]; tg?: string[] }` | grading: set-of-sets equality (canonicalized).
5. `fd_equivalence`:
   - `attributes: string[]`, `fdsA: FD[]`, `fdsB: FD[]`
   - `answer: { equivalent: boolean; counterexamples?: string[] }` | grading: boolean (+ optional counterexample FDs).
6. `minimal_cover`:
   - `attributes: string[]`, `fds: FD[]`, `requireSteps?: boolean`
   - `answer: { canonicalExamples: FD[][]; steps?: string[] }` | grading: algorithmic verification that submitted $F_c$ is equivalent to $F$, single-attribute RHS, no extraneous LHS attribute, and no redundant FD (handles multiple valid minimal covers!).
7. `fd_projection`:
   - `relation`, `subSchema: string[]`
   - `answer: { projectedFds: FD[] }` | grading: equivalence check $G^+ = (\Pi_S(F))^+$ on $S$ (not brittle string match!).
8. `normal_form`:
   - `relation`, `declaredPrimaryKey?: string[]`, `mode: "highest" | "2nf_given_pk" | "violation_reason"`
   - `answer: { highestNf: "1NF" | "2NF" | "3NF" | "BCNF"; candidateKeys: string[][] }` | grading: exact NF level match.
9. `lossless_join`:
   - `relation`, `decomposition: string[][]`, `method: "chase_algorithm_5" | "binary_theorem"`, `rowNumberRequirement?: "none" | "any" | "all"`
   - `answer: { isLossless: boolean; allARowNumbers1Based?: number[]; chaseTrace?: string[][] }` | grading: boolean + 1-based all-`a` row number(s) per `rowNumberRequirement` (`none`: conclusion only; `any`: at least one valid all-`a` row; `all`: exact full set of all-`a` rows).
10. `dependency_preservation`:
    - `relation`, `decomposition: string[][]`
    - `answer: { isPreserving: boolean; missingFds?: FD[] }` | grading: boolean (+ optional missing FDs).
11. `decomposition`:
    - `relation`, `targetNf: "3NF" | "BCNF"`, `requireLossless: boolean`, `requireDepPreserving: boolean`
    - `answer: { sampleSchemas: string[][] }` | grading: algorithmic verification that union = $U$, lossless join holds, every $R_i$ satisfies target NF, and (for 3NF) dependency preservation holds.
12. `worked_solution`:
    - `context?: Record<string, unknown>`, `rubric: { id: string; description: string; points: number; autoCheckType?: string }[]`
    - `answer: { referenceSteps: string[]; finalSummary: string }` | grading: structured step-by-step / rubric checklist grading (never naive whole-essay string equality; may combine algorithmic final check + self-checked rubric).
13. `single_choice`:
    - `options: { id: string; text: string }[]`
    - `answer: { correctOptionId: string }` | grading: exact option ID match.
14. `multiple_choice`:
    - `options: { id: string; text: string }[]`
    - `answer: { correctOptionIds: string[] }` | grading: exact option ID set match.
15. `numeric_answer` *(Phase 4 extension)*:
    - `inputHint?: string`
    - `answer: { value: number; tolerance?: number; unit?: string }`
16. `short_answer` *(Phase 4 extension)*:
    - `inputHint?: string`
    - `answer: { acceptedAnswers: string[]; caseSensitive?: boolean; trimWhitespace?: boolean }`
17. `structured_answer` *(Phase 4 extension)*:
    - `expectedFormat: string`
    - `answer: { referenceAnswer: unknown; sampleSteps?: string[] }`
18. `sql`:
    - `datasetId: string`
    - `questionDelimiterIndex?: number` (for `-- Question n` multi-question scripts)
    - `mysqlVersion: "8.4"`
    - `gradingMode: "result_set" | "schema" | "state" | "behavior"`
    - `columnNamePolicy: "exact" | "case_insensitive" | "ignore"`
    - `rowOrderPolicy: "ordered" | "unordered"`
    - `numericTolerance: number | null`
    - `referenceSolution: string`
    - `testCaseIds: string[]`
    - `selfCheckRubric: { id: string; criterion: string }[]`
    - `answer?: never` (solution lives in `referenceSolution`; grading runs against MySQL test cases in Local mode or self-check rubric in Static mode).

### Knowledge Library Data Contract (`data/knowledge/<chapter>/`)
Knowledge lessons are stored as small per-topic JSON modules indexed by `data/knowledge/<chapter>/index.json`:
- Common fields: `schemaVersion: 1`, `id` (stable, matches `topicId`), `topicId`, `chapterId`, `chapterTitle`, `sectionGroup`, `order`, `title`, `summary`, `examPriority` (`"core_exam" | "supporting_knowledge" | "supplementary"`).
- Pedagogical sections: `learningObjectives`, `prerequisites`, `intuitiveExplanation`, `formalDefinition` (`text`, `formulas`), optional `methodOrAlgorithm` (`name`, `input`, `output`, `stoppingCondition`, `steps`, `pseudocode`, `conventionNote`), `workedExamples` (tagged `"slide_example" | "custom_example"` and `"basic" | "exam_level"` with optional Chase/data tables and verification notes), `commonMistakes`, optional `examAnswerTemplate`, and concise `quickRevision` (consumed by the contextual Knowledge Drawer without dumping the full article or leaking question solutions).
- Provenance & integrity: `sourceReferences` (`materialId`, `title`, `pages`, `contentType`: `"slide_course" | "supplementary" | "exam_scope"`), optional `discrepancyNotes` (documenting slide errors/omissions transparently), `relatedTopicIds`, `relatedQuestionIds` (only real verified IDs), optional `interactiveDemo` preset configs, and `verification` (`status`, `method`, `verifiedByEngine`, `notes`).

---

## SPEC-07: Grading Engine

### 1. Chapter 4 FD Engine (Pure TypeScript, Client-Side)
- Canonical attribute representation (case-preserving display, normalized token parsing for single-letter `A..Z` and multi-char `sid`, `MaSV`).
- Implements HUST `C4.pdf` algorithms:
  - `computeClosure(U, F, X)` (Thuật toán 1).
  - `findMinimalKey(U, F)` (Thuật toán 2).
  - `findAllCandidateKeys(U, F)` returning `{ tn, td, tg, keys }`.
  - `isFdEntailed(F, fd)` & `areFdSetsEquivalent(F, G)`.
  - `findNonRedundantCover(F)` (Thuật toán 3) & `findMinimalCover(F)` (Thuật toán 4) + validator `isValidMinimalCover(F, submitted)`.
  - `projectFds(U, F, S)` + `areProjectedFdsEquivalent(U, F, S, submitted)`.
  - `evaluateNormalForms(U, F)` returning `1NF/2NF/3NF/BCNF` and violating FDs.
  - `testLosslessJoinChase(U, F, decomposition)` (Thuật toán 5 returning full matrix evolution + 1-based `allARows`).
  - `testDependencyPreservation(U, F, decomposition)`.
  - `decomposeTo3NF(U, F)` & `decomposeToBCNF(U, F)` + validator checking arbitrary valid student decompositions.

### 2. SQL Grading Engine (Local MySQL Mode)
- Executes in an isolated per-attempt or resettable sandbox schema (`dbstudio_sandbox_*`) via a non-root user.
- Parses `-- Question n` / `-- Câu n` markers for full-exam `StudentID.sql` mode or single-question execution.
- Modes:
  - `result_set`: compares query rows/columns against reference output respecting `columnNamePolicy`, `rowOrderPolicy`, `numericTolerance`.
  - `schema`: inspects `INFORMATION_SCHEMA.COLUMNS`, `KEY_COLUMN_USAGE`, `TABLE_CONSTRAINTS`, `CHECK_CONSTRAINTS` to verify PK, FK, UNIQUE, NOT NULL, CHECK.
  - `state`: runs student `INSERT`/`UPDATE`/`DELETE` on fresh seed and verifies post-state table snapshots.
  - `behavior`: exercises `VIEW`, `STORED PROCEDURE`, or `TRIGGER` (including positive & negative constraint/trigger rejection tests).

---

## SPEC-08: Testing & Acceptance Criteria

- **Phase 0**: Environment audited, `scripts/inventory_materials.py` runs cleanly, `docs/MATERIAL_INVENTORY.md` accurate (`48` materials, `1,034` PDF pages), priority exam pages verified, 4 management docs complete, no app dependencies installed yet.
- **Phase 1**: Vite + React + TS skeleton, Ivory Studio + Obsidian Lab tokens, local fonts + KaTeX rendering, 45/55 resizable split workspace, dark mode toggle, all 7 routes/shells navigable, responsive check, zero visual anti-patterns.
- **Phase 2**: FD Engine unit & property tests passing (`100%` match on `C4.pdf` examples + Khang GK2 pages 4, 5, 8); verified Chapter 4 question batches; interactive GK2 practice & mock exam working fully offline in Static Web.
- **Phase 3**: Normalized MySQL 8.4 datasets & Lab exams (`20202`–`20252`, `QL*`) tested on real MySQL 8.4.11; Local Fastify runner with sandbox isolation & timeout tests; Static SQL editor + self-check rubric; A4 Cheat Sheet print test.
- **Phase 4**: Full Final Theory notes & verified question bank across Ch.1–6; 30-day roadmap & full mock exam complete.
- **Phase 5**: Production static build (`vite build`), link-share smoke test, security audit (no `materials/` PDFs in `dist/`, no root DB creds), documentation sync.

---

## SPEC-09: Distribution & Security

- **Static Distribution**: `dist/` contains only frontend code, local fonts, KaTeX assets, verified JSON question/knowledge batches, and normalized SQL seed text for display. Original PDFs/images in `materials/` and `_extracted/` MUST NEVER be copied into `public/` or `dist/`.
- **Copyright Guard**: Do not publish raw scanned exam PDFs online. Question items include structured `source` attribution without redistributing copyrighted slide/exam PDFs.
- **MySQL Sandbox Hardening**:
  - Dedicated non-root provisioner (`dbstudio_prov`) and per-slot student accounts (`dbs_stu_01..24`) granted privileges ONLY on their assigned `dbstudio_sbx_XX` schema on the isolated DB Studio MySQL instance (`127.0.0.1:33070`).
  - `MAX_EXECUTION_TIME` + server-side `KILL QUERY`/`KILL` cancellation, streaming row limit (`SQL_MAX_ROWS`) & response byte budget (`SQL_MAX_RESPONSE_BYTES`), forbidden `DROP DATABASE` outside owned manifest/slots, forbidden `FILE`, `PROCESS`, `SUPER`, `SYSTEM_USER`, `CREATE USER`, `GRANT OPTION`, `SHUTDOWN`.
  - Backend refuses to bind to `0.0.0.0` (`127.0.0.1` local only), enforces strict `Host` + local `Origin` allowlist (no CORS wildcard), requires `X-DBStudio-Session` + per-sandbox `X-Sandbox-Token`, and hard-blocks `root`/system DB credentials and ports `3306`/`33060`.

---

## SPEC-10: Implementation Phases

- **Phase 0 (Current)**: Discovery, environment check, inventory script, priority source verification, compact spec & management docs.
- **Phase 1**: UI Foundation & Visual Quality Gate (design tokens, fonts, layout shells, navigation, theme toggle, split pane, drawers, no domain bloat yet).
- **Phase 2**: Midterm 2 MVP (Chapter 4 FD Engine + tests + verified Khang GK2 & C4 question bank + interactive solver/grader + GK2 mock exam + mistake notebook).
- **Phase 3**: SQL Lab & Cheat Sheet (MySQL 8.4 dataset normalization, Fastify + `mysql2` isolated runner, Monaco SQL workspace with `-- Question n`, static rubric mode, A4 Cheat Sheet).
- **Phase 4**: Final Theory (OCR/visual verification of final exams & remaining chapters, Ch.1–6 knowledge library, full 30-day roadmap & final mock exam).
- **Phase 5**: Product Polish & Distribution (static deployment config, local launcher scripts + Docker Compose template, end-to-end QA & verification).

### Phase 1 Implementation Plan (Next)
1. Initialize Vite + React + TypeScript project (`frontend/` or root workspace — confirm single clean layout with `apps/web` + `apps/sql-runner` + `data/` or root Vite + `server/`). Recommended: `apps/web` (Vite + React + TS), `apps/runner` (Phase 3 Fastify), `packages/shared` (types/contract), `data/` (JSON batches + SQL datasets).
2. Install minimal Phase 1 dependencies (`react`, `react-dom`, `lucide-react` or crisp custom SVG icons, `katex`, `dexie`, `tailwindcss` v4 or clean CSS tokens). Self-host `Be Vietnam Pro`, `Lora`, `JetBrains Mono` woff2 fonts.
3. Implement `Ivory Studio` & `Obsidian Lab` CSS design tokens, typography scale, dark mode persistence, and `@media print` A4 baseline.
4. Build shell & core UI components: Navigation bar + 30-day Roadmap strip, Resizable `45/55` split pane (`pointer` drag + keyboard accessible), Question Navigation rail, Source Badge, 3-level Progressive Hints accordion, Knowledge Drawer, placeholder shells for SQL Workspace / Library / Mock Exam / Mistakes / A4 Cheat Sheet.
5. Verify Visual Quality Gate: typecheck, build, responsive layout check (desktop + mobile), light/dark contrast check, zero anti-patterns.
