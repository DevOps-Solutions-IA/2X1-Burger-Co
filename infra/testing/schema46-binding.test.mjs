import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { integrated, settings, brands, parallel, live, transition, proposal, base, product, config, preview, recovery, repo, baseline, bind, publicationBase, patchedRecovery, reviewBase, lineageCommit, lineageMain, migrationOwnerMain, migrationOwnerLineage, migrationOwnerRecovery, kitchenOperationalBase, kitchenOperationalProduct } from './schema46-binding.mjs';

const git = (...args) => execFileSync('git',['-c','user.name=Local test fixture',
  '-c','user.email=fixture@example.invalid',...args],{encoding:'utf8'}).trim();
const head = git('rev-parse','HEAD');
const reviewed = process.env.F46_REVIEWED_SHA || head;
const selectedBase = reviewBase(reviewed);
const expectedRecovery = [migrationOwnerMain,kitchenOperationalBase].includes(selectedBase) ? migrationOwnerRecovery : patchedRecovery;
// Local contract fixtures only. Real CI calls the binding CLI separately before tests.
const main = {GITHUB_REPOSITORY:repo,GITHUB_EVENT_NAME:'push',GITHUB_REF:'refs/heads/main',
  F45_CANONICAL_RELEASE:'true',GITHUB_SHA:head,F45_SOURCE_SHA:head,
  F46_REVIEWED_SHA:reviewed,F46_CANONICAL_SHA:head};

