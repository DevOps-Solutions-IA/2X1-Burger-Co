import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';

const require = createRequire(import.meta.url);
const root = new URL('../src/features/pos/', import.meta.url);
function load(name, overrides = {}) {
  const module = { exports: {} };
  const source = ts.transpileModule(readFileSync(new URL(name, root), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInThisContext(`(function(require,module,exports){${source}\n})`)(dependency => {
    if (Object.hasOwn(overrides, dependency)) return overrides[dependency];
    if (dependency.startsWith('./')) return load(dependency.slice(2) + '.ts', overrides);
    return require(dependency);
  }, module, module.exports);
  return module.exports;
}
const actor = (overrides = {}) => ({ sub: 'operator', roles: ['cashier'], permissions: ['orders.read', 'orders.update'], ...overrides });
const scope = (overrides = {}) => ({ orderId: 'order-1', revision: 3, type: 'TAKEAWAY', ...overrides });
const preview = (overrides = {}) => ({ orderId: 'order-1', revision: 3, eventType: 'READY_FOR_PICKUP',
  body: 'Tu pedido *está listo*.', recipientMasked: '***1234', blockers: [], status: 'READY', sent: false, ...overrides });
const contracts = () => load('customer-notification.contracts.ts');

test('notification RBAC and types fail closed; write also needs read and update', () => {
  const c = contracts();
  for (const role of ['admin', 'supervisor', 'cashier']) assert.equal(c.canReadCustomerNotification(actor({ roles: [role] }), scope()), true);
  for (const value of [null, actor({ roles: ['delivery'] }), actor({ roles: ['waiter'] }), actor({ permissions: [] })]) {
    assert.equal(c.canReadCustomerNotification(value, scope()), false);
    assert.equal(c.canRequestCustomerNotification(value, scope()), false);
  }
  assert.equal(c.canReadCustomerNotification(actor({ permissions: ['orders.read'] }), scope()), false);
  for (const type of ['DINE_IN', 'COUNTER']) assert.equal(c.canReadCustomerNotification(actor(), scope({ type })), false);
  assert.equal(c.canRequestCustomerNotification(actor({ permissions: ['orders.read'] }), scope()), false);
  assert.equal(c.canRequestCustomerNotification(actor({ permissions: ['orders.update'] }), scope()), false);
  for (const revision of [-1, 1.5, NaN]) assert.equal(c.canReadCustomerNotification(actor(), scope({ revision })), false);
});

test('preview schema validates identity, revision, event type, false sent and masked recipient', () => {
  const { parseCustomerNotificationReadiness: parse } = contracts();
  assert.equal(parse(preview(), scope()).body, preview().body);
  assert.equal(parse(preview({ recipientMasked: null, status: 'BLOCKED', blockers: ['PHONE_MISSING'] }), scope()).status, 'BLOCKED');
  for (const data of [preview({ orderId: 'other' }), preview({ revision: 2 }), preview({ eventType: 'IN_TRANSIT' }),
    preview({ sent: true }), preview({ recipientMasked: '5551234567' }), preview({ blockers: 'OFF' }), preview({ status: 'SENT' }), {}]) {
    assert.throws(() => parse(data, scope()));
  }
  assert.equal(parse(preview({ eventType: 'IN_TRANSIT' }), scope({ type: 'DELIVERY' })).eventType, 'IN_TRANSIT');
  assert.equal(parse(preview({ body: '', status: 'BLOCKED', blockers: ['ORDER_CANCELLED'] }), scope()).body, '');
  for (const data of [preview({ body: '' }), preview({ body: '', status: 'BLOCKED', blockers: [] }),
    preview({ body: '', status: 'UNKNOWN_RESULT', blockers: ['UNKNOWN'] })]) assert.throws(() => parse(data, scope()));
});

test('request schema never treats approval, blocked or uncertain results as sent', () => {
  const { parseCustomerNotificationResult: parse } = contracts();
  for (const status of ['BLOCKED', 'APPROVAL_PENDING', 'ALREADY_REQUESTED', 'UNKNOWN_RESULT']) {
    assert.equal(parse({ orderId: 'order-1', status, sent: false, blockers: [] }, scope()).sent, false);
  }
  for (const data of [{ orderId: 'other', status: 'APPROVAL_PENDING', sent: false, blockers: [] },
    { orderId: 'order-1', status: 'SENT', sent: true, blockers: [] }]) assert.throws(() => parse(data, scope()));
});

test('query identity isolates actor, permissions, order and revision', () => {
  const { customerNotificationKey: key } = contracts();
  assert.deepEqual(key(actor(), scope()), key(actor({ permissions: [...actor().permissions].reverse() }), scope()));
  for (const next of [actor({ sub: 'other' }), actor({ permissions: ['orders.read'] }), actor({ roles: ['admin'] })]) {
    assert.notDeepEqual(key(next, scope()), key(actor(), scope()));
  }
  assert.notDeepEqual(key(actor(), scope()), key(actor(), scope({ revision: 4 })));
});

test('bold tokenization supports only literal text and strong, never HTML or links', () => {
  const { customerNotificationBodyParts: parts } = contracts();
  assert.deepEqual(parts('Hola *cliente* <img src=x onerror=alert(1)>'), [
    { text: 'Hola ', bold: false }, { text: 'cliente', bold: true }, { text: ' <img src=x onerror=alert(1)>', bold: false },
  ]);
  assert.deepEqual(parts('*sin cierre'), [{ text: '*sin cierre', bold: false }]);
});

test('attempt gate blocks duplicate submits and uncertainty for the same actor/order/revision', () => {
  const gate = contracts().createCustomerNotificationRequestGate();
  assert.equal(gate.reserve('scope'), true);
  assert.equal(gate.reserve('scope'), false);
  assert.equal(gate.get('scope').status, 'UNKNOWN_RESULT');
  gate.settle('scope', { orderId: 'order-1', status: 'APPROVAL_PENDING', sent: false, blockers: [] });
  assert.equal(gate.reserve('scope'), false);
  assert.equal(gate.reserve('new-scope'), true);
});

function elements(node, predicate) {
  if (Array.isArray(node)) return node.flatMap(child => elements(child, predicate));
  if (!node || typeof node !== 'object') return [];
  return [...(predicate(node) ? [node] : []), ...elements(node.props?.children, predicate)];
}
function textOf(node) {
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return node && typeof node === 'object' ? textOf(node.props?.children) : typeof node === 'string' ? node : '';
}
function buttonView({ user = actor(), data = preview(), post, props = scope() } = {}) {
  let currentUser = user, currentProps = props, cursor = 0;
  const slots = [], effects = [], configs = [], calls = [], invalidations = [];
  const query = { data: undefined, isError: false, isSuccess: false, isFetching: false, isLoading: true,
    async refetch() { await fetchPreview(); } };
  const dialog = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
  const trigger = { focused: false, focus() { this.focused = true; } };
  const React = require('react');
  const request = { isPending: false };
  const { PosCustomerNotificationButton: Component } = load('PosCustomerNotificationButton.tsx', {
    react: { ...React, useId: () => 'notification-test',
      useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
        return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }]; },
      useRef(initial) { const i = cursor++; if (!(i in slots)) slots[i] = { current: initial }; return slots[i]; },
      useEffect(fn) { effects.push(fn); },
    },
    '@/components/ui/button': { Button: 'button' },
    '@/features/auth/auth-provider': { useAuth: () => ({ user: currentUser, loading: false }) },
    '@tanstack/react-query': {
      useQueryClient: () => ({ cancelQueries: value => { invalidations.push(['cancel', value]); }, invalidateQueries: value => { invalidations.push(['invalidate', value]); } }),
      useQuery(config) { configs.push(config); return query; },
      useMutation(config) { Object.assign(request, { config, async mutateAsync(variables) {
        request.isPending = true;
        try { const result = await config.mutationFn(variables); await config.onSuccess?.(result, variables); return result; }
        catch (error) { await config.onError?.(error, variables); throw error; }
        finally { request.isPending = false; }
      } }); return request; },
    },
    '@/lib/api': { apiFetch: async (url, init, options) => {
      calls.push({ url, init, options });
      return init?.method === 'POST' ? (post ? post() : { orderId: props.orderId, status: 'APPROVAL_PENDING', sent: false, blockers: [] }) : data;
    } },
  });
  function render() {
    cursor = 0; effects.length = 0;
    const tree = Component(currentProps);
    for (const node of elements(tree, node => node.type === 'dialog')) node.props.ref.current = dialog;
    for (const node of elements(tree, node => node.type === 'button' && node.props.ref)) node.props.ref.current = trigger;
    return tree;
  }
  async function fetchPreview() {
    const config = configs.at(-1);
    assert.equal(config.enabled, true);
    query.data = await config.queryFn({ signal: new AbortController().signal });
    Object.assign(query, { isSuccess: true, isError: false, isFetching: false, isLoading: false });
  }
  async function open() {
    elements(render(), node => node.props?.['data-testid'] === 'pos-customer-notification-open')[0].props.onClick({ currentTarget: trigger });
    render(); effects.forEach(effect => effect());
    await fetchPreview();
    return render();
  }
  function confirm() {
    assert.equal(elements(render(), node => node.type === 'input' && node.props.type === 'checkbox').length, 0);
    return render();
  }
  async function submit() {
    await elements(render(), node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
    return render();
  }
  return { render, open, confirm, submit, fetchPreview, query, calls, configs, request, effects, dialog, trigger, invalidations,
    setActor(value) { currentUser = value; }, setProps(value) { currentProps = value; } };
}

