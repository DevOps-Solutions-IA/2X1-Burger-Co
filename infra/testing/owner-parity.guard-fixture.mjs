// Pure test helper: never imports application code or connects to external services.
import { createHash } from 'node:crypto';
import { posix } from 'node:path';

const exceptions = new Map([
  ['apps/api/src/delivery/delivery-location.service.spec.ts', 'GOOGLE_BUDGET_REGRESSION_TEST'],
  ['apps/api/src/delivery/delivery.module.ts', 'GOOGLE_BUDGET_GUARD'],
  ['apps/api/src/delivery/providers/google-geocoding.provider.spec.ts', 'GOOGLE_BUDGET_REGRESSION_TEST'],
  ['apps/api/src/delivery/providers/google-geocoding.provider.ts', 'GOOGLE_BUDGET_GUARD'],
  ["apps/api/src/delivery/delivery-location.service.ts", "DELIVERY_PRECISION_AND_RIDER_HISTORY"],
  ["apps/api/src/delivery/providers/delivery-external-data.service.ts", "DELIVERY_PRECISION_AND_RIDER_HISTORY"],
  ["apps/api/src/delivery/providers/openrouteservice-geocoding.provider.spec.ts", "DELIVERY_REGRESSION_TEST"],
  ["apps/api/src/delivery/providers/openrouteservice-geocoding.provider.ts", "DELIVERY_PRECISION_AND_RIDER_HISTORY"],
  ["apps/web/src/app/(app)/pos/page.tsx", "DELIVERY_PRECISION_AND_RIDER_HISTORY"],
  ["apps/web/src/app/(delivery)/delivery/page.tsx", "DELIVERY_PRECISION_AND_RIDER_HISTORY"],
  ["apps/web/src/features/delivery/useDeliveryWorkspace.ts", "DELIVERY_PRECISION_AND_RIDER_HISTORY"],
  ["apps/web/src/features/pos/PosDeliveryPanel.tsx", "DELIVERY_PRECISION_AND_RIDER_HISTORY"],
  ["apps/web/src/features/pos/pos.types.ts", "DELIVERY_PRECISION_AND_RIDER_HISTORY"],
  ["apps/web/tests/delivery-workspace.test.mjs", "DELIVERY_REGRESSION_TEST"],
  ['.github/workflows/ci.yml', 'CI_COVERAGE_AND_RETENTION'],
  ['apps/api/src/modules/cash-register/cash-register.service.ts', 'ATOMIC_CASH_CLOSURE_AND_WRITE_FENCE'],
  ['apps/api/src/modules/orders/orders.service.ts', 'ATOMIC_AUDIT_KDS_AND_CASH_FENCE'],
  ['apps/api/src/modules/sales/sales.service.ts', 'CASH_SESSION_WRITE_FENCE'],
  ['apps/api/src/modules/orders/orders.kds-preparation.spec.ts', 'KDS_BLOCKED_BASELINE_REGRESSION'],
  ['apps/api/src/modules/settings/settings.service.ts', 'ATOMIC_AUDIT'],
  ['apps/api/src/modules/settings/settings.service.spec.ts', 'REGRESSION_TEST'],
  ['apps/api/src/modules/reports/cash-close-report.renderer.ts', 'CASH_REPORT_OWNER_PARITY'],
  ['apps/api/src/modules/reports/cash-close-report.renderer.spec.ts', 'REGRESSION_TEST'],
  ['apps/api/src/modules/reports/reports.service.ts', 'ATOMIC_CLOSURE_AND_CALENDAR_SCOPE'],
  ['apps/web/src/app/(app)/cash/page.tsx', 'CASH_INPUT_CARET'],
  ['apps/web/src/features/cash/cash-format.ts', 'CASH_INPUT_CARET'],
  ['apps/web/src/features/cash/cash-format.test.mjs', 'REGRESSION_TEST'],
  ['apps/web/src/features/kitchen/kitchen-display.ts', 'KDS_BLOCKED_BASELINE_DISPLAY'],
  ['apps/web/src/features/kitchen/kitchen-queue.ts', 'KDS_BLOCKED_BASELINE_SCHEMA'],
  ['apps/web/tests/kitchen-display.test.mjs', 'KDS_BLOCKED_BASELINE_REGRESSION'],
  ['apps/web/tests/kitchen-queue.test.mjs', 'KDS_BLOCKED_BASELINE_REGRESSION'],
  ['tests/e2e/ephemeral/kitchen-tv-served.spec.ts', 'E2E_OBSERVED_SOURCE_IDENTITY'],
  ['tests/e2e/ephemeral/pos-global-adjustment.spec.ts', 'E2E_OBSERVED_SOURCE_IDENTITY'],
  ['tests/e2e/ephemeral/pos-receipt-recovery-printer.spec.ts', 'E2E_OBSERVED_SOURCE_IDENTITY'],
  ['tests/e2e/fixtures/pdf-observer.ts', 'BINARY_PDF_LENGTH_REGRESSION'],
]);

