#!/usr/bin/env bash
# Seed only an isolated canary test database with the historical release's own
# schema, Prisma client and seed source. Never substitute the current seed for
# an older baseline or mutate tracked application/catalog source files.
set -Eeuo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
RECORD="${1:?Usage: seed-versioned-canary.sh <artifact-record.json>}"
[[ -s "$RECORD" ]] || { echo "Canary artifact record is missing" >&2; exit 2; }
[[ -n "${DATABASE_URL:-}" ]] || { echo "Canary test database URL is required" >&2; exit 2; }
node -e '
  const u = new URL(process.env.DATABASE_URL);
  if (u.protocol !== "postgresql:" && u.protocol !== "postgres:") process.exit(2);
  const db = decodeURIComponent(u.pathname.slice(1));
  if (!db.endsWith("_test") || !db.startsWith("inventory_fastfood_system_canary")) process.exit(2);
' || { echo "Refusing to seed a non-canary, non-test database" >&2; exit 2; }

SOURCE_SHA="$(node -p "require(process.argv[1]).manifest.gitCommit" "$RECORD")"
[[ "$SOURCE_SHA" =~ ^[a-f0-9]{40}$ ]] || { echo "Invalid canary source revision" >&2; exit 2; }
git -C "$ROOT_DIR" cat-file -e "${SOURCE_SHA}^{commit}" || {
  echo "Referenced canary source commit is unavailable" >&2; exit 2;
}

# Preserve the tracked schema and seed byte-for-byte. A temporary folder under
# prisma/ resolves the existing pnpm workspace dependencies without downloads.
SEED_DIR="$(mktemp -d "$ROOT_DIR/prisma/.canary-historical-seed.XXXXXXXX")"
chmod 700 "$SEED_DIR"
GENERATE_STARTED=0
restore_current_client() {
  local original_status="$?"
  trap - EXIT
  if [[ "$GENERATE_STARTED" == 1 ]]; then
    if ! PRISMA_GENERATE_SKIP_AUTOINSTALL=1 pnpm --dir "$ROOT_DIR" exec prisma generate --schema "$ROOT_DIR/prisma/schema.prisma" >&2; then
      echo "Unable to restore candidate Prisma client after historical seed" >&2
      original_status=1
    fi
  fi
  rm -rf "$SEED_DIR"
  exit "$original_status"
}
trap restore_current_client EXIT

for file in schema.prisma seed.ts beverage-catalog.ts; do
  git -C "$ROOT_DIR" show "${SOURCE_SHA}:prisma/$file" >"$SEED_DIR/$file"
  test -s "$SEED_DIR/$file"
done
# This explicitly replaces the generated client for the duration of the
# historical seed. Restoration runs on success and failure, including failed
# generation, so the candidate stage always starts with its own client.
GENERATE_STARTED=1
PRISMA_GENERATE_SKIP_AUTOINSTALL=1 pnpm --dir "$ROOT_DIR" exec prisma generate --schema "$SEED_DIR/schema.prisma"
pnpm --dir "$ROOT_DIR/apps/api" exec tsx "$SEED_DIR/seed.ts"
echo "Canary historical seed completed with version-matched Prisma schema"
