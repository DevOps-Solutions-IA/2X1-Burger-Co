// Chained, exact review of the two CI failures only. Never amend old approvals.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const hash = data => createHash('sha256').update(data).digest('hex');
const WORKFLOW = '.github/workflows/ci.yml';
const BEFORE = '27fa3644162237feda5e9eb478292d1a5d770a043627653d89e8e0fdbd333ca6';
const AFTER = '4b3708de9cc14f09f2a324085a8baff7511a4a096c9cde0db175de9c3cc7ce4a';
const PINS = [
  {
    "path": ".github/workflows/ci.yml",
    "previousSha256": "27fa3644162237feda5e9eb478292d1a5d770a043627653d89e8e0fdbd333ca6",
    "approvedSha256": "4b3708de9cc14f09f2a324085a8baff7511a4a096c9cde0db175de9c3cc7ce4a",
    "classification": "PIN_ALL_RELEASE_JOB_RUNNER_OS_AND_HISTORICAL_SEED_TEST"
  },
  {
    "path": "infra/release/canary-deploy.sh",
    "previousSha256": "0bb1f5c933823e5680a1eb3e154352530133120e1522a29c668f286a0e08f309",
    "approvedSha256": "86d3a95779835bc3bf4d15fe9aee329ff4a58bc1c63e913825a64f611d8ca00a",
    "classification": "VERSION_MATCH_HISTORICAL_CANARY_SEED"
  },
  {
    "path": "infra/release/canary-deploy-config.test.mjs",
    "previousSha256": "1813015eaf2ddd406cd4ea9b5147f7798280fd019e7b361adee118dd168f4935",
    "approvedSha256": "3d631722274c9c0b77bf69aff4a19dbef96508d9ab0d194838d6b946c185fb03",
    "classification": "REJECT_CROSS_VERSION_SEED"
  },
  {
    "path": "infra/release/seed-versioned-canary.sh",
    "previousSha256": null,
    "approvedSha256": "4b278bd8752eeefe437d3058d9b855cf702e97d2a8908b291faf2887417abb36",
    "classification": "HISTORICAL_SCHEMA_SEED_VERSION_LOCKED"
  },
  {
    "path": "infra/release/seed-versioned-canary.test.mjs",
    "previousSha256": null,
    "approvedSha256": "591bc90f5a92cbbd79eb5e99770f2d223467365881db483161dc7f0836488662",
    "classification": "HISTORICAL_SEED_FAILURE_AND_LIVE_DB_GUARDS"
  }
];
const EVIDENCE = ["CI_45285620341_ARTIFACT_SUCCESS","CI_45285620341_E2E_UBUNTU_2404_2604_RUNTIME_MISMATCH","CI_45285620341_CANARY_P2022_HISTORICAL_SCHEMA","HISTORICAL_SEED_ISOLATED_TEST_3_PASS"];
const lines = (...xs) => xs.join('\n') + '\n';
const runner = (job, version) => lines('  ' + job + ':', '    needs: [quality, artifact]', '    runs-on: ' + version);
const edits = [
  {
    current: lines('  artifact:', '    needs: quality',
      '    outputs:', '      candidate_sha256: ${{ steps.candidate_identity.outputs.candidate_sha256 }}',
      '    runs-on: ubuntu-24.04'),
    previous: lines('  artifact:', '    needs: quality',
      '    outputs:', '      candidate_sha256: ${{ steps.candidate_identity.outputs.candidate_sha256 }}',
      '    runs-on: ubuntu-latest'),
  },
  { current: runner('recovery-drill', 'ubuntu-24.04'), previous: runner('recovery-drill', 'ubuntu-latest') },
  { current: runner('canary-rollback', 'ubuntu-24.04'), previous: runner('canary-rollback', 'ubuntu-latest') },
  {
    current: lines('            infra/release/canary-deploy-config.test.mjs \\',
      '            infra/release/seed-versioned-canary.test.mjs \\'),
    previous: lines('            infra/release/canary-deploy-config.test.mjs \\'),
  },
];

export function restoreBeforeCiRemediation(bytes) {
  const input = Buffer.from(bytes);
  assert.equal(hash(input), AFTER, 'OWNER_CI_REMEDIATION_UNREVIEWED_WORKFLOW');
  let source = input.toString('utf8');
  for (const edit of edits) {
    const parts = source.split(edit.current);
    assert.equal(parts.length, 2, 'OWNER_CI_REMEDIATION_SCOPE_WIDENED');
    source = parts.join(edit.previous);
  }
  assert.equal(hash(source), BEFORE, 'OWNER_CI_REMEDIATION_SCOPE_WIDENED');
  return Buffer.from(source);
}

export function validateCiRemediation(approval, read) {
  const invalid = () => { throw new Error('OWNER_CI_REMEDIATION_INVALID'); };
  if (!approval || Object.keys(approval).sort().join(',') !==
      'approvalId,changes,evidence,parentApprovalSha256,schemaVersion,sourceCommit') invalid();
  if (approval.schemaVersion !== 1 ||
      approval.approvalId !== 'preprod-unified-phase5-failed-ci-remediation-20261123-v1' ||
      approval.parentApprovalSha256 !== '951f3c9d7e5d346447a177965ef3da8f1112acaab50df65eab2cea3ec86cdf9e' ||
      approval.sourceCommit !== '345ef491467a0a416c62099ed07d14b8c4f66675') invalid();
  if (!Array.isArray(approval.evidence) || JSON.stringify(approval.evidence) !== JSON.stringify(EVIDENCE)) invalid();
  if (!Array.isArray(approval.changes) || JSON.stringify(approval.changes) !== JSON.stringify(PINS)) invalid();
  for (const file of PINS) {
    let bytes;
    try { bytes = read(file.path); } catch { invalid(); }
    if (hash(bytes) !== file.approvedSha256) invalid();
  }
  restoreBeforeCiRemediation(read(WORKFLOW));
  return { status: 'PASS', parentWorkflowSha256: BEFORE, remediatedWorkflowSha256: AFTER, scopedFiles: PINS.length };
}
