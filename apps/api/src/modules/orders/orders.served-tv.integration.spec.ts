import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { OrderTicketStatus, OrderTicketType, ProductKind } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { adjustmentOperationSnapshot, createGlobalAdjustmentActor, createGlobalAdjustmentFixture, useGlobalAdjustmentTestDatabase } from '../../tests/helpers/global-adjustment.fixture';
import { closeTestApp, createTestApp } from '../../tests/helpers/test-app';
import { resetDatabase } from '../../tests/helpers/test-data';
import type { KitchenTransitionDto } from './dto/kitchen-transition.dto';
import type { ListOperationalOrdersDto } from './dto/list-operational-orders.dto';
import { OrdersService } from './orders.service';
import { CustomerNotificationService } from './customer-notifications/customer-notification.service';
import { captureKitchenServedSnapshot } from './kitchen-preparation-progress';

describe('Kitchen TV and served handover use the original ticket (isolated PG)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let orders: OrdersService;
  beforeAll(async () => {
    const expected = useGlobalAdjustmentTestDatabase();
    const context = await createTestApp();
    app = context.app; prisma = context.prisma; orders = app.get(OrdersService);
    const [db] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    if (db?.name !== expected) throw new Error('Isolated kitchen test DB required');
  });
  afterAll(async () => closeTestApp(app));
  beforeEach(async () => resetDatabase(prisma));
  const serveDto = (revision: number) => ({ action: 'MARK_SERVED', expectedRevision: revision } as unknown as KitchenTransitionDto);
  const tv = (page = 1, limit = 100) => orders.listKitchenQueue({ view: 'tv', page, limit } as ListOperationalOrdersDto);

  async function fixture(type: OrderTicketType, paid = false) {
    const f = await createGlobalAdjustmentFixture(prisma);
    const waiter = await createGlobalAdjustmentActor(prisma, 'waiter');
    const cashier = await createGlobalAdjustmentActor(prisma, 'cashier');
    const table = type === 'DINE_IN' ? await prisma.diningTable.create({ data: { label: 'Mesa TV', capacity: 4 } }) : null;
    const order = await prisma.orderTicket.create({ data: {
      kitchenServedSnapshot: captureKitchenServedSnapshot([]),
      number: `TV-${randomUUID()}`, type, tableId: table?.id, status: OrderTicketStatus.OPEN,
      createdById: type === 'DINE_IN' ? waiter.sub : cashier.sub,
      assignedWaiterId: type === 'DINE_IN' ? waiter.sub : null,
      cashSessionId: f.cashSession.id, subtotal: 35_000,
      customerName: 'Cliente de mostrador', customerPhone: 'private-customer-value',
      notes: 'Observacion de cocina',
      items: { create: f.items.map((item, index) => ({ ...item, totalPrice: item.unitPrice,
        notes: `Nota ${index}`, modifiersSnapshot: [{ label: 'Sin cebolla' }] })) },
    } });
    // Serving must be independent from authoritative stored payment state; no provider call.
    if (paid) await prisma.orderTicket.update({ where: { id: order.id }, data: { status: 'PAID', paidAt: new Date() } });
    return { ...f, waiter, cashier, order: await prisma.orderTicket.findUniqueOrThrow({ where: { id: order.id }, include: { items: true } }) };
  }

  it.each(Object.values(OrderTicketType).flatMap(type => [false, true].map(paid => ({ type, paid }))))(
    '$type paid=$paid remains in TV until served, without changing money/items/history', async ({ type, paid }) => {
      const f = await fixture(type, paid);
      const before = await adjustmentOperationSnapshot(prisma);
      expect((await tv()).items.map(x => x.id)).toContain(f.order.id);
      const actor = type === 'DINE_IN' ? f.waiter : f.cashier;
      await orders.transitionKitchen(f.order.id, serveDto(f.order.revision), actor);
      const current = await prisma.orderTicket.findUniqueOrThrow({ where: { id: f.order.id }, include: { items: true } });
      expect(current.status).toBe(paid ? 'PAID' : 'SERVED');
      expect(current.servedAt).toBeInstanceOf(Date);
      expect(current.revision).toBe(f.order.revision + 1);
      expect(current.items).toEqual(f.order.items);
      expect(current.subtotal).toEqual(f.order.subtotal);
      expect(current.paidAt).toEqual(f.order.paidAt);
      expect(current.deliveryWorkflowStatus).toEqual(f.order.deliveryWorkflowStatus);
      expect((await tv()).items.map(x => x.id)).not.toContain(f.order.id);
      expect(await adjustmentOperationSnapshot(prisma)).toEqual(before);
      expect((await orders.findAll(undefined, false, actor.permissions)).map(x => x.id)).toContain(f.order.id);
      if (!paid) expect((await orders.findAll(undefined, true, actor.permissions)).map(x => x.id)).toContain(f.order.id);
      expect(await prisma.auditLog.count({ where: { action: 'KITCHEN_TRANSITION', entityId: f.order.id } })).toBe(1);
    },
  );

  it('projects only kitchen facts and handles FIFO pagination', async () => {
    const f = await fixture('COUNTER', true);
    await prisma.orderTicket.create({ data: { number: `TV-${randomUUID()}`, type: 'TAKEAWAY',
      createdById: f.actor.sub, cashSessionId: f.cashSession.id, openedAt: new Date('2020-01-01') } });
    const page1 = await tv(1, 1); const page2 = await tv(2, 1);
    expect(page1.total).toBe(2); expect(page1.items[0]!.id).not.toBe(f.order.id);
    const entry = page2.items[0]!;
    expect(entry.id).toBe(f.order.id);
    expect(entry.customerName).toBe('Cliente de mostrador'); expect(entry).not.toHaveProperty('customerPhone');
    expect(entry).not.toHaveProperty('orderCheckout'); expect(entry).not.toHaveProperty('subtotal');
    expect(entry.items[0]).toMatchObject({ notes: 'Nota 0', modifiersSnapshot: [{ label: 'Sin cebolla' }] });
    expect(entry.items[0]).not.toHaveProperty('unitPrice');
  });

  it.each([ProductKind.PREPARED, ProductKind.DIRECT_STOCK])(
    'preparation TV retains %s food, excludes drinks and does not hide drink-only tickets from POS', async kind => {
      const f = await fixture('COUNTER');
      const category = await prisma.category.create({ data: {
        name: kind === ProductKind.PREPARED ? 'Preparacion' : 'Hamburguesas',
        slug: kind === ProductKind.PREPARED ? 'preparacion' : 'hamburguesas',
      } });
      await prisma.product.update({ where: { id: f.products[0].id }, data: {
        categoryId: category.id, kind,
        ...(kind === ProductKind.PREPARED ? { trackStock: false, currentStock: 0 } : {}),
      } });
      const drink = await prisma.orderTicket.create({ data: {
        kitchenServedSnapshot: captureKitchenServedSnapshot([]),
        number: `DRINK-${randomUUID()}`, type: 'TAKEAWAY', createdById: f.actor.sub,
        cashSessionId: f.cashSession.id, subtotal: f.items[1].unitPrice,
        items: { create: { ...f.items[1], totalPrice: f.items[1].unitPrice } },
      } });
      const before = await adjustmentOperationSnapshot(prisma);
      const stored = await prisma.orderTicket.findUniqueOrThrow({ where: { id: f.order.id }, include: { items: true } });
      const projected = await orders.listKitchenQueue({ view: 'tv', station: 'preparation',
        snapshot: 'complete', page: 1, limit: 100 });
      expect(projected.total).toBe(1);
      expect(projected.items.map(ticket => ticket.id)).toEqual([f.order.id]);
      expect(projected.items[0]?.items).toHaveLength(1);
      expect(projected.items[0]?.items[0]).toMatchObject({ productId: f.products[0].id,
        quantity: stored.items.find(item => item.productId === f.products[0].id)!.quantity,
        notes: 'Nota 0', modifiersSnapshot: [{ label: 'Sin cebolla' }] });
      const complete = await tv();
      expect(complete.total).toBe(2);
      expect(complete.items.find(ticket => ticket.id === f.order.id)?.items).toHaveLength(2);
      expect(complete.items.map(ticket => ticket.id)).toContain(drink.id);
      expect(await prisma.orderTicket.findUniqueOrThrow({ where: { id: f.order.id }, include: { items: true } })).toEqual(stored);
      expect(await adjustmentOperationSnapshot(prisma)).toEqual(before);
    },
  );

  it('reads more than two legacy pages as one coherent snapshot with the exact table and waiter label', async () => {
    const f = await fixture('DINE_IN');
    await prisma.orderTicket.createMany({ data: Array.from({ length: 201 }, (_, index) => ({
      number: `KDS-${index}-${randomUUID()}`, type: OrderTicketType.COUNTER,
      createdById: f.actor.sub, cashSessionId: f.cashSession.id,
      openedAt: new Date(Date.parse('2020-01-01T00:00:00Z') + index),
    })) });
    const before = await adjustmentOperationSnapshot(prisma);
    const snapshot = await orders.listKitchenQueue({ view: 'tv', snapshot: 'complete', page: 1, limit: 100 });
    expect(snapshot).toMatchObject({ snapshotComplete: true, total: 202, page: 1, limit: 10000 });
    expect(snapshot.items).toHaveLength(202);
    expect(new Set(snapshot.items.map((item) => item.id)).size).toBe(202);
    expect(snapshot.items.at(-1)).toMatchObject({ id: f.order.id, table: { label: 'Mesa TV' },
      assignedWaiter: { fullName: f.waiter.fullName } });
    expect(snapshot.items.at(-1)).not.toHaveProperty('assignedWaiter.email');
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(before);
  });

  it('serving is idempotent and concurrent same-revision requests append one event', async () => {
    const f = await fixture('TAKEAWAY');
    const results = await Promise.allSettled([1, 2].map(() => orders.transitionKitchen(f.order.id, serveDto(0), f.cashier)));
    expect(results.filter(x => x.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
    const before = await prisma.orderTicket.findUniqueOrThrow({ where: { id: f.order.id } });
    await orders.transitionKitchen(f.order.id, serveDto(0), f.cashier);
    expect(await prisma.orderTicket.findUniqueOrThrow({ where: { id: f.order.id } })).toEqual(before);
    expect(before.revision).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'KITCHEN_TRANSITION', entityId: f.order.id } })).toBe(1);
  });

  it('rejects stale requests and unauthorized waiter types/owners without mutation', async () => {
    const f = await fixture('DELIVERY');
    await expect(orders.transitionKitchen(f.order.id, serveDto(0), f.waiter)).rejects.toThrow();
    await expect(orders.transitionKitchen(f.order.id, serveDto(10), f.cashier)).rejects.toMatchObject({ status: 409 });
    const current = await prisma.orderTicket.findUniqueOrThrow({ where: { id: f.order.id } });
    expect(current).toMatchObject({ status: 'OPEN', revision: 0, servedAt: null });
  });

  it('serving an unpaid ticket preserves the normal later checkout', async () => {
    const f = await fixture('COUNTER');
    await orders.transitionKitchen(f.order.id, serveDto(0), f.cashier);
    const result = await orders.checkout(f.order.id, { payments: [{ paymentMethodId: f.payment.id, amount: 35_000 }] }, f.actor.sub, f.actor.permissions);
    expect(result.order.status).toBe('PAID');
    expect(result.order.servedAt).toBeInstanceOf(Date);
    expect((await tv()).items).toHaveLength(0);
  });

  it('preserves a real paid sale, stock and cash when serving after checkout', async () => {
    const f = await fixture('COUNTER');
    const paid = await orders.checkout(f.order.id, { payments: [{ paymentMethodId: f.payment.id, amount: 35_000 }] }, f.actor.sub, f.actor.permissions);
    const before = await adjustmentOperationSnapshot(prisma);
    expect((await tv()).items.map(x => x.id)).toContain(f.order.id);
    await orders.transitionKitchen(f.order.id, serveDto(paid.order.revision), f.cashier);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(before);
    expect(await prisma.sale.findUniqueOrThrow({ where: { id: paid.sale.id } })).toMatchObject({ status: 'PAID' });
    expect((await tv()).items).toHaveLength(0);
  });

  it('reconciles service read-only with exact revision and without exposing financial or customer data', async () => {
    const f = await fixture('TAKEAWAY', true);
    const initial = await orders.getKitchenServiceOutcome(f.order.id, f.cashier);
    expect(initial).toEqual({ id: f.order.id, revision: f.order.revision, status: 'PAID',
      servedAt: null, kitchenPendingSince: f.order.kitchenPendingSince });
    await expect(orders.getKitchenServiceOutcome(f.order.id, f.waiter)).rejects.toThrow();
    await orders.transitionKitchen(f.order.id, serveDto(f.order.revision), f.cashier);
    const before = await adjustmentOperationSnapshot(prisma);
    const outcome = await orders.getKitchenServiceOutcome(f.order.id, f.cashier);
    expect(outcome).toEqual({ id: f.order.id, revision: f.order.revision + 1, status: 'PAID',
      servedAt: expect.any(Date), kitchenPendingSince: null });
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(before);
    expect(await prisma.auditLog.count({ where: { action: 'KITCHEN_TRANSITION', entityId: f.order.id } })).toBe(1);
  });

  it('waiter reconciliation cannot read another waiters table service outcome', async () => {
    const f = await fixture('DINE_IN');
    const other = await createGlobalAdjustmentActor(prisma, 'waiter');
    await expect(orders.getKitchenServiceOutcome(f.order.id, other)).rejects.toThrow();
    expect(await orders.getKitchenServiceOutcome(f.order.id, f.waiter)).toMatchObject({ id: f.order.id });
  });

  it('keeps a paid unserved table ticket available to its waiter', async () => {
    const f = await fixture('DINE_IN', true);
    expect((await orders.findWaiterActive(f.waiter)).map(x => x.id)).toContain(f.order.id);
    const other = await createGlobalAdjustmentActor(prisma, 'waiter');
    await expect(orders.transitionKitchen(f.order.id, serveDto(0), other)).rejects.toThrow();
    await orders.transitionKitchen(f.order.id, serveDto(0), f.waiter);
    expect((await orders.findWaiterActive(f.waiter)).map(x => x.id)).not.toContain(f.order.id);
  });

  it('one SERVIDA operator gesture stages at most one pickup notification, never sends', async () => {
    const f = await fixture('TAKEAWAY');
    const notifications = app.get(CustomerNotificationService);
    const spy = jest.spyOn(notifications, 'onTakeawayServed');
    const oldEnabled = process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED;
    const oldStart = process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT;
    try {
      process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED = 'true';
      process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = new Date(Date.now() - 1000).toISOString();
      const served = await orders.transitionKitchen(f.order.id, serveDto(f.order.revision), f.cashier);
      expect(served).toMatchObject({
        servedAt: expect.any(Date), alreadyServed: false,
        notification: { sent: false, status: 'BLOCKED' },
      });
      expect(spy).toHaveBeenCalledTimes(1);
      const notice = await prisma.notificationIntent.findMany({ where: {
        aggregateId: f.order.id, eventType: 'READY_FOR_PICKUP',
      } });
      expect(notice).toHaveLength(1);
      expect(notice[0]!.status).toBe('SUPPRESSED');
      expect(await prisma.whatsappOutboundMessage.count()).toBe(0);
      const again = await orders.transitionKitchen(f.order.id, serveDto(f.order.revision), f.cashier);
      expect(again).toMatchObject({ alreadyServed: true });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(await prisma.notificationIntent.count({ where: { aggregateId: f.order.id } })).toBe(1);
      expect((await tv()).items.find(row => row.id === f.order.id)).toBeUndefined();
    } finally {
      spy.mockRestore();
      if (oldEnabled === undefined) delete process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED;
      else process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED = oldEnabled;
      if (oldStart === undefined) delete process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT;
      else process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = oldStart;
    }
  });

  it('SERVIDA succeeds and leaves kitchen even when WhatsApp registration crashes', async () => {
    const f = await fixture('TAKEAWAY');
    const notifications = app.get(CustomerNotificationService);
    const spy = jest.spyOn(notifications, 'onTakeawayServed')
      .mockRejectedValue(new Error('private provider credential - never reveal'));
    try {
      const served = await orders.transitionKitchen(f.order.id, serveDto(f.order.revision), f.cashier);
      expect(served).toMatchObject({ alreadyServed: false, notification: {
        status: 'NOT_REGISTERED', sent: false, reasonCode: 'NOTIFICATION_REGISTRATION_UNCONFIRMED',
      } });
      expect(JSON.stringify(served)).not.toContain('private provider credential');
      expect((await tv()).items.find(row => row.id === f.order.id)).toBeUndefined();
      expect(await prisma.whatsappOutboundMessage.count()).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it('preserves PAYMENT_PENDING and excludes cancelled tickets without mutation', async () => {
    const f = await fixture('TAKEAWAY');
    await prisma.orderTicket.update({ where: { id: f.order.id }, data: { status: 'PAYMENT_PENDING' } });
    await orders.transitionKitchen(f.order.id, serveDto(0), f.cashier);
    expect(await prisma.orderTicket.findUniqueOrThrow({ where: { id: f.order.id } })).toMatchObject({ status: 'PAYMENT_PENDING', servedAt: expect.any(Date) });
    await prisma.orderTicket.update({ where: { id: f.order.id }, data: { status: 'CANCELLED' } });
    await expect(orders.transitionKitchen(f.order.id, serveDto(1), f.cashier)).rejects.toMatchObject({ status: 409 });
    expect((await tv()).items).toHaveLength(0);
  });

  it('an explicit launch scope excludes historical paid tickets without rewriting them and retains initial pending tickets after payment', async () => {
    const f = await fixture('DINE_IN', true);
    const old = await prisma.orderTicket.create({ data: { number: `OLD-${randomUUID()}`, type: 'COUNTER',
      status: 'PAID', createdById: f.actor.sub, cashSessionId: f.cashSession.id, openedAt: new Date('2020-01-01') } });
    await prisma.setting.create({ data: { key: 'operations.kitchen-tv-scope', value: {
      startedAt: new Date(Date.now() + 1000).toISOString(), initialPendingOrderIds: [f.order.id],
    } } });
    expect((await tv()).items.map(x => x.id)).toEqual([f.order.id]);
    expect((await orders.findWaiterActive(f.waiter)).map(x => x.id)).toContain(f.order.id);
    expect(await prisma.orderTicket.findUniqueOrThrow({ where: { id: old.id } })).toMatchObject({ status: 'PAID', servedAt: null, revision: 0 });
  });

  it('serializes simultaneous serving and checkout with exactly one sale and no lost service evidence', async () => {
    const f = await fixture('COUNTER');
    await Promise.all([
      orders.transitionKitchen(f.order.id, serveDto(0), f.cashier),
      orders.checkout(f.order.id, { payments: [{ paymentMethodId: f.payment.id, amount: 35_000 }] }, f.actor.sub, f.actor.permissions),
    ]);
    const ticket = await prisma.orderTicket.findUniqueOrThrow({ where: { id: f.order.id }, include: { items: true } });
    expect(ticket).toMatchObject({ status: 'PAID', servedAt: expect.any(Date), revision: 1 });
    expect(ticket.items).toEqual(f.order.items);
    expect(await prisma.sale.count()).toBe(1);
    expect(await prisma.salePayment.count()).toBe(1);
    expect(await prisma.cashMovement.count()).toBe(1);
    expect(await prisma.inventoryMovement.count()).toBe(2);
    expect(await prisma.auditLog.count({ where: { action: 'KITCHEN_TRANSITION', entityId: f.order.id } })).toBe(1);
    expect((await tv()).items).toHaveLength(0);
  });
});
