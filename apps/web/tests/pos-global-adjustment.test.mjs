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
  const source = readFileSync(filename, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    fileName: filename,
  });
  const module = { exports: {} };
  vm.runInThisContext(`(function(require, module, exports) {${outputText}\n})`, { filename })(
    (name) => mocks[name] ?? require(name), module, module.exports,
  );
  return module.exports;
}
const helpers = load('features/pos/pos.helpers.ts', { '../../lib/money-format': load('lib/money-format.ts') });
const receiptHelpers = load('lib/thermal-receipt.ts', {
  './money-format': load('lib/money-format.ts'),
  './receipt-number': load('lib/receipt-number.ts'),
});
const cart = [
  { productId: 'burger', quantity: 2, price: 15000, usesCustomPrice: false },
  { productId: 'drink', quantity: 1, price: 5000, usesCustomPrice: true },
];
const items = cart.map(({ productId, quantity, price }) => ({ productId, quantity, unitPrice: price }));
const order = (overrides = {}) => ({
  id: 'order-1', type: 'TAKEAWAY', status: 'OPEN', revision: 4,
  subtotal: 35000, manualCharge: 0, discount: 0, deliveryFee: 0, items,
  ...overrides,
});
const newState = (saved = order()) => ({ order: saved, pendingItems: null, busy: false });
const metadata = { type: 'TAKEAWAY', status: 'OPEN', notes: '' };

test('desired final amount keeps the original and custom unit-price snapshots', () => {
  const before = structuredClone(cart);
  assert.deepEqual(helpers.buildOrderItemSnapshots(cart), items);
  assert.deepEqual(cart, before);
});

test('preview separates products, charge, discount, frozen delivery and final', () => {
  assert.deepEqual(helpers.getPosFinancialSummary(35000, 0, 68000), {
    productSubtotal: 35000, manualCharge: 33000, discount: 0, deliveryFee: 0, total: 68000,
  });
  assert.deepEqual(helpers.getPosFinancialSummary(68000, 0, 60000), {
    productSubtotal: 68000, manualCharge: 0, discount: 8000, deliveryFee: 0, total: 60000,
  });
  assert.deepEqual(helpers.getPosFinancialSummary(35000, 8500, null), {
    productSubtotal: 35000, manualCharge: 0, discount: 0, deliveryFee: 8500, total: 43500,
  });
  assert.equal(helpers.getPosFinancialSummary(35000.25, 8500, 68000.75).manualCharge, 24500.5);
});

test('each product line rounds decimal HALF_UP before the product subtotal is summed', () => {
  assert.equal(helpers.getPosLineTotal(1, 1.005), 1.01);
  assert.equal(helpers.getPosLineTotal(0.1, 0.05), 0.01);
  assert.equal(helpers.getPosLineTotal(3, 2.675), 8.03);
  assert.equal(helpers.getPosLineTotal(0.001, 15000), 15);
  assert.equal(helpers.getPosLineTotal(1e-7, 50000), 0.01);
  assert.equal(helpers.getPosProductSubtotal([{ quantity: 0.1, price: 0.05 }, { quantity: 0.1, price: 0.05 }]), 0.02);
  assert.equal(helpers.getPosProductSubtotal([{ quantity: 3, price: 2.675 }, { quantity: 1, price: 1.005 }]), 9.04);
  assert.equal(helpers.getPosPaymentTotal([{ amount: '0,10' }, { amount: '0,20' }]), 0.3);
});

test('all financial rows reconcile in cents and render without hiding cents', () => {
  const { PosCartPanel } = load('features/pos/PosCartPanel.tsx', {
    './pos.helpers': helpers,
    '@/components/ui/empty-state': { EmptyState: () => null },
    '@/lib/format': load('lib/format.ts'),
  });
  for (const desired of [68000.75, 40000.25, null]) {
    const summary = helpers.getPosFinancialSummary(35000.25, 8500.5, desired);
    assert.equal(
      helpers.toPosMoneyCents(summary.productSubtotal) + helpers.toPosMoneyCents(summary.manualCharge) -
      helpers.toPosMoneyCents(summary.discount) + helpers.toPosMoneyCents(summary.deliveryFee),
      helpers.toPosMoneyCents(summary.total),
    );
    const html = renderToStaticMarkup(React.createElement(PosCartPanel, {
      cart: [], financialSummary: summary, paymentTotal: summary.total, difference: 0,
      orderType: 'DELIVERY', deliveryFeeValue: 8500.5, deliveryZoneValue: '', manualSaleTotal: '',
    }));
    for (const amount of Object.values(summary)) {
      assert.ok(html.includes(helpers.formatPosCurrency(amount)), `missing rendered amount ${amount}`);
    }
  }
});

