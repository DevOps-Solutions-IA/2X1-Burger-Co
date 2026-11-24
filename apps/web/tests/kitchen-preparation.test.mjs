import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '../src/features/kitchen');
function load(name) {
  const filename = path.join(root, `${name}.ts`);
  const source = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const module = { exports: {} };
  vm.runInThisContext(`(function(require,module,exports){${source}\n})`, { filename })(
    dependency => dependency.startsWith('./') ? load(dependency.slice(2)) : require(dependency),
    module, module.exports,
  );
  return module.exports;
}
const { parseCompleteKitchenSnapshot, selectKitchenPreparationOrders } = load('kitchen-queue');
const { kitchenOrderBlocks, paginateKitchenOrders } = load('kitchen-display');
const item = (id, name, slug, quantity = '2.000', overrides = {}) => ({
  id, productId: `product-${id}`, quantity, notes: null, modifiersSnapshot: [],
  product: { name, code: id, category: { slug } }, ...overrides,
});
const ticket = (items, overrides = {}) => ({
  id: 'ticket', number: 'CMD-1', revision: 9, status: 'PAID', type: 'COUNTER',
  openedAt: '2026-11-04T12:00:00Z', updatedAt: '2026-11-04T14:00:00Z',
  servedAt: null, notes: null, table: null, items, ...overrides,
});
function select(orders) {
  return selectKitchenPreparationOrders(parseCompleteKitchenSnapshot({
    items: orders, total: orders.length, page: 1, limit: 10000, snapshotComplete: true,
  }));
}

test('only fries remain visible with exact quantity, notes and modifiers through KDS pagination', () => {
  const input = [ticket([item('fries', 'Porcion de papitas', 'adiciones', '3.000', {
    notes: 'Sin sal', modifiersSnapshot: [{ label: 'Salsa aparte' }],
  })])];
  const before = JSON.stringify(input);
  const selected = select(input);
  assert.equal(selected.length, 1);
  assert.equal(selected[0].items[0].product.category.slug, 'adiciones');
  const pages = paginateKitchenOrders(selected, {
    columns: 1, height: 900, measureHeader: () => 100, measureBlock: () => 40,
  });
  assert.deepEqual(pages[0][0].blocks.map(block => block.text), [
    '3 x Porcion de papitas', 'Salsa aparte', 'Nota de producto: Sin sal',
  ]);
  assert.equal(JSON.stringify(input), before);
});

test('combo keeps canonical burger and fries lines without expanding or inventing portions', () => {
  const selected = select([ticket([
    item('burger', 'Hamburguesa combo', 'hamburguesas', 6),
    item('fries', 'Porcion personal de papitas', 'adiciones', 1),
    item('pepsi', 'Pepsi 1.5 L', 'bebidas', 1),
  ])]);
  assert.deepEqual(selected[0].items.map(({ id, quantity }) => [id, quantity]), [['burger', 6], ['fries', 1]]);
  assert.deepEqual(kitchenOrderBlocks(selected[0]).map(block => block.text), [
    '6 x Hamburguesa combo', '1 x Porcion personal de papitas',
  ]);
});

test('mixed drinks are excluded by category even when name, notes or modifiers mention fries', () => {
  const selected = select([ticket([
    item('burger', 'Hamburguesa', 'hamburguesas', 1, { notes: 'Sin papas' }),
    item('fries', 'Porcion', 'adiciones', 2),
    item('drink', 'Bebida combo papas', 'bebidas', 3, { notes: 'Sin papas' }),
    item('water', 'Agua', 'aguas', 1, { modifiersSnapshot: [{ label: 'Papas' }] }),
  ], { notes: 'Sin papas en hamburguesa' })]);
  assert.deepEqual(selected[0].items.map(({ id }) => id), ['burger', 'fries']);
  assert.equal(kitchenOrderBlocks(selected[0]).filter(block => block.kind === 'item').length, 2);
  assert.ok(kitchenOrderBlocks(selected[0]).some(block => block.text === 'Nota de producto: Sin papas'));
  assert.deepEqual(select([ticket([item('drink', 'Sin papas', 'bebidas')])]), []);
});

