# P16 — Adopt template-press-rs

**References**

- **Trunk:** [PROJECTS.md](../PROJECTS.md)
- **Predecessor:** [P01](P01-switch-press-verify-to-template-press-v5-0-0.md), [P07](P07-template-press-fork-guard-and-bootstrap-skill.md)
- **Siblings:** P13 in `py-launch-blueprint` and P17 in `rs-launch-blueprint`

Run every active use of `template-press` on the Rust release, `6.0.2`, and correct every install instruction for it.

`template-press-rs` is the Rust port of `template-press`. It ships to PyPI under
the same package name and keeps the `press` command. Version 6.0.2 is the first
usable release: the 6.0.0 release failed and no registry has it.

### Scope

- Move every active `template-press==5.0.0` pin (tests, `press-verify.yml`, `Justfile`, `scripts/guard.sh`, docs, and the `new-ts-project` skill) to `6.0.2`, keeping the `uvx` route.
- Point current install links at `smorinlabs/template-press-rs`.
- Handle Linux ARM64, which has no prebuilt 6.0.2 package.

### Out of scope

- Historical records in `projects/`, `docs/port/`, `CHANGELOG.md`, and accepted ADRs.
- Publishing a Linux ARM64 package (belongs to `template-press-rs`).

### Comparison result (2026-12-31, commit `8507769`, macOS ARM64)

**Does 6.0.2 give the same `press verify` and `press rebrand` results as 5.0.0 on this repository?** Yes.

- **`press verify`, clean tree:** identical output and exit code 0.
- **`press rebrand`, same answers file:** identical child trees (same Git tree hash). Only `completed_at` in `press/press-receipt.toml` differs.
- **`press verify`, planted leaks:** same exit code in all 8 cases. Six gave the same findings. In the other two (`ts-projects_unknown` in a file, and a file name containing `ts-projects-odd_ts_projectsx`), 6.0.2 reported everything 5.0.0 did plus an extra "extends app_name" finding.
- **`press verify` time through `uvx`, three warm runs:** 8.7–10.5s with 5.0.0 and 1.4–1.5s with 6.0.2.
- **`press-verify` CI job:** 12s with 6.0.2 (first run on PR #137; the `press verify` step took 1s), against 24–43s with 5.0.0 (four recent full runs; the step took 14–27s).

### Decisions

- **Extend `keep_names`:** `"smorinlabs/template-press"` does not protect `smorinlabs/template-press-rs`. Without its own entry, both versions rewrite the new link to the child's owner, and `press verify` still passes.
- **Ignore other global versions:** `just press-verify` uses a `press` on `PATH` only when it reports `press 6.0.2`. Before, an installed 5.x would have been used silently.
- **Linux ARM64:** `just press-verify` fails there with the `cargo install` command, and the `pre-push` job skips with a message when `press` is absent, so pushes are not blocked. CI still runs the check.

### Tests & Tasks

- [x] [P16-TS01] Update the version assertions in `tests/press-config.test.ts`, `tests/press-acceptance.test.ts`, `tests/bootstrap-skill.test.ts`, and `tests/guard.test.ts`, and add tests for engine selection, Linux ARM64, and the kept `template-press-rs` name.
- [x] [P16-T01] Compare `press verify` and `press rebrand` between 5.0.0 and 6.0.2.
- [x] [P16-T02] Update the pin in `.github/workflows/press-verify.yml`, `Justfile`, and `scripts/guard.sh`, and handle Linux ARM64 in `Justfile` and `lefthook.yml`.
- [x] [P16-T03] Update `README.md`, `docs/`, and `.claude/skills/new-ts-project/`, and add `smorinlabs/template-press-rs` to `keep_names`.
- [x] [P16-T04] Pass `press-verify` and `bootstrap-acceptance` in CI (PR #137) and record the `press-verify` job time against the 24–37s baseline.
