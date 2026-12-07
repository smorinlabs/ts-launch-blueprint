#!/usr/bin/env bash
# Activate a restored standalone pnpm cache under ~/setup-pnpm on Linux, macOS, and Windows.
set -euo pipefail

if [ -d "${HOME}/setup-pnpm/node_modules/@pnpm/exe" ]; then
  pnpm_home="${HOME}/setup-pnpm/node_modules/@pnpm/exe"
elif [ -d "${HOME}/setup-pnpm/node_modules/.bin" ]; then
  pnpm_home="${HOME}/setup-pnpm/node_modules/.bin"
else
  echo "error: cached pnpm directory not found under ${HOME}/setup-pnpm" >&2
  exit 1
fi

if [ "${RUNNER_OS:-}" = "Windows" ] && command -v cygpath >/dev/null 2>&1; then
  pnpm_home_native="$(cygpath -w "${pnpm_home}")"
  echo "PNPM_HOME=${pnpm_home_native}" >> "${GITHUB_ENV}"
  printf '%s\n%s\n' "${pnpm_home_native}\\bin" "${pnpm_home_native}" >> "${GITHUB_PATH}"
else
  echo "PNPM_HOME=${pnpm_home}" >> "${GITHUB_ENV}"
  printf '%s\n%s\n' "${pnpm_home}/bin" "${pnpm_home}" >> "${GITHUB_PATH}"
fi
