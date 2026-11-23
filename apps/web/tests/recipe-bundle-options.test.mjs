import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const file=new URL('../src/lib/recipe-bundle-options.ts',import.meta.url);
const code=readFileSync(file,'utf8');
const js=ts.transpileModule(code,{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText;
const exports={};
new Function('exports','require',js)(exports,(key)=>{
  assert.equal(key,'./catalog-product-order');
  return {isApprovedCommercialSku:p=>/^[A-Z][A-Z0-9]{2}-[A-Z0-9-]+-\d{3}$/.test(p.code)};
});
const filter=exports.uniqueActiveBundleProducts;
const catalog=JSON.parse(readFileSync(new URL('../../../docs/catalogo/catalogo-skus-aprobados.json',import.meta.url),'utf8')).products;
const editor=readFileSync(new URL('../src/app/(app)/recipes/bundle-editor.tsx',import.meta.url),'utf8');

test('bundle selector has only active commercial direct-stock items; prepared fries are NEVER a direct ingredient',()=>{
  const products=catalog.map((p,i)=>({id:String(i),code:p.sku,name:p.name,isActive:p.status==='active',
    trackStock:p.kind==='DIRECT_STOCK',kind:p.kind}));
  const visible=filter(products);
  assert.ok(visible.length>0);
  assert.ok(visible.every(x=>x.isActive&&x.kind==='DIRECT_STOCK'&&x.trackStock));
  assert.equal(visible.some(x=>x.name==='Porción de Papas a la Francesa'),false);
  assert.equal(visible.some(x=>x.code==='ACO-PORCION-DE-PAPAS-A-LA-FRANCESA-011'),false);
  assert.equal(new Set(visible.map(x=>x.name)).size,visible.length);
  assert.equal(visible.length,catalog.filter(x=>x.status==='active'&&x.kind==='DIRECT_STOCK').length);
});
test('exact duplicate names and legacy inactive records disappear while distinctive drink sizes survive',()=>{
  const candidates=[
    {id:'a',code:'COC-COCA-COLA-ORIGINAL-400-ML-012',name:'Coca-Cola Original – 400 ml',kind:'DIRECT_STOCK',trackStock:true,isActive:true},
    {id:'b',code:'COC-COCA-COLA-ORIGINAL-400-ML-999',name:' cóca-cola original – 400 ml ',kind:'DIRECT_STOCK',trackStock:true,isActive:true},
    {id:'c',code:'COC-COCA-COLA-ORIGINAL-1-5-L-015',name:'Coca-Cola Original – 1,5 L',kind:'DIRECT_STOCK',trackStock:true,isActive:true},
    {id:'legacy',code:'PRD-COCA-ZERO-400ML',name:'Coca-Cola Zero 400 ml',kind:'DIRECT_STOCK',trackStock:true,isActive:false},
    {id:'noncatalog',code:'LEGACY-COLA',name:'Legacy Cola',kind:'DIRECT_STOCK',trackStock:true,isActive:true},
    {id:'invalidstock',code:'GAS-BRETANA-034',name:'Bretaña',kind:'DIRECT_STOCK',trackStock:false,isActive:true},
    {id:'fries',code:'ACO-PORCION-DE-PAPAS-A-LA-FRANCESA-011',name:'Porción de Papas a la Francesa',kind:'PREPARED',trackStock:false,isActive:true},
  ];
  assert.deepEqual(filter(candidates).map(x=>x.id),['a','c']);
  assert.deepEqual(candidates.map(x=>x.id).slice(0,3),['a','b','c']);
});
test('editor rejects saved obsolete components instead of silently replacing quantities',()=>{
  assert.match(editor,/uniqueActiveBundleProducts\(catalog.data \?\? \[\]\)/);
  assert.match(editor,/directProducts\.some\(\(p\) => p\.id === row\.productId\)/);
  assert.match(editor,/Componente antiguo o inactivo — requiere reemplazo/);
  assert.match(editor,/cada venta descuenta 1 unidad del inventario de porciones/);
});
