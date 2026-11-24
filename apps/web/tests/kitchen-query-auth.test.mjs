import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const { QueryClient, QueryObserver } = require('@tanstack/react-query');

function snapshot(id) {
  return {
    page: 1, limit: 10000, total: 1, snapshotComplete: true,
    items: [{
      id, number: `CMD-${id}`, revision: 0, status: 'OPEN', type: 'COUNTER',
      servedAt: null, openedAt: '2026-11-04T12:00:00Z', updatedAt: '2026-11-04T12:00:00Z',
      notes: null, table: null, items: [],
    }],
  };
}

function harness(t) {
  let user = { sub: 'subject-a', roles: ['cashier'], permissions: ['orders.read'] };
  let cursor = 0;
  let queryOptions;
  const slots = [];
  const responses = [];
  const requests = [];
  const urls = [];
  const timers = new Map();
  let nextTimer = 0;
  const window = {
    location: { origin: 'http://synthetic.invalid' }, dispatchEvent() {},
    setTimeout(fn, ms) { const id = ++nextTimer; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  const fetcher = async (url, init) => {
    assert.match(url, /\/orders\/kitchen\/queue\?/);
    requests.push(init);
    urls.push(url);
    assert.ok(responses.length, 'every request must have an explicit synthetic response');
    const next = responses.shift();
    return typeof next === 'function' ? next(init) :
      new Response(JSON.stringify(next.payload), { status: next.status });
  };
  function load(relative, overrides = {}) {
    const filename = new URL(`../src/${relative}`, import.meta.url).pathname;
    const source = ts.transpileModule(readFileSync(filename, 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
      fileName: filename,
    }).outputText;
    const module = { exports: {} };
    vm.runInThisContext(`(function(require,module,exports,window,fetch,setTimeout,clearTimeout){${source}\n})`, { filename })(
      (dependency) => {
        if (Object.hasOwn(overrides, dependency)) return overrides[dependency];
        if (dependency.startsWith('./')) {
          return load(path.posix.join(path.posix.dirname(relative), `${dependency}.ts`));
        }
        return require(dependency);
      }, module, module.exports, window, fetcher, window.setTimeout, window.clearTimeout,
    );
    return module.exports;
  }
  const api = load('lib/api.ts');
  api.setAccessToken('synthetic-test-token');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const observer = new QueryObserver(client, {
    queryKey: ['kitchen-tv-queue', user.sub], enabled: false, retry: false, gcTime: Infinity,
  });
  // State persists across manual renders. Effects stay inert: no SSE, polling or services.
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], (next) => {
        slots[index] = typeof next === 'function' ? next(slots[index]) : next;
      }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ??= { current: initial }; },
    useEffect() {},
  };
  const { useKitchenTvQueue } = load('features/kitchen/useKitchenTvQueue.ts', {
    react,
    '@tanstack/react-query': {
      useQuery(options) { queryOptions = options; return observer.getCurrentResult(); },
      useQueryClient: () => client,
    },
    '@/features/auth/auth-provider': { useAuth: () => ({ user, loading: false }) },
    '@/lib/api': api,
  });
  let preparationOnly = false;
  function render() {
    cursor = 0;
    const result = useKitchenTvQueue({ preparationOnly });
    observer.setOptions({ ...queryOptions, enabled: false, gcTime: Infinity });
    return result;
  }
  render();
  t.after(() => {
    observer.destroy();
    client.clear();
    assert.equal(responses.length, 0);
    assert.equal(timers.size, 0, 'query timeout cleanup must complete');
  });
  return {
    render, requests, urls,
    setPreparationOnly(value) { preparationOnly = value; render(); return render(); },
    raw: () => observer.getCurrentResult(),
    queryFn: () => queryOptions.queryFn,
    respond(next) { responses.push(next); },
    async fetch(status, payload = {}) {
      responses.push({ status, payload });
      await observer.refetch();
      return render();
    },
    switchUser(sub) {
      user = { ...user, sub };
      render(); // Install the new subject's query key and queryFn.
      return render();
    },
  };
}

function assertDenied(result) {
  assert.equal(result.authorizationLost, true);
  assert.equal(result.canRead, false);
  assert.equal(result.data, undefined);
}

