# Setting Up the Development Environment

## Setup & Dependency Check

Setup is split into two levels:

1. **Level 1 (`Makefile`)**: ensures the base toolchain (`just`, `node >=24`,
   `pnpm 10`) is present:

   ```bash
   make bootstrap   # checks/installs node >=24, pnpm 10, and just
   make check       # verifies just, node >=24, pnpm (required) + docker (optional)
   make hook-check  # verifies all external and workspace hook tools are present
   ```

   `make check` never wraps development tasks itself (D-024(2)). If any tool
   is missing, it prints copy-pasteable `make install-*` guidance.

2. **Level 2 (`just setup`)**: installs pinned analyzers (`shellcheck`,
   `actionlint`, `editorconfig-checker`, `gitleaks`), runs `pnpm install`,
   wires git hooks and `.gitmessage`, restores `projects/.gitkeep` when
   `PROJECTS.md` is present, and runs `just check-deps`:

   ```bash
   just setup
   ```

## Optional Toolchain Provisioning

Along with native per-tool installs (`make bootstrap` + `just setup`), the
repository declares two optional turnkey environments synced to the same
toolset:

- **mise** ([`mise.toml`](../../mise.toml)): run `mise install` to provision
  Node 24, pnpm 10.34.3, `just`, `actionlint`, `shellcheck`, `gitleaks`,
  `editorconfig-checker`, `gh`, `make`, and optional `bun` / `uv`, then run
  `just setup`.
- **flox** ([`.flox/env/manifest.toml`](../../.flox/env/manifest.toml)): run
  `make install-flox` for platform install instructions, then `flox activate`
  and `just setup`.
- **Dev Containers** ([`.devcontainer/devcontainer.json`](../../.devcontainer/devcontainer.json)):
  open the repo in a VS Code Dev Container; `.devcontainer/post-create.sh`
  runs `make bootstrap && just setup` automatically.

Workspace JavaScript tools (`oxfmt`, `oxlint`, `vitest`, `cspell`, `commitlint`,
`lefthook`, `dependency-cruiser`, `tsdown`, `typescript`) are intentionally
excluded from `mise.toml` and `.flox/env/manifest.toml` so `pnpm-lock.yaml`
remains their single version source.

## Setup Development Environment

