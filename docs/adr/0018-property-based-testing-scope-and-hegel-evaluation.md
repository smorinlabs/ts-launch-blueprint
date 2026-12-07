# 0018. Property-based testing scope and Hegel evaluation

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Steve Morin
- **Related:** [ADR 0013](0013-testing-resilience-cross-os-ci-and-playwright.md), [ADR 0011](0011-hono-trpc-api-hardening-and-contract-snapshots.md), `packages/core/tests/properties.test.ts`, `apps/cli/tests/properties.test.ts`, `apps/api/tests/contract-fuzz.test.ts`, `apps/api/tests/contract-properties.test.ts`, `apps/api/tests/resilience-properties.test.ts`, `apps/web/tests/workspace-param.properties.test.ts`

## Context

[ADR 0013](0013-testing-resilience-cross-os-ci-and-playwright.md) introduced `fast-check` (`^4.11.0`) for property-based testing (PBT), starting with three suites: core Zod schema and converter round-trips (`packages/core/tests/properties.test.ts`), CLI formatter and TOML config round-trips (`apps/cli/tests/properties.test.ts`), and HTTP/tRPC input fuzzing (`apps/api/tests/contract-fuzz.test.ts`).

Several high-complexity seams introduced alongside [ADR 0011](0011-hono-trpc-api-hardening-and-contract-snapshots.md) and the web app remained covered only by example-based tests: the semantic API contract breaking-change detector (`apps/api/src/contract.ts`), the stateful TTL + LRU idempotency middleware (`apps/api/src/idempotency.ts`), the bounded fixed-window rate limiter and CIDR matcher (`apps/api/src/rate-limit.ts`), and the browser URL workspace parameter helpers (`apps/web/src/projects/workspace-param.ts`).

