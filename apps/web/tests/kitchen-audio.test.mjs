import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { chromium } from '@playwright/test';

const require = createRequire(import.meta.url);
function load(name = 'kitchen-audio', fetchAsset = globalThis.fetch) {
  const filename = path.resolve(import.meta.dirname, `../src/features/kitchen/${name}.ts`);
  const source = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const module = { exports: {} };
  vm.runInThisContext(`(function(require,module,exports,fetch){${source}\n})`, { filename })(require, module, module.exports, fetchAsset);
  return module.exports;
}

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
function assetFixture(fetchAsset = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) })) {
  const ctx = context();
  const buffer = { duration: 4.32 };
  const requests = [];
  let decodes = 0;
  ctx.decodeAudioData = async () => { decodes++; return buffer; };
  ctx.createBufferSource = () => {
    const node = { buffer: null, loop: false, disconnected: false,
      connect() {}, disconnect() { this.disconnected = true; },
      start(...args) { this.startArgs = args; }, stop(time) { this.stoppedAt = time; },
      end() { this.onended?.(); } };
    ctx.nodes.push(node); return node;
  };
  const { createKitchenAudio } = load('kitchen-audio', (...args) => {
    requests.push(args); return fetchAsset(...args);
  });
  return { ctx, buffer, requests, decodes: () => decodes, audio: createKitchenAudio(() => ctx) };
}

test('asset loads silently on unlock, decodes once and plays one bounded opening strike with fade', async () => {
  const f = assetFixture();
  const enabling = f.audio.resume();
  assert.equal(f.ctx.resumeCalls, 1, 'resume retains the browser gesture');
  await enabling; await flush();
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0][0], '/audio/front-desk-bell.mp3');
  assert.equal(f.ctx.nodes.length, 0, 'preload is silent');
  for (let i = 0; i < 2; i++) {
    const task = f.audio.play(new AbortController().signal); await flush();
    const source = f.ctx.nodes[i * 2], gain = f.ctx.nodes[i * 2 + 1];
    assert.equal(source.buffer, f.buffer);
    assert.equal(source.loop, false);
    assert.equal(source.startArgs[1], 0, 'use the real beginning');
    const duration = source.startArgs[2];
    assert.ok(duration > 0 && duration <= 1);
    assert.equal(source.stoppedAt, 10 + duration);
    assert.deepEqual(gain.gain.events.at(-1), ['ramp', 0, 10 + duration]);
    source.end(); await task;
    assert.ok(source.disconnected && gain.disconnected);
  }
  await f.audio.resume();
  assert.equal(f.requests.length, 1); assert.equal(f.decodes(), 1);
  f.audio.close();
});

for (const failure of ['http', 'network', 'decode', 'fetch-timeout', 'body-timeout', 'decode-timeout']) {
  test(`asset ${failure} uses the original tone without reloading per alarm`, { timeout: 2000 }, async () => {
    const never = new Promise(() => {});
    const f = assetFixture(async () => {
      if (failure === 'network') throw new Error('offline');
      if (failure === 'fetch-timeout') return never;
      return { ok: failure !== 'http', arrayBuffer: async () => failure === 'body-timeout' ? never : new ArrayBuffer(8) };
    });
    if (failure === 'decode') f.ctx.decodeAudioData = async () => { throw new Error('bad mp3'); };
    if (failure === 'decode-timeout') f.ctx.decodeAudioData = () => never;
    await f.audio.resume();
    for (let i = 0; i < 2; i++) {
      const task = f.audio.play(new AbortController().signal);
      if (failure.includes('timeout')) await new Promise((resolve) => setTimeout(resolve, 350));
      await flush();
      const source = f.ctx.nodes[i * 2];
      assert.equal(source.type, 'sine'); assert.equal(source.stoppedAt, 10.31);
      source.end(); await task;
    }
    assert.equal(f.requests.length, 1);
    if (failure.includes('timeout')) assert.equal(f.requests[0][1].signal.aborted, true);
    f.audio.close();
  });
}

