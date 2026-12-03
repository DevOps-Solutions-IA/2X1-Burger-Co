import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { verify as verifyPrior, candidate as predecessor } from './verify-f40.4.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const read = name => readFileSync(resolve(here,name));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const git = (...args) => execFileSync('git',['-C',root,...args],{maxBuffer:32*1024*1024});
const gitHash = (commit,path) => hash(git('show',commit+':'+path));
export const candidate = '8cae67c4d31c97ad67e5e89858d5b71abde6fdd2';
const candidateTree = '89f20f82f60945d5cf374a78a5655252664f7c1b';
const corrected = 'tests/e2e/audit6c-screen-remediation.spec.ts';
const oldHash = '1287a5c69e756fb79aef5a4cea584189441644bf24e6fba4ce1efa36effbdef9';
const newHash = '0aae20634971a31852f28647b643d60a6ebb05b8f8292b0d5dfb711bc2b13dce';
const priorPlanHash = '5b023eb194be4dfc22043266c6126eec9d214b0f0a4c23ec5298e23e00526fd2';
const nextPlanHash = 'caedf03364d1e89c3a709bbdb94b53390fa44a6bc047cb03fa5c17d0dd544f3a';
const priorImage = 'sha256:5cc2a7e28a9c149a307923d5690c6bc033fcddec52a290da81ccdbd6b3f283dd';
const nextImage = 'sha256:341a6217ca4179487a991dafdd191bb256b4535291cb1408a3f0b1e6798f2040';
const sourcePaths = [
  'package.json','pnpm-lock.yaml','prisma/seed.ts','infra/testing/ephemeral-fixtures.ts',
  'infra/testing/commercial-e2e/execution-plan-f40.4.json',
  'infra/testing/commercial-e2e/f40.4-contract.test.mjs',
  'infra/testing/commercial-e2e/f40.4-qa-identity.json',
  'infra/testing/commercial-e2e/run.sh',
  'infra/testing/commercial-e2e/verify-f40.4.mjs',corrected,
];
export function verify(sha, identity, nextBytes = read('execution-plan-f40.6.json'), priorBytes = read('execution-plan-f40.4.json')) {
  assert.equal(sha,candidate,'F406_CANDIDATE_INVALID');
  assert.equal(git('rev-parse',candidate+'^{tree}').toString().trim(),candidateTree,'F406_TREE_INVALID');
  git('merge-base','--is-ancestor',predecessor,candidate);
  git('merge-base','--is-ancestor',candidate,'HEAD');
  const expectedDelta = sourcePaths.slice(4).sort();
  const actualDelta = git('diff','--name-only','-z',predecessor,candidate).toString().split('\0').filter(Boolean).sort();
  assert.deepEqual(actualDelta,expectedDelta,'F406_SCOPE_INVALID');
  git('diff','--exit-code',predecessor,candidate,'--','.',':!infra/testing/commercial-e2e',':!'+corrected);
  const oldIdentity=JSON.parse(read('f40.4-qa-identity.json'));
  assert.equal(verifyPrior(predecessor,oldIdentity,priorBytes).files,45);
  assert.equal(hash(priorBytes),priorPlanHash,'F406_PRIOR_PLAN_INVALID');
  assert.equal(hash(nextBytes),nextPlanHash,'F406_PLAN_INVALID');
  const prior=JSON.parse(priorBytes), next=JSON.parse(nextBytes);
  assert.equal(next.length,45);
  assert.equal(new Set(next.map(x=>x.id)).size,45);
  assert.equal(new Set(next.map(x=>x.file)).size,45);
  assert.deepEqual(next.map((x,i)=>({...x,sha256:prior[i].sha256})),prior);
  const changes=next.flatMap((x,i)=>x.sha256!==prior[i].sha256?[[x.id,x.file,prior[i].sha256,x.sha256]]:[]);
  assert.deepEqual(changes,[['006',corrected,oldHash,newHash]],'F406_PLAN_DELTA_INVALID');
  for (const row of next) assert.equal(gitHash(candidate,row.file),row.sha256,'F406_TEST_SOURCE_INVALID: '+row.file);
  assert.equal(identity.candidate,candidate,'F406_QA_CANDIDATE_INVALID');
  assert.equal(identity.predecessorImage,priorImage,'F406_QA_PREDECESSOR_INVALID');
  assert.equal(identity.imageId,nextImage,'F406_QA_IMAGE_INVALID');
  assert.equal(identity.playwright,'1.58.2');
  assert.equal(identity.pnpm,'10.16.0');
  assert.equal(identity.dependencyStrategy,'exact frozen predecessor; source-only delta');
  assert.deepEqual(identity.sourceHashes,Object.fromEntries(sourcePaths.map(p=>[p,gitHash(candidate,p)])),'F406_QA_SOURCE_INVALID');
  return {candidate,tree:candidateTree,files:45,unchanged:44,changed:1,qaImage:nextImage};
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  console.log(JSON.stringify(verify(process.argv[2],JSON.parse(readFileSync(process.argv[3])))));
}
