import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const file = new URL('../src/app/(waiter)/waiter/page.client.tsx', import.meta.url);
const source = readFileSync(file, 'utf8');
const ast = ts.createSourceFile(file.pathname, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const effects = [];
function visit(node) {
  if (ts.isCallExpression(node) && node.expression.getText(ast) === 'useEffect') effects.push(node.arguments[0].getText(ast));
  ts.forEachChild(node, visit);
}
visit(ast);
const helpers = {};
Function('exports', ts.transpileModule(readFileSync(new URL('../src/features/waiter/waiter-workspace-state.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText)(helpers);
function effect(marker, context) {
  const text = effects.find(text => text.includes(marker));
  assert.ok(text, marker);
  const js = ts.transpileModule(`return (${text});`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return Function(...Object.keys(context), js)(...Object.values(context))();
}
function context(overrides = {}) {
  const values = { Cart: [{ productId: 'previous-table', quantity: 9 }], Notes: 'Previous table' };
  const ctx = { user: { sub: 'waiter' }, selectedTableId: 'new-table', selectedOrder: null,
    hydratedOrderId: null, hydratedOrderRevision: null, draftHydratedTableId: 'old-workspace',
    workspaceKey: 'new-workspace', workspaceReady: true, currentCash: { data: { id: 'cash' } },
    readWaiterDraft: () => null, toEditableOrderStatus: value => value, ...overrides };
  for (const name of ['Cart', 'CustomerName', 'CustomerPhone', 'Notes', 'OrderStatus',
    'HydratedOrderId', 'HydratedOrderRevision', 'DraftHydratedTableId']) ctx[`set${name}`] = value => { values[name] = value; };
  return { ctx, values };
}

test('entering another empty table clears every field left by the previous workspace', () => {
  const { ctx, values } = context();
  effect('selectedOrder.items.map', ctx);
  assert.deepEqual(values.Cart, []);
  assert.equal(values.Notes, '');
  assert.equal(values.CustomerName, '');
  assert.equal(values.CustomerPhone, '');
  assert.equal(values.OrderStatus, 'OPEN');
  assert.equal(values.HydratedOrderId, null);
  assert.equal(values.HydratedOrderRevision, null);
  assert.equal(values.DraftHydratedTableId, 'new-workspace');
});

test('a selection change cannot persist the previous table cart before hydration', () => {
  let writes = 0;
  effect('writeWaiterDraft(user.sub', { selectedTableId: 'new-table', selectedOrder: null,
    draftHydratedTableId: 'old-workspace', workspaceKey: 'new-workspace', composerWorkspaceReady: false,
    viewMode: 'compose', user: { sub: 'waiter' }, hydratedOrderId: null, hydratedOrderRevision: null,
    cart: [{ productId: 'previous-table', quantity: 9 }], notes: 'Previous table',
    customerName: '', customerPhone: '', orderStatus: 'OPEN', currentCash: { data: { id: 'cash' } },
    writeWaiterDraft: () => writes++,
  });
  assert.equal(writes, 0);
});

test('a same-workspace refetch does not discard an unsaved edit', () => {
  const { ctx, values } = context({ draftHydratedTableId: 'new-workspace' });
  effect('selectedOrder.items.map', ctx);
  assert.deepEqual(values.Cart, [{ productId: 'previous-table', quantity: 9 }]);
  assert.equal(values.Notes, 'Previous table');
});

test('unresolved server context must not overwrite an existing local workspace', () => {
  const { ctx, values } = context({ workspaceReady: false });
  effect('selectedOrder.items.map', ctx);
  assert.equal(values.Notes, 'Previous table');
});

test('draft namespace isolates actor, cash session and table without delimiter collisions', () => {
  const key = helpers.waiterWorkspaceKey;
  const values = [key('a', 'b', 'c'), key('x', 'b', 'c'), key('a', 'x', 'c'), key('a', 'b', 'x'),
    key('a:b', 'c', 'd'), key('a', 'b:c', 'd'), key('a', null, 'c'), key('a', 'null', 'c')];
  assert.equal(new Set(values).size, values.length);
});

test('only a fresh versioned draft for the exact workspace/order/revision may hydrate', () => {
  const now = Date.parse('2026-11-04T12:00:00Z');
  const data = { cart: [{ productId: 'burger', name: 'Burger', code: 'B', categoryName: 'Food',
    kind: 'PREPARED', price: 35000, quantity: 1, stock: 0, notes: 'Sin cebolla' }],
  customerName: '', customerPhone: '', notes: 'Table', orderStatus: 'OPEN', updatedAt: new Date(now).toISOString() };
  const envelope = { version: 2, workspace: 'workspace', orderId: 'order', revision: 3, data };
  const read = value => helpers.readCompatibleWaiterDraft(value, 'workspace', 'order', 3, now, 86400000);
  assert.deepEqual(read(envelope), data);
  for (const value of [data, null, [], { ...envelope, version: 1 }, { ...envelope, workspace: 'other' },
    { ...envelope, orderId: null }, { ...envelope, revision: 4 },
    { ...envelope, data: { ...data, updatedAt: new Date(now - 86400001).toISOString() } },
    { ...envelope, data: { ...data, updatedAt: new Date(now + 1).toISOString() } },
    { ...envelope, data: { ...data, updatedAt: 'invalid' } },
    { ...envelope, data: { ...data, cart: [{ ...data.cart[0], quantity: -1 }] } },
    { ...envelope, data: { ...data, cart: [{ ...data.cart[0], price: NaN }] } },
    { ...envelope, data: { ...data, orderStatus: 'PAID' } }]) assert.equal(read(value), null);
  assert.deepEqual(envelope.data, data, 'rejection does not mutate/delete stored evidence');
});

test('queued operations require the same actor, cash session and table workspace', () => {
  const operation = { actorId: 'a', cashSessionId: 'c1', tableId: 't', workspace: helpers.waiterWorkspaceKey('a', 'c1', 't') };
  assert.doesNotThrow(() => helpers.assertWaiterOperationContext(operation, 'a', 'c1'));
  for (const [value, actor, cash] of [[operation, 'a', 'c2'], [operation, 'b', 'c1'],
    [{ ...operation, workspace: 'other' }, 'a', 'c1'], [{ tableId: 't' }, 'a', 'c1'], [operation, 'a', null]]) {
    assert.throws(() => helpers.assertWaiterOperationContext(value, actor, cash));
  }
});

test('conflicting drafts are copied and verified before removal; quota failure preserves originals', () => {
  const session = new Map([['draft', { revision: 1, data: { notes: 'Unsaved' } }]]);
  const local = new Map([['draft', { revision: 2, data: { notes: 'Other tab' } }]]);
  const port = { readSession: key => session.get(key) ?? null, read: key => local.get(key) ?? null,
    writeSession: (key, data) => session.set(key, structuredClone(data)), write: (key, data) => local.set(key, structuredClone(data)),
    removeSession: key => session.delete(key), remove: key => local.delete(key) };
  const before = structuredClone([...session, ...local]);
  assert.equal(helpers.quarantineWaiterDraft(port, 'draft', 'archive'), true);
  assert.deepEqual([session.get('archive'), local.get('archive')], before.map(([, data]) => data));
  assert.equal(session.has('draft') || local.has('draft'), false);
  session.set('draft', before[0][1]); local.set('draft', before[1][1]);
  assert.equal(helpers.quarantineWaiterDraft({ ...port, write() {} }, 'draft', 'quota-failed'), false);
  assert.deepEqual(session.get('draft'), before[0][1]);
  assert.deepEqual(local.get('draft'), before[1][1]);
});

test('an acknowledgement cannot clear a draft edited after the submitted snapshot', () => {
  const draft = { customerName: '', customerPhone: '', notes: 'Table', orderStatus: 'OPEN',
    cart: [{ productId: 'p', quantity: 2, price: 35000, notes: 'Sin cebolla' }] };
  const operation = { customerName: '', customerPhone: '', notes: 'Table', orderStatus: 'OPEN',
    items: [{ productId: 'p', quantity: 2, unitPrice: 35000, notes: 'Sin cebolla' }] };
  assert.equal(helpers.waiterDraftMatchesOperation(draft, operation), true);
  assert.equal(helpers.waiterDraftMatchesOperation({ ...draft, notes: 'New edit' }, operation), false);
  assert.equal(helpers.waiterDraftMatchesOperation({ ...draft, cart: [{ ...draft.cart[0], quantity: 3 }] }, operation), false);
});

test('a delayed save may close only the unchanged workspace that submitted it', () => {
  const data = { customerName: '', customerPhone: '', notes: 'A', orderStatus: 'OPEN',
    cart: [{ productId: 'p', quantity: 1, price: 100 }] };
  const operation = { workspace: 'A', customerName: '', customerPhone: '', notes: 'A', orderStatus: 'OPEN',
    items: [{ productId: 'p', quantity: 1, unitPrice: 100 }] };
  assert.equal(helpers.shouldCloseWaiterWorkspace({ workspace: 'A', viewMode: 'compose', data }, operation), true);
  assert.equal(helpers.shouldCloseWaiterWorkspace({ workspace: 'B', viewMode: 'compose', data }, operation), false);
  assert.equal(helpers.shouldCloseWaiterWorkspace({ workspace: 'A', viewMode: 'home', data }, operation), false);
  assert.equal(helpers.shouldCloseWaiterWorkspace({ workspace: 'A', viewMode: 'compose', data: { ...data, notes: 'New edit' } }, operation), false);
});
