import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const React = require('react');
const root = path.resolve(import.meta.dirname, '../src');
function load(relative, mocks = {}) {
  const filename = path.join(root, relative);
  const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    fileName: filename,
  });
  const module = { exports: {} };
  vm.runInThisContext(`(function(require, module, exports) {${outputText}\n})`, { filename })(
    (name) => mocks[name] ?? (name.startsWith('@/features/cash/')
      ? load(`${name.replace('@/', '')}.ts`)
      : name.startsWith('.') ? load(`${path.relative(root, path.resolve(path.dirname(filename), name))}.ts`)
        : require(name)), module, module.exports,
  );
  return module.exports;
}
const user = { roles: ['cashier'], permissions: ['cash.read', 'sales.read', 'orders.update'] };
const order = {
  id: 'order-1', number: 'CMD-1', status: 'PAID', cashSessionId: 'cash-1',
  orderCheckout: null, whatsappDeliveryOrder: null, sale: { id: 'sale-1', status: 'PAID' },
};
const sale = {
  id: 'sale-1', number: 'V-1', status: 'PAID', soldAt: '2026-11-01T12:00:00Z',
  channel: 'MOSTRADOR', total: 68000, subtotal: 68000, cashSessionId: 'cash-1',
  orderTicketId: order.id, orderTicket: order, conversion: null,
  items: [{ quantity: 1, unitPrice: 35000, totalPrice: 35000, product: { name: 'Burger' } }],
};
function elements(node, predicate) {
  if (!node || typeof node !== 'object') return [];
  return [...(predicate(node) ? [node] : []),
    ...React.Children.toArray(node.props?.children).flatMap((child) => elements(child, predicate))];
}
const textOf = (node) => typeof node === 'string' ? node :
  React.Children.toArray(node?.props?.children).map(textOf).join(' ');

// Execute the actual page and its event handlers; only hooks, UI leaves and I/O are isolated.
function workspace({ selected = sale, actor = user, request, pending = false, receiptPreview } = {}) {
  let stateIndex = 0;
  let refIndex = 0;
  const states = [];
  const refs = [];
  const calls = [];
  const navigations = [];
  const invalidations = [];
  const errors = [];
  const receiptCalls = [];
  const toastErrors = [];
  const mutations = [];
  const mocks = new Proxy({
    '@/features/settings/automatic-whatsapp-notices': { noticeReasonLabel: () => null },
    react: {
      useEffect: () => {},
      useState: (initial) => {
        const index = stateIndex++;
        if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
        return [states[index], (value) => { states[index] = typeof value === 'function' ? value(states[index]) : value; }];
      },
      useRef: (initial) => {
        const index = refIndex++;
        refs[index] ??= { current: initial };
        return refs[index];
      },
    },
    '@tanstack/react-query': {
      useQueryClient: () => ({ invalidateQueries: async ({ queryKey }) => { invalidations.push(queryKey[0]); } }),
      useQuery: ({ queryKey }) => ({
        data: queryKey[0] === 'sales' ? [selected] : queryKey[0] === 'cash-current'
          ? { id: 'cash-1', status: 'OPEN' } : queryKey[0] === 'cash-history' || queryKey[0] === 'tables' ? [] : {},
        isLoading: false,
      }),
      useMutation: (options) => {
        const mutation = { ...options, isPending: pending, mutate: async () => {
          try {
            const response = await options.mutationFn();
            await options.onSuccess?.(response);
          } catch (error) { errors.push(error); options.onError?.(error); }
        } };
        mutations.push(mutation);
        return mutation;
      },
    },
    'next/navigation': { useRouter: () => ({ push: (url) => navigations.push(url) }) },
    '@/features/auth/auth-provider': { useAuth: () => ({ user: actor }) },
    '@/lib/api': { apiFetch: async (url, init) => {
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body) : undefined });
      if (request) return request(url, init);
      if (!init?.method) return url.startsWith('/sales/') ? selected : { ...order, ...selected.orderTicket };
      return { success: true, orderTicket: { id: order.id, number: order.number } };
    } },
    '@/lib/format': { formatCurrency: String, formatDate: String, formatDateTime: String },
    '@/lib/receipt-number': { formatReceiptNumber: String },
    '@/lib/sale-receipt-preview': { openSaleReceiptPdf: async (id) => {
      receiptCalls.push(id);
      await receiptPreview?.(id);
    } },
    sonner: { toast: { success() {}, error(message) { toastErrors.push(message); } } },
  }, { get: (target, name) => target[name] ?? (name.startsWith('@/components/') ?
    new Proxy({}, { get: (_target, key) => key }) : undefined) });
  const Page = load('app/(app)/cash/page.tsx', mocks).default;
  const render = () => {
    stateIndex = 0;
    refIndex = 0;
    mutations.length = 0;
    return Page();
  };
  let tree = render();
  elements(tree, (node) => node.props?.['aria-label'] === 'Ver detalle de la venta')[0].props.onClick();
  tree = render();
  return { tree, render, calls, navigations, invalidations, errors, mutations, receiptCalls, toastErrors };
}
function fillReason(view, reason = '  Cobro prematuro de comanda  ') {
  const field = elements(view.tree, (node) => node.type === 'Textarea').at(-1);
  assert.ok(field, 'recovery requires an audit reason');
  field.props.onChange({ target: { value: reason } });
  view.tree = view.render();
}
function recoveryButton(view) {
  return elements(view.tree, (node) => node.type === 'Button' &&
    /^(Reabrir comanda|Recuperar como comanda|Restaurar comanda original)$/.test(textOf(node)))[0];
}

