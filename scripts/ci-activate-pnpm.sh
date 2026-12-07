#!/usr/bin/env bash
# Extract and activate a single self-contained standalone pnpm binary under
# ~/pnpm-bin on Linux, macOS, and Windows.
#
# Caching only the standalone executable avoids symlinks and Windows directory
# junctions (which break under Git for Windows tar.exe), drops the stale v11
# bootstrap binary, and cuts the cached archive size in half.
#
# Usage:
#   bash scripts/ci-activate-pnpm.sh extract <version>
#   bash scripts/ci-activate-pnpm.sh activate
set -euo pipefail

mode="${1:-activate}"
bin_dir="${HOME}/pnpm-bin"
pnpm_home="${HOME}/pnpm-home"

if [ "${RUNNER_OS:-}" = "Windows" ]; then
  bin_name="pnpm.exe"
else
  bin_name="pnpm"
fi

case "${mode}" in
  extract)
    expected_version="${2:?usage: $0 extract <version>}"
    rm -rf "${bin_dir}"
    mkdir -p "${bin_dir}"

    # Find the self-contained executable (>1 MiB) whose own compiled version
    # matches expected_version. Run from a neutral directory with
    # manage-package-manager-versions disabled so a v11 binary never delegates
    # to v10 via package.json's packageManager field.
    found=""
    tmp_probe="$(mktemp -d)"
    trap 'rm -rf "${tmp_probe}"' EXIT

    while IFS= read -r -d '' candidate; do
      ver="$(
        cd "${tmp_probe}" \
          && npm_config_manage_package_manager_versions=false \
             "${candidate}" --version 2>/dev/null \
          | tr -d '\r\n' || true
      )"
      if [ "${ver}" = "${expected_version}" ]; then
        found="${candidate}"
        break
      fi
    done < <(find "${HOME}/setup-pnpm" -type f -size +1000k \( -name 'pnpm' -o -iname 'pnpm.exe' \) -print0)

    if [ -z "${found}" ]; then
      echo "error: standalone pnpm ${expected_version} binary not found under ${HOME}/setup-pnpm" >&2
      find "${HOME}/setup-pnpm" -maxdepth 6 \( -name 'pnpm*' -o -iname 'pnpm*.exe' \) >&2 || true
      exit 1
    fi

    cp "${found}" "${bin_dir}/${bin_name}"
    chmod 755 "${bin_dir}/${bin_name}"
    actual="$(
      cd "${tmp_probe}" \
        && npm_config_manage_package_manager_versions=false \
           "${bin_dir}/${bin_name}" --version | tr -d '\r\n'
    )"
    if [ "${actual}" != "${expected_version}" ]; then
      echo "error: extracted pnpm binary reported '${actual}', expected '${expected_version}'" >&2
      exit 1
    fi
    echo "INFO: extracted standalone pnpm ${actual} to ${bin_dir}/${bin_name}"
    ;;

  activate)
    if [ ! -f "${bin_dir}/${bin_name}" ]; then
      echo "error: cached pnpm binary not found at ${bin_dir}/${bin_name}" >&2
      exit 1
    fi
    mkdir -p "${pnpm_home}"
    if [ "${RUNNER_OS:-}" = "Windows" ] && command -v cygpath >/dev/null 2>&1; then
      pnpm_home_native="$(cygpath -w "${pnpm_home}")"
      bin_dir_native="$(cygpath -w "${bin_dir}")"
      echo "PNPM_HOME=${pnpm_home_native}" >> "${GITHUB_ENV}"
      printf '%s\n' "${bin_dir_native}" >> "${GITHUB_PATH}"
    else
      echo "PNPM_HOME=${pnpm_home}" >> "${GITHUB_ENV}"
      printf '%s\n' "${bin_dir}" >> "${GITHUB_PATH}"
    fi
    ;;

  *)
    echo "usage: $0 {extract <version>|activate}" >&2
    exit 2
    ;;
esac
