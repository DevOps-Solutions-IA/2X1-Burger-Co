import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const base = '5eb9e622423ea4ca20f23edb0d1ef6d7599c169f';
export const integrated = 'ecdcfc68753b68f50b1fd6bb62c9e1bc2acbce04';
const f41 = '88b4daca7a40753738190d0a66a9ebd17de60cfb';
export const settings = '9a5f03951de0c6835efadabaeb8c68a876cef043';
export const brands = 'b889595ec0fa4d7266a4f774f31d1f4537e94773';
export const receiptHarness = 'apps/web/tests/receipt-business-settings.test.mjs';
export const receiptDigest = '132433c80b5b4e38af9fae7ee4d7671b73cc8d81935a974a03486d23bd622062';
export const parallel = '2a94d813c316168a62a1ded912e45052b110a4b4';
export const live = 'd04f8c998d34452523b5d8bd2059034af2bb13b2';
export const transition = 'c67284b34bea276b6323e51d2761211677db005d';
export const proposal = '73564df48eeaa2dc2eb972ecfd62df5929ced5cd';
export const product = '758394e4ef1658c22e605229872e1fe15cfe124e';
export const config = '4104710795d24af76931278e38071eadaa159412';
export const preview = '140095d9a615e328929906d219c9126de9e52b55';
export const recovery = 'a43f9275718ea9df07f45c4b8438a1d3944687a2';
export const repo = 'DevOps-Solutions-IA/2X1-Burger-Co';
export const publicationBase = 'bd7f62810f93c11ffe9b16028313c064bc31e24f';
const publicationReview = 'c79ff6383b1176e31392ceb2560b0ebd9da64d3d';
export const patchedRecovery = '634258dabab82cc71495255b63fbe3b77521673a';
const patchedWorkflowDigest = '5ad2e359f8816632d9d442f30293aa4c5129ae7adb49cf3bfc5efc62168811a3';
export const lineageMain = 'f3e1383d93594c9efef18317fe166065b3125d3d';
export const lineageCommit = '673c26f17a5f8b6cc5346af969e8e2f01ede93d3';
const lineagePriorReview = '8937a19c011f90da82128108f1343cb195e0f251';
const lineageHashes = {'.github/workflows/ci.yml': '8a3935ac9ee48cce380204d9f5c08785679cfafaec0500872a9999d440e2c0ef', '.github/workflows/publish-ghcr.yml': '799da1d65526cfa09398bdd9104be6bd237ed7aef03e030b978426fa45546d19', 'infra/release/canary-deploy-config.test.mjs': 'a807be0a4d3ffe13fb768d8f76ec246a44fdc0a11e7d406baf513aa7f9944b00', 'infra/testing/phase3-f41-transition.test.mjs': '4e3ca2dd770da0a508844e15996695a3392f8e9cdeeac574e2250ccfacac063d'};
export const incrementalPrior = 'e06d29f096500c070dfe4eb9bd40d4c87f6ee1bc';
export const migrationOwnerMain = 'b29cbe8849986040f8b3172531f441827fc5b243';
export const migrationOwnerFunctional = 'de134d8d34958490945d7fc0ce919b4ecca20a62';
export const migrationOwnerLineage = 'eb75b23da6bfda99721bf644b53b20132d43d322';
export const migrationOwnerRecovery = '7aa39c0d46f2b32c334ce4239440469cae8ece06';
// Exact successor of the certified schema-46 main. Application delta is sealed separately
// from the admission-only commit; neither changes the historic fixtures or recovery image.
export const kitchenOperationalBase = '665abc9cc0a8f14deca8265230ec8144370e6775';
export const kitchenOperationalProduct = 'febc3cf8bb08c9a7c93bcfa7fb4baa0940888642';
export const kitchenOperationalScope = 'a07663e51c626080b070eecf679567afc6a0f00c6df248f9227371e90b14f233';
export const kitchenAdmissionPaths = [
  'infra/testing/phase3-f41-transition.test.mjs',
  'infra/testing/schema46-binding.mjs',
  'infra/testing/schema46-binding.test.mjs',
];
export const reviewBase = reviewed => parents(reviewed) === kitchenOperationalProduct ? kitchenOperationalBase : parents(reviewed) === migrationOwnerLineage ? migrationOwnerMain : [lineageCommit,incrementalPrior].includes(parents(reviewed)) ? lineageMain : parents(reviewed) === publicationBase ? publicationBase : integrated;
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
  if (reviewed && parents(reviewed) === kitchenOperationalProduct) {
    assert.equal(baseline(kitchenOperationalBase,'a1d5f0d0f14915f3f97e7c39de99a44491436c17'),migrationOwnerRecovery);
    git('merge-base','--is-ancestor',kitchenOperationalBase,kitchenOperationalProduct);
    assert.equal(scope(kitchenOperationalBase,kitchenOperationalProduct),kitchenOperationalScope);
    assert.equal(txt('diff','--name-only',kitchenOperationalBase,kitchenOperationalProduct).split('\n').length,25);
    assert.deepEqual(txt('diff','--name-only','--no-renames',kitchenOperationalProduct,reviewed).split('\n'),kitchenAdmissionPaths);
    for (const path of kitchenAdmissionPaths) assert.match(txt('ls-tree',reviewed,'--',path),/^100644 blob /);
    if (head !== reviewed) {
      assert.equal(parents(head),kitchenOperationalBase+' '+reviewed);
      assert.equal(tree(head),tree(reviewed));
    }
    git('merge-base','--is-ancestor',migrationOwnerRecovery,head);
    git('diff','--exit-code','--quiet',migrationOwnerRecovery,head,'--','apps/api/src/modules/health','prisma','package.json','pnpm-lock.yaml');
    git('diff','--exit-code','--quiet',kitchenOperationalBase,head,'--','.github/workflows','infra/release','infra/testing/owner-parity.fixture.json','infra/testing/phase3-f41-history.test.mjs','infra/testing/f41-evidence-reuse.py');
    return migrationOwnerRecovery;
  }
  if (reviewed && parents(reviewed) === migrationOwnerLineage) {
    assert.equal(baseline(migrationOwnerMain,'6d12c86ae2ffe2da8de96869a7f9202e5e1fc824'),patchedRecovery);
    assert.equal(parents(migrationOwnerFunctional),migrationOwnerMain);
    assert.equal(tree(migrationOwnerFunctional),'86f1da648260becd42c485edb520d4db7bf17a67');
    assert.equal(parents(migrationOwnerRecovery),patchedRecovery);
    assert.equal(tree(migrationOwnerRecovery),'e53ed38ae07fe0fee354beca586e0cfa7a29a3a1');
    assert.equal(parents(migrationOwnerLineage),migrationOwnerFunctional+' '+migrationOwnerRecovery);
    assert.equal(tree(migrationOwnerLineage),tree(migrationOwnerFunctional));
    assert.deepEqual(txt('diff','--name-only','--no-renames',migrationOwnerLineage,reviewed).split('\n'),[
      '.github/workflows/ci.yml',
      '.github/workflows/publish-ghcr.yml',
      'infra/release/canary-deploy-config.test.mjs',
      'infra/testing/phase3-f41-transition.test.mjs',
      'infra/testing/schema46-binding.mjs',
      'infra/testing/schema46-binding.test.mjs',
    ]);
    if (head !== reviewed) {
      assert.equal(parents(head),migrationOwnerMain+' '+reviewed);
      assert.equal(tree(head),tree(reviewed));
    }
    git('merge-base','--is-ancestor',migrationOwnerRecovery,head);
    git('diff','--exit-code','--quiet',migrationOwnerRecovery,head,'--','apps/api/src/modules/health','prisma','package.json','pnpm-lock.yaml');
    return migrationOwnerRecovery;
  }
  if (reviewed && parents(reviewed) === incrementalPrior) {
    assert.equal(baseline(incrementalPrior,incrementalPrior),patchedRecovery);
    const hashes = {".github/workflows/ci.yml": "4fe8baa3d0e1e79aa32ee041ba65395c345395718cf15fe4bcc2f9a17ed9fadc", ".github/workflows/phase3-operational-ci.yml": "2062314fa0c1c2ba91defd6a7f6c31d4bd3423974d67c58dd61926bcac179cd2", "infra/release/release-safety.test.mjs": "a6b8e59c08ca99ebf3d6d26aac33d049dc7959a2e05952c46f03c1501da4fe65", "infra/testing/f41-evidence-reuse.py": "736fe698def7cb2c1c449887923f6447c2ddccd6641c17ff7a899eec6d781416", ".github/workflows/publish-ghcr.yml": "9695d39c5b4f00635170fbc66aecc992573acaf462ffc031e2abf8b0a3e254b1"};
    assert.deepEqual(txt('diff','--name-status','--no-renames',incrementalPrior,reviewed).split('\n'),[
      'M\t.github/workflows/ci.yml',
      'M\t.github/workflows/phase3-operational-ci.yml',
      'M\t.github/workflows/publish-ghcr.yml',
      'M\tinfra/release/release-safety.test.mjs',
      'A\tinfra/testing/f41-evidence-reuse.py',
      'M\tinfra/testing/schema46-binding.mjs',
      'M\tinfra/testing/schema46-binding.test.mjs',
    ]);
    for (const [file,digest] of Object.entries(hashes))
      assert.equal(createHash('sha256').update(git('show',reviewed+':'+file)).digest('hex'),digest,file);
    if (head !== reviewed) {
      assert.equal(parents(head),lineageMain+' '+reviewed);
      assert.equal(tree(head),tree(reviewed));
    }
    git('merge-base','--is-ancestor',patchedRecovery,head);
    git('diff','--exit-code','--quiet',patchedRecovery,head,'--','prisma','package.json','pnpm-lock.yaml');
    return patchedRecovery;
  }
  if (reviewed && parents(reviewed) === lineageCommit) {
    assert.equal(baseline(lineageMain,lineagePriorReview),recovery);
    assert.equal(parents(lineageCommit),lineageMain+' '+patchedRecovery);
    assert.equal(tree(lineageCommit),tree(lineageMain));
    assert.deepEqual(txt('diff','--name-status','--no-renames',lineageCommit,reviewed).split('\n'),[
      'M\t.github/workflows/ci.yml',
      'M\t.github/workflows/publish-ghcr.yml',
      'M\tinfra/release/canary-deploy-config.test.mjs',
      'M\tinfra/testing/phase3-f41-transition.test.mjs',
      'M\tinfra/testing/schema46-binding.mjs',
      'M\tinfra/testing/schema46-binding.test.mjs',
    ]);
    for (const [file,digest] of Object.entries(lineageHashes))
      assert.equal(createHash('sha256').update(git('show',reviewed+':'+file)).digest('hex'),digest,file);
    if (head !== reviewed) {
      assert.equal(parents(head),lineageMain+' '+reviewed);
      assert.equal(tree(head),tree(reviewed));
    }
    git('merge-base','--is-ancestor',patchedRecovery,head);
    git('diff','--exit-code','--quiet',patchedRecovery,head,'--','prisma','package.json','pnpm-lock.yaml');
    return patchedRecovery;
  }
  if (reviewed && reviewed !== publicationReview && parents(reviewed) === publicationBase) {
    baseline(publicationBase, publicationReview);
    const workflow = '.github/workflows/publish-ghcr.yml';
    assert.deepEqual(txt('diff','--name-status','--no-renames',publicationBase,reviewed).split('\n'),[
      'M\t'+workflow,
      'M\tinfra/testing/schema46-binding.mjs',
      'M\tinfra/testing/schema46-binding.test.mjs',
    ]);
    assert.equal(createHash('sha256').update(git('show',reviewed+':'+workflow)).digest('hex'),patchedWorkflowDigest);
    assert.equal(parents(patchedRecovery),recovery);
    assert.equal(tree(patchedRecovery),'93923f39342178420e1ce8b54a0b9ddd3da46399');
    assert.deepEqual(txt('diff','--name-only',recovery,patchedRecovery).split('\n'),['package.json','pnpm-lock.yaml']);
    git('diff','--exit-code','--quiet',patchedRecovery,publicationBase,'--','package.json','pnpm-lock.yaml');
    if (head !== reviewed) {
      assert.equal(parents(head),publicationBase+' '+reviewed);
      assert.equal(tree(head),tree(reviewed));
    }
    return recovery;
  }
  if (head === preview) {
    assert.equal(parents(head),product+' '+config);
    assert.equal(tree(head),tree(config));
  } else if (head !== product && head !== config) {
    exact(reviewed);
    assert.equal(parents(proposal),config);
    assert.equal(scope(config,proposal),'73e707937cdf3549a01dc59b356a90f9b339a0423f183c2acbe751051b273148');
    assert.equal(parents(transition),proposal);
    assert.equal(scope(proposal,transition),'fedd6b8ad08e13e822b3e49e86ce17317ffb7bc94b9875c4b30f78096dd71c65');
    assert.equal(parents(live),transition);
    assert.equal(scope(transition,live),'87a4b3a64661f6c2e174ce79cca60936e8b50d6f3d005d4d9fd5887431d3b669');
    assert.equal(parents(parallel),live);
    assert.equal(scope(live,parallel),'d0e6d176d9a7d7e5983e5238a05dbcd9c5393da1d670ac3552c255044885d169');
    assert.equal(parents(brands),parallel,'review must cover the brand editor and workflow contract corrections');
    const editor = 'apps/web/src/app/(app)/products/page.tsx';
    assert.deepEqual(txt('diff','--name-status','--no-renames',parallel,brands).split('\n'),[
      'M\t'+editor,
      'M\tinfra/release/release-safety.test.mjs',
      'M\tinfra/testing/schema46-binding.mjs',
      'M\tinfra/testing/schema46-binding.test.mjs',
    ]);
    assert.equal(createHash('sha256').update(git('show',brands+':infra/release/release-safety.test.mjs')).digest('hex'),
      'd54fe3995dc8e8f4efbd3e3aed8573feaac33bd8a2f16536ab87c189fee68931','exact release safety contract');
    assert.equal(createHash('sha256').update(git('show',brands+':'+editor)).digest('hex'),
      '4fa288e97bdf403c234ec183a938358590e149ecc01d2d63b6cf901caf6b69b6','brand editor content');
    assert.equal(scope(parallel,brands),'6533c1ec9c11ddc1a7d5b6b041eb7bf1a2ca712791b9a7f36129771d8923433d');
    assert.equal(parents(settings),brands,'review must cover the receipt harness transition');
    assert.deepEqual(txt('diff','--name-status','--no-renames',brands,settings).split('\n'),[
      'M\t'+receiptHarness,
      'M\tinfra/testing/phase3-f41-transition.test.mjs',
      'M\tinfra/testing/schema46-binding.mjs',
      'M\tinfra/testing/schema46-binding.test.mjs',
    ]);
    assert.equal(createHash('sha256').update(git('show',settings+':'+receiptHarness)).digest('hex'),
      receiptDigest,'exact receipt harness');
    assert.equal(scope(brands,settings),'7197b0db82b8a810ddc60c78cb0127a1e38572522a177584fd94aa0c9475e29f');
    assert.equal(parents(f41),settings,'review must cover the F41 runner transition');
    assert.deepEqual(txt('diff','--name-status','--no-renames',settings,f41).split('\n'),[
      'M\t.github/workflows/phase3-operational-ci.yml',
      'M\tinfra/release/release-safety.test.mjs',
      'M\tinfra/testing/phase3-f41-history.test.mjs',
      'M\tinfra/testing/schema46-binding.mjs',
      'M\tinfra/testing/schema46-binding.test.mjs',
    ]);
    assert.equal(parents(integrated),base+' '+f41);
    assert.equal(tree(integrated),tree(f41));
    assert.equal(parents(reviewed),integrated,'review must cover schema 46 recovery publication');
    const workflow = '.github/workflows/publish-ghcr.yml';
    assert.deepEqual(txt('diff','--name-status','--no-renames',integrated,reviewed).split('\n'),[
      'M\t'+workflow,
      'M\tinfra/testing/schema46-binding.mjs',
      'M\tinfra/testing/schema46-binding.test.mjs',
    ]);
    assert.equal(createHash('sha256').update(git('show',reviewed+':'+workflow)).digest('hex'),
      '2664fc20cddbf5f3a8166b56b1a88ebd380451ac30f9a8d9484b8b6a38754f51','reviewed publication workflow');
    assert.deepEqual(txt('diff','--name-status','--no-renames',live,parallel).split('\n'),[
      'M\t.github/workflows/ci.yml',
      'M\t.github/workflows/phase3-operational-ci.yml',
      'A\tinfra/testing/phase3-f41-history.test.mjs',
      'M\tinfra/testing/phase3-f41-transition.test.mjs',
      'M\tinfra/testing/schema46-binding.mjs',
      'M\tinfra/testing/schema46-binding.test.mjs',
    ]);
    assert.deepEqual(txt('diff','--name-status','--no-renames',transition,parallel).split('\n'),[
      'M\t.github/workflows/ci.yml',
      'M\t.github/workflows/phase3-operational-ci.yml',
      'A\tinfra/testing/phase3-f41-history.test.mjs',
      'M\tinfra/testing/phase3-f41-transition.test.mjs',
      'M\tinfra/testing/schema46-binding.mjs',
      'M\tinfra/testing/schema46-binding.test.mjs',
    ]);
    assert.deepEqual(txt('diff','--name-status','--no-renames',proposal,parallel).split('\n'),[
      'M\t.github/workflows/ci.yml',
      'M\t.github/workflows/phase3-operational-ci.yml',
      'A\tinfra/testing/phase3-f41-history.test.mjs',
      'A\tinfra/testing/phase3-f41-transition.test.mjs',
      'M\tinfra/testing/schema46-binding.mjs',
      'M\tinfra/testing/schema46-binding.test.mjs',
    ]);
    assert.deepEqual(txt('diff','--name-status','--no-renames',config,parallel).split('\n'),[
      'M\t.github/workflows/ci.yml',
      'M\t.github/workflows/phase3-operational-ci.yml',
      'M\tinfra/release/canary-deploy-config.test.mjs',
      'A\tinfra/testing/phase3-f41-history.test.mjs',
      'A\tinfra/testing/phase3-f41-transition.test.mjs',
      'A\tinfra/testing/schema46-binding.mjs',
      'A\tinfra/testing/schema46-binding.test.mjs',
    ]);
    for (const file of txt('diff','--name-only',config,reviewed).split('\n'))
      assert.match(txt('ls-tree',reviewed,'--',file),/^100644 blob /);
    if (head !== reviewed) {
      assert.equal(parents(head),integrated+' '+reviewed);
      assert.equal(tree(head),tree(reviewed));
    }
  }
  return recovery;
}

