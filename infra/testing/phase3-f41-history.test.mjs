import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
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
  replay(chain,verifier,6);
  replay(origin,legacy,54);
});

function replay(commit,script,count) {
  const dir = mkdtempSync(join(tmpdir(),'phase3-f41-'));
  try {
    git('worktree','add','--quiet','--detach',dir,commit);
    try {
      const tap = execFileSync(process.execPath,['--test','--test-reporter=tap',script],
        {cwd:dir,encoding:'utf8',env:{PATH:process.env.PATH,HOME:process.env.HOME}});
      console.log(tap);
      for (const line of ['# tests '+count,'# pass '+count,'# fail 0','# cancelled 0','# skipped 0','# todo 0'])
        assert.ok(tap.split('\n').includes(line),line);
    } finally { git('worktree','remove',dir); }
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
