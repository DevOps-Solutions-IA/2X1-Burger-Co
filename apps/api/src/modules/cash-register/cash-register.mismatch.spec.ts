import { Prisma } from '@prisma/client';
import { CashRegisterService } from './cash-register.service';

describe('Cash readiness monetary tolerance (no database)', () => {
  it.each([
    [0.29, [0.1, 0.2], 0.01, 0],
    [0.31, [0.1, 0.2], -0.01, 0],
    [0.28, [0.1, 0.2], 0.02, 1],
    [0.32, [0.1, 0.2], -0.02, 1],
  ])('compares payment and cash differences against one cent (sale total %s)', async (
    total, amounts, cashDifference, count,
  ) => {
    const service = new CashRegisterService({
      cashSession: { findFirst: async () => ({ id: 'session', openedAt: new Date(), movements: [] }) },
      orderTicket: { count: async () => 0 },
      sale: { findMany: async () => [{
        id: 'sale', number: '1', total: new Prisma.Decimal(total),
        payments: amounts.map((amount) => ({ amount: new Prisma.Decimal(amount) })),
      }] },
      expense: { findMany: async () => [], aggregate: async () => ({ _sum: { amount: null } }) },
      purchase: { aggregate: async () => ({ _sum: { total: null } }) },
    } as never, {} as never, {} as never, {
      buildForSession: async () => ({ expectedPhysicalCash: 0, cashDifference }),
    } as never);

    const result = await service.getCloseReadiness();

    expect(result.paymentMismatchCount).toBe(count);
    expect(result.canClose).toBe(count === 0);
    expect(result.warnings).toHaveLength(count);
    expect(result.paymentMismatches).toEqual(count === 0 ? [] : [{
      id: 'sale', number: '1', total, paymentTotal: 0.3, difference: 0.02,
    }]);
  });
});
