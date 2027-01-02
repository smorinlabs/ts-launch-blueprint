[![npm version](https://img.shields.io/npm/v/ts-launch-blueprint.svg)](https://www.npmjs.com/package/ts-launch-blueprint)
[![Node.js](https://img.shields.io/badge/node-%3E%3D24-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![CI](https://github.com/smorinlabs/ts-launch-blueprint/actions/workflows/ci.yml/badge.svg)](https://github.com/smorinlabs/ts-launch-blueprint/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/smorinlabs/ts-launch-blueprint/branch/main/graph/badge.svg)](https://codecov.io/gh/smorinlabs/ts-launch-blueprint)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Oxc](https://img.shields.io/badge/Oxc-oxlint%20%2B%20oxfmt-7C3AED)](https://oxc.rs/)
[![pnpm](https://img.shields.io/badge/pnpm-10-F69220?logo=pnpm&logoColor=white)](https://pnpm.io/)
[![Conventional Commits](https://img.shields.io/badge/Conventional%20Commits-1.0.0-yellow.svg)](https://www.conventionalcommits.org/)

# TS Launch Blueprint

A batteries-included TypeScript project template — CLI + library — with a
strong developer-experience, CI, release, and open-source-readiness
baseline. It is the TypeScript port of
[py-launch-blueprint](https://github.com/smorinlabs/py-launch-blueprint),
built in tested vertical slices (see `docs/port/TS_PORT_PLAN.md`).

![TS Launch Blueprint Logo](./assets/images/logos/ts_launch_blueprint_logo_100x100.png)

Zero-config development environment with type safety built in: stamp it with
[template-press](https://github.com/smorinlabs/template-press-rs) and you have a
linted, formatted, type-checked, tested, and release-automated TypeScript
project.

## Features

- **Zero Configuration Setup**: linting, formatting, type checking, and git
  hooks are wired up before you write a line of code.
- **Type Safety First**: a strict `tsc` configuration (`strict`,
  `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, and more) plus the
  TypeScript 7 VS Code extension configured for the workspace package, so the
  editor and the CI type-check gate use the same compiler version after you
  approve the workspace version on first open.
- **Modern Toolchain**: Oxlint + Oxfmt (one Rust-based toolchain for
  linting and formatting TypeScript, JSON, YAML, TOML, and Markdown), lefthook
  git hooks with commitlint-checked commit messages, and Vitest 4 for
  testing with v8 coverage thresholds enforced.
- **CI/CD Ready**: GitHub Actions workflows for quality gates (lint,
  format, typecheck, test, build), CodeQL security analysis, dependency
  review on pull requests, and a manual OSV-based PR security scan.
- **Automated Releases**: [release-please](https://github.com/googleapis/release-please)
  bumps `package.json` and the changelog from Conventional Commit history,
  and publishing uses [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers)
  (OIDC) — no long-lived npm token is ever stored.
- **Open Source Ready**: a Code of Conduct, issue/PR templates, a
  Contributor License Agreement flow, and an automated `CONTRIBUTORS.md`
  are included out of the box.
- **A Worked Example**: `ts-projects`, a full noun-verb CLI (`projects list|get`,
  `config init|path|get|set`, `doctor [--bundle]`, `completion {bash,zsh,fish}`,
  text/JSON/CSV/Markdown output, interactive multi-select, clipboard integration)
  with its own UX spec ([EXAMPLECLI.md](./EXAMPLECLI.md)), showing every tool
  choice applied to real code rather than an empty scaffold.

See [docs/about/features.md](./docs/about/features.md) for the complete
feature list and [docs/about/philosophy.md](./docs/about/philosophy.md) for
the principles behind it.

## Quickstart

This repository is a _template_: stamp a new repository from it with
[template-press](https://github.com/smorinlabs/template-press-rs) (which rewrites
every identity surface, resets blueprint history and prose, regenerates
`pnpm-lock.yaml`, and keeps `.github/workflows/difftree-pr-comment.yml` intact),
then build on top of `ts-projects` or delete it and start fresh. For automated
agent-driven creation, see the
[`new-ts-project` skill](./.claude/skills/new-ts-project/SKILL.md)
([docs](./docs/skills/new-ts-project.md)).

```bash
# 1. Create a repo from this template (or clone it) and prepare an answers file
git clone https://github.com/smorinlabs/ts-launch-blueprint.git my-project
cd my-project
cp press/press-answers.example.toml ../press-answers.toml
# Edit ../press-answers.toml with your package_name, repo_name, app_name,
# cli_name, display_name, owner, author, and email.

# 2. Preview and apply the rebrand with template-press (requires uv)
press_release=$(uvx --prerelease disallow --isolated --refresh-package template-press --from 'template-press>=8,<9' press --version)
printf '%s\n' "$press_release"
press_spec="template-press==${press_release#press }"
uvx --from "$press_spec" press check-tools --target .
uvx --from "$press_spec" press rebrand --target . --config ../press-answers.toml --dry-run
uvx --from "$press_spec" press rebrand --target . --config ../press-answers.toml

# 3. Bootstrap, install dependencies/hooks, and verify every quality gate
make bootstrap  # Level 1: ensure node >=24, pnpm 10, and just are installed
just setup      # Level 2: install pinned analyzers, pnpm install, git hooks, check-deps
just all        # every quality gate: format-check, lint, boundaries, shell/workflow, editorconfig, cspell, typecheck, test
```

`template-press` has prebuilt packages for macOS and Linux (x86_64 and ARM64) and
Windows x64. Windows ARM64 has none; see
[Windows ARM64](./docs/tasks/setting-up-development.md#windows-arm64).

Optional first-class environments are also provided out of the box:
`mise install` ([`mise.toml`](./mise.toml)), `flox activate`
([`.flox/env/manifest.toml`](./.flox/env/manifest.toml)), and VS Code Dev
Containers ([`.devcontainer/`](./.devcontainer/devcontainer.json)).

Run `just` (no arguments) to list every available recipe.

Try the example CLI without a token or a server, on the built-in demo data:

```bash
just build
TS_PROJECTS_SOURCE=memory node apps/cli/dist/cli.js projects list
```

Run the API (Hono + tRPC) the same way, on the demo data by default:

```bash
just api                                      # builds and listens on :8080
just api-dev                                  # watch/reload dev server via tsx
curl -s localhost:8080/trpc/projects.list     # in another terminal
```

Run the web app (React + Vite, a typed tRPC client over the API) next to it:

```bash
just api                                      # terminal 1
just web                                      # terminal 2: open the URL it prints
```

See the [Web App reference](./docs/reference/web-app.md).

Optionally, `just test-bun` runs the non-e2e tests under [Bun](https://bun.sh)
as an advisory forward-compatibility signal (D-036) — installs stay pnpm-only
and the published package is unchanged; see
[Setting Up Development](./docs/tasks/setting-up-development.md#bun-lane-optional).

## Using the example CLI

`ts-projects` uses a noun-verb command tree (`projects`, `config`, `doctor`,
`completion`) and emits results in text, JSON, CSV, or Markdown — results on
stdout (or `--output-file`), everything else on stderr:

```bash
export TS_PROJECTS_TOKEN=your_token_here

ts-projects projects list                          # fetch, preview, select
ts-projects projects list --workspace "My Workspace"
ts-projects projects get 12345 --json              # fetch single project
ts-projects projects list --no-input --json | jq . # pipe-safe, no prompt
ts-projects projects list -o csv --output-file out.csv
ts-projects projects list -o markdown --copy       # Markdown table + clipboard
ts-projects config init                            # guided config setup
ts-projects doctor --bundle                        # redacted diagnostics
```

See [EXAMPLECLI.md](./EXAMPLECLI.md) for the full UX spec (configuration
precedence, environment variables including `TS_PROJECTS_API_URL`, output
formats, and the exit-code contract) and
[docs/reference/cli-reference.md](./docs/reference/cli-reference.md) for
the flag-by-flag reference.

## Command surface

The [`Justfile`](./Justfile) is the canonical command surface; every
recipe below has a one-line doc comment above it in the file, and `just
--list` groups them (`build`, `dev`, `docs`, `releases`, ...). Highlights:

| Recipe                                      | Purpose                                                                                              |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `just setup`                                | One-command Level 2 setup: verify base tools, install analyzers, `pnpm install`, hooks, check-deps   |
| `just check-deps` (`c`)                     | Verify required tools (`node`, `npm`, `pnpm`, `just`, `git`, analyzers, `gitleaks`) are installed    |
| `just install`                              | Install pinned analyzers and workspace dependencies (`pnpm install`)                                 |
| `just dev` (`cycle`)                        | Full developer cycle: format, lint, typecheck, test, build                                           |
| `just build` (`b`)                          | Bundle all library packages and apps (`packages/*/dist/`, `apps/*/dist/`) with tsdown/Vite           |
| `just api` / `just api-dev`                 | Build & run the API on `:8080` / run API in `tsx watch` dev mode                                     |
| `just typecheck` (`tc`)                     | `tsc --noEmit`                                                                                       |
| `just test` (`t`)                           | Run tests with Vitest                                                                                |
| `just test-bun`                             | Optional/advisory: run non-e2e tiers under Bun (D-036; no-op if absent)                              |
| `just coverage`                             | Run tests with coverage thresholds enforced                                                          |
| `just open-coverage-report`                 | Open the local HTML coverage report (`coverage/index.html`)                                          |
| `just format` / `format-check` (`f` / `fc`) | Format (oxfmt) / check formatting                                                                    |
| `just lint` / `lint-fix` (`l`)              | Lint (oxlint) / lint with autofixes                                                                  |
| `just all` (`a`)                            | Every quality gate: format-check, lint, boundaries, shell/workflow, editorconfig, cspell, tc, test   |
| `just setup-hooks`                          | Install lefthook git hooks + wire the commit template                                                |
| `just hooks-run` (`hooks`)                  | Run all lefthook pre-commit checks against the whole tree                                            |
| `just pre-commit-run` (`pc`)                | Run `pnpm exec lefthook run pre-commit --all-files` (CI mirror)                                      |
| `just verify-commits`                       | Verify commit messages follow Conventional Commits (`commitlint`)                                    |
| `just docs-check`                           | Verify every relative Markdown link in `README.md` + `docs/` resolves                                |
| `just docs-api`                             | Generate API reference docs with TypeDoc (optional, not CI-gated)                                    |
| `just release-status`                       | Check version drift (`package.json`, manifest, latest tag)                                           |
| `just pack-check`                           | Validate packaged distributions locally (`pack-check-core` + `pack-check-cli`: publint, attw, smoke) |
| `just contributors`                         | Render `CONTRIBUTORS.md` via contributors-please                                                     |
| `just select-shell`                         | Pick a `just` recipe interactively (`just --choose`)                                                 |
| `just debug-info`                           | Collect system/tool/workspace-dependency info for bug reports                                        |
| `just clean`                                | Remove build artifacts (`apps/*/dist`, `packages/*/dist`), caches, and `node_modules`                |

### Git hooks

`pnpm install` activates the [lefthook](https://lefthook.dev) git hooks via
the `prepare` script. To (re)install them and wire the commit-message
template:

```bash
just setup-hooks
```

Pre-commit formats (oxfmt) and lints (oxlint) staged files and type-checks
the repo; commit messages are checked by commitlint (Conventional Commits,
100/200/200). Tests run on push only if you opt in: `export
TS_PROJECTS_PREPUSH_TESTS=1`.

## Documentation

Full documentation lives in [`docs/`](./docs/docs.md) — plain
GitHub-Flavored Markdown, no generated site:

- [About](./docs/about/index.md) — philosophy, feature list, and [design decisions](./docs/about/design-decisions.md) ([ADRs](./docs/adr/README.md))
- [Architecture](./docs/about/architecture.md) — the layers, how a request flows, how to add a feature
- [Tutorials](./docs/tutorials/index.md) — guided full-project-setup walkthrough
- [Tasks](./docs/tasks/index.md) — how-to guides (dependencies, type checking, CI/CD, debugging, contributing code)
- [Tools](./docs/tools/index.md) — what each tool does and why it was chosen (TypeScript, Vitest, Oxlint, pnpm, lefthook, GitHub Actions, VS Code, Justfiles, Makefiles, CLA Assistant)
- [Reference](./docs/reference/index.md) — CLI reference, configuration files, project structure, versioning
- [Contributing](./docs/contributing/index.md) — how to contribute, CLA process, Code of Conduct
- [GitHub Templates](./docs/github-templates.md) — issue/PR template guide
- [Documentation Guide](./docs/docs.md) — how this `docs/` tree itself is organized and validated

## Releases

Versions are bumped automatically by [release-please](https://github.com/googleapis/release-please) from Conventional Commit history; there is no hand-edited version file. When you merge a Release PR (titled `chore(release): publish v*`), release-please tags the commit as `vX.Y.Z`, which triggers the `publish.yml` workflow. That workflow runs a `verify` job (free of registry contact) that confirms the tag matches package.json and `.release-please-manifest.json`, then runs the full quality gate and build before queuing the `publish` job. Merging the Release PR cuts the release; publishing then requires a one-click approval of the `npm` environment deployment.

Publishing uses [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers) (OIDC) — no long-lived npm token is ever stored. Use `just release-status` to check for version drift (package.json, manifest, latest tag) and `just pack-check` to locally validate the packaged distribution. See [docs/RELEASE.md](./docs/RELEASE.md) for setup and release runbook details and [docs/PROJECT_SETUP.md](./docs/PROJECT_SETUP.md) for the post-init repository checklist.

## Contributing

Contributions are welcome — see [CONTRIBUTING.md](./.github/CONTRIBUTING.md)
for the workflow and [docs/contributing/index.md](./docs/contributing/index.md)
for the CLA process and Code of Conduct. Contributors are tracked
automatically in [CONTRIBUTORS.md](./CONTRIBUTORS.md).

## License

MIT — see [LICENSE](./LICENSE).
