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
    (dependency) => dependency.startsWith('./') ? load(dependency.slice(2)) : require(dependency), module, module.exports);
  return module.exports;
}

const order = (id, overrides = {}) => ({
  id, number: `CMD-${id}`, type: 'DINE_IN', table: { label: 'Mesa08' }, assignedWaiter: { fullName: 'Ana Perez' },
  openedAt: '2026-11-04T12:00:00Z', notes: null,
  items: [{ id: `item-${id}`, quantity: 2, product: { name: 'Burger' }, modifiersSnapshot: [{ name: 'Extra queso' }], notes: null }],
  ...overrides,
});
const geometry = {
  columns: 2, height: 300, measureHeader: () => 100,
  measureBlock: ({ text, kind }) => 10 + Math.max(1, Math.ceil(text.length / (kind === 'context' ? 40 : 12))) * 30,
};
const blockedReasons = ['KITCHEN_BASELINE_INVALID', 'KITCHEN_SERVED_QUANTITY_PROTECTED'];

for (const preparationBlocked of blockedReasons) test(`blocked reason ${preparationBlocked} renders only the existing context warning`, () => {
  const { kitchenOrderBlocks } = load('kitchen-display');
  const ticket = order('blocked', {
    preparationBlocked,
    notes: 'Preparar 99 burgers <script>private-marker</script>',
  });
  const before = JSON.stringify(ticket);
  assert.deepEqual(kitchenOrderBlocks(ticket), [{
    sourceId: 'blocked:preparation-blocked', offset: 0, kind: 'context',
    text: 'Comanda requiere validaci\u00f3n de cocina; no preparar cantidades sin confirmar.',
  }]);
  assert.equal(JSON.stringify(ticket), before);
});

for (const preparationBlocked of blockedReasons) test(`blocked empty ticket ${preparationBlocked} retains its card/FIFO beside valid cards`, () => {
  const { paginateKitchenOrders, kitchenOrderBlocks, kitchenPageIndex } = load('kitchen-display');
  const blocked = order('blocked', { preparationBlocked, items: [], notes: 'unsafe-note' });
  const valid = order('valid');
  const pages = paginateKitchenOrders([blocked, valid], geometry);
  assert.deepEqual(pages.flat().map(fragment => fragment.order.id), ['blocked', 'valid']);
  assert.equal(pages[0][0].position, 1);
  assert.equal(pages[0][0].blocks[0].kind, 'context');
  assert.deepEqual(pages[0][1].blocks, kitchenOrderBlocks(valid));
  assert.equal(pages[0][1].position, 2);
  assert.equal(kitchenPageIndex(pages, { key: null, orderId: 'blocked', index: 0 }), 0);
  for (const fragment of pages.flat()) {
    assert.ok(100 + fragment.blocks.reduce((sum, block) => sum + geometry.measureBlock(block), 0) <= geometry.height);
  }
  const allBlocked = paginateKitchenOrders([blocked], geometry).flat();
  assert.equal(allBlocked.length, 1);
  assert.equal(allBlocked[0].blocks.length, 1);
  assert.doesNotMatch(JSON.stringify(allBlocked[0].blocks), /0 x|unsafe-note|Burger/);
});

test('round elapsed uses pending time without changing original creation hour or legacy inputs', () => {
  const { formatKitchenElapsed, kitchenCreationHour } = load('kitchen-display');
  const ticket = order('old', { kitchenPendingSince: '2026-11-04T14:10:00Z' });
  const now = Date.parse('2026-11-04T14:12:00Z');
  assert.equal(formatKitchenElapsed(ticket, now), '2 min');
  assert.equal(formatKitchenElapsed({ ...ticket, kitchenPendingSince: null }, now), '2 h 12 min');
  assert.equal(formatKitchenElapsed(order('legacy'), now), '2 h 12 min');
  assert.equal(kitchenCreationHour(ticket.openedAt), '7:00 AM');
});

