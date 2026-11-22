#!/usr/bin/env bash
set -euo pipefail
root=/home/wundah/inventario-phase3-isolated-20261122
cd "$root"
set -a;source .phase3-preview-runtime/preview.env;set +a
export DATABASE_URL="${DATABASE_URL/phase3_ui_preview_test/pos_global_adjustment_phase3_test}"
export TEST_DATABASE_URL="$DATABASE_URL"
export NODE_ENV=test
[[ "$DATABASE_URL" == *'127.0.0.1:55496/pos_global_adjustment_phase3_test'* ]] || { echo 'ONLY_SAFE_DEDICATED_TEST_DB';exit 42; }
cd apps/api
pnpm exec jest --config ./jest.config.ts \
  src/modules/orders/orders.kitchen-fries.integration.spec.ts \
  src/modules/orders/orders.global-adjustment.integration.spec.ts \
  --runInBand --no-cache --silent
