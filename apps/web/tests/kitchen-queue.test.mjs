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
    fileName: filename,
  }).outputText;
  const module = { exports: {} };
  vm.runInThisContext(`(function(require,module,exports){${source}\n})`, { filename })(
    (dependency) => dependency.startsWith('./') ? load(dependency.slice(2)) : require(dependency),
    module, module.exports,
  );
  return module.exports;
}
const order = (id, overrides = {}) => ({
  id, number: `CMD-${id}`, revision: 3, status: 'OPEN', type: 'COUNTER', servedAt: null,
  openedAt: '2026-11-04T12:00:00.000Z', updatedAt: '2026-11-04T12:05:00.000Z',
  notes: null, table: null,
  items: [{ id: `item-${id}`, productId: 'burger', quantity: 2, notes: 'Sin cebolla',
    modifiersSnapshot: [{ name: 'Queso', price: 1000 }], product: { name: 'Burger', code: 'BG' } }],
  ...overrides,
});
const page = (items, current = 1, total = items.length) => ({ items, page: current, limit: 100, total });
const blockedReasons = ['KITCHEN_BASELINE_INVALID', 'KITCHEN_SERVED_QUANTITY_PROTECTED'];

for (const preparationBlocked of blockedReasons) test(`blocked preparation survives complete/paginated snapshots with exact reason ${preparationBlocked}`, async () => {
  const { parseCompleteKitchenSnapshot, fetchAllKitchenTvPages } = load('kitchen-queue');
  const blocked = order('blocked', { preparationBlocked, items: [] });
  const valid = order('valid');
  const snapshot = (items) => ({ items, total: items.length, page: 1, limit: 10000, snapshotComplete: true });
  const before = JSON.stringify([blocked, valid]);
  const complete = parseCompleteKitchenSnapshot(snapshot([blocked, valid]));
  assert.deepEqual(complete, [blocked, valid]);
  assert.equal(complete[0].preparationBlocked, preparationBlocked);
  assert.equal('preparationBlocked' in complete[1], false);
  assert.deepEqual(parseCompleteKitchenSnapshot(snapshot([blocked])), [blocked]);
  const first = Array.from({ length: 100 }, (_, index) => order(`valid-${index}`));
  const paged = await fetchAllKitchenTvPages(async number => page(number === 1 ? first : [blocked], number, 101));
  assert.deepEqual(paged, [...first, blocked]);
  assert.equal(JSON.stringify([blocked, valid]), before);
});

test('blocked preparation flags cannot smuggle quantities, unknown flags or malformed notes', async () => {
  const { parseCompleteKitchenSnapshot, fetchAllKitchenTvPages } = load('kitchen-queue');
  for (const overrides of [
    { preparationBlocked: 'KITCHEN_BASELINE_INVALID' },
    { preparationBlocked: 'KITCHEN_SERVED_QUANTITY_PROTECTED' },
    { preparationBlocked: 'UNKNOWN', items: [] },
    { preparationBlocked: true, items: [] },
    { preparationBlocked: null, items: [] },
    { preparationBlocked: 'KITCHEN_BASELINE_INVALID', items: [], notes: { instruction: 'Preparar 99' } },
    { preparationBlocked: 'KITCHEN_SERVED_QUANTITY_PROTECTED', items: [], notes: { instruction: 'Preparar 99' } },
  ]) {
    const items = [order('bad', overrides), order('valid')];
    assert.throws(() => parseCompleteKitchenSnapshot({ items, total: 2, page: 1, limit: 10000, snapshotComplete: true }), /snapshot/i);
    await assert.rejects(fetchAllKitchenTvPages(async () => page(items)), /respuesta/i);
  }
});

test('round FIFO uses pending time while preserving original openedAt and optional legacy fields', () => {
  const { parseCompleteKitchenSnapshot, kitchenQueueOpenedAt } = load('kitchen-queue');
  const current = order('new', { openedAt: '2026-11-04T13:00:00Z' });
  const old = order('old-table', { kitchenPendingSince: '2026-11-04T14:00:00Z', kitchenRoundId: 'old-table:round-2' });
  const snapshot = (items) => ({ items, total: items.length, page: 1, limit: 10000, snapshotComplete: true });
  const result = parseCompleteKitchenSnapshot(snapshot([current, old]));
  assert.equal(result[1].openedAt, old.openedAt);
  assert.equal(result[1].kitchenRoundId, old.kitchenRoundId);
  assert.equal(kitchenQueueOpenedAt(result[1]), old.kitchenPendingSince);
  assert.equal(kitchenQueueOpenedAt(current), current.openedAt);
  assert.equal(kitchenQueueOpenedAt({ ...current, kitchenPendingSince: null }), current.openedAt);
  assert.throws(() => parseCompleteKitchenSnapshot(snapshot([old, current])), /orden/i);
  for (const value of ['yesterday', '2026-11-04', '11/04/2026', '2026-02-30T12:00:00Z', 123, '']) {
    assert.throws(() => parseCompleteKitchenSnapshot(snapshot([order('bad', { kitchenPendingSince: value })])), /snapshot/i);
  }
});

