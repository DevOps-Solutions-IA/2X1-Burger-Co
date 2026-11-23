#!/usr/bin/env node
// Cross-job, quota-independent identity attestation: no registry push, cache or artifact upload.
import assert from 'node:assert/strict';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const sha256 = data => createHash('sha256').update(data).digest('hex');
const digestRe = /^sha256:[0-9a-f]{64}$/;
const commitRe = /^[0-9a-f]{40}$/;
const expectedProvenance = {
  type: 'retained-local-image-runtime-equivalence',
  registryManifestDigest: null,
  registryPushAuthorized: false,
};

export function candidateIdentity(recordPath, expectedCommit) {
  assert.match(expectedCommit, commitRe, 'expected source commit must be a full SHA-1');
  const record = JSON.parse(readFileSync(recordPath, 'utf8'));
  const folder = path.dirname(recordPath);
  assert.deepEqual(record.provenance, expectedProvenance, 'unexpected publication provenance');
  assert.equal(record.manifest?.commitSha, expectedCommit, 'candidate commit mismatch');
  assert.equal(record.manifest?.gitCommit, expectedCommit, 'manifest git identity mismatch');
  assert.equal(record.manifest?.dirtyBuild, false, 'dirty release is prohibited');
  assert.equal(record.manifest?.environment, 'staging', 'unexpected release environment');
  assert.equal(record.manifest?.safetyFlags?.realSendingEnabled, false, 'real messaging is prohibited');
  assert.equal(record.manifest?.safetyFlags?.autoReplyEnabled, false, 'automatic replies are prohibited');
  assert.equal(record.manifest?.safetyFlags?.productionEnabled, false, 'production enablement is prohibited');

  const manifestBytes = readFileSync(path.join(folder, 'release-manifest.json'));
  assert.deepEqual(JSON.parse(manifestBytes.toString('utf8')), record.manifest, 'manifest bytes mismatch');
  const id = record.manifest.buildId;
  assert.match(id, /^[a-zA-Z0-9._-]{12,128}$/, 'invalid candidate build ID');
  const selected = {
    schemaVersion: 1,
    commit: expectedCommit,
    buildId: id,
    manifestSha256: sha256(manifestBytes),
    sbomSha256: sha256(readFileSync(path.join(folder, 'sbom.cdx.json'))),
  };
  for (const target of ['api', 'web']) {
    const data = record[target];
    assert.equal(data?.tag, `inventory-fastfood-${target}:${id}`, `${target} candidate tag mismatch`);
    const stable = {};
    for (const key of ['contentDigest', 'configDigest', 'runtimeRootfsDigest', 'sbomDigest']) {
      assert.match(data[key], digestRe, `${target} ${key} missing or malformed`);
      stable[key] = data[key];
    }
    const sbomBytes = readFileSync(path.join(folder, `${target}-sbom.cdx.json`));
    assert.equal(stable.sbomDigest, `sha256:${sha256(sbomBytes)}`, `${target} SBOM checksum mismatch`);
    selected[target] = stable;
  }
  return sha256(JSON.stringify(selected));
}

export function verifyCandidateIdentity(recordPath, expectedDigest, expectedCommit) {
  assert.match(expectedDigest, /^[0-9a-f]{64}$/, 'missing or malformed upstream identity');
  const actual = candidateIdentity(recordPath, expectedCommit);
  assert.ok(timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expectedDigest, 'hex')),
    'cross-job candidate runtime identity mismatch');
  return actual;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [mode, file, value, commit] = process.argv.slice(2);
  if (mode === 'emit' && file && value && !commit) {
    process.stdout.write(`candidate_sha256=${candidateIdentity(file, value)}\n`);
  } else if (mode === 'verify' && file && value && commit) {
    process.stdout.write(`VERIFIED_CANDIDATE_SHA256=${verifyCandidateIdentity(file, value, commit)}\n`);
  } else {
    throw new Error('Usage: cross-job-candidate.mjs emit <record> <commit> | verify <record> <digest> <commit>');
  }
}
