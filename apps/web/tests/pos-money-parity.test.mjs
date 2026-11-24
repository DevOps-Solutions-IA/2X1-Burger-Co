import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const repo = path.resolve(import.meta.dirname, '../../..');
function load(relative, overrides = {}) {
  const file = path.join(repo, relative);
  const localRequire = createRequire(file);
  const module = { exports: {} };
  const source = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInThisContext(`(function(require,module,exports){${source}\n})`, { filename: file })(
    name => overrides[name] ?? localRequire(name), module, module.exports,
  );
  return module.exports;
}
const money = load('apps/web/src/lib/money-format.ts');
const web = load('apps/web/src/features/pos/pos.helpers.ts', { '../../lib/money-format': money });
const api = load('apps/api/src/modules/orders/order-total-adjustment.ts');
const { Prisma } = createRequire(path.join(repo, 'apps/api/package.json'))('@prisma/client');

test('5000 deterministic carts match PostgreSQL Decimal line rounding and server adjustment algebra', () => {
  let seed = 40;
  const random = max => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % max; };
  for (let iteration = 0; iteration < 5000; iteration++) {
    const cart = Array.from({ length: 1 + random(8) }, (_, index) => ({
      productId: `product-${index}`, price: (1 + random(10_000_000)) / 100, quantity: (1 + random(5000)) / 1000,
    }));
    const original = JSON.stringify(cart);
    const subtotal = cart.reduce((sum, item) => {
      const line = new Prisma.Decimal(item.price).mul(item.quantity).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
      assert.equal(web.getPosLineTotal(item.quantity, item.price), line.toNumber());
      return sum.add(line);
    }, new Prisma.Decimal(0));
    assert.equal(web.getPosProductSubtotal(cart), subtotal.toNumber());
    const fee = new Prisma.Decimal(random(100_000)).div(100);
    const desired = new Prisma.Decimal(1 + random(100_000_000)).div(100);
    const serverAdjustment = api.resolveDesiredOrderTotal(subtotal, fee, desired.toNumber());
    const preview = web.getPosFinancialSummary(subtotal.toNumber(), fee.toNumber(), desired.toNumber());
    assert.equal(preview.manualCharge, serverAdjustment.manualCharge.toNumber());
    assert.equal(preview.discount, serverAdjustment.discount.toNumber());
    assert.equal(preview.total, api.calculateOrderTotal(subtotal, fee, serverAdjustment).toNumber());
    assert.equal(JSON.stringify(cart), original);
    assert.deepEqual(web.buildOrderItemSnapshots(cart), cart.map(item => ({
      productId: item.productId, quantity: item.quantity, unitPrice: item.price,
    })));
  }
});
