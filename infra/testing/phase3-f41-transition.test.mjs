import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { base, product, bind, brands, receiptHarness, receiptDigest, migrationOwnerMain, migrationOwnerLineage, kitchenOperationalBase, kitchenOperationalProduct } from './schema46-binding.mjs';

const origin = '3f26607026d3bc3df8b887ca2e051c1df3b7e853';
const chain = '18fe3506aefd61d8241361dee6eaec5a4f1afeab';
const record = 'infra/testing/owner-parity.f41-owner3354-review.json';
const git = (...args) => execFileSync('git',['--no-replace-objects',...args]);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const bytes = (ref,path) => git('show',ref+':'+path);
const rows = JSON.parse(bytes(origin,record)).changes;

function checkFile(path, actual, mode, regular, resolved) {
  assert.equal(resolved,resolve(path),'linked path');
  assert.ok(regular,'non-regular file');
  assert.equal(mode,0o644,'unexpected mode');
  assert.equal(digest(actual),digest(bytes(base,path)),path);
}

test('all eight live paths match frozen main, including exactly two then three historical changes',()=>{
  assert.equal(rows.length,8);
  assert.equal(new Set(rows.map(row=>row.path)).size,8);
  const first = [], second = [];
  for (const {path,current,mode} of rows) {
    assert.equal(digest(bytes(origin,path)),current);
    assert.equal(mode,'100644');
    const middle = digest(bytes(chain,path));
    if (current !== middle) first.push(path);
    if (middle !== digest(bytes(base,path))) second.push(path);
    const stat = lstatSync(path);
    checkFile(path,readFileSync(path),stat.mode & 0o7777,stat.isFile(),realpathSync(path));
  }
  assert.deepEqual(first,['apps/web/src/components/sale-counters.tsx','apps/web/tests/jornada-product-counters.test.mjs']);
  assert.deepEqual(second,['apps/web/src/app/(app)/dashboard/page.tsx','apps/web/src/components/app-shell.tsx',
    'apps/web/tests/pos-adaptive.browser.test.mjs']);
  git('diff','--exit-code',base,'HEAD','--',...rows.map(r=>r.path));
});

test('reject altered bytes, restored obsolete dashboard, changed mode and links',()=>{
  const path = rows[0].path;
  const current = bytes(base,path);
  for (const row of rows)
    assert.throws(()=>checkFile(row.path,Buffer.from('changed'),0o644,true,resolve(row.path)),assert.AssertionError);
  assert.throws(()=>checkFile(path,bytes(origin,path),0o644,true,resolve(path)),assert.AssertionError);
  assert.throws(()=>checkFile(path,current,0o755,true,resolve(path)),/unexpected mode/);
  assert.throws(()=>checkFile(path,current,0o644,false,resolve(path)),/non-regular/);
  assert.throws(()=>checkFile(path,current,0o644,true,resolve('other')),/linked path/);
});

// Keep the 176 paths, 74 supplements and eight additional F41 paths distinct.
const fixture = 'infra/testing/owner-parity.fixture.json';
const governance = ['.github/workflows/ci.yml','.github/workflows/phase3-operational-ci.yml',
  'infra/release/canary-deploy-config.test.mjs','infra/testing/phase3-f41-history.test.mjs',
  'infra/testing/phase3-f41-transition.test.mjs',
  'infra/testing/schema46-binding.mjs','infra/testing/schema46-binding.test.mjs'];
