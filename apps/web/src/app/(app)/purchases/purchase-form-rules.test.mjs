import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const require=createRequire(import.meta.url);
const ts=require('typescript');
const src=readFileSync(new URL('./purchase-form-rules.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;
const rules={};
new Function('exports',compiled)(rules);

const item=(patch={})=>({...rules.createEmptyLine(),targetId:'ingredient-demo',quantity:'1',unitCost:'80000',...patch});

test('default line is valid quantity 1, blank cost and no selected ingredient',()=>{
 const line=rules.createEmptyLine();
 assert.equal(line.quantity,'1');
 assert.equal(line.unitCost,'');
 assert.ok(rules.getPurchaseLineErrors(line).targetId);
 assert.ok(rules.getPurchaseLineErrors(line).unitCost);
});

test('valid package quantity and COP cost pass exact precision',()=>{
 assert.deepEqual(rules.getPurchaseLineErrors(item({quantity:'2',unitCost:'80000'})),{});
 assert.deepEqual(rules.getPurchaseLineErrors(item({quantity:'0.125',unitCost:'11.05'})),{});
});

test('reject empty and zero quantities and prices',()=>{
 for (const value of ['','0','-1','NaN']) {
   assert.ok(rules.getPurchaseLineErrors(item({quantity:value})).quantity,value);
   assert.ok(rules.getPurchaseLineErrors(item({unitCost:value})).unitCost,value);
 }
});

test('reject excess decimals and nonfinite notation',()=>{
 for (const quantity of ['1.0001','1e10','9999999.9999']) {
   assert.ok(rules.getPurchaseLineErrors(item({quantity})).quantity,quantity);
 }
 for (const unitCost of ['10.001','1e20','999999999.99']) {
   assert.ok(rules.getPurchaseLineErrors(item({unitCost})).unitCost,unitCost);
 }
});

test('supplier validation checks current form, not stale submission state',()=>{
 assert.equal(rules.isPurchaseSupplierReady(false,'',''),false);
 assert.equal(rules.isPurchaseSupplierReady(false,'existing-id',''),true);
 assert.equal(rules.isPurchaseSupplierReady(true,'',''),false);
 assert.equal(rules.isPurchaseSupplierReady(true,'','a'),false);
 assert.equal(rules.isPurchaseSupplierReady(true,'','  proveedor válido  '),true);
 assert.equal(rules.isPurchaseSupplierReady(true,'','X'.repeat(121)),false);
 assert.equal(rules.isPurchaseSupplierReady(true,'old-id','Proveedor puntual'),true);
});

test('purchase page no longer clears numeric fields on focus',()=>{
 const page=readFileSync(new URL('./page.tsx',import.meta.url),'utf8');
 assert.doesNotMatch(page,/focusedNumFields/);
 assert.match(page,/onFocus=\{\(event\) => event.currentTarget.select\(\)\}/);
 assert.match(page,/sm:grid-cols-2 2xl:grid-cols/);
 assert.match(page,/isPurchaseSupplierReady/);
});
