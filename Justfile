# Set project-wide variables (rewritten automatically by template-press)
ts_package_name := "ts-launch-blueprint"
core_package_name := "ts-launch-blueprint-core"
repo_name := "ts-launch-blueprint"
command_name := "ts-projects"
args := " "

# Blueprint setup guard — Tier 1 (universal discovery warning).
# `just` evaluates top-level `:=` variables EAGERLY on every recipe run, so this
# fires on every recipe with zero per-recipe boilerplate. `guard.sh warn` prints
# to stderr and MUST exit 0 — a non-zero exit from a `shell()` call aborts `just`.
# `just --list` / `--summary` do not evaluate variables, so introspection stays silent.
_blueprint_notice := shell('bash scripts/guard.sh warn')

# Text colors
BLACK := '\033[30m'
RED := '\033[31m'
GREEN := '\033[32m'
YELLOW := '\033[33m'
BLUE := '\033[34m'
MAGENTA := '\033[35m'
CYAN := '\033[36m'
WHITE := '\033[37m'
GRAY := '\033[90m'

# Background colors
BG_BLACK := '\033[40m'
BG_RED := '\033[41m'
BG_GREEN := '\033[42m'
BG_YELLOW := '\033[43m'
BG_BLUE := '\033[44m'
BG_MAGENTA := '\033[45m'
BG_CYAN := '\033[46m'
BG_WHITE := '\033[47m'

# Text styles
BOLD := '\033[1m'
DIM := '\033[2m'
ITALIC := '\033[3m'
UNDERLINE := '\033[4m'

# Reset all styles
NC := '\033[0m'

# Display a symbol
CHECK := GREEN + "✓" + NC
CROSS := RED + "✗" + NC
DASH := GRAY + "-" + NC

# List all available recipes
[group('help')]
@default:
    just --list --unsorted

# ================================
# COMMANDS GROUPS
# ================================
# SETUP: Initial project setup and environment initialization
# INSTALL: Installing the project and its dependencies
# UPDATE: Updating dependencies, versions, and configurations
# DEV: Development workflow commands and utilities
# TEST: Test execution and test environment management
# BUILD: Building distributable packages and artifacts
# RUN: Executing the application in various modes
# DOCS: Documentation generation and management
# PRE-COMMIT: Linting, formatting, and code quality checks
# HELP: Usage instructions and command information
# UTILITIES: General utility and maintenance commands
# DEBUG: Debugging and troubleshooting tools
# RELEASES: Version management and publishing
# WORKFLOW: CI/CD pipelines and multi-step processes
# QUICK START: Essential commands for basic usage
# CLEAN: Removing build artifacts, caches, and temporary files
# LEGACY: Deprecated recipes kept only for reference
# ================================
# (CLEAN and LEGACY were used-but-undocumented in the Python source's block;
# listed here to fix that drift. The legacy pip recipes themselves are dropped
# per D-024(1); the LEGACY group is reserved.)
#
# Note (P06, superseding D-024(1)): the Python source's GitHub-Actions-testing
# trio (pr-to-testrepo, clean-pr-to-testrepo, create-test-pr) is formally
# superseded by automated CI workflows and tests/press-acceptance.test.ts
# (PRESS_ACCEPTANCE=1), so those three recipes are intentionally omitted.

# Select a just recipe interactively
[group('utilities'), group('help')]
@select-shell:
    just --choose

# Check if required tools are installed
[group('setup'), group('debug')]
check-deps:
    #!/usr/bin/env sh
    if ! command -v node >/dev/null 2>&1; then printf "{{YELLOW}}node is not installed{{NC}}\n RUN {{BLUE}}make install-node{{NC}}\n"; exit 1; fi
    if ! command -v npm >/dev/null 2>&1; then printf "{{YELLOW}}npm is not installed{{NC}} (it ships with Node; used by pack-check + publish)\n RUN {{BLUE}}make install-node{{NC}}\n"; exit 1; fi
    if ! command -v pnpm >/dev/null 2>&1; then printf "{{YELLOW}}pnpm is not installed{{NC}} (package manager, D-035)\n RUN {{BLUE}}make install-pnpm{{NC}}\n"; exit 1; fi
    if ! command -v just >/dev/null 2>&1; then printf "{{YELLOW}}just is not installed{{NC}}\n RUN {{BLUE}}make install-just{{NC}}\n"; exit 1; fi
    if ! command -v git >/dev/null 2>&1; then printf "{{YELLOW}}git is not installed{{NC}}\n Install: {{BLUE}}xcode-select --install{{NC}} (macOS) or {{BLUE}}sudo apt install git{{NC}} (Debian/Ubuntu)\n"; exit 1; fi
    if ! command -v actionlint >/dev/null 2>&1 || ! command -v shellcheck >/dev/null 2>&1; then printf "Shell lint tools missing: run just install-shell-tools\n" >&2; exit 1; fi
    if ! command -v editorconfig-checker >/dev/null 2>&1; then printf "EditorConfig checker missing: run just install-editorconfig-checker\n" >&2; exit 1; fi
    if ! command -v gitleaks >/dev/null 2>&1; then printf "gitleaks missing: run just install-gitleaks\n" >&2; exit 1; fi
    echo "All required tools are installed"
    # Optional tools (advisory only; not required to build/test the project):
    if ! command -v bun >/dev/null 2>&1; then printf "{{YELLOW}}(optional) bun not installed{{NC}} — advisory dev/test lane only (D-036), runs 'just test-bun'; install: {{BLUE}}curl -fsSL https://bun.sh/install | bash{{NC}} or {{BLUE}}brew install oven-sh/bun/bun{{NC}}. Do NOT run 'bun install' (keeps the lockfile pnpm-only)\n"; fi

alias c := check-deps

