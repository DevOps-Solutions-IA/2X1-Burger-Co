import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
const exports = {};
Function('exports',ts.transpileModule(readFileSync(new URL('../src/lib/inventory-write-contract.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(exports);
const {adjustmentDelta,stockCountPayload}=exports;
test('loss categories subtract and regular adjustment adds',()=>{
 for(const t of ['WASTE','DAMAGE','INTERNAL_USE']) assert.equal(adjustmentDelta('2.125',t),-2.125);
 assert.equal(adjustmentDelta('2.125','ADJUSTMENT'),2.125);
});
test('invalid adjustments never become zero or rounded movements',()=>{
 for(const q of ['','0','-1','0.0001','10000000','Infinity']) assert.throws(()=>adjustmentDelta(q,'ADJUSTMENT'));
});
test('manual count retains observed stock through a subsequent refresh',()=>{
 const item={id:'p',itemType:'PRODUCT',expectedStock:95};
 assert.deepEqual(stockCountPayload(item,{value:'100',expectedStock:100}),{itemId:'p',itemType:'PRODUCT',countedStock:100,expectedStock:100});
 assert.equal(stockCountPayload(item).expectedStock,95);
});
test('blank and excessive count quantities are rejected; zero is permitted',()=>{
 const item={id:'p',itemType:'PRODUCT',expectedStock:10};
 for(const value of ['','-1','0.0001','10000000']) assert.throws(()=>stockCountPayload(item,{value,expectedStock:10}));
 assert.equal(stockCountPayload(item,{value:'0',expectedStock:10}).countedStock,0);
});
