#!/usr/bin/env bash
# Outer Loop pre-push test + typecheck gate (ADR 0019).
# Default ON (TS_PROJECTS_PREPUSH_TESTS:-1). Fast-skips strictly unpinned
# docs-only pushes and branch deletions via git pre-push stdin ref tuples.
# Escape hatches (both keep the other pre-push jobs active):
#   TS_PROJECTS_PREPUSH_TESTS=0 git push
#   LEFTHOOK_EXCLUDE=test git push

set -euo pipefail

ZERO_OID_RE='^0+$'
HEX_OID_RE='^[0-9a-fA-F]{40,64}$'

if [ "${TS_PROJECTS_PREPUSH_TESTS:-1}" != "1" ]; then
  echo "pre-push tests skipped (TS_PROJECTS_PREPUSH_TESTS=${TS_PROJECTS_PREPUSH_TESTS:-0}; gitleaks-range and the other pre-push jobs remain active)"
  exit 0
fi

default_remote_base() {
  local base
  base="$(git symbolic-ref --quiet refs/remotes/origin/HEAD 2>/dev/null || true)"
  for candidate in "${base}" "refs/remotes/origin/main"; do
    [ -n "${candidate}" ] || continue
    if git rev-parse --verify --quiet "${candidate}^{commit}" >/dev/null 2>&1; then
      printf '%s\n' "${candidate}"
      return 0
    fi
  done
  return 0
}