test('desired-total input never sanitizes a negative paste into a positive charge', () => {
  const { PosCartPanel } = load('features/pos/PosCartPanel.tsx', {
    './pos.helpers': helpers,
    '@/components/ui/empty-state': { EmptyState: () => null },
    '@/lib/format': load('lib/format.ts'),
  });
  let captured;
  const tree = PosCartPanel({
    cart: [{ ...cart[0], name: 'Burger', code: 'BURGER', priceInput: '15.000' }],
    financialSummary: helpers.getPosFinancialSummary(35000, 0, null),
    paymentTotal: 35000, difference: 0, orderType: 'TAKEAWAY',
    deliveryFeeValue: 0, deliveryZoneValue: '', manualSaleTotal: '',
    onManualSaleTotalChange: (value) => { captured = value; },
  });
  function findInput(node) {
    if (!node || typeof node !== 'object') return undefined;
    if (node.props?.['aria-label'] === 'Total final deseado') return node;
    return React.Children.toArray(node.props?.children).map(findInput).find(Boolean);
  }
  const input = findInput(tree);
  assert.ok(input);
  for (const value of ['-1', '-0,01', '+1', '−1', '35.000,001']) {
    input.props.onChange({ target: { value } });
    assert.equal(captured, value);
    assert.throws(() => helpers.parseDesiredTotalInput(captured));
  }
});

test('currency roundtrips cents and rejects invalid explicit desired totals', () => {
  assert.equal(helpers.parseCurrencyInput('COP 35.000'), 35000);
  assert.equal(helpers.parseCurrencyInput('1e3'), 13);
  assert.equal(helpers.buildPriceInput(68000.25), '68.000,25');
  assert.equal(helpers.parseCurrencyInput('68.000,25'), 68000.25);
  assert.equal(helpers.sanitizeCurrencyInput('68000,25'), '68.000,25');
  assert.equal(helpers.parseDesiredTotalInput('68.000,25'), 68000.25);
  assert.equal(helpers.parseDesiredTotalInput(''), null);
  assert.throws(() => helpers.parseDesiredTotalInput('0'));
  for (const value of ['-1', '35.000,001', 'NaN', 'Infinity', '1,2,3']) {
    assert.throws(() => helpers.parseDesiredTotalInput(value));
  }
});

test('hydration uses explicit fields only, including sub-peso adjustments', () => {
  assert.equal(helpers.getPersistedDesiredTotal(order({ subtotal: 68000, manualCharge: 33000 })), 68000);
  assert.equal(helpers.getPersistedDesiredTotal(order({ subtotal: 34000, discount: 1000 })), 34000);
  assert.equal(helpers.getPersistedDesiredTotal(order({ subtotal: 35000.25, manualCharge: 0.25 })), 35000.25);
  assert.equal(helpers.getPersistedDesiredTotal(order({ subtotal: 200000 })), null);
});

test('PATCH revision is consumed by PUT and prices are not redistributed', async () => {
  const state = newState();
  const calls = [];
  const saved = await helpers.persistPosOrderDraft({
    state, cart, metadata, desiredTotal: 68000,
    request: async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, method: init.method, body });
      return init.method === 'PATCH' ? order({ revision: 5 }) : order({ revision: 6, subtotal: 68000, manualCharge: 33000 });
    },
  });
  assert.equal(calls[0].body.expectedRevision, 4);
  assert.equal(calls[1].body.expectedRevision, 5);
  assert.equal(calls[1].body.desiredTotal, 68000);
  assert.ok(calls[1].body.adjustmentRequestId);
  assert.deepEqual(calls[1].body.items, items);
  assert.equal(state.order.revision, 6);
  assert.equal(saved.subtotal, 68000);
});

test('lost PUT response replays identical identity and revision without another PATCH', async () => {
  const state = newState();
  const calls = [];
  let loseResponse = true;
  const request = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, method: init.method, body });
    if (init.method === 'PATCH') return order({ revision: 5 });
    if (loseResponse) { loseResponse = false; throw new Error('response lost'); }
    return order({ revision: 6, subtotal: 68000, manualCharge: 33000 });
  };
  const draft = { state, cart, metadata, desiredTotal: 68000, request };
  await assert.rejects(helpers.persistPosOrderDraft(draft), /response lost/);
  assert.equal(state.order.revision, 5);
  await helpers.persistPosOrderDraft(draft);
  assert.deepEqual(calls.map((call) => call.method), ['PATCH', 'PUT', 'PUT']);
  assert.deepEqual(calls[1].body, calls[2].body);
  assert.equal(state.pendingItems, null);
});

test('editing after an uncertain PUT reconciles the old identity before PATCHing the new draft', async () => {
  const state = newState();
  const calls = [];
  let loseResponse = true;
  const request = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ method: init.method, body });
    if (init.method === 'PATCH') return order({ revision: state.order.revision + 1 });
    if (loseResponse) { loseResponse = false; throw new Error('response lost'); }
    return order({ revision: body.expectedRevision + 1, subtotal: body.desiredTotal });
  };
  await assert.rejects(helpers.persistPosOrderDraft({ state, cart, metadata, desiredTotal: 68000, request }));
  await helpers.persistPosOrderDraft({ state, cart, metadata, desiredTotal: 60000, request });
  assert.deepEqual(calls.map((call) => call.method), ['PATCH', 'PUT', 'PUT', 'PATCH', 'PUT']);
  assert.deepEqual(calls[1].body, calls[2].body);
  assert.equal(calls[3].body.expectedRevision, 6);
  assert.equal(calls[4].body.expectedRevision, 7);
  assert.equal(calls[4].body.desiredTotal, 60000);
  assert.notEqual(calls[1].body.adjustmentRequestId, calls[4].body.adjustmentRequestId);
  assert.deepEqual(calls[4].body.items, items);
});

