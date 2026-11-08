import { inflateSync } from 'node:zlib';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { CashReconciliationService } from '../cash-register/cash-reconciliation.service';
import { ReportsService } from './reports.service';

function makeService(
  charges: [number, number] = [33000, 27000],
  discounts: [number, number] = [8000, 8000],
  options?: { deliveryDiscount?: number; chargeItemTotals?: number[] },
) {
  const chargeItemTotals = options?.chargeItemTotals ?? [35000];
  const chargeProductsSubtotal = chargeItemTotals.reduce((sum, total) => sum + total, 0);
  const deliveryDiscount = options?.deliveryDiscount ?? 0;
  const records = [
    { id: 'charge', subtotal: chargeProductsSubtotal + charges[0], manualCharge: charges[0], discount: 0, total: chargeProductsSubtotal + charges[0], itemTotal: chargeProductsSubtotal, deliveryFee: 0 },
    { id: 'discount', subtotal: 68000, manualCharge: 0, discount: discounts[0], total: 68000 - discounts[0], itemTotal: 68000, deliveryFee: 0 },
    // Historical item snapshots are already discounted, unlike the original subtotal.
    { id: 'legacy', subtotal: 68000, discount: discounts[1], total: 68000 - discounts[1], itemTotal: 68000 - discounts[1], deliveryFee: 0 },
    { id: 'delivery', subtotal: 41000 + charges[1], manualCharge: charges[1], discount: deliveryDiscount, total: 41000 + charges[1] - deliveryDiscount, itemTotal: 35000, deliveryFee: 6000 },
  ].map(({ itemTotal, ...sale }) => ({
    ...sale, number: sale.id, soldAt: new Date('2026-11-01T18:00:00Z'),
    channel: sale.id === 'delivery' ? 'DOMICILIO' : 'MOSTRADOR',
    tableLabel: null, deliveryReference: null, customerName: null, orderTicket: null,
    createdBy: { fullName: 'Synthetic operator' },
    items: (sale.id === 'charge' ? chargeItemTotals : [itemTotal]).map((totalPrice, index) => ({
      productId: 'product', product: { name: 'Synthetic product' }, quantity: 1,
      unitPrice: totalPrice, totalPrice, estimatedCost: index === 0 ? 10000 : 0,
    })),
    payments: [{ paymentMethodId: 'cash', amount: sale.total, paymentMethod: { code: 'cash', name: 'Cash' } }],
  }));
  const prisma = {
    sale: { findMany: async () => records, count: async () => 0 },
    purchase: { findMany: async () => [] }, expense: { findMany: async () => [] },
    paymentMethod: { findMany: async () => [{ id: 'cash', code: 'cash', name: 'Cash' }] },
    cashSession: { findFirst: async () => null, findMany: async () => [] },
    setting: { findMany: async () => [] }, product: { findMany: async () => [] },
    ingredient: { findMany: async () => [] }, purchaseItem: { findMany: async () => [] },
    orderTicket: { findMany: async () => [] }, diningTable: { count: async () => 0 },
    reportSnapshot: { findFirst: async () => null },
  } as unknown as PrismaService;
  return new ReportsService(prisma, {} as AuditService, new CashReconciliationService(prisma));
}

function pdfText(pdf: Buffer) {
  return [...pdf.toString('latin1').matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)]
    .flatMap((match) => {
      try {
        const stream = inflateSync(Buffer.from(match[1]!, 'latin1')).toString('latin1');
        return [...stream.matchAll(/<([0-9a-f]+)>/gi)].map((part) => Buffer.from(part[1]!, 'hex').toString('latin1'));
      } catch {
        return [];
      }
    }).join('');
}

