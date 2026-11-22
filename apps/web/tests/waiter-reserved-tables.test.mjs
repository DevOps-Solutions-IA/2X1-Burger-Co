import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const helpers = {};
new Function('exports', ts.transpileModule(readFileSync(new URL('../src/features/waiter/waiter-workspace-state.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText)(helpers);
const table = { id: 'table', isActive: true, status: 'RESERVED' };
const order = { id: 'order', tableId: 'table', type: 'DINE_IN', status: 'OPEN', assignedWaiterId: 'waiter', createdById: 'waiter' };

test('reserved tables are never assignable, while normal active tables remain assignable', () => {
  assert.equal(typeof helpers.isWaiterTableAssignable, 'function');
  for (const status of ['RESERVED', 'OUT_OF_SERVICE']) assert.equal(helpers.isWaiterTableAssignable({ ...table, status }), false);
  for (const status of ['FREE', 'OCCUPIED', 'PAYMENT_PENDING']) assert.equal(helpers.isWaiterTableAssignable({ ...table, status }), true);
  assert.equal(helpers.isWaiterTableAssignable({ ...table, status: 'FREE', isActive: false }), false);
});

test('reserved access preserves only a known owned active dine-in order, never a new allocation', () => {
  assert.equal(typeof helpers.canAccessWaiterTable, 'function');
  assert.equal(helpers.canAccessWaiterTable(table, [order], 'waiter', order.id), true);
  assert.equal(helpers.canAccessWaiterTable(table, [order], 'waiter', null), false);
  assert.equal(helpers.canAccessWaiterTable(table, [], 'waiter'), false);
  for (const changed of [{ assignedWaiterId: 'other' }, { type: 'COUNTER' }, { tableId: 'other' }, { status: 'CANCELLED' }]) {
    assert.equal(helpers.canAccessWaiterTable(table, [{ ...order, ...changed }], 'waiter', order.id), false);
  }
  assert.equal(helpers.canAccessWaiterTable(table, [order], 'waiter', 'different-order'), false);
  assert.equal(helpers.canAccessWaiterTable(undefined, [order], 'waiter'), false);
});

test('the send guard rejects new reserved operations before network/outbox work but preserves existing ones', () => {
  assert.equal(typeof helpers.assertWaiterTableAccess, 'function');
  const context = { tables: [table], orders: [order], actorId: 'waiter', ready: true };
  assert.throws(() => helpers.assertWaiterTableAccess(context, table.id, null), /reservada|disponible/i);
  assert.doesNotThrow(() => helpers.assertWaiterTableAccess(context, table.id, order.id));
  assert.throws(() => helpers.assertWaiterTableAccess({ ...context, ready: false }, table.id, order.id), /sincron/i);
  assert.doesNotThrow(() => helpers.assertWaiterTableAccess({ ...context, tables: [{ ...table, status: 'FREE' }] }, table.id, null));
});

test('queued operations use the latest reservation context and never POST a new reserved order', async () => {
  const pageUrl = new URL('../src/app/(waiter)/waiter/page.client.tsx', import.meta.url);
  const source = ts.createSourceFile(pageUrl.pathname, readFileSync(pageUrl, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let expression;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'sendQueuedOperation') expression = node.initializer.getText(source);
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(expression);
  const tableAccessRef = { current: { ready: true, tables: [{ ...table, status: 'FREE' }], orders: [order], actorId: 'waiter' } };
  let posts = 0;
  const context = { ...helpers, tableAccessRef, useCallback: fn => fn, user: { sub: 'waiter' },
    currentCash: { data: { id: 'cash' } }, apiFetch: async () => { posts++; } };
  const send = new Function(...Object.keys(context), ts.transpileModule(`return (${expression});`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText)(...Object.values(context));
  tableAccessRef.current.tables = [table];
  const operation = { actorId: 'waiter', cashSessionId: 'cash', workspace: helpers.waiterWorkspaceKey('waiter', 'cash', table.id),
    id: 'mutation', tableId: table.id, orderId: null, items: [{ productId: 'fries', quantity: 1 }] };
  await assert.rejects(send(operation), /reservada|disponible/i);
  assert.equal(posts, 0);
  await send({ ...operation, orderId: order.id, expectedRevision: 0 });
  assert.equal(posts, 1);
});
