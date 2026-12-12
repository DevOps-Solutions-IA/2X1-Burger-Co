import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const base = '5eb9e622423ea4ca20f23edb0d1ef6d7599c169f';
export const product = '758394e4ef1658c22e605229872e1fe15cfe124e';
export const config = '4104710795d24af76931278e38071eadaa159412';
export const preview = '140095d9a615e328929906d219c9126de9e52b55';
export const recovery = 'a43f9275718ea9df07f45c4b8438a1d3944687a2';
export const repo = 'DevOps-Solutions-IA/2X1-Burger-Co';
const git = (...args) => execFileSync('git', ['--no-replace-objects', ...args]);
const txt = (...args) => git(...args).toString().trim();
const tree = sha => txt('rev-parse', sha + '^{tree}');
const parents = sha => txt('show', '-s', '--format=%P', sha);
const exact = sha => assert.match(sha ?? '', /^[a-f0-9]{40}$/);
const scope = (a,b) => createHash('sha256').update(
  git('diff','--raw','--no-abbrev','--no-renames',a,b)).digest('hex');

function checkHistory() {
  assert.equal(tree(product),'d279014b99c4ecdbc519fc3b8d5c9944297ce81b');
  git('merge-base','--is-ancestor',base,product);
  git('merge-base','--is-ancestor',recovery,product);
  assert.equal(scope(base,product),'2bf2bd20bad6aaf656dcd4d4216f69f045cdf93dbda76a741c1820a4ce0bd2ad');
  assert.equal(txt('diff','--name-only',base,product).split('\n').length,41);
  assert.equal(parents(config),product);
  assert.equal(scope(product,config),'85972e9305474c204b50018a90be1222d143caa6e3cf5acaa8b422b40b990b72');
  const migrations = txt('ls-tree','-d','--name-only',product+':prisma/migrations').split('\n');
  assert.equal(migrations.length,46);
  assert.equal(migrations.at(-1),'20261212010000_dynamic_catalog_brands');
}

// Compatibility only. Neither the original source nor PR 77 authorizes a release.
export function baseline(head, reviewed) {
  exact(head);
  checkHistory();
  git('diff','--exit-code','--quiet',recovery,head,'--','prisma');
  if (head === preview) {
    assert.equal(parents(head),product+' '+config);
    assert.equal(tree(head),tree(config));
  } else if (head !== product && head !== config) {
    exact(reviewed);
    assert.equal(parents(reviewed),config);
    assert.deepEqual(txt('diff','--name-status','--no-renames',config,reviewed).split('\n'),[
      'M\t.github/workflows/ci.yml',
      'M\tinfra/release/canary-deploy-config.test.mjs',
      'A\tinfra/testing/schema46-binding.mjs',
      'A\tinfra/testing/schema46-binding.test.mjs',
    ]);
    for (const file of txt('diff','--name-only',config,reviewed).split('\n'))
      assert.match(txt('ls-tree',reviewed,'--',file),/^100644 blob /);
    if (head !== reviewed) {
      assert.equal(parents(head),base+' '+reviewed);
      assert.equal(tree(head),tree(reviewed));
    }
  }
  return recovery;
}

export function bind(env, head) {
  const reviewed = env.F46_REVIEWED_SHA;
  exact(reviewed);
  exact(head);
  assert.equal(env.GITHUB_REPOSITORY,repo);
  assert.equal(env.F45_SOURCE_SHA,head);
  assert.equal(env.GITHUB_SHA,head);
  assert.ok(![product,config,preview].includes(head));
  if (env.GITHUB_EVENT_NAME === 'pull_request') {
    assert.match(env.GITHUB_REF ?? '',/^refs\/pull\/[1-9][0-9]*\/merge$/);
    assert.equal(env.F46_PR_REPO,repo);
    assert.equal(env.F46_PR_HEAD,reviewed);
    assert.equal(env.F46_PR_BASE,base);
    assert.equal(env.GITHUB_BASE_REF,'main');
    assert.notEqual(head,reviewed);
  } else {
    assert.equal(env.GITHUB_REF,'refs/heads/main');
    assert.ok(['push','workflow_dispatch'].includes(env.GITHUB_EVENT_NAME));
    assert.equal(env.F45_CANONICAL_RELEASE,'true');
    assert.equal(env.F46_CANONICAL_SHA,head);
  }
  return baseline(head, reviewed);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  git('diff','--exit-code','--quiet','HEAD','--');
  console.log(bind(process.env,txt('rev-parse','HEAD')));
}
