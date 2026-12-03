import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {verify,candidate} from './verify-f40.12-ephemeral.mjs';
const identity=JSON.parse(readFileSync(new URL('./f40.12-ephemeral-qa-identity.json',import.meta.url)));
test('ephemeral successor preserves all 45 commercial sources',()=>assert.equal(verify(candidate,identity).unchanged,45));
test('ephemeral successor rejects wrong identity and altered coverage',()=>{
 assert.throws(()=>verify('0'.repeat(40),identity),/F4012E2E_CANDIDATE_INVALID/);
 assert.throws(()=>verify(candidate,{...identity,imageId:identity.predecessorImage}),/F4012E2E_QA_IMAGE_INVALID/);
 assert.throws(()=>verify(candidate,{...identity,sourceHashes:{...identity.sourceHashes,'tests/e2e/ephemeral/kitchen-tv-served.spec.ts':'0'.repeat(64)}}),/F4012E2E_QA_SOURCE_INVALID/);
 assert.throws(()=>verify(candidate,identity,Buffer.from('[]')));
});
