// Narrow append-only override for the Phase 5 CI workflow's Chromium preparation.
// Every older owner, release, order, finance and conversion pin remains immutable.
import { createHash } from 'node:crypto';
import { inspectConversionFixtureAmendedRelease } from './owner-parity.phase5-owner-cash.mjs';

const PATH = '.github/workflows/ci.yml';
const PARENT = 'ede41fb54dd09717c426ac565e365d5fb0bd536b9865293540a531e6dbb9bba0';
const SOURCE_COMMIT = '8be38dad7741379bca3acd40658aed299047c9ff';
const HASH = /^[a-f0-9]{64}$/;
const EVIDENCE = ['BROWSER_FULL_679_PASS', 'THERMAL_21_PASS', 'WORKFLOW_YAML_PASS'];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const keys = object => Object.keys(object).sort().join(',');
const ensure = condition => { if (!condition) throw new Error('OWNER_CI_BROWSER_AMENDMENT_INVALID'); };

export function validateCiBrowserAmendment(phase5, conversion, amendment) {
  ensure(amendment && typeof amendment === 'object' && !Array.isArray(amendment));
  ensure(keys(amendment) === 'approvalId,changes,parentApprovalSha256,schemaVersion,sourceCommit');
  ensure(amendment.schemaVersion === 1);
  ensure(amendment.approvalId === 'preprod-unified-phase5-quality-chromium-20261123-v1');
  ensure(amendment.parentApprovalSha256 === PARENT);
  ensure(amendment.sourceCommit === SOURCE_COMMIT);
  ensure(Array.isArray(conversion?.changes) && conversion.changes.length === 1 &&
    conversion.changes[0].path !== PATH);
  ensure(Array.isArray(phase5?.changes) && phase5.changes.length === 2);
  const prior = phase5.changes.find(item => item.path === PATH);
  ensure(prior && Array.isArray(amendment.changes) && amendment.changes.length === 1);
  const item = amendment.changes[0];
  ensure(item && typeof item === 'object' && !Array.isArray(item));
  ensure(keys(item) === 'approvedSha256,classification,evidence,path,previousSha256,reason');
  ensure(item.path === PATH && item.classification === 'CI_BROWSER_PROVISIONING');
  ensure(item.previousSha256 === prior.approvedSha256);
  ensure(HASH.test(item.approvedSha256) && item.approvedSha256 !== item.previousSha256);
  ensure(typeof item.reason === 'string' && item.reason.length >= 100 && item.reason.length <= 480);
  ensure(!/\/home\/|\/Users\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(item.reason));
  ensure(Array.isArray(item.evidence) && item.evidence.length === EVIDENCE.length &&
    keys(Object.fromEntries(item.evidence.map(x => [x, true]))) ===
    keys(Object.fromEntries(EVIDENCE.map(x => [x, true]))));
  return item;
}

export function inspectCiBrowserAmendedRelease(baseline, release, phase5, financial, conversion, amendment, read) {
  const approved = validateCiBrowserAmendment(phase5, conversion, amendment);
  const result = inspectConversionFixtureAmendedRelease(baseline, release, phase5, financial, conversion, read);
  const failures = [...result.failures];
  const stale = failures.find(item => item.path === PATH && item.code === 'HASH_MISMATCH');
  if (!stale) {
    failures.push({ path: PATH, code: 'CI_BROWSER_AMENDMENT_WITHOUT_PREVIOUS_CHANGE' });
    return { ...result, browserApproved: 0, failures };
  }
  let currentHash = null;
  try { currentHash = sha256(read(PATH)); } catch { /* preserve original missing-file failure */ }
  if (currentHash !== approved.approvedSha256) {
    return { ...result, browserApproved: 0, failures };
  }
  failures.splice(failures.indexOf(stale), 1);
  return { ...result, browserApproved: 1, failures };
}
