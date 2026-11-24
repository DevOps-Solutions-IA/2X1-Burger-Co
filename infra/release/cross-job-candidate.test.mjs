import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { candidateIdentity, verifyCandidateIdentity } from './cross-job-candidate.mjs';

const sha = 'a'.repeat(40);
const hash = 'sha256:' + 'b'.repeat(64);
function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'quota-independent-ci-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifest = {
    commitSha: sha, gitCommit: sha, dirtyBuild: false, environment: 'staging',
    buildId: '1.2.3-abcdef123456-1800000000',
    safetyFlags: { realSendingEnabled: false, autoReplyEnabled: false, productionEnabled: false },
  };
  const record = {
    manifest,
    provenance: { type: 'retained-local-image-runtime-equivalence', registryManifestDigest: null, registryPushAuthorized: false },
    api: { tag: 'inventory-fastfood-api:' + manifest.buildId, contentDigest: hash, configDigest: hash,
      runtimeRootfsDigest: hash, sbomDigest: '' },
    web: { tag: 'inventory-fastfood-web:' + manifest.buildId, contentDigest: hash, configDigest: hash,
      runtimeRootfsDigest: hash, sbomDigest: '' },
  };
  writeFileSync(path.join(dir, 'release-manifest.json'), JSON.stringify(manifest));
  writeFileSync(path.join(dir, 'sbom.cdx.json'), '{"bomFormat":"CycloneDX"}');
  for (const target of ['api', 'web']) {
    const bytes = Buffer.from(JSON.stringify({ type: target, bomFormat: 'CycloneDX' }));
    writeFileSync(path.join(dir, target + '-sbom.cdx.json'), bytes);
    record[target].sbomDigest = 'sha256:' + (awaitHash(bytes));
  }
  const file = path.join(dir, 'artifact-record.json');
  function save() { writeFileSync(file, JSON.stringify(record)); }
  save();
  return { file, dir, manifest, record, save };
}
import { createHash } from 'node:crypto';
function awaitHash(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

test('exact, isolated candidate passes deterministic cross-job SHA256 identity', t => {
  const f = fixture(t);
  const first = candidateIdentity(f.file, sha);
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.equal(first, candidateIdentity(f.file, sha));
  assert.equal(verifyCandidateIdentity(f.file, first, sha), first);
  const emit = spawnSync(process.execPath, [new URL('./cross-job-candidate.mjs', import.meta.url).pathname, 'emit', f.file, sha], { encoding: 'utf8' });
  assert.equal(emit.status, 0, emit.stderr);
  assert.equal(emit.stdout.trim(), 'candidate_sha256=' + first);
});
test('wrong SHA, incomplete provenance, or unauthorized sending fail closed', t => {
  const f = fixture(t);
  const identity = candidateIdentity(f.file, sha);
  assert.throws(() => verifyCandidateIdentity(f.file, '0'.repeat(64), sha), /identity mismatch/);
  assert.throws(() => candidateIdentity(f.file, 'c'.repeat(40)), /commit mismatch/);
  f.record.manifest.safetyFlags.realSendingEnabled = true;
  f.save();
  assert.throws(() => candidateIdentity(f.file, sha), /real messaging/);
  f.record.manifest.safetyFlags.realSendingEnabled = false;
  f.record.provenance.registryPushAuthorized = true;
  f.save();
  assert.throws(() => candidateIdentity(f.file, sha), /provenance/);
  assert.match(identity, /^[a-f0-9]{64}$/);
});
test('manifest, local SBOM, runtime rootfs and tags must match the attested build', t => {
  const f = fixture(t);
  const before = candidateIdentity(f.file, sha);
  f.record.api.runtimeRootfsDigest = 'sha256:' + 'c'.repeat(64);
  f.save();
  assert.throws(() => verifyCandidateIdentity(f.file, before, sha), /identity mismatch/);
  f.record.api.runtimeRootfsDigest = hash;
  f.record.web.tag += '-unapproved';
  f.save();
  assert.throws(() => candidateIdentity(f.file, sha), /tag mismatch/);
  f.record.web.tag = 'inventory-fastfood-web:' + f.manifest.buildId;
  f.save();
  writeFileSync(path.join(f.dir, 'api-sbom.cdx.json'), '{"tampered":true}');
  assert.throws(() => candidateIdentity(f.file, sha), /SBOM checksum mismatch/);
  writeFileSync(path.join(f.dir, 'release-manifest.json'), '{"tampered":true}');
  assert.throws(() => candidateIdentity(f.file, sha), /manifest bytes mismatch/);
});
test('missing candidate digest and corrupt record cannot pass as green', t => {
  const f = fixture(t);
  assert.throws(() => verifyCandidateIdentity(f.file, '', sha), /missing or malformed/);
  assert.throws(() => verifyCandidateIdentity(f.file, 'not-a-digest', sha), /missing or malformed/);
  writeFileSync(f.file, '{}');
  assert.throws(() => candidateIdentity(f.file, sha));
});
