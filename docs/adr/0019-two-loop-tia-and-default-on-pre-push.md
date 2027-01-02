# 0019. Two-loop test impact analysis (TIA) and default-ON pre-push tests

- **Status:** Accepted
- **Date:** 2026-12-27
- **Deciders:** Maintainers
- **Related:** [ADR 0013](0013-testing-resilience-cross-os-ci-and-playwright.md), [ADR 0014](0014-hook-ci-parity-cspell-and-commitlint.md), `scripts/test-changed.mjs`, `scripts/pre-push-tests.sh`, `vitest.config.ts`, `lefthook.yml`, `Justfile`

## Context

Full local test runs (`just test`) execute 67+ Vitest files across five workspace
projects (`core`, `cli`, `api`, `web`, and `repo`) in ~10.9s warm median on Apple
Silicon. Nearly 78% of total test CPU time and the entire wall-time tail live in
`--project repo` (`tests/ci-change-detection.test.ts` and `tests/boundaries.test.ts`),
even when editing a single source file under `packages/core` or `apps/*`.

Meanwhile, [ADR 0014](0014-hook-ci-parity-cspell-and-commitlint.md) (and historical
port decision `D-020(3)`) kept `lefthook` `pre-push` tests opt-in
(`TS_PROJECTS_PREPUSH_TESTS=1`), allowing test regressions to reach CI before
being caught locally. At the same time, benchmarking bare `vitest run --changed`
exposed four correctness blind spots:

1. **Non-JS contract tests (`tests/*.test.ts`):** 12 of the 13 repo-level tests
   read `Justfile`, `lefthook.yml`, `press/*`, `.github/*`, and `scripts/*` via
   `fs.readFileSync` / `spawnSync` with zero ES import edges — bare `--changed`
   silently selected 0 tests on edits to those files.
2. **Subprocess E2E & built-artifact tests:** `apps/cli/tests/e2e.test.ts`,
   `apps/api/tests/e2e.test.ts`, and `apps/web/tests/bundle.test.ts` build and
   spawn/inspect `dist/` artifacts with zero JS import edges to `src/`, while
   `apps/api/tests/contract-snapshot.test.ts` reads `docs/api/contract.snapshot.json`
   via `fs`, `apps/cli/tests/help-snapshots.test.ts` reads `.snap` files via `fs`,
   and `apps/web/tests/types.test.ts` uses type-only imports stripped by Vite.
3. **`forceRerunTriggers` gaps:** Vitest's default only watches `**/package.json/**`
   and `**/{vitest,vite}.config.*/**`, silently selecting 0 tests on edits to
   `tsconfig.base.json`, `pnpm-lock.yaml`, and `pnpm-workspace.yaml`.
4. **Docs-only and deleted-source gaps:** Bare `--changed` transformed all 67 test
   graphs (~0.63s / ~238 MB RSS + noisy glob output) on `README.md` edits, lacked
   a clean-tree `<merge-base>..HEAD` fallback, omitted `--no-renames`, and ignored
   deleted source files in `getTestDependencies()`.

## Decision

We adopt a **zero-dependency Two-Loop testing contract** (superseding the opt-in
`pre-push` stance of [ADR 0014](0014-hook-ci-parity-cspell-and-commitlint.md) and
`D-020(3)`):

