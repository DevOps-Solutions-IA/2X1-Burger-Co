// Exact, append-only one-file approval of the immutable sale-conversion
// regression fixture. Prior owner, Phase 5 and financial pins are unchanged.
import { createHash } from 'node:crypto';
import { inspectFinancialAmendedRelease } from './owner-parity.phase5-financial.mjs';

const PATH = 'apps/api/src/modules/sales/sales.conversion-baseline.spec.ts';
const FINGERPRINT = /^[a-f0-9]{64}$/;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const keys = object => Object.keys(object).sort().join(',');
const requireValid = value => {
  if (!value) throw new Error('OWNER_CONVERSION_AMENDMENT_INVALID');
};

export function validateConversionFixtureAmendment(baseline, financial, amendment) {
  requireValid(amendment && typeof amendment === 'object' && !Array.isArray(amendment));
  requireValid(keys(amendment) === 'approvalId,changes,parentApprovalSha256,schemaVersion,sourceCommit');
  requireValid(amendment.schemaVersion === 1);
  requireValid(amendment.approvalId === 'preprod-unified-phase5-owner-cash-supplement-20261123-v1');
  requireValid(amendment.parentApprovalSha256 === 'cb3f14335c81500e53e16224884acad8e6a5b3df56f6412b92966d031501f545');
  requireValid(amendment.sourceCommit === 'f6263b2a2a481c718ab18cf86ed5565770911643');
  requireValid(Array.isArray(amendment.changes) && amendment.changes.length === 1);
  requireValid(Array.isArray(financial?.changes) && financial.changes.length === 2 &&
    !financial.changes.some(item => item.path === PATH));
  const item = amendment.changes[0];
  requireValid(item && typeof item === 'object' && !Array.isArray(item));
  requireValid(keys(item) === 'approvedSha256,classification,evidence,path,previousSha256,reason');
  requireValid(item.path === PATH && item.classification === 'REGRESSION_TEST');
  const base = baseline.supplements.find(entry => entry.path === PATH);
  requireValid(base && item.previousSha256 === base.sha256);
  requireValid(FINGERPRINT.test(item.approvedSha256) && item.approvedSha256 !== item.previousSha256);
  requireValid(typeof item.reason === 'string' && item.reason.length >= 100 && item.reason.length <= 480);
  requireValid(!/\/home\/|\/Users\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(item.reason));
  requireValid(Array.isArray(item.evidence) && item.evidence.length === 3);
  requireValid(keys(Object.fromEntries(item.evidence.map(x => [x, true]))) ===
    'CONVERSION_MOCK_2_PASS,OWNER_CASH_337_PASS,SOURCE_LEDGER_REVERSAL_ASSERTED');
  return PATH;
}

export function inspectConversionFixtureAmendedRelease(baseline, release, phase5, financial, amendment, read) {
  const path = validateConversionFixtureAmendment(baseline, financial, amendment);
  const result = inspectFinancialAmendedRelease(baseline, release, phase5, financial, read);
  const failures = [...result.failures];
  const failure = failures.find(item => item.path === path && item.code === 'HASH_MISMATCH');
  if (!failure) {
    failures.push({ path, code: 'CONVERSION_APPROVAL_WITHOUT_CHANGE' });
    return { ...result, conversionApproved: 0, failures };
  }
  let observed = null;
  try { observed = sha256(read(path)); } catch { /* fail closed */ }
  if (observed !== amendment.changes[0].approvedSha256) {
    return { ...result, conversionApproved: 0, failures };
  }
  failures.splice(failures.indexOf(failure), 1);
  return { ...result, conversionApproved: 1, failures };
}
