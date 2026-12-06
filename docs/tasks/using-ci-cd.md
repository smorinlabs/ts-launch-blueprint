# CI/CD with GitHub Actions

This guide explains how testing, linting, security scanning, and releases are automated for the TS Launch Blueprint project using GitHub Actions. [Learn more](../tools/github-actions.md).

## Workflow Overview

The repository ships the following workflows under `.github/workflows/`:

| Workflow                  | File                          | Trigger                                                       |
| ------------------------- | ----------------------------- | ------------------------------------------------------------- |
| Canary                    | `canary.yml`                  | weekly schedule (`0 6 * * 2`), `workflow_dispatch`            |
| CI                        | `ci.yml`                      | push to `main`, PRs targeting `main`, `merge_group`           |
| CodeQL Advanced           | `codeql.yml`                  | push/PR to `main`, `merge_group`, weekly schedule, `public`   |
| Dependency Audit          | `dep-audit.yml`               | weekly schedule (`0 5 * * 1`), `workflow_dispatch`            |
| Dependency review         | `dependency-review.yml`       | pull requests targeting `main`                                |
| Difftree PR Comment       | `difftree-pr-comment.yml`     | pull requests (`opened`, `reopened`, `synchronize`, `edited`) |
| Manual PR Security Review | `manual-pr-security-scan.yml` | `workflow_dispatch` (manual)                                  |
| Press Verify              | `press-verify.yml`            | pull requests, `merge_group`, push to `main`                  |
| Publish                   | `publish.yml`                 | `v*` tag push, `workflow_dispatch` (from a `v*` tag)          |
| Publish Container         | `publish-container.yml`       | `release: [published]`                                        |
| Release Please            | `release-please.yml`          | push to `main`, `workflow_dispatch`                           |
| Secret Scan               | `secret-scan.yml`             | push to `main`, pull requests                                 |

- **Optional / env-or-secret-gated org workflows** (shipped in stamped child repositories, inert unless configured; see [Project Setup](../PROJECT_SETUP.md) and [ADR 0015](../adr/0015-security-scanning-and-optional-org-automation.md)): `audit-triage.yml` (weekly Muse triage; requires `vars.MUSE_CI_ENABLED == 'true'` and `META_MUSE_CI_API_KEY`), `claude.yml` (`@claude` mentions; auto-skips when `CLAUDE_CODE_OAUTH_TOKEN` is unset), and `claude-code-review.yml` (automated PR review; auto-skips when `CLAUDE_CODE_OAUTH_TOKEN` is unset).
- **Blueprint-only maintenance workflows** (removed on `press rebrand` via `press/press-rules.toml`): `bootstrap-acceptance.yml`, `template-receipt-guard.yml`, and `update-contributors.yml`.

### CI (`ci.yml`)

The main quality gate. Runs on pushes to `main`, pull requests targeting `main`, and `merge_group`, with PR `concurrency` cancellation.

**Jobs**:

