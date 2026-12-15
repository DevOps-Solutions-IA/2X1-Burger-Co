import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { validateMigrationTarget, verifyMigrationPlan } from './migrate-as-owner.mjs';
const runtime='postgresql://release_api:test@postgres:5432/inventory_test?schema=public';
const owner='postgresql://release_owner:test@postgres:5432/inventory_test?schema=public';
const sql=Buffer.from('CREATE TABLE example(id text);');
const checksum=createHash('sha256').update(sql).digest('hex');
const base={name:'0001_initial',checksum:'a'.repeat(64)};
const next={name:'0002_add',checksum};
const manifest=[base,next];
const applied={...base,finished:true,rolledBack:false,steps:1};
const reverted={...next,finished:false,rolledBack:true,steps:0};
test('requires separate owner and runtime credentials for the same database',()=>{
 assert.deepEqual(validateMigrationTarget(runtime,owner),{database:'inventory_test'});
 for(const v of [runtime,owner.replace('inventory_test','other'),owner.replace('postgres:5432','other:5432'),owner.replace('schema=public','schema=other')]) assert.throws(()=>validateMigrationTarget(runtime,v));
});
test('admits only one exact approved migration, preserving a resolved zero-step attempt',()=>{
 assert.deepEqual(verifyMigrationPlan([applied,reverted],manifest,next.name,checksum,sql),{from:1,to:2,name:next.name});
 assert.equal(verifyMigrationPlan([applied],manifest,next.name,checksum,sql).to,2);
});
test('rejects non-exact frontier, duplicate or pending history, partial attempts and unknown checksums',()=>{
 for(const rows of [[],[applied,applied],[{...applied,checksum:'b'.repeat(64)}],[applied,{...reverted,rolledBack:false}],[applied,{...reverted,steps:1}],[applied,{...reverted,checksum:'f'.repeat(64)}],[applied,{...reverted,name:'unknown'}]]) assert.throws(()=>verifyMigrationPlan(rows,manifest,next.name,checksum,sql));
});
test('rejects changed migration SQL, invalid manifest, or more than one missing migration',()=>{
 assert.throws(()=>verifyMigrationPlan([applied],manifest,next.name,checksum,Buffer.from('changed')));
 assert.throws(()=>verifyMigrationPlan([applied],manifest,next.name,'f'.repeat(64),sql));
 assert.throws(()=>verifyMigrationPlan([applied],[base,{name:'other',checksum:'d'.repeat(64)},next],next.name,checksum,sql));
});