# Strict Outer-Loop docs-only allowlist. Unlike CI's changes detector (where
# ci.yml:static always runs tests/repo-hygiene.test.ts separately), pre-push
# does not run repo-hygiene outside `just test`, so every README, LICENSE,
# contract snapshot, AI charter, governance file, and repo-hygiene-pinned doc
# is excluded here and triggers the full test + typecheck gate.
is_strict_prepush_docs_only() {
  local files="$1"
  [ -n "${files}" ] || return 0
  local f
  while IFS= read -r f; do
    [ -n "${f}" ] || continue
    case "${f}" in
      README.md|packages/core/README.md|LICENSE|AGENTS.md|CLAUDE.md|CONTRIBUTORS.md)
        return 1
        ;;
      docs/api/contract.snapshot.json|docs/skills/new-ts-project.md)
        return 1
        ;;
      docs/PROJECT_SETUP.md|docs/POST_INIT.md|docs/RELEASE.md|docs/docs.md)
        return 1
        ;;
      docs/about/*|docs/adr/*|docs/tools/github-actions.md|docs/tasks/using-ci-cd.md)
        return 1
        ;;
      docs/reference/versioning.md|docs/reference/project-structure.md|docs/tutorials/full-project-setup.md)
        return 1
        ;;
      assets/images/logos/*)
        return 1
        ;;
      docs/*|projects/*|.project-harness/*|PROJECTS.md|CHANGELOG.md|.github/CODE_OF_CONDUCT.md|assets/*)
        ;;
      *)
        return 1
        ;;
    esac
  done <<< "${files}"
  return 0
}

run_full_gate() {
  local reason="$1"
  echo "pre-push tests: running full non-live suite + typecheck (${reason})"
  # Strip repository-local git hook environment variables (GIT_DIR, GIT_WORK_TREE,
  # GIT_INDEX_FILE, etc.) before running tests so tests that spawn `git init` or
  # `git commit` in isolated temp dirs cannot inherit GIT_DIR and mutate the
  # caller's real repository or race with parallel pre-push jobs.
  local env_var
  while IFS= read -r env_var; do
    [ -n "${env_var}" ] || continue
    unset "${env_var}" || true
  done < <(git rev-parse --local-env-vars)
  unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY \
    GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_PREFIX GIT_SUPER_PREFIX \
    GIT_CONFIG_PARAMETERS GIT_CONFIG_COUNT
  # Enforce the non-live pre-push contract even if PRESS_ACCEPTANCE=1 is
  # exported in the caller's shell (docs/tools/lefthook.md).
  unset PRESS_ACCEPTANCE
  just test
  sh scripts/typecheck.sh
}

inspect_range() {
  local range="$1"
  local changed
  if ! changed="$(git diff --no-renames --name-only "${range}" 2>/dev/null)"; then
    return 1
  fi
  if [ -z "${changed}" ]; then
    return 0
  fi
  is_strict_prepush_docs_only "${changed}"
}

STDIN_REFS_SEEN=0
STDIN_NON_DELETE_SEEN=0
STDIN_NEEDS_FULL=0
STDIN_FULL_REASON=""

classify_prepush_stdin() {
  local default_base
  default_base="$(default_remote_base)"
  local local_ref local_oid _remote_ref remote_oid extra

  while IFS=' ' read -r local_ref local_oid _remote_ref remote_oid extra; do
    [ -z "${local_ref:-}" ] && continue
    if [ -n "${extra:-}" ] || [ -z "${remote_oid:-}" ]; then
      continue
    fi
    if [[ ! "${local_oid}" =~ ${HEX_OID_RE} ]] || [[ ! "${remote_oid}" =~ ${HEX_OID_RE} ]]; then
      continue
    fi
    STDIN_REFS_SEEN=$((STDIN_REFS_SEEN + 1))

    # Branch/tag deletion on remote: nothing new is being published.
    if [[ "${local_oid}" =~ ${ZERO_OID_RE} ]]; then
      continue
    fi
    STDIN_NON_DELETE_SEEN=$((STDIN_NON_DELETE_SEEN + 1))

    local range=""
    if [[ "${remote_oid}" =~ ${ZERO_OID_RE} ]]; then
      local mb=""
      if [ -n "${default_base}" ]; then
        mb="$(git merge-base "${default_base}" "${local_oid}" 2>/dev/null || true)"
      fi
      if [ -n "${mb}" ]; then
        range="${mb}..${local_oid}"
      else
        STDIN_NEEDS_FULL=1
        STDIN_FULL_REASON="new ref ${local_ref} without reachable remote-tracking base"
        return 0
      fi
    elif git cat-file -e "${remote_oid}^{commit}" 2>/dev/null; then
      local mb=""
      mb="$(git merge-base "${remote_oid}" "${local_oid}" 2>/dev/null || true)"
      if [ -n "${mb}" ]; then
        range="${remote_oid}..${local_oid}"
      else
        STDIN_NEEDS_FULL=1
        STDIN_FULL_REASON="ref ${local_ref} has no merge-base with ${remote_oid:0:7}"
        return 0
      fi
    else
      STDIN_NEEDS_FULL=1
      STDIN_FULL_REASON="remote commit ${remote_oid:0:7} unavailable locally"
      return 0
    fi

    if ! inspect_range "${range}"; then
      STDIN_NEEDS_FULL=1
      STDIN_FULL_REASON="non-docs change in ${local_ref} (${range})"
      return 0
    fi
  done
}

main() {
  if [ ! -t 0 ]; then
    classify_prepush_stdin
    if [ "${STDIN_REFS_SEEN}" -gt 0 ]; then
      if [ "${STDIN_NEEDS_FULL}" -eq 1 ]; then
        run_full_gate "${STDIN_FULL_REASON}"
        return 0
      fi
      if [ "${STDIN_NON_DELETE_SEEN}" -eq 0 ]; then
        echo "pre-push tests skipped (deleted ref(s) only)"
        return 0
      fi
      echo "pre-push tests skipped (strictly docs-only push or no new changes)"
      return 0
    fi
  fi

  # Manual invocation (no pre-push stdin): compare upstream or default base to HEAD.
  local base=""
  if base="$(git rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null)"; then
    :
  else
    base="$(default_remote_base)"
  fi

  if [ -z "${base}" ]; then
    run_full_gate "no upstream or remote-tracking base ref available"
    return 0
  fi

  local mb=""
  mb="$(git merge-base "${base}" HEAD 2>/dev/null || true)"
  if [ -z "${mb}" ]; then
    run_full_gate "no merge-base with ${base#refs/remotes/}"
    return 0
  fi

  if inspect_range "${mb}..HEAD"; then
    echo "pre-push tests skipped (strictly docs-only diff against ${base#refs/remotes/} or no new commits)"
    return 0
  fi

  run_full_gate "non-docs change in ${base#refs/remotes/}..HEAD"
}

main