test('paid POS order reopens the existing order, never calls legacy conversion', async () => {
  const view = workspace();
  fillReason(view);
  const legacyType = elements(view.tree, (node) => node.type === 'Select' && node.props.value === 'DINE_IN')[0];
  if (legacyType) {
    legacyType.props.onChange({ target: { value: 'COUNTER' } });
    view.tree = view.render();
  }
  await recoveryButton(view).props.onClick();
  assert.deepEqual(view.calls.filter((call) => call.method === 'POST'), [{
    url: '/orders/order-1/reopen', method: 'POST', body: { reason: 'Cobro prematuro de comanda', expectedSaleId: 'sale-1' },
  }]);
  assert.deepEqual(view.navigations, ['/pos?orderId=order-1']);
});

test('paid POS order asks only for a reason, not a replacement type or table', () => {
  const view = workspace();
  assert.ok(recoveryButton(view)?.props.disabled);
  assert.equal(elements(view.tree, (node) => node.type === 'Select' && node.props.value === 'DINE_IN').length, 0);
});

test('both cash receipt buttons delegate to the protected PDF preview and surface popup failures', async () => {
  const view = workspace({ receiptPreview: async () => { throw new Error('Popup bloqueado'); } });
  const buttons = elements(view.tree, (node) => node.type === 'Button' &&
    (node.props['aria-label'] === 'Abrir comprobante' || textOf(node).trim() === 'Abrir comprobante'));
  assert.equal(buttons.length, 2);
  for (const button of buttons) await button.props.onClick();
  assert.deepEqual(view.receiptCalls, ['sale-1', 'sale-1']);
  assert.deepEqual(view.toastErrors, ['Popup bloqueado', 'Popup bloqueado']);
  assert.deepEqual(view.calls, []);
});

test('source conversion restores the original sale, while its final receipt reopens the current order', async () => {
  const source = { ...sale, id: 'source-1', status: 'CANCELLED', orderTicketId: null, orderTicket: null,
    conversion: { orderTicket: order } };
  const view = workspace({ selected: source });
  fillReason(view);
  await recoveryButton(view).props.onClick();
  assert.deepEqual(view.calls.filter((call) => call.method === 'POST').map((call) => call.url),
    ['/sales/source-1/reopen-converted-order']);
});

test('legacy standalone sale can still convert without sending new prices or totals', async () => {
  const view = workspace({ selected: { ...sale, orderTicket: null, orderTicketId: null } });
  elements(view.tree, (node) => node.type === 'Select' && node.props.value === 'DINE_IN')[0]
    .props.onChange({ target: { value: 'COUNTER' } });
  view.tree = view.render();
  fillReason(view);
  await recoveryButton(view).props.onClick();
  const post = view.calls.find((call) => call.method === 'POST');
  assert.deepEqual(post, { url: '/sales/sale-1/convert-to-order', method: 'POST',
    body: { type: 'COUNTER', reason: 'Cobro prematuro de comanda' } });
});

for (const status of ['PENDING', 'CANCELLED', 'REFUNDED', undefined]) {
  test(`standalone sale ${status} cannot be recovered as a paid sale`, () => {
    const view = workspace({ selected: { ...sale, status, orderTicketId: null, orderTicket: null } });
    const button = recoveryButton(view);
    assert.ok(!button || button.props.disabled);
    assert.equal(elements(view.tree, (node) => node.props?.['aria-label'] === 'Recuperar como comanda').length, 0);
  });
}

for (const actor of [null, { roles: ['waiter'], permissions: ['orders.update'] },
  { roles: ['cashier'], permissions: ['cash.read', 'sales.read'] }]) {
  test(`reopen is denied without both operator role and orders.update (${JSON.stringify(actor)})`, async () => {
    const view = workspace({ actor });
    const button = recoveryButton(view);
    assert.ok(!button || button.props.disabled);
    // Also exercise mutation validation, rather than relying on a disabled DOM control.
    await view.mutations.at(-1).mutate();
    assert.equal(view.calls.filter((call) => call.method === 'POST').length, 0);
  });
}