The project requires Node.js >=24 (also pinned in
[`.nvmrc`](../../.nvmrc) and `engines` in
[`package.json`](../../package.json)). Unlike the Python source, there is
only one supported package manager: [pnpm](https://pnpm.io), which is
bootstrapped via `make install-pnpm` once — there is no choice to make
(D-035).

## Using pnpm

```bash
# Install dependencies (also generates/refreshes pnpm-lock.yaml,
# and installs the lefthook git hooks via the `prepare` script)
pnpm install

# Format the code
just format          # or: pnpm exec oxfmt

# Run linter
just lint            # or: pnpm exec oxlint

# Run type checker
just typecheck       # or: pnpm exec tsc --noEmit

# Run tests
just test            # or: pnpm exec vitest run

# Run tests with coverage and open HTML report
just coverage             # or: pnpm run test:coverage
just open-coverage-report # opens coverage/index.html

# Run every quality gate together
just all

# Run the CLI from source (via tsx, no build step)
pnpm exec tsx apps/cli/src/cli.ts --help

# Build and run the packaged CLI
just build
node apps/cli/dist/cli.js --help
```

See [Managing Dependencies](managing-dependencies.md) for adding, updating,
and auditing packages, and [Type Checking Code](type-checking-code.md) for
the `tsc` gate in detail.

## Bun lane (optional)

[Bun](https://bun.sh) is supported as an **optional, advisory** dev/test
runtime only (D-036). It runs the non-e2e Vitest tiers under Bun as a
forward-compatibility signal — Bun tracks Node v23 parity, one major behind
this template's `>=24` floor — so it is never a required gate. The published
package and its `engines` are unchanged; consumers still run Node.

```bash
just test-bun   # bun run vitest run --exclude tests/e2e.test.ts
```

If `bun` is not installed the recipe prints install guidance and exits 0. In
CI the advisory `bun-lane` job (`continue-on-error: true`) runs the same
command against Bun 1.3.14.

Three hard rules keep the lane safe:

1. **Never `bun install`.** Installs stay pnpm-only; `bun install` would fork
   a `bun.lock` and drift from the committed `pnpm-lock.yaml`.
2. **Never bare `bun test`.** That invokes Bun's own test runner; Vitest must
   always be the driver, via `bun run vitest`.
3. **The e2e tier stays Node-only.** `apps/cli/tests/e2e.test.ts` spawns
   `process.execPath` to assert the published Node signal contract
   (SIGINT→130 / SIGTERM→143); under Bun it would exercise Bun's signal
   emulation instead, so it is excluded from this lane.

### Git Hooks (lefthook)

`pnpm install` already activates the [lefthook](https://lefthook.dev) git
hooks, because `package.json`'s `prepare` script runs `lefthook install`
automatically. To (re)install the hooks explicitly and also wire the
commit-message template (`.gitmessage`):

```bash
just setup-hooks
```

Pre-commit formats (oxfmt) and lints (oxlint) staged files and
type-checks the repository; commit messages are checked by commitlint
against Conventional Commits. During editing, use `just test-changed [base]`
for fast diff-based selective test runs; on `git push`, `pre-push` runs the
full non-live test suite plus typecheck by default (with a strict docs-only
fast-skip and `TS_PROJECTS_PREPUSH_TESTS=0` / `LEFTHOOK_EXCLUDE=test` escape
hatches that keep `gitleaks-range` active).

To run the full hook suite against every file on demand (not just staged
changes), or verify commit messages against Conventional Commits:

```bash
just hooks-run       # alias: just hooks (pnpm exec lefthook run pre-commit --all-files)
just pre-commit-run  # alias: just pc (CI mirror of lefthook pre-commit)
just verify-commits  # commitlint over recent commits (default HEAD~10..HEAD)
```

## Customization for New Projects

This repository is configured as a
[template-press](https://github.com/smorinlabs/template-press-rs) target
(`press/press-source.toml` and `press/press-rules.toml`). Instead of manually
editing scattered package names, `Justfile` variables, and manifests, stamp a
fresh repository with `press rebrand`:

1. Copy `press/press-answers.example.toml` outside the repository (for example
   to `../press-answers.toml`) and fill in your destination identity
   (`package_name`, `repo_name`, `app_name`, `cli_name`, `display_name`,
   `owner`, `author`, and `email`).
2. Verify tools, preview the plan, and apply the rebrand:

   ```bash
   uvx --from template-press==6.0.2 press check-tools --target .
   uvx --from template-press==6.0.2 press rebrand --target . --config ../press-answers.toml --dry-run
   uvx --from template-press==6.0.2 press rebrand --target . --config ../press-answers.toml
   ```

   This rewrites all identity surfaces (including workspace packages, CLI binary
   name, environment variable prefixes, and `Justfile` variables), resets
   versions to `0.1.0`, regenerates `pnpm-lock.yaml`, removes template-only
   files, and keeps `.github/workflows/difftree-pr-comment.yml` intact.

   On Linux ARM64, see [Linux ARM64](#linux-arm64) first.

3. **Node.js version floor**: update `.nvmrc` and the `engines`
   field in `package.json` together if you need a different Node floor
   than `>=24`. (The `devEngines.packageManager` entry was removed in favor
   of the `packageManager` field + `.npmrc` enforcement, D-035.)

### Linux ARM64

`template-press` 6.0.2 is a compiled binary with prebuilt packages for macOS
(x86_64, ARM64), Linux x86_64, and Windows x64 only. On Linux ARM64
(including Docker, Dev Containers, and Linux VMs on Apple Silicon) `uvx`
fails with "no wheels with a matching platform tag", and npm has no build
either. Run the press commands on a supported machine, or build the binary
with a Rust toolchain and replace `uvx --from template-press==6.0.2 press`
with `press`:

```bash
cargo install --locked template-press-cli --version 6.0.2
```

The rest of the setup (`make bootstrap`, `just setup`, `just all`) does not
use `template-press`. Without `press`, the `pre-push` hook skips its
`press-verify` job on Linux ARM64 with a message; CI still runs the check.
