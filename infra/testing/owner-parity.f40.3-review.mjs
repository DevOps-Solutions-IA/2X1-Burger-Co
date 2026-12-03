import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const predecessor = '75295fcc9076afd29221543f9c1e64834da42849';
const candidate = '053eedcb6408ca9823852b6d2e9056612ae926d6';
const dossierSha = '25b1129258cc8bc6a6e8e5a3f11e7ba9cd0717708d1b1ca16aed429d5dd8548f';
const guardPath = 'infra/testing/owner-parity.test.mjs';
const guardPreimageSha = 'ccfe5af067a099257ed81ba890ab00061b7bc2002e5cae37ebd2ace6586d7188';
const guardAdapterSha = '0ad3033c0fc697aaf0ff00dd86827963227be1f283ed9f77cdbd08b3c864a8e2';
const start = '// BEGIN F40.3 EXACT OWNER SUCCESSOR\n';
const end = '// END F40.3 EXACT OWNER SUCCESSOR\n';
const dossierUrl = new URL('./owner-parity.f40.3-review.json', import.meta.url);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function verifyGuard(bytes) {
  const source = bytes.toString('utf8');
  assert.ok(Buffer.from(source).equals(bytes), 'F403_GUARD_ENCODING');
  const begin = source.indexOf(start);
  const stop = source.indexOf(end);
  assert.ok(begin >= 0 && stop > begin && begin === source.lastIndexOf(start) &&
    stop === source.lastIndexOf(end), 'F403_GUARD_ADAPTER_SCOPE');
  assert.ok(source.slice(0, begin).endsWith('  return readFileSync(target);\n}\n\n'), 'F403_GUARD_ADAPTER_SCOPE');
  const after = stop + end.length;
  const adapter = source.slice(begin, after);
  const pin = /^const f403VerifierSha = '[a-f0-9]{64}';$/gm;
  assert.equal([...adapter.matchAll(pin)].length, 1, 'F403_GUARD_ADAPTER_SCOPE');
  const normalizedAdapter = adapter.replace(pin, "const f403VerifierSha = 'VERIFIER_SHA_PLACEHOLDER';");
  assert.equal(sha(normalizedAdapter), guardAdapterSha, 'F403_GUARD_ADAPTER_INVALID');
  const recovered = (source.slice(0, begin) + source.slice(after))
    .replace('function readCheckoutRepository(path) {', 'function readRawRepository(path) {');
  assert.equal(sha(recovered), guardPreimageSha, 'F403_GUARD_PREIMAGE_INVALID');
}

export function createF403Review(root, readCheckout, dossierBytes = readFileSync(dossierUrl)) {
  // The owner approved the exact dossier bytes, not editable approval flags.
  assert.equal(sha(dossierBytes), dossierSha, 'F403_DOSSIER_INVALID');
  const dossier = JSON.parse(dossierBytes);
  assert.equal(dossier.candidate, candidate);
  assert.equal(dossier.predecessor, predecessor);
  assert.equal(dossier.changes.length, 20);
  const groups = {};
  const changes = new Map(dossier.changes.map(item => {
    groups[item.group] = (groups[item.group] ?? 0) + 1;
    return [item.path, item];
  }));
  assert.equal(changes.size, 20);
  assert.deepEqual(groups, { FUNCTIONAL_SUCCESSOR: 17, PHASE15_DEPENDENCY_AMENDMENT: 2, TEST_AMENDMENT: 1 });
  const git = (...args) => execFileSync('git', args, {
    cwd: root, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const blob = id => git('cat-file', 'blob', id);
  git('merge-base', '--is-ancestor', predecessor, candidate);
  git('merge-base', '--is-ancestor', candidate, 'HEAD');
  const records = git('diff-tree', '-r', '--no-renames', '--raw', '--no-abbrev', '-z',
    predecessor, candidate).toString().split('\0');
  assert.equal(records.pop(), '');
  assert.equal(records.length, changes.size * 2, 'F403_GIT_SCOPE_INVALID');

  const previousBytes = new Map();
  for (let i = 0; i < records.length; i += 2) {
    const path = records[i + 1];
    const entry = changes.get(path);
    assert.ok(entry && !previousBytes.has(path), 'F403_GIT_SCOPE_INVALID');
    const { previous, proposed, status } = entry;
    assert.equal(records[i], `:${previous.mode} ${proposed.mode} ${previous.blob} ${proposed.blob} ${status}`,
      'F403_GIT_DELTA_INVALID');
    assert.equal(sha(blob(proposed.blob)), proposed.sha256, 'F403_CANDIDATE_INVALID');
    const earlier = status === 'A' ? null : blob(previous.blob);
    assert.equal(earlier === null ? null : sha(earlier), previous.sha256, 'F403_HISTORY_INVALID');
    previousBytes.set(path, earlier);
  }
  const guardBefore = git('show', `${predecessor}:${guardPath}`);
  assert.equal(sha(guardBefore), guardPreimageSha, 'F403_GUARD_HISTORY_INVALID');

  const mode = path => {
    const stat = lstatSync(resolve(root, path));
    return stat.isFile() ? (stat.mode & 0o111 ? '100755' : '100644') : 'NON_REGULAR';
  };
  function verifyCurrent(path, reader = readCheckout, readMode = mode) {
    const entry = changes.get(path);
    assert.ok(entry, 'F403_UNKNOWN_PATH');
    assert.equal(readMode(path), entry.proposed.mode, `F403_MODE_INVALID: ${path}`);
    assert.equal(sha(reader(path)), entry.proposed.sha256, `F403_CURRENT_INVALID: ${path}`);
  }
  function verifyAll() {
    for (const path of changes.keys()) verifyCurrent(path);
    assert.equal(mode('infra/testing/owner-parity.f40.3-review.mjs'), '100644', 'F403_VERIFIER_MODE_INVALID');
    assert.equal(mode('infra/testing/owner-parity.f40.3-review.json'), '100644', 'F403_DOSSIER_MODE_INVALID');
    assert.equal(mode(guardPath), '100644', 'F403_GUARD_MODE_INVALID');
    verifyGuard(readCheckout(guardPath));
    return changes.size;
  }
  function readPrevious(path) {
    if (path === guardPath) {
      verifyGuard(readCheckout(path));
      return Buffer.from(guardBefore);
    }
    if (!changes.has(path)) return readCheckout(path);
    verifyCurrent(path);
    const earlier = previousBytes.get(path);
    if (earlier === null) throw new Error('F403_NO_PREDECESSOR_FILE');
    return Buffer.from(earlier);
  }
  verifyAll();
  return Object.freeze({ paths: Object.freeze([...changes.keys()]), verifyCurrent, verifyAll, readPrevious });
}
