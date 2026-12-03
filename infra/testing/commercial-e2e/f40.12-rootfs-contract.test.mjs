import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {verify,candidate} from './verify-f40.12-rootfs.mjs';
const identity=JSON.parse(readFileSync(new URL('./f40.12-rootfs-qa-identity.json',import.meta.url)));
test('rootfs successor preserves all 45 commercial sources',()=>assert.equal(verify(candidate,identity).unchanged,45));
test('rootfs successor rejects wrong identity and altered coverage',()=>{
 assert.throws(()=>verify('0'.repeat(40),identity),/F4012FS_CANDIDATE_INVALID/);
 assert.throws(()=>verify(candidate,{...identity,imageId:identity.predecessorImage}),/F4012FS_QA_IMAGE_INVALID/);
 assert.throws(()=>verify(candidate,{...identity,sourceHashes:{...identity.sourceHashes,'infra/docker/Dockerfile.api':'0'.repeat(64)}}),/F4012FS_QA_SOURCE_INVALID/);
 assert.throws(()=>verify(candidate,identity,Buffer.from('[]')));
});
