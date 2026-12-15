#!/usr/bin/env bash
# Read-only disk admission for the isolated, explicitly authorized Cocina runner.
# Never call hosted cleanup, prune, sudo, or remove any files here.
set -Eeuo pipefail
mode="${1:-prepare}"
case "$mode" in prepare|reclaim-cache) ;; *) echo CI_DEDICATED_INVALID_MODE >&2; exit 80 ;; esac
if [[ "${GITHUB_ACTIONS:-}" != true || "${RUNNER_ENVIRONMENT:-}" != self-hosted ||
      "${RUNNER_OS:-}" != Linux ||
      "$(id -un)" != cocina-ci || "${GITHUB_REPOSITORY:-}" != DevOps-Solutions-IA/2X1-Burger-Co ||
      "${GITHUB_EVENT_NAME:-}" != workflow_dispatch || "${GITHUB_REF:-}" != refs/heads/main ||
      ! "${F45_SOURCE_SHA:-}" =~ ^[a-f0-9]{40}$ || "${GITHUB_SHA:-}" != "$F45_SOURCE_SHA" ||
      "${GITHUB_WORKSPACE:-}" != /home/cocina-ci/runner/_work/2X1-Burger-Co/2X1-Burger-Co ||
      "${RUNNER_TEMP:-}" != /home/cocina-ci/runner/_work/_temp ]]; then
  echo CI_DEDICATED_SCOPE_REFUSED >&2; exit 81
fi
# Explicitly admitted runner names; each requires its own isolated host/storage.
case "${RUNNER_NAME:-}" in
  2X1-Cocina-Build-WSL|2X1-Cocina-Build-WSL-E2E|2X1-Cocina-Build-WSL-Recovery) ;;
  *) echo CI_DEDICATED_SCOPE_REFUSED >&2; exit 81 ;;
esac
test "$(git -C "$GITHUB_WORKSPACE" rev-parse HEAD)" = "$F45_SOURCE_SHA"
docker info --format '{{json .SecurityOptions}}' | grep -q 'name=rootless'
docker_root="$(docker info --format '{{.DockerRootDir}}')"
test "$docker_root" = /home/cocina-ci/.local/share/docker
test -d "$docker_root"; test -d "$RUNNER_TEMP"
# The dedicated runner has a large volume. Require ample capacity without any
# destructive cleanup. Both reproducible builds and their records are retained.
minimum_kib=$(( 20 * 1024 * 1024 ))
for dir in "$docker_root" "$RUNNER_TEMP"; do
  available_kib="$(df -Pk "$dir" | awk 'END {print $4}')"
  [[ "$available_kib" =~ ^[0-9]+$ ]]
  if (( available_kib < minimum_kib )); then
    echo "CI_DEDICATED_DISK_INSUFFICIENT: $dir: $available_kib KiB" >&2; exit 85
  fi
done
df -h "$docker_root" "$RUNNER_TEMP"
df -i "$docker_root" "$RUNNER_TEMP"
echo "CI_DEDICATED_READ_ONLY_DISK_PASS: $mode"
