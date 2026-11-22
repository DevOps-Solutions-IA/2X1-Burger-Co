import { inflateSync } from 'node:zlib';
import { ReportsService } from './reports.service';
import { CashReconciliationService } from '../cash-register/cash-reconciliation.service';

const soldAt = new Date('2026-11-08T18:00:00Z');
const beforeSale = new Date('2026-11-01T00:00:00Z');
const recipe = {
  isActive: true, updatedAt: beforeSale, yieldQuantity: 2,
  items: [
    { quantity: 4, wastePercent: 10, ingredient: { code: 'CARNE-100', createdAt: beforeSale, updatedAt: beforeSale,
      unit: { code: 'piece', createdAt: beforeSale, updatedAt: beforeSale } } },
    { quantity: 2, wastePercent: 0, ingredient: { code: 'PAN-HAMB', createdAt: beforeSale, updatedAt: beforeSale,
      unit: { code: 'piece', createdAt: beforeSale, updatedAt: beforeSale } } },
  ],
};
const prepared = { name: 'Combo sin equivalencias por nombre', kind: 'PREPARED', recipes: [recipe] };
const drink = { name: 'Bebida', kind: 'DIRECT_STOCK', unit: { code: 'piece' }, category: { slug: 'bebidas' } };

function makeService(items: unknown[], extraSales: unknown[] = [], payments: unknown[] = []) {
  const sale = {
    id: 'sale', number: 'S-1', status: 'PAID', soldAt, channel: 'MOSTRADOR',
    total: 100, subtotal: 100, discount: 0, manualCharge: 0, deliveryFee: 0,
    createdBy: { fullName: 'Test operator' }, items, payments,
  };
  const saleFind = jest.fn().mockImplementation(async ({ where }) => [sale, ...extraSales]
    .filter(record => (record as typeof sale).status === where.status));
  const prisma = {
    sale: { findMany: saleFind, count: async () => 0 },
    cashSession: { findMany: async () => [] },
    purchase: { findMany: async () => [] }, expense: { findMany: async () => [] },
    paymentMethod: { findMany: async () => [] }, setting: { findMany: async () => [] },
    product: { findMany: async () => [] }, ingredient: { findMany: async () => [] },
    purchaseItem: { findMany: async () => [] },
  };
  const service = new ReportsService(prisma as never, {} as never, new CashReconciliationService(prisma as never));
  return { service, saleFind };
}

function item(product: unknown, quantity: number, productId = 'combo') {
  return { productId, product, quantity, totalPrice: 100, unitPrice: 100, estimatedCost: 0 };
}

function pdfText(pdf: Buffer) {
  return [...pdf.toString('latin1').matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].flatMap(match => {
    try {
      return [...inflateSync(Buffer.from(match[1]!, 'latin1')).toString('latin1').matchAll(/<([0-9a-f]+)>/gi)]
        .map(part => Buffer.from(part[1]!, 'hex').toString('latin1'));
    } catch { return []; }
  }).join('');
}

