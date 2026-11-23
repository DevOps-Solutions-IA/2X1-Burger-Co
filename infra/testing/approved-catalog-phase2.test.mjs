import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
const root = resolve(import.meta.dirname,'../..');
const source = JSON.parse(readFileSync(resolve(root,'docs/catalogo/catalogo-comercial-final-aprobado.json'),'utf8'));
const mapped = JSON.parse(readFileSync(resolve(root,'docs/catalogo/catalogo-skus-aprobados.json'),'utf8'));
const script = resolve(root,'infra/catalogo/apply-approved-catalog.mjs');

test('96 commercial SKUs are deterministic, distinct and fully mapped to the owner-approved catalog',()=>{
  assert.equal(mapped.products.length,96);
  assert.equal(new Set(mapped.products.map(x=>x.sku)).size,96);
  assert.deepEqual(mapped.products.map(x=>x.sourceRow), Array.from({length:96},(_,i)=>i+1));
  assert.equal(mapped.products.filter(x=>x.status==='active').length,68);
  assert.equal(mapped.products.filter(x=>x.status==='inactive').length,28);
  for(const [index,actual] of mapped.products.entries()){
    const expected=source.products[index];
    assert.match(actual.sku,/^[A-Z0-9-]{8,60}$/);
    for(const key of ['name','category','priceCop','status']) assert.equal(actual[key],expected[key]);
    assert.deepEqual(actual.commercialStock,expected.stock);
    assert.ok(['DIRECT_STOCK','PREPARED'].includes(actual.kind));
    if(actual.kind==='PREPARED') assert.equal(actual.stockTreatment,'RECIPE_MANAGED_SOURCE_QUANTITY_NOT_PHYSICAL_STOCK');
    else if (expected.stock.state!=='recorded') assert.equal(actual.stockTreatment,'NO_VERIFIED_DIRECT_QUANTITY_BLOCK_SALES');
    else assert.equal(actual.stockTreatment,'DIRECT_PHYSICAL_STOCK');
  }
});
test('excluded and shared references do not receive sellable SKUs',()=>{
  assert.equal(mapped.excluded.length,5);
  assert.deepEqual(mapped.excluded,source.excluded.map(x=>x.name));
  assert.deepEqual(mapped.sharedReferences,source.sharedReferences);
  for(const excluded of mapped.excluded)
    assert.equal(mapped.products.some(x=>x.name===excluded),false);
  assert.equal(mapped.products.filter(x=>x.commercialStock.state==='shared').length,6);
  assert.equal(mapped.products.filter(x=>x.commercialStock.state==='unassigned').length,3);
  assert.equal(mapped.products.filter(x=>x.commercialStock.state==='not_recorded').length,5);
});
test('only existing verified recipes are eligible for copying; all other prepared products remain manual',()=>{
  const approved = new Map([
    ['Hamburguesa 2x1','CMB-DOS-POR-UNO'],
    ['Adición de Carne','PRD-ADICION-CARNE-100G'],
    ['Porción de Papas a la Francesa','PRD-PORCION-PAPAS-120G'],
  ]);
  for(const row of mapped.products) assert.equal(row.recipeCopyFrom, approved.get(row.name) ?? null);
  assert.equal(mapped.products.filter(x=>x.kind==='PREPARED').length,25);
  assert.equal(mapped.products.filter(x=>x.kind==='PREPARED' && !x.recipeCopyFrom).length,22);
});
test('deployment refuses missing or production-targeting authorization before connecting to a database',()=>{
  for(const [mode,url] of [
    ['authorized-development','postgresql://demo:demo@example.com:5432/production?schema=public'],
    ['rehearsal','postgresql://demo:demo@localhost:5432/production?schema=public'],
  ]){
    const r=spawnSync(process.execPath,[script],{encoding:'utf8',timeout:8000,
      env:{...process.env,PHASE2_APPROVED_CATALOG_MODE:mode,DATABASE_URL:url,
        PHASE2_APPLY_OWNER_APPROVED:'96-SKUS-20261122'}});
    assert.notEqual(r.status,0);
    assert.match(r.stderr,/PHASE2_PRODUCTION_ISOLATION_GUARD/);
  }
});