- `changes` (`ubuntu-slim`) — fail-closed surface detector classifying workspace packages (`code`, `core`, `cli`, `api`, `web`), container/packaging/removable/repo surfaces (`api_image`, `packaging_core`, `packaging_cli`, `removable`, `repo_slow`, `openapi`), verified `release-please` bumps (`release`), and dynamic `test_matrix` / `test_projects`. Docs-only fast path applies on PRs, `merge_group`, and `push: main`; `ci:full` label or `vars.CI_PR_MODE=full` forces a full PR run; `vars.CI_PR_OS_MATRIX=linux-only` optionally limits PR testing to `ubuntu / 24.x` on cost-constrained private repositories while keeping full cross-OS on `merge_group` and `push: main`.
- `static` — always runs at `t=0` (`actions/checkout@v7`, `pnpm/action-setup` `10.34.3`, `actions/setup-node@v7`, `extractions/setup-just`): runs `just lint`, `just check-boundaries`, `just typecheck`, `actionlint`, API contract breaking-change check (`scripts/check-contract-breaking.mjs`), `tests/repo-hygiene.test.ts`, `commitlint` (with per-author dependabot config), plus zero-interleaving parallel `oxfmt`, `check-shell`, `check-editorconfig`, `check-spelling`, `docs-check`, and `scripts/check-large-files.sh`, writing a unified Pattern C Markdown scoreboard via `scripts/ci-step-summary.mjs`.
- `test` — dynamic OS × Node matrix (`ubuntu`, `macos`, `windows` on `24.x`, plus `ubuntu` on `26.x`). `ubuntu / 24.x` runs full code coverage + tokenless Codecov OIDC upload (`95/95/90/95` thresholds) and `--project repo`; secondary OS cells build and test only affected code projects (excluding `--project repo`).
- `pack-check` — validates `packages/core` (`just pack-check-core`) and `apps/cli` (`just pack-check-cli`) packaging selectively when `packaging_core`, `packaging_cli`, or `release` is active.
- `check-removable` — verifies targeted app deletion checks (`cli`, `api web`, `web`, and standalone core `cli api web`) when `removable == 'true'`.
- `api-image` — consolidated PR/`merge_group` container gate (`api_image == 'true'`): uses Docker Buildx + GHA layer cache, runs `node scripts/publish-container.mjs check`, full `scripts/smoke-api.sh`, and graceful `SIGTERM` exit `0`.
- `bun-lane` — advisory (`continue-on-error: true`) non-E2E test lane under Bun scoped to affected code projects.
- `web-e2e` — runs Playwright Chromium E2E (`just test-web-e2e`, building `api` + `web` only) when `web == 'true'` and `apps/web/package.json` exists.
- `ci-ok` (`ubuntu-slim`) — single required aggregate gate: passes when every needed job succeeds or is skipped, writes a top-level workflow scoreboard to `$GITHUB_STEP_SUMMARY`, and fails if any needed job fails or is cancelled.

### CodeQL Advanced (`codeql.yml`)

Static analysis via GitHub's CodeQL (`javascript-typescript`, `security-extended` queries in `.github/codeql/codeql-config.yml`). Runs on push/PR to `main`, `merge_group`, `public`, plus a weekly schedule (`44 21 * * 4`).

### Dependency review & Audits (`dependency-review.yml`, `dep-audit.yml`, `canary.yml`)

