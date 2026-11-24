import { summarizeReportProducts } from './report-product-summary';
import { ReportsService } from './reports.service';
import { CashReconciliationService } from '../cash-register/cash-reconciliation.service';

describe('complete report product summary (no DB)', () => {
  it('sums paid byProduct quantities exactly with Decimal, preserves source IDs/names and all future products', async () => {
    const products = [
      { id: 'combo', code: 'HAMB-2X1', name: 'Hamburguesa 2x1' },
      { id: 'juice', code: 'FUTURE-JUICE', name: 'Jugo Mango 600 ml' },
      ...Array.from({ length: 15 }, (_, i) => ({ id: `future-${i}`, code: `FUTURE-${i}`, name: `Adicion futura ${i}` })),
    ];
    const items = products.flatMap(product => [0.1, 0.2].map(quantity => ({
      productId: product.id, product: { ...product, kind: 'DIRECT_STOCK', recipes: [] },
      quantity, totalPrice: quantity, unitPrice: 1, estimatedCost: 0,
    })));
    const soldAt = new Date('2026-11-08T18:00:00Z');
    const records = [{
      id: 'sale', number: 'S-1', status: 'PAID', soldAt, channel: 'MOSTRADOR',
      total: 5.1, subtotal: 5.1, discount: 0, manualCharge: 0, deliveryFee: 0,
      createdBy: { fullName: 'Synthetic operator' }, items, payments: [],
    }];
    const prisma = {
      sale: { findMany: async () => records, count: async () => 0 },
      cashSession: { findMany: async () => [] }, purchase: { findMany: async () => [] },
      expense: { findMany: async () => [] }, paymentMethod: { findMany: async () => [] },
      setting: { findMany: async () => [] }, product: { findMany: async () => [] },
      ingredient: { findMany: async () => [] }, purchaseItem: { findMany: async () => [] },
    };
    const service = new ReportsService(prisma as never, {} as never, new CashReconciliationService(prisma as never));
    const before = JSON.stringify(records);
    const report = await service['buildSummary'](new Date('2026-11-08T00:00:00Z'), soldAt);
    expect(report.sales.byProduct).toHaveLength(17);
    for (const product of products) {
      expect(report.sales.byProduct).toContainEqual({
        productId: product.id, productCode: product.code, productName: product.name,
        quantity: 0.3, total: 0.3, cost: 0,
      });
    }
    expect(summarizeReportProducts(report.sales.byProduct).combos[0]).toEqual({ label: 'COMBO 2X1', quantity: 0.3 });
    expect(report.sales.itemsSold).toBe(5.1);
    expect(report.sales.total).toBe(5.1);
    expect(JSON.stringify(records)).toBe(before);
  });

  it('sums only explicit canonical names/codes into the four commercial families', () => {
    const result = summarizeReportProducts([
      { productName: 'Hamburguesa 2x1', quantity: 2, total: 100 },
      { productName: 'Etiqueta local', productCode: 'HAMB-2X1💈', quantity: 3, total: 150 },
      { productName: 'Hamburguesa Doble', quantity: 4, total: 200 },
      { productName: 'Otra etiqueta', productCode: 'DOBLECARNE', quantity: 1, total: 50 },
      { productName: 'MAXY FAMILY', quantity: 2, total: 300 },
      { productName: 'Combo 1', quantity: 3, total: 400 },
      { productName: 'Adicion para Combo 1', quantity: 90, total: 1 },
      { productName: 'Hamburguesa Doble especial', quantity: 80, total: 1 },
    ]);
    expect(result.combos).toEqual([
      { label: 'COMBO 2X1', quantity: 5 }, { label: 'DOBLE TODO', quantity: 5 },
      { label: 'MAXY FAMILY', quantity: 2 }, { label: 'COMBO 1', quantity: 3 },
    ]);
    expect(result.products).toHaveLength(8);
  });

  it('labels legacy emoji/Maxi aliases canonically without changing raw source rows or unknown names', () => {
    const rows = [
      { productName: 'HAMBURGUESA 2X1💈', quantity: 2, total: 100 },
      { productName: 'Hamburguesa 2x1 💈\ufe0f', quantity: 1, total: 50 },
      { productName: 'Maxi Family', quantity: 3, total: 200 },
      { productName: 'Hamburguesa Doble', quantity: 4, total: 300 },
      { productName: 'Combo1', quantity: 5, total: 400 },
      { productName: 'Jugo Mango 🥭 400 ml', quantity: 6, total: 123.45 },
    ];
    const before = JSON.stringify(rows);
    const result = summarizeReportProducts(rows);
    expect(result.combos).toEqual([
      { label: 'COMBO 2X1', quantity: 3 }, { label: 'DOBLE TODO', quantity: 4 },
      { label: 'MAXY FAMILY', quantity: 3 }, { label: 'COMBO 1', quantity: 5 },
    ]);
    expect(result.products.map(row => row.productName)).toEqual([
      'COMBO 2X1', 'COMBO 2X1', 'MAXY FAMILY', 'DOBLE TODO', 'COMBO 1', 'Jugo Mango 🥭 400 ml',
    ]);
    expect(result.products.map(row => row.total)).toEqual([100, 50, 200, 300, 400, 123.45]);
    expect(JSON.stringify(rows)).toBe(before);
  });

  it('keeps every future product, addition and presentation unchanged without a top-N or closed list', () => {
    const products = [
      { productName: 'Coca Cola 400 ml', quantity: 1, total: 123.45 },
      { productName: 'Coca Cola 1.5 L', quantity: 2, total: 234.56 },
      ...Array.from({ length: 25 }, (_, index) => ({
        productName: `Producto futuro ${index}`, quantity: index + 1, total: index + 0.35,
      })),
      { productName: 'Jugo Mango', presentation: '600 ml', quantity: 3, total: 678.90 },
      { productName: 'Adicion nueva de manana', quantity: 4, total: 0.35 },
    ];
    const before = JSON.stringify(products);
    const result = summarizeReportProducts(products);
    expect(result.products).toEqual(products);
    expect(result.combos).toEqual([
      { label: 'COMBO 2X1', quantity: 0 }, { label: 'DOBLE TODO', quantity: 0 },
      { label: 'MAXY FAMILY', quantity: 0 }, { label: 'COMBO 1', quantity: 0 },
    ]);
    expect(JSON.stringify(products)).toBe(before);
  });

  it('does not invent a zero from unavailable quantities or expose cost metadata', () => {
    const result = summarizeReportProducts([
      { productName: 'COMBO2X1', quantity: NaN, total: 0 },
      { productName: 'COMBO2X1', quantity: 1, total: 0 },
      { productName: 'DOBLETODO', quantity: Infinity, total: 0 },
      { productName: 'Producto legacy', quantity: 0, total: 0, cost: 987654 } as never,
    ]);
    expect(result.combos[0]!.quantity).toBeNull();
    expect(result.combos[1]!.quantity).toBeNull();
    expect(result.products[3]).not.toHaveProperty('cost');
    expect(result.products[3]!.quantity).toBe(0);
  });
});