test('creation time is Bogota 12-hour AM/PM, including midnight and noon', () => {
  const { kitchenCreationHour } = load('kitchen-display');
  assert.equal(kitchenCreationHour('2026-11-04T12:00:00Z'), '7:00 AM');
  assert.equal(kitchenCreationHour('2026-11-04T17:05:00Z'), '12:05 PM');
  assert.equal(kitchenCreationHour('2026-11-04T05:09:00Z'), '12:09 AM');
});

test('destination and elapsed use operational labels and readable units, including days', () => {
  const { kitchenDestination, kitchenHeaderDetail, formatKitchenElapsed } = load('kitchen-display');
  assert.equal(kitchenDestination(order('1')), 'Mesa08');
  assert.equal(kitchenDestination(order('1', { table: { label: '08' } })), '08');
  assert.equal(kitchenDestination(order('1', { type: 'COUNTER' })), 'Mostrador');
  assert.equal(kitchenDestination(order('1', { type: 'TAKEAWAY' })), 'Para llevar');
  assert.equal(kitchenDestination(order('1', { type: 'DELIVERY' })), 'Domicilio');
  assert.equal(kitchenDestination(order('1', { type: 'DELIVERY', customerName: ' Ana Pérez ' })), 'Domicilio');
  assert.deepEqual(kitchenHeaderDetail(order('1', { type: 'DELIVERY', customerName: ' Ana Pérez ' })),
    { kind: 'customer', text: 'Cliente: Ana Pérez' });
  assert.equal(kitchenHeaderDetail(order('1', { type: 'DELIVERY', customerName: '   ' })), null);
  assert.equal(kitchenDestination(order('1', { type: 'DELIVERY', customerName: '   ', counterLabel: 'Mostrador incorrecto' })), 'Domicilio');

  const now = Date.parse('2026-11-04T14:12:00Z');
  assert.equal(formatKitchenElapsed('2026-11-04T12:00:00Z', now), '2 h 12 min');
  assert.equal(formatKitchenElapsed('2026-11-02T12:00:00Z', now), '2 d 2 h 12 min');
  assert.equal(formatKitchenElapsed('2026-11-04T15:00:00Z', now), '0 min');
  assert.equal(formatKitchenElapsed('invalid', now), '--');
});

test('empty/small/many queues preserve FIFO and fit the supplied measured height', () => {
  const { paginateKitchenOrders } = load('kitchen-display');
  assert.deepEqual(paginateKitchenOrders([], geometry), []);
  const pages = paginateKitchenOrders(Array.from({ length: 9 }, (_, i) => order(String(i))), geometry);
  assert.equal(pages.length, 5);
  assert.deepEqual(pages.flat().map((fragment) => fragment.order.id), ['0', '1', '2', '3', '4', '5', '6', '7', '8']);
  for (const page of pages) for (const fragment of page) {
    assert.ok(page.length <= 2);
    assert.ok(100 + fragment.blocks.reduce((sum, block) => sum + geometry.measureBlock(block), 0) <= 300);
  }
});

test('long product names, modifiers and notes continue losslessly with part x/y and bounded fit', () => {
  const { paginateKitchenOrders, kitchenOrderBlocks } = load('kitchen-display');
  const ticket = order('long', {
    notes: 'IMPORTANTE\n' + 'Sin salsa, gracias. '.repeat(70) + '🍔 fin',
    items: [{ id: 'long-item', quantity: 1, product: { name: 'Hamburguesa '.repeat(30) },
      modifiersSnapshot: [{ label: 'Extra '.repeat(40) }], notes: 'Sin cebolla\n'.repeat(30) }],
  });
  const pages = paginateKitchenOrders([ticket, order('next')], geometry);
  const fragments = pages.flat().filter((fragment) => fragment.order.id === 'long');
  assert.ok(fragments.length > 3);
  assert.deepEqual(fragments.map((fragment) => fragment.part), fragments.map((_, i) => i + 1));
  assert.ok(fragments.every((fragment) => fragment.parts === fragments.length));
  for (const original of kitchenOrderBlocks(ticket)) {
    assert.equal(fragments.flatMap((fragment) => fragment.blocks).filter((block) => block.sourceId === original.sourceId)
      .map((block) => block.text).join(''), original.text);
  }
  for (const fragment of fragments) {
    assert.ok(100 + (fragment.context ? geometry.measureBlock(fragment.context) : 0) +
      fragment.blocks.reduce((sum, block) => sum + geometry.measureBlock(block), 0) <= 300);
    assert.ok(fragment.blocks.every((block) => !/[\uD800-\uDBFF]$/.test(block.text)));
  }
  assert.equal(pages.flat().at(-1).order.id, 'next');
});

