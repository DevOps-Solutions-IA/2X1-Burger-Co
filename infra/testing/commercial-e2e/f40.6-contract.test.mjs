import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { verify, candidate } from './verify-f40.6.mjs';
const read = name=>readFileSync(new URL('./'+name,import.meta.url));
const identity=JSON.parse(read('f40.6-qa-identity.json'));
const plan=read('execution-plan-f40.6.json');
const original=read('execution-plan-f40.4.json');
test('exact successor preserves 45 files and only the reviewed case 006 delta',()=>{
  const r=verify(candidate,identity); assert.equal(r.files,45); assert.equal(r.unchanged,44); assert.equal(r.changed,1);
});
test('wrong candidate and previous QA image fail closed',()=>{
  assert.throws(()=>verify('0'.repeat(40),identity),/F406_CANDIDATE_INVALID/);
  assert.throws(()=>verify(candidate,{...identity,imageId:identity.predecessorImage}),/F406_QA_IMAGE_INVALID/);
  assert.throws(()=>verify(candidate,{...identity,predecessorImage:'sha256:'+'0'.repeat(64)}),/F406_QA_PREDECESSOR_INVALID/);
});
test('modified or omitted test entries and changed predecessor plan are rejected',()=>{
  const altered=JSON.parse(plan); altered[0].profile='worker';
  assert.throws(()=>verify(candidate,identity,Buffer.from(JSON.stringify(altered))),/F406_PLAN_INVALID/);
  assert.throws(()=>verify(candidate,identity,Buffer.from(JSON.stringify(JSON.parse(plan).slice(1)))),/F406_PLAN_INVALID/);
  assert.throws(()=>verify(candidate,identity,plan,Buffer.concat([original,Buffer.from(' ')])));
});
test('modified dependency or fixture hashes are rejected',()=>{
  for(const p of ['pnpm-lock.yaml','prisma/seed.ts','tests/e2e/audit6c-screen-remediation.spec.ts']) {
    assert.throws(()=>verify(candidate,{...identity,sourceHashes:{...identity.sourceHashes,[p]:'0'.repeat(64)}}),/F406_QA_SOURCE_INVALID/);
  }
});
