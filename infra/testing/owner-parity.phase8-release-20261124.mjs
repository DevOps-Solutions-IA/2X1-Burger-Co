// Append-only, byte-exact phase8 release gate: protects the verified rollback
// frontier, CI contract and every earlier release review without exceptions.
import { createHash } from 'node:crypto';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const ensure = ok => { if (!ok) throw new Error('OWNER_PHASE8_RELEASE_INVALID'); };
const keys = value => Object.keys(value).sort().join(',');
const SOURCE = '5beb452c9939e588824edb657ef6d1f5febca3fa';
const PARENT = '68d5c7c0ba6b609e5d8989db032129a553184a81b7b1987658503a57faebcee8';
const EXACT = [
  {
    path: '.github/workflows/ci.yml',
    mode: 'MODIFIED',
    previousSha256: '05fca5a5dc1f1094ff262c1ae9097e910e2b905ca16daede12187a9ecaf592cc',
    approvedSha256: 'd93dbfddacedfd69e80dc6cc10905b7e32be822bb961b5a50d5e36709c2b561c',
    classification: 'EXACT_FRONTIER_ROLLBACK_AND_BOUNDED_E2E_DIAGNOSTICS',
    evidence: ['GITHUB_CI_45433459163_CANARY_AND_E2E_FAIL', 'LOCAL_38_TO_42_ROLLBACK_FAIL_CLOSED', 'LOCAL_42_TO_42_ROLLBACK_PASS_RPO_EXACT', 'OWNER_PHASE7_SOURCE_BYTES_IMMUTABLE'],
  },
  {
    path: 'infra/release/verify-rollback-frontier.mjs',
    mode: 'CREATED',
    previousSha256: null,
    approvedSha256: '0fdccad30d00f5b01dcb423e3bb2a5bf516562a0c7f942e6868895e867a5c904',
    classification: 'SCHEMA_EXACT_ANCESTRY_CHECKED_ROLLBACK_GUARD',
    evidence: ['MIGRATION_INVENTORY_EXACT_BYTE_COMPARISON', 'IMMUTABLE_ARTIFACT_DIGESTS', 'SOURCE_ANCESTRY_VERIFIED', 'NO_DB_ROLLBACK_OR_HEALTH_BYPASS'],
  },
  {
    path: 'infra/release/verify-rollback-frontier.test.mjs',
    mode: 'CREATED',
    previousSha256: null,
    approvedSha256: 'bc7686416dc557720ba7099b093e26acb4405a761714dd9705f94592d367a142',
    classification: 'ADVERSARIAL_ROLLBACK_TEST_REGRESSIONS',
    evidence: ['FIVE_INDEPENDENT_LOCAL_TESTS_PASS', 'REJECTS_38_TO_42', 'REJECTS_FORGED_ARTIFACT_OR_INVENTORY', 'CLI_INDEPENDENT_CWD'],
  },
  {
    path: 'infra/release/canary-deploy-config.test.mjs', mode: 'MODIFIED',
    previousSha256: '3d631722274c9c0b77bf69aff4a19dbef96508d9ab0d194838d6b946c185fb03',
    approvedSha256: 'bbcad07c1ca83b3a5f9f4b8ecf82e818dfd96eeb7c0775c8a67df41d0d076df8',
    classification: 'EXACT_42_MIGRATION_REVIEWED_ROLLBACK_CONTRACT',
    evidence: ['HISTORICAL_BASELINE_34BABF_42_MIGRATIONS', 'RETIRED_BASELINE_4156EF_38_MIGRATIONS', 'LIVE_COMPATIBLE_ROLLBACK_PASS', 'PRODUCTION_GUARD_UNCHANGED'],
  },
];

export function verifyPhase8ReleaseApproval(approval, readCurrent, readHistorical) {
  ensure(approval && typeof approval === 'object' && !Array.isArray(approval));
  ensure(keys(approval) === 'approvalId,changes,parentApprovalSha256,schemaVersion,sourceCommit');
  ensure(approval.schemaVersion === 1);
  ensure(approval.approvalId === 'preprod-phase8-rollback-frontier-e2e-evidence-20261124-v1');
  ensure(approval.parentApprovalSha256 === PARENT && approval.sourceCommit === SOURCE);
  ensure(Array.isArray(approval.changes) && approval.changes.length === EXACT.length);
  for (let i = 0; i < EXACT.length; i++) {
    const actual = approval.changes[i];
    const expected = EXACT[i];
    ensure(actual && typeof actual === 'object' && !Array.isArray(actual));
    ensure(keys(actual) === 'approvedSha256,classification,evidence,mode,path,previousSha256,reason');
    for (const field of ['path', 'mode', 'previousSha256', 'approvedSha256', 'classification']) {
      ensure(actual[field] === expected[field]);
    }
    ensure(JSON.stringify(actual.evidence) === JSON.stringify(expected.evidence));
    ensure(typeof actual.reason === 'string' && actual.reason.length >= 120 && actual.reason.length <= 650);
    ensure(!actual.reason.includes('/home/') && !actual.reason.includes('/Users/') && !actual.reason.includes('@'));
    let current;
    try { current = readCurrent(expected.path); }
    catch { throw new Error('OWNER_PHASE8_RELEASE_SOURCE_UNAVAILABLE'); }
    ensure(sha(current) === expected.approvedSha256);
    let before;
    try { before = readHistorical(SOURCE, expected.path); }
    catch { throw new Error('OWNER_PHASE8_RELEASE_HISTORY_UNAVAILABLE'); }
    if (expected.mode === 'MODIFIED') {
      ensure(before !== null && sha(before) === expected.previousSha256);
      ensure(sha(before) !== sha(current));
    } else {
      ensure(before === null && expected.previousSha256 === null);
    }
  }
  return { status: 'PASS', sourceCommit: SOURCE, parentApprovalSha256: PARENT, reviewedPaths: EXACT.length };
}
