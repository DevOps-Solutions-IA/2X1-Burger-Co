import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {verify,candidate} from './verify-f40.8.mjs';
const read=n=>readFileSync(new URL('./'+n,import.meta.url));
const identity=JSON.parse(read('f40.8-qa-identity.json'));
test('F40.8 exact successor preserves all 45 commercial test files',()=>assert.equal(verify(candidate,identity).unchanged,45));
test('F40.8 rejects incorrect candidate, QA, OS source and altered plan',()=>{
  assert.throws(()=>verify('0'.repeat(40),identity),/F408_CANDIDATE_INVALID/);
  assert.throws(()=>verify(candidate,{...identity,imageId:identity.predecessorImage}),/F408_QA_IMAGE_INVALID/);
  assert.throws(()=>verify(candidate,{...identity,sourceHashes:{...identity.sourceHashes,'infra/docker/Dockerfile.api':'0'.repeat(64)}}),/F408_QA_SOURCE_INVALID/);
  assert.throws(()=>verify(candidate,identity,Buffer.from('[]')));
});
