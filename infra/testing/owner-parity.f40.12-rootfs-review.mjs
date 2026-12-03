import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const prior = 'd2954afba4312c4fb5ad750609b0af67fe4afd56';
const patch = '1d12b3864f0bb12704d5f17ddda08f12ed8dea59';
const tree = '1c7199d5bdeebc31a1574b5492aac5dfb27dca4b';
const dossierHash = 'aae83f82df3e1908a3a21ff9ca4ce967b4eac8ecadd19d3b041b638ad0bd184c';
const historicalGuardHash = '40e539aee0c835d15d902c431fb6403ed1095c99d668df7c2f9c6531f5961cab';
const adapterHash = '1d32f0fedcb8edb98f0eb0ec595b3b6caab46ff8d552b9cc16a9c41ac3c72b7b';
const guard = 'infra/testing/owner-parity.test.mjs';
const start = '// BEGIN F40.12 EXACT ROOTFS SUCCESSOR\n';
const end = '// END F40.12 EXACT ROOTFS SUCCESSOR\n';
const paths = ["infra/docker/Dockerfile.api", "infra/docker/Dockerfile.web", "infra/release/container-base-security.test.mjs"];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export function createF4012FSReview(root, reader, dossierBytes=readFileSync(new URL('./owner-parity.f40.12-rootfs-review.json',import.meta.url))) {
  assert.equal(sha(dossierBytes),dossierHash,'F4012FS_DOSSIER_INVALID');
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
    assert.equal(sha(earlier),row.previous,'F4012FS_HISTORY_INVALID');
    assert.equal(sha(git('show',patch+':'+row.path)),row.current,'F4012FS_PATCH_INVALID');
    assert.equal(row.mode,'100644');
    previous.set(row.path,earlier);
  }
  const oldGuard=git('show',prior+':'+guard);
  assert.equal(sha(oldGuard),historicalGuardHash,'F4012FS_HISTORY_INVALID');
  const mode=path=>{const s=lstatSync(resolve(root,path));return s.isFile()?(s.mode&0o111?'100755':'100644'):'NON_REGULAR';};
  function verifyGuard() {
    assert.equal(mode(guard),'100644','F4012FS_MODE_INVALID');
    const bytes=reader(guard), source=bytes.toString('utf8');
    assert.ok(Buffer.from(source).equals(bytes),'F4012FS_GUARD_ENCODING');
    const begin=source.indexOf(start), stop=source.indexOf(end);
    assert.ok(begin>=0 && stop>begin && begin===source.lastIndexOf(start) && stop===source.lastIndexOf(end),'F4012FS_ADAPTER_SCOPE');
    const after=stop+end.length, adapter=source.slice(begin,after);
    const pin=/^const f4012fsVerifierSha = '[a-f0-9]{64}';$/gm;
    assert.equal([...adapter.matchAll(pin)].length,1,'F4012FS_ADAPTER_SCOPE');
    assert.equal(sha(adapter.replace(pin,"const f4012fsVerifierSha = 'F4012FS_VERIFIER_PLACEHOLDER';")),adapterHash,'F4012FS_ADAPTER_INVALID');
    const recovered=(source.slice(0,begin)+source.slice(after)).replace('function readF4012RootfsPhysicalRepository(path) {','function readF4012ReportPhysicalRepository(path) {');
    assert.equal(sha(recovered),historicalGuardHash,'F4012FS_GUARD_INVALID');
  }
  function verifyCurrent(path,read=reader,readMode=mode) {
    const row=dossier.changes.find(x=>x.path===path);
    assert.ok(row,'F4012FS_UNKNOWN_PATH');
    assert.equal(readMode(path),row.mode,'F4012FS_MODE_INVALID: '+path);
    assert.equal(sha(read(path)),row.current,'F4012FS_CURRENT_INVALID: '+path);
  }
  function verifyAll() {
    verifyGuard();
    for (const path of paths) verifyCurrent(path);
    assert.equal(mode('infra/testing/owner-parity.f40.12-rootfs-review.mjs'),'100644','F4012FS_MODE_INVALID');
    assert.equal(mode('infra/testing/owner-parity.f40.12-rootfs-review.json'),'100644','F4012FS_MODE_INVALID');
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
