import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
function load(name = 'kitchen-arrival', dependencies = {}) {
  const filename = path.resolve(import.meta.dirname, `../src/features/kitchen/${name}.ts`);
  const source = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const module = { exports: {} };
  vm.runInThisContext(`(function(require,module,exports){${source}\n})`, { filename })((dependency) => {
    if (Object.hasOwn(dependencies, dependency)) return dependencies[dependency];
    if (dependency.startsWith('./')) return load(dependency.slice(2), dependencies);
    return require(dependency);
  }, module, module.exports);
  return module.exports;
}
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
function clock() {
  let now = 0, next = 0;
  const timers = new Map();
  return {
    setTimeout(fn, ms) { const id = ++next; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    tick(ms) {
      now += ms;
      for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.fn(); }
    },
    size: () => timers.size,
  };
}
function fakeAudio() {
  let state = 'suspended';
  const listeners = new Set();
  const sounds = [];
  let resume = () => { state = 'running'; return Promise.resolve(); };
  return {
    sounds, resumeCalls: 0, closeCalls: 0,
    state: () => state,
    change(next) { state = next; for (const listener of listeners) listener(); },
    onStateChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    resume() { this.resumeCalls++; return resume(); },
    setResume(fn) { resume = fn; },
    play(signal) {
      assert.equal(state, 'running');
      assert.equal(sounds.some((sound) => !sound.ended && !sound.signal.aborted), false, 'tones never overlap');
      const task = deferred();
      sounds.push({ signal, ended: false,
        finish() { this.ended = true; task.resolve(); }, fail() { this.ended = true; task.reject(new Error('device')); } });
      return task.promise;
    },
    close() { this.closeCalls++; state = 'closed'; },
  };
}
function setup(options = {}) {
  const { createKitchenArrivalController } = load();
  const audio = fakeAudio(), timers = clock(), statuses = [];
  const controller = createKitchenArrivalController({
    createAudio: () => audio, timers, onStatusChange: (status) => statuses.push(status), ...options,
  });
  let snapshotAt = 0;
  const observe = (ids, changes = {}) => controller.observe({
    orders: ids.map((id) => ({ id, openedAt: '2020-01-01T00:00:00Z' })),
    snapshotAt: ++snapshotAt, healthy: true, continuityKey: 0, ...changes,
  });
  return { controller, audio, timers, statuses, observe };
}

function hookHarness() {
  const audio = fakeAudio(), slots = [], effects = [];
  let cursor = 0;
  // Minimal hook lifecycle boundary; exercise the actual hook and controller, not a stub.
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], (next) => { slots[index] = next; }];
    },
    useRef(initial) {
      const index = cursor++;
      return slots[index] ??= { current: initial };
    },
    useEffect(callback, deps) {
      const index = cursor++, previous = slots[index];
      if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i]))) {
        effects.push(() => {
          previous?.cleanup?.();
          slots[index] = { deps, cleanup: callback() };
        });
      }
    },
  };
  const { useKitchenAlerts } = load('useKitchenAlerts', {
    react, './kitchen-audio': { createKitchenAudio: () => audio },
  });
  return {
    audio,
    render(ids, snapshotAt) {
      cursor = 0;
      const result = useKitchenAlerts({
        orders: ids.map((id) => typeof id === 'string' ? { id, openedAt: '2020-01-01T00:00:00Z' } : id),
        snapshotAt, healthy: true, continuityKey: 0,
      });
      for (const effect of effects.splice(0)) effect();
      return result;
    },
    unmount() { for (const slot of slots) slot?.cleanup?.(); },
  };
}