test('component only queries after opening with authorization; native modal has labels, Escape and close', async () => {
  for (const user of [null, actor({ roles: ['waiter'] }), actor({ permissions: ['orders.read'] })]) {
    const view = buttonView({ user });
    assert.equal(view.render(), null);
    assert.equal(view.configs.at(-1).enabled, false);
    assert.equal(view.calls.length, 0);
  }
  const view = buttonView(); view.render();
  assert.equal(view.configs.at(-1).enabled, false);
  const tree = await view.open(), node = elements(tree, node => node.type === 'dialog')[0];
  assert.equal(view.dialog.open, true);
  assert.ok(node.props['aria-labelledby']);
  assert.ok(node.props['aria-describedby']);
  assert.equal(view.configs.at(-1).retry, false);
  assert.equal(view.request.config.retry, false);
  node.props.onCancel({ preventDefault() {} });
  assert.equal(view.dialog.open, false);
  assert.equal(view.trigger.focused, true);
  assert.equal(view.configs.at(-1).gcTime, 0);
});

test('preview body renders safe React bold and literal escaped HTML without external recipient actions', async () => {
  const view = buttonView({ data: preview({ body: 'Hola *cliente* <img src=x onerror=alert(1)>' }) });
  const html = renderToStaticMarkup(await view.open());
  assert.match(html, /<strong>cliente<\/strong>/);
  assert.match(html, /&lt;img/);
  assert.ok(!/<img|dangerouslySetInnerHTML|wa\.me|tel:/.test(html));
  assert.match(html, /\*\*\*1234/);
});

