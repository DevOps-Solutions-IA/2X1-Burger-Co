import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const catalog = JSON.parse(readFileSync(
  resolve(import.meta.dirname, '../../docs/catalogo/catalogo-comercial-final-aprobado.json'), 'utf8',
));

test('the final approved catalog has exact source provenance and inventory counts', () => {
  assert.equal(catalog.authority.filename, 'catalogo_productos_final(1).pdf');
  assert.equal(catalog.authority.pages, 7);
  assert.match(catalog.authority.sha256, /^[a-f0-9]{64}$/);
  assert.equal(catalog.products.filter(x => x.status === 'active').length, 68);
  assert.equal(catalog.products.filter(x => x.status === 'inactive').length, 28);
  assert.equal(catalog.excluded.length, 5);
  assert.equal(catalog.sharedReferences.length, 3);
});

test('no SKU, stock, recipe or other identifiers are invented', () => {
  for (const product of catalog.products) {
    assert.equal(product.sku, null);
    assert.ok(product.name.trim());
    assert.ok(product.priceCop > 0 && Number.isInteger(product.priceCop));
    assert.equal(product.source, catalog.authority.filename);
    assert.ok(['active', 'inactive'].includes(product.status));
    assert.ok(['recorded', 'shared', 'unassigned', 'not_recorded'].includes(product.stock.state));
    if (product.stock.state === 'recorded') {
      assert.ok(Number.isInteger(product.stock.quantity) && product.stock.quantity >= 0);
    } else {
      assert.equal(product.stock.quantity, null);
    }
  }
  for (const shared of catalog.sharedReferences) {
    assert.equal(shared.stockQuantity, null);
    assert.ok(shared.sourcePriceColumnCop >= 0);
  }
  assert.equal(catalog.policy.neverSeedProductionAutomatically, true);
  assert.equal(catalog.policy.skuMappingRequired, true);
  assert.equal(catalog.policy.preserveExistingIngredients, true);
});

test('commercial prices, excluded items and shared stock follow the seven-page PDF', () => {
  const byName = (name, status) => catalog.products.find(x => x.name === name && x.status === status);
  assert.equal(byName('Hamburguesa 2x1', 'active')?.priceCop, 25000);
  assert.equal(byName('Coca-Cola Original – 400 ml', 'active')?.priceCop, 5000);
  assert.equal(byName('Coca-Cola Original – 1,5 L', 'active')?.priceCop, 12000);
  assert.equal(byName('Gatorade', 'active')?.priceCop, 5000);
  assert.equal(byName('Gatorade', 'inactive')?.priceCop, 8000);
  assert.equal(byName('Uva Postobón – 1,5 L', 'active')?.stock.state, 'unassigned');
  assert.equal(byName('Jugo Natural de Mango en Agua – 16 oz', 'active')?.stock.state, 'shared');
  assert.equal(byName('Combo Triple Todo', 'active')?.stock.quantity, 0);
  assert.ok(catalog.excluded.some(x => x.name === 'Batido Natural de Pulpa'));
  assert.ok(catalog.excluded.some(x => x.name === 'Limón Postobón – 1,5 L'));
  assert.equal(byName('Limón Postobón – 1,5 L', 'active'), undefined);
});

test('no duplicates within an identical sales state; cross-status legacy names are allowed', () => {
  const keys = catalog.products.map(x =>
    x.status + '|' + x.name.normalize('NFKC').trim().toLocaleLowerCase('es-CO'),
  );
  assert.equal(new Set(keys).size, keys.length);
});
