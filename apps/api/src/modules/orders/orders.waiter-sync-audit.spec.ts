import { OrderTicketStatus, OrderTicketType, Prisma, ProductKind } from '@prisma/client';
import { OrdersService } from './orders.service';
import { captureKitchenServedSnapshot } from './kitchen-preparation-progress';

const actor = { sub: 'operator', email: 'operator@example.test', fullName: 'Operator',
  sessionVersion: 0, roles: ['supervisor'], permissions: ['orders.update'] };
const dto = { tableId: 'table', clientMutationId: 'mutation',
  items: [{ productId: 'product', quantity: 1 }] };

// Transaction-bound dependency doubles only: no Prisma client or database is instantiated.
function harness(mode: 'create' | 'update' | 'claim' = 'create') {
  const line = { productId: 'product', quantity: new Prisma.Decimal(1),
    unitPrice: new Prisma.Decimal(10), totalPrice: new Prisma.Decimal(10), notes: null,
    product: { name: 'Product', costPrice: new Prisma.Decimal(3) } };
  const current = { id: 'order', number: 'MESA-001', revision: 2,
    type: OrderTicketType.DINE_IN, status: OrderTicketStatus.OPEN, tableId: 'table',
    createdById: 'operator', assignedWaiterId: mode === 'claim' ? null : 'operator',
    subtotal: new Prisma.Decimal(10), manualCharge: new Prisma.Decimal(0),
    discount: new Prisma.Decimal(0), items: [line] };
  let committed = false;
  const receipt = { userId: actor.sub, orderTicketId: current.id, orderTicket: current };
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn().mockResolvedValue(1),
    waiterOrderSyncReceipt: {
      findUnique: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue(receipt),
    },
    orderTicket: {
      findFirst: jest.fn().mockResolvedValue(mode === 'create' ? null : current),
      findUniqueOrThrow: jest.fn().mockResolvedValue(current),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue(current), updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    orderCheckout: { findUnique: jest.fn().mockResolvedValue(null) },
    orderTicketItem: { findMany: jest.fn().mockResolvedValue([line]) },
    product: { findUnique: jest.fn().mockResolvedValue({ id: 'product', name: 'Product',
      isActive: true, kind: ProductKind.PREPARED, salePrice: new Prisma.Decimal(10) }) },
    diningTable: {
      findUnique: jest.fn().mockResolvedValue({ id: 'table', isActive: true, status: 'FREE', orderTickets: [] }),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const prisma = {
    operationalAlert: { create: jest.fn().mockResolvedValue({ id: 'alert' }) },
    cashSession: { findFirst: jest.fn().mockResolvedValue({ id: 'cash' }) },
    waiterOrderSyncReceipt: { findUnique: jest.fn(async () => committed ? receipt : null) },
    $transaction: jest.fn(async (callback: (client: typeof tx) => Promise<unknown>) => {
      const result = await callback(tx);
      committed = true;
      return result;
    }),
  };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const realtime = { publishOrderUpdated: jest.fn(), publishOperationalRefresh: jest.fn(),
    publishOperationalAlertUpdated: jest.fn() };
  const service = new OrdersService(prisma as never, audit as never, {} as never, realtime as never,
    {} as never, { assertWaiterCanOperateTable: jest.fn() } as never, {} as never, {} as never);
  return { service, tx, prisma, audit, realtime, current, isCommitted: () => committed };
}

describe('waiter sync transactional audit reconciliation', () => {
  it.each(['create', 'update', 'claim'] as const)('audits %s inside the write transaction', async mode => {
    const h = harness(mode);
    const user = mode === 'claim' ? { ...actor, roles: ['waiter'] } : actor;
    const action = `WAITER_SYNC_${mode.toUpperCase()}`;
    h.audit.log.mockImplementation(async (_entry, client) => {
      expect(client).toBe(h.tx);
      expect(h.isCommitted()).toBe(false);
    });
    await h.service.syncWaiterOrder(dto, user);
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ action,
      entityId: 'order', newValues: expect.objectContaining({ clientMutationId: 'mutation' }) }), h.tx);
    expect(h.isCommitted()).toBe(true);
  });

  it.each(['create', 'update', 'claim'] as const)('does not commit %s or its receipt on audit failure; retry audits once', async mode => {
    const h = harness(mode);
    const user = mode === 'claim' ? { ...actor, roles: ['waiter'] } : actor;
    h.audit.log.mockRejectedValueOnce(new Error('audit unavailable'));
    await expect(h.service.syncWaiterOrder(dto, user)).rejects.toThrow('audit unavailable');
    expect(h.isCommitted()).toBe(false);
    expect(h.realtime.publishOrderUpdated).not.toHaveBeenCalled();
    await h.service.syncWaiterOrder(dto, user);
    expect(h.audit.log).toHaveBeenCalledTimes(2);
    await h.service.syncWaiterOrder(dto, user);
    expect(h.audit.log).toHaveBeenCalledTimes(2);
  });

  it('does not create a second audit for a receipt discovered inside the transaction', async () => {
    const h = harness();
    h.tx.waiterOrderSyncReceipt.findUnique.mockResolvedValue({
      userId: actor.sub, orderTicketId: h.current.id, orderTicket: h.current,
    });
    await h.service.syncWaiterOrder(dto, actor);
    expect(h.audit.log).not.toHaveBeenCalled();
    expect(h.tx.orderTicket.create).not.toHaveBeenCalled();
  });
});

