import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const root = path.resolve(import.meta.dirname, '../src');
function load(relative, mocks = {}) {
  const filename = path.join(root, relative);
  const source = ts.transpileModule(readFileSync(filename, 'utf8'), {
    fileName: filename, compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const module = { exports: {} };
  vm.runInThisContext(`(function(require,module,exports){${source}\n})`, { filename })(
    name => mocks[name] ?? require(name), module, module.exports,
  );
  return module.exports;
}
const text = node => typeof node === 'string' ? node : React.Children.toArray(node?.props?.children).map(text).join(' ');
const nodes = (node, predicate) => !node || typeof node !== 'object' ? [] : [
  ...(predicate(node) ? [node] : []), ...React.Children.toArray(node.props?.children).flatMap(child => nodes(child, predicate)),
];
const paid = (id, extra = {}) => ({
  id, number: `CMD-${id}`, type: 'COUNTER', status: 'PAID', revision: 7, servedAt: null,
  updatedAt: '2026-11-05T00:00:00Z', table: null, items: [], ...extra,
});
const { PosActiveOrdersPanel } = load('features/pos/PosActiveOrdersPanel.tsx', {
  '@/components/ui/badge': { Badge: 'span' }, '@/components/ui/card': { Card: 'section' },
  '@/components/ui/empty-state': { EmptyState: () => null }, '@/components/ui/skeleton': { Skeleton: () => null },
  '@/lib/format': { formatDateTime: value => value }, '@/lib/money-format': { formatMoney: value => `COP ${value}` },
  '@/lib/order-display': { getOperationalOrderDisplayCode: () => 'Comanda' },
  './pos.helpers': { getOrderTypeVisual: type => ({ label: type, pillClass: '' }), orderStatusLabels: { OPEN: 'Abierta' } },
});

test('paid tickets are selected from the existing list without hydrating the editable cart or inventing prices', () => {
  let selected;
  const tree = PosActiveOrdersPanel({ orders: [], pendingServiceOrders: [paid('one')],
    isLoading: false, activeOrderId: null, onSelectOrder: () => assert.fail('paid ticket entered cart'),
    onSelectPaidOrder: id => { selected = id; },
  });
  const buttons = nodes(tree, node => node.type === 'button');
  assert.equal(buttons.length, 1);
  assert.match(text(buttons[0]), /Pagada/);
  assert.match(text(buttons[0]), /CMD-one/);
  assert.doesNotMatch(text(tree), /COP undefined|COP 0|Pagadas pendientes de servir/);
  buttons[0].props.onClick();
  assert.equal(selected, 'one');
});

test('pending-service list never duplicates an editable order or includes served/cancelled tickets', () => {
  const open = { ...paid('open'), status: 'OPEN', subtotal: '35000', customerName: null };
  const tree = PosActiveOrdersPanel({ orders: [open], pendingServiceOrders: [
    paid('open'), paid('one'), paid('one'), paid('served', { servedAt: '2026-11-05T00:00:00Z' }),
    paid('cancelled', { status: 'CANCELLED' }),
  ], isLoading: false, activeOrderId: null, onSelectOrder() {}, onSelectPaidOrder() {} });
  assert.equal(nodes(tree, node => node.type === 'button').length, 2);
  assert.match(renderToStaticMarkup(tree), /COP 35000/);
});

test('service queue failures remain visible in the existing orders surface, never a second paid panel', () => {
  const tree = PosActiveOrdersPanel({ orders: [], pendingServiceOrders: [], serviceQueueUnavailable: true,
    isLoading: false, activeOrderId: null, onSelectOrder() {}, onSelectPaidOrder() {} });
  assert.equal(nodes(tree, node => node.props?.role === 'alert').length, 1);
  assert.doesNotMatch(text(tree), /Pagadas pendientes de servir/);
});

test('POS routes paid deep links to read-only selection before any editable hydration', () => {
  const page = readFileSync(path.join(root, 'app/(app)/pos/page.tsx'), 'utf8');
  assert.doesNotMatch(page, /PaidPendingServicePanel/);
  const hydrate = page.slice(page.indexOf('const hydrateWorkspaceFromOrder'), page.indexOf('const addToCart'));
  assert.match(hydrate, /order.status === 'PAID'[\s\S]*setSelectedPaidOrderId\(order.id\)[\s\S]*return;/);
  assert.ok(hydrate.indexOf("order.status === 'PAID'") < hydrate.indexOf('setActiveOrderId(order.id)'));
  assert.doesNotMatch(hydrate, /order.status === 'PAID'.*\? 'PAYMENT_PENDING'/);
});

function paidDetails({ data = paid('one', { subtotal: '68000', notes: 'Sin cebolla' }),
  user = { sub: 'cashier-one', roles: ['cashier'], permissions: ['orders.read'] }, loading = false,
  error = false, fetching = false, age = 0 } = {}) {
  let options;
  const actions = [];
  const { PosPaidOrderDetails } = load('features/pos/PosPaidOrderDetails.tsx', {
    react: { useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}], useEffect() {} },
    '@tanstack/react-query': { useQuery: value => {
      options = value;
      return { data, isError: error, isFetching: fetching, dataUpdatedAt: Date.now() - age, refetch() {} };
    } },
    '@/features/auth/auth-provider': { useAuth: () => ({ user, loading }) },
    '@/features/kitchen/kitchen-queue': { canViewKitchenTv: value => Boolean(value?.permissions.includes('orders.read') &&
      value.roles.some(role => ['admin', 'cashier', 'supervisor'].includes(role))), kitchenTypeLabels: { COUNTER: 'Mostrador', TAKEAWAY: 'Para llevar', DINE_IN: 'Mesa', DELIVERY: 'Domicilio' } },
    '@/features/kitchen/ServeOrderButton': { ServeOrderButton: props => {
      actions.push(props); return React.createElement('button', { disabled: props.disabled }, 'SERVIDA');
    } },
    '@/components/ui/card': { Card: ({ children, ...props }) => React.createElement('section', props, children) },
    '@/components/ui/button': { Button: ({ variant, size, ...props }) => React.createElement('button', props) },
    '@/lib/api': { apiFetch: async () => data }, '@/lib/money-format': { formatMoney: value => `COP ${value}` },
  });
  const html = renderToStaticMarkup(React.createElement(PosPaidOrderDetails, { orderId: 'one', onClose() {} }));
  return { html, options, actions };
}

