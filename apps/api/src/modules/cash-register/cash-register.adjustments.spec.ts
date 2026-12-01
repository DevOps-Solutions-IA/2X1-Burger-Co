import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { ReportsService } from '../reports/reports.service';
import { CashReconciliationService } from './cash-reconciliation.service';
import { CashRegisterService } from './cash-register.service';

describe('Cash readiness adjustment count (no database)', () => {
  it('counts charge-only, discount-only and combined sales once without creating extra cash movement', async () => {
    const sales = [
      { id: 'charge', subtotal: 68000, manualCharge: 33000, discount: 0, total: 68000 },
      { id: 'discount', subtotal: 68000, manualCharge: 0, discount: 8000, total: 60000 },
      { id: 'both', subtotal: 41000, manualCharge: 6000, discount: 1000, total: 40000 },
      { id: 'legacy', subtotal: 35000, discount: 0, total: 35000 },
    ].map((sale) => ({
      ...sale, number: sale.id, channel: 'MOSTRADOR', deliveryFee: 0,
      payments: [{ amount: sale.total, paymentMethod: { code: 'cash' } }],
    }));
    const session = {
      id: 'synthetic-session', status: 'OPEN', openedAt: new Date('2026-11-01T12:00:00Z'),
      closedAt: null, openingAmount: new Prisma.Decimal(10000), closingAmount: null,
      expectedAmount: null, difference: null, openedBy: null, closedBy: null, movements: [],
    };
    const createMovement = jest.fn(() => { throw new Error('Readiness must be read-only'); });
    const prisma = {
      cashSession: { findMany: async () => [session], findUnique: async () => session },
      orderTicket: { count: async () => 0 },
      sale: { findMany: async () => sales },
      expense: { findMany: async () => [], aggregate: async () => ({ _sum: { amount: null } }) },
      purchase: { findMany: async () => [], aggregate: async () => ({ _sum: { total: null } }) },
      cashMovement: { create: createMovement },
    } as unknown as PrismaService;
    const service = new CashRegisterService(
      prisma, {} as AuditService, {} as ReportsService, new CashReconciliationService(prisma),
    );

    const result = await service.getCloseReadiness(213000);

    expect(result.summary.adjustedSalesCount).toBe(3);
    expect(result.summary.salesTotal).toBe(203000);
    expect(result.summary.manualMovementsCount).toBe(0);
    expect(result.expectedAmount).toBe(213000);
    expect(result.difference).toBe(0);
    expect(result.paymentMismatchCount).toBe(0);
    expect(result.canClose).toBe(true);
    expect(createMovement).not.toHaveBeenCalled();
  });
});
