import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
export const candidate = '58f9f834bb13be36a0184557edcb9fbe1df7ed69';
const oldQa = '0505b34cd9c92366959b393fb1a8b7d980ec7831';
const baseImage = 'sha256:d0f81d4c2aae31889316bf389dcf26dacc9b90281e3f465416d52865097f3b05';
const digest = data => createHash('sha256').update(data).digest('hex');
const git = (...args) => execFileSync('git', ['-C', root, ...args], {maxBuffer: 32*1024*1024});
const paths = ['package.json', 'pnpm-lock.yaml', 'prisma/seed.ts', 'infra/testing/ephemeral-fixtures.ts'];
const originalPlanSha = '03e71daaaa6a7130bba827516bdcc66887d3f1454cfe8230d7dfc08a2fc8aa2a';
const successorPlanSha = '5b023eb194be4dfc22043266c6126eec9d214b0f0a4c23ec5298e23e00526fd2';
export function verify(sha, identity, planBytes = readFileSync(resolve(here, 'execution-plan-f40.4.json')), originalBytes = readFileSync(resolve(here,'execution-plan.json'))) {
  assert.equal(sha, candidate, 'F404_CANDIDATE_INVALID');
  assert.equal(git('rev-parse', candidate+'^{tree}').toString().trim(),'9d3dea2cdba306ef6d08297273b3d8fc25f30c12');
  assert.equal(digest(originalBytes),originalPlanSha,'F404_ORIGINAL_PLAN_INVALID');
  assert.equal(digest(planBytes),successorPlanSha,'F404_SUCCESSOR_PLAN_INVALID');
  const prior=JSON.parse(originalBytes), next=JSON.parse(planBytes);
  assert.equal(next.length,45);
  assert.equal(new Set(next.map(x=>x.file)).size,45);
  assert.equal(new Set(next.map(x=>x.id)).size,45);
  assert.equal(next.filter(x=>x.profile==='legacy').length,30);
  assert.equal(next.filter(x=>x.profile==='worker').length,15);
  assert.deepEqual(next.map((x,i)=>({...x,sha256:prior[i].sha256})), prior);
  const changed=next.filter((x,i)=>x.sha256!==prior[i].sha256);
  assert.deepEqual(changed.map(x=>[x.id,x.file,x.sha256]), [['001','tests/e2e/app.spec.ts','31ec9ce09726a8b6384de45088559114e606ffbb587323dd61287c324b178c81']]);
  for(const row of next) assert.equal(digest(git('show',candidate+':'+row.file)),row.sha256);
  git('diff','--exit-code',oldQa,candidate,'--','prisma','infra/testing/ephemeral-fixtures.ts');
  assert.equal(identity.candidate,candidate,'F404_QA_CANDIDATE_INVALID');
  assert.equal(identity.baseImage,baseImage,'F404_QA_BASE_INVALID');
  assert.match(identity.imageId,/^sha256:[a-f0-9]{64}$/);
  assert.notEqual(identity.imageId,baseImage,'F404_OLD_QA_FORBIDDEN');
  assert.equal(identity.imageId,'sha256:5cc2a7e28a9c149a307923d5690c6bc033fcddec52a290da81ccdbd6b3f283dd','F404_QA_IMAGE_INVALID');
  assert.equal(identity.install,'pnpm install --frozen-lockfile');
  assert.deepEqual(identity.sourceHashes,Object.fromEntries(paths.map(p=>[p,digest(git('show',candidate+':'+p))])));
  assert.equal(identity.playwright,'1.58.2');
  assert.equal(identity.pnpm,'10.16.0');
  return {candidate, files:45, unchanged:44, changed:1, qaImage:identity.imageId};
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  console.log(JSON.stringify(verify(process.argv[2],JSON.parse(readFileSync(process.argv[3])))));
}
