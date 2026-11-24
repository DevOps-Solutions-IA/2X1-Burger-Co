// Fail-closed release rollback compatibility: application rollback never rewinds DB history.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const digest = /^sha256:[a-f0-9]{64}$/;
const commit = /^[a-f0-9]{40}$/;
const checksum = /^[a-f0-9]{64}$/;
const fail = code => { throw new Error('ROLLBACK_FRONTIER_' + code); };

export function verifyRollbackFrontier(baseline, candidate, isAncestor) {
  for (const [name, record] of [['BASELINE', baseline], ['CANDIDATE', candidate]]) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) fail(name + '_INVALID');
    const { manifest, api, web } = record;
    if (!manifest || manifest.dirtyBuild !== false ||
        !commit.test(manifest.gitCommit ?? '') ||
        manifest.commitSha !== manifest.gitCommit ||
        !Array.isArray(manifest.migrationInventory) ||
        !Number.isInteger(manifest.schemaMigrationCount) ||
        manifest.schemaMigrationCount < 1 ||
        manifest.schemaMigrationCount !== manifest.migrationInventory.length ||
        manifest.migrationCount !== manifest.schemaMigrationCount ||
        typeof manifest.buildId !== 'string' || !manifest.buildId.trim() ||
        !digest.test(api?.digest ?? '') || !digest.test(web?.digest ?? '') ||
        api?.digest === web?.digest) fail(name + '_INVALID');
    const names = new Set();
    for (const item of manifest.migrationInventory) {
      if (!item || typeof item.name !== 'string' || !/^[a-zA-Z0-9_]+$/.test(item.name) ||
          names.has(item.name) || !checksum.test(item.checksum ?? '')) fail(name + '_INVENTORY_INVALID');
      names.add(item.name);
    }
  }
  if (baseline.manifest.gitCommit === candidate.manifest.gitCommit ||
      baseline.api.digest === candidate.api.digest ||
      baseline.web.digest === candidate.web.digest) fail('IDENTICAL_OR_REUSED_ARTIFACT');
  if (baseline.manifest.schemaMigrationCount !== candidate.manifest.schemaMigrationCount ||
      baseline.manifest.migrationDigest !== candidate.manifest.migrationDigest ||
      baseline.manifest.schemaFingerprint !== candidate.manifest.schemaFingerprint ||
      JSON.stringify(baseline.manifest.migrationInventory) !== JSON.stringify(candidate.manifest.migrationInventory)) {
    fail('MIGRATION_INCOMPATIBLE');
  }
  if (!isAncestor(baseline.manifest.gitCommit, candidate.manifest.gitCommit)) fail('BASELINE_NOT_ANCESTOR');
  return {
    status: 'PASS',
    migrationCount: candidate.manifest.schemaMigrationCount,
    frontier: candidate.manifest.migrationInventory.at(-1).name,
    baselineCommit: baseline.manifest.gitCommit,
    candidateCommit: candidate.manifest.gitCommit,
    databaseRollbackRequired: false,
  };
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCli) {
  try {
    if (process.argv.length !== 4) fail('ARGUMENTS_INVALID');
    const load = file => JSON.parse(readFileSync(file, 'utf8'));
    const result = verifyRollbackFrontier(load(process.argv[2]), load(process.argv[3]),
      (oldCommit, newCommit) => {
        try {
          execFileSync('git', ['merge-base', '--is-ancestor', oldCommit, newCommit],
            { cwd: repositoryRoot, stdio: ['ignore', 'ignore', 'ignore'], timeout: 8000 });
          return true;
        } catch { return false; }
      });
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (error) {
    process.stderr.write(String(error?.message ?? error) + '\n');
    process.exitCode = 1;
  }
}
