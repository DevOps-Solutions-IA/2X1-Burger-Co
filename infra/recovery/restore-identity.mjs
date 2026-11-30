import assert from 'node:assert/strict';

// Recovery must prove runtime identity, not merely trust the manifest supplied by the caller.
export function verifyRestoredApiIdentity(actual, expected) {
  assert.ok(['test', 'staging', 'production'].includes(expected.environment), 'invalid expected environment');
  assert.match(expected.artifactDigest, /^sha256:[a-f0-9]{64}$/);
  assert.match(expected.commitSha, /^[a-f0-9]{40}$/);
  assert.ok(typeof expected.buildId === 'string' && expected.buildId.length > 0);
  assert.ok(Number.isSafeInteger(expected.migrationCount) && expected.migrationCount > 0);
  assert.equal(actual?.application, 'inventory-fastfood-api');
  for (const field of ['environment', 'buildId', 'artifactDigest', 'commitSha', 'migrationCount']) {
    assert.equal(actual?.[field], expected[field], `restore identity mismatch: ${field}`);
  }
  assert.equal(actual.releaseManifestVersion, 1);
  return Object.fromEntries(['environment', 'buildId', 'artifactDigest', 'commitSha', 'migrationCount'].map(field => [field, actual[field]]));
}
