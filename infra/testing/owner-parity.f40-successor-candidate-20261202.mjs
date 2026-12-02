import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const manifestSha256 = '080e97b38b09919c8a8e7d24283ef264b237134e24457fe54f6429d93d0d3e23';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const layoutPath = 'apps/web/src/features/pos/PosActiveOrdersPanel.tsx';

// Evidence only. Do not pass this result or its readers to the active guards.
export function verifyF40SuccessorCandidate(manifestBytes, { readBlob, readCurrent, readDelta, readParents }) {
  assert.equal(sha256(manifestBytes), manifestSha256, 'F40_MANIFEST_INVALID');
  const { roles, parent, draft, changes } = JSON.parse(manifestBytes);
  const { predecessor, candidate, candidateParent, draftCommit } = roles;

  assert.deepEqual(readParents(candidate), [candidateParent], 'F40_CANDIDATE_PARENT_INVALID');
  assert.deepEqual(readParents(draftCommit), [candidate], 'F40_DRAFT_PARENT_INVALID');
  const scope = changes.map(({ path, status, priorMode, candidateMode }) => ({ path, status, priorMode, candidateMode }));
  assert.deepEqual(readDelta(predecessor, candidate), scope, 'F40_CANDIDATE_SCOPE_INVALID');
  assert.deepEqual(readDelta(candidateParent, candidate), scope.filter(({ path }) => path === layoutPath),
    'F40_FUNCTIONAL_COMMIT_SCOPE_INVALID');

  const parentBytes = readBlob(predecessor, parent.path)?.bytes;
  assert.ok(parentBytes && sha256(parentBytes) === parent.sha256, 'F40_PARENT_INVALID');
  const currentParent = readCurrent(parent.path)?.bytes;
  assert.ok(currentParent && sha256(currentParent) === parent.sha256, 'F40_CURRENT_PARENT_INVALID');
  const draftBytes = readBlob(draftCommit, draft.path)?.bytes;
  assert.ok(draftBytes && sha256(draftBytes) === draft.sha256, 'F40_DRAFT_INVALID');
  const pendingDraft = JSON.parse(draftBytes);
  assert.equal(pendingDraft.sourceCommit, predecessor, 'F40_DRAFT_PREDECESSOR_INVALID');
  assert.equal(pendingDraft.parentApprovalSha256, parent.sha256, 'F40_DRAFT_CHAIN_INVALID');

  const classifications = {};
  for (const entry of changes) {
    const { path, status, priorMode, candidateMode, priorSha256, candidateSha256, draftRelation } = entry;
    const preimage = readBlob(predecessor, path);
    if (status === 'A') {
      assert.ok(preimage === null, `F40_UNEXPECTED_PREIMAGE: ${path}`);
    } else {
      assert.ok(preimage?.mode === priorMode && sha256(preimage.bytes) === priorSha256, `F40_PREIMAGE_INVALID: ${path}`);
    }
    const image = readBlob(candidate, path);
    assert.ok(image?.mode === candidateMode && sha256(image.bytes) === candidateSha256, `F40_CANDIDATE_INVALID: ${path}`);
    const current = readCurrent(path);
    assert.ok(current?.mode === candidateMode && sha256(current.bytes) === candidateSha256, `F40_CURRENT_INVALID: ${path}`);
    const reviewed = pendingDraft.changes.find(change => change.path === path);
    if (reviewed) assert.equal(reviewed.previousSha256, priorSha256, `F40_DRAFT_PREIMAGE_INVALID: ${path}`);
    const relation = reviewed
      ? (reviewed.approvedSha256 === candidateSha256 ? 'EXACT_DRAFT_MATCH' : 'DRAFT_HASH_CONFLICT')
      : (path === layoutPath ? 'FUNCTIONAL_SHA_DELTA_ONLY' : 'NOT_IN_DRAFT');
    assert.equal(relation, draftRelation, `F40_CLASSIFICATION_INVALID: ${path}`);
    classifications[relation] = (classifications[relation] ?? 0) + 1;
  }

  return Object.freeze({
    identity: 'MATCH',
    sourceApproval: 'PENDING_INDEPENDENT_REVIEW',
    historicalReplay: 'BLOCKED',
    runtimeCertification: 'NOT_EVALUATED',
    paths: changes.length,
    classifications: Object.freeze(classifications),
  });
}
