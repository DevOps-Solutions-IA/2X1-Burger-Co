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

async function observe(outcome) {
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
    tryRefreshToken: async () => {
      requests++;
      if (outcome === 'throw') throw new Error('controlled failure');
      return outcome === 'ok';
    },
    meRequest: async () => { profileReads++; return profile; },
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
  // Let the exact asynchronous bootstrap complete, including the predecessor's 500ms retry.
  await new Promise(resolve => setTimeout(resolve, 700));
  return { requests, profileReads, clears, user: values[0], loading: values[1], profile };
}

test('bootstrap does not replay a rejected or ambiguous refresh', async () => {
  const x = await observe('false');
  assert.equal(x.requests, 1);
  assert.equal(x.profileReads, 0);
  assert.equal(x.user, null);
  assert.equal(x.loading, false);
});
test('successful bootstrap loads the profile once', async () => {
  const x = await observe('ok');
  assert.equal(x.requests, 1);
  assert.equal(x.profileReads, 1);
  assert.equal(x.user, x.profile);
  assert.equal(x.loading, false);
});
test('bootstrap exception clears local state without replay', async () => {
  const x = await observe('throw');
  assert.equal(x.requests, 1);
  assert.equal(x.profileReads, 0);
  assert.equal(x.clears, 1);
  assert.equal(x.loading, false);
});
