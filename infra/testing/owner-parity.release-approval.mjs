// Versioned review extension: preserves the 2026-11-08 baseline and only
// approves individually pinned, tested changes for the consolidated release.
// Pure helper: no application imports, filesystem, network, runtime effects.
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { inspectParity, reviewPolicy } from './owner-parity.guard-fixture.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const HASH = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/;
const EVIDENCE = new Set([
  'ORDER_KDS_166_PASS',
  'FINANCE_CASH_113_PASS',
  'DELIVERY_75_PASS',
  'WEB_CONTRACT_679_PASS',
  'WHATSAPP_BACKEND_493_PASS',
  'PRISMA_42_FRESH_UPGRADE_IDEMPOTENT_PASS',
  'TYPESCRIPT_LINT_BUILD_PASS',
  'DEPENDENCY_AUDIT_PASS',
  'OWNER_REGRESSION_PASS',
]);
const CLASSIFICATIONS = new Set([
  'CASH_AND_RECEIPTS',
  'ORDER_AND_KITCHEN',
  'DELIVERY_GUARDS',
  'POS_AND_CHECKOUT',
  'SETTINGS_AND_RBAC',
  'PRISMA_SCHEMA',
  'RELEASE_DEPENDENCIES',
  'FINANCIAL_REPORTING',
]);
const keys = obj => Object.keys(obj).sort().join(',');
const required = (condition) => {
  if (!condition) throw new Error('OWNER_RELEASE_APPROVAL_INVALID');
};

function validateReviewedRelease(baseline, approval) {
  required(approval && typeof approval === 'object' && !Array.isArray(approval));
  required(keys(approval) === ['approvalId', 'baseline', 'changes', 'schemaVersion', 'sourceCommit'].sort().join(','));
  required(approval.schemaVersion === 1 && approval.baseline === baseline.baseline);
  required(approval.approvalId === 'preprod-unified-20261122-reviewed-owner-v1');
  required(typeof approval.sourceCommit === 'string' && COMMIT.test(approval.sourceCommit));
  required(Array.isArray(approval.changes) && approval.changes.length === 75);
  const original = new Map(baseline.files.map(record => [record.path, record.sha256]));
  for (const record of baseline.exceptions) original.set(record.path, record.reviewedSha256);
  for (const record of baseline.supplements) original.set(record.path, record.sha256);
  const seen = new Set();
  for (const item of approval.changes) {
    required(item !== null && typeof item === 'object' && !Array.isArray(item));
    required(keys(item) === ['approvedSha256','classification','evidence','path','previousSha256','reason'].sort().join(','));
    required(typeof item.path === 'string' && item.path.length > 0 &&
      !posix.isAbsolute(item.path) && posix.normalize(item.path) === item.path &&
      ![...item.path].some(char => char.charCodeAt(0) < 32 || '*?[]{}\\:'.includes(char)));
    required(original.has(item.path) && !seen.has(item.path));
    seen.add(item.path);
    required(HASH.test(item.previousSha256) && HASH.test(item.approvedSha256));
    required(item.previousSha256 === original.get(item.path) && item.approvedSha256 !== item.previousSha256);
    required(CLASSIFICATIONS.has(item.classification));
    required(typeof item.reason === 'string' && item.reason.length >= 50 && item.reason.length <= 480);
    required(!/\/home\/|\/Users\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(item.reason));
    required(Array.isArray(item.evidence) && item.evidence.length >= 2 && item.evidence.length <= 5);
    required(new Set(item.evidence).size === item.evidence.length && item.evidence.every(x => EVIDENCE.has(x)));
    if (item.path.startsWith('prisma/')) {
      required(item.evidence.includes('PRISMA_42_FRESH_UPGRADE_IDEMPOTENT_PASS'));
    }
    if (item.classification === 'ORDER_AND_KITCHEN') required(item.evidence.includes('ORDER_KDS_166_PASS'));
    if (item.classification === 'DELIVERY_GUARDS') required(item.evidence.includes('DELIVERY_75_PASS'));
    if (item.classification === 'CASH_AND_RECEIPTS' || item.classification === 'FINANCIAL_REPORTING') {
      required(item.evidence.includes('FINANCE_CASH_113_PASS'));
    }
  }
  return seen;
}

export function inspectReviewedRelease(baseline, approval, read) {
  const approvedPaths = validateReviewedRelease(baseline, approval);
  const originalResult = inspectParity(baseline, read);
  const failed = new Map(originalResult.failures.map(failure => [failure.path, failure]));
  const reviewed = new Map(approval.changes.map(change => [change.path, change]));
  const failures = originalResult.failures.filter(({path, code}) => {
    const accepted = reviewed.get(path);
    if (!accepted || code !== 'HASH_MISMATCH') return true;
    let observed;
    try { observed = sha256(read(path)); } catch { return true; }
    return observed !== accepted.approvedSha256;
  });
  for (const path of approvedPaths) {
    // The entry must correspond to an actual, different owner/supplement byte
    // sequence. No stale blanket waiver and no redundant approval is allowed.
    if (!failed.has(path)) failures.push({ path, code: 'APPROVAL_WITHOUT_CHANGE' });
  }
  return {
    ...originalResult,
    releaseApproved: approval.changes.length,
    failures,
  };
}

export const reviewedReleasePolicy = Object.freeze({
  allowedClassifications: Object.freeze([...CLASSIFICATIONS]),
  allowedEvidence: Object.freeze([...EVIDENCE]),
  baselineReviewPolicy: reviewPolicy,
});