test('unknown/already requested/business-blocked previews cannot POST, even with manual handler invocation', async () => {
  for (const data of [preview({ status: 'UNKNOWN_RESULT' }), preview({ status: 'ALREADY_REQUESTED' }),
    preview({ status: 'BLOCKED', blockers: ['ORDER_CANCELLED'], body: '' })]) {
    const view = buttonView({ data }); await view.open(); view.confirm(); await view.submit();
    assert.equal(view.calls.filter(call => call.init?.method === 'POST').length, 0);
  }
});

test('domain blocked empty body omits the message preview and shows the server blocker', async () => {
  const view = buttonView({ data: preview({ body: '', status: 'BLOCKED', blockers: ['ORDER_CANCELLED'] }) });
  const tree = await view.open();
  assert.equal(elements(tree, node => node.props?.['aria-label'] === 'Vista previa del mensaje').length, 0);
  assert.match(textOf(tree), /pedido está cancelado/);
  assert.ok(!textOf(tree).includes('ORDER_CANCELLED'));
});

test('blocker labels are operational Spanish and never expose unknown raw codes', async () => {
  const { customerNotificationBlockerLabel: label } = contracts();
  for (const code of ['CUSTOMER_NOTIFICATION_SEND_DISABLED', 'WHATSAPP_ACCOUNT_BINDING_REQUIRED', 'CONSENT_REVOKED',
    'KILL_SWITCH_ACTIVE', 'GLOBAL_PAUSED', 'WHATSAPP_POLICY_UNAVAILABLE', 'DELIVERY_IN_TRANSIT_EVIDENCE_REQUIRED',
    'ORDER_ALREADY_HANDED_OVER', 'NOTIFICATION_RECONCILIATION_REQUIRED']) {
    assert.equal(typeof label(code), 'string');
    assert.ok(!label(code).includes(code));
  }
  assert.equal(label('PRIVATE_UNRECOGNIZED_CODE'), 'Este aviso requiere revisión del responsable.');
  assert.equal(label('SOFIA_COMMAND_POLICY_BLOCKED'), 'La política actual no permite solicitar este aviso.');
  const view = buttonView({ data: preview({ status: 'BLOCKED', blockers: ['PRIVATE_UNRECOGNIZED_CODE'] }) });
  const text = textOf(await view.open());
  assert.ok(!text.includes('PRIVATE_UNRECOGNIZED_CODE'));
  assert.match(text, /requiere revisión del responsable/);
});

