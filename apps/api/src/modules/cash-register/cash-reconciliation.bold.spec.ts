import { CashReconciliationService } from './cash-reconciliation.service';

describe('Bold operational reconciliation without provider activation', () => {
  it('keeps Bold separate from historical cards while conserving cash, digital totals and delivery allocation', async () => {
    const session = { id: 'session', status: 'OPEN', openedAt: new Date('2026-11-16T12:00:00Z'),
      closedAt: null, openingAmount: 10000, movements: [] };
    const prisma = {
      cashSession: { findUnique: jest.fn().mockResolvedValue(session) },
      sale: { findMany: jest.fn().mockResolvedValue([
        { id: 'delivery', channel: 'DOMICILIO', deliveryFee: 5000, total: 10000,
          payments: [{ amount: 6000, paymentMethod: { code: 'bold' } }, { amount: 4000, paymentMethod: { code: 'cash' } }] },
        { id: 'historic', channel: 'MOSTRADOR', deliveryFee: 0, total: 3000,
          payments: [{ amount: 3000, paymentMethod: { code: 'card', name: 'Tarjeta', isActive: false } }] },
      ]) },
      expense: { findMany: jest.fn().mockResolvedValue([{ id: 'expense', amount: 1000, paymentMethod: { code: 'bold' } }]) },
      purchase: { findMany: jest.fn().mockResolvedValue([{ id: 'purchase', total: 500, paymentMethod: { code: 'bold' } }]) },
    };
    const result = await new CashReconciliationService(prisma as never).buildForSession(session.id, 14000);
    expect(result.salesByMethod).toMatchObject({ cash: 4000, bold: 6000, card: 3000, other: 0 });
    expect(result.expensesByMethod).toMatchObject({ bold: 1000, other: 0 });
    expect(result.purchasesByMethod).toMatchObject({ bold: 500, other: 0 });
    expect(result.methodLabels).toMatchObject({ bold: 'Bold', card: 'Tarjeta' });
    expect(result.digitalRevenue).toBe(9000);
    expect(result.totalRevenue).toBe(13000);
    expect(result.totalExpenses).toBe(1500);
    expect(result.operationalResult).toBe(11500);
    expect(result.expectedPhysicalCash).toBe(14000);
    expect(result.cashDifference).toBe(0);
    expect(result.delivery.feeByMethod).toMatchObject({ cash: 2000, bold: 3000, other: 0 });
  });

  it('exposes the same zero-valued buckets before opening cash', async () => {
    const result = await new CashReconciliationService({
      cashSession: { findFirst: jest.fn().mockResolvedValue(null) },
    } as never).buildCurrent();
    expect(result.salesByMethod).toMatchObject({ cash: 0, nequi: 0, bold: 0, transfer: 0, card: 0, daviplata: 0 });
    expect(result.methodLabels).toHaveProperty('bold', 'Bold');
  });
});
