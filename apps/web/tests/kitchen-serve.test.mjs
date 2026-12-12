import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const React = require('react');
const root = path.resolve(import.meta.dirname, '../src/features/kitchen');
function elements(node, predicate) {
  if (!node || typeof node !== 'object') return [];
  return [...(predicate(node) ? [node] : []),
    ...React.Children.toArray(node.props?.children).flatMap((child) => elements(child, predicate))];
}
const textOf = (node) => typeof node === 'string' ? node :
  React.Children.toArray(node?.props?.children).map(textOf).join(' ');

function buttonView({ request, onServed, disabled = false,
  user = { roles: ['cashier'], permissions: ['orders.update'] }, loading = false } = {}) {
  let index = 0;
  const states = [];
  const calls = [];
  const invalidations = [];
  const notices = [];
  const queryClient = { invalidateQueries: async ({ queryKey }) => { invalidations.push(queryKey); } };
  const hooks = {
    useState: (initial) => {
      const slot = index++;
      if (!(slot in states)) states[slot] = typeof initial === 'function' ? initial() : initial;
      return [states[slot], (value) => { states[slot] = typeof value === 'function' ? value(states[slot]) : value; }];
    },
    useRef: (value) => {
      const slot = index++;
      states[slot] ??= { current: value };
      return states[slot];
    },
    useId: () => 'serve-error',
  };
  function load(name) {
    const filename = path.join(root, name);
    const source = ts.transpileModule(readFileSync(filename, 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
      fileName: filename,
    }).outputText;
    const module = { exports: {} };
    vm.runInThisContext(`(function(require,module,exports){${source}\n})`, { filename })((dependency) => {
      if (dependency === 'react') return hooks;
      if (dependency === '@tanstack/react-query') return { useQueryClient: () => queryClient };
      if (dependency === 'sonner') return { toast: {
        info: message => notices.push({ tone: 'info', message }),
        warning: message => notices.push({ tone: 'warning', message }),
      } };
      if (dependency === '@/components/ui/button') return { Button: 'button' };
      if (dependency === '@/features/auth/auth-provider') return { useAuth: () => ({ user, loading }) };
      if (dependency === '@/lib/api') return { apiFetch: async (url, init) => {
        calls.push({ url, init });
        return request ? request(url, init) : { id: 'order/1', revision: 5, status: 'PAID', servedAt: '2026-11-04T12:00:00Z', alreadyServed: false };
      } };
      if (dependency === '@/features/settings/automatic-whatsapp-notices') return load('../settings/automatic-whatsapp-notices.ts');
      if (dependency.startsWith('./')) return load(`${dependency.slice(2)}.ts`);
      return require(dependency);
    }, module, module.exports);
    return module.exports;
  }
  const { ServeOrderButton } = load('ServeOrderButton.tsx');
  const props = { orderId: 'order/1', expectedRevision: 4, disabled, onServed };
  const render = () => { index = 0; return ServeOrderButton(props); };
  return { calls, invalidations, notices, props, render,
    button: () => elements(render(), (node) => node.type === 'button')[0],
    alerts: () => elements(render(), (node) => node.props?.role === 'alert').map(textOf),
  };
}