test('all four types and PAID remain pending until service evidence, not payment', async () => {
  const { fetchAllKitchenTvPages } = load('kitchen-queue');
  const orders = ['DINE_IN', 'COUNTER', 'TAKEAWAY', 'DELIVERY'].flatMap((type, i) =>
    ['OPEN', 'IN_PREPARATION', 'PAYMENT_PENDING', 'PAID'].map((status, j) => order(`${i}-${j}`, { type, status })));
  const result = await fetchAllKitchenTvPages(async () => page([
    ...orders,
    order('served-paid', { status: 'PAID', servedAt: '2026-11-04T12:06:00Z' }),
    order('legacy-served', { status: 'SERVED' }), order('cancelled', { status: 'CANCELLED' }),
  ]));
  assert.deepEqual(result.map(({ id }) => id), orders.map(({ id }) => id));
});

test('fetches every page sequentially, preserves server FIFO and strips unrelated fields', async () => {
  const { fetchAllKitchenTvPages } = load('kitchen-queue');
  const first = Array.from({ length: 100 }, (_, i) => order(`fifo-${i}`));
  const requests = [];
  const result = await fetchAllKitchenTvPages(async (number) => {
    requests.push(number);
    return page(number === 1 ? first : [order('last', { total: 42000, customer: { phone: 'synthetic' } })], number, 101);
  });
  assert.deepEqual(requests, [1, 2]);
  assert.equal(result.length, 101);
  assert.deepEqual(result.map(({ id }) => id), [...first.map(({ id }) => id), 'last']);
  assert.equal('total' in result.at(-1), false);
  assert.equal('customer' in result.at(-1), false);
});

test('legitimate empty response succeeds but failed later pages never become partial success', async () => {
  const { fetchAllKitchenTvPages } = load('kitchen-queue');
  assert.deepEqual(await fetchAllKitchenTvPages(async () => page([])), []);
  const first = Array.from({ length: 100 }, (_, i) => order(String(i)));
  await assert.rejects(fetchAllKitchenTvPages(async (number) => {
    if (number === 2) throw new Error('offline');
    return page(first, 1, 101);
  }), /offline/);
});

test('rejects changing totals, overlapping pages, malformed metadata and truncated pages', async () => {
  const { fetchAllKitchenTvPages } = load('kitchen-queue');
  const first = Array.from({ length: 100 }, (_, i) => order(String(i)));
  for (const response of [
    (number) => page(number === 1 ? first : [order('100'), order('101')], number, number === 1 ? 101 : 102),
    (number) => page(number === 1 ? first : [order('0')], number, 101),
    () => ({ ...page(first, 1, 101), page: 0 }),
    () => page([order('0')], 1, 101),
    () => ({ ...page([]), total: -1 }),
    () => ({ ...page([]), limit: 0 }),
    () => page([order('invalid', { revision: null })]),
  ]) await assert.rejects(fetchAllKitchenTvPages(async (number) => response(number)), /cola|p[aá]gina|respuesta/i);
});

test('safety bound reports an error rather than silently hiding backlog', async () => {
  const { fetchAllKitchenTvPages } = load('kitchen-queue');
  let requests = 0;
  await assert.rejects(fetchAllKitchenTvPages(async () => {
    requests++;
    return page([], 1, 10001);
  }), /l[ií]mite|cola/i);
  assert.equal(requests, 1);
});

test('authorization needs an operational role AND orders.read', () => {
  const { canViewKitchenTv } = load('kitchen-queue');
  for (const role of ['admin', 'cashier', 'supervisor']) {
    assert.equal(canViewKitchenTv({ roles: [role], permissions: ['orders.read'] }), true);
    assert.equal(canViewKitchenTv({ roles: [role], permissions: [] }), false);
  }
  assert.equal(canViewKitchenTv({ roles: ['waiter'], permissions: ['orders.read'] }), false);
  assert.equal(canViewKitchenTv(null), false);
});

