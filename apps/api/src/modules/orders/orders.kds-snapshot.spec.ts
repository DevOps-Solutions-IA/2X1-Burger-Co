import { Prisma } from '@prisma/client';
import { OrdersService } from './orders.service';

function setup(total = 1) {
  const ticket = { id: 'kds-1', number: 'CMD-LONG-123456789', revision: 0, status: 'OPEN', type: 'DINE_IN',
    servedAt: null, openedAt: new Date(), updatedAt: new Date(), table: { label: 'Mesa 08' },
    assignedWaiter: { fullName: 'Mesero operativo' }, customerName: 'Cliente', notes: 'Sin cebolla', items: [] };
  const prisma = {
    setting: { findUnique: jest.fn().mockResolvedValue(null) },
    orderTicket: { count: jest.fn().mockResolvedValue(total), findMany: jest.fn().mockResolvedValue([ticket]) },
    $transaction: jest.fn((queries: Promise<unknown>[]) => Promise.all(queries)),
  };
  const service = new OrdersService(prisma as never, {} as never, {} as never, {} as never,
    {} as never, {} as never, {} as never, {} as never);
  return { service, prisma };
}

it('complete KDS snapshot is one repeatable-read transaction, not moving offset pages', async () => {
  const { service, prisma } = setup();
  const result = await service.listKitchenQueue({ view: 'tv', snapshot: 'complete', page: 1, limit: 100 } as never);
  expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Array), {
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
  });
  expect(prisma.orderTicket.findMany).toHaveBeenCalledWith(expect.objectContaining({
    skip: 0, take: 10001, orderBy: [{ openedAt: 'asc' }, { id: 'asc' }],
  }));
  expect(result).toMatchObject({ snapshotComplete: true, page: 1, total: 1, limit: 10000,
    items: [{ table: { label: 'Mesa 08' }, assignedWaiter: { fullName: 'Mesero operativo' } }] });
  expect(result.items[0]).not.toHaveProperty('customerName');
  expect(result.items[0]).not.toHaveProperty('subtotal');
  expect(prisma.orderTicket.findMany).toHaveBeenCalledWith(expect.objectContaining({ select:
    expect.objectContaining({ assignedWaiter: { select: { fullName: true } } }),
  }));
});

it('oversized snapshot fails explicitly instead of returning a truncated queue', async () => {
  const { service } = setup(10001);
  await expect(service.listKitchenQueue({ view: 'tv', snapshot: 'complete', page: 1, limit: 100 } as never))
    .rejects.toMatchObject({ status: 409 });
});

it('legacy pages remain paginated and do not pretend to be complete snapshots', async () => {
  const { service, prisma } = setup();
  const result = await service.listKitchenQueue({ view: 'tv', page: 2, limit: 25 });
  expect(prisma.orderTicket.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 25, take: 25 }));
  expect(result).not.toHaveProperty('snapshotComplete', true);
});
