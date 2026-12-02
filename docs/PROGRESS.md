# PROGRESS.md — DB Studio Checkpoint

- **Current phase**: Phase 2.3 — Verified Chapter 4 Question Bank (Completed, awaiting Lead Planner review)
- **Previous commit**: `a45e48a` (Phase 2.2)

## Completed Tasks (Phase 2.3)
- **Priority A — Original Khang GK2 Exams (`Database - giữa kì thầy Khang.pdf`, pp. 4, 5, 8)**:
  - Digitized and visually verified all **19 original questions** (**20 sub-requirements**):
    - [khang-gk2-p04.json](data/questions/ch4/khang-gk2-p04.json) (`8` questions: `C1` closure `(BD)+`, `C2` minimal key, `C3` descending cardinality order, `C4` minimal cover, `C5` highest normal form, `C6` Chase row order `(ADEH, ABC, CEG)`, `C7` projection on `S(AEG)`, `C8` worked minimal cover).
    - [khang-gk2-p05.json](data/questions/ch4/khang-gk2-p05.json) (`8` questions: `C1` closure `(CD)+`, `C2` minimal key, `C3` ascending cardinality order, `C4` minimal cover, `C5` normal form with declared PK `AB`, `C6` Chase row order `(ADEH, CEG, ABC)`, `C7` projection on `S(AEH)`, `C8` worked minimal cover).
    - [khang-gk2-2021-2.json](data/questions/ch4/khang-gk2-2021-2.json) (`3` parent questions / `4` sub-requirements from IT3090 2021.2 p. 8: `C1` (`5` pts shared across `q1a` key + `q1b` minimal cover without fabricated sub-point split), `C2` (`4` pts Chase on 5 sub-schemas), `C3` MCQ lossless + dependency preservation).
- **Priority B — Slide Exercises (`Co so du lieu C4.pdf`, pp. 50, 53–55)**:
  - Digitized all **10 exercises** (`Bài 3`–`Bài 12`, **14 sub-requirements**) in [slide-exercises.json](data/questions/ch4/slide-exercises.json). Confirmed p. 52 is blank (`Bài 1`–`2` absent in source PDF) and p. 50 repeats `Bài 12` (p. 55).
- **Priority C — Other Midterm Exams**:
  - Reviewed all remaining midterms in [MATERIAL_INVENTORY.md](docs/MATERIAL_INVENTORY.md):
    - Extracted Chapter 4 questions from `Database - giữa kì thầy Phương.pdf` (`6` sub-requirements in [phuong-midterms.json](data/questions/ch4/other-midterms/phuong-midterms.json)), `Database - giữa kì cô Trinh.pdf` (`8` sub-requirements in [trinh-midterms.json](data/questions/ch4/other-midterms/trinh-midterms.json)), and `Database - giữa kì cô Kim Anh.pdf` p. 6 (header `CK IT3094 2024.1`, `3` sub-requirements in [kim-anh-2024-1.json](data/questions/ch4/other-midterms/kim-anh-2024-1.json)).
    - `Database - giữa kì cô Oanh.pdf` (SQL & ER only) and Lab midterms (`20251`, `20252`, `20261` — SQL only) contain `0` Chapter 4 questions and were excluded per GK2 scope.
- **Synthetic Practice Variants**:
  - Authored and verified **30 synthetic variants** across `basic`, `exam`, and `advanced` levels in [ch4-practice-variants.json](data/questions/ch4/synthetic/ch4-practice-variants.json) (≥3 verified variants per core GK2 topic, including `1NF`/`2NF`/`3NF`/`BCNF` discrimination, multi-key `TG` branching, multi-row Chase `rowNumberRequirement: "all"`, transitive projections, dependency-preservation edge cases, non-redundant cover, equivalence, and supplementary BCNF decomposition).
- **Data Architecture, Manifests & Knowledge Links**:
  - Extended [src/types/spec.ts](src/types/spec.ts) and [src/engine/fd/types.ts](src/engine/fd/types.ts) with full `Chapter4Question`, `ExamManifest`, `QuestionBankIndex`, `SourceAuditEntry`, and `DraftPreviousCheck` contracts.
  - Added [data/questions/ch4/index.json](data/questions/ch4/index.json), 5 exam manifests under `data/questions/ch4/exams/`, [audit-manifest.json](data/questions/ch4/audit-manifest.json) (`81` entries), and static loader [src/data/questionBank.ts](src/data/questionBank.ts).
  - Synced symmetric bidirectional `relatedKnowledgeIds` ↔ `relatedQuestionIds` across all **81** verified questions and all **19** lessons in `data/knowledge/ch4/*.json`.
  - Refined `Co so du lieu C4.pdf` p. 36 Chase `discrepancyNotes` wording in [chase.json](data/knowledge/ch4/chase.json) (clarifying slide Row 3 is sufficient for lossless conclusion, while Row 1 is also all-`a`).
- **Stale Grading Feedback Fix & Minimal Practice Integration**:
  - Fixed stale feedback bug (Phase 2.2 Screenshot 07) via `updateDraftAnswerInput` and `applyDraftCheckResult` in [src/lib/demoGrader.ts](src/lib/demoGrader.ts) and [TheoryWorkspace.tsx](src/features/practice/TheoryWorkspace.tsx): editing `answerInput` immediately invalidates `lastCheckStatus`/`lastCheckMessage`, stores `previousCheck` separately, and shows a neutral re-check prompt so unverified edits are never marked `correct`.
  - Wired minimal real-bank access (collection selector + full 14-type input controls) in [TheoryWorkspace.tsx](src/features/practice/TheoryWorkspace.tsx), [App.tsx](src/App.tsx), [MockExamScreen.tsx](src/features/mock-exam/MockExamScreen.tsx), and [MistakeNotebookScreen.tsx](src/features/mistakes/MistakeNotebookScreen.tsx).

## Backlog Carried Forward to Phase 2.4 (from Phase 2.2 Review)
- Sticky table of contents / lesson navigation in Knowledge Library.
- Subscript rendering (`a_j`, `b_{ij}`) inside Chase interactive & reference tables.
- Screen-specific data/environment status badge (replace global `"Dữ liệu minh họa Phase 1"` header badge with per-screen source/mode status).
- Render inline italic (`*...*`) in `MathText` and polish verification note display.
- Optimize contextual panel / drawer space in `TheoryWorkspace`.
- Full integration: dedicated multi-exam Mock Exam selector & scoring rules, Mistake Notebook filtering, and Roadmap bindings to real Chapter 4 collections.

## Tests & Evidence Executed
- `npm run typecheck` -> Exit 0.
- `npm run lint` -> Exit 0 (`ESLint: No issues found`).
- `npm test` -> Exit 0 (`5` files, `48/48` passed: `phase1.test.ts`, `fd-engine.test.ts`, `fd-benchmark.test.ts`, `knowledge-ch4.test.ts`, `question-bank-ch4.test.ts`).
- `npm run build` -> Exit 0 (`dist/` built cleanly; `0` PDFs or raw material images in `dist/`).
- Browser smoke test (`vite preview` at `1440×900` on Khang GK2 p.4 `C1`, `C4`, `C6`, `C7`, `C8` + stale feedback verification) -> `0` console errors, `0` `.katex-error`; 5 screenshots saved in [docs/screenshots/phase2.3/](docs/screenshots/phase2.3/).

## Next Task
- Wait for Lead Planner review of **Phase 2.3** before starting **Phase 2.4 (Full GK2 Practice, Mock Exam & UI Polish)**.
