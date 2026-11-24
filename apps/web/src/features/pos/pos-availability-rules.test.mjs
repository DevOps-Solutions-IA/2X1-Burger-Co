import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
const require=createRequire(import.meta.url);
const ts=require('typescript');
const source=readFileSync(new URL('./pos-availability-rules.ts',import.meta.url),'utf8');
const javascript=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;
const exports={};
new Function('exports',javascript)(exports);
test('only product ids and quantities leave the cart',()=>{
 const lines=exports.toAvailabilityLines([{productId:'combo',quantity:2,price:20000,secret:'none'}]);
 assert.deepEqual(lines,[{productId:'combo',quantity:2}]);
});
test('returns first unavailable product; ignores available lines',()=>{
 const found=exports.firstStockBlocker([{productId:'a',available:true},{productId:'b',available:false,reasonCode:'INGREDIENT_STOCK_INSUFFICIENT'}]);
 assert.equal(found.productId,'b');
 assert.equal(exports.firstStockBlocker([{available:true}]),null);
});
test('stock warnings explain missing meat and combo beverages in Spanish',()=>{
 assert.match(exports.stockAvailabilityMessage({reasonCode:'INGREDIENT_STOCK_INSUFFICIENT',missingNames:['Carne','Pan']}),/Carne, Pan/);
 assert.match(exports.stockAvailabilityMessage({reasonCode:'BUNDLE_OR_PRODUCT_STOCK_INSUFFICIENT',missingNames:['Coca-Cola Zero 400 ml']}),/Coca-Cola Zero/);
 assert.match(exports.stockAvailabilityMessage({reasonCode:'RECIPE_UNAVAILABLE',missingNames:[]}),/receta activa/);
});
