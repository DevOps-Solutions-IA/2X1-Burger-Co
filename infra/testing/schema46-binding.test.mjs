import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transition, proposal, base, product, config, preview, recovery, repo, baseline, bind } from './schema46-binding.mjs';

const git = (...args) => execFileSync('git',['-c','user.name=Local test fixture',
  '-c','user.email=fixture@example.invalid',...args],{encoding:'utf8'}).trim();
const head = git('rev-parse','HEAD');
const reviewed = process.env.F46_REVIEWED_SHA || head;
// Local contract fixtures only. Real CI calls the binding CLI separately before tests.
const main = {GITHUB_REPOSITORY:repo,GITHUB_EVENT_NAME:'push',GITHUB_REF:'refs/heads/main',
  F45_CANONICAL_RELEASE:'true',GITHUB_SHA:head,F45_SOURCE_SHA:head,
  F46_REVIEWED_SHA:reviewed,F46_CANONICAL_SHA:head};

test('historical guard is unchanged and still validates the frozen first parent', () => {
  const guard = 'infra/testing/owner-parity.kitchen-pos-main.test.mjs';
  git('diff','--exit-code',base,head,'--',guard,'.github/workflows/publish-ghcr.yml',
    '.github/workflows/cd.yml','infra/release/verify-rollback-frontier.mjs');
  const dir = mkdtempSync(join(tmpdir(),'schema46-history-'));
  try {
    git('worktree','add','--quiet','--detach',dir,base);
    try {
      const env = {...process.env,...main,GITHUB_SHA:base,F45_SOURCE_SHA:base};
      delete env.NODE_TEST_CONTEXT;
      const tap = execFileSync(process.execPath,['--test','--test-reporter=tap',guard],
        {cwd:dir,encoding:'utf8',env});
      console.log(tap);
      assert.match(tap,/^# pass 2$/m);
      assert.match(tap,/^# skipped 0$/m);
      assert.match(tap,/^# fail 0$/m);
    } finally { git('worktree','remove',dir); }
  } finally { rmSync(dir,{force:true,recursive:true}); }
});

for (const sha of [product,config,...(process.env.TEST_PR77_PREVIEW === '1' ? [preview] : [])]) {
  test('compatible only, never canonical: '+sha,()=>{
    assert.equal(baseline(sha),recovery);
    assert.throws(()=>bind({...main,GITHUB_SHA:sha,F45_SOURCE_SHA:sha,F46_CANONICAL_SHA:sha},sha));
  });
}
test('exact reviewed tree and identity select 46',()=>{
  assert.equal(bind(main,head),recovery);
  assert.equal(bind({...main,GITHUB_EVENT_NAME:'workflow_dispatch'},head),recovery);
});
for (const [key,value] of Object.entries({GITHUB_REPOSITORY:'fork/repo',GITHUB_EVENT_NAME:'schedule',
  GITHUB_REF:'refs/heads/master',F45_CANONICAL_RELEASE:'false',GITHUB_SHA:config,
  F45_SOURCE_SHA:product,F46_REVIEWED_SHA:product,F46_CANONICAL_SHA:config})) {
  test('reject wrong '+key,()=>assert.throws(()=>bind({...main,[key]:value},head)));
}
test('both external pins are mandatory',()=>{
  for (const key of ['F46_CANONICAL_SHA','F46_REVIEWED_SHA'])
    assert.throws(()=>bind({...main,[key]:''},head));
});
test('PR can certify only a merge over the frozen main with equal tree',()=>{
  const merge = (...parents) => git('commit-tree',head+'^{tree}',...parents.flatMap(p=>['-p',p]),'-m','local test fixture');
  const sha = merge(base,reviewed);
  const pr = {...main,GITHUB_EVENT_NAME:'pull_request',GITHUB_REF:'refs/pull/1/merge',
    GITHUB_SHA:sha,F45_SOURCE_SHA:sha,F46_PR_REPO:repo,F46_PR_BASE:base,
    F46_PR_HEAD:reviewed,GITHUB_BASE_REF:'main',F46_CANONICAL_SHA:'',F45_CANONICAL_RELEASE:'false'};
  assert.equal(bind(pr,sha),recovery);
  assert.throws(()=>bind({...main,GITHUB_SHA:sha,F45_SOURCE_SHA:sha,F46_CANONICAL_SHA:''},sha));
  for (const bad of [{F46_PR_REPO:'fork/repo'},{F46_PR_HEAD:config},{F46_PR_BASE:product},
    {GITHUB_BASE_REF:'other'},{GITHUB_REF:'refs/heads/main'}]) assert.throws(()=>bind({...pr,...bad},sha));
  assert.throws(()=>baseline(merge(reviewed,base),reviewed));
  assert.throws(()=>baseline(merge(reviewed),reviewed));
  const changed = git('commit-tree',config+'^{tree}','-p',base,'-p',reviewed,'-m','changed tree');
  assert.throws(()=>baseline(changed,reviewed));
  assert.throws(()=>baseline(base,reviewed));
});

test('a stale review of the prior proposal cannot cover the new Phase 3 gate',()=>{
  assert.throws(()=>baseline(transition,transition),/review must cover/);
  assert.throws(()=>baseline(proposal,proposal),/review must cover/);
  assert.throws(()=>bind({...main,F46_REVIEWED_SHA:proposal},head),/review must cover/);
  assert.throws(()=>bind({...main,F46_REVIEWED_SHA:''},head),/F46_REVIEWED_SHA/);
  assert.throws(()=>bind({...main,F46_CANONICAL_SHA:''},head),/F46_CANONICAL_SHA/);
});

test('reject a new commit with the right parent but missing the exact Phase 3 changes',()=>{
  const empty = git('commit-tree',transition+'^{tree}','-p',transition,'-m','empty contract fixture');
  assert.throws(()=>baseline(empty,empty),assert.AssertionError);
});
