import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const React = require('react');
const root = path.resolve(import.meta.dirname, '../src/features/delivery');
function load(name, overrides = {}) {
  const filename = path.join(root, name);
  assert.ok(existsSync(filename), `Missing delivery workspace implementation: ${name}`);
  const js = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    fileName: filename,
  }).outputText;
  const module = { exports: {} };
  vm.runInThisContext(`(function(require,module,exports){${js}\n})`, { filename })((dependency) => {
    if (Object.hasOwn(overrides, dependency)) return overrides[dependency];
    if (dependency.startsWith('./')) return load(`${dependency.slice(2)}.ts`, overrides);
    return require(dependency);
  }, module, module.exports);
  return module.exports;
}
const actor = (overrides = {}) => ({ sub: 'rider-test', roles: ['delivery'],
  permissions: ['orders.read', 'delivery.read', 'delivery.update'], ...overrides });
const order = (overrides = {}) => ({ id: 'order/fixture', number: 'TEST-1', type: 'DELIVERY', status: 'SERVED',
  deliveryWorkflowStatus: 'IN_TRANSIT', assignedRiderId: 'rider-test', customerName: 'Cliente de prueba',
  customerPhone: '1234567', deliveryAddressNormalized: 'Direccion de prueba', deliveryReference: 'Referencia de prueba',
  deliveryLatitude: null, deliveryLongitude: null, notes: null, subtotal: '26000', deliveryFee: '4000',
  updatedAt: '2026-11-05T12:00:00Z', deliveryIssues: [],
  items: [{ productId: 'product-test', quantity: '2', unitPrice: '11000', product: { name: 'Producto de prueba', code: 'TEST' } }],
  ...overrides });

test('workspace read requires session, authorized role, delivery.read and orders.read', () => {
  const { canReadDeliveryWorkspace: canRead } = load('delivery-workspace.ts');
  assert.equal(canRead(actor()), true);
  for (const value of [null, actor({ sub: '' }), actor({ roles: ['waiter'] }),
    actor({ permissions: ['delivery.read'] }), actor({ permissions: ['orders.read'] })]) assert.equal(canRead(value), false);
  for (const role of ['admin', 'cashier', 'supervisor']) assert.equal(canRead(actor({ roles: [role] })), true);
});

test('query identity separates actors and authorization changes, not permission ordering', () => {
  const { deliveryWorkspaceKey: key } = load('delivery-workspace.ts');
  assert.deepEqual(key(actor()), key(actor({ permissions: [...actor().permissions].reverse() })));
  assert.notDeepEqual(key(actor()), key(actor({ sub: 'another-rider' })));
  assert.notDeepEqual(key(actor()), key(actor({ permissions: ['orders.read', 'delivery.read'] })));
  assert.notDeepEqual(key(actor()), key(actor({ roles: ['supervisor'] })));
});

test('delivery actions mirror canonical transitions and do not offer premature delivered', () => {
  const { getDeliveryActions: actions } = load('delivery-workspace.ts');
  assert.deepEqual(actions(order(), actor()), ['DELIVERED']);
  assert.deepEqual(actions(order({ deliveryWorkflowStatus: 'ASSIGNED' }), actor()), ['IN_TRANSIT']);
  assert.deepEqual(actions(order({ deliveryWorkflowStatus: 'ASSIGNED', status: 'IN_PREPARATION' }), actor()), []);
  assert.deepEqual(actions(order({ deliveryWorkflowStatus: 'PENDING_ASSIGNMENT', assignedRiderId: null }), actor()), ['ASSIGNED']);
  assert.deepEqual(actions(order({ deliveryWorkflowStatus: null, assignedRiderId: null }), actor()), ['ASSIGNED']);
  assert.deepEqual(actions(order({ deliveryWorkflowStatus: 'ISSUE' }), actor()), ['IN_TRANSIT']);
  for (const value of [order({ assignedRiderId: 'another-rider' }), order({ type: 'DINE_IN' }),
    order({ status: 'CANCELLED' }), order({ deliveryWorkflowStatus: 'DELIVERED' }),
    order({ deliveryWorkflowStatus: 'UNRECOGNIZED' })]) assert.deepEqual(actions(value, actor()), []);
  assert.deepEqual(actions(order(), actor({ permissions: ['orders.read', 'delivery.read'] })), []);
});

