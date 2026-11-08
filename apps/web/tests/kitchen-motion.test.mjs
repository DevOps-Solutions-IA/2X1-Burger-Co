import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

function motion() {
  const filename = path.resolve(import.meta.dirname, '../src/features/kitchen/useKitchenBoardMotion.ts');
  if (!existsSync(filename)) return {};
  const source = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  vm.runInThisContext(`(function(require,module,exports){${source}\n})`)(() => ({}), module, module.exports);
  return module.exports;
}

test('served order compaction moves remaining cards upward without changing their FIFO identity', () => {
  const { kitchenBoardMoves } = motion();
  assert.equal(typeof kitchenBoardMoves, 'function');
  const before = new Map([['a', { left: 0, top: 0 }], ['b', { left: 400, top: 0 }], ['c', { left: 0, top: 300 }]]);
  const after = new Map([['b', { left: 0, top: 0 }], ['c', { left: 400, top: 0 }], ['d', { left: 0, top: 300 }]]);
  assert.deepEqual(kitchenBoardMoves(before, after), [
    { id: 'b', x: 400, y: 0, entering: false },
    { id: 'c', x: -400, y: 300, entering: false },
    { id: 'd', x: 0, y: 20, entering: true },
  ]);
  assert.deepEqual([...before.keys()], ['a', 'b', 'c']);
  assert.deepEqual([...after.keys()], ['b', 'c', 'd']);
});

test('unchanged queue positions produce no decorative/repeated animation', () => {
  const { kitchenBoardMoves } = motion();
  assert.equal(typeof kitchenBoardMoves, 'function');
  const positions = new Map([['a', { left: 0, top: 0 }]]);
  assert.deepEqual(kitchenBoardMoves(positions, new Map(positions)), []);
});
