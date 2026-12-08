import { Prisma } from '@prisma/client';
import { ReportsService } from './reports.service';
import { CashReconciliationService } from '../cash-register/cash-reconciliation.service';

describe('calendar versus session financial scope (no DB)', () => {
  it.each([undefined, 's2'])('uses the same scope for sales and reconciliation (%s)', async forcedSessionId => {
    const decimal = (n: number) => new Prisma.Decimal(n);
    const records = [100, 200].map((total, index) => ({
      id: `sale${index}`, number: `sale${index}`, cashSessionId: `s${index + 1}`, status: 'PAID',
      soldAt: new Date('2026-11-08T14:00:00Z'), channel: 'MOSTRADOR', total: decimal(total),
      subtotal: decimal(total), discount: decimal(0), manualCharge: decimal(0), deliveryFee: decimal(0),
      items: [], payments: [{ amount: decimal(total), paymentMethod: { code: 'cash' } }],
      createdBy: { fullName: 'Operator' },
    }));
    const sessions = ['s1', 's2'].map(id => ({ id, status: 'CLOSED', openedAt: new Date('2026-11-08T12:00:00Z'),
      closedAt: new Date('2026-11-08T18:00:00Z'), openingAmount: decimal(50), closingAmount: decimal(200),
      expectedAmount: decimal(250), difference: decimal(-50), movements: [] }));
    const prisma = {
      $queryRaw: async () => [],
      sale: { findMany: async ({ where }: { where: { cashSessionId?: string } }) =>
        records.filter(sale => !where.cashSessionId || sale.cashSessionId === where.cashSessionId), count: async () => 0 },
      cashSession: { findMany: async () => sessions,
        findUnique: async ({ where }: { where: { id: string } }) => sessions.find(s => s.id === where.id) },
      purchase: { findMany: async () => [] }, expense: { findMany: async () => [] },
      paymentMethod: { findMany: async () => [] }, setting: { findMany: async () => [] },
      product: { findMany: async () => [] }, ingredient: { findMany: async () => [] },
      purchaseItem: { findMany: async () => [] },
    };
    const service = new ReportsService(prisma as never, {} as never, new CashReconciliationService(prisma as never));
    const report = await service['buildSummary'](new Date('2026-11-08T00:00:00Z'), new Date('2026-11-09T00:00:00Z'),
      forcedSessionId ? { forcedSessionId } : undefined);
    expect(report.sales.total).toBe(forcedSessionId ? 200 : 300);
    expect(report.cash.totalRevenue).toBe(report.sales.total);
    expect(report.cash.physical.cashRevenue).toBe(report.sales.total);
    expect(report.cash.openingAmount).toBe(forcedSessionId ? 50 : 0);
    expect(report.cash.actualAmount).toBe(forcedSessionId ? 200 : null);
    expect(report.cash.difference).toBe(forcedSessionId ? -50 : null);
  });
});
