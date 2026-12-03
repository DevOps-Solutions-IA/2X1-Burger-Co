import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {verify,candidate} from './verify-f40.12.mjs';
const read=n=>readFileSync(new URL('./'+n,import.meta.url));
const identity=JSON.parse(read('f40.12-qa-identity.json'));
test('F40.12 exact successor preserves all 45 commercial test files',()=>assert.equal(verify(candidate,identity).unchanged,45));
test('F40.12 rejects incorrect candidate, QA, POS source and altered plan',()=>{
  assert.throws(()=>verify('0'.repeat(40),identity),/F4012_CANDIDATE_INVALID/);
  assert.throws(()=>verify(candidate,{...identity,imageId:identity.predecessorImage}),/F4012_QA_IMAGE_INVALID/);
  assert.throws(()=>verify(candidate,{...identity,sourceHashes:{...identity.sourceHashes,'apps/api/src/modules/orders/orders.service.ts':'0'.repeat(64)}}),/F4012_QA_SOURCE_INVALID/);
  assert.throws(()=>verify(candidate,identity,Buffer.from('[]')));
});
