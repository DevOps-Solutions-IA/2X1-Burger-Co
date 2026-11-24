// Fail-closed, append-only approval for two precise browser test reconciliations.
// It never exempts the 176-file baseline or substitutes for runtime E2E.
import { createHash } from 'node:crypto';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const ensure = condition => {
  if (!condition) throw new Error('OWNER_PHASE6_E2E_INVALID');
};
const keys = value => Object.keys(value).sort().join(',');
const SOURCE = '957e9aab3673460ab70dd42f0d0566cf29608392';
const PARENT = 'd10767e0df88e853c7dd46e750a924e571458f88ec2282f59fff83972db4327a';
const CHANGES = [
  {
    path: 'tests/e2e/ephemeral/core-operational-ui.spec.ts',
    previousSha256: '3baed6ea0468c286d86c04c96004b35c0604cda935d04bdad4ff597306099af2',
    approvedSha256: '2bef9713f50536af326219f83fd4b7a567d3cb394b070f7a512ac2f819f65008',
    classification: 'DELIVERY_RECEIPT_VISIBLE_ACCENT_COMPATIBILITY',
    evidence: ['LOCAL_CHROMIUM_50_TESTS_33_PASS_17_FAIL', 'REAL_RECEIPT_TEXT_UNCHANGED', 'ACCENT_REGEX_EXACT_SCOPE'],
  },
  {
    path: 'tests/e2e/ephemeral/kitchen-tv-served.spec.ts',
    previousSha256: '90a357639f0b3be375156194c41856798c545d6182a7fb17aecff5e0ae1cd849',
    approvedSha256: 'f65fc271698bfb98a59222bba4c8678b0e3b5517436d1fc950f130765be250cc',
    classification: 'KDS_SANITIZED_PROJECTION_FIFO_NATIVE_AUDIO_CONTRACT',
    evidence: ['LOCAL_CHROMIUM_50_TESTS_33_PASS_17_FAIL', 'KITCHEN_NETWORK_PROJECTION_PRIVACY_VERIFIED', 'REAL_BUFFER_AUDIO_AND_OSCILLATOR_PROBE', 'VIEWPORT_TICKET_IDENTITY_RECONCILED'],
  },
];

export function verifyPhase6E2eAmendment(approval, readCurrent, readHistorical) {
  ensure(approval && typeof approval === 'object' && !Array.isArray(approval));
  ensure(keys(approval) === 'approvalId,changes,parentApprovalSha256,schemaVersion,sourceCommit');
  ensure(approval.schemaVersion === 1);
  ensure(approval.approvalId === 'preprod-unified-phase6-e2e-runtime-contract-20261123-v1');
  ensure(approval.parentApprovalSha256 === PARENT && approval.sourceCommit === SOURCE);
  ensure(Array.isArray(approval.changes) && approval.changes.length === CHANGES.length);
  for (let i = 0; i < CHANGES.length; i++) {
    const expected = CHANGES[i];
    const actual = approval.changes[i];
    ensure(actual && typeof actual === 'object' && !Array.isArray(actual));
    ensure(keys(actual) === 'approvedSha256,classification,evidence,path,previousSha256,reason');
    for (const field of ['path', 'previousSha256', 'approvedSha256', 'classification']) {
      ensure(actual[field] === expected[field]);
    }
    ensure(JSON.stringify(actual.evidence) === JSON.stringify(expected.evidence));
    ensure(typeof actual.reason === 'string' && actual.reason.length >= 100 && actual.reason.length <= 480);
    ensure(!actual.reason.includes('/home/') && !actual.reason.includes('/Users/') && !actual.reason.includes('@'));
    let before, after;
    try {
      before = readHistorical(SOURCE, expected.path);
      after = readCurrent(expected.path);
    } catch {
      throw new Error('OWNER_PHASE6_E2E_SOURCE_UNAVAILABLE');
    }
    ensure(hash(before) === expected.previousSha256);
    ensure(hash(after) === expected.approvedSha256);
    ensure(hash(after) !== hash(before));
  }
  return { status: 'PASS', parentApprovalSha256: PARENT, sourceCommit: SOURCE, reviewedPaths: CHANGES.length };
}
