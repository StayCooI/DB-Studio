# PROGRESS.md — DB Studio Checkpoint

- **Current phase**: Phase 2.1.1 — FD Engine Correctness Patch (Awaiting Lead Planner review)
- **Previous commit**: `ceff589` (Phase 2.1)

## Completed Tasks (Phase 2.1.1)
- **P0 — Fixed Invalid `demo-ch4-chase` Fixture**: Corrected `answer` (`isLossless: false`, `allARowNumbers1Based: []`, fixpoint `chaseTrace`), `hints.level2`, `hints.solution`, and `verification` in [data/questions/phase1-demo.json](data/questions/phase1-demo.json) to match Thuật toán 5 Chase (`Mất mát thông tin`); removed the hardcoded `demo-ch4-chase` branch from [src/lib/demoGrader.ts](src/lib/demoGrader.ts) and updated [tests/phase1.test.ts](tests/phase1.test.ts) to verify the mathematically true answer.
- **P1 — Chase Row Grading Semantics (`none` | `any` | `all`)**: Replaced boolean `requireRowNumbers` with `rowNumberRequirement?: 'none' | 'any' | 'all'` across [docs/SPEC.md](docs/SPEC.md), [src/types/spec.ts](src/types/spec.ts), [src/engine/fd/types.ts](src/engine/fd/types.ts), and [src/engine/fd/grader.ts](src/engine/fd/grader.ts); added duplicate-row (`SYNTAX_ERROR`) and out-of-range row (`INVALID_OPTION`) detection in [src/engine/fd/parser.ts](src/engine/fd/parser.ts) & `grader.ts`.
- **P1 — Binary Lossless Join & Full Projection Empty-LHS Fixes**: Removed premature `intersection.length === 0` short-circuit in `testBinaryLosslessJoin` ([src/engine/fd/chase.ts](src/engine/fd/chase.ts)); updated `validateProjectionAnswer` (`full_closure_non_trivial`) in [src/engine/fd/projection.ts](src/engine/fd/projection.ts) to evaluate empty determinant `∅` when `allowEmptyLhs` is enabled.
- **P1 — Grading Contract & UI Separation**: Removed hardcoded/invented `scoreRatio` on `partial` outcomes without rubric (`lossless_join`, `candidate_keys`); preserved `invalid_input`, `partial`, `manual_review`, `unsupported` distinctly in `toDemoGradeResult`, [src/components/ui/FeedbackAndNav.tsx](src/components/ui/FeedbackAndNav.tsx), and Mistake Notebook filtering so syntax errors never record as knowledge mistakes; fixed `normal_form` feedback when `assumed1NF = false` and added `NON_1NF` parsing.
- **P2 — Computational Resource Limits**: Added `maxChaseTraceCells` (`20_000`) and `maxSearchNodes` (`250_000`) to `FdEngineLimits` so Chase snapshot truncation sets `traceTruncated = true` without corrupting exact mathematical results, and recursive pruning loops enforce node budgets.
- **Independent Verification & UI Screenshots**: Added independent naive string-grid `refChaseAlgorithm5` in [tests/fd-engine-reference.ts](tests/fd-engine-reference.ts) and full Phase 2.1.1 regression suite in [tests/fd-engine.test.ts](tests/fd-engine.test.ts); captured 3 verification screenshots in [docs/screenshots/phase2.1.1/](docs/screenshots/phase2.1.1/).

## Tests Executed
- `npm run typecheck` -> Exit 0.
- `npm run lint` -> Exit 0.
- `npm test` -> Exit 0 (`34/34` passed across `tests/phase1.test.ts`, `tests/fd-engine.test.ts`, `tests/fd-benchmark.test.ts`).
- `npm run build` -> Exit 0 (`dist/` built cleanly).
- Browser smoke test (`http://127.0.0.1:4173`) -> Exit 0 (`0` console errors, `0` page errors; verified corrected Chase fixture, correct feedback, syntax error amber warning without rail `×` or Mistake Notebook entry).

## Next Task
- Wait for Lead Planner review of **Phase 2.1.1** before starting **Phase 2.2 (Verified Chapter 4 Question Bank & Knowledge Content)**.