test('selected paid details are read-only and keep the exact server revision for all four fulfillment types', () => {
  for (const type of ['COUNTER', 'TAKEAWAY', 'DELIVERY', 'DINE_IN']) {
    const view = paidDetails({ data: paid('one', { type, subtotal: '68000', notes: 'Sin cebolla' }) });
    assert.match(view.html, /Pagada|Solo lectura/);
    assert.match(view.html, /COP 68000/);
    assert.doesNotMatch(view.html, /<input|Cobrar|Actualizar comanda|Guardar comanda/);
    assert.deepEqual(view.options.queryKey, ['orders', 'one', 'paid-service', 'cashier-one']);
    assert.equal(view.actions.length, 1);
    assert.equal(view.actions[0].orderId, 'one');
    assert.equal(view.actions[0].expectedRevision, 7);
    assert.equal(view.actions[0].disabled, false);
  }
});

test('selected paid service action fails closed on stale/fetching/error/revoked sessions', () => {
  for (const options of [{ age: 15000 }, { fetching: true }]) {
    assert.equal(paidDetails(options).actions[0].disabled, true);
  }
  for (const options of [{ error: true }, { user: null }, { loading: true },
    { user: { sub: 'readonly', permissions: [], roles: ['cashier'] } }]) {
    const view = paidDetails(options);
    assert.equal(view.actions.length, 0);
    assert.match(view.html, /role="alert"/);
    assert.doesNotMatch(view.html, /COP 68000|Sin cebolla/);
  }
  assert.equal(paidDetails({ user: null }).options.enabled, false);
});

test('served paid details stay visible but can never serve again', () => {
  const view = paidDetails({ data: paid('one', { subtotal: 35000, notes: null, servedAt: '2026-11-05T00:00:00Z' }) });
  assert.match(view.html, /Servida/);
  assert.equal(view.actions.length, 0);
});

test('read-only loader validates paid status, identity, revision and financial response before authorizing service', async () => {
  const valid = { subtotal: '68000', notes: null };
  assert.equal((await paidDetails({ data: paid('one', valid) }).options.queryFn({})).subtotal, 68000);
  for (const change of [{ id: 'different' }, { status: 'OPEN' }, { status: 'CANCELLED' },
    { revision: undefined }, { subtotal: 'NaN' }, { subtotal: -1 }]) {
    await assert.rejects(paidDetails({ data: paid('one', { ...valid, ...change }) }).options.queryFn({}));
  }
});
