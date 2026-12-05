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
const { jornadaProductCounters, jornadaSoldProductCounters } = load('../src/lib/jornada-product-counters.ts', {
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

test('full paid-sale projection retains every actual SKU and reconciles the total', () => {
  const rows = [
    ['burger', 'Hamburguesa 2x1 🍔', 3], ['juice1', 'Batido de Maracumango', 2],
    ['combo1', 'COMBO #1 🍔', 2], ['simple', 'Hamburguesa Sencilla 🍔', 2],
    ['bacon', 'Adición de Tocineta', 1], ['juice2', 'Batido de Maracuyá', 1],
    ['double', 'DOBLE TODO 🍔', 1], ['family', 'MAXY FAMILY 🍔', 1],
  ].map(([productId, productName, quantity]) => ({ productId, productName, quantity }));
  const result = jornadaSoldProductCounters(rows, 13);
  assert.equal(result.itemsSold, 13);
  assert.equal(result.counters.length, 8);
  assert.deepEqual(result.counters.map(c => [c.id, c.qty]), rows.map(r => [r.productId, r.quantity]));
  assert.deepEqual(result.counters.map(c => c.label), rows.map(r => r.productName));
});
test('future products and distinct IDs with identical names stay separate', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({
    productId: 'future-' + i, productName: 'Bebida', quantity: '0.1',
  }));
  const result = jornadaSoldProductCounters(rows, '3.000');
  assert.equal(result.itemsSold, 3);
  assert.equal(result.counters.length, 30);
  assert.equal(new Set(result.counters.map(c => c.id)).size, 30);
});
test('empty, invalid, duplicate and inconsistent snapshots do not fabricate sales', () => {
  assert.deepEqual(jornadaSoldProductCounters([], 0), { counters: [], itemsSold: 0 });
  const row = { productId: 'a', productName: 'A', quantity: 2 };
  assert.throws(() => jornadaSoldProductCounters([row], 3));
  assert.throws(() => jornadaSoldProductCounters([row, row], 4));
  for (const quantity of [NaN, Infinity, -1, '', '2x', 0.0001]) {
    assert.throws(() => jornadaSoldProductCounters([{ ...row, quantity }], 2));
  }
  assert.throws(() => jornadaSoldProductCounters([], 1));
});


test('approved 3301 family strip retains its five zero counters without inventing paid rows', () => {
  assert.deepEqual(jornadaProductCounters([]), [
    { label: '2X1', qty: 0 }, { label: 'Doble todo', qty: 0 },
    { label: 'Sencilla', qty: 0 }, { label: 'Maxy Family', qty: 0 },
    { label: 'Combo 1', qty: 0 },
  ]);
  assert.deepEqual(jornadaSoldProductCounters([], 0), { counters: [], itemsSold: 0 });
});

test('real catalog SKU fixture reconciles the current 16 paid units and all five chips', () => {
  const rows = [
    ['HMB-HAMBURGUESA-2X1-003','Hamburguesa 2x1 🍔',6],
    ['HMB-HAMBURGUESA-DOBLE-002','DOBLE TODO 🍔',1],
    ['HMB-HAMBURGUESA-SENCILLA-001','Hamburguesa Sencilla 🍔',2],
    ['CMB-COMBO-MAXY-FAMILY-007','MAXY FAMILY 🍔',1],
    ['CMB-COMBO-NO-1-004','COMBO #1 🍔',2],
    ['BAT-PUL-003','Batido de Maracumango',2],
    ['BAT-PUL-002','Batido de Maracuyá',1],
    ['ADI-ADICION-DE-TOCINETA-009','Adición de Tocineta',1],
  ].map(([productCode,productName,quantity])=>({productId:productCode,productCode,productName,quantity}));
  assert.deepEqual(jornadaProductCounters(rows).map(c=>c.qty),[6,1,2,1,2]);
  assert.equal(jornadaSoldProductCounters(rows,16).itemsSold,16);
});
test('canonical codes survive all five renames and never count another modern SKU as the same product', () => {
  const codes=['HMB-HAMBURGUESA-2X1-003','HMB-HAMBURGUESA-DOBLE-002','HMB-HAMBURGUESA-SENCILLA-001','CMB-COMBO-MAXY-FAMILY-007','CMB-COMBO-NO-1-004'];
  const rows=codes.map((productCode,i)=>({productCode,productName:'Nombre actualizado '+i,quantity:i+1}));
  rows.push({productCode:'CMB-COMBO-HAMBURGUESA-DOBLE-BEBIDA-005',productName:'DOBLE TODO',quantity:100},
    {productCode:'CMB-COMBO-TRIPLE-TODO-006',productName:'COMBO 2X1',quantity:100},
    {productCode:'ADI-ADICION-DE-TOCINETA-009',productName:'SENCILLA',quantity:100});
  assert.deepEqual(jornadaProductCounters(rows).map(c=>c.qty),[1,2,3,4,5]);
});
test('topbar labels the open cash jornada rather than the calendar day',()=>{
  const source=readFileSync(new URL('../src/components/sale-counters.tsx',import.meta.url),'utf8');
  assert.match(source,/unidades vendidas en la jornada/);
  assert.doesNotMatch(source,/unidades vendidas hoy/);
});