test('clearing is explicit null with a new identity; unchanged unadjusted draft omits desiredTotal', async () => {
  const state = newState();
  const puts = [];
  const request = async (_url, init) => {
    if (init.method === 'PUT') puts.push(JSON.parse(init.body));
    return order({ revision: state.order.revision + 1 });
  };
  await helpers.persistPosOrderDraft({ state, cart, metadata, desiredTotal: 68000, request });
  await helpers.persistPosOrderDraft({ state, cart, metadata, desiredTotal: null, request });
  await helpers.persistPosOrderDraft({ state, cart, metadata, request });
  assert.equal(puts[1].desiredTotal, null);
  assert.notEqual(puts[0].adjustmentRequestId, puts[1].adjustmentRequestId);
  assert.equal(Object.hasOwn(puts[2], 'desiredTotal'), false);
});

test('new order retry retains the created order rather than POSTing twice', async () => {
  const state = newState(null);
  const methods = [];
  let fail = true;
  const request = async (_url, init) => {
    methods.push(init.method);
    if (init.method === 'POST') {
      const body = JSON.parse(init.body);
      assert.deepEqual(body.items, items);
      assert.equal(Object.hasOwn(body, 'status'), false);
      return order({ revision: 0 });
    }
    if (fail) { fail = false; throw new Error('offline'); }
    return order({ revision: 1, subtotal: 68000, manualCharge: 33000 });
  };
  const draft = { state, cart, metadata, desiredTotal: 68000, request };
  await assert.rejects(helpers.persistPosOrderDraft(draft), /offline/);
  assert.equal(state.order.id, 'order-1');
  await helpers.persistPosOrderDraft(draft);
  assert.deepEqual(methods, ['POST', 'PUT', 'PUT']);
});

test('uncertain create is never blindly POSTed again', async () => {
  const state = newState(null);
  let count = 0;
  const draft = { state, cart, metadata, request: async () => { count++; throw new Error('response lost'); } };
  await assert.rejects(helpers.persistPosOrderDraft(draft), /verifica|incierto/i);
  await assert.rejects(helpers.persistPosOrderDraft(draft), /verifica|incierto/i);
  assert.equal(count, 1);
});

test('invalid numeric totals are rejected before any request', async () => {
  for (const desiredTotal of [-1, 0.001, 35000.001, 1.2300001, NaN, Infinity]) {
    const state = newState();
    let count = 0;
    await assert.rejects(helpers.persistPosOrderDraft({
      state, cart, metadata, desiredTotal, request: async () => { count++; return order(); },
    }));
    assert.equal(count, 0);
  }
});

test('conflict fails closed without fetching or adopting a newer revision', async () => {
  const state = newState();
  const methods = [];
  const request = async (_url, init) => {
    methods.push(init.method);
    if (init.method === 'PATCH') return order({ revision: 5 });
    throw new Error('revision conflict');
  };
  const draft = { state, cart, metadata, desiredTotal: 68000, request };
  await assert.rejects(helpers.persistPosOrderDraft(draft), /revision conflict/);
  await assert.rejects(helpers.persistPosOrderDraft(draft), /revision conflict/);
  assert.deepEqual(methods, ['PATCH', 'PUT', 'PUT']);
  assert.equal(state.order.revision, 5);
});

test('overlapping saves are blocked', async () => {
  const state = newState();
  let release;
  const first = helpers.persistPosOrderDraft({ state, cart, metadata, request: () => new Promise((resolve) => { release = resolve; }) });
  await assert.rejects(helpers.persistPosOrderDraft({ state, cart, metadata, request: async () => order() }), /curso/);
  release(order({ revision: 5 }));
  await new Promise((resolve) => setImmediate(resolve));
  release(order({ revision: 6 }));
  await first;
});

function checkoutHarness(saved, overrides = {}) {
  const calls = [];
  const { usePosCheckoutOrchestrator } = load('features/pos/hooks/usePosCheckoutOrchestrator.ts', {
    '@tanstack/react-query': { useMutation: (options) => options },
    sonner: { toast: { error() {}, success() {} } },
    '@/lib/api': { apiFetch: async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return {}; } },
    '../pos.helpers': helpers,
  });
  const params = {
    activeOrderId: 'order-1', orderType: 'TAKEAWAY', deliveryCanCheckout: true,
    persistOrder: async () => saved, orderNotes: '',
    payments: [{ paymentMethodId: 'cash', amount: '68.000', receivedAmount: '70.000' }],
    paymentMethodMap: new Map([['cash', { code: 'cash' }]]),
    ...overrides,
  };
  return { calls, mutation: usePosCheckoutOrchestrator(params) };
}

