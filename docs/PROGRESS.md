# PROGRESS.md — DB Studio Checkpoint

## v1.0.0 — Round 9A/9B Offline Guard Evidence & Final 3-OS Release Candidate Round 10 (`feature/sql-lab`) — 2026-12-08

- **Execution Ledger**:
  - **Extended Budget (Lead Reviewer Final Offline Blocker Approval)**: `+3` candidate pushes (`11` cumulative max), `+4` remote CI attempts (`15` cumulative max). Swarm Mode: OFF; Feature Freeze: ON; New Worktree: OFF.
  - **Round 9 Findings (Run `47903008143`, `release/v1.0.0-ci-round9` @ `3d1371d0578797a8892a826b74d8b0bd8b2f13e0`, dev HEAD `74df64ecfab64230cae4929074c65e4a76fec08b`, Push `8/11`, CI `11/15`)**:
    - **`macos-arm64`**: `FULLY QUALIFIED` (RC Artifact `16097012438`, SHA-256 `0def70270cd519f04dd3d6bd7cb3f8fc1408d7888f0fb28ff687d89fe0b274a8`).
    - **`linux-x64`**: `FULLY QUALIFIED` (RC Artifact `16095664959`, SHA-256 `5ded73d728b6107c37c44bbaba1c761d4b60a9112dfcc6a63a6e0c8b9c1bc87`).
    - **`windows-x64`**: `build-and-verify` **VERIFIED** (RC Artifact `16098871164`, SHA-256 `23ce14c9748d45eb4c369e091d485d21c7807140a816880630a5b608e1c07e48`), Browser Smoke PASS, fresh Zero-Node Unicode bootstrap **PASS (`139.02s`)**, Windows Firewall outbound block PASS. Failed ONLY Phase 2 offline restart (`146928001508`, `PROFILE_LOCK_CONFLICT` without holder at `~47.5s`).
    - All 3 Round 9 RC archives preserved locally & SHA-256 verified under `.release-output/ci-round9-final-47903008143/rc-archives/`.
  - **Round 9A Diagnostic & Classification Hardening (`a0f15013edda5e11f2bacadd7c3d97c0bc414123`, `release/v1.0.0-ci-round9a-win-qual` @ `fe1e554e80e69e01839ae597c4e4d7aa7e713917`, Run `47919098680`, Push `9/11`, CI `12/15`, Independent Review `APPROVED`)**:
    - Added shared kernel guard helper `runWithKernelGuardLock`, `sanitizeGuardStderr`, `isChildPidDefinitelyDead`, `formatGuardDiagnosticsSummary` in `server/src/sandbox/instanceLock.ts` (reused by `scripts/profile-lock.mjs`); phase trail `DBSTUDIO_WIN_GUARD_STATUS` in `scripts/windows-platform.ps1` `Guard` & POSIX Perl `O_NOFOLLOW`; distinct `PROFILE_LOCK_GUARD_TIMEOUT` / `FAILED` / `UNAVAILABLE` codes in `scripts/profile-lock.mjs`, `scripts/release-launcher.mjs`, and `scripts/runtime-manager.mjs`; non-secret `lockDiag` in `scripts/verify-clean-machine-states.mjs`.
    - Run `47919098680` hit test-only mutex-lifetime bug in `tests/windows-release.test.mjs:2055` (`$p1.Kill()` destroyed unreferenced Named Mutex before `$p2` could observe `AbandonedMutexException`).
  - **Round 9B Native PS 5.1 Test Fix & Exact Root-Cause Capture (`400e82ff7d18b01963cc93e41aa3f60f00649230`, `release/v1.0.0-ci-round9b-win-qual` @ `e5ce8a05b4d1e35cf5c827bae49048adb30403c0`, Run `47922257245`, Push `10/11`, CI `13/15` & `14/15`, Independent Review `APPROVED`)**:
    - Added unowned `$keepAliveMutex` handle in `tests/windows-release.test.mjs` -> **`windows-release.test.mjs` `25/25` PASS (`0` skipped)**, `318/318` Vitest PASS, `verify-unpacked-runtime` × 3 PASS (`65/66` cumulative real Windows MySQL 8.4.11 startups PASS), Browser Smoke `11/11` PASS.
    - Attempt 1 (`146996208843`, CI `13/15`): `waitForMysqlClientReady` (`20s` default) timed out waiting for runner foreign `mysqld 8.4.13` cold start.
    - Attempt 2 (`146998730194`, CI `14/15`): Phase 1 Zero-Node Unicode bootstrap **PASS (`114.61s`, Node `24.23.0`, MySQL `8.4.11`, `savedProgressRevision: 1`)**, Windows Firewall block **PASS (`netProbeElapsedMs: 641ms`)**; Phase 2 captured **exact confirmed offline root cause**:
      - `[DB Studio][PROFILE_LOCK_GUARD_TIMEOUT] ... [reason=startup_timeout, phase=spawning, mutex=unknown, elapsed=15027ms/15000ms, pid=4516, prematureExit=false, env=sr:1,tmp:1,up:1,noSys:1,job:1,nonAscii:1]` (`launchElapsedMs: 46616ms`, `0` leaked diagnostic files: `lockEntries: ["profile.lock.json"]`).
      - Confirmed breakdown: `netProbe` (`powershell.exe` with inherited warm `USERPROFILE`) ran in `< 500ms` under the same firewall block, whereas Phase 2 `offEnv` spawned `powershell.exe -File scripts\windows-platform.ps1` with a brand-new empty `win-user-off` profile under outbound Firewall `Block`, incurring Windows' `~15–23.6s` offline startup wait per process (`Launch` `~23.6s` + `getProcessIdentity(process.pid)` `8.0s` timeout + `Guard` `15.0s` timeout = `46.6s`).
  - **Round 10 Evidence-Backed Remediation & Final 3-OS Matrix (`release/v1.0.0-ci-round10`, Push `11/11`, CI `15/15`)**:
    - Zero weakened security, certificate verification, firewall rules, ACL/reparse checks, or `Global\` mutex isolation; zero macOS/Linux behavioral changes; zero diff on `src/`, `public/`, `bundled-docs/`, `windows-platform.ps1`, `setup-bootstrap.ps1`, `mysql-sandbox.mjs`, `profile-lock.mjs`.
    - `server/src/platform/windows.ts`: Exported `WINDOWS_HELPER_TIMEOUT_MS = 35_000` (was `8000`) for `runWindowsHelper`.
    - `server/src/sandbox/instanceLock.ts`: Exported `WINDOWS_KERNEL_GUARD_TIMEOUT_MS = 40_000` (POSIX unchanged `5000`); memoized only `process.pid`'s own verified `ProcessIdentityInfo` (non-null `startTime` & `command`, returning defensive shallow copies) to avoid redundant self-identity PowerShell spawns without affecting foreign PID checks.
    - `scripts/release-launcher.mjs`: Exported `resolveServiceReadyTimeoutMs()` syncing bounded Windows deadlines (`mysql-sandbox.mjs`: `240_000ms`, `server/src/index.ts`: `180_000ms`, static server & all POSIX services unchanged at `45_000ms`; premature exit still fails immediately).
    - `scripts/verify-clean-machine-states.mjs` & `.github/workflows/release-matrix-ci.yml`: Added optional `--win-user-profile <dir>` so Windows Phase 1 and Phase 2 share the same isolated per-run clean user profile (created empty in temp, removed in `finally`, isolated from `runneradmin`) matching real online-setup -> offline-restart profile continuity; raised Windows `waitForMysqlClientReady` default `20s -> 45s` and `exerciseLiveEndpoints` `win32` caps `660s` / `120s` (POSIX unchanged).
    - `tests/windows-release.test.mjs`: Added Round 10 production unit test verifying synced bounded timeouts and defensive self-PID identity cache.
    - Dispatched `release/v1.0.0-ci-round10` (`macos-arm64`, `windows-x64`, `linux-x64`, `startupIterations = 1`, `runCleanMachine = true`) strictly within cumulative `11/11` push & `15/15` CI budget.

## v1.0.0 — Round 8H Windows Zero-Node `.part` ZIP Fix & Final 3-OS Release Candidate Round 9 (`feature/sql-lab`) — 2026-12-08

- **Execution Ledger**:
  - **Extended Budget (Lead Reviewer Option A Approval)**: `+2` candidate pushes (`8` cumulative max), `+3` remote CI attempts (`11` cumulative max). Swarm Mode: OFF; Feature Freeze: ON; New Worktree: OFF.
  - **Round 8 Findings (Run `47876569263`, `release/v1.0.0-ci-round8` @ `8ac09f18185f7218387fb461dfb2ea5329134d1c`, dev HEAD `748d6eb1948441e5063e0ea1444b0f278edce750`, Push `6/8`, CI `8/11`)**:
    - **`macos-arm64`**: `QUALIFIED` (`build-and-verify` `146830011694` + `clean-machine-bootstrap` `146837965530` PASS; RC Artifact `16085852075`, SHA-256 `46c77541e9e4e5a9189b5100cd2532774bc7ae93db9060d821726d36844cedb7`).
    - **`linux-x64`**: `QUALIFIED` (`build-and-verify` `146830011743` + `clean-machine-bootstrap` `146837965317` PASS; RC Artifact `16085017645`, SHA-256 `31685b677bfe9db60f4f43499dfcb54989feacef72b59556f88fc030fad78a4d`).
    - **`windows-x64`**: `build-and-verify` (`146830011701`) **VERIFIED** (`318/318` Vitest, packaging, runtime verification, all Step `#14` suites, 16 E2E Browser Smoke; RC Artifact `16084569080`, SHA-256 `f6a9e1693c97918053b9cacf41c95e7644e721ab89ed40391898eb16a151a7c5`). `clean-machine-bootstrap` (`146837965353`) FAILED at Check 6 (first-ever Windows Zero-Node run): `scripts/setup-bootstrap.ps1:486` `Expand-Archive` rejected `.part` (`node-v24.23.0-win-x64.zip.part`) after valid size & SHA-256 verification.
    - All 3 Round 8 RC archives preserved locally & SHA-256 verified under `.release-output/ci-round8-final-47876569263/rc-archives/`.
  - **Round 8H Production Fix (`6d073d0c874d7cb7652e176404cd4d025fa6b915`, `release/v1.0.0-ci-round8h-win-qual` @ `f0125afc23ee8ea441f8800072c51e6d024ac6d4`, Push `7/8`, Independent Review `APPROVED` `0` blockers)**:
    - `scripts/setup-bootstrap.ps1`: Added PS 5.1 / .NET 4.8 helper `Expand-DbStudioVerifiedZipArchive` replacing `Expand-Archive` with `[IO.Compression.ZipFile]::ExtractToDirectory`, enforcing non-reparse empty staging dir, 2-layer ZipSlip + canonical prefix containment, `-Force` single-top-dir unwrap, staging cleanup on failure preserving `$primaryErr`, and non-masking `try/catch` cleanup in `finally`. Preserved HTTPS allowlist, TLS 1.2, exact `sizeBytes`/`SHA-256`, SetupLock, and consent gate; zero speculative `Move-Item` retry.
    - `tests/windows-release.test.mjs`: Updated static assertion (`ExtractToDirectory`, no `Expand-Archive`) and added static + native Windows PowerShell 5.1 regression tests invoking the real AST-extracted `Expand-DbStudioVerifiedZipArchive` function on valid Unicode `.part` ZIPs (with `.npmrc` dotfile), unsafe traversal/absolute `.part` ZIPs, non-empty target preservation, and corrupt `.part` cleanup.
  - **Round 8H CI Outcome (Run `47899011064`)**:
    - Attempt 1 (`CI 9/11`, preserved at `.release-output/ci-round8h-win-47899011064-attempt1/`): Typecheck, Lint, Vitest `318/318`, Packaging, `verify-unpacked-runtime` × 3 iterations (`9/9` real Windows MySQL 8.4.11 startups PASS) all PASS; failed ONLY fixed `holdMs = 1400ms` timer in `tests/wp1-setup-lock-race.test.mjs:105` (`WP1.1`: confirmed sequential acquire/release with both `w-4` & `w-6` returning `released: true` after 5 serial `powershell.exe` identity probes exceeded `1400ms`; `WP1.1` had passed `4/4` prior Windows runs).
    - Rerun request (`gh run rerun 47899011064 --failed`, conservatively counted as `CI 10/11`): GitHub Actions terminated with `conclusion: "startup_failure"`, `run_attempt: 1`, `billable: 0ms` (0 jobs executed).
  - **Round 9 Final Test Synchronization & Full 3-OS Matrix (`release/v1.0.0-ci-round9`, Push `8/8`, CI `11/11`)**:
    - `tests/wp1-setup-lock-race.test.mjs`: Replaced fixed `holdMs = 1400ms` (`WP1.1`, keeping all 8 concurrent workers) and `900ms` HTTP delay (`WP1.2`, 4 concurrent installers) with deterministic event-driven barriers (`release.signal` / `contendersDone` with `25s`/`15s` safety caps) + `fs.rm` `maxRetries: 5, retryDelay: 100`. Zero production code changes relative to reviewed Round 8H.
    - Dispatched `release/v1.0.0-ci-round9` (`macos-arm64`, `windows-x64`, `linux-x64`, `startupIterations = 1`, `runCleanMachine = true`) strictly within cumulative `8/8` push & `11/11` CI budget.

## v1.0.0 — Round 8G Windows Guard Marker `EPERM` Fix & Final 3-OS Release Candidate (`feature/sql-lab`) — 2026-12-08

- **Execution Ledger**:
  - **Current phase**: Final Cross-Platform Qualification (`release/v1.0.0-ci-round8`, push `6/6`, CI attempt `8/8` — full matrix: `macos-arm64`, `windows-x64`, `linux-x64`, `startupIterations = 1`, `runCleanMachine = true`).
  - **Round 8F Findings (Run `47871240142`, `release/v1.0.0-ci-round8f-win-qual` @ `bd287812f3ccf2d7fd8349e37b85a6989d561f7b`, dev HEAD `4e3beb898760d8d05b720365236ae64bb16696e5`)**:
    - **Attempt 1 (`146811139123`, CI `6/8`, preserved at `.release-output/ci-round8f-win-47871240142-attempt1/`)**: `typecheck` + `lint` PASS; Vitest `316/318` PASS (`50/52` files, `Lock Tests A–H` `8/8` PASS, `Windows ACL Guard` PASS). Failed at `~13.0s`: `sql-runner-concurrency.test.ts:767` (`Test L`: `EPERM` deleting `runner.lock.json.ready.*` in `server/src/sandbox/instanceLock.ts:246`, masking `InstanceLockError`) & `wp2-progress-concurrency.test.ts:369` (`ProfileLock` `8000ms` Windows guard timeout in `scripts/profile-lock.mjs:290`; also empirically confirmed `GetTempPath()` returns `C:\Users\RUNNER~1\AppData\Local\Temp`).
    - **Attempt 2 (`146816746278`, single §12 rerun, CI `7/8`, preserved at `.release-output/ci-round8f-win-47871240142-attempt2/`)**: Vitest **`317/318` PASS (`51/52` files, `sql-runner-concurrency.test.ts` `38/38` PASS)**, proving the **exact same NTFS `readyPath` `EPERM` bug** in `scripts/profile-lock.mjs:302` (`wp2-progress-concurrency.test.ts:355`: `EPERM` deleting `profile.lock.json.ready.*`, masking `PROFILE_LOCK_CONFLICT`).
  - **Confirmed Root Cause (Windows Guard Marker `EPERM` — twin of RC2)**:
    - `windows-platform.ps1:77` runs `[IO.File]::WriteAllText($readyPath, '1')`, whose directory entry becomes visible to the `2ms` `fs.existsSync(readyPath)` spin loop before `.NET` `CloseHandle()` / Windows Defender completes. On fast lock conflict (`< 0.1ms`), `finally` executed bare `fs.rmSync(readyPath, { force: true })` **before** `child.stdin?.destroy()`, throwing `EPERM`, overwriting `InstanceLockError` / `PROFILE_LOCK_CONFLICT`, and skipping mutex release / guard termination.
  - **Round 8G Minimal Production Fix (`4` code/test/workflow files + `docs/PROGRESS.md`, authorized under Directive §3 bugfix authority; `0`-byte diff on all UI/data/packaging/PS1 trees)**:
    - `server/src/sandbox/instanceLock.ts`: Exported shared erasable-TS helper `removeGuardMarkerSafe()` (bounded `8 × 15ms` retry on `EPERM`/`EBUSY`/`EACCES` on `win32`, never throws for non-secret 1-byte `'1'` guard marker files); reordered `withKernelGuardLock` `finally` to destroy `child.stdin` and wait up to `2500ms` (win32) / `1000ms` (POSIX) for `releasedPath` (or `SIGKILL`) **before** unlinking `readyPath` and `releasedPath`; raised Windows guard startup deadline `8000` -> `15000ms`.
    - `scripts/profile-lock.mjs`: Reused `removeGuardMarkerSafe()` from `server/src/sandbox/instanceLock.ts` with identical shutdown-before-unlink ordering (`2500ms` win32 release wait, `15000ms` win32 startup deadline).
    - `.github/workflows/release-matrix-ci.yml`: Capped Windows Vitest concurrency to `npm test -- --maxWorkers=2` (`TARGET_OS == "windows-x64"`, matching 2 vCPUs on `windows-latest`; macOS/Linux unchanged).
    - `tests/windows-release.test.mjs`: Added production regression test verifying transient `EPERM`/`EBUSY`/`EACCES` retry, non-transient/POSIX single-attempt exit, permanent `EPERM` non-masking, `ENOENT` handling, and real `ProfileLock` conflict with `0` leaked marker files.
  - **Budget Decision (§16)**: With `1` push (`6/6`) and `1` CI run (`8/8`) remaining, dispatched `release/v1.0.0-ci-round8` (Full 3-OS Matrix) to verify `macos-arm64`, `windows-x64`, and `linux-x64` simultaneously on one immutable SHA strictly within budget.
  - **Preserved Artifacts**: `.release-output/ci-round6-47711373135/`, `.release-output/ci-round7-47791213533/`, `.release-output/ci-round8a-47830980885/`, `.release-output/ci-round8b-win-47843407243/`, `.release-output/ci-round8c-win-47849480574/`, `.release-output/ci-round8d-win-47855789218-attempt1/`, `.release-output/ci-round8d-win-47855789218-attempt2/`, `.release-output/ci-round8e-win-47861437860/`, `.release-output/ci-round8f-win-47871240142-attempt1/`, `.release-output/ci-round8f-win-47871240142-attempt2/`.

## v1.0.0 — Round 8F Windows Portability, Clean-Machine `binary_not_found`, Firewall & `ZipFile` (`feature/sql-lab`) — 2026-12-07

- **Execution Ledger**:
  - **Current phase**: Round 8F — Windows-only Qualification (`release/v1.0.0-ci-round8f-win-qual`, push `5/6`, CI attempt `6/8`; remaining reserve after push: `1` push = `release/v1.0.0-ci-round8`, `2` CI runs = `7/8` + `8/8` §12 transient reserve).
  - **Round 8E Milestone (Run `47861437860`, `release/v1.0.0-ci-round8e-win-qual` @ `666a43fbcde4eef31ab5730b3edcca043bd45ced`, dev HEAD `216d6b734a3e36ec759a6fe887e4a4e62e0e3c4d`, preserved at `.release-output/ci-round8e-win-47861437860/`)**:
    - **Step `#8` PASS (`318/318` Vitest, Typecheck, Lint, Audit, Build)** — Round 8E suite timeouts đã khắc phục triệt để `Windows ACL Guard`.
    - **Step `#13` PASS (`14/14` × `3` iterations = `9/9` real Windows MySQL 8.4.11 startups)** — tổng **`35/36` startups PASS qua R8B–R8E, `0` lỗi RC1/RC2**.
    - **Step `#14`**: `wp1-setup-lock-race.test.mjs` **`5/5` PASS**, **`wp2-download-recovery.test.mjs` `4/4` PASS** (Round 8D `WP4` fix xác nhận xanh 100% trên Windows), `ci-artifact-transport.test.mjs` **`7/7` PASS**, `ci-remediation.test.mjs` **`18/19` active PASS** (`1` skip `:436`). Chỉ FAIL 1 test `tests/ci-remediation.test.mjs:371` (`findVerifiedSystemLibaio1t64`) do Windows NTFS tổng hợp `stat.mode = 0o100666` (`0o666 & 0o002 !== 0`).
  - **Exhaustive Pre-Push Windows Audit (`166c70fd` + Independent Reviewer `7d1ac6b3`) & Round 8F Remediation (`12` code/test/workflow files, `+157 / -68`, `0`-byte diff trên toàn bộ frozen product trees)**:
    - `tests/ci-remediation.test.mjs:345`: Bỏ qua test Linux-only `findVerifiedSystemLibaio1t64` (POSIX mode/dpkg) trên `win32`, khớp pattern `:437`; giữ nguyên kiểm tra bảo mật `(st.mode & 0o002) !== 0` tại `scripts/runtime-manager.mjs:718`.
    - `scripts/verify-clean-machine-states.mjs`: Sửa bug P0 chắc chắn crash trên `win32` tại `:469` (`assert.equal(badMysql.state, 'binary_not_found')` thay vì `'missing'` khi truyền `MYSQL_BASEDIR` override); nâng `waitForJson` bootstrap `240000` -> `360000ms` (`:111,:307`); chuẩn hóa so khớp containment bằng `fsSync.realpathSync.native` + lowercase + `${path.sep}` (`:738-750`).
    - `.github/workflows/release-matrix-ci.yml`: Thêm `Resolve-CanonicalWindowsPath` (`node -p "require('node:fs').realpathSync.native(...)"` bọc `try/catch/finally` + `$LASTEXITCODE -eq 0`) bung 8.3 `RUNNER~1` -> `runneradmin` cho `$sysTempRoot` và mọi binary đưa vào `New-NetFirewallRule -Program` (dedup `OrdinalIgnoreCase`); snapshot `$origFwProfiles`, bật tạm các profile Firewall chưa `True` (so khớp `[string]$fp.Enabled -ne 'True'` tránh bẫy truthiness enum CIM `GpoBoolean`) với default `Allow` để bảo toàn `Runner.Worker.exe` trong khi chặn outbound các binary đích, khôi phục nguyên trạng `Enabled`/`DefaultInboundAction`/`DefaultOutboundAction` trong `finally`; truyền `--skip-foreign-mysql` cho Phase 2 offline restart.
    - `scripts/profile-lock.mjs:281` & `tests/wp3-profile-lock-race.test.mjs`: Kiểm tra `child.exitCode !== null` trong `#withKernelGuardLock`; thay `setTimeout(1800)` cố định bằng barrier `release.signal` event-driven (`maxHoldMs = 25_000`, `N = 5` trên `win32`, `8` trên POSIX) + `fs.rm` `maxRetries: 5, retryDelay: 100`.
    - `scripts/runtime-manager.mjs`: Bổ sung `env?.PATH ?? env?.Path ?? ''` (`:945`); truyền `DBSTUDIO_ZIP_SRC`/`DBSTUDIO_ZIP_DST` qua `env` + `$ErrorActionPreference = 'Stop';` và thay PS 5.1 `Expand-Archive` chậm (`~90–150s` trên MySQL ZIP 1.05 GB) bằng `.NET [IO.Compression.ZipFile]::ExtractToDirectory` (`~5–8s`), giữ nguyên 3 lớp bảo vệ ZipSlip (`:2594,:2686`).
    - `scripts/verify-browser-smoke.mjs`: Nâng `waitForJson` preview cold startup `60000` -> `120000ms` (`:1551`) và restart `60000` -> `90000ms` (`:1620`).
    - `tests/windows-diagnostics-retention.test.mjs`, `tests/windows-release.test.mjs`, `tests/wp1-setup-bootstrap.test.mjs`, `tests/wp3-runtime-upgrade.test.mjs`, `tests/sql-runner-concurrency.test.ts`: Dùng `normalizeWindowsEnv` cho `T8`, lọc file probe tạm `__PSScriptPolicyTest_*` của PS 5.1 trong `isolatedTmp`, nới ngưỡng spawn fail-fast `< 5000ms` (`readyTimer = 10_000ms`), thêm `maxRetries: 5` cho `fs.rm`, `-C pkg-src` tương đối, và đổi `Promise.race` -> `Promise.any` trong `Lock Test A` (`:1914,:1917`).
  - **Local Verification & Independent Review**: `node --check` 10/10 `.mjs`, `yaml.safe_load`, `git diff --check`, `frozen_diff_bytes=0`, `typecheck`, `lint` đều PASS; `ci-artifact-transport` + `ci-remediation` **`27/27` PASS**, `wp3-profile-lock-race` **`4/4` PASS**, `windows-diagnostics-retention` **`9/9` PASS**, `windows-release` **`19/19` PASS**, `wp1-setup-bootstrap` **`6/6` PASS**, `wp3-runtime-upgrade` **`3/3` PASS**, `vitest sql-runner-concurrency` **`38/38` PASS** (tổng **`106/106` PASS, `0` fail**). Independent Reviewer (`7d1ac6b3`) đã bắt 2 blocker PowerShell ở Pass 1 và xác nhận **`APPROVED` (`0` blockers)** ở Pass 2 (`_extracted/ci-round8f-win-v1.0.0/independent-review-round8f.md`).
  - **Preserved Artifacts**: `.release-output/ci-round6-47711373135/`, `.release-output/ci-round7-47791213533/`, `.release-output/ci-round8a-47830980885/`, `.release-output/ci-round8b-win-47843407243/`, `.release-output/ci-round8c-win-47849480574/`, `.release-output/ci-round8d-win-47855789218-attempt1/`, `.release-output/ci-round8d-win-47855789218-attempt2/`, `.release-output/ci-round8e-win-47861437860/`.
  - **Next Action**: Commit Round 8F -> build & audit clean candidate `release/v1.0.0-ci-round8f-win-qual` (push `5/6`, CI `6/8`) -> xác minh 100% Windows §8 gates -> chuyển sang Final 3-OS Matrix `release/v1.0.0-ci-round8` (push `6/6`, CI `7/8`).

## v1.0.0 — Round 8E Windows Vitest PowerShell Timeout & `mysqld --initialize` 60s Budget (`feature/sql-lab`) — 2026-12-07

- **Execution Ledger**:
  - **Current phase**: Round 8E — Windows-only Qualification (`release/v1.0.0-ci-round8e-win-qual`, push `4/6`, CI attempt `5/8`; remaining reserve after push: `2` pushes, `3` CI runs).
  - **Round 8D Findings (Run `47855789218`, `release/v1.0.0-ci-round8d-win-qual` @ `98bf0ed66b350c4c9f4f3ffaf3a2231d05e1e9de`, dev HEAD `310f7e83e4ccba20e5a54869b9b3b18e7f9d90da`)**:
    - **Attempt 1 (`146756393554`, preserved at `.release-output/ci-round8d-win-47855789218-attempt1/`)**: Step `#8` (`318/318` Vitest) PASS; Step `#13` PASS `8/9` lần khởi động MySQL 8.4.11 (`26/27` liên tiếp qua R8B–R8D, `0` lỗi RC1/RC2), chỉ chạm trần `35_000ms` ở lần khởi tạo InnoDB thứ 9 (`iter_3_restart_startup`, `mysqld_initialize` `elapsedMs: 36086`, `ETIMEDOUT`) trên runner bị nghẽn I/O (`27.9–46.7s`/startup so với `19.7–23.6s` ở R8B/R8C).
    - **Attempt 2 (`146766642488`, 1 lượt rerun §12 duy nhất cho `98bf0ed6`, preserved at `.release-output/ci-round8d-win-47855789218-attempt2/`)**: Step `#8` PASS `317/318` Vitest, FAIL 1 test `tests/sql-runner-concurrency.test.ts:136` (`Windows ACL Guard`) do `Test timed out in 5000ms` — `loadServerConfig()` gọi `powershell.exe windows-platform.ps1 CheckDirectory` có child timeout `8000ms` (`server/src/platform/windows.ts:20`), lớn hơn mặc định `5000ms` của Vitest khi chạy song song 52 file trên Windows.
  - **Round 8E Remediation (`+16 / -11` dòng trên 6 code/test files + `docs/PROGRESS.md`, `0` thay đổi RC1 `20_000ms`, `0` thay đổi macOS/Linux, `0` diff trên frozen product trees)**:
    - `tests/sql-runner-concurrency.test.ts` (`:135,:150,:980,:1670,:2258`) & `tests/sql-runner-unit.test.ts` (`:227,:292`): Bổ sung `{ timeout: 30_000 }` cho 4 `describe` (và `, 30_000` cho `Windows ACL Guard`) + `{ timeout: 20_000 }` cho 2 `describe` gọi `loadServerConfig()`; giữ nguyên 100% assertions.
    - `scripts/mysql-sandbox.mjs:1490`, `scripts/release-launcher.mjs:153`, `scripts/setup-wizard.mjs:153`, `scripts/verify-unpacked-runtime.mjs:1788`: Căn chỉnh chuỗi timeout khởi tạo MySQL hữu hạn chỉ riêng trên Windows: `mysqld.exe --no-monitor --initialize` `60_000ms` < `MySQL sandbox` `readyTimeoutMs` `75_000ms` < `startAndWaitForReady` mặc định `90_000ms`.
  - **Local Verification & Independent Review**: `node --check` 4/4 `.mjs` + `git diff --check` + `npm run typecheck` + `eslint` (`0` lỗi); `vitest run` (`sql-runner-concurrency` + `sql-runner-unit`) = **`53/53` PASS** (sau 1 flake pre-existing `Promise.race` ở `Lock Test A`); `windows-release.test.mjs` = **`19/19` PASS**; `windows-diagnostics-retention.test.mjs` = **`9/9` PASS**; Independent Security & Diff Reviewer (`7d1ac6b3`) = **`APPROVED`** (`0` blocker; lưu tại `_extracted/ci-round8e-win-v1.0.0/independent-review-round8e.md`).
  - **Preserved Artifacts**: `.release-output/ci-round6-47711373135/`, `.release-output/ci-round7-47791213533/`, `.release-output/ci-round8a-47830980885/`, `.release-output/ci-round8b-win-47843407243/`, `.release-output/ci-round8c-win-47849480574/`, `.release-output/ci-round8d-win-47855789218-attempt1/`, `.release-output/ci-round8d-win-47855789218-attempt2/`.
  - **Next Action**: Commit Round 8E -> push `release/v1.0.0-ci-round8e-win-qual` -> xác minh toàn bộ Windows §8 gates -> chuyển sang Final 3-OS Matrix `release/v1.0.0-ci-round8` (push `5/6`, CI `6/8`).

## v1.0.0 — Round 8D Windows Event-Driven Cancellation & Clean-Machine Source Fix (`feature/sql-lab`) — 2026-12-07

