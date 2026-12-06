import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';

const require = createRequire(import.meta.url);
function load(path, overrides = {}) {
  const module = { exports: {} };
  const source = ts.transpileModule(readFileSync(new URL('../src/' + path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInThisContext(`(function(require,module,exports){${source}\n})`)(name => {
    if (Object.hasOwn(overrides, name)) return overrides[name];
    if (name.startsWith('./')) return load(path.slice(0, path.lastIndexOf('/') + 1) + name.slice(2) + '.ts', overrides);
    return require(name);
  }, module, module.exports);
  return module.exports;
}
const contracts = () => load('features/pos/whatsapp-receipt.contracts.ts');
const session = { enabled: true, connectionState: 'CONNECTED', qrDataUrl: null, businessPhone: '***1234' };

test('receipt destination needs physical connection and exact canonical phone', () => {
  const { canRequestReceipt: can } = contracts();
  assert.equal(can(session, '+57 300 000 1999', '3000001999'), true);
  for (const canonical of [undefined, '', '3000001888', 'abc3000001999']) assert.equal(can(session, '3000001999', canonical), false);
  for (const next of [undefined, { ...session, enabled: false }, { ...session, connectionState: 'DISCONNECTED' }]) {
    assert.equal(can(next, '3000001999', '3000001999'), false);
  }
});

test('session projection forbids local QR and unmasked business phone', () => {
  const { receiptSessionSchema: schema } = contracts();
  assert.equal(schema.safeParse(session).success, true);
  assert.equal(schema.safeParse({ ...session, qrDataUrl: 'data:image/png;base64,secret' }).success, false);
  assert.equal(schema.safeParse({ ...session, businessPhone: '573000001999' }).success, false);
});

test('queued receipt never becomes success or provider acceptance; reasons are allowlisted', () => {
  const { receiptRequestSchema: schema, receiptResultMessage: message } = contracts();
  for (const status of ['APPROVAL_PENDING', 'BLOCKED', 'ALREADY_REQUESTED', 'UNKNOWN_RESULT']) {
    const result = schema.parse({ success: false, queued: true, status, sent: false, reason: 'token=secret raw-provider' });
    assert.equal(result.sent, false);
    assert.doesNotMatch(message(result), /secret|raw-provider/);
    assert.match(message(result), /No enviado/);
  }
  assert.match(message(schema.parse({ success: false, queued: true, status: 'APPROVAL_PENDING', sent: false, reason: 'PENDING' })), /aprobaci/);
  for (const patch of [{ success: true }, { sent: true }, { status: 'SENT' }]) {
    assert.equal(schema.safeParse({ success: false, queued: false, status: 'BLOCKED', sent: false, reason: 'OFF', ...patch }).success, false);
  }
});

test('approval schema and eligibility enforce pending version, expiration and admin write permission', () => {
  const c = load('features/settings/transactional-whatsapp-approvals.contracts.ts');
  const now = Date.now();
  const row = { id: 'approval-1', scope: 'whatsapp_transactional:invoice', status: 'APPROVAL_PENDING', version: 3,
    expiresAt: new Date(now + 60000).toISOString(), createdAt: new Date(now).toISOString() };
  const admin = { sub: 'admin', roles: ['admin'], permissions: ['settings.read', 'settings.update'] };
  assert.equal(c.approvalsSchema.parse([row]).length, 1);
  assert.equal(c.canApproveTransactional(admin, row, now), true);
  assert.equal(c.canApproveTransactional(admin, { ...row, status: 'APPROVAL_REQUIRED' }, now), true);
  for (const actor of [null, { ...admin, roles: ['supervisor'] }, { ...admin, permissions: ['settings.read'] }]) {
    assert.equal(c.canApproveTransactional(actor, row, now), false);
  }
  assert.equal(c.canApproveTransactional(admin, { ...row, status: 'APPROVED' }, now), false);
  assert.equal(c.canApproveTransactional(admin, { ...row, scope: 'whatsapp_notification' }, now), false);
  assert.equal(c.canApproveTransactional(admin, { ...row, scope: 'unknown' }, now), false);
  assert.equal(c.approvalScopeLabel(row.scope), 'Comprobante de compra');
  assert.equal(c.canApproveTransactional(admin, { ...row, expiresAt: new Date(now - 1).toISOString() }, now), false);
  assert.equal(c.approvalsSchema.safeParse([{ ...row, version: -1 }]).success, false);
});

function nodes(node, predicate) {
  if (Array.isArray(node)) return node.flatMap(child => nodes(child, predicate));
  if (!node || typeof node !== 'object') return [];
  return [...(predicate(node) ? [node] : []), ...nodes(node.props?.children, predicate)];
}

test('receipt component retains pending result, offers only global configuration and never auto-closes', () => {
  let requests = 0, closed = 0;
  const pending = { success: false, queued: true, status: 'APPROVAL_PENDING', sent: false, reason: 'token=secret' };
  const { PosWhatsappReceiptModal: Component } = load('features/pos/PosWhatsappReceiptModal.tsx', {
    'next/link': { default: 'a' },
    '@/components/ui/badge': { Badge: 'span' }, '@/components/ui/button': { Button: 'button' },
    '@/components/ui/card': { Card: 'section' }, '@/components/ui/field': { Field: 'label' },
    '@/components/ui/input': { Input: 'input' },
    '@/components/ui/status-banner': { StatusBanner: ({ title, description }) => require('react').createElement('p', null, title, description) },
    '@/lib/money-format': { formatMoney: () => '$1' }, '@/lib/receipt-number': { formatReceiptNumber: () => '1' },
    './hooks/usePosWhatsappReceipt': { usePosWhatsappReceipt: () => ({
      session: { data: session, refetch() {}, isFetching: false, isError: false },
      canRequest: false, result: pending, pending: false, request() { requests++; },
    }) },
  });
  const tree = Component({ lastReceipt: { saleId: 'sale-1', saleNumber: '1', total: 1 }, receiptWhatsappPhone: '3000001999',
    canonicalCustomerPhone: '3000001999', onReceiptWhatsappPhoneChange() {}, onClose() { closed++; } });
  const html = renderToStaticMarkup(tree);
  assert.match(html, /pendiente de aprobación/);
  assert.match(html, /No enviado/);
  assert.match(html, /settings#whatsapp/);
  assert.doesNotMatch(html, /token=secret|<img|Desvincular|Actualizar QR|Enviando comprobante/);
  assert.equal(nodes(tree, node => node.type === 'button' && node.props.children === 'Solicitar aprobación')[0].props.disabled, true);
  assert.equal(requests, 0);
  assert.equal(closed, 0);
});

function hookView(post = () => ({ success: false, queued: true, status: 'APPROVAL_PENDING', sent: false, reason: 'PENDING' })) {
  const calls = [], refs = [];
  let cursor = 0, config, queryConfig;
  const query = { data: session, isError: false, isFetching: false };
  let sale = 'sale-1', user = { sub: 'operator', roles: ['cashier'], permissions: ['sales.read'] };
  const mutation = { isPending: false, async mutate(command) {
    try { const result = await config.mutationFn(command); config.onSuccess(result, command); }
    catch (error) { config.onError(error, command); }
  } };
  const { usePosWhatsappReceipt } = load('features/pos/hooks/usePosWhatsappReceipt.ts', {
    react: { useState: () => [0, () => {}], useRef(initial) { const i = cursor++; return refs[i] ??= { current: initial }; } },
    '@tanstack/react-query': { useQuery(value) { queryConfig = value; return query; }, useMutation(value) { config = value; return mutation; } },
    '@/features/auth/auth-provider': { useAuth: () => ({ user, loading: false }) },
    '../whatsapp-receipt.contracts': contracts(),
    '@/lib/api': { apiFetch: async (url, init, options) => { calls.push({ url, init, options }); return init?.method === 'POST' ? post() : session; } },
  });
  return { calls, query, mutation, render(phone = '3000001999', canonical = '3000001999') {
    cursor = 0; return usePosWhatsappReceipt(sale, phone, canonical);
  }, queryConfig: () => queryConfig, config: () => config, setSale(value) { sale = value; }, setUser(value) { user = value; } };
}

test('receipt hook uses read-only session proxy and POST contract; queued stays approval pending and duplicate locked', async () => {
  const view = hookView();
  let hook = view.render();
  await view.queryConfig().queryFn({ signal: new AbortController().signal });
  assert.equal(view.calls[0].url, '/whatsapp/session');
  assert.equal(view.calls[0].init.method, undefined);
  assert.equal(hook.canRequest, true);
  hook.request();
  await new Promise(resolve => setImmediate(resolve));
  hook = view.render();
  assert.equal(hook.result.status, 'APPROVAL_PENDING');
  assert.equal(hook.result.sent, false);
  assert.equal(hook.canRequest, false);
  hook.request();
  assert.equal(view.calls.length, 2);
  assert.equal(view.calls[1].url, '/whatsapp/sales/sale-1/send-receipt');
  assert.deepEqual(JSON.parse(view.calls[1].init.body), { phone: '3000001999' });
  assert.equal(view.calls[1].options.skipAuthRefresh, true);
  assert.equal(view.config().retry, false);
});

test('receipt transport or invalid success stays uncertain; actor, sale and phone changes fail closed', async () => {
  for (const post of [() => { throw new Error('provider secret'); }, () => ({ success: true, sent: true })]) {
    const view = hookView(post);
    view.render().request();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(view.render().result.status, 'UNKNOWN_RESULT');
    assert.equal(view.render().canRequest, false);
    view.setSale('sale-2');
    assert.equal(view.render().result, undefined);
    assert.equal(view.render('3000001888').canRequest, false);
    view.query.isError = true;
    assert.equal(view.render().canRequest, false);
    view.query.isError = false;
    view.query.isFetching = true;
    assert.equal(view.render().canRequest, false);
    view.query.isFetching = false;
    view.setUser(null);
    assert.equal(view.render().canRequest, false);
  }
});

function approvalView({ role = 'admin', post = async () => ({}) } = {}) {
  const actor = { sub: 'actor', roles: [role], permissions: ['settings.read', 'settings.update'] };
  const row = { id: 'approval/1', scope: 'whatsapp_transactional:invoice', status: 'APPROVAL_REQUIRED', version: 3,
    expiresAt: new Date(Date.now() + 60000).toISOString(), createdAt: new Date().toISOString() };
  let cursor = 0, config, queryConfig;
  const slots = [], calls = [], invalidations = [];
  const query = { data: [row], isFetching: false, isPending: false, isError: false, refetch: async () => {} };
  const mutation = { isPending: false, async mutate(value) {
    try { await config.mutationFn(value); await config.onSuccess?.(); }
    catch (error) { config.onError?.(error); }
  } };
  const { TransactionalWhatsappApprovals: Component } = load('features/settings/TransactionalWhatsappApprovals.tsx', {
    react: {
      useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = initial;
        return [slots[i], value => { slots[i] = value; }]; },
      useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
    },
    '@tanstack/react-query': {
      useQuery(value) { queryConfig = value; return query; }, useMutation(value) { config = value; return mutation; },
      useQueryClient: () => ({ invalidateQueries: async value => invalidations.push(value) }),
    },
    '@/features/auth/auth-provider': { useAuth: () => ({ user: actor, loading: false }) },
    '@/components/ui/button': { Button: 'button' }, '@/components/ui/card': { Card: 'section' }, '@/components/ui/badge': { Badge: 'span' },
    '@/lib/api': { apiFetch: async (url, init, options) => { calls.push({ url, init, options }); return init?.method === 'PATCH' ? post() : [row]; } },
  });
  return { query, row, calls, invalidations, config: () => config, queryConfig: () => queryConfig,
    render() { cursor = 0; const wrapper = Component(); return wrapper ? wrapper.type(wrapper.props) : null; },
  };
}

test('approvals component requires confirmation, admin update, current version and no expired row; never sends', async () => {
  const view = approvalView();
  let tree = view.render();
  await view.queryConfig().queryFn({ signal: new AbortController().signal });
  assert.equal(view.calls[0].url, '/settings/whatsapp/approvals');
  const button = () => nodes(tree, node => node.type === 'button' && node.props.children === 'Aprobar solicitud')[0];
  assert.equal(button().props.disabled, true);
  nodes(tree, node => node.type === 'input')[0].props.onChange({ target: { checked: true } });
  tree = view.render();
  assert.equal(button().props.disabled, false);
  button().props.onClick();
  await new Promise(resolve => setImmediate(resolve));
  tree = view.render();
  assert.equal(button().props.disabled, true);
  assert.equal(view.calls[1].url, '/settings/whatsapp/approvals/approval%2F1/approve');
  assert.equal(view.calls[1].init.method, 'PATCH');
  assert.deepEqual(JSON.parse(view.calls[1].init.body), { expectedVersion: 3, confirmed: true });
  assert.equal(view.calls[1].options.skipAuthRefresh, true);
  assert.equal(view.invalidations.length, 1);
  assert.equal(view.config().retry, false);
  const html = renderToStaticMarkup(tree);
  assert.match(html, /Aprobación registrada|pendientes/);
  assert.match(html, /aprobación no confirma la entrega|envío se confirmará por separado/);
  assert.doesNotMatch(html, /provider-secret-scope|enviado correctamente/i);
  for (const role of ['supervisor', 'cashier']) {
    const other = approvalView({ role }); const output = other.render();
    if (role === 'cashier') assert.equal(output, null);
    else assert.equal(nodes(output, node => node.type === 'input')[0].props.disabled, true);
  }
});

test('approval conflicts and transport uncertainty remain locked and sanitized; freshness rechecked on click', async () => {
  const view = approvalView({ post: async () => { throw new Error('token=provider-secret'); } });
  let tree = view.render();
  nodes(tree, node => node.type === 'input')[0].props.onChange({ target: { checked: true } });
  tree = view.render();
  view.row.expiresAt = new Date(Date.now() - 1000).toISOString();
  await view.config().mutationFn(view.row).then(() => assert.fail('expired approval accepted'), () => {});
  assert.equal(view.calls.length, 0);
  view.row.expiresAt = new Date(Date.now() + 60000).toISOString();
  tree = view.render();
  nodes(tree, node => node.type === 'button' && node.props.children === 'Aprobar solicitud')[0].props.onClick();
  await new Promise(resolve => setImmediate(resolve));
  tree = view.render();
  const html = renderToStaticMarkup(tree);
  assert.match(html, /resultado incierto/);
  assert.doesNotMatch(html, /token=provider-secret/);
  assert.equal(nodes(tree, node => node.type === 'button' && node.props.children === 'Aprobar solicitud')[0].props.disabled, true);
  assert.equal(view.invalidations.length, 0);
});
