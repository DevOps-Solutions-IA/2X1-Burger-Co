import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(new URL('../src/lib/api-response.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}
let refreshResult = false;
let expiredCount = 0;
const exported = {};
new Function('exports', 'require', compiled)(exported, (name) => {
  assert.equal(name, './api');
  return {
    ApiError,
    expireCurrentSession: () => { expiredCount += 1; },
    getStoredAccessToken: () => 'synthetic-token',
    resolveApiUrl: () => 'http://example.invalid/api',
    tryRefreshToken: async () => refreshResult,
  };
});
const parse = exported.parseOptionalJsonResponse;
const load = exported.apiFetchNullableRecipe;
const api = readFileSync(new URL('../src/lib/api.ts', import.meta.url), 'utf8');
const recipe = readFileSync(new URL('../src/app/(app)/recipes/page.tsx', import.meta.url), 'utf8');
const bundle = readFileSync(new URL('../src/app/(app)/recipes/bundle-editor.tsx', import.meta.url), 'utf8');

async function fakeRequest(responses, handler) {
  const old = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  try { return await handler(calls); }
  finally { globalThis.fetch = old; }
}

test('NestJS HTTP 200 with no recipe and no body becomes null, not an error', async () => {
  assert.equal(await parse({ text: async () => '' }), null);
  assert.equal(await parse({ text: async () => '  ' }), null);
  await fakeRequest([new Response(null, { status: 200 })], async calls => {
    assert.equal(await load('/recipes/cuid-one'), null);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://example.invalid/api/recipes/cuid-one');
    assert.equal(calls[0].options.cache, 'no-store');
    assert.equal(calls[0].options.credentials, 'include');
    assert.equal(calls[0].options.headers.get('Authorization'), 'Bearer synthetic-token');
  });
});
test('existing recipes and bundle versions load unchanged', async () => {
  const value = { id: 'r1', isActive: true, items: [{ ingredientId: 'cheese', quantity: '1' }] };
  assert.deepEqual(await parse({ text: async () => JSON.stringify(value) }), value);
  await fakeRequest([new Response(JSON.stringify(value), { status: 200 })], async () => {
    assert.deepEqual(await load('/recipes/cuid-one'), value);
  });
  await fakeRequest([new Response('{"version":3,"components":[]}', { status: 200 })], async () => {
    assert.deepEqual(await load('/recipes/cuid-one/bundle'), { version: 3, components: [] });
  });
});
test('malformed nonempty JSON fails and never masquerades as a missing recipe', async () => {
  await assert.rejects(parse({ text: async () => 'NOT_JSON' }), SyntaxError);
  await fakeRequest([new Response('<html>broken</html>', { status: 200 })], async () => {
    await assert.rejects(load('/recipes/cuid-one'), SyntaxError);
  });
});
test('403/500 and unavailable network fail closed rather than rewriting recipes', async () => {
  await fakeRequest([new Response(JSON.stringify({ message: 'Access denied' }), { status: 403 })], async () => {
    await assert.rejects(load('/recipes/cuid-one'), x => x instanceof ApiError && x.status === 403);
  });
  await fakeRequest([new Response('internal error', { status: 500 })], async () => {
    await assert.rejects(load('/recipes/cuid-one/bundle'), x => x instanceof ApiError && x.status === 500);
  });
  await fakeRequest([new Error('connection lost')], async () => {
    await assert.rejects(load('/recipes/cuid-one'), x => x instanceof ApiError && x.status === 0);
  });
});
test('401 requires authentication refresh; repeated 401 expires the session', async () => {
  expiredCount = 0;
  refreshResult = false;
  await fakeRequest([new Response(null, { status: 401 })], async () => {
    await assert.rejects(load('/recipes/cuid-one'), x => x instanceof ApiError && x.status === 401);
  });
  refreshResult = true;
  await fakeRequest([new Response(null, { status: 401 }), new Response(null, { status: 401 })], async calls => {
    await assert.rejects(load('/recipes/cuid-one'), x => x instanceof ApiError && x.status === 401);
    assert.equal(calls.length, 2);
    assert.equal(expiredCount, 1);
  });
  refreshResult = false;
});
test('nullable protocol is strictly limited to recipe GET routes', async () => {
  for (const path of ['/sales', '/auth/login', '/recipes/x/permanent', '/recipes/../../orders']) {
    await assert.rejects(load(path), x => x instanceof ApiError && x.status === 400);
  }
  assert.equal(api.includes('allowEmptyJsonAsNull'), false);
  assert.equal(recipe.includes('apiFetchNullableRecipe<Recipe>'), true);
  assert.equal(bundle.includes('apiFetchNullableRecipe<BundleVersion>'), true);
  assert.match(bundle, /disabled=\{!valid \|\| !dirty \|\| editLocked\}/);
  assert.match(bundle, /Reintentar componentes/);
});
