import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {verify,candidate} from './verify-f40.12-report.mjs';
const read=n=>readFileSync(new URL('./'+n,import.meta.url));
const identity=JSON.parse(read('f40.12-report-qa-identity.json'));
test('report successor preserves 44 tests and one reviewed change',()=>assert.equal(verify(candidate,identity).unchanged,44));
test('report successor rejects incorrect source and altered coverage',()=>{
 assert.throws(()=>verify('0'.repeat(40),identity),/F4012R_CANDIDATE_INVALID/);
 assert.throws(()=>verify(candidate,{...identity,imageId:identity.predecessorImage}),/F4012R_QA_IMAGE_INVALID/);
 assert.throws(()=>verify(candidate,{...identity,sourceHashes:{...identity.sourceHashes,'tests/e2e/app.spec.ts':'0'.repeat(64)}}),/F4012R_QA_SOURCE_INVALID/);
 assert.throws(()=>verify(candidate,identity,Buffer.from('[]')),/F4012R_PLAN_INVALID/);
});