test('checkout consumes saved revision and total, never synthesizes a legacy discount', async () => {
  const { mutation, calls } = checkoutHarness(order({ revision: 8, subtotal: 68000, manualCharge: 33000 }));
  await mutation.mutationFn();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/orders/order-1/checkout');
  assert.equal(calls[0].body.expectedRevision, 8);
  assert.equal(Object.hasOwn(calls[0].body, 'baseSubtotal'), false);
  assert.equal(calls[0].body.payments[0].amount, 68000);
});

test('checkout stops when persisted total differs from the displayed payment', async () => {
  const { mutation, calls } = checkoutHarness(order({ revision: 8, subtotal: 69000 }));
  await assert.rejects(mutation.mutationFn(), /total|pago/i);
  assert.equal(calls.length, 0);
});

test('checkout reconciles split payments exactly in cents, not float tolerance', async () => {
  const { mutation, calls } = checkoutHarness(order({ revision: 8, subtotal: '0.30' }), {
    payments: [{ paymentMethodId: 'cash', amount: '0,10', receivedAmount: '' }, { paymentMethodId: 'cash', amount: '0,20', receivedAmount: '' }],
  });
  await mutation.mutationFn();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body.payments.map((payment) => payment.amount), [0.1, 0.2]);
  assert.equal(mutation.retry, false);
});

test('checkout rejects malformed applied and received amounts before persisting or posting', async () => {
  for (const [amount, receivedAmount] of [['10.50', '2000'], ['1050', '10.50'], ['1050', '0'], ['1050', '1049,99']]) {
    let persists = 0;
    const { mutation, calls } = checkoutHarness(null, {
      persistOrder: async () => { persists++; return order({ subtotal: 1050 }); },
      payments: [{ paymentMethodId: 'cash', amount, receivedAmount }],
    });
    await assert.rejects(mutation.mutationFn(), /montos de cada pago/);
    assert.equal(persists, 0);
    assert.equal(calls.length, 0);
  }
});

test('checkout posts es-CO cash amounts with cents intact', async () => {
  const { mutation, calls } = checkoutHarness(order({ subtotal: '10500.50' }), {
    payments: [{ paymentMethodId: 'cash', amount: 'COP\u00a010.500,50', receivedAmount: '11.000,25' }],
  });
  await mutation.mutationFn();
  assert.deepEqual(calls[0].body.payments, [{ paymentMethodId: 'cash', amount: 10500.5, receivedAmount: 11000.25 }]);
});

