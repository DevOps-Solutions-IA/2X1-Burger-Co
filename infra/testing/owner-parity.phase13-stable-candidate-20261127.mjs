import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const BASE = 'bf1c42400c270bca20395c3646c12014021c1f63';
const CANDIDATE = '532b29598ede41bc84cc159576f833768270d8f5';

const MANIFEST_PIN = 'fb407cb5e3e7909e0eb8a6ebcfbcb708418672f6fe5d772043f7011ef5bbb03e';

const sha = bytes =>
  createHash('sha256').update(bytes).digest('hex');

export function createStableCandidateGuard(root, readActual) {
  const git = (...args) => execFileSync('git', args, {
    cwd: root,
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const bytes = readFileSync(new URL(
    './owner-parity.phase13-stable-candidate-20261127.json',
    import.meta.url
  ));

  assert.equal(sha(bytes), MANIFEST_PIN);

  const manifest = JSON.parse(bytes.toString('utf8'));

  assert.equal(manifest.baselineCommit, BASE);
  assert.equal(manifest.candidateCommit, CANDIDATE);
  assert.equal(manifest.scope, 'SOURCE_IDENTITY_ONLY');
  assert.equal(manifest.functionalCertification, 'PENDING');
  assert.equal(manifest.changes.length, 67);

  git('merge-base', '--is-ancestor', BASE, CANDIDATE);

  const diff = git(
    'diff', '--no-renames', '--name-status',
    '-z', BASE, CANDIDATE
  ).toString('utf8').split('\0');

  assert.equal(diff.pop(), '');

  const expected = [];

  for (let i = 0; i < diff.length; i += 2) {
    expected.push([diff[i], diff[i + 1]]);
  }

  assert.deepEqual(
    manifest.changes.map(e => [e.status, e.path]),
    expected
  );

  const entries = new Map();
  const historical = new Map();

  for (const entry of manifest.changes) {
    assert.ok(!entries.has(entry.path));
    assert.ok(['A', 'M'].includes(entry.status));

    const candidate = git(
      'show', `${CANDIDATE}:${entry.path}`
    );

    assert.equal(sha(candidate), entry.candidateSha256);

    if (entry.status === 'M') {
      const previous = git(
        'show', `${BASE}:${entry.path}`
      );

      assert.equal(sha(previous), entry.previousSha256);
      historical.set(entry.path, previous);
    } else {
      assert.equal(entry.previousSha256, null);
    }

    entries.set(entry.path, Object.freeze(entry));
  }

  function verifyPath(path, reader = readActual) {
    const entry = entries.get(path);

    assert.ok(entry, `PHASE13_UNKNOWN_PATH: ${path}`);

    assert.equal(
      sha(reader(path)),
      entry.candidateSha256,
      `PHASE13_SOURCE_INVALID: ${path}`
    );
  }

  function verifyAll(reader = readActual) {
    for (const path of entries.keys()) {
      verifyPath(path, reader);
    }

    return entries.size;
  }

  function readLegacy(path) {
    if (!entries.has(path)) return readActual(path);

    verifyPath(path);

    assert.ok(
      historical.has(path),
      `PHASE13_NO_HISTORICAL_SOURCE: ${path}`
    );

    return Buffer.from(historical.get(path));
  }

  return Object.freeze({
    verifyAll,
    verifyPath,
    readLegacy,
    paths: Object.freeze([...entries.keys()]),
  });
}
