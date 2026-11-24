// Append-only, narrowly scoped approval of CI runner/timeout compatibility.
// Older owner, release, finance, conversion and browser approvals remain immutable.
import { createHash } from 'node:crypto';
import { inspectCiBrowserAmendedRelease } from './owner-parity.phase5-browser.mjs';

const PATH = '.github/workflows/ci.yml';
const SOURCE_COMMIT = 'fc5e958c2240973075d14f40d123a425932d69a6';
const PARENT_APPROVAL_SHA = 'ed95cb37ebb2806100088931e19fa1dc665058bb6344cc37d8e1ea715af9beb8';
const PARENT_WORKFLOW_SHA = 'c4ce37cba8d594647e0bd73cb46c87f5a47f83dd9c8e4a3170f1582cf4840ea3';
const HASH = /^[a-f0-9]{64}$/;
const EVIDENCE = [
  'CI_45206432351_UBUNTU2604_UNSUPPORTED',
  'CI_45206432351_36MIN_ELAPSED',
  'OWNER_PARITY_PASS',
  'WORKFLOW_YAML_PASS',
];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const keys = value => Object.keys(value).sort().join(',');
const ensure = value => {
  if (!value) throw new Error('OWNER_CI_RUNNER_AMENDMENT_INVALID');
};

export function validateCiRunnerAmendment(browser, amendment) {
  ensure(amendment && typeof amendment === 'object' && !Array.isArray(amendment));
  ensure(keys(amendment) === 'approvalId,changes,parentApprovalSha256,schemaVersion,sourceCommit');
  ensure(amendment.schemaVersion === 1);
  ensure(amendment.approvalId === 'preprod-unified-phase5-github-runner-ubuntu2404-20261123-v1');
  ensure(amendment.parentApprovalSha256 === PARENT_APPROVAL_SHA);
  ensure(amendment.sourceCommit === SOURCE_COMMIT);
  ensure(Array.isArray(browser?.changes) && browser.changes.length === 1);
  ensure(browser.changes[0].path === PATH && browser.changes[0].approvedSha256 === PARENT_WORKFLOW_SHA);
  ensure(Array.isArray(amendment.changes) && amendment.changes.length === 1);
  const item = amendment.changes[0];
  ensure(item && typeof item === 'object' && !Array.isArray(item));
  ensure(keys(item) === 'approvedSha256,classification,evidence,path,previousSha256,reason');
  ensure(item.path === PATH && item.classification === 'CI_RUNNER_AND_TIMEOUT_COMPATIBILITY');
  ensure(item.previousSha256 === PARENT_WORKFLOW_SHA);
  ensure(HASH.test(item.approvedSha256) && item.approvedSha256 !== item.previousSha256);
  ensure(typeof item.reason === 'string' && item.reason.length >= 100 && item.reason.length <= 480);
  ensure(!/\/home\/|\/Users\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(item.reason));
  ensure(Array.isArray(item.evidence) && item.evidence.length === EVIDENCE.length);
  ensure(new Set(item.evidence).size === EVIDENCE.length &&
    item.evidence.every(value => EVIDENCE.includes(value)));
  return item;
}

function restorePreviouslyReviewedWorkflow(source) {
  const lines = source.toString('utf8').split('\n');
  const jobs = [
    { name: 'quality', offset: 1 },
    { name: 'ephemeral-e2e', offset: 2 },
  ];
  for (const { name, offset } of jobs) {
    const key = '  ' + name + ':';
    ensure(lines.filter(line => line === key).length === 1);
    const index = lines.indexOf(key);
    ensure(lines[index + offset] === '    runs-on: ubuntu-24.04');
    lines[index + offset] = '    runs-on: ubuntu-latest';
  }
  const quality = lines.indexOf('  quality:');
  ensure(lines[quality + 2] === '    timeout-minutes: 75');
  lines[quality + 2] = '    timeout-minutes: 45';
  ensure(lines.filter(line => line === '    runs-on: ubuntu-24.04').length === 0);
  return Buffer.from(lines.join('\n'), 'utf8');
}

export function inspectCiRunnerAmendedRelease(
  baseline, release, phase5, financial, conversion, browser, runner, read,
) {
  const approved = validateCiRunnerAmendment(browser, runner);
  const prior = inspectCiBrowserAmendedRelease(
    baseline, release, phase5, financial, conversion, browser, read,
  );
  const failures = [...prior.failures];
  const stale = failures.filter(item => item.path === PATH && item.code === 'HASH_MISMATCH');
  if (stale.length !== 1 || prior.browserApproved !== 0) {
    failures.push({ path: PATH, code: 'CI_RUNNER_AMENDMENT_WITHOUT_PREVIOUS_CHANGE' });
    return { ...prior, runnerApproved: 0, failures };
  }
  let current = null;
  try { current = read(PATH); } catch { /* preserve original failure */ }
  if (!current || sha256(current) !== approved.approvedSha256) {
    return { ...prior, runnerApproved: 0, failures };
  }
  // Cryptographic reverse-diff proves there are exactly three approved edits;
  // no omitted test, loosened safeguard, or unrelated workflow change is accepted.
  if (sha256(restorePreviouslyReviewedWorkflow(current)) !== PARENT_WORKFLOW_SHA) {
    return { ...prior, runnerApproved: 0, failures };
  }
  failures.splice(failures.indexOf(stale[0]), 1);
  return { ...prior, runnerApproved: 1, failures };
}
