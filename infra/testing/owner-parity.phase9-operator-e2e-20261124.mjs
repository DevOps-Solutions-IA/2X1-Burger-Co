// Append-only exact-byte review of the operator E2E timeout remediation.
// This does not waive any earlier protected owner path or release gate.
import { createHash } from 'node:crypto';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const requirePin = condition => {
  if (!condition) throw new Error('OWNER_PHASE9_OPERATOR_E2E_INVALID');
};
const sortedKeys = object => Object.keys(object).sort().join(',');
const SOURCE = '812ad841159851dcf9d6970ae485d7fa23da15eb';
const PARENT = '304b33b227486d088341dfa935a00f027c08ee34610fcd852e437674ebe44a08';
const PATH = 'tests/e2e/ephemeral/operator-console.spec.ts';
const PREVIOUS = 'fe1649f24ec305cadbd6223bc84a9ad85473f335da4586e6d00b26235e22d4f6';
const APPROVED = '46edcffab6cea5822073d92d236812396efabeedf16dd4c74e3b908d03abb67c';

export function verifyPhase9OperatorE2eApproval(approval, readCurrent, readHistorical) {
  requirePin(approval && typeof approval === 'object' && !Array.isArray(approval));
  requirePin(sortedKeys(approval) === 'approvalId,changes,parentApprovalSha256,schemaVersion,sourceCommit');
  requirePin(approval.schemaVersion === 1 &&
    approval.approvalId === 'preprod-phase9-operator-e2e-timeout-remediation-20261124-v1');
  requirePin(approval.sourceCommit === SOURCE && approval.parentApprovalSha256 === PARENT);
  requirePin(Array.isArray(approval.changes) && approval.changes.length === 1);
  const [change] = approval.changes;
  requirePin(change && typeof change === 'object' && !Array.isArray(change));
  requirePin(sortedKeys(change) === 'approvedSha256,classification,evidence,mode,path,previousSha256,reason');
  requirePin(change.path === PATH && change.mode === 'MODIFIED' &&
    change.previousSha256 === PREVIOUS && change.approvedSha256 === APPROVED &&
    change.classification === 'INDEPENDENT_OPERATOR_ROUTE_CRM_RESPONSIVE_SECURITY_AND_LOGOUT_E2E');
  requirePin(JSON.stringify(change.evidence) === JSON.stringify([
    'GITHUB_CI_45456029582_49_PASS_ONE_30S_TIMEOUT',
    'OPERATOR_VIEWPORT_LINE_81_GLOBAL_TIMEOUT',
    'EIGHTEEN_AUTHENTICATED_ROUTES_INDEPENDENT',
    'FOUR_CRM_VIEWPORTS_INDEPENDENT',
    'NO_RETRIES_SKIPS_TIMEOUT_INCREASE_OR_RUNTIME_BYPASS',
  ]));
  requirePin(typeof change.reason === 'string' &&
    change.reason.length >= 120 && change.reason.length <= 650 &&
    !change.reason.includes('/home/') && !change.reason.includes('/Users/'));
  let current, historical;
  try { current = readCurrent(PATH); }
  catch { throw new Error('OWNER_PHASE9_OPERATOR_E2E_SOURCE_UNAVAILABLE'); }
  try { historical = readHistorical(SOURCE, PATH); }
  catch { throw new Error('OWNER_PHASE9_OPERATOR_E2E_HISTORY_UNAVAILABLE'); }
  requirePin(historical !== null && sha256(historical) === PREVIOUS &&
    sha256(current) === APPROVED && sha256(historical) !== sha256(current));
  return { status: 'PASS', parentApprovalSha256: PARENT, sourceCommit: SOURCE, reviewedPaths: 1 };
}
