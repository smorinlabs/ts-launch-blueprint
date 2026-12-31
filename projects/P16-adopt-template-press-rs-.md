# P16 — Adopt template-press-rs

Switch press verify to the faster Rust template-press v6 once it is released

### Open questions

- Does 6.0.0 give the same `press verify` and `press rebrand` results as 5.0.0 on this repository?

### Notes

**Why:** `template-press-rs` is the Rust port of `template-press`. It ships to
PyPI under the same package name and keeps the `press` command. Its README
benchmark for `press verify` on this repository is 6.17s with Python 5.0.0 and
1.59s with the Rust version, about 3.9× faster.

**Blocked on:** the `template-press` 6.0.0 release. Its release PR,
[template-press-rs #24](https://github.com/smorinlabs/template-press-rs/pull/24),
was still open on 2026-12-30, and PyPI's latest version was 5.0.0. Start when
<https://pypi.org/project/template-press/> lists 6.0.0 or later.

**Current state (2026-12-30):** `template-press==5.0.0` is written out in each
place that uses it. `press-verify.yml` already runs on `ubuntu-slim` (PR #115),
where the job took 24–37s.

**Next steps, once unblocked:**

1. Run `press verify` with 5.0.0 and 6.0.0 on the same commit and compare the findings.
2. Update the tests that assert the version first: `tests/press-config.test.ts`,
   `tests/press-acceptance.test.ts`, `tests/bootstrap-skill.test.ts`, and `tests/guard.test.ts`.
3. Update the pin in `.github/workflows/press-verify.yml`, `Justfile`, and `scripts/guard.sh`.
4. Update `README.md`, `docs/tasks/setting-up-development.md`,
   `docs/about/design-decisions.md`, `docs/skills/new-ts-project.md`, and
   `.claude/skills/new-ts-project/` (`SKILL.md` and `README.md`).
5. Find anything missed with `git grep -n 'template-press==5.0.0'`. Leave the
   historical records in `projects/` and `docs/port/` unchanged.
6. Open the PR and compare the `press-verify` job time with the 24–37s baseline.

**Done when:** every active pin is 6.0.0 or later, and `press-verify` and
`bootstrap-acceptance` pass.

**Sibling entries:** P13 in `py-launch-blueprint` and P17 in `rs-launch-blueprint`.

<!-- Idea state. Minimal by convention.
     Promote with `project-refine P16` when ready. -->