# One-command project setup — Level 2 of the two-level flow. Level 1 is
# `make bootstrap` (base toolchain: node, pnpm, just); run that first on a
# bare machine. Idempotent: safe to re-run in every fresh clone/container.
[group('setup'), group('quick start')]
setup:
    #!/usr/bin/env sh
    set -eu
    if command -v make >/dev/null 2>&1; then
        if ! make --no-print-directory check; then
            printf "{{RED}}Base toolchain incomplete — run {{BLUE}}make bootstrap{{RED}} first, then re-run {{BLUE}}just setup{{RED}}.{{NC}}\n" >&2
            exit 1
        fi
    elif command -v node >/dev/null 2>&1 && command -v pnpm >/dev/null 2>&1; then
        printf "{{YELLOW}}make not found — skipping bootstrap check (node + pnpm present, continuing).{{NC}}\n"
    else
        printf "{{RED}}node/pnpm not found (and make is unavailable to check them).{{NC}}\n" >&2
        printf "{{RED}}Run {{BLUE}}make bootstrap{{RED}} on a machine with make, or install Node >=24 and pnpm 10.{{NC}}\n" >&2
        exit 1
    fi
    export PATH="$HOME/.local/bin:$HOME/.bun/bin:$PATH"
    printf "{{BLUE}}[1/4] Installing pinned shell, EditorConfig, and secret-scan tools...{{NC}}\n"
    bash scripts/install-shellcheck.sh
    bash scripts/install-actionlint.sh
    bash scripts/install-editorconfig-checker.sh
    bash scripts/install-gitleaks.sh
    printf "{{BLUE}}[2/4] Installing workspace dependencies: pnpm install{{NC}}\n"
    pnpm install
    printf "{{BLUE}}[3/4] Wiring git hooks and commit template...{{NC}}\n"
    just setup-hooks
    if [ -f PROJECTS.md ]; then
        mkdir -p projects
        touch projects/.gitkeep
    fi
    printf "{{BLUE}}[4/4] Verifying...{{NC}}\n"
    just check-deps
    printf "{{GREEN}}✓ Setup complete.{{NC}} Try {{BLUE}}just all{{NC}} to run every quality gate.\n"
    printf "If a tool is missing in NEW shells, ensure ~/.local/bin is on your PATH.\n"

# Install project dependencies (generates/updates pnpm-lock.yaml)
[group('install'), group('quick start')]
@install: install-shell-tools install-editorconfig-checker install-gitleaks
    #!/usr/bin/env sh
    export PATH="$HOME/.local/bin:$PATH"
    just check-deps
    pnpm install

# Blueprint setup guard — Tier 2 (hard block on the risk subset).
# Private. Used as a dependency on recipes that produce an identity-bearing
# artifact or package check when run un-migrated.
[private]
@_guard:
    bash scripts/guard.sh block

# Build every library package and app present (packages/*/dist/, apps/*/dist/).
# Guards apps/ existence so core-only repos (`just check-removable cli api web`)
# build cleanly too.
[group('build'), group('dev')]
@build: _guard
    #!/usr/bin/env sh
    set -eu
    if [ -d packages ]; then
        pnpm -r --if-present --filter './packages/*' build
    fi
    if [ -d apps ]; then
        pnpm -r --if-present --filter './apps/*' build
    fi

alias b := build

# Format code (oxfmt writes fixes; imports sorted via sortImports, D-014(3))
[group('dev'), group('pre-commit')]
@format:
    echo "Running formatter..."
    echo "  oxfmt --write (+ sortImports)"
    pnpm exec oxfmt

alias f := format

# Check formatting without writing (CI-parity gate)
[group('pre-commit')]
@format-check:
    echo "Checking formatting..."
    echo "  oxfmt --check"
    pnpm exec oxfmt --check

alias fc := format-check

# Run linter (oxlint: correctness+suspicious at error severity, D-014)
[group('dev'), group('pre-commit')]
@lint:
    echo "Running linters..."
    echo "  oxlint"
    pnpm exec oxlint

alias l := lint

# Check architecture boundaries over the whole import graph (D-042):
# dependency-cruiser with .dependency-cruiser.cjs; oxlint covers the
# per-file half in `just lint`. See docs/reference/boundary-rules.md.
[group('dev'), group('pre-commit')]
@check-boundaries:
    echo "Checking architecture boundaries..."
    echo "  depcruise"
    # Only the groups that exist: after deleting the last app, apps/ is gone.
    pnpm exec depcruise $(ls -d packages apps 2>/dev/null) --config .dependency-cruiser.cjs --output-type err-long

# Prove apps can be deleted and the rest still works (D-040/D-042): copies
# the repo without the given apps/<app> folders, then runs the core's
# typecheck/tests/boundaries and the root lint/typecheck/check-boundaries.
# Positional, one or more: `just check-removable cli`, `just check-removable
# api web` (the web app needs the API's types, D-054). Needs network for the
# install, so it is NOT part of `just all`; CI runs it as its own step.
[group('dev')]
check-removable +apps:
    sh scripts/check-removable.sh {{apps}}

# Run linter with autofixes applied
[group('dev')]
@lint-fix:
    pnpm exec oxlint --fix

# Export the Zod/tRPC API contract snapshot to docs/api/contract.snapshot.json (D-043)
[group('dev')]
@export-contract:
    pnpm exec tsx scripts/export-contract.mjs
    pnpm exec oxfmt docs/api/contract.snapshot.json

# Run type checker: the root tsc --noEmit plus each app with its own
# tsconfig (scripts/typecheck.sh, D-048)
[group('dev')]
@typecheck:
    echo "Running type checker..."
    pnpm run typecheck

alias tc := typecheck

# Run tests
[group('test'), group('dev')]
@test *options:
    pnpm exec vitest run {{options}}

alias t := test

# Run diff-based selective tests for changed files (optional base ref; ADR 0019)
[group('test'), group('dev')]
@test-changed *args:
    node scripts/test-changed.mjs {{args}}

# Run the non-e2e test tiers under Bun (OPTIONAL, ADVISORY — D-036). Bun is a
# dev/test convenience only; the published package + engines are unchanged and
# consumers still run Node. Three hard rules baked in: (1) installs stay
# pnpm-only — never `bun install`, which would fork a bun.lock and drift from
# pnpm-lock.yaml; (2) NEVER bare `bun test` — that invokes Bun's own runner
# (Vitest's docs warn explicitly); Vitest is always the driver via
# `bun run vitest`; (3) apps/cli/tests/e2e.test.ts stays Node-only and is excluded
# here (the exclude glob is matched relative to each Vitest project's root)
# because it spawns process.execPath and under Bun would silently exercise
# Bun's signal emulation (SIGINT->130/SIGTERM->143) instead of the published
# Node contract. Prints install guidance and exits 0 when bun is absent
# (advisory — it never fails a machine that has no Bun).
[group('test')]
test-bun:
    #!/usr/bin/env sh
    if ! command -v bun >/dev/null 2>&1; then
        printf "{{YELLOW}}bun is not installed{{NC}} (optional dev/test lane, advisory-only, D-036).\n"
        printf "Install:   {{BLUE}}curl -fsSL https://bun.sh/install | bash{{NC}}  or  {{BLUE}}brew install oven-sh/bun/bun{{NC}}\n"
        printf "Then run:  {{BLUE}}just test-bun{{NC}}\n"
        printf "Do NOT run 'bun install' (keeps the lockfile pnpm-only); this lane drives Vitest under Bun, never bare 'bun test'.\n"
        exit 0
    fi
    bun run vitest run --exclude tests/e2e.test.ts

