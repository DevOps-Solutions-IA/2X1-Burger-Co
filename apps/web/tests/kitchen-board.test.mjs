import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const root = path.resolve(import.meta.dirname, '../src/features/kitchen');
function board() {
  const filename = path.join(root, 'kitchen-board.ts');
  if (!existsSync(filename)) return {};
  const module = { exports: {} };
  const output = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInThisContext(`(function(module,exports){${output}\n})`, { filename })(module, module.exports);
  return module.exports;
}

test('two orders expand, while twelve occupy equal cells across four columns and three rows', () => {
  const { kitchenBoardGeometry } = board();
  assert.equal(typeof kitchenBoardGeometry, 'function');
  const two = kitchenBoardGeometry(2, 1880, 960, 1);
  const twelve = kitchenBoardGeometry(12, 1880, 960, 1);
  assert.deepEqual([two.columns, two.rows, two.capacity], [2, 1, 2]);
  assert.deepEqual([twelve.columns, twelve.rows, twelve.capacity], [4, 3, 12]);
  assert.ok(two.cardWidth > twelve.cardWidth);
  assert.ok(two.cardHeight > twelve.cardHeight);
});

test('density stops at twelve, independent of the overflow queue size', () => {
  const { kitchenBoardGeometry } = board();
  assert.equal(typeof kitchenBoardGeometry, 'function');
  const full = kitchenBoardGeometry(12, 1880, 960, 1);
  for (const count of [13, 100, 10000]) assert.deepEqual(kitchenBoardGeometry(count, 1880, 960, 1), full);
});

test('few-order arrangements use the viewport instead of a single permanently full row', () => {
  const { kitchenBoardGeometry } = board();
  assert.equal(typeof kitchenBoardGeometry, 'function');
  for (const [count, columns, rows] of [[1, 1, 1], [2, 2, 1], [3, 3, 1], [4, 2, 2], [6, 3, 2], [8, 4, 2], [9, 3, 3], [10, 4, 3]]) {
    const grid = kitchenBoardGeometry(count, 1880, 960, 1);
    assert.deepEqual([grid.columns, grid.rows, grid.capacity], [columns, rows, count]);
    assert.equal(grid.columns * grid.cardWidth + (grid.columns - 1) * grid.gap, 1880);
    assert.equal(grid.rows * grid.cardHeight + (grid.rows - 1) * grid.gap, 960);
  }
});

test('720p reduces capacity rather than shrinking cards below the legibility floor; 4K scales physically', () => {
  const { kitchenBoardGeometry } = board();
  assert.equal(typeof kitchenBoardGeometry, 'function');
  const small = kitchenBoardGeometry(12, 1248, 600, 1);
  assert.equal(small.capacity, 6);
  assert.ok(small.cardWidth >= 320 && small.cardHeight >= 260);
  const hd = kitchenBoardGeometry(12, 1880, 960, 1);
  const uhd = kitchenBoardGeometry(12, 3760, 1920, 2);
  assert.equal(uhd.capacity, 12);
  assert.equal(uhd.cardWidth, 2 * hd.cardWidth);
  assert.equal(uhd.cardHeight, 2 * hd.cardHeight);
});

test('invalid counts, dimensions and scaling fail explicitly, while an empty queue has no cards', () => {
  const { kitchenBoardGeometry } = board();
  assert.equal(typeof kitchenBoardGeometry, 'function');
  for (const args of [[-1, 1880, 960, 1], [1.5, 1880, 960, 1], [10001, 1880, 960, 1],
    [12, NaN, 960, 1], [12, 1880, 0, 1], [12, 1880, 960, 0], [12, 100, 100, 1]]) {
    assert.throws(() => kitchenBoardGeometry(...args), /pantalla|geometr|limite|comanda/i);
  }
  assert.equal(kitchenBoardGeometry(0, 1880, 960, 1).capacity, 0);
});
