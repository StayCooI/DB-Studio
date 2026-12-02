# PROGRESS.md — DB Studio Checkpoint

- **Current phase**: Phase 2.2 — Chapter 4 Knowledge Library (Completed, awaiting Lead Planner review)
- **Previous commit**: `943bf58` (Phase 2.1.1)

## Completed Tasks (Phase 2.2)
- **Data Contract & Modular Chapter 4 Repository**: Extended `SPEC-06` in [docs/SPEC.md](docs/SPEC.md) and `KnowledgeArticle` / `KnowledgeChapterIndex` in [src/types/spec.ts](src/types/spec.ts); replaced the Phase 1 placeholder (`data/knowledge/phase1-demo.json`) with 19 verified Vietnamese lessons + `index.json` under [data/knowledge/ch4/](data/knowledge/ch4/index.json) and static loader [src/data/knowledgeLibrary.ts](src/data/knowledgeLibrary.ts). Preserved stable IDs (`k-ch4-closure`, `k-ch4-keys`, `k-ch4-minimal-cover`, `k-ch4-chase`, `k-ch4-nf`).
- **Source Grounding & Discrepancy Logging**: Mapped all 19 topics across `Co so du lieu C4.pdf` (55p), `08_Normalization.pdf` (29p), `07_Functional_Dependency.pdf`, and Khang GK2 exam scope (`Database - giữa kì thầy Khang.pdf` pages 4, 5, 8) with explicit separation between course slides (`slide_course`), exam scope (`exam_scope`), and supplementary BCNF/BCNF-decomposition theory (`supplementary`). Documented the `Co so du lieu C4.pdf` p. 36 Chase discrepancy (both Row 1 and Row 3 become all-`a`, whereas the slide conclusion text only mentions Row 3).
- **UI & Interactive Integration**: Upgraded [KnowledgeLibraryScreen.tsx](src/features/library/KnowledgeLibraryScreen.tsx) with accented/unaccented Vietnamese search, priority filter pills, 4-group sidebar navigation, long-lesson Table of Contents, KaTeX & Chase tables, source/verification badges, prerequisite/related links, and back-to-practice navigation in [App.tsx](src/App.tsx); added focused FD Engine interactive demos (`closure`, `candidate_keys`, `minimal_cover`, `chase`) in [KnowledgeInteractivePanel.tsx](src/features/library/KnowledgeInteractivePanel.tsx); switched [KnowledgeDrawer.tsx](src/features/practice/KnowledgeDrawer.tsx) to concise `quickRevision` without leaking question solutions or rendering in Mock Exam mode; upgraded [MathText.tsx](src/components/ui/MathText.tsx) to support `**bold**` spans wrapping `$math$`/`code` and added mobile-safe KaTeX scroll wrapping in [layout.css](src/styles/layout.css).
- **Integrity & Mathematical Verification**: Added [tests/knowledge-ch4.test.ts](tests/knowledge-ch4.test.ts) validating schema, IDs, cross-links, source pages, absence of placeholders, KaTeX rendering, Vietnamese accented/unaccented search, and FD Engine verification of computational examples; updated [tests/phase1.test.ts](tests/phase1.test.ts).
- **Browser & Viewport Evidence**: Verified `vite preview` (`dist/`) on Desktop `1440×900`, Laptop `1024×768`, and Mobile `390×844` across Ivory Light and Obsidian Dark modes (`0` console errors, `0` KaTeX errors, `0` horizontal page overflow); saved 8 screenshots in [docs/screenshots/phase2.2/](docs/screenshots/phase2.2/).

## Tests Executed
- `npm run typecheck` -> Exit 0.
- `npm run lint` -> Exit 0.
- `npm test` -> Exit 0 (`4` files, `38/38` passed: `phase1.test.ts`, `fd-engine.test.ts`, `fd-benchmark.test.ts`, `knowledge-ch4.test.ts`).
- `npm run build` -> Exit 0 (`dist/` built cleanly).
- Browser verification (`1440×900`, `1024×768`, `390×844`, Ivory & Obsidian) -> Exit 0 (`0` console errors, `0` `.katex-error`, no horizontal overflow).

## Next Task
- Wait for Lead Planner review of **Phase 2.2** before starting **Phase 2.3 (Verified Chapter 4 Question Bank & Mock Exam)**.