describe('sold components in the active cash-close report (no database)', () => {
  it('uses paid SaleItems once, respects recipe yield and fractions, and excludes waste from sold units', async () => {
    const { service, saleFind } = makeService([
      item(prepared, 1.25), item(prepared, 0.25), item(drink, 0.1, 'drink'), item(drink, 0.2, 'drink'),
    ], [{ status: 'CANCELLED', items: [item(prepared, 100)] }]);
    const report = await service['buildSummary'](beforeSale, soldAt);
    expect(report.sales).toMatchObject({
      soldComponents: {
        meat: 3, bread: 1.5, friesPortions: null, drinks: 0.3,
        basis: 'current_recipe',
      },
    });
    expect(saleFind.mock.calls[0]![0].where.status).toBe('PAID');
    expect(saleFind.mock.calls[0]![0].include.items.include.product.select.recipes).toBeDefined();
    expect(report.sales.soldComponents.warnings.length).toBeGreaterThan(0);
    expect(report.sales.total).toBe(100);
  });

  it.each([
    { ...prepared, recipes: [] },
    { ...prepared, recipes: [{ ...recipe, yieldQuantity: 0 }] },
    { ...prepared, recipes: [{ ...recipe, isActive: false }] },
  ])('does not invent a combo composition when the current recipe is missing or invalid', async product => {
    const { service } = makeService([item(product, 2)]);
    const report = await service['buildSummary'](beforeSale, soldAt);
    expect(report.sales.soldComponents).toMatchObject({ meat: null, bread: null, friesPortions: null, drinks: null });
    expect(report.sales.soldComponents.warnings.join(' ')).toContain('Combo sin equivalencias por nombre');
  });

  it('uses the current DIRECT_STOCK recipe for old sales, preserving financial and generic product totals', async () => {
    const product = { ...prepared, name: 'DOBLE CARNE', kind: 'DIRECT_STOCK', recipes: [{
      ...recipe, updatedAt: new Date('2026-11-09T00:00:00Z'),
    }] };
    const { service } = makeService([item(product, 2, 'double')]);
    const report = await service['buildSummary'](beforeSale, soldAt);
    expect(report.sales.soldComponents).toMatchObject({ meat: 4, bread: 2, basis: 'current_recipe' });
    expect(report.sales.total).toBe(100);
    expect(report.sales.byProduct).toEqual(expect.arrayContaining([
      expect.objectContaining({ productId: 'double', productName: 'DOBLE CARNE', quantity: 2 }),
    ]));
  });

  it('retains a future prepared drink in generic product detail while counting beverage units', async () => {
    const { service } = makeService([item({ ...drink, name: 'Jugo mango futuro', kind: 'PREPARED', recipes: [{
      ...recipe, items: [
        { quantity: 200, ingredient: { code: 'MANGO', unit: { code: 'g' } } },
        { quantity: 100, ingredient: { code: 'LECHE', unit: { code: 'ml' } } },
      ],
    }] }, 3, 'future-juice')]);
    const report = await service['buildSummary'](beforeSale, soldAt);
    expect(report.sales.soldComponents).toMatchObject({ drinks: 3, meat: 0, bread: 0, friesPortions: 0,
      warnings: [], unresolvedByProduct: [], basis: 'current_recipe' });
    expect(report.sales.byProduct).toEqual(expect.arrayContaining([
      expect.objectContaining({ productId: 'future-juice', productName: 'Jugo mango futuro', quantity: 3 }),
    ]));
    expect(report.sales.total).toBe(100);
  });

  it('does not convert grams to portions or recognize ingredient/product names as codes', async () => {
    const product = { ...prepared, name: '6 carnes panes papas Pepsi', recipes: [{ ...recipe, items: [
      { quantity: 200, ingredient: { code: 'CARNE-100', unit: { code: 'g' } } },
      { quantity: 1, ingredient: { code: 'OTHER', name: 'Pan de hamburguesa', unit: { code: 'piece' } } },
    ] }] };
    const { service } = makeService([item(product, 1)]);
    const report = await service['buildSummary'](beforeSale, soldAt);
    expect(report.sales.soldComponents).toMatchObject({ meat: null, bread: null, friesPortions: null, drinks: null });
  });

  it('returns exact zeroes when no paid items were sold', async () => {
    const { service } = makeService([]);
    const report = await service['buildSummary'](beforeSale, soldAt);
    expect(report.sales.soldComponents).toMatchObject({ meat: 0, bread: 0, friesPortions: 0, drinks: 0, warnings: [] });
  });

  it.each(['unit', 'piece'])('counts evidenced explicit fries and ingredients in %s, with component-specific coverage', async code => {
    const actualRecipe = { ...recipe, items: recipe.items.map(entry => ({ ...entry,
      ingredient: { ...entry.ingredient, unit: { ...entry.ingredient.unit, code } },
    })) };
    const fries = { code: 'PAPA FRANCESA', name: 'papa francesa', kind: 'DIRECT_STOCK',
      category: { slug: 'hamburguesas' }, unit: { code } };
    const beverage = { ...drink, unit: { code } };
    const { service } = makeService([
      item({ ...prepared, recipes: [actualRecipe] }, 1.25), item(fries, 0.1, 'fries'),
      item(fries, 0.2, 'fries'), item(beverage, 0.5, 'drink'),
    ]);
    const report = await service['buildSummary'](beforeSale, soldAt);
    expect(report.sales).toMatchObject({ soldComponents: {
      meat: 2.5, bread: 1.25, friesPortions: 0.3, drinks: 0.5,
      coverage: { meat: 'partial', bread: 'partial', friesPortions: 'partial', drinks: 'partial' },
      basis: 'current_recipe',
    } });
  });

  it('counts standalone fries and drinks completely, never by a matching name alone', async () => {
    const fries = { code: 'PAPA FRANCESA', name: 'Renamed product', kind: 'DIRECT_STOCK', unit: { code: 'unit' } };
    const { service } = makeService([item(fries, 2), item({ ...drink, unit: { code: 'unit' } }, 3, 'drink')]);
    const report = await service['buildSummary'](beforeSale, soldAt);
    expect(report.sales).toMatchObject({ soldComponents: {
      meat: 0, bread: 0, friesPortions: 2, drinks: 3,
      coverage: { meat: 'complete', bread: 'complete', friesPortions: 'complete', drinks: 'complete' },
    } });
    const unknown = makeService([item({ ...fries, code: 'UNKNOWN', name: 'papa francesa' }, 9)]);
    expect((await unknown.service['buildSummary'](beforeSale, soldAt)).sales.soldComponents.friesPortions).toBeNull();
  });

  it('projects recipe evidence only and never returns ingredient costs in cashier reports/PDFs', async () => {
    const costlyRecipe = { ...recipe, items: recipe.items.map(entry => ({ ...entry,
      ingredient: { ...entry.ingredient, costPrice: 87456321, supplierSecret: 'private-recipe-supplier' },
    })) };
    const { service, saleFind } = makeService([item({ ...prepared, recipes: [costlyRecipe] }, 1)]);
    const report = await service.getRange('2026-11-08', '2026-11-08', ['reports.read']);
    const projection = saleFind.mock.calls[0]![0].include.items.include.product.select;
    expect(projection.code).toBe(true);
    expect(projection.costPrice).toBeUndefined();
    expect(projection.recipes).toEqual({
      select: {
        isActive: true, updatedAt: true, yieldQuantity: true,
        items: { select: { quantity: true, ingredient: { select: {
          code: true, createdAt: true, updatedAt: true,
          unit: { select: { code: true, createdAt: true, updatedAt: true } },
        } } } },
      },
    });
    expect(JSON.stringify(report)).not.toMatch(/87456321|private-recipe-supplier/);
    expect(report.metrics.costOfSales).toBe(0);
    jest.spyOn(service, 'getOperational').mockResolvedValue(report as never);
    expect(pdfText(await service.generateOperationalPdf(['reports.read', 'reports.pdf'])))
      .not.toMatch(/87456321|private-recipe-supplier|costPrice/);
  });

  it('does not round nonzero fractional recipe components to zero in the PDF', async () => {
    const tinyRecipe = { ...recipe, items: recipe.items.map(entry => ({ ...entry, quantity: 0.001 })) };
    const { service } = makeService([item({ ...prepared, recipes: [tinyRecipe] }, 0.001)]);
    const report = await service['buildSummary'](beforeSale, soldAt);
    expect(report.sales.soldComponents.meat).toBe(0.0000005);
    jest.spyOn(service, 'getOperational').mockResolvedValue(report as never);
    const text = pdfText(await service.generateOperationalPdf());
    expect(text).toContain('Preparaci\u00f3n \u00b7 receta actual');
    expect(text).toContain('Carnes0,0000005');
    expect(text).not.toContain('(parcial)');
  });

  it('shows a dash for Sencilla bread absent from the current recipe, retaining missing-quantity metadata', async () => {
    const sencilla = { ...prepared, name: 'Sencilla', recipes: [{ ...recipe, yieldQuantity: 1,
      items: [recipe.items[0]!],
    }] };
    const { service } = makeService([item(sencilla, 2, 'sencilla')]);
    const report = await service['buildSummary'](beforeSale, soldAt);
    expect(report.sales.soldComponents).toMatchObject({ bread: null, basis: 'current_recipe',
      coverage: { bread: 'unavailable' }, unresolvedByProduct: [
        { productId: 'sencilla', soldQuantity: 2, components: ['bread', 'friesPortions', 'drinks'] },
      ],
    });
    const original = JSON.stringify(report);
    jest.spyOn(service, 'getOperational').mockResolvedValue(report as never);
    const text = pdfText(await service.generateOperationalPdf());
    // PDF WinAnsi encodes the em dash as 0x97; the text extractor reads Latin-1.
    expect(text).toMatch(/Panes[\u0097\u2014]/);
    expect(text).not.toMatch(/Panes[0-9]/);
    expect(JSON.stringify(report)).toBe(original);
  });

  it('orders the active PDF payments without relabelling card as Bold', async () => {
    const { service } = makeService([]);
    const report = await service['buildSummary'](beforeSale, soldAt);
    const captured = { ...report, sales: { ...report.sales, byPaymentMethod: [
      { paymentMethod: 'Tarjeta', code: 'card', total: 10 },
      { paymentMethod: 'Transferencia', code: 'transfer', total: 20 },
      { paymentMethod: 'Nequi', code: 'nequi', total: 30 },
      { paymentMethod: 'Bold', code: 'bold', total: 40 },
      { paymentMethod: 'Efectivo', code: 'cash', total: 50 },
    ] } };
    jest.spyOn(service, 'getOperational').mockResolvedValue(captured as never);
    const text = pdfText(await service.generateOperationalPdf());
    const payments = text.slice(text.indexOf('Recaudo por m\u00e9todo de pago'));
    const indices = ['Efectivo', 'Nequi', 'Bold', 'Transferencia', 'Tarjeta'].map(name => payments.indexOf(name));
    expect(indices.every(index => index >= 0)).toBe(true);
    expect(indices).toEqual([...indices].sort((a, b) => a - b));
  });

  it.each([['card', 'Tarjeta historica'], ['daviplata', 'Daviplata historico']])(
    'retains a paid sale collected through inactive %s in the report and active PDF', async (code, name) => {
      const paymentMethod = { id: code, code, name, isActive: false };
      const { service } = makeService([], [], [0.1, 0.25].map(amount => ({
        paymentMethodId: code, paymentMethod, amount,
      })));
      const report = await service.getRange('2026-11-08', '2026-11-08', ['reports.read']);
      expect(report.sales.byPaymentMethod).toEqual([{ paymentMethod: name, code, total: 0.35 }]);
      jest.spyOn(service, 'getOperational').mockResolvedValue(report as never);
      const text = pdfText(await service.generateOperationalPdf(['reports.read', 'reports.pdf']));
      expect(text).toContain(name);
      expect(text).toContain('0,35');
      expect(text).not.toContain('Bold');
    },
  );

  it.each(['operational', 'daily', 'closure'] as const)('prints captured component counts in the %s PDF without changing the payload', async mode => {
    const { service } = makeService([item(prepared, 1.25), item(drink, 0.3, 'drink')]);
    const report = await service['buildSummary'](beforeSale, soldAt);
    // Represents a closure captured with explicitly evidenced portions, not a name-derived conversion.
    const captured = { ...report, sales: { ...report.sales, soldComponents: {
      meat: 2.5, bread: 1.25, friesPortions: 0.5, drinks: 0.3, basis: 'current_recipe' as const,
      coverage: { meat: 'partial', bread: 'partial', friesPortions: 'complete', drinks: 'complete' },
      warnings: ['Evidencia parcial de prueba'],
    } } };
    const original = JSON.stringify(captured);
    jest.spyOn(service, 'getOperational').mockResolvedValue(captured as never);
    jest.spyOn(service, 'getDaily').mockResolvedValue(captured as never);
    jest.spyOn(service, 'getDailyClosure').mockResolvedValue(captured as never);
    const pdf = mode === 'operational' ? await service.generateOperationalPdf()
      : mode === 'daily' ? await service.generateDailyPdf('2026-11-08') : await service.generateDailyClosurePdf('closure');
    const text = pdfText(pdf);
    expect(text).toContain('Preparaci\u00f3n \u00b7 receta actual');
    expect(text).toContain('Carnes2,5');
    expect(text).toContain('Panes1,25');
    expect(text).toContain('Porciones de papas0,5');
    expect(text).toContain('Bebidas0,3');
    expect(text).not.toContain('(parcial)');
    expect(text).not.toContain('Evidencia parcial de prueba');
    expect(JSON.stringify(captured)).toBe(original);
  });

  it('marks old closures unavailable without querying recipes or rewriting snapshots', async () => {
    const { service, saleFind } = makeService([]);
    const report = await service['buildSummary'](beforeSale, soldAt);
    const { soldComponents: _ignored, ...legacySales } = report.sales;
    const legacy = { ...report, sales: legacySales };
    const original = JSON.stringify(legacy);
    jest.spyOn(service, 'getDailyClosure').mockResolvedValue(legacy as never);
    saleFind.mockClear();
    const text = pdfText(await service.generateDailyClosurePdf('legacy'));
    expect(text).not.toContain('Preparaci\u00f3n \u00b7 receta actual');
    expect(text).not.toMatch(/Carnes|Panes|Porciones de papas|Bebidas/);
    expect(text).not.toContain('Sin desglose historico de receta');
    expect('soldComponents' in legacy.sales).toBe(false);
    expect(saleFind).not.toHaveBeenCalled();
    expect(JSON.stringify(legacy)).toBe(original);
  });

  it('reads an actual legacy snapshot contract with absent breakdown through the canonical reader', async () => {
    const { service } = makeService([]);
    const report = await service['buildSummary'](beforeSale, soldAt);
    const { soldComponents: _ignored, ...sales } = report.sales;
    const payload = { ...report, sales };
    const before = JSON.stringify(payload);
    const findFirst = jest.fn().mockResolvedValue({ id: 'legacy', payload, createdAt: soldAt, generatedBy: null });
    const saleFind = jest.fn();
    const reader = new ReportsService({ reportSnapshot: { findFirst }, sale: { findMany: saleFind } } as never, {} as never, {} as never);
    const actual = await reader.getDailyClosure('legacy', ['reports.read']);
    expect(actual.sales.soldComponents).toBeUndefined();
    expect(actual.sales.total).toBe(report.sales.total);
    const text = pdfText(await reader.generateDailyClosurePdf('legacy', ['reports.read', 'reports.pdf']));
    expect(text).not.toContain('Preparaci\u00f3n \u00b7 receta actual');
    expect(text).not.toMatch(/Carnes|Panes|Porciones de papas|Bebidas/);
    expect(text).not.toContain('Sin desglose historico de receta');
    expect(saleFind).not.toHaveBeenCalled();
    expect(JSON.stringify(payload)).toBe(before);
  });
});