test('trigger and confirmation distinguish takeaway readiness, delivery transit and suppressed audit', async () => {
  assert.match(textOf(buttonView().render()), /Avisar: listo/);
  const delivery = buttonView({ props: scope({ type: 'DELIVERY' }), data: preview({ eventType: 'IN_TRANSIT' }) });
  assert.match(textOf(delivery.render()), /Avisar: en camino/);
  const blocked = buttonView({ data: preview({ status: 'BLOCKED', blockers: ['CUSTOMER_NOTIFICATION_SEND_DISABLED'] }) });
  assert.match(textOf(await blocked.open()), /Aviso no disponible/);
});

test('blocked preview cannot submit; ready preview uses a single explicit click, never claims sent or retries', async () => {
  const blocked = buttonView({ data: preview({ status: 'BLOCKED', blockers: ['CUSTOMER_NOTIFICATION_SEND_DISABLED'] }) });
  await blocked.open(); await blocked.submit();
  assert.equal(blocked.calls.filter(call => call.init?.method === 'POST').length, 0);
  const view = buttonView(); const initial = await view.open();
  assert.equal(elements(initial, node => node.type === 'input' && node.props.type === 'checkbox').length, 0);
  assert.ok(!textOf(initial).includes('Actualizar estado'));
  assert.equal(view.configs.at(-1).refetchInterval, 15000);
  assert.equal(view.calls.filter(call => call.init?.method === 'POST').length, 0);
  const tree = await view.submit();
  const posts = view.calls.filter(call => call.init?.method === 'POST');
  assert.equal(posts.length, 1);
  assert.deepEqual(JSON.parse(posts[0].init.body), { eventType: 'READY_FOR_PICKUP', expectedRevision: 3, confirmed: true });
  assert.equal(posts[0].options.skipAuthRefresh, true);
  assert.match(textOf(tree), /Solicitud pendiente de aprobación/);
  assert.match(textOf(tree), /aún no confirmado como enviado/);
  await view.submit();
  assert.equal(view.calls.filter(call => call.init?.method === 'POST').length, 1);
});

test('stale query session, revision or actor change cannot post using an old preview', async () => {
  const view = buttonView(); await view.open(); view.confirm();
  view.setProps(scope({ revision: 4 }));
  const tree = view.render();
  assert.ok(!textOf(tree).includes('Tu pedido'));
  await view.submit();
  assert.equal(view.calls.filter(call => call.init?.method === 'POST').length, 0);
  view.effects.forEach(effect => effect());
  assert.equal(view.dialog.open, false);
  const other = buttonView(); await other.open(); other.confirm();
  other.setActor(actor({ sub: 'another' })); other.render(); await other.submit();
  assert.equal(other.calls.filter(call => call.init?.method === 'POST').length, 0);
});

