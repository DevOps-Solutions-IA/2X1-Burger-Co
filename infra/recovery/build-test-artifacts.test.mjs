import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const script = readFileSync(resolve(import.meta.dirname,'build-test-artifacts.sh'),'utf8');
test('recovery test artifacts use a real commit epoch in both pinned Dockerfiles', () => {
  assert.match(script, /HEAD_EPOCH="\$\(git show -s --format=%ct "\$HEAD_COMMIT"\)"/);
  assert.match(script, /common_args=\([\s\S]*?--build-arg "SOURCE_DATE_EPOCH=\$HEAD_EPOCH"/);
  assert.match(script, /docker build "\$\{common_args\[@\]\}" -f "\$TEMP_DIR\/infra\/docker\/Dockerfile\.api"/);
  assert.match(script, /docker build "\$\{common_args\[@\]\}" --build-arg "NEXT_PUBLIC_API_URL=\/api"/);
  assert.match(script, /-f "\$TEMP_DIR\/infra\/docker\/Dockerfile\.web"/);
});
test('disposable recovery builds provide their required secret only through BuildKit',()=>{
  assert.match(script, /RELEASE_REPRODUCIBILITY_SECRET="\$\(openssl rand -hex 32\)"/);
  assert.match(script,/--secret id=release_reproducibility_secret,env=RELEASE_REPRODUCIBILITY_SECRET/);
  assert.doesNotMatch(script,/--build-arg "RELEASE_REPRODUCIBILITY_SECRET/);
  assert.match(script,/productionEligible: false/);
});