# Run the advisory Bun test lane over affected projects (or all non-e2e projects when projects is empty).
[group('test')]
test-bun-lane projects="":
    #!/usr/bin/env bash
    set -euo pipefail
    if ! command -v bun >/dev/null 2>&1; then
        printf "{{YELLOW}}bun is not installed{{NC}} (optional dev/test lane, advisory-only, D-036).\n"
        printf "Install:   {{BLUE}}curl -fsSL https://bun.sh/install | bash{{NC}}  or  {{BLUE}}brew install oven-sh/bun/bun{{NC}}\n"
        exit 0
    fi
    target_projects="{{projects}}"
    if [ -z "${target_projects}" ]; then
        target_projects="${TEST_PROJECTS:-}"
    fi
    if [ -n "${target_projects}" ]; then
        args=()
        for p in ${target_projects}; do
            case "$p" in
                core) [ -f packages/core/vitest.config.ts ] && args+=(--project core) ;;
                cli|api|web) [ -f "apps/${p}/vitest.config.ts" ] && args+=(--project "$p") ;;
            esac
        done
        if [ "${#args[@]}" -eq 0 ]; then
            echo "INFO: no affected code test projects present - skipping"
            exit 0
        fi
        bun run vitest run --exclude tests/e2e.test.ts "${args[@]}"
    else
        just test-bun
    fi

# Run tests with coverage (95/95/90/95 thresholds enforced)
[group('test')]
@coverage:
    pnpm run test:coverage

# Run Playwright Chromium E2E tests against built apps/api and apps/web
[group('test')]
@test-web-e2e: _guard
    pnpm --filter @ts-launch-blueprint/api --filter @ts-launch-blueprint/web build
    pnpm --filter @ts-launch-blueprint/web test:e2e

# Open the local HTML coverage report (macOS: open / Linux: xdg-open)
[group('test')]
@open-coverage-report:
    if [ ! -f coverage/index.html ]; then printf "{{YELLOW}}No coverage report found — run 'just coverage' first{{NC}}\n" >&2; exit 1; fi
    if command -v open >/dev/null 2>&1; then open coverage/index.html; elif command -v xdg-open >/dev/null 2>&1; then xdg-open coverage/index.html; else printf "Open coverage/index.html in your browser\n" >&2; fi

# Run all quality gates, including shell scripts, workflows, EditorConfig, and spelling.
[group('test'), group('dev'), group('quick start')]
[parallel]
@all: format-check lint check-boundaries check-shell check-workflows check-editorconfig check-spelling typecheck test

alias a := all

# Run all lefthook pre-commit checks against the whole tree
[group('pre-commit')]
@hooks-run:
    pnpm exec lefthook run pre-commit --all-files

alias hooks := hooks-run

# Run the full lefthook pre-commit suite on all files (CI mirror)
[group('pre-commit')]
@pre-commit-run:
    pnpm exec lefthook run pre-commit --all-files

alias pc := pre-commit-run

# Check that every relative link in README.md + docs/ resolves to a file
# that exists (offline; dependency-free node script, D-023(5)). lychee was
# considered but is not installed on this machine/CI image and would add an
# external-binary dependency; scripts/check-links.mjs needs nothing beyond
# the Node already required to build this project.
[group('docs'), group('pre-commit')]
@docs-check:
    node scripts/check-links.mjs README.md docs

# Generate API docs with TypeDoc (OPTIONAL, NOT CI-gated, D-023(4)). TypeDoc
# is deliberately NOT a devDependency — mirrors the source repo's
# configured-but-unused sphinx.ext.autodoc posture (latent capability, not a
# build requirement). Prints install guidance instead of failing if absent.
[group('docs')]
@docs-api:
    #!/usr/bin/env sh
    if ! pnpm exec typedoc --version >/dev/null 2>&1; then
        printf "{{YELLOW}}typedoc is not installed{{NC}} (optional, not CI-gated, D-023(4)).\n"
        printf "Run on demand:   {{BLUE}}pnpm dlx typedoc --out docs/reference/api packages/core/src/index.ts apps/cli/src/lib.ts{{NC}}\n"
        printf "or add it:       {{BLUE}}pnpm add -D typedoc typedoc-plugin-markdown{{NC}}\n"
        exit 0
    fi
    pnpm exec typedoc --out docs/reference/api packages/core/src/index.ts apps/cli/src/lib.ts

# Run the full CI sequence locally (mirror of .github/workflows/ci.yml).
# Same order CI runs: install deps, all quality gates, docs link check,
# build, then the whole hook suite on all files.
[group('workflow')]
@ci: install all docs-check build
    pnpm exec lefthook run pre-commit --all-files

# Install git hooks (lefthook) and wire the commit-message template
[group('setup'), group('pre-commit')]
@setup-hooks:
    pnpm exec lefthook install
    git config commit.template .gitmessage
    echo "Hooks installed; commit template wired (.gitmessage)"

# Verify commit messages follow Conventional Commits (commitlint)
[group('pre-commit')]
verify-commits start="HEAD~10" end="HEAD":
    #!/usr/bin/env sh
    set -eu
    echo "Verifying commit messages with commitlint..."
    if [ ! -x node_modules/.bin/commitlint ]; then
        printf "{{RED}}commitlint not installed — run 'just setup' or 'pnpm install' first{{NC}}\n" >&2
        exit 1
    fi
    if ! git rev-parse --verify --quiet "{{end}}^{commit}" >/dev/null 2>&1; then
        printf "{{YELLOW}}No commits found at {{end}} — skipping commitlint{{NC}}\n"
        exit 0
    fi
    if git rev-parse --verify --quiet "{{start}}^{commit}" >/dev/null 2>&1; then
        pnpm exec commitlint --from="{{start}}" --to="{{end}}"
        exit 0
    fi
    if [ "{{start}}" != "HEAD~10" ]; then
        printf "{{RED}}Unknown revision: {{start}}{{NC}}\n" >&2
        exit 1
    fi
    count="$(git rev-list --count "{{end}}")"
    if [ "$count" -le 1 ]; then
        git log -1 --pretty=%B "{{end}}" | pnpm exec commitlint
        exit 0
    fi
    root="$(git rev-list --reverse "{{end}}" | head -n 1)"
    git log -1 --pretty=%B "$root" | pnpm exec commitlint
    pnpm exec commitlint --from="$root" --to="{{end}}"

# Build and start the API (Hono + tRPC) on PORT (default 8080), in-memory
# demo data by default (D-048). See docs/reference/api-reference.md.
[group('run'), group('quick start')]
@api:
    pnpm --filter @ts-launch-blueprint/api build
    node apps/api/dist/server.js

# Start the API (Hono + tRPC) in watch/reload mode via tsx (D-048)
[group('run'), group('dev')]
@api-dev:
    pnpm --filter @ts-launch-blueprint/api exec tsx watch src/server.ts

# Full developer cycle: format, lint, typecheck, test, build
[group('dev'), group('quick start')]
@dev:
    just format
    just lint
    just typecheck
    just test
    just build

alias cycle := dev

