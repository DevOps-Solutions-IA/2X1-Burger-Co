import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const root = path.resolve(import.meta.dirname, '../src/features/kitchen');
function load(name) {
  const filename = path.join(root, `${name}.ts`);
  const module = { exports: {} };
  const source = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInThisContext(`(function(require,module,exports){${source}\n})`, { filename })(
    (dependency) => dependency.startsWith('./') ? load(dependency.slice(2)) : createRequire(filename)(dependency), module, module.exports,
  );
  return module.exports;
}
const order = (id, type = 'DINE_IN') => ({ id, number: `CMD-${id}`, type, notes: 'Nota completa de comanda',
  items: [{ id: `item-${id}`, quantity: 2, product: { name: 'Burger' }, notes: 'Sin cebolla', modifiersSnapshot: [{ label: 'Extra queso' }] }],
});
const options = (measure = () => ({ header: 100, content: 100 })) => ({ width: 1880, height: 960, scale: 1, measure });

test('twelve short cards fit without splitting notes or changing source data', () => {
  const orders = Array.from({ length: 12 }, (_, i) => order(String(i)));
  const before = JSON.stringify(orders);
  const result = load('kitchen-card-layout').fitKitchenCards(orders, options());
  assert.equal(result.capacity, 12);
  assert.equal(result.waitingCount, 0);
  assert.ok(result.cards.every(card => !card.autoScroll && card.blocks.at(-1).text.includes('Nota completa de comanda')));
  assert.equal(JSON.stringify(orders), before);
});

test('long notes reduce density instead of moving notes to another fragment or skipping FIFO', () => {
  const orders = Array.from({ length: 12 }, (_, i) => order(String(i)));
  const result = load('kitchen-card-layout').fitKitchenCards(orders, options(() => ({ header: 100, content: 400 })));
  assert.ok(result.capacity > 0 && result.capacity < 12);
  assert.deepEqual(result.cards.map(card => card.order.id), orders.slice(0, result.capacity).map(o => o.id));
  assert.equal(result.waitingCount, orders.length - result.capacity);
  assert.ok(result.cards.every(card => !card.autoScroll));
});

test('an exceptionally tall first order remains first, alone, with all characters retained', () => {
  const first = { ...order('first'), notes: 'Nota larga '.repeat(1000) };
  const result = load('kitchen-card-layout').fitKitchenCards([first, order('second')], options(() => ({ header: 100, content: 3000 })));
  assert.equal(result.capacity, 1);
  assert.equal(result.cards[0].order.id, 'first');
  assert.equal(result.cards[0].autoScroll, true);
  assert.equal(result.cards[0].blocks.at(-1).text, `Nota de comanda: ${first.notes}`);
  assert.equal(result.waitingCount, 1);
});

test('invalid measurement and oversized content fail explicitly, never publish a partial ticket', () => {
  const fit = load('kitchen-card-layout').fitKitchenCards;
  for (const header of [NaN, Infinity, -1]) assert.throws(() => fit([order('first')], options(() => ({ header, content: 100 }))));
  assert.throws(() => fit([order('first')], options(() => ({ header: 1000, content: 100 }))));
  assert.throws(() => fit([{ ...order('first'), notes: 'x'.repeat(600001) }], options()));
  const empty = fit([], options());
  assert.equal(empty.capacity, 0);
  assert.deepEqual(empty.cards, []);
});

test('packing color follows canonical type, never infers delivery from a table note', () => {
  const { kitchenService } = load('kitchen-display');
  assert.deepEqual(kitchenService(order('a', 'TAKEAWAY')), kitchenService(order('b', 'DELIVERY')));
  assert.equal(kitchenService(order('c', 'DINE_IN')).kind, 'table');
  assert.equal(kitchenService({ ...order('d', 'DINE_IN'), notes: 'para llevar a domicilio' }).kind, 'table');
  assert.equal(kitchenService(order('e', 'COUNTER')).kind, 'counter');
});

test('oversized waiting content does not blank the valid FIFO prefix or silently disappear', () => {
  const orders = Array.from({ length: 12 }, (_, i) => order(String(i)));
  orders[11].notes = 'x'.repeat(600001);
  const result = load('kitchen-card-layout').fitKitchenCards(orders, options());
  assert.equal(result.capacity, 11);
  assert.equal(result.waitingCount, 1);
  assert.ok(result.contentWarning);
  assert.deepEqual(result.cards.map(card => card.order.id), orders.slice(0, 11).map(order => order.id));
});

test('720p TV preserves two full-size FIFO cards even when a third short ticket fits mathematically', () => {
  const orders = Array.from({ length: 12 }, (_, i) => order(String(i)));
  const fit = load('kitchen-card-layout').fitKitchenCards;
  const measure = () => ({ header: 100, content: 40 });
  const two = fit(orders.slice(0, 2), { width: 1248, height: 595, scale: 1, measure });
  const dense = fit(orders, { width: 1248, height: 595, scale: 1, measure });
  assert.equal(two.capacity, 2);
  assert.deepEqual([dense.columns, dense.rows, dense.capacity, dense.waitingCount], [2, 1, 2, 10]);
  assert.deepEqual(dense.cards.map(card => card.order.id), orders.slice(0, 2).map(card => card.id));
  const fullHd = fit(orders, { width: 1880, height: 960, scale: 1, measure });
  assert.equal(fullHd.capacity, 12, '1080p does not inherit the 720p cap');
});
