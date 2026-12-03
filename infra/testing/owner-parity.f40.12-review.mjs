import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const prior = '6c0e9fac56b47cc1ba6623ff80cee851cb4f82a8';
const patch = '2429a214e0bb025ee14a54311d25db890f4d10b1';
const tree = '7668567cc5d421a12a5d6cb6131521de8b351a2a';
const dossierHash = '85fed9f1bd2d20091015f844107e868d8503ead6204f6ad2671e7c7b8c75937a';
const historicalGuardHash = 'f087b26623aa0505c52ded67e51a66a12503764589ef580564d68215112a1136';
const adapterHash = '87fb5fa46bdc9ad11c7145e78cc2a05fca379d69640312a0a6d91ddd39f598c4';
const guard = 'infra/testing/owner-parity.test.mjs';
const start = '// BEGIN F40.12 EXACT POS SUCCESSOR\n';
const end = '// END F40.12 EXACT POS SUCCESSOR\n';
const paths = ["apps/api/src/modules/orders/orders.service.ts", "apps/api/src/modules/orders/orders.waiter-workspace.integration.spec.ts"];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export function createF4012Review(root, reader, dossierBytes=readFileSync(new URL('./owner-parity.f40.12-review.json',import.meta.url))) {
  assert.equal(sha(dossierBytes),dossierHash,'F4012_DOSSIER_INVALID');
  const dossier=JSON.parse(dossierBytes);
  assert.equal(dossier.predecessor,prior);
  assert.equal(dossier.patchCommit,patch);
  assert.equal(dossier.patchTree,tree);
  const git=(...args)=>execFileSync('git',args,{cwd:root,maxBuffer:32*1024*1024});
  assert.equal(git('rev-parse',patch+'^{tree}').toString().trim(),tree);
  git('merge-base','--is-ancestor',prior,patch);
  git('merge-base','--is-ancestor',patch,'HEAD');
  assert.deepEqual(git('diff','--name-only',prior,patch).toString().trim().split('\n'),paths);
  assert.deepEqual(dossier.changes.map(x=>x.path),paths);
  const previous=new Map();
  for(const row of dossier.changes) {
    const earlier=git('show',prior+':'+row.path);
    assert.equal(sha(earlier),row.previous,'F4012_HISTORY_INVALID');
    assert.equal(sha(git('show',patch+':'+row.path)),row.current,'F4012_PATCH_INVALID');
    assert.equal(row.mode,'100644');
    previous.set(row.path,earlier);
  }
  const oldGuard=git('show',prior+':'+guard);
  assert.equal(sha(oldGuard),historicalGuardHash,'F4012_HISTORY_INVALID');
  const mode=path=>{const s=lstatSync(resolve(root,path));return s.isFile()?(s.mode&0o111?'100755':'100644'):'NON_REGULAR';};
  function verifyGuard() {
    assert.equal(mode(guard),'100644','F4012_MODE_INVALID');
    const bytes=reader(guard), source=bytes.toString('utf8');
    assert.ok(Buffer.from(source).equals(bytes),'F4012_GUARD_ENCODING');
    const begin=source.indexOf(start), stop=source.indexOf(end);
    assert.ok(begin>=0 && stop>begin && begin===source.lastIndexOf(start) && stop===source.lastIndexOf(end),'F4012_ADAPTER_SCOPE');
    const after=stop+end.length, adapter=source.slice(begin,after);
    const pin=/^const f4012VerifierSha = '[a-f0-9]{64}';$/gm;
    assert.equal([...adapter.matchAll(pin)].length,1,'F4012_ADAPTER_SCOPE');
    assert.equal(sha(adapter.replace(pin,"const f4012VerifierSha = 'F4012_VERIFIER_PLACEHOLDER';")),adapterHash,'F4012_ADAPTER_INVALID');
    const recovered=(source.slice(0,begin)+source.slice(after)).replace('function readF4012PhysicalRepository(path) {','function readPhysicalRepository(path) {');
    assert.equal(sha(recovered),historicalGuardHash,'F4012_GUARD_INVALID');
  }
  function verifyCurrent(path,read=reader,readMode=mode) {
    const row=dossier.changes.find(x=>x.path===path);
    assert.ok(row,'F4012_UNKNOWN_PATH');
    assert.equal(readMode(path),row.mode,'F4012_MODE_INVALID: '+path);
    assert.equal(sha(read(path)),row.current,'F4012_CURRENT_INVALID: '+path);
  }
  function verifyAll() {
    verifyGuard();
    for (const path of paths) verifyCurrent(path);
    assert.equal(mode('infra/testing/owner-parity.f40.12-review.mjs'),'100644','F4012_MODE_INVALID');
    assert.equal(mode('infra/testing/owner-parity.f40.12-review.json'),'100644','F4012_MODE_INVALID');
    return paths.length;
  }
  function readPrevious(path) {
    if(path===guard) {verifyGuard();return Buffer.from(oldGuard);}
    if(!previous.has(path)) return reader(path);
    verifyCurrent(path);return Buffer.from(previous.get(path));
  }
  verifyAll();
  return Object.freeze({paths:Object.freeze([...paths]),verifyAll,verifyCurrent,readPrevious});
}