# Start the web app's Vite dev server (D-054); it proxies /trpc to the API on
# :8080, so start `just api` in another terminal first.
# See docs/reference/web-app.md.
[group('run'), group('quick start')]
@web:
    pnpm --filter @ts-launch-blueprint/web dev

# Build the API container image from the repo root (apps/api/Dockerfile, D-050)
[group('run')]
@docker-build: _guard
    docker build -f apps/api/Dockerfile -t ts-launch-blueprint-api .

# Run the API container on port 8080 (Ctrl-C stops it gracefully)
[group('run')]
@docker-run:
    docker run --rm -p 8080:8080 ts-launch-blueprint-api

# Call it positionally: `just smoke` (localhost) or `just smoke https://…`
# (never `url=…`, which passes that literal text).
# Smoke-test a running API (scripts/smoke-api.sh, shared with CI and the deploy)
[group('run')]
@smoke url="http://localhost:8080":
    sh scripts/smoke-api.sh {{url}}

# Run package command
[group('run'), group('quick start')]
@run *args=args:
    node apps/cli/dist/cli.js {{args}}

# Check built package version
[group('releases'), group('utilities')]
@version:
    node apps/cli/dist/cli.js --version

# Render CONTRIBUTORS.md from the committed contributor-state ledger
# (.contributors.jsonl) via the org's contributors-please CLI (D-024(9)).
# Single implementation shared with .github/workflows/update-contributors.yml —
# fixes the Python source's divergent recipe-vs-script defect (its malformed
# `@contributors:` orphan recipe is not carried).
[group('utilities')]
@contributors:
    pnpm dlx contributors-please render

# Show release version surface: root/core/cli package.json, manifest, latest tag
# + drift (D-021(1,2), ADR 0017). Read-only; never touches the registry.
[group('releases')]
release-status:
    #!/usr/bin/env sh
    set -eu
    PKG=$(node -p "require('./package.json').version")
    CORE=$(node -p "require('./packages/core/package.json').version")
    CLI=""
    if [ -f apps/cli/package.json ]; then
        CLI=$(node -p "require('./apps/cli/package.json').version")
    fi
    MAN=$(node -p "require('./.release-please-manifest.json')['.']")
    TAG=$(git tag --list 'v*' --sort=-v:refname | head -n 1)
    [ -n "$TAG" ] || TAG="(no v* tag yet)"
    printf "package.json  : %s\n" "$PKG"
    printf "packages/core : %s\n" "$CORE"
    if [ -n "$CLI" ]; then
        printf "apps/cli      : %s\n" "$CLI"
    fi
    printf "manifest      : %s\n" "$MAN"
    printf "latest tag    : %s\n" "$TAG"
    if [ "$PKG" != "$MAN" ] || [ "$CORE" != "$PKG" ] || { [ -n "$CLI" ] && [ "$CLI" != "$PKG" ]; }; then
        printf "{{YELLOW}}drift: manifests disagree (root=%s core=%s cli=%s manifest=%s){{NC}}\n" "$PKG" "$CORE" "${CLI:-n/a}" "$MAN"
    elif [ "$TAG" != "v$PKG" ] && [ "$TAG" != "(no v* tag yet)" ]; then
        printf "{{YELLOW}}drift: latest tag (%s) != v%s — unreleased commits or pending Release PR{{NC}}\n" "$TAG" "$PKG"
    else
        printf "{{CHECK}} version surface consistent\n"
    fi

