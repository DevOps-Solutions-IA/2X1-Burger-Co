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
const CANDIDATE = '82ea004896adbeb62105b64e9932f516af880593';
const PDF_PREVIOUS_INTEGRATED = '2fd58a03c15ed4418c642ce050d448ed98574263';
const PDF_PREVIOUS_MANIFEST_SHA256 = '3b8bf303021761665af4a0c51ab50bbd0e190f5d2ab133d484318d9b4611a087';
const CLOSURE_PREVIOUS_INTEGRATED = '972a5f4dea8994d52c380a9a4c10956bf64d1bee';
const CLOSURE_PREVIOUS_MANIFEST_SHA256 = '8a70f2da7d0a08f56779a52f10964ec256342cdd43461c8e220026303b047a35';
const PREVIOUS_MANIFEST_SHA256 = '0ca1a2b298112a29bfbb58ba633e3ac1086094e7d32664a217faa7613968b70b';
const MANIFEST_SHA256 = '56b736910ff0c277b9d295d6516b7e89ac13e0a9978c92f216547ce1df80b773';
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
  git('merge-base', '--is-ancestor', PDF_PREVIOUS_INTEGRATED, CANDIDATE);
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
  assert.equal(manifest.changes.length, 40);
  assert.equal(manifest.changes.find(entry => entry.path === posPath).afterSha256,
    closurePrior.changes.find(entry => entry.path === posPath).afterSha256);

  const pdf = manifest.reportPdfAmendment;
  assert.equal(pdf.previousIntegratedCommit, PDF_PREVIOUS_INTEGRATED);
  assert.equal(pdf.previousSourceCommit, CALENDAR_CANDIDATE);
  assert.equal(pdf.previousManifestSha256, PDF_PREVIOUS_MANIFEST_SHA256);
  assert.equal(pdf.previousGuardSha256, pdfPrior.integratedGuardSha256);
  assert.equal(pdf.reviewedSourceCommit, CANDIDATE);
  const pdfPaths = ['apps/web/src/app/(app)/reports/page.tsx', 'apps/web/src/lib/sale-receipt-preview.ts',
    'apps/web/tests/sale-receipt-preview.test.mjs', 'tests/e2e/app.spec.ts'].sort();
  assert.deepEqual(git('diff', '--name-only', PDF_PREVIOUS_INTEGRATED, CANDIDATE).toString().trim().split('\n').sort(), pdfPaths);
  assert.deepEqual(pdf.changedPaths.map(entry => entry.path).sort(), pdfPaths);
  for (const entry of pdf.changedPaths) {
    assert.equal(sha256(gitFile(PDF_PREVIOUS_INTEGRATED, entry.path)), entry.previousSha256, 'PDF_PREIMAGE_INVALID');
    assert.equal(sha256(gitFile(CANDIDATE, entry.path)), entry.candidateSha256, 'PDF_CANDIDATE_INVALID');
    assert.equal(sha256(readCurrent(entry.path)), entry.candidateSha256, 'PDF_CURRENT_SOURCE_INVALID');
  }
  assert.deepEqual(manifest.changes.filter(entry => !pdfPaths.includes(entry.path)),
    pdfPrior.changes.filter(entry => !pdfPaths.includes(entry.path)));

  for (const parent of manifest.parentChain) {
    assert.equal(sha256(gitFile(BASELINE, parent.path)), parent.sha256, 'SUCCESSOR_PARENT_HISTORY_INVALID');
    assert.equal(sha256(gitFile(PREVIOUS_CANDIDATE, parent.path)), parent.sha256, 'SUCCESSOR_PREVIOUS_PARENT_SOURCE_INVALID');
    const candidateParent = parent.path === 'infra/testing/owner-parity.test.mjs'
      ? pdfPrior.integratedGuardSha256 : parent.sha256;
    assert.equal(sha256(gitFile(CANDIDATE, parent.path)), candidateParent, 'SUCCESSOR_PARENT_SOURCE_INVALID');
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
