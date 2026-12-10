import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { candidateIdentity } from './cross-job-candidate.mjs';
import { retain, restore } from './ci-retained-candidate.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const sha='a'.repeat(40);
function fixture(t) {
  const base=mkdtempSync(path.join(tmpdir(),'ci-retain-'));
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  const source=path.join(base,'source'), root=path.join(base,'private'), output=path.join(base,'out');
  mkdirSync(source,{mode:0o700}); mkdirSync(root,{mode:0o700});
  const manifest={gitCommit:sha,commitSha:sha,buildId:'1.2.3-aaaaaaaaaaaa-12345678',dirtyBuild:false,environment:'staging',safetyFlags:{realSendingEnabled:false,autoReplyEnabled:false,productionEnabled:false}};
  const record={manifest,provenance:{type:'retained-local-image-runtime-equivalence',registryManifestDigest:null,registryPushAuthorized:false}};
  writeFileSync(path.join(source,'release-manifest.json'),JSON.stringify(manifest));
  writeFileSync(path.join(source,'sbom.cdx.json'),'{}');
  for(const target of ['api','web']){
    const sbom=JSON.stringify({target}), archive=Buffer.from('synthetic archive '+target);
    writeFileSync(path.join(source,target+'-sbom.cdx.json'),sbom);
    writeFileSync(path.join(source,target+'-image.tar.gz'),archive);
    record[target]={tag:'inventory-fastfood-'+target+':'+manifest.buildId,contentDigest:'sha256:'+'b'.repeat(64),configDigest:'sha256:'+'c'.repeat(64),runtimeRootfsDigest:'sha256:'+'d'.repeat(64),sbomDigest:'sha256:'+hash(sbom),archive:target+'-image.tar.gz',archiveDigest:'sha256:'+hash(archive)};
  }
  const file=path.join(source,'artifact-record.json');
  writeFileSync(file,JSON.stringify(record));
  return {source,root,output,identity:candidateIdentity(file,sha),recordHash:hash(readFileSync(file)),file};
}
test('retains and restores the same upstream record and archives',async t=>{
  const f=fixture(t);
  await retain(f.source,f.root,sha,f.identity,f.recordHash);
  const file=await restore(f.root,f.output,sha,f.identity,f.recordHash);
  assert.equal(hash(readFileSync(file)),f.recordHash);
  assert.equal(candidateIdentity(file,sha),f.identity);
});
test('missing retention safely requests an ordinary rebuild',async t=>{
  const f=fixture(t);
  assert.equal(await restore(f.root,f.output,sha,f.identity,f.recordHash),null);
});
test('rejects a changed archive even if record is unchanged',async t=>{
  const f=fixture(t);
  await retain(f.source,f.root,sha,f.identity,f.recordHash);
  writeFileSync(path.join(f.root,'bundle','api-image.tar.gz'),'tampered');
  await assert.rejects(restore(f.root,f.output,sha,f.identity,f.recordHash),/archive checksum mismatch/);
});
test('rejects altered record or incorrect upstream hash',async t=>{
  const f=fixture(t);
  await retain(f.source,f.root,sha,f.identity,f.recordHash);
  await assert.rejects(restore(f.root,f.output,sha,f.identity,'0'.repeat(64)),/upstream record checksum mismatch/);
  writeFileSync(path.join(f.root,'bundle','artifact-record.json'),'{}');
  await assert.rejects(restore(f.root,f.output,sha,f.identity,f.recordHash),/upstream record checksum mismatch/);
});
test('rejects wrong canonical digest and symlinks',async t=>{
  const f=fixture(t);
  await assert.rejects(retain(f.source,f.root,sha,'0'.repeat(64),f.recordHash),/identity mismatch/);
  const file=path.join(f.source,'web-image.tar.gz');
  rmSync(file); symlinkSync(path.join(f.source,'api-image.tar.gz'),file);
  await assert.rejects(retain(f.source,f.root,sha,f.identity,f.recordHash),/non-regular/);
});
test('rejects public retention permissions and existing destination',async t=>{
  const f=fixture(t);
  chmodSync(f.root,0o755);
  await assert.rejects(retain(f.source,f.root,sha,f.identity,f.recordHash),/unsafe private/);
  chmodSync(f.root,0o700);
  await retain(f.source,f.root,sha,f.identity,f.recordHash);
  await assert.rejects(retain(f.source,f.root,sha,f.identity,f.recordHash),/already exists/);
  await restore(f.root,f.output,sha,f.identity,f.recordHash);
  await assert.rejects(restore(f.root,f.output,sha,f.identity,f.recordHash),/already exists/);
});