# Standalone core library packaging validation (ADR 0017): build, publint
# --pack pnpm --strict, pnpm pack (rewriting publishConfig.exports), attw
# --profile esm-only, tarball file/manifest/dependency/sideEffects/external-zod
# assertions, then isolated consumer install + ESM runtime and NodeNext/Bundler
# TypeScript smoke tests.
[group('releases'), group('build')]
pack-check-core: _guard
    #!/usr/bin/env sh
    set -eu
    ROOT_DIR="$(pwd)"
    ROOT_TSC="$ROOT_DIR/node_modules/.bin/tsc"
    cd packages/core
    echo "{{CYAN}}[core 1/6] build{{NC}}"
    pnpm run build
    echo "{{CYAN}}[core 2/6] publint (--pack pnpm --strict){{NC}}"
    pnpm exec publint --pack pnpm --strict
    SCRATCH=$(mktemp -d "${TMPDIR:-/tmp}/ts-core-pack-check.XXXXXX")
    trap 'rm -rf "$SCRATCH"' EXIT
    echo "{{CYAN}}[core 3/6] pnpm pack + attw (--profile esm-only){{NC}}"
    pnpm pack --pack-destination "$SCRATCH" >/dev/null
    TARBALL=$(find "$SCRATCH" -maxdepth 1 -type f -name '*.tgz' | head -n 1)
    if [ -z "$TARBALL" ] || [ ! -f "$TARBALL" ]; then
        printf "{{RED}}pnpm pack did not produce a .tgz tarball{{NC}}\n" >&2
        exit 1
    fi
    pnpm exec attw "$TARBALL" --profile esm-only
    echo "{{CYAN}}[core 4/6] packed tarball file-list, manifest, and dependency assertions{{NC}}"
    mkdir -p "$SCRATCH/inspect"
    tar -xzf "$TARBALL" -C "$SCRATCH/inspect"
    INSPECT_DIR="$SCRATCH/inspect/package" CORE_NAME="{{core_package_name}}" node -e '
      const fs = require("node:fs");
      const path = require("node:path");
      const root = process.env.INSPECT_DIR;
      const walk = (dir, base = "") => {
        const out = [];
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const rel = base ? `${base}/${entry.name}` : entry.name;
          if (entry.isDirectory()) out.push(...walk(path.join(dir, entry.name), rel));
          else out.push(rel);
        }
        return out;
      };
      const files = walk(root).sort();
      const rootWhitelist = new Set(["package.json", "README.md", "LICENSE", "CHANGELOG.md"]);
      const bad = files.filter((p) => !p.startsWith("dist/") && !rootWhitelist.has(p));
      if (bad.length > 0) { console.error("Unexpected packed files:", bad); process.exit(1); }
      for (const req of ["package.json", "README.md", "LICENSE", "dist/index.js", "dist/index.js.map", "dist/index.d.ts"]) {
        if (!files.includes(req)) { console.error("Missing required packed file:", req); process.exit(1); }
      }
      const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
      if (pkg.name !== process.env.CORE_NAME) { console.error("Unexpected pkg.name:", pkg.name); process.exit(1); }
      if (pkg.private === true) { console.error("Core package must not be private"); process.exit(1); }
      if (pkg.type !== "module") { console.error("Core package must be type: module"); process.exit(1); }
      if (pkg.sideEffects !== false) { console.error("Core package must set sideEffects: false"); process.exit(1); }
      const dot = pkg.exports && pkg.exports["."];
      if (!dot || dot.types !== "./dist/index.d.ts" || dot.default !== "./dist/index.js") {
        console.error("Packed exports[\".\"] must resolve to ./dist/index.d.ts + ./dist/index.js, got:", dot);
        process.exit(1);
      }
      if (!pkg.exports || pkg.exports["./package.json"] !== "./package.json") {
        console.error("Packed exports must include ./package.json");
        process.exit(1);
      }
      const deps = Object.keys(pkg.dependencies || {}).sort();
      if (JSON.stringify(deps) !== JSON.stringify(["zod"])) {
        console.error("Core dependencies must be strictly [\"zod\"], got:", deps);
        process.exit(1);
      }
      const distJs = fs.readFileSync(path.join(root, "dist/index.js"), "utf8");
      if (!/from\s+["\x27]zod["\x27]/.test(distJs)) {
        console.error("dist/index.js must keep zod external (not bundled)");
        process.exit(1);
      }
      console.log("  OK:", files.length, "files, sideEffects=false, deps=[zod], exports->dist/*.js/.d.ts.");
    '
    VERSION=$(node -p "require('./package.json').version")
    echo "{{CYAN}}[core 5/6] install packed tarball into isolated consumer $SCRATCH/consumer{{NC}}"
    mkdir -p "$SCRATCH/consumer"
    printf '{"name":"core-pack-check-consumer","private":true,"type":"module"}\n' > "$SCRATCH/consumer/package.json"
    ( cd "$SCRATCH/consumer" && npm install --no-save --no-package-lock "$TARBALL" >/dev/null 2>&1 )
    echo "{{CYAN}}[core 6/6] smoke: ESM runtime + TypeScript NodeNext & Bundler consumer typechecks{{NC}}"
    ( cd "$SCRATCH/consumer" && EXPECTED_VERSION="$VERSION" node -e '
      import("{{core_package_name}}").then(async (m) => {
        if (m.VERSION !== process.env.EXPECTED_VERSION) {
          console.error("ESM import: VERSION mismatch:", m.VERSION, "!==", process.env.EXPECTED_VERSION);
          process.exit(1);
        }
        const core = m.createCore({ source: "memory" });
        const out = await core.projects.listProjects({ workspaceName: "Engineering", limit: 2 });
        if (!Array.isArray(out.projects) || out.projects.length === 0) {
          console.error("ESM import: expected in-memory demo projects");
          process.exit(1);
        }
        const project = await core.projects.getProject(out.projects[0].id);
        if (project.id !== out.projects[0].id) {
          console.error("ESM import: getProject mismatch");
          process.exit(1);
        }
        if (!m.ListProjectsInputSchema.safeParse({ limit: 5 }).success) {
          console.error("ESM import: ListProjectsInputSchema failed valid input");
          process.exit(1);
        }
        const err = new m.ProjectNotFoundError("missing");
        if (!(err instanceof m.NotFoundError) || err.code !== m.ERROR_CODES.projectNotFound) {
          console.error("ESM import: domain error hierarchy check failed");
          process.exit(1);
        }
        console.log("  ESM runtime OK, VERSION=" + m.VERSION + ", projects=" + out.projects.length);
      }).catch((e) => { console.error(e); process.exit(1); });
    ' )
    cat > "$SCRATCH/consumer/check.ts" <<'EOF'
    import {
      createCore,
      ERROR_CODES,
      ListProjectsInputSchema,
      NotFoundError,
      VERSION,
      type Core,
      type ErrorCode,
      type ListProjectsOutput,
      type Project,
      type Workspace,
    } from '{{core_package_name}}';

    const core: Core = createCore({ source: 'memory' });
    const code: ErrorCode = ERROR_CODES.projectNotFound;
    const parsed = ListProjectsInputSchema.parse({ limit: 1 });
    const err: NotFoundError = new NotFoundError('missing', { code });

    export async function check(): Promise<{
      version: string;
      out: ListProjectsOutput;
      first: Project | undefined;
      ws: Workspace | null;
      errName: string;
    }> {
      const out = await core.projects.listProjects(parsed);
      return { version: VERSION, out, first: out.projects[0], ws: null, errName: err.name };
    }
    EOF
    cat > "$SCRATCH/consumer/tsconfig.nodenext.json" <<'EOF'
    {
      "compilerOptions": {
        "target": "ES2022",
        "module": "NodeNext",
        "moduleResolution": "NodeNext",
        "strict": true,
        "noEmit": true,
        "skipLibCheck": true
      },
      "files": ["check.ts"]
    }
    EOF
    cat > "$SCRATCH/consumer/tsconfig.bundler.json" <<'EOF'
    {
      "compilerOptions": {
        "target": "ES2022",
        "module": "ESNext",
        "moduleResolution": "Bundler",
        "strict": true,
        "noEmit": true,
        "skipLibCheck": true
      },
      "files": ["check.ts"]
    }
    EOF
    "$ROOT_TSC" --noEmit -p "$SCRATCH/consumer/tsconfig.nodenext.json"
    "$ROOT_TSC" --noEmit -p "$SCRATCH/consumer/tsconfig.bundler.json"
    echo "  TypeScript consumer checks OK (NodeNext + Bundler)"
    printf "{{CHECK}} pack-check-core passed\n"

# Local CLI packaging validation (D-012(7)): build, publint, attw, npm pack
# --dry-run file-list assertion, then pack + install into a temporary
# scratch project and smoke-test the bin + ESM lib import.
[group('releases'), group('build')]
pack-check-cli: _guard
    #!/usr/bin/env sh
    set -eu
    cd apps/cli
    echo "{{CYAN}}[cli 1/6] build{{NC}}"
    pnpm run build
    echo "{{CYAN}}[cli 2/6] publint (--pack npm --strict){{NC}}"
    # Pack with npm, the CLI that actually publishes (D-035); pnpm pack would
    # also rewrite workspace devDependencies differently.
    pnpm exec publint --pack npm --strict
    echo "{{CYAN}}[cli 3/6] attw (--profile esm-only: ESM-only package is intentional){{NC}}"
    pnpm exec attw --pack . --profile esm-only
    SCRATCH=$(mktemp -d "${TMPDIR:-/tmp}/ts-pack-check.XXXXXX")
    trap 'rm -rf "$SCRATCH"' EXIT
    echo "{{CYAN}}[cli 4/6] npm pack --dry-run file-list assertion{{NC}}"
    npm pack --dry-run --json --ignore-scripts > "$SCRATCH/dryrun.json"
    DRYRUN_JSON="$SCRATCH/dryrun.json" node -e '
      const fs = require("node:fs");
      const raw = JSON.parse(fs.readFileSync(process.env.DRYRUN_JSON, "utf8"));
      const entry = Array.isArray(raw) ? raw[0] : (raw && Array.isArray(raw.files) ? raw : Object.values(raw)[0]);
      const files = entry.files.map((f) => f.path);
      const rootWhitelist = new Set(["package.json", "README.md", "LICENSE", "CHANGELOG.md"]);
      const bad = files.filter((p) => !p.startsWith("dist/") && !rootWhitelist.has(p));
      if (bad.length > 0) { console.error("Unexpected packed files:", bad); process.exit(1); }
      for (const req of ["package.json", "README.md", "LICENSE", "dist/cli.js", "dist/lib.js", "dist/lib.d.ts"]) {
        if (!files.includes(req)) { console.error("Missing required packed file:", req); process.exit(1); }
      }
      console.log("  OK:", files.length, "files (dist/** + root whitelist).");
    '
    VERSION=$(node -p "require('./package.json').version")
    echo "{{CYAN}}[cli 5/6] pack + install tarball into $SCRATCH{{NC}}"
    TARBALL=$(npm pack --ignore-scripts --pack-destination "$SCRATCH" --json | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));const e=Array.isArray(d)?d[0]:(d&&typeof d.filename==='string'?d:Object.values(d)[0]);process.stdout.write(e.filename)")
    printf '{"name":"pack-check-scratch","private":true,"type":"module"}\n' > "$SCRATCH/package.json"
    ( cd "$SCRATCH" && npm install --no-save --no-package-lock "$SCRATCH/$TARBALL" >/dev/null 2>&1 )
    echo "{{CYAN}}[cli 6/6] smoke: installed bin --version + ESM lib import{{NC}}"
    BIN_VERSION=$("$SCRATCH/node_modules/.bin/{{command_name}}" --version)
    EXPECTED="{{command_name}} $VERSION"
    if [ "$BIN_VERSION" != "$EXPECTED" ]; then
        printf "{{RED}}bin --version (%s) != expected (%s){{NC}}\n" "$BIN_VERSION" "$EXPECTED"; exit 1
    fi
    echo "  bin {{command_name}} --version = $BIN_VERSION"
    ( cd "$SCRATCH" && node -e 'import("{{ts_package_name}}").then((m) => { if (typeof m.VERSION !== "string") { console.error("ESM import: VERSION missing"); process.exit(1); } console.log("  ESM lib import OK, VERSION=" + m.VERSION); }).catch((e) => { console.error(e); process.exit(1); })' )
    printf "{{CHECK}} pack-check-cli passed\n"

