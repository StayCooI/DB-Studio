# PROGRESS.md — DB Studio Checkpoint

- **Current phase**: Phase 2.3.1 — Question Bank Correctness Patch (Completed, awaiting Lead Planner review)
- **Previous commit**: `05ffbc8` (Phase 2.3)

## Completed Tasks (Phase 2.3.1)
- **P1 — Restored Original Exam Requirements (`Database - giữa kì cô Trinh.pdf` p. 7 & other midterms)**:
  - `ch4-trinh-2025-teste-q2a`: Restored step-by-step closure computation requirement ("trình bày từng bước tính bao đóng") with `manualReviewNote` + self-check rubric while preserving final closure auto-grading.
  - `ch4-trinh-2025-teste-q3b`: Restored requirement to list resulting 3NF relations with **PRIMARY KEY** and **FOREIGN KEY** (`manualReviewNote` + non-leaking rubric; distinguished FD-implied PKs from design-choice FKs, explicitly noting $R_5.E$ cannot reference non-key $R_2.E$).
  - `ch4-trinh-2025-teste-q3c`: Removed leaked Q3.2 reference decomposition (`EFG`, `R_7(AB)`, `AD, DE`) from prompt, `rubric`, `level1`/`level2` hints, and `context.decomposition`; restored Q3.2 dependency with manual review + re-entry support (`context.dependsOnQuestionId`).
  - Audited `ch4-trinh-2025-teste-q3a`, `ch4-phuong-20202-q2`, and `ch4-kimanh-2024-1-q5a/b/c` to preserve step-by-step/reasoning requirements with non-leaking rubrics and `manualReviewNote`.
- **P1 — Armstrong Derivation Accuracy**:
  - Corrected `ch4-trinh-20232-q2` (`referenceSteps`, `hints.solution`, `rubric`): `AB -> D` augmented with `C` yields `ABC -> CD` (Armstrong Augmentation axiom), then decomposed to `ABC -> D` (derived Decomposition rule); `AC -> B` augmented with `A` yields `AC -> AB`; `AC -> D` augmented with `A` yields `AC -> AD`.
  - Audited `ch4-trinh-2025-teste-q2b` and `ch4-slide-c4-b3` to consistently distinguish the 3 Armstrong axioms from derived rules.
- **P1 — Honest Verification Coverage & Regression Tests**:
  - Extended `SourceAuditEntry` in [src/types/spec.ts](src/types/spec.ts) and [audit-manifest.json](data/questions/ch4/audit-manifest.json) with per-question flags (`schemaValidated`, `mathematicalAnswerVerified`, `solutionStepsManuallyVerified`, `autoGradingSupported`, `manualReviewRequired`): `67` full auto-graded, `10` partial final auto-graded + manual review, `4` pure manual review (`14` total requiring manual review).
  - Upgraded [question-bank-ch4.test.ts](tests/question-bank-ch4.test.ts) to mathematically verify all `81/81` stored answers (including stored `worked_solution` `finalSummary` minimal covers, Armstrong entailments, 3NF/lossless sample decompositions, and `single_choice` correctness — zero silent skips) plus Phase 2.3.1 regression tests.
- **UI Manual-Review Clarity**:
  - Updated [TheoryWorkspace.tsx](src/features/practice/TheoryWorkspace.tsx) and [demoGrader.ts](src/lib/demoGrader.ts) to clearly label `"Tự luận — Manual review"` vs `"Chấm kết quả cuối + Manual review"`, display `manualReviewNote`, and render self-check rubrics on hybrid questions.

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

## Backlog Carried Forward to Phase 2.4 (from Phase 2.2 & 2.3.1 Reviews)
- Sticky table of contents / lesson navigation in Knowledge Library.
- Subscript rendering (`a_j`, `b_{ij}`) inside Chase interactive & reference tables.
- Screen-specific data/environment status badge (replace global `"Dữ liệu minh họa Phase 1"` header badge with per-screen source/mode status).
- Render inline italic (`*...*`) in `MathText` and polish verification note display.
- Optimize contextual panel / drawer space in `TheoryWorkspace`.
- Dependent-question answer linking across sequential exam items (e.g., passing student decomposition from `ch4-trinh-2025-teste-q3b` to `ch4-trinh-2025-teste-q3c` for automatic Chase/dependency-preservation evaluation).
- Full integration: dedicated multi-exam Mock Exam selector & scoring rules, Mistake Notebook filtering, and Roadmap bindings to real Chapter 4 collections.

## Tests & Evidence Executed (Phase 2.3.1)
- `npm run typecheck` -> Exit 0.
- `npm run lint` -> Exit 0 (`ESLint: No issues found`).
- `npm test` -> Exit 0 (`5` files, `50/50` passed: `phase1.test.ts`, `fd-engine.test.ts`, `fd-benchmark.test.ts`, `knowledge-ch4.test.ts`, `question-bank-ch4.test.ts`).
- `npm run build` -> Exit 0 (`dist/` built cleanly).
- Browser smoke test (`vite preview` at `1440×900` on `ch4-trinh-20232-q2`, `ch4-trinh-2025-teste-q2a`, `ch4-trinh-2025-teste-q3b`, `ch4-trinh-2025-teste-q3c`) -> `0` console errors, `0` `.katex-error`; 2 screenshots saved in [docs/screenshots/phase2.3.1/](docs/screenshots/phase2.3.1/).

## Next Task
- Wait for Lead Planner review of **Phase 2.3.1** before starting **Phase 2.4 (Full GK2 Practice, Mock Exam & UI Polish)**.