const supplements = new Map([
  ['apps/api/scripts/reconcile-google-budget.ts', 'GOOGLE_BUDGET_GUARD'],
  ['apps/api/src/delivery/providers/google-routes.provider.ts', 'GOOGLE_BUDGET_GUARD'],
  ['apps/api/src/delivery/providers/provider-http.ts', 'GOOGLE_BUDGET_GUARD'],
  ['apps/api/src/delivery/providers/google-budget-architecture.spec.ts', 'GOOGLE_BUDGET_REGRESSION_TEST'],
  ['apps/api/src/delivery/providers/google-budget-reconciliation.spec.ts', 'GOOGLE_BUDGET_REGRESSION_TEST'],
  ['apps/api/src/delivery/providers/google-budget-reconciliation.ts', 'GOOGLE_BUDGET_GUARD'],
  ['apps/api/src/delivery/providers/google-budget-wiring.spec.ts', 'GOOGLE_BUDGET_REGRESSION_TEST'],
  ['apps/api/src/delivery/providers/google-request-budget.integration.spec.ts', 'GOOGLE_BUDGET_REGRESSION_TEST'],
  ['apps/api/src/delivery/providers/google-request-budget.service.ts', 'GOOGLE_BUDGET_GUARD'],
  ['apps/api/src/delivery/providers/google-request-budget.spec.ts', 'GOOGLE_BUDGET_REGRESSION_TEST'],
  ['apps/api/src/delivery/providers/google-request-policy.spec.ts', 'GOOGLE_BUDGET_REGRESSION_TEST'],
  ['apps/api/src/delivery/providers/google-request-policy.ts', 'GOOGLE_BUDGET_GUARD'],
  ['apps/api/src/delivery/providers/provider-http.google-budget.spec.ts', 'GOOGLE_BUDGET_REGRESSION_TEST'],
  ['docs/runbooks/google-maps-monthly-budget.md', 'GOOGLE_BUDGET_RUNBOOK'],
  ['apps/api/src/delivery/delivery-location.provider-selection.spec.ts', 'DELIVERY_REGRESSION_TEST'],
  ['apps/web/src/features/pos/delivery-quote-input.ts', 'DELIVERY_CONTRACT_AND_RIDER_HISTORY'],
  ['apps/web/tests/pos-delivery-quote-input.test.mjs', 'DELIVERY_REGRESSION_TEST'],
  ['apps/web/tests/pos-no-manual-coordinates.test.mjs', 'DELIVERY_REGRESSION_TEST'],
  ["apps/api/src/delivery/delivery-pricing/delivery-pricing.service.ts", "DELIVERY_CONTRACT_AND_RIDER_HISTORY"],
  ["apps/api/src/delivery/dto/delivery-location.dto.ts", "DELIVERY_CONTRACT_AND_RIDER_HISTORY"],
  ["apps/api/src/modules/orders/dto/create-order-ticket.dto.ts", "DELIVERY_CONTRACT_AND_RIDER_HISTORY"],
  ["apps/api/src/modules/orders/dto/update-order-ticket.dto.ts", "DELIVERY_CONTRACT_AND_RIDER_HISTORY"],
  ["apps/api/src/modules/orders/orders.module.ts", "DELIVERY_CONTRACT_AND_RIDER_HISTORY"],
  ["apps/api/src/delivery/delivery-location.ors.spec.ts", "DELIVERY_REGRESSION_TEST"],
  ["apps/api/src/delivery/delivery-pricing/delivery-pricing.schedule.ts", "DELIVERY_CONTRACT_AND_RIDER_HISTORY"],
  ["apps/api/src/delivery/delivery-pricing/delivery-pricing.server-schedule.spec.ts", "DELIVERY_REGRESSION_TEST"],
  ["apps/api/src/delivery/delivery-pricing/delivery-quote-fence.spec.ts", "DELIVERY_REGRESSION_TEST"],
  ["apps/api/src/delivery/delivery-pricing/delivery-quote-fence.ts", "DELIVERY_CONTRACT_AND_RIDER_HISTORY"],
  ["apps/api/src/delivery/providers/delivery-location-candidate.spec.ts", "DELIVERY_REGRESSION_TEST"],
  ["apps/api/src/delivery/providers/delivery-location-candidate.ts", "DELIVERY_CONTRACT_AND_RIDER_HISTORY"],
  ["apps/api/src/delivery/providers/delivery-selected-location.spec.ts", "DELIVERY_REGRESSION_TEST"],
  ["apps/api/src/delivery/providers/ors-geocoding-precision.spec.ts", "DELIVERY_REGRESSION_TEST"],
  ["apps/api/src/delivery/providers/ors-geocoding-precision.ts", "DELIVERY_CONTRACT_AND_RIDER_HISTORY"],
  ["apps/api/src/modules/orders/delivery-rider-history.controller.spec.ts", "DELIVERY_REGRESSION_TEST"],
  ["apps/api/src/modules/orders/delivery-rider-history.controller.ts", "DELIVERY_CONTRACT_AND_RIDER_HISTORY"],
  ["apps/api/src/modules/orders/delivery-rider-history.dto.ts", "DELIVERY_CONTRACT_AND_RIDER_HISTORY"],
  ["apps/api/src/modules/orders/delivery-rider-history.service.spec.ts", "DELIVERY_REGRESSION_TEST"],
  ["apps/api/src/modules/orders/delivery-rider-history.service.ts", "DELIVERY_CONTRACT_AND_RIDER_HISTORY"],
  ["apps/api/src/modules/orders/orders.delivery-subtotal-parity.spec.ts", "DELIVERY_REGRESSION_TEST"],
  ["apps/web/src/features/delivery/DeliveryHistoryPanel.tsx", "DELIVERY_CONTRACT_AND_RIDER_HISTORY"],
  ["apps/web/src/features/delivery/delivery-history.ts", "DELIVERY_CONTRACT_AND_RIDER_HISTORY"],
  ["apps/web/src/features/delivery/useDeliveryHistory.ts", "DELIVERY_CONTRACT_AND_RIDER_HISTORY"],
  ['package.json', 'SECURITY_DEPENDENCY_RECONCILIATION'],
  ['apps/api/package.json', 'SECURITY_DEPENDENCY_RECONCILIATION'],
  ['apps/web/package.json', 'SECURITY_DEPENDENCY_RECONCILIATION'],
  ['pnpm-lock.yaml', 'SECURITY_DEPENDENCY_RECONCILIATION'],
  ['apps/api/src/modules/auth/auth.refresh-concurrency.integration.spec.ts', 'AUTH_TEST_COMMENT'],
  ['apps/api/src/modules/orders/orders.waiter-sync-audit.spec.ts', 'REGRESSION_TEST'],
  ['apps/api/src/modules/reports/cash-close-report.renderer.owner-parity.spec.ts', 'REGRESSION_TEST'],
  ['apps/api/src/modules/orders/orders.kds-blocked-baseline.spec.ts', 'REGRESSION_TEST'],
  ['apps/api/src/modules/sales/sales.conversion-baseline.spec.ts', 'REGRESSION_TEST'],
  ['apps/api/src/modules/cash-register/cash-register.close-atomicity.spec.ts', 'REGRESSION_TEST'],
  ['apps/api/src/modules/cash-register/cash-register.close-atomicity.integration.spec.ts', 'REGRESSION_TEST'],
  ['apps/api/src/modules/reports/reports.period-reconciliation.spec.ts', 'REGRESSION_TEST'],
  ['tests/e2e/fixtures/run-source-identity.test.ts', 'E2E_SOURCE_IDENTITY_REGRESSION'],
  ['tests/e2e/fixtures/pdfkit-content.ts', 'BINARY_PDF_LENGTH_REGRESSION'],
  ['tests/e2e/fixtures/pdfkit-content.test.ts', 'BINARY_PDF_LENGTH_REGRESSION'],
  ['infra/testing/run-ephemeral-e2e.sh', 'E2E_SOURCE_IDENTITY_AND_EVIDENCE'],
  ['docs/runbooks/ci-artifact-retention.md', 'CI_RETENTION_RECOVERY_RUNBOOK'],
  ['apps/api/src/modules/expenses/expenses.service.ts', 'ATOMIC_EXPENSE_AND_CASH_FENCE'],
  ['apps/api/src/modules/purchases/purchases.service.ts', 'CASH_SESSION_WRITE_FENCE'],
  ['apps/api/src/modules/health/health.service.spec.ts', 'HISTORICAL_MIGRATION_FRONTIER_TEST'],
  ['apps/api/src/modules/health/migration-identity.spec.ts', 'HISTORICAL_MIGRATION_FRONTIER_TEST'],
  ['apps/api/src/modules/health/migration-identity-forward-bridge.spec.ts', 'HISTORICAL_MIGRATION_FRONTIER_TEST'],
  ['apps/api/src/common/utils/cash-session-lock.util.ts', 'CANONICAL_CASH_SESSION_WRITE_FENCE'],
  ['apps/api/src/common/utils/cash-session-lock.util.spec.ts', 'REGRESSION_TEST'],
  ['apps/api/src/modules/cash-register/cash-register.manual-movement-close-race.integration.spec.ts', 'PORTABLE_GUARDED_RACE_FIXTURE'],
  ['apps/api/src/modules/expenses/expenses.cash-session-fence.spec.ts', 'REGRESSION_TEST'],
  ['apps/api/src/modules/purchases/purchases.cash-session-fence.spec.ts', 'REGRESSION_TEST'],
  ['apps/api/src/modules/sales/sales.cash-session-fence.spec.ts', 'REGRESSION_TEST'],
  ['apps/api/src/modules/orders/orders.reopen-cash-fence.spec.ts', 'REGRESSION_TEST'],
  ['infra/docker/Dockerfile.api', 'CONTAINER_OS_SECURITY_PATCH'],
  ['infra/docker/Dockerfile.web', 'CONTAINER_OS_SECURITY_PATCH'],
  ['infra/release/container-base-security.test.mjs', 'CONTAINER_OS_SECURITY_PATCH'],
]);