test('incremental fries use server pending quantity and round identity without replaying prior items', () => {
  const selected = select([ticket([item('fries-new', 'Papitas', 'adiciones', '1.000', {
    notes: 'Bien crocantes', modifiersSnapshot: [{ name: 'Sin salsa' }],
  })], { kitchenPendingSince: '2026-11-04T14:00:00Z', kitchenRoundId: 'ticket:round-2' })]);
  assert.equal(selected[0].kitchenRoundId, 'ticket:round-2');
  assert.equal(selected[0].kitchenPendingSince, '2026-11-04T14:00:00Z');
  assert.equal(selected[0].revision, 9);
  assert.equal(selected[0].status, 'PAID');
  assert.equal(selected[0].servedAt, null);
  assert.deepEqual(kitchenOrderBlocks(selected[0]).map(block => block.text), [
    '1 x Papitas', 'Sin salsa', 'Nota de producto: Bien crocantes',
  ]);
});

test('PREPARED beverages in the complete API snapshot never become frontend product blocks', () => {
  const fries = item('PAPA FRANCESA', 'Papa francesa', 'hamburguesas', 2);
  const drinks = ['bebidas', 'aguas'].map(slug => {
    const drink = item(slug, `Prepared ${slug}`, slug, 1, { notes: 'Sin papas' });
    drink.product.kind = 'PREPARED';
    return drink;
  });
  const input = [ticket([fries, ...drinks])];
  const before = JSON.stringify(input);
  const selected = select(input);
  assert.deepEqual(kitchenOrderBlocks(selected[0]).map(block => block.text), ['2 x Papa francesa']);
  assert.equal(JSON.stringify(input), before, 'complete API snapshot and its baseline universe are not mutated');
  assert.deepEqual(select([ticket(drinks)]), []);
});

test('legacy preparation projection is trusted without guessing products from names or notes', () => {
  const legacy = item('PAPA FRANCESA', 'Papa francesa', 'hamburguesas', 1, { notes: 'Sin sal' });
  delete legacy.product.category;
  const selected = select([ticket([legacy])]);
  assert.equal(selected[0].items[0].product.code, 'PAPA FRANCESA');
  assert.equal(kitchenOrderBlocks(selected[0])[0].text, '1 x Papa francesa');
  assert.equal(select([ticket([item('combo', 'Combo', 'combos', 1)])])[0].items.length, 1);
});

test('owner catalog fries categorized as hamburguesas survive without requiring PREPARED kind', () => {
  const selected = select([ticket([item('PAPA FRANCESA', 'Papa francesa', 'hamburguesas', '2.000')])]);
  assert.equal(selected[0].items.length, 1);
  assert.equal(selected[0].items[0].product.code, 'PAPA FRANCESA');
  assert.equal(kitchenOrderBlocks(selected[0])[0].text, '2 x Papa francesa');
});

test('a burger note mentioning sin papas never becomes a fries product', () => {
  const selected = select([ticket([item('burger', 'Hamburguesa', 'hamburguesas', 1, {
    notes: 'Sin papas', modifiersSnapshot: [{ label: 'Sin papitas' }],
  })])]);
  assert.equal(selected[0].items.length, 1);
  assert.deepEqual(kitchenOrderBlocks(selected[0]).filter(block => block.kind === 'item')
    .map(block => block.text), ['1 x Hamburguesa']);
});

test('blocked baseline remains visible in FIFO and never gains inferred preparation quantities', () => {
  const orders = [ticket([], { id: 'a', preparationBlocked: 'KITCHEN_BASELINE_INVALID' }),
    ticket([item('fries', 'Papitas', 'adiciones')], { id: 'b' })];
  const selected = select(orders);
  assert.deepEqual(selected.map(({ id }) => id), ['a', 'b']);
  assert.equal(selected[0].items.length, 0);
  assert.equal(kitchenOrderBlocks(selected[0])[0].kind, 'context');
});
