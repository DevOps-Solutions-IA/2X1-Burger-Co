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
const { productBrandOptions, isCatalogProductBrand, catalogProductBrandLabel } = load('../src/lib/catalog-product-brands.ts');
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
const errors = form => Function('form','parseCurrencyInput','isCatalogProductBrand', js + '\nreturn validate();')(
  form, value => Number(value.replace(/[^0-9]/g,'')), isCatalogProductBrand);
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
  assert.equal((source.match(/productBrandOptions\.map\(/g)||[]).length,2);
  assert.match(source,/!isCatalogProductBrand\(form.brand\)/);
});