for (const reason of ['', '       ', '1234567', '  corto  ']) {
  test(`invalid audit reason ${JSON.stringify(reason)} never reaches a mutation`, async () => {
    const view = workspace();
    fillReason(view, reason);
    const button = recoveryButton(view);
    assert.equal(button.props.disabled, true);
    await button.props.onClick();
    assert.equal(view.calls.filter((call) => call.method === 'POST').length, 0);
  });
}

for (const evidence of [
  { orderCheckout: { status: 'FINANCIAL_REVIEW_REQUIRED', paymentIntents: [] } },
  { orderCheckout: { status: 'READY', paymentIntents: [{ status: 'UNKNOWN_RESULT' }] } },
  { whatsappDeliveryOrder: { paymentStatus: 'UNKNOWN_RESULT' } },
  { whatsappDeliveryOrder: { paymentStatus: 'MANUAL_REVIEW' } },
  { orderCheckout: { status: 'PAYMENT_VERIFIED', paymentIntents: [{ status: 'SUCCEEDED' }] } },
  { orderCheckout: { status: 'CONFIRMED', paymentIntents: [] } },
  { whatsappDeliveryOrder: { paymentStatus: 'PAID', onlinePaymentProvider: 'BOLD' } },
  { whatsappDeliveryOrder: { paymentStatus: 'PAID', providerPaymentId: 'fixture-provider-payment' } },
]) {
  test(`fresh uncertain payment evidence blocks recovery (${JSON.stringify(evidence)})`, async () => {
    const view = workspace({ request: async (url) => url.startsWith('/sales/') ? sale : { ...order, ...evidence } });
    fillReason(view);
    await recoveryButton(view).props.onClick();
    assert.equal(view.calls.filter((call) => call.method === 'POST').length, 0);
    assert.match(view.errors.at(-1)?.message ?? '', /revisi|incierto|UNKNOWN_RESULT|REQUIRES_REVIEW/i);
  });
}

for (const [evidence, code] of [
  [{ whatsappDeliveryOrder: { paymentStatus: 'MANUAL_REVIEW' } }, 'FINANCIAL_REVIEW_REQUIRED'],
  [{ orderCheckout: { status: 'PAYMENT_VERIFIED', paymentIntents: [{ status: 'SUCCEEDED' }] } }, 'CANONICAL_PAYMENT_RECOVERY_REQUIRES_REVIEW'],
  [{ whatsappDeliveryOrder: { paymentStatus: 'PAID', onlinePaymentProvider: 'BOLD' } }, 'PROVIDER_PAYMENT_RECOVERY_REQUIRES_REVIEW'],
]) {
  test(`cash never presents ${code} as manually recoverable`, () => {
    const view = workspace({ selected: { ...sale, orderTicket: { ...order, ...evidence } } });
    assert.equal(recoveryButton(view), undefined);
    assert.equal(elements(view.tree, (node) => node.props?.['aria-label'] === 'Reabrir comanda').length, 0);
    assert.ok(elements(view.tree, (node) => node.props?.role === 'alert').some((node) => textOf(node).includes(code)));
  });
}

test('stale paid card cannot mutate an order already reopened by another operator', async () => {
  const view = workspace({ request: async (url) => url.startsWith('/sales/') ? sale : { ...order, status: 'OPEN' } });
  fillReason(view);
  await recoveryButton(view).props.onClick();
  assert.equal(view.calls.filter((call) => call.method === 'POST').length, 0);
  assert.deepEqual(view.navigations, []);
});

test('two immediate clicks send one POST and refresh every affected operational cache', async () => {
  const view = workspace();
  fillReason(view);
  const button = recoveryButton(view);
  await Promise.all([button.props.onClick(), button.props.onClick()]);
  assert.equal(view.calls.filter((call) => call.method === 'POST').length, 1);
  for (const key of ['sales', 'tables', 'orders-active', 'reports-operational', 'cash-current',
    'cash-daily-summary', 'cash-close-checklist', 'cash-operational-log', 'inventory-stock', 'inventory-movements']) {
    assert.ok(view.invalidations.includes(key), `missing refresh: ${key}`);
  }
});

const recovery = load('features/cash/sale-recovery.ts');
const executeRecovery = (overrides = {}) => recovery.recoverSale({
  sale, actor: user, cashSessionId: 'cash-1', reason: 'Cobro prematuro de comanda',
  conversion: { type: 'COUNTER', tableId: '' }, state: { busy: false, unknownResults: new Set() },
  request: async (url, init) => init?.method ? { success: true, orderTicket: order } : url.startsWith('/sales/') ? sale : order,
  ...overrides,
});