for (const stage of ['fetch', 'decode', 'playing']) {
  for (const action of ['abort', 'close']) {
    test(`${action} during asset ${stage} settles and prevents late playback`, { timeout: 2000 }, async () => {
      const pending = deferred();
      const response = { ok: true, arrayBuffer: async () => new ArrayBuffer(8) };
      const f = assetFixture(() => stage === 'fetch' ? pending.promise : Promise.resolve(response));
      if (stage === 'decode') f.ctx.decodeAudioData = () => pending.promise;
      await f.audio.resume(); await flush();
      const abort = new AbortController();
      const task = f.audio.play(abort.signal); await flush();
      assert.equal(f.requests.length, 1);
      if (stage === 'decode') assert.equal(f.ctx.nodes.length, 0);
      if (stage === 'playing') assert.equal(f.ctx.nodes[0].buffer, f.buffer);
      if (action === 'abort') abort.abort(); else f.audio.close();
      await task;
      if (stage !== 'playing') assert.equal(f.requests[0][1].signal.aborted, true);
      pending.resolve(stage === 'fetch' ? response : f.buffer); await flush();
      assert.equal(f.ctx.nodes.length, stage === 'playing' ? 2 : 0);
      assert.ok(f.ctx.nodes.every((node) => node.disconnected));
      if (stage === 'playing') assert.equal(f.ctx.nodes[0].stoppedAt, 10);
      f.audio.close(); assert.equal(f.ctx.closeCalls, 1);
    });
  }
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

test('official MP3 checksum and its local attribution stay paired', () => {
  const base = path.resolve(import.meta.dirname, '../public/audio');
  const bytes = readFileSync(path.join(base, 'front-desk-bell.mp3'));
  const sha = createHash('sha256').update(bytes).digest('hex');
  assert.equal(bytes.length, 119539);
  assert.equal(sha, 'cafc1f12d248806959a576c4516e63ced171ad7abbd666349a1913f5a37d18ed');
  const attribution = readFileSync(path.join(base, 'ATTRIBUTION.txt'), 'utf8');
  for (const text of [sha, 'Daniel Simion', 'https://soundbible.com/2190-Front-Desk-Bell.html',
    'https://creativecommons.org/licenses/by/3.0/', '0.9 seconds', '0.06 seconds']) {
    assert.ok(attribution.includes(text), `missing credit: ${text}`);
  }
});

test('Chromium really decodes the bundled MP3 and completes two cached opening strikes, never fallback', {
  timeout: 15000,
}, async () => {
  const source = ts.transpileModule(readFileSync(path.resolve(import.meta.dirname,
    '../src/features/kitchen/kitchen-audio.ts'), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const bytes = readFileSync(path.resolve(import.meta.dirname, '../public/audio/front-desk-bell.mp3'));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage(); const errors = []; let requests = 0;
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.route('https://kitchen.test/**', async (route) => {
      if (route.request().url().endsWith('/audio/front-desk-bell.mp3')) {
        requests++;
        await route.fulfill({ contentType: 'audio/mpeg', body: bytes });
      } else await route.fulfill({ contentType: 'text/html', body: '<button>Enable audio</button>' });
    });
    await page.goto('https://kitchen.test/');
    await page.evaluate((source) => {
      const module = { exports: {} };
      new Function('module', 'exports', source)(module, module.exports);
      const ctx = new AudioContext();
      const f = window.realBell = { starts: [], decodes: 0, decoded: false, fallback: 0, errors: [] };
      window.addEventListener('unhandledrejection', (event) => f.errors.push(String(event.reason)));
      const decode = ctx.decodeAudioData.bind(ctx);
      ctx.decodeAudioData = async (bytes) => {
        f.decodes++;
        const buffer = await decode(bytes);
        f.duration = buffer.duration;
        const data = buffer.getChannelData(0), size = Math.floor(buffer.sampleRate / 10);
        f.rms = Array.from({ length: 11 }, (_, window) => {
          let sum = 0;
          for (let i = window * size; i < (window + 1) * size; i++) sum += data[i] ** 2;
          return Math.sqrt(sum / size);
        });
        f.decoded = true; return buffer;
      };
      const createSource = ctx.createBufferSource.bind(ctx);
      ctx.createBufferSource = () => {
        const node = createSource(), start = node.start.bind(node);
        node.start = (...args) => { f.starts.push(args); start(...args); };
        return node;
      };
      ctx.createOscillator = () => { f.fallback++; throw new Error('Unexpected fallback'); };
      f.audio = module.exports.createKitchenAudio(() => ctx);
      document.querySelector('button').onclick = () => f.audio.resume();
    }, source);
    await page.getByRole('button').click();
    await page.waitForFunction(() => window.realBell.decoded);
    const result = await page.evaluate(async () => {
      const f = window.realBell;
      try {
        await f.audio.play(new AbortController().signal);
        await f.audio.play(new AbortController().signal);
        return { starts: f.starts, decodes: f.decodes, duration: f.duration,
          rms: f.rms, fallback: f.fallback, errors: f.errors };
      } finally { f.audio.close(); }
    });
    assert.equal(requests, 1); assert.equal(result.decodes, 1);
    assert.equal(result.fallback, 0); assert.equal(result.starts.length, 2);
    assert.ok(result.duration > 4.2 && result.duration < 4.4);
    for (const [, offset, duration] of result.starts) {
      assert.equal(offset, 0); assert.equal(duration, 0.9);
    }
    assert.ok(result.rms[0] > 0.1, 'real opening strike is not silence');
    for (let i = 1; i < 9; i++) assert.ok(result.rms[i] < result.rms[i - 1], 'opening strike decays');
    assert.ok(result.rms[10] > result.rms[8] * 3, 'the later strike lies outside the played segment');
    assert.deepEqual(result.errors, []); assert.deepEqual(errors, []);
  } finally { await browser.close(); }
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