test('both frontend paths share snapshot persistence and receipt carries explicit fields', () => {
  const page = readFileSync(path.join(root, 'app/(app)/pos/page.tsx'), 'utf8');
  const hook = readFileSync(path.join(root, 'features/pos/hooks/usePosCheckoutOrchestrator.ts'), 'utf8');
  const panel = readFileSync(path.join(root, 'features/pos/PosCartPanel.tsx'), 'utf8');
  assert.doesNotMatch(page + hook, /distributeTotalAcrossCart/);
  assert.doesNotMatch(hook, /baseSubtotal/);
  assert.match(page, /manualCharge:\s*Number\(sale.manualCharge/);
  for (const label of ['Productos', 'Cargo', 'Descuento', 'Domicilio', 'Total']) assert.ok(panel.includes(label));
});

function historicalOrder(overrides = {}) {
  return order({
    subtotal: 34999.99,
    items: [
      { productId: 'burger', quantity: 1, unitPrice: 20000, totalPrice: 19999.99, notes: 'Sin cebolla', product: { name: 'Burger', code: 'BURGER', kind: 'PREPARED', currentStock: 100, category: { name: 'Burgers' } } },
      { productId: 'drink', quantity: 1, unitPrice: 15000, totalPrice: 15000, notes: null, product: { name: 'Drink', code: 'DRINK', kind: 'PREPARED', currentStock: 100, category: { name: 'Drinks' } } },
    ],
    ...overrides,
  });
}

test('historical line snapshots survive hydration, preview, render and quantity/price reversion without entering the payload', () => {
  const saved = historicalOrder();
  const hydrated = helpers.buildCartFromOrder(saved, []);
  assert.equal(helpers.getPosProductSubtotal(hydrated), 34999.99);
  assert.equal(helpers.getPosCartLineTotal(hydrated[0]), 19999.99);
  assert.equal(helpers.getPosCartLineTotal({ ...hydrated[0], quantity: 2 }), 40000);
  assert.equal(helpers.getPosCartLineTotal({ ...hydrated[0], price: 19000 }), 19000);
  assert.equal(helpers.getPosProductSubtotal(hydrated), 34999.99);
  assert.equal(helpers.isPosCartSnapshotUnchanged(hydrated, saved), true);
  assert.equal(helpers.isPosCartSnapshotUnchanged(hydrated.slice(1), saved), false);
  const payload = helpers.buildOrderItemSnapshots(hydrated);
  assert.equal(Object.hasOwn(payload[0], 'totalPrice'), false);
  assert.equal(Object.hasOwn(payload[0], 'persistedLine'), false);
  assert.deepEqual(payload[0], { productId: 'burger', quantity: 1, unitPrice: 20000, notes: 'Sin cebolla' });
  const { PosCartPanel } = load('features/pos/PosCartPanel.tsx', {
    './pos.helpers': helpers, '@/components/ui/empty-state': { EmptyState: () => null }, '@/lib/format': load('lib/format.ts'),
  });
  const html = renderToStaticMarkup(React.createElement(PosCartPanel, {
    cart: hydrated, financialSummary: helpers.getPosFinancialSummary(34999.99, 0, null),
    paymentTotal: 34999.99, difference: 0, orderType: 'TAKEAWAY', deliveryFeeValue: 0,
    deliveryZoneValue: '', manualSaleTotal: '',
  }));
  assert.ok(html.includes(helpers.formatPosCurrency(19999.99)));
  assert.equal(helpers.getPosOrderFinancialIssue(saved), null);
});

test('inconsistent historical header is flagged without inventing a compensating adjustment', () => {
  const saved = historicalOrder({ subtotal: 68000, manualCharge: 33000 });
  assert.match(helpers.getPosOrderFinancialIssue(saved), /revisi|guardad|coincid/i);
  const summary = helpers.getPosFinancialSummary(34999.99, 0, 68000, saved);
  assert.equal(summary.manualCharge, 33000);
  assert.equal(summary.discount, 0);
  assert.equal(summary.total, 67999.99);
  assert.equal(helpers.getPosFinancialSummary(34999.99, 0, 68000).manualCharge, 33000.01);
  assert.equal(helpers.getPosFinancialSummary(34999.99, 0, null).total, 34999.99);
});

test('a saved changed line becomes the new snapshot and cannot resurrect its older historical rounding', () => {
  const original = historicalOrder();
  const cart = helpers.buildCartFromOrder(original, []);
  const edited = [{ ...cart[0], quantity: 2 }, cart[1]];
  const approved = historicalOrder({
    subtotal: 55000,
    items: [{ ...original.items[0], quantity: 2, totalPrice: 40000 }, original.items[1]],
  });
  const pending = helpers.rebasePosCartSnapshots(edited, original);
  assert.equal(pending[0].quantity, 2);
  assert.equal(pending[0].persistedLine.quantity, 1);
  const saved = helpers.rebasePosCartSnapshots(edited, approved);
  assert.equal(saved[0].persistedLine.quantity, 2);
  assert.equal(helpers.getPosCartLineTotal({ ...saved[0], quantity: 1 }), 20000);
  assert.equal(saved[1].persistedLine.totalPrice, 15000);
  assert.equal(helpers.buildOrderItemSnapshots(saved)[0].totalPrice, undefined);
});

for (const status of [400, 401, 403, 404]) {
  test(`definitive PUT ${status} discards the rejected payload so a corrected draft can be saved`, async () => {
    const state = newState();
    const calls = [];
    let rejectOnce = true;
    const request = async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ method: init.method, body });
      if (init.method === 'PATCH') return order({ revision: state.order.revision + 1 });
      if (rejectOnce) { rejectOnce = false; throw Object.assign(new Error('rejected'), { status }); }
      return order({ revision: state.order.revision + 1, subtotal: body.desiredTotal });
    };
    await assert.rejects(helpers.persistPosOrderDraft({ state, cart, metadata, desiredTotal: 68000, request }));
    assert.equal(state.pendingItems, null);
    assert.equal(state.order.revision, 5);
    await helpers.persistPosOrderDraft({ state, cart, metadata, desiredTotal: 60000, request });
    assert.deepEqual(calls.map((call) => call.method), ['PATCH', 'PUT', 'PATCH', 'PUT']);
    assert.equal(calls[3].body.expectedRevision, 6);
    assert.equal(calls[3].body.desiredTotal, 60000);
    assert.notEqual(calls[1].body.adjustmentRequestId, calls[3].body.adjustmentRequestId);
  });
}

for (const status of [0, 500, 502, 503, 504]) {
  test(`uncertain PUT ${status} retains the original revision, identity and payload for replay`, async () => {
    const state = newState();
    const calls = [];
    let rejectOnce = true;
    const request = async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ method: init.method, body });
      if (init.method === 'PATCH') return order({ revision: 5 });
      if (rejectOnce) { rejectOnce = false; throw Object.assign(new Error('uncertain'), { status }); }
      return order({ revision: 6, subtotal: 68000, manualCharge: 33000 });
    };
    const draft = { state, cart, metadata, desiredTotal: 68000, request };
    await assert.rejects(helpers.persistPosOrderDraft(draft));
    assert.ok(state.pendingItems);
    await helpers.persistPosOrderDraft(draft);
    assert.deepEqual(calls.map((call) => call.method), ['PATCH', 'PUT', 'PUT']);
    assert.deepEqual(calls[1].body, calls[2].body);
  });
}