test('POST uncertainty never enables blind resend and late responses do not appear for another actor', async () => {
  const view = buttonView({ post: async () => { throw new Error('PRIVATE_BACKEND_DETAIL'); } });
  await view.open(); view.confirm();
  const tree = await view.submit();
  assert.match(textOf(tree), /sin confirmar/);
  assert.ok(!textOf(tree).includes('PRIVATE_BACKEND_DETAIL'));
  await view.submit();
  assert.equal(view.calls.filter(call => call.init?.method === 'POST').length, 1);
  let resolve;
  const late = buttonView({ post: () => new Promise(done => { resolve = done; }) });
  await late.open(); late.confirm(); const pending = late.submit();
  await Promise.resolve();
  late.setActor(actor({ sub: 'different' })); late.render();
  resolve({ orderId: 'order-1', status: 'APPROVAL_PENDING', sent: false, blockers: [] });
  await pending;
  assert.ok(!textOf(late.render()).includes('Solicitud pendiente de aprobación'));
});

test('expired previews and reopened stale cache never permit a request', async () => {
  const expired = buttonView(); await expired.open(); expired.confirm();
  expired.query.data.fetchedAt = Date.now() - 61_000;
  await expired.submit();
  assert.equal(expired.calls.filter(call => call.init?.method === 'POST').length, 0);
  assert.match(textOf(expired.render()), /vista previa venció/);
  const reopened = buttonView();
  let tree = await reopened.open();
  elements(tree, node => node.type === 'dialog')[0].props.onCancel({ preventDefault() {} });
  tree = reopened.render();
  elements(tree, node => node.props?.['data-testid'] === 'pos-customer-notification-open')[0].props.onClick({ currentTarget: reopened.trigger });
  tree = reopened.render();
  assert.ok(!textOf(tree).includes('Tu pedido'));
  reopened.confirm(); await reopened.submit();
  assert.equal(reopened.calls.filter(call => call.init?.method === 'POST').length, 0);
});

test('double submit and close while pending cannot cause a duplicate request; close remains enabled', async () => {
  let resolve;
  const view = buttonView({ post: () => new Promise(done => { resolve = done; }) });
  await view.open(); view.confirm();
  const first = view.submit(), second = view.submit();
  await Promise.resolve();
  assert.equal(view.calls.filter(call => call.init?.method === 'POST').length, 1);
  const tree = view.render();
  const close = elements(tree, node => node.props?.['aria-label'] === 'Cerrar aviso al cliente')[0];
  assert.ok(!close.props.disabled);
  close.props.onClick();
  assert.equal(view.dialog.open, false);
  resolve({ orderId: 'order-1', status: 'UNKNOWN_RESULT', sent: false, blockers: [] });
  await first; await second;
  await view.open(); view.confirm(); await view.submit();
  assert.equal(view.calls.filter(call => call.init?.method === 'POST').length, 1);
});

test('invalid POST acknowledgement becomes uncertainty, never success or retry', async () => {
  for (const result of [{ orderId: 'wrong-order', status: 'APPROVAL_PENDING', sent: false, blockers: [] },
    { orderId: 'order-1', status: 'SENT', sent: true, blockers: [] }, {}]) {
    const view = buttonView({ post: async () => result });
    await view.open(); view.confirm(); const tree = await view.submit();
    assert.match(textOf(tree), /Resultado sin confirmar/);
    await view.submit();
    assert.equal(view.calls.filter(call => call.init?.method === 'POST').length, 1);
  }
});

test('GET passes abort signal and rejects mismatched or malformed identity instead of displaying the body', async () => {
  for (const data of [preview({ orderId: 'other' }), preview({ revision: 2 }), preview({ sent: true }), {}]) {
    const view = buttonView({ data });
    await assert.rejects(view.open());
    view.query.isError = true;
    const tree = view.render();
    assert.ok(!textOf(tree).includes('Tu pedido'));
    assert.equal(view.calls[0].init.signal instanceof AbortSignal, true);
    assert.equal(view.calls.filter(call => call.init?.method === 'POST').length, 0);
  }
});
