# PROGRESS.md — DB Studio Checkpoint

- **Current phase**: Phase 2.1 — Functional Dependency (FD) Engine (Awaiting Lead Planner review)
- **Previous commit**: `7152ce2` (Phase 1.2)

## Completed Tasks (Phase 2.1)
- **Pure TypeScript FD Engine (`src/engine/fd/`)**: Built pure, deterministic, non-mutating modules independent of React/UI/DB/browser APIs:
  - `types.ts`, `parser.ts` (schema-aware unambiguous token & FD parser supporting single-char/multi-char attributes, `→`/`->`, empty sets, and error separation),
  - `closure.ts` (Algorithm 1 closure + trace & closure cardinality ordering with ties),
  - `keys.ts` (`TN/TĐ/TG` classification matching `Co so du lieu C4.pdf` p.21 including unreferenced attributes in `TN`, Algorithm 2 minimal key, and pruned BFS all-candidate-keys),
  - `equivalence.ts` (two-way entailment check `F ≡ G`),
  - `minimalCover.ts` (Algorithm 3 non-redundant cover vs Algorithm 4 minimal cover + 4-condition semantic validator),
  - `projection.ts` (true `F+`-based `Π_S(F)` projection discovering indirect FDs via external attributes),
  - `normalForms.ts` (1NF assumption tracking, derived 2NF partial dependency check over `F+`, 3NF, BCNF, and violation details),
  - `chase.ts` (Algorithm 5 `a_j / b_{ij}` tableau preserving sub-schema order & returning all all-`a` rows + binary theorem),
  - `decomposition.ts` (polynomial dependency preservation check, 3NF synthesis, BCNF decomposition, and general decomposition validator),
  - `grader.ts` & `index.ts` (structured grading contract across all 14 theory question types with trace guard + UI `demoGrader` adapter).
- **UI Adapter Smoke Integration (`src/lib/demoGrader.ts`)**: Routed `attribute_closure`, `candidate_keys`, `minimal_cover`, and `single_choice` through `gradeFdQuestion` + `toDemoGradeResult` while preserving Phase 1 demo labels, saved draft compatibility, and `demo-ch4-chase` synthetic fixture compatibility.
- **Verification**: Verified against `Co so du lieu C4.pdf` algorithm pages, `Database - giữa kì thầy Khang.pdf` pages 4, 5, 8 (test-only fixtures), independent brute-force reference + semantic relational join checker across 40 seeded randomized schemas (`tests/fd-engine-reference.ts`, `tests/fd-engine.test.ts`), and performance benchmarks across 5, 8, 10, 12 (worst-case 64 keys), and 14 attributes (`tests/fd-benchmark.test.ts`).

## Tests Executed
- `npm run typecheck` -> Exit 0.
- `npm run lint` -> Exit 0.
- `npm test` -> Exit 0 (`28/28` passed across `tests/phase1.test.ts`, `tests/fd-engine.test.ts`, and `tests/fd-benchmark.test.ts`).
- `npm run build` -> Exit 0 (`dist/` built cleanly).
- Browser UI smoke test (`http://127.0.0.1:4173`) -> Exit 0 (`0` console errors, `0` page errors, no answer/trace leakage on incorrect attempts, Phase 1 labels preserved).

## Next Task
- Wait for Lead Planner review of **Phase 2.1** before starting **Phase 2.2 (Verified Chapter 4 Question Bank & Knowledge Content)**.
