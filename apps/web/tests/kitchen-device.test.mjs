import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '../src/features/kitchen');
const flush = async () => { for (let turn = 0; turn < 15; turn++) await Promise.resolve(); };

function load(name, dependencies = {}, globals = {}) {
  const filename = path.join(root, `${name}.ts`);
  const source = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(`(function(require,module,exports){${source}\n})`, globals, { filename })(dependency => {
    if (Object.hasOwn(dependencies, dependency)) return dependencies[dependency];
    return dependency.startsWith('./') ? load(dependency.slice(2), dependencies, globals) : require(dependency);
  }, module, module.exports);
  return module.exports;
}

const key = value => Buffer.from(value).toString('hex').padEnd(32, '0');
const order = (id, openedAt = '2026-12-06T12:00:00Z') => ({
  id: key(id), type: 'COUNTER', openedAt, kitchenPendingSince: null, kitchenRoundId: key(`round-${id}`),
  table: null, notes: null, counterLabel: `Mostrador ${key(id).slice(0, 8)}`, waiterLabel: null,
  items: [{ id: key(`item-${id}`), quantity: '1', notes: 'sin cebolla',
    modifiersSnapshot: [], product: { name: 'Burger' } }],
});
const snapshot = (sessionKey, orders = []) => ({
  cashState: sessionKey ? 'OPEN' : 'CLOSED', sessionKey: sessionKey ? key(sessionKey) : null,
  timing: { attention: 20, delayed: 25 }, orders,
});

function harness(t) {
  let result;
  let cleanup;
  let counter = 0;
  const timers = new Map();
  const events = new Map();
  const documentEvents = new Map();
  const navigator = { onLine: true };
  const requests = [];
  const fakeWindow = {
    setTimeout(callback, ms) { timers.set(++counter, { callback, ms }); return counter; },
    clearTimeout(id) { timers.delete(id); },
    addEventListener(name, handler) { events.set(name, handler); },
    removeEventListener(name) { events.delete(name); },
  };
  const document = {
    visibilityState: 'visible',
    addEventListener(name, handler) { documentEvents.set(name, handler); },
    removeEventListener(name) { documentEvents.delete(name); },
  };
  const { useKitchenDeviceQueue } = load('useKitchenDeviceQueue', { react: {
    useState(initial) { result = initial; return [result, value => { result = value; }]; },
    useEffect(effect) { cleanup = effect(); },
  } }, {
    window: fakeWindow, navigator, document, AbortController,
    fetch(url, options) {
      return new Promise((resolve, reject) => requests.push({ url, options, resolve, reject }));
    },
  });
  useKitchenDeviceQueue();
  t.after(() => {
    cleanup();
    assert.equal(events.size, 0);
    assert.equal(documentEvents.size, 0);
    assert.equal(timers.size, 0);
  });
  return {
    requests,
    result: () => result,
    event(name, args) { events.get(name)(args); },
    setOnline(online) { navigator.onLine = online; events.get(online ? 'online' : 'offline')(); },
    runTimer(ms) {
      const match = [...timers].find(([, timer]) => timer.ms === ms);
      assert.ok(match, `Expected timer at ${ms} ms`);
      timers.delete(match[0]);
      match[1].callback();
    },
    async respond(status, payload, request = requests.at(-1)) {
      request.resolve({ status, ok: status >= 200 && status < 300, json: async () => payload });
      await flush();
    },
  };
}

test('same-origin requests preserve gateway access and poll across cash lifecycle', async t => {
  const h = harness(t);
  const [{ url, options }] = h.requests;
  assert.equal(url, '/api/kitchen-display/snapshot');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.cache, 'no-store');
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers['X-Kitchen-Display-Contract'], 'unified-kitchen-v3');
  await h.respond(200, snapshot('cash-A', [order('old')]));
  assert.equal(h.result().orders[0].id, key('old'));
  assert.equal(h.result().orders[0].items[0].quantity, 1);
  const firstContinuity = h.result().continuityKey;

  h.runTimer(4000);
  await h.respond(200, snapshot(null));
  assert.equal(h.result().cashState, 'CLOSED');
  assert.equal(h.result().orders.length, 0);
  assert.ok(h.result().continuityKey > firstContinuity);
  const closedContinuity = h.result().continuityKey;

  h.runTimer(4000);
  await h.respond(200, snapshot('cash-B'));
  assert.equal(h.result().sessionKey, key('cash-B'));
  assert.ok(h.result().continuityKey > closedContinuity);
  assert.equal(h.result().version, 3);
});