test('payment is not delivery and paid dispatch requires valid canonical servedAt', () => {
  const { getDeliveryActions: actions } = load('delivery-workspace.ts');
  assert.deepEqual(actions(order({ status: 'PAID' }), actor()), ['DELIVERED']);
  const paid = order({ status: 'PAID', deliveryWorkflowStatus: 'ASSIGNED', servedAt: '2026-11-05T12:00:00Z' });
  assert.deepEqual(actions(paid, actor()), ['IN_TRANSIT']);
  for (const servedAt of [null, undefined, '', 'not-a-date']) assert.deepEqual(actions({ ...paid, servedAt }, actor()), []);
});

test('payment-pending deliveries can dispatch after canonical kitchen service without changing payment status', () => {
  const { getDeliveryActions: actions } = load('delivery-workspace.ts');
  for (const deliveryWorkflowStatus of ['ASSIGNED', 'ISSUE']) {
    const pending = order({ status: 'PAYMENT_PENDING', deliveryWorkflowStatus, servedAt: '2026-11-05T12:00:00Z' });
    assert.deepEqual(actions(pending, actor()), ['IN_TRANSIT']);
    assert.equal(pending.status, 'PAYMENT_PENDING');
  }
});

test('payment-pending dispatch requires valid servedAt and never makes OPEN ready', () => {
  const { getDeliveryActions: actions } = load('delivery-workspace.ts');
  for (const deliveryWorkflowStatus of ['ASSIGNED', 'ISSUE']) {
    for (const servedAt of [null, undefined, '', 'not-a-date']) {
      assert.deepEqual(actions(order({ status: 'PAYMENT_PENDING', deliveryWorkflowStatus, servedAt }), actor()), []);
    }
    for (const status of ['OPEN', 'IN_PREPARATION', 'CANCELLED']) {
      assert.deepEqual(actions(order({ status, deliveryWorkflowStatus, servedAt: '2026-11-05T12:00:00Z' }), actor()), []);
    }
  }
});

test('privileged operators never get a false self-claim, including mixed delivery roles', () => {
  const { getDeliveryActions: actions } = load('delivery-workspace.ts');
  const pending = order({ assignedRiderId: null, deliveryWorkflowStatus: 'PENDING_ASSIGNMENT' });
  for (const role of ['admin', 'cashier', 'supervisor']) {
    assert.deepEqual(actions(pending, actor({ roles: [role] })), []);
    assert.deepEqual(actions(pending, actor({ roles: [role, 'delivery'] })), []);
  }
  assert.deepEqual(actions(pending, actor()), ['ASSIGNED']);
});

test('all-delivery consultation is restricted to existing privileged operational roles', () => {
  const { canViewAllDeliveryOrders: all } = load('delivery-workspace.ts');
  assert.equal(all(actor()), false);
  assert.equal(all(null), false);
  for (const role of ['admin', 'cashier', 'supervisor']) assert.equal(all(actor({ roles: [role] })), true);
  assert.equal(all(actor({ roles: ['admin'], permissions: [] })), false);
});

test('mixed delivery roles retain the backend rider-only list scope', () => {
  const { canViewAllDeliveryOrders: all } = load('delivery-workspace.ts');
  for (const role of ['admin', 'cashier', 'supervisor']) {
    assert.equal(all(actor({ roles: [role, 'delivery'] })), false);
    assert.equal(all(actor({ roles: ['delivery', role] })), false);
  }
});

