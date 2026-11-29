import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';

const filename = path.resolve(import.meta.dirname, '../src/app/(waiter)/waiter/page.client.tsx');
const source = readFileSync(filename, 'utf8');
const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const declarations = new Map();
const effects = [];
function visit(node) {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
    declarations.set(node.name.text, node.initializer.getText(ast));
  }
  if (ts.isCallExpression(node) && node.expression.getText(ast) === 'useEffect') {
    effects.push(node.arguments[0].getText(ast));
  }
  ts.forEachChild(node, visit);
}
visit(ast);
const workspaceHelpers = {};
Function('exports', ts.transpileModule(readFileSync(new URL('../src/features/waiter/waiter-workspace-state.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText)(workspaceHelpers);
function evaluate(expression, context = {}) {
  const output = ts.transpileModule(`return (${expression});`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  return Function(...Object.keys(context), output)(...Object.values(context));
}
const declaration = (name, context) => evaluate(declarations.get(name), context);
const effect = (marker, context) => evaluate(effects.find((code) => code.includes(marker)), context)();
const product = { id: 'burger', name: 'Burger', code: 'B', kind: 'PREPARED', salePrice: 100,
  currentStock: 50, category: { name: 'Combos' } };
const line = (notes, quantity = 1) => ({ productId: 'burger', quantity, unitPrice: 100, notes,
  modifiersSnapshot: [{ opaque: 'server-only' }], product });
const order = () => ({ id: 'order-1', tableId: 'table-1', revision: 4, status: 'OPEN',
  notes: 'Mesa', items: [line('Sin cebolla'), line('Sin salsas', 2)] });
function hydrate(saved = order()) {
  const state = {};
  const context = { selectedTableId: 'table-1', selectedOrder: saved, hydratedOrderId: null,
    user: { sub: 'waiter-1' }, workspaceReady: true, workspaceKey: 'workspace-1',
    draftHydratedTableId: null, currentCash: { data: { id: 'cash-1' } }, readWaiterDraft: () => null,
    clearWaiterDraft() {}, toEditableOrderStatus: (value) => value };
  for (const name of ['Cart', 'CustomerName', 'CustomerPhone', 'Notes', 'OrderStatus',
    'HydratedOrderId', 'HydratedOrderRevision', 'DraftHydratedTableId']) {
    context[`set${name}`] = (value) => { state[name] = value; };
  }
  effect('selectedOrder.items.map', context);
  return state;
}
function mutationContext(overrides = {}) {
  return { ...workspaceHelpers, user: { sub: 'waiter-1' }, useMutation: (options) => options, composerOrderIsPaid: false,
    tableAccessRef: { current: { ready: true, actorId: 'waiter-1',
      tables: [{ id: 'table-1', isActive: true, status: 'OCCUPIED' }], orders: [] } },
    composerWorkspaceReady: true,
    selectedTableId: 'table-1', currentCash: { data: { id: 'cash-1' } }, selectedOrder: order(),
    hydratedOrderId: 'order-1', hydratedOrderRevision: 4, modalOrderRevision: 4,
    customerName: '', customerPhone: '', notes: 'Mesa', orderStatus: 'OPEN',
    isOnline: true, crypto: { randomUUID: () => 'mutation-1' }, ...overrides };
}

test('hydration and draft roundtrip retain independent item notes without copying modifiers', () => {
  const state = hydrate();
  assert.equal(state.HydratedOrderRevision, 4);
  assert.deepEqual(state.Cart.map((item) => item.notes), ['Sin cebolla', 'Sin salsas']);
  assert.ok(state.Cart.every((item) => !Object.hasOwn(item, 'modifiersSnapshot')));
  let draft;
  effect('writeWaiterDraft(user.sub', {
    selectedTableId: 'table-1', viewMode: 'compose', user: { sub: 'waiter-1' },
    composerWorkspaceReady: true, currentCash: { data: { id: 'cash-1' } },
    hydratedOrderId: null, hydratedOrderRevision: null,
    cart: state.Cart, customerName: '', customerPhone: '', notes: 'Mesa', orderStatus: 'OPEN',
    writeWaiterDraft: (_user, _table, value) => { draft = JSON.parse(JSON.stringify(value)); },
  });
  let restored;
  effect('const draft = readWaiterDraft', {
    selectedTableId: 'table-1', selectedOrder: null, draftHydratedTableId: null,
    workspaceReady: true, workspaceKey: 'workspace-1', hydratedOrderId: null,
    currentCash: { data: { id: 'cash-1' } },
    user: { sub: 'waiter-1' }, readWaiterDraft: () => draft,
    setCart: (value) => { restored = value; }, setCustomerName() {}, setCustomerPhone() {},
    setNotes() {}, setOrderStatus() {}, setDraftHydratedTableId() {}, setHydratedOrderId() {}, setHydratedOrderRevision() {},
  });
  assert.deepEqual(restored.map((item) => item.notes), ['Sin cebolla', 'Sin salsas']);
});

test('quantity changes and removal target only the clicked product variant', () => {
  let cart = hydrate().Cart;
  const update = declaration('updateQuantity', {
    setCart: (updater) => { cart = updater(cart); }, toast: { error: assert.fail },
  });
  update(0, 3);
  assert.deepEqual(cart.map((item) => item.quantity), [3, 2]);
  update(0, 0);
  assert.deepEqual(cart.map((item) => item.notes), ['Sin salsas']);
});

test('adding a catalog product never increments a noted variant', () => {
  const add = declaration('addCartItem', { toast: { error: assert.fail } });
  const cart = add(hydrate().Cart, product, 'stock');
  assert.deepEqual(cart.map((item) => item.quantity), [1, 2, 1]);
  assert.deepEqual(cart.map((item) => item.notes ?? null), ['Sin cebolla', 'Sin salsas', null]);
  assert.deepEqual(add(cart, product, 'stock').map((item) => item.quantity), [1, 2, 2]);
});

test('save payload and offline outbox preserve line notes and the hydrated revision', async () => {
  for (const isOnline of [true, false]) {
    let operation;
    const mutation = declaration('saveOrder', mutationContext({ isOnline, cart: hydrate().Cart,
      selectedOrder: { ...order(), revision: 9 },
      sendQueuedOperation: async (value) => { operation = value; return order(); },
      queueWaiterOperation: (value) => { operation = JSON.parse(JSON.stringify(value)); },
    }));
    await mutation.mutationFn();
    assert.equal(operation.expectedRevision, 4);
    assert.deepEqual(operation.items, [
      { productId: 'burger', quantity: 1, unitPrice: 100, notes: 'Sin cebolla' },
      { productId: 'burger', quantity: 2, unitPrice: 100, notes: 'Sin salsas' },
    ]);
  }
});

test('modal retains every original variant and adds extras without merging noted lines', async () => {
  let operation;
  const mutation = declaration('_updateExistingOrder', mutationContext({
    modalOrder: order(), modalNotes: 'Mesa', modalOrderStatus: 'OPEN',
    modalExtraItems: [{ productId: 'burger', price: 100, quantity: 1 }],
    sendQueuedOperation: async (value) => { operation = value; return order(); },
  }));
  await mutation.mutationFn();
  assert.equal(operation.expectedRevision, 4);
  assert.deepEqual(operation.items, [
    { productId: 'burger', quantity: 1, unitPrice: 100, notes: 'Sin cebolla' },
    { productId: 'burger', quantity: 2, unitPrice: 100, notes: 'Sin salsas' },
    { productId: 'burger', quantity: 1, unitPrice: 100, notes: undefined },
  ]);
});

test('sync refuses an existing-order update without expectedRevision, including legacy outbox', async () => {
  let body;
  const send = declaration('sendQueuedOperation', {
    ...workspaceHelpers, user: { sub: 'waiter-1' }, currentCash: { data: { id: 'cash-1' } },
    tableAccessRef: { current: { ready: true, actorId: 'waiter-1',
      tables: [{ id: 'table-1', isActive: true, status: 'OCCUPIED' }], orders: [] } },
    useCallback: (callback) => callback,
    apiFetch: async (_url, init) => { body = JSON.parse(init.body); },
  });
  await assert.rejects(async () => send({ orderId: 'order-1', items: [] }));
  assert.equal(body, undefined);
  await send({ id: 'mutation-1', orderId: 'order-1', expectedRevision: 0,
    actorId: 'waiter-1', cashSessionId: 'cash-1', tableId: 'table-1',
    workspace: workspaceHelpers.waiterWorkspaceKey('waiter-1', 'cash-1', 'table-1'),
    items: [{ productId: 'burger', quantity: 1, unitPrice: 100, notes: 'Sin cebolla',
      modifiersSnapshot: [{ price: -100 }], totalPrice: -100 }] });
  assert.equal(body.expectedRevision, 0);
  assert.deepEqual(body.items[0], { productId: 'burger', quantity: 1, unitPrice: 100, notes: 'Sin cebolla' });
});

test('dirty detection distinguishes variants and changed item notes before serving', () => {
  const saved = order();
  const context = { selectedOrder: saved, notes: 'Mesa', cart: hydrate(saved).Cart };
  assert.equal(declaration('selectedOrderHasChanges', context), false);
  context.cart[1].notes = 'Otra nota';
  assert.equal(declaration('selectedOrderHasChanges', context), true);
});

test('duplicate unnoted variants are never incremented together or collapsed in the modal', async () => {
  const saved = { ...order(), items: [line(null), line(null, 2)] };
  const add = declaration('addCartItem', { toast: { error: assert.fail } });
  assert.deepEqual(add(hydrate(saved).Cart, product, 'stock').map((item) => item.quantity), [2, 2]);
  let operation;
  await declaration('_updateExistingOrder', mutationContext({ modalOrder: saved,
    modalNotes: '', modalOrderStatus: 'OPEN',
    modalExtraItems: [{ productId: 'burger', quantity: 1, price: 100 }],
    sendQueuedOperation: async (value) => { operation = value; return saved; },
  })).mutationFn();
  assert.deepEqual(operation.items.map((item) => item.quantity), [1, 2, 1]);
});

test('old drafts without item notes remain saveable and missing revisions fail closed before queuing', async () => {
  const cart = [{ productId: 'burger', quantity: 1, price: 100 }];
  let operation;
  const context = mutationContext({ cart, isOnline: false,
    queueWaiterOperation: (value) => { operation = value; } });
  await declaration('saveOrder', context).mutationFn();
  assert.equal(operation.items[0].notes, undefined);
  for (const revision of [null, undefined, -1, NaN]) {
    operation = undefined;
    await assert.rejects(declaration('saveOrder', { ...context, hydratedOrderRevision: revision }).mutationFn());
    assert.equal(operation, undefined);
  }
});

test('existing SERVIDA eligibility returns after backend reopens an unserved owned order', () => {
  const context = { user: { sub: 'waiter-1' }, selectedTableId: 'table-1',
    selectedTable: { id: 'table-1' },
    selectedOrder: { ...order(), type: 'DINE_IN', assignedWaiterId: 'waiter-1', servedAt: null },
  };
  assert.equal(declaration('canServeSelectedOrder', context), true);
  context.selectedOrder.servedAt = '2026-11-04T12:00:00Z';
  assert.equal(declaration('canServeSelectedOrder', context), false);
  context.selectedOrder.servedAt = null;
  context.selectedOrder.status = 'SERVED';
  assert.equal(declaration('canServeSelectedOrder', context), false);
});

test('waiter uses a successful authenticated cash read as reachability evidence on a local-only network', () => {
  const connected = (browserOnline, currentCash) => declaration('isOnline', { browserOnline, currentCash });
  assert.equal(connected(false, { isSuccess: true, isFetchedAfterMount: true }), true);
  assert.equal(connected(false, { isSuccess: true, isFetchedAfterMount: false }), false);
  assert.equal(connected(false, { isSuccess: false, isFetchedAfterMount: true }), false);
  assert.equal(connected(true, { isSuccess: false, isFetchedAfterMount: false }), true);
});

test('waiter-scoped reads and manual durable mutations are not paused solely by the browser network hint', () => {
  for (const name of ['tables', 'activeOrders', 'waiterAlerts', 'products', 'currentCash']) {
    assert.match(declarations.get(name), /networkMode: 'always'/, name);
  }
  for (const name of ['saveOrder', '_updateExistingOrder']) {
    assert.match(declarations.get(name), /networkMode: 'always'/, name);
  }
});

test('reachable server permits real save; transport failure queues exactly once and authorization failure never queues', async () => {
  class ApiError extends Error {
    constructor(status) { super('QA simulated response'); this.status = status; }
  }
  const cart = hydrate().Cart;
  let sent = 0;
  const queued = [];
  const context = mutationContext({ cart, isOnline: true, ApiError,
    queueWaiterOperation: operation => queued.push(operation),
    sendQueuedOperation: async () => { sent++; return order(); },
  });
  const online = await declaration('saveOrder', context).mutationFn();
  assert.equal(online.queued, false);
  assert.equal(sent, 1);
  assert.equal(queued.length, 0);
  const disconnected = await declaration('saveOrder', { ...context,
    sendQueuedOperation: async () => { throw new ApiError(0); },
  }).mutationFn();
  assert.equal(disconnected.queued, true);
  assert.equal(queued.length, 1);
  assert.equal(queued[0].actorId, 'waiter-1');
  assert.equal(queued[0].cashSessionId, 'cash-1');
  assert.equal(queued[0].expectedRevision, 4);
  assert.equal(queued[0].id, 'mutation-1');
  for (const status of [401, 403, 409, 503]) {
    await assert.rejects(declaration('saveOrder', { ...context,
      sendQueuedOperation: async () => { throw new ApiError(status); },
    }).mutationFn(), error => error.status === status);
  }
  assert.equal(queued.length, 1);
});