for (const stage of ['PATCH', 'PUT']) {
  test(`${stage} 409 requires explicit reload and cannot automatically adopt a new revision`, async () => {
    const state = newState();
    let requests = 0;
    const request = async (_url, init) => {
      requests++;
      if (init.method !== stage) return order({ revision: 5 });
      throw Object.assign(new Error('conflict'), { status: 409 });
    };
    const draft = { state, cart, metadata, desiredTotal: 68000, request };
    await assert.rejects(helpers.persistPosOrderDraft(draft), /conflict/);
    assert.equal(state.reloadRequired, true);
    assert.equal(state.pendingItems, null);
    const before = requests;
    await assert.rejects(helpers.persistPosOrderDraft(draft), /recarga/i);
    assert.equal(requests, before);
    state.order = order({ revision: 12 });
    state.reloadRequired = false;
    await helpers.persistPosOrderDraft({ ...draft, request: async (_url, init) => order({ revision: JSON.parse(init.body).expectedRevision + 1 }) });
    assert.equal(state.order.revision, 14);
  });
}

function renderPageWorkspace(pending = '', saved = null, options = {}) {
  let mutationIndex = 0;
  let stateIndex = 0;
  let refIndex = 0;
  const states = [];
  const refs = [];
  const mutations = [];
  const notices = [];
  let checkout;
  const mocks = new Proxy({
    react: {
      useState: (initial) => {
        const index = stateIndex++;
        if (!(index in states)) states[index] = index === 0 && saved ? saved.id : index === 5 && saved ? helpers.buildCartFromOrder(saved, []) : initial;
        return [states[index], (value) => { states[index] = typeof value === 'function' ? value(states[index]) : value; }];
      },
      useRef: (initial) => {
        const index = refIndex++;
        if (!(index in refs)) refs[index] = { current: initial?.pendingItems === null ? { ...initial, order: saved, reloadRequired: options.reloadRequired ?? false } : initial };
        return refs[index];
      },
      useEffect: () => {}, useMemo: (fn) => fn(), useCallback: (fn) => fn,
    },
    '@tanstack/react-query': {
      useQueryClient: () => ({ invalidateQueries: async () => {} }),
      useQuery: ({ queryKey }) => ({ data: queryKey[0] === 'cash-current' ? { id: 'cash' } : [], isLoading: false }),
      useMutation: (options) => {
        const index = mutationIndex++;
        mutations[index] = options;
        return { ...options, isPending: index === (pending === 'save' ? 2 : pending === 'cancel' ? 3 : -1) };
      },
    },
    'next/navigation': { useRouter: () => ({ replace() {} }), usePathname: () => '/pos', useSearchParams: () => ({ get: () => null }) },
    sonner: { toast: { success: text => notices.push({ kind: 'success', text }), warning: text => notices.push({ kind: 'warning', text }) } },
    '@/lib/api': { apiFetch: options.request ?? (async () => { throw new Error('No requests expected'); }) },
    '@/lib/format': { matchesSearch: () => true },
    '@/lib/thermal-receipt': receiptHelpers,
    '@/features/auth/auth-provider': { useAuth: () => ({ user: options.user ?? null }) },
    '@/features/pos/pos.helpers': helpers,
    '@/features/pos/PosPaidOrderDetails': { PosPaidOrderDetails: () => null, usePosPaidOrder: id => ({ order: id && options.paidSubtotal !== undefined ? { id, subtotal: options.paidSubtotal } : undefined }) },
    '@/features/pos/delivery-availability': load('features/pos/delivery-availability.ts'),
    '@/features/kitchen/useKitchenTvQueue': { useKitchenTvQueue: () => ({ data: [], isError: false, isStaleData: false }) },
    '@/features/pos/hooks/usePosCheckoutOrchestrator': { usePosCheckoutOrchestrator: (params) => { checkout = params; return { isPending: pending === 'checkout' }; } },
  }, { get: (target, name) => target[name] ?? (name.startsWith('@/') ? new Proxy({}, { get: () => () => null }) : undefined) });
  const Page = load('app/(app)/pos/page.tsx', mocks).default;
  const render = () => {
    mutationIndex = 0;
    stateIndex = 0;
    refIndex = 0;
    const tree = Page();
    return { tree, checkout, render, mutations, notices };
  };
  return render();
}

function findElement(node, predicate) {
  if (!node || typeof node !== 'object') return undefined;
  if (predicate(node)) return node;
  return React.Children.toArray(node.props?.children).map((child) => findElement(child, predicate)).find(Boolean);
}

test('actual checkout caller carries recorded status and verified cashier into the receipt', () => {
  const sale = { id: 'sale-test', number: 'POS-TEST', soldAt: '2026-11-16T17:00:00Z',
    status: 'REFUNDED', createdById: 'cashier-test', channel: 'MOSTRADOR',
    tableLabel: 'Mesa 4', customerName: null, notes: 'Nota interna',
    items: [{ product: { name: 'Producto' }, quantity: '1', unitPrice: '35000.25', totalPrice: '35000.25' }],
    payments: [], subtotal: '35000.25', total: '35000.25', discount: '0' };
  const { checkout } = renderPageWorkspace('', null, { user: { sub: 'cashier-test', fullName: 'Cajero prueba' } });
  const receipt = checkout.createReceiptData(sale);
  assert.equal(receipt.saleStatus, 'REFUNDED');
  assert.deepEqual(receipt.operator, { label: 'Cajero', name: 'Cajero prueba' });
  assert.equal(receipt.total, 35000.25);
  assert.equal(receipt.notes, sale.notes);
  const { checkout: differentViewer } = renderPageWorkspace('', null, { user: { sub: 'another-user', fullName: 'Otro operador' } });
  assert.equal(differentViewer.createReceiptData(sale).operator, null);
  const { checkout: noSession } = renderPageWorkspace();
  assert.equal(noSession.createReceiptData(sale).operator, null);
});

