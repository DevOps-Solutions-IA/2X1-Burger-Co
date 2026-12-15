import { CashSessionStatus } from '@prisma/client';
import { KitchenDeviceService } from './kitchen-device.service';

function fixture() {
  const prisma = {
    setting: { findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn() },
    cashSession: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const orders = {
    listPublicKitchenQueue: jest.fn().mockResolvedValue([]),
  };
  const config = { get: jest.fn().mockReturnValue('test-key-for-public-kitchen-identifiers') };
  const service = new KitchenDeviceService(prisma as never, orders as never, config as never);
  return { service, prisma, orders };
}

describe('KitchenDeviceService (database-free)', () => {
  it('reads anonymously without consulting or changing legacy pairing settings', async () => {
    const { service, prisma } = fixture();
    expect(await service.snapshot()).toEqual({
      cashState: 'CLOSED', sessionKey: null, orders: [], timing: { attention: 20, delayed: 25 },
    });
    expect(prisma.setting.findUnique.mock.calls).toEqual([[{ where: { key: 'kitchen.timing' }, select: { value: true } }]]);
    expect(prisma.setting.upsert).not.toHaveBeenCalled();
  });

  it('follows the only open session, waits on close and switches to a different opaque session', async () => {
    const { service, prisma, orders } = fixture();
    prisma.cashSession.findMany.mockResolvedValue([{ id: 'cash-A' }]);
    const first = await service.snapshot();
    expect(first).toMatchObject({ sessionKey: expect.stringMatching(/^[a-f0-9]{32}$/), cashState: 'OPEN' });
    expect((await service.snapshot()).sessionKey).toBe(first.sessionKey);
    expect(orders.listPublicKitchenQueue).toHaveBeenLastCalledWith('cash-A', expect.any(Function));
    expect(prisma.cashSession.findMany).toHaveBeenCalledWith({
      where: { status: CashSessionStatus.OPEN }, select: { id: true }, take: 2,
    });

    prisma.cashSession.findMany.mockResolvedValue([]);
    expect(await service.snapshot()).toEqual({
      sessionKey: null, cashState: 'CLOSED', orders: [], timing: { attention: 20, delayed: 25 },
    });
    expect(orders.listPublicKitchenQueue).toHaveBeenCalledTimes(2);

    prisma.cashSession.findMany.mockResolvedValue([{ id: 'cash-B' }]);
    expect((await service.snapshot()).sessionKey).not.toBe(first.sessionKey);
    expect(orders.listPublicKitchenQueue).toHaveBeenLastCalledWith('cash-B', expect.any(Function));
  });

  it('fails closed when cash is ambiguous or switches during the read', async () => {
    const { service, prisma, orders } = fixture();
    prisma.cashSession.findMany.mockResolvedValue([{ id: 'cash-A' }, { id: 'cash-B' }]);
    await expect(service.snapshot()).rejects.toMatchObject({ response: { code: 'KITCHEN_CASH_SESSION_AMBIGUOUS' } });
    expect(orders.listPublicKitchenQueue).not.toHaveBeenCalled();

    prisma.cashSession.findMany.mockResolvedValueOnce([{ id: 'cash-A' }]).mockResolvedValue([{ id: 'cash-B' }]);
    await expect(service.snapshot()).rejects.toMatchObject({ response: { code: 'KITCHEN_CASH_SESSION_CHANGED' } });
  });
});

it('v3 shares the public queue independently of a browser session and opts in only to the delivery display label', async () => {
  const { service, prisma, orders } = fixture();
  prisma.cashSession.findMany.mockResolvedValue([{ id: 'cash-A' }]);
  await service.snapshot(true, true);
  expect(orders.listPublicKitchenQueue).toHaveBeenLastCalledWith('cash-A', expect.any(Function), true, true);
  await service.snapshot(true);
  expect(orders.listPublicKitchenQueue).toHaveBeenLastCalledWith('cash-A', expect.any(Function), true);
});
