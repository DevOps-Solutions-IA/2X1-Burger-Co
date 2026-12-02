// Exact, narrow source amendment for ws security remediation. No runtime or deployment approval.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const EXPECTED = {
  "schemaVersion": 1,
  "approvalId": "preprod-phase15-ws-security-fix-20261201-v1",
  "sourceCommit": "932dfacf7838daf8a7f600558c9c59da0d20eec0",
  "parentApprovalSha256": "3ef5cedc500855869682f65e8221b10661fa6092a49514204c9ad89afdd754ba",
  "reviewScope": "DEPENDENCY_SOURCE_IDENTITY_ONLY",
  "changes": [
    {
      "path": "package.json",
      "previousSha256": "59d1d1ba86c180d402fc66f85af25406917fd158b833e06c8256dc4f690aaeaa",
      "approvedSha256": "a8a204bb47cef217ee4e3bbba977452235d5530dc32e51293b823e7ef13fc188"
    },
    {
      "path": "pnpm-lock.yaml",
      "previousSha256": "b0e31127d47cca5827e060715d0c4afb41d7ac44d250f984d5fe130cc7b2032c",
      "approvedSha256": "1939d44fb5d7cb220090570561322200229686ffcec767abf2765129521a3313"
    }
  ]
};
export function verifyPhase15WsSecurityFix(approval, readCurrent, readHistorical, parentBytes) {
  assert.deepEqual(approval, EXPECTED, 'OWNER_PHASE15_SCOPE_INVALID');
  assert.equal(sha(parentBytes), EXPECTED.parentApprovalSha256, 'OWNER_PHASE15_PARENT_INVALID');
  const historical = new Map();
  for (const entry of EXPECTED.changes) {
    assert.equal(sha(readCurrent(entry.path)), entry.approvedSha256, 'OWNER_PHASE15_CURRENT_INVALID: '+entry.path);
    const previous = readHistorical(EXPECTED.sourceCommit, entry.path);
    assert.equal(sha(previous), entry.previousSha256, 'OWNER_PHASE15_HISTORY_INVALID: '+entry.path);
    historical.set(entry.path, Buffer.from(previous));
  }
  return Object.freeze({status:'PASS', reviewedPaths: historical.size,
    readPrevious(path) {
      assert.ok(historical.has(path), 'OWNER_PHASE15_UNKNOWN_PATH');
      return Buffer.from(historical.get(path));
    },
  });
}
