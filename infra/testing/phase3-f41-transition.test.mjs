import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { base } from './schema46-binding.mjs';

const origin = '3f26607026d3bc3df8b887ca2e051c1df3b7e853';
const chain = '18fe3506aefd61d8241361dee6eaec5a4f1afeab';
const legacy = 'infra/testing/owner-parity.test.mjs';
const record = 'infra/testing/owner-parity.f41-owner3354-review.json';
const verifier = 'infra/testing/owner-parity.f41-release-chain.test.mjs';
const receipt = 'infra/testing/owner-parity.f41-release-chain.json';
const git = (...args) => execFileSync('git',['--no-replace-objects',...args]);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const bytes = (ref,path) => git('show',ref+':'+path);
const rows = JSON.parse(bytes(origin,record)).changes;

test('F41 original authority and 54 recorded results remain bound to the historical verifier',()=>{
  git('diff','--exit-code',origin,'HEAD','--',legacy,record);
  git('diff','--exit-code',chain,'HEAD','--',verifier,receipt);
  git('merge-base','--is-ancestor',origin,chain);
  git('merge-base','--is-ancestor',chain,base);
  git('merge-base','--is-ancestor',base,'HEAD');
  const delta = (a,b) => digest(git('diff','--raw','--no-renames','--no-abbrev',a,b));
  assert.equal(delta(origin,chain),'f4d5f1f2f975154e492a86d16d8f4d189798369dc6f6a3f596cc35d9d0fb80c6');
  assert.equal(delta(chain,base),'ad6b2e41c9e8db3a5986a648efecf44459ef1ce96cd885dcecd3183b6a1c27d7');
  // The immutable chain validates the original TAP, approved stages and negative cases.
  // It runs at its own historical commit. The live checkout is checked separately below.
  const dir = mkdtempSync(join(tmpdir(),'phase3-f41-'));
  try {
    git('worktree','add','--quiet','--detach',dir,chain);
    try {
      const tap = execFileSync(process.execPath,['--test','--test-reporter=tap',verifier],
        {cwd:dir,encoding:'utf8',env:{PATH:process.env.PATH,HOME:process.env.HOME}});
      console.log(tap);
      for (const line of ['# tests 6','# pass 6','# fail 0','# cancelled 0','# skipped 0','# todo 0'])
        assert.ok(tap.split('\n').includes(line),line);
    } finally { git('worktree','remove',dir); }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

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