In parallel, we evaluated [Hegel](https://hegel.dev) ([`hegeldev/hegel`](https://github.com/hegeldev/hegel), MIT license) across the TypeScript, Python, and Rust blueprints. Hegel is a universal PBT engine created by the Hypothesis authors at Antithesis, pairing a shared Rust core (`libhegel` v0.53.3 over a C ABI) with eight official frontends (`python`, `typescript`, `rust`, `go`, `cpp`, `java`, `csharp`/`fsharp`, and `ocaml`), all released on 2026-12-01. As of 2026-12-06, Hegel is explicitly **Beta** (`0.N.0` breaking minor releases), and [Hegel's compatibility policy](https://hegel.dev/compatibility) advises waiting for `1.0.0` when API stability matters.

## Decision

We will **keep `fast-check` (`^4.11.0`)** as the workspace's sole PBT library (zero new dependencies), **defer `@hegeldev/hegel`** until it reaches stable `1.0.0`, and **standardize our PBT scope** around high-ROI algebraic, round-trip, fuzzing, and stateful seams.

### 1. PBT scope policy (high-ROI seams vs. low-ROI anti-patterns)

| Surface         | High-ROI PBT seams (use `fast-check`)                                                                                                                                                                                                                             | Low-ROI anti-patterns (use unit / snapshot / E2E tests)                                                          |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `packages/core` | Zod schema & converter JSON round-trips, extra-key stripping, domain validation boundaries (`packages/core/tests/properties.test.ts`)                                                                                                                             | Static composition wiring (`composition.ts`), fixed error-code constant checks                                   |
| `apps/cli`      | Lossless output formatters (JSON, RFC 4180 CSV, GFM Markdown, text) and TOML config serialize/parse round-trips (`apps/cli/tests/properties.test.ts`)                                                                                                             | 80-column `--help` snapshots, thin `src/cli.ts` / `adapters.ts` bridges, subprocess signal handling (`e2e.test`) |
| `apps/api`      | Contract diff algebraic invariants (`contract-properties.test.ts`), stateful TTL+LRU idempotency & fixed-window rate-limit models + `fc.scheduler()` concurrency (`resilience-properties.test.ts`), HTTP/tRPC fuzzing (`contract-fuzz.test.ts`), CIDR prefix laws | Thin `server.ts` bootstrap, Prometheus/OpenTelemetry export wiring, static health/readiness endpoints            |
| `apps/web`      | URL query-parameter encode/decode round-trips, idempotence, and unrelated-param preservation (`apps/web/tests/workspace-param.properties.test.ts`)                                                                                                                | React component DOM/styling rendering (`ProjectsPage.test.tsx`), Playwright Chromium E2E flows                   |

All property suites target fast, deterministic CI execution (typically `50`–`100` runs per property) so the full workspace suite stays snappy across the 4-cell Linux/macOS/Windows Node matrix and advisory `just test-bun`.

### 2. Library evaluation: `fast-check` vs. `@hegeldev/hegel`

Measurements verified live on 2026-12-06:

| Dimension                  | `fast-check` `4.11.0` ([fast-check.dev](https://fast-check.dev))                                     | `@hegeldev/hegel` `0.6.3` ([hegel.dev](https://hegel.dev))                                                                                                                                                                                                                                                  |
| -------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Maturity & stability       | Mature semver `4.x`; stable API                                                                      | **Beta** (`0.N.0` breaking minor releases; compatibility docs advise waiting for `1.0.0`)                                                                                                                                                                                                                   |
| Ecosystem adoption         | ~315M npm downloads/month                                                                            | ~1.6M npm downloads/month (initial release 2026-12-01)                                                                                                                                                                                                                                                      |
| Runtime & packaging        | Pure JS with a single runtime dependency (`pure-rand`); zero native binaries across all OS/CPU cells | In-process via `koffi` native FFI to `libhegel` `0.53.3` + 5 platform `optionalDependencies` (`linux-x64`, `linux-arm64`, `darwin-arm64`, `win32-x64`, `win32-arm64`; **no `darwin-x64`** Intel macOS); browser WASM requires top-level await + secure-context Web Crypto and has no browser DB persistence |
| JS runtime support         | Node, Bun, Deno, browsers (no native addons)                                                         | Node >= 20.11, Bun >= 1.2.5, Deno >= 2, browsers via WASM                                                                                                                                                                                                                                                   |
| Runner & stateful features | Vitest native, `fc.commands` / `fc.asyncModelRun`, and unique `fc.scheduler()` async race testing    | Vitest support, `testAsync`, `stateful.run` / `runAsync`; no `fc.scheduler()` microtask race scheduler equivalent                                                                                                                                                                                           |
| Zod v4 ecosystem           | Compatible with [`@traversable/zod-test`](https://github.com/traversable/schema) when needed         | No mature Zod v4 schema-arbitrary ecosystem yet                                                                                                                                                                                                                                                             |

**Legacy and helper notes:**

- **`@traversable/zod-test`:** Compatible with `fast-check` and Zod v4 if a child repository grows a large schema catalog and wants automatic arbitrary derivation. Not added here because our small domain core keeps zero-dependency hand-written arbitraries simpler and easier to shrink.
- **[`jsverify`](https://github.com/jsverify/jsverify):** Legacy JavaScript QuickCheck library; dormant/unmaintained and lacks modern TypeScript ergonomics, stateful model-based testing, and async race scheduling. Excluded.

**Cross-blueprint alignment (2026-12-06):**

- **TypeScript blueprint (this repo):** Keep `fast-check` (`4.11.0`); watch `@hegeldev/hegel` (`0.6.3`) for `1.0.0`.
- **Python blueprint:** Keep [Hypothesis](https://hypothesis.readthedocs.io) (`6.170.29`) + `schemathesis` (`4.35.0`).
- **Rust blueprint:** Keep `proptest` (`1.11.0` pinned / `1.12.0` latest); watch [`hegeltest`](https://docs.rs/hegeltest) (`0.54.3`) for `1.0.0`.

## Consequences

- **Positive:**
  - Zero native FFI or platform-binary install risk across the 4-cell Linux/macOS/Windows CI matrix, Intel macOS developer machines, Bun (`just test-bun`), and air-gapped or locked-down environments.
  - High-complexity API contract diffing, stateful TTL+LRU idempotency (including concurrent in-flight coalescing under `fc.scheduler()`), fixed-window rate limiting + CIDR matching, and browser URL query-param handling now carry automated invariant proofs that run in under 200 ms.
  - Zero new dependencies added to `package.json` or `pnpm-lock.yaml`.
- **Negative / trade-offs:**
  - TypeScript, Python, and Rust blueprints continue using idiomatic per-language PBT engines rather than a single cross-language shrinking/corpus core.
  - `fast-check` arbitraries for complex schemas are authored explicitly rather than derived from a shared cross-language generator engine.
- **Re-evaluation triggers:** Revisit `@hegeldev/hegel` in a follow-up ADR only if one or more of the following occur:
  1. Hegel ships a stable **`1.0.0`** release with semver guarantees across `libhegel` and `@hegeldev/hegel`.
  2. Native-FFI and platform-binary friction is eliminated or stabilized across all CI and contributor platforms (including Intel macOS or frictionless WASM parity).
  3. Cross-language PBT uniformity (shared shrinking/failure database across TypeScript, Python, and Rust) or Antithesis simulation workloads become a hard blueprint requirement.

## Alternatives considered

- **Adopt `@hegeldev/hegel` (`0.6.3`) immediately** — rejected because it is in Beta (`0.N.0` breaking minor releases), introduces a `koffi` native FFI + platform-binary surface that omits `darwin-x64`, lacks `fc.scheduler()` for deterministic JS promise-interleaving tests, and has a ~200x smaller ecosystem than `fast-check`.
- **Add `@traversable/zod-test` as a workspace devDependency now** — rejected because the blueprint core only defines a handful of Zod schemas; adding a code-gen/arbitrary dependency provides minimal leverage here, while downstream adopters can still add it on top of `fast-check` at any time.
- **Adopt `jsverify`** — rejected because it is dormant/unmaintained and lacks TypeScript-first ergonomics, `fc.commands` model-based testing, and async race scheduling.
- **Keep PBT frozen at the original three files (`core`, `cli`, and `api` fuzz)** — rejected because the contract breaking-change detector, stateful resilience middleware, and URL parameter helpers are precisely the pure/stateful seams where property-based testing finds subtle edge-case regressions that hand-picked examples miss.
