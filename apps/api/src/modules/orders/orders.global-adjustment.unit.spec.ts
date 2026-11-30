import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { AuditInput } from '../audit/audit.types';
import { OrdersService } from './orders.service';

describe('historical order total review (no database)', () => {
  const actor = {
    sub: 'operator', email: 'operator@example.test', fullName: 'Operator', sessionVersion: 1,
    roles: ['cashier'], permissions: ['orders.update', 'products.update'],
  };

  function harness() {
    const items = [{ id: 'line-1', productId: 'product-1', quantity: new Prisma.Decimal(1),
      unitPrice: new Prisma.Decimal(35_000), totalPrice: new Prisma.Decimal(35_000), notes: null }];
    const order = { id: 'order-1', type: 'COUNTER', status: 'OPEN', revision: 4,
      subtotal: new Prisma.Decimal(40_000), manualCharge: new Prisma.Decimal(0),
      discount: new Prisma.Decimal(0), deliveryFee: new Prisma.Decimal(0), items };
    const events: AuditInput[] = [];
    const tx = {
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
      orderTicket: {
        findUnique: jest.fn(async () => ({ ...order })),
        findUniqueOrThrow: jest.fn(async () => ({ ...order })),
        updateMany: jest.fn(async ({ where, data }) => {
          if (where.revision !== order.revision) return { count: 0 };
          Object.assign(order, data, { revision: order.revision + data.revision.increment });
          return { count: 1 };
        }),
      },
      orderTicketItem: {
        findMany: jest.fn(async () => items), deleteMany: jest.fn(), createMany: jest.fn(),
      },
      product: { findUnique: jest.fn(async () => ({ id: 'product-1', name: 'Fixture',
        salePrice: new Prisma.Decimal(50_000), isActive: true, kind: 'PREPARED' })) },
      auditLog: { findFirst: jest.fn(async ({ where }) => events.find(event => event.idempotencyKey === where.idempotencyKey)) },
      orderCheckout: { findUnique: jest.fn().mockResolvedValue(null) },
      whatsappDeliveryOrder: { findUnique: jest.fn().mockResolvedValue(null) },
    };
    const prisma = { orderTicket: tx.orderTicket, $transaction: async (fn: (client: typeof tx) => unknown) => fn(tx) };
    const sales = { createInTransaction: jest.fn() };
    const audit = { log: async (event: AuditInput) => { events.push(event); } };
    const realtime = { publishOrderUpdated: jest.fn(), publishOperationalRefresh: jest.fn() };
    const service = new OrdersService(prisma as never, audit as never, sales as never,
      realtime as never, {} as never, {} as never, {} as never, {} as never);
    const request = { items: [{ productId: 'product-1', quantity: 1, unitPrice: 35_000 }],
      expectedRevision: 4, adjustmentRequestId: randomUUID() };
    return { service, tx, sales, events, order, items, request };
  }

  it.each([null, 35_000])('explicit desiredTotal %s repairs only the historical subtotal and is replayable', async desiredTotal => {
    const f = harness();
    const before = structuredClone(f.items.map(item => ({ id: item.id, unitPrice: Number(item.unitPrice), totalPrice: Number(item.totalPrice) })));
    const request = { ...f.request, desiredTotal };
    const saved = await f.service.replaceItems(f.order.id, request, actor);
    expect(Number(saved.subtotal)).toBe(35_000);
    expect(Number(saved.manualCharge)).toBe(0);
    expect(Number(saved.discount)).toBe(0);
    expect(saved.revision).toBe(5);
    expect(f.items.map(item => ({ id: item.id, unitPrice: Number(item.unitPrice), totalPrice: Number(item.totalPrice) }))).toEqual(before);
    expect(f.tx.orderTicketItem.deleteMany).not.toHaveBeenCalled();
    expect(f.tx.orderTicketItem.createMany).not.toHaveBeenCalled();
    expect(f.events).toHaveLength(1);
    expect(f.events[0]).toMatchObject({ userId: actor.sub, action: 'UPDATE_ITEMS',
      oldValues: { subtotal: 40_000, revision: 4 }, newValues: { subtotal: 35_000, revision: 5 },
      metadata: { revision: 5 } });
    const replayed = await f.service.replaceItems(f.order.id, request, actor);
    expect(replayed.revision).toBe(5);
    expect(f.events).toHaveLength(1);
  });

  it.each([
    ['orderCheckout', 'CANONICAL_CHECKOUT_COMMERCIAL_CHANGE_BLOCKED'],
    ['whatsappDeliveryOrder', 'WHATSAPP_COMMERCIAL_SNAPSHOT_CHANGE_BLOCKED'],
  ] as const)('keeps %s authority in explicit historical subtotal repairs', async (relation, code) => {
    const f = harness();
    f.tx[relation].findUnique.mockResolvedValueOnce({ id: 'bound-checkout' });
    await expect(f.service.replaceItems(f.order.id, { ...f.request, desiredTotal: null }, actor))
      .rejects.toMatchObject({ response: { code } });
    expect(f.tx.orderTicket.updateMany).not.toHaveBeenCalled();
    expect(f.events).toHaveLength(0);
  });

  it('omission preserves the historical subtotal and checkout fails closed before creating a sale', async () => {
    const f = harness();
    const saved = await f.service.replaceItems(f.order.id, f.request, actor);
    expect(Number(saved.subtotal)).toBe(40_000);
    expect(saved.revision).toBe(4);
    expect(f.events[0]).toMatchObject({ result: 'NO_OP' });
    expect(f.tx.orderTicket.updateMany).not.toHaveBeenCalled();
    await expect(f.service.checkout(f.order.id, { expectedRevision: 4,
      payments: [{ paymentMethodId: 'cash', amount: 40_000 }] }, actor.sub))
      .rejects.toMatchObject({ response: { code: 'FINANCIAL_REVIEW_REQUIRED' } });
    expect(f.sales.createInTransaction).not.toHaveBeenCalled();
  });
});
