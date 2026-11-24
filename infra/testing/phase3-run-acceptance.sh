#!/usr/bin/env bash
set -euo pipefail
cd /home/wundah/inventario-phase3-isolated-20261122
set -a
source .phase3-preview-runtime/preview.env
set +a
export DATABASE_URL="${DATABASE_URL/phase3_ui_preview_test/phase3_acceptance_test}"
export TEST_DATABASE_URL="$DATABASE_URL"
export NODE_ENV=test
if [[ "$DATABASE_URL" != *'127.0.0.1:55496/phase3_acceptance_test'* ]]; then
  echo "REFUSE: only acceptance clone is writable during tests"
  exit 35
fi
cd apps/api
pnpm exec jest --config ./jest.config.ts src/modules/inventory/phase3-fresh-catalog.integration.spec.ts --runInBand --no-cache --verbose
