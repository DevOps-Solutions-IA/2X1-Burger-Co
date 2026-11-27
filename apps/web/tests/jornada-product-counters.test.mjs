import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function load(path, dependencies = {}) {
  const module = { exports: {} };
  const js = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  Function('require', 'exports', js)(name => dependencies[name], module.exports);
  return module.exports;
}
const catalog = load('../src/lib/catalog-product-order.ts');
const { jornadaProductCounters } = load('../src/lib/jornada-product-counters.ts', {
  './catalog-product-order': catalog,
});

test('aggregates all product rows including Combo 1 beyond top ten, without mutating rows', () => {
  const rows = Object.freeze([
    ...Array.from({ length: 12 }, (_, i) => ({ productName: `Bebida ${i}`, quantity: 20 })),
    { productName: 'Hamburguesa 2x1', productCode: 'HAMB-2X1', quantity: '3' },
    { productName: 'COMBO 2X1', productCode: 'HAMB-2X1💈', quantity: 2 },
    { productName: 'Hamburguesa Doble', quantity: 4 },
    { productName: 'Maxi Family', quantity: 1 },
    { productName: 'Combo 1', quantity: '6' },
    { productName: 'Combo 10', quantity: 100 },
    { productName: 'HAMBURGESA SAENCILLA', quantity: 2 },
  ].map(Object.freeze));
  assert.deepEqual(jornadaProductCounters(rows), [
    { label: '2X1', qty: 5 }, { label: 'Doble todo', qty: 4 },
    { label: 'Sencilla', qty: 2 }, { label: 'Maxy Family', qty: 1 },
    { label: 'Combo 1', qty: 6 },
  ]);
});

test('empty jornada shows zero actual units for every supported family', () => {
  assert.equal(jornadaProductCounters([]).length, 5);
  assert.ok(jornadaProductCounters([]).every(counter => counter.qty === 0));
});

test('preserves Sencilla identity by canonical code even after a display-name change', () => {
  const counters = jornadaProductCounters([
    { productName: 'Original sencilla', productCode: 'HAMBURGESA SAENCILLA', quantity: 2 },
    { productName: 'Burger del local', productCode: 'HAMBURGUESA SENCILLA', quantity: '3' },
    { productName: 'Extra sencilla', productCode: 'EXTRA-SENCILLA', quantity: 20 },
  ]);
  assert.equal(counters.find(counter => counter.label === 'Sencilla').qty, 5);
});

test('topbar consumes complete canonical byProduct instead of truncated bestSellers', () => {
  const source = readFileSync(new URL('../src/components/app-shell.tsx', import.meta.url), 'utf8')
    + readFileSync(new URL('../src/components/sale-counters.tsx', import.meta.url), 'utf8');
  assert.match(source, /sales\.byProduct/);
  assert.doesNotMatch(source, /sales\.bestSellers/);
});