test('continuations beginning with a note/modifier or split product repeat the correct product and quantity', () => {
  const { paginateKitchenOrders } = load('kitchen-display');
  const ticket = order('context', { notes: null, items: [
    { id: 'burger', quantity: 3, product: { name: 'Burger doble' }, modifiersSnapshot: [{ label: 'Extra queso '.repeat(40) }], notes: 'Sin salsa '.repeat(40) },
    { id: 'drink', quantity: 2, product: { name: 'Pepsi' }, modifiersSnapshot: [], notes: 'Sin hielo '.repeat(40) },
  ] });
  const fragments = paginateKitchenOrders([ticket], geometry).flat();
  const note = fragments.find((fragment) => fragment.blocks[0]?.sourceId === 'burger:note');
  const modifier = fragments.find((fragment) => fragment.blocks[0]?.sourceId === 'burger:modifier:0');
  const drink = fragments.find((fragment) => fragment.blocks[0]?.sourceId === 'drink:note');
  assert.equal(note.context.text, 'Continua: 3 x Burger doble');
  assert.equal(modifier.context.text, 'Continua: 3 x Burger doble');
  assert.equal(drink.context.text, 'Continua: 2 x Pepsi');
  const long = paginateKitchenOrders([order('split', { items: [
    { id: 'giant', quantity: 7, product: { name: 'Burger especial '.repeat(30) }, modifiersSnapshot: [], notes: null },
  ] })], geometry).flat();
  assert.equal(long[0].context, null);
  assert.match(long[1].context.text, /^Continua: 7 x Burger especial/);
  assert.ok(long[1].context.text.length < 130, 'context is bounded; full source name is still losslessly split');
});

test('layout fails explicitly instead of clipping or looping on impossible/pathological content', () => {
  const { paginateKitchenOrders } = load('kitchen-display');
  assert.throws(() => paginateKitchenOrders([order('bad')], { ...geometry, height: 90 }), /pantalla|espacio/i);
  assert.throws(() => paginateKitchenOrders([order('bad')], { ...geometry, measureBlock: () => Infinity }), /medici|contenido/i);
  assert.throws(() => paginateKitchenOrders([order('bad', { notes: 'x'.repeat(600001) })], geometry), /limite|contenido/i);
});

test('live updates keep the current fragment or its order; removal advances without returning to first', () => {
  const { paginateKitchenOrders, kitchenPageIndex } = load('kitchen-display');
  const pages = paginateKitchenOrders(['a', 'b', 'c', 'd', 'e'].map((id) => order(id)), geometry);
  const cursor = { key: pages[1][0].key, orderId: 'c', index: 1 };
  assert.equal(kitchenPageIndex(pages, cursor), 1);
  const changed = paginateKitchenOrders(['x', 'a', 'b', 'c', 'd', 'e'].map((id) => order(id)), geometry);
  assert.equal(kitchenPageIndex(changed, cursor), 1);
  const removed = paginateKitchenOrders(['a', 'b', 'd', 'e'].map((id) => order(id)), geometry);
  assert.equal(kitchenPageIndex(removed, cursor), 1);
});

