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

const order = (id, openedAt = '2026-12-06T12:00:00Z') => ({
  id, number: id, type: 'COUNTER', status: 'IN_PREPARATION', revision: 1,
  servedAt: null, openedAt, updatedAt: openedAt, table: null, notes: null, items: [],
});
const snapshot = (sessionKey, items = [], previousPending = 0) => ({
  cashState: sessionKey ? 'OPEN' : 'CLOSED', sessionKey, previousPending, timing: { attention: 20, delayed: 25 },
  queue: { items, total: items.length, page: 1, limit: 10000, snapshotComplete: true },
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

test('device requests use only the same-origin cookie and poll across cash lifecycle', async t => {
  const h = harness(t);
  const [{ url, options }] = h.requests;
  assert.equal(url, '/api/kitchen-display/snapshot');
  assert.equal(options.credentials, 'same-origin');
  assert.equal(options.cache, 'no-store');
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers, undefined);
  await h.respond(200, snapshot('cash-A', [{ ...order('old'), items: [{ id: 'burger-item', productId: 'burger',
    quantity: 1, notes: null, modifiersSnapshot: [], product: { name: 'Burger', code: 'BURG' } }] }]));
  assert.equal(h.result().orders[0].id, 'old');
  const firstContinuity = h.result().continuityKey;

  h.runTimer(4000);
  await h.respond(200, snapshot(null, [], 2));
  assert.equal(h.result().cashState, 'CLOSED');
  assert.equal(h.result().orders.length, 0);
  assert.equal(h.result().previousPending, 2);
  assert.ok(h.result().continuityKey > firstContinuity);
  const closedContinuity = h.result().continuityKey;

  h.runTimer(4000);
  await h.respond(200, snapshot('cash-B', [], 2));
  assert.equal(h.result().sessionKey, 'cash-B');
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
  assert.equal(h.result().sessionKey, 'cash-C');
  h.runTimer(12000);
  assert.equal(h.result().state, 'unavailable');
  assert.equal(h.result().orders, undefined);
});

test('missing credentials permit compatibility fallback only before a device was authorized', async t => {
  const missing = harness(t);
  await missing.respond(401, null);
  assert.equal(missing.result().state, 'absent');
  missing.event('pageshow', { persisted: true });
  assert.equal(missing.requests.length, 1);

  const expired = harness(t);
  await expired.respond(403, null);
  assert.equal(expired.result().state, 'denied');

  const revoked = harness(t);
  await revoked.respond(200, snapshot('cash'));
  revoked.runTimer(4000);
  await revoked.respond(401, null);
  assert.equal(revoked.result().state, 'denied');
  assert.equal(revoked.result().orders, undefined);
});

test('incompatible snapshots fail closed and cannot replace the currently confirmed queue', async t => {
  const h = harness(t);
  await h.respond(200, snapshot('cash-A'));
  for (const invalid of [
    { ...snapshot(null), cashState: 'OPEN' },
    snapshot(null, [order('old')]),
    snapshot('cash-A', [order('second', '2026-12-06T14:00:00Z'), order('first')]),
    { ...snapshot('cash-A'), timing: { attention: 30, delayed: 25 } },
  ]) {
    h.runTimer(4000);
    await h.respond(200, invalid);
    assert.equal(h.result().state, 'unavailable');
    assert.equal(h.result().orders, undefined);
  }
});
