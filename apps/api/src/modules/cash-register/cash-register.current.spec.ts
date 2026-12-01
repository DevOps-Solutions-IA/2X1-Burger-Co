import { ConflictException } from '@nestjs/common';
import { CashSessionStatus } from '@prisma/client';
import { CashRegisterService } from './cash-register.service';
import { CashReconciliationService } from './cash-reconciliation.service';

// Recovered from b39ce251. Preserve the evolved full operational response,
// the current four-argument constructor, and the existing write fences.
describe('CashRegisterService authoritative current session', () => {
  const openedSession = { id: 'cash-session-1', status: CashSessionStatus.OPEN,
    openedAt: new Date('2026-07-30T13:00:00.000Z'), openingAmount: 0,
    openedBy: { id: 'user-1', fullName: 'Operator' }, movements: [] };
  const findMany = jest.fn();
  const transaction = jest.fn();
  const prisma = { cashSession: { findMany }, $transaction: transaction };
  const reconciliation = new CashReconciliationService(prisma as never);
  const cash = new CashRegisterService(prisma as never, {} as never, {} as never, reconciliation);
  beforeEach(() => jest.resetAllMocks());

  it('returns null when no cash session is open', async () => {
    findMany.mockResolvedValue([]);
    await expect(cash.getCurrent()).resolves.toBeNull();
  });
  it('retains the authenticated opener and operational movement relation', async () => {
    findMany.mockResolvedValue([openedSession]);
    await expect(cash.getCurrent()).resolves.toEqual(openedSession);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { status: 'OPEN' }, take: 2,
      orderBy: [{ openedAt: 'desc' }, { id: 'asc' }],
      include: expect.objectContaining({ openedBy: { select: { id: true, fullName: true, email: true } },
        movements: expect.any(Object) }),
    }));
  });
  it('rejects ambiguous sessions for reads, reconciliation, closing and manual writes', async () => {
    findMany.mockResolvedValue([openedSession, { ...openedSession, id: 'cash-session-2' }]);
    await expect(cash.getCurrent()).rejects.toBeInstanceOf(ConflictException);
    await expect(cash.getCloseReadiness()).rejects.toBeInstanceOf(ConflictException);
    await expect(cash.createManualMovement({} as never, 'user-1')).rejects.toBeInstanceOf(ConflictException);
    await expect(cash.close({actualAmount: 0}, 'user-1')).rejects.toBeInstanceOf(ConflictException);
    await expect(reconciliation.buildCurrent()).rejects.toBeInstanceOf(ConflictException);
    expect(transaction).not.toHaveBeenCalled();
  });
});