- `dependency-review.yml` runs on pull requests targeting `main` when the repository is public (`github.event.repository.visibility == 'public'`), scanning `pnpm-lock.yaml` with `actions/dependency-review-action` (SHA-pinned, see [pinning policy](../tools/github-actions.md#action-pinning-policy)). On private repositories without GitHub Code Security enabled, it skips automatically — rely on `dep-audit.yml`, `manual-pr-security-scan.yml`, and local `just audit` instead.
- `dep-audit.yml` runs weekly (`0 5 * * 1`, plus `workflow_dispatch`) to execute `pnpm audit --audit-level=high` and `google/osv-scanner-action` across the workspace, filing/updating a tracking issue on scheduled failure.
- `canary.yml` runs weekly (`0 6 * * 2`) across Node `24.x` and `26.x` with `pnpm update --recursive` to catch upstream breaking dependency changes early.

### Manual PR Security Review (`manual-pr-security-scan.yml`)

A manually-triggered (`workflow_dispatch`), environment-gated deep scan, taking `pr_number` and `reviewer` inputs. Uses [`google/osv-scanner-action`](https://google.github.io/osv-scanner/github-action/) behind the `security-review` GitHub environment and posts the scan report as an attributed PR comment via `env:`-passed outputs.

### Release Please (`release-please.yml`)

Runs on every push to `main` (plus manual re-trigger). Watches Conventional Commits and maintains a "Release PR" that bumps `package.json`, `packages/core/package.json`, `apps/cli/package.json`, and `.release-please-manifest.json` and regenerates `CHANGELOG.md`. Merging that PR tags `vX.Y.Z`, which triggers `publish.yml`. See [the release runbook](../RELEASE.md) for the one-time environment setup and the routine release flow.

### Publish (`publish.yml`) & Container Publish (`publish-container.yml`)

- `publish.yml` is triggered by a `v*` tag push (or manual `workflow_dispatch` from a `v*` tag; ADR 0017): `verify` asserts tag ancestry on `main`, root/core/CLI/manifest version parity, `just all`, and `just pack-check` (`pack-check-core` + `pack-check-cli`); `publish` runs inside the protected `npm` environment for `apps/cli` using npm Trusted Publishing (OIDC), and `publish-core` runs in parallel for `packages/core` when `vars.PUBLISH_CORE == 'true'`.
- `publish-container.yml` publishes versioned GHCR images on `release: [published]` (PR and `merge_group` container build/smoke validation runs in `ci.yml:api-image`).

### Difftree PR Comment (`difftree-pr-comment.yml`)

Posts an ASCII diff-tree summary of each pull request's changes as a single self-updating PR comment using `smorinlabs/difftree-action` (SHA-pinned). Retained intact in stamped child repositories via `[rules] keep_names = ["smorinlabs/difftree-action"]` in `press/press-rules.toml`.

### Press Verify (`press-verify.yml`)

Runs `template-press`'s hermetic `press verify` check on pull requests, `merge_group`, and pushes to `main`. In the blueprint repository, `bootstrap-acceptance.yml`, `template-receipt-guard.yml`, and `update-contributors.yml` run additional template-only acceptance and governance checks (removed on `press rebrand`).

## Running the Gates Locally

The CI checks map directly to `just` recipes so you can reproduce them locally:

```bash
just setup             # tools + pnpm install + lefthook hooks
just all               # format-check, lint, check-boundaries, check-shell, check-workflows, check-editorconfig, check-spelling, typecheck, test
just coverage          # vitest run --coverage (95/95/90/95 thresholds)
just docs-check        # node scripts/check-links.mjs README.md docs
just build             # tsdown/Vite build (packages/core + apps/*)
just pack-check        # packages/core + apps/cli publint, attw, tarball install + smoke tests
just audit             # pnpm audit --audit-level=high
just press-verify      # template-press verification
pnpm exec lefthook run pre-commit --all-files
```

Or run the core local CI loop (`install`, `all`, `docs-check`, `build`, and `lefthook run pre-commit --all-files`):

```bash
just ci
```

Run `just coverage` and `just pack-check` separately when verifying full CI coverage thresholds and npm packaging.

## Customization

- **Add more Node.js versions** in `.github/workflows/ci.yml`:
  ```yaml
  strategy:
    matrix:
      os: [ubuntu, macos, windows]
      node-version: ['24.x']
      include:
        - os: ubuntu
          node-version: '26.x'
  ```
- **Tighten PR security checks**: adjust `fail-on-severity` in `.github/workflows/dependency-review.yml` or run `just audit` locally before opening a PR.
- **Cache is already handled** by `actions/setup-node@v7`'s built-in `cache: 'pnpm'`, keyed to `pnpm-lock.yaml` — no manual `actions/cache` step is needed.
- **Optional spend controls (private repositories)**:
  - Set repository variable `CI_PR_OS_MATRIX=linux-only` to run only `ubuntu / 24.x` on pull requests (full 4-cell cross-OS matrix still runs on `merge_group`, `push: main`, `ci:full` label, and weekly `canary.yml`).
  - Set `CI_PR_MODE=full` (or apply the `ci:full` PR label before pushing) to bypass selective surface gating and run every job on a PR.
- **Scaling past blueprint size**: This template keeps zero extra task-runner dependencies (ADR 0001) while `just build` + `just typecheck` + code tests finish in a few seconds. If a child repository grows beyond ~15 workspace packages or build+test exceeds 60–90s, consider **Turborepo v2** (`turbo query affected` + remote cache), or **Nx** at 25+ packages / polyglot workspaces.
