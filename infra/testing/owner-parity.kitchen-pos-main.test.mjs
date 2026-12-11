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

  // Approved combined Cocina scope: general instructions and Meseros Mostrador.
  // Signing/CI runner routing only: app and immutable attestation controls are unchanged.
  // The release rerun keeps the exact app and credentials policy. Only the
  // isolated test transport and the approved protobuf patch can change.
  // Narrow successor: equivalent regex, bounded manual dedicated-runner timeout.
  // Only test fixtures changed. All restaurant runtime and signing code is frozen.
  // Rootless quality storage, fixture locking and read-only runner admission.
  // No restaurant runtime or signed publication changes are permitted here.
  // Narrow packaging-only performance successor; all runtime code and CI gates unchanged.
  // Proposed owner-reviewed, one-time signing continuation. Source is the
  // frozen parent, not the workflow successor. No historical branch is removed.
  const signingRecoveryParent = '7c76f53f39a49e6771e9a6f3124b3d0deeda3358';
  if (txt('show','-s','--format=%P',head) === signingRecoveryParent) {
    const workflow = '.github/workflows/publish-ghcr.yml';
    const guard = 'infra/testing/owner-parity.kitchen-pos-main.test.mjs';
    assert.deepEqual(txt('diff','--name-only','--no-renames',signingRecoveryParent,head).split('\n').sort(), [workflow,guard].sort());
    assert.equal(txt('rev-parse',head+':'+workflow),'bf53001fb5ff7507ac2f8d341ab5caad3ca36af5');
    assert.equal(txt('ls-tree',head,'--',workflow).split(' ')[0],'100644');
    assert.equal(txt('ls-tree',head,'--',guard).split(' ')[0],'100644');
    git('diff','--exit-code',signingRecoveryParent,head,'--','apps','prisma','package.json','pnpm-lock.yaml','infra/release','.github/workflows/ci.yml');
    return;
  }
  const approvedPackagingParent = '5f88a72f77975a32aae5dc6e91f3fb64af8ca7be';
  if (txt('show','-s','--format=%P',head) === approvedPackagingParent) {
    const guard = 'infra/testing/owner-parity.kitchen-pos-main.test.mjs';
    const frozen = new Map([
      ['infra/docker/Dockerfile.api', '0cfc294fce5dc813d97a64d48025af066f4e7759'],
      ['infra/docker/Dockerfile.web', 'd3d2e3fd322738805aa936080528ca4499c7c14a'],
      ['infra/release/release-safety.test.mjs', 'c59e610c73c03965d242f5f2e947171833e66eef'],
    ]);
    assert.deepEqual(txt('diff','--name-only','--no-renames',approvedPackagingParent,head).split('\n').sort(),
      [...frozen.keys(), guard].sort());
    for (const [file, blob] of frozen) {
      assert.equal(txt('rev-parse',head+':'+file),blob);
      assert.equal(txt('ls-tree',head,'--',file).split(' ')[0],'100644');
    }
    git('diff','--exit-code',approvedPackagingParent,head,'--','apps','prisma','package.json','pnpm-lock.yaml','.github/workflows','infra/release/build-artifacts.sh','infra/release/verify-artifact-reproducibility.mjs');
    return;
  }
  const approvedDedicatedParent = '89d914e28aebf65ac19c1d34ac2083ab9f0e2d6c';
  if (txt('show','-s','--format=%P',head) === approvedDedicatedParent) {
    const guard = 'infra/testing/owner-parity.kitchen-pos-main.test.mjs';
    const frozen = new Map([
      ['apps/api/src/tests/helpers/test-data.ts', '2d399dfeccb5785b9aea4886b6b1a44b010c95aa'],
      ['.github/workflows/ci.yml', '4ee0fb26e77740dc41f3b36dc2ec89dbe129c777'],
      ['infra/release/ci-dedicated-disk-check.sh', 'd0872eb4947a4ff149f59e8268f14658bc147fd5'],
      ['infra/release/ci-dedicated-disk-check.test.mjs', 'eb4804f0f60b7b1a31ffe7c4066eaa3a718f97d7'],
    ]);
    assert.deepEqual(txt('diff','--name-only','--no-renames',approvedDedicatedParent,head).split('\n').sort(),
      [...frozen.keys(), guard].sort());
    for (const [file, blob] of frozen) {
      assert.equal(txt('rev-parse',head+':'+file),blob);
      assert.equal(txt('ls-tree',head,'--',file).split(' ')[0],'100644');
    }
    git('diff','--exit-code',approvedDedicatedParent,head,'--','apps/web','prisma','package.json','pnpm-lock.yaml','.github/workflows/publish-ghcr.yml','infra/release/ci-runner-disk-preflight.sh','infra/release/ci-runner-disk-preflight.test.mjs');
    return;
  }
  const approvedFixtureParent = 'a4c95a6b02988a8643e852f58d5625c6aeab6038';
  if (txt('show','-s','--format=%P',head) === approvedFixtureParent) {
    const guard = 'infra/testing/owner-parity.kitchen-pos-main.test.mjs';
    const fixture = 'apps/api/src/tests/helpers/test-data.ts';
    assert.deepEqual(txt('diff','--name-only','--no-renames',approvedFixtureParent,head).split('\n').sort(),
      [fixture, guard].sort());
    assert.equal(txt('rev-parse',head+':'+fixture),'e6ffa61040c7168343f045eac53cc5df7db6eec3');
    assert.equal(txt('ls-tree',head,'--',fixture).split(' ')[0],'100644');
    git('diff','--exit-code',approvedFixtureParent,head,'--','apps/web','prisma','package.json','pnpm-lock.yaml','.github/workflows','infra/release');
    return;
  }
  const approvedCocinaParent = '490af0c5f2086d1f4b700e2922407436dbcb6782';
  if (txt('show','-s','--format=%P',head) === approvedCocinaParent) {
    const guard = 'infra/testing/owner-parity.kitchen-pos-main.test.mjs';
    const frozen = new Map([
      ['apps/web/src/features/kitchen/useKitchenDeviceQueue.ts', 'ba375bf2e4575f97fdef940d5418d683d61ca398'],
      ['apps/api/src/modules/orders/orders.phase8-kitchen-authority.integration.spec.ts', '7261e758c627b7e96bc1232e01c94847c6166465'],
      ['apps/api/src/modules/orders/kitchen-public-projection.ts', '0395102c32bdcbe5d16d51026c464ad335563050'],
      ['.github/workflows/publish-ghcr.yml', 'baaaa58aefe5740d4b3da469a4ea01b4bb3ba75d'],
    ]);
    assert.deepEqual(txt('diff','--name-only','--no-renames',approvedCocinaParent,head).split('\n').sort(),
      [...frozen.keys(), guard].sort());
    for (const [file, blob] of frozen) {
      assert.equal(txt('rev-parse',head+':'+file),blob);
      assert.equal(txt('ls-tree',head,'--',file).split(' ')[0],'100644');
    }
    git('diff','--exit-code',approvedCocinaParent,head,'--','prisma','package.json','pnpm-lock.yaml','.github/workflows/ci.yml','infra/release');
    return;
  }
  const approvedRunnerRoute = '27630c6d40a80f84afa476e4b770a4a488fb5eca';
  if (txt('show','-s','--format=%P',head) === approvedRunnerRoute) {
    const guard = 'infra/testing/owner-parity.kitchen-pos-main.test.mjs';
    const frozen = new Map([
      ['.github/workflows/ci.yml', '916a3a0d31b85dc110a0c674c370cac107256c5d'],
      ['infra/testing/pos-adjustment-ci.mjs', '8bbc24c69574c5ad1586a37e2d8c315c40c2306b'],
      ['infra/testing/pos-adjustment-ci.test.mjs', '7293aac602805eea53177e8b03b00e3d0d42a129'],
      ['package.json', '2a96005c8ffbdd4b1145ce70d4cd263874ebb63a'],
      ['pnpm-lock.yaml', '01a31c398206c720788502b906131f883c8f2ae7'],
    ]);
    assert.deepEqual(txt('diff','--name-only','--no-renames',approvedRunnerRoute,head).split('\n').sort(),
      [...frozen.keys(), guard].sort());
    for (const [file, blob] of frozen) {
      assert.equal(txt('rev-parse',head+':'+file), blob);
      assert.equal(txt('ls-tree',head,'--',file).split(' ')[0], '100644');
    }
    const old = JSON.parse(txt('show',approvedRunnerRoute+':package.json'));
    assert.equal(old.pnpm.overrides.protobufjs, '7.6.5');
    old.pnpm.overrides.protobufjs = '7.6.6';
    assert.deepEqual(JSON.parse(txt('show',head+':package.json')),old);
    git('diff','--exit-code',approvedRunnerRoute,head,'--','apps','prisma','infra/release','.github/workflows/publish-ghcr.yml');
    return;
  }
  const approvedCombinedPackage = '4de50c2f065b0ec9895b7de4269db0f1a5fc3515';
  if (txt('show','-s','--format=%P',head) === approvedCombinedPackage) {
    assert.equal(txt('rev-parse',approvedCombinedPackage+'^'), '330421af1795cec151fac129e76b1a4d8a6bb60f');
    const guard = 'infra/testing/owner-parity.kitchen-pos-main.test.mjs';
    const frozen = new Map([
      ['.github/workflows/ci.yml', '58c7f726a29c61a3665f226b8242df1b6ee58935'],
      ['.github/workflows/publish-ghcr.yml', 'd5478c87be07396a17af3f6e9504a331b2ee1c08'],
    ]);
    assert.deepEqual(txt('diff','--name-only','--no-renames',approvedCombinedPackage,head).split('\n').sort(),
      [...frozen.keys(), guard].sort());
    for (const [file, blob] of frozen) {
      assert.equal(txt('rev-parse',head+':'+file), blob);
      assert.equal(txt('ls-tree',head,'--',file).split(' ')[0], '100644');
    }
    git('diff','--exit-code',approvedCombinedPackage,head,'--','apps','prisma','infra/release');
    return;
  }
  const approvedCombinedKitchen = '330421af1795cec151fac129e76b1a4d8a6bb60f';
  if (txt('show','-s','--format=%P',head) === approvedCombinedKitchen) {
    const reviewedInstructions = '4648330c897307f5937eb5565aec33d4277a32c5';
    const guard = 'infra/testing/owner-parity.kitchen-pos-main.test.mjs';
    assert.equal(txt('rev-parse',approvedCombinedKitchen+'~2'), reviewedInstructions);
    assert.equal(txt('rev-parse',reviewedInstructions+':'+guard), '57aea75da11a7a81e0a9998af42a75d044c9365c');
    const frozen = new Map([
      ['apps/api/src/modules/orders/kitchen-device.controller.ts', 'a2f260522be56874fb8c06e2dcf38fe283f5b614'],
      ['apps/api/src/modules/orders/kitchen-device.service.ts', 'a3bbeb3f0428e46cdc38312b00ebc5be613802d5'],
      ['apps/api/src/modules/orders/kitchen-public-projection.spec.ts', '71bf230434bc6b60591e51330ec40cd7eccc0efd'],
      ['apps/api/src/modules/orders/kitchen-public-projection.ts', '3849b6eaf203cf4341cbd813c232b0086bb84dee'],
      ['apps/api/src/modules/orders/orders.phase8-kitchen-authority.integration.spec.ts', '3d34c2734f2892af4663c4355c3969f5f9cdc378'],
      ['apps/api/src/modules/orders/orders.service.ts', '362f0db1cb644110075ed2d1195c8bfe0851fb56'],
      ['apps/web/src/features/kitchen/KitchenTvDisplay.tsx', '288f820cc12c4bd1a0020456cca681c362b067da'],
      ['apps/web/src/features/kitchen/kitchen-card-layout.ts', 'a9bcd4c79f59ae2ea6aa6a72184daebbc425a5fa'],
      ['apps/web/src/features/kitchen/kitchen-display.ts', '7f5a574b30f0b3c28838532cbcb2f5307dba446e'],
      ['apps/web/src/features/kitchen/kitchen-queue.ts', '03b79d7c9f4bd1bacaa555f412d37c09dab6b370'],
      ['apps/web/src/features/kitchen/useKitchenDeviceQueue.ts', 'a7292767179c59229e2b31fa14bf5296f1cdce8d'],
      ['apps/web/src/features/kitchen/useKitchenDisplay.ts', 'a68439f92d80aad885d61e2b921783366562191d'],
      ['apps/web/tests/kitchen-board-hook.test.mjs', '4882859930e07eb0e2136a2cfa2464b44d49959b'],
      ['apps/web/tests/kitchen-device.test.mjs', 'abd29583d738b94f034c1a0a63c5d0966ca5af15'],
      ['apps/web/tests/kitchen-display.test.mjs', 'c2f740ee5d1733a78f2e398f44b49bb70d0bfc36'],
      ['apps/web/tests/kitchen-ui.test.mjs', '00dc083cd3ff42c5bf901a853ec53bb977108fd4'],
    ]);
    assert.deepEqual(txt('diff','--name-only','--no-renames',reviewedInstructions,head).split('\n').sort(),
      [...frozen.keys(), guard].sort());
    assert.equal(txt('diff','--name-only','--no-renames',approvedCombinedKitchen,head), guard);
    for (const [file, blob] of frozen) {
      assert.equal(txt('rev-parse',head+':'+file), blob);
      assert.equal(txt('ls-tree',head,'--',file).split(' ')[0], '100644');
    }
    git('diff','--exit-code',reviewedInstructions,head,'--','prisma','.github/workflows','infra/release');
    return;
  }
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
