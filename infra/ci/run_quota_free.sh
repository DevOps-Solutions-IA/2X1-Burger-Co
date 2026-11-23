#!/usr/bin/env bash
# Repeatable one-command driver for the isolated, quota-free CI stages.
set -Eeuo pipefail
[[ $# -ge 1 && $# -le 2 ]] || {
  echo "Usage: $0 <clean-integration-checkout> [successful-quality-GitHub-run-id]" >&2
  exit 2
}
REPO="$(realpath "$1")"
QUALITY_RUN="${2:-}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TOOL="$ROOT/quota_free_ci.py"
SHA="$(git -C "$REPO" rev-parse HEAD)"
EVIDENCE="${HOME}/.local/share/2x1-ci-evidence/$SHA"
[[ "$SHA" =~ ^[a-f0-9]{40}$ ]] || exit 2

report() {
  python3 "$TOOL" --repo-path "$REPO" --phase report --expected-sha "$SHA" || true
}
trap report EXIT

passed() {
  local phase="$1"
  PHASE="$phase" EVIDENCE="$EVIDENCE" SHA="$SHA" python3 - <<'PY'
import json, os
from pathlib import Path
p = Path(os.environ["EVIDENCE"]) / (os.environ["PHASE"] + ".json")
if not p.is_file():
    raise SystemExit(1)
r = json.loads(p.read_text())
raise SystemExit(0 if r.get("sha") == os.environ["SHA"] and r.get("result") == "success" else 1)
PY
}

step() {
  local phase="$1"
  if passed "$phase"; then
    echo "[RESUME] $phase already passed for $SHA (preserving real evidence)"
  else
    echo "[RUN] $phase for $SHA"
    python3 "$TOOL" --repo-path "$REPO" --phase "$phase" --expected-sha "$SHA" "${@:2}"
  fi
}

step preflight
if [[ -n "$QUALITY_RUN" ]]; then
  [[ "$QUALITY_RUN" =~ ^[0-9]+$ ]] || { echo "Invalid quality run id" >&2; exit 2; }
  step quality-import --github-run-id "$QUALITY_RUN"
else
  passed quality-import || {
    echo "Quality import receipt absent; supply valid GitHub CI run id" >&2
    exit 3
  }
fi
step artifact
step e2e
step recovery
step canary

echo "ALL_QUOTA_FREE_GATES_PASSED_FOR_EXACT_SHA=$SHA"
