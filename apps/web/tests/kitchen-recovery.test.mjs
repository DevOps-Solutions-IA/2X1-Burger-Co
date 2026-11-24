import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
function client(fetcher) {
  const filename = new URL('../src/lib/api.ts', import.meta.url).pathname;
  const source = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }, fileName: filename,
  }).outputText;
  const timers = new Map();
  let next = 0;
  const window = { location: { origin: 'http://127.0.0.1:3301' }, dispatchEvent() {},
    setTimeout(fn, ms) { const id = ++next; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); } };
  const loaded = { exports: {} };
  vm.runInThisContext(`(function(require,module,exports,window,fetch,setTimeout,clearTimeout){${source}\n})`, { filename })(
    require, loaded, loaded.exports, window, fetcher, window.setTimeout, window.clearTimeout,
  );
  return { api: loaded.exports, timers };
}

test('refresh is bounded and transient failure does not grant a session', async () => {
  let signal;
  const c = client((_url, init) => new Promise((_resolve, reject) => {
    signal = init.signal;
    signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  }));
  const pending = c.api.tryRefreshToken();
  assert.ok(signal, 'refresh must have its own bounded abort signal');
  const timer = [...c.timers.values()].find((entry) => entry.ms <= 15000);
  assert.ok(timer, 'bounded refresh timer is required');
  timer.fn();
  assert.equal(await pending, false);
  assert.equal(c.api.getAccessToken(), null);
});

test('transient refresh error on SSE reconnect schedules a bounded retry', async () => {
  const c = client(async (url) => new Response('{}', { status: url.endsWith('/auth/refresh') ? 503 : 401 }));
  c.api.setAccessToken('synthetic-test-token');
  const stop = c.api.subscribeOperationalStream(() => {});
  await new Promise(setImmediate);
  assert.ok([...c.timers.values()].some((entry) => entry.ms === 1500), 'transient failures must not leave SSE permanently closed');
  stop();
  assert.equal(c.timers.size, 0);
});

test('a stream without heartbeats is aborted and reconnects rather than claiming open forever', async () => {
  let controller;
  const c = client(async (_url, init) => {
    const body = new ReadableStream({ start(value) { controller = value; } });
    init.signal.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')));
    return new Response(body);
  });
  c.api.setAccessToken('synthetic-test-token');
  const statuses = [];
  const stop = c.api.subscribeOperationalStream(() => {}, (status) => statuses.push(status));
  await new Promise(setImmediate);
  const watchdog = [...c.timers.values()].find((entry) => entry.ms === 45000);
  assert.ok(watchdog, 'heartbeat watchdog must exist');
  watchdog.fn();
  await new Promise(setImmediate);
  assert.ok(statuses.includes('open'));
  assert.notEqual(statuses.at(-1), 'open');
  assert.ok([...c.timers.values()].some((entry) => entry.ms === 1500));
  stop();
});
