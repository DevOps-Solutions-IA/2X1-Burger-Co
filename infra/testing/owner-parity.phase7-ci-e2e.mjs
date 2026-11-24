// Append-only, exact-byte authorization for the second E2E reconciliation and
// a hosted-runner-only disk preflight. Existing owner approvals stay immutable.
import { createHash } from 'node:crypto';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const ensure = value => { if (!value) throw new Error('OWNER_PHASE7_CI_E2E_INVALID'); };
const keys = value => Object.keys(value).sort().join(',');
const SOURCE = '96952d4dd4dc072c144decea3e4f2b1af84854fd';
const PARENT = 'ff6f6a23e11bb0e1dc029b6af2f4b0fa628847fd3599c4a99491cef26d117aa4';
const EXACT = [
  {
    path: '.github/workflows/ci.yml', mode: 'MODIFIED',
    previousSha256: '4b3708de9cc14f09f2a324085a8baff7511a4a096c9cde0db175de9c3cc7ce4a',
    approvedSha256: '05fca5a5dc1f1094ff262c1ae9097e910e2b905ca16daede12187a9ecaf592cc',
    classification: 'GITHUB_HOSTED_RELEASE_DISK_REMEDIATION',
    evidence: ['ARTIFACT_GITHUB_RUN_45309298504_DISK_EXHAUSTED', 'NON_HOSTED_PRECHECK_REFUSAL', 'RUNNER_CACHE_ONLY_RECLAIM'],
  },
  {
    path: 'tests/e2e/ephemeral/kitchen-tv-served.spec.ts', mode: 'MODIFIED',
    previousSha256: 'f65fc271698bfb98a59222bba4c8678b0e3b5517436d1fc950f130765be250cc',
    approvedSha256: 'a564b707925726667c20147ca8665ef0d93217bf37f15efdb734f91176cf5bd8',
    classification: 'KDS_PRIVACY_FIFO_RECOVERY_E2E_RECONCILIATION',
    evidence: ['LOCAL_CHROMIUM_50_TESTS_37_PASS_13_FAIL', 'LOCAL_CHROMIUM_50_TESTS_48_PASS_2_FAIL', 'KDS_PRIVACY_UNIT_TESTS_REFUSE_INTERNAL_REFERENCES', 'FIFO_READABILITY_LIMITS_720P', 'RECOVERY_AUDIO_REAL_SSE'],
  },
  {
    path: 'infra/release/ci-runner-disk-preflight.sh', mode: 'CREATED',
    previousSha256: null,
    approvedSha256: 'cabe601cbca40a6e208937647d7eb6bfac343e2b838d1a889199dd90d624bd08',
    classification: 'DISPOSABLE_RUNNER_DISK_GUARDED_PREPARE',
    evidence: ['GITHUB_HOSTED_SDK_ALLOWLIST', 'NO_WORKSPACE_OR_VOLUME_DELETION', 'LOCAL_GUARD_UNIT_TEST', 'STANDARD_GITHUB_UBUNTU_14GB_SSD_COMPATIBILITY'],
  },
  {
    path: 'infra/release/ci-runner-disk-preflight.test.mjs', mode: 'CREATED',
    previousSha256: null,
    approvedSha256: '84159aaa7665cce6d757e2a44a4eb3d119e2d77dfc8d3407cf9c28cfe3517fef',
    classification: 'DISK_PREFLIGHT_LOCAL_NEGATIVE_SAFETY_TESTS',
    evidence: ['SHELL_SYNTAX', 'UNTRUSTED_HOST_REJECTION', 'UNKNOWN_MODE_REJECTION', 'VALIDATE_PHASE_SPECIFIC_DISK_FLOORS'],
  },
];

export function verifyPhase7CiE2eApproval(approval, readCurrent, readHistorical) {
  ensure(approval && typeof approval === 'object' && !Array.isArray(approval));
  ensure(keys(approval) === 'approvalId,changes,parentApprovalSha256,schemaVersion,sourceCommit');
  ensure(approval.schemaVersion === 1);
  ensure(approval.approvalId === 'preprod-phase7-ci-kds-e2e-remediation-20261124-v1');
  ensure(approval.parentApprovalSha256 === PARENT && approval.sourceCommit === SOURCE);
  ensure(Array.isArray(approval.changes) && approval.changes.length === EXACT.length);
  for (let index = 0; index < EXACT.length; index++) {
    const actual = approval.changes[index];
    const expected = EXACT[index];
    ensure(actual && typeof actual === 'object' && !Array.isArray(actual));
    ensure(keys(actual) === 'approvedSha256,classification,evidence,mode,path,previousSha256,reason');
    for (const field of ['path', 'mode', 'previousSha256', 'approvedSha256', 'classification']) {
      ensure(actual[field] === expected[field]);
    }
    ensure(JSON.stringify(actual.evidence) === JSON.stringify(expected.evidence));
    ensure(typeof actual.reason === 'string' && actual.reason.length >= 120 && actual.reason.length <= 500);
    ensure(!actual.reason.includes('/home/') && !actual.reason.includes('/Users/') && !actual.reason.includes('@'));
    let current;
    try { current = readCurrent(expected.path); } catch { throw new Error('OWNER_PHASE7_CI_E2E_SOURCE_UNAVAILABLE'); }
    ensure(hash(current) === expected.approvedSha256);
    let historical;
    try { historical = readHistorical(SOURCE, expected.path); }
    catch { throw new Error('OWNER_PHASE7_CI_E2E_HISTORY_UNAVAILABLE'); }
    if (expected.mode === 'MODIFIED') {
      ensure(historical !== null && hash(historical) === expected.previousSha256);
      ensure(hash(current) !== hash(historical));
    } else {
      ensure(historical === null && expected.previousSha256 === null);
    }
  }
  return { status: 'PASS', sourceCommit: SOURCE, parentApprovalSha256: PARENT, reviewedPaths: EXACT.length };
}
