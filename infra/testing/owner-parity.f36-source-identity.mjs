import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const BASE = '0505b34cd9c92366959b393fb1a8b7d980ec7831';
const PIN = 'd558550f0195fb0e0d1f7fb8ed8339efbc6f8e9cab0db480e556d1950a08bb1c';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const manifestBytes = readFileSync(new URL('./owner-parity.f36-source-identity-20261129.json', import.meta.url));

export function createF36SourceGuard(root, readActual) {
  assert.equal(sha(manifestBytes), PIN, 'F36_MANIFEST_INVALID');
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.baseCommit, BASE);
  assert.equal(manifest.scope, 'F36_SOURCE_IDENTITY_ONLY');
  assert.equal(manifest.functionalCertification, 'PENDING');
  assert.equal(manifest.changes.length, 15);
  const entries = new Map();
  const historical = new Map();
  const git = (...args) => execFileSync('git', args, {
    cwd: root, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const entry of manifest.changes) {
    assert.ok(!entries.has(entry.path));
    assert.match(entry.path, /^apps\/api\/src\/modules\/(cash-register|ingredients|inventory|whatsapp-channel)\/[a-zA-Z0-9_./-]+$/);
    assert.ok(!entry.path.split('/').includes('..'));
    assert.match(entry.candidateSha256, /^[a-f0-9]{64}$/);
    assert.ok(['A', 'M'].includes(entry.status));
    if (entry.status === 'M') {
      const old = git('show', BASE + ':' + entry.path);
      assert.equal(sha(old), entry.previousSha256);
      assert.notEqual(entry.previousSha256, entry.candidateSha256);
      historical.set(entry.path, old);
    } else {
      assert.equal(entry.previousSha256, null);
      assert.equal(git('ls-tree', '--name-only', BASE, '--', entry.path).toString().trim(), '');
    }
    entries.set(entry.path, Object.freeze(entry));
  }
  function verifyPath(path, reader = readActual) {
    const entry = entries.get(path);
    assert.ok(entry, 'F36_UNKNOWN_PATH');
    assert.equal(sha(reader(path)), entry.candidateSha256, 'F36_SOURCE_INVALID: ' + path);
  }
  function verifyAll(reader = readActual) {
    for (const path of entries.keys()) verifyPath(path, reader);
    return entries.size;
  }
  // Only historical guard reads are adapted, and only after exact current-byte verification.
  function readLegacy(path) {
    if (!entries.has(path)) return readActual(path);
    verifyPath(path);
    assert.ok(historical.has(path), 'F36_NO_HISTORICAL_SOURCE');
    return Buffer.from(historical.get(path));
  }
  return Object.freeze({ verifyPath, verifyAll, readLegacy, paths: Object.freeze([...entries.keys()]) });
}
