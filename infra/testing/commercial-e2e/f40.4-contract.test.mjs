import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { verify, candidate } from './verify-f40.4.mjs';
const identity=JSON.parse(readFileSync(new URL('./f40.4-qa-identity.json',import.meta.url)));
const plan=readFileSync(new URL('./execution-plan-f40.4.json',import.meta.url));
test('exact 45-file successor preserves all coverage and the authorized 001 delta',()=>assert.equal(verify(candidate,identity).files,45));
test('rejects changed candidate, fixture lock, old QA and mutated plan',()=>{
  assert.throws(()=>verify('0'.repeat(40),identity),/F404_CANDIDATE_INVALID/);
  assert.throws(()=>verify(candidate,{...identity,imageId:identity.baseImage}),/F404_OLD_QA_FORBIDDEN/);
  assert.throws(()=>verify(candidate,{...identity,sourceHashes:{...identity.sourceHashes,'pnpm-lock.yaml':'0'.repeat(64)}}));
  const changed=JSON.parse(plan);changed[0].profile='worker';
  assert.throws(()=>verify(candidate,identity,Buffer.from(JSON.stringify(changed))),/F404_SUCCESSOR_PLAN_INVALID/);
});