test('contact links use actual normalized address and validate phone and coordinates', () => {
  const { deliveryContact: contact } = load('delivery-workspace.ts');
  const value = contact(order());
  assert.equal(value.address, 'Direccion de prueba');
  assert.equal(value.reference, 'Referencia de prueba');
  assert.equal(value.phoneHref, 'tel:1234567');
  assert.match(value.mapHref, /query=Direccion%20de%20prueba/);
  assert.match(contact(order({ deliveryLatitude: '4', deliveryLongitude: '-76' })).mapHref, /query=4%2C-76/);
  assert.equal(contact(order({ customerPhone: 'javascript:alert(1)' })).phoneHref, null);
  assert.equal(contact(order({ customerPhone: '---' })).phoneHref, null);
  assert.equal(contact(order({ deliveryAddressNormalized: null, deliveryReference: null,
    deliveryLatitude: '', deliveryLongitude: ' ' })).mapHref, null);
  assert.equal(contact(order({ deliveryAddressNormalized: null, deliveryReference: null,
    deliveryLatitude: '91', deliveryLongitude: '0' })).mapHref, null);
  assert.equal(contact(order({ deliveryAddressNormalized: null })).address, 'Referencia de prueba');
  assert.equal(contact(order({ deliveryReference: 'Direccion de prueba' })).reference, null);
});

test('freshness fails closed for old, future and missing snapshots', () => {
  const { isDeliverySnapshotFresh: fresh } = load('delivery-workspace.ts');
  const now = 100000;
  assert.equal(fresh(now - 10000, now), true);
  for (const time of [0, now - 45001, now + 1, NaN]) assert.equal(fresh(time, now), false);
});

test('errors are actionable and never display backend details or customer data', () => {
  const { deliveryErrorMessage: message } = load('delivery-workspace.ts');
  for (const status of [0, 401, 403, 409, 500]) {
    const text = message({ status, message: 'PRIVATE_BACKEND_DETAIL' });
    assert.ok(text.length > 10);
    assert.ok(!text.includes('PRIVATE_BACKEND_DETAIL'));
  }
  assert.match(message({ status: 403 }), /permiso/i);
  assert.match(message({ status: 409 }), /actualiz/i);
});

test('only a matching workflow acknowledgement counts as success', () => {
  const { isDeliveryWorkflowAcknowledgement: acknowledged } = load('delivery-workspace.ts');
  assert.equal(acknowledged({ id: 'o', deliveryWorkflowStatus: 'DELIVERED' }, 'o', 'DELIVERED'), true);
  for (const response of [null, {}, { id: 'other', deliveryWorkflowStatus: 'DELIVERED' },
    { id: 'o', deliveryWorkflowStatus: 'IN_TRANSIT' }]) assert.equal(acknowledged(response, 'o', 'DELIVERED'), false);
});

function hooks() {
  let index = 0;
  const states = [];
  const effects = [];
  return { effects, reset() { index = 0; effects.length = 0; }, react: {
    useState(initial) { const slot = index++; if (!(slot in states)) states[slot] = typeof initial === 'function' ? initial() : initial;
      return [states[slot], value => { states[slot] = typeof value === 'function' ? value(states[slot]) : value; }]; },
    useRef(initial) { const slot = index++; states[slot] ??= { current: initial }; return states[slot]; },
    useEffect(effect) { effects.push(effect); },
  } };
}
function elements(node, predicate) {
  if (!node || typeof node !== 'object') return [];
  return [...(predicate(node) ? [node] : []), ...React.Children.toArray(node.props?.children).flatMap(c => elements(c, predicate))];
}
const textOf = node => typeof node === 'string' || typeof node === 'number' ? String(node) :
  React.Children.toArray(node?.props?.children).map(textOf).join(' ');

function cardView(overrides = {}) {
  const h = hooks(), calls = [], props = { order: order(), actor: actor(), disabled: false, pending: false,
    onWorkflow: (id, status) => calls.push({ id, status }), ...overrides };
  const { DeliveryOrderCard } = load('DeliveryOrderCard.tsx', { react: h.react,
    '@/components/ui/button': { Button: 'button' }, '@/components/ui/badge': { Badge: 'span' },
    '@/lib/format': load('../../lib/format.ts'),
    '@/lib/money-format': load('../../lib/money-format.ts'),
  });
  const render = () => { h.reset(); return DeliveryOrderCard(props); };
  const buttons = () => elements(render(), n => n.type === 'button');
  return { calls, props, render, buttons,
    button: label => buttons().find(b => textOf(b).includes(label)) };
}

