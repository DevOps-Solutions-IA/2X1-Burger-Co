import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const prior = '190a8ffb74c61999afcf7529a072dc1ed1a70d2a';
const patch = '8b4cca87c80bf69cf0d8bef72ffbc6061f9c475f';
const tree = 'e2b65f58ef19fd05acc73af77f3bfc4b6c6218a8';
const dossierHash = 'e79ce0adf27341e2901e573c054337635384594e294a86c85435619b148cfe3e';
const historicalGuardHash = 'e8fa7d0d74498c30f4f0991b4d9569d3a4bb4596f44c5255a0803b6c67a6daa2';
const adapterHash = '80c8447b3be32c91e437d32dcb6e479469935ff1ee78f8aefda41d47b4863bbf';
const guard = 'infra/testing/owner-parity.test.mjs';
const start = '// BEGIN F40.12 EXACT REPORT SUCCESSOR\n';
const end = '// END F40.12 EXACT REPORT SUCCESSOR\n';
const paths = ["tests/e2e/app.spec.ts"];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export function createF4012RReview(root, reader, dossierBytes=readFileSync(new URL('./owner-parity.f40.12-report-review.json',import.meta.url))) {
  assert.equal(sha(dossierBytes),dossierHash,'F4012R_DOSSIER_INVALID');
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
    assert.equal(sha(earlier),row.previous,'F4012R_HISTORY_INVALID');
    assert.equal(sha(git('show',patch+':'+row.path)),row.current,'F4012R_PATCH_INVALID');
    assert.equal(row.mode,'100644');
    previous.set(row.path,earlier);
  }
  const oldGuard=git('show',prior+':'+guard);
  assert.equal(sha(oldGuard),historicalGuardHash,'F4012R_HISTORY_INVALID');
  const mode=path=>{const s=lstatSync(resolve(root,path));return s.isFile()?(s.mode&0o111?'100755':'100644'):'NON_REGULAR';};
  function verifyGuard() {
    assert.equal(mode(guard),'100644','F4012R_MODE_INVALID');
    const bytes=reader(guard), source=bytes.toString('utf8');
    assert.ok(Buffer.from(source).equals(bytes),'F4012R_GUARD_ENCODING');
    const begin=source.indexOf(start), stop=source.indexOf(end);
    assert.ok(begin>=0 && stop>begin && begin===source.lastIndexOf(start) && stop===source.lastIndexOf(end),'F4012R_ADAPTER_SCOPE');
    const after=stop+end.length, adapter=source.slice(begin,after);
    const pin=/^const f4012rVerifierSha = '[a-f0-9]{64}';$/gm;
    assert.equal([...adapter.matchAll(pin)].length,1,'F4012R_ADAPTER_SCOPE');
    assert.equal(sha(adapter.replace(pin,"const f4012rVerifierSha = 'F4012R_VERIFIER_PLACEHOLDER';")),adapterHash,'F4012R_ADAPTER_INVALID');
    const recovered=(source.slice(0,begin)+source.slice(after)).replace('function readF4012ReportPhysicalRepository(path) {','function readF4012PhysicalRepository(path) {');
    assert.equal(sha(recovered),historicalGuardHash,'F4012R_GUARD_INVALID');
  }
  function verifyCurrent(path,read=reader,readMode=mode) {
    const row=dossier.changes.find(x=>x.path===path);
    assert.ok(row,'F4012R_UNKNOWN_PATH');
    assert.equal(readMode(path),row.mode,'F4012R_MODE_INVALID: '+path);
    assert.equal(sha(read(path)),row.current,'F4012R_CURRENT_INVALID: '+path);
  }
  function verifyAll() {
    verifyGuard();
    for (const path of paths) verifyCurrent(path);
    assert.equal(mode('infra/testing/owner-parity.f40.12-report-review.mjs'),'100644','F4012R_MODE_INVALID');
    assert.equal(mode('infra/testing/owner-parity.f40.12-report-review.json'),'100644','F4012R_MODE_INVALID');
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
