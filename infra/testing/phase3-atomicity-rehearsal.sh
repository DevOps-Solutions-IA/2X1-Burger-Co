#!/usr/bin/env bash
# Standalone database for Phase 3 cash close, order/KDS and inventory atomicity.
set -euo pipefail
umask 077
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$(cd "$SCRIPT_DIR/../.." && pwd)"
[[ "$(git branch --show-current)" == "integration/preprod-unified-20261122" ]] || exit 2
container="phase3-atomicity-$PPID"
password="$(openssl rand -hex 24)"
cleanup() { docker rm -f "$container" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker run --rm -d --name "$container" \
  -e POSTGRES_USER=phase3_ci -e POSTGRES_PASSWORD="$password" \
  -e POSTGRES_DB=pos_global_adjustment_phase3_ops_test \
  -p 127.0.0.1::5432 postgres:16-alpine >/dev/null
port="$(docker port "$container" 5432/tcp | head -1 | awk -F: '{print $NF}')"
export DATABASE_URL="postgresql://phase3_ci:$password@127.0.0.1:$port/pos_global_adjustment_phase3_ops_test?schema=public"
export TEST_DATABASE_URL="$DATABASE_URL"
export NODE_ENV=test
export JWT_ACCESS_SECRET=phase3-concurrency-synthetic-access-only
export JWT_REFRESH_SECRET=phase3-concurrency-synthetic-refresh-only
export ADMIN_PASSWORD=phase3-isolated-test-only
export SOFIA_PRODUCTION_ENABLED=false
export SOFIA_AUTO_REPLY_ENABLED=false
export SOFIA_AI_MODE=disabled
export WHATSAPP_INTERNAL_ENABLED=false
export WHATSAPP_QR_ENABLED=false
export WHATSAPP_QR_ALLOW_REAL_SEND=false
for i in $(seq 1 45); do
  if docker exec "$container" pg_isready -U phase3_ci -d pos_global_adjustment_phase3_ops_test >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "$container" pg_isready -U phase3_ci -d pos_global_adjustment_phase3_ops_test >/dev/null
pnpm exec prisma migrate deploy --schema prisma/schema.prisma >/dev/null
echo 'PHASE3_ATOMICITY_MIGRATIONS_42_PASS'
pnpm --dir apps/api exec jest \
  src/modules/cash-register/cash-register.close-atomicity.integration.spec.ts \
  src/modules/cash-register/cash-register.manual-movement-close-race.integration.spec.ts \
  src/modules/orders/orders.kitchen-rounds.integration.spec.ts \
  --runInBand --detectOpenHandles
echo 'PHASE3_ATOMICITY_REGRESSION_PASS'