export function bind(env, head) {
  const reviewed = env.F46_REVIEWED_SHA;
  assert.match(reviewed ?? '',/^[a-f0-9]{40}$/,'F46_REVIEWED_SHA must identify the exact revision approved for certification');
  exact(head);
  assert.equal(env.GITHUB_REPOSITORY,repo);
  assert.equal(env.F45_SOURCE_SHA,head);
  assert.equal(env.GITHUB_SHA,head);
  assert.ok(![product,config,preview].includes(head));
  if (env.GITHUB_EVENT_NAME === 'pull_request') {
    assert.match(env.GITHUB_REF ?? '',/^refs\/pull\/[1-9][0-9]*\/merge$/);
    assert.equal(env.F46_PR_REPO,repo);
    assert.equal(env.F46_PR_HEAD,reviewed);
    assert.equal(env.F46_PR_BASE,reviewBase(reviewed));
    assert.equal(env.GITHUB_BASE_REF,'main');
    assert.notEqual(head,reviewed);
  } else {
    assert.equal(env.GITHUB_REF,'refs/heads/main');
    assert.ok(['push','workflow_dispatch'].includes(env.GITHUB_EVENT_NAME));
    assert.equal(env.F45_CANONICAL_RELEASE,'true');
    assert.equal(env.F46_CANONICAL_SHA,head,'F46_CANONICAL_SHA must match the exact main checkout');
  }
  return baseline(head, reviewed);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  git('diff','--exit-code','--quiet','HEAD','--');
  console.log(bind(process.env,txt('rev-parse','HEAD')));
}
