import { Prisma } from '@prisma/client';
import { summarizeSoldComponents } from './sold-components';

const soldAt = new Date('2020-01-01T00:00:00Z');
const current = new Date('2026-11-16T00:00:00Z');
const ingredient = (code: string, quantity: string | number, unit = 'unit') => ({
  quantity, wastePercent: 90,
  ingredient: { code, createdAt: current, updatedAt: current, unit: { code: unit } },
});
const recipe = (items = [ingredient('CARNE-100', 2), ingredient('PAN-HAMB', 1)], yieldQuantity = '1') => ({
  isActive: true, updatedAt: current, yieldQuantity, items,
});
const product = (overrides = {}) => ({ name: 'Future addition', kind: 'PREPARED', recipes: [recipe()], ...overrides });
type Product = Parameters<typeof summarizeSoldComponents>[0][number]['items'][number]['product'];
const item = (value: Product, quantity: string | number | Prisma.Decimal = 1) => ({
  productId: 'actual-product-id', product: value, quantity,
});
const calculate = (...items: ReturnType<typeof item>[]) => summarizeSoldComponents([{ status: 'PAID', soldAt, items }]);

describe('sold composition calculator using current recipes only (no database)', () => {
  it('counts the confirmed DIRECT_STOCK double meat recipe as 2 meat and 1 bread', () => {
    expect(calculate(item(product({ name: 'DOBLE CARNE', kind: 'DIRECT_STOCK' }))))
      .toMatchObject({ meat: 2, bread: 1, basis: 'current_recipe' });
  });

  it('leaves Sencilla bread unavailable and reports affected sold quantity, not invented bread units', () => {
    const sencilla = product({ name: 'Sencilla', recipes: [recipe([ingredient('CARNE-100', 1)])] });
    expect(calculate(item(sencilla, '0.1'), item(sencilla, '0.2'))).toMatchObject({
      meat: 0.3, bread: null, coverage: { bread: 'unavailable' }, basis: 'current_recipe',
      unresolvedByProduct: [{ productId: 'actual-product-id', soldQuantity: 0.3,
        components: ['bread', 'friesPortions', 'drinks'] }],
    });
  });

  it('reports unstructured additions without guessing meat from their name', () => {
    const addition = product({ name: 'Adicion carne', kind: 'DIRECT_STOCK', recipes: [] });
    expect(calculate(item(addition, 3))).toMatchObject({
      meat: null, bread: null,
      unresolvedByProduct: [{ productId: 'actual-product-id', soldQuantity: 3,
        components: ['meat', 'bread', 'friesPortions', 'drinks'] }],
    });
  });

  it.each(['MaxyFamily', 'MaxiFamily'])('expands a future %s product without requiring a SKU', name => {
    expect(calculate(item(product({ name, recipes: [recipe([
      ingredient('CARNE-100', 6), ingredient('PAN-HAMB', 6), ingredient('PAPA-PORCION', 1),
    ])] })))).toMatchObject({ meat: 6, bread: 6, friesPortions: 1, drinks: null });
  });

  it.each(['PREPARED', 'DIRECT_STOCK'])('expands current %s recipes once using Decimal and yield, never waste', kind => {
    const result = calculate(item(product({ kind, recipes: [recipe(undefined, '2')] }), new Prisma.Decimal('0.1')),
      item(product({ kind, recipes: [recipe(undefined, '2')] }), '0.2'));
    expect(result).toMatchObject({ meat: 0.3, bread: 0.15, basis: 'current_recipe' });
  });

  it.each(['Maxy Family', 'Maxi Family', 'MaxyFamily', 'MaxiFamily'])('adds only the owner fries fallback for exact alias %s', name => {
    const result = calculate(item(product({ name, recipes: [recipe([
      ingredient('CARNE-100', 6), ingredient('PAN-HAMB', 6),
    ])] }), '1.5'));
    expect(result).toMatchObject({ meat: 9, bread: 9, friesPortions: 1.5, drinks: null });
    expect(result.warnings.join(' ')).toMatch(/Maxy Family.*owner/);
  });

  it('applies the explicit owner fries fallback without inventing meat, bread, drinks or products', () => {
    expect(calculate(item(product({ name: 'Maxy Family', recipes: [] }), 2)))
      .toMatchObject({ meat: null, bread: null, friesPortions: 2, drinks: null });
    expect(calculate(item(product({ name: 'Promo Maxy Family extra', recipes: [] }))))
      .toMatchObject({ meat: null, bread: null, friesPortions: null, drinks: null });
  });

  it('counts a future portion ingredient and standalone fries once, suppressing the Maxy fallback', () => {
    const result = calculate(item(product({ name: 'Maxy Family', recipes: [recipe([
      ingredient('PAPA-PORCION', '0.5'), ingredient('CARNE-100', 6), ingredient('PAN-HAMB', 6),
    ])] }), 2), item({ code: 'PAPA FRANCESA', name: 'Explicit fries', kind: 'DIRECT_STOCK', unit: { code: 'unit' } }, '0.2'));
    expect(result.friesPortions).toBe(1.2);
    expect(result.warnings.join(' ')).not.toMatch(/fallback/);
    expect(calculate(item(product({ recipes: [recipe([ingredient('PAPA-PORCION', 3)], '2')] }), 2)).friesPortions).toBe(3);
  });

  it('never turns grams into portions, including a malformed Maxy portion ingredient', () => {
    expect(calculate(item(product({ recipes: [recipe([ingredient('PAPA-PORCION', 200, 'g')])] }))).friesPortions).toBeNull();
    expect(calculate(item(product({ name: 'Maxy Family', recipes: [recipe([ingredient('PAPA-PORCION', 200, 'g')])] }))).friesPortions).toBeNull();
    expect(calculate(item(product({ name: 'Maxy Family', recipes: [recipe([ingredient('PAPA-GRAMOS', 200, 'g')])] }))).friesPortions).toBe(1);
  });

  it('counts PREPARED beverages by sold units and still expands their current recipe', () => {
    expect(calculate(item(product({ category: { slug: 'bebidas' }, unit: { code: 'piece' } }), '0.3')))
      .toMatchObject({ drinks: 0.3, meat: 0.6, bread: 0.3 });
    expect(calculate(item(product({ category: { slug: 'aguas' }, unit: { code: 'g' } }))).drinks).toBeNull();
  });

  it('treats a future mango milk beverage recipe as a drink, not missing burgers or fries', () => {
    const juice = product({ name: 'Jugo mango futuro', category: { slug: 'bebidas' }, unit: { code: 'unit' },
      recipes: [recipe([ingredient('MANGO', 200, 'g'), ingredient('LECHE', 100, 'ml')])],
    });
    const result = calculate(item(juice, '0.1'), item(juice, '0.2'));
    expect(result).toMatchObject({ meat: 0, bread: 0, friesPortions: 0, drinks: 0.3,
      coverage: { meat: 'complete', bread: 'complete', friesPortions: 'complete', drinks: 'complete' },
      unresolvedByProduct: [], warnings: [], basis: 'current_recipe',
    });
  });

  it('counts explicit fries only once even when their recipe also expresses a portion', () => {
    expect(calculate(item(product({ code: 'PAPA FRANCESA', unit: { code: 'unit' },
      recipes: [recipe([ingredient('PAPA-PORCION', 1), ingredient('CARNE-100', 2)])] }), 2)))
      .toMatchObject({ friesPortions: 2, meat: 4 });
  });

  it.each(['__proto__', 'constructor', 'toString'])('does not recognize unknown ingredient identifier %s', code => {
    expect(calculate(item(product({ recipes: [recipe([ingredient(code, 2)])] }))))
      .toMatchObject({ meat: null, bread: null, friesPortions: null });
  });

  it.each(['not-a-number', 'NaN', 'Infinity', '-1', '0'])('omits invalid sold quantity %s without throwing', quantity => {
    expect(calculate(item(product(), quantity))).toMatchObject({ meat: null, bread: null, drinks: null, friesPortions: null });
  });

  it('does not let a malformed recognized recipe quantity crash a closure', () => {
    expect(calculate(item(product({ recipes: [recipe([ingredient('CARNE-100', 'invalid')])] }))))
      .toMatchObject({ meat: null, bread: null });
  });

  it('selects the active recipe rather than an inactive recipe at index zero', () => {
    expect(calculate(item(product({ recipes: [{ ...recipe(), isActive: false }, recipe()] }))))
      .toMatchObject({ meat: 2, bread: 1 });
  });

  it('does not guess between multiple active recipes or accept invalid yield', () => {
    expect(calculate(item(product({ recipes: [recipe(), recipe()] })))).toMatchObject({ meat: null, bread: null });
    expect(calculate(item(product({ recipes: [recipe(undefined, '0')] })))).toMatchObject({ meat: null, bread: null });
  });

  it('retains privacy and immutability, and excludes cancelled items', () => {
    const sales = [{ status: 'PAID', soldAt, items: [item(product())], customerPhone: 'private-phone',
      payments: [{ amount: 99 }], total: 99 }, { status: 'CANCELLED', soldAt, items: [item(product(), 999)] }];
    const original = JSON.stringify(sales);
    const result = summarizeSoldComponents(sales);
    expect(result.meat).toBe(2);
    expect(JSON.stringify(result)).not.toMatch(/private-phone|payments|amount|totalPrice/);
    expect(JSON.stringify(sales)).toBe(original);
  });
});