test('card shows server products, normalized address and subtotal once, never total plus fee', () => {
  const view = cardView();
  const text = textOf(view.render());
  for (const value of ['Producto de prueba', 'Direccion de prueba', 'Referencia de prueba', '1234567', 'COP\u00a026.000']) assert.ok(text.includes(value));
  assert.ok(!text.includes('30.000'));
  assert.equal((text.match(/COP\s26\.000/g) || []).length, 1);
});

test('card preserves persisted subtotal cents without rounding or adding the delivery fee', () => {
  for (const subtotal of ['35000.25', 35000.25]) {
    const text = textOf(cardView({ order: order({ subtotal, deliveryFee: '4000' }) }).render());
    assert.equal((text.match(/COP\s35\.000,25/g) || []).length, 1);
    assert.ok(!text.includes('39.000'));
  }
});

test('payment-pending card shows kitchen readiness without claiming payment', () => {
  const view = cardView({ order: order({ status: 'PAYMENT_PENDING', deliveryWorkflowStatus: 'ASSIGNED',
    servedAt: '2026-11-05T12:00:00Z' }) });
  const text = textOf(view.render());
  assert.match(text, /Listo para recoger/);
  assert.match(text, /Pago pendiente/);
  assert.ok(!text.includes('Pagado'));
  assert.ok(!text.includes('Pedido abierto'));
  assert.equal(view.button('Marcar en camino')?.props.disabled, false);
});

test('card does not label unserved payment-pending or OPEN orders ready', () => {
  for (const servedAt of [null, undefined, '', 'not-a-date']) {
    const view = cardView({ order: order({ status: 'PAYMENT_PENDING', deliveryWorkflowStatus: 'ASSIGNED', servedAt }) });
    const text = textOf(view.render());
    assert.match(text, /Pago pendiente/);
    assert.ok(!text.includes('Listo para recoger'));
    assert.ok(!text.includes('Pagado'));
    assert.equal(view.button('Marcar en camino'), undefined);
  }
  const open = cardView({ order: order({ status: 'OPEN', deliveryWorkflowStatus: 'ASSIGNED', servedAt: '2026-11-05T12:00:00Z' }) });
  assert.ok(!textOf(open.render()).includes('Listo para recoger'));
  assert.equal(open.button('Marcar en camino'), undefined);
});

test('delivered requires an explicit confirmation, and cancellation submits nothing', () => {
  const view = cardView();
  view.button('Marcar entregado').props.onClick();
  assert.equal(view.calls.length, 0);
  view.button('Cancelar').props.onClick();
  assert.equal(view.calls.length, 0);
  view.button('Marcar entregado').props.onClick();
  view.button('Confirmar entrega').props.onClick();
  assert.deepEqual(view.calls, [{ id: 'order/fixture', status: 'DELIVERED' }]);
});

test('confirmation is invalidated by a change in ownership or workflow', () => {
  const view = cardView();
  view.button('Marcar entregado').props.onClick();
  view.props.order = order({ assignedRiderId: 'another-rider' });
  assert.equal(view.button('Confirmar entrega'), undefined);
});

test('readonly or stale cards never present enabled workflow controls', () => {
  const readonly = cardView({ actor: actor({ permissions: ['orders.read', 'delivery.read'] }) });
  assert.equal(readonly.button('Marcar entregado'), undefined);
  const stale = cardView({ disabled: true });
  assert.equal(stale.button('Marcar entregado').props.disabled, true);
});

test('other assigned riders are identified, without offering workflow controls to an admin', () => {
  const view = cardView({ actor: actor({ sub: 'admin-test', roles: ['admin'] }),
    order: order({ assignedRider: { id: 'rider-test', fullName: 'Responsable de prueba' } }) });
  assert.match(textOf(view.render()), /Responsable de prueba/);
  assert.equal(view.button('Marcar entregado'), undefined);
  assert.equal(view.button('Tomar entrega'), undefined);
});