test('ambiguity, stale reads and network loss discard previous device snapshots', async t => {
  const h = harness(t);
  await h.respond(200, snapshot('cash-A'));
  const first = h.result().continuityKey;
  h.runTimer(4000);
  await h.respond(409, { code: 'KITCHEN_CASH_SESSION_AMBIGUOUS' });
  assert.equal(h.result().state, 'ambiguous');
  assert.equal(h.result().orders, undefined);
  h.runTimer(4000);
  await h.respond(409, { code: 'KITCHEN_CASH_SESSION_CHANGED' });
  assert.equal(h.result().state, 'changing');
  h.runTimer(4000);
  await h.respond(200, snapshot('cash-B'));
  assert.ok(h.result().continuityKey > first);
  h.runTimer(4000);
  const oldRequest = h.requests.at(-1);
  h.setOnline(false);
  assert.equal(h.result().state, 'unavailable');
  assert.equal(h.result().orders, undefined);
  assert.equal(oldRequest.options.signal.aborted, true);
  h.setOnline(true);
  await h.respond(200, snapshot('cash-C'));
  await h.respond(200, snapshot('cash-B'), oldRequest);
  assert.equal(h.result().sessionKey, key('cash-C'));
  h.runTimer(12000);
  assert.equal(h.result().state, 'unavailable');
  assert.equal(h.result().orders, undefined);
});

test('authorization or throttling errors clear the board and retry instead of opening a login or pairing flow', async t => {
  const h = harness(t);
  await h.respond(200, snapshot('cash-A', [order('old')]));
  for (const status of [401, 403, 429]) {
    h.runTimer(4000);
    await h.respond(status, null);
    assert.equal(h.result().state, 'unavailable');
    assert.equal(h.result().orders, undefined);
  }
  h.event('pageshow', { persisted: true });
  await h.respond(200, snapshot('cash-A', [order('new')]));
  assert.equal(h.result().orders[0].id, key('new'));
});

test('incompatible snapshots fail closed and cannot replace the currently confirmed queue', async t => {
  const h = harness(t);
  await h.respond(200, snapshot('cash-A'));
  for (const invalid of [
    { ...snapshot(null), cashState: 'OPEN' },
    snapshot(null, [order('old')]),
    snapshot('cash-A', [order('second', '2026-12-06T14:00:00Z'), order('first')]),
    { ...snapshot('cash-A'), timing: { attention: 30, delayed: 25 } },
    snapshot('cash-A', [order('duplicate'), order('duplicate')]),
    snapshot('cash-A', [{ ...order('old'), customerName: 'Unexpected' }]),
    snapshot('cash-A', [{ ...order('old'), id: 'internal-id' }]),
    { ...snapshot('cash-A'), sessionKey: 'internal-id' },
    snapshot('cash-A', [{ ...order('old'), items: [{
      ...order('old').items[0], modifiersSnapshot: [{ label: 'Extra queso', payment: 'Unexpected' }],
    }] }]),
  ]) {
    h.runTimer(4000);
    await h.respond(200, invalid);
    assert.equal(h.result().state, 'unavailable');
    assert.equal(h.result().orders, undefined);
  }
});

test('public Cocina accepts the Mostrador display name only on eligible order types', () => {
  const { parseKitchenDeviceSnapshot } = load('useKitchenDeviceQueue', { react: {} });
  const named = { ...order('named'), counterCustomerLabel: 'Ana de Prueba' };
  assert.equal(parseKitchenDeviceSnapshot(snapshot('cash-A', [named])).orders[0].counterCustomerLabel, 'Ana de Prueba');
  assert.equal(parseKitchenDeviceSnapshot(snapshot('cash-A', [{ ...named, type: 'DELIVERY', counterLabel: null, counterCustomerLabel: 'Ana' }])).orders[0].counterCustomerLabel, 'Ana');
  for (const payload of [
    { ...named, type: 'DINE_IN' },
    { ...named, customerName: 'otro dato' },
    { ...named, counterCustomerLabel: 'ana@example.invalid' },
  ]) assert.throws(() => parseKitchenDeviceSnapshot(snapshot('cash-A', [payload])));
});
