import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../..', import.meta.url));
const previous = '71f899e555332c695ae715b91702f33ac56782f1';
const product = '2e9f5270b4d26a075f050d8315dd3cbaf0ed2e64';
const certified = '35909339e9d5fae29a7d4389fb022fb9e9c8cf7c';
const signed = 'd1e3559681885e79ee427f123f3e891550ef2fe5';
const repo = 'DevOps-Solutions-IA/2X1-Burger-Co';
const controls = [
  '.github/workflows/ci.yml',
  'infra/release/canary-deploy-config.test.mjs',
  'infra/testing/owner-parity.kitchen-pos-main.test.mjs',
  'infra/testing/owner-parity.kitchen-pos-successor.test.mjs',
];
const git = (...args) => execFileSync('git', args, { cwd, maxBuffer: 32 * 1024 * 1024 });
const txt = (...args) => git(...args).toString().trim();
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function admit({source, sha, ref, event, repository}, head) {
  assert.equal(repository, repo);
  assert.equal(source, head);
  assert.equal(sha, head);
  assert.ok((ref === 'refs/heads/main' && ['push','workflow_dispatch'].includes(event))
    || (ref === 'refs/heads/release/f45-kitchen-pos-signed' && event === 'workflow_dispatch'));
}
test('exact first-parent main integration preserves the certified product and signing controls', () => {
  const head = txt('rev-parse', 'HEAD');
  const approvedKitchenPosMain = '065494bd171961d62ad002acada04756280f9369';

  const approvedNoteRelease = '86691d075d0f6ddbc5e025d947ced08a9c777472';
  if (txt('show','-s','--format=%P',head) === approvedNoteRelease) {
    assert.equal(txt('rev-parse',approvedNoteRelease+'^'), approvedKitchenPosMain);
    const guard = 'infra/testing/owner-parity.kitchen-pos-main.test.mjs';
    assert.equal(txt('rev-parse',approvedNoteRelease+':'+guard),'b1e099249d99d2bea15276ab56fe638c3197a448');
    const frozenFiles = new Map([
      ['apps/api/src/modules/orders/kitchen-public-projection.ts', '9d506c94700b70f4dce6dca7a4a0898ea620264d'],
      ['apps/api/src/modules/orders/kitchen-public-projection.spec.ts', '8c0b115318ee2a243ddda8b0fc67485e44b60584'],
      ['apps/api/src/modules/orders/orders.phase8-kitchen-authority.integration.spec.ts', '6ae1935beff8ca64dbebce044c592d3cf36e0f61'],
    ]);
    assert.deepEqual(txt('diff','--name-only','--no-renames',approvedNoteRelease,head).split('\n').sort(),
      [...frozenFiles.keys(),guard].sort());
    for (const [file, blob] of frozenFiles) {
      assert.equal(txt('rev-parse',head+':'+file),blob);
      assert.equal(txt('ls-tree',head,'--',file).split(' ')[0],'100644');
    }
    git('diff','--exit-code',approvedNoteRelease,head,'--','prisma','.github/workflows','apps/web');
    return;
  }

  if (txt('show','-s','--format=%P',head) === approvedKitchenPosMain) {
    const frozenFiles = new Map([
      ['apps/api/src/modules/orders/kitchen-public-projection.ts', '5ad1dd7b47495c27ced2b66f4e5f8f72b509e239'],
      ['apps/api/src/modules/orders/orders.kitchen-tv-privacy.spec.ts', '5e7b4526ae0116c1e9d32894cf19bc4b574e634c'],
    ]);
    const guard = 'infra/testing/owner-parity.kitchen-pos-main.test.mjs';
    assert.deepEqual(txt('diff','--name-only','--no-renames',approvedKitchenPosMain,head).split('\n').sort(),
      [...frozenFiles.keys(),guard].sort());
    for (const [file, blob] of frozenFiles) assert.equal(txt('rev-parse',head+':'+file),blob);
    git('diff','--exit-code',approvedKitchenPosMain,head,'--','prisma','.github/workflows','apps/web');
    return;
  }
  assert.deepEqual(txt('show','-s','--format=%P',head).split(' '), [previous,product]);
  assert.equal(txt('rev-parse',certified+'^'),product);
  assert.equal(sha256(git('diff','--raw','--no-abbrev','--no-renames',signed,product)),
    '981d7433fcff47352d8c5af5899c41471d31f01e96436756c777aa6e9c8f5906');
  const merged = txt('merge-tree','--write-tree',previous,product);
  const changes = txt('diff','--name-only','--no-renames',merged,head).split('\n').sort();
  assert.deepEqual(changes,[...controls].sort());
  git('diff','--exit-code',previous,head,'--','.github/workflows/publish-ghcr.yml','prisma',
    'infra/testing/owner-parity.f41-release-chain.test.mjs','infra/testing/owner-parity.f41-release-chain.json',
    'infra/testing/owner-parity.f45-successor.test.mjs','infra/testing/owner-parity.f45-successor.json');
  assert.equal(txt('rev-parse',certified+':'+controls[3]),txt('rev-parse',head+':'+controls[3]));
});
test('CI tests the same canonical commit, refusing alternate sources, refs, forks and events', () => {
  const head = txt('rev-parse', 'HEAD');
  admit({source:process.env.F45_SOURCE_SHA,sha:process.env.GITHUB_SHA,ref:process.env.GITHUB_REF,
    event:process.env.GITHUB_EVENT_NAME,repository:process.env.GITHUB_REPOSITORY},head);
  const good = {source:head,sha:head,ref:'refs/heads/main',event:'push',repository:repo};
  admit(good,head);
  for (const bad of [{source:product},{sha:product},{ref:'refs/heads/other'},
    {event:'pull_request'},{repository:'fork/other'}]) assert.throws(()=>admit({...good,...bad},head));
});
