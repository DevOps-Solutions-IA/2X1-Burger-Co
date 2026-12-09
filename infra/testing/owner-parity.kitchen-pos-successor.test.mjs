import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const signed = 'd1e3559681885e79ee427f123f3e891550ef2fe5';
const existingGovernance = '71f899e555332c695ae715b91702f33ac56782f1';
const candidate = '2e9f5270b4d26a075f050d8315dd3cbaf0ed2e64';
const historical = '18fe3506aefd61d8241361dee6eaec5a4f1afeab';
const rollback = '3fcbee42d309cd27329b8ae651754e795d42260b';
const repo = 'DevOps-Solutions-IA/2X1-Burger-Co';
const ref = 'refs/heads/ci/f45-kitchen-pos-admission';
const verifyPath = 'infra/testing/owner-parity.kitchen-pos-successor.test.mjs';
const workflowPath = '.github/workflows/ci.yml';
const canaryFixture = 'infra/release/canary-deploy-config.test.mjs';
const historyFiles = ['infra/testing/owner-parity.f41-release-chain.test.mjs', 'infra/testing/owner-parity.f41-release-chain.json'];
const approvedGovernanceFiles = ['infra/testing/owner-parity.f45-successor.test.mjs', 'infra/testing/owner-parity.f45-successor.json', 'infra/release/sofia-crm-clean-slate.test.mjs'];
const digest = data => createHash('sha256').update(data).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 32 * 1024 * 1024 });
const text = (...args) => git(...args).toString().trim();
const diffEntries = (before, after) => text('diff', '--name-status', '--no-renames', before, after).split('\n').filter(Boolean).sort();
const expectedEnv = { source: candidate, repository: repo, event: 'workflow_dispatch', ref };
const ownerDecision = Object.freeze({ decision: 'Autorizar certificación de Cocina y POS', candidate, productionGo: false });

function authorize(input, head) {
  assert.deepEqual(input, {...expectedEnv, sha: head});
}
test('validates the exact owner-certified product scope and read-only kitchen boundary', () => {
  assert.deepEqual(ownerDecision, { decision: 'Autorizar certificación de Cocina y POS', candidate, productionGo: false });
  assert.equal(text('rev-parse', candidate), candidate);
  assert.equal(text('rev-list','--count', `${signed}..${candidate}`), '3');
  git('merge-base', '--is-ancestor', signed, candidate);
  const raw = git('diff','--raw','--no-abbrev','--no-renames',signed,candidate);
  assert.equal(digest(raw), '981d7433fcff47352d8c5af5899c41471d31f01e96436756c777aa6e9c8f5906');
  assert.equal(diffEntries(signed,candidate).length,11);
  git('diff','--exit-code',signed,candidate,'--','prisma','.github/workflows','infra/release','infra/testing');
  git('diff','--exit-code',rollback,candidate,'--','prisma');
});

test('binds the certification envelope and GitHub context to the fixed source', () => {
  const head = text('rev-parse','HEAD');
  assert.equal(text('show','-s','--format=%P',head),candidate);
  assert.deepEqual(diffEntries(candidate,head), [
    `M\t${workflowPath}`,`M\t${canaryFixture}`,`A\t${verifyPath}`,...approvedGovernanceFiles.map(path=>`A\t${path}`)
      .map(row=>row.replace('A\tinfra/release/sofia', 'M\tinfra/release/sofia')),
  ].sort());
  for (const path of approvedGovernanceFiles) {
    assert.equal(text('rev-parse',`${existingGovernance}:${path}`),text('rev-parse',`${head}:${path}`));
  }
  assert.equal(digest(git('show',`${head}:${workflowPath}`)), '994ac4f06b0d63fbc15652a32311172f93845725fcbc4e37fcfbee89a53a8f95');
  assert.equal(digest(git('show',`${head}:${canaryFixture}`)), '976c76fc5305cddf71342c848d185487e711f67a71d80f5240deecb4f7e3fa3e');
  authorize({source:process.env.F45_SOURCE_SHA,repository:process.env.GITHUB_REPOSITORY,event:process.env.GITHUB_EVENT_NAME,ref:process.env.GITHUB_REF,sha:process.env.GITHUB_SHA},head);
  for (const bad of [{source:signed},{repository:'wrong/fork'},{ref:'refs/heads/main'},{event:'pull_request'},{sha:candidate}]) {
    assert.throws(()=>authorize({...expectedEnv,sha:head,...bad},head));
  }
});

test('replays the historical owner gate without changing the old authority', () => {
  for(const path of historyFiles) {
    assert.equal(text('rev-parse',`${historical}:${path}`),text('rev-parse',`HEAD:${path}`));
  }
  const dir=mkdtempSync(join(tmpdir(),'kitchen-pos-historical-'));
  try {
    git('worktree','add','--detach',dir,historical);
    const environment={...process.env};
    delete environment.GITHUB_SHA;
    execFileSync(process.execPath,['--test',historyFiles[0]],{cwd:dir,env:environment,stdio:'inherit'});
  } finally {
    try { git('worktree','remove','--force',dir); }
    finally { rmSync(dir,{recursive:true,force:true}); }
  }
});
