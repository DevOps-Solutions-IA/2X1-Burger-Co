import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { chromium } from '@playwright/test';

const require = createRequire(import.meta.url);
function load(name = 'kitchen-audio') {
  const filename = path.resolve(import.meta.dirname, `../src/features/kitchen/${name}.ts`);
  const source = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const module = { exports: {} };
  vm.runInThisContext(`(function(require,module,exports){${source}\n})`, { filename })(require, module, module.exports);
  return module.exports;
}
function context() {
  const nodes = [], listeners = new Set();
  const param = () => ({ events: [],
    setValueAtTime(value, time) { this.events.push(['set', value, time]); },
    linearRampToValueAtTime(value, time) { this.events.push(['ramp', value, time]); } });
  return {
    nodes, state: 'running', currentTime: 10, destination: {}, resumeCalls: 0, closeCalls: 0,
    resume() { this.resumeCalls++; return Promise.resolve(); },
    close() { this.closeCalls++; this.state = 'closed'; return Promise.resolve(); },
    addEventListener(name, fn) { assert.equal(name, 'statechange'); listeners.add(fn); },
    removeEventListener(name, fn) { assert.equal(name, 'statechange'); listeners.delete(fn); },
    change(state) { this.state = state; for (const fn of listeners) fn(); },
    listenerCount: () => listeners.size,
    createOscillator() {
      const node = { frequency: param(), connected: false, disconnected: false,
        connect() { this.connected = true; }, disconnect() { this.disconnected = true; },
        start(time) { this.startedAt = time; }, stop(time) { this.stoppedAt = time; },
        end() { this.onended?.(); } };
      nodes.push(node); return node;
    },
    createGain() {
      const node = { gain: param(), connected: false, disconnected: false,
        connect() { this.connected = true; }, disconnect() { this.disconnected = true; } };
      nodes.push(node); return node;
    },
  };
}

test('one context is reused for bounded low-volume duotones and resume occurs synchronously', async () => {
  const { createKitchenAudio } = load(); const ctx = context(); let creations = 0;
  const audio = createKitchenAudio(() => { creations++; return ctx; });
  const enabling = audio.resume(); assert.equal(ctx.resumeCalls, 1); await enabling;
  for (let i = 0; i < 2; i++) {
    const task = audio.play(new AbortController().signal);
    const oscillator = ctx.nodes[i * 2], gain = ctx.nodes[i * 2 + 1];
    assert.equal(oscillator.type, 'sine');
    assert.ok(oscillator.stoppedAt - oscillator.startedAt <= 0.4);
    assert.equal(oscillator.frequency.events.length, 2);
    assert.ok(oscillator.frequency.events[0][1] < oscillator.frequency.events[1][1]);
    assert.ok(gain.gain.events.every(([, value]) => value >= 0 && value <= 0.12));
    oscillator.end(); await task;
    assert.equal(oscillator.disconnected, true); assert.equal(gain.disconnected, true);
  }
  assert.equal(creations, 1);
  audio.close(); audio.close(); assert.equal(ctx.closeCalls, 1);
});

test('abort and close stop/disconnect scheduled nodes and settle their promises', async () => {
  const { createKitchenAudio } = load(); const ctx = context(); const audio = createKitchenAudio(() => ctx);
  const abort = new AbortController(); const first = audio.play(abort.signal);
  abort.abort(); await first;
  assert.ok(ctx.nodes.every((node) => node.disconnected));
  assert.equal(ctx.nodes[0].stoppedAt, 10);
  const second = audio.play(new AbortController().signal); audio.close(); await second;
  assert.ok(ctx.nodes.every((node) => node.disconnected));
  assert.equal(ctx.closeCalls, 1);
});

test('losing snapshot health reaches the real adapter abort path and stops scheduled synthesis', async () => {
  const { createKitchenAudio } = load();
  const { createKitchenArrivalController } = load('kitchen-arrival');
  const ctx = context();
  const controller = createKitchenArrivalController({ createAudio: () => createKitchenAudio(() => ctx) });
  const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  const observe = (ids, snapshotAt, healthy = true) => controller.observe({
    orders: ids.map((id) => ({ id, openedAt: '2026-11-04T12:00:00Z' })),
    snapshotAt, healthy, continuityKey: 0,
  });
  try {
    controller.start(); await flush();
    observe(['a'], 1);
    observe(['a', 'b', 'c'], 2);
    assert.equal(controller.getState().pendingCount, 2);
    const oscillator = ctx.nodes[0], staleEnded = oscillator.onended;
    assert.equal(oscillator.stoppedAt, 10.31);
    observe(['a'], 2, false);
    assert.equal(oscillator.stoppedAt, 10, 'health loss stops the tone immediately, not at its scheduled end');
    assert.ok(ctx.nodes.every((node) => node.disconnected));
    assert.equal(oscillator.onended, null);
    assert.equal(controller.getState().pendingCount, 0);
    staleEnded(); await flush();
    assert.equal(ctx.nodes.length, 2, 'stale completion cannot schedule the queued tone');
    observe(['a'], 3);
    assert.equal(ctx.nodes.length, 2, 'recovery baseline is silent');
    observe(['a', 'new'], 4);
    assert.equal(ctx.nodes.length, 4, 'new arrivals still reach the adapter after recovery');
  } finally {
    controller.dispose();
  }
  assert.ok(ctx.nodes.every((node) => node.disconnected));
  assert.equal(ctx.closeCalls, 1);
});

