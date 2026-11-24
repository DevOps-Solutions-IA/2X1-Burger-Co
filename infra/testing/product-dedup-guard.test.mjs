import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root=resolve(import.meta.dirname,'../..');
const data=JSON.parse(readFileSync(resolve(root,'docs/catalogo/catalogo-skus-aprobados.json'),'utf8'));
const norm=v=>v.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase().replace(/\s+/g,' ');
const activeByName=new Map(data.products.filter(p=>p.status==='active').map(p=>[norm(p.name),p.sku]));
const duplicates=data.products.filter(p=>p.status==='inactive'&&activeByName.has(norm(p.name)));
const code=resolve(root,'infra/catalogo/deduplicate-development-products.mjs');

test('owner commercial overlay removes exactly seven inactive name duplicates, never variants',()=>{
  assert.equal(data.products.length,96);
  assert.equal(data.products.filter(p=>p.status==='active').length,68);
  assert.equal(duplicates.length,7);
  const remaining=data.products.filter(p=>!duplicates.includes(p));
  assert.equal(remaining.length,89);
  assert.equal(remaining.filter(p=>p.status==='active').length,68);
  assert.equal(remaining.filter(p=>p.status==='inactive').length,21);
  assert.equal(new Set(remaining.map(p=>norm(p.name))).size,89);
  for(const row of duplicates){
    const kept=data.products.find(p=>p.sku===activeByName.get(norm(row.name)));
    assert.ok(kept);
    assert.notEqual(kept.sku,row.sku);
    assert.equal(kept.name,row.name);
  }
  const bottles=remaining.filter(p=>p.name.startsWith('Coca-Cola Original'));
  assert.ok(bottles.some(p=>p.name.includes('400 ml')));
  assert.ok(bottles.some(p=>p.name.includes('1,5 L')));
});
test('product deduplication must refuse production URLs and arbitrary local DBs',()=>{
  for(const [mode,url] of [
    ['owner-approved-development','postgresql://nobody:fake@example.org:5432/production'],
    ['owner-approved-development','postgresql://nobody:fake@127.0.0.1:55451/production'],
    ['rehearsal','postgresql://nobody:fake@127.0.0.1:55451/inventory_local_kds_clean_test'],
  ]){
    const out=spawnSync(process.execPath,[code],{
      encoding:'utf8',timeout:7000,
      env:{...process.env,DATABASE_URL:url,PRODUCT_DEDUP_MODE:mode,
        PRODUCT_DEDUP_APPROVAL:'REMOVE_UNREFERENCED_AND_7_DUPLICATES'},
    });
    assert.notEqual(out.status,0);
    assert.match(out.stderr,/PRODUCT_DEDUP_(DATABASE_DENIED|LOCAL_ONLY)/);
  }
});
test('release candidate retains verified parent-child and historical sale FK protections',()=>{
  const source=readFileSync(code,'utf8');
  for(const relation of ['saleItems','orderItems','purchaseItems','recipes',
    'bundleVersions','bundleChildComponents','saleInventoryDebits','stockCounts']) {
    assert.ok(source.includes(relation),relation);
  }
  assert.match(source,/deleted:removed\.count/);
  assert.match(source,/removed\.count!==31/);
  assert.match(source,/where:\{productId:\{in:ids\}\}/);
  assert.match(source,/Serializable/);
  assert.match(source,/owner-approved-development/);
});
