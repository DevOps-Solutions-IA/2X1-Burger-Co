import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {verify,candidate} from './verify-f40.12-critical.mjs';
const identity=JSON.parse(readFileSync(new URL('./f40.12-critical-qa-identity.json',import.meta.url)));
test('critical successor preserves all 45 commercial sources',()=>assert.equal(verify(candidate,identity).unchanged,45));
test('critical successor rejects wrong identity and altered coverage',()=>{
 assert.throws(()=>verify('0'.repeat(40),identity),/F4012CRITICAL_CANDIDATE_INVALID/);
 assert.throws(()=>verify(candidate,{...identity,imageId:identity.predecessorImage}),/F4012CRITICAL_QA_IMAGE_INVALID/);
 assert.throws(()=>verify(candidate,{...identity,sourceHashes:{...identity.sourceHashes,'apps/api/src/tests/app.critical.spec.ts':'0'.repeat(64)}}),/F4012CRITICAL_QA_SOURCE_INVALID/);
 assert.throws(()=>verify(candidate,identity,Buffer.from('[]')));
});