# Validate all publishable packages locally (packages/core + apps/cli when present).
[group('releases'), group('build')]
pack-check: _guard
    #!/usr/bin/env sh
    set -eu
    just pack-check-core
    if [ -f apps/cli/package.json ]; then
        just pack-check-cli
    fi
    printf "{{CHECK}} pack-check passed\n"

# Clean up build artifacts, caches, and installed dependencies
[group('clean')]
@clean:
    rm -rf apps/*/dist packages/*/dist apps/cli/README.md apps/cli/LICENSE packages/core/LICENSE
    rm -rf coverage
    rm -rf node_modules packages/*/node_modules apps/*/node_modules
    rm -f *.tsbuildinfo packages/*/*.tsbuildinfo apps/*/*.tsbuildinfo

# Collect system and environment information for debugging (dependency-free)
[group('debug')]
debug-info:
    #!/usr/bin/env sh
    echo "## Debug Information"
    echo ""
    echo "### System Information"
    echo "- Date: $(date)"
    echo "- OS Family: {{os_family()}}"
    if [ "{{os()}}" = "macos" ]; then
        echo "- macOS Version: $(sw_vers -productVersion)"
        echo "- Kernel: $(uname -r)"
        echo "- Architecture: $(uname -m)"
    elif [ "{{os_family()}}" = "unix" ]; then
        if command -v lsb_release >/dev/null 2>&1; then
            echo "- Distribution: $(lsb_release -ds)"
        elif [ -f /etc/os-release ]; then
            . /etc/os-release
            echo "- Distribution: ${PRETTY_NAME}"
        fi
        echo "- Kernel: $(uname -r)"
        echo "- Architecture: $(uname -m)"
    else
        echo "- Kernel: $(uname -r)"
        echo "- Architecture: $(uname -m)"
    fi
    echo "- Git Branch: $(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo 'Not a git repository or error')"
    echo ""
    echo "### Development Tools"
    if command -v node >/dev/null 2>&1; then echo "node: $(node --version)"; else echo "node: Not Found"; fi
    if command -v pnpm >/dev/null 2>&1; then echo "pnpm: $(pnpm --version)"; else echo "pnpm: Not Found"; fi
    if command -v npm >/dev/null 2>&1; then echo "npm: $(npm --version)"; else echo "npm: Not Found"; fi
    if command -v git >/dev/null 2>&1; then echo "git: $(git --version)"; else echo "git: Not Found"; fi
    if command -v just >/dev/null 2>&1; then echo "just: $(just --version)"; else echo "just: Not Found"; fi
    if command -v actionlint >/dev/null 2>&1; then echo "actionlint: $(actionlint --version | head -n 1)"; else echo "actionlint: Not Found"; fi
    if command -v shellcheck >/dev/null 2>&1; then echo "shellcheck: $(shellcheck --version | sed -n 's/^version: //p')"; else echo "shellcheck: Not Found"; fi
    if command -v gitleaks >/dev/null 2>&1; then echo "gitleaks: $(gitleaks version 2>/dev/null | head -n 1)"; else echo "gitleaks: Not Found"; fi
    if command -v editorconfig-checker >/dev/null 2>&1; then echo "editorconfig-checker: $(editorconfig-checker --version)"; else echo "editorconfig-checker: Not Found"; fi
    if command -v bun >/dev/null 2>&1; then echo "bun: $(bun --version) (optional dev/test lane, D-036)"; else echo "bun: Not Found (optional, D-036)"; fi
    echo "CLI Version ({{command_name}}): $(node apps/cli/dist/cli.js --version 2>/dev/null || echo 'Not Found (run: just build)')"
    if command -v node >/dev/null 2>&1; then
        echo "Project Version: $(node -p "JSON.parse(require('node:fs').readFileSync('package.json','utf8')).version" 2>/dev/null || echo 'Version Not Found')"
    fi
    echo ""
    echo "### Installed Project Packages"
    if command -v pnpm >/dev/null 2>&1; then pnpm list --depth 0 2>/dev/null || echo "(no node_modules; run 'just setup')"; else echo "pnpm not found, cannot list packages"; fi
    echo ""
    echo "### Declared Dependencies"
    if command -v node >/dev/null 2>&1; then
        for pkg in package.json packages/*/package.json apps/*/package.json; do
            [ -f "$pkg" ] || continue
            printf "#### %s\n" "$pkg"
            node -e 'const fs=require("node:fs");const p=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));console.log(JSON.stringify({dependencies:p.dependencies??{},devDependencies:p.devDependencies??{}},null,2));' "$pkg" 2>/dev/null || echo "Could not read dependencies from $pkg"
        done
    else
        echo "node not found, cannot read package.json"
    fi

