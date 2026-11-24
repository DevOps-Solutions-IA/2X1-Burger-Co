import { ReportsService } from './reports.service';

describe('cash report read scope', () => {
  it.each([undefined, 'cash-session'])('keeps the explicit session and calendar scopes separate (%s)', async sessionId => {
    const stop = new Error('query projection captured');
    const prisma = {
      sale: { findMany: jest.fn().mockRejectedValue(stop) },
      purchase: { findMany: jest.fn().mockResolvedValue([]) },
      expense: { findMany: jest.fn().mockResolvedValue([]) },
      paymentMethod: { findMany: jest.fn().mockResolvedValue([]) },
      cashSession: { findMany: jest.fn().mockResolvedValue([]) },
      setting: { findMany: jest.fn().mockResolvedValue([]) },
      product: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new ReportsService(prisma as never, {} as never, {} as never);
    jest.spyOn(service, 'getSupplyAlerts').mockResolvedValue({} as never);
    const start = new Date('2026-11-05T00:00:00Z');
    const end = new Date('2026-11-06T00:00:00Z');
    await expect(service['buildSummary'](start, end, sessionId ? { forcedSessionId: sessionId } : undefined))
      .rejects.toBe(stop);
    const sales = prisma.sale.findMany.mock.calls[0]![0];
    const purchases = prisma.purchase.findMany.mock.calls[0]![0];
    const expenses = prisma.expense.findMany.mock.calls[0]![0];
    const sessions = prisma.cashSession.findMany.mock.calls[0]![0];
    if (sessionId) {
      expect(sales.where).toEqual({ status: 'PAID', cashSessionId: sessionId });
      expect(purchases.where).toEqual({ cashSessionId: sessionId });
      expect(expenses.where).toEqual({ cashSessionId: sessionId });
      expect(sessions.where).toEqual({ id: sessionId });
    } else {
      expect(sales.where).toEqual({ status: 'PAID', soldAt: { gte: start, lt: end } });
      expect(purchases.where).toEqual({ purchasedAt: { gte: start, lt: end } });
      expect(expenses.where).toEqual({ spentAt: { gte: start, lt: end } });
      expect(sessions.where).toEqual({ openedAt: { lt: end }, OR: [{ closedAt: null }, { closedAt: { gte: start } }] });
    }
  });
});
