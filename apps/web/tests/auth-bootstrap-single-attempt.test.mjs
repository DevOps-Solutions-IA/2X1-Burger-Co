import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const filename = new URL('../src/features/auth/auth-provider.tsx', import.meta.url);
const source = ts.transpileModule(readFileSync(filename, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.ReactJSX },
}).outputText;

class ApiError extends Error {
  constructor(status) { super('controlled profile failure'); this.status = status; }
}

async function observe(initialRefresh, profileStatuses = []) {
  const effects = [];
  const values = [];
  let requests = 0, profileReads = 0, clears = 0;
  const module = { exports: {} };
  const react = {
    createContext: () => ({ Provider: 'provider' }),
    useContext: () => null,
    useEffect: fn => effects.push(fn),
    useMemo: fn => fn(),
    useRef: current => ({ current }),
    useState: initial => {
      const index = values.length;
      values.push(initial);
      return [initial, next => { values[index] = next; }];
    },
  };
  const profile = { sub: 'test-subject', roles: [], permissions: [] };
  const api = {
    ApiError,
    refreshSessionForBootstrap: async () => {
      requests++;
      if (initialRefresh === 'throw') throw new Error('controlled failure');
      return initialRefresh;
    },
    meRequest: async ({ bootstrap, signal }) => {
      assert.equal(bootstrap, true);
      assert.ok(signal instanceof AbortSignal);
      const status = profileStatuses[profileReads++];
      if (status !== undefined && status !== 200) throw new ApiError(status);
      return profile;
    },
    clearAccessToken: () => { clears++; },
    onSessionExpired: () => () => {},
  };
  const imports = {
    react, 'react/jsx-runtime': { jsx: () => null },
    sonner: { toast: { error() {} } },
    '@tanstack/react-query': { useQueryClient: () => ({}) },
    '@/lib/api': api,
  };
  vm.runInThisContext('(function(require,module,exports){' + source + '\n})')(
    key => { assert.ok(Object.hasOwn(imports, key), key); return imports[key]; },
    module, module.exports);
  module.exports.AuthProvider({ children: null });
  assert.equal(effects.length, 2);
  effects[0]();
  // Let the exact asynchronous bootstrap complete, including the bounded 400ms profile-read retry.
  await new Promise(resolve => setTimeout(resolve, 700));
  return { requests, profileReads, clears, user: values[0], loading: values[1],
    bootstrapUnavailable: values[3], profile };
}

const ok = { refreshed: true };
test('401 and 403 on refresh remain unauthorized without any replay or profile access', async () => {
  for (const status of [401, 403]) {
    const x = await observe({ refreshed: false, failureReason: 'unauthorized', status });
    assert.equal(x.requests, 1);
    assert.equal(x.profileReads, 0);
    assert.equal(x.user, null);
    assert.equal(x.bootstrapUnavailable, false);
    assert.equal(x.loading, false);
  }
});
test('transient refresh is distinguished without replaying the rotating POST', async () => {
  for (const status of [0, 429, 503]) {
    const x = await observe({ refreshed: false, failureReason: 'transient', status });
    assert.equal(x.requests, 1);
    assert.equal(x.profileReads, 0);
    assert.equal(x.user, null);
    assert.equal(x.bootstrapUnavailable, true);
    assert.equal(x.loading, false);
  }
});
test('successful bootstrap loads the profile once', async () => {
  const x = await observe(ok);
  assert.equal(x.requests, 1);
  assert.equal(x.profileReads, 1);
  assert.equal(x.user, x.profile);
  assert.equal(x.bootstrapUnavailable, false);
  assert.equal(x.loading, false);
});
test('safe GET /auth/me retries once after 503 without a second refresh POST', async () => {
  const x = await observe(ok, [503, 200]);
  assert.equal(x.requests, 1);
  assert.equal(x.profileReads, 2);
  assert.equal(x.user, x.profile);
  assert.equal(x.bootstrapUnavailable, false);
});
test('repeated /auth/me transport or provider failures reach the recovery UI', async () => {
  const x = await observe(ok, [0, 429]);
  assert.equal(x.requests, 1);
  assert.equal(x.profileReads, 2);
  assert.equal(x.user, null);
  assert.equal(x.bootstrapUnavailable, true);
  assert.equal(x.clears, 1);
});
test('confirmed /auth/me 401 or 403 stays fail-closed without retry', async () => {
  for (const status of [401, 403]) {
    const x = await observe(ok, [status]);
    assert.equal(x.requests, 1);
    assert.equal(x.profileReads, 1);
    assert.equal(x.user, null);
    assert.equal(x.bootstrapUnavailable, false);
    assert.equal(x.clears, 1);
  }
});
