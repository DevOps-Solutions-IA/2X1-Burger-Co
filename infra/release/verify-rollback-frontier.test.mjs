import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { verifyRollbackFrontier } from './verify-rollback-frontier.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const hash = s => createHash('sha256').update(s).digest('hex');
const source = readFileSync(new URL('./verify-rollback-frontier.mjs', import.meta.url), 'utf8');
const c1 = '34babf150c860883a476af9e6015648ee892ff77';
const c2 = '67b5ed775d03fe5bbdab65e8d9f3ddd7d8f940e9';

function record(gitCommit, salt) {
  const inventory = Array.from({ length: 42 }, (_, i) => ({
    name: 'migration_' + String(i).padStart(3, '0'),
    checksum: hash('sql-' + i),
  }));
  const fingerprint = hash(JSON.stringify(inventory));
  return {
    manifest: {
      dirtyBuild: false, gitCommit, commitSha: gitCommit,
      buildId: 'release-' + salt, migrationInventory: inventory,
      schemaMigrationCount: inventory.length, migrationCount: inventory.length,
      migrationDigest: fingerprint, schemaFingerprint: fingerprint,
    },
    api: { digest: 'sha256:' + hash('api-' + salt) },
    web: { digest: 'sha256:' + hash('web-' + salt) },
  };
}
const baseline = () => record(c1, 'old');
const candidate = () => record(c2, 'new');
const ancestor = () => true;

test('only an older, schema-identical and distinct image pair is rollback compatible', () => {
  assert.deepEqual(verifyRollbackFrontier(baseline(), candidate(), ancestor), {
    status: 'PASS', migrationCount: 42, frontier: 'migration_041',
    baselineCommit: c1, candidateCommit: c2, databaseRollbackRequired: false,
  });
});
test('rejects dangerous rollback to fewer, more, or altered migrations and fingerprints', () => {
  for (const field of ['schemaMigrationCount', 'migrationCount', 'migrationDigest', 'schemaFingerprint']) {
    const old = baseline();
    old.manifest[field] = field.endsWith('Count') ? 38 : hash('changed');
    assert.throws(() => verifyRollbackFrontier(old, candidate(), ancestor), /ROLLBACK_FRONTIER_/);
  }
  const old = baseline();
  old.manifest.migrationInventory[5].checksum = hash('changed');
  assert.throws(() => verifyRollbackFrontier(old, candidate(), ancestor), /ROLLBACK_FRONTIER_MIGRATION_INCOMPATIBLE/);
});
test('rejects illegitimate identity, missing ancestry, dirty or forged records', () => {
  assert.throws(() => verifyRollbackFrontier(baseline(), candidate(), () => false), /BASELINE_NOT_ANCESTOR/);
  const same = baseline();
  assert.throws(() => verifyRollbackFrontier(same, structuredClone(same), ancestor), /IDENTICAL_OR_REUSED_ARTIFACT/);
  const dirty = baseline(); dirty.manifest.dirtyBuild = true;
  assert.throws(() => verifyRollbackFrontier(dirty, candidate(), ancestor), /BASELINE_INVALID/);
  const fake = candidate(); fake.api.digest = 'sha256:malicious';
  assert.throws(() => verifyRollbackFrontier(baseline(), fake, ancestor), /CANDIDATE_INVALID/);
  const reuse = baseline(); reuse.api.digest = candidate().api.digest;
  assert.throws(() => verifyRollbackFrontier(reuse, candidate(), ancestor), /IDENTICAL_OR_REUSED_ARTIFACT/);
  const dupes = baseline(); dupes.manifest.migrationInventory[1].name = dupes.manifest.migrationInventory[0].name;
  assert.throws(() => verifyRollbackFrontier(dupes, candidate(), ancestor), /INVENTORY_INVALID/);
});
test('CLI resolves Git history relative to repository, rejects 38-to-42 baseline before Docker', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pr64-frontier-test-'));
  try {
    const oldPath = path.join(dir, 'old.json');
    const newPath = path.join(dir, 'new.json');
    writeFileSync(oldPath, JSON.stringify(baseline()));
    writeFileSync(newPath, JSON.stringify(candidate()));
    const cli = path.join(root, 'infra/release/verify-rollback-frontier.mjs');
    const good = spawnSync(process.execPath, [cli, oldPath, newPath], { cwd: dir, encoding: 'utf8' });
    assert.equal(good.status, 0, good.stderr);
    assert.equal(JSON.parse(good.stdout).status, 'PASS');
    const unsafe = baseline();
    unsafe.manifest.migrationInventory.splice(38);
    unsafe.manifest.schemaMigrationCount = 38; unsafe.manifest.migrationCount = 38;
    unsafe.manifest.migrationDigest = hash('38'); unsafe.manifest.schemaFingerprint = hash('38');
    writeFileSync(oldPath, JSON.stringify(unsafe));
    const bad = spawnSync(process.execPath, [cli, oldPath, newPath], { cwd: dir, encoding: 'utf8' });
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /MIGRATION_INCOMPATIBLE/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('source has no migration rollback, data reset, or identity bypass', () => {
  assert.doesNotMatch(source, /prisma\\s+migrate\\s+(?:reset|dev)|docker\\s+(?:build|rmi)|rm\\s+-rf/);
  assert.match(source, /merge-base.*--is-ancestor/);
  assert.match(source, /schemaFingerprint/);
});
