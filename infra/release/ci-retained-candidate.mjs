// Same-run, private runner storage only. No registry publication or cross-host transfer.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, mkdirSync, mkdtempSync, copyFileSync, renameSync, readFileSync, rmSync, constants } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyCandidateIdentity } from './cross-job-candidate.mjs';

const files = ['artifact-record.json','release-manifest.json','sbom.cdx.json',
  'api-sbom.cdx.json','web-sbom.cdx.json','api-image.tar.gz','web-image.tar.gz'];
const hex = /^[a-f0-9]{64}$/;
function exists(p) { try { lstatSync(p); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } }
function regular(p) { assert.ok(lstatSync(p).isFile(), 'non-regular bundle file'); }
function privateDir(p) {
  const st = lstatSync(p);
  assert.ok(st.isDirectory() && st.uid === process.getuid() && (st.mode & 0o077) === 0, 'unsafe private retention directory');
}
async function digest(p) {
  regular(p);
  const h = createHash('sha256');
  for await (const chunk of createReadStream(p)) h.update(chunk);
  return h.digest('hex');
}
async function validate(dir, sha, identity, recordHash) {
  assert.match(recordHash, hex);
  for (const file of files) regular(path.join(dir,file));
  const rec = path.join(dir,'artifact-record.json');
  assert.equal(await digest(rec), recordHash, 'upstream record checksum mismatch');
  verifyCandidateIdentity(rec, identity, sha);
  const data=JSON.parse(readFileSync(rec,'utf8'));
  for(const target of ['api','web']) {
    const name=target+'-image.tar.gz';
    assert.equal(data[target].archive,name);
    assert.equal('sha256:' + await digest(path.join(dir,name)),data[target].archiveDigest,'archive checksum mismatch');
  }
}
export async function retain(source, root, sha, identity, recordHash) {
  privateDir(root);
  const dst=path.join(root,'bundle');
  assert.ok(!exists(dst),'retained bundle already exists');
  const temp=mkdtempSync(path.join(root,'.pending-'));
  try {
    await validate(source,sha,identity,recordHash);
    for(const name of files) copyFileSync(path.join(source,name),path.join(temp,name),constants.COPYFILE_EXCL);
    await validate(temp,sha,identity,recordHash);
    renameSync(temp,dst);
  } finally { if(exists(temp)) rmSync(temp,{recursive:true}); }
}
export async function restore(root, output, sha, identity, recordHash) {
  if(!exists(root)) return null;
  privateDir(root);
  const src=path.join(root,'bundle');
  if(!exists(src)) return null;
  privateDir(src);
  await validate(src,sha,identity,recordHash);
  const manifest=JSON.parse(readFileSync(path.join(src,'release-manifest.json'),'utf8'));
  assert.match(manifest.buildId,/^[a-zA-Z0-9._-]{12,128}$/);
  assert.ok(manifest.buildId!=='.' && manifest.buildId!=='..');
  mkdirSync(output,{recursive:true,mode:0o700});
  const dst=path.join(output,manifest.buildId);
  assert.ok(!exists(dst),'destination already exists');
  const temp=mkdtempSync(path.join(output,'.pending-'));
  try {
    for(const name of files) copyFileSync(path.join(src,name),path.join(temp,name),constants.COPYFILE_EXCL);
    await validate(temp,sha,identity,recordHash);
    renameSync(temp,dst);
    return path.join(dst,'artifact-record.json');
  } finally { if(exists(temp)) rmSync(temp,{recursive:true}); }
}
if(process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) {
  const [mode,dir,sha,identity,recordHash]=process.argv.slice(2);
  assert.ok(['retain','restore'].includes(mode));
  assert.equal(process.env.RUNNER_ENVIRONMENT,'self-hosted');
  assert.equal(process.env.GITHUB_REPOSITORY,'DevOps-Solutions-IA/2X1-Burger-Co');
  assert.equal(process.env.GITHUB_EVENT_NAME,'workflow_dispatch');
  assert.equal(process.env.GITHUB_REF,'refs/heads/main');
  assert.equal(process.env.GITHUB_SHA,sha);
  assert.equal(process.env.F45_SOURCE_SHA,sha);
  assert.match(sha,/^[a-f0-9]{40}$/);
  assert.match(process.env.GITHUB_RUN_ID??'',/^[0-9]+$/);
  assert.match(process.env.GITHUB_RUN_ATTEMPT??'',/^[0-9]+$/);
  assert.ok(['2X1-Cocina-Build-WSL','2X1-Cocina-Build-WSL-E2E','2X1-Cocina-Build-WSL-Recovery'].includes(process.env.RUNNER_NAME));
  assert.equal(process.env.HOME,'/home/cocina-ci');
  process.umask(0o077);
  const base='/home/cocina-ci/.ci-retained-candidates';
  const root=path.join(base,process.env.GITHUB_RUN_ID+'-'+process.env.GITHUB_RUN_ATTEMPT+'-'+sha);
  if(mode==='retain'){
    if(!exists(base)) mkdirSync(base,{mode:0o700});
    privateDir(base);
    mkdirSync(root,{mode:0o700});
    await retain(dir,root,sha,identity,recordHash);
  } else {
    if(exists(base)) privateDir(base);
    const record=await restore(root,dir,sha,identity,recordHash);
    if(record) process.stdout.write(record+'\n');
  }
}