test('the actual POS workspace fieldset freezes every control during save, checkout and cancellation', () => {
  for (const pending of ['', 'save', 'checkout', 'cancel']) {
    const { tree } = renderPageWorkspace(pending);
    assert.equal(tree.type, 'fieldset');
    assert.equal(tree.props.disabled, pending !== '');
    assert.equal(tree.props['data-testid'], 'pos-page');
  }
});

test('the actual page blocks persistence of an inconsistent legacy bill without an explicit adjustment', async () => {
  const { checkout } = renderPageWorkspace('', historicalOrder({ subtotal: 68000, manualCharge: 33000 }));
  await assert.rejects(checkout.persistOrder(), /revisi|guardad|coincid/i);
});

for (const desiredTotal of [68000, null, 34999.99]) {
  test(`explicit desired total ${desiredTotal} can reconcile an inconsistent legacy bill without sending line totals`, async () => {
    const saved = historicalOrder({ subtotal: 68000, manualCharge: 33000 });
    const calls = [];
    const request = async (_path, init) => {
      const body = JSON.parse(init.body);
      calls.push({ method: init.method, body });
      const total = desiredTotal ?? 34999.99;
      return historicalOrder({
        revision: body.expectedRevision + 1,
        subtotal: init.method === 'PATCH' ? 68000 : total,
        manualCharge: init.method === 'PATCH' ? 33000 : Math.max(helpers.toPosMoneyCents(total) - 3499999, 0) / 100,
      });
    };
    const workspace = renderPageWorkspace('', saved, { request });
    const panel = findElement(workspace.tree, (node) => typeof node.props?.onManualSaleTotalChange === 'function');
    if (desiredTotal === null) panel.props.onResetManualSaleTotal();
    else panel.props.onManualSaleTotalChange(helpers.buildPriceInput(desiredTotal));
    const updated = workspace.render();
    const result = await updated.checkout.persistOrder();
    assert.equal(result.subtotal, desiredTotal ?? 34999.99);
    assert.equal(calls[1].body.desiredTotal, desiredTotal);
    assert.equal(Object.hasOwn(calls[1].body.items[0], 'totalPrice'), false);
    assert.equal(calls[1].body.items[0].notes, 'Sin cebolla');
  });
}

test('explicit order selection after 409 fetches a fresh revision instead of trusting the polled card', async () => {
  const stale = historicalOrder();
  const calls = [];
  const workspace = renderPageWorkspace('', stale, {
    reloadRequired: true,
    request: async (url, init) => { calls.push({ url, init }); return historicalOrder({ revision: 12 }); },
  });
  const orders = findElement(workspace.tree, (node) => typeof node.props?.onSelectOrder === 'function');
  await orders.props.onSelectOrder(stale);
  assert.deepEqual(calls, [{ url: `/orders/${stale.id}`, init: undefined }]);
  const updated = workspace.render();
  const metadata = findElement(updated.tree, (node) => Array.isArray(node.props?.orderIssues));
  assert.equal(metadata.props.orderIssues.some((issue) => /recarga/i.test(issue)), false);
});

test('the workspace remains frozen until an explicit conflict reload has completed', async () => {
  let release;
  const saved = historicalOrder();
  const workspace = renderPageWorkspace('', saved, {
    reloadRequired: true,
    request: () => new Promise((resolve) => { release = resolve; }),
  });
  const orders = findElement(workspace.tree, (node) => typeof node.props?.onSelectOrder === 'function');
  const reload = orders.props.onSelectOrder(saved);
  assert.equal(workspace.render().tree.props.disabled, true);
  release(historicalOrder({ revision: 12 }));
  await reload;
  assert.equal(workspace.render().tree.props.disabled, false);
});

test('selecting a paid ticket and returning through the original card preserves the unsaved cart', async () => {
  const saved = historicalOrder();
  const workspace = renderPageWorkspace('', saved);
  const cart = findElement(workspace.tree, node => typeof node.props?.onUpdateQuantity === 'function');
  cart.props.onUpdateQuantity(saved.items[0].productId, 4);
  const before = workspace.render();
  const dirtyCart = findElement(before.tree, node => typeof node.props?.onUpdateQuantity === 'function').props.cart;
  const list = findElement(before.tree, node => typeof node.props?.onSelectPaidOrder === 'function');
  list.props.onSelectPaidOrder('paid-other');
  const viewingPaid = workspace.render();
  assert.equal(findElement(viewingPaid.tree, node => node.props?.orderId === 'paid-other').props.orderId, 'paid-other');
  assert.equal(findElement(viewingPaid.tree, node => typeof node.props?.onUpdateQuantity === 'function'), undefined);
  await findElement(viewingPaid.tree, node => typeof node.props?.onSelectOrder === 'function').props.onSelectOrder(saved);
  const restored = workspace.render();
  assert.deepEqual(findElement(restored.tree, node => typeof node.props?.onUpdateQuantity === 'function').props.cart, dirtyCart);
});