test('product notes and a long address remain visible in the delivery card', () => {
  const view = cardView({ order: order({ deliveryAddressNormalized: 'Direccion de prueba '.repeat(35),
    openedAt: 'invalid-date', items: [{ productId: 'p', quantity: '1', notes: 'Indicacion de prueba', product: { name: 'Producto' } }] }) });
  assert.match(textOf(view.render()), /Indicacion de prueba/);
  assert.match(textOf(view.render()), /Direccion de prueba/);
});

function workspaceView({ request, refresh, user = actor(), queryOverrides = {} } = {}) {
  const h = hooks(), calls = [], queryConfigs = [], mutationConfigs = [];
  let onStreamEvent;
  let currentActor = user;
  const query = { data: [order()], dataUpdatedAt: Date.now(), isLoading: false, isError: false, isSuccess: true,
    isFetching: false, error: null, fetchStatus: 'idle', refetch: async options => {
      if (refresh) return refresh(query, options);
      query.dataUpdatedAt = Date.now() + 1;
      return { data: query.data, error: null, isError: false };
    }, ...queryOverrides };
  const { useDeliveryWorkspace } = load('useDeliveryWorkspace.ts', { react: h.react,
    '@tanstack/react-query': {
      useQuery: config => { queryConfigs.push(config); return query; },
      useMutation: config => { mutationConfigs.push(config); return { mutateAsync: config.mutationFn }; },
    },
    '@/features/auth/auth-provider': { useAuth: () => ({ user: currentActor, loading: false }) },
    '@/lib/api': { apiFetch: async (url, init, options) => { calls.push({ url, init, options });
      return request ? request(url, init) : { id: 'order/fixture', deliveryWorkflowStatus: 'DELIVERED' }; },
      subscribeOperationalStream: callback => { onStreamEvent = callback; return () => {}; } },
  });
  const render = () => { h.reset(); return useDeliveryWorkspace(); };
  return { render, calls, query, queryConfigs, mutationConfigs, setActor(value) { currentActor = value; },
    mountStream() { h.effects.find(effect => effect.toString().includes('subscribeOperationalStream'))(); },
    stream(event) { onStreamEvent(event); } };
}

