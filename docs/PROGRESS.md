# PROGRESS.md — DB Studio Checkpoint

- **Current phase**: Phase 1.2 — Targeted UI/UX Refinement (Ready for Lead Planner approval for Phase 2)
- **Previous commit**: `a76c6fbe02f965623a12e505a8d85ca656103647` (Phase 1)

## Completed Tasks (Phase 1.2)
- **Responsive Workspace (`1024px` / `1280px`)**: Auto-collapsed sidebar to `52px` icon rail at `<= 1280px` with `aria-label` + tooltips while keeping manual expand/collapse persisted (`sidebarPref` in IndexedDB).
- **Roadmap**: Updated default exam dates (`09/12/2026`, `16/12/2026`, `01/01/2027` without overwriting user-saved dates), replaced repetitive 3-card countdown with a compact timeline strip, made Today's Task the primary focal block, and segmented the 30-day grid into 3 phases with clean day-number + status chips (no truncated text).
- **Theory Workspace**: Removed verbatim prompt/data repetition, condensed demo grading banner to a compact inline indicator, highlighted the answer block with sticky bottom action controls, and added non-color-only status icons (`✓` / `×` / bookmark) on the question rail.
- **Contextual Knowledge Panel**: Switched to a non-modal docked side panel on wide desktop (`>= 1180px`) so users can read theory while editing answers, keeping modal `Drawer` + `Escape` on smaller screens.
- **Algorithm 5 (Chase) Table**: Added 8-attribute / 4-relation demo fixture, sticky `Quan hệ` column during horizontal scroll, wide `Mở rộng bảng` dialog, proper `a_j` / `b_ij` subscripts, and neutral conclusion placeholder.
- **Mobile Theory Workspace**: Added 3-tab quick switcher (`Đề bài` | `Trả lời` | `Gợi ý`) at `<= 960px` preserving all draft/hint state.
- **Verification**: Re-ran typecheck, lint, unit tests, production build, and browser checks across `1440×900`, `1280×800`, `1024×768`, `390×844` + `@media print`; saved 6 screenshots in [docs/screenshots/phase1.2/](docs/screenshots/phase1.2/).

## Tests Executed
- `npm run typecheck` -> Exit 0.
- `npm run lint` -> Exit 0.
- `npm test` -> Exit 0 (`5/5` passed in [tests/phase1.test.ts](tests/phase1.test.ts)).
- `npm run build` -> Exit 0 (`dist/` built in 1.40s).
- Browser CDP verification (`verify_phase1_2.mjs`) -> Exit 0 (`0` console errors, `0` page errors, `0` page overflow across all 4 viewports, `@media print` verified).

## Next Task
- Wait for Lead Planner approval to begin **Phase 2: Midterm 2 MVP (Chapter 4 FD Engine + Verified Question Bank)**.
