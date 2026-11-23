#!/usr/bin/env bash
# Isolated non-SOFIA WhatsApp operational intent and idempotency checks.
set -euo pipefail
umask 077
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$(cd "$SCRIPT_DIR/../.." && pwd)"
[[ "$(git branch --show-current)" == "integration/preprod-unified-20261122" ]] || exit 2
container="phase4-whatsapp-safety-$PPID"
password="$(openssl rand -hex 24)"
cleanup() { docker rm -f "$container" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker run --rm -d --name "$container" \
  -e POSTGRES_USER=phase4_ci -e POSTGRES_PASSWORD="$password" \
  -e POSTGRES_DB=pos_global_adjustment_phase4_whatsapp_test \
  -p 127.0.0.1::5432 postgres:16-alpine >/dev/null
port="$(docker port "$container" 5432/tcp | head -1 | awk -F: '{print $NF}')"
export DATABASE_URL="postgresql://phase4_ci:$password@127.0.0.1:$port/pos_global_adjustment_phase4_whatsapp_test?schema=public"
export TEST_DATABASE_URL="$DATABASE_URL"
export NODE_ENV=test
export JWT_ACCESS_SECRET=phase4-whatsapp-isolated-access-only
export JWT_REFRESH_SECRET=phase4-whatsapp-isolated-refresh-only
export ADMIN_PASSWORD=phase4-test-only
export SOFIA_PRODUCTION_ENABLED=false
export SOFIA_AUTO_REPLY_ENABLED=false
export SOFIA_AUTO_SAFE_ENABLED=false
export SOFIA_AI_MODE=disabled
export WHATSAPP_INTERNAL_ENABLED=false
export WHATSAPP_MODE=receive_only
export WHATSAPP_QR_ENABLED=false
export WHATSAPP_QR_ALLOW_REAL_SEND=false
export NOTIFICATION_OUTBOX_WORKER_ENABLED=false
for i in $(seq 1 45); do
  if docker exec "$container" pg_isready -U phase4_ci -d pos_global_adjustment_phase4_whatsapp_test >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "$container" pg_isready -U phase4_ci -d pos_global_adjustment_phase4_whatsapp_test >/dev/null
pnpm exec prisma migrate deploy --schema prisma/schema.prisma >/dev/null
echo "PHASE4_WHATSAPP_MIGRATIONS_42_PASS"
pnpm --dir apps/api exec jest \
  src/modules/orders/orders.customer-notifications.integration.spec.ts \
  src/modules/notifications/phase6-notification-pipeline.integration.spec.ts \
  --runInBand --detectOpenHandles
echo "PHASE4_WHATSAPP_NO_SEND_PIPELINE_PASS"