test('hook automatically starts audio and recovers on ordinary interaction without a setup button', async () => {
  const previous = globalThis.window;
  const target = new EventTarget();
  globalThis.window = target;
  const harness = hookHarness();
  try {
    harness.audio.setResume(() => Promise.reject(new Error('autoplay')));
    harness.render([], 0); await flush();
    assert.equal(harness.audio.resumeCalls, 1);
    assert.equal(harness.render([], 0).status, 'blocked');
    harness.audio.setResume(() => { harness.audio.change('running'); return Promise.resolve(); });
    target.dispatchEvent(new Event('pointerdown')); await flush();
    assert.equal(harness.audio.resumeCalls, 2);
    assert.equal(harness.render([], 0).status, 'ready');
    target.dispatchEvent(new Event('keydown')); await flush();
    assert.equal(harness.audio.resumeCalls, 2, 'ordinary input must not restart healthy sound');
    harness.unmount();
    target.dispatchEvent(new Event('pointerdown')); await flush();
    assert.equal(harness.audio.resumeCalls, 2, 'unmounted board leaves no interaction listener');
  } finally {
    harness.unmount();
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});

test('hook sounds once for a new round of the same order, not revisions or duplicate snapshots', async () => {
  const harness = hookHarness();
  const round = (kitchenRoundId, revision) => ({ id: 'same-order', openedAt: '2020-01-01T00:00:00Z', kitchenRoundId, revision });
  try {
    harness.render([], 0); await flush();
    harness.render([round('same-order:1', 1)], 1);
    assert.equal(harness.audio.sounds.length, 0, 'startup baseline stays silent');
    harness.render([round('same-order:1', 2)], 2);
    assert.equal(harness.audio.sounds.length, 0);
    harness.render([round('same-order:2', 3), round('same-order:2', 3)], 3);
    assert.equal(harness.audio.sounds.length, 1);
    harness.audio.sounds[0].finish(); await flush();
    harness.render([round('same-order:2', 4)], 4);
    harness.render([round('same-order:2', 4)], 4);
    assert.equal(harness.audio.sounds.length, 1);
  } finally { harness.unmount(); }
});

test('startup snapshot watermark excludes cached data without arming arrival detection', async () => {
  const { controller, audio, observe } = setup({ baselineAfterSnapshotAt: 20 });
  try {
    controller.start(); await flush();
    observe(['a'], { snapshotAt: 20 });
    assert.equal(controller.getState().seenCount, 0, 'mount-time cache is not a network baseline');
    observe(['a', 'b'], { snapshotAt: 21 });
    assert.equal(audio.sounds.length, 0, 'B predates mount but was absent from the cached snapshot');
    observe(['a', 'b', 'c'], { snapshotAt: 22 });
    assert.equal(audio.sounds.length, 1);
    audio.sounds[0].finish(); await flush();
    observe(['a', 'b', 'c'], { snapshotAt: 23 });
    assert.equal(audio.sounds.length, 1);
  } finally {
    controller.dispose();
  }
});

for (const [label, cachedIds, cachedAt] of [
  ['nonempty cached snapshot', ['a'], 20],
  ['empty cached snapshot', [], 20],
  ['no cached snapshot on initial client/SSR render', [], 0],
]) test(`hook waits for its first new network baseline with ${label}`, async () => {
  const hook = hookHarness();
  try {
    hook.render(cachedIds, cachedAt); await flush();
    hook.render(cachedIds, cachedAt);
    assert.equal(hook.audio.sounds.length, 0);
    hook.render(['a', 'b'], cachedAt + 1);
    assert.equal(hook.audio.sounds.length, 0, 'the first actual network snapshot must stay silent');
    hook.render(['a', 'b', 'c'], cachedAt + 2);
    assert.equal(hook.audio.sounds.length, 1);
    hook.audio.sounds[0].finish(); await flush();
    hook.render(['a', 'b', 'c'], cachedAt + 3);
    assert.equal(hook.audio.sounds.length, 1);
  } finally {
    hook.unmount();
  }
  assert.equal(hook.audio.closeCalls, 1);
});

for (const size of [0, 805]) test(`first successful network baseline is silent with ${size} historical IDs`, async () => {
  const { controller, audio, observe } = setup();
  controller.start();
  await flush();
  observe([], { snapshotAt: 0 });
  observe(Array.from({ length: size }, (_, i) => `old-${i}`));
  assert.equal(audio.sounds.length, 0);
  observe(['new']);
  assert.equal(audio.sounds.length, 1);
  assert.equal(controller.getState().status, 'ready');
  controller.dispose();
});

test('duplicates, note/payment updates and served-then-return IDs never re-alarm', async () => {
  const { controller, audio, observe } = setup();
  controller.start(); await flush();
  observe(['a']);
  observe(['a', 'b', 'b']);
  assert.equal(audio.sounds.length, 1);
  audio.sounds[0].finish(); await flush();
  observe(['a', 'b'], { orders: [{ id: 'a', openedAt: '2026-01-01', notes: 'changed', status: 'PAID' },
    { id: 'b', openedAt: '2026-01-02', notes: 'updated' }] });
  observe([]);
  observe(['b', 'a']);
  assert.equal(audio.sounds.length, 1);
  assert.equal(controller.getState().seenCount, 2);
  controller.dispose();
});

test('batches serialize exactly one tone per new observed ID, including older openedAt', async () => {
  const { controller, audio, observe } = setup();
  controller.start(); await flush(); observe([]);
  observe(['x', 'y', 'z', 'x']);
  assert.equal(audio.sounds.length, 1);
  assert.equal(controller.getState().pendingCount, 3);
  for (let i = 0; i < 3; i++) {
    assert.equal(audio.sounds.length, i + 1);
    audio.sounds[i].finish(); await flush();
  }
  assert.equal(controller.getState().pendingCount, 0);
  controller.dispose();
});

for (const boundary of ['unhealthy', 'key']) test(`${boundary} cancels sounds and fresh recovery silently rebaselines`, async () => {
  const { controller, audio, observe, timers } = setup();
  controller.start(); await flush(); observe(['a']); observe(['a', 'b', 'c']);
  const key = boundary === 'key' ? 1 : 0;
  observe(['a', 'b', 'c'], { snapshotAt: 2, healthy: boundary !== 'unhealthy', continuityKey: key });
  assert.equal(audio.sounds[0].signal.aborted, true);
  assert.equal(timers.size(), 0);
  observe(['cached'], { snapshotAt: 2, continuityKey: key });
  assert.equal(controller.getState().seenCount, 3, 'cached snapshot cannot add IDs; pre-gap IDs stay remembered');
  observe(['a', 'b', 'c', 'offline'], { continuityKey: key });
  audio.sounds[0].finish(); await flush();
  assert.equal(audio.sounds.length, 1, 'stale completion cannot drain old backlog');
  observe(['a', 'b', 'c', 'offline', 'fresh'], { continuityKey: key });
  assert.equal(audio.sounds.length, 2);
  controller.dispose();
});

for (const boundary of ['unhealthy', 'key']) test(`${boundary} preserves dedup when an alerted ID returns after the recovery baseline`, async () => {
  const { controller, audio, observe } = setup();
  controller.start(); await flush();
  observe(['a']);
  observe(['a', 'b']);
  assert.equal(audio.sounds.length, 1);
  audio.sounds[0].finish(); await flush();
  const key = boundary === 'key' ? 1 : 0;
  observe(['a'], { snapshotAt: 2, healthy: boundary !== 'unhealthy', continuityKey: key });
  observe(['a'], { continuityKey: key });
  observe(['a', 'b'], { continuityKey: key });
  assert.equal(audio.sounds.length, 1, 'B was already alerted before the gap');
  assert.equal(controller.getState().seenCount, 2);
  observe(['a', 'b', 'c'], { continuityKey: key });
  assert.equal(audio.sounds.length, 2, 'a genuinely unseen ID still sounds after rebaselining');
  controller.dispose();
});

test('stale/equal snapshot timestamps cannot add IDs or replay later', async () => {
  const { controller, audio, observe } = setup();
  controller.start(); await flush(); observe(['a'], { snapshotAt: 10 });
  observe(['stale'], { snapshotAt: 9 }); observe(['stale'], { snapshotAt: 10 });
  assert.equal(controller.getState().seenCount, 1);
  assert.equal(audio.sounds.length, 0);
  controller.dispose();
});

test('unhealthy cached data before any baseline requires a strictly newer healthy network snapshot', async () => {
  const { controller, audio, observe } = setup();
  controller.start(); await flush();
  observe(['cached'], { healthy: false, snapshotAt: 20 });
  observe(['cached'], { snapshotAt: 20 });
  assert.equal(controller.getState().seenCount, 0);
  observe(['cached', 'during-gap'], { snapshotAt: 21 });
  assert.equal(audio.sounds.length, 0);
  observe(['cached', 'during-gap', 'fresh'], { snapshotAt: 22 });
  assert.equal(audio.sounds.length, 1);
  controller.dispose();
});

test('the default queue accepts 32 pending tones and explicitly fails on the 33rd', async () => {
  const { controller, audio, observe } = setup();
  controller.start(); await flush(); observe([]);
  const ids = Array.from({ length: 32 }, (_, i) => `new-${i}`);
  observe(ids);
  assert.equal(controller.getState().pendingCount, 32);
  observe([...ids, 'overflow']);
  assert.equal(controller.getState().failure, 'queue-capacity');
  assert.equal(controller.getState().pendingCount, 0);
  assert.equal(audio.sounds.length, 1);
  assert.equal(audio.sounds[0].signal.aborted, true);
  controller.dispose();
});

test('a superseded pending setup resolves cancelled and cannot change the current result', async () => {
  const { controller, audio, timers } = setup(); const late = deferred();
  audio.setResume(() => late.promise); controller.start();
  const click = deferred(); audio.setResume(() => click.promise);
  const pending = controller.enableAudio();
  late.resolve(); await flush();
  assert.equal(controller.getState().status, 'checking');
  timers.tick(1000); await pending;
  assert.equal(controller.getState().status, 'blocked');
  click.resolve(); await flush();
  assert.equal(controller.getState().status, 'blocked');
  controller.dispose();
});

test('automatic setup attempts once; suspended/hung resume has bounded blocked status', async () => {
  const { controller, audio, timers, observe } = setup();
  audio.setResume(() => new Promise(() => {}));
  controller.start(); controller.start(); observe([]);
  assert.equal(controller.getState().status, 'checking');
  timers.tick(1000); await flush();
  assert.equal(controller.getState().status, 'blocked');
  assert.equal(controller.getState().failure, 'resume-timeout');
  observe(['a']); observe(['a', 'b']);
  assert.equal(audio.resumeCalls, 1);
  assert.equal(audio.sounds.length, 0);
  assert.equal(timers.size(), 0);
  controller.dispose();
});

test('resolved but still suspended context remains blocked', async () => {
  const { controller, audio } = setup();
  audio.setResume(() => Promise.resolve());
  controller.start(); await flush();
  assert.equal(controller.getState().status, 'blocked');
  controller.dispose();
});

test('click calls resume synchronously and never replays arrivals observed while blocked', async () => {
  const { controller, audio, observe } = setup();
  audio.setResume(() => Promise.reject(new Error('autoplay')));
  controller.start(); await flush(); observe([]); observe(['missed']);
  audio.setResume(() => { audio.change('running'); return Promise.resolve(); });
  const result = controller.enableAudio();
  assert.equal(audio.resumeCalls, 2, 'resume happens within click stack, before any await');
  await result;
  assert.equal(controller.getState().status, 'ready');
  assert.equal(audio.sounds.length, 0);
  observe(['missed']); assert.equal(audio.sounds.length, 0);
  observe(['missed', 'new']); assert.equal(audio.sounds.length, 1);
  controller.dispose();
});

test('a hanging click resolves on timeout and a later result cannot override a newer attempt', async () => {
  const { controller, audio, timers } = setup();
  audio.setResume(() => Promise.resolve()); controller.start(); await flush();
  const late = deferred(); audio.setResume(() => late.promise);
  const first = controller.enableAudio();
  timers.tick(1000); await first;
  assert.equal(controller.getState().status, 'blocked');
  audio.setResume(() => { audio.change('running'); return Promise.resolve(); });
  await controller.enableAudio();
  late.reject(new Error('late old failure')); await flush();
  assert.equal(controller.getState().status, 'ready');
  assert.equal(timers.size(), 0);
  controller.dispose();
});

test('suspension cancels current/backlog; explicit recovery has no retrospective tones', async () => {
  const { controller, audio, observe } = setup();
  controller.start(); await flush(); observe([]); observe(['a', 'b']);
  audio.change('suspended');
  assert.equal(controller.getState().status, 'blocked');
  assert.equal(audio.sounds[0].signal.aborted, true);
  observe(['a', 'b', 'c']);
  audio.setResume(() => { audio.change('running'); return Promise.resolve(); });
  await controller.enableAudio();
  audio.sounds[0].finish(); await flush();
  assert.equal(audio.sounds.length, 1);
  observe(['a', 'b', 'c', 'd']); assert.equal(audio.sounds.length, 2);
  controller.dispose();
});

for (const failure of ['reject', 'hang']) test(`playback ${failure} is explicit and discards backlog`, async () => {
  const { controller, audio, observe, timers } = setup();
  controller.start(); await flush(); observe([]); observe(['a', 'b']);
  if (failure === 'reject') audio.sounds[0].fail();
  else timers.tick(1500);
  await flush();
  assert.equal(controller.getState().status, 'unavailable');
  assert.equal(controller.getState().failure, failure === 'hang' ? 'playback-timeout' : 'playback-failed');
  assert.equal(audio.sounds[0].signal.aborted, true);
  assert.equal(controller.getState().pendingCount, 0);
  await controller.enableAudio(); await flush();
  assert.equal(audio.sounds.length, 1);
  controller.dispose();
});

test('queue capacity includes active tone; overflow is latched unavailable, not a silent drop', async () => {
  const { controller, audio, observe } = setup({ maxPending: 2 });
  controller.start(); await flush(); observe([]); observe(['a', 'b']);
  assert.equal(controller.getState().pendingCount, 2);
  observe(['a', 'b', 'c']);
  assert.equal(controller.getState().status, 'unavailable');
  assert.equal(controller.getState().failure, 'queue-capacity');
  assert.equal(audio.sounds[0].signal.aborted, true);
  await controller.enableAudio(); observe(['d']);
  assert.equal(audio.sounds.length, 1);
  controller.dispose();
});

test('seen capacity never evicts into false re-alarms; it resets baseline and latches unavailable', async () => {
  const { controller, audio, observe } = setup({ maxSeen: 3 });
  controller.start(); await flush(); observe(['a', 'b', 'c']); observe([]); observe(['d']);
  assert.equal(controller.getState().status, 'unavailable');
  assert.equal(controller.getState().failure, 'seen-capacity');
  assert.equal(controller.getState().seenCount, 0);
  for (let i = 0; i < 100; i++) observe([`overflow-${i}`]);
  await controller.enableAudio(); observe(['a']);
  assert.equal(audio.sounds.length, 0);
  assert.equal(controller.getState().seenCount, 0);
  controller.dispose();
});

test('default seen bound handles 10000 IDs but explicitly refuses the next distinct ID', async () => {
  const { controller, observe } = setup();
  controller.start(); await flush(); observe(Array.from({ length: 10000 }, (_, i) => String(i)));
  assert.equal(controller.getState().seenCount, 10000);
  observe(['10000']);
  assert.equal(controller.getState().failure, 'seen-capacity');
  controller.dispose();
});

test('missing/throwing audio support is unavailable without retry loops', async () => {
  for (const createAudio of [() => null, () => { throw new Error('unsupported'); }]) {
    const { controller, timers } = setup({ createAudio });
    controller.start(); await controller.enableAudio();
    assert.equal(controller.getState().status, 'unavailable');
    assert.equal(timers.size(), 0);
    controller.dispose();
  }
});

test('dispose cancels setup timers and stale callbacks, then StrictMode replacement starts a silent baseline', async () => {
  const old = setup(); const late = deferred();
  old.audio.setResume(() => late.promise); old.controller.start();
  old.controller.dispose(); old.controller.dispose();
  const notificationCount = old.statuses.length;
  late.resolve(); await flush();
  assert.equal(old.timers.size(), 0);
  assert.equal(old.audio.closeCalls, 1);
  assert.equal(old.statuses.length, notificationCount);
  const next = setup(); next.controller.start(); await flush(); next.observe(['historic']);
  assert.equal(next.audio.sounds.length, 0);
  next.observe(['historic', 'a', 'b']); next.controller.dispose();
  assert.equal(next.audio.sounds[0].signal.aborted, true);
  assert.equal(next.timers.size(), 0);
  next.audio.sounds[0].finish(); await flush();
  assert.equal(next.audio.sounds.length, 1);
  assert.equal(next.audio.closeCalls, 1);
});

test('changing cash sessions cancels old tones, rebaselines silently and keeps the audio context', async () => {
  const { controller, audio, observe } = setup({ maxSeen: 3 });
  controller.start();
  await flush();
  observe(['old-1'], { sessionKey: 'cash-A' });
  observe(['old-1', 'old-2'], { sessionKey: 'cash-A' });
  assert.equal(audio.sounds.length, 1);
  observe([], { sessionKey: null, healthy: false });
  assert.equal(audio.sounds[0].signal.aborted, true);
  observe(['new-1', 'new-2'], { sessionKey: 'cash-B' });
  assert.equal(audio.sounds.length, 1);
  assert.equal(controller.getState().seenCount, 2);
  observe(['new-1', 'new-2', 'new-3'], { sessionKey: 'cash-B' });
  assert.equal(audio.sounds.length, 2);
  assert.equal(audio.resumeCalls, 1);
  assert.equal(audio.closeCalls, 0);
  controller.dispose();
});