test('historical guard is unchanged and still validates the frozen first parent', () => {
  const guard = 'infra/testing/owner-parity.kitchen-pos-main.test.mjs';
  git('diff','--exit-code',base,integrated,'--','.github/workflows/publish-ghcr.yml');
  git('diff','--exit-code',base,head,'--',guard,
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
  assert.equal(bind(main,head),expectedRecovery);
  assert.equal(bind({...main,GITHUB_EVENT_NAME:'workflow_dispatch'},head),expectedRecovery);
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
  const sha = merge(selectedBase,reviewed);
  const pr = {...main,GITHUB_EVENT_NAME:'pull_request',GITHUB_REF:'refs/pull/1/merge',
    GITHUB_SHA:sha,F45_SOURCE_SHA:sha,F46_PR_REPO:repo,F46_PR_BASE:selectedBase,
    F46_PR_HEAD:reviewed,GITHUB_BASE_REF:'main',F46_CANONICAL_SHA:'',F45_CANONICAL_RELEASE:'false'};
  assert.equal(bind(pr,sha),expectedRecovery);
  assert.throws(()=>bind({...main,GITHUB_SHA:sha,F45_SOURCE_SHA:sha,F46_CANONICAL_SHA:''},sha));
  for (const bad of [{F46_PR_REPO:'fork/repo'},{F46_PR_HEAD:config},{F46_PR_BASE:product},
    {GITHUB_BASE_REF:'other'},{GITHUB_REF:'refs/heads/main'}]) assert.throws(()=>bind({...pr,...bad},sha));
  assert.throws(()=>baseline(merge(reviewed,selectedBase),reviewed));
  assert.throws(()=>baseline(merge(reviewed),reviewed));
  const changed = git('commit-tree',config+'^{tree}','-p',selectedBase,'-p',reviewed,'-m','changed tree');
  assert.throws(()=>baseline(changed,reviewed));
  assert.throws(()=>baseline(base,reviewed));
});

test('a stale review of the prior proposal cannot cover the new Phase 3 gate',()=>{
  assert.throws(()=>baseline(settings,settings),/review must cover/);
  assert.throws(()=>baseline(brands,brands),/review must cover/);
  assert.throws(()=>bind({...main,F46_REVIEWED_SHA:brands},head),/review must cover/);
  assert.throws(()=>baseline(parallel,parallel),/review must cover/);
  assert.throws(()=>bind({...main,F46_REVIEWED_SHA:parallel},head),/review must cover/);
  assert.throws(()=>baseline(live,live),/review must cover/);
  assert.throws(()=>baseline(transition,transition),/review must cover/);
  assert.throws(()=>baseline(proposal,proposal),/review must cover/);
  assert.throws(()=>bind({...main,F46_REVIEWED_SHA:proposal},head),/review must cover/);
  assert.throws(()=>bind({...main,F46_REVIEWED_SHA:''},head),/F46_REVIEWED_SHA/);
  assert.throws(()=>bind({...main,F46_CANONICAL_SHA:''},head),/F46_CANONICAL_SHA/);
});

test('reject a new commit with the right parent but missing the exact Phase 3 changes',()=>{
  const empty = git('commit-tree',integrated+'^{tree}','-p',integrated,'-m','empty contract fixture');
  assert.throws(()=>baseline(empty,empty),assert.AssertionError);
});

test('the isolated history job is mandatory, unique and upstream of artifact builds',()=>{
  const ci = git('show','HEAD:.github/workflows/ci.yml');
  const operations = git('show','HEAD:.github/workflows/phase3-operational-ci.yml');
  assert.match(ci,/^  phase3:\n    uses: \.\/\.github\/workflows\/phase3-operational-ci\.yml$/m);
  assert.match(ci,/^  artifact:\n    needs: \[quality, phase3\]$/m);
  assert.match(operations,/^  workflow_call:$/m);
  assert.doesNotMatch(operations,/^  pull_request:|continue-on-error:/m);
  const [history,liveChecks] = operations.split('\n  operational-regression:');
  assert.match(history,/historical-parity:\n    runs-on: ubuntu-24.04\n    timeout-minutes: 180\n/);
  assert.match(history,/actions: read/);
  assert.match(history,/gh api "\$r\/actions\/artifacts\/16812858561\/zip"/);
  assert.match(history,/python3 infra\/testing\/f41-evidence-reuse.py/);
  assert.match(history,/if: steps.reuse.outputs.mode == 'EXECUTE'/);
  assert.match(history,/if: steps.reuse.outputs.mode == 'REUSED'/);
  assert.match(history,/node infra\/testing\/schema46-binding.mjs[\s\S]+set -euo pipefail[\s\S]+node --test --test-reporter=tap infra\/testing\/phase3-f41-history.test.mjs/);
  assert.equal((operations.match(/node --test --test-reporter=tap infra\/testing\/phase3-f41-history.test.mjs/g) || []).length,1);
  assert.doesNotMatch(ci+liveChecks,/phase3-f41-history\.test\.mjs/);
  for (const text of [ci,liveChecks])
    assert.match(text,/node infra\/testing\/schema46-binding.mjs[\s\S]+node --test infra\/testing\/phase3-f41-transition.test.mjs/);
  assert.match(liveChecks,/timeout-minutes: 18/);
});

test('required artifact check rejects every missing or non-success prerequisite before checkout',()=>{
  const ci = git('show','HEAD:.github/workflows/ci.yml');
  const job = ci.split('\n  artifact:\n')[1].split('\n  ephemeral-e2e:')[0];
  assert.ok(job.includes('if: ${{ !cancelled() }}'));
  const first = job.split('\n    steps:\n')[1].split('\n      - uses:')[0];
  assert.ok(first.includes('QUALITY_RESULT: ${{ needs.quality.result }}'));
  assert.ok(first.includes('PHASE3_RESULT: ${{ needs.phase3.result }}'));
  const script = first.split('run: |\n')[1];
  const results = ['success','failure','cancelled','skipped',''];
  for (const quality of results) for (const phase3 of results) {
    const run = () => execFileSync('bash',['-c',script],{env:{QUALITY_RESULT:quality,PHASE3_RESULT:phase3}});
    if (quality === 'success' && phase3 === 'success') run();
    else assert.throws(run);
  }
});

test('brand editor delta is exactly the memoized fallback and nothing else',()=>{
  const path = 'apps/web/src/app/(app)/products/page.tsx';
  const previous = git('show',parallel+':'+path);
  const before = 'const brandRows = brands.data ?? [];';
  const after = 'const brandRows = useMemo(() => brands.data ?? [], [brands.data]);';
  assert.equal(previous.split(before).length,2);
  assert.equal(git('show',head+':'+path),previous.replace(before,after));
});

// The historical candidate remains immutable; publication can only select the exact dependency-only successor.
test('recovery successor reproduces the already certified dependency patch',()=>{
  assert.equal(git('show','-s','--format=%P',patchedRecovery),recovery);
  assert.equal(git('diff','--name-only',recovery,patchedRecovery),'package.json\npnpm-lock.yaml');
  git('diff','--exit-code',patchedRecovery,publicationBase,'--','package.json','pnpm-lock.yaml');
  git('diff','--exit-code',patchedRecovery,recovery,'--','prisma');
});

test('reconciled ancestry is exact and the former published primary remains rejected as a new recovery frontier',()=>{
  assert.equal(git('show','-s','--format=%P',lineageCommit),lineageMain+' '+patchedRecovery);
  assert.equal(git('rev-parse',lineageCommit+'^{tree}'),git('rev-parse',lineageMain+'^{tree}'));
  git('merge-base','--is-ancestor',patchedRecovery,head);
  assert.throws(()=>git('merge-base','--is-ancestor',patchedRecovery,lineageMain));
  assert.throws(()=>baseline(lineageCommit,lineageCommit));
  assert.throws(()=>baseline(head,lineagePriorReviewFixture()));
});
function lineagePriorReviewFixture(){ return '8937a19c011f90da82128108f1343cb195e0f251'; }

test('migration retry successor binds its own recovery and rejects stale authorization',()=>{
  if (selectedBase !== migrationOwnerMain) return;
  assert.equal(baseline(head,reviewed),migrationOwnerRecovery);
  assert.throws(()=>baseline(head,'6d12c86ae2ffe2da8de96869a7f9202e5e1fc824'));
  assert.throws(()=>baseline(migrationOwnerLineage,migrationOwnerLineage));
  git('diff','--exit-code',migrationOwnerRecovery,head,'--','apps/api/src/modules/health','prisma','package.json','pnpm-lock.yaml');
});


test('operational successor admits only the exact reviewed product and admission tree',()=>{
  if(selectedBase !== kitchenOperationalBase) return;
  assert.equal(baseline(head,reviewed),migrationOwnerRecovery);
  assert.throws(()=>baseline(kitchenOperationalProduct,kitchenOperationalProduct));
  assert.throws(()=>baseline(head,'a1d5f0d0f14915f3f97e7c39de99a44491436c17'));
  const fake=git('commit-tree',kitchenOperationalProduct+'^{tree}','-p',kitchenOperationalProduct,'-m','missing admission fixture');
  assert.throws(()=>baseline(fake,fake));
  git('diff','--exit-code',kitchenOperationalBase,head,'--','.github/workflows','infra/release','prisma','package.json','pnpm-lock.yaml');
});
