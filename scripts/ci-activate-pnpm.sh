#!/usr/bin/env bash
# Activate a restored standalone pnpm cache under ~/setup-pnpm on Linux, macOS, and Windows.
set -euo pipefail

# Match pnpm/action-setup's PNPM_HOME layout per OS:
# - Windows: ~/setup-pnpm/node_modules/@pnpm/exe
# - Linux/macOS: ~/setup-pnpm/node_modules/.bin
if [ "${RUNNER_OS:-}" = "Windows" ]; then
  if [ -d "${HOME}/setup-pnpm/node_modules/@pnpm/exe" ]; then
    pnpm_home="${HOME}/setup-pnpm/node_modules/@pnpm/exe"
  elif [ -d "${HOME}/setup-pnpm/node_modules/.bin" ]; then
    pnpm_home="${HOME}/setup-pnpm/node_modules/.bin"
  else
    echo "error: cached pnpm directory not found under ${HOME}/setup-pnpm" >&2
    exit 1
  fi
else
  if [ -d "${HOME}/setup-pnpm/node_modules/.bin" ]; then
    pnpm_home="${HOME}/setup-pnpm/node_modules/.bin"
  elif [ -d "${HOME}/setup-pnpm/node_modules/@pnpm/exe" ]; then
    pnpm_home="${HOME}/setup-pnpm/node_modules/@pnpm/exe"
  else
    echo "error: cached pnpm directory not found under ${HOME}/setup-pnpm" >&2
    exit 1
  fi
fi

# pnpm/action-setup v6 installs pnpm v11 then self-updates to the pinned v10
# shim under ${pnpm_home}/bin. Add only the active bin directory to GITHUB_PATH
# so the stale v11 shim in ${pnpm_home} can never shadow the pinned version.
if [ -d "${pnpm_home}/bin" ] && {
  [ -x "${pnpm_home}/bin/pnpm" ] \
    || [ -f "${pnpm_home}/bin/pnpm.CMD" ] \
    || [ -f "${pnpm_home}/bin/pnpm.cmd" ] \
    || [ -f "${pnpm_home}/bin/pnpm.exe" ]
}; then
  pnpm_bin="${pnpm_home}/bin"
else
  pnpm_bin="${pnpm_home}"
fi

if [ "${RUNNER_OS:-}" = "Windows" ] && command -v cygpath >/dev/null 2>&1; then
  pnpm_home_native="$(cygpath -w "${pnpm_home}")"
  pnpm_bin_native="$(cygpath -w "${pnpm_bin}")"
  echo "PNPM_HOME=${pnpm_home_native}" >> "${GITHUB_ENV}"
  printf '%s\n' "${pnpm_bin_native}" >> "${GITHUB_PATH}"
else
  echo "PNPM_HOME=${pnpm_home}" >> "${GITHUB_ENV}"
  printf '%s\n' "${pnpm_bin}" >> "${GITHUB_PATH}"
fi