test('cached 200 -> 403 -> 503 stays private until a fresh valid 200 for the same subject', async (t) => {
  const h = harness(t);
  const initial = await h.fetch(200, snapshot('cached'));
  assert.equal(initial.data[0].id, 'cached');
  assert.equal(initial.canRead, true);
  assertDenied(await h.fetch(403));
  const transient = await h.fetch(503);
  assert.equal(transient.error.status, 503);
  assert.equal(h.raw().data[0].id, 'cached', 'TanStack retains the successful cache after errors');
  assertDenied(transient);
  const recovered = await h.fetch(200, snapshot('fresh'));
  assert.equal(recovered.authorizationLost, false);
  assert.equal(recovered.canRead, true);
  assert.equal(recovered.data[0].id, 'fresh');
});

test('TV preparation projection has an isolated cache; cashier default retains the full queue', async (t) => {
  const h = harness(t);
  await h.fetch(200, snapshot('full-order'));
  assert.doesNotMatch(h.urls.at(-1), /station=/);
  assert.equal(h.setPreparationOnly(true).data, undefined, 'full POS cache cannot become a preparation snapshot');
  const prepared = await h.fetch(200, snapshot('preparation-order'));
  assert.match(h.urls.at(-1), /station=preparation/);
  assert.equal(prepared.data[0].id, 'preparation-order');
  assert.equal(h.setPreparationOnly(false).data[0].id, 'full-order');
});

test('preparation hook excludes categorized drinks but the cashier projection retains them', async (t) => {
  const h = harness(t);
  const payload = snapshot('mixed');
  payload.items[0].items = ['adiciones', 'bebidas', 'aguas'].map((slug, index) => ({
    id: `item-${index}`, productId: `product-${index}`, quantity: '1.000',
    notes: 'Sin papas', modifiersSnapshot: [{ label: 'Salsa aparte' }],
    product: { name: `Producto ${index}`, code: `P-${index}`, category: { slug } },
  }));
  assert.equal((await h.fetch(200, payload)).data[0].items.length, 3);
  h.setPreparationOnly(true);
  const result = await h.fetch(200, payload);
  assert.match(h.urls.at(-1), /station=preparation/);
  assert.deepEqual(result.data[0].items.map(({ id }) => id), ['item-0']);
  assert.equal(result.data[0].items[0].quantity, 1);
  assert.equal(result.data[0].items[0].notes, 'Sin papas');
  assert.equal(h.setPreparationOnly(false).data[0].items.length, 3);
});

test('an invalid complete snapshot cannot clear a previous revocation', async (t) => {
  const h = harness(t);
  await h.fetch(200, snapshot('cached'));
  assertDenied(await h.fetch(403));
  const invalid = await h.fetch(200, { ...snapshot('invalid'), snapshotComplete: false });
  assert.match(invalid.error.message, /snapshot/i);
  assertDenied(invalid);
  assertDenied(await h.fetch(503));
});

test('a late successful response to an aborted queryFn cannot clear revocation', async (t) => {
  const h = harness(t);
  await h.fetch(200, snapshot('cached'));
  assertDenied(await h.fetch(403));
  let resolveResponse;
  h.respond(() => new Promise((resolve) => { resolveResponse = resolve; }));
  const abort = new AbortController();
  const pending = h.queryFn()({ signal: abort.signal });
  abort.abort();
  assert.equal(h.requests.at(-1).signal.aborted, true);
  // Deliberately deliver a late response despite abort to exercise the queryFn guard.
  resolveResponse(new Response(JSON.stringify(snapshot('aborted-success')), { status: 200 }));
  await pending;
  assertDenied(await h.fetch(503)); // A current 403 must not mask an accidentally cleared latch.
  assert.equal(h.raw().data[0].id, 'cached');
});

test('a successful old-subject queryFn cannot clear the current subject revocation', async (t) => {
  const h = harness(t);
  await h.fetch(200, snapshot('subject-a-cache'));
  const queryForA = h.queryFn();
  h.switchUser('subject-b');
  await h.fetch(200, snapshot('subject-b-cache'));
  assertDenied(await h.fetch(403));
  h.respond({ status: 200, payload: snapshot('late-subject-a') });
  await queryForA({ signal: new AbortController().signal });
  assertDenied(await h.fetch(503));
  assert.equal(h.raw().data[0].id, 'subject-b-cache');
  const recovered = await h.fetch(200, snapshot('subject-b-fresh'));
  assert.equal(recovered.authorizationLost, false);
  assert.equal(recovered.data[0].id, 'subject-b-fresh');
});
