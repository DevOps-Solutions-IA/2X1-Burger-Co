#!/usr/bin/env bash
# Seed the *historical* baseline with code and Prisma Client from that exact
# artifact, never with a newer checkout's schema. Test-database only.
set -Eeuo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
RECORD="${1:?Usage: seed-canary-compatible.sh <record> <canary.env>}"
ENV_FILE="${2:?Usage: seed-canary-compatible.sh <record> <canary.env>}"
[[ -f "$RECORD" && -f "$ENV_FILE" ]] || { echo 'Canary seed input missing' >&2; exit 1; }
COMMIT="$(node -p "require(process.argv[1]).manifest.gitCommit" "$RECORD")"
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || { echo 'Invalid canary artifact commit' >&2; exit 2; }
git -C "$ROOT_DIR" cat-file -e "${COMMIT}^{commit}" || {
  echo 'Canary artifact commit is not in the audited checkout history' >&2
  exit 2
}
DB_NAME="$(sed -n 's/^CANARY_POSTGRES_DB=//p' "$ENV_FILE" | tail -n 1)"
[[ "$DB_NAME" =~ ^[a-z][a-z0-9_]*_test$ ]] || {
  echo 'Refusing to seed a non-test database' >&2
  exit 2
}
# The reference release uses only these local source files. Refuse to silently
# compile an unknown transitive source, which might behave differently.
SOURCE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/2x1-canary-seed.XXXXXX")"
chmod 700 "$SOURCE_DIR"
cleanup() { rm -rf -- "$SOURCE_DIR"; }
trap cleanup EXIT
for file in seed.ts beverage-catalog.ts; do
  git -C "$ROOT_DIR" show "$COMMIT:prisma/$file" >"$SOURCE_DIR/$file"
done
python3 - "$SOURCE_DIR" <<'PY_CHECK'
import pathlib, re, sys
source = pathlib.Path(sys.argv[1])
allowed = {"seed.ts": {"./beverage-catalog"}, "beverage-catalog.ts": set()}
for filename, expected in allowed.items():
    text = (source / filename).read_text(encoding="utf8")
    found = set(re.findall(r"\bfrom\s+['\"](\.[^'\"]+)['\"]", text))
    if found != expected:
        raise SystemExit(f"Unexpected local import in historical canary seed: {filename}")
PY_CHECK
pnpm --dir "$ROOT_DIR/apps/api" exec esbuild "$SOURCE_DIR/seed.ts" \
  --bundle --platform=node --format=cjs --target=node22 \
  --external:@prisma/client --external:bcryptjs \
  --outfile="$SOURCE_DIR/historical-seed.cjs" > /dev/null
chmod 400 "$SOURCE_DIR/historical-seed.cjs"
# Compose pins the canary-migrate image to the immutable artifact digest.
# Its bundled Prisma Client was generated from the SAME historical schema.
# Synthetic test credentials are passed only via the pre-existing canary env.
docker compose --env-file "$ENV_FILE" -f "$ROOT_DIR/infra/release/docker-compose.canary.yml" \
  run --rm --no-deps \
  -v "$SOURCE_DIR/historical-seed.cjs:/app/historical-seed.cjs:ro" \
  -e SEED_ALLOW_LIVE_DATABASE=false \
  canary-migrate node /app/historical-seed.cjs
