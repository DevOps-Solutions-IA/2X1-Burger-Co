import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const BASELINE = '7c123724047ccdc8c023d9c6b7a01940368b07c4';
const PUBLISHED = '216688b31998a28e02e78e85a046122d99ed2589';
const CANDIDATE = 'c3989a4667983a24cec45b2b14c570af849ee4b1';
const MANIFEST_SHA256 = '0ca1a2b298112a29bfbb58ba633e3ac1086094e7d32664a217faa7613968b70b';
const manifestUrl = new URL('./owner-parity.successor-review-20261130.json', import.meta.url);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function createSuccessorReview(root, readCurrent, manifestBytes = readFileSync(manifestUrl)) {
  assert.equal(sha256(manifestBytes), MANIFEST_SHA256, 'SUCCESSOR_REVIEW_MANIFEST_INVALID');
  const manifest = JSON.parse(manifestBytes);
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.reviewStatus, 'AUTHORIZED_SOURCE_INTEGRATION_ONLY');
  assert.equal(manifest.scope, 'F36_OWNER_PARITY_SOURCE_IDENTITY');
  assert.equal(manifest.deploymentAuthorization, false);
  assert.equal(manifest.historical, BASELINE);
  assert.equal(manifest.published, PUBLISHED);
  assert.equal(manifest.candidate, CANDIDATE);

  const git = (...args) => execFileSync('git', args, {
    cwd: root, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const gitFile = (commit, path) => git('show', `${commit}:${path}`);
  git('merge-base', '--is-ancestor', BASELINE, PUBLISHED);
  git('merge-base', '--is-ancestor', PUBLISHED, CANDIDATE);

  for (const parent of manifest.parentChain) {
    assert.equal(sha256(gitFile(BASELINE, parent.path)), parent.sha256, 'SUCCESSOR_PARENT_HISTORY_INVALID');
    assert.equal(sha256(gitFile(CANDIDATE, parent.path)), parent.sha256, 'SUCCESSOR_PARENT_SOURCE_INVALID');
    const expectedCurrent = parent.path === 'infra/testing/owner-parity.test.mjs'
      ? manifest.integratedGuardSha256 : parent.sha256;
    assert.equal(sha256(readCurrent(parent.path)), expectedCurrent, 'SUCCESSOR_PARENT_CURRENT_INVALID');
  }

  const entries = new Map();
  const historical = new Map();
  for (const entry of manifest.changes) {
    assert.ok(!entries.has(entry.path), 'SUCCESSOR_DUPLICATE_PATH');
    assert.equal(sha256(gitFile(CANDIDATE, entry.path)), entry.afterSha256, 'SUCCESSOR_CANDIDATE_INVALID');
    if (entry.status === 'M') {
      const source = gitFile(BASELINE, entry.path);
      assert.equal(sha256(source), entry.beforeSha256, 'SUCCESSOR_HISTORY_INVALID');
      assert.notEqual(entry.beforeSha256, entry.afterSha256);
      historical.set(entry.path, source);
    } else {
      assert.equal(entry.status, 'A');
      assert.equal(entry.beforeSha256, null);
      assert.equal(git('ls-tree', '--name-only', BASELINE, '--', entry.path).toString(), '');
    }
    entries.set(entry.path, entry.afterSha256);
  }

  function verifyPath(path, reader = readCurrent) {
    assert.ok(entries.has(path), 'SUCCESSOR_REVIEW_UNKNOWN_PATH');
    assert.equal(sha256(reader(path)), entries.get(path), `SUCCESSOR_REVIEW_SOURCE_INVALID: ${path}`);
  }

  function verifyAll() {
    for (const path of entries.keys()) verifyPath(path);
    return entries.size;
  }

  function readForHistoricalReplay(path) {
    if (!historical.has(path)) return readCurrent(path);
    verifyPath(path);
    return Buffer.from(historical.get(path));
  }

  return Object.freeze({
    paths: Object.freeze([...entries.keys()]),
    verifyPath,
    verifyAll,
    readForHistoricalReplay,
  });
}
