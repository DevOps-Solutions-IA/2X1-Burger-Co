import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const prior = 'c25ce75ba58d594cab19b906e278fc1940931e60';
const patch = 'ed51e2378815d21562bfa72c5a92aa1534cf48df';
const tree = 'b670cbe2f958356fdc80cd1441bfe9db973cd681';
const dossierHash = 'e6bee75b7d0014c57609e5329ef8a5abc5738a4c2768b54102d406052d965d3c';
const historicalGuardHash = 'e0ee634f1ade0e8762756ac85e38c7e224fa4434131a98fcaee10c61ba0077b2';
const adapterHash = '4f0e853939d4d3b4a1d5eb871c4871809562037d8de819512d0fcdd9d0d9d187';
const guard = 'infra/testing/owner-parity.test.mjs';
const start = '// BEGIN F40.12 EXACT EPHEMERAL SUCCESSOR\n';
const end = '// END F40.12 EXACT EPHEMERAL SUCCESSOR\n';
const paths = ["tests/e2e/ephemeral/kitchen-tv-served.spec.ts", "tests/e2e/ephemeral/pos-global-adjustment.spec.ts"];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export function createF4012E2EReview(root, reader, dossierBytes=readFileSync(new URL('./owner-parity.f40.12-ephemeral-review.json',import.meta.url))) {
  assert.equal(sha(dossierBytes),dossierHash,'F4012E2E_DOSSIER_INVALID');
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
    assert.equal(sha(earlier),row.previous,'F4012E2E_HISTORY_INVALID');
    assert.equal(sha(git('show',patch+':'+row.path)),row.current,'F4012E2E_PATCH_INVALID');
    assert.equal(row.mode,'100644');
    previous.set(row.path,earlier);
  }
  const oldGuard=git('show',prior+':'+guard);
  assert.equal(sha(oldGuard),historicalGuardHash,'F4012E2E_HISTORY_INVALID');
  const mode=path=>{const s=lstatSync(resolve(root,path));return s.isFile()?(s.mode&0o111?'100755':'100644'):'NON_REGULAR';};
  function verifyGuard() {
    assert.equal(mode(guard),'100644','F4012E2E_MODE_INVALID');
    const bytes=reader(guard), source=bytes.toString('utf8');
    assert.ok(Buffer.from(source).equals(bytes),'F4012E2E_GUARD_ENCODING');
    const begin=source.indexOf(start), stop=source.indexOf(end);
    assert.ok(begin>=0 && stop>begin && begin===source.lastIndexOf(start) && stop===source.lastIndexOf(end),'F4012E2E_ADAPTER_SCOPE');
    const after=stop+end.length, adapter=source.slice(begin,after);
    const pin=/^const f4012e2eVerifierSha = '[a-f0-9]{64}';$/gm;
    assert.equal([...adapter.matchAll(pin)].length,1,'F4012E2E_ADAPTER_SCOPE');
    assert.equal(sha(adapter.replace(pin,"const f4012e2eVerifierSha = 'F4012E2E_VERIFIER_PLACEHOLDER';")),adapterHash,'F4012E2E_ADAPTER_INVALID');
    const recovered=(source.slice(0,begin)+source.slice(after)).replace('function readF4012EphemeralPhysicalRepository(path) {','function readF4012RootfsPhysicalRepository(path) {');
    assert.equal(sha(recovered),historicalGuardHash,'F4012E2E_GUARD_INVALID');
  }
  function verifyCurrent(path,read=reader,readMode=mode) {
    const row=dossier.changes.find(x=>x.path===path);
    assert.ok(row,'F4012E2E_UNKNOWN_PATH');
    assert.equal(readMode(path),row.mode,'F4012E2E_MODE_INVALID: '+path);
    assert.equal(sha(read(path)),row.current,'F4012E2E_CURRENT_INVALID: '+path);
  }
  function verifyAll() {
    verifyGuard();
    for (const path of paths) verifyCurrent(path);
    assert.equal(mode('infra/testing/owner-parity.f40.12-ephemeral-review.mjs'),'100644','F4012E2E_MODE_INVALID');
    assert.equal(mode('infra/testing/owner-parity.f40.12-ephemeral-review.json'),'100644','F4012E2E_MODE_INVALID');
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
