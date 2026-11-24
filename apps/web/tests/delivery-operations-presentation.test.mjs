import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const root = new URL('../src/app/(app)/deliveries/', import.meta.url);
function presentation() {
  const source = readFileSync(new URL('operations-presentation.ts', root), 'utf8');
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText, { module, exports: module.exports });
  return module.exports;
}

test('operational search matches accents, order, phone, address and rider without modifying totals', () => {
  const { matchesDeliverySearch } = presentation();
  const order = { number: 'DOM-42', customerName: 'María', customerPhone: '555-0100',
    deliveryAddressNormalized: 'Calle Principal', deliveryReference: 'Portería',
    assignedRider: { fullName: 'José' }, subtotal: '26000', deliveryFee: '4000' };
  for (const term of ['', '  ', 'maria', 'DOM-42', '555', 'principal', 'porteria', 'jose']) {
    assert.equal(matchesDeliverySearch(order, term), true, term);
  }
  assert.equal(matchesDeliverySearch(order, 'otra persona'), false);
  assert.equal(matchesDeliverySearch({ number: 'DOM-1' }, 'maria'), false);
  assert.equal(order.subtotal, '26000');
});

test('admin detail uses canonical products, address, receipt history and explicit included fee', () => {
  const source = readFileSync(new URL('page.tsx', root), 'utf8');
  assert.match(source, /delivery-receipt-history/);
  assert.match(source, /selectedOrder\.items/);
  assert.match(source, /deliveryAddressNormalized/);
  assert.match(source, /Domicilio incluido/);
  assert.match(source, /aria-pressed=\{queueFilter === tab\}/);
  assert.doesNotMatch(source, /subtotal\s*\+\s*.*deliveryFee/);
});

test('rider route offers labelled search while retaining canonical operations and history', () => {
  const source = readFileSync(new URL('../src/app/(delivery)/delivery/page.tsx', import.meta.url), 'utf8');
  assert.match(source, /htmlFor="rider-search"/);
  assert.match(source, /matchesDeliverySearch/);
  assert.match(source, /useDeliveryWorkspace\(history.refresh\)/);
  assert.match(source, /<DeliveryHistoryPanel history=\{history\}/);
});

function elements(node, predicate) {
  if (Array.isArray(node)) return node.flatMap(child => elements(child, predicate));
  if (!node || typeof node !== 'object') return [];
  return [...(predicate(node) ? [node] : []), ...elements(node.props?.children, predicate)];
}
function textOf(node) {
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  if (node && typeof node === 'object') return textOf(node.props?.children);
  return node == null || typeof node === 'boolean' ? '' : String(node);
}
function adminView({ permissions = ['delivery.read', 'orders.read', 'delivery.update', 'delivery.assign'], error = false, alerts = [] } = {}) {
  const states = [], configs = [], mutations = [], calls = [], effects = [], refreshes = [];
  let cursor = 0;
  const React = require('react');
  const order = { id: 'test-order', number: 'DOM-42', status: 'SERVED', customerName: 'María', customerPhone: '555-0100',
    deliveryAddressNormalized: 'Calle Principal', deliveryReference: 'Portería', subtotal: '26000', deliveryFee: '4000',
    deliveryWorkflowStatus: 'IN_TRANSIT', assignedRiderId: 'rider', assignedRider: { id: 'rider', fullName: 'José' },
    updatedAt: '2026-11-16T12:00:00Z', deliveryIssues: [], notes: 'Tocar el timbre',
    items: [{ productId: 'burger', quantity: 2, product: { name: 'Burger de prueba' }, notes: 'Sin cebolla' }] };
  const query = { data: [order], dataUpdatedAt: Date.now(), isFetchedAfterMount: true, isSuccess: !error,
    isError: error, isFetching: false, isLoading: false, refetch() { calls.push('refetch'); } };
  function load(url, overrides = {}) {
    const module = { exports: {} };
    const code = ts.transpileModule(readFileSync(url, 'utf8'), { compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
    } }).outputText;
    vm.runInThisContext(`(function(require,module,exports){${code}\n})`)(name => {
      if (Object.hasOwn(overrides, name)) return overrides[name];
      if (name.startsWith('@/components/ui/')) {
        const names = { card: 'Card', badge: 'Badge', button: 'Button', 'empty-state': 'EmptyState', 'metric-card': 'MetricCard',
          'section-title': 'SectionTitle', select: 'Select', skeleton: 'Skeleton', input: 'Input', 'status-banner': 'StatusBanner' };
        return { [names[name.split('/').at(-1)]]: name.split('/').at(-1) };
      }
      return require(name);
    }, module, module.exports);
    return module.exports;
  }
  const Page = load(new URL('page.tsx', root), {
    react: { ...React, useState(initial) { const index = cursor++; if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
      return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next; }]; },
    useRef: value => ({ current: value }), useMemo: fn => fn(), useEffect: fn => effects.push(fn) },
    '@tanstack/react-query': {
      useQueryClient: () => ({ refetchQueries: value => { refreshes.push(value.queryKey); }, invalidateQueries: value => { refreshes.push(value.queryKey); } }),
      useQuery(config) {
        configs.push(config);
        if (config.queryKey[0] === 'delivery-admin-orders') return query;
        return { ...query, data: config.queryKey[0] === 'operational-alerts' ? alerts
          : config.queryKey[0] === 'delivery-riders' ? [{ id: 'rider', fullName: 'José' }]
          : config.queryKey[0] === 'delivery-receipt-history' ? { versions: [{ version: 1, status: 'ACTIVE', generatedAt: order.updatedAt, summary: 'Creación inicial', newTotal: 26000 }] } : undefined };
      },
      useMutation(config) { mutations.push(config); return { isPending: false, mutate: value => calls.push(value) }; },
    },
    '@/features/auth/auth-provider': { useAuth: () => ({ user: { sub: 'admin', roles: ['admin'], permissions } }) },
    '@/features/delivery/delivery-workspace': load(new URL('../src/features/delivery/delivery-workspace.ts', import.meta.url)),
    './operations-presentation': presentation(),
    '@/lib/format': { formatCurrency: value => `COP ${value}`, formatDateTime: value => value },
    '@/lib/api': { apiFetch: async (url, init) => { calls.push({ url, init }); return {}; }, apiFetchBlob() {},
      subscribeOperationalStream: callback => { calls.push(callback); return () => {}; } },
    sonner: { toast: { success() {}, info() {}, warning() {}, error() {} } },
  }).default;
  const render = () => { cursor = 0; return Page(); };
  const select = () => { elements(render(), node => node.props?.['data-testid'] === 'deliveries-queue-item')[0].props.onClick(); return render(); };
  return { render, select, configs, mutations, calls, query, effects, refreshes };
}

