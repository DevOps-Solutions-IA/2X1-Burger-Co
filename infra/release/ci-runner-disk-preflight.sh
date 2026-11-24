#!/usr/bin/env bash
# Bounded, audited disk preparation only on disposable GitHub-hosted Linux runners.
# No user/server hosts, production resources, project data or secret files are touched.
set -Eeuo pipefail

mode="${1:-prepare}"
case "$mode" in prepare|reclaim-cache) ;; *) echo "CI_DISK_INVALID_MODE" >&2; exit 80 ;; esac
if [[ "${GITHUB_ACTIONS:-}" != true || "${RUNNER_ENVIRONMENT:-}" != github-hosted ||
      "${RUNNER_OS:-}" != Linux || "$(id -un)" != runner ||
      "${GITHUB_WORKSPACE:-}" != /home/runner/work/* ||
      ! -e "${GITHUB_WORKSPACE:-}/.git" ||
      -z "${RUNNER_TEMP:-}" || ! -d "${RUNNER_TEMP:-}" ]]; then
  echo "CI_DISK_HOST_GUARD: refuse non-hosted, non-checkout or non-isolated runner" >&2
  exit 81
fi

docker_root="$(docker info --format '{{.DockerRootDir}}')"
if [[ ! -d "$docker_root" ]]; then
  echo "CI_DISK_DOCKER_ROOT_INVALID" >&2
  exit 82
fi
echo "CI runner disk before $mode"
df -h "$docker_root" "$RUNNER_TEMP"
df -i "$docker_root"
docker system df

if [[ "$mode" == prepare ]]; then
  # GitHub-hosted Ubuntu includes unused mobile / .NET / Haskell / Swift SDKs.
  # Fixed absolute directories only; never expand a glob or derive a deletion path.
  obsolete=(
    /usr/local/lib/android
    /usr/share/dotnet
    /usr/share/swift
    /usr/local/share/powershell
    /usr/local/.ghcup
    /opt/ghc
    /opt/hostedtoolcache/CodeQL
  )
  for item in "${obsolete[@]}"; do
    if [[ -L "$item" ]]; then
      echo "CI_DISK_UNEXPECTED_SYMLINK: $item" >&2
      exit 83
    fi
    if [[ -d "$item" ]]; then
      echo "Reclaiming unused hosted SDK: $item"
      sudo rm -rf -- "$item"
    fi
  done
fi

# All jobs have fresh isolated Docker daemons; retain tagged release images.
# This also frees duplicate no-cache build intermediates between two builds.
docker builder prune --all --force
docker image prune --force

available_kib="$(df -Pk "$docker_root" | awk 'END {print $4}')"
[[ "$available_kib" =~ ^[0-9]+$ ]] || { echo 'CI_DISK_DF_INVALID' >&2; exit 84; }
# Standard ubuntu-24.04 GitHub-hosted runners have 14 GiB of SSD in total:
# a 20-GiB free-space precondition is impossible even after complete cleanup.
# Preserve a non-zero hard failure gate sized for each distinct build phase.
# The first image pair requires more workspace; the second phase retains both
# tagged candidates and reclaims only unreferenced BuildKit cache.
case "$mode" in
  prepare) minimum_kib=$(( 6 * 1024 * 1024 )) ;;
  reclaim-cache) minimum_kib=$(( 3 * 1024 * 1024 )) ;;
esac
if (( available_kib < minimum_kib )); then
  echo "CI_DISK_INSUFFICIENT: ${available_kib} KiB free, ${minimum_kib} KiB required" >&2
  exit 85
fi

echo "CI runner disk after $mode: ${available_kib} KiB available"
df -h "$docker_root"
df -i "$docker_root"