test('local display typography scales from 1080p to 4K without shrinking the 720p minimum', async () => {
  const { chromium } = require('@playwright/test');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const css = readFileSync(path.join(root, 'kitchen-display.module.css'), 'utf8');
    const sizes = [];
    for (const [width, height] of [[1280, 720], [1920, 1080], [3840, 2160]]) {
      await page.setViewportSize({ width, height });
      await page.setContent(`<style>${css}</style><main class="board"><p class="block" data-kind="item">Producto</p><p class="block" data-kind="note">Nota</p><p class="timing">Creada 12:00</p><p class="waiter">Mesero</p></main>`);
      sizes.push(await page.locator('main').evaluate((element) => ['[data-kind="item"]', '[data-kind="note"]', '.timing', '.waiter']
        .map((selector) => Number.parseFloat(getComputedStyle(element.querySelector(selector)).fontSize))));
    }
    assert.deepEqual(sizes[0], [22, 20, 16, 18]);
    assert.deepEqual(sizes[1], [22, 20, 16, 18]);
    assert.deepEqual(sizes[2], [44, 40, 32, 36]);
  } finally { await browser.close(); }
});

test('restaurant timing boundaries and continuous delayed minutes', () => {
  const { kitchenTimingStatus } = load('kitchen-display');
  const start = '2026-11-04T12:00:00Z';
  const at = seconds => kitchenTimingStatus(start, Date.parse(start) + seconds * 1000);
  for (const sec of [0, 15 * 60, 20 * 60 - 1]) assert.equal(at(sec).state, 'normal');
  for (const sec of [20 * 60, 25 * 60 - 1]) assert.equal(at(sec).state, 'attention');
  assert.deepEqual(at(25 * 60), { state: 'delayed', label: 'RETRASO', elapsed: '25 min' });
  assert.equal(at(37 * 60).elapsed, '37 min');
  assert.equal(at(90 * 60).elapsed, '1 h 30 min');
  assert.equal(at(-1).state, 'unknown');
  assert.equal(kitchenTimingStatus('invalid', Date.parse(start)).state, 'unknown');
  assert.equal(kitchenTimingStatus(start, undefined).state, 'unknown');
});

test('custom administration thresholds override display defaults only', () => {
  const { kitchenTimingStatus } = load('kitchen-display');
  const start='2026-11-04T12:00:00Z';
  const at=m=>kitchenTimingStatus(start,Date.parse(start)+m*60000,{attention:10,delayed:18});
  assert.equal(at(9).state,'normal');
  assert.equal(at(10).state,'attention');
  assert.equal(at(18).state,'delayed');
});

test('Cocina labels customers for authenticated Mostrador orders without losing the waiter label', () => {
  const { kitchenCounterCustomerDetail, kitchenDestination, kitchenHeaderDetail } = load('kitchen-display');
  for (const type of ['COUNTER', 'TAKEAWAY']) {
    const ticket = order('counter', { type, customerName: ' Ana de Prueba ' });
    assert.equal(kitchenDestination(ticket), type === 'TAKEAWAY' ? 'Para llevar' : 'Mostrador');
    assert.equal(kitchenCounterCustomerDetail(ticket), 'Cliente: Ana de Prueba');
    assert.equal(kitchenCounterCustomerDetail({ ...ticket, customerName: undefined }), null);
    assert.equal(kitchenCounterCustomerDetail({ ...ticket, customerName: undefined, counterCustomerLabel: 'Ana de Prueba' }), 'Cliente: Ana de Prueba');
    assert.equal(kitchenCounterCustomerDetail({ ...ticket, customerName: '  ' }), null);
    if (type === 'TAKEAWAY') {
      assert.deepEqual(kitchenHeaderDetail(ticket), { kind: 'waiter', text: 'Mesero: Ana Perez' });
    }
  }
  assert.equal(kitchenCounterCustomerDetail(order('table', { customerName: 'No mostrar' })), null);
});
