import { CashMovementType, Prisma, SaleChannel } from '@prisma/client';
import { CashReconciliationService } from './cash-reconciliation.service';

const decimal = (amount: number) => new Prisma.Decimal(amount);
const start = new Date('2026-11-22T05:00:00Z');
const end = new Date('2026-11-23T05:00:00Z');

describe('Cash reconciliation monetary invariants (no database)', () => {
  it('includes period manual outflows across sessions without counting expense or purchase mirrors', async () => {
    const movement = (
      type: CashMovementType, amount: number, createdAt: Date, code?: string, referenceType?: string,
    ) => ({
      type, amount: decimal(amount), createdAt, paymentMethod: code ? { code } : null, referenceType,
    });
    const sessions = [
      { movements: [
        movement('OTHER_EXPENSE', 5.25, start),
        movement('OTHER_EXPENSE', 99, new Date(start.getTime() - 1)),
        movement('EXPENSE', 10, start, 'cash', 'expense'),
        movement('EXPENSE', 20, start, 'cash', 'purchase'),
        movement('OTHER_EXPENSE', 10, start, 'cash', 'expense'),
        movement('OTHER_INCOME', 99, start),
      ] },
      { movements: [
        movement('OTHER_EXPENSE', 3.75, new Date(end.getTime() - 1), 'bold'),
        movement('OTHER_EXPENSE', 99, end),
      ] },
    ];
    const findMany = jest.fn(async ({ select }: {
      select: { movements: { where: { type: CashMovementType; createdAt: { gte: Date; lt: Date } } } };
    }) => {
      const { type, createdAt } = select.movements.where;
      return sessions.map((session) => ({
        movements: session.movements.filter((item) =>
          item.type === type && item.createdAt >= createdAt.gte && item.createdAt < createdAt.lt),
      }));
    });
    const service = new CashReconciliationService({
      cashSession: { findMany },
      sale: { findMany: async () => [] },
      expense: { findMany: async () => [{ amount: decimal(10), paymentMethod: null }] },
      purchase: { findMany: async () => [{ total: decimal(20), paymentMethod: null }] },
    } as never);

    const result = await service.buildForPeriod(start, end);

    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { movements: { some: { type: 'OTHER_EXPENSE', createdAt: { gte: start, lt: end } } } },
    }));
    expect(result.manualCash).toEqual({ otherExpense: 5.25, otherIncome: 0, adjustment: 0 });
    expect(result.expensesByMethod).toMatchObject({ cash: 10, bold: 3.75 });
    expect(result.purchasesByMethod.cash).toBe(20);
    expect(result.totalExpenses).toBe(39);
    expect(result.operationalResult).toBe(-39);
    expect(result.expectedPhysicalCash).toBe(-35.25);
    expect(result.session).toBeNull();
    expect(result.openingCash).toBe(0);
  });

  it.each([
    { fee: 0.01, payments: [['bold', 1], ['cash', 1]], expected: { cash: 0.01, bold: 0 } },
    { fee: 0.01, payments: [['cash', 1], ['bold', 1]], expected: { cash: 0.01, bold: 0 } },
    { fee: 0.01, payments: [['cash', 1], ['bold', 1], ['card', 1]], expected: { cash: 0.01, bold: 0, card: 0 } },
    { fee: 0.03, payments: [['cash', 1], ['cash', 1], ['bold', 1]], expected: { cash: 0.02, bold: 0.01 } },
    { fee: 0.05, payments: [['bold', 2], ['cash', 1]], expected: { bold: 0.03, cash: 0.02 } },
    { fee: 0.05, payments: [['cash', 0]], expected: { other: 0.05, cash: 0 } },
    { fee: 0.05, payments: [], expected: { other: 0.05 } },
    { fee: 0.05, payments: [['cash', 1]], expected: { cash: 0.05 }, channel: SaleChannel.MOSTRADOR },
  ])('conserves $fee across payment buckets ($payments)', async ({
    fee, payments, expected, channel = SaleChannel.DOMICILIO,
  }) => {
    const service = new CashReconciliationService({
      cashSession: { findMany: async () => [] },
      sale: { findMany: async () => [{
        channel,
        total: decimal(10), // Even if the declared sale total differs from the payment sum.
        deliveryFee: decimal(fee),
        payments: payments.map(([code, amount]) => ({ amount: decimal(Number(amount)), paymentMethod: { code } })),
      }] },
      expense: { findMany: async () => [] },
      purchase: { findMany: async () => [] },
    } as never);

    const { delivery } = await service.buildForPeriod(start, end);

    expect(delivery.count).toBe(channel === SaleChannel.DOMICILIO ? 1 : 0);
    expect(delivery.totalFee).toBe(fee);
    expect(delivery.feeByMethod).toMatchObject(expected);
    const allocated = Object.values(delivery.feeByMethod).reduce((sum, amount) => sum.add(amount), decimal(0));
    expect(allocated.equals(delivery.totalFee)).toBe(true);
  });
});