# Install pinned analyzers for standalone scripts and workflow shell commands.
[group('install')]
install-shell-tools:
    bash scripts/install-shellcheck.sh
    bash scripts/install-actionlint.sh

# Install the pinned, checksum-verified EditorConfig checker.
[group('install')]
install-editorconfig-checker:
    bash scripts/install-editorconfig-checker.sh

# Install pinned gitleaks binary into ~/.local/bin with SHA256 verification.
[group('install')]
install-gitleaks:
    bash scripts/install-gitleaks.sh

# Run gitleaks secret scan (--staged | --range | --full).
[group('dev'), group('pre-commit')]
check-gitleaks mode="--staged":
    bash scripts/check-gitleaks.sh {{mode}}

# Audit dependencies against known vulnerabilities (high/critical threshold).
[group('dev'), group('pre-commit')]
@audit:
    pnpm audit --audit-level=high

# Check all tracked shell scripts.
[group('dev'), group('pre-commit')]
check-shell:
    bash scripts/check-shell.sh

# Validate workflows and their Bash/sh commands with ShellCheck enabled.
[group('dev'), group('pre-commit')]
check-workflows:
    #!/usr/bin/env sh
    command -v shellcheck >/dev/null 2>&1 || { echo "FAIL: shellcheck missing — run just install-shell-tools" >&2; exit 1; }
    command -v actionlint >/dev/null 2>&1 || { echo "FAIL: actionlint missing — run just install-shell-tools" >&2; exit 1; }
    if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
        # Single quotes keep Go template variables literal for actionlint.
        # shellcheck disable=SC2016
        actionlint -format '{{{{range $err := .}}::error file={{{{$err.Filepath}},line={{{{$err.Line}},col={{{{$err.Column}},title=actionlint ({{{{$err.Kind}})::{{{{$err.Message}}{{{{println}}{{{{end}}'
    else
        actionlint
    fi

