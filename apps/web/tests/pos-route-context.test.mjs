import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../src/app/(app)/pos/page.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('page.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let effect;
let pending;
function visit(node) {
  if (ts.isCallExpression(node) && node.expression.getText(ast) === 'useEffect' &&
      node.arguments[0]?.getText(ast).includes('appliedRouteContext.current === routeContextKey')) effect = node.arguments[0].getText(ast);
  if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'workspacePending') pending = node.initializer.getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
assert.ok(effect); assert.ok(pending);
function harness(overrides = {}) {
  const calls = [];
  const state = { routeContextKey: 'table:t1', routeContextError: false, orderIdFromUrl: null,
    tableIdFromUrl: 't1', appliedRouteContext: { current: null }, orderSaveState: { current: { order: null, pendingItems: null, busy: false } },
    products: { data: [] }, paymentMethods: { data: [] }, orderFromUrl: { data: undefined },
    tables: { data: [{ id: 't1', isActive: true }, { id: 't2', isActive: true }] }, activeOrders: { data: [] },
    latestDeliveryResolveId: { current: 0 }, cashPaymentMethodId: 'cash',
    createPaymentRow: (...args) => args, buildPriceInput: value => String(value),
    hydrateWorkspaceFromOrder: order => calls.push(['hydrate', order.id]), clearWorkspaceContext: () => calls.push(['clear']), ...overrides };
  for (const name of new Set(effect.match(/\bset[A-Z]\w*(?=\()/g))) state[name] = value => calls.push([name, value]);
  const code = ts.transpileModule(`return (${effect})();`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const run = () => new Function(...Object.keys(state), code)(...Object.values(state));
  return { state, calls, run };
}
test('table route initializes once; background table, order and payment updates never clear the operator draft', () => {
  const h = harness(); h.run(); assert.deepEqual(h.calls.filter(([name]) => name === 'setCart'), [['setCart', []]]);
  assert.deepEqual(h.calls.filter(([name]) => name === 'clear'), [['clear']]);
  h.state.tables = { data: [...h.state.tables.data] }; h.state.activeOrders = { data: [] }; h.state.paymentMethods = { data: [{ id: 'cash' }] };
  h.run(); assert.equal(h.calls.filter(([name]) => name === 'setCart').length, 1);
  h.state.routeContextKey = null; h.run(); h.state.routeContextKey = 'table:t2'; h.state.tableIdFromUrl = 't2'; h.run();
  assert.deepEqual(h.calls.filter(([name]) => name === 'setSelectedTableId'), [['setSelectedTableId','t1'], ['setSelectedTableId','t2']]);
});
test('pending, invalid or busy contexts do not mutate the current cart', () => {
  const h = harness({ tables: { data: undefined } }); h.run(); assert.deepEqual(h.calls, []);
  h.state.tables = { data: [{ id:'t1', isActive:true }] }; h.state.routeContextError = true; h.run(); assert.deepEqual(h.calls, []);
  h.state.routeContextError = false; h.state.orderSaveState.current.busy = true; h.run(); assert.deepEqual(h.calls, []);
  h.state.orderSaveState.current.busy = false; h.run(); assert.equal(h.calls.filter(([name]) => name === 'setCart').length, 1);
  assert.match(pending, /routeContextPending/);
});
test('existing and explicit orders hydrate exactly once, and an order deep link takes precedence over a table', () => {
  const h = harness({ activeOrders: { data: [{ id:'existing', tableId:'t1' }] } }); h.run(); h.run();
  assert.deepEqual(h.calls.filter(([name]) => name === 'hydrate'), [['hydrate','existing']]); assert.equal(h.calls.some(([name]) => name === 'setCart'),false);
  h.state.routeContextKey = 'order:explicit'; h.state.orderIdFromUrl = 'explicit'; h.state.orderFromUrl = { data: { id:'other' } }; h.run();
  assert.deepEqual(h.calls.filter(([name]) => name === 'hydrate'), [['hydrate','existing']]);
  h.state.orderFromUrl = { data: { id:'explicit' } }; h.run(); h.run();
  assert.deepEqual(h.calls.filter(([name]) => name === 'hydrate'), [['hydrate','existing'],['hydrate','explicit']]);
});