1. **Inner Loop (`just test-changed [base]` via `scripts/test-changed.mjs`):**
   - Inspects staged, unstaged, deleted, and untracked files (including newly
     created untracked tests) vs `HEAD` using `--no-renames`; falls back on a
     clean tree to `<merge-base>..HEAD` resolving `refs/remotes/origin/HEAD` ->
     `origin/main` -> `main` (handling detached HEAD, unborn HEAD, and failing
     closed on shallow clones or unreachable bases).
   - Routes code source edits through a single `vitest related <src + routed e2e/bundle/types> --run`
     invocation (avoiding double Vitest boot), routes non-JS repo contract files
     and snapshots directly via `vitest run <targeted-tests>`, fast-skips
     docs-only diffs with exit `0` without booting Vitest (~0.10s), and fails
     closed to the full suite on global config triggers (`package.json`,
     `tsconfig*.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `vitest.config.ts`,
     `vite.config.ts`, `.nvmrc`, `.npmrc`), deleted source files, or unmapped
     non-doc files.
   - Prints a mandatory 1-line rationale and uses terse output
     (`--reporter=minimal --silent=passed-only --passWithNoTests`). Every routed
     app path is guarded with `existsSync()` so `just check-removable` and
     pressed child repositories stay green.
2. **Defense-in-Depth (`vitest.config.ts` `forceRerunTriggers`):**
   - Explicitly configures `forceRerunTriggers` for `**/package.json/**`,
     `**/{vitest,vite,tsdown}.config.*/**`, `**/tsconfig*.json`,
     `**/pnpm-lock.yaml`, `**/pnpm-workspace.yaml`, `**/.nvmrc`, `**/.npmrc`,
     `**/Justfile`, `**/lefthook.yml`, `**/press/**`, `**/.github/**`,
     `**/scripts/**`, and linter/formatter/boundary configs so direct
     `vitest run --changed` invocations fail closed instead of false-greening.
3. **Outer Loop (`lefthook.yml` `pre-push` via `scripts/pre-push-tests.sh`):**
   - Flips `pre-push` tests from opt-in (`:-0`) to **default ON**
     (`TS_PROJECTS_PREPUSH_TESTS:-1`), running `just test` and
     `sh scripts/typecheck.sh` in parallel with `gitleaks-range` and
     the template's press check (excluding Playwright `just test-web-e2e` and live
     `PRESS_ACCEPTANCE=1`).
   - Uses `use_stdin: true` (replayed by `lefthook 2.x` alongside
     `gitleaks-range`) to inspect pushed ref tuples, skip deleted refs, and
     fast-skip strictly unpinned docs-only pushes (excluding READMEs, LICENSE,
     `AGENTS.md`, `CLAUDE.md`, contract snapshots, and `repo-hygiene`-pinned
     docs so local pushes never skip contract checks).
   - Preserves targeted escape hatches (`TS_PROJECTS_PREPUSH_TESTS=0 git push`
     or `LEFTHOOK_EXCLUDE=test git push`) that keep `gitleaks-range` and
     the template's press check running rather than encouraging `--no-verify`.

## Consequences

- **Positive:**
  - Inner-loop test runs drop from ~10.9s to ~2.7s on core edits (~4× faster,
    including routed CLI/API E2E and web bundle/type checks), ~2.0s on leaf app
    edits (~5.3× faster), ~1.0s on config/script contract edits (~10.7× faster),
    ~0.45s on untracked new tests (~24× faster), and ~0.10s on docs-only edits
    (~109× faster).
  - Pre-push catches broken tests and type errors locally before CI while adding
    only ~4s marginal wall time alongside the template's press check (~8.6s).
  - Zero new runtime or dev dependencies added (`package.json` and
    `pnpm-lock.yaml` unchanged).
- **Negative / trade-offs:**
  - New non-JS repo contract tests added under `tests/` must be added to the
    routing table in `scripts/test-changed.mjs` (unmapped files fail closed to
    the full suite, so omissions degrade latency rather than correctness).

## Alternatives considered

- **Bare `vitest run --changed` without a wrapper** — rejected because empirical
  probes showed silent 0-test misses on `tsconfig.base.json`, all non-JS repo
  contract files, and all three subprocess/bundle E2E suites.
- **Run full tests on `pre-commit`** — rejected; per-commit full runs still tax
  commit cadence and encourage `--no-verify`, whereas Inner Loop TIA + default-ON
  `pre-push` keeps commits instant and pushes verified.
- **Add Turborepo or Nx for task caching** — rejected; adds heavy dependency and
  configuration overhead for a 4-package blueprint already orchestrated by
  `Justfile` and zero-dependency Node scripts.
