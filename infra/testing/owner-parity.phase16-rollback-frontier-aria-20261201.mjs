// Exact successor source review; no production or functional acceptance.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const EXPECTED = {
  "schemaVersion": 1,
  "approvalId": "preprod-phase16-rollback-frontier-aria-20261201-v1",
  "sourceCommit": "f13143d1b42b11308fdb0832be72e3e0f76ca45b",
  "parentApprovalSha256": "e59387ea341e306ae458c619cb0e2371d8269ea06ee2a58690ff5f17a4fd934d",
  "reviewScope": "EXACT_SOURCE_IDENTITY_ONLY_RUNTIME_CERTIFICATION_PENDING",
  "changes": [
    {
      "path": ".github/workflows/ci.yml",
      "previousSha256": "d93dbfddacedfd69e80dc6cc10905b7e32be822bb961b5a50d5e36709c2b561c",
      "approvedSha256": "03b6ccd4954c44d2874e6b0b1b4fc49d0a4ba7f19bc429f7977ca935e43a78f1"
    },
    {
      "path": "infra/release/canary-deploy-config.test.mjs",
      "previousSha256": "bbcad07c1ca83b3a5f9f4b8ecf82e818dfd96eeb7c0775c8a67df41d0d076df8",
      "approvedSha256": "56a2eeeeeaad8fe9af5e2c4c406fec453b8fba6644990b95b07d8b38edb51833"
    },
    {
      "path": "apps/web/src/components/sale-counters.tsx",
      "previousSha256": "5005b57d3eff8dbef065815f68c263fa9a78e5322ac751fff00ac8620af305af",
      "approvedSha256": "c7f3c42b79ace1337464f1ca488217972b4b99a81334cb75bc528ec6e1a729b6"
    },
    {
      "path": "apps/web/tests/pos-adaptive.browser.test.mjs",
      "previousSha256": "273967faa4d7824cd5ed909066e9ccd67d53cbcf5dfc423fc9b73c3238e4361e",
      "approvedSha256": "aee3f92e515ec448d1eb7cad540be1d307e25fef300a26b8f17a2a2a609a6d6a"
    },
    {
      "path": "apps/web/src/app/(app)/cash/page.tsx",
      "previousSha256": "064fdd2e9ee073461e7033e08b09f745c9a8519686934114f7b3242b0788c84c",
      "approvedSha256": "cdc1d037d854068ac33c25d2da66a5044420a71d873e457165e7debcbeba4b24"
    },
    {
      "path": "tests/e2e/ephemeral/mobile.spec.ts",
      "previousSha256": "0f559db407c58b1259a6df1268a96f29b685332e5b5f7f50797aa56800a09fec",
      "approvedSha256": "442c20230f87d9791bccfe4acd234f0bac59d07a92df4caf86e5595e22549a71"
    }
  ]
};
export function verifyPhase16(approval, readCurrent, readHistorical, parentBytes) {
  assert.deepEqual(approval, EXPECTED, 'OWNER_PHASE16_SCOPE_INVALID');
  assert.equal(sha(parentBytes), EXPECTED.parentApprovalSha256, 'OWNER_PHASE16_PARENT_INVALID');
  const previous = new Map();
  for (const entry of EXPECTED.changes) {
    assert.equal(sha(readCurrent(entry.path)), entry.approvedSha256, 'OWNER_PHASE16_CURRENT_INVALID: '+entry.path);
    const bytes = readHistorical(EXPECTED.sourceCommit, entry.path);
    assert.equal(sha(bytes), entry.previousSha256, 'OWNER_PHASE16_HISTORY_INVALID: '+entry.path);
    previous.set(entry.path, Buffer.from(bytes));
  }
  return Object.freeze({status:'PASS', reviewedPaths:previous.size, readPrevious(path) {
    assert.ok(previous.has(path),'OWNER_PHASE16_UNKNOWN_PATH');
    return Buffer.from(previous.get(path));
  }});
}