test('workspace uses only canonical workflow contract and suppresses synchronous double submit', async () => {
  let resolve;
  const view = workspaceView({ request: () => new Promise(done => { resolve = done; }) });
  const first = view.render();
  const pending = first.transition('order/fixture', 'DELIVERED');
  await first.transition('order/fixture', 'DELIVERED');
  assert.equal(view.calls.length, 1);
  assert.equal(view.calls[0].url, '/orders/order%2Ffixture/delivery-workflow');
  assert.equal(view.calls[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(view.calls[0].init.body), { workflowStatus: 'DELIVERED' });
  assert.equal(view.calls[0].options.skipAuthRefresh, true);
  resolve({ id: 'order/fixture', deliveryWorkflowStatus: 'DELIVERED' });
  await pending;
  assert.equal(view.mutationConfigs[0].retry, false);
  assert.equal(view.queryConfigs[0].gcTime, 0);
});

test('unauthorized sessions neither fetch customer data nor mutate', async () => {
  for (const user of [null, actor({ roles: ['waiter'] }), actor({ permissions: ['delivery.read'] })]) {
    const view = workspaceView({ user });
    await view.render().transition('order/fixture', 'DELIVERED');
    assert.equal(view.queryConfigs[0].enabled, false);
    assert.equal(view.calls.length, 0);
  }
});

test('mutation errors are sanitized and cannot be blindly resubmitted without a successful read', async () => {
  const view = workspaceView({ request: async () => { throw Object.assign(new Error('PRIVATE_BACKEND_DETAIL'), { status: 409 }); },
    refresh: async () => ({ isError: true, error: new Error('refresh unavailable') }) });
  const workspace = view.render();
  await workspace.transition('order/fixture', 'DELIVERED');
  await workspace.transition('order/fixture', 'DELIVERED');
  assert.equal(view.calls.length, 1);
  const notice = view.render().notice;
  assert.ok(notice);
  assert.ok(!notice.text.includes('PRIVATE_BACKEND_DETAIL'));
});

test('an uncertain POST requires a new read, not a successful read started before the POST', async t => {
  const { QueryClient, QueryObserver } = require('@tanstack/react-query');
  const deferred = () => {
    let resolve, reject;
    const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
    return { promise, resolve, reject };
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const reads = [];
  const observer = new QueryObserver(client, { queryKey: ['delivery-read-regression'],
    initialData: [order()], staleTime: Infinity,
    queryFn: ({ signal }) => {
      const read = { ...deferred(), signal };
      reads.push(read);
      return read.promise;
    } });
  const unsubscribe = observer.subscribe(() => {});
  t.after(() => { unsubscribe(); observer.destroy(); client.clear(); });
  const refreshRequested = deferred();
  const view = workspaceView({
    request: async () => { throw new Error('uncertain synthetic POST result'); },
    refresh: (_query, options) => {
      const promise = observer.refetch(options);
      refreshRequested.resolve();
      return promise;
    },
  });
  const oldRead = observer.refetch({ cancelRefetch: false });
  assert.equal(reads.length, 1);
  const transition = view.render().transition('order/fixture', 'DELIVERED');
  await refreshRequested.promise;
  // Resolve the pre-POST read successfully, then fail only the genuinely new read.
  reads[0].resolve([order()]);
  if (reads[1]) reads[1].reject(new Error('synthetic post-POST read failure'));
  await Promise.all([oldRead, transition]);
  assert.equal(reads.length, 2, 'the uncertain POST must start a separate canonical read');
  assert.equal(reads[0].signal.aborted, true);
  assert.equal(view.render().lockedOrderId, 'order/fixture', 'the old read cannot unlock retry after the new read fails');
  await view.render().transition('order/fixture', 'DELIVERED');
  assert.equal(view.calls.length, 1);

  const refreshed = view.render().refresh();
  assert.equal(reads.length, 3);
  reads[2].resolve([order()]);
  assert.equal(await refreshed, true);
  assert.equal(view.render().lockedOrderId, null, 'only a successful subsequent read unlocks retry');
});

test('a late mutation acknowledgement from another session does not announce success or refresh new session', async () => {
  let resolve, refreshes = 0;
  const view = workspaceView({ request: () => new Promise(done => { resolve = done; }),
    refresh: async () => { refreshes++; return { isError: false }; } });
  const pending = view.render().transition('order/fixture', 'DELIVERED');
  view.setActor(actor({ sub: 'another-session' }));
  view.render();
  resolve({ id: 'order/fixture', deliveryWorkflowStatus: 'DELIVERED' });
  await pending;
  assert.equal(refreshes, 0);
  assert.equal(view.render().notice, null);
});

test('invalid mutation acknowledgements never become success', async () => {
  const view = workspaceView({ request: async () => ({ ok: true }),
    refresh: async () => ({ isError: true }) });
  await view.render().transition('order/fixture', 'DELIVERED');
  assert.notEqual(view.render().notice?.tone, 'success');
});

test('a fresh query result arriving after mount enables actions without waiting for the clock tick', async () => {
  const view = workspaceView();
  view.render();
  await new Promise(resolve => setTimeout(resolve, 10));
  view.query.dataUpdatedAt = Date.now();
  assert.equal(view.render().ready, true);
});

test('PAID realtime events only refetch and never remove a row or announce delivery', async () => {
  let refreshes = 0;
  const paid = order({ status: 'PAID' });
  const view = workspaceView({ queryOverrides: { data: [paid] }, refresh: async () => { refreshes++; return { isError: false }; } });
  view.render(); view.mountStream();
  view.stream({ type: 'order.updated', orderType: 'DELIVERY', entityId: paid.id, status: 'PAID' });
  await Promise.resolve();
  assert.equal(refreshes, 1);
  assert.equal(view.render().orders[0].id, paid.id);
  assert.equal(view.render().notice, null);
  assert.equal(view.calls.length, 0);
});

test('401/403 query failures hide previous contact data immediately', async () => {
  for (const status of [401, 403]) {
    const view = workspaceView({ queryOverrides: { isError: true, isSuccess: false, error: { status } } });
    const workspace = view.render();
    assert.deepEqual(workspace.orders, []);
    await workspace.transition('order/fixture', 'DELIVERED');
    assert.equal(view.calls.length, 0);
  }
});

test('authorization denial stays closed through transient failures until a new successful read', async () => {
  const view = workspaceView({ queryOverrides: { dataUpdatedAt: Date.now() - 1000,
    isError: true, isSuccess: false, error: { status: 403 } } });
  assert.deepEqual(view.render().orders, []);
  view.query.error = { status: 503 };
  assert.deepEqual(view.render().orders, [], 'a transient failure cannot reveal the previously denied contact data');
  view.query.isError = false; view.query.isSuccess = true;
  assert.deepEqual(view.render().orders, [], 'old successful timestamps are not new authorization evidence');
  view.query.dataUpdatedAt = Date.now();
  assert.equal(view.render().orders.length, 1);
});

test('a denied mutation cannot be resubmitted merely because a read still succeeds', async () => {
  const view = workspaceView({ request: async () => { throw Object.assign(new Error('PRIVATE_BACKEND_DETAIL'), { status: 403 }); } });
  const workspace = view.render();
  await workspace.transition('order/fixture', 'DELIVERED');
  await workspace.transition('order/fixture', 'DELIVERED');
  assert.equal(view.calls.length, 1);
  assert.equal(view.render().mutationDenied, true);
});

function pageView(user, orders, overrides = {}) {
  const h = hooks();
  const { default: Page } = load('../../app/(delivery)/delivery/page.tsx', {
    react: h.react, 'next/image': { default: 'img' },
    'next/navigation': { useRouter: () => ({ replace() {} }) },
    '@/components/ui/button': { Button: 'button' }, '@/components/ui/skeleton': { Skeleton: 'div' },
    '@/components/ui/status-banner': { StatusBanner: 'status-banner' },
    '@/features/auth/auth-provider': { useAuth: () => ({ logout: async () => {} }) },
    '@/features/delivery/DeliveryOrderCard': { DeliveryOrderCard: 'delivery-card' },
    '@/features/delivery/delivery-workspace': load('delivery-workspace.ts'),
    '@/features/delivery/useDeliveryWorkspace': { useDeliveryWorkspace: () => ({ user, orders,
      canRead: true, ready: true, online: true, notice: null, pendingOrderId: null, lockedOrderId: null,
      streamStatus: 'open', query: { dataUpdatedAt: Date.now(), isSuccess: true, isError: false, isLoading: false, isFetching: false },
      refresh: async () => {}, transition: async () => {},
      ...overrides,
    }) },
  });
  const render = () => { h.reset(); return Page(); };
  return { render };
}

test('admin sees all server-provided deliveries by default, including orders assigned to others', () => {
  const view = pageView(actor({ sub: 'admin', roles: ['admin'] }), [order()]);
  const cards = elements(view.render(), node => node.type === 'delivery-card');
  assert.equal(cards.length, 1);
  assert.match(textOf(view.render()), /Todos/);
});

test('rider view does not offer the privileged all-deliveries consultation', () => {
  const view = pageView(actor(), [order()]);
  assert.equal(elements(view.render(), node => node.type === 'delivery-card').length, 1);
  assert.ok(!textOf(view.render()).includes('Todos'));
});

test('an initial offline or paused read is not presented as an authoritative empty list', () => {
  const view = pageView(actor(), [], { online: false, ready: false,
    query: { dataUpdatedAt: 0, isSuccess: false, isPending: true, isLoading: false, isFetching: false, isError: false } });
  const text = textOf(view.render());
  assert.ok(!text.includes('No tienes entregas a cargo'));
  assert.ok(!text.includes('No hay entregas por tomar'));
});

test('delivery route never persists customer data or touches checkout/pricing endpoints', () => {
  const page = readFileSync(new URL('../src/app/(delivery)/delivery/page.tsx', import.meta.url), 'utf8');
  assert.ok(!page.includes('CacheStorage.write'), 'customer delivery data must not be persisted by this route');
  assert.ok(!page.includes('patchDeliveryOrdersSnapshot'), 'stream events must refetch canonical data, not manufacture a delivered result');
});