test('suspended/closed contexts cannot schedule tones; interrupted state is blocked-compatible', async () => {
  const { createKitchenAudio } = load(); const ctx = context(); const audio = createKitchenAudio(() => ctx);
  let changes = 0; const unsubscribe = audio.onStateChange(() => changes++);
  ctx.change('interrupted'); assert.equal(audio.state(), 'suspended'); assert.equal(changes, 1);
  await assert.rejects(audio.play(new AbortController().signal));
  assert.equal(ctx.nodes.length, 0);
  unsubscribe(); assert.equal(ctx.listenerCount(), 0);
  audio.close(); await assert.rejects(audio.play(new AbortController().signal));
});

test('pre-aborted tones allocate no nodes and partial synthesis failures disconnect allocations', async () => {
  const { createKitchenAudio } = load(); const ctx = context(); const audio = createKitchenAudio(() => ctx);
  const abort = new AbortController(); abort.abort(); await audio.play(abort.signal);
  assert.equal(ctx.nodes.length, 0);
  ctx.createGain = () => { throw new Error('device'); };
  await assert.rejects(audio.play(new AbortController().signal), /device/);
  assert.equal(ctx.nodes[0].disconnected, true);
  audio.close();
});

test('SSR/no WebAudio has an explicit unavailable adapter without creating any context', () => {
  const { createKitchenAudio } = load();
  assert.equal(createKitchenAudio(), null);
});

test('Chromium native default timers support setup, playback completion and cancellation without page errors', {
  timeout: 15000,
}, async () => {
  const filename = path.resolve(import.meta.dirname, '../src/features/kitchen/kitchen-arrival.ts');
  const source = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText + '\n//# sourceURL=kitchen-arrival.browser.js';
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.stack ?? String(error)));
    await page.evaluate((source) => {
      const module = { exports: {} };
      new Function('module', 'exports', source)(module, module.exports);
      const fixture = { errors: [], plays: 0, aborted: 0, finish: null, controller: null };
      window.kitchenTimers = fixture;
      window.addEventListener('unhandledrejection', (event) => fixture.errors.push(event.reason.stack ?? String(event.reason)));
      fixture.controller = module.exports.createKitchenArrivalController({
        createAudio: () => ({
          state: () => 'running', resume: () => Promise.resolve(), onStateChange: () => () => {}, close() {},
          play(signal) {
            fixture.plays++;
            return new Promise((resolve) => {
              fixture.finish = resolve;
              signal.addEventListener('abort', () => { fixture.aborted++; resolve(); }, { once: true });
            });
          },
        }),
      });
      fixture.controller.start();
    }, source);
    await page.waitForFunction(() => window.kitchenTimers.errors.length ||
      window.kitchenTimers.controller.getState().status !== 'checking');
    const startup = await page.evaluate(() => ({
      state: window.kitchenTimers.controller.getState().status, errors: window.kitchenTimers.errors,
    }));
    assert.deepEqual(startup.errors, [], 'browser stack identifies any invalid native timer receiver');
    assert.equal(startup.state, 'ready');
    const result = await page.evaluate(async () => {
      const fixture = window.kitchenTimers;
      const observe = (ids, snapshotAt, healthy = true) => fixture.controller.observe({
        orders: ids.map((id) => ({ id, openedAt: '2020-01-01T00:00:00Z' })),
        snapshotAt, healthy, continuityKey: 0,
      });
      observe([], 1); observe(['a'], 2);
      fixture.finish();
      for (let i = 0; i < 12; i++) await Promise.resolve();
      observe(['a', 'b'], 3);
      observe(['a', 'b'], 3, false);
      fixture.controller.dispose();
      await new Promise((resolve) => setTimeout(resolve, 0));
      return { plays: fixture.plays, aborted: fixture.aborted, errors: fixture.errors };
    });
    assert.deepEqual(result, { plays: 2, aborted: 1, errors: [] });
    assert.deepEqual(pageErrors, []);
  } finally {
    await browser.close();
  }
});