test('SERVIDA sends only MARK_SERVED and the actual revision, then refreshes shared queue', async () => {
  let served = 0;
  const view = buttonView({ onServed: async () => { served++; } });
  assert.equal(textOf(view.button()), 'SERVIDA');
  await view.button().props.onClick();
  assert.equal(view.calls.length, 1);
  assert.equal(view.calls[0].url, '/orders/order%2F1/kitchen-transition');
  assert.equal(view.calls[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(view.calls[0].init.body), { action: 'MARK_SERVED', expectedRevision: 4 });
  assert.ok(view.invalidations.some((key) => key[0] === 'kitchen-tv-queue'));
  assert.equal(served, 1);
  assert.equal(view.button().props.disabled, true);
});

test('synchronous double clicks submit once and pending disables the button', async () => {
  let resolve;
  const view = buttonView({ request: () => new Promise((done) => { resolve = done; }) });
  const oldButton = view.button();
  const pending = oldButton.props.onClick();
  await oldButton.props.onClick();
  assert.equal(view.button().props.disabled, true);
  assert.equal(view.calls.length, 1);
  resolve({ id: 'order/1', revision: 5, status: 'SERVED', servedAt: '2026-11-04T12:00:00Z', alreadyServed: false });
  await pending;
});

for (const status of [0, 409, 403, 500]) {
  test(`failure ${status} is explicit, refetches and never blindly retries same revision`, async () => {
    const view = buttonView({ request: async () => { throw Object.assign(new Error('backend detail'), { status }); } });
    await view.button().props.onClick();
    assert.equal(view.button().props.disabled, true);
    assert.match(view.alerts().join(' '), /actualiza|recarga/i);
    assert.ok(view.invalidations.some((key) => key[0] === 'orders-active'));
    await view.button().props.onClick();
    assert.equal(view.calls.filter(call => call.init.method === 'POST').length, 1);
    assert.equal(view.calls.filter(call => call.init.method === 'GET').length, status === 0 || status >= 500 ? 1 : 0);
    assert.ok(!view.alerts().join(' ').includes('backend detail'));
  });
}

test('disabled and invalid revision never make a request', async () => {
  const view = buttonView({ disabled: true });
  await view.button().props.onClick();
  view.props.disabled = false;
  view.props.expectedRevision = undefined;
  assert.equal(view.button().props.disabled, true);
  await view.button().props.onClick();
  assert.equal(view.calls.length, 0);
});

test('serving preserves PAYMENT_PENDING and accepts the minimal backend response', async () => {
  let served = 0;
  const view = buttonView({
    request: async () => ({ id: 'order/1', revision: 5, status: 'PAYMENT_PENDING',
      servedAt: '2026-11-04T12:00:00Z', alreadyServed: false, type: 'DELIVERY' }),
    onServed: () => { served++; },
  });
  await view.button().props.onClick();
  assert.equal(served, 1);
  assert.deepEqual(view.alerts(), []);
});

test('SERVIDA requires authenticated operational role and orders.update, not just props', async () => {
  for (const options of [
    { user: null }, { loading: true },
    { user: { roles: ['cashier'], permissions: ['orders.read'] } },
    { user: { roles: ['delivery'], permissions: ['orders.update'] } },
  ]) {
    const view = buttonView(options);
    assert.equal(view.button().props.disabled, true);
    await view.button().props.onClick();
    assert.equal(view.calls.length, 0);
  }
  for (const role of ['admin', 'cashier', 'supervisor', 'waiter']) {
    const view = buttonView({ user: { roles: [role], permissions: ['orders.update'] } });
    assert.equal(view.button().props.disabled, false);
    await view.button().props.onClick();
    assert.equal(view.calls.length, 1);
  }
});

test('a failed consumer refresh after successful POST does not offer a duplicate serve', async () => {
  const view = buttonView({ onServed: async () => { throw new Error('consumer refresh failed'); } });
  await view.button().props.onClick();
  assert.equal(view.button().props.disabled, true);
  assert.match(view.alerts().join(' '), /servida.*actualiza|servida.*recarga/i);
  await view.button().props.onClick();
  assert.equal(view.calls.length, 1);
});


test('one SERVIDA gesture never describes a queued or blocked WhatsApp notice as sent', async () => {
  const queued = buttonView({ request: async () => ({
    id: 'order/1', revision: 5, status: 'SERVED', servedAt: new Date().toISOString(),
    alreadyServed: false, notification: { status: 'PENDING', reason: null },
  }) });
  await queued.button().props.onClick();
  assert.equal(queued.notices.length, 1);
  assert.equal(queued.notices[0].tone, 'info');
  assert.match(queued.notices[0].message, /pendiente/i);

  const missing = buttonView({ request: async () => ({
    id: 'order/1', revision: 5, status: 'SERVED', servedAt: new Date().toISOString(),
    alreadyServed: false, notification: { status: 'SUPPRESSED', reason: 'CUSTOMER_PHONE_REQUIRED' },
  }) });
  await missing.button().props.onClick();
  assert.deepEqual(missing.notices, []);
});

test('serving remains one click without extra WhatsApp dialog or approval button', async () => {
  const view = buttonView({ request: async () => ({
    id: 'order/1', revision: 5, status: 'SERVED', servedAt: new Date().toISOString(),
    alreadyServed: false,
  }) });
  await view.button().props.onClick();
  assert.equal(view.calls.length, 1);
  assert.equal(view.notices.length, 0);
  assert.deepEqual(view.alerts(), []);
});


test('committed SERVIDA with HTTP 500 reconciles through a single read, never repeats the mutation', async () => {
  let served = 0;
  const view = buttonView({ request: async (url, init) => {
    if (init.method === 'POST') throw Object.assign(new Error('Prisma error after commit'), { status: 500 });
    assert.equal(url, '/orders/order%2F1/kitchen-service-outcome');
    assert.equal(init.cache, 'no-store');
    return { id: 'order/1', revision: 5, status: 'SERVED', servedAt: '2026-12-05T17:33:03.324Z', kitchenPendingSince: null };
  }, onServed: async () => { served++; } });
  await view.button().props.onClick();
  assert.equal(served, 1);
  assert.deepEqual(view.alerts(), []);
  assert.match(view.notices[0].message, /Estado confirmado/);
  assert.match(view.notices[0].message, /WhatsApp por separado/);
  await view.button().props.onClick();
  assert.deepEqual(view.calls.map(call => call.init.method), ['POST', 'GET']);
});

test('ambiguous outcome fails closed for wrong identity, revision, pending kitchen work or cancellation', async () => {
  const base = { id: 'order/1', revision: 5, status: 'PAID', servedAt: '2026-12-05T17:33:03.324Z', kitchenPendingSince: null };
  for (const change of [{id:'other'}, {revision:4}, {revision:6}, {kitchenPendingSince:'2026-12-05T17:34:00Z'}, {servedAt:null}, {status:'CANCELLED'}]) {
    let served = 0;
    const view = buttonView({ request: async (_, init) => {
      if (init.method === 'POST') throw Object.assign(new Error('lost response'), {status:500});
      return {...base,...change};
    }, onServed: () => { served++; } });
    await view.button().props.onClick();
    assert.equal(served,0);
    assert.match(view.alerts().join(' '), /Resultado incierto/);
    assert.equal(view.calls.filter(x=>x.init.method==='POST').length,1);
  }
});

test('optional customer phone absence produces no operational notification alert', async () => {
  const view = buttonView({ request: async () => ({
    id: 'order/1', revision: 5, status: 'SERVED', servedAt: '2026-11-04T12:00:00Z',
    alreadyServed: false, notification: { status: 'SUPPRESSED', reason: 'CUSTOMER_PHONE_REQUIRED' },
  }) });
  await view.button().props.onClick();
  assert.deepEqual(view.notices, []);
  assert.deepEqual(view.alerts(), []);
  assert.ok(view.invalidations.some(key => key[0] === 'orders-active'));
});
test('actual channel failures still remain visible', async () => {
  const view = buttonView({ request: async () => ({
    id: 'order/1', revision: 5, status: 'SERVED', servedAt: '2026-11-04T12:00:00Z',
    alreadyServed: false, notification: { status: 'SUPPRESSED', reason: 'CHANNEL_UNAVAILABLE' },
  }) });
  await view.button().props.onClick();
  assert.equal(view.notices.length, 1);
  assert.equal(view.notices[0].tone, 'warning');
});