# Reject added or modified files >1MB outside docs/assets/ (mirrors CI large-file guard).
[group('pre-commit')]
check-large-files:
    #!/usr/bin/env bash
    set -euo pipefail
    base_sha="${BASE_SHA:-}"
    if [ -z "${base_sha}" ] && git rev-parse --verify --quiet origin/main >/dev/null 2>&1; then
        base_sha="$(git rev-parse origin/main)"
    fi
    BASE_SHA="${base_sha}" HEAD_SHA="${HEAD_SHA:-HEAD}" bash scripts/check-large-files.sh
    failed=0
    while IFS= read -r -d '' file; do
        [ -f "${file}" ] || continue
        case "${file}" in docs/assets/*) continue ;; esac
        size="$(wc -c <"${file}" | tr -d ' ')"
        if [ "${size}" -gt 1048576 ]; then
            echo "FAIL: ${file} is ${size} bytes (>1048576); not under docs/assets/" >&2
            failed=1
        fi
    done < <(git ls-files --others --exclude-standard -z; git diff --cached -z --name-only --diff-filter=AM || true)
    if [ "${failed}" -ne 0 ]; then
        exit 1
    fi

# Guard against committing press/press-receipt.toml in the template repository itself.
[group('pre-commit')]
check-template-receipt:
    #!/usr/bin/env sh
    set -eu
    if [ -f .github/workflows/template-receipt-guard.yml ] && [ -f press/press-receipt.toml ]; then
        printf "{{RED}}FAIL: press/press-receipt.toml committed in the template — it would disarm every child repository's guard.{{NC}}\n" >&2
        exit 1
    fi
    echo "PASS: template receipt guard satisfied"

# Check docs/api/contract.snapshot.json for semantic breaking changes against base ref.
[group('dev')]
api-contract base_sha="":
    #!/usr/bin/env bash
    set -euo pipefail
    base_sha="{{base_sha}}"
    if [ -z "${base_sha}" ]; then
        base_sha="${BASE_SHA:-}"
    fi
    if [ -z "${base_sha}" ] && git rev-parse --verify --quiet origin/main >/dev/null 2>&1; then
        base_sha="$(git rev-parse origin/main)"
    fi
    if [ ! -f docs/api/contract.snapshot.json ] \
        || [ -z "${base_sha}" ] \
        || [ "${base_sha}" = "0000000000000000000000000000000000000000" ] \
        || ! git cat-file -e "${base_sha}^{commit}" 2>/dev/null; then
        echo "INFO: contract snapshot or base commit unavailable - skipping"
        exit 0
    fi
    if ! git diff --no-renames --name-only "${base_sha}...HEAD" -- docs/api/contract.snapshot.json | grep . >/dev/null; then
        echo "INFO: docs/api/contract.snapshot.json unchanged - skipping"
        exit 0
    fi
    tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/ts-api-contract.XXXXXX")"
    trap 'rm -rf "$tmp_dir"' EXIT
    if git cat-file -e "${base_sha}:docs/api/contract.snapshot.json" 2>/dev/null; then
        git show "${base_sha}:docs/api/contract.snapshot.json" > "$tmp_dir/base-contract.snapshot.json"
    else
        # First PR to introduce the snapshot: nothing to diff against.
        printf '%s\n' '{"schemaVersion":1,"version":"0.0.0","procedures":{}}' \
            > "$tmp_dir/base-contract.snapshot.json"
    fi
    pnpm exec tsx scripts/check-contract-breaking.mjs \
        "$tmp_dir/base-contract.snapshot.json" \
        docs/api/contract.snapshot.json

# Build, verify, smoke-test, and gracefully stop the API container image (D-050).
[group('run')]
api-image: _guard
    #!/usr/bin/env bash
    set -euo pipefail
    if [ ! -f apps/api/package.json ]; then
        echo "INFO: apps/api/package.json not present - skipping api-image"
        exit 0
    fi
    if [ ! -f apps/api/Dockerfile ]; then
        echo "FAIL: apps/api/package.json exists but apps/api/Dockerfile is missing" >&2
        exit 1
    fi
    if ! command -v docker >/dev/null 2>&1; then
        echo "FAIL: docker CLI is not installed — install Docker Desktop / Engine (or run make install-docker)" >&2
        exit 1
    fi
    if ! docker info >/dev/null 2>&1; then
        echo "FAIL: docker daemon is not running — start Docker Desktop / dockerd before running just api-image" >&2
        exit 1
    fi
    repo_slug="${GITHUB_REPOSITORY:-}"
    if [ -z "${repo_slug}" ]; then
        origin_url="$(git remote get-url origin 2>/dev/null || true)"
        repo_slug="$(printf '%s' "${origin_url}" | sed -E 's#^(https?://github\.com/|git@github\.com:)([^/]+/[^/]+)$#\2#; s#\.git$##')"
    fi
    if [ -z "${repo_slug}" ]; then
        repo_slug="local/{{repo_name}}"
    fi
    export GITHUB_REPOSITORY="${repo_slug}"
    node scripts/publish-container.mjs check
    repo_lower="$(printf '%s' "${repo_slug}" | tr '[:upper:]' '[:lower:]')"
    version="$(node -p "require('./package.json').version")"
    image_ref="ghcr.io/${repo_lower}:${version}"
    container_name="api-image-smoke-$$"
    cleanup() {
        docker rm -f "${container_name}" >/dev/null 2>&1 || true
    }
    trap cleanup EXIT
    docker run -d --name "${container_name}" -p 8080:8080 "${image_ref}"
    sh scripts/smoke-api.sh http://localhost:8080 10
    docker stop "${container_name}"
    docker logs "${container_name}"
    code="$(docker inspect -f '{{{{.State.ExitCode}}' "${container_name}")"
    echo "exit code: ${code}"
    test "${code}" = "0"

# Check EditorConfig compliance across all tracked non-excluded files.
[group('dev'), group('pre-commit')]
@check-editorconfig:
    echo "Checking EditorConfig rules..."
    command -v editorconfig-checker >/dev/null 2>&1 || { echo "FAIL: editorconfig-checker missing — run just install-editorconfig-checker" >&2; exit 1; }
    editorconfig-checker -config .editorconfig-checker.json

# Check spelling across the repository (cspell).
[group('dev'), group('pre-commit')]
@check-spelling:
    echo "Checking spelling..."
    pnpm exec cspell lint --no-progress .

# Run template-press hermetic self-press verification (requires press 6.0.2 or uvx).
[group('dev'), group('workflow')]
press-verify:
    #!/usr/bin/env sh
    set -eu
    # Use a global press only at the pinned version; an older one is ignored.
    if [ "$(press --version 2>/dev/null || true)" = "press 6.0.2" ]; then
        exec press verify
    fi
    case "$(uname -s)-$(uname -m)" in
        Linux-aarch64|Linux-arm64)
            printf "template-press 6.0.2 has no prebuilt Linux ARM64 package — with a Rust toolchain, run: cargo install --locked template-press-cli --version 6.0.2\n" >&2
            exit 1
            ;;
    esac
    if command -v uvx >/dev/null 2>&1; then
        exec uvx --from template-press==6.0.2 press verify
    else
        printf "{{YELLOW}}press 6.0.2 or uvx is not installed{{NC}} — install uv (https://docs.astral.sh/uv/) or template-press 6.0.2 to run press verify\n" >&2
        exit 1
    fi

# Run local CI parity checks for the current OS (override via LOCAL_CI_OS_OVERRIDE=Linux|Darwin; pass --dry-run to preview).
[group('workflow')]
[positional-arguments]
ci-local *args:
    #!/usr/bin/env bash
    set -euo pipefail
    dry_run=0
    for arg in "$@"; do
        case "$arg" in
            --dry-run) dry_run=1 ;;
            *) echo "Unknown option for ci-local: $arg (supported: --dry-run)" >&2; exit 2 ;;
        esac
    done
    raw_os="${LOCAL_CI_OS_OVERRIDE:-$(uname -s)}"
    case "$raw_os" in
        Darwin|darwin|macOS|macos) target_os="macos" ;;
        Linux|linux)               target_os="linux" ;;
        *) echo "Unsupported OS for ci-local: ${raw_os}" >&2; exit 1 ;;
    esac
    export PATH="${HOME}/.local/bin:${HOME}/.bun/bin:${PATH}"
    echo "[ci-local] target_os=${target_os} dry_run=${dry_run}"
    run_step() {
        local cmd="$1"
        if [ "${dry_run}" -eq 1 ]; then
            echo "[ci-local][dry-run] ${cmd}"
        else
            echo "[ci-local] >>> ${cmd}"
            eval "${cmd}"
        fi
    }
    if [ "${dry_run}" -eq 0 ]; then
        missing=0
        for tool in node pnpm shellcheck actionlint editorconfig-checker gitleaks; do
            if ! command -v "$tool" >/dev/null 2>&1; then
                echo "FAIL: missing required tool '$tool'" >&2
                missing=1
            fi
        done
        if ! command -v press >/dev/null 2>&1 && ! command -v uvx >/dev/null 2>&1; then
            echo "FAIL: missing 'press' or 'uvx' for press-verify — install uv (https://docs.astral.sh/uv/)" >&2
            missing=1
        fi
        if [ "${missing}" -ne 0 ]; then
            echo "Run 'make bootstrap && just setup' (or just install-shell-tools install-editorconfig-checker install-gitleaks)." >&2
            exit 1
        fi
    fi
    run_step "just format-check"
    run_step "just lint"
    run_step "just check-boundaries"
    run_step "just typecheck"
    run_step "just check-shell"
    run_step "just check-workflows"
    run_step "just check-editorconfig"
    run_step "just check-spelling"
    run_step "just docs-check"
    run_step "just check-large-files"
    run_step "just check-template-receipt"
    run_step "just api-contract"
    run_step "just check-gitleaks --range"
    if git rev-parse --verify --quiet origin/main >/dev/null 2>&1; then
        ahead="$(git rev-list --count origin/main..HEAD 2>/dev/null || echo 0)"
        if [ "${ahead}" -gt 0 ]; then
            run_step "just verify-commits origin/main HEAD"
        else
            echo "[ci-local] SKIP (verify-commits): no commits ahead of origin/main"
        fi
    else
        echo "[ci-local] SKIP (verify-commits): origin/main ref unavailable"
    fi
    run_step "just press-verify"
    run_step "just build"
    if [ "${target_os}" = "linux" ]; then
        run_step "just coverage"
        run_step "just pack-check"
        run_step "just test-bun-lane"
        run_step "just api-image"
        if [ -f apps/web/package.json ]; then
            run_step "just test-web-e2e"
        fi
        echo "[ci-local] SKIP (requires network pnpm install): check-removable (run 'just check-removable cli api web' manually)"
    else
        run_step "just test"
        echo "[ci-local] SKIP (Linux-only): coverage / Codecov upload (runs on ubuntu/24.x in CI)"
        echo "[ci-local] SKIP (Linux-only): pack-check (runs on ubuntu-latest in CI; run 'just pack-check' directly)"
        echo "[ci-local] SKIP (Linux-only): test-bun-lane (advisory ubuntu-latest job in CI; run 'just test-bun' directly)"
        echo "[ci-local] SKIP (Linux-only): api-image (runs on ubuntu-latest with Docker; run 'just api-image' directly)"
        echo "[ci-local] SKIP (Linux-only): web-e2e (runs on ubuntu-latest with Playwright; run 'just test-web-e2e' directly)"
        echo "[ci-local] SKIP (Linux-only): check-removable (runs on ubuntu-latest; requires network pnpm install)"
    fi