// Explicit exact-path policy, never globs. Counts follow the reviewed list, not observed drift.
export const reviewPolicy = Object.freeze({
  exceptions: Object.freeze(Object.fromEntries(exceptions)),
  supplements: Object.freeze(Object.fromEntries(supplements)),
});

function requireFixture(condition) {
  if (!condition) throw new Error('OWNER_PARITY_FIXTURE_INVALID');
}

function fields(record, names) {
  requireFixture(record !== null && typeof record === 'object' && !Array.isArray(record));
  requireFixture(Object.keys(record).sort().join(',') === [...names].sort().join(','));
}

function entry(record, hashField, review = false) {
  fields(record, review ? ['path', 'classification', 'reason', hashField] : ['path', hashField]);
  const path = record.path;
  requireFixture(typeof path === 'string' && path.length > 0 && path !== '.');
  requireFixture(!posix.isAbsolute(path) && posix.normalize(path) === path && !path.startsWith('../'));
  requireFixture(!/[*?\[\]{}\\\x00-\x1f:]/.test(path));
  requireFixture(typeof record[hashField] === 'string' && /^[a-f0-9]{64}$/.test(record[hashField]));
  if (review) {
    requireFixture(typeof record.reason === 'string' && record.reason.trim().length >= 16 && record.reason.length <= 600);
    requireFixture(!/\/home\/|\/Users\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(record.reason));
  }
}