test('modifier display uses names only, never serializes money or unrelated snapshot fields', () => {
  const { kitchenModifierLabels } = load('kitchen-queue');
  assert.deepEqual(kitchenModifierLabels([
    { name: 'Extra queso', price: 900, phone: 'synthetic' }, { name: 'Sin salsa' },
    { price: 1200 }, null,
  ]), ['Extra queso', 'Sin salsa']);
  assert.deepEqual(kitchenModifierLabels(null), []);
});

test('accepts actual Prisma Decimal JSON quantities as bounded numbers without coercing invalid input', async () => {
  const { fetchAllKitchenTvPages } = load('kitchen-queue');
  for (const [quantity, expected] of [['2', 2], ['2.000', 2], ['0.125', 0.125], [3, 3]]) {
    const ticket = order('decimal');
    ticket.items[0].quantity = quantity;
    const result = await fetchAllKitchenTvPages(async () => page([ticket]));
    assert.equal(result[0].items[0].quantity, expected);
  }
  for (const quantity of [null, undefined, true, '', ' ', 'NaN', 'Infinity', '1e309', '0', '-1', '2 burgers',
    0, -1, Infinity, NaN, '10000000', 10000000]) {
    const ticket = order('bad-decimal');
    ticket.items[0].quantity = quantity;
    await assert.rejects(fetchAllKitchenTvPages(async () => page([ticket])), /respuesta/i);
  }
});

test('canonical label modifiers and legacy name modifiers remain visible without monetary fields', () => {
  const { kitchenModifierLabels } = load('kitchen-queue');
  assert.deepEqual(kitchenModifierLabels([
    { label: 'Sin cebolla', priceDelta: 0 }, { name: 'Extra queso', price: 900 },
    { label: 'Sin salsa', name: 'Salsa', phone: 'synthetic' }, { label: null },
  ]), ['Sin cebolla', 'Extra queso', 'Sin salsa']);
});

test('complete KDS snapshots preserve projected names but strip contacts and unrelated customer data', () => {
  const { parseCompleteKitchenSnapshot } = load('kitchen-queue');
  const items = Array.from({ length: 201 }, (_, index) => order(`order-${index}`, {
    openedAt: new Date(Date.parse('2026-11-04T12:00:00Z') + index).toISOString(),
    assignedWaiter: { fullName: 'Mesero de prueba', email: 'private@example.invalid', phone: 'private' },
    customerName: '  Cliente de prueba  ', customerPhone: 'PRIVATE_PHONE', deliveryAddress: 'PRIVATE_ADDRESS',
    customer: { name: 'UNPROJECTED_NAME' },
  }));
  const result = parseCompleteKitchenSnapshot({ items, total: items.length, page: 1, limit: 10000, snapshotComplete: true });
  assert.equal(result.length, 201);
  assert.deepEqual(result[0].assignedWaiter, { fullName: 'Mesero de prueba' });
  assert.equal(result[0].customerName, 'Cliente de prueba');
  for (const field of ['customerPhone', 'deliveryAddress', 'customer']) assert.equal(field in result[0], false);
});

test('paginated kitchen queue keeps optional projected names compatible with legacy responses', async () => {
  const { fetchAllKitchenTvPages } = load('kitchen-queue');
  for (const name of [undefined, null, '', '  ', 'Cliente de prueba']) {
    const result = await fetchAllKitchenTvPages(async () => page([order('name', { customerName: name })]));
    assert.equal(result[0].customerName, typeof name === 'string' ? name.trim() : name);
  }
});

test('complete KDS snapshot rejects missing evidence, truncation, duplicates and non-FIFO data', () => {
  const { parseCompleteKitchenSnapshot } = load('kitchen-queue');
  const items = [order('first', { openedAt: '2026-11-04T12:00:00Z' }),
    order('last', { openedAt: '2026-11-04T12:01:00Z' })];
  const payload = { items, total: 2, page: 1, limit: 10000, snapshotComplete: true };
  for (const bad of [
    { ...payload, snapshotComplete: false }, { ...payload, total: 3 },
    { ...payload, page: 2 }, { ...payload, limit: 100 },
    { ...payload, items: [items[0], items[0]] }, { ...payload, items: [...items].reverse() },
    { ...payload, total: 10001 },
  ]) assert.throws(() => parseCompleteKitchenSnapshot(bad), /cola|snapshot|respuesta|orden/i);
  assert.deepEqual(parseCompleteKitchenSnapshot({ ...payload, items: [], total: 0 }), []);
});