test('direct paid receipt takes precedence over conversion metadata without changing persisted amounts', async () => {
  const linked = { ...sale, manualCharge: 33000, discount: 0, deliveryFee: 8500,
    conversion: { orderTicket: { ...order, id: 'old-order' } } };
  const before = structuredClone(linked);
  const calls = [];
  await executeRecovery({ sale: linked, request: async (url, init) => {
    calls.push({ url, init });
    return init?.method ? { success: true, orderTicket: order } : url.startsWith('/sales/') ? linked : order;
  } });
  assert.equal(calls.at(-1).url, '/orders/order-1/reopen');
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), { reason: 'Cobro prematuro de comanda', expectedSaleId: 'sale-1' });
  assert.deepEqual(linked, before);
});

for (const current of [undefined, 'different-cash']) {
  test(`closed or different cash session ${current} cannot send any request`, async () => {
    let calls = 0;
    await assert.rejects(executeRecovery({ cashSessionId: current, request: async () => { calls++; } }), /caja/i);
    assert.equal(calls, 0);
  });
}

test('a standalone legacy dine-in sale requires a table even if the handler is invoked directly', async () => {
  let calls = 0;
  await assert.rejects(executeRecovery({
    sale: { ...sale, orderTicketId: null, orderTicket: null },
    conversion: { type: 'DINE_IN', tableId: '' }, request: async () => { calls++; },
  }), /mesa/i);
  assert.equal(calls, 0);
});

for (const status of [403, 409]) {
  test(`HTTP ${status} does not fall back to conversion or navigate to POS`, async () => {
    const view = workspace({ request: async (url, init) => {
      if (init?.method) throw Object.assign(new Error('canonical rejection'), { status });
      return url.startsWith('/sales/') ? sale : order;
    } });
    fillReason(view);
    await recoveryButton(view).props.onClick();
    assert.deepEqual(view.calls.filter((call) => call.method === 'POST').map((call) => call.url), ['/orders/order-1/reopen']);
    assert.deepEqual(view.navigations, []);
    assert.equal(view.mutations.at(-1).retry, false);
  });
}

for (const response of [null, { success: false }, { success: true, orderTicket: { id: 'other-order', number: 'CMD-2' } }]) {
  test(`incompatible recovery response blocks another monetary request (${JSON.stringify(response)})`, async () => {
    const state = { busy: false, unknownResults: new Set() };
    let posts = 0;
    const request = async (url, init) => {
      if (init?.method) { posts++; return response; }
      return url.startsWith('/sales/') ? sale : order;
    };
    await assert.rejects(executeRecovery({ state, request }), /UNKNOWN_RESULT/);
    await assert.rejects(executeRecovery({ state, request }), /UNKNOWN_RESULT/);
    assert.equal(posts, 1);
  });
}

test('preflight transport failure never marks a monetary result as unknown or sends a POST', async () => {
  const state = { busy: false, unknownResults: new Set() };
  await assert.rejects(executeRecovery({ state, request: async () => { throw new Error('GET failed'); } }), /GET failed/);
  assert.equal(state.busy, false);
  assert.equal(state.unknownResults.size, 0);
  await executeRecovery({ state });
});

test('missing direct order relation is blocked instead of treated as a standalone legacy sale', async () => {
  let calls = 0;
  await assert.rejects(executeRecovery({ sale: { ...sale, orderTicket: null }, request: async () => { calls++; } }), /vínculo/i);
  assert.equal(calls, 0);
});

test('lost POST response blocks another attempt, including after closing and reopening the detail', async () => {
  const view = workspace({ request: async (url, init) => {
    if (init?.method === 'POST') throw Object.assign(new Error('response lost'), { status: 0 });
    return url.startsWith('/sales/') ? sale : order;
  } });
  fillReason(view);
  await recoveryButton(view).props.onClick();
  view.tree = view.render();
  assert.equal(recoveryButton(view).props.disabled, true);
  assert.ok(elements(view.tree, (node) => node.props?.role === 'alert')
    .some((node) => /UNKNOWN_RESULT/.test(textOf(node))));
  elements(view.tree, (node) => node.props?.['aria-label'] === 'Cerrar detalle de venta')[0].props.onClick();
  view.tree = view.render();
  elements(view.tree, (node) => node.props?.['aria-label'] === 'Ver detalle de la venta')[0].props.onClick();
  view.tree = view.render();
  fillReason(view);
  await recoveryButton(view).props.onClick();
  assert.equal(view.calls.filter((call) => call.method === 'POST').length, 1);
  assert.match(view.errors.at(-1)?.message ?? '', /UNKNOWN_RESULT|incierto/i);
});
