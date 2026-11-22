import { ReportsService } from './reports.service';
import { CashReconciliationService } from '../cash-register/cash-reconciliation.service';

describe('Bold digital outflows in cash-close reports (no database)', () => {
  it.each([false, true])('includes Bold expenses/purchases without losing other digital methods (mixed=%s)', async mixed => {
    const date = new Date('2026-11-08T14:00:00Z');
    const actor = { fullName: 'Synthetic operator' };
    const methods = mixed ? ['bold', 'card', 'nequi', 'daviplata', 'transfer', 'other'] : ['bold'];
    const expenses = methods.map(code => ({
      id: `expense-${code}`, amount: code === 'bold' ? 1000 : 100,
      paymentMethod: { id: code, code, name: code }, createdBy: actor,
      spentAt: date, concept: 'Synthetic expense',
    }));
    const purchases = methods.map(code => ({
      id: `purchase-${code}`, number: `P-${code}`, total: code === 'bold' ? 500 : 50,
      status: 'RECEIVED', paymentMethod: { id: code, code, name: code }, createdBy: actor,
      purchasedAt: date, supplier: { name: 'Synthetic supplier' }, items: [],
    }));
    const prisma = {
      sale: { findMany: async () => [], count: async () => 0 },
      cashSession: { findMany: async () => [] },
      purchase: { findMany: async () => purchases }, expense: { findMany: async () => expenses },
      paymentMethod: { findMany: async () => [] }, setting: { findMany: async () => [] },
      product: { findMany: async () => [] }, ingredient: { findMany: async () => [] },
      purchaseItem: { findMany: async () => [] },
    };
    const service = new ReportsService(prisma as never, {} as never, new CashReconciliationService(prisma as never));
    const report = await service['buildSummary'](new Date('2026-11-08T00:00:00Z'), new Date('2026-11-09T00:00:00Z'));
    expect(report.cash.reconciliation.expensesByMethod.bold).toBe(1000);
    expect(report.cash.reconciliation.purchasesByMethod.bold).toBe(500);
    expect(report.cash.digital.expenses).toBe(mixed ? 1500 : 1000);
    expect(report.cash.digital.purchases).toBe(mixed ? 750 : 500);
    expect(report.cash.physical.cashExpenses).toBe(0);
    expect(report.cash.physical.cashPurchases).toBe(0);
    expect(report.cash.totalExpenses).toBe(mixed ? 2250 : 1500);
  });
});
