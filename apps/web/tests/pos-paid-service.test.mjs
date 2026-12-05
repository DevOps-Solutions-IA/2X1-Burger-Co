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
  '@/components/ui/input': { Input: 'input' },
  '@/components/ui/empty-state': { EmptyState: () => null }, '@/components/ui/skeleton': { Skeleton: () => null },
  '@/components/ui/section-header': { SectionHeader: ({ title, description, actions }) => React.createElement('div', null, title, description, actions) },
  '@/lib/format': { formatDateTime: value => value }, '@/lib/money-format': { formatMoney: value => `COP ${value}` },
  '@/lib/order-display': { getOperationalOrderDisplayCode: () => 'Comanda' },
  './pos.helpers': { getOrderTypeVisual: type => ({ label: type, pillClass: '' }), orderStatusLabels: { OPEN: 'Abierta' } },
  './pos-order-presentation': load('features/pos/pos-order-presentation.ts'),
  './PosCustomerNotificationButton': { PosCustomerNotificationButton: () => null },
});

test('POS searches the original number, customer and table across active and paid unserved contexts', () => {
  const order = { ...paid('open'), type: 'DELIVERY', status: 'OPEN', subtotal: '35000', customerName: 'Andrés Pérez',
    createdBy: { fullName: 'Cajera Ana' } };
  const detail = { ...paid('paid'), customerName: 'María', createdBy: { fullName: 'Luis' } };
  for (const search of ['andres', 'CMD-open', 'perez']) {
    const tree = PosActiveOrdersPanel({ orders: [order], pendingOrderDetails: [detail], search,
      isLoading: false, activeOrderId: null, onSelectOrder() {} });
    const cards = nodes(tree, node => node.type === 'button');
    assert.equal(cards.length, 1);
    assert.match(text(cards[0]), /Cliente: Andrés Pérez/);
    assert.match(text(cards[0]), /Responsable: Cajera Ana/);
  }
  const tree = PosActiveOrdersPanel({ orders: [order], pendingOrderDetails: [detail], search: 'maria',
    isLoading: false, activeOrderId: null, onSelectOrder() {}, onSelectPaidOrder() {} });
  const cards = nodes(tree, node => node.type === 'button');
  assert.equal(cards.length, 1);
  assert.match(text(cards[0]), /Cliente: María/);
  assert.match(text(cards[0]), /Responsable: Luis/);
});

test('paid context validates unserved status, distinct identity and revision without retaining extra private fields', () => {
  const { parsePosPendingServiceOrders } = load('features/pos/pos-pending-service.ts');
  const valid = { ...paid('one'), openedAt: '2026-11-05T00:00:00Z', customerName: 'Cliente',
    waiterNameSnapshot: null, assignedWaiter: null, createdBy: { fullName: 'Responsable', passwordHash: 'not-allowed' },
    customerPhone: 'not-allowed' };
  const [result] = parsePosPendingServiceOrders([valid]);
  assert.equal(result.customerName, 'Cliente');
  assert.equal(result.customerPhone, undefined);
  assert.equal(result.createdBy.passwordHash, undefined);
  assert.throws(() => parsePosPendingServiceOrders([valid, valid]));
  for (const change of [{ status: 'SERVED' }, { servedAt: '2026-11-05T01:00:00Z' }, { revision: -1 }]) {
    assert.throws(() => parsePosPendingServiceOrders([{ ...valid, ...change }]));
  }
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
  assert.doesNotMatch(text(buttons[0]), /CMD-one/);
  assert.equal(buttons[0].props['data-testid'], 'order-card-cmd-one');
  assert.match(text(buttons[0]), /COUNTER/);
  assert.match(text(buttons[0]), /2026-11-05T00:00:00Z/);
  assert.doesNotMatch(text(tree), /COP undefined|COP 0|Pagadas pendientes de servir/);
  buttons[0].props.onClick();
  assert.equal(selected, 'one');
});

test('editable tickets show the existing type chip instead of a redundant identifier', () => {
  for (const type of ['COUNTER', 'TAKEAWAY', 'DINE_IN', 'DELIVERY']) {
    const order = { ...paid('open'), type, status: 'OPEN', subtotal: '35000', customerName: null };
    let selected;
    const tree = PosActiveOrdersPanel({ orders: [order], isLoading: false, activeOrderId: null,
      onSelectOrder: value => { selected = value; } });
    const card = nodes(tree, node => node.type === 'button')[0];
    assert.doesNotMatch(text(card), /Comanda|CMD-open/);
    assert.equal(nodes(card, node => node.type === 'span' && node.props.children === type).length, 1);
    card.props.onClick();
    assert.equal(selected, order);
  }
});

