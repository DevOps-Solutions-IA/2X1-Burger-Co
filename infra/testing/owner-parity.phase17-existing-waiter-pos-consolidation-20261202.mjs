// Exact existing-source consolidation. No runtime or deployment approval.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const EXPECTED = {
  "schemaVersion": 1,
  "approvalId": "preprod-phase17-existing-waiter-pos-consolidation-20261202-v1",
  "sourceCommit": "75295fcc9076afd29221543f9c1e64834da42849",
  "parentApprovalSha256": "d20beebb197a0c0d5bd7f13c931de12ed27f0e0cd827f07cbe8f7a747b9fa3b8",
  "reviewScope": "EXACT_SOURCE_IDENTITY_ONLY_RUNTIME_CERTIFICATION_PENDING",
  "changes": [
    {
      "path": "apps/web/src/app/(waiter)/waiter/page.client.tsx",
      "previousSha256": "c6af2da0caa74c72df80208aa7fa7534bd2afb575890b8243bc7fc79baca9445",
      "approvedSha256": "eb70b1a545cf38a08160c48e5fbec310f5093650c4f5fb25cc1364dc297653a8"
    },
    {
      "path": "apps/web/src/features/pos/PosOrderMetadataPanel.tsx",
      "previousSha256": "35f26eccb48c5e74798d0688dd4a48f91af1c09d3df5ee6116e148f4c258f5a6",
      "approvedSha256": "53b3134d599692bce7512812c8578ea061817caedac03e745bf09eb93e7d0316"
    },
    {
      "path": "apps/web/src/features/waiter/waiter-catalog.ts",
      "previousSha256": "8d80beba2b95fa7a41fd334d1ea083f24ced8a8333a9891e81a95a6e31451489",
      "approvedSha256": "33054954180c5a7907390c91a08ae1ac2e68e6d18fd879ac537ea0bc0759d725"
    },
    {
      "path": "apps/web/tests/waiter-catalog.test.mjs",
      "previousSha256": "eda721226a70c8b9f44fc4cb2635fbc527ab5827ea0ea47e7a82238b01524234",
      "approvedSha256": "2568e286108ec0002d8050cb57d30a9e3927797b9299a26d3d64bcfa8af198b8"
    },
    {
      "path": "apps/web/tests/waiter-served.test.mjs",
      "previousSha256": "4bf253f8dd70e8ee4d726b56884204b36eb4da342d235f930ec3753f3618cef3",
      "approvedSha256": "a7dfb2f6601d31ea8b04694bdb2d22dfb11af397760aae5df024985fb5748931"
    }
  ]
};
export function verifyPhase17(approval, readCurrent, readHistorical, parentBytes) {
  assert.deepEqual(approval, EXPECTED, 'OWNER_PHASE17_SCOPE_INVALID');
  assert.equal(sha(parentBytes), EXPECTED.parentApprovalSha256, 'OWNER_PHASE17_PARENT_INVALID');
  const previous = new Map();
  for (const entry of EXPECTED.changes) {
    assert.equal(sha(readCurrent(entry.path)), entry.approvedSha256, 'OWNER_PHASE17_CURRENT_INVALID: '+entry.path);
    const bytes = readHistorical(EXPECTED.sourceCommit, entry.path);
    assert.equal(sha(bytes), entry.previousSha256, 'OWNER_PHASE17_HISTORY_INVALID: '+entry.path);
    previous.set(entry.path, Buffer.from(bytes));
  }
  return Object.freeze({status:'PASS', reviewedPaths:previous.size, readPrevious(path) {
    assert.ok(previous.has(path),'OWNER_PHASE17_UNKNOWN_PATH');
    return Buffer.from(previous.get(path));
  }});
}
