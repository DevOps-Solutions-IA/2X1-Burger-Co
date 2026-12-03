import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const prior = 'a7eac924dfec82cdb1588e0e80f440c0c27e2299';
const patch = 'ca84867dadab77315db4f47a27f05f6f62df4207';
const tree = 'f7bebf1be071a8d441325909b06c39b74bca4267';
const dossierHash = 'ebed65fb81e3c9ae552647a26d0a9e43e4e9e4358cdaf259406ec7b3e7ff35ac';
const historicalGuardHash = '2e8f2b17113a9ea59ce67a1156d417e0c37e1214f8280f2de1a0309e4cfddb2b';
const adapterHash = 'e93b20ad9d933ece4b1ee93d3f659a7abec21bbf04f3771e9e6b5f5b12b03d49';
const guard = 'infra/testing/owner-parity.test.mjs';
const start = '// BEGIN F40.12 EXACT CRITICAL SUCCESSOR\n';
const end = '// END F40.12 EXACT CRITICAL SUCCESSOR\n';
const paths = ["apps/api/src/tests/app.critical.spec.ts"];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export function createF4012CRITICALReview(root, reader, dossierBytes=readFileSync(new URL('./owner-parity.f40.12-critical-review.json',import.meta.url))) {
  assert.equal(sha(dossierBytes),dossierHash,'F4012CRITICAL_DOSSIER_INVALID');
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
    assert.equal(sha(earlier),row.previous,'F4012CRITICAL_HISTORY_INVALID');
    assert.equal(sha(git('show',patch+':'+row.path)),row.current,'F4012CRITICAL_PATCH_INVALID');
    assert.equal(row.mode,'100644');
    previous.set(row.path,earlier);
  }
  const oldGuard=git('show',prior+':'+guard);
  assert.equal(sha(oldGuard),historicalGuardHash,'F4012CRITICAL_HISTORY_INVALID');
  const mode=path=>{const s=lstatSync(resolve(root,path));return s.isFile()?(s.mode&0o111?'100755':'100644'):'NON_REGULAR';};
  function verifyGuard() {
    assert.equal(mode(guard),'100644','F4012CRITICAL_MODE_INVALID');
    const bytes=reader(guard), source=bytes.toString('utf8');
    assert.ok(Buffer.from(source).equals(bytes),'F4012CRITICAL_GUARD_ENCODING');
    const begin=source.indexOf(start), stop=source.indexOf(end);
    assert.ok(begin>=0 && stop>begin && begin===source.lastIndexOf(start) && stop===source.lastIndexOf(end),'F4012CRITICAL_ADAPTER_SCOPE');
    const after=stop+end.length, adapter=source.slice(begin,after);
    const pin=/^const f4012criticalVerifierSha = '[a-f0-9]{64}';$/gm;
    assert.equal([...adapter.matchAll(pin)].length,1,'F4012CRITICAL_ADAPTER_SCOPE');
    assert.equal(sha(adapter.replace(pin,"const f4012criticalVerifierSha = 'F4012CRITICAL_VERIFIER_PLACEHOLDER';")),adapterHash,'F4012CRITICAL_ADAPTER_INVALID');
    const recovered=(source.slice(0,begin)+source.slice(after)).replace('function readF4012CriticalPhysicalRepository(path) {','function readF4012EphemeralPhysicalRepository(path) {');
    assert.equal(sha(recovered),historicalGuardHash,'F4012CRITICAL_GUARD_INVALID');
  }
  function verifyCurrent(path,read=reader,readMode=mode) {
    const row=dossier.changes.find(x=>x.path===path);
    assert.ok(row,'F4012CRITICAL_UNKNOWN_PATH');
    assert.equal(readMode(path),row.mode,'F4012CRITICAL_MODE_INVALID: '+path);
    assert.equal(sha(read(path)),row.current,'F4012CRITICAL_CURRENT_INVALID: '+path);
  }
  function verifyAll() {
    verifyGuard();
    for (const path of paths) verifyCurrent(path);
    assert.equal(mode('infra/testing/owner-parity.f40.12-critical-review.mjs'),'100644','F4012CRITICAL_MODE_INVALID');
    assert.equal(mode('infra/testing/owner-parity.f40.12-critical-review.json'),'100644','F4012CRITICAL_MODE_INVALID');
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
