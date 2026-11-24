import assert from 'node:assert/strict';
import test from 'node:test';
import { derivePreprodCiBuildSecret } from './derive-preprod-ci-secret.mjs';

const seed = 'f'.repeat(64);
const commit = '1'.repeat(40);
test('CI build seed is reproducible within one run but distinct across runs and commits', () => {
  const same = derivePreprodCiBuildSecret(seed, '45217161332', commit);
  assert.match(same, /^[a-f0-9]{64}$/);
  assert.equal(same, derivePreprodCiBuildSecret(seed, '45217161332', commit));
  assert.notEqual(same, derivePreprodCiBuildSecret(seed, '45217161333', commit));
  assert.notEqual(same, derivePreprodCiBuildSecret(seed, '45217161332', '2'.repeat(40)));
  assert.notEqual(same, derivePreprodCiBuildSecret('e'.repeat(64), '45217161332', commit));
});
test('missing, public or malformed seed cannot weaken CI action encryption', () => {
  for (const wrong of ['', '0', 'unsafe', 'zz'.repeat(32)]) {
    assert.throws(() => derivePreprodCiBuildSecret(wrong, '45217161332', commit));
  }
  assert.throws(() => derivePreprodCiBuildSecret(seed, 'invalid', commit));
  assert.throws(() => derivePreprodCiBuildSecret(seed, '45217161332', 'master'));
});
