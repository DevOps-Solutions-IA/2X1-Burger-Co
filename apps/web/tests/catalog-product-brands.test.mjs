import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
function load(path) {
  const exports = {};
  Function('exports', ts.transpileModule(read(path), {compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  }}).outputText)(exports);
  return exports;
}
const { productBrandOptions, isCatalogProductBrand, catalogProductBrandLabel, canSelectCatalogBrand, catalogBrandPayload, productBrandIdentity, dynamicBrandLabel } = load('../src/lib/catalog-product-brands.ts');
const { catalogStockEditFields } = load('../src/lib/catalog-stock-edit.ts');
const source = read('../src/app/(app)/products/page.tsx');
const ast = ts.createSourceFile('page.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let validation;
function visit(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'formErrors') validation = node.initializer.arguments[0].getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
assert.ok(validation);
const js = ts.transpileModule('const validate = ' + validation + ';', {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const rows = productBrandOptions.map(row=>({id:row.value,name:row.label,legacyBrand:row.value,isActive:true,revision:0}));
const custom = {id:'custom-1',name:'Marca de prueba',legacyBrand:null,isActive:true,revision:0};
const inactive = {id:'custom-2',name:'Anterior',legacyBrand:null,isActive:false,revision:1};
rows.push(custom,inactive);
const errors = (form, previousBrand) => Function('form','parseCurrencyInput','canSelectCatalogBrand','brandRows','previousBrand', js + '\nreturn validate();')(
  form, value => Number(value.replace(/[^0-9]/g,'')), canSelectCatalogBrand, rows, previousBrand);
const fixture = {code:'FIXTURE',name:'Tamarindo Postobón - 1,5 l',categoryId:'cat',unitId:'unit',
  kind:'DIRECT_STOCK',salePrice:'8.000',costPrice:'0',stockMin:'0',currentStock:'5'};
test('the list matches every persisted Prisma ProductBrand value', () => {
  const schema = read('../../../prisma/schema.prisma');
  const brands = schema.match(/enum ProductBrand\s*\{([^}]+)\}/)[1].trim().split(/\s+/);
  assert.deepEqual(productBrandOptions.map(row=>row.value), brands);
  assert.equal(new Set(brands).size, brands.length);
  assert.equal(catalogProductBrandLabel('POSTOBON'),'Postobón');
  assert.equal(catalogProductBrandLabel('HIT'),'Hit');
});
for (const {value} of productBrandOptions) {
  test('actual product editor accepts '+value+' and preserves audited stock edit', () => {
    assert.deepEqual(errors({...fixture,brand:value}),{});
    assert.deepEqual(catalogStockEditFields(5,'6'),{currentStock:5,expectedCurrentStock:6});
    assert.deepEqual(JSON.parse(JSON.stringify(catalogStockEditFields(6,'6'))),{});
  });
}
test('unknown brand and invalid stock remain rejected', () => {
  assert.ok(errors({...fixture,brand:'UNKNOWN'}).brand);
  assert.ok(errors({...fixture,brand:'POSTOBON',currentStock:'-1'}).currentStock);
  assert.equal(isCatalogProductBrand(null),false);
});
test('both actual selectors use the canonical list, and the editor uses its validator', () => {
  assert.match(source,/brandRows\.map\(/);
  assert.match(source,/brandRows\.filter\(/);
  assert.match(source,/!canSelectCatalogBrand\(form.brand, brandRows, previousBrand\)/);
});

test('custom brands use stable identity and compatibility enum without changing existing stock', () => {
  assert.deepEqual(errors({...fixture,brand:custom.id}),{});
  assert.deepEqual(catalogBrandPayload(custom.id,rows),{brand:'OTHER',catalogBrandId:custom.id});
  assert.equal(productBrandIdentity({brand:'OTHER',catalogBrandId:custom.id}),custom.id);
  assert.equal(dynamicBrandLabel(custom.id,rows),'Marca de prueba');
  assert.ok(errors({...fixture,brand:inactive.id}).brand);
  assert.deepEqual(errors({...fixture,brand:inactive.id},inactive.id),{});
});
