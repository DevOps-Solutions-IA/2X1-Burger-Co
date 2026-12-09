#!/usr/bin/env bash
# Disposable Phase 3 acceptance on a clone of the approved 96-SKU development catalog.
# Never run against source development itself, main, production or an existing test DB.
set -euo pipefail
umask 077
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$(cd "$SCRIPT_DIR/../.." && pwd)"
[[ "$(git branch --show-current)" == "integration/preprod-unified-20261122" ]] || {
  echo 'REFUSE_WRONG_BRANCH'; exit 2;
}
source_container='2x1-local-integrated-postgres-1'
target_database='inventory_approved_operations_phase3_test'
container="phase3-catalog-operations-$PPID"
export PHASE3_APPROVED_CATALOG_REHEARSAL=true
source_snapshot="$(mktemp /tmp/2x1-phase3-approved-clone.XXXXXXXX.pgcustom)"
password="$(openssl rand -hex 24)"
cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
  rm -f "$source_snapshot"
}
trap cleanup EXIT
echo 'PHASE3_SOURCE_READ_ONLY_SNAPSHOT'
source_state="$(docker exec "$source_container" sh -lc 'psql -U "$POSTGRES_USER" -d inventory_local_kds_clean_test -Atc "SELECT (SELECT count(*) FROM products), (SELECT count(*) FROM ingredients), (SELECT count(*) FROM recipes), (SELECT count(*) FROM products WHERE \"isActive\");"')"
approved_state="$(node -e 'const m=require("./docs/catalogo/catalogo-3301-aprobado-20261128.json"); const keys=[m.products.map(x=>x.sku),m.ingredients.map(x=>x.code),m.recipes.map(x=>x.productSku)]; if(keys.some(keys=>keys.length===0||keys.length!==new Set(keys).size)) process.exit(2); console.log([m.products.length,m.ingredients.length,m.recipes.length,m.products.filter(x=>x.active).length].join("|"));')"
[[ "$source_state" == "$approved_state" ]] || {
  echo 'REFUSE_UNEXPECTED_APPROVED_CATALOG_BASELINE'; exit 2;
}
docker exec "$source_container" sh -lc \
  'exec pg_dump --format=custom --no-owner --no-acl -U "$POSTGRES_USER" -d inventory_local_kds_clean_test' \
  > "$source_snapshot"
[[ -s "$source_snapshot" ]] || exit 3
docker run --rm -d --name "$container" \
  -e POSTGRES_USER=phase3_ci -e POSTGRES_PASSWORD="$password" \
  -e POSTGRES_DB="$target_database" -p 127.0.0.1::5432 postgres:16-alpine >/dev/null
port="$(docker port "$container" 5432/tcp | head -1 | awk -F: '{print $NF}')"
for i in $(seq 1 45); do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U phase3_ci -d "$target_database" >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "$container" pg_isready -h 127.0.0.1 -U phase3_ci -d "$target_database" >/dev/null
docker exec -i "$container" pg_restore --no-owner --no-acl -U phase3_ci -d "$target_database" < "$source_snapshot"
export DATABASE_URL="postgresql://phase3_ci:$password@127.0.0.1:$port/$target_database?schema=public"
export TEST_DATABASE_URL="$DATABASE_URL"
export NODE_ENV=test
export JWT_ACCESS_SECRET=phase3-approved-clone-access-secret-only-for-tests
export JWT_REFRESH_SECRET=phase3-approved-clone-refresh-secret-only-for-tests
export ADMIN_PASSWORD=phase3-isolated-test-only
export WHATSAPP_INTERNAL_ENABLED=false
export WHATSAPP_QR_ENABLED=false
export WHATSAPP_QR_ALLOW_REAL_SEND=false
export SOFIA_PRODUCTION_ENABLED=false
export SOFIA_AUTO_REPLY_ENABLED=false
export SOFIA_AUTO_SAFE_ENABLED=false
export SOFIA_AI_MODE=disabled
echo 'PHASE3_APPROVED_CATALOG_CLONE_READY'
pnpm exec prisma migrate status --schema prisma/schema.prisma
pnpm --dir apps/api exec jest \
  src/modules/inventory/phase3-approved-catalog-operations.integration.spec.ts \
  --runInBand --detectOpenHandles
echo 'PHASE3_APPROVED_CATALOG_OPERATIONAL_SUITE_PASS'