test('admin selected detail conserves products, notes, reference, rider and canonical total', () => {
  const tree = adminView().select(), text = textOf(tree);
  for (const value of ['Burger de prueba', 'Sin cebolla', 'Tocar el timbre', 'Calle Principal', 'Portería', 'José', 'COP 26000', 'Domicilio incluido:']) {
    assert.ok(text.includes(value), value);
  }
  assert.ok(!text.includes('COP 30000'));
  assert.ok(elements(tree, node => node.type === 'summary').some(node => /Historial/.test(textOf(node))));
});

test('admin consultation permissions and failed reads keep mutation controls disabled', () => {
  for (const options of [{ permissions: ['orders.read', 'delivery.read'] }, { error: true }]) {
    const tree = adminView(options).select();
    for (const id of ['deliveries-assign-button', 'deliveries-delivered-button', 'deliveries-incident-button']) {
      assert.equal(elements(tree, node => node.props?.['data-testid'] === id)[0].props.disabled, true, id);
    }
  }
  const view = adminView({ error: true });
  const banner = elements(view.render(), node => node.type === 'status-banner' && node.props.tone === 'danger')[0];
  banner.props.action.props.onClick();
  assert.ok(view.calls.includes('refetch'));
});

test('admin requires delivery confirmation and a changed snapshot invalidates it', () => {
  const view = adminView();
  elements(view.select(), node => node.props?.['data-testid'] === 'deliveries-delivered-button')[0].props.onClick();
  assert.equal(view.calls.length, 0);
  assert.ok(elements(view.render(), node => node.props?.['aria-label'] === 'Confirmar entrega').length);
  view.query.data[0].updatedAt = '2026-11-16T12:01:00Z';
  assert.equal(elements(view.render(), node => node.props?.['aria-label'] === 'Confirmar entrega').length, 0);
});

test('admin SSE re-reads canonical state even for PAID instead of removing the order locally', async () => {
  const view = adminView(); view.render();
  view.effects.find(fn => fn.toString().includes('subscribeOperationalStream'))();
  view.calls.find(value => typeof value === 'function')({ type: 'order.updated', orderType: 'DELIVERY', status: 'PAID' });
  assert.ok(view.refreshes.some(key => key[0] === 'delivery-admin-orders'));
  assert.ok(view.refreshes.some(key => key[0] === 'delivery-receipt-history'));
  assert.equal(view.query.data.length, 1);
});

