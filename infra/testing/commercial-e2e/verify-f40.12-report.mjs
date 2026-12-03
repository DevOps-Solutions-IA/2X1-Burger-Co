import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {dirname,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {verify as verifyPrior,candidate as predecessor} from './verify-f40.12.mjs';
const here=dirname(fileURLToPath(import.meta.url)), root=resolve(here,'../../..');
const read=name=>readFileSync(resolve(here,name));
const hash=b=>createHash('sha256').update(b).digest('hex');
const git=(...args)=>execFileSync('git',['-C',root,...args],{maxBuffer:32*1024*1024});
export const candidate="d2954afba4312c4fb5ad750609b0af67fe4afd56";
const tree="271467b1c3054272b12c3dd21942c4df473b1e41";
const qa="sha256:c0ec6a2764d2d5ca1bbffdc90f4e4953af89a525258dcc27de01a9793cc6bcac";
const delta=["infra/testing/owner-parity.f40.12-report-review.json", "infra/testing/owner-parity.f40.12-report-review.mjs", "infra/testing/owner-parity.test.mjs", "tests/e2e/app.spec.ts"];
const planHash="2c701ec1c613647801731f4a46a9756ab792a76170301892a8b36f376adad287";
export function verify(sha,identity,plan=read('execution-plan-f40.12-report.json')) {
  assert.equal(sha,candidate,'F4012R_CANDIDATE_INVALID');
  assert.equal(git('rev-parse',candidate+'^{tree}').toString().trim(),tree);
  git('merge-base','--is-ancestor',predecessor,candidate);
  git('merge-base','--is-ancestor',candidate,'HEAD');
  assert.deepEqual(git('diff','--name-only',predecessor,candidate).toString().trim().split('\n'),delta,'F4012R_SCOPE_INVALID');
  const prior=JSON.parse(read('f40.12-qa-identity.json'));
  const historical=read('execution-plan-f40.6.json');
  assert.equal(verifyPrior(predecessor,prior,historical).files,45);
  assert.equal(hash(plan),planHash,'F4012R_PLAN_INVALID');
  const entries=JSON.parse(plan), old=JSON.parse(historical);
  assert.equal(entries.length,45);
  const changed=[];
  for(let i=0;i<entries.length;i++){
    const row=entries[i], before=old[i];
    assert.deepEqual({...row,sha256:before.sha256},before);
    assert.equal(hash(git('show',candidate+':'+row.file)),row.sha256,'F4012R_TEST_INVALID');
    if(row.sha256!==before.sha256) changed.push(row.id);
  }
  assert.deepEqual(changed,['001']);
  git('diff','--exit-code',predecessor,candidate,'--','apps','prisma','package.json','pnpm-lock.yaml','infra/testing/ephemeral-fixtures.ts','infra/docker','.github');
  assert.equal(identity.candidate,candidate,'F4012R_QA_CANDIDATE_INVALID');
  assert.equal(identity.predecessorImage,prior.imageId,'F4012R_QA_PREDECESSOR_INVALID');
  assert.equal(identity.imageId,qa,'F4012R_QA_IMAGE_INVALID');
  assert.equal(identity.playwright,'1.58.2');assert.equal(identity.pnpm,'10.16.0');
  const paths=[...new Set([...Object.keys(prior.sourceHashes),...delta])].sort();
  assert.equal(paths.length,23);
  assert.deepEqual(identity.sourceHashes,Object.fromEntries(paths.map(p=>[p,hash(git('show',candidate+':'+p))])),'F4012R_QA_SOURCE_INVALID');
  return {candidate,tree,files:45,unchanged:44,reviewed:['001'],qaImage:qa};
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) console.log(JSON.stringify(verify(process.argv[2],JSON.parse(readFileSync(process.argv[3])))));
