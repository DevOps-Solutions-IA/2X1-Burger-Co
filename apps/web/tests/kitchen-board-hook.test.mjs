import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, before, test } from 'node:test';
import ts from 'typescript';
import { chromium } from '@playwright/test';

const require = createRequire(import.meta.url);
const hook = path.resolve(import.meta.dirname, '../src/features/kitchen/useKitchenDisplay.ts');
let browser;

// Unit-only DOM fixture: real React, hook, paginator and Chromium layout.
// No production components/CSS, API, database, server or acceptance claims.
function browserModules() {
  const modules = [];
  const ids = new Map();
  function collect(filename) {
    if (ids.has(filename)) return ids.get(filename);
    const id = modules.length;
    ids.set(filename, id);
    modules.push(null);
    const raw = readFileSync(filename, 'utf8');
    const source = filename.endsWith('.ts') ? ts.transpileModule(raw, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText : raw;
    const dependencies = {};
    const resolve = createRequire(filename);
    for (const [, dependency] of source.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const local = path.resolve(path.dirname(filename), `${dependency}.ts`);
      dependencies[dependency] = collect(dependency.startsWith('.') && existsSync(local) ? local : resolve.resolve(dependency));
    }
    modules[id] = { source, dependencies };
    return id;
  }
  const entries = {
    React: collect(require.resolve('react')),
    ReactDOM: collect(require.resolve('react-dom')),
    client: collect(require.resolve('react-dom/client')),
    hook: collect(hook),
  };
  return `(() => {
    const modules = ${JSON.stringify(modules)}, cache = {};
    function load(id) {
      if (cache[id]) return cache[id].exports;
      const module = cache[id] = { exports: {} };
      const { source, dependencies } = modules[id];
      new Function('require', 'module', 'exports', 'process', source)(
        name => load(dependencies[name]), module, module.exports,
        { env: { NODE_ENV: 'development' } });
      return module.exports;
    }
    window.kitchenUnitModules = Object.fromEntries(
      Object.entries(${JSON.stringify(entries)}).map(([name, id]) => [name, load(id)]));
  })();`;
}

const bundle = browserModules();
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });

async function fixture(t, headerHeight = 100) {
  const context = await browser.newContext({ viewport: { width: 2000, height: 1200 } });
  await context.route('**/*', route => route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => {
    try {
      await page.evaluate(() => window.kitchenUnit?.unmount());
      assert.deepEqual(errors, [], 'unit fixture must not fail through browser/runtime errors');
    } finally { await context.close(); }
  });
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: bundle });
  await page.evaluate(headerHeight => {
    const { React, ReactDOM, client, hook } = window.kitchenUnitModules;
    let layout;
    function Board({ orders }) {
      layout = hook.useKitchenDisplay(orders);
      return React.createElement('div', {},
        React.createElement('div', { ref: layout.viewportRef,
          style: { width: '1880px', height: '960px', fontSize: '20px' } }),
        React.createElement('div', { ref: layout.measurementRef },
          React.createElement('div', { 'data-measure': 'header', style: { height: `${headerHeight}px` } },
            ...['title', 'reference', 'waiter', 'turn', 'part', 'badge', 'created', 'elapsed'].map(name =>
              React.createElement('span', { key: name, 'data-measure': name }))),
          React.createElement('p', { 'data-measure': 'block',
            style: { margin: 0, fontSize: '20px', lineHeight: '24px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } })));
    }
    const root = client.createRoot(document.getElementById('root'));
    window.kitchenUnit = {
      async render(orders) {
        ReactDOM.flushSync(() => root.render(React.createElement(Board, { orders })));
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 0))));
        return { ids: layout.cards.map(card => card.order.id), capacity: layout.capacity,
          waitingCount: layout.waitingCount, ready: layout.ready, error: layout.error };
      },
      unmount() { ReactDOM.flushSync(() => root.unmount()); },
    };
  }, headerHeight);
  return orders => page.evaluate(orders => window.kitchenUnit.render(orders), orders);
}

function order(id) {
  return {
    id, number: `CMD-${id}`, revision: 1, status: 'OPEN', type: 'DINE_IN', servedAt: null,
    openedAt: '2026-11-04T12:00:00Z', updatedAt: '2026-11-04T12:00:00Z', notes: null,
    table: { label: 'Mesa08' }, assignedWaiter: { fullName: 'Unit Waiter' },
    items: [{ id: `item-${id}`, productId: `product-${id}`, quantity: 1, notes: null,
      modifiersSnapshot: [], product: { name: 'Unit Burger', code: 'UNIT' } }],
  };
}

test('unit hook clears cards and capacity when the last FIFO order leaves', async t => {
  const render = await fixture(t);
  assert.deepEqual((await render([order('first')])).ids, ['first']);
  const empty = await render([]);
  assert.deepEqual(empty.ids, [], 'removed orders must not remain in hook output');
  assert.equal(empty.capacity, 0);
  assert.equal(empty.waitingCount, 0);
  assert.equal(empty.ready, true);
  assert.equal(empty.error, null);
});

test('unit hook marks an initially empty queue ready without waiting for an order', async t => {
  const render = await fixture(t);
  const empty = await render([]);
  assert.equal(empty.ready, true, 'an empty queue is settled, not perpetually loading');
  assert.deepEqual(empty.ids, []);
  assert.equal(empty.capacity, 0);
  assert.equal(empty.waitingCount, 0);
  assert.equal(empty.error, null);
});

test('unit hook reduces capacity for a 200px header rather than blanking twelve FIFO orders', async t => {
  const render = await fixture(t, 200);
  const orders = Array.from({ length: 12 }, (_, index) => order(`order-${index}`));
  // Same header/viewport can display eight orders: the geometry is supported.
  const control = await render(orders.slice(0, 8));
  assert.equal(control.error, null);
  assert.equal(control.ids.length, 8);
  const result = await render(orders);
  assert.ok(result.capacity > 0 && result.capacity < 12,
    `expected graceful capacity reduction, got ${JSON.stringify(result)}`);
  assert.equal(result.error, null);
  assert.equal(result.ready, true);
  assert.equal(result.ids.length, result.capacity);
  assert.deepEqual(result.ids, orders.slice(0, result.capacity).map(ticket => ticket.id));
  assert.equal(result.waitingCount, 12 - result.capacity);
});