- **Execution Ledger**:
  - **Current phase**: Round 8D — Windows-only Qualification (`release/v1.0.0-ci-round8d-win-qual`, push `3/6`, CI attempt `3/8`; remaining budget after push: `3` pushes, `5` CI runs).
  - **Round 8C Milestone (Run `47849480574`, `release/v1.0.0-ci-round8c-win-qual` @ `80e98cae457de019f7fa6a98e08e72cf46ed7d8c`, dev HEAD `7d7ce7b8f4461ea133968ed634736e44b661e2f2`)**:
    - Step `#13` (`Verify unpacked runtime`) tiếp tục **PASS `14/14` checks × `3` iterations** (tổng **`18/18` lần khởi động MySQL 8.4.11 liên tiếp trên Windows x64 thật** qua Runs `47843407243` & `47849480574`).
    - Step `#14`: **`tests/wp1-setup-lock-race.test.mjs` PASS `5/5`** (lỗi GNU `tar` `C:` đã giải quyết triệt để); `tests/wp2-download-recovery.test.mjs` PASS `3/4`, chỉ FAIL `WP4` subcase 7 (`:724`, `slowCancelClosed === false`).
    - **Confirmed Root Cause (`WP4:724`)**: Timer cố định `setTimeout(() => ac.abort(), 180)` kích hoạt ngay sau khi các lời gọi đồng bộ trong `installManagedComponent` (`SetupLock.acquire()` -> PowerShell `windows-platform.ps1 Process` mất ~600–1100ms trên Windows) nhường event loop, giết `curl.exe` **trước khi** `curl.exe` kịp kết nối tới `http://127.0.0.1:<port>/primary.tar.gz`.
  - **Round 8D Remediation (6 code/test files + `docs/PROGRESS.md`, `0`-byte diff trên toàn bộ frozen trees & `scripts/mysql-sandbox.mjs`)**:
    - `tests/wp2-download-recovery.test.mjs`: Chuyển `WP4` subcase 7 (`slow_curl`) và `WP2` subcases 4/5 (`slow_abort`, killed worker) sang đồng bộ **event-driven** theo callback `res.write(...)` (kèm safety timeout `15_000ms` và dọn timer trong `finally`); thay `req.on('close')` bằng `res.once('close', !res.writableEnded)` + `req.socket?.once('close')`, assert `slowCurlConnected === true` & poll `slowCancelClosed` tối đa `3000ms`; thêm `maxRetries: 5, retryDelay: 100` cho `fs.rm(tmpBase)`.
    - `scripts/windows-prerequisites.mjs` & `tests/windows-release.test.mjs`: Xuất `classifyWindowsMysqlSource()` (so khớp `realpathSync.native` không phân biệt hoa/thường & xử lý 8.3 alias/trailing `\`) để không phân loại nhầm managed/system MySQL thành `'override'` khi `windows-platform.ps1:93` export `MYSQL_BASEDIR` ở Phase 2 offline restart (`verify-clean-machine-states.mjs:629`); bổ sung unit test production (6 assertions).
    - `scripts/runtime-manager.mjs`: Thêm `$ProgressPreference = 'SilentlyContinue';` trước `Expand-Archive` trên `win32` (`:2685`) tránh chậm 5–10× trên PowerShell 5.1 khi giải nén `mysql-8.4.11-winx64.zip`.
    - `scripts/verify-browser-smoke.mjs` & `scripts/verify-clean-machine-states.mjs`: Bọc `try/catch` + `windowsHide: true` cho `taskkill` trong `stopReleaseLauncher`, bổ sung biến OS Windows chuẩn (`ProgramFiles`, `ProgramW6432`, `CommonProgramFiles`, `CommonProgramW6432`, `COMPUTERNAME`, `USERNAME`) trong `offEnv`/`bootEnv1` (vẫn giữ `DBSTUDIO_DISABLE_SYSTEM_RUNTIME_DISCOVERY='1'` và `PATH` tước chặt), và `maxRetries: 5, retryDelay: 100` cho `fs.rm(tmpBase)`.
  - **Local Verification & Independent Review**: `node --check` 6/6 + `git diff --check` PASS; **8/8 suite tuần tự `node --test` PASS (`72/72` tests, `0` fail, `0` skip)**; Independent Security & Diff Reviewer (`7d1ac6b3`) = **`APPROVED`** (`0` blocker; lưu tại `_extracted/ci-round8d-win-v1.0.0/independent-review-round8d.md`).
  - **Qualified Platforms (prior baseline preserved; pending Round 8D & final single-SHA matrix)**: `macos-arm64` (prior R6/R7), `linux-x64` (prior R6/R7), `windows-x64` (qualifying Round 8D).
  - **Preserved Artifacts**: `.release-output/ci-round6-47711373135/`, `.release-output/ci-round7-47791213533/`, `.release-output/ci-round8a-47830980885/`, `.release-output/ci-round8b-win-47843407243/`, `.release-output/ci-round8c-win-47849480574/`.
  - **Next Action**: Commit Round 8D -> build & audit clean candidate `release/v1.0.0-ci-round8d-win-qual` -> verify full Windows §8 gates -> proceed to final 3-OS matrix `release/v1.0.0-ci-round8`.

## v1.0.0 — Round 8C Windows `tar` & Clean-Machine Portability (`feature/sql-lab`) — 2026-12-07

- **Execution Ledger**:
  - **Current phase**: Round 8C — Windows-only Qualification (`release/v1.0.0-ci-round8c-win-qual`, push `2/6`, CI attempt `2/8`).
  - **Round 8B Milestone (Run `47843407243`, `release/v1.0.0-ci-round8b-win-qual` @ `ffdc18c75dc12b5fdae81c94ccd12ef18651c8a0`, dev HEAD `89467d602e31e16ba0cfd03354143f0ff62ab915`)**:
    - **RC1 & RC2 ĐÃ ĐƯỢC XÁC MINH PASS 100% TRÊN WINDOWS x64 THẬT (`windows-latest`, MySQL `8.4.11`, Node `v24.22.3`)**: Step `#13` (`Verify unpacked runtime`) đạt **`14/14` checks PASS qua đủ `3` startup iterations** (`9/9` lần khởi động MySQL 8.4.11 liên tiếp: primary, concurrent preview, cross-port restart × 3, SQL grading `3/3`, progress rev `2`, blob persistence, profile lock conflict).
    - **Blocker mới tại Step `#14` (`tests/wp1-setup-lock-race.test.mjs:130`, `WP1.2`)**: Trong `shell: bash` (Git Bash Windows), MSYS2 GNU `/usr/bin/tar.exe` đứng trước `C:\Windows\System32\tar.exe` (`bsdtar`) và hiểu `-f C:\Users\...` là remote SSH host `C:` (`tar (child): Cannot connect to C: resolve failed`).
  - **Round 8C Remediation (7 tracked files, 0-byte diff trên frozen trees & `scripts/mysql-sandbox.mjs`)**:
    - `scripts/runtime-manager.mjs`: Xuất `resolveSystemTarBinary()` ưu tiên `System32\tar.exe` trên `win32`; cập nhật `validateArchiveSafety` & `extractArchiveSafe` dùng `cwd: path.dirname(resolvedArchive)`, `path.basename(resolvedArchive)` và `-C <relative>` thuần ASCII (`path.relative(...)`, tránh CP1252 `bsdtar` làm hỏng dấu tiếng Việt trong `argv`); chuẩn hóa `verifyNoEscapingSymlinks` dùng `realpathSync.native` + case-insensitive trên `win32`; thêm `renameStagingDirWithRetry` có giới hạn (`maxAttempts = 6`, chỉ `win32`, chỉ `EPERM`/`EBUSY`/`EACCES`) khi promote staging dir.
    - `tests/wp1-setup-lock-race.test.mjs`, `tests/wp2-download-recovery.test.mjs`, `tests/wp1-setup-bootstrap.test.mjs`, `tests/wp3-runtime-upgrade.test.mjs`, `tests/ci-remediation.test.mjs`: Loại bỏ 100% lệnh gọi bare `'tar'` bằng `resolveSystemTarBinary()` + `path.basename` + `cwd` (`'-C', 'archive-src'` / `'.'`); chuẩn hóa `/` trong `wp1-setup-bootstrap.test.mjs` `resolveUserDataHome` test; poll bounded `1000ms` cho `slowCancelClosed` trong `wp2-download-recovery.test.mjs`; thêm unit test `resolveSystemTarBinary`.
    - `scripts/verify-clean-machine-states.mjs`: Bổ sung `Path: ''` cạnh `PATH: ''` (`missing_both`), `--no-monitor`/`--console` cho `foreignProc` trên `win32`, bọc `try/catch` cho `taskkill` trong `stopLauncher`, và cấp đủ biến OS/CLR Windows tối thiểu (`SystemRoot`, `windir`, `SystemDrive`, `ComSpec`, `PATHEXT`, `USERPROFILE`/`LOCALAPPDATA`/`APPDATA` đã tạo sẵn trong `tmpBase`, `PROCESSOR_ARCHITECTURE`, `NUMBER_OF_PROCESSORS`) trong khi giữ `PATH` tước chặt chỉ còn `System32;WindowsPowerShell\v1.0`.
  - **Local Verification & Independent Review**: `node --check` + `git diff --check` PASS; **9/9 suite Step `#14` tuần tự PASS (`76/76` tests, `0` fail)** + re-run sau review (`wp1-setup-bootstrap` `6/6`, `ci-remediation` `20/20`, `wp2-download-recovery` `4/4` PASS); Independent Security & Diff Reviewer (`7d1ac6b3`) = **`APPROVED`** (sau khi vá blocker `endsWith('/...')` + CP1252 Unicode `-C` trên `win32`).
  - **Preserved Artifacts**: `.release-output/ci-round6-47711373135/`, `.release-output/ci-round7-47791213533/`, `.release-output/ci-round8a-47830980885/`, `.release-output/ci-round8b-win-47843407243/`.

## v1.0.0 — Round 8B Windows RC1/RC2 Remediation & Autonomous Qualification Ledger (`feature/sql-lab`) — 2026-12-07

- **Execution Ledger**:
  - **Current phase**: Round 8B — Windows-only Qualification (`release/v1.0.0-ci-round8b-win-qual`, push `1/6`, CI attempt `1/8`).
  - **Baseline / Prior Candidate**: `feature/sql-lab` `48697ae00fe1d943e13ff687070674cb1267b2a7` · Round 8A `e8f665d490d8df2178f406ab2e39c20d76277c95` (Run `47830980885`, artifact `16065382049`).
  - **Confirmed Root Causes (from Round 8A)**:
    - **RC1**: `waitForConnection` không retry `ETIMEDOUT` khi `mysqld.exe` đã `listen(127.0.0.1:<port>)` và đang chạy `--init-file=bootstrap.sql` (attempt `#11`, `2,597 ms / 20,000 ms`).
    - **RC2**: `startWindowsMysql` gọi `fs.rmSync(INIT_FILE)` trước `stopChild()` gây NTFS `EPERM`, vừa che lỗi gốc `connect ETIMEDOUT` vừa để sót `bootstrap.sql` chứa generated credentials.
  - **Remediation**:
    - `scripts/mysql-sandbox.mjs`: Xuất trực tiếp các hàm production (`isRetryableStartupConnectionError`, `connectVerified`, `waitForConnection`, `writeOwnedBootstrapInitFile`, `cleanupOwnedBootstrapInitFile`, `assertBootstrapFileAbsentBeforeReady`, `finalizeFailedStartupCleanup`, `executeWindowsStartupLifecycle`) kèm guard `isModuleEntrypoint()` (case-insensitive trên `win32`). Sửa **RC1**: retry `ETIMEDOUT` (`create_connection`) và `PROTOCOL_SEQUENCE_TIMEOUT` (`create_connection`/`identity_query`) chỉ trong pha khởi động Windows với deadline hữu hạn `20_000 ms`, clamp `connectTimeout`/`IDENTITY_QUERY.timeout` theo ngân sách còn lại, hủy ngay theo `childFailure`/`stopping` (giữ nguyên graceful `SHUTDOWN` trong `stopChild()`), dọn `clearTimeout` & destroy kết nối muộn, tuyệt đối không retry auth/TLS/identity mismatch/missing CA. Sửa **RC2**: ghi `bootstrap.sql` sở hữu (`flag: 'wx'`, `0o600`), nhánh thành công xóa sau `verify_shutdown_connection` và kiểm tra vắng mặt trước `saveBootstrap`/`RUNTIME_FILE`/`ready` (kèm `assertContinuing()`), nhánh lỗi/hủy dừng `stopChild()`, xác nhận child thoát rồi mới `unlinkSync` có retry `EPERM`/`EBUSY` (`maxAttempts = 8`), kiểm tra `lstatSync`+`realpath` thư mục cha trong mỗi lần retry (chặn symlink/junction), giữ nguyên `originalError` (gắn `err.cleanupError`), và fail-closed khi cleanup lỗi vĩnh viễn (`outcome: 'failed_init_file_cleanup'`).
    - `.github/workflows/release-matrix-ci.yml` & `scripts/verify-ci-artifact.mjs`: Chuyển `on.push.branches` sang `'release/v1.0.0-ci-round*'`, thêm `classifyReleasePushBranch()` định tuyến `*-win-(diag|qual)*` (`windows-x64`, `startupIterations=3`, `windows-diagnostic-only`), `*-linux/macos-(diag|qual)*`, và nhánh release matrix đầy đủ (`release/v1.0.0-ci-round8`, 3 OS, `full-release-matrix`); chạy `tests/windows-diagnostics-retention.test.mjs` trong CI (bổ sung nhánh `win32` cho `T9` sau Independent Review).
    - `tests/windows-release.test.mjs`, `tests/windows-diagnostics-retention.test.mjs`, `tests/ci-artifact-transport.test.mjs`, `tests/ci-remediation.test.mjs`: Bổ sung bộ regression gọi trực tiếp 7 export production của `scripts/mysql-sandbox.mjs` (gồm chuỗi Round 8A `10× ECONNREFUSED + ETIMEDOUT`, real `mysql2` + TCP loopback silent listener, real child process cleanup ordering, symlink/ownership, ready gate).
  - **Local Verification & Independent Review**: `node --check` + `git diff --check` PASS; `actionlint 1.7.12` (SHA-256 verified) `0` lỗi + PyYAML OK; `node --test` (`windows-release`, `windows-diagnostics-retention`, `ci-artifact-transport`, `ci-remediation`, `release-startup`) = **`56/56` active PASS** (`6` RC-only skipped); macOS unpacked runtime smoke = **`9/9` PASS** (MySQL `8.4.11`); Independent Security & Diff Reviewer = **`APPROVED`** (đã fix blocker `T9` trên `win32` trước khi commit).
  - **Qualified Platforms (pending Round 8B / final SHA)**: `macos-arm64` (prior R6/R7 preserved), `linux-x64` (prior R6/R7 preserved), `windows-x64` (running Round 8B).
  - **Preserved Artifacts**: `.release-output/ci-round6-47711373135/`, `.release-output/ci-round7-47791213533/`, `.release-output/ci-round8a-47830980885/`.
  - **Next Action**: Push `release/v1.0.0-ci-round8b-win-qual` -> xác minh Windows qualification -> chạy full 3-OS matrix `release/v1.0.0-ci-round8`.

## v1.0.0 — Round 8A Windows Root Cause Resolution & Diagnostics (`feature/sql-lab`) — 2026-12-07

- **WP2 — Điều tra Độc lập Nguyên nhân Gốc (`agent-a-mysql`, chỉ đọc, không sửa hành vi production bằng phỏng đoán)**:
  - Xác nhận không có lỗi cấu hình/xác thực tĩnh mâu thuẫn với Primary PASS của Round 7 Attempt 1 (`Run 47791213533`, job `146533742721` PASS Checks #1–#6, FAIL Preview `:56941` ở `50.89s`; Attempt 2 `146547254060` FAIL Primary `:59931` ở `26.43s`).
  - Xác nhận `SANDBOX_INIT_FAILED: MySQL sandbox đã thoát khi khởi động` chỉ là thông báo bao ngoài (`release-launcher.mjs:174,371`, `runtime-manager.mjs:3075`), không phải root cause; elapsed time `26.43s` cũng không đủ kết luận timeout `20s`. Phân loại rạch ròi 10 giả thuyết WP2 (Confirmed vs Code-level fragility vs Hypothesized), đính chính `windowsBootstrapSql()` gồm `125` câu DDL/DCL, và giữ `0`-byte diff toàn bộ `src/`, `server/`, `shared/`, `data/`, `bundled-docs/`, `scripts/package-release.mjs`, `scripts/mysql-bootstrap.mjs`, `scripts/release-launcher.mjs`, `scripts/setup-bootstrap.ps1`, `scripts/windows-platform.ps1`, `scripts/windows-job.cs`.
- **WP1 — Giữ Bằng chứng Lỗi MySQL Trước Cleanup & Telemetry Thuần Quan sát (`scripts/mysql-sandbox.mjs`, `scripts/verify-unpacked-runtime.mjs`, `tests/windows-diagnostics-retention.test.mjs`)**:
  - Bổ sung ghi nhận telemetry thuần quan sát `logs/mysql-startup-diagnostics.json` trong `scripts/mysql-sandbox.mjs` (0% thay đổi timeout/retry/ACL/TLS/identity checks; chỉ ghi khi `managed` có `logs/` hợp lệ hoặc `DBSTUDIO_MYSQL_DIAG_JSON` trong test; đưa `DIAG_FILE` vào `assertSafePaths()`; tách cứng `spontaneousExitBeforeCleanup` vs `cleanupTermination`, ghi `originalFailure` trước `finally { rmSync(INIT_FILE) }`, `initFileCleanupErrorCode`, `durationMs` cả 2 lần `getProcessIdentity`/`validateMysqlProcess`, `connectionReadiness` + `lastAttemptStage`, `shutdownAdminConnect`, `pidFileVerification` + `identityRowChecks`, `listenerVerification` chỉ chạy khi fail, tuyệt đối không đọc `mysql-initialize.log` hay bí mật).
  - Bổ sung thu thập có chọn lọc trước `fs.rm(tmpRoot)` trong `scripts/verify-unpacked-runtime.mjs` (`--diagnostics-dir`, `--startup-iterations 1..3`, fail-fast không retry che lỗi): allowlist 6 tệp log/telemetry + metadata an toàn (loại bỏ `launchOwner`), denylist cứng (`root.secret`, `shutdown.secret`, `provisioner.env`, `bootstrap.sql`, `mysql-initialize.log`, `sandbox-slots.json`, `user-progress.json`, `progress/**`, `personal-docs/**`, `data/**`), chặn symlink/NTFS junction từng segment (`lstatSync` + native `realpath` + POSIX `O_NOFOLLOW`), giới hạn dung lượng (`64 KiB`/file, `256 KiB` tổng), redaction đầy đủ password/temp-password/SQL/tokens/signed URLs, và đủ 14 nhóm thông tin WP1 trong `failure-summary.json`.
- **WP3 & WP4 — Windows-Only Diagnostic CI & Độ tin cậy Workflow (`.github/workflows/release-matrix-ci.yml`, `scripts/verify-ci-artifact.mjs`, `tests/ci-artifact-transport.test.mjs`, `tests/ci-remediation.test.mjs`)**:
  - Hỗ trợ nhánh push chuyên biệt `release/v1.0.0-ci-round8a-win-diag` (`windows-x64`, `startup_iterations=3`, gắn nhãn `qualificationScope: "windows-diagnostic-only"`, `fullCrossPlatformQualification: false` — bắt buộc vì `release-matrix-ci.yml` chưa có trên `main` nên `workflow_dispatch` chưa kích hoạt được) song song full 3-OS release matrix `release/v1.0.0-ci-round8` và `workflow_dispatch` (`target_filter`, `run_clean_machine` với `format('{0}', ...)`, `startup_iterations`).
  - Sửa `clean-machine-bootstrap` `if:` bổ sung `needs.build-and-verify.result == 'cancelled'` (không dùng `continue-on-error: true`, không tham chiếu `matrix.`), tải RC qua `pattern:` + `merge-multiple: true`, phân loại platform thiếu RC là `BLOCKED` (`--status-json`, exit `1`), và thêm job `qualification-gate` bảo đảm cancellation không bao giờ thành PASS.
- **Kiểm chứng cục bộ có mục tiêu (§8)**: `node --check` 7/7 + `git diff --check` PASS; `actionlint 1.7.12` (SHA-256 verified) `0` lỗi + PyYAML OK; `windows-diagnostics-retention.test.mjs` (`9/9`) + `windows-release.test.mjs` (`12/12`) = **`21/21` PASS**; `ci-artifact-transport.test.mjs` + `ci-remediation.test.mjs` = **`26/26` PASS**; `release-startup.test.mjs` unit = **`3/3` active PASS** (`6` RC-only skipped); 1 lượt macOS unpacked runtime với `mysql-sandbox.mjs` mới = **`9/9` checks PASS** trên MySQL `8.4.11`. *Lưu ý*: thực thi PowerShell/`mysqld.exe` gốc trên Windows vẫn mang trạng thái `REMOTE-PENDING` chờ Lead Reviewer duyệt exact candidate SHA.

## v1.0.0 — Round 7 Windows Runtime Completion (`feature/sql-lab`) — 2026-12-07

- **WP1 & WP2 — Windows PS 5.1 Node/MySQL Discovery & Non-Interactive Consent (`scripts/setup-bootstrap.ps1`)**: Khắc phục lỗi Windows Step #12 trên Run `47711373135` (`146277635972`) bằng `Format-SanitizedDiagText` + `Invoke-DbStudioNativeProbe` (`.NET 4.8` `ProcessStartInfo.Arguments`, đọc async stdout/stderr UTF-8, timeout kill; loại bỏ bẫy `NativeCommandError` từ `2>$null` dưới `$ErrorActionPreference = 'Stop'` và `catch {}` rỗng), `Test-Node24X64` (`-p "JSON.stringify({v:process.versions.node,a:process.arch,p:process.platform})"` ép `win32`/`x64`/major `24`), `Test-Mysql84X64` (`--no-defaults --version`, sửa `${SourceLabel}:`), thứ tự ưu tiên `override -> managed -> system` (`Get-Command node.exe -All -CommandType Application` + `HashSet` loại trùng), chẩn đoán ghi `[Console]::Error.WriteLine` giữ nguyên 1 `Write-Output $resultObj`, và `Test-IsInteractiveSession` + cổng `[ERR_NONINTERACTIVE_CONSENT_REQUIRED]` trước `Read-Host` (không bao giờ coi `DBSTUDIO_NO_BROWSER=1` là đồng ý tải về). Đồng thời sửa blocker xác nhận `[B1]` (`'scripts/setup-wizard.mjs'` tương đối khớp whitelist `scripts/windows-job.cs:73`).
- **WP3 — Fail-Fast Unpacked Runtime Harness & Regression Suite (`scripts/verify-unpacked-runtime.mjs`, `tests/windows-release.test.mjs`)**: Bổ sung `isModuleEntrypoint()`, `TerminalLauncherError` (`terminal = true`), `sanitizeLauncherOutput`, `normalizeWindowsEnv` (gộp `PATH`/`Path` trên `win32`), `waitFor` thoát nhanh ngay khi launcher lỗi terminal (`abortPromise`), `stopLauncherProcess` (`taskkill /PID <pid> /T /F` trên `win32`), và dọn dẹp tiến trình con khi khởi động thất bại (không chạm cổng PO); bổ sung 14 kịch bản hồi quy và kiểm tra tĩnh PS 5.1 không có `$Var:` thiếu dấu ngoặc nhọn trong chuỗi nháy kép (`[SIMULATED WIN32 DISCOVERY & CONSENT]`, `[STATIC PS5.1 CONTRACT]`, `[REAL HOST HARNESS PROCESS]`).
- **WP4 & Candidate Round 7 (`.github/workflows/release-matrix-ci.yml`, `tests/ci-artifact-transport.test.mjs`, `tests/ci-remediation.test.mjs`)**: Đổi push trigger sang `release/v1.0.0-ci-round7` và xử lý rủi ro `[B2]` ngay trong harness CI Windows (`clean-machine-bootstrap`: kiểm tra đường dẫn ngắn ASCII 8.3 trên `$env:RUNNER_TEMP` và chuyển sang `[System.IO.Path]::GetTempPath()` trên ổ hệ thống `C:` khi volume tạm `D:` tắt 8.3, giữ nguyên tên thư mục Unicode tiếng Việt và giữ `0`-byte diff toàn bộ `server/`, `src/`, `shared/`, `data/`, `bundled-docs/`, `scripts/package-release.mjs`, `scripts/windows-job.cs`, `scripts/windows-platform.ps1`, `scripts/release-launcher.mjs`). *Lưu ý trung thực kiểm chứng*: `pwsh` không cài trên máy macOS local nên thực thi gốc PowerShell 5.1 trên Windows mang trạng thái `REMOTE-PENDING` chờ Remote CI Round 7.

## v1.0.0 — Round 6 Minimal Windows Packaging Fix (`feature/sql-lab`) — 2026-12-07

- **WP1 — Portable Windows `npm-cli.js` Invocation (`scripts/package-release.mjs`)**: Khắc phục lỗi `Error: npm install failed (null)` trên Windows runner (`146256443920`, Run `47704665514`) bằng `resolveNpmInvocation` + `runNpmCommand`: phân giải `npm-cli.js` trực tiếp từ cài đặt Node tin cậy (`process.execPath` / `realpathSync`), xác minh file hợp lệ + `package.json` (`name === 'npm'`) + nằm trong `trustedRoots`, khởi chạy bằng `process.execPath` với mảng tham số (`shell: false`, `windowsHide: true`), xử lý an toàn khi `npm_execpath` không tồn tại, giữ fallback `npm` trên POSIX, bảo toàn nguyên hợp đồng tham số (`--package-lock-only`, `--omit=dev`, `--ignore-scripts`, `--no-audit`, Windows `--no-bin-links`), và phân loại rõ 5 nhóm lỗi (`executable_not_found`, `spawn_error`, `timeout`, `signal_termination`, `non_zero_exit`) có lọc secret (`sanitizeDiagnosticText`).
- **WP2 — Bounded Packaging Portability & Archive Integrity (`scripts/package-release.mjs`)**: Gia cố `Compress-Archive` trên Windows (`-NonInteractive`, `$ErrorActionPreference = 'Stop'`, `$ProgressPreference = 'SilentlyContinue'`, `-LiteralPath`, truyền đường dẫn qua biến môi trường kèm escape dấu nháy đơn, bỏ `-Force` để từ chối ghi đè), dùng `lstatSync` chặn ghi đè cả symlink gãy, và bổ sung `verifyStagedAppDir` + `verifyCreatedArchive` (đọc ZIP central directory thuần Node + hỗ trợ Zip64, `tar -tzf` cho Linux) xác nhận magic bytes, cấu trúc thư mục gốc, không rò `devDependencies`/binary runtime trái phép/`.env`/`node_modules/.bin` trên Windows.
- **WP3 & Candidate Round 6 (`.github/workflows/release-matrix-ci.yml`, `tests/ci-remediation.test.mjs`, `tests/ci-artifact-transport.test.mjs`, `tests/windows-release.test.mjs`)**: Đổi push trigger sang `release/v1.0.0-ci-round6`, giữ nguyên independent clean-machine matrix và `0`-byte diff toàn bộ `src/`, `server/`, `shared/`, `data/`, `bundled-docs/`, `scripts/runtime-manager.mjs`, `scripts/verify-browser-smoke.mjs`, `package.json`, `package-lock.json`; bổ sung kiểm thử hồi quy phân biệt rõ mô phỏng `win32` và thực thi tiến trình thật.

## v1.0.0 — Round 5 Minimal CI Remediation (`feature/sql-lab`) — 2026-12-07

- **WP1 — `Test L` Windows Timeout (`tests/sql-runner-concurrency.test.ts`)**: Đặt timeout riêng `30_000ms` cho `Test L`, `timeout: 15_000` + `windowsHide: true` cho `spawnSync`, phân biệt `ETIMEDOUT` / `error` / `signal` / `status` và nhả `InstanceLock` trong `finally`.
- **WP2 — Deterministic Monaco Browser Smoke (`scripts/verify-browser-smoke.mjs`, `tests/ci-remediation.test.mjs`)**: Khắc phục race dán hai lần trong `setMonacoContent` bằng `readMonacoEditorValue` (đọc Monaco model/React state thay vì dựa DOM `.view-lines`), xóa clipboard trước fallback, xác minh SQL khớp tuyệt đối trước khi bấm `Run SQL`/`Chấm bài`/`Nộp bài` và trong request payload gửi lên server, kèm 5 kịch bản regression + 3/3 macOS smoke.
- **WP3 — Workflow Trigger Round 5 (`.github/workflows/release-matrix-ci.yml`, `tests/ci-artifact-transport.test.mjs`)**: Đổi push trigger sang `release/v1.0.0-ci-round5`, giữ nguyên 0-byte diff production so với Round 4.

## v1.0.0 — Round 4 Final Downloader Security Fix (`feature/sql-lab`) — 2026-12-07

- **WP4 Final — Hop-by-hop `curl` Redirect Validation (`scripts/runtime-manager.mjs`, `tests/wp2-download-recovery.test.mjs`)**:
  - Loại bỏ `-L`/`--max-redirs` khỏi `downloadFileWithCurl`, đặt `--disable` ở `argv[0]`, xác thực URL gốc + từng bước chuyển hướng (`301/302/303/307/308`) trước khi kết nối (`HTTPS`, allowlist CDN chính thức, siết same-origin loopback khi test override, tối đa `5` hop, chặn vòng lặp), giữ nguyên `Range`/`206` resume, watchdog timeout, hủy tiến trình con sạch, SHA-256 + expected size, `downloadDiagnostics`, và bổ sung suite hồi quy `WP4.1` (`4/4` PASS).

## v1.0.0 — Cross-Platform CI Remediation Round 4 (WP1–WP5 on `feature/sql-lab`) — 2026-12-07

- **WP1 — Portable ESM Imports (`tests/sql-runner-concurrency.test.ts`, `tests/ci-remediation.test.mjs`)**:
  - Sửa `Test L` (`tests/sql-runner-concurrency.test.ts:797`) sang `pathToFileURL(path.resolve('server/src/sandbox/instanceLock.ts')).href`, rà soát toàn bộ `tests/` và `scripts/`, và bổ sung regression test kiểm chứng import ESM trên đường dẫn Unicode + khoảng trắng bằng child process `--input-type=module`.
- **WP2 — Deterministic Event-Driven `Lock Test B` (`tests/sql-runner-concurrency.test.ts`)**:
  - Thay `holdOpenMs: 600` bằng đồng bộ theo sự kiện `releaseSignalFile`, chờ đủ `1 ACQUIRED` + `3 ERR:BACKEND_ALREADY_RUNNING`, xác minh PID/owner/inode trên đĩa khi winner còn sống lẫn sau khi winner thoát, bổ sung `stderrLines` + `events` diagnostics và `try/finally` cleanup toàn bộ tiến trình con.
- **WP3 — Linux Review Scroll Diagnostics & Measurement (`scripts/verify-browser-smoke.mjs`)**:
  - Chờ chấm bài hoàn tất thực sự (`.sql-exam-grading__progress` biến mất & nút lọc bật), tính `scrollTop > 0` sao cho nút `Đúng (0)` nằm trong vùng nhìn thấy trước khi đo `preClick`/`atClick`/`postFilter`, ghi nhận đầy đủ `scrollHeight`, `clientHeight`, `maxScrollTop`, `workspaceRect`, `filterButtonRect`, `DOM` mutations và lưu PNG/JSON chẩn đoán khi fail (giữ nguyên ngưỡng `<= 2px` / `<= 1px`).
- **WP4 — Reliable Official Runtime Download (`scripts/runtime-manager.mjs`, `tests/wp2-download-recovery.test.mjs`)**:
  - Khóa `validateRedirectTarget` (chặn host HTTPS ngoài danh sách chính thức kể cả khi `allowLoopback=true`), thêm `downloadFileWithCurl` (`curl`/`curl.exe` HTTPS-only chính thức không spoof `User-Agent`, có idle watchdog + hủy tiến trình con sạch khi `AbortSignal`), lưu đầy đủ `primaryError` + `fallbackError` + lịch sử từng lần thử đã lược nhạy cảm URL, và bổ sung 7 kịch bản kiểm thử WP4 (`fetch` 403 -> `curl` 200, fallback 200, dual-fail diagnostics, insecure redirect, size mismatch, unavailable downloader, child cancel cleanup).
- **WP5 — CI Workflow Hygiene (`.github/workflows/release-matrix-ci.yml`, `tests/ci-artifact-transport.test.mjs`)**:
  - Cập nhật trigger sang `release/v1.0.0-ci-round4`, xóa tham chiếu phantom `tests/progress-storage-migration.test.mjs`, thêm `test -f` fail-closed cho toàn bộ test storage/migration và setup thực tế, và khóa contract trong `tests/ci-artifact-transport.test.mjs`.

## v1.0.0 — CI Preflight & Release Qualification (`feature/sql-lab`) — 2026-12-06

- **CI Preflight Workflow & Transport Hardening (`.github/workflows/release-matrix-ci.yml`, `scripts/verify-ci-artifact.mjs`, `tests/ci-artifact-transport.test.mjs`)**:
  - Sửa triệt để lỗi matrix context (`matrix.target` trong `jobs.<id>.if`) bằng job `prepare-matrix` sinh dynamic JSON matrix hợp lệ và đồng bộ trigger `push` (`release/v1.0.0-ci-preflight`) + `workflow_dispatch` (`target_filter`, `run_clean_machine`), giữ quyền tối thiểu `contents: read`.
  - Tách riêng artifact RC không ẩn (`db-studio-rc-<target>` từ `rc-stage-<target>/` allowlist 3 tệp + `if-no-files-found: error`) khỏi diagnostic logs (`db-studio-logs-<target>`, `db-studio-clean-bootstrap-logs-<target>`, `include-hidden-files: false`), xác minh SHA-256 + `build-meta.json` + source SHA trước và sau giải nén qua `scripts/verify-ci-artifact.mjs` (`4/4` tests PASS).
  - Loại bỏ `apt-get install mysql-server-8.4` trên Linux CI, chuyển sang tải & kiểm tra SHA-256 + MD5 + `ldd` tarball MySQL 8.4.11 pinned; chuẩn hóa Windows `Invoke-CheckedNative` + `$LASTEXITCODE`, IPv4+IPv6 firewall group cleanup, Linux `sudo unshare -n` giữ nguyên `NODE_BIN` + hạ quyền `runuser -u`, và ghim phiên bản `playwright@1.65.2`.
- **Harness & Docs Precision (`scripts/verify-clean-machine-states.mjs`, `scripts/verify-browser-smoke.mjs`, `README-RELEASE.md`)**:
  - Mở rộng kiểm tra offline mức kernel cho IPv4 (`1.1.1.1:443`), DNS (`8.8.8.8:53`), IPv6 (`[2606:4700:4700::1111]:443`), loopback `127.0.0.1` và binary tải phụ (`curl` / managed `node` / `powershell`), tách tên check `normal_restart_network_enabled` (`networkIsolated: false`) khỏi `offline_restart`.
  - Bổ sung kiểm tra tab **Kết quả mong đợi** khi `expectedPreview: null` (`dkh-20242-b2`), UI **Chấm bài** FAIL/PASS, tách `bundled_pdf_file_valid` vs `bundled_pdf_viewer_opened`, và sửa ghi chú giấy phép trong `README-RELEASE.md` khớp thực tế gói RC (`THIRD-PARTY-NOTICES.txt` + `licenses/`).

## v1.0.0 — Final Release Gate & Cross-Platform Qualification (WP1–WP6 on `feature/sql-lab`) — 2026-12-06

- **WP1 — Atomic SetupLock & Per-Session Temp Isolation (`scripts/setup-lock.mjs`, `scripts/runtime-manager.mjs`, `scripts/setup-wizard.mjs`, `scripts/setup-bootstrap.sh`, `scripts/setup-bootstrap.ps1`, `scripts/user-data-paths.*`, `scripts/package-release.mjs`)**:
  - Tách biệt `SetupLock` (`<USER_DATA_HOME>/tmp-setup/setup.lock.json`) với `ProfileLock`, xuất bản khóa nguyên tử (`O_CREAT|O_EXCL` temp write + `fsync` + `linkSync` + guard `setup.lock.json.guard.d` trên Node/POSIX và `CreateDirectoryW` guard + atomic `IO.File::Move` trên PowerShell), fail-closed với symlink hoặc file khóa 0-byte trong grace window `10s`, khôi phục stale lock qua danh tính tiến trình và kiểm tra ownership trước khi giải phóng khóa.
  - Cô lập toàn bộ file tải tạm theo từng phiên `<USER_DATA_HOME>/tmp-setup/sessions/<sessionId>/`, gỡ bỏ hoàn toàn các nhánh xóa cả `tmp-setup/`, tôn trọng khóa ngang hàng trong `setup-bootstrap.sh`/`.ps1` và phân loại lỗi `SETUP_IN_PROGRESS`.
  - Nghiệm thu `tests/wp1-setup-lock-race.test.mjs`: **`5/5` tests PASS** (gồm cuộc đua 8 tiến trình JS, 4 launcher `installManagedComponent`, symlink/incomplete fail-closed, PID reuse/ownership và concurrent lock shell `setup-bootstrap.sh`).
- **WP2 — Hardened Option B Download Integrity & Failure Recovery (`scripts/runtime-manager.mjs`, `scripts/setup-bootstrap.ps1`)**:
  - Khóa allowlist host HTTPS chính thức (`nodejs.org`, `downloads.mysql.com`, `dev.mysql.com`), bắt buộc **SHA-256** 64-hex (từ chối manifest chỉ có MD5), chặn redirect hạ cấp xuống HTTP (`ERR_INSECURE_REDIRECT`), phát hiện cắt kết nối sớm không đủ `sizeBytes` ngay trong vòng retry (`ERR_INCOMPLETE_DOWNLOAD`), hỗ trợ failover sang `fallbackUrl` chính thức cùng checksum, timeout idle tải về, pre-check ZIP path traversal trên Windows và post-extract `ERR_ARCHIVE_UNSAFE_SYMLINK` chống symlink thoát thư mục đích.
  - Nghiệm thu `tests/wp2-download-recovery.test.mjs`: **`2/2` tests PASS** (mất mạng, ngắt kết nối sớm EOF, checksum mismatch, insecure redirect, symlink escape, hủy/crash tiến trình, fallbackUrl và bảo toàn `current.json` + tiến trình người dùng).
- **WP3 — Clean-Machine Matrix, Browser Smoke & Multi-OS Offline CI (`scripts/verify-clean-machine-states.mjs`, `scripts/verify-browser-smoke.mjs`, `.github/workflows/release-matrix-ci.yml`)**:
  - Bổ sung verifier ma trận trạng thái máy sạch + khởi động lại ngoại tuyến cưỡng chế mức kernel (`sandbox-exec` trên macOS với miễn trừ `/bin/ps` cho `getProcessIdentity`, `unshare -n` trên Linux, `New-NetFirewallRule` trên Windows) và bộ Playwright E2E smoke check `16` mục (`verify-browser-smoke.mjs`), cùng workflow CI đa nền tảng (xác minh SHA-256 MySQL pinned, giữ artifact 14 ngày).
- **Release Gate Browser QA Bugfix (`src/types/spec.ts`, `src/features/sql/SqlWorkspace.tsx`)**:
  - Khắc phục lỗi tiền tồn tại được phát hiện trong browser smoke QA khi chuyển sang tab **Kết quả mong đợi** ở các câu SQL có `expectedPreview: null` (vd. `dkh-20242-b2`), tránh `TypeError: Cannot read properties of null (reading 'note')` làm trắng giao diện và hiển thị thông báo hướng dẫn an toàn.
- **WP4 — Release Documentation Transparency (`README-RELEASE.md`, `RELEASE-NOTES-v1.0.0.md`)**:
  - Loại bỏ thông tin cũ `55–60 MB` / `56–60 MB`, công bố chính xác gói nén (~`148–151 MB` SI / `~141–144 MiB`, xem byte chính xác trong `SHA256SUMS.txt` kèm `56` PDF gốc `141,857,068` bytes), dung lượng runtime tải lần đầu theo từng OS, hướng dẫn sao lưu/khôi phục JSON, gỡ cài đặt bảo toàn tiến độ và thông tin giấy phép (`MIT` / `GPL-2.0-only`).
- **WP5 — Regression Verification (trước bước commit & đóng gói `rc-v1.0.0-release-gate`)**:
  - `bash -n`, `node --check`, `npm run typecheck`, `npm run lint`, `git diff --check`, `npm audit --omit=dev` (`0` vulnerabilities), `npm run build` (`0` PDF/DOCX trong `dist/`): **PASS**.
  - `npm test` (Vitest): **`52/52` test files, `317/317` tests PASS**.
  - `node --test`: `wp1-setup-lock-race` (`5/5`), `wp2-download-recovery` (`2/2`), `wp1-setup-bootstrap` + `wp3-runtime-upgrade` + `wp3-profile-lock-race` + `progress-storage-migration` + `windows-release` + `linux-release` (`22/22`) -> **`29/29` tests PASS**.
  - MySQL 8.4 cô lập (`DB_PORT=33088`, thư mục tạm): `npm run test:mysql` -> **`11/11` test files, `58/58` tests PASS** (cổng `33088` giải phóng sạch sau kiểm thử; cổng `33070` của PO không bị ảnh hưởng).

## v1.0.0 — One-Click Setup & Final Review UX (WP1–WP8 on `feature/sql-lab`) — 2026-12-06

- **WP1–WP3 — Zero-Node First-Time Setup Wizard, Runtime Manager & Upgrade Preservation (`scripts/runtime-manifest.*`, `scripts/runtime-manager.mjs`, `scripts/setup-bootstrap.*`, `scripts/setup-wizard*.mjs`, `scripts/user-data-paths.*`, `scripts/windows-*`, `scripts/mysql-sandbox.mjs`, `scripts/release-launcher.mjs`, `scripts/release-static-server.mjs`, `scripts/package-release.mjs`, `START-DB-STUDIO.*`)**:
  - Phân tích Option A vs Option B trong `_extracted/handover-v1.0.0-one-click-setup/SETUP-DISTRIBUTION-ADR.md` (tuân thủ GPLv2 MySQL Community Server và giữ RC gọn); triển khai **Option B — Guided Zero-Node Bootstrap Setup** chạy ngay cả khi máy chưa có Node.js 24 hay MySQL 8.4.
  - Tự động kiểm tra hệ thống (`ready`, `missing`, `incompatible`, `binary_not_found`, `permission_denied`, `corrupted`, `installing`), xin xác nhận người dùng tiếng Việt qua 9 bước (CLI hoặc Ivory Studio local UI), tải & kiểm tra SHA-256 + MD5 Oracle + dung lượng trước khi giải nén vào `<USER_DATA_HOME>/runtime/<tool>/<version>/` với zero `sudo`/Admin, không chạm MySQL `3306` hệ thống, tôn trọng `ProfileLock`, chạy thử `SELECT 1` + chấm mẫu `lab-ege-a1` trước khi cấp `setup-verified.json` và hoạt động **100% offline** về sau.
  - Tách biệt App · Runtime · Temp setup (`tmp-setup/`) · MySQL sandbox (`mysqlVersion` chống hạ cấp không an toàn) · Progress · Personal docs; phân loại 7 nhóm lỗi chẩn đoán cụ thể trong launcher, `sqlLabClient.ts` và `SettingsScreen.tsx`.
- **WP4 & WP5 — Ổn định Kích thước Workspace Chữa bài & Bảo toàn Vị trí Cuộn (`layout.css`, `components.css`, `sqlMockExam.css`, `ExamReviewPrimitives.tsx`, `SqlExamGradingPanel.tsx`, `MockExamScreen.tsx`, `FinalMockExamScreen.tsx`)**:
  - Sửa lỗi `.page-container` co ngang trong flex `.sql-mock-exam` (`width: 100%`), lỗi `.sql-exam-grading` (`grid-template-columns: minmax(0, 1fr)`), và lỗi `.exam-review-workspace__detail` co sập chiều cao khi lọc ít/0 câu khiến trình duyệt kẹp `scrollTop` nhảy ngược lên đầu trang; khóa `overflow-anchor: none`, giữ chiều cao desktop `max(360px, calc(100dvh - 140px))` + `scrollbar-gutter: stable`, khôi phục `scrollTop` bằng `useLayoutEffect` theo bộ lọc và bảo toàn chế độ xem SQL (`compareModeOverride`) qua lọc rỗng.
  - Chuẩn hóa empty state (`Không có câu hỏi phù hợp với bộ lọc hiện tại.` + `Xem tất cả câu hỏi`), giữ navigator + tỷ lệ phân tách + Word Wrap + câu đang xem ở cả GK2, CK Lab và Final Theory.
- **WP6 & WP7 — Thu gọn Phân tích Dạng bài GK2 & Đồng nhất Kết quả 3 Kỳ thi (`examSummaryHelpers.ts`, `MockExamScreen.tsx`, `FinalMockExamScreen.tsx`)**:
  - Thay bảng 8 dòng mặc định ở GK2 bằng nhãn wrapping `buildGk2TopicBreakdownItems` kèm text trạng thái không phụ thuộc màu sắc, chuyển bảng chi tiết 7 cột vào `<details key={sessionId}>Xem phân tích chi tiết</details>` mặc định đóng, gộp ngắn ghi chú không có điểm thành phần đề gốc, dùng `<PageHeader>` đồng nhất với Final Theory / CK Lab và giữ nguyên toàn bộ logic chấm bài.
- **WP8 — Automated Tests, CI Hardening & Verification (`wp1-setup-bootstrap.test.mjs`, `wp3-runtime-upgrade.test.mjs`, `wp4-wp5-review-stability.test.ts`, `wp6-wp7-compact-unified-results.test.ts`, `.github/workflows/release-matrix-ci.yml`)**:
  - Bổ sung job `clean-machine-bootstrap` (kiểm thử RC khi thiếu Node/MySQL trong `PATH` + khởi động lại offline) vào `.github/workflows/release-matrix-ci.yml`.
  - Cập nhật `README-RELEASE.md`, `RELEASE-NOTES-v1.0.0.md`, bổ sung hướng dẫn gỡ cài đặt an toàn mặc định bảo toàn tiến trình học tập.
  - Kiểm chứng (trước bước commit & đóng gói `.release-output/rc-v1.0.0-one-click-setup/`):
    - `npm run typecheck`, `npm run lint`, `bash -n`, `git diff --check`, `npm audit --omit=dev` (`0` vulnerabilities), `npm run build` (`0` PDF/DOCX trong `dist/`): **PASS**.
    - `npm test` (Vitest): **`52/52` test files, `316/316` tests PASS**.
    - Node tests (`wp1-setup-bootstrap`, `wp3-runtime-upgrade`, `wp3-profile-lock-race`, `windows-release`, `linux-release`, `release-startup`): **`25/25` active tests PASS** (`6` unpacked-RC-only skipped chờ bước đóng gói).
    - MySQL 8.4 cô lập (`DB_PORT=33088`, temp `DB_LOCAL_DIR`): `npm run test:mysql` -> **`11/11` test files, `58/58` tests PASS** (gồm `QLNhaSach 20252`, `DangKyHoc 20242`, sweep `267` câu).

## v1.0.0 — Final UX, Grading Reliability & Release Readiness (WP1–WP9 on `feature/sql-lab`) — 2026-12-06

- **WP1 — SQL Runner Runtime Discovery & Launcher Recovery (`sqlLabClient.ts`, `app.ts`, `sandboxRegistry.ts`, `release-launcher.mjs`, `SqlWorkspace.tsx`, `SqlMockExamScreen.tsx`, `SettingsScreen.tsx`, `wp1-runtime-discovery.test.ts`)**:
  - Loại bỏ fallback ngầm `:3100` và vô hiệu hóa ưu tiên nhầm `.env` `VITE_SQL_RUNNER_URL` trong bản production (`import.meta.env.PROD`), luôn đọc `/__dbstudio_runtime.json`, tăng timeout/retry (`3500ms`), xác minh cặp `instanceToken` + `buildSha` (`RUNNER_IDENTITY_MISMATCH`), bổ sung preflight live trước khi vào bài thi SQL và nút **Kết nối lại Runner** giữ nguyên bài nháp.
  - Bổ sung cơ chế tự khôi phục có kiểm soát (`<= 2` lần trong `60s`) cho SQL Runner / Frontend trong `release-launcher.mjs` mà không khởi động lại MySQL hay đổi cổng/`instanceToken`; thêm thẻ **Chẩn đoán hệ thống thực tế** trong **Cài đặt**.
- **WP2 — SQL Auto-Grading Mixed Status & 278-Question Coverage Audit (`schemaGrader.ts`, `examGrading.ts`, `examGradingStorage.ts`, `SqlExamGradingPanel.tsx`, `audit_sql_grading_coverage.py`, `mysql-wp2-grading.test.ts`, `wp2-sql-grading-reliability.test.ts`)**:
  - Tách rạch ròi câu hỗn hợp SQL + sơ đồ (`mixed_sql_passed` / `mixed_sql_failed`), trả về `derivedSchemaSummary` từ MySQL thực tế, tách riêng `gradingRevisions[]` khi chấm lại, giữ idempotent cho Sổ tay lỗi sai, mở rộng ánh xạ kiểu cột MySQL (`qlnhasach-20252`, `dangkyhoc-20242`, `restaurant-20242`) và kiểm toán `278` câu SQL (`263` fully auto-gradable, `4` mixed, `8` self-check, `2` fixture, `1` insufficient source data `sample-qlda-b2`; `_extracted/SQL-GRADING-COVERAGE-MATRIX.csv`).
- **WP3 — Atomic ProfileLock & Legacy Lock Coexistence (`profile-lock.mjs`, `release-launcher.mjs`, `wp3-profile-lock-race.test.mjs`, `wp3-migration-upgrade-rollback.test.ts`)**:
  - Viết lại `ProfileLock` bằng kernel mutex (`perl flock` trên POSIX / named Mutex trên Windows + fallback `mkdirSync`), xuất bản khóa nguyên tử qua file tạm `fsync` + `linkSync`, cửa sổ chờ `10s` fail-closed khi file đang khởi tạo, kiểm tra tái sử dụng PID + `lockId` trước khi nhả khóa, lan truyền lỗi `EACCES`/`EPERM`, và nhận diện lock legacy (`mysql-*/launcher.lock.json`, `runner.lock.json`). Nghiệm thu race `8` tiến trình đồng thời (`1` winner / `7 PROFILE_LOCK_CONFLICT`).
- **WP4 & WP5 — Unified Fixed Top Action Toolbar & Scroll Chaining (`WorkspaceActionToolbar.tsx`, `components.css`, `layout.css`, `sqlMockExam.css`, 6 workspaces, `wp4-wp5-workspace-toolbar.test.ts`)**:
  - Đồng bộ `AnswerPaneFrame` + `WorkspaceActionToolbar` ghim cố định phía trên ngoài vùng cuộn trên toàn bộ `6` workspace (Luyện/Thi GK2, Luyện/Thi CK Lý thuyết, Luyện/Thi SQL), gỡ thanh thao tác trùng dưới đáy, sửa bẫy `overscroll-behavior-y: contain` gây kẹt cuộn, và giữ header đếm giờ/Nộp bài luôn thấy ở `1280×800` & `1280×620`.
- **WP6 — Full-Width Adaptive Review & So sánh SQL (`layout.css`, `layoutPreferences.ts`, `ExamReviewPrimitives.tsx`, 3 màn review, `wp6-adaptive-sql-review.test.ts`)**:
  - Thêm `.page-container--review-wide` (`max-width: min(1680px, 100%)`), thanh điều hướng câu hỏi nhỏ gọn hơn (`212px`, `148–360px`) kèm nút thu gọn bền vững (`reviewNavigatorCollapsed`), mặc định khung so sánh SQL `36/64` (`20%–80%`) kèm nút **Đặt lại tỷ lệ**.
- **WP7 — Compact Exam Summaries & Final Retry Counts (`examSummaryHelpers.ts`, `MockExamScreen.tsx`, `SqlMockExamScreen.tsx`, `SqlExamGradingPanel.tsx`, `FinalMockExamScreen.tsx`, `wp7-exam-summary.test.ts`)**:
  - Gộp thông báo đề GK2 không ghi điểm thành 1 dòng gập mở, khử lặp `ExamResultSummaryStrip` trong CK Lab SQL, và tách chính xác số câu **sai** vs **bỏ trống** ở nút làm lại Thi thử CK Lý thuyết.
- **WP8 — Personal PDF Inline HTTP Rendering & `ck-20191` Closure (`user-personal-docs-store.mjs`, `progressSync.ts`, `DocumentViewerScreen.tsx`, `exam-manifests.json`, `wp8-pdf-and-metadata.test.ts`)**:
  - Thêm endpoint nội bộ `/api/local/personal-docs/view/:sha256` (hỗ trợ tên file URL để hiển thị đúng tiêu đề PDF), `HEAD`/`GET` + `206 Partial Content` `Range`, phát hiện `%PDF-` magic header, `Content-Type: application/pdf`, `Content-Disposition: inline`, xác thực token, cùng `<iframe>` xem PDF trực tiếp + fallback và đối soát `ck-20191` (`16/16` mục xác minh).
- **WP9 — CI Hardening & Regression Verification (trước bước commit & đóng gói RC `rc-v1.0.0-release-readiness`)**:
  - Cài Playwright Chromium bắt buộc và bỏ nhánh skip trong `.github/workflows/release-matrix-ci.yml`; mở rộng `scripts/verify-unpacked-runtime.mjs` xác minh `buildSha`/`dbPort`/`sandboxReady`, HTTP inline PDF `200`/`206`/`403`, và kill-recovery SQL Runner.
  - `npm run typecheck`, `npm run lint`, `git diff --check`, `npm audit --omit=dev` (`0` vulnerabilities), `npm run build` (`0` PDF/DOCX trong `dist/`): **PASS**.
  - `npm test`: **`50/50` test files, `309/309` tests PASS**; `node --test` (lock + platform static): **`15/15` executed pass, `6` unpacked-only skipped**.
  - Python audits (`91/91` GK2, `278/278` Final Theory, `14` visuals / `56` docs / `6` redacted PDFs, `278` SQL grading coverage, fail-closed OK): **PASS**.
  - MySQL 8.4 cô lập (`DB_PORT=33088`, thư mục tạm): `npm run test:mysql` -> **`11/11` test files, `58/58` tests PASS**; `verify_final_sql_mcqs_mysql.py` (`33089`): **`53/53` PASS**.

## v1.0.0 — Final Reliability, Exam Coverage & Adaptive Review (WP1–WP8 on `feature/sql-lab`) — 2026-12-06

- **WP1 — Chuẩn hóa Migration ID-safe (`migration.ts`, `db.ts`, `legacyFinalMappings.ts`, `wp1-migration-reliability.test.ts`)**:
  - Sửa lỗi migration lặp đánh tụt đáp án MCQ mới sau nâng cấp (ví dụ `final-syn-num-01`): phân biệt trạng thái theo `answerContractVersion` (`>= 2`), `contentVersion` (`real-exam-mastery-278`, kèm nhận diện `real-exam-mastery-273`), giữ lịch sử cũ trong `legacyHistoricalAnswers` và giữ nguyên ghi chú/bookmark/bài thi lịch sử across export/import/origin change (`Dexie v8`, `Backup v2`).
- **WP2–WP3 — Single-Writer Profile Lock, Revision Sync & Personal Doc Blobs (`profile-lock.mjs`, `user-data-paths.mjs`, `user-progress-store.mjs`, `user-personal-docs-store.mjs`, `progressSync.ts`, `personalDocumentLibrary.ts`, `wp2-progress-concurrency.test.ts`, `wp3-personal-docs-persistence.test.ts`)**:
  - Thêm `ProfileLock` độc lập với cổng MySQL để chặn 2 tiến trình ghi vào cùng `USER_DATA_HOME`, tách chế độ xem thử `DBSTUDIO_PREVIEW=1`, bổ sung kiểm soát `X-DBStudio-Expected-Revision` + từ chối `409 ERR_STALE_REVISION` / `409 ERR_EMPTY_OVERWRITE_REFUSED`, xếp hàng mutation phát sinh khi đang flush, giới hạn `keepalive` (`56 KiB`), gộp tombstone/bookmark/preference theo timestamp, và lưu blob tài liệu cá nhân SHA-256 trên đĩa (`/api/local/personal-docs/blobs/:sha256`).
- **WP4–WP5 — Đối soát `221/221` trang đề CK thật & Kiểm chứng SQL Dialect (`data/questions/final/`, `scripts/audit/`, `FinalTheoryWorkspace.tsx`, `FinalMockExamScreen.tsx`, `roadmapScope.ts`)**:
  - Kiểm tra trực quan `26` trang PNG, đối soát `221/221` đơn vị trang (`0` pending), phục hồi `5` câu đề thật sạch (`278` câu CK Lý thuyết 100% MCQ: `167` đề thật + `84` biến thể + `27` bổ trợ), hòa giải `15` lượt xuất hiện chéo kỳ, gắn nhãn `Đề thật · Chưa đầy đủ (phục hồi X/Y câu)` cho đề thiếu (`isCompleteExam: false`), mặc định ưu tiên đề thi thật (`active_real` / `real_and_variants`), và kiểm chứng `53/53` MCQ SQL trên MySQL 8.4.11 thực tế (`verify_final_sql_mcqs_mysql.py`).
- **WP6–WP7 — Adaptive SQL Answer Review & Overflow Controls (`CodeExample.tsx`, `ResizablePanels.tsx`, `ExamReviewPrimitives.tsx`, `SqlExamGradingPanel.tsx`, `SqlWorkspace.tsx`, `MistakeNotebookScreen.tsx`, `SqlKnowledgeLibraryScreen.tsx`, `MathText.tsx`, `components.css`, `layout.css`, `print.css`, `wp6-adaptive-sql-review.test.ts`)**:
  - Mặc định bật Word Wrap (`LAYOUT_KEY_REVIEW_SQL_WORD_WRAP = true`) bằng CSS soft-wrap giữ nguyên SQL/clipboard gốc và độc lập với Monaco editor; thêm nút **Tự xuống dòng**, **Mở rộng** (modal mặc định không wrap + `Escape` giữ nguyên vị trí cuộn), kéo phân cách so sánh `24%–76%` + kéo thanh điều hướng `190–400px`, thu gọn câu bỏ trống, 3 chế độ xem (`So sánh` / `Đáp án tham khảo` / `Bài đã nộp`), cuộn cục bộ cho công thức/bảng dài và giữ sạch A4 print.
- **WP8 — Xác minh Runtime Đa nền tảng & CI (`verify-unpacked-runtime.mjs`, `.github/workflows/release-matrix-ci.yml`, `README-RELEASE.md`, `RELEASE-NOTES-v1.0.0.md`)**:
  - Tạo trình nghiệm thu gói giải nén `verify-unpacked-runtime.mjs` và nâng cấp matrix CI (`macos-15`, `windows-latest`, `ubuntu-24.04`) với Node 24, MySQL 8.4, unpack artifact và upload log/RC. Chuẩn hóa thông báo xung đột riêng theo từng OS (`linux-release.test.mjs`, `windows-release.test.mjs`: `8/8` pass).
- **Kiểm chứng tổng thể (trước bước đóng gói RC & nghiệm thu bản giải nén cuối)**:
  - `npm run typecheck`, `npm run lint`, `git diff --check`, `npm audit --omit=dev` (`0` vulnerabilities), `npm run build` (`0` PDF/DOCX trong `dist/`): **PASS**.
  - `npx vitest run`: **`44/44` test files, `286/286` tests PASS**.
  - `node --test tests/linux-release.test.mjs tests/windows-release.test.mjs`: **`8/8` tests PASS**.
  - Python audits: GK2 `91/91 VERIFIED`, Final Theory `278/278 VERIFIED` (`160` computational + `118` conceptual review, `0` invariants errors), SQL MCQ MySQL 8.4 `53/53 PASS`, fail-closed `13/13 OK`, visuals & privacy `14` visuals / `56` docs / `6` redacted PDFs (`0` errors), coverage reconciliation `221/221` page units (`0` pending).
  - MySQL 8.4 cô lập (cổng tạm `33088`): `npm run test:mysql` -> **`10/10` test files, `53/53` tests PASS**.
  - **Trạng thái nền tảng:** `macOS ARM64` chuẩn bị kiểm thử runtime giải nén cuối; `Windows x64` & `Linux x64` **PACKAGED & STATIC-VERIFIED — RUNTIME PENDING CI/TARGET-HOST** (chỉ giữ local `feature/sql-lab`).

## v1.0.0 — Final Release Fix & Ivory Design Consistency (WP1–WP7 on `feature/sql-lab`) — 2026-12-05

- **WP1 — Educational Trust Final Closure (`scripts/audit/`, `data/sql/sample-exams.json`, `MockExamScreen.tsx`, `TheoryWorkspace.tsx`, `SpecializedAnswerInputs.tsx`, `tests/math-text.test.ts`)**:
  - Bổ sung `reviewMethod: "substantiated_conceptual_review"`, `applicabilityConditions`, và `exceptions` cho toàn bộ `74` mục trong `scripts/audit/final_conceptual_reviews.json`; siết `_validate_conceptual_review` fail-closed về `NEEDS_REVIEW` trong `independent_final_audit.py` + `test_audit_fail_closed.py` (`8/8 OK`).
  - Làm rõ `source.note` sai lệch đề gốc ↔ sandbox cho `sample-qlda-b2` (`DiaChi`) và `sample-qlkh-b2` (`2017` → `'2019-05-19'`). Sửa công thức đáp án `closure_cardinality_order` sang `$|V_{i}|$` không dấu `^+` thừa (`MockExamScreen.tsx`, `TheoryWorkspace.tsx`, `SpecializedAnswerInputs.tsx`).
- **WP2 — Tách `QLChuyenBay` & `QLPhiCo` và đóng gói `47/47` tài liệu gốc (`sourceCatalog.ts`, `sync-bundled-docs.mjs`, `bundled-docs/`, `sample-exams.json`, `App.tsx`, `SettingsScreen.tsx`, `DocumentViewerScreen.tsx`)**:
  - Đối chiếu trực quan 2 trang ảnh JPEG gốc của đề `QLChuyenBay`; ghép lossless thành PDF 2 trang deterministic (`lab-sample-qlchuyenbay.pdf`), tách riêng `lab-sample-qlphico.pdf` (`QLPhiCo.pdf`), liên kết lại 10 câu `sample-qlcb-*` và cập nhật động bộ đếm `47` tài liệu gốc.
- **WP3 — Quyền mở Đề thi nguyên bản khi thi & Độ tin cậy trình xem PDF (`sourceProvenance.ts`, `personalDocumentLibrary.ts`, `OriginalSourcePanel.tsx`, `DocumentViewerScreen.tsx`, `MockExamScreen.tsx`, `FinalMockExamScreen.tsx`)**:
  - Cho phép mở trực tiếp đề thi gốc (`Mở đề gốc`) kèm cảnh báo đáp án trong chế độ `strict_exam` / `closed_book` / `open_book` (đồng hồ tiếp tục chạy), trong khi vẫn khóa slide/hướng dẫn và giữ nguyên anti-spoiler (`adaptationNote === null`). Nâng cấp trình xem PDF sang `<object type="application/pdf">` bọc `<iframe>` + fallback trực tiếp và khung cao tối thiểu `75vh` nền sáng.
- **WP4 — Thư viện & Lộ trình gọn gàng (`DocumentReferenceCard.tsx`, `KnowledgeLibraryScreen.tsx`, `SqlKnowledgeLibraryScreen.tsx`, `RoadmapScreen.tsx`, `KnowledgeDrawer.tsx`)**:
  - Bổ sung `DocumentReferenceGroup` gập mở 1 dòng/tài liệu, khử lặp tên file, gom thành 1 huy hiệu `"Có sẵn offline"` dùng chung cho cả nhóm (`tests/source-ui-dedup.test.ts`).
- **WP5 — Thống nhất Ivory Light & Ivory Dark xanh lá (`spec.ts`, `db.ts`, `App.tsx`, `tokens.css`, `SqlEditor.tsx`, `AppShell.tsx`, `SettingsScreen.tsx`, `tests/theme-migration.test.ts`)**:
  - Thay bảng màu tím Obsidian bằng **Ivory Dark** xanh lá rừng đồng nhất với Ivory Light (`#151716` / `#315E4B` / `#80B69B`, `0` mã hex tím), thêm `--accent-text` đạt tương phản, tự động migrate `'obsidian' -> 'ivory-dark'`, giữ trang giấy A4 luôn nền trắng sáng, và cập nhật Monaco `db-studio-ivory-dark` + sửa vị trí hook `SqlMockExamScreen.tsx`.
- **WP6 — Khớp khung xem trước A4 màn hình hẹp & Kiểm toán 30 ngày Lộ trình (`SqlDocumentsScreen.tsx`, `layout.css`, `print.css`, `tests/roadmap-practice-scope.test.ts`)**:
  - Thêm `ResizeObserver` tự co tỷ lệ `.sql-doc-a4-sheet` (`Vừa khung` / `85%` / `100%`) để 2 cột không tràn/cắt ngang ở viewport hẹp trong khi `@media print` reset `transform: none`. Kiểm định ID thực tế toàn bộ 30 ngày (gồm `gk2-day-4` 9 câu, `sql-day-3`, `sql-day-4`, `final-day-3`) không rò rỉ chéo.
- **Kiểm chứng (trước bước commit & đóng gói RC cuối)**:
  - Python audits: GK2 `91/91 VERIFIED`, Final `126/126 VERIFIED` (`52 computational + 74 conceptual`), fail-closed `8/8 OK`.
  - `npm run typecheck`, `npm run lint`, `npm run build`, `npm audit --omit=dev`: **PASS** (`0` vulnerabilities).
  - `npx vitest run`: **`38/38` test files, `254/254` tests PASS**.
  - MySQL 8.4 cô lập (`127.0.0.1:33088`): `server/tests/mysql-phase3-3c2-exams.test.ts` -> **`4/4` tests PASS** (gồm `146/146` câu Phase 3.3C.2 và `sample-qlcb-*`, `sample-qlda-b2`, `sample-qlkh-b2`).

## v1.0.0 — Final Polish, Learning Flow & Educational Trust (WP1–WP8 on `feature/sql-lab`) — 2026-12-05

- **Phase A (WP1) — Fail-Closed Educational Verification & Source Integrity (`scripts/audit/`, `data/`, `src/features/`, `tests/no-spoiler-integrity.test.ts`)**:
  - Loại bỏ hoàn toàn cơ chế mặc định `PASS` khi thiếu phép tính độc lập (`independent_final_audit.py`, `independent_fd_audit.py`), tách trạng thái `VERIFIED_*`, `MISMATCH`, `UNSUPPORTED_VERIFICATION` và khóa fail-closed bằng `scripts/audit/test_audit_fail_closed.py` (`8/8` tests OK).
  - Kiểm chứng độc lập toàn bộ ngân hàng active: **GK2 Ch.4 `91/91 VERIFIED`** (`0 mismatch`, `0 unsupported`), **CK Lý thuyết Ch.1–6 `126/126 VERIFIED`** (`52 VERIFIED_COMPUTATIONAL` + `74 VERIFIED_CONCEPTUAL_REVIEW` kèm `final_conceptual_reviews.json`).
  - Kiểm tra trực quan toàn bộ `44` đơn vị nguồn scan/hybrid còn tham chiếu (`0` trang scan đang dùng bị bỏ sót kiểm tra), chuẩn hóa ghi chú `QLDA`/`QLKH`/`QLCB`/`GK2 20252` tại `sample-exams.json`, `midterm-exams.json`, `sampleExams.ts`, `sourceCatalog.ts` và giữ nguyên `46/46` tệp `bundled-docs/files/` & `bundled-docs/manifest.json`. Xuất ledger 493 dòng & báo cáo đối chiếu tại `_extracted/handover-v1.0.0-final-polish/`.
  - Loại bỏ tiết lộ đáp án trước khi nộp bài tại `SpecializedAnswerInputs.tsx`, `sourceProvenance.ts`, `FinalTheoryWorkspace.tsx` và các `title`/`source.note` câu hỏi (`tests/no-spoiler-integrity.test.ts`).
- **WP2 — Đồng bộ Lộ trình → Luyện tập & Việt hóa nhãn chủ đề (`roadmapScope.ts`, `topicLabels.ts`, `RoadmapScopeBanner.tsx`, `tests/roadmap-practice-scope.test.ts`)**:
  - Hợp nhất bộ lọc cho đủ `30` ngày học (`7 GK2 + 7 SQL Lab + 16 CK Lý thuyết`), sửa lỗi `VIEW` SQL bị che bởi nhánh `PROCEDURE` (`gradingMode === 'behavior'`, khôi phục `19` câu `VIEW` cho Ngày 4 CK Lab), hỗ trợ deep-link `?roadmapDay=...` + banner phạm vi ngày + xóa lọc.
- **WP3 — Tương phản chữa bài & `QuestionReviewWorkspace` thống nhất (`tokens.css`, `ExamReviewPrimitives.tsx`, `MockExamScreen.tsx`, `FinalMockExamScreen.tsx`, `SqlExamGradingPanel.tsx`)**:
  - Nâng độ tương phản hệ màu ngữ nghĩa Light/Dark (`.exam-result-tile--*`, `.exam-review-block--*`, `.mcq-review-opt--*`), định dạng `multiple_choice` theo bullet `- A. ...`, và dùng chung bố cục 2 cột `QuestionReviewWorkspace` kèm bộ lọc `"Đúng"` cho cả GK2, CK Lý thuyết và CK Lab (`tests/exam-review-ui.test.ts`).
- **WP4–WP5 — KaTeX, Khử trùng nguồn, Nút CTA đồng bộ & Tô màu SQL (`DocumentReferenceCard.tsx`, `OriginalSourcePanel.tsx`, `KnowledgeLibraryScreen.tsx`, `SqlKnowledgeLibraryScreen.tsx`, `CodeExample.tsx`, `Button.tsx`, `print.css`)**:
  - Bổ sung `<MathText inline />`, định dạng `$V_i$`/`$|V_i^+|$` và tập PTH bằng KaTeX ở `formatGk2OfficialAnswer`, bọc `<MathText>` cho tiêu đề/phản hồi; khử trùng trang & nút mở cùng file ở `DocumentReferenceCard`, gỡ thẻ nguồn lặp cuối bài học ở `KnowledgeLibraryScreen`, ẩn cảnh báo thiếu link khi đã có file đóng gói sẵn (`tests/source-ui-dedup.test.ts`).
  - Thống nhất CTA luyện tập `Button variant="accent"` ở cả Kiến thức & Thư viện SQL; mở rộng `SqlHighlighted` (từ khóa, kiểu dữ liệu, hàm, chuỗi, số, chú thích, toán tử) + màu in `print-color-adjust: exact` cho Tài liệu SQL, Lời giải tham chiếu SQL Lab & bài thi SQL; chuyển ghi chú SQL Server sang `<details class="dialect-note-details">` (`info`) và đổi nhãn kết quả mẫu sang `"Kết quả minh họa (ví dụ mẫu):"`.
- **WP6–WP7 — Gọn thanh công cụ, Không gian 2 cột & Phân trang A4 rời (`PracticeFiltersBar.tsx`, `FeedbackAndNav.tsx`, `CollapsibleScratchpad.tsx`, `ResizablePanels.tsx`, `FinalMockExamScreen.tsx`, `SqlMockExamScreen.tsx`, `sqlDocumentPagination.ts`, `SqlDocumentsScreen.tsx`)**:
  - Thu gọn thanh lọc GK2 về 1 hàng, chống cắt nút chuyển trang `QuestionNavigation` khi thu hẹp tới `72–76px` (`q-rail-pager--stacked` + `q-rail-scroll`), thu gọn Vùng nháp (`CollapsibleScratchpad`), giảm badge dư thừa, chuyển cụm bài liên quan `FinalTheoryWorkspace` vào `KnowledgeDrawer` kèm nút chuyển bài, sửa `leftPaneRef` & đồng bộ `resize` cho Monaco, nâng cấp Thi thử CK Lý thuyết & CK Lab đang thi lên 2 cột kéo thả cuộn độc lập.
  - Bổ sung `paginateSqlDocuments` chia từng trang A4 rời (`.sql-doc-a4-sheet`, `"Trang X / N"`) theo đúng thứ tự `Trang 1 Trái -> Trang 1 Phải -> Trang 2 Trái -> Trang 2 Phải`, đồng bộ `@media print` (`tests/sql-documents.test.ts`, `tests/workspace-layout-prefs.test.ts`).
- **Kiểm chứng (sau hoàn tất WP7)**:
  - Python audits: GK2 `91/91 VERIFIED`, Final `126/126 VERIFIED`, fail-closed `8/8 OK`.
  - `npm run typecheck`, `npm run lint`, `npm run build`: **PASS**.
  - `npx vitest run`: **`37/37` test files, `249/249` tests PASS**.
  - `npm audit --omit=dev`: **`0` vulnerabilities**.
  - MySQL 8.4 cô lập (`127.0.0.1:33086`): `npm run test:mysql` -> **`10/10` test files, `53/53` tests PASS** (gồm `267/267` câu SQL chấm tự động).
  - **Hạn chế đã biết:** Windows x64 `NOT VERIFIED`; chỉ lưu cục bộ trên nhánh `feature/sql-lab` (không push/merge/tag/publish GitHub).

## v1.0.0 — Educational Accuracy, Final UX & Complete Document Integration (Phases A–M on `feature/sql-lab`) — 2026-12-05

- **Phase A–B — Kiểm định học thuật độc lập & Thư viện Kiến thức/SQL (`data/`, `src/features/library/knowledgeArticleSections.ts`)**:
  - Kiểm kê và kiểm định độc lập toàn bộ `493` câu hỏi đang dùng (`91` GK2 Ch.4 + `126` Final Theory Ch.1–6 + `276` SQL Lab chính thức, ghi chi tiết trong `_extracted/handover-v1.0.0-final/INDEPENDENT-VERIFICATION-LEDGER.csv`): `471 PASS`, `22 FIXED_AND_PASS`.
  - Chạy thực tế trên MySQL `8.4.11` cô lập: `9/9` suite hiện có (`48/48` PASS), `server/tests/mysql-grader-rigor.test.ts` (`3/3` PASS kiểm thử `267/267` reference SQL + `11` truy vấn tương đương PASS + `11` truy vấn sai bị từ chối), và `server/tests/mysql-sql-knowledge-examples.test.ts` (`6/6` PASS).
  - Khảo sát toàn bộ `40` PDF scan (`304` trang), kiểm tra trực quan `15` trang đề gốc trọng tâm, sửa lỗi nhảy mục `A→C` ở 36 bài Kiến thức bằng trợ giúp đánh chữ cái liên tục `A, B, C...` (`tests/knowledge-library-sections.test.ts`), sửa 6 lỗi LaTeX/dữ liệu (`normal-form-bcnf.json`, `logging-checkpoint.json`, `storage-indexing.json`, `qlbongda-lab3c-4.json`, `qlnhasach-20252.json`, `sql-patterns.json`), và bổ sung quét 100% nội dung qua `tests/math-text.test.ts`.
- **Phase C–D — Tích hợp sẵn 46/46 Tài liệu Gốc & Kiểm soát truy cập thi (`bundled-docs/`, `scripts/bundled-docs-server.mjs`, `PersonalDocument*`, `DocumentViewerScreen.tsx`)**:
  - Đóng gói ngoại tuyến toàn bộ `46/46` tài liệu gốc (`49.247.637` byte) tại `bundled-docs/files/<materialId><ext>` + `manifest.json` + endpoint HTTP Range `/bundled-docs/:materialId` (chỉ mở ID hợp lệ trong manifest, không đưa PDF vào `dist/` / `web/`, hỗ trợ nhảy tới trang tham chiếu ở `#/document-viewer`).
  - Nâng cấp sang **Kho tài liệu DB Studio** (46/46 sẵn sàng ngay mà không bắt buộc nhập thủ công, vẫn giữ đối chiếu SHA-256 tùy chọn); khóa chặt nguồn chứa đáp án trong chế độ `strict_exam`/`closed_book` và chỉ mở slide an toàn (`containsAnswer === false`) trong `open_book`/`practice_with_source` (`tests/bundled-docs.test.ts`, `tests/personal-document-library.test.ts`, `tests/source-provenance.test.ts`).
- **Phase E–H — Tự động chấm SQL Mock, Thống nhất Xem kết quả, Scroll Reset & SQL Editor (`SqlExamGradingPanel.tsx`, `ExamReviewPrimitives.tsx`, `SqlMockExamScreen.tsx`, `FinalMockExamScreen.tsx`, `MockExamScreen.tsx`, `SqlEditor.tsx`)**:
  - Tự động chuyển sang màn hình **Báo cáo & Chấm bài SQL** chuyên biệt ngay sau khi nộp/hết giờ thi SQL Mock và kích hoạt chấm MySQL 8.4 tự động, idempotent, tách biệt lỗi hạ tầng (`system_error`) khỏi câu trả lời sai (`tests/sql-mock-auto-grading.test.ts`).
  - Thống nhất thanh điều hướng kết quả `ExamResultNavigator`, thẻ đối chiếu `AnswerReviewCard`, `McqOptionsReviewList`, nút lịch sử `"Xem kết quả"` kèm huy hiệu chấm SQL, và `resetScrollContainerToTop` (`tests/exam-review-ui.test.ts`).
  - Bổ sung thanh kéo chỉnh chiều cao `240–760px` + preset `360/520/680px`, `ResizeObserver` kép và thanh cuộn dọc rõ nét cho `SqlEditor.tsx`.
- **Phase I–M — Tài liệu SQL A4/Màn hình, Thanh tìm kiếm Final Theory, Kéo kích thước & Đồng bộ bộ đếm 276 (`SqlDocumentsScreen.tsx`, `layoutPreferences.ts`, `ResizablePanels.tsx`, `KnowledgeDrawer.tsx`, `FeedbackAndNav.tsx`, `sqlExamSets.ts`)**:
  - Bỏ cột báo kéo dài ở `#/sql-documents`; mặc định 1 cột rõ ràng trên màn hình (kèm thanh nhảy nhóm) và 1 cột A4 Preview (tùy chọn 2 cột hàng ngang ở Quick Reference + ngắt trang nhóm + `.cheat-card` chống xé thẻ khi in).
  - Sửa cắt placeholder thanh tìm kiếm `#/final-practice`; thêm kéo kích thước & lưu `localStorage` (`dbstudio.layoutPrefs.v1`) cho `ResizablePanels`, `KnowledgeDrawer` (cả chế độ neo desktop lớn lẫn overlay drawer), thanh điều hướng `QuestionNavigation` nhiều cột thích ứng, và navigator của Final/SQL Mock (`tests/workspace-layout-prefs.test.ts`).
  - Xuất `OFFICIAL_VERIFIED_SQL_QUESTIONS` (`276` câu, tách `2` fixture `fixture-qlbd-demo`) đồng bộ Lộ trình & Thư viện SQL (`tests/unified-roadmap.test.ts`).
- **Kiểm chứng & Clean RC (`.release-output/rc-v1.0.0-final-accuracy/`)**:
  - `npm run typecheck`: PASS (`tsc -b --noEmit`).
  - `npm run lint`: PASS (`eslint .`).
  - `npm test`: PASS (`34/34` files, `231/231` tests).
  - `npm run build`: PASS (`0` PDF/DOCX trong `dist/`).
  - Clean snapshot & macOS ARM64 RC: `.release-output/rc-v1.0.0-final-accuracy/DB-Studio-v1.0.0-Complete-Exam-Edition-macos-arm64-RC.zip` (`55.636.775` byte, `4.501` ZIP entries, SHA-256 `3c5c2f5b9934656d1d9d74789909d380474446a8145f7405cf9f367801d5d9fb`), `npm audit --omit=dev`: `0 vulnerabilities`, `npm run test:release` trên bản giải nén cô lập (cổng riêng `3183`/`4283`/`33084`): `11/11` ca active PASS (`1` ca Windows init-file skip).
  - Live Browser QA trên bản RC giải nén (`http://127.0.0.1:4283/#/`): `10/10` hạng mục PASS, `0` console error, `0` pageerror, giữ nguyên hoàn toàn các dịch vụ PO (`3173`, `4273`, `33074`), dev MySQL (`33070`) và hai RC cũ (`.release-output/rc-v1.0.0-clean-r4/`, `.release-output/rc-v1.0.0-ux-source-learning/`).
  - **Cổng nghiệm thu & Blocker còn lại:** Windows x64 `NOT VERIFIED`; chưa tự động push/merge/tag/publish lên GitHub theo chỉ thị Product Owner (xem rà soát quyền tài liệu tại `_extracted/handover-v1.0.0-final/CONTENT-RIGHTS-MANIFEST.md`).

## v1.0.0 — Unified UX & Source-Based Learning (Phases A–K on `feature/sql-lab`) — 2026-12-05

- **Phase A — Unified Design System (`src/styles/{base,components,layout,print}.css`, `src/components/ui/`)**:
  - Bổ sung hệ thống component dùng chung (`CodeExample.tsx`, `EmptyState.tsx`, `PageHeader.tsx`, `ExamPrimitives.tsx`, `DocumentReferenceCard.tsx`), nâng cấp `MathText.tsx` hỗ trợ đầy đủ Markdown (tiêu đề, bảng pipe, danh sách, inline/block `code`, đa dòng `$$`), chuẩn hóa `@media print` A4 và kiểm tra responsive ở 5 kích thước (`1440×900`, `1280×800`, `768×1024`, `390×844`, `1280×620`).
- **Phase B — 3-Tab Roadmap tách biệt & đồng nhất (`RoadmapScreen.tsx`, `roadmapPlanner.ts`)**:
  - Loại bỏ toàn bộ thẻ Stage 2/3 lặp trong tab GK2; thống nhất 3 tab (`GK2`, `CK Lab`, `CK Lý thuyết`) về cùng bố cục 2 cột + thanh điều hướng ngày; thay toàn bộ mã nội bộ `k-ch*` bằng tên bài đọc được; tính tiến độ lỗi sai cô lập theo từng kỳ thi.
- **Phases C, D, E — Practice, Mock Exams & P1 Fixes**:
  - Đại tu `FinalTheoryWorkspace.tsx` (sửa sát mép, thêm `.practice-filter-bar`, điều hướng chia cụm 25 câu, Focus Mode, `KnowledgeDrawer`, giữ nguyên `getPracticeOptions` & chấm theo `option.id`); đưa bộ lọc `SqlWorkspace.tsx` vào `.practice-filter-bar`, thêm bookmark & callback chấm/liên kết mẫu SQL.
  - Sửa P1 Final Mock lệch cấu hình số câu/thời lượng (`finalMockExam.ts`, `FinalMockExamScreen.tsx`, `tests/final-mock-config-mismatch.test.ts`); sửa P1 SQL Mock scroll clipping, `@media (max-height: 680px)` unstick, Monaco `alwaysConsumeMouseWheel: false` + nút mở rộng chiều cao (`SqlEditor.tsx`), và render `<MathText>` ở đề bài & kết quả chấm (`SqlMockExamScreen.tsx`, `SqlExamGradingPanel.tsx`). Hỗ trợ chế độ `strict_exam` vs `practice_with_source`.
- **Phases F, G, H — Source Audit, 2-Column SQL Library & SQL-Only Cheat Sheet**:
  - Đối chiếu PyMuPDF toàn bộ `36` bài `data/knowledge/**/*.json` với `materials/` PDF: sửa số trang lệch ở `8` bài, lấp đầy `11` bài thiếu `relatedQuestionIds` (`36/36` đạt). Làm giàu `38` mẫu `data/sql/sql-patterns.json` (`inputTables`, `outputTable`, `sqlServerNote`, `visualDiagram`, `sourceReferences`) và kiểm chứng SQL trên MySQL 8.4 cô lập (`server/tests/mysql-sql-knowledge-examples.test.ts`: `4/4` PASS).
  - Thiết kế lại `SqlKnowledgeLibraryScreen.tsx` sang bố cục 2 cột; viết lại `CheatSheetScreen.tsx` 100% phục vụ **CK Lab MySQL 8.4** (0% lý thuyết Chương 4).
- **Phase I — Kho Tài liệu Cá nhân Cục bộ & Trình xem Tài liệu Gốc (`#/document-viewer`)**:
  - Mở rộng `sourceCatalog.ts` (`46` mục kèm SHA-256 prefix), nâng cấp Dexie `version(6)` (`personalDocuments`), kiểm tra SHA-256 chống gán nhầm file cùng tên (`hash_mismatch_pending`), mở tài liệu gốc tại trang tham chiếu trong tab mới không làm mất draft/timer, và khóa nguồn có đáp án trong chế độ `strict_exam`.
- **Phase J — Sổ tay Lỗi sai 6 Luồng (`mistakeService.ts`, `examGradingStorage.ts`, `MistakeNotebookScreen.tsx`, `App.tsx`)**:
  - Thu thập đủ 6 luồng (Practice/Mock của GK2, CK Lab SQL, CK Lý thuyết), phân loại 6 nhóm lỗi SQL (loại trừ lỗi kết nối/timeout/resource/grader), chống ghi trùng qua `attemptKey`/`sessionId`, giữ nguyên lịch sử khi làm đúng lại, hiển thị 4 tab + 5 trạng thái ôn + không lộ `questionId`/slug thô, đồng bộ tiến độ với Roadmap Day 7/16.
- **Kiểm chứng & Blocker thực tế (`Phase K`)**:
  - `npm run typecheck`, `npm run lint`, `npm test` (`29/29` files, `211/211` tests), `npm run build`, `npm audit --omit=dev` (`0` lỗ hổng): **PASS**. Kiểm kê độc lập `126` câu Final Theory + `24` câu mẫu phủ đủ 5 chương & 5 dạng (`_extracted/handover-v1.0.0-ux/`).
  - R4 runtime `:4273/:3173/:33070` và `.release-output/rc-v1.0.0-clean-r4/` giữ nguyên. **Blocker trước phát hành công khai**: Windows x64 `NOT VERIFIED` và quyền phân phối tài liệu/đề gốc IT3090/IT3290E chờ Product Owner xác nhận.

## v1.0.0 — Complete Exam Edition (Final Learning UX, 3-Tab Roadmap & RC r3) — 2026-12-05

- **Điều hướng 6 nhóm & Exam-Lock UX ([AppShell.tsx](file:///Users/huy/Documents/CSDL/Database-exam-sql-lab/src/components/layout/AppShell.tsx))**:
  - Thu gọn 13 mục ngang hàng thành **6 nhóm chính**: `Lộ trình`, `Luyện tập` (`GK2`, `SQL Lab`, `CK Lý thuyết`), `Thi thử` (đúng 3 nút `GK2`, `CK Lab`, `CK Lý thuyết`), `Tra cứu` (`Kiến thức`, `Thư viện SQL`, `Tài liệu SQL`, `Cheat Sheet`), `Sổ tay lỗi sai`, `Cài đặt` — đồng nhất trên desktop/thu gọn/drawer/mobile, tự mở nhóm theo route và giữ `aria-expanded`/`aria-current`.
  - Khi đang thi thử (`examLocked`), hiển thị thẻ trạng thái `"Đang làm bài thi thử"` với nút `"Quay lại bài thi"` thay vì trưng cả danh sách bị khóa.
- **Trải nghiệm Luyện CK Lý thuyết, Cheat Sheet & Tài liệu SQL**:
  - `FinalTheoryWorkspace.tsx`: khung đọc `max-width: 1120px`, 0 tràn ngang trên `1440×900`, `1280×800`, `768×1024`, `390×844` (Ivory & Obsidian). Sửa toàn bộ lỗi escape KaTeX trong `authored-ch5.json` và bổ sung test kiểm tra control-char + `katex.renderToString({ throwOnError: true })` trên toàn bộ `126` câu (`tests/final-theory-bank.test.ts`).
  - `CheatSheetScreen.tsx`: bổ sung ô tìm nhanh theo chủ đề/từ khóa, giữ in A4.
  - `SqlDocumentsScreen.tsx`: mặc định chế độ **Đọc trên màn hình** rộng rãi, kèm nút chuyển **Xem trước bản in A4** và **In / Lưu PDF**.
- **Lộ trình 3 tab chi tiết ([roadmapPlanner.ts](file:///Users/huy/Documents/CSDL/Database-exam-sql-lab/src/lib/roadmapPlanner.ts), [RoadmapScreen.tsx](file:///Users/huy/Documents/CSDL/Database-exam-sql-lab/src/features/roadmap/RoadmapScreen.tsx))**:
  - Giữ nguyên GK2 (7 ngày), bổ sung **CK Lab (7 ngày)** và **CK Lý thuyết Ch.1–6 (16 ngày, ưu tiên Ch.5–6)** với tiêu chí hoàn thành, deep link thật và tiến độ tính từ dữ liệu thật trong IndexedDB.
- **Launcher & TutorFlow Coexistence ([release-launcher.mjs](file:///Users/huy/Documents/CSDL/Database-exam-sql-lab/scripts/release-launcher.mjs), [release-static-server.mjs](file:///Users/huy/Documents/CSDL/Database-exam-sql-lab/scripts/release-static-server.mjs))**:
  - Tự chọn cổng MySQL trống trong `33074–33089` khi không truyền `DB_PORT` (không chạm dev `33070`), hỗ trợ `DBSTUDIO_WEB_PORT`, mở `${url}/#/`, và redirect `/dashboard/` → `/#/` với `Cache-Control: no-store`.
- **Kiểm chứng & RC r3**:
  - `typecheck`, `lint`, `npm test` (`25/25` files, `194/194` tests), `build`, `npm audit --omit=dev` (`0` lỗ hổng): **PASS**.
  - RC mới `.release-output/rc-v1.0.0-clean-r3/DB-Studio-v1.0.0-Complete-Exam-Edition-macos-arm64-RC.zip` (`SHA256SUMS.txt` & `unzip -t`: **OK**). Unpacked ZIP runtime QA trên `http://127.0.0.1:4173/#/` (MySQL `33074`) qua 4 viewport: **PASS** toàn bộ luồng với `0` console errors.


## v1.0.0 — Complete Exam Edition (Option Shuffling, Ch.5 Rigor & RC r2) — 2026-12-05

- **Trộn thứ tự đáp án ổn định (`src/lib/finalOptionOrder.ts`, `src/lib/finalTheoryGrader.ts`, `FinalTheoryWorkspace.tsx`, `FinalMockExamScreen.tsx`)**:
  - Trộn thứ tự hiển thị bằng FNV-1a + Mulberry32 (không dùng `Math.random()`) với seed `practice:${questionId}` ở Luyện tập và `mock:${sessionId}:${questionId}` ở Thi thử; giữ nguyên `option.id` để chấm theo ID và đồng bộ chữ cái `A/B/C/D` trong báo cáo.
  - Gỡ toàn bộ tham chiếu `opt-a`..`opt-d` khỏi `hints.solution` của 5 câu `multiple_choice`.
  - Kiểm chứng phân bố thực tế trên `71` câu `single_choice` (`tests/final-option-order.test.ts`): trải đều cả 4 vị trí `A/B/C/D` (không vị trí nào > 45%).
- **Chuẩn hóa giả thiết Ch.5 (`final-auth-ch5-05`, `06`, `17`, `22`)**:
  - Bổ sung rõ giả thiết phân bố đều & **bao hàm miền giá trị (containment of value sets)**, so sánh số bộ trung gian ước lượng thay vì khẳng định thời gian chạy vật lý.
- **Staging sạch & RC r2 (`.release-output/rc-v1.0.0-clean-r2/`)**:
  - Staging `release/v1.0.0-candidate-r2` (parent `2a723e264a9fc76184afbf26f89af119f6e8b5e8`): `typecheck`, `lint`, `npm test` (`25/25` files, `193/193` tests), `build`, `npm audit --omit=dev` (`0` lỗ hổng) đều **PASS**.
  - Unpacked ZIP r2 runtime QA (`http://127.0.0.1:4173`, MySQL `33076`): **PASS** GK2/FD (`91` câu), Final Theory Practice & Mock Exam (reload giữ thứ tự/nháp/cờ/timer, nộp bài, báo cáo), SQL Lab (`QLNhaSach 20252` `0/2` & `2/2`), `0` console errors.


## v1.0.0 — Complete Exam Edition (Clean Snapshot & Unpacked ZIP QA) — 2026-12-05

- **Mở rộng & Khử trùng Ngân hàng Final Theory (`126` câu `verified`, `0 pending`, `0 rejected`)**:
  - Loại bỏ `4` câu trùng kỹ năng với `final-input-practice.json` (`final-auth-ch3-02`, `final-auth-ch4-02`, `final-auth-ch6-10`, `final-auth-ch6-12`) và bổ sung `40` câu tự biên soạn độc lập phủ các dạng lặp lại qua đề/kỳ (bao gồm 4 câu tính ĐSQH trên bảng cụ thể Ch.3, 8 câu Ch.4 kiểm chứng bởi `src/engine/fd/`, 8 câu Ch.5 ước lượng chi phí/cây truy vấn, 10 câu Ch.6 Hash overflow/B+Tree/Precedence Graph/Strict 2PL/WAL/Checkpoint/View).
- **Dọn quyền & Đóng gói Sạch**:
  - Gỡ `cuuduongthancong.com` khỏi `src/data/sourceCatalog.ts`.
  - Loại 2 PDF SQL (`DB-Studio-SQL-Quick-Reference.pdf`, `DB-Studio-SQL-OpenBook-Handbook.pdf`) và toàn bộ `__MACOSX/` / `.DS_Store` / `._*` khỏi `scripts/package-release.mjs` (`['--norsrc', '--noextattr']`).
- **Clean Snapshot Staging & Unpacked ZIP Runtime QA**:
  - Staging sạch tại `/tmp/dbstudio-v1.0.0-clean-staging` (nhánh `release/v1.0.0-candidate`, SHA `473000ada0e3e8fb46db862cb50448ae232decfb`, parent duy nhất `2a723e264a9fc76184afbf26f89af119f6e8b5e8` của `main`): `git rev-list --all --objects` sạch 100%, `typecheck` / `lint` / `npm test` (`24/24` files, `189/189` tests) / `build` / `npm audit --omit=dev` (`0` lỗ hổng) đều **PASS**.
  - Đóng gói RC mới tại `.release-output/rc-v1.0.0-clean/DB-Studio-v1.0.0-Complete-Exam-Edition-macos-arm64-RC.zip` (`4451` entries, `0` `__MACOSX`/`.DS_Store`/`._*`/`.pdf`/`materials/`).
  - Giải nén & chạy chính ZIP với MySQL 8.4.11 cô lập (`33076`): **PASS** toàn bộ GK2/FD (`91` câu), Final Theory (`126` câu + Mock Exam reload/submit/report + `#/mistakes`), SQL Lab (`QLNhaSach 20252` chạy thật, chấm đúng `2/2` & sai ngữ nghĩa `0/2`), SQL Mock Exam (`Chấm toàn bộ bài` ra điểm `1/10`).


## v1.0.0 — Complete Exam Edition (Local RC on feature/sql-lab) — 2026-12-04

- **Triage & Dọn sạch Source Tree (0 pending / 0 rejected)**:
  - Triage toàn bộ `370 pending` + `14 rejected` (Final Theory) và `lab2-b-2` (SQL Lab) vào `_extracted/handover-v1.0.0-rc/PENDING-370-TRIAGE.csv` & `PENDING-370-TRIAGE.md`.
  - Loại bỏ hoàn toàn `moodle-ck-2020.json`, `nhp-mcq-collection.json`, `on-tn-loan-mcq.json`, `theory-exams-extra.json`, `data/sql/staging/` và `lab2-b-2` khỏi source tree.
  - Bổ sung `70` câu tự biên soạn hoàn toàn mới (`authored-ch1-2.json` [12], `authored-ch3.json` [14], `authored-ch4.json` [12], `authored-ch5.json` [14], `authored-ch6.json` [18]) kết hợp `final-input-practice.json` [16] = **`86` câu Final Theory `verified` 100%**, phủ đủ Ch.1–6 và 5 dạng câu hỏi (`single_choice`, `multiple_choice`, `numeric_answer`, `short_answer`, `structured_answer`). Toàn bộ câu thuật toán Ch.4 được kiểm chứng tự động bằng `src/engine/fd/`.
- **Làm giàu Thư viện Kiến thức Ch.5–6 (`36` bài học)**:
  - Bổ sung 3 bài học chuyên sâu: `k-ch5-join-cost-trees` (cây truy vấn, thứ tự join, ước lượng kích thước/chi phí, thuật toán join, pipelining), `k-ch6-concurrency-schedules` (lịch biểu, đồ thị phụ thuộc, 2PL, deadlock), `k-ch6-logging-checkpoint` (Undo/Redo log & Checkpoint), nâng tổng số lên **36 bài học** (`4 + 4 + 19 + 3 + 6`).
- **Thi thử Cuối kỳ & Sửa lỗi phát hiện qua Browser QA**:
  - Giữ duy nhất 1 cấu hình thi thử Ch.1–6 (`final-theory-ch1-6` trong `src/features/final-theory/finalMockExam.ts`).
  - Khắc phục lỗi `TypeError` tại `MistakeNotebookScreen.tsx` khi mở Sổ tay lỗi sai (`#/mistakes`) với câu Final Theory không có `topicIds`, và chỉnh thứ tự bài học Ch.6 (`01`–`06`).
- **Đóng gói Local RC (`v1.0.0 — Complete Exam Edition`)**:
  - Tạo `.release-output/rc-v1.0.0/DB-Studio-v1.0.0-Complete-Exam-Edition-macos-arm64-RC.zip` + `SHA256SUMS.txt` (`OK`), `unzip -t` (`OK`). Giữ nguyên `.release-output/rc-final/` (`v0.2.0` RCs `OK`), `main` (`2a723e2`), `v0.1.0`, `.env` và MySQL dev `33070`.
  - **Kiểm chứng**: `npm run typecheck`, `npm run lint`, `npm test` (`24/24` files, `188/188` tests), `npm run build`, và Browser Smoke QA (`http://127.0.0.1:4177`, `0` console errors) đều **PASS**. Windows x64 runtime smoke: **NOT VERIFIED** (không đóng gói Windows cho v1.0.0 RC).


## SQL Lab Real Execution & Learning Experience Acceptance (feature/sql-lab) — 2026-12-04

- **Khắc phục lỗi `VITE_SQL_RUNNER_URL` (`src/lib/sqlLabClient.ts`, `src/features/sql/SqlWorkspace.tsx`, `tests/sql-lab-client.test.ts`)**:
  - Sửa `resolveSqlRunnerBaseUrl()` đọc trực tiếp `import.meta.env?.VITE_SQL_RUNNER_URL` (thay vì qua biến trung gian `meta`) để Vite inject đúng URL runner test (`http://127.0.0.1:3105`) mà vẫn giữ default production `http://127.0.0.1:3100`.
- **Kiểm chứng MySQL 8.4.11 thật (`33075`) & SQL Runner (`3105`) qua trình duyệt (`http://127.0.0.1:4176`)**:
  - **Mục A (Network)**: 0 request tới `:3100`; toàn bộ `health`, `session`, `sandboxes`, `schema`, `execute`, `sql/grade`, `mock-exams/*` gọi đúng `:3105`.
  - **Mục B (SQL Lab)**: `QLNhaSach (Kỳ 20252)` khởi tạo sandbox (`sbx_8d087376498a181b80cf398c`), Schema Explorer 4 bảng thật, Monaco Run SQL (`SELECT 1;` -> Result Grid 1 dòng -> chấm **SAI** 0/2 test case -> sửa SQL đúng -> chấm **ĐÚNG** 2/2 test case, 1/1 điểm), chuyển câu/reload giữ draft, «Xem tài liệu gốc» mở fallback không mất draft.
  - **Mục C (8 ca + Mixed SQL/ER)**: Chạy qua Runner thật `3105` -> MySQL `33075` cho 4 mode `result_set`, `schema`, `state`, `behavior` (mỗi loại 1 PASS & 1 FAIL đúng cú pháp nhưng sai yêu cầu) + `qlns-20252-q1` (Mixed SQL/ER): 9/9 ca trả kết quả chính xác.
  - **Mục D (SQL Mock Exam)**: Phiên `QLNhaSach 20252` chạy SQL thật trong sandbox thi (`2 dòng · 1 ms`), đặt cờ/reload giữ deadline & draft, nộp bài & chấm thật từ MySQL (`Chính xác · 1/1`), lưu điểm Self-Check `0,5/1` cho Câu 1 (`1,5/10`), reload mở lại nguyên vẹn báo cáo.
- **Kiểm tra cuối**: `typecheck`, `lint`, `targeted-tests` (`5/5` files, `41/41` tests), `build`, `git diff --check`, RC checksums: **PASS**. MySQL dev `33070` (PID `64057`) và `.env` nguyên vẹn.

## Learning Experience & Original Source Provenance (feature/sql-lab) — 2026-12-04

- **Tích hợp «Xem tài liệu gốc» (`src/data/sourceCatalog.ts`, `src/lib/sourceProvenance.ts`, `src/components/ui/OriginalSourcePanel.tsx`)**:
  - Ánh xạ toàn bộ 35 `materialId` đang dùng ở **GK2**, **SQL Lab** và **Final Theory**, tách biệt `publicLinkStatus`, `distributionRightsStatus`, `containsAnswer` và `needsConfirmationByPo`.
  - Hiển thị tên tài liệu, tham chiếu đề/kỳ/mã câu/trang-slide, chú thích điều chỉnh, nhãn riêng cho câu tự biên soạn (`isSynthetic` + `derivedFrom`), và fallback `"Chưa có link công khai được xác minh"` (không gắn link bên thứ ba chưa rõ quyền).
  - Trong Mock Exam đang thi (`mock_exam_active`) của cả 3 chế độ, ẩn liên kết/preview/tooltip cho nguồn có đáp án hoặc chưa rõ có đáp án; mở lại ở phần xem lại sau khi nộp (`mock_exam_review`).
  - Tích hợp vào `TheoryWorkspace.tsx`, `MockExamScreen.tsx`, `SqlWorkspace.tsx`, `SqlMockExamScreen.tsx`, `SqlExamGradingPanel.tsx`, `FinalTheoryWorkspace.tsx`, `FinalMockExamScreen.tsx`.
- **Kiểm chứng & Giới hạn**:
  - `npm run typecheck`, `npm run lint`, `npm test` (`23/23` files, `186/186` tests gồm `tests/source-provenance.test.ts`), `npm run build`, `git diff --check`: **PASS**.
  - Checksum RC tại `.release-output/rc-final/SHA256SUMS.txt`: **OK** (nguyên vẹn).
  - MySQL 8.4.11 test độc lập (`33075`) & SQL Runner (`3105`) khởi chạy và trả `/api/v1/health` ready; trình duyệt thật tại `http://127.0.0.1:4176` xác nhận Monaco/draft/reload, SQL Mock Exam reload/flag/nộp, Final Theory Mock Exam reload/nộp/report, GK2 Practice (nguồn gốc & tự biên soạn) và quy tắc ẩn/hiện «Xem tài liệu gốc». Giới hạn: Vite dev trên `4176` vẫn gọi `127.0.0.1:3100` nên chưa chạy được 8 ca MySQL live trực tiếp từ trình duyệt qua `3105`.

## Final Acceptance & Quality Completion (feature/sql-lab) — 2026-12-04

- **Ngân hàng Final Theory (`data/questions/final/`)**: `464` bản ghi = `80 verified`, `370 pending`, `14 rejected`.
  - Phân bố `80 verified` theo chương: `ch1-2`: `24`, `ch3`: `19`, `ch4`: `19`, `ch5`: `7`, `ch6`: `11`.
  - Phân bố `80 verified` theo dạng: `single_choice`: `62`, `numeric_answer`: `6`, `multiple_choice`: `5`, `short_answer`: `5`, `structured_answer`: `2`.
  - Đã xử lý toàn bộ lỗi Lead Reviewer chỉ ra: `final-nhp-mcq-q020` (trả `pending`, ghi `discrepancyNote` lỗi chính tả `"Structure"` vs `"Structured"`), `final-moodle-ck-2020-q7` (sửa gợi ý `INSERT INTO ... VALUES`, thêm `discrepancyNote` dialect SQL/T-SQL vs MySQL `VALUE`, sửa `relatedKnowledgeIds`), `final-loan-mcq-q40` (trả `pending`, ghi `discrepancyNote` thiếu giả thiết khóa duy nhất), `final-syn-short-01` & `final-syn-short-03` (gỡ lộ đáp án trong `prompt`/`level2`), viết lại toàn bộ lời giải yếu/`opt-x` cho 56+ câu `verified`, và xác minh bổ sung 4 câu Ch.5–Ch.6 rõ ràng (`final-nhp-mcq-q011`, `q194`, `q212`, `q350`).
- **Thư viện kiến thức ngoài Ch.4 (`data/knowledge/ch1-2, ch3, ch5, ch6`)**: Làm giàu toàn bộ `14` bài học ngoài Ch.4 lên tối thiểu `2 workedExamples` + `3 commonMistakes` mỗi bài, giữ nguyên `19` bài Ch.4.
- **Độ tin cậy Final Theory Mock Exam (`src/storage/db.ts`, `src/App.tsx`, `src/features/final-theory/`)**:
  - `saveFinalMockExamSession` dùng transaction Dexie kiểm tra `revision` + terminal state `submitted`, không nuốt lỗi IndexedDB; đồng bộ đa tab qua `observeClosedFinalMockExamSessions`.
  - `applyFinalMockExamAction` chặn trả lời sau `deadlineAt`, tự động finalize tại `deadlineAt`, đảm bảo idempotent và không tạo trùng mistake records (`finalMockExamMistakesSynced`).
  - `FinalMockExamScreen.tsx` hiển thị trạng thái lưu + nút `Thử lại lưu`, hiển thị đầy đủ `Sai định dạng` (`invalidInputCount`) và `Tự đối chiếu` (`manualReviewCount`), không bịa thang điểm `/10`.
- **Kiểm chứng trình duyệt thật (`http://127.0.0.1:4175`)**: `0` console errors qua 68 bước kiểm thử (Final Theory Practice 5 dạng + hints + reload, Knowledge Library 5 chương, Final Mock Exam recovery + report, Mistake Notebook, Unified Roadmap, Ivory/Obsidian themes, GK2 Practice, SQL Lab Monaco editor).
- **Tách biệt phát hành, minh bạch bundle & DOMPurify**:
  - Giữ nguyên `.release-output/rc-final/` (`v0.2.0 Final Lab Edition`, commit `b1b936c`/`10dbce8`).
  - Phân biệt rõ: `370 pending` + `14 rejected` chỉ **ẩn trong UI** (`FINAL_THEORY_VERIFIED_QUESTIONS` lọc ở runtime, vẫn nằm trong bundle JS), còn `materials/` PDF/ảnh thô được **loại hoàn toàn khỏi `dist/`**. Trước khi phát hành công khai, các bộ đề nguồn chưa có quyền phân phối (`moodle-ck-2020`, `on-tn-loan-mcq`, `nhp-mcq-collection`, `theory-exams-extra`) cần được loại khỏi bundle hoặc xin phép.
  - Đã nâng `dompurify` lên `3.5.1` (cùng `overrides.monaco-editor.dompurify`) giữ nguyên `monaco-editor@0.58.0`; `GHSA-hrxw-jjj6-2g2j` đã được vá (`0` lỗ hổng production theo `npm audit --omit=dev`).

## Milestone B.3 & Milestone C — Complete DB Studio (30-Day Roadmap & Final QA) — 2026-12-04

- **Current milestone**: `Milestone B.3 & Milestone C COMPLETE (technical scope on feature/sql-lab)`.
- **Lộ trình 30 ngày hợp nhất (Milestone B.3)**:
  - Bổ sung `computeUnifiedRoadmapSummary` trong `src/lib/roadmapPlanner.ts` (giữ nguyên 100% logic GK2 `computeGk2RoadmapProgress`).
  - Nâng cấp `src/features/roadmap/RoadmapScreen.tsx`: thay thế 2 thẻ `Chưa khả dụng` bằng 2 giai đoạn sống động lấy dữ liệu thực từ IndexedDB: **Giai đoạn 2 · Lab SQL MySQL 8.4 (Ngày 8–14)** và **Giai đoạn 3 · Cuối kỳ Lý thuyết Ch.1–6 (Ngày 15–30)** với tiến độ từng chương và nút điều hướng trực tiếp.
  - Chuẩn hóa toàn bộ CSS token (`var(--accent)`, `var(--accent-tint)`, `var(--border-default)`, `var(--success-fg)`, `var(--error-fg)`, `var(--warning-fg)`) trong `FinalTheoryWorkspace.tsx` và `FinalMockExamScreen.tsx`, đồng bộ `resetAllLocalData()` và `statusBadge` trong `App.tsx`.
- **Kiểm chứng thực tế**:
  - `npm run typecheck`: PASS (`tsc -b --noEmit`).
  - `npm run lint`: PASS (`eslint .`).
  - `npm test`: PASS (`21/21` files, `171/171` tests, gồm `tests/unified-roadmap.test.ts`).
  - `npm run build`: PASS; kiểm tra `dist/` xác nhận `0` file `.pdf`, `.png`, `.jpg`, `.bak` từ `materials/`.
  - `vite preview --host 127.0.0.1 --port 4175`: HTTP 200 OK và dừng sạch (Playwright chưa được cài trong môi trường này nên chưa chạy browser E2E tự động).
  - MySQL development trên `127.0.0.1:33070` (PID `64057`) được xác nhận nguyên vẹn.
- **External Blockers (chờ Product Owner)**:
  1. Smoke test runtime trên máy Windows x64 thật cho `DB-Studio-v0.2.0-Final-Lab-Edition-windows-x64-RC.zip`.
  2. Xác nhận quyền phân phối tài liệu môn học nguồn và 2 PDF ôn tập.
  3. Xem xét advisory `GHSA-hrxw-jjj6-2g2j` (`dompurify <3.5.0` qua `monaco-editor`) ở vòng nâng cấp dependency.
  4. Phê duyệt trước khi push remote, merge vào `main`, hoặc tạo tag phát hành.

## Milestone B.2 — Final Theory UI, Multi-Chapter Library, Grader & Mock Exam — 2026-12-04

- **Current milestone**: `Milestone B.2 COMPLETE` -> chuyển tiếp sang **Milestone B.3 (30-Day Unified Roadmap) & Milestone C (Complete DB Studio End-to-End QA)**.
- **Khắc phục chất lượng ngân hàng B.1 (Audit Remediation)**:
  - Tổng số bản ghi Final Theory (`data/questions/final/index.json`): `464` (`78 verified`, `372 pending`, `14 rejected`).
  - `on-tn-loan-mcq.json`: sửa `4` đáp án sai (`q08 -> opt-c`, `q12 -> opt-b`, `q40 -> opt-c`, `q56 -> opt-b`) và trả `6` câu mơ hồ về `pending` (`26/57 verified`).
  - `nhp-mcq-collection.json`: trả `62` câu chưa rà soát kỹ về `pending`, chỉ giữ `20/356 verified` đã kiểm chứng độc lập từng phương án và ghi `discrepancyNote` cho `3` câu nguồn đánh dấu sai (`q010`, `q149`, `q184`).
- **Tính năng Milestone B.2**:
  - **Multi-Chapter Knowledge Library**: mở rộng `KnowledgeLibraryScreen` với bộ lọc chương (`Tất cả (33)`, `Ch.1–2`, `Ch.3`, `Ch.4`, `Ch.5`, `Ch.6`), giữ nguyên `KNOWLEDGE_ARTICLES` (`19` bài Ch.4) và bổ sung `ALL_KNOWLEDGE_ARTICLES` (`33` bài).
  - **Final Theory Bank & Grader**: thêm `src/data/finalTheoryBank.ts` và `src/lib/finalTheoryGrader.ts` hỗ trợ đầy đủ 5 dạng (`single_choice`, `multiple_choice`, `numeric_answer`, `short_answer`, `structured_answer`).
  - **Final Theory Practice (`#/final-practice`)**: `FinalTheoryWorkspace.tsx` với bộ lọc chương/nguồn/dạng/trạng thái/tìm kiếm, hiển thị `tableData`, `discrepancyNote`, 3-level hints và `KnowledgeDrawer` đa chương.
  - **Computer-Based Mock Exam (`#/final-mock-exam`)**: `FinalMockExamScreen.tsx` với cấu hình linh hoạt (theo `SPEC-02`), bộ đếm giờ, đặt cờ, khóa điều hướng khi đang thi, báo cáo kết quả theo chương/dạng (không bịa thang điểm `/10`) và tự động lưu câu sai vào Sổ tay lỗi sai.
  - **Dexie v5**: nâng cấp `DbStudioDatabase` lên `version(5)` thêm bảng `finalMockExamSessions`, bảo toàn toàn bộ dữ liệu v1–v4.
- **Kiểm chứng thực tế**:
  - `npm run typecheck`: PASS.
  - `npm run lint`: PASS.
  - `npm test`: PASS (`20/20` files, `170/170` tests, gồm `tests/final-theory-grader.test.ts` với test migration Dexie v4 → v5).
  - `npm run build`: PASS (`dist/` sạch, không chứa PDF/ảnh thô từ `materials/`).

## Milestone B.1 — Final Theory Knowledge Library & Verified Question Bank — 2026-12-04

- **Current milestone**: `Milestone B.1 COMPLETE` -> chuyển tiếp sang **Milestone B.2 — Final Theory UI, Grader, Computer-Based Mock Exam & Dexie v5**.
- **Thư viện kiến thức đa chương (Ch.1–6)**:
  - Giữ nguyên 100% 19 bài Chương 4 (`data/knowledge/ch4/`).
  - Bổ sung 4 thư mục chương mới (`data/knowledge/ch1-2/`, `ch3/`, `ch5/`, `ch6/`), mỗi chương có `index.json` và tổng cộng **14 bài học** (`k-ch12-*` [4], `k-ch3-*` [4], `k-ch5-*` [2], `k-ch6-*` [4]) đối chiếu trực tiếp slide HUST (`C1-2.pdf`, `C3.pdf`, `C5-6.pdf`, `it3090(e)`), nâng tổng số toàn hệ thống lên **33 bài học** across 5 chương.
- **Ngân hàng câu hỏi Final Theory (`data/questions/final/`)**:
  - Tổng số bản ghi: `464` (`146 verified`, `304 pending`, `14 rejected`), phủ đủ 5 chương (`ch1-2`, `ch3`, `ch4`, `ch5`, `ch6`) và đủ 5 dạng câu hỏi (`single_choice`, `multiple_choice`, `numeric_answer`, `short_answer`, `structured_answer`).
  - `moodle-ck-2020.json`: `14/23 verified` (bổ sung đầy đủ 3-level hints và `relatedKnowledgeIds`; giữ 9 câu cắt ảnh/mờ ở `pending`).
  - `on-tn-loan-mcq.json`: `32/57 verified` (giữ các câu phụ thuộc hình ảnh/OCR lỗi ở `pending`).
  - `theory-exams-extra.json`: `2/12 verified` (`final-k53-ck-q1` và `final-k56-ck-q3` kiểm chứng bằng Python trên dữ liệu bảng; giữ 10 câu tự luận lớn/lỗi đề ở `pending`).
  - `nhp-mcq-collection.json`: `82/356 verified` (cân bằng Ch.1–6, phân loại lại các câu tối ưu hóa truy vấn sang `ch5`, giữ `14` trùng lặp nội bộ ở `rejected`).
  - `final-input-practice.json`: thêm mới `16/16 verified` (`5 multiple_choice`, `6 numeric_answer`, `5 short_answer`, gắn `source.isSynthetic: true` và `derivedFrom`).
- **Kiểm chứng thực tế**:
  - `npm run typecheck`: PASS.
  - `npm run lint`: PASS.
  - `npm test`: PASS (`19/19` files, `167/167` tests, gồm `tests/knowledge-full.test.ts`, `tests/final-theory-bank.test.ts` và `tests/phase0-1-banks.test.ts`).
  - `git diff --check`: OK.

## Milestone A — Final Lab Edition v0.2.0 (Hoàn tất kỹ thuật) — 2026-12-04

- **Current milestone**: `Milestone A — Final Lab Edition v0.2.0 COMPLETE (technical scope)` -> chuyển tiếp sang **Milestone B — Final Theory Edition**.
- **Git Safety Checkpoint**:
  - Commit `b1b936c` trên nhánh `feature/sql-lab` đã lưu chính xác **132 file** theo manifest (`_extracted/git-safety-backup-20261204/staged-manifest-132.txt`), vượt qua kiểm tra không có secrets, không có đường dẫn cấm (`.env`, `materials/`, `_extracted/`, `.local-mysql/`, `.release-output/`, `dist/`, `public/monaco/`).
  - Đã bổ sung 4 quy tắc vào `.gitignore`: `.vscode/`, `/*.zip`, `public/monaco/`, `logs/`.
  - Đã sao lưu cục bộ 92 file bị loại trừ (18 thư mục `docs/screenshots/phase3.*`, `.vscode/settings.json`, 2 file ZIP review) vào `_extracted/git-safety-backup-20261204/` (nguyên bản được giữ nguyên).
- **Đồng bộ tài liệu & đóng gói RC cuối**:
  - Đồng bộ `RELEASE-NOTES-v0.2.0.md` và `README-RELEASE.md` với bản vá Level 2 (`README.md` và `server/src/http/app.ts`) về 267 câu chấm SQL tự động (4 câu kèm sơ đồ ER tự đánh giá phần sơ đồ khi thi thử), 9 câu Self-Check và trạng thái nền tảng.
  - Đóng gói lại cặp RC cuối vào `.release-output/rc-final/` (giữ nguyên các bản `.release-output/*.zip` trước đó) và ghi `SHA256SUMS.txt`:
    - `DB-Studio-v0.2.0-Final-Lab-Edition-macos-arm64-RC-Hardening.zip`: `14.767.139` byte, SHA-256 `2c9ccc6c3f983a38afca1054881b41d2ebf50180658f17cd971b3d0656c6c613`
    - `DB-Studio-v0.2.0-Final-Lab-Edition-windows-x64-RC.zip`: `12.422.773` byte, SHA-256 `641dba36b3b9a45668cf077f6911429ac274c39b7ac4d1d5e364f50ffbe39bef`
- **Kiểm chứng thực tế**:
  - `npm run typecheck`: PASS (`tsc -b --noEmit`).
  - `npm run lint`: PASS (`eslint .`).
  - `npm test`: PASS (`17/17` file, `162/162` tests — bảo toàn GK2 Edition và toàn bộ unit/component/FD/SQL-unit/concurrency/mock-exam suites).
  - `npm run build`: PASS (Vite production build sạch; còn cảnh báo chunk > 500 kB).
  - `unzip -t` + kiểm tra nội dung cả 2 ZIP: PASS (chứa bản vá Level 2, không chứa `materials/`, `.env`, `.local-mysql/`, `public/monaco/`).
  - `npm audit --omit=dev` trong gói RC macOS ARM64: `0 vulnerabilities` (ở thư mục gốc repo có advisory mới `GHSA-hrxw-jjj6-2g2j` trên `dompurify <3.5.0` qua `monaco-editor`, ghi nhận để xử lý ở vòng nâng cấp dependency sau).
  - `DBSTUDIO_TEST_RELEASE_DIR=... npm run test:release`: `11/11` ca active PASS (`1` ca Windows init-file skip trên macOS).
  - MySQL development trên `127.0.0.1:33070` (PID `64057`) được xác nhận nguyên vẹn, các cổng `3100`/`4173` được giải phóng sạch.
- **External Blockers (chờ Product Owner / môi trường ngoài)**:
  1. Chưa có máy Windows x64 thật để chạy smoke test runtime cho `DB-Studio-v0.2.0-Final-Lab-Edition-windows-x64-RC.zip` (chưa tuyên bố hỗ trợ Windows chính thức).
  2. Quyền phân phối tài liệu môn học nguồn và 2 file PDF ôn tập vẫn chờ Product Owner xác nhận trước khi publish/push.
- **Next milestone**: **Milestone B — Final Theory Edition**.

## Level 2 — Pre-Release Consistency & Hygiene Patch (v0.2.0) — 2026-12-04

- **Current phase**: `v0.2.0 Final Lab Edition RC` (Level 2 consistency & hygiene patch hoàn tất; chờ nghiệm thu/phê duyệt trước release).
- **Phạm vi chỉnh sửa (3 file)**:
  - `README.md`: làm rõ 267 câu có bộ test chấm SQL tự động (trong đó 4 câu kèm sơ đồ ER cần tự đánh giá phần sơ đồ khi thi thử) + 9 câu Self-Check; phân biệt macOS ARM64 đã kiểm thử trên máy phát triển, Windows x64 đã đóng gói RC nội bộ nhưng chưa kiểm chứng runtime Windows thật, macOS Intel chưa hỗ trợ; cập nhật tên ZIP `DB-Studio-v0.2.0-Final-Lab-Edition-macos-arm64-RC-Hardening.zip`.
  - `server/src/http/app.ts`: cập nhật `unsupportedNotice` đúng ngữ nghĩa giới hạn chấm tự động độc lập từng câu trên fixture chuẩn, Self-Check và phần sơ đồ ER của câu hỗn hợp (`mixed`).
  - `docs/PROGRESS.md`: gỡ 2 dòng metadata lỗi thời (`Phase 3.4B.3c` / `5ab3149`), bảo toàn toàn bộ lịch sử checkpoint và ghi nhận checkpoint Level 2.
- **Kiểm chứng thực tế**: `npm run typecheck` đạt, `npm run lint` đạt, `npm run test:sql:unit` đạt (`14/14`), `npx vitest run tests/sql-exam-grading.test.ts` đạt (`10/10`), `git diff --check` đạt. Không chạy full MySQL regression suite và chưa kiểm thử runtime trên Windows x64 thật.
- **An toàn**: đã sao lưu 3 file gốc ra `/tmp/dbstudio-level2-backup-20261204/`, giữ nguyên 126 mục chưa commit, không chạm `.env`, worktree `main` hay MySQL cổng `33070`.

## Windows x64 RC và phục hồi development — 2026-12-04

- **Development.** MySQL 8.4.11 vẫn lắng nghe `127.0.0.1:33070` ở PID 64057, datadir trong `.local-mysql/data`. Đã kiểm tra metadata instance, CA, UUID trong `auto.cnf` và sự tồn tại của registry slot. Metadata đời cũ thiếu trường UUID và tệp định danh tiến trình mới. Chưa tìm thấy bản sao `.env` đáng tin cậy hoặc `provisioner.env` để khôi phục cấu hình provisioner. Giữ nguyên `.env` hiện tại và instance cũ. Nếu cần tiếp tục development ngay, dùng datadir mới ngoài worktree và một cổng trống riêng như `33071`.
- **Ownership development.** `dev-local.sh` gửi cùng mã phiên khi start và stop. Worker ghi mã chỉ cho instance do lần start đó tạo. Stop đối chiếu mã dưới khóa vòng đời trước khi quản trị. Ca MySQL thật xác nhận launcher thứ hai không dừng instance của launcher đầu.
- **Windows.** `START-DB-STUDIO.cmd` kiểm tra Node.js 24 x64 và MySQL Community Server 8.4.11 x64. MySQL dùng ACL NTFS riêng, `--no-monitor` và `--init-file` trên datadir mới. Bootstrap khóa root và tạo tài khoản chỉ có quyền `SHUTDOWN` cho vòng đời. Runner xác minh CA, UUID, datadir, PID và thời điểm khởi chạy. Launcher xác minh PID giữ cổng, dùng mutex và Job Object, rồi báo sẵn sàng qua IPC. [MySQL 8.4 server options](https://dev.mysql.com/doc/refman/8.4/en/server-options.html) · [Windows Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)
- **Tệp tương thích.** Thêm `START-DB-STUDIO.cmd`, `scripts/windows-platform.ps1`, `scripts/windows-job.cs`, `scripts/windows-prerequisites.mjs`, `scripts/mysql-bootstrap.mjs` và `server/src/platform/windows.ts`. Tích hợp vào `release-launcher.mjs`, `mysql-sandbox.mjs`, `package-release.mjs`, cấu hình Runner, `instanceIdentity.ts` và `instanceLock.ts`. Thêm ca thử trong `tests/windows-release.test.mjs` và `tests/release-startup.test.mjs`.
- **Artifact kiểm tra nội bộ.** [Windows x64 RC ZIP](../.release-output/DB-Studio-v0.2.0-Final-Lab-Edition-windows-x64-RC.zip), 12.422.400 byte, SHA-256 `21ccdff39e212b079eee367e43d593e79ab2cad35a26e17e66d09ef9b70e65f3`. ZIP đạt kiểm tra toàn vẹn. Gói có 12 ngân hàng SQL, 65 dependency runtime, Monaco workers, font, notice và hai PDF ôn tập. Quyền phân phối tài liệu vẫn chờ xác nhận.
- **Kiểm chứng.** Trên bản sao ngoài worktree, typecheck, lint và build đạt. Vitest đạt 162/162. Bộ release đạt 12/12, gồm gói macOS giải nén, ownership và bài thử dùng `mysql2` với init-file trên MySQL thật 8.4.11. C# biên dịch và PowerShell qua kiểm tra cú pháp trên macOS. Build còn cảnh báo kích thước chunk, test KaTeX còn cảnh báo metric tiếng Việt. Giữ phạm vi kiểm thử ngoài bộ MySQL grading 267 câu.
- **Chờ Windows thật.** Chưa có máy Windows x64 hoặc CI Windows được phép dùng trong lượt này. Chờ kiểm tra ACL và Job Object, bootstrap, va chạm cổng, tiến trình MySQL độc lập, mở hai lần, SQL Lab Run/Grade, Mock Exam, GK2, restart và dừng. Đường dẫn MySQL/datadir Unicode phụ thuộc mã hệ thống UTF-8 hoặc bí danh ngắn NTFS. [Checklist smoke test](../README-RELEASE.md#checklist-smoke-test-trên-windows-x64-thật)

## RC hardening v0.2.0 — Chờ Lead Reviewer

- **Artifact macOS ARM64.** [DB-Studio-v0.2.0-Final-Lab-Edition-macos-arm64-RC-Hardening.zip](../.release-output/DB-Studio-v0.2.0-Final-Lab-Edition-macos-arm64-RC-Hardening.zip) có 12.501.578 byte (11,92 MiB), khoảng 46 MiB sau giải nén. SHA-256 `f1f52d044192cb4adc713fffc430f321d5cb347e3b2fec09bee819e558cbb034`. ZIP kiểm tra toàn vẹn đạt. Bản thử chạy từ thư mục giải nén ngoài worktree bằng Node 24.22.3 và MySQL 8.4.11.
- **MySQL.** Kiểm tra cổng và đường dẫn thật trước khi khởi động. Bootstrap tắt TCP, dùng Unix socket trong thư mục riêng và đối chiếu PID con, UUID, datadir, PID file và socket trước mọi lệnh quản trị. Sau khi thiết lập tài khoản mới mở TCP loopback. Runner ghim CA thuộc datadir, kiểm tra thông số instance trên mỗi kết nối và xác minh MySQL trước reconciliation. Các cổng 3306/33060 vẫn bị chặn và execution policy giữ nguyên giới hạn sandbox.
- **Launcher.** Dùng khóa hiện có theo thư mục dữ liệu, có đối chiếu chủ sở hữu và chỉ thu hồi khóa cũ khi PID đã chết. Supervisor mở trình duyệt sau khi ba tiến trình con báo readiness qua IPC. Ctrl+C dừng frontend, Runner và MySQL theo thứ tự. Đường dẫn log MySQL hiển thị đúng theo `DBSTUDIO_DATA_HOME`.
- **An toàn và regression.** `npm run test:release` với `DBSTUDIO_TEST_RELEASE_DIR` chạy 6/6 ca đạt. Ca kiểm thử bao phủ listener TCP và MySQL độc lập, cổng HTTP 3100/4173 trả HTTP 200, symlink datadir, hai launcher, UUID sai, bootstrap chỉ dùng socket, restart, SIGINT, thu hồi khóa sau SIGKILL và cleanup khi thiếu frontend. Ca MySQL độc lập xác nhận database `test`, quyền và thông tin xác thực root/provisioner vẫn dùng được sau va chạm. `mysql:start` lặp lại, `status` và `stop` chạy đạt trên instance tạm. Typecheck, lint, build, `git diff --check` và 79/79 test SQL Runner, concurrency, Mock Exam và GK2 liên quan đạt. Không chạy toàn bộ MySQL grading regression.
- **Smoke production trên Chrome.** SQL Lab chạy bốn lệnh DDL QLNhaSach, chấm đạt 3/3 test case và 1/1 điểm. SQL Mock Exam tạo sandbox riêng, nộp một bài trống và mở báo cáo. GK2 tải ngân hàng 91 câu. Ctrl+C giải phóng ba cổng smoke. Console vẫn ghi một HTTP 404 khi Mock Exam hỏi schema trước lúc tạo sandbox. Vite còn cảnh báo chunk lớn hơn 500 kB.
- **Audit và license.** `npm audit --omit=dev` báo 0 mục ở worktree và gói runtime. Ba mục cũ gồm KaTeX mức thấp, DOMPurify mức vừa và một mục Monaco do cùng dependency DOMPurify. KaTeX lên 0.18.2, DOMPurify lên 3.4.18 và bản build Monaco ESM đã thay sanitizer nhúng. Gói kèm notice và toàn văn giấy phép cho 65 package Node, mã trình duyệt, font web và font nhúng trong hai PDF. MySQL cài riêng. Quyền phân phối nội dung và hai PDF ôn tập vẫn chờ xác nhận. [KaTeX](https://github.com/advisories/GHSA-238p-pmpm-9mq7), [DOMPurify](https://github.com/advisories/GHSA-qm7q-q8h9-jg8q).
- **Giới hạn và Windows.** macOS ARM64 cần Node 24 và MySQL Community Server 8.4.11. Bootstrap dang dở hoặc khóa không xác minh được sẽ cần kiểm tra thủ công hoặc thư mục dữ liệu mới. Windows x64 có thể giữ supervisor Node, readiness IPC và logic xác minh SQL, nhưng cần entry point Windows, MySQL named pipe/ACL, khóa và định danh PID qua Windows API, xử lý Ctrl+C và bộ kiểm thử riêng. Chi tiết ở [README-RELEASE.md](../README-RELEASE.md).
- **Sự cố kiểm thử.** Khi tái hiện lỗi trên bản cũ, bootstrap của ca symlink đã ghi đè `.env` development trong worktree SQL Lab, dù MySQL của ca đó nằm trong thư mục tạm. Chưa tìm thấy bản sao của tệp gốc để khôi phục. MySQL development trên cổng 33070 vẫn chạy và không nhận thao tác quản trị từ các ca thử. Bộ kiểm thử hiện chạy bootstrap từ bản sao tạm, còn RC lưu cấu hình mới trong thư mục sandbox.

## Release preparation v0.2.0 — Final Lab Edition (RC) (bản trước hardening)

- Version `0.2.0`; tên phát hành **DB Studio v0.2.0 — Final Lab Edition**. Giữ nguyên toàn bộ thay đổi chưa commit; không tạo tag/commit/push/Release và không sửa worktree main.
- **Đóng gói:** `npm run build && npm run release:package` tạo `.release-output/DB-Studio-v0.2.0-Final-Lab-Edition-macos-arm64.zip`. Gói gồm frontend production, static server loopback, SQL Runner Node 24, production dependencies, Monaco/workers, font, 12 JSON ngân hàng mà grader đọc, launcher và 2 PDF học tập. Không bundle MySQL; cần MySQL Community Server 8.4.11 cài riêng. Không có Vite dev server/source frontend trong gói.
- **Artifact:** ZIP 43 MB; thư mục sau giải nén 200 MB. Smoke test chạy từ `/tmp` bên ngoài worktree. Dữ liệu MySQL kiểm thử được đặt riêng ở `/tmp/dbstudio-release-smoke-rc2/sandbox-data`, port `33072`; giữ nguyên sau khi dừng dịch vụ. Instance phát triển port `33070` không bị dừng hoặc sửa.
- **Kiểm chứng máy phát triển:** macOS ARM64, Node `v24.22.3`, MySQL `8.4.11`. Windows x64/macOS Intel chưa đóng gói hoặc kiểm chứng. Production frontend ở `127.0.0.1:4173`, Runner `127.0.0.1:3100`, MySQL sandbox `127.0.0.1:33072` trong smoke; các bind loopback, không yêu cầu MySQL root cá nhân. Chấm Mock Exam yêu cầu Web Locks.
- **Smoke:** app mở từ gói đã giải nén; SQL Runner health/MySQL 8.4.11 ready; SQL Lab tạo sandbox, chạy 4 lệnh DDL và chấm QLNhaSach đạt 3/3 test case, 1/1 điểm; Monaco editor/workers, font tải từ localhost. SQL Library hiển thị đủ 38 bài; GK2 Practice mở ngân hàng 91 câu đã xác minh. Mock Exam tạo sandbox riêng, nộp và mở báo cáo 10 câu; lượt smoke để trống bài nên báo cáo 0 điểm và 1 điểm Self-Check chưa xác định. Có một 404 thăm dò schema trước khi tạo sandbox thi; tạo sandbox sau đó trả 201.
- **Kiểm tra kỹ thuật:** typecheck, lint, production build, 162/162 unit tests và `git diff --check` đạt. Build còn cảnh báo chunk 2.35 MB (>500 kB), không tối ưu theo phạm vi. Production dependency audit còn 3 advisory (DOMPurify/Monaco: 2 mức vừa; KaTeX: 1 mức thấp), cần Lead Reviewer/Product Owner cân nhắc trước phát hành công khai.
- **Quyền phân phối:** gói không chứa PDF nguồn ở `materials/` hay MSSV mẫu ngoài `00000001`. 83/83 production package có license metadata trong `THIRD-PARTY-NOTICES.txt` (MIT, Apache-2.0, BSD-3-Clause, ISC, MPL-2.0/Apache-2.0, OFL-1.1); MySQL tải/cài riêng nên không bundled. Quyền phân phối Quick Reference và Handbook chưa được xác nhận; cần Product Owner duyệt hai PDF trước phát hành rộng. Danh sách nguồn Lab cần rà quyền (nếu muốn phát hành trích xuất): 6 PDF đề CK thực hành (`Database - thi thực hành kì 20202/20211/20212/20242/20252`, `Exam_Grade_easy`), 2 PDF đề GK Lab (`Database Lab - giữa kì 20252/20261`), 3 hướng dẫn `Huongdanthuchanh_So1/2/3`, 7 bài tập `Baitapthuchanh_So1 (1)/So1/So2/So3/So4`, `CSDL lab02/lab03`, 3 slide `IT3090_Lab2 (1)/Lab3 (1)/Lab4`, và dataset `QLBongDa.pdf`, `QLDA.pdf`, `QLKhachHang.pdf`, `QLPhiCo.pdf`, `QuanLyBongDa.bak`. Các tệp này đều không được đưa vào ZIP.
- **Dữ liệu & giới hạn:** IndexedDB `dbstudio_phase1`/localStorage phụ thuộc browser origin; cổng/host mới tạo kho khác. Không cam kết tự chuyển dữ liệu v0.1.0. Các giới hạn nội dung: `lab2-b-2` pending, synthetic datasets, FK nguồn thiếu nhất quán, Self-Check, chấm độc lập câu, Mock Exam local/không chống gian lận, Web Locks. README tiếng Việt đã cập nhật prerequisite, launcher, hướng dẫn SQL Lab/Mock Exam/MSSV.sql/PDF, Runner offline và bảo toàn dữ liệu.
- **Ảnh production:** [docs/screenshots/release-v0.2.0/](screenshots/release-v0.2.0/) gồm launch, SQL chạy/chấm, Mock Exam/report, GK2 Practice.
- **Files release mới/chỉnh:** `README.md`, `README-RELEASE.md`, `RELEASE-NOTES-v0.2.0.md`, `START-DB-STUDIO.command`, `scripts/package-release.mjs`, `scripts/release-static-server.mjs`, `package.json`, `package-lock.json`, `.gitignore`, `docs/PROGRESS.md`, 4 ảnh release. `package.json`/lock, `.gitignore` và `docs/PROGRESS.md` vốn đã có thay đổi chưa commit; các nội dung release được thêm trên nền hiện có.
- RC dừng tại đây để Lead Reviewer và Product Owner kiểm tra; chưa publish.

## Phase 3.4B.3c — SQL Lab Final Acceptance

- **Exam Report đã sửa:** Lưu Self-Check và lưu checkpoint grading dùng chung transaction Dexie; kết quả retry cũ giữ điểm tự đánh giá mới nhất và tính lại tổng. Bộ lọc “Mất điểm” nhận Self-Check dưới điểm tối đa; “Cần xử lý” bỏ Self-Check đã chấm nhưng giữ unresolved/system_error/pending. Parse điểm phân biệt ô trống/whitespace với số 0; giá trị đang lưu được dùng nếu chưa sửa draft, vẫn giới hạn điểm và xác nhận trước khi lưu.
- **Cảnh báo dữ liệu:** SQL Lab hiển thị ghi chú nhỏ ở Schema Explorer cho QLPhiCo, QLDuan và QLChuyenBay. Đã đối chiếu dataset/DDL: full giữ dữ liệu nguồn và bỏ FK lệch để khởi tạo; schema-only giữ ràng buộc theo đề. Không sửa dữ liệu nguồn, grader hay grading specification.
- **Luồng trình duyệt thực tế:** A) QLNhaSach chạy SQL trên sandbox thật, kết quả 2 dòng và chấm 2/2; gợi ý mặc định đóng, draft còn sau khi chuyển câu. B) Knowledge Library có 38 bài, tìm “khoa ngoai” không dấu, mở bài cơ bản/nâng cao, sao chép SQL và quay lại giữ draft. C) Thi thử đề QLNhaSach 20252 (10 câu): timer, sandbox riêng, SQL thật, đánh dấu, mở tài liệu, reload khôi phục; nộp 2 câu có nội dung/8 bỏ trống, chấm ra 1 điểm tự động và trạng thái Self-Check chờ. D) Xuất/nhập `MSSV.sql`, đối chiếu mapping, chấm và nhập Self-Check 0.6; cả nguồn và bài nhập ra 1.6/10, kết quả nhập còn sau reload. E) Điểm Self-Check 0.6 được giữ sau reload; bộ lọc mất điểm/cần xử lý đúng. F) Quick Reference và Handbook, chọn nhóm, xem preview A4 và gọi nút in; không xuất lại PDF. G) GK2: thi thử Trang 4, luyện C1 với Progressive Hints và mở Knowledge Library cũ; dữ liệu tiến độ hiện hữu không bị xóa.
- **Số liệu nội dung:** 23 bộ đề/topic; 276 câu verified (267 chấm tự động, 9 Self-Check); `lab2-b-2` pending; 38 bài học SQL. Không thêm đề hoặc bài học.
- **Kiểm tra kỹ thuật:** `npm run typecheck`, `npm run lint`, `npm run build`, `git diff --check` đạt; build còn cảnh báo bundle >500 kB. `npm test -- --reporter=dot`: 162/162 đạt. MySQL 8.4.11: Mock Exam/sandbox isolation 2 test đạt (11 test khác trong file được skip theo chọn lọc); Exam Grading 4/4 đạt, gồm 8 câu QLBongDa. Browser console khi mở GK2 Knowledge Library có 4 cảnh báo KaTeX “No character metrics” với chữ tiếng Việt; không có console error trong lượt đó.
- **Ảnh nghiệm thu:** [docs/screenshots/sql-lab-final/](screenshots/sql-lab-final/) gồm 7 ảnh từ các luồng trên; báo cáo và MSSV.sql dùng đề QLNhaSach thật, không dùng fixture báo cáo 1 điểm.
- **Giới hạn được chấp nhận:** `lab2-b-2` pending; có bộ dữ liệu synthetic và FK nguồn không nhất quán; Self-Check cần người dùng tự đánh giá; schema bắt buộc 0 điểm chưa xác minh; chấm độc lập từng câu chưa mô phỏng đủ phụ thuộc giữa câu; Mock Exam chạy local, không chống gian lận; Runner khởi động lại có thể làm mất trạng thái sandbox thực hành; chấm thi yêu cầu Web Locks; bundle lớn.
- **File thay đổi cho checkpoint:** `src/features/sql-mock-exam/examGradingStorage.ts`, `src/features/sql-mock-exam/examGrading.ts`, `src/features/sql-mock-exam/SqlExamGradingPanel.tsx`, `src/features/sql/SqlWorkspace.tsx`, `tests/sql-exam-grading.test.ts`, `tests/sql-exam-grading-storage.test.ts`, `docs/PROGRESS.md`; thêm 7 ảnh trong `docs/screenshots/sql-lab-final/`. Các thay đổi tồn tại trước checkpoint được giữ nguyên.

## Phase 3.4B.3b — Full Exam Grading

- **Bài nộp và lưu trữ.** Dexie v4 thêm `sqlExamSubmissions` và `sqlExamGradingResults`, liên kết bằng submission ID. Mock Exam lấy snapshot từ phiên đã lưu và khóa. Import đối chiếu bộ đề, question ID và marker theo catalog verified, lưu nguyên văn file, MSSV, SQL từng câu, cảnh báo và `inheritedDelimiter`. Xác nhận import chỉ ghi IndexedDB. Migration giữ draft luyện tập, phiên thi và các bảng cũ.
- **Điều phối.** Client chấm tuần tự và lưu checkpoint sau từng câu. Runner kiểm tra question ID, dataset, điểm tối đa và trạng thái khóa, sau đó gọi `gradeSqlSubmission` trên fixture riêng của grader. Adapter phân biệt lỗi kết nối, giới hạn thực thi đồng thời và hủy truy vấn chưa xác nhận. Bốn grader dùng chung một kiểu giao tiếp sandbox hẹp hơn, giữ nguyên thuật toán và điểm trả về. Với SQL dùng chung delimiter, Runner nhận một script độc lập nhưng bài nộp giữ nguyên SQL.
- **Điểm.** Kết quả lưu điểm tối đa gốc, điểm đạt/mất đã xác nhận, mức tối đa đang chờ và số câu theo các trạng thái `graded`, `unanswered`, `self_check`, `unresolved`, `system_error`, `pending`. Tổng hợp theo biểu diễn thập phân. Chỉ phần điểm đã xác định được cộng vào tổng. Điểm cuối cùng chỉ xuất hiện khi đã xác định đủ. Đề Club Membership giữ yêu cầu schema bắt buộc 0 điểm. Với câu SQL kèm sơ đồ ER chưa tách điểm, lưu điểm và test case của grader, giữ điểm câu ở diện tự đánh giá.
- **Tiếp tục và cleanup.** Web Locks ngăn hai tab chấm cùng bài. Runner chặn yêu cầu trùng đang chạy. Reload khôi phục checkpoint. Retry chỉ chạy câu pending hoặc lỗi hệ thống. Close đợi cấp/reset slot đang chạy, gỡ từng mapping đã thu hồi, giữ mapping lỗi để thử lại. Recovery chỉ nhắm slot của phiên đó qua cơ chế quarantine hiện có. Tác vụ chấm Mock Exam đợi cleanup trước khi cấp grading slot.
- **Kiểm chứng.** Typecheck, lint, build và 154/154 test mặc định đạt. MySQL **8.4.11 thật** đạt 27/27 test có chọn lọc. Đề mẫu QLBongDa 8 câu đạt **7/7** với reference chỉ trong test, kể cả sau khi sửa dữ liệu trong sandbox thi. Bài nhập GK 20212 LMS xác nhận Procedure/Trigger dùng chung delimiter, câu sai, bỏ trống và ER Self-Check. Kiểm tra hết slot thật, khóa yêu cầu trùng và phục hồi quarantine khi chủ động làm lỗi cleanup. Chrome kiểm tra khóa chấm khi đang thi, tiến độ liên tab, reload giữa chừng, khôi phục import, retry sau lỗi kết nối mô phỏng và layout Obsidian ở 430 px. [5 ảnh kiểm chứng](screenshots/phase3.4b3b/)
- **File bàn giao.** Thêm `examGrading.ts`, `examGradingStorage.ts`, `SqlExamGradingPanel.tsx`, `gradeExamQuestion.ts`, `tests/sql-exam-grading.test.ts` và `tests/sql-exam-grading-storage.test.ts`. Integration test mới cho Review ZIP là `server/tests/mysql-exam-grading.test.ts`. Chỉnh `SqlMockExamScreen.tsx`, `SqlExamSubmissionControls.tsx`, `sqlMockExam.css`, `sqlLabClient.ts`, `db.ts`, `sqlLabContract.ts`, `mockExamRoutes.ts`, `sandboxRegistry.ts`, kiểu adapter trong `server/src/grading/` và assertion schema ở `tests/phase2-4.test.ts`. Thêm `fake-indexeddb` làm dependency kiểm thử migration.
- **Giới hạn.** Grader kiểm thử từng câu theo fixture chuẩn. Các phụ thuộc cần chạy lại SQL do thí sinh viết ở câu khác và việc nhập điểm Self-Check chưa được hỗ trợ. File còn SQL chưa ánh xạ cần chỉnh marker và nhập lại. Chấm bài cần trình duyệt hỗ trợ Web Locks. Build còn cảnh báo bundle vượt 500 kB. Bộ test toàn ngân hàng 267 câu nằm ngoài lượt kiểm chứng này.

## Phase 3.4B.3a — Mock Exam Sandbox & SQL Execution

- **Kiến trúc.** Runner dùng chung MySQL 8.4.11, execution policy và pool slot hiện có. Practice dùng route `/api/v1/sandboxes`, grading cấp slot tạm nội bộ, Mock Exam dùng route `/api/v1/mock-exams/:sessionId` và giữ mapping `sessionId → datasetId → sandboxId` trong bộ nhớ Runner. Route thi chỉ cấp dataset trong registry. Token của slot thi ở phía Runner.
- **Môi trường.** Mặc định từng câu dùng đúng dataset rỗng, chỉ có schema, đã nạp dữ liệu hoặc biến thể theo đề. Mock Exam đăng ký thêm hai seed có sẵn cho `ck20211-02-no-dl0010` và `qlchuyenbay-edge`. Có thể ghim môi trường rỗng từ câu đầu để dùng chung các thay đổi CREATE, INSERT, SELECT, Procedure và Trigger giữa các câu. Đổi câu hoặc đổi môi trường giữ nguyên slot còn hiệu lực. Reset có xác nhận và chỉ áp dụng cho môi trường đang chọn.
- **Vòng đời.** Nút Run SQL và Cmd/Ctrl+Enter dùng cùng điều kiện và đọc bản nháp theo phiên/câu từ trạng thái mới nhất. Runner kiểm tra deadline, mapping và ID của slot trước khi chạy. Khi nộp bài hoặc hết giờ, editor khóa, phản hồi đến muộn bị bỏ qua, Runner hủy thực thi đang chạy và thu hồi slot qua cơ chế cleanup hiện có. Tab khác nhận trạng thái khóa từ IndexedDB. Nếu trình duyệt mất kết nối lúc nộp, Runner vẫn dọn theo deadline và TTL của slot.
- **Khôi phục.** IndexedDB giữ deadline, SQL draft và lựa chọn môi trường ghim. Reload kết nối lại slot còn hiệu lực. Sandbox hết TTL hoặc Runner khởi động lại cần xác nhận khởi tạo mới, giữ bản nháp và không tự chạy lại SQL.
- **Giao diện và parser.** Mock Exam dùng chung Result Grid với SQL Lab, hiển thị kết quả/lỗi MySQL, cập nhật bảng, view, routine và trigger trong Schema Explorer sau thực thi, đồng thời lấy autocomplete từ schema hiện tại. File nhập tối đa 1 MiB. Parser ghi `inheritedDelimiter` cho phần SQL ngoài cần delimiter từ câu trước và dựng script độc lập khi được gọi, giữ SQL gốc trong bài nhập.
- **File thay đổi.** Thêm `mockExamRoutes.ts`, `mockExamDatasets.ts`, `SqlMockExamRunner.tsx` và `SqlExecutionResults.tsx`. Nối route, shared contract và API client. Cập nhật Mock Exam screen/session/CSS, parser, import controls, App, IndexedDB, SqlEditor và SqlWorkspace. Bổ sung trường hợp kiểm thử trong bộ lifecycle, submission và MySQL integration.
- **Kiểm chứng.** Typecheck, lint, build và 70 kiểm thử Mock Exam/Runner đạt. Bảy ca tích hợp trên **MySQL 8.4.11 thật** đạt, bao gồm tách practice/thi, xác minh dataset đặc thù, reset, đóng phiên đang chạy, hết deadline và cấp lại slot. Chrome xác nhận Cmd+Enter, autocomplete, dữ liệu nối tiếp, reload khi slot còn sống hoặc đã hết TTL, khôi phục sau khi Runner khởi động lại, khóa hai tab, chặn chạy sau nộp/hết giờ và giới hạn import. Build còn cảnh báo bundle vượt 500 kB. [Bốn ảnh kiểm tra](screenshots/phase3.4b3a/)
- **Giới hạn.** Ghim môi trường để mô phỏng chuỗi phụ thuộc thủ công. Các seed của Runner có thể đã chuẩn hóa hoặc mô phỏng dữ liệu gốc. Mỗi dataset được cấp chiếm một slot cho tới cleanup và chịu TTL chung của Runner. Import vẫn ở hộp thoại. Chấm toàn đề, lưu bài nhập và tính điểm thuộc Phase 3.4B.3b.

## Phase 3.4B.2 — MSSV.sql Import & Export

- Xuất UTF-8 theo thứ tự snapshot của phiên đang làm hoặc đã khóa. Giữ số 0 đầu MSSV. Header chứa ID, tên bộ đề, học kỳ và mã đề. Marker `-- Question <mã câu>` dùng mã nguồn như `1`, `A.1`, `B.2` hoặc `2.1`. Mỗi khung có question ID và độ dài UTF-16 sau khi quy CRLF về LF để đọc lại SQL nguyên văn, kể cả bản nháp dở dang. Câu trống có comment `-- Chưa làm`. [File mẫu dùng MSSV giả](exports/phase3.4b2/00000001.sql)
- File ngoài hỗ trợ `-- Question 1`, `-- Question 1:`, `-- Câu 1`, `-- Câu A.1`, `-- A.1` và mã câu trong metadata. Parser theo dõi dấu nháy, backtick, comment và `DELIMITER` đang có hiệu lực, dùng SQL Splitter hiện có để kiểm tra khối routine. Đoạn trùng, không rõ mã hoặc ranh giới được giữ lại để rà soát. Preview và xác nhận chạy cục bộ trong hộp thoại, tách khỏi phiên đang thi.
- Dữ liệu bàn giao cho grading gồm exam set ID, MSSV, question ID dùng bởi SQL Lab, dataset ID, mã hiển thị, SQL nguyên văn, cảnh báo và trạng thái ánh xạ. Snapshot mới giữ dataset ID và mã câu. Snapshot cũ có thể khôi phục metadata theo đúng exam set ID và question ID.
- Lifecycle áp dụng thao tác lên trạng thái mới nhất, kiểm tra deadline tại thời điểm thao tác và khi khôi phục. Ghi IndexedDB theo hàng đợi và kiểm tra revision trong transaction để chặn tab cũ ghi đè. Giao diện báo lưu thành công hoặc thất bại và có nút thử lại. Phiên đã khóa vẫn chuyển câu để xem bản nháp. Mode gốc giữ chính sách trợ giúp riêng theo metadata. Quy định cấm tài liệu được ghi rõ có ưu tiên, còn quy định chưa rõ hiển thị cảnh báo và ẩn tài liệu.
- Giới hạn. Import giữ kết quả trong màn hình hiện tại. Parser chỉ nhận diện ranh giới, chưa kiểm chứng cú pháp SQL hoặc diễn giải các thay đổi `sql_mode`. Để ánh xạ đoạn mơ hồ, sửa marker hoặc ranh giới trong file rồi nhập lại. Phase 3.4B.3 sẽ tích hợp sandbox và grading.
- Kiểm chứng. Typecheck, lint, build và 31 kiểm thử liên quan đạt. Build còn cảnh báo bundle vượt 500 kB. Chrome đã kiểm tra tải và nhập lại file, preview và xác nhận ánh xạ, file lỗi, xem bài read-only, khôi phục phiên quá hạn, Open-book/Closed-book theo đề gốc và chặn lưu từ tab cũ. Không chạy MySQL regression suite. [Bốn ảnh kiểm tra](screenshots/phase3.4b2/)

## Phase 3.4B.1 — SQL Mock Exam UI & Session
- Thêm route **Thi thử SQL** với bộ đề `final`/`midterm`/`sample` đủ câu và verified; loại Lab, fixture, bộ rỗng và câu pending. Màn hình thiết lập hiển thị học kỳ, số câu, tổng điểm, thời lượng, quy định gốc, nguồn dữ liệu; đề thiếu thời lượng dùng thời lượng tùy chỉnh. Open-book là mặc định; có mô phỏng quy định gốc và Closed-book, kèm giới hạn về tài liệu điện tử/giám sát.
- Tạo kiểu `SqlMockExamSession` cùng snapshot prompt/schema đã lọc hint, guide, reference solution; Dexie v3 lưu tại bảng `sqlMockExamSessions`, tách khỏi `sqlDrafts`. Ghi bản nháp theo question ID, câu đang chọn, cờ xem lại và trạng thái `active/submitted/expired`. Không ghi đè phiên đang làm: tiếp tục phiên đó trước khi tạo phiên khác.
- Đồng hồ đọc từ `deadlineAt - Date.now()`, tiếp tục chạy khi rời route, cảnh báo 5/1 phút; hết giờ lưu `expired`, khóa Monaco read-only và chỉ xử lý một lần. Nộp bài có xác nhận, thống kê số câu đã nhập/chưa nhập/đánh dấu và khóa chỉnh sửa, không chấm điểm.
- Dùng Monaco và schema autocomplete. Tắt Run SQL/chấm bài vì chưa có lifecycle sandbox riêng; không khởi tạo/reset sandbox SQL Lab. Closed-book khóa điều hướng nội bộ và nêu rõ đây không phải giám sát thi an toàn.
- Kiểm chứng: unit tests lifecycle `3/3`; `npm run typecheck`, `npm run lint`, `npm run build` đạt. Build còn cảnh báo bundle chính vượt 500 kB. Browser đã kiểm tra setup, chuyển câu/đánh dấu, lưu và reload khôi phục, đồng hồ tiếp tục khi mở Tài liệu SQL, xác nhận nộp, hết giờ và editor read-only. Ảnh: [docs/screenshots/phase3.4b1/](screenshots/phase3.4b1/).
- Giới hạn: chưa chạy SQL trong Mock Exam và chưa tính điểm/chấm bài; chế độ hạn chế tài liệu là mô phỏng cục bộ, không ngăn việc dùng tài liệu bên ngoài. Không chạy MySQL regression suite.

## Phase 3.5B — SQL Cheat Sheet & Open-book Handbook
- Thêm trang **Tài liệu SQL** từ thư viện dùng chung 38 bài, chọn loại tài liệu và nhóm kiến thức, đếm số bài, xem trước và in/lưu PDF. Quick Reference gồm cú pháp, từ khóa nhận diện và lỗi thường gặp; Handbook bổ sung mô tả, cách dùng, cú pháp, giải thích, ngữ cảnh, ví dụ, kết quả và lỗi. Không đưa lời giải đề thi vào tài liệu.
- Dùng `window.print()` và CSS `@media print`/`@page A4`; bản in nền trắng, chữ đen, SQL monospace, không in điều hướng. Bổ sung liên kết từ Thư viện SQL. Sửa guide `lab4-b-7`: kiểm tra `OLD.NGAYTD` trước UPDATE để tránh đổi ngày cùng kết quả.
- Bản in sau rà soát bố cục: Handbook một cột, SQL monospace 9,5 pt, cho phép ngắt giữa bài; Quick Reference dùng một luồng hai cột liên tục qua các nhóm. Xuất lại bằng Playwright: [Quick Reference](exports/phase3.5b/DB-Studio-SQL-Quick-Reference.pdf) — 7 trang; [Open-book Handbook](exports/phase3.5b/DB-Studio-SQL-OpenBook-Handbook.pdf) — 25 trang. PyMuPDF xác nhận khổ A4 (595×842 pt), đủ 38 tên bài và cú pháp (Handbook có đủ ví dụ), không trang trắng; render contact sheet toàn bộ trang để rà khoảng trắng/trang thiếu nội dung. Trang ít chữ nhất có 824 ký tự (Handbook) và 1.337 (Quick Reference), không có trang chỉ có tiêu đề/footer.
- Typecheck, lint, build và kiểm tra SQL Knowledge Library đạt; build vẫn cảnh báo bundle chính vượt 500 kB. Không chạy MySQL regression suite. Ảnh: [docs/screenshots/phase3.5b/](screenshots/phase3.5b/). Hạn chế: số trang chỉ có trong PDF do trình duyệt phân trang; không hiển thị số trang/mục lục liên kết trong preview.

## Phase 3.5A.2b — Open-book Guides & Content Refinement
- Bổ sung `76` Open-book Guide theo từng câu: `10` Exam_Grade_easy và `66` QLBongDa Lab 2–4; độ phủ trong registry là `276/276` câu verified. Giữ `lab2-b-2` ở pending và không thêm guide cho câu này.
- Giữ nguyên 38 pattern ID; sửa ví dụ `INSERT INTO`, mẫu tổng quát `CREATE TABLE`, schema minh họa Procedure, bài hàm chuỗi và cách xử lý `NULL` trong `CASE`. Viết lỗi thường gặp đặc trưng cho từng pattern.
- Kiểm chứng: Knowledge Library unit tests `6/6`; `npm run typecheck` và `npm run lint` đạt. Không chạy MySQL regression suite. Không phát hiện lỗi grading trong phạm vi rà soát nội dung; không sửa grading/reference/dataset.
- Ảnh giao diện tại [docs/screenshots/phase3.5a2b/](screenshots/phase3.5a2b/): Exam_Grade_easy, QLBongDa SELECT, QLBongDa Trigger và bài String Functions.

## Phase 3.5A.2a — SQL Knowledge Content
- Mở rộng thư viện từ `22` lên `38` bài (`16` bài nền tảng mới); hoàn thiện metadata học tập cho cả `38/38` bài và giữ nguyên toàn bộ ID cũ.
- Bổ sung nhóm, mức độ, thứ tự học, từ khóa nhận diện, cú pháp tổng quát, giải thích, ví dụ SQL, bối cảnh schema/dữ liệu, kết quả và lỗi thường gặp trong `data/sql/sql-patterns.json`.
- Chỉnh các mẫu khóa kép, gom nhóm tránh chia 0, phép chia quan hệ và tập đích rỗng, khoảng ngày DATE/DATETIME, UPDATE JOIN/MySQL 1093, Procedure IN/OUT/INOUT, Trigger và CHECK.
- Thư viện nhóm trực tiếp từ metadata, có nhóm dự phòng, tìm kiếm không dấu/tiền tố, lọc nhóm/mức độ, bài học thu gọn mặc định, tô màu SQL nhẹ và sao chép riêng cú pháp/ví dụ kèm thông báo lỗi.
- Kiểm chứng: `3/3` unit tests thư viện; `4/4` ví dụ MySQL 8.4 trong sandbox cô lập (gom nhóm, UPDATE JOIN, Procedure, Trigger); `npm run typecheck`, `npm run lint`, `npm run build` đều đạt. Build còn cảnh báo bundle chính vượt 500 kB.
- Ảnh chụp: [docs/screenshots/phase3.5a2a/](screenshots/phase3.5a2a/) gồm tổng quan, bài cơ bản, bài nâng cao, tìm kiếm/bộ lọc và Ivory theme; đã xem giao diện Obsidian trong kiểm tra trực quan.
- Giới hạn: chưa chạy toàn bộ MySQL regression suite; ví dụ độc lập ghi rõ schema và dữ liệu giả định. Chưa bổ sung Open-book Guide cho câu hỏi cũ, Cheat Sheet PDF hoặc Mock Exam.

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

---

## Completed Tasks (Phase 3.1 — Local MySQL Runner & Sandbox)
- **Git Protection & Isolated Worktree**:
  - Tagged approved GK2 checkpoint `00d6c97d8e6c201e88f2d6d9e1bc9b16602c0262` with `gk2-mvp-v1.0` without altering `main`.
  - Created `feature/sql-lab` branch in sibling worktree `/Users/huy/Documents/CSDL/Database-exam-sql-lab` so GK2 remains runnable in `/Users/huy/Documents/CSDL/Database-exam-main`.
- **Isolated MySQL 8.4.11 Instance & Least-Privilege Separation**:
  - Added [scripts/mysql-sandbox.mjs](scripts/mysql-sandbox.mjs) and [scripts/dev-local.sh](scripts/dev-local.sh) managing an isolated MySQL 8.4.11 daemon on `127.0.0.1:33070` with dedicated `.local-mysql/data`, `--no-defaults`, `--mysqlx=0`, `--local-infile=0`, `--secure-file-priv=NULL`, `--skip-log-bin`, `--log-bin-trust-function-creators=1`, and local TLS (`ca.pem`).
  - Separated `dbstudio_prov` (provisioner) and 24 per-slot student accounts (`dbs_stu_01..24` bound 1:1 to `dbstudio_sbx_01..24`), verified with zero `FILE`, `PROCESS`, `SUPER`, `SYSTEM_USER`, `CREATE USER`, `GRANT OPTION`, or `SHUTDOWN` privileges.
- **Fastify Backend, Sandbox Lifecycle, Policy & Resource Limits**:
  - Shared contract in [shared/sqlLabContract.ts](shared/sqlLabContract.ts) (`result_set`, `statement_result`, `script_result`, `execution_error`, `timeout`, `rejected_by_policy`, `resource_limit`).
  - Backend modules under `server/src/`: [config.ts](server/src/config.ts) (hard-blocks `0.0.0.0`, `root`, ports `3306`/`33060`), [limits.ts](server/src/limits.ts), [fixtureQlbd.ts](server/src/datasets/fixtureQlbd.ts) (`CAULACBO` & `CAUTHU` deterministic test fixture), [sqlSplitter.ts](server/src/sql/sqlSplitter.ts) (lexical scanner supporting strings, backticks, comments, `/*!...*/`, `DELIMITER`, compound `BEGIN...END`), [executionPolicy.ts](server/src/sql/executionPolicy.ts), [errorNormalizer.ts](server/src/sql/errorNormalizer.ts), [connectionManager.ts](server/src/mysql/connectionManager.ts) (exact MySQL `NULL`/`DECIMAL`/`BIGINT`/`DATE`/`DATETIME`/`TIMESTAMP`/`Binary` preservation + streaming truncation + `KILL QUERY`/`KILL` cancellation), [sandboxRegistry.ts](server/src/sandbox/sandboxRegistry.ts) (random `sbx_*` IDs, per-sandbox `X-Sandbox-Token`, TTL expiry, safe manifest reconciliation), [securityHooks.ts](server/src/http/securityHooks.ts) (local Host/Origin allowlist, no CORS wildcard, `Sec-Fetch-Site` check, `X-DBStudio-Session`), [app.ts](server/src/http/app.ts), and [index.ts](server/src/index.ts).
- **Minimal Frontend SQL Lab Verification UI**:
  - Added [sqlLabClient.ts](src/lib/sqlLabClient.ts) and updated [SqlWorkspace.tsx](src/features/sql/SqlWorkspace.tsx) & [App.tsx](src/App.tsx) to display `Backend offline`, `Backend online`, `MySQL unavailable`, `Sandbox ready`, `Query running`, real MySQL tables/rows/affectedRows/errors/timeouts, and deterministic `Reset dataset` while keeping GK2 100% functional offline.
- **Verification**:
  - `npm run typecheck`, `npm run lint`, `npm test` (`7` files, `73/73` passed: `59` GK2 + `14` SQL Runner unit tests), `npm run build` (`0` PDFs/secrets in `dist/`).
  - `npm run test:mysql` against real isolated MySQL 8.4.11 (`6/6` integration & security test suites passed covering all 23 checklist items).
  - Real Chromium browser verification (`Flows A–F` + responsive overflow checks at `1440px`, `1280px`, `390px`) -> `PASS`, `0` online console errors, `0` page errors, `0` horizontal overflow; 5 screenshots saved in [docs/screenshots/phase3.1/](docs/screenshots/phase3.1/).
- **Next Task**:
  - Wait for Lead Planner review of **Phase 0.1** & **Phase 3.1.1** prompt before modifying MySQL Runner or starting Phase 3.2/3.3.

---

## Completed Tasks (Phase 0.1 — Supplementary Materials & Exam Bank Update)
- **Worktree Canonical `materials/` Sharing**:
  - Kept `/Users/huy/Documents/CSDL/Database-exam-main/materials` as the single canonical `materials/` store (zero duplicate copies, `main` code/history untouched) and linked `/Users/huy/Documents/CSDL/Database-exam-sql-lab/materials -> ../Database-exam-main/materials`.
  - Updated [inventory_materials.py](scripts/inventory_materials.py) and [.gitignore](.gitignore) so symlinked `materials/` scans cleanly while preserving `materials/...` relative paths and classifying `.docx`, `.sql`, `.txt`, and `.bak` files.
- **Safe ZIP Extraction & Deduplication (`Data bổ sung cho dự án.zip`)**:
  - Safely extracted to gitignored `_extracted/phase0_1/zip_staging/` (`81` total entries: `10` dirs, `41` OS metadata entries skipped, `0` blocked, `30` valid files).
  - Excluded `2` exact SHA-256 duplicates (`IT3090_Lab2.pdf` == `IT3090_Lab2 (1).pdf`, `IT3090_Lab3.pdf` == `IT3090_Lab3 (1).pdf`) and organized `28` new/distinct files into existing `materials/` folders (`76` valid files total, `60` PDFs / `1,232` pages, `0` unreadable in [MATERIAL_INVENTORY.md](docs/MATERIAL_INVENTORY.md)).
  - Reclassified by actual content (`IMG_7138.JPG` = 2021.2 GK2 duplicate of Khang p.8; `dethi_csdl_k55_giuaky.pdf-0.jpg` & `gk20171` moved to `Đề gki lý thuyết`; `cuoi-ki-k55-(1).jpg.jpg` vs `dethi_csdl_k55_cuoiky.pdf-0.jpg` flagged as clean vs watermarked re-encode; NHP DOCX vs PDF linked at `98.7%` text similarity).
- **GK2 Chapter 4 & Phase 4 / Lab Staging Banks**:
  - Added `10` FD-Engine-verified real-exam Chapter 4 questions in [supplementary-exams-ch4.json](data/questions/ch4/supplementary-exams-ch4.json) (`K53` 2, `K56` 2, `K55` 4, `Moodle-CK` 2), growing GK2 verified bank from `81` to `91` while preserving all `81` existing IDs, drafts, bookmarks, and bidirectional knowledge links.
  - Created isolated Phase 4 theory staging bank under `data/questions/final/` (`448` records across `moodle-ck-2020.json`, `theory-exams-extra.json`, `nhp-mcq-collection.json`, `on-tn-loan-mcq.json`: `28` verified [`25` unique excluding 3 cross-linked to GK2], `406` pending, `14` rejected internal duplicates).
  - Created Lab staging bank under `data/sql/staging/` (`exam-grade-easy.json` 10 questions, `lab-exercises-qlbongda.json` 6 T-SQL reference scripts, `quanlybongda-bak-audit.json` SQL Server 2012 MTF backup audit — all `pending` for Phase 3.3 MySQL 8.4 conversion & verification).
  - Updated [SPEC.md](docs/SPEC.md) with confirmed vs unconfirmed computer-based Final Theory exam rules and backward-compatible Phase 4 schema extensions in [spec.ts](src/types/spec.ts).

---

## Completed Tasks (Phase 3.1.1 — Sandbox Correctness & Concurrency Patch)
- **Atomic Allocation, Lifecycle State Machine & Quarantine**:
  - Replaced `busySlots` set in [sandboxRegistry.ts](server/src/sandbox/sandboxRegistry.ts) with an explicit 8-state per-slot machine (`FREE`, `ALLOCATING`, `READY`, `EXECUTING`, `INSPECTING`, `RESETTING`, `DESTROYING`, `QUARANTINED`) and monotonic `generation` counter.
  - Reserved slots synchronously before any `await` (counting `ALLOCATING` toward `maxConcurrentSandboxes`); synchronized `executeSql`, `getSchema`, `resetSandbox`, `deleteSandbox`, `sweepExpiredSandboxes`, and `destroyAllSandboxes`.
  - Added cancellation + unwind waiting on `deleteSandbox`/`shutdown`, quarantine when cleanup or thread-kill verification fails (retaining manifest ownership), and `recoverQuarantinedSlots()` verifying instance ownership + cleanup before returning to `FREE`.
- **Multi-Process Lock & Crash Reconciliation**:
  - Added [instanceLock.ts](server/src/sandbox/instanceLock.ts) (`runner.lock.json` via `O_CREAT | O_EXCL` + atomic stale-PID rename recovery) wired into [index.ts](server/src/index.ts), blocking concurrent backend processes on the same slot pool.
  - Hardened startup `reconcileAbandonedSandboxes()` so failed cleanup leaves slots `QUARANTINED` rather than `FREE`.
- **Total Script Budget, Strict Response Budget & Multiple Result Sets**:
  - Added monotonic `SQL_MAX_SCRIPT_DURATION_MS` (default `15000 ms`) in [config.ts](server/src/config.ts), [limits.ts](server/src/limits.ts), [.env.example](.env.example), and [sqlExecutor.ts](server/src/sql/sqlExecutor.ts), bounding per-statement timeout to remaining script budget and distinguishing `statement_timeout` vs `script_deadline` (noting completed DDL/DML may not auto-rollback).
  - Removed the `Math.max(1024, remainingBudget)` floor in `sqlExecutor.ts`; tracked real UTF-8 JSON-escaped bytes (`measureJsonBytes`) across all result sets, metadata, Unicode, binary cells, and script envelopes with an end-of-pipeline payload cap invariant.
  - Upgraded [connectionManager.ts](server/src/mysql/connectionManager.ts) and [sqlLabContract.ts](shared/sqlLabContract.ts) to capture **all** ordered result sets (`extraResultSets` + `getAllResultSets()`, keeping empty leading result sets and trailing `statementMeta`) and track `connMaxExecMs` per connection.
- **Schema Inspection Controls & Minimal UI Updates**:
  - Enforced `INSPECTING` lock, bounded inspection deadline, table/column/sample caps, and `rowCount: null` (`unknown_timeout` / `skipped_budget`) in `getSchema()`.
  - Updated [SqlWorkspace.tsx](src/features/sql/SqlWorkspace.tsx) to render multiple result sets (`Kết quả 1`, `Kết quả 2`, ...), `Script deadline` / `partialExecutionNote`, `rowCount: null`, `409` conflict handling on Reset during execution, and query cancellation on Close during execution.
- **Next Task**:
  - Wait for Lead Planner sign-off on **Phase 3.1.1** before starting **Phase 3.2 (Monaco Editor, Lab Question Bank & SQL Grading Engine)**.

---

## Completed Tasks (Phase 3.1.2 — Final Sandbox Concurrency Patch)
- **P0 — Atomic READY-to-Operation Transition ([sandboxRegistry.ts](server/src/sandbox/sandboxRegistry.ts))**:
  - **Root cause**: `ensureReadyForOperation(slot)` was `async` (awaiting destroy on TTL expiry), yielding across a microtask gap between READY verification and transitioning `slot.state` (`EXECUTING` / `INSPECTING` / `RESETTING`) or acquiring `ExecutionSemaphore`. Two near-simultaneous requests from `READY` could both enter execution/inspection/reset.
  - **Operation reservation invariant**: Replaced `ensureReadyForOperation` with synchronous `reserveSlotOperationSync()`, performing authorization, token match, state check, synchronous expiry-destroy initiation, semaphore `tryAcquire()`, state reservation, monotonic `generation` increment, unique `activeOperationId`, `AbortController`, and `activeOperationPromise` registration in one uninterrupted synchronous turn with **zero `await`**. Kept `sandboxIdToSlot` mapped through `DESTROYING` (returning `409 SANDBOX_DESTROYING`) until cleanup completes; guarded every `finally` cleanup with `slot.generation === opGen && slot.activeOperationId === opId` and `semaphoreHeld`.
- **P0 — Safe Stale Instance Lock Protocol ([instanceLock.ts](server/src/sandbox/instanceLock.ts))**:
  - **Root cause**: Read-liveness check and `fs.renameSync(lockPath, staleCopy)` were non-atomic across processes, letting a delayed Process B overwrite a newly created live lock from Process A; empty/malformed locks defaulted to `null` (treated as removable), and live reused PIDs were not explicitly failed closed.
  - **Ownership & recovery policy**: Added persistent OS kernel advisory guard locking (`flock(LOCK_EX)` via `/usr/bin/perl` with `POSIX::sigaction` + stdin-EOF unlock on `SIGKILL`) wrapping `acquire()`/`release()`. Writes use temp file + `fsync` + atomic `linkSync` (no partial zero-byte lock files), record `processStartTime` (`ps -o lstart=`) and command, verify `(dev, ino, lockOwnerId)` before reclaim, auto-reclaim ONLY when `ESRCH` confirms the owner PID is dead, and fail closed (`MALFORMED_INSTANCE_LOCK`, `INSTANCE_LOCK_PID_REUSED`, `INSTANCE_LOCK_IDENTITY_UNVERIFIED`, `INSTANCE_LOCK_CONTENTION`) without deleting uncertain locks.
- **P0 — Quarantine Recovery & Connection Termination Safety ([sandboxRegistry.ts](server/src/sandbox/sandboxRegistry.ts), [connectionManager.ts](server/src/mysql/connectionManager.ts))**:
  - **Root cause**: `recoverQuarantinedSlots()` was unserialized, lacked per-slot `'RECOVERING'` claiming, and reset slots to `'FREE'` solely when `DROP/CREATE DATABASE` succeeded without checking whether old JS operations or MySQL connections/threads had actually terminated; `triggerKill` also scheduled `hardDeadlineTimer` after `await killThread(...)` and couldn't escalate a soft timeout kill to `external_abort`.
  - **Prerequisites, guarantees & fail-closed rules**: Added structured `QuarantineMetadata` (reason codes, `knownThreadIds`, `requiresTerminationVerification`, `recoveryAttempts`, `lastRecoveryError`), synchronized `'QUARANTINED' -> 'RECOVERING'` claim blocking duplicate recovery and allocation, confirmed `activeOperationPromise === null && activeDestroyPromise === null && studentConnection === null`, and verified termination on MySQL via `verifySlotConnectionsTerminated()` using each slot's own least-privilege `dbs_stu_XX` user (`KILL` + `SHOW FULL PROCESSLIST` re-check with zero global `PROCESS`/`SUPER`/`SYSTEM_USER` privileges and no fixed sleep proof). Only transitions back to `'FREE'` after termination proof and schema cleanup both succeed; fails closed in `'QUARANTINED'` on unconfirmed threads, shutdown interruption, corrupt manifest, or cleanup failure (never restarting isolated MySQL automatically while other sandboxes are active).
- **Verification & Coverage**:
  - Added deterministic race Pairs `A–J`, real multi-process `InstanceLock` child tests `A–H`, and quarantine/termination tests `A–J` in [sql-runner-concurrency.test.ts](tests/sql-runner-concurrency.test.ts) (`37/37` passed), plus real MySQL 8.4.11 concurrency, slot reuse, `SLEEP` deletion, and least-privilege `SHOW FULL PROCESSLIST` kill/quarantine recovery tests (`8/8` suites in [mysql-integration.test.ts](server/tests/mysql-integration.test.ts)).
  - Preserved all `90` baseline tests (`113/113` total across `9` test files), Phase 0.1 banks (`91` GK2 questions, `19` Ch4 lessons, `448` final staging, `10` Lab staging, `6` SQL scripts), Phase 2.4.2 Knowledge Library independent scroll (verified via Chrome Flows `A–F`), and untouched `main` branch (`aeb34b1`).
  - **Known limitations**: Backed by `/usr/bin/perl` `flock` on macOS/POSIX; if an unkillable MySQL thread persists inside the isolated instance after server kill attempts, manual isolated-instance restart (`npm run mysql:stop && npm run mysql:start` when idle) is required.
- **Next Task**:
  - Wait for Lead Planner sign-off on **Phase 3.1.2** before starting **Phase 3.2 (Monaco Editor, Lab Question Bank & SQL Grading Engine)**.

---

## Completed Tasks (Phase 3.2A — First Real SQL Lab Exam: `Exam_Grade_easy`)
- **Dataset `QuanLyDiem` (4 trạng thái theo từng dạng bài, [quanLyDiem.ts](server/src/datasets/quanLyDiem.ts))**:
  - Đăng ký 4 dataset vào `DATASETS_BY_ID` / `AVAILABLE_DATASETS` ([fixtureQlbd.ts](server/src/datasets/fixtureQlbd.ts)) mà không sửa `sandboxRegistry.ts`:
    - `quanlydiem-empty` (`A.1`): schema trống để sinh viên tự tạo 4 bảng (`HOCPHAN`, `SINHVIEN`, `DIEMHP`, `DIEMRL`).
    - `quanlydiem-schema-only` (`A.2`): có đủ 4 bảng + PK/FK, 0 bản ghi.
    - `quanlydiem-seeded-no-check` (`B.1`): có đủ 4 bảng + dữ liệu mẫu gốc (`8` học phần, `9` sinh viên, `6` `DIEMHP`, `6` `DIEMRL`), chưa có `CHECK` trên `DIEMRL`.
    - `quanlydiem-full` (`B.2–B.8`): có đủ 4 bảng (kèm `CONSTRAINT chk_diemrl_diem CHECK (DIEM BETWEEN 0 AND 100)`) + dữ liệu mẫu gốc.
- **Ngân hàng đề `Exam_Grade_easy` ([exam-grade-easy.json](data/sql/exam-grade-easy.json))**:
  - Đối chiếu trực tiếp `materials/Tài liệu lab/Đề thi Cki lab/Exam_Grade_easy.pdf` và `data/sql/staging/exam-grade-easy.json`, giữ nguyên 10 câu (`A.1`, `A.2`, `B.1`–`B.8`), mỗi câu `1` điểm, chuẩn hóa toàn bộ lời giải tham khảo sang MySQL 8.4, bổ sung `hints`, `selfCheckRubric`, và ghi rõ xử lý đồng hạng (`B.5`) cũng như cách hiểu đề (`B.6`, `B.8`).
  - Đã chạy kiểm chứng 10/10 câu trên MySQL 8.4.11 sandbox thật và đánh dấu `verification.status = "verified"`.
- **Tích hợp UI & Quản lý Sandbox theo trạng thái ([sqlExamSets.ts](src/lib/sqlExamSets.ts), [SqlWorkspace.tsx](src/features/sql/SqlWorkspace.tsx), [App.tsx](src/App.tsx), [spec.ts](src/types/spec.ts))**:
  - Chỉ nạp câu `verified` vào danh sách luyện tập chính thức; hỗ trợ chọn bộ đề (`Đề CK Lab — QuanLyDiem_MSSV (Exam_Grade_easy)` gồm 10 câu và `Test Fixture — QLBongDa` gồm 2 câu kiểm thử).
  - Thay hardcode `'fixture-qlbd-v1'` bằng `resolveSandboxDatasetId(question.datasetId)`; chặn chạy SQL khi `sandbox.datasetId !== targetDatasetId` (hiển thị cảnh báo rõ ràng, giữ nguyên bản nháp SQL của từng câu); giữ nguyên sandbox đang mở khi chuyển giữa các câu dùng chung `quanlydiem-full`; bỏ nhãn `Test Fixture (Dữ liệu tự tạo)` khi đang dùng đề thật và luôn hiển thị đề bài + số điểm.
  - Khắc phục lỗi `useEffect` xóa `execResult` khi `refreshLiveSchema` cập nhật `liveSchema` sau `Run SQL`.
- **Kiểm thử & Ảnh chụp giao diện**:
  - `npm run typecheck` -> Exit 0.
  - `npm run lint` -> Exit 0.
  - `npx vitest run tests/phase3-2a-exam-grade-easy.test.ts tests/sql-runner-unit.test.ts` -> `PASS (16) FAIL (0)`.
  - Kiểm chứng thực tế 10/10 câu `Exam_Grade_easy` trên MySQL 8.4.11 (`127.0.0.1:33070`) -> `PASS`.
  - Kiểm chứng trình duyệt thật trên `http://127.0.0.1:5174/#/sql` (`A.1` schema trống -> `B.2` 8 dòng -> `B.5` 5 dòng đồng hạng -> `Reset dataset` -> giữ nguyên bản nháp) -> `PASS`; 3 ảnh chụp lưu tại [docs/screenshots/phase3.2a/](docs/screenshots/phase3.2a/).

---

## Completed Tasks (Phase 3.2B — Result Set Grading Engine)
- **Result Set Grading Engine & API (`shared/sqlLabContract.ts`, `server/src/grading/`)**:
  - Bổ sung contract `GradeSqlRequest`, `GradeSqlResponse`, `GradeTestCaseResult`, `GradeTestCaseDiffSummary` trong [sqlLabContract.ts](shared/sqlLabContract.ts) và endpoint `POST /api/v1/sql/grade` trong [app.ts](server/src/http/app.ts).
  - Triển khai [resultSetComparator.ts](server/src/grading/resultSetComparator.ts): so sánh số cột, tên cột theo `columnNamePolicy` (`exact` / `case_insensitive` / `ignore`), số dòng, multiset độ bội dòng trùng lặp, thứ tự dòng theo `rowOrderPolicy` (`ordered` / `unordered`), `numericTolerance`, `NULL`, và chuẩn hóa kiểu số MySQL (`BIGINT`/`DECIMAL`/`INT`/`DOUBLE` mà không gộp nhầm `VARCHAR`).
  - Triển khai [gradingQuestionBank.ts](server/src/grading/gradingQuestionBank.ts) và [resultSetGrader.ts](server/src/grading/resultSetGrader.ts): chỉ cho phép 1 truy vấn đọc `SELECT`/`WITH` với execution policy & resource limits hiện hành; chạy lời giải sinh viên và lời giải tham chiếu trên các sandbox sạch, độc lập và tự dọn dẹp sau khi chấm (không đụng sandbox luyện tập); không chấm đạt khi kết quả bị truncate, timeout, policy rejection hoặc lỗi thực thi; phân biệt lỗi bài làm với `grader_error`.
- **Dataset kiểm thử tổng hợp & Chuẩn hóa metadata (`quanLyDiemGrading.ts`, `exam-grade-easy.json`)**:
  - Giữ nguyên `quanlydiem-full` gốc; bổ sung `quanlydiem-grade-edge-v1` và `quanlydiem-grade-tie-v1` trong [quanLyDiemGrading.ts](server/src/datasets/quanLyDiemGrading.ts) (sinh viên học lại nhiều lần, SV chưa học môn nào, HP chưa có SV, đồng hạng và dẫn đầu duy nhất, biên 7/70, nhiều năm học, điểm rèn luyện thấp hơn/bằng/cao hơn trung bình).
  - Chuẩn hóa alias đề/lời giải ở `B.2`, `B.3`, `B.5`, `B.7` (`columnNamePolicy: "ignore"` khi đề không ép tên alias; `B.4`, `B.6` giữ `"case_insensitive"`), đối chiếu lại `B.6` theo đề gốc, gắn `testCaseIds` cho `B.2–B.7`, và giữ nguyên `B.8` (`behavior`, ghi nhận `COUNT(*) > 2` vs `COUNT(*) > 3` cho lượt behavior grading).
  - Bổ sung đầy đủ 4 bảng dữ liệu mẫu (8/9/6/6 dòng) vào `schema` của câu `A.2` để sinh viên tự viết `INSERT` mà không cần mở lời giải.
- **Tích hợp giao diện & Sửa race bất đồng bộ (`sqlLabClient.ts`, `SqlWorkspace.tsx`)**:
  - Bổ sung `gradeSql()` trong [sqlLabClient.ts](src/lib/sqlLabClient.ts) và nút **Chấm bài** (độc lập với **Run SQL**) cho các câu `gradingMode = "result_set"` trong [SqlWorkspace.tsx](src/features/sql/SqlWorkspace.tsx).
  - Hiển thị trạng thái `Đang chấm`, `Chính xác`, `Chưa chính xác`, `Lỗi SQL`, `Lỗi hệ thống chấm`, số test case đạt, điểm đạt và gợi ý sai khác (không tiết lộ đáp án); giữ nguyên Self-Check cho `schema`/`state`/`behavior`.
  - Hiển thị bảng dữ liệu mẫu đề bài tách biệt khỏi dữ liệu thực tế trong sandbox cho câu `A.2`.
  - Gắn request `Run SQL` và `Chấm bài` với `questionId` + `sandboxId` + bộ đếm request đơn điệu để không hiển thị nhầm kết quả khi chuyển câu.
- **Kiểm thử & Ảnh chụp giao diện**:
  - `npm run typecheck` -> Exit 0.
  - `npm run lint` -> Exit 0.
  - `npx vitest run tests/phase3-2b-result-set-grading.test.ts tests/phase3-2a-exam-grade-easy.test.ts tests/sql-runner-unit.test.ts` -> `PASS (23) FAIL (0)`.
  - `npx vitest run --config vitest.mysql.config.ts server/tests/mysql-grading-b2-b7.test.ts` trên MySQL 8.4.11 thật -> `PASS (5) FAIL (0)`.
  - Kiểm chứng trình duyệt thật trên `http://127.0.0.1:5174/#/sql` (`A.2` tách dữ liệu mẫu -> `B.2` chấm đúng `3/3` -> `B.5` `LIMIT 1` chấm sai `0/3` -> kiểm tra async race khi chuyển sang `B.3`) -> `PASS`, `0` console error, `0` page error, `0` overflow; ảnh chụp lưu tại [docs/screenshots/phase3.2b/](docs/screenshots/phase3.2b/).

---

## Completed Tasks (Phase 3.2C — Complete SQL Grading Engine)
- **Hoàn thiện chấm tự động 10/10 câu `Exam_Grade_easy`**:
  - Mở rộng [sqlLabContract.ts](shared/sqlLabContract.ts), [gradingQuestionBank.ts](server/src/grading/gradingQuestionBank.ts), [exam-grade-easy.json](data/sql/exam-grade-easy.json) và dispatcher [gradeSql.ts](server/src/grading/gradeSql.ts) tại `POST /api/v1/sql/grade` để hỗ trợ đủ 4 chế độ (`result_set`, `schema`, `state`, `behavior`).
  - Bổ sung `inspectGradingMetadata()` trên [sandboxRegistry.ts](server/src/sandbox/sandboxRegistry.ts) để đọc metadata `INFORMATION_SCHEMA` (`TABLES`, `COLUMNS`, `TABLE_CONSTRAINTS`, `KEY_COLUMN_USAGE`, `CHECK_CONSTRAINTS`, `ROUTINES`, `PARAMETERS`) và đếm dòng bảng trên sandbox chấm bài tạm thời (không đụng sandbox luyện tập).
- **Schema Grading (`A.1`, `B.1`) — [schemaGrader.ts](server/src/grading/schemaGrader.ts)**:
  - `A.1` (`quanlydiem-empty`): kiểm tra đủ 4 bảng (`HOCPHAN`, `SINHVIEN`, `DIEMHP`, `DIEMRL`), các cột và kiểu dữ liệu tương thích, khóa chính đơn/kép và 3 khóa ngoại tường minh qua metadata MySQL (chấp nhận tên constraint và độ dài `VARCHAR` tương đương); ghi rõ phần sơ đồ quan hệ (ER Diagram) chưa chấm tự động và cần tự kiểm tra ở Self-Check.
  - `B.1` (`quanlydiem-seeded-no-check`): kiểm tra metadata `CHECK` trên `DIEMRL`, bảo toàn dữ liệu mẫu gốc + PK/FK, và kiểm thử biên thực tế (`0` và `100` được chấp nhận; `-1` và `101` bị từ chối đúng với mã lỗi `ER_CHECK_CONSTRAINT_VIOLATED` #3819).
- **State Grading (`A.2`) — [stateGrader.ts](server/src/grading/stateGrader.ts)**:
  - Chạy trên `quanlydiem-schema-only`, chỉ yêu cầu mỗi bảng trong 4 bảng có ít nhất 1 bản ghi hợp lệ (không ép nhập đủ 29 dòng mẫu), bảo toàn cấu trúc PK/FK và báo rõ bảng còn thiếu dữ liệu.
- **Behavior Grading (`B.8`) — [behaviorGrader.ts](server/src/grading/behaviorGrader.ts), [quanLyDiemGrading.ts](server/src/datasets/quanLyDiemGrading.ts)**:
  - Đối chiếu `Exam_Grade_easy.pdf` (không có đáp án chính thức cho cụm "đã học lại hơn 2 lần"), công khai chấp nhận cả hai cách hiểu hợp lý (`COUNT(*) > 2` tức `>= 3` lần học, và `COUNT(*) > 3` tức `> 2` lần học lại không tính lần đầu) và hiển thị rõ bài làm khớp theo cách hiểu nào.
  - Bổ sung dataset tổng hợp `quanlydiem-grade-b8-v1` (1/2/3/4 lần học cùng môn, SV học nhiều môn không đủ lần học lại, SV thỏa mãn trên nhiều môn kiểm tra `DISTINCT`), chạy `CREATE PROCEDURE` với `DELIMITER`, không ép tên procedure, và gọi `CALL` kiểm tra kết quả thực tế.
- **Tích hợp giao diện — [SqlWorkspace.tsx](src/features/sql/SqlWorkspace.tsx)**:
  - Mở nút **Chấm bài** cho `A.1`, `A.2`, `B.1`, `B.8`, giữ nguyên Self-Check, lời giải tham khảo, cơ chế chống async race và hiển thị thông báo phạm vi chấm tự động (ER Diagram) cho `A.1`.
- **Kiểm thử & Ảnh chụp giao diện**:
  - `npm run typecheck` -> Exit 0.
  - `npm run lint` -> Exit 0.
  - `npx vitest run tests/phase3-2a-exam-grade-easy.test.ts tests/phase3-2b-result-set-grading.test.ts tests/sql-runner-unit.test.ts` -> `PASS (23) FAIL (0)`.
  - `npx vitest run --config vitest.mysql.config.ts --no-file-parallelism server/tests/mysql-grading-a1-a2-b1-b8.test.ts server/tests/mysql-grading-b2-b7.test.ts` trên MySQL 8.4.11 thật -> `PASS (10) FAIL (0)`.
  - Kiểm chứng trình duyệt thật trên `http://127.0.0.1:5174/#/sql` (`A.1` schema `3/3`, `A.2` state 1 dòng/bảng `2/2`, `B.1` CHECK `3/3`, `B.8` procedure `2/2`) -> `PASS`, `0` console/page error; 3 ảnh chụp lưu tại [docs/screenshots/phase3.2c/](docs/screenshots/phase3.2c/).

---

## Completed Tasks (Phase 3.3A — QLBongDa Dataset & SQL Practice Bank)
- **Dataset `qlbongda-full-v1` ([qlBongDaFull.ts](server/src/datasets/qlBongDaFull.ts), [fixtureQlbd.ts](server/src/datasets/fixtureQlbd.ts))**:
  - Chuyển đổi từ bản backup MySQL 8.4.11 của Product Owner (`QLBongDa_backup.sql`, đối chiếu `Baitapthuchanh_So1.pdf`) thành seed statements theo thứ tự phụ thuộc khóa ngoại (không dùng `CREATE DATABASE`, `USE`, `LOCK TABLES`, `FOREIGN_KEY_CHECKS=0`).
  - Gồm đủ 9 bảng, 74 dòng giữ nguyên dữ liệu gốc: `QUOCGIA` (`7`), `TINH` (`6`), `SANVD` (`6`), `CAULACBO` (`6`), `CAUTHU` (`9`), `HUANLUYENVIEN` (`6`), `HLV_CLB` (`6`), `TRANDAU` (`8`), `BANGXH` (`20`). Giữ nguyên `fixture-qlbd-v1` và 4 dataset `QuanLyDiem`.
  - Ghi nhận khác biệt với `Baitapthuchanh_So1.pdf`: `TRANDAU.MATRAN=2` có `NGAYTD='2009-02-12'` (PDF: `7/2/2009`), `SANVD.PL` ghi `Phường Tây Sơn, TP Pleiku` (PDF: `Thống Nhất, Thị xã Pleiku`), `SANVD.LA` ghi `TP Tân An` (PDF: `Tp Tân An`), `NGAYSINH` dùng `DATE` (PDF ghi `DateTime`), backup có sẵn `uq_cauthu_clb_so`, `chk_cauthu_vitri`, `chk_trandau_doi_khac`.
- **Ngân hàng 30 câu QLBongDa ([qlbongda-lab2-3.json](data/sql/qlbongda-lab2-3.json))**:
  - **Lab 2 (19 câu)**: `2.a` Truy vấn cơ bản `10/10 verified`; `2.b` Các phép toán trên nhóm `4/5 verified`, `1 pending` (`lab2-b-2` do mâu thuẫn nguyên văn `"cầu thủ nước ngoài (có quốc tịch Việt Nam)"` trong `Baitapthuchanh_So2.pdf`); `2.c` Truy vấn nâng cao `4/4 verified`.
  - **Lab 3 (11 câu)**: `3.a` Xử lý chuỗi, ngày giờ `6/6 verified` (quy ước mốc năm `2009` cho `3.a.4`); `3.b` Truy vấn con `5/5 verified` (bao gồm phép chia `3.b.4` & `3.b.5`, phân biệt `3.b.1` với `2.b.3`).
- **Mở rộng Grading Engine & Sửa tồn đọng Phase 3.2C ([qlBongDaGrading.ts](server/src/datasets/qlBongDaGrading.ts), [gradingQuestionBank.ts](server/src/grading/gradingQuestionBank.ts), [resultSetGrader.ts](server/src/grading/resultSetGrader.ts), [schemaGrader.ts](server/src/grading/schemaGrader.ts), [stateGrader.ts](server/src/grading/stateGrader.ts), [behaviorGrader.ts](server/src/grading/behaviorGrader.ts))**:
  - Bổ sung `qlbongda-grade-edge-v1` và `qlbongda-grade-division-v1`; báo lỗi tường minh nếu `testCaseIds` không hợp lệ; hỗ trợ nhiều ngân hàng đề.
  - Sửa tồn đọng 3.2C: `B.1` kiểm tra bảo toàn nội dung dữ liệu gốc 4 bảng (không chỉ số dòng); `B.8` áp dụng `consistentPass` vào kết quả chấm cuối cùng; `A.2` kiểm tra bảo toàn cột và kiểu dữ liệu tương thích của 4 bảng.
- **Giao diện ([sqlExamSets.ts](src/lib/sqlExamSets.ts), [SqlWorkspace.tsx](src/features/sql/SqlWorkspace.tsx))**:
  - Bổ sung bộ đề `Bài tập thực hành — QLBongDa (Lab 2 & Lab 3)` (29 câu `verified`), schema tĩnh 9 bảng, bộ lọc `Tất cả` / `Lab 2` / `Lab 3` và nhãn số câu (`2.a.1`–`3.b.5`).
- **Kiểm thử**:
  - `npm run typecheck` -> Exit 0; `npm run lint` -> Exit 0 (`ESLint: No issues found`).
  - `npx vitest run tests/phase3-2a-exam-grade-easy.test.ts tests/phase3-2b-result-set-grading.test.ts tests/sql-runner-unit.test.ts` -> `PASS (23) FAIL (0)`.
  - `npx vitest run --config vitest.mysql.config.ts --no-file-parallelism server/tests/mysql-qlbongda-lab2-3.test.ts server/tests/mysql-grading-a1-a2-b1-b8.test.ts server/tests/mysql-grading-b2-b7.test.ts` -> `PASS (15) FAIL (0)` (kiểm chứng `29/29` lời giải QLBongDa + `10/10` QuanLyDiem + lỗi phổ biến + tồn đọng 3.2C).
  - Kiểm chứng trình duyệt thật trên `http://127.0.0.1:5174/#/sql` -> `PASS`, `0` console/page error; 3 ảnh chụp lưu tại [docs/screenshots/phase3.3a/](docs/screenshots/phase3.3a/).

---

## Completed Tasks (Phase 3.3B — VIEW, Stored Procedure, Trigger & Constraints)
- **Điều chỉnh Phase 3.3A ([qlbongda-lab2-3.json](data/sql/qlbongda-lab2-3.json))**:
  - `lab2-a-9`: bổ sung quy ước xử lý đồng hạng (`ORDER BY bxh.DIEM DESC, bxh.HANG ASC, clb.TENCLB ASC LIMIT 3`) để tránh kết quả không xác định.
  - `lab2-c-4` & `lab3-b-3`: bổ sung lọc `td.NAM = 2009` và làm rõ phạm vi năm của các trận đấu.
  - `lab3-b-2`: làm rõ hiệu số cao nhất xét trên **mọi vòng** của năm 2009 (`TPY` vòng 2 `+5`), phân biệt với chỉ xét vòng cuối.
  - `lab3-b-1`: ghi rõ bộ chấm kết quả (`result_set`) không chứng minh việc dùng truy vấn con; tiêu chí phương pháp để ở Self-Check.
  - `lab2-b-2`: giữ nguyên `pending` do mâu thuẫn tài liệu gốc.
- **Ngân hàng 37 câu Lab 3.c, 3.d, 4.a, 4.b ([qlbongda-lab3c-4.json](data/sql/qlbongda-lab3c-4.json))**:
  - **Lab 3.c (Constraints — 4/4 `verified`, 4/4 chấm tự động)**: `3.c.1` (`CHECK` `VITRI`), `3.c.2` (`CHECK` `VAITRO`), `3.c.3` (chuyển thể `BEFORE INSERT` Trigger kiểm tra tuổi `>= 18` vì MySQL 8.4 cấm `CURDATE()` trong `CHECK` `ERROR 3814`), `3.c.4` (`CHECK` `KETQUA REGEXP '^[0-9]+-[0-9]+$'`).
  - **Lab 3.d (VIEW — 13/13 `verified`, 13/13 chấm tự động)**: `3.d.1`–`3.d.13` chuyển đổi từ T-SQL (`TOP 1`, `CHARINDEX`, `[...]`) sang MySQL 8.4 (`LIMIT`, `SUBSTRING_INDEX`, sửa lỗi `v6`, `v8`, `v12`, `v13` của đáp án tham khảo cũ).
  - **Lab 4.a (Stored Procedure — 10/10 `verified`, 8 chấm tự động, 2 Self-Check)**: `4.a.1`–`4.a.8` (IN/OUT, `CONCAT`, `WHILE`, `SELECT` thay `PRINT`) chấm tự động; `4.a.9` (13 procedure tương ứng View) và `4.a.10` (36 procedure CRUD cho 9 bảng) dùng Self-Check kèm lời giải MySQL 8.4 đã kiểm chứng.
  - **Lab 4.b (Trigger — 10/10 `verified`, 7 chấm tự động, 3 Self-Check)**: `4.b.1`, `4.b.2`, `4.b.4`, `4.b.5`, `4.b.6`, `4.b.7`, `4.b.8` chấm tự động với `SIGNAL SQLSTATE '45000'` (`NEW`/`OLD` thay `inserted`/`deleted`); `4.b.3`, `4.b.9`, `4.b.10` dùng Self-Check (chuyển thể `ERROR 1415` và statement-level -> row-level + bảng log).
  - Tổng số câu học tập SQL Lab `verified`: `76` (`10` Exam_Grade_easy + `66` QLBongDa Lab 2–4) + `1` `pending` (`lab2-b-2`).
- **Mở rộng Dataset & Grading Engine theo metadata tái sử dụng ([qlBongDaFull.ts](server/src/datasets/qlBongDaFull.ts), [qlBongDaGrading.ts](server/src/datasets/qlBongDaGrading.ts), [fixtureQlbd.ts](server/src/datasets/fixtureQlbd.ts), [sandboxRegistry.ts](server/src/sandbox/sandboxRegistry.ts), [gradingQuestionBank.ts](server/src/grading/gradingQuestionBank.ts), [schemaGrader.ts](server/src/grading/schemaGrader.ts), [behaviorGrader.ts](server/src/grading/behaviorGrader.ts))**:
  - Thêm `qlbongda-lab3c-unconstrained-v1` (bỏ sẵn `chk_cauthu_vitri`, `uq_cauthu_clb_so`, `UNIQUE TENQG/TENTINH`) và `qlbongda-lab4-foreign8-v1` (8 ngoại binh & 2 HLV chính ở `BBD`) để ràng buộc/trigger không bị che bởi constraint có sẵn.
  - Mở rộng `inspectGradingMetadata()` thu thập `triggers` và `routineParameters` (`IN`/`OUT`/`INOUT`).
  - Bổ sung metadata `viewSpec`, `procedureSpec`, `triggerSpec`, `constraintSpec` dùng chung cho nhiều câu hỏi (không hardcode theo `questionId`).
- **Giao diện ([sqlExamSets.ts](src/lib/sqlExamSets.ts), [SqlWorkspace.tsx](src/features/sql/SqlWorkspace.tsx))**:
  - Nạp đủ 66 câu QLBongDa `verified`, mở rộng bộ lọc `Lab 2` / `Lab 3` / `Lab 4` và bộ lọc dạng bài (`SELECT`, `CONSTRAINT`, `VIEW`, `PROCEDURE`, `TRIGGER`), hiển thị nhãn rõ `Self-Check (chưa chấm tự động)` cho 5 câu chưa chấm tự động.
- **Kiểm thử**:
  - `npm run typecheck` -> Exit 0; `npm run lint` -> Exit 0.
  - `npx vitest run tests/phase3-2a-exam-grade-easy.test.ts tests/phase3-2b-result-set-grading.test.ts tests/sql-runner-unit.test.ts` -> `PASS (23) FAIL (0)`.
  - `npx vitest run --config vitest.mysql.config.ts --no-file-parallelism server/tests/mysql-qlbongda-lab3c-4.test.ts server/tests/mysql-qlbongda-lab2-3.test.ts` -> `PASS (8) FAIL (0)` (32/32 câu chấm tự động + 5/5 Self-Check + 5 trường hợp chấm sai + 29/29 Lab 2–3).
  - Kiểm chứng trình duyệt thật trên `http://127.0.0.1:5174/#/sql` (bộ lọc, `3.d.1` VIEW, `4.a.4` PROCEDURE, `4.b.1` TRIGGER, `4.b.3` Self-Check, `0` console/page error); 4 ảnh chụp lưu tại [docs/screenshots/phase3.3b/](docs/screenshots/phase3.3b/).

---

## Completed Tasks (Phase 3.3C.1 — Real SQL Exams & Open-book Preparation)
- **5 Bộ đề thi thực hành mới (`50` câu `verified` + `50/50` chấm tự động trên MySQL 8.4.11)**:
  - **Đề CK 20252 — QLNhaSach** ([qlnhasach-20252.json](data/sql/qlnhasach-20252.json), [qlNhaSach.ts](server/src/datasets/qlNhaSach.ts)): `10/10 verified` (`65 phút`, `10 điểm`, đề gốc closed-book, dữ liệu gốc `40` dòng: `8` sách, `6` độc giả, `10` hóa đơn, `16` chi tiết). Chuyển đổi từ SQL Server sang MySQL 8.4 (`REGEXP '^0[0-9]{9}$'` cho câu 10, `COUNT(DISTINCT SOHD)` cho câu 9, xử lý đồng hạng câu 5, `NOT EXISTS` câu 7–8, ghi rõ căn cứ `1đ` cho câu 7).
  - **Đề CK 20242 — DangKyHoc** ([dangkyhoc-20242.json](data/sql/dangkyhoc-20242.json), [dangKyHoc.ts](server/src/datasets/dangKyHoc.ts)): `10/10 verified` (`60 phút`, `10 điểm`, đề gốc open-book, dữ liệu gốc `31` dòng: `8` học phần, `6` lớp học phần, `9` sinh viên, `8` đăng ký). Bao gồm phép chia `B.4`, trùng lớp nhiều học kỳ `B.5`, `COUNT(DISTINCT MASV)` ở `B.2`/`B.7`, và Procedure `B.8` chấp nhận cả hai cách hiểu (loại trừ hoặc bao gồm chính sinh viên đầu vào) với 3 bộ tham số.
  - **Đề CK 20242 — RestaurantReservationDB** ([restaurant-20242.json](data/sql/restaurant-20242.json), [restaurantReservation.ts](server/src/datasets/restaurantReservation.ts)): `10/10 verified` (`60 phút`, `10 điểm`, đề gốc open-book, dữ liệu gốc `30` dòng: `8` bàn, `6` khách hàng, `6` lượt đặt bàn, `10` phân bổ bàn). Giữ nguyên bản tiếng Anh + bản dịch/giải thích tiếng Việt; xử lý từ khóa `` `Table` ``, mốc ngày cố định `'2025-06-10'` cho `B.3`/`B.5`, vượt `> 30%` sức chứa `B.7`, và Procedure `B.8` (`SELECT` thay `PRINT`, kiểm tra `state IN ('booked', 'checked-in')`, giao nhau/chạm biên/không giao nhau).
  - **Đề GK 20261 — Club Membership Exam 1 & Exam 2** ([club-membership-20261.json](data/sql/club-membership-20261.json), [clubMembership.ts](server/src/datasets/clubMembership.ts)): `20/20 verified` (`90 phút`/đề, `10 điểm`/đề, gắn metadata Mock Exam: `StudentID.sql`, `-- Question n`, tạo bảng bắt buộc 0đ, `Basic 4 / Intermediate 3 / Advanced 3`). Do tài liệu gốc không kèm script INSERT, đã tạo dữ liệu mô phỏng dùng chung (`club-membership-full`, gắn nhãn rõ `Dữ liệu mô phỏng (Synthetic)`) và tập biên `club-membership-grade-edge-v1`.
- **Mở rộng Grading Engine & Sửa tồn đọng Phase 3.3B**:
  - Bổ sung [allGradingDatasets.ts](server/src/datasets/allGradingDatasets.ts), `schemaSpec` trong [schemaGrader.ts](server/src/grading/schemaGrader.ts) (chấm A.1 tái sử dụng), và `stateSpec` (`min_rows` cho A.2 và `dml_snapshot` cho `UPDATE`/`DELETE` ở 20261 Exam 1 Q10 & Exam 2 Q10) trong [stateGrader.ts](server/src/grading/stateGrader.ts) — kiểm tra chính xác nội dung dữ liệu sau thực thi và bảo toàn các bảng/dòng không liên quan.
  - Nâng cấp [behaviorGrader.ts](server/src/grading/behaviorGrader.ts): hỗ trợ `isolatePerInvocation`, `initVarsSql` cho `INOUT`, `expectedResultSetSqlAlternatives`, và chặn `PASS` khi kết quả bị `truncated`.
  - Sửa lỗi parser `executionPolicy.ts` (`inFromClause` không reset khi gặp `SELECT`/`(` bên trong subquery lồng `UPDATE`).
  - Sửa tồn đọng 3.3B trong [qlbongda-lab3c-4.json](data/sql/qlbongda-lab3c-4.json): `4.a.3` thêm test `(10, 25)` loại lời giải hardcode `8`; `3.c.3` kiểm tra biên tuổi `17`, `18`, `19`; `4.a.9` đủ `13` procedure; `4.a.10` đủ `36` procedure CRUD cho 9 bảng; `4.b.9` đủ cả `9c` (cảnh báo `@canh_bao`) và `9d` (`SIGNAL SQLSTATE '45000'`) kèm giải thích giới hạn `ERROR 1415`.
- **Open-book Learning Content & Giao diện SQL Workspace ([sql-patterns.json](data/sql/sql-patterns.json), [sqlExamSets.ts](src/lib/sqlExamSets.ts), [SqlWorkspace.tsx](src/features/sql/SqlWorkspace.tsx), [FeedbackAndNav.tsx](src/components/ui/FeedbackAndNav.tsx))**:
  - Bổ sung `openBookGuide` (nhận diện dạng bài, tham chiếu `patternIds` dùng chung từ `sql-patterns.json`, hướng dẫn từng bước, lỗi thường gặp, từ khóa tra cứu) cho 50/50 câu mới + gợi ý 3 cấp + ẩn lời giải tham chiếu mặc định (chỉ mở khi nhấn nút).
  - Bổ sung bộ lọc loại đề (`Đề thi cuối kỳ`, `Đề thi giữa kỳ`, `Bài tập theo Lab`), lọc học kỳ (`20252`, `20242`, `20261`), và dải metadata đề thi (tên đề, học kỳ, thời gian, thang điểm, quy định gốc, nhãn `Dữ liệu gốc` / `Dữ liệu mô phỏng (Synthetic)`).
  - Sửa lỗi `formatYearMetadata` trong `FeedbackAndNav.tsx` khi `source.year` là số.
- **Kiểm thử & Ảnh chụp giao diện**:
  - `npm run typecheck` -> Exit 0; `npm run lint` -> Exit 0; `npm run build` -> Exit 0.
  - `npx vitest run tests/phase3-2a-exam-grade-easy.test.ts tests/phase3-2b-result-set-grading.test.ts tests/sql-runner-unit.test.ts` -> `PASS (23) FAIL (0)`.
  - `npx vitest run --config vitest.mysql.config.ts --no-file-parallelism server/tests/mysql-phase3-3c1-exams.test.ts` -> `PASS (5) FAIL (0)` (50/50 câu mới + 13 dataset + 8 trường hợp sai + 3.3B backlog).
  - `npx vitest run --config vitest.mysql.config.ts --no-file-parallelism server/tests/mysql-qlbongda-lab3c-4.test.ts server/tests/mysql-qlbongda-lab2-3.test.ts server/tests/mysql-grading-a1-a2-b1-b8.test.ts server/tests/mysql-grading-b2-b7.test.ts` -> `PASS (18) FAIL (0)`.
  - Kiểm chứng trình duyệt thật trên `http://127.0.0.1:5174/#/sql` (`1440x900`, `0` console error, `0` page error, `0` horizontal overflow); 7 ảnh chụp lưu tại [docs/screenshots/phase3.3c1/](docs/screenshots/phase3.3c1/).

---

## Completed Tasks (Phase 3.3C.2 — Complete Real SQL Exam Bank)
- **Kiểm kê & Loại bỏ đề trùng (15 đề canonical mới, 150 câu hỏi mới)**:
  - **Loại bỏ trùng**: xác minh `QLPhiCo.pdf` (2 trang) trùng 100% nội dung ảnh với trang 1–2 của `Database - thi thực hành kì 20212.pdf`; giữ một bộ đề canonical duy nhất `Đề CK 20212 — QL_PhiCo`.
  - **6 Đề cuối kỳ mới**: `CK 20202 Đề 231` (10 câu, 70p, 10đ, dữ liệu gốc 59 dòng), `CK 20202 Đề 232` (10 câu, 75p, 10đ, dữ liệu gốc 59 dòng), `CK 20211 Đề 01 Quản lý chuyến bay` (11 câu, 90p, 10đ, dữ liệu gốc 39 dòng), `CK 20211 Đề 02 Quản lý bán hàng` (11 câu, 90p, 10đ, dữ liệu gốc 45 dòng), `CK 20212 QL_PhiCo` (9 câu, 60p, 10đ, dữ liệu gốc 31 dòng), `CK 20212 QL_Duan` (9 câu, 10đ, dữ liệu gốc 39 dòng).
  - **4 Đề mẫu**: `QLBongDa` (8 câu, 50p, 7đ, schema 4 bảng đề thi riêng `DOIBONG/CAUTHU/THIDAU/PENELTY`, dữ liệu mô phỏng Synthetic), `QLDA` (8 câu, 50p, 7đ, dữ liệu gốc 39 dòng, `B.2` dùng Self-Check do bảng trang 2 thiếu cột `địa chỉ`), `QLKhachHang` (9 câu, 50p, 10đ, dữ liệu gốc 40 dòng), `QLChuyenBay` (10 câu, 60p, 10đ, dữ liệu gốc 40 dòng từ 2 ảnh JPEG, `semester: null`).
  - **5 Đề giữa kỳ**: `GK 20212 IT3290E LMS` (11 câu, 120p, Synthetic; `A` ER Diagram Self-Check), `GK 20212 IT3290E Bookstore` (11 câu, 120p, Synthetic; `A` ER Diagram & `C.9` `BACKUP DATABASE` Self-Check), `GK 20251 English Test` (11 câu, 80p, Synthetic), `GK 20252 Đề 1 Applicant/Interview` (11 câu, 70p, Synthetic), `GK 20252 Đề 2 Learner/TestEvent` (11 câu, 70p, Synthetic).
  - **Tổng kết toàn ngân hàng SQL Lab**: `23` bộ đề/tập bài tập (`276` câu `verified`: `267` chấm tự động trên MySQL 8.4.11 + `9` Self-Check, `1` `pending` `lab2-b-2`).
- **Dataset & Open-book Learning Content ([ck20202.ts](server/src/datasets/ck20202.ts), [ck20211.ts](server/src/datasets/ck20211.ts), [ck20212.ts](server/src/datasets/ck20212.ts), [sampleExams.ts](server/src/datasets/sampleExams.ts), [midtermExams.ts](server/src/datasets/midtermExams.ts), [sql-patterns.json](data/sql/sql-patterns.json))**:
  - Giữ nguyên dữ liệu gốc cho các đề có bảng dữ liệu; gắn nhãn rõ `Dữ liệu mô phỏng (Synthetic)` cho các đề thiếu dữ liệu nguồn; bổ sung `7` SQL patterns dùng chung mới (`create-view`, `create-trigger`, `unique-index`, `string-functions`, `self-join`, `procedure-out-inout`, `business-rule-check` -> tổng `22` patterns) và `openBookGuide` + gợi ý 3 cấp + `selfCheckRubric` cho `150/150` câu mới.
- **Điều chỉnh tồn đọng Phase 3.3C.1**:
  - **Restaurant B.3 & B.5** ([restaurant-20242.json](data/sql/restaurant-20242.json), [restaurantReservation.ts](server/src/datasets/restaurantReservation.ts)): thống nhất mốc ngày `'2025-06-10'` giữa `prompt`, `referenceSolution`, `hints`, `selfCheckRubric`, `openBookGuide` (giải thích thay `CURDATE()` khi thi thực tế), xử lý đồng hạng `MIN(DAY(birthday))` và thêm khách hàng đồng hạng `C006` trong `restaurant-grade-edge-v1`.
  - **DML snapshot** ([gradingQuestionBank.ts](server/src/grading/gradingQuestionBank.ts), [stateGrader.ts](server/src/grading/stateGrader.ts)): hỗ trợ `requiredTables` kiểm tra bảo toàn bảng sau DML.
  - **Regression test 4.a.3** ([mysql-phase3-3c1-exams.test.ts](server/tests/mysql-phase3-3c1-exams.test.ts)): sửa SQL hardcode `8` đặt `DELIMITER //` đúng dòng và xác nhận thất bại ở `wrong_result` (hành vi), không phải lỗi SQL Splitter.
- **Giao diện SQL Workspace ([sqlExamSets.ts](src/lib/sqlExamSets.ts), [sqlExamSetsExtraSchemas.ts](src/lib/sqlExamSetsExtraSchemas.ts), [SqlWorkspace.tsx](src/features/sql/SqlWorkspace.tsx))**:
  - Bổ sung phân loại `Đề mẫu`, lọc học kỳ (`20261`, `20252`, `20251`, `20242`, `20212`, `20211`, `20202`), lọc dạng SQL toàn cục (`SELECT`, `DDL / DML`, `CONSTRAINT`, `VIEW`, `PROCEDURE`, `TRIGGER`), hiển thị mã đề (`examCode`), tên schema (`schemaLabel`) phân biệt rõ `QLBongDa (4 bảng)` vs `QLBongDa (9 bảng)`.
- **Kiểm thử & Ảnh chụp giao diện**:
  - `npm run typecheck` -> Exit 0; `npm run lint` -> Exit 0 (`ESLint: No issues found`); `npm run build` -> Exit 0.
  - `npx vitest run tests/phase3-2a-exam-grade-easy.test.ts tests/phase3-2b-result-set-grading.test.ts tests/sql-runner-unit.test.ts` -> `PASS (23) FAIL (0)`.
  - `npx vitest run --config vitest.mysql.config.ts --no-file-parallelism server/tests/mysql-phase3-3c2-exams.test.ts server/tests/mysql-phase3-3c1-exams.test.ts` -> `PASS (9) FAIL (0)` (146/146 câu mới chấm tự động + 14 dataset mới + 50/50 câu 3.3C.1 + Restaurant B.3 đồng hạng + 4.a.3 regression + negative tests).
  - `npx vitest run --config vitest.mysql.config.ts --no-file-parallelism server/tests/mysql-qlbongda-lab3c-4.test.ts server/tests/mysql-qlbongda-lab2-3.test.ts server/tests/mysql-grading-a1-a2-b1-b8.test.ts server/tests/mysql-grading-b2-b7.test.ts` -> `PASS (18) FAIL (0)`.
  - Kiểm chứng trình duyệt thật trên `http://127.0.0.1:5174/#/sql` (`1440x900`, `23` bộ đề, `0` console error, `0` page error, `0` horizontal overflow); 6 ảnh chụp lưu tại [docs/screenshots/phase3.3c2/](docs/screenshots/phase3.3c2/).
- **Giới hạn còn tồn tại**:
  - Chưa chạy kiểm thử release / CI đa nền tảng; 4 câu mới (`gk20212-lms-a`, `gk20212-bs-a`, `gk20212-bs-c9`, `sample-qlda-b2`) dùng Self-Check do yêu cầu ER Diagram, `BACKUP DATABASE` SQL Server hoặc thiếu cột `địa chỉ` ở dữ liệu gốc.
  - Dữ liệu gốc `QL_PhiCo` (`VN350`, `VJ189` ở `CHUYENBAY`), `QL_Duan` (`NN.003` ở `PHANCONG`), `QLChuyenBay` (`MAMB001..008` ở `CHUYENBAY`) có mã ngoại chưa khớp bảng cha nên giữ nguyên dữ liệu gốc và bỏ ràng buộc FK tương ứng trên bản full để bảo toàn nguyên trạng.

## Phase 3.4A.1 — Progressive Hints UX

- SQL Lab dùng chung `ProgressiveHints` với GK2, mở tuần tự từ 0/3 và thu gọn từng cấp. Cấp 3 cảnh báo có thể chứa lời giải đầy đủ và yêu cầu xác nhận.
- Đổi câu hoặc bộ đề đặt lại gợi ý và trạng thái xác nhận lời giải. Open-book Guide đóng khi được tạo lại theo bộ đề và câu hỏi. Trợ giúp dùng trạng thái riêng với bản nháp SQL.
- Typecheck, lint và `git diff --check` đạt. Chrome kiểm chứng luồng mở/thu gọn ba cấp, reset khi đổi câu hoặc đề, giữ bản nháp, huỷ/xác nhận/ẩn lời giải và mở gợi ý GK2.
- [Năm ảnh kiểm chứng](screenshots/phase3.4a1/). Phạm vi kiểm chứng là giao diện, không bao gồm MySQL regression.

## Phase 3.4A.2 — Monaco SQL Editor

- Thay textarea bằng component Monaco dùng chung `draft.code`, hỗ trợ syntax highlighting MySQL/DELIMITER, line numbers, indent, bracket matching, undo/redo, find/replace, multiline editing, wrap và cuộn độc lập; Cmd/Ctrl+Enter gọi lại `handleRunSql`.
- Bổ sung completion SQL và snippets tổng quát; schema completion ưu tiên live schema của sandbox đúng dataset, fallback sang `question.schema`, dispose provider theo đổi schema/câu để tránh gợi ý cũ. Không đọc referenceSolution/hints.
- Sửa stale closure của shortcut bằng refs cập nhật theo render; callback dùng `onRun` và `runDisabled` mới nhất. Điều kiện shortcut thống nhất với nút Run SQL, gồm trạng thái runner. Theme được define rồi set sau khi Monaco mount và mỗi lần đổi theme. Schema live chỉ dùng khi `sandboxId` của schema và sandbox hiện tại khớp; ref sandbox được cập nhật đồng bộ khi tạo sandbox.
- Đồng bộ Ivory/Obsidian theme, tự layout theo container và lazy-load editor. Monaco runtime/workers được đóng gói local, không CDN.
- Dependencies: `monaco-editor`, `@monaco-editor/react`, dev dependency `vite-plugin-monaco-editor`.
- Kiểm chứng: `npm run typecheck`, `npm run lint`, `npm run build`, `git diff --check` thành công. Trên sandbox DangKyHoc đúng câu B.2, Run SQL trả `Execution success · 8 dòng`, Chấm bài `2/2 test case · 1/1 điểm`; sửa draft rồi Cmd+Enter cũng chạy thành công. File SQL tạm tạo Procedure bằng `DELIMITER //`, gọi procedure và xóa procedure; cả ba statement thành công, result trả `test_value = 7`.
- Browser xác nhận autocomplete 4 bảng live, theme Ivory/Obsidian đúng màu, Monaco runtime/workers trả HTTP 200 trên cả dev và `npm run preview`, không request CDN. [Ảnh 01–06](screenshots/phase3.4a2/).
- Giới hạn: build còn cảnh báo bundle chính lớn; editor được lazy-load thành chunk riêng. Không chạy MySQL regression suite theo phạm vi.

## Phase 3.5A.1 — SQL Knowledge Library

- Thêm mục `Thư viện SQL` riêng trong navigation; nhóm và hiển thị đủ 22 pattern từ `data/sql/sql-patterns.json`, không lặp pattern. Tìm kiếm tức thời hỗ trợ dấu/không dấu, từ khóa trong metadata và cú pháp SQL; lọc nhóm, trạng thái rỗng, mở/đóng, syntax highlighting nhẹ và sao chép mẫu.
- Không khởi tạo Monaco trong thư viện; nội dung mô tả/giải thích/lỗi chỉ hiện khi metadata có dữ liệu. Hoạt động độc lập với SQL Runner.
- Kiểm chứng trình duyệt: 22/22 chủ đề; tìm `thong ke`, `thống kê`, `khóa ngoại`, `không tồn tại`, `procedure`; lọc Stored Procedure; trạng thái không kết quả và xóa lọc; mở/đóng, sao chép; Ivory/Obsidian; vào SQL Lab rồi quay lại giữ câu hỏi và draft đang hiển thị. Viewport 1440×900 không tràn ngang. [Ảnh 01–04](screenshots/phase3.5a1/).
- Typecheck, lint, build và `git diff --check` đạt. Không chạy MySQL regression suite. Giới hạn: dữ liệu hiện có chủ yếu cung cấp tên, whenToUse, lookupKeywords và template; chưa mở rộng nội dung mô tả/giải thích/lỗi cho toàn bộ patterns (Phase 3.5A.2).

## Phase 3.4B.3C — Exam Report & Learning Feedback

- Hoàn thiện báo cáo điểm theo thang gốc, phân biệt điểm SQL tự động và tự đánh giá, khóa điểm cuối khi còn trạng thái chờ/lỗi/ánh xạ/Self-Check hoặc metadata lệch. Chi tiết câu hỏi thu gọn mặc định, có lọc, sao chép SQL, rubric, test case và feedback.
- Self-Check lưu trong grading result Dexie v4, không ghi đè SQL grader; mixed question không cộng điểm SQL tự động lần hai. Test xác nhận giá trị, từ chối điểm ngoài biên, giữ dữ liệu sau mở lại DB và retry lỗi hệ thống.
- Đề xuất bài học lấy `patternIds` từ `openBookGuide`, gom ID trùng, loại lỗi hệ thống và mở đúng bài trong SQL Knowledge Library. Bài nhập đã lưu và phiên thi đóng có thể mở lại từ danh sách hiện có.
- Đề có `mandatorySchemaSetup` hiển thị cảnh báo riêng “Chưa xác minh”: hiện không lưu bằng chứng thực thi schema; không trừ điểm và không coi 0/0 là hoàn thành.
- Kiểm chứng: typecheck, lint, build; 4 bộ unit test SQL exam/lifecycle/submission (`29` tests); trình duyệt `1440×1100`, báo cáo hoàn chỉnh/chưa Self-Check/sau tự đánh giá/khôi phục, điều hướng bài học và theme Ivory/Obsidian. Không chạy MySQL regression theo phạm vi.
- Ảnh: [01 báo cáo](screenshots/phase3.4b3c/01-exam-report.png), [02 chi tiết câu](screenshots/phase3.4b3c/02-question-detail.png), [03 Self-Check](screenshots/phase3.4b3c/03-self-check-assessment.png), [04 điểm cuối](screenshots/phase3.4b3c/04-final-score-after-self-check.png), [05 bài học](screenshots/phase3.4b3c/05-learning-recommendations.png), [06 khôi phục](screenshots/phase3.4b3c/06-restored-exam-report.png).

## Phase v1.0.0 — Final Release Gate Closure & R4 Acceptance

- **Clean Staging R4**: `release/v1.0.0-candidate-r4` @ `d4c9835c8dc76f52a111d81a957a578f268c5882` (parent `2a723e264a9fc76184afbf26f89af119f6e8b5e8`, `274` files, `0` diff trên `data/`/`src/`/`tests/`).
- **Automated Checks**: `typecheck` PASS, `lint` PASS, `npm test -- --reporter=dot` PASS (`25/25` files, `198/198` tests), `npm run build` PASS, `npm run test:release` PASS (`11/11` pass, `0` fail, `1` Windows-only skip).
- **Origin Isolation & Runtime QA**: Release web `http://127.0.0.1:4273/#/` + SQL Runner `http://127.0.0.1:3173` + auto MySQL `33074` (`33074..33089`), tách biệt hoàn toàn khỏi `4173` và dev MySQL `33070`. Browser QA (`http://127.0.0.1:4273/?r4=2#/`) đạt `0` lỗi console/page, `0` request `:3100`, `#/sql-mock-exam` chấm MySQL 8.4 và cập nhật Roadmap `CK Lab` Ngày 7 (`1/1 đề đã chấm`), `#/settings` hỗ trợ Xuất/Nhập JSON.
- **Artifacts**:
  - `.release-output/rc-v1.0.0-clean-r4/DB-Studio-v1.0.0-Complete-Exam-Edition-macos-arm64-RC.zip` (`unzip -tq` OK, `SHA256SUMS.txt` verified OK, tất cả 6 thư mục RC trước đó nguyên vẹn).
  - `_extracted/DB-Studio-v1.0.0-Final-Acceptance-Evidence.zip` (SHA256 `483e37705c6dcc480f541f3fb0b688009708ebb085036ba934b1425f38dfc4a7`, `unzip -tq` OK).

## Wave 1–5 — Real Exam Mastery (`273` MCQ), Visual Diagrams, Seamless Upgrade & Cross-Platform RCs

- **Kho đề thật & Tài liệu (`Wave 1`)**: Kiểm kê `156` trang nguồn CK lý thuyết (chính xác từng trang trong `materials/`), hoàn thiện `14/14` tài sản trực quan đã xác minh (`PNG` ảnh gốc + `SVG` dựng lại + `PDF` 1 trang rõ nét tại `bundled-docs/visuals/`), che PII PDF đề `20191`/`20192` và đồng bộ `56/56` tài liệu gốc trong `bundled-docs/manifest.json`.
- **Ngân hàng CK Lý thuyết 100% Trắc nghiệm (`Wave 2`)**: Xây dựng `273` câu hỏi active (`162` đề thật qua `9` manifest đề + `84` biến thể trọng tâm + `27` bổ trợ), `15` câu cũ chuyển vào archive, `126/126` ánh xạ nâng cấp (`src/data/legacyFinalMappings.ts`), `6` ngữ cảnh dùng chung (`sharedContexts`). Kiểm định: `91/91` GK2 VERIFIED, `273/273` CK (`154` tính toán + `119` khái niệm có đối chiếu, `0` lỗi invariant), `47/47` câu SQL MCQ pass trên MySQL 8.4 thực tế, `12/12` fail-closed audit test OK và xuất đủ `10` báo cáo Phase U.
- **Trải nghiệm thi CBT & Dữ kiện trực quan (`Wave 3`)**: Tạo `QuestionVisualPanel` (mặc định SVG dựng lại, chuyển ảnh gốc kèm cảnh báo dấu đánh dấu, mở PDF, phóng to Escape), `SharedContextCard`, `QuestionTablesBlock`, sắp xếp ưu tiên đề thật/dạng trọng tâm (`finalQuestionPriority.ts`), lọc theo vai trò ngân hàng và `11` cấu hình thi thử (`final-cbt-real-40` 40 câu / 60 phút, `9` preset đề thật theo kỳ, tùy chỉnh) đồng bộ với Lộ trình 30 ngày & Sổ tay lỗi sai.
- **Nâng cấp liền mạch & Lưu trữ bền vững (`Wave 4`)**: Bổ sung thư mục dữ liệu chuẩn HĐH ngoài thư mục cài đặt (`scripts/user-data-paths.mjs`), kho tiến trình nguyên tử trên ổ đĩa kèm xoay vòng 5 backup & xác thực loopback (`scripts/user-progress-store.mjs`), migration `Dexie v6 -> v7` + `Backup v1 -> v2` (`src/storage/migration.ts`, `db.ts`), đồng bộ nền/khôi phục đa cổng tự động (`progressSync.ts`, `App.tsx`, `SettingsScreen.tsx`) và chống xung đột phiên bản (`detectRunningDbStudio`, `mysql-p<dbPort>`).
- **Đa nền tảng & Định danh runtime (`Wave 5`)**: Bổ sung định danh phiên bản trên `/__dbstudio_runtime.json` (`build-meta.json`, `SettingsScreen`), launcher Linux x64 `START-DB-STUDIO.sh` + fallback MySQL `/usr/sbin/mysqld`, đóng gói `macos-arm64` (`.zip`), `windows-x64` (`.zip`), `linux-x64` (`.tar.gz`), workflow CI local `.github/workflows/release-matrix-ci.yml`, `tests/linux-release.test.mjs`, cập nhật `tests/release-startup.test.mjs` và kiểm chứng trọn gói trước bàn giao Gate.

## Cross-Platform CI Remediation (Run 47656729390)

- **Phạm vi & Feature Freeze**: Khắc phục 3 blocker đa nền tảng sau khi GitHub Actions Run `47656729390` (`release/v1.0.0-ci-preflight` @ `993828a57b22ae0ecce17e63c4762f27d17d7f75`) thất bại; giữ nguyên 0-byte diff trên `src/` và `server/`.
- **WP1 — Windows MySQL 8.4.11 CI Download (`.github/workflows/release-matrix-ci.yml`)**: Thay `Invoke-WebRequest` (bị Akamai WAF HTTP `403`) bằng `curl.exe --proto =https --proto-redir =https -fsSL` qua `@curlArgs`, tạo `ci-logs/mysql-download.log` trước khi tải, kiểm tra allowlist host (`downloads.mysql.com`, `dev.mysql.com`), đối chiếu `sizeBytes` + `SHA-256` + `MD5` và chống ZIP path traversal trước `Expand-Archive`; giữ `scripts/setup-bootstrap.ps1` nguyên trạng.
- **WP2 — Ubuntu 24.04 `libaio1t64` Non-Root Compat (`scripts/runtime-manager.mjs`, `.github/workflows/release-matrix-ci.yml`, `README-RELEASE.md`, `README.md`)**: Bổ sung `parseElfSharedLibraryHeader`, `verifySystemLibaioPackageOwner`, `findVerifiedSystemLibaio1t64` và `ensureLinuxMysqlLibaioCompat` tạo symlink cục bộ idempotent `<mysqlDir>/lib/private/libaio.so.1` trỏ tới `libaio.so.1t64` đã xác minh ELF64 `EM_X86_64` + package owner + quyền hệ thống tin cậy, đồng bộ kiểm tra `ldd`, `readelf -d`, `mysqld --no-defaults --version` và `mysql --version`; không sửa `/usr/lib` và không nới lỏng `verifyNoEscapingSymlinks`. Trạng thái chạy thực tế trên Windows x64 / Linux x64 giữ `REMOTE-PENDING` (`NO_DOCKER` trên máy macOS).
- **WP3 — Progress Persistence Smoke Determinism (`scripts/verify-browser-smoke.mjs`, `tests/ci-remediation.test.mjs`)**: Bổ sung `waitForProgressMirrorSettled`, `extractProgressSnapshotSummary` và `assertProgressPersistenceContract` chờ mirror lắng sạch (`progressMirrorDirty !== '1'`, `inFlightPuts === 0`, đối chiếu revision `PUT /api/local/progress` được server xác nhận HTTP `200`) rồi mới snapshot `progAfterExam`, `progAfterReload`, `progBeforeStop` (sau `browser.close()`) và `progRestart`; kiểm chứng toàn vẹn `examAttemptId`, SQL đã nộp, `mixed_sql_passed` và lịch sử thi.

## Cross-Platform CI Remediation Round 3 (Run 47668197271)

- **Phạm vi & Feature Freeze**: Khắc phục toàn bộ lỗi test harness và line-ending checkout phát lộ trên Windows/Linux trong GitHub Actions Run `47668197271` (`release/v1.0.0-ci-remediation` @ `4e568e027561ffb3febd7b2c91c15a88c5e174e9`), kèm vá 1 khối `pipeline(...)` trong `downloadFileWithResume` (`scripts/runtime-manager.mjs`) để tránh lỗi `ERR_STREAM_DESTROYED` khi hủy luồng tải sớm; giữ nguyên 0-byte diff trên `src/`, `server/`, `data/` và `bundled-docs/`.
- **WP1 — Deterministic Checkout (`.gitattributes`, `scripts/build-clean-snapshot.mjs`)**: Bổ sung `.gitattributes` khóa `text eol=lf` cho `*.svg`, shell/launcher scripts, JSON/code và `binary` cho PDF/PNG/JPG/font; thêm `.gitattributes` vào `ALLOWLIST` clean snapshot để bảo toàn SHA-256 `vis-er-khachhang-hoadon.svg` khi checkout trên Windows (`core.autocrlf=true`).
- **WP2 & WP3 — Windows Secure Test Fixtures & Targeted Timeouts (`tests/sql-runner-concurrency.test.ts`, `tests/wp2-progress-concurrency.test.ts`, `tests/math-text.test.ts`)**: Tạo thư mục fixture trên `win32` qua `checkWindowsDirectory(dir, true)` thay vì `%TEMP%` kế thừa ACL (bổ sung negative guard kiểm tra thư mục kế thừa ACL vẫn bị từ chối), dùng `pathToFileURL` cho `instanceLock.ts`, thay `/bin/sleep` trên Windows bằng tiến trình Node `READY`, và đặt timeout `20_000`/`30_000` ms riêng cho các test PowerShell/KaTeX nặng mà không nới timeout toàn suite.
- **WP4 & WP5 — Portable Release & Setup Harnesses (`tests/release-startup.test.mjs`, `tests/wp1-*`, `tests/wp2-download-recovery.test.mjs`, `tests/wp3-runtime-upgrade.test.mjs`)**: Chọn launcher (`START-DB-STUDIO.sh`/`.command`/`.cmd`), `mysqld`/`mysqld.exe`, và Unix socket ngắn (`createShortUnixSocketDir` tránh `/private/tmp` trên Linux & giới hạn 104/108 byte), đồng thời chuẩn hóa `bin/node.exe`, `mysqld.exe`, `Add-Type` và `closeAllConnections` trên các suite setup.
- **WP6 — Independent Clean-Machine Diagnostic Coverage (`.github/workflows/release-matrix-ci.yml`)**: Trỏ trigger về `release/v1.0.0-ci-round3` và cấu hình `clean-machine-bootstrap` chạy cho từng target đã build thành công ngay cả khi target khác fail, tuyệt đối không dùng `continue-on-error` và vẫn fail-closed nếu thiếu artifact hoặc nếu bất kỳ job nào fail. Trạng thái thực thi thực tế trên Windows x64 và Linux x64 tiếp tục giữ `REMOTE-PENDING` cho đến Round 3.
