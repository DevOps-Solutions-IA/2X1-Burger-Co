import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const BASELINE = '7c123724047ccdc8c023d9c6b7a01940368b07c4';
const PUBLISHED = '216688b31998a28e02e78e85a046122d99ed2589';
const PREVIOUS_CANDIDATE = 'c3989a4667983a24cec45b2b14c570af849ee4b1';
const PREVIOUS_INTEGRATED = '053492d1a1500c5d27b0c61deafc3b3c2fd111a3';
const SUITE001_CANDIDATE = '8ac9c44d02a592bc2b56bc3588a897ad021a8d44';
const CALENDAR_CANDIDATE = '2fc64435c2740d95be74a2dabad18eefbc78cc53';
const PDF_CANDIDATE = '82ea004896adbeb62105b64e9932f516af880593';
const UNIFIED_CANDIDATE = '9c00b10d3d31996989bb40afdbc405ff272d27d6';
const A52_CANDIDATE = 'e312f81a2a4b2a373a7bef7090e1c56d224daaea';
const CANDIDATE = '9b1466349f249c983bba918b7827907ba6f51ae0';
const CASH_PREVIOUS_INTEGRATED = 'c72053c60cbfeae6c945060237c0046d9d325605';
const CASH_PREVIOUS_MANIFEST_SHA256 = '73212071f249a3854dda58eabb1fa7e511219ffcc50c1bec2d48a2fefd924ef0';
const A52_PREVIOUS_INTEGRATED = 'f675aabdbf533a6ac4c0e8cc78ee37d86c5f5f7e';
const A52_PREVIOUS_MANIFEST_SHA256 = '1c41e668051bc92278d7f8cf1029e4955e884fafed9ff3fc95ab53f8b7cfae89';
const UNIFIED_PREVIOUS_INTEGRATED = 'f0d14c760a3b5621daac3acadcd94d317b922651';
const UNIFIED_TEST_SOURCE = 'dc624de26900f94017d3d4d08630f2c5f6e14ce0';
const UNIFIED_HISTORY_SOURCE = 'aef2c8e6f740085264d4e7387a0f3a73c704b5a1';
const UNIFIED_PREVIOUS_MANIFEST_SHA256 = '56b736910ff0c277b9d295d6516b7e89ac13e0a9978c92f216547ce1df80b773';
const PDF_PREVIOUS_INTEGRATED = '2fd58a03c15ed4418c642ce050d448ed98574263';
const PDF_PREVIOUS_MANIFEST_SHA256 = '3b8bf303021761665af4a0c51ab50bbd0e190f5d2ab133d484318d9b4611a087';
const CLOSURE_PREVIOUS_INTEGRATED = '972a5f4dea8994d52c380a9a4c10956bf64d1bee';
const CLOSURE_PREVIOUS_MANIFEST_SHA256 = '8a70f2da7d0a08f56779a52f10964ec256342cdd43461c8e220026303b047a35';
const PREVIOUS_MANIFEST_SHA256 = '0ca1a2b298112a29bfbb58ba633e3ac1086094e7d32664a217faa7613968b70b';
const MANIFEST_SHA256 = 'ade0c6ed7e5a7ddf4fba89564bb483cc84e339a38e4de33848078d4caf7261e8';
const manifestUrl = new URL('./owner-parity.successor-review-20261130.json', import.meta.url);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function createSuccessorReview(root, readCurrent, manifestBytes = readFileSync(manifestUrl)) {
  assert.equal(sha256(manifestBytes), MANIFEST_SHA256, 'SUCCESSOR_REVIEW_MANIFEST_INVALID');
  const manifest = JSON.parse(manifestBytes);
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.reviewStatus, 'AUTHORIZED_SOURCE_INTEGRATION_ONLY');
  assert.equal(manifest.scope, 'F36_OWNER_PARITY_SOURCE_IDENTITY');
  assert.equal(manifest.deploymentAuthorization, false);
  assert.equal(manifest.historical, BASELINE);
  assert.equal(manifest.published, PUBLISHED);
  assert.equal(manifest.candidate, CANDIDATE);

  const git = (...args) => execFileSync('git', args, {
    cwd: root, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const gitFile = (commit, path) => git('show', `${commit}:${path}`);
  git('merge-base', '--is-ancestor', BASELINE, PUBLISHED);
  git('merge-base', '--is-ancestor', PUBLISHED, CANDIDATE);
  git('merge-base', '--is-ancestor', PREVIOUS_CANDIDATE, PREVIOUS_INTEGRATED);
  git('merge-base', '--is-ancestor', PREVIOUS_INTEGRATED, SUITE001_CANDIDATE);
  git('merge-base', '--is-ancestor', SUITE001_CANDIDATE, CLOSURE_PREVIOUS_INTEGRATED);
  git('merge-base', '--is-ancestor', CLOSURE_PREVIOUS_INTEGRATED, CALENDAR_CANDIDATE);
  git('merge-base', '--is-ancestor', CALENDAR_CANDIDATE, PDF_PREVIOUS_INTEGRATED);
  git('merge-base', '--is-ancestor', PDF_PREVIOUS_INTEGRATED, PDF_CANDIDATE);
  git('merge-base', '--is-ancestor', PDF_CANDIDATE, UNIFIED_PREVIOUS_INTEGRATED);
  git('merge-base', '--is-ancestor', UNIFIED_PREVIOUS_INTEGRATED, UNIFIED_TEST_SOURCE);
  git('merge-base', '--is-ancestor', UNIFIED_TEST_SOURCE, UNIFIED_CANDIDATE);
  git('merge-base', '--is-ancestor', UNIFIED_HISTORY_SOURCE, UNIFIED_CANDIDATE);
  git('merge-base', '--is-ancestor', UNIFIED_CANDIDATE, A52_PREVIOUS_INTEGRATED);
  git('merge-base', '--is-ancestor', A52_PREVIOUS_INTEGRATED, A52_CANDIDATE);
  git('merge-base', '--is-ancestor', A52_CANDIDATE, CASH_PREVIOUS_INTEGRATED);
  git('merge-base', '--is-ancestor', CASH_PREVIOUS_INTEGRATED, CANDIDATE);
  const amendment = manifest.suite001Amendment;
  assert.equal(amendment.previousCandidate, PREVIOUS_CANDIDATE);
  assert.equal(amendment.previousIntegratedCommit, PREVIOUS_INTEGRATED);
  assert.equal(amendment.previousManifestSha256, PREVIOUS_MANIFEST_SHA256);
  assert.equal(amendment.reviewedSourceCommit, SUITE001_CANDIDATE);
  const previousBytes = gitFile(PREVIOUS_INTEGRATED, 'infra/testing/owner-parity.successor-review-20261130.json');
  assert.equal(sha256(previousBytes), PREVIOUS_MANIFEST_SHA256, 'SUITE001_PREVIOUS_REVIEW_INVALID');
  const previous = JSON.parse(previousBytes);
  assert.deepEqual(manifest.parentChain, previous.parentChain);
  const closurePriorBytes = gitFile(CLOSURE_PREVIOUS_INTEGRATED, 'infra/testing/owner-parity.successor-review-20261130.json');
  assert.equal(sha256(closurePriorBytes), CLOSURE_PREVIOUS_MANIFEST_SHA256, 'CLOSURE_PREVIOUS_MANIFEST_INVALID');
  const closurePrior = JSON.parse(closurePriorBytes);
  assert.equal(closurePrior.candidate, SUITE001_CANDIDATE);
  assert.deepEqual(closurePrior.suite001Amendment, amendment);
  assert.deepEqual(closurePrior.parentChain, manifest.parentChain);
  assert.equal(closurePrior.integratedGuardSha256, previous.integratedGuardSha256);
  const posPath = 'apps/web/src/app/(app)/pos/page.tsx';
  const amendedPaths = [posPath, 'apps/web/tests/pos-route-context.test.mjs', 'tests/e2e/app.spec.ts'].sort();
  const actualPaths = git('diff', '--name-only', PREVIOUS_INTEGRATED, SUITE001_CANDIDATE).toString().trim().split('\n').sort();
  assert.deepEqual(actualPaths, amendedPaths, 'SUITE001_UNREVIEWED_COMMIT_SCOPE');
  assert.deepEqual(amendment.changedPaths.map(entry => entry.path).sort(), amendedPaths);
  assert.deepEqual(closurePrior.changes.filter(entry => entry.path !== posPath), previous.changes.filter(entry => entry.path !== posPath));
  for (const entry of amendment.changedPaths) {
    if (entry.previousSha256 === null) {
      assert.equal(git('ls-tree', '--name-only', PREVIOUS_INTEGRATED, '--', entry.path).toString(), '');
    } else {
      assert.equal(sha256(gitFile(PREVIOUS_INTEGRATED, entry.path)), entry.previousSha256, 'SUITE001_PREIMAGE_INVALID');
    }
    assert.equal(sha256(gitFile(SUITE001_CANDIDATE, entry.path)), entry.candidateSha256, 'SUITE001_CANDIDATE_INVALID');
    assert.equal(sha256(gitFile(CLOSURE_PREVIOUS_INTEGRATED, entry.path)), entry.candidateSha256, 'SUITE001_INTEGRATED_SOURCE_INVALID');
    if (entry.path !== 'tests/e2e/app.spec.ts') assert.equal(sha256(readCurrent(entry.path)), entry.candidateSha256, 'SUITE001_CURRENT_SOURCE_INVALID');
  }


  const calendar = manifest.closureCalendarAmendment;
  assert.equal(calendar.previousIntegratedCommit, CLOSURE_PREVIOUS_INTEGRATED);
  assert.equal(calendar.previousSourceCommit, SUITE001_CANDIDATE);
  assert.equal(calendar.previousManifestSha256, CLOSURE_PREVIOUS_MANIFEST_SHA256);
  assert.equal(calendar.previousGuardSha256, closurePrior.integratedGuardSha256);
  assert.equal(calendar.reviewedSourceCommit, CALENDAR_CANDIDATE);
  const calendarPaths = ['apps/api/src/modules/reports/reports.cash-session.integration.spec.ts',
    'apps/api/src/modules/reports/reports.service.ts', 'apps/web/src/app/(app)/reports/page.tsx', 'tests/e2e/app.spec.ts'].sort();
  assert.deepEqual(git('diff', '--name-only', CLOSURE_PREVIOUS_INTEGRATED, CALENDAR_CANDIDATE).toString().trim().split('\n').sort(), calendarPaths);
  assert.deepEqual(calendar.changedPaths.map(entry => entry.path).sort(), calendarPaths);
  for (const entry of calendar.changedPaths) {
    assert.equal(sha256(gitFile(CLOSURE_PREVIOUS_INTEGRATED, entry.path)), entry.previousSha256, 'CLOSURE_PREIMAGE_INVALID');
    assert.equal(sha256(gitFile(CALENDAR_CANDIDATE, entry.path)), entry.candidateSha256, 'CLOSURE_CANDIDATE_INVALID');
    assert.equal(sha256(gitFile(PDF_PREVIOUS_INTEGRATED, entry.path)), entry.candidateSha256, 'CLOSURE_INTEGRATED_SOURCE_INVALID');
    if (!['apps/web/src/app/(app)/reports/page.tsx', 'tests/e2e/app.spec.ts'].includes(entry.path)) assert.equal(sha256(readCurrent(entry.path)), entry.candidateSha256, 'CLOSURE_CURRENT_SOURCE_INVALID');
  }
  const pdfPriorBytes = gitFile(PDF_PREVIOUS_INTEGRATED, 'infra/testing/owner-parity.successor-review-20261130.json');
  assert.equal(sha256(pdfPriorBytes), PDF_PREVIOUS_MANIFEST_SHA256, 'PDF_PREVIOUS_MANIFEST_INVALID');
  const pdfPrior = JSON.parse(pdfPriorBytes);
  assert.deepEqual(pdfPrior.parentChain, manifest.parentChain);
  assert.deepEqual(pdfPrior.suite001Amendment, amendment);
  assert.deepEqual(pdfPrior.closureCalendarAmendment, calendar);
  assert.equal(pdfPrior.candidate, CALENDAR_CANDIDATE);
  assert.deepEqual(pdfPrior.changes.filter(entry => !calendarPaths.includes(entry.path)),
    closurePrior.changes.filter(entry => !calendarPaths.includes(entry.path)));
  assert.equal(closurePrior.changes.length, 36);
  assert.equal(pdfPrior.changes.length, 38);
  assert.equal(manifest.changes.length, 55);
  assert.equal(manifest.changes.find(entry => entry.path === posPath).afterSha256,
    closurePrior.changes.find(entry => entry.path === posPath).afterSha256);

  const pdf = manifest.reportPdfAmendment;
  assert.equal(pdf.previousIntegratedCommit, PDF_PREVIOUS_INTEGRATED);
  assert.equal(pdf.previousSourceCommit, CALENDAR_CANDIDATE);
  assert.equal(pdf.previousManifestSha256, PDF_PREVIOUS_MANIFEST_SHA256);
  assert.equal(pdf.previousGuardSha256, pdfPrior.integratedGuardSha256);
  assert.equal(pdf.reviewedSourceCommit, PDF_CANDIDATE);
  const pdfPaths = ['apps/web/src/app/(app)/reports/page.tsx', 'apps/web/src/lib/sale-receipt-preview.ts',
    'apps/web/tests/sale-receipt-preview.test.mjs', 'tests/e2e/app.spec.ts'].sort();
  assert.deepEqual(git('diff', '--name-only', PDF_PREVIOUS_INTEGRATED, PDF_CANDIDATE).toString().trim().split('\n').sort(), pdfPaths);
  assert.deepEqual(pdf.changedPaths.map(entry => entry.path).sort(), pdfPaths);
  for (const entry of pdf.changedPaths) {
    assert.equal(sha256(gitFile(PDF_PREVIOUS_INTEGRATED, entry.path)), entry.previousSha256, 'PDF_PREIMAGE_INVALID');
    assert.equal(sha256(gitFile(PDF_CANDIDATE, entry.path)), entry.candidateSha256, 'PDF_CANDIDATE_INVALID');
    assert.equal(sha256(gitFile(UNIFIED_PREVIOUS_INTEGRATED, entry.path)), entry.candidateSha256, 'PDF_INTEGRATED_SOURCE_INVALID');
    if (entry.path !== 'tests/e2e/app.spec.ts') assert.equal(sha256(readCurrent(entry.path)), entry.candidateSha256, 'PDF_CURRENT_SOURCE_INVALID');
  }
  const unifiedPriorBytes = gitFile(UNIFIED_PREVIOUS_INTEGRATED, 'infra/testing/owner-parity.successor-review-20261130.json');
  assert.equal(sha256(unifiedPriorBytes), UNIFIED_PREVIOUS_MANIFEST_SHA256, 'UNIFIED_PREVIOUS_MANIFEST_INVALID');
  const unifiedPrior = JSON.parse(unifiedPriorBytes);
  assert.deepEqual(unifiedPrior.parentChain, manifest.parentChain);
  assert.deepEqual(unifiedPrior.suite001Amendment, amendment);
  assert.deepEqual(unifiedPrior.closureCalendarAmendment, calendar);
  assert.deepEqual(unifiedPrior.reportPdfAmendment, pdf);
  assert.equal(unifiedPrior.candidate, PDF_CANDIDATE);
  assert.deepEqual(unifiedPrior.changes.filter(entry => !pdfPaths.includes(entry.path)),
    pdfPrior.changes.filter(entry => !pdfPaths.includes(entry.path)));

  const unified = manifest.unifiedHistoryAmendment;
  assert.equal(unified.previousIntegratedCommit, UNIFIED_PREVIOUS_INTEGRATED);
  assert.equal(unified.previousSourceCommit, PDF_CANDIDATE);
  assert.equal(unified.previousManifestSha256, UNIFIED_PREVIOUS_MANIFEST_SHA256);
  assert.equal(unified.previousGuardSha256, unifiedPrior.integratedGuardSha256);
  assert.equal(unified.testSourceCommit, UNIFIED_TEST_SOURCE);
  assert.equal(unified.historicalSourceCommit, UNIFIED_HISTORY_SOURCE);
  assert.equal(unified.reviewedSourceCommit, UNIFIED_CANDIDATE);
  assert.deepEqual(git('show', '-s', '--format=%P', UNIFIED_CANDIDATE).toString().trim().split(' '), [UNIFIED_TEST_SOURCE, UNIFIED_HISTORY_SOURCE]);
  const unifiedPaths = ["apps/api/src/modules/orders/orders.a51-delivery-receipt-idor.spec.ts", "apps/api/src/modules/orders/orders.a56-operational-alert-cross-module-rbac-bypass.spec.ts", "apps/api/src/modules/orders/orders.controller.ts", "apps/api/src/modules/orders/orders.service.ts", "apps/api/src/modules/whatsapp-channel/transactional-documents/README.md", "apps/api/src/modules/whatsapp-channel/transactional-documents/whatsapp-transactional-document.service.ts", "apps/api/src/modules/whatsapp-channel/transactional-documents/whatsapp-transactional-document.spec.ts", "infra/recovery/docker-compose.recovery.yml", "infra/recovery/restore-identity.mjs", "infra/recovery/restore-identity.test.mjs", "infra/recovery/restore-smoke.mjs", "infra/recovery/run-ephemeral-recovery-drill.sh", "tests/e2e/app.spec.ts"];
  assert.deepEqual(git('diff', '--name-only', UNIFIED_PREVIOUS_INTEGRATED, UNIFIED_CANDIDATE).toString().trim().split('\n').sort(), unifiedPaths);
  assert.deepEqual(unified.changedPaths.map(entry => entry.path).sort(), unifiedPaths);
  assert.deepEqual(git('diff', '--name-only', UNIFIED_PREVIOUS_INTEGRATED, UNIFIED_TEST_SOURCE).toString().trim().split('\n'), ['tests/e2e/app.spec.ts']);
  for (const entry of unified.changedPaths) {
    if (entry.previousSha256 === null) assert.equal(git('ls-tree', '--name-only', UNIFIED_PREVIOUS_INTEGRATED, '--', entry.path).toString(), '');
    else assert.equal(sha256(gitFile(UNIFIED_PREVIOUS_INTEGRATED, entry.path)), entry.previousSha256, 'UNIFIED_PREIMAGE_INVALID');
    const source = entry.path === 'tests/e2e/app.spec.ts' ? UNIFIED_TEST_SOURCE : UNIFIED_HISTORY_SOURCE;
    assert.equal(entry.sourceParent, source);
    assert.equal(sha256(gitFile(source, entry.path)), entry.candidateSha256, 'UNIFIED_PARENT_INVALID');
    assert.equal(sha256(gitFile(UNIFIED_CANDIDATE, entry.path)), entry.candidateSha256, 'UNIFIED_CANDIDATE_INVALID');
    assert.equal(sha256(readCurrent(entry.path)), entry.candidateSha256, 'UNIFIED_CURRENT_SOURCE_INVALID');
  }
  assert.equal(unifiedPrior.changes.length, 40);
  const a52PriorBytes = gitFile(A52_PREVIOUS_INTEGRATED, 'infra/testing/owner-parity.successor-review-20261130.json');
  assert.equal(sha256(a52PriorBytes), A52_PREVIOUS_MANIFEST_SHA256, 'A52_PREVIOUS_MANIFEST_INVALID');
  const a52Prior = JSON.parse(a52PriorBytes);
  assert.equal(a52Prior.candidate, UNIFIED_CANDIDATE);
  assert.deepEqual(a52Prior.parentChain, manifest.parentChain);
  for (const key of ['suite001Amendment', 'closureCalendarAmendment', 'reportPdfAmendment', 'unifiedHistoryAmendment']) {
    assert.deepEqual(a52Prior[key], manifest[key]);
  }
  assert.equal(a52Prior.changes.length, 41);
  assert.deepEqual(a52Prior.changes.filter(entry => !unifiedPaths.includes(entry.path)), unifiedPrior.changes.filter(entry => !unifiedPaths.includes(entry.path)));
  const a52 = manifest.a52Amendment;
  assert.equal(a52.previousIntegratedCommit, A52_PREVIOUS_INTEGRATED);
  assert.equal(a52.previousSourceCommit, UNIFIED_CANDIDATE);
  assert.equal(a52.previousManifestSha256, A52_PREVIOUS_MANIFEST_SHA256);
  assert.equal(a52.previousGuardSha256, a52Prior.integratedGuardSha256);
  assert.equal(a52.reviewedSourceCommit, A52_CANDIDATE);
  assert.equal(a52.historicalCommit, '4f03d797e33b73cc2a66e93921e18041df0d9529');
  const a52Paths = ["apps/api/src/delivery/delivery-pricing/delivery-pricing.a51-cross-field-ambiguity-bypass.spec.ts", "apps/api/src/delivery/delivery-pricing/delivery-pricing.engine.ts", "apps/api/src/delivery/delivery-pricing/delivery-pricing.spec.ts", "apps/api/src/delivery/providers/local-zone-match.ts"];
  assert.deepEqual(git('diff', '--name-only', A52_PREVIOUS_INTEGRATED, A52_CANDIDATE).toString().trim().split('\n').sort(), a52Paths);
  assert.deepEqual(a52.changedPaths.map(entry => entry.path).sort(), a52Paths);
  const cashPriorBytes = gitFile(CASH_PREVIOUS_INTEGRATED, 'infra/testing/owner-parity.successor-review-20261130.json');
  assert.equal(sha256(cashPriorBytes), CASH_PREVIOUS_MANIFEST_SHA256, 'CASH_PREVIOUS_MANIFEST_INVALID');
  const cashPrior = JSON.parse(cashPriorBytes);
  assert.equal(cashPrior.candidate, A52_CANDIDATE);
  assert.deepEqual(cashPrior.parentChain, manifest.parentChain);
  for (const key of ['suite001Amendment','closureCalendarAmendment','reportPdfAmendment','unifiedHistoryAmendment','a52Amendment']) {
    assert.deepEqual(cashPrior[key], manifest[key]);
  }
  assert.equal(cashPrior.changes.length, 45);
  assert.deepEqual(cashPrior.changes.filter(entry => !a52Paths.includes(entry.path)), a52Prior.changes);
  const cash = manifest.cashContextAmendment;
  assert.equal(cash.previousIntegratedCommit, CASH_PREVIOUS_INTEGRATED);
  assert.equal(cash.previousSourceCommit, A52_CANDIDATE);
  assert.equal(cash.previousManifestSha256, CASH_PREVIOUS_MANIFEST_SHA256);
  assert.equal(cash.previousGuardSha256, cashPrior.integratedGuardSha256);
  assert.equal(cash.reviewedSourceCommit, CANDIDATE);
  assert.equal(cash.historicalCommit, 'b39ce251e87a334333ebedfe21eaea382d2d5e5b');
  const cashPaths = ["apps/api/src/modules/cash-register/cash-reconciliation.bold.spec.ts", "apps/api/src/modules/cash-register/cash-reconciliation.service.ts", "apps/api/src/modules/cash-register/cash-register.adjustments.spec.ts", "apps/api/src/modules/cash-register/cash-register.close-atomicity.integration.spec.ts", "apps/api/src/modules/cash-register/cash-register.close-atomicity.spec.ts", "apps/api/src/modules/cash-register/cash-register.current.spec.ts", "apps/api/src/modules/cash-register/cash-register.manual-movement-close-race.integration.spec.ts", "apps/api/src/modules/cash-register/cash-register.mismatch.spec.ts", "apps/api/src/modules/cash-register/cash-register.service.ts", "apps/api/src/modules/cash-register/single-open-cash-session.ts"];
  assert.deepEqual(git('diff', '--name-only', CASH_PREVIOUS_INTEGRATED, CANDIDATE).toString().trim().split('\n').sort(), cashPaths);
  assert.deepEqual(cash.changedPaths.map(entry => entry.path).sort(), cashPaths);
  assert.deepEqual(manifest.changes.filter(entry => !cashPaths.includes(entry.path)), cashPrior.changes);
  for (const entry of cash.changedPaths) {
    if (entry.previousSha256 === null) assert.equal(git('ls-tree', '--name-only', CASH_PREVIOUS_INTEGRATED, '--', entry.path).toString(), '');
    else assert.equal(sha256(gitFile(CASH_PREVIOUS_INTEGRATED, entry.path)), entry.previousSha256, 'CASH_PREIMAGE_INVALID');
    assert.equal(sha256(gitFile(CANDIDATE, entry.path)), entry.candidateSha256, 'CASH_CANDIDATE_INVALID');
    assert.equal(sha256(readCurrent(entry.path)), entry.candidateSha256, 'CASH_CURRENT_SOURCE_INVALID');
  }

  for (const entry of a52.changedPaths) {
    if (entry.previousSha256 === null) assert.equal(git('ls-tree', '--name-only', A52_PREVIOUS_INTEGRATED, '--', entry.path).toString(), '');
    else assert.equal(sha256(gitFile(A52_PREVIOUS_INTEGRATED, entry.path)), entry.previousSha256, 'A52_PREIMAGE_INVALID');
    assert.equal(sha256(gitFile(A52_CANDIDATE, entry.path)), entry.candidateSha256, 'A52_CANDIDATE_INVALID');
    assert.equal(sha256(readCurrent(entry.path)), entry.candidateSha256, 'A52_CURRENT_SOURCE_INVALID');
  }


  for (const parent of manifest.parentChain) {
    assert.equal(sha256(gitFile(BASELINE, parent.path)), parent.sha256, 'SUCCESSOR_PARENT_HISTORY_INVALID');
    assert.equal(sha256(gitFile(PREVIOUS_CANDIDATE, parent.path)), parent.sha256, 'SUCCESSOR_PREVIOUS_PARENT_SOURCE_INVALID');
    const candidateParent = parent.path === 'infra/testing/owner-parity.test.mjs'
      ? unifiedPrior.integratedGuardSha256 : parent.sha256;
    assert.equal(sha256(gitFile(UNIFIED_CANDIDATE, parent.path)), candidateParent, 'SUCCESSOR_PARENT_SOURCE_INVALID');
    const a52CandidateParent = parent.path === 'infra/testing/owner-parity.test.mjs' ? a52Prior.integratedGuardSha256 : parent.sha256;
    assert.equal(sha256(gitFile(A52_CANDIDATE, parent.path)), a52CandidateParent, 'A52_PARENT_SOURCE_INVALID');
    const cashCandidateParent = parent.path === 'infra/testing/owner-parity.test.mjs' ? cashPrior.integratedGuardSha256 : parent.sha256;
    assert.equal(sha256(gitFile(CANDIDATE, parent.path)), cashCandidateParent, 'CASH_PARENT_SOURCE_INVALID');
    const expectedCurrent = parent.path === 'infra/testing/owner-parity.test.mjs'
      ? manifest.integratedGuardSha256 : parent.sha256;
    assert.equal(sha256(readCurrent(parent.path)), expectedCurrent, 'SUCCESSOR_PARENT_CURRENT_INVALID');
  }

  const entries = new Map();
  const historical = new Map();
  for (const entry of manifest.changes) {
    assert.ok(!entries.has(entry.path), 'SUCCESSOR_DUPLICATE_PATH');
    assert.equal(sha256(gitFile(CANDIDATE, entry.path)), entry.afterSha256, 'SUCCESSOR_CANDIDATE_INVALID');
    if (entry.status === 'M') {
      const source = gitFile(BASELINE, entry.path);
      assert.equal(sha256(source), entry.beforeSha256, 'SUCCESSOR_HISTORY_INVALID');
      assert.notEqual(entry.beforeSha256, entry.afterSha256);
      historical.set(entry.path, source);
    } else {
      assert.equal(entry.status, 'A');
      assert.equal(entry.beforeSha256, null);
      assert.equal(git('ls-tree', '--name-only', BASELINE, '--', entry.path).toString(), '');
    }
    entries.set(entry.path, entry.afterSha256);
  }

  function verifyPath(path, reader = readCurrent) {
    assert.ok(entries.has(path), 'SUCCESSOR_REVIEW_UNKNOWN_PATH');
    assert.equal(sha256(reader(path)), entries.get(path), `SUCCESSOR_REVIEW_SOURCE_INVALID: ${path}`);
  }

  function verifyAll() {
    for (const path of entries.keys()) verifyPath(path);
    return entries.size;
  }

  function readForHistoricalReplay(path) {
    if (!historical.has(path)) return readCurrent(path);
    verifyPath(path);
    return Buffer.from(historical.get(path));
  }

  return Object.freeze({
    paths: Object.freeze([...entries.keys()]),
    verifyPath,
    verifyAll,
    readForHistoricalReplay,
  });
}
