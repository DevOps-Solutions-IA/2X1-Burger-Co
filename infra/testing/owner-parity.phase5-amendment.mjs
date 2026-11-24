// Immutable Phase 5 continuation of the original 2026-11-22 owner approval.
// Strictly pins two reviewed post-release changes; never waives other paths.
import { createHash } from 'node:crypto';
import { inspectReviewedRelease } from './owner-parity.release-approval.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const HASH = /^[a-f0-9]{64}$/;
const expectedPaths = [
  '.github/workflows/ci.yml',
  'apps/api/src/modules/orders/orders.service.ts',
];
const expectedEvidence = ['CRITICAL_94_PASS', 'ORDER_LOCK_7_SECONDS_PASS', 'STATIC_GATES_PASS'];
const expectedClassifications = ['RELEASE_GUARDS', 'ORDER_AND_KITCHEN'];
const required = condition => {
  if (!condition) throw new Error('OWNER_PHASE5_AMENDMENT_INVALID');
};
const keys = obj => Object.keys(obj).sort().join(',');

export function validatePhase5Amendment(baseline, release, amendment) {
  required(amendment && typeof amendment === 'object' && !Array.isArray(amendment));
  required(keys(amendment) === ['approvalId', 'baselineApprovalSha256', 'changes', 'schemaVersion', 'sourceCommit'].sort().join(','));
  required(amendment.schemaVersion === 1);
  required(amendment.approvalId === 'preprod-unified-phase5-20261123-two-file-amendment-v1');
  required(amendment.baselineApprovalSha256 === '946f613cf7d68e8d239c186d419f675c03584552faa6423d0cc0bcd7b9d3ef98');
  required(amendment.sourceCommit === '34babf150c860883a476af9e6015648ee892ff77');
  required(Array.isArray(amendment.changes) && amendment.changes.length === expectedPaths.length);
  const original = new Map(baseline.files.map(item => [item.path, item.sha256]));
  for (const item of baseline.exceptions) original.set(item.path, item.reviewedSha256);
  for (const item of baseline.supplements) original.set(item.path, item.sha256);
  const approved = new Map(release.changes.map(item => [item.path, item.approvedSha256]));
  for (const [index, item] of amendment.changes.entries()) {
    required(item && typeof item === 'object' && !Array.isArray(item));
    required(keys(item) === ['approvedSha256','classification','evidence','path','previousSha256','reason'].sort().join(','));
    required(item.path === expectedPaths[index]);
    required(item.classification === expectedClassifications[index]);
    required(HASH.test(item.previousSha256) && HASH.test(item.approvedSha256));
    required(item.previousSha256 === (approved.get(item.path) ?? original.get(item.path)));
    required(item.approvedSha256 !== item.previousSha256);
    required(typeof item.reason === 'string' && item.reason.length >= 100 && item.reason.length <= 480);
    required(!/\/home\/|\/Users\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(item.reason));
    required(Array.isArray(item.evidence) &&
      keys(Object.fromEntries(item.evidence.map(x => [x, true]))) ===
      keys(Object.fromEntries(expectedEvidence.map(x => [x, true]))) &&
      item.evidence.length === expectedEvidence.length);
  }
  return expectedPaths;
}

export function inspectPhase5AmendedRelease(baseline, release, amendment, read) {
  const permittedPaths = validatePhase5Amendment(baseline, release, amendment);
  const result = inspectReviewedRelease(baseline, release, read);
  const failures = [...result.failures];
  let phase5Approved = 0;
  for (const path of permittedPaths) {
    const priorFailure = failures.find(item => item.path === path && item.code === 'HASH_MISMATCH');
    if (!priorFailure) {
      failures.push({ path, code: 'AMENDMENT_WITHOUT_BASELINE_CHANGE' });
      continue;
    }
    const entry = amendment.changes.find(item => item.path === path);
    let actualHash = null;
    try { actualHash = sha256(read(path)); } catch { /* keep original fail-closed result */ }
    if (actualHash !== entry.approvedSha256) continue;
    failures.splice(failures.indexOf(priorFailure), 1);
    phase5Approved++;
  }
  return { ...result, phase5Approved, failures };
}
