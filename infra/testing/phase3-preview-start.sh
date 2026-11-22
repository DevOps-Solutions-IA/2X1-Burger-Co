#!/usr/bin/env bash
set -euo pipefail
root=/home/wundah/inventario-phase3-isolated-20261122
runtime="$root/.phase3-preview-runtime"
mkdir -p "$runtime"
chmod 700 "$runtime"
file="$runtime/preview.env"
if test ! -e "$file"; then
  access=$(openssl rand -hex 40)
  refresh=$(openssl rand -hex 40)
  dbpass=$(openssl rand -hex 24)
  others=$(openssl rand -hex 20)
  demo_admin_password=$(openssl rand -hex 20)
  cat > "$file" <<EOF
NODE_ENV=development
PORT=4304
DATABASE_URL=postgresql://phase3_preview:$dbpass@127.0.0.1:55496/phase3_ui_preview_test?schema=public
CORS_ORIGIN=http://127.0.0.1:3304,http://localhost:3304
APP_URL=http://127.0.0.1:3304
PUBLIC_PAYMENTS_BASE_URL=http://127.0.0.1:3304
COOKIE_SECURE=false
JWT_ACCESS_SECRET=$access
JWT_REFRESH_SECRET=$refresh
ADMIN_EMAIL=demo.fase3@localhost.test
ADMIN_PASSWORD=$demo_admin_password
CASHIER_PASSWORD=$others
INVENTORY_PASSWORD=$others
WAITER_PASSWORD=$others
DELIVERY_PASSWORD=$others
POSTGRES_DB=phase3_ui_preview_test
POSTGRES_USER=phase3_preview
POSTGRES_PASSWORD=$dbpass
WHATSAPP_INTERNAL_ENABLED=false
WHATSAPP_MODE=disabled
WHATSAPP_PROVIDER=none
WHATSAPP_QR_ENABLED=false
WHATSAPP_QR_ALLOW_REAL_SEND=false
WHATSAPP_QR_ALLOW_RECEIVE=false
WHATSAPP_QR_RECONNECT_ENABLED=false
SOFIA_AUTO_REPLY_ENABLED=false
SOFIA_AUTO_SAFE_ENABLED=false
SOFIA_PRODUCTION_ENABLED=false
SOFIA_AI_MODE=disabled
DEEPSEEK_ENABLED=false
DELIVERY_EXTERNAL_PROVIDERS_ENABLED=false
DELIVERY_EXTERNAL_SMOKE_ENABLED=false
PHASE5_PAYMENT_ORCHESTRATION_ENABLED=false
NOTIFICATION_OUTBOX_WORKER_ENABLED=false
PAYMENT_WEBHOOK_RECOVERY_WORKER_ENABLED=false
EOF
  chmod 600 "$file"
  echo PHASE3_ENV_CREATED
fi
set -a
source "$file"
set +a
if [[ "$DATABASE_URL" != *"127.0.0.1:55496/phase3_ui_preview_test"* ]]; then
  echo WRONG_PREVIEW_DB; exit 20
fi
name=2x1-phase3-ui-preview-pg-20261122
if docker ps -a --format '{{.Names}}' | grep -qx "$name"; then
  echo EXISTING_PHASE3_DB
else
  for port in 3304 4304 55496; do
    if ss -lnt | grep -q ":$port "; then
      echo "PORT_IN_USE_$port";exit 18
    fi
  done
  docker run -d --rm --name "$name" --tmpfs /var/lib/postgresql/data:rw,size=900m \
    -p 127.0.0.1:55496:5432 -e POSTGRES_USER="$POSTGRES_USER" \
    -e POSTGRES_PASSWORD="$POSTGRES_PASSWORD" -e POSTGRES_DB="$POSTGRES_DB" \
    postgres:16-alpine >/dev/null
  echo PHASE3_PG_CREATED
fi
for i in $(seq 1 30); do
  if docker exec "$name" pg_isready -U phase3_preview -d phase3_ui_preview_test >/dev/null 2>&1; then
    echo PHASE3_PG_READY
    exit 0
  fi
  sleep 1
done
echo PHASE3_PG_NOT_READY
exit 31