test('completed receipt retains the final total without carrying it into the next order', () => {
  const h = renderPageWorkspace('', historicalOrder());
  const receipt = {saleId:'sale-test',total:99000,payments:[{amount:99000}],subtotal:99000,discount:0};
  h.checkout.onReceiptReady(receipt);
  h.checkout.resetWorkspace();
  const result = h.render();
  const metric = tree => findElement(tree, node => 'saleTotal' in (node.props ?? {}) && 'occupiedTablesCount' in node.props);
  assert.equal(metric(result.tree).props.saleTotal,99000);
  assert.equal(metric(result.tree).props.completed,true);
  const panel=findElement(result.tree,node=>node.props?.receipt?.saleId==='sale-test');
  assert.ok(panel);
  panel.props.onClose();
  assert.equal(metric(h.render().tree).props.saleTotal,0);
  h.checkout.onReceiptReady(receipt);
  const again=h.render();
  findElement(again.tree,node=>typeof node.props?.onNewOrder==='function').props.onNewOrder();
  assert.equal(metric(h.render().tree).props.saleTotal,0);
});

test('the total metric follows the selected paid order, not the empty or unrelated editable cart', () => {
  for (const subtotal of [68000, undefined]) {
    const workspace = renderPageWorkspace('', historicalOrder(), { paidSubtotal: subtotal });
    const metric = tree => findElement(tree, node => 'saleTotal' in (node.props ?? {}) && 'occupiedTablesCount' in node.props);
    const before = metric(workspace.tree).props.saleTotal;
    findElement(workspace.tree, node => typeof node.props?.onSelectPaidOrder === 'function').props.onSelectPaidOrder('paid-other');
    const viewing = workspace.render();
    assert.equal(metric(viewing.tree).props.saleTotal, subtotal ?? null);
    findElement(viewing.tree, node => node.props?.orderId === 'paid-other' && typeof node.props?.onClose === 'function').props.onClose();
    assert.equal(metric(workspace.render().tree).props.saleTotal, before);
  }
});

test('the actual POS never advertises an unapproved or incomplete delivery quote as free/calculated', () => {
  for (const result of [
    { pricingStatus: 'LOCAL_FREE', canCheckout: false, finalFee: 0 },
    { pricingStatus: 'AUTO_PRICED', finalFee: 5000 },
    { pricingStatus: 'AUTO_PRICED', canCheckout: true, finalFee: null },
    { pricingStatus: 'AUTO_PRICED', canCheckout: true, finalFee: 5000, requiresManualQuote: true },
    { pricingStatus: 'PROVIDER_UNAVAILABLE', canCheckout: false, reasonCode: 'ORIGIN_COORDINATES_MISSING', finalFee: null },
  ]) {
    const workspace = renderPageWorkspace();
    findElement(workspace.tree, node => typeof node.props?.onOrderTypeChange === 'function').props.onOrderTypeChange('DELIVERY');
    workspace.mutations[1].onSuccess({ result, requestKey: '' });
    const tree = workspace.render().tree;
    const delivery = findElement(tree, node => node.props?.deliverySlot)?.props.deliverySlot.props;
    assert.equal(delivery.deliveryShouldShowFee, false);
    assert.equal(delivery.deliveryCanCheckout, false);
    assert.doesNotMatch(delivery.deliveryVisualState.label, /^(Gratis|Calculada)$/);
    assert.equal(workspace.notices.some(notice => notice.kind === 'success'), false);
    assert.equal(workspace.notices.at(-1).kind, 'warning');
    if (result.reasonCode === 'ORIGIN_COORDINATES_MISSING') {
      assert.match(delivery.deliveryVisualState.message, /ubicación del local/);
      assert.doesNotMatch(delivery.deliveryVisualState.message, /Reintenta/);
    }
  }
});

test('cancelling navigation to another open ticket from paid details preserves the unsaved original workspace', async () => {
  const saved = historicalOrder();
  const workspace = renderPageWorkspace('', saved);
  findElement(workspace.tree, node => typeof node.props?.onUpdateQuantity === 'function').props.onUpdateQuantity(saved.items[0].productId, 4);
  const draft = findElement(workspace.render().tree, node => typeof node.props?.onUpdateQuantity === 'function').props.cart;
  findElement(workspace.render().tree, node => typeof node.props?.onSelectPaidOrder === 'function').props.onSelectPaidOrder('paid-other');
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  let confirmations = 0;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { confirm: () => { confirmations++; return false; } } });
  try {
    await findElement(workspace.render().tree, node => typeof node.props?.onSelectOrder === 'function').props.onSelectOrder({ ...saved, id: 'another-open-ticket' });
    assert.equal(confirmations, 1);
    const paidDetails = findElement(workspace.render().tree, node => node.props?.orderId === 'paid-other');
    assert.ok(paidDetails);
    paidDetails.props.onClose();
    assert.deepEqual(findElement(workspace.render().tree, node => typeof node.props?.onUpdateQuantity === 'function').props.cart, draft);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else delete globalThis.window;
  }
});
