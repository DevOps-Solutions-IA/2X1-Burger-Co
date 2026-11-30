import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verifyRestoredApiIdentity } from './restore-identity.mjs';
const expected = { environment: 'staging', buildId: 'release-exact', artifactDigest: 'sha256:'+'a'.repeat(64), commitSha: 'b'.repeat(40), migrationCount: 43 };
const actual = { ...expected, application: 'inventory-fastfood-api', releaseManifestVersion: 1 };
test('restored API must match all five immutable identity fields', () => assert.deepEqual(verifyRestoredApiIdentity(actual, expected), expected));
for (const field of Object.keys(expected)) test(`rejects missing or altered ${field}`, () => {
  const missing = {...actual}; delete missing[field];
  assert.throws(() => verifyRestoredApiIdentity(missing, expected));
  assert.throws(() => verifyRestoredApiIdentity({...actual, [field]: 'different'}, expected));
});
test('rejects wrong application, manifest version and malformed expectation', () => {
  assert.throws(() => verifyRestoredApiIdentity({...actual, application: 'web'}, expected));
  assert.throws(() => verifyRestoredApiIdentity({...actual, releaseManifestVersion: 2}, expected));
  assert.throws(() => verifyRestoredApiIdentity(actual, {...expected, artifactDigest: 'latest'}));
});
test('restoration runtime receives a dedicated random CRM secret and requires exact identity before login', () => {
  const script=readFileSync(new URL('./run-ephemeral-recovery-drill.sh', import.meta.url),'utf8');
  const compose=readFileSync(new URL('./docker-compose.recovery.yml', import.meta.url),'utf8');
  const smoke=readFileSync(new URL('./restore-smoke.mjs', import.meta.url),'utf8');
  assert.match(script,/CRM_RUNTIME_SECRET="\$\(openssl rand -hex 32\)"/);
  assert.match(script,/RECOVERY_CRM_IDENTITY_HASH_SECRET=\$CRM_RUNTIME_SECRET/);
  assert.match(compose,/CRM_IDENTITY_HASH_SECRET: \$\{RECOVERY_CRM_IDENTITY_HASH_SECRET:\?required\}/);
  for(const name of ['BUILD_ID','API_DIGEST','COMMIT_SHA']) assert.match(script,new RegExp('export EPHEMERAL_EXPECTED_'+name+'='));
  assert.ok(smoke.indexOf('const identity = verifyRestoredApiIdentity') < smoke.indexOf('const token = await login'));
});
