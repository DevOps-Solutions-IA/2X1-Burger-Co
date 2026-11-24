import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = readFileSync(new URL('./recipe-form.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
const exports = {};
new Function('exports', compiled)(exports);

test('loading rows preserves waste, notes and decimal quantities', () => {
  assert.deepEqual(exports.toRecipeRows({ items: [{ ingredientId: 'i', quantity: '1.125', wastePercent: '12.5', notes: 'Cortar fino' }] }),
    [{ ingredientId: 'i', quantity: '1.125', wastePercent: '12.5', notes: 'Cortar fino' }]);
});

test('payload keeps recipe metadata and all item relations', () => {
  const rows = [{ ingredientId: 'i', quantity: '2.5', wastePercent: '10', notes: 'Preparar' }];
  assert.deepEqual(exports.recipePayload(rows, { name: 'Base', yieldQuantity: '2', instructions: 'Mezclar' }), {
    name: 'Base', yieldQuantity: 2, instructions: 'Mezclar',
    items: [{ ingredientId: 'i', quantity: 2.5, wastePercent: 10, notes: 'Preparar' }],
  });
});

test('empty recipe creates one editable line', () => {
  assert.equal(exports.toRecipeRows(null).length, 1);
});

test('client rejects excess precision without rounding', () => {
  for (const [value, precision, minimum] of [['1.2345', 3, 0.001], ['0.005', 2, 0], ['1e-7', 2, 0]]) {
    assert.equal(exports.isRecipeDecimal(value, precision, minimum), false);
  }
  assert.throws(() => exports.recipePayload([{ ingredientId: 'i', quantity: '1', wastePercent: '0.005', notes: '' }],
    { name: 'Base', yieldQuantity: '1', instructions: '' }), /decimales/);
  assert.throws(() => exports.recipePayload([{ ingredientId: 'i', quantity: '1.2345', wastePercent: '0', notes: '' }],
    { name: 'Base', yieldQuantity: '1', instructions: '' }), /decimales/);
  assert.throws(() => exports.recipePayload([{ ingredientId: 'i', quantity: '1', wastePercent: '0', notes: '' }],
    { name: 'Base', yieldQuantity: '1.2345', instructions: '' }), /decimales/);
});

test('client accepts exact schema precision and equivalent trailing zeroes', () => {
  for (const [value, precision, minimum] of [['1.234', 3, 0.001], ['0.001', 3, 0.001], ['0.01', 2, 0], ['0', 2, 0], ['1.2300', 3, 0.001], ['1e-2', 2, 0]]) {
    assert.equal(exports.isRecipeDecimal(value, precision, minimum), true);
  }
});

test('page guards loading/errors, uses confirmed archive and permission-bound mutations', () => {
  const page = readFileSync(new URL('./page.tsx', import.meta.url), 'utf8');
  assert.match(page, /ConfirmDialog/);
  assert.match(page, /method: 'DELETE'/);
  assert.match(page, /recipe\.isError/);
  assert.match(page, /recipe\.isFetching/);
  assert.match(page, /canEdit/);
  assert.match(page, /mutationFn: \(targetProductId: string\)/);
  assert.match(page, /no podrá cobrarse hasta reactivar su receta/);
  assert.match(page, /conserva sus ingredientes para el historial/);
});


test('page supports separate archive and permanent deletion with explicit confirmation', () => {
  const page = readFileSync(new URL('./page.tsx', import.meta.url), 'utf8');
  assert.match(page, /Archivar receta/);
  assert.match(page, /Eliminar definitivamente/);
  assert.match(page, /\/recipes\/\$\{targetProductId\}\/permanent/);
  assert.match(page, /setDeleteTarget/);
  assert.match(page, /Solo se permite si el producto no tiene ventas ni comandas/);
});
