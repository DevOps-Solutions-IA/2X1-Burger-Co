// Append-only, byte-exact owner review for a real WCAG disabled-button contrast fix.
import { createHash } from 'node:crypto';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const ensure = yes => { if (!yes) throw new Error('OWNER_PHASE10_BUTTON_CONTRAST_INVALID'); };
const keys = obj => Object.keys(obj).sort().join(',');
const SOURCE = '0a2422fc431517c8bb828c7ea756b0bc0bc0608f';
const PARENT = '6dff23f97fadc5d8db846291833182e01d5de7193f3ee8850a404c8eacb32e9b';
const EXACT = [
  {
    path: 'apps/web/src/components/ui/button.tsx', mode: 'MODIFIED',
    previousSha256: '900ce3a28726b19a2467360c8b9fd051ccbf5fae122f2e6b8ab092c3bfdd2726',
    approvedSha256: '406e27e0ae4d3cda84c0fe12d675bc6bfe06330ae320d3412bf6653b5b49b9ee',
    classification: 'CONTRAST_SAFE_DISABLED_VARIANTS_IN_DESIGN_SYSTEM',
    evidence: ['LOCAL_CHROMIUM_74_TESTS_73_PASS_ONE_WCAG_CONTRAST_FAIL',
      'AXE_TRACE_DISABLED_REFRESH_OPACITY_HALF', 'ALL_BUTTON_VARIANTS_KEEP_OPAQUE_HIGH_CONTRAST_TEXT',
      'NO_RELEASE_FLAGS_OR_SERVER_BEHAVIOR_CHANGED'],
  },
  {
    path: 'tests/e2e/ephemeral/disabled-button-contrast.spec.ts', mode: 'CREATED',
    previousSha256: null,
    approvedSha256: '346155a75aeed22ef945dbffbc80da82534ad632446224f87253f7952b10e836',
    classification: 'REAL_BROWSER_DISABLED_READABILITY_AND_WCAG_REGRESSION',
    evidence: ['REAL_CHROMIUM_VIEWPORT_INBOX', 'COMPUTED_RGB_WCAG_4_5_THRESHOLD',
      'DISABLED_NATIVE_CONTROL_OPACITY_ONE', 'RE_ENABLED_SCREEN_AUDITED_BY_AXE'],
  },
];

export function verifyPhase10ButtonContrastApproval(approval, readCurrent, readHistorical) {
  ensure(approval && typeof approval === 'object' && !Array.isArray(approval));
  ensure(keys(approval) === 'approvalId,changes,parentApprovalSha256,schemaVersion,sourceCommit');
  ensure(approval.schemaVersion === 1);
  ensure(approval.approvalId === 'preprod-phase10-button-wcag-disabled-20261124-v1');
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
    ensure(!actual.reason.includes('/home/') && !actual.reason.includes('/Users/'));
    let current, historical;
    try { current = readCurrent(expected.path); }
    catch { throw new Error('OWNER_PHASE10_BUTTON_CONTRAST_SOURCE_UNAVAILABLE'); }
    try { historical = readHistorical(SOURCE, expected.path); }
    catch { throw new Error('OWNER_PHASE10_BUTTON_CONTRAST_HISTORY_UNAVAILABLE'); }
    ensure(hash(current) === expected.approvedSha256);
    if (expected.mode === 'MODIFIED') {
      ensure(historical !== null && hash(historical) === expected.previousSha256);
      ensure(hash(current) !== hash(historical));
    } else {
      ensure(historical === null && expected.previousSha256 === null);
    }
  }
  return { status: 'PASS', sourceCommit: SOURCE, parentApprovalSha256: PARENT, reviewedPaths: EXACT.length };
}