describe('Reports financial adjustments (no database)', () => {
  it('exposes charge totals and details without changing legacy discount totals, revenue or product snapshots', async () => {
    const report = await makeService().getRange('2026-11-01', '2026-11-01', ['products.update']);
    expect(report.sales.total).toBe(256000);
    expect(report.sales.byProduct[0]).toMatchObject({ quantity: 4, total: 198000, cost: 40000 });
    expect(report.sales.adjustments).toMatchObject({ count: 2, total: 16000 });
    expect(report.sales.adjustments.details.map((sale) => sale.id)).toEqual(['discount', 'legacy']);
    expect(report.sales).toMatchObject({ manualCharges: { count: 2, total: 60000 } });
    expect(report.sales.manualCharges.details.map((sale) => sale.id)).toEqual(['charge', 'delivery']);
    expect(report.sales.details.find((sale) => sale.id === 'charge')).toMatchObject({ manualCharge: 33000, total: 68000 });
    expect(report.sales.details.find((sale) => sale.id === 'legacy')).toMatchObject({ subtotal: 68000, discount: 8000, total: 60000, manualCharge: 0 });
    expect(report.cash.totalRevenue).toBe(256000);
    expect(report.cash.physical.expectedPhysicalCash).toBe(256000);
    expect(report.metrics.grossProfit).toBe(216000);
  });

  it('sums fractional charges exactly to cents', async () => {
    const report = await makeService([0.1, 0.2]).getRange('2026-11-01', '2026-11-01');
    expect(report.sales.manualCharges.total).toBe(0.3);
    expect(report.sales.manualCharges.count).toBe(2);
  });

  it('sums fractional discounts exactly, retaining discount-only legacy aggregation', async () => {
    const report = await makeService([0, 0], [0.1, 0.2]).getRange('2026-11-01', '2026-11-01');
    expect(report.sales.adjustments.total).toBe(0.3);
  });

  it('keeps cost redaction intact while disclosing manual charges', async () => {
    const report = await makeService().getRange('2026-11-01', '2026-11-01', ['reports.read']);
    expect(report.sales).toMatchObject({ manualCharges: { count: 2, total: 60000 } });
    expect(report.metrics.costOfSales).toBe(0);
    expect(report.metrics.grossProfit).toBe(0);
    expect(report.sales.byProduct[0]!.cost).toBe(0);
    expect(report.sales.total).toBe(256000);
  });

  it('prints a separate charge total and charge entries in the report PDF', async () => {
    const service = makeService();
    const report = await service.getRange('2026-11-01', '2026-11-01', ['products.update']);
    const pdf = await service['renderDailyPdf'](report);
    const text = pdfText(pdf);
    expect(text).toContain('RECARGOS MANUALES');
    expect(text).toContain('Ventas con recargo manual');
    expect(text).toContain('$\u00a060.000');
    expect(text).toContain('$ 33.000');
    expect(text).toContain('$ 27.000');
  });

  it('shows products plus delivery plus charge minus discount equaling final without reusing the inclusive subtotal', async () => {
    const service = makeService(undefined, undefined, { deliveryDiscount: 8000 });
    const report = await service.getRange('2026-11-01', '2026-11-01', ['products.update']);
    const sale = report.sales.manualCharges.details.find((entry) => entry.id === 'delivery')!;
    expect(sale).toMatchObject({
      productsSubtotal: 35000, deliveryFee: 6000, manualCharge: 27000, discount: 8000,
      subtotal: 68000, total: 60000,
    });
    expect(report.sales.details.find((entry) => entry.id === 'legacy')).toMatchObject({
      productsSubtotal: 60000, subtotal: 68000, discount: 8000, total: 60000,
    });
    const text = pdfText(await service['renderDailyPdf'](report));
    const chargeTable = text.slice(text.indexOf('Ventas con recargo manual'), text.indexOf('Ranking comercial'));
    expect(chargeTable).toContain('VentaProductosDomicilioCargoDesc.Total');
    expect(chargeTable).toContain('charge$ 35.000$ 0$ 33.000$ 0$ 68.000');
    expect(chargeTable).toContain('delivery$ 35.000$ 6.000$ 27.000$ 8.000$ 60.000');
    expect(chargeTable).not.toContain('Subtotal');
    expect(text).toContain('legacyMostrador$ 68.000$ 8.000$ 60.000');
  });

  it('sums product item snapshots with Decimal precision independently of the inclusive sale subtotal', async () => {
    const report = await makeService(undefined, undefined, { chargeItemTotals: [0.1, 0.2] })
      .getRange('2026-11-01', '2026-11-01');
    expect(report.sales.manualCharges.details.find((sale) => sale.id === 'charge')).toMatchObject({
      productsSubtotal: 0.3, deliveryFee: 0, manualCharge: 33000, subtotal: 33000.3, total: 33000.3,
    });
  });

  it('prints fractional adjustment summaries and sale amounts without rounding them to whole pesos', async () => {
    const service = makeService([0.25, 0.1], [0.25, 0.1]);
    const report = await service.getRange('2026-11-01', '2026-11-01', ['products.update']);
    const text = pdfText(await service['renderDailyPdf'](report));
    expect(text).toContain('RECARGOS MANUALES$\u00a00,35');
    expect(text).toContain('AJUSTE TOTAL$\u00a00,35');
    expect(text).toContain('$ 0,25');
    expect(text).toContain('$ 0,1');
    expect(text).toContain('$ 35.000,25');
    expect(text).toContain('$ 41.000,1');
    expect(text).toContain('$ 67.999,75');
    expect(text).toContain('$ 67.999,9');
  });

  it('includes an empty charge summary before cash opening', async () => {
    const report = await makeService().getOperational();
    expect(report.sales).toMatchObject({ manualCharges: { count: 0, total: 0, details: [] } });
  });

  it('renders old report snapshots without a manualCharges field', async () => {
    const service = makeService();
    const report = await service.getRange('2026-11-01', '2026-11-01', ['products.update']);
    const legacySales = { ...report.sales } as Omit<typeof report.sales, 'manualCharges'> & { manualCharges?: unknown };
    delete legacySales.manualCharges;
    const pdf = await service['renderDailyPdf']({ ...report, sales: legacySales } as Parameters<typeof service['renderDailyPdf']>[0]);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  });
});
