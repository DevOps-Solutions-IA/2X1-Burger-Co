import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const prior = '8cae67c4d31c97ad67e5e89858d5b71abde6fdd2';
const patch = 'fcd2880ee051946b926d684bcee3cb3e5ede9fc5';
const tree = '8826f573732801dc596bccf5b585da59ea7562e5';
const dossierHash = '9a0a595c904c00917402dc3ef684e175b60d9ff7c8a7973c7b5fff70390757b3';
const historicalGuardHash = 'db9475303bfba062994699aac5d9d65e1071e75db8d89bf7b13c576204aa13b4';
const adapterHash = '39c9a2bf079655f4c8ac611dd1123feebbe97f1e023810279a69f62256a815d5';
const guard = 'infra/testing/owner-parity.test.mjs';
const start = '// BEGIN F40.8 EXACT OS SECURITY SUCCESSOR\n';
const end = '// END F40.8 EXACT OS SECURITY SUCCESSOR\n';
const paths = ['infra/docker/Dockerfile.api','infra/docker/Dockerfile.web','infra/release/container-base-security.test.mjs'];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export function createF408Review(root, reader, dossierBytes=readFileSync(new URL('./owner-parity.f40.8-review.json',import.meta.url))) {
  assert.equal(sha(dossierBytes),dossierHash,'F408_DOSSIER_INVALID');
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
    assert.equal(sha(earlier),row.previous,'F408_HISTORY_INVALID');
    assert.equal(sha(git('show',patch+':'+row.path)),row.current,'F408_PATCH_INVALID');
    assert.equal(row.mode,'100644');
    previous.set(row.path,earlier);
  }
  const oldGuard=git('show',prior+':'+guard);
  assert.equal(sha(oldGuard),historicalGuardHash,'F408_HISTORY_INVALID');
  const mode=path=>{const s=lstatSync(resolve(root,path));return s.isFile()?(s.mode&0o111?'100755':'100644'):'NON_REGULAR';};
  function verifyGuard() {
    assert.equal(mode(guard),'100644','F408_MODE_INVALID');
    const bytes=reader(guard), source=bytes.toString('utf8');
    assert.ok(Buffer.from(source).equals(bytes),'F408_GUARD_ENCODING');
    const begin=source.indexOf(start), stop=source.indexOf(end);
    assert.ok(begin>=0 && stop>begin && begin===source.lastIndexOf(start) && stop===source.lastIndexOf(end),'F408_ADAPTER_SCOPE');
    const after=stop+end.length, adapter=source.slice(begin,after);
    const pin=/^const f408VerifierSha = '[a-f0-9]{64}';$/gm;
    assert.equal([...adapter.matchAll(pin)].length,1,'F408_ADAPTER_SCOPE');
    assert.equal(sha(adapter.replace(pin,"const f408VerifierSha = 'F408_VERIFIER_PLACEHOLDER';")),adapterHash,'F408_ADAPTER_INVALID');
    const recovered=(source.slice(0,begin)+source.slice(after)).replace('function readPhysicalRepository(path) {','function readCheckoutRepository(path) {');
    assert.equal(sha(recovered),historicalGuardHash,'F408_GUARD_INVALID');
  }
  function verifyCurrent(path,read=reader,readMode=mode) {
    const row=dossier.changes.find(x=>x.path===path);
    assert.ok(row,'F408_UNKNOWN_PATH');
    assert.equal(readMode(path),row.mode,'F408_MODE_INVALID: '+path);
    assert.equal(sha(read(path)),row.current,'F408_CURRENT_INVALID: '+path);
  }
  function verifyAll() {
    verifyGuard();
    for (const path of paths) verifyCurrent(path);
    assert.equal(mode('infra/testing/owner-parity.f40.8-review.mjs'),'100644','F408_MODE_INVALID');
    assert.equal(mode('infra/testing/owner-parity.f40.8-review.json'),'100644','F408_MODE_INVALID');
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