function validateFixture(fixture) {
  fields(fixture, ['schemaVersion', 'baseline', 'files', 'exceptions', 'supplements']);
  requireFixture(fixture.schemaVersion === 1 && fixture.baseline === 'owner-source-snapshot-20261108');
  requireFixture(Array.isArray(fixture.files) && fixture.files.length === 176);
  const ownerPaths = new Set();
  for (const record of fixture.files) {
    entry(record, 'sha256');
    requireFixture(!ownerPaths.has(record.path));
    ownerPaths.add(record.path);
  }
  for (const [group, policy, hashField] of [
    ['exceptions', exceptions, 'reviewedSha256'], ['supplements', supplements, 'sha256'],
  ]) {
    requireFixture(Array.isArray(fixture[group]) && fixture[group].length === policy.size);
    const seen = new Set();
    for (const record of fixture[group]) {
      entry(record, hashField, true);
      requireFixture(policy.get(record.path) === record.classification && !seen.has(record.path));
      requireFixture(ownerPaths.has(record.path) === (group === 'exceptions'));
      seen.add(record.path);
    }
  }
}

export function inspectParity(fixture, read) {
  validateFixture(fixture);
  const result = { checkedOwner: 0, exact: 0, reviewed: 0, supplemental: 0, failures: [] };
  const reviewedHashes = new Map(fixture.exceptions.map(record => [record.path, record.reviewedSha256]));
  const digest = path => {
    try {
      return createHash('sha256').update(read(path)).digest('hex');
    } catch {
      // Never propagate filesystem errors containing absolute paths or source data.
      result.failures.push({ path, code: 'MISSING_OR_UNREADABLE' });
      return null;
    }
  };
  for (const { path, sha256 } of fixture.files) {
    result.checkedOwner++;
    const actual = digest(path);
    if (actual === null) continue;
    if (actual === sha256) result.exact++;
    else if (actual === reviewedHashes.get(path)) result.reviewed++;
    else result.failures.push({ path, code: 'HASH_MISMATCH' });
  }
  for (const { path, sha256 } of fixture.supplements) {
    const actual = digest(path);
    if (actual === null) continue;
    if (actual === sha256) result.supplemental++;
    else result.failures.push({ path, code: 'HASH_MISMATCH' });
  }
  return result;
}