test('paid cards remain distinguishable by existing products and time without reintroducing their number', () => {
  const tree = PosActiveOrdersPanel({ orders: [], pendingServiceOrders: [paid('one', {
    items: [{ id: 'line-one', productId: 'product-one', quantity: 2,
      product: { name: 'COMBO 2X1', code: 'HAMB-2X1' }, notes: null, modifiersSnapshot: null }],
  })], isLoading: false, activeOrderId: null, onSelectOrder() {}, onSelectPaidOrder() {} });
  const card = nodes(tree, node => node.type === 'button')[0];
  assert.match(text(card), /2 × COMBO 2X1/);
  assert.match(text(card), /2026-11-05T00:00:00Z/);
  assert.doesNotMatch(text(card), /CMD-one/);
});

test('operational status is a non-interactive red/green indicator independent of payment', () => {
  const { PosOrderMetadataPanel } = load('features/pos/PosOrderMetadataPanel.tsx', {
    '@/components/ui/field': { Field: 'label' }, '@/components/ui/select': { Select: 'select' },
    '@/components/ui/textarea': { Textarea: 'textarea' },
    './pos.helpers': { quickOrderNotes: [], toggleNoteSnippet: value => value },
  });
  for (const [orderStatus, isServed, label, color] of [
    ['OPEN', false, 'Abierta', 'red'], ['PAID', false, 'Abierta', 'red'],
    ['PAID', true, 'Servida', 'emerald'], ['SERVED', undefined, 'Servida', 'emerald'],
  ]) {
    const tree = PosOrderMetadataPanel({ orderType: 'COUNTER', orderStatus, isServed,
      selectedTableId: '', availableTables: [], orderNotes: '', deliverySlot: null });
    const indicators = nodes(tree, node => node.props['data-testid'] === 'pos-operational-status');
    assert.equal(indicators.length, 1);
    const indicator = indicators[0];
    assert.equal(indicator.type, 'div');
    assert.equal(indicator.props.role, 'status');
    assert.equal(indicator.props.onClick, undefined);
    assert.match(indicator.props.className, new RegExp(`bg-${color}-`));
    assert.match(text(indicator), new RegExp(label));
    assert.doesNotMatch(renderToStaticMarkup(tree), /Usa SERVIDA|<option value="SERVED"/);
  }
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

test('POS cannot select a reserved table for a new order or by retaining a stale selection', () => {
  const page = readFileSync(path.join(root, 'app/(app)/pos/page.tsx'), 'utf8');
  const source = ts.createSourceFile('page.tsx', page, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let expression;
  const visit = node => {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'availableTables') expression = node.initializer.getText(source);
    ts.forEachChild(node, visit);
  };
  visit(source);
  const compiled = ts.transpileModule(`return (${expression});`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const evaluate = new Function('useMemo', 'tables', 'selectedTableId', 'activeOrderId', 'activeOrders', compiled);
  const data = [{ id: 'reserved', label: 'Mesa 1', status: 'RESERVED', isActive: true },
    { id: 'free', label: 'Mesa 2', status: 'FREE', isActive: true }];
  assert.deepEqual(evaluate(fn => fn(), { data }, 'reserved', null, { data: [] }).map(table => table.id), ['free']);
  assert.deepEqual(evaluate(fn => fn(), { data }, 'reserved', 'order-1', {
    data: [{ id: 'order-1', tableId: 'reserved', status: 'OPEN' }],
  }).map(table => table.id), ['reserved', 'free']);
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
    './PosCustomerNotificationButton': { PosCustomerNotificationButton: () => null },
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

 test('paid counter detail uses a human-readable heading without exposing the consecutive', () => {
  for (const type of ['COUNTER', 'TAKEAWAY']) {
    const view = paidDetails({ data: paid('one', { type, number: 'MOSTRADOR-066' }) });
    assert.match(view.html, /<h2[^>]*>Mostrador<\/h2>/);
    assert.doesNotMatch(view.html, /MOSTRADOR-066/);
    assert.equal(view.actions[0].orderId, 'one');
  }
});

test('selected order notice is adjacent to only the selected card and never nested inside its selection button', () => {
  const a={...paid('one'),type:'TAKEAWAY',status:'OPEN'};
  const b={...paid('two'),type:'DELIVERY',status:'OPEN'};
  const tree=PosActiveOrdersPanel({orders:[a,b],isLoading:false,activeOrderId:'one',onSelectOrder(){},notificationAction:React.createElement('button',{'data-testid':'notice'},'Avisar')});
  const slots=nodes(tree,n=>n.props?.['data-testid']==='pos-selected-order-notice');
  assert.equal(slots.length,1);
  assert.equal(nodes(slots[0],n=>n.props?.['data-testid']==='notice').length,1);
  const cards=nodes(tree,n=>String(n.props?.['data-testid']??'').startsWith('order-card-'));
  assert.equal(cards.length,2);
  assert.equal(cards.flatMap(c=>nodes(c,n=>n.props?.['data-testid']==='notice')).length,0);
});