describe('owner kitchen/financial separation retained', () => {
  it('checkout carries persisted rounding/charges to sales without marking kitchen served', async () => {
    const decimal = (value: string) => new Prisma.Decimal(value);
    const current = { id: 'order', type: OrderTicketType.COUNTER, status: OrderTicketStatus.OPEN,
      revision: 2, cashSessionId: 'cash', tableId: null, servedAt: null,
      kitchenServedSnapshot: captureKitchenServedSnapshot([]), kitchenPendingSince: new Date(),
      manualCharge: decimal('1'), discount: decimal('0'), deliveryFee: decimal('0'), subtotal: decimal('11.02'),
      items: [{ productId: 'product', quantity: decimal('1.001'), unitPrice: decimal('10.01'), totalPrice: decimal('10.02') }] };
    const sale = { id: 'sale' };
    const tx = { $queryRawUnsafe: jest.fn(),
      orderTicket: { findUnique: jest.fn().mockResolvedValue(current),
        update: jest.fn().mockResolvedValue({ ...current, status: OrderTicketStatus.PAID }) },
      cashSession: { findFirst: jest.fn().mockResolvedValue({ id: 'cash' }) } };
    const sales = { createInTransaction: jest.fn().mockResolvedValue(sale),
      stripSaleCostForViewer: jest.fn().mockReturnValue(sale) };
    const service = new OrdersService({
      $transaction: (fn: (client: typeof tx) => unknown) => fn(tx),
      operationalAlert: { findMany: jest.fn().mockResolvedValue([]) },
    } as never, { log: jest.fn() } as never, sales as never, {
      publishDeliveryWorkflowUpdated: jest.fn(), publishOrderUpdated: jest.fn(), publishOperationalRefresh: jest.fn(),
    } as never, {} as never, {} as never, {} as never, {} as never);
    await service.checkout('order', { payments: [{ paymentMethodId: 'cash', amount: 11.02 }] },
      'operator', ['products.update']);
    expect(sales.createInTransaction).toHaveBeenCalledWith(tx, expect.any(Object), 'operator', 'cash', {
      orderTicketId: 'order', paymentIntentId: undefined,
      orderAdjustment: { manualCharge: current.manualCharge, discount: current.discount },
      orderItemTotals: [current.items[0]!.totalPrice],
    });
    expect(tx.orderTicket.update).toHaveBeenCalledWith({ where: { id: 'order' },
      data: { status: OrderTicketStatus.PAID, paidAt: expect.any(Date), notes: null }, include: expect.any(Object) });
  });

  it.each([OrderTicketStatus.PAID, OrderTicketStatus.PAYMENT_PENDING])('serving preserves %s and only changes kitchen evidence/revision', async status => {
    const current = { id: 'order', type: OrderTicketType.TAKEAWAY, status, revision: 2,
      servedAt: null, kitchenPendingSince: null, items: [] };
    const tx = { $queryRaw: jest.fn(),
      product: { findMany: jest.fn().mockResolvedValue([]) },
      orderTicket: {
      findUnique: jest.fn().mockResolvedValue(current),
      update: jest.fn().mockResolvedValue({ ...current, revision: 3, servedAt: new Date() }),
    } };
    const service = new OrdersService({ $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) } as never,
      { log: jest.fn() } as never, {} as never,
      { publishOrderUpdated: jest.fn(), publishOperationalRefresh: jest.fn() } as never,
      {} as never, {} as never, {} as never, {} as never);
    await service.transitionKitchen('order', { action: 'MARK_SERVED', expectedRevision: 2 }, actor);
    expect(tx.orderTicket.update).toHaveBeenCalledWith({ where: { id: 'order' }, data: {
      status, servedAt: expect.any(Date), kitchenServedSnapshot: captureKitchenServedSnapshot([]),
      kitchenPendingSince: null, revision: { increment: 1 },
    }, select: expect.any(Object) });
  });
});
