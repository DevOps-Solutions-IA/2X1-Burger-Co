import 'reflect-metadata';
import { ProductKind } from '@prisma/client';
import { validateSync } from 'class-validator';
import { ListOperationalOrdersDto } from './dto/list-operational-orders.dto';
import { OrdersService } from './orders.service';
import { captureKitchenServedSnapshot } from './kitchen-preparation-progress';

const preparationProducts = {
  OR: [
    { kind: ProductKind.PREPARED },
    { category: { slug: 'hamburguesas' } },
    { code: { in: ['porción de papitas', 'PAPA FRANCESA'] } },
  ],
};

function setup() {
  const prisma = {
    product: { findMany: jest.fn().mockResolvedValue([]) },
    setting: { findUnique: jest.fn().mockResolvedValue(null) },
    orderTicket: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn((queries: Promise<unknown>[]) => Promise.all(queries)),
  };
  const service = new OrdersService(prisma as never, {} as never, {} as never, {} as never,
    {} as never, {} as never, {} as never, {} as never);
  return { service, prisma };
}

it('preparation opt-in filters both ticket count and item projection by canonical product data', async () => {
  const { service, prisma } = setup();
  const query = Object.assign(new ListOperationalOrdersDto(), {
    view: 'tv', station: 'preparation', snapshot: 'complete', limit: 100,
  });
  expect(validateSync(query)).toHaveLength(0);
  const result = await service.listKitchenQueue(query);
  const ticketWhere = prisma.orderTicket.count.mock.calls[0]?.[0].where;
  expect(ticketWhere).toMatchObject({ items: { some: { product: preparationProducts } } });
  expect(prisma.orderTicket.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: ticketWhere,
    select: expect.objectContaining({ items: expect.objectContaining({
      where: { product: preparationProducts },
      select: expect.objectContaining({
        quantity: true, notes: true, modifiersSnapshot: true,
        product: { select: { name: true, code: true, category: { select: { slug: true } } } },
      }),
    }) }),
    orderBy: [{ openedAt: 'asc' }, { id: 'asc' }], skip: 0, take: 10001,
  }));
  expect(result).toMatchObject({ total: 0, items: [], snapshotComplete: true });
});

it('cashier and waiter default TV projection still includes drinks and their serving action', async () => {
  const { service, prisma } = setup();
  await service.listKitchenQueue(Object.assign(new ListOperationalOrdersDto(), { view: 'tv' }));
  expect(prisma.orderTicket.count.mock.calls[0]?.[0].where).not.toHaveProperty('items');
  expect(prisma.orderTicket.findMany.mock.calls[0]?.[0].select.items).not.toHaveProperty('where');
});

it('station projection is invalid outside the explicitly safe TV view', async () => {
  const { service, prisma } = setup();
  await expect(service.listKitchenQueue(Object.assign(new ListOperationalOrdersDto(), {
    station: 'preparation',
  }))).rejects.toMatchObject({ status: 400 });
  expect(prisma.$transaction).not.toHaveBeenCalled();
});

it('unknown station values fail DTO validation rather than widening the projection', () => {
  const query = Object.assign(new ListOperationalOrdersDto(), { view: 'tv', station: 'anything' });
  expect(validateSync(query).map(error => error.property)).toContain('station');
});

it('unknown historical served evidence cannot be published as zero served', async () => {
  const { service, prisma } = setup();
  const line = { id: 'line', productId: 'burger', quantity: 3, notes: 'Sin cebolla', modifiersSnapshot: [],
    product: { name: 'Burger', code: 'BG' } };
  const legacy = { id: 'legacy', number: 'CMD-LEGACY', revision: 2, status: 'OPEN', type: 'DINE_IN',
    servedAt: null, openedAt: new Date('2026-11-04T11:00:00Z'), updatedAt: new Date('2026-11-04T12:00:00Z'),
    kitchenPendingSince: null, kitchenServedSnapshot: null,
    table: { label: 'Mesa 08' }, assignedWaiter: null, notes: null, items: [line] };
  const valid = { ...legacy, id: 'valid', number: 'CMD-VALID',
    kitchenServedSnapshot: captureKitchenServedSnapshot([{ ...line, quantity: 2 }]) };
  prisma.orderTicket.count.mockResolvedValue(2);
  prisma.orderTicket.findMany.mockResolvedValue([legacy, valid]);
  const result = await service.listKitchenQueue(Object.assign(new ListOperationalOrdersDto(), {
    view: 'tv', station: 'preparation', snapshot: 'complete', limit: 100,
  }));
  expect(result).toMatchObject({ total: 2, snapshotComplete: true });
  expect(result.items.map(item => item.id)).toEqual(['legacy', 'valid']);
  expect(result.items[0]).toMatchObject({ id: 'legacy', revision: 2,
    preparationBlocked: 'KITCHEN_BASELINE_INVALID', items: [] });
  expect(result.items[1]).not.toHaveProperty('preparationBlocked');
  expect(result.items[1]!.items).toHaveLength(1);
  expect(String(result.items[1]!.items[0]!.quantity)).toBe('1');
  expect(legacy.kitchenServedSnapshot).toBeNull();
  expect(legacy.items[0]!.quantity).toBe(3);
});

it('only TV receives the unserved quantity and stable round identity, never the stored baseline', async () => {
  const { service, prisma } = setup();
  const line = { id: 'line', productId: 'burger', quantity: 3, notes: 'Sin cebolla', modifiersSnapshot: [],
    product: { name: 'Burger', code: 'BG' } };
  const ticket = { id: 'table-order', number: 'CMD-1', revision: 2, status: 'OPEN', type: 'DINE_IN',
    servedAt: null, openedAt: new Date('2026-11-04T11:00:00Z'), updatedAt: new Date('2026-11-04T12:00:00Z'),
    kitchenPendingSince: new Date('2026-11-04T12:00:00Z'),
    kitchenServedSnapshot: captureKitchenServedSnapshot([{ ...line, quantity: 2 }]),
    table: { label: 'Mesa 08' }, assignedWaiter: null, notes: null, items: [line] };
  prisma.orderTicket.count.mockResolvedValue(1);
  prisma.orderTicket.findMany.mockResolvedValue([ticket]);
  const result = await service.listKitchenQueue(Object.assign(new ListOperationalOrdersDto(), {
    view: 'tv', station: 'preparation', snapshot: 'complete', limit: 100,
  }));
  expect(result.total).toBe(1);
  expect(String(result.items[0]?.items[0]?.quantity)).toBe('1');
  expect(result.items[0]).toMatchObject({ id: ticket.id, table: ticket.table,
    kitchenRoundId: 'table-order:2026-11-04T12:00:00.000Z' });
  expect(result.items[0]).not.toHaveProperty('kitchenServedSnapshot');
  expect(ticket.items[0]?.quantity).toBe(3);
});
