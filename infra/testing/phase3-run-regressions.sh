#!/usr/bin/env bash
set -euo pipefail
root=/home/wundah/inventario-phase3-isolated-20261122
cd "$root"
set -a;source .phase3-preview-runtime/preview.env;set +a
export DATABASE_URL="${DATABASE_URL/phase3_ui_preview_test/phase3_regression_test}"
export TEST_DATABASE_URL="$DATABASE_URL"
export NODE_ENV=test
[[ "$DATABASE_URL" == *'127.0.0.1:55496/phase3_regression_test'* ]] || { echo 'ONLY_ISOLATED_TEST_DB_ALLOWED'; exit 40; }
cd apps/api
pnpm exec jest --config ./jest.config.ts \
 src/modules/sales/sales.service.spec.ts \
 src/modules/sales/sales.cash-session-fence.spec.ts \
 src/modules/recipes/recipes.service.spec.ts \
 src/modules/recipes/recipes.archive-stock.spec.ts \
 src/modules/purchases/purchases.service.spec.ts \
 src/modules/purchases/purchases.cash-session-fence.spec.ts \
 src/modules/sofia/commercial/commercial-checkout.spec.ts \
 src/application/domain-contracts.spec.ts \
 --runInBand --no-cache --silent