test('deliveries uses the POS white Card workspace, four compact summaries and sticky work panel', () => {
  const view = adminView(), tree = view.select();
  assert.equal(elements(tree, node => node.props?.['data-testid'] === 'deliveries-workspace').length, 1);
  const queue = elements(tree, node => node.props?.['data-testid'] === 'deliveries-queue-panel')[0];
  const detail = elements(tree, node => node.props?.['data-testid'] === 'deliveries-detail')[0];
  assert.equal(queue?.type, 'card');
  assert.equal(detail?.type, 'card');
  assert.match(detail.props.className, /xl:sticky xl:top-24/);
  assert.equal(elements(tree, node => node.type === 'metric-card' && node.props.compact).length, 4);
  const selected = elements(tree, node => node.props?.['data-testid'] === 'deliveries-queue-item')[0];
  assert.match(selected.props.className, /border-brand-400 bg-brand-50/);
  assert.doesNotMatch(selected.props.className, /bg-stone-950/);
});

test('redesigned filter shelf keeps every existing filter without clipped tab strips', () => {
  const view = adminView();
  for (const filter of ['all', 'pending', 'assigned', 'intransit', 'issue', 'sofia', 'manual', 'unselected',
    'online-pending', 'nequi-pending', 'cash', 'paid', 'manual-review', 'failed']) {
    const button = elements(view.render(), node => node.props?.['data-testid'] === `deliveries-filter-${filter}`)[0];
    assert.ok(button, filter);
    button.props.onClick();
    assert.equal(elements(view.render(), node => node.props?.['data-testid'] === `deliveries-filter-${filter}`)[0].props['aria-pressed'], true);
  }
  const source = readFileSync(new URL('page.tsx', root), 'utf8');
  assert.ok(!source.includes('overflow-x-auto'), 'filters must wrap rather than form horizontal tab strips');
});

test('selected work actions do not offer assignment or confirmation no-ops', () => {
  const view = adminView();
  let tree = view.select();
  assert.equal(elements(tree, node => node.props?.['data-testid'] === 'deliveries-assign-button')[0].props.disabled, true);
  view.query.data[0].deliveryWorkflowStatus = 'ASSIGNED';
  tree = view.render();
  assert.equal(elements(tree, node => node.props?.['data-testid'] === 'deliveries-confirm-assignment')[0].props.disabled, true);
});

test('operational review expands all alerts and collapses without changing their status or actions', () => {
  const alerts = Array.from({ length: 6 }, (_, index) => ({ id: 'alert-' + index, title: 'Alerta ' + index,
    message: 'Revisión de prueba', status: 'OPEN', severity: 'WARNING' }));
  const view = adminView({ alerts, permissions: ['orders.read', 'delivery.read', 'orders.update'] });
  elements(view.render(), node => node.type === 'button' && /Revisión operativa/.test(textOf(node)))[0].props.onClick();
  let tree = view.render();
  assert.ok(!textOf(tree).includes('Alerta 5'));
  const expand = elements(tree, node => node.props?.['data-testid'] === 'deliveries-alerts-expand')[0];
  assert.ok(expand);
  assert.equal(expand.props['aria-expanded'], false);
  expand.props.onClick();
  tree = view.render();
  assert.ok(textOf(tree).includes('Alerta 5'));
  assert.equal(elements(tree, node => node.type === 'button' && textOf(node) === 'Descartar').length, 6);
  const dismiss = elements(tree, node => node.type === 'button' && textOf(node) === 'Descartar')[5];
  assert.equal(dismiss.props.disabled, false);
  dismiss.props.onClick();
  assert.deepEqual(view.calls.at(-1), { alertId: 'alert-5', status: 'RESOLVED' });
  assert.equal(alerts[5].status, 'OPEN');
  elements(tree, node => node.props?.['data-testid'] === 'deliveries-alerts-expand')[0].props.onClick();
  assert.ok(!textOf(view.render()).includes('Alerta 5'));
});

test('compact queue header keeps counts inside collapsed origin details and five touch filters from md', () => {
  const tree = adminView().render();
  const queue = elements(tree, node => node.props?.['data-testid'] === 'deliveries-queue-panel')[0];
  assert.ok(!textOf(queue).includes('Selecciona una tarjeta para trabajar'));
  const details = elements(queue, node => node.type === 'details')[0];
  assert.ok(!details.props.open);
  assert.equal(elements(details, node => node.props?.['data-testid'] === 'deliveries-sofia-ops-summary').length, 1);
  const filters = elements(queue, node => node.props?.['data-testid'] === 'deliveries-status-filter')[0];
  assert.match(filters.props.className, /md:grid-cols-5/);
  const pills = elements(filters, node => node.type === 'button');
  assert.equal(pills.length, 5);
  for (const pill of pills) assert.match(pill.props.className, /min-h-11/);
});
