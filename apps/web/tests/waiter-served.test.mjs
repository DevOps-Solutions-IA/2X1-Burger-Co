import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const React = require('react');
const filename = new URL('../src/app/(waiter)/waiter/page.client.tsx', import.meta.url).pathname;
const source = readFileSync(filename, 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  fileName: filename,
}).outputText;
const workspaceHelpers = {};
Function('exports', ts.transpileModule(readFileSync(new URL('../src/features/waiter/waiter-workspace-state.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText)(workspaceHelpers);
const catalogHelpers = {};
Function('exports', ts.transpileModule(readFileSync(new URL('../src/features/waiter/waiter-catalog.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText)(catalogHelpers);
const actor = { sub: 'waiter-1', fullName: 'Mesero', roles: ['waiter'] };
const table = { id: 'table-1', label: 'Mesa 1', area: null, capacity: 4, status: 'OCCUPIED', isActive: true };
const order = {
  id: 'order-1', number: 'CMD-1', revision: 7, type: 'DINE_IN', status: 'OPEN', servedAt: null,
  tableId: table.id, customerName: null, customerPhone: null, notes: 'Sin cebolla', subtotal: '24000',
  createdAt: '2026-11-04T12:00:00Z', updatedAt: '2026-11-04T12:00:00Z',
  assignedWaiterId: actor.sub, createdById: actor.sub, assignedAt: '2026-11-04T12:00:00Z',
  createdBy: { id: actor.sub, fullName: actor.fullName }, assignedWaiter: { id: actor.sub, fullName: actor.fullName },
  items: [{ productId: 'burger-1', quantity: '2', unitPrice: '12000',
    product: { name: 'Burger', code: 'B1', kind: 'PREPARED', currentStock: '20', category: { name: 'Hamburguesas' } } }],
};

function elements(node, predicate) {
  if (!node || typeof node !== 'object') return [];
  return [...(predicate(node) ? [node] : []),
    ...React.Children.toArray(node.props?.children).flatMap((child) => elements(child, predicate))];
}
function textOf(node) {
  return typeof node === 'string' ? node : React.Children.toArray(node?.props?.children).map(textOf).join(' ');
}

// Run the actual composer, hydration effects and UI handlers without network or storage.
function workspace({ current = structuredClone(order), user = actor, pending = false, cash = null, home = false,
  products = [], tableRows = [table], tableIdFromUrl = '', ordersLoading = false } = {}) {
  let stateIndex = 0;
  let refIndex = 0;
  let hookIndex = 0;
  let changed = false;
  let effects = [];
  const states = [];
  const refs = [];
  const hooks = [];
  const calls = [];
  const invalidations = [];
  const mutations = [];
  const queryClient = {
    invalidateQueries: async ({ queryKey }) => { invalidations.push(queryKey); },
    refetchQueries: async () => {},
  };
  const router = { replace() {} };
  function memo(factory, deps) {
    const index = hookIndex++;
    const previous = hooks[index];
    if (!previous || deps.some((value, offset) => !Object.is(value, previous.deps[offset]))) {
      hooks[index] = { deps, value: factory() };
    }
    return hooks[index].value;
  }
  const mocks = {
    react: {
      useState: (initial) => {
        const index = stateIndex++;
        if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
        return [states[index], (value) => {
          const next = typeof value === 'function' ? value(states[index]) : value;
          changed ||= !Object.is(next, states[index]);
          states[index] = next;
        }];
      },
      useRef: (initial) => { const index = refIndex++; return refs[index] ??= { current: initial }; },
      useMemo: memo, useCallback: (fn, deps) => memo(() => fn, deps),
      useEffect: (fn, deps) => { memo(() => { effects.push(fn); }, deps); },
    },
    '@tanstack/react-query': {
      useQueryClient: () => queryClient,
      useQuery: ({ queryKey }) => ({ data: {
        tables: tableRows, 'orders-active': ordersLoading ? undefined : Array.isArray(current) ? current : current ? [current] : [],
        'operational-alerts': [], products, 'cash-current': cash,
      }[queryKey[0]], isLoading: false }),
      useMutation: (options) => {
        mutations.push(options);
        return { isPending: pending, mutate: () => { calls.push('save'); } };
      },
    },
    'next/navigation': { useRouter: () => router, useSearchParams: () => new URLSearchParams(tableIdFromUrl ? { tableId: tableIdFromUrl } : undefined) },
    'next/image': { default: 'Image' },
    'lucide-react': { LogOut: 'LogOut', Search: 'Search', X: 'X', ShoppingBag: 'ShoppingBag', ChevronRight: 'ChevronRight' },
    sonner: { toast: { success() {}, error() {}, warning() {} } },
    '@/features/auth/auth-provider': { useAuth: () => ({ user, logout() {} }), expireCurrentSession() {} },
    '@/features/kitchen/ServeOrderButton': { ServeOrderButton: 'ServeOrderButton' },
    '@/features/waiter/waiter-workspace-state': workspaceHelpers,
    '@/features/waiter/waiter-catalog': catalogHelpers,
    '@/features/waiter/WaiterTakeawayComposer': { WaiterTakeawayComposer: 'WaiterTakeawayComposer' },
    '@/lib/api': { apiFetch: (url, init) => {
      calls.push({ url, method: init?.method, body: init?.body ? JSON.parse(init.body) : undefined });
    }, subscribeOperationalStream: () => () => {} },
    '@/lib/format': { formatCurrency: String }, '@/lib/order-display': {},
    '@/lib/cache-storage': { CacheStorage: { readSession: () => null, read: () => null,
      writeSession() {}, write() {}, removeSession() {}, remove() {} }, TTL: { DRAFT: 86400000 } },
  };
  const loaded = { exports: {} };
  vm.runInThisContext(`(function(require,module,exports,navigator){${compiled}\n})`, { filename })(
    (name) => mocks[name] ?? (name.startsWith('@/components/')
      ? new Proxy({}, { get: (_target, key) => key }) : require(name)), loaded, loaded.exports, { onLine: true },
  );
  function render(flushEffects = true) {
    let tree;
    for (let pass = 0; pass < 10; pass++) {
      changed = false;
      stateIndex = 0;
      refIndex = 0;
      hookIndex = 0;
      effects = [];
      mutations.length = 0;
      tree = loaded.exports.default();
      if (!flushEffects) return tree;
      effects.forEach((effect) => effect());
      if (!changed) return tree;
    }
    throw new Error('Composer did not settle');
  }
  let tree = render();
  if (!home) {
    elements(tree, (node) => node.props?.['data-testid'] === 'waiter-table-mesa-1')[0].props.onClick();
    tree = render();
  }
  return { tree, render, calls, invalidations, mutations, setOrder(value) { current = value; }, setTables(value) { tableRows = value; } };
}

test('a visible table waits for authoritative active orders before accepting a tap', () => {
  const { tree } = workspace({ home: true, ordersLoading: true });
  const tile = elements(tree, (node) => node.props?.['data-testid'] === 'waiter-table-mesa-1')[0];
  assert.equal(tile.props.disabled, true);
  const ready = workspace({ home: true });
  const synced = elements(ready.tree, (node) => node.props?.['data-testid'] === 'waiter-table-mesa-1')[0];
  assert.equal(synced.props.disabled, false);
});

test('reserved empty tables and reserved deep links never expose the product composer', () => {
  for (const tableIdFromUrl of ['', table.id]) {
    const view = workspace({ current: null, home: true, tableRows: [{ ...table, status: 'RESERVED' }], tableIdFromUrl });
    assert.equal(elements(view.tree, node => node.props?.['data-testid'] === 'waiter-table-mesa-1').length, 0);
    assert.equal(elements(view.tree, node => node.props?.['data-testid'] === 'waiter-catalog').length, 0);
    assert.deepEqual(view.calls, []);
  }
});

test('a stale assignable-table button cannot open a table after it becomes reserved', () => {
  const view = workspace({ current: null, home: true, tableRows: [{ ...table, status: 'FREE' }] });
  const stale = elements(view.tree, node => node.props?.['data-testid'] === 'waiter-table-mesa-1')[0];
  view.setTables([{ ...table, status: 'RESERVED' }]);
  view.tree = view.render();
  stale.props.onClick();
  view.tree = view.render();
  assert.equal(elements(view.tree, node => node.props?.['data-testid'] === 'waiter-catalog').length, 0);
  assert.deepEqual(view.calls, []);
});

test('an existing owned reserved-table order remains accessible without becoming an assignable table', () => {
  const view = workspace({ home: true, tableRows: [{ ...table, status: 'RESERVED' }] });
  assert.equal(elements(view.tree, node => node.props?.['data-testid'] === 'waiter-table-mesa-1').length, 0);
  const resume = elements(view.tree, node => node.props?.['data-testid'] === `waiter-reserved-order-${order.id}`)[0];
  assert.ok(resume);
  resume.props.onClick();
  view.tree = view.render();
  assert.equal(serveButton(view)?.props.orderId, order.id);
});

test('paid reserved-table orders retain their existing service action and table label', () => {
  const view = workspace({ current: { ...structuredClone(order), status: 'PAID' }, home: true,
    tableRows: [{ ...table, status: 'RESERVED' }] });
  assert.equal(elements(view.tree, node => node.props?.['data-testid'] === 'waiter-table-mesa-1').length, 0);
  assert.match(textOf(view.tree), /Mesa 1/);
  assert.equal(serveButton(view)?.props.orderId, order.id);
});

test('a table becoming reserved keeps edits to its existing owned order intact', () => {
  const view = workspace();
  notesInput(view).props.onChange({ target: { value: 'Nota propia sin guardar' } });
  view.tree = view.render();
  view.setTables([{ ...table, status: 'RESERVED' }]);
  view.tree = view.render();
  assert.equal(notesInput(view).props.value, 'Nota propia sin guardar');
  assert.equal(serveButton(view)?.props.orderId, order.id);
  assert.deepEqual(view.calls, []);
});

test('a stale save for a new order is rejected after the table becomes reserved, before network', async () => {
  const view = workspace({ current: null, cash: { id: 'cash-1' }, tableRows: [{ ...table, status: 'FREE' }] });
  const save = view.mutations[0];
  view.setTables([{ ...table, status: 'RESERVED' }]);
  view.tree = view.render();
  await assert.rejects(save.mutationFn(), /reservada|disponible/i);
  assert.deepEqual(view.calls, []);
});
function serveButton(view) {
  return elements(view.tree, (node) => node.type === 'ServeOrderButton')[0];
}
function notesInput(view) {
  return elements(view.tree, (node) => node.type === 'input' && node.props.placeholder === 'Instrucciones especiales...')[0];
}

for (const status of ['OPEN', 'IN_PREPARATION', 'PAYMENT_PENDING', 'PAID']) {
  test(`${status} delegates serving to the shared action with exact identity/revision and no cash requirement`, async () => {
    const view = workspace({ current: { ...structuredClone(order), status } });
    const button = serveButton(view);
    assert.ok(button, 'existing assigned order must offer SERVIDA');
    assert.equal(button.props.orderId, 'order-1');
    assert.equal(button.props.expectedRevision, 7);
    assert.equal(Boolean(button.props.disabled), false);
    assert.equal(button.props.items, undefined);
    assert.equal(button.props.status, undefined);
    await button.props.onServed();
    for (const key of [['tables', 'waiter'], ['orders-active', 'waiter'], ['reports-operational']]) {
      assert.ok(view.invalidations.some((value) => JSON.stringify(value) === JSON.stringify(key)));
    }
    assert.deepEqual(view.calls, [], 'serving must not save or send a second page-owned request');
    assert.equal(notesInput(view).props.value, status === 'PAID' ? '' : 'Sin cebolla');
  });
}

for (const overrides of [
  { assignedWaiterId: 'waiter-2' }, { assignedWaiterId: null },
  { type: 'COUNTER' }, { type: 'TAKEAWAY' }, { type: 'DELIVERY' },
  { tableId: 'table-2' }, { status: 'SERVED' }, { status: 'CANCELLED' },
  { status: 'PAID', servedAt: '2026-11-04T12:01:00Z' },
]) {
  test(`cannot serve an ineligible order ${JSON.stringify(overrides)}`, () => {
    const view = workspace({ current: { ...structuredClone(order), ...overrides } });
    assert.equal(serveButton(view), undefined);
  });
}

test('new unsaved cart has no serve action', () => {
  const view = workspace({ current: null });
  assert.equal(serveButton(view), undefined);
});

test('save pending disables serving independently of cart equality', () => {
  const view = workspace({ pending: true });
  assert.equal(serveButton(view)?.props.disabled, true);
});

test('changed notes block serving, explain save first and remain intact without a success callback', () => {
  const view = workspace();
  notesInput(view).props.onChange({ target: { value: 'Nueva nota sin guardar' } });
  view.tree = view.render();
  assert.equal(serveButton(view)?.props.disabled, true);
  assert.match(textOf(view.tree), /guarda.*antes.*servida/i);
  assert.equal(notesInput(view).props.value, 'Nueva nota sin guardar');
  assert.deepEqual(view.calls, []);
});

test('quantity edits and clearing a saved cart block serving the prior order', () => {
  const view = workspace();
  elements(view.tree, (node) => node.type === 'button' && textOf(node) === '+')[0].props.onClick();
  view.tree = view.render();
  assert.equal(serveButton(view)?.props.disabled, true);
  elements(view.tree, (node) => node.type === 'button' && textOf(node) === 'Limpiar')[0].props.onClick();
  view.tree = view.render();
  assert.equal(serveButton(view)?.props.disabled, true);
  assert.deepEqual(view.calls, []);
});

test('authoritative item/price/notes changes require saving instead of silently replacing the cart', () => {
  for (const update of [
    { items: [{ ...order.items[0], unitPrice: '12500' }] },
    { items: [{ ...order.items[0], productId: 'other-product' }] },
    { items: [...order.items, { ...order.items[0], productId: 'addition' }] },
    { notes: 'Cambio en servidor' },
  ]) {
    const view = workspace();
    view.setOrder({ ...structuredClone(order), ...update, revision: 8 });
    view.tree = view.render();
    assert.equal(serveButton(view)?.props.disabled, true);
    assert.equal(notesInput(view).props.value, 'Sin cebolla');
    assert.deepEqual(view.calls, []);
  }
});

test('a newly selected order cannot serve using the cart hydrated for its predecessor', () => {
  const view = workspace();
  view.setOrder({ ...structuredClone(order), id: 'new-order', revision: 1 });
  view.tree = view.render(false);
  assert.ok(!serveButton(view) || serveButton(view).props.disabled);
});

function paidOrder(overrides = {}) {
  return { ...structuredClone(order), id: 'paid-order', number: 'CMD-PAID', revision: 12, status: 'PAID', ...overrides };
}

test('paid pending service is available on home without opening or editing a paid cart', () => {
  const view = workspace({ current: paidOrder(), home: true });
  const button = serveButton(view);
  assert.equal(button?.props.orderId, 'paid-order');
  assert.equal(button.props.expectedRevision, 12);
  assert.equal(Boolean(button.props.disabled), false);
  assert.match(textOf(view.tree), /pagadas pendientes de servir/i);
  assert.match(textOf(view.tree), /CMD-PAID/);
  assert.equal(notesInput(view), undefined);
});

for (const paidFirst of [true, false]) {
  test(`paid ticket never replaces the editable OPEN order on a reused table (paid first: ${paidFirst})`, async () => {
    const open = structuredClone(order);
    const paid = paidOrder();
    const view = workspace({ current: paidFirst ? [paid, open] : [open, paid] });
    assert.match(textOf(view.tree), /Comanda CMD-1/);
    assert.equal(notesInput(view).props.value, 'Sin cebolla');
    const buttons = elements(view.tree, (node) => node.type === 'ServeOrderButton');
    assert.deepEqual(buttons.map((node) => node.props.orderId).sort(), ['order-1', 'paid-order']);
    notesInput(view).props.onChange({ target: { value: 'Cambios de la comanda abierta' } });
    view.tree = view.render();
    const paidButton = elements(view.tree, (node) => node.type === 'ServeOrderButton' && node.props.orderId === 'paid-order')[0];
    assert.equal(Boolean(paidButton.props.disabled), false, 'independent paid ticket does not save the dirty open cart');
    await paidButton.props.onServed();
    assert.equal(notesInput(view).props.value, 'Cambios de la comanda abierta');
    assert.deepEqual(view.calls, []);
  });
}

test('paid-only table remains available for a new order without hydrating any paid items', () => {
  const view = workspace({ current: paidOrder() });
  assert.equal(notesInput(view).props.value, '');
  assert.match(textOf(view.tree), /Nueva comanda/);
  assert.match(textOf(view.tree), /Guardar comanda/);
  assert.equal(elements(view.tree, (node) => node.type === 'button' && textOf(node) === 'Limpiar').length, 0);
  assert.equal(elements(view.tree, (node) => node.type === 'button' && textOf(node) === '+').length, 0);
  assert.equal(serveButton(view)?.props.orderId, 'paid-order');
});

test('saving a new order at a paid-only table never reuses the paid identity, revision or items', async () => {
  const paid = paidOrder();
  const before = structuredClone(paid);
  const view = workspace({ current: paid, cash: { id: 'cash-1' }, products: [{
    id: 'new-product', code: 'NEW', name: 'New burger', isActive: true, kind: 'PREPARED',
    brand: 'HOUSE', salePrice: '13000', currentStock: '20', stockMin: '0',
    category: { id: 'burgers', name: 'Hamburguesas' },
  }] });
  elements(view.tree, (node) => node.type === 'button' && textOf(node).includes('New burger'))[0].props.onClick();
  view.tree = view.render();
  assert.equal(elements(view.tree, (node) => node.props?.['data-testid'] === 'waiter-save-order')[0].props.disabled, false);
  await view.mutations[0].mutationFn();
  assert.equal(view.calls.length, 1);
  assert.equal(view.calls[0].url, '/orders/waiter-sync');
  assert.equal(view.calls[0].body.orderId, undefined);
  assert.equal(view.calls[0].body.expectedRevision, undefined);
  assert.deepEqual(view.calls[0].body.items, [{ productId: 'new-product', quantity: 1, unitPrice: 13000 }]);
  assert.deepEqual(paid, before);
});

test('ordinary save rejects a just-paid hydrated cart even before the cleanup effect runs', async () => {
  const view = workspace({ cash: { id: 'cash-1' } });
  view.setOrder({ ...structuredClone(order), status: 'PAID', revision: 8 });
  view.tree = view.render(false);
  assert.equal(elements(view.tree, (node) => node.props?.['data-testid'] === 'waiter-save-order').length, 0,
    'a changing workspace hides the stale cart before its cleanup effect');
  await assert.rejects(view.mutations[0].mutationFn(), /pagada/i);
  assert.deepEqual(view.calls, []);
});

test('checkout removes the paid cart from the composer while keeping its serve action', () => {
  const view = workspace();
  view.setOrder({ ...structuredClone(order), status: 'PAID', revision: 8 });
  view.tree = view.render();
  assert.equal(notesInput(view).props.value, '');
  assert.match(textOf(view.tree), /Nueva comanda/);
  assert.equal(serveButton(view)?.props.orderId, 'order-1');
  assert.equal(serveButton(view).props.expectedRevision, 8);
  assert.equal(elements(view.tree, (node) => node.props?.['data-testid'] === 'waiter-save-order')[0].props.disabled, true);
});

test('paid pending list excludes other owners, table permissions, order types and already-served tickets', () => {
  for (const overrides of [{ assignedWaiterId: 'waiter-2' }, { assignedWaiterId: null },
    { tableId: 'table-2' }, { tableId: null }, { type: 'DELIVERY' }, { type: 'COUNTER' },
    { servedAt: '2026-11-04T12:01:00Z' }]) {
    const view = workspace({ current: paidOrder(overrides), home: true });
    assert.equal(serveButton(view), undefined, JSON.stringify(overrides));
  }
});


test('table layout remains numeric while active order ownership and occupancy change', () => {
  const tableRows = [10, 2, 1, 3].map(number => ({ ...table, id: `table-${number}`, label: `Mesa ${number}`, status: 'FREE' }));
  const view = workspace({ current: null, home: true, tableRows });
  const ids = tree => elements(tree, node => node.props?.['data-testid']?.startsWith('waiter-table-mesa-')).map(node => node.props['data-testid']);
  const expected = [1, 2, 3, 10].map(n => `waiter-table-mesa-${n}`);
  assert.deepEqual(ids(view.tree), expected);
  view.setOrder({ ...structuredClone(order), tableId: 'table-10' });
  view.setTables(tableRows.map(t => t.id === 'table-10' ? {...t,status:'OCCUPIED'} : t));
  assert.deepEqual(ids(view.render()), expected);
});

test('mostrador opens independent takeaway composer without a table assignment', () => {
  const view = workspace({ home: true, current: null, tableRows: [], cash: { id: 'cash-1' } });
  const entry = elements(view.tree, node => node.props?.['data-testid'] === 'waiter-open-takeaway')[0];
  assert.ok(entry);
  entry.props.onClick();
  const composer = view.render();
  assert.equal(composer.type, 'WaiterTakeawayComposer');
  assert.equal(composer.props.actorId, actor.sub);
  assert.equal(composer.props.cashSessionId, 'cash-1');
  assert.equal(composer.props.tableId, undefined);
  assert.deepEqual(view.calls, []);
});