function inventory(raw) {
  assert.equal(digest(raw),'8d3ed9231d92b6b7281f95be567112bcbe7343c0c9b822405e6a90e5528a0976','fixture digest');
  const {files,supplements,exceptions} = JSON.parse(raw);
  assert.deepEqual([files.length,supplements.length,exceptions.length],[176,74,35]);
  const paths = [...files,...supplements].map(row=>row.path);
  assert.equal(new Set([...paths,...rows.map(row=>row.path)]).size,258);
  assert.deepEqual(paths.filter(p=>governance.includes(p)),[governance[0]]);
  return paths;
}
function listing(ref) {
  return new Map(git('ls-tree','-r','-z',ref).toString().split('\0').filter(Boolean).map(row=>{
    const [meta,path] = row.split('\t');
    return [path,meta];
  }));
}
function physical(path,meta) {
  assert.match(meta,/^100(644|755) blob [a-f0-9]{40}$/);
  assert.equal(realpathSync(path),resolve(path),'linked path');
  const st = lstatSync(path);
  assert.ok(st.isFile(),'non-regular file');
  assert.equal(st.mode & 0o7777,parseInt(meta.slice(3,6),8),'unexpected mode');
  const raw = readFileSync(path);
  const blob = createHash('sha1').update('blob '+raw.length+'\0').update(raw).digest('hex');
  assert.equal(blob,meta.split(' ')[2],'physical bytes: '+path);
}
test('live snapshot, supplements and seven governance files match their exact sources',()=>{
  const head = git('rev-parse','HEAD').toString().trim();
  // Workflow steps also call the binding CLI unconditionally. Local checks only compare bytes.
  if (process.env.GITHUB_ACTIONS === 'true') bind(process.env,head);
  const reviewed = process.env.GITHUB_ACTIONS === 'true' ? process.env.F46_REVIEWED_SHA : head;
  const paths = inventory(bytes(origin,fixture));
  const main = listing(base), approved = listing(product), review = listing(reviewed), current = listing(head);
  physical(fixture,listing(origin).get(fixture));
  const changed = paths.filter(p=>main.get(p)!==approved.get(p));
  assert.equal(changed.length,17);
  const previous = listing(brands);
  assert.deepEqual(paths.filter(p=>approved.get(p)!==previous.get(p)),[governance[0]]);
  const operationalDelta = [
    'apps/api/src/modules/orders/orders.service.ts',
    'apps/api/src/modules/orders/orders.waiter-workspace.integration.spec.ts',
    'apps/web/src/app/(waiter)/waiter/page.client.tsx',
    'apps/web/src/features/kitchen/KitchenTvDisplay.tsx',
    'apps/web/src/features/kitchen/kitchen-display.module.css',
    'apps/web/src/features/kitchen/kitchen-display.ts',
    'apps/web/src/features/kitchen/useKitchenDisplay.ts',
    'apps/web/tests/kitchen-board-hook.test.mjs',
    'apps/web/tests/kitchen-display.test.mjs',
    'apps/web/tests/kitchen-ui.test.mjs',
  ];
  const isKitchenSuccessor = execFileSync('git',['merge-base',kitchenOperationalProduct,head],{encoding:'utf8'}).trim() === kitchenOperationalProduct;
  const approvedOperational = isKitchenSuccessor ? operationalDelta : [];
  if (isKitchenSuccessor) {
    const baseline = listing(kitchenOperationalBase);
    const exactProduct = listing(kitchenOperationalProduct);
    assert.deepEqual(paths.filter(p=>baseline.get(p)!==exactProduct.get(p)).sort(),operationalDelta);
    for (const p of operationalDelta) assert.equal(current.get(p),exactProduct.get(p),p);
  }
  let ownerDelta = [];
  // Only the exact, separately reviewed migration-history successor may change these three fixture paths.
  const isOwnerSuccessor = head === migrationOwnerLineage ||
    execFileSync('git',['merge-base',migrationOwnerLineage,head],{encoding:'utf8'}).trim() === migrationOwnerLineage;
  if (isOwnerSuccessor) {
    ownerDelta = ['apps/api/src/modules/health/health.service.spec.ts',
      'apps/api/src/modules/health/migration-identity.spec.ts','infra/docker/Dockerfile.api'];
    const prior = listing(migrationOwnerMain);
    assert.deepEqual(paths.filter(p=>prior.get(p)!==current.get(p)).sort(),[governance[0],...ownerDelta,...approvedOperational].sort());
  }
  assert.deepEqual(paths.filter(p=>previous.get(p)!==current.get(p)).sort(),[governance[0],receiptHarness,...ownerDelta,...approvedOperational].sort());
  assert.equal(digest(bytes(reviewed,receiptHarness)),receiptDigest);
  assert.match(review.get(receiptHarness),/^100644 blob /);
  for (const p of new Set([...paths,...governance])) {
    const expected = (governance.includes(p) || p===receiptHarness || ownerDelta.includes(p) || approvedOperational.includes(p) ? review : changed.includes(p) ? approved : main).get(p);
    assert.equal(current.get(p),expected,p);
    physical(p,expected);
  }
});
test('reject modified fixture, incorrect Git mode and bytes on disk',()=>{
  assert.throws(()=>inventory(Buffer.from('{}')),/fixture digest/);
  const meta = listing(origin).get(fixture);
  assert.throws(()=>physical(fixture,meta.replace('100644','100755')),/unexpected mode/);
  assert.throws(()=>physical(fixture,'100644 blob '+'0'.repeat(40)),/physical bytes/);
});
