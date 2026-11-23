import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(new URL('../src/lib/api-response.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const moduleExports = {};
new Function('exports', compiled)(moduleExports);
const parse = moduleExports.parseOptionalJsonResponse;
const api = readFileSync(new URL('../src/lib/api.ts', import.meta.url), 'utf8');
const recipe = readFileSync(new URL('../src/app/(app)/recipes/page.tsx', import.meta.url), 'utf8');
const bundle = readFileSync(new URL('../src/app/(app)/recipes/bundle-editor.tsx', import.meta.url), 'utf8');

test('NestJS HTTP 200 with no recipe and zero body bytes becomes null, not an error', async () => {
  assert.equal(await parse({ text: async () => '' }), null);
  assert.equal(await parse({ text: async () => '  ' }), null);
});
test('existing recipes and bundles are parsed without loss', async () => {
  const value = { id: 'r1', isActive: true, items: [{ ingredientId: 'cheese', quantity: '1' }] };
  assert.deepEqual(await parse({ text: async () => JSON.stringify(value) }), value);
  assert.deepEqual(await parse({ text: async () => '{"version":3,"components":[]}' }), {
    version: 3, components: [],
  });
});
test('invalid nonempty bodies never masquerade as a missing recipe', async () => {
  await assert.rejects(parse({ text: async () => 'NOT_JSON' }), SyntaxError);
  await assert.rejects(parse({ text: async () => '<html>error</html>' }), SyntaxError);
});
test('only opted-in GET requests can accept missing JSON; other endpoints remain strict', () => {
  assert.match(api, /options\?\.allowEmptyJsonAsNull && \(!init\?\.method \|\| init\.method\.toUpperCase\(\) === 'GET'\)/);
  assert.match(api, /return response\.json\(\) as Promise<T>/);
  assert.equal((recipe.match(/allowEmptyJsonAsNull: true/g) ?? []).length, 1);
  assert.equal((bundle.match(/allowEmptyJsonAsNull: true/g) ?? []).length, 1);
  assert.match(recipe, /cache: 'no-store'/);
  assert.match(bundle, /cache: 'no-store'/);
});
test('editors prohibit overwrite after a failed fetch and provide retry', () => {
  assert.match(recipe, /loadedProductId === productId && recipe\.isSuccess && !recipe\.isFetching/);
  assert.match(recipe, /No fue posible cargar la receta\. No se permite sobrescribirla/);
  assert.match(bundle, /loaded && activeBundle\.isSuccess && !activeBundle\.isFetching/);
  assert.match(bundle, /catalog\.isSuccess && !catalog\.isFetching/);
  assert.match(bundle, /disabled=\{!valid \|\| !dirty \|\| editLocked\}/);
  assert.match(bundle, /Reintentar componentes/);
});
