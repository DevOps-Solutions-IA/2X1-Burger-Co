// Append-only, exact two-file financial CI approval; does not supersede the
// immutable 176-owner baseline or the earlier Phase 5 two-file amendment.
import { createHash } from 'node:crypto';
import { inspectPhase5AmendedRelease } from './owner-parity.phase5-amendment.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const SHA256 = /^[a-f0-9]{64}$/;
const EXPECTED_PATHS = Object.freeze([
  'infra/testing/pos-adjustment-ci.mjs',
  'infra/testing/pos-adjustment-ci.test.mjs',
]);
const CLASSIFICATIONS = Object.freeze(['CI_FINANCIAL_ISOLATION', 'FINANCIAL_GUARD_REGRESSION']);
const EVIDENCE = Object.freeze(['POS_252_PASS', 'MIGRATIONS_42_PASS', 'OWNER_ISOLATION_11_PASS']);
const keys = object => Object.keys(object).sort().join(',');
const ensure = value => {
  if (!value) throw new Error('OWNER_FINANCIAL_AMENDMENT_INVALID');
};

export function validateFinancialAmendment(baseline, previous, document) {
  ensure(document && typeof document === 'object' && !Array.isArray(document));
  ensure(keys(document) === 'approvalId,changes,parentApprovalSha256,schemaVersion,sourceCommit');
  ensure(document.schemaVersion === 1);
  ensure(document.approvalId === 'preprod-unified-phase5-financial-20261123-two-file-amendment-v1');
  ensure(document.parentApprovalSha256 === '7c90fb50babbc50d26f35b2d7eb2671047ff2b76a57f0bd0b8e7ee23c9303a90');
  ensure(document.sourceCommit === '41f03f67d34703f94db12b86f69eb76152c75f19');
  ensure(Array.isArray(document.changes) && document.changes.length === EXPECTED_PATHS.length);
  ensure(Array.isArray(previous?.changes) && previous.changes.length === 2);
  const priorPaths = new Set(previous.changes.map(item => item.path));
  for (const [i, record] of document.changes.entries()) {
    ensure(record && typeof record === 'object' && !Array.isArray(record));
    ensure(keys(record) === 'approvedSha256,classification,evidence,path,previousSha256,reason');
    ensure(record.path === EXPECTED_PATHS[i] && !priorPaths.has(record.path));
    ensure(record.classification === CLASSIFICATIONS[i]);
    const base = baseline.files.find(item => item.path === record.path);
    ensure(base && record.previousSha256 === base.sha256 && SHA256.test(record.approvedSha256));
    ensure(record.approvedSha256 !== record.previousSha256);
    ensure(typeof record.reason === 'string' && record.reason.length >= 100 && record.reason.length <= 480);
    ensure(!/\/home\/|\/Users\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(record.reason));
    ensure(Array.isArray(record.evidence) && record.evidence.length === EVIDENCE.length);
    ensure(keys(Object.fromEntries(record.evidence.map(key => [key, true]))) ===
      keys(Object.fromEntries(EVIDENCE.map(key => [key, true]))));
  }
  return EXPECTED_PATHS;
}

export function inspectFinancialAmendedRelease(baseline, release, previous, document, read) {
  const permitted = validateFinancialAmendment(baseline, previous, document);
  const result = inspectPhase5AmendedRelease(baseline, release, previous, read);
  const failures = [...result.failures];
  let financeApproved = 0;
  for (const path of permitted) {
    const failure = failures.find(item => item.path === path && item.code === 'HASH_MISMATCH');
    if (!failure) {
      failures.push({ path, code: 'FINANCIAL_APPROVAL_WITHOUT_CHANGE' });
      continue;
    }
    const approval = document.changes.find(item => item.path === path);
    let actual = null;
    try { actual = sha256(read(path)); } catch { /* fail closed */ }
    if (actual !== approval.approvedSha256) continue;
    failures.splice(failures.indexOf(failure), 1);
    financeApproved++;
  }
  return { ...result, financeApproved, failures };
}
