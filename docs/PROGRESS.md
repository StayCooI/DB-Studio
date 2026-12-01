# PROGRESS.md — DB Studio Checkpoint

- **Current phase**: Phase 1 — UI Foundation & Visual Quality Gate (Ready for Product Owner & Lead Planner review)
- **Commit hash**: `Pending local commit`

## Completed Tasks
- Initialized Vite + React 19 + TypeScript project (`package.json`, `tsconfig.json`, `vite.config.ts`, `eslint.config.js`, `index.html`), keeping clean module separation (`src/types/`, `src/styles/`, `src/storage/`, `src/lib/`, `src/components/`, `src/features/`, `data/`).
- Installed minimal Phase 1 runtime dependencies (`react`, `react-dom`, `lucide-react`, `katex`, `dexie`, `@fontsource/be-vietnam-pro`, `@fontsource/lora`, `@fontsource/jetbrains-mono`) with local self-hosted `.woff2` fonts (full Vietnamese glyphs, zero CDN dependency).
- Implemented centralized **Ivory Studio** & **Obsidian Lab** CSS tokens (`src/styles/tokens.css`), editorial typography baseline (`src/styles/base.css`), `@media print` A4 rules (`src/styles/print.css`), and reusable UI primitives (`Button`, `FormControls`, `Tabs`, `Overlay` Dialog/Drawer, `FeedbackAndNav`, `ResizablePanels`, `MathText`).
- Built App Shell (`AppShell.tsx`) with collapsible sidebar, Focus Mode on workspaces, keyboard navigation, responsive mobile drawer, and persistent light/dark theme toggle.
- Built all 8 screens with IndexedDB (`Dexie`) persistence and separated `schemaVersion: 1` demo fixtures (`data/questions/phase1-demo.json`, `data/knowledge/phase1-demo.json`, `data/sql/phase1-demo.json`, `src/data/roadmapDemo.ts`):
  - **Roadmap** (`/`): 3 dynamic exam countdowns with editable dates, 30-day progress bar & interactive grid, today's focus task, continue button.
  - **Theory Workspace** (`/practice`): 64px question rail, resizable 45/55 split pane, KaTeX rendering, 5 interactive UI patterns (`attribute_closure`, `candidate_keys`, `minimal_cover`, `lossless_join` interactive $a_j / b_{ij}$ table, `single_choice`), persistent scratchpad & bookmarks, sequential 3-level **Progressive Hints**, and Escape-closable **Knowledge Drawer**.
  - **SQL Lab** (`/sql`): Schema Explorer with PK/FK & sample rows, labeled SQL Editor Placeholder, local `.sql` file upload, execution/expected/rubric tabs, and explicit Phase 1 ungraded status (`Chưa kết nối MySQL`).
  - **Knowledge Library**, **Mock Exam** (timer, answer tracking, hints hidden), **Mistake Notebook** (auto-reads flagged/incorrect IndexedDB drafts), **Cheat Sheet A4** (1/2 columns + `@media print`), and **Settings** (theme, exam dates, reset dialog).
- Verified Visual & Functional Quality Gates in headless Google Chrome across `1440×900`, `1280×800`, `1024×768`, and `390×844` mobile, saving 11 screenshots under `docs/screenshots/phase1/`.
- Updated `.gitignore` to exclude `materials/`, `_extracted/`, `.serena/`, `secrets/`, `node_modules/`, and `dist/`.

## Current Decisions
- Single Vite + React + TypeScript project at workspace root for Phase 1; backend (`server/` / Fastify + `mysql2`) will be added cleanly in Phase 3 without refactoring frontend modules.
- Phase 1 uses fixture-only demo grading (`src/lib/demoGrader.ts`) explicitly labeled in UI; full FD Engine arrives in Phase 2 and Monaco + MySQL 8.4 runner arrive in Phase 3.

## Blockers & Risks
- Carried forward from Phase 0 for future phases: scanned PDF OCR/visual extraction (`B1`), native MySQL 8.4 setup over missing Docker (`B2`), T-SQL → MySQL 8.4 normalization (`B3`), and copyright guard (`B5`).

## Relevant Files
- [src/App.tsx](src/App.tsx)
- [src/styles/tokens.css](src/styles/tokens.css)
- [src/styles/layout.css](src/styles/layout.css)
- [src/storage/db.ts](src/storage/db.ts)
- [src/features/roadmap/RoadmapScreen.tsx](src/features/roadmap/RoadmapScreen.tsx)
- [src/features/practice/TheoryWorkspace.tsx](src/features/practice/TheoryWorkspace.tsx)
- [src/features/practice/KnowledgeDrawer.tsx](src/features/practice/KnowledgeDrawer.tsx)
- [src/features/sql/SqlWorkspace.tsx](src/features/sql/SqlWorkspace.tsx)
- [data/questions/phase1-demo.json](data/questions/phase1-demo.json)
- [tests/phase1.test.ts](tests/phase1.test.ts)
- [docs/screenshots/phase1/](docs/screenshots/phase1/)

## Tests Executed
- `npm run typecheck` (`tsc -b --noEmit`) -> Exit 0.
- `npm run lint` (`eslint .`) -> Exit 0.
- `npm test` (`vitest run`) -> Exit 0 (`5/5` passed in `tests/phase1.test.ts`).
- `npm run build` (`tsc -b && vite build`) -> Exit 0 (`dist/` built in 1.35s with local fonts + KaTeX).
- Browser CDP smoke & visual gate (`verify_browser.mjs` on Vite preview `http://127.0.0.1:4173`) -> Exit 0 (`0` console errors, `0` page errors, `0` horizontal overflow across `1440×900`, `1280×800`, `1024×768`, `390×844`; verified local font loading, date countdown recalculation, split resize, drawer Escape without input loss, sequential hints, reload IndexedDB persistence, print media layout).

## Next Task
- Wait for Product Owner & Lead Planner (GPT) review of Phase 1 UI & screenshots, then proceed to **Phase 2: Midterm 2 MVP (Chapter 4 FD Engine + Verified Question Bank)**.
