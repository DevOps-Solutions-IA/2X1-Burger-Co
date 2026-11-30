import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
const exports = {};
const js = ts.transpileModule(readFileSync(new URL('../src/lib/catalog-stock-edit.ts', import.meta.url), 'utf8'), { compilerOptions: {module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022} }).outputText;
Function('exports',js)(exports);
const {catalogStockEditFields} = exports;
test('unchanged observed balance is absent from JSON even when the server balance changed later',()=>{
 assert.equal(JSON.stringify(catalogStockEditFields(40,'40.000')),'{}');
});
test('intentional stock changes carry observed balance, including zero',()=>{
 assert.deepEqual(catalogStockEditFields(0,'40'),{currentStock:0,expectedCurrentStock:40});
 assert.deepEqual(catalogStockEditFields(10,'0'),{currentStock:10,expectedCurrentStock:0});
});
