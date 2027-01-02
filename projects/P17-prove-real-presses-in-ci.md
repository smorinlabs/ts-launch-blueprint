# P17 — Prove real presses in CI

**References**

- **Trunk:** [PROJECTS.md](../PROJECTS.md)
- **Predecessor:** [P07](P07-template-press-fork-guard-and-bootstrap-skill.md), [P16](P16-adopt-template-press-rs.md)

`press verify` can pass on a template that `press rebrand` cannot press, or whose
new project fails its own tests. CI must catch both.

### Scope

- Press real copies with several shapes of names, then build and test each new project.
- Fix the template bugs this exposes.
- Make `bootstrap-acceptance` safe to use as a required check.

### Out of scope

- Fixes to `press` itself.
- Removing the press files from a new project (planned for template-press 8.0.0).

### Name sets

| Name set     | Shape                                                                      | State                                         |
| ------------ | -------------------------------------------------------------------------- | --------------------------------------------- |
| `same-shape` | `app_name` and `cli_name` differ only in the separator, as in the template | Full check in CI                              |
| `unrelated`  | No name can be derived from another, and none is a dictionary word         | Full check in CI                              |
| `one-word`   | Every name is the same word, the `new-ts-project` defaults for such a name | Not yet supported: needs template-press 7.1.0 |

### Findings (2027-01-01, commit `2c02edf`, template-press 7.0.0)

- **Environment variables:** with unrelated names, 10 tests failed. The CLI built its prefix from `cli_name`, but the written-out names follow `app_name`.
- **Spelling:** with names that are not dictionary words, `just all` failed in every new project, because `cspell.json` did not know them.
- **Removed folders still matter:** deleting `docs/port`, or adding a symlink under `projects/`, makes `press rebrand` exit with 2. The fast path in `press-verify.yml` skips such a change; `bootstrap-acceptance` does not.

### Tests & Tasks

- [x] [P17-TS01] Press with unrelated names and see the child's gates fail.
- [x] [P17-TS02] Test the skip decision, the final result, and that the workflow lists every name set.
- [x] [P17-T01] Write out the environment variable prefix instead of deriving it from the command name.
- [x] [P17-T02] Make the spelling check accept the project's own names.
- [x] [P17-T03] Run each name set in parallel and report one result that always exists.
- [ ] [P17-T04] Make `bootstrap-acceptance` a required check, once the owner agrees.
- [ ] [P17-T05] Move to template-press 7.1.0 and turn on `one-word`.
