import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  adjustmentOperationSnapshot,
  adjustmentOrderSnapshot,
  createGlobalAdjustmentActor,
  createGlobalAdjustmentFixture,
  useGlobalAdjustmentTestDatabase as assertIsolatedAdjustmentDatabase,
} from '../../tests/helpers/global-adjustment.fixture';
import { closeTestApp, createTestApp } from '../../tests/helpers/test-app';
import { resetDatabase } from '../../tests/helpers/test-data';
import { OrdersService } from './orders.service';
import { captureKitchenServedSnapshot } from './kitchen-preparation-progress';

describe('Kitchen incremental rounds on the original ticket (isolated PG41)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let orders: OrdersService;
  let databaseName: string;
  let databaseVerified = false;

  async function verifyDatabase() {
    if (assertIsolatedAdjustmentDatabase() !== databaseName) {
      throw new Error('Kitchen rounds require the original ephemeral test database.');
    }
    const [database] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    if (database?.name !== databaseName) throw new Error('Ephemeral kitchen database identity mismatch.');
  }

  beforeAll(async () => {
    // Reject owner/nonlocal URLs before initializing any application connection.
    databaseName = assertIsolatedAdjustmentDatabase();
    const context = await createTestApp();
    app = context.app;
    prisma = context.prisma;
    orders = app.get(OrdersService);
    await verifyDatabase();
    databaseVerified = true;
  });

  afterAll(async () => closeTestApp(app));
  beforeEach(async () => {
    if (!databaseVerified) throw new Error('Ephemeral database guard has not completed.');
    await verifyDatabase();
    await resetDatabase(prisma);
  });

  async function tv() {
    const queue = await orders.listKitchenQueue({
      view: 'tv', station: 'preparation', snapshot: 'complete', page: 1, limit: 100,
    });
    if (!('snapshotComplete' in queue)) throw new Error('Complete preparation TV snapshot required.');
    return queue;
  }

  async function fixture(waiterOwned = false, drinksOnly = false) {
    const data = await createGlobalAdjustmentFixture(prisma);
    const foodCategory = await prisma.category.create({ data: { name: 'Hamburguesas', slug: 'hamburguesas' } });
    const drinkCategory = await prisma.category.create({ data: { name: 'Bebidas', slug: 'bebidas' } });
    // The shared fixture uses DIRECT_STOCK: catalog category must identify food.
    await prisma.product.update({ where: { id: data.products[0].id }, data: { categoryId: foodCategory.id } });
    await prisma.product.update({ where: { id: data.products[1].id }, data: { categoryId: drinkCategory.id } });
    const actor = waiterOwned ? await createGlobalAdjustmentActor(prisma, 'waiter') : data.actor;
    const table = waiterOwned ? await prisma.diningTable.create({ data: { label: 'Kitchen rounds table' } }) : null;
    if (table) await prisma.waiterTableAssignment.create({ data: { waiterId: actor.sub, tableId: table.id } });
    const food = { ...data.items[0], quantity: 2 };
    const drink = data.items[1];
    const order = await orders.create({
      type: waiterOwned ? 'DINE_IN' : 'COUNTER', tableId: table?.id,
      items: drinksOnly ? [drink] : [food, drink],
    }, actor);
    return { ...data, actor, table, food, drink, order };
  }

  type Fixture = Awaited<ReturnType<typeof fixture>>;

  const stored = (f: Fixture) => adjustmentOrderSnapshot(prisma, f.order.id);
  const serve = (f: Fixture, expectedRevision: number) => orders.transitionKitchen(f.order.id, {
    action: 'MARK_SERVED', expectedRevision,
  }, f.actor);
  const save = (f: Fixture, quantity: number, expectedRevision: number) => orders.replaceItems(f.order.id, {
    items: [{ ...f.food, quantity }, f.drink], expectedRevision,
  }, f.actor);
  function sync(f: Fixture, quantity: number, expectedRevision: number, clientMutationId = randomUUID()) {
    if (!f.table) throw new Error('Waiter fixture required.');
    return orders.syncWaiterOrder({
      orderId: f.order.id, tableId: f.table.id, status: 'OPEN',
      items: [{ ...f.food, quantity }, f.drink], expectedRevision, clientMutationId,
    }, f.actor);
  }

  function baseline(f: Fixture, quantity: number, notes = '', modifiers: unknown = null) {
    return captureKitchenServedSnapshot([{ productId: f.food.productId, quantity, notes,
      modifiersSnapshot: modifiers as Prisma.JsonValue }]);
  }

  async function pending(f: Fixture, quantity: number) {
    const queue = await tv();
    expect(queue.snapshotComplete).toBe(true);
    expect(queue.total).toBe(1);
    expect(queue.items).toHaveLength(1);
    const ticket = queue.items[0]!;
    expect(ticket.id).toBe(f.order.id);
    expect(ticket.number).toBe(f.order.number);
    expect(ticket.items).toHaveLength(1);
    expect(ticket.items[0]!.productId).toBe(f.food.productId);
    expect(Number(ticket.items[0]!.quantity)).toBe(quantity);
    expect(ticket.kitchenRoundId).toEqual(expect.any(String));
    return ticket;
  }

  async function expectFullQuantity(f: Fixture, quantity: number) {
    const pos = await orders.findOne(f.order.id, f.actor.permissions);
    expect(pos.id).toBe(f.order.id);
    expect(Number(pos.items.find(item => item.productId === f.food.productId)!.quantity)).toBe(quantity);
    expect(pos.items).toHaveLength(2);
    expect(await prisma.orderTicket.count()).toBe(1);
    return pos;
  }

  it('ordinary create initializes an explicit empty baseline; 2 served then 3 saved projects only 1 with a new round token', async () => {
    const f = await fixture();
    expect((await stored(f)).kitchenServedSnapshot).toEqual({ version: 1, items: [] });
    const first = await pending(f, 2);
    await serve(f, f.order.revision);
    const served = await stored(f);
    expect(served.kitchenServedSnapshot).toEqual(baseline(f, 2));
    expect(served.kitchenPendingSince).toBeNull();
    expect((await tv()).items).toHaveLength(0);

    const saved = await save(f, 3, served.revision);
    expect(saved.id).toBe(f.order.id);
    const second = await pending(f, 1);
    expect(second.kitchenRoundId).not.toBe(first.kitchenRoundId);
    expect(second.kitchenPendingSince).toBeInstanceOf(Date);
    expect(second.kitchenPendingSince!.getTime()).toBeGreaterThan(served.servedAt!.getTime());
    expect(second.openedAt).toEqual(first.openedAt);
    expect(await stored(f)).toMatchObject({ status: 'OPEN', servedAt: null, kitchenServedSnapshot: baseline(f, 2) });
    await expectFullQuantity(f, 3);

    await serve(f, saved.revision);
    expect((await stored(f)).kitchenServedSnapshot).toEqual(baseline(f, 3));
    expect((await tv()).items).toHaveLength(0);
    await expectFullQuantity(f, 3);
    expect(await prisma.auditLog.count({ where: { entityId: f.order.id, action: 'KITCHEN_TRANSITION' } })).toBe(2);
  });

  it('normal waiter sync reopens the same DINE_IN ticket and repeated mutation IDs are no-ops, even after serving', async () => {
    const f = await fixture(true);
    const first = await pending(f, 2);
    await serve(f, f.order.revision);
    const served = await stored(f);
    const clientMutationId = randomUUID();
    const saved = await sync(f, 3, served.revision, clientMutationId);
    expect(saved).toMatchObject({ id: f.order.id, type: 'DINE_IN', status: 'OPEN', servedAt: null });
    expect((await pending(f, 1)).kitchenRoundId).not.toBe(first.kitchenRoundId);
    expect((await orders.findWaiterActive(f.actor)).map(order => order.id)).toContain(f.order.id);
    const beforeRetry = await stored(f);
    const audits = await prisma.auditLog.count({ where: { entityId: f.order.id } });
    await sync(f, 3, served.revision, clientMutationId);
    expect(await stored(f)).toEqual(beforeRetry);
    expect(await prisma.auditLog.count({ where: { entityId: f.order.id } })).toBe(audits);
    expect(await prisma.waiterOrderSyncReceipt.count({ where: { clientMutationId } })).toBe(1);
    await expectFullQuantity(f, 3);

    await serve(f, saved.revision);
    const completed = await stored(f);
    await sync(f, 3, served.revision, clientMutationId);
    expect(await stored(f)).toEqual(completed);
    expect((await tv()).items).toHaveLength(0);
  });

  it('fresh waiter sync creation also establishes the empty baseline', async () => {
    const f = await fixture(true);
    const table = await prisma.diningTable.create({ data: { label: 'Fresh synced table' } });
    await prisma.waiterTableAssignment.create({ data: { waiterId: f.actor.sub, tableId: table.id } });
    const order = await orders.syncWaiterOrder({
      tableId: table.id, clientMutationId: randomUUID(), status: 'OPEN', items: [f.food],
    }, f.actor);
    expect(order.kitchenServedSnapshot).toEqual({ version: 1, items: [] });
    expect(order.type).toBe('DINE_IN');
    await orders.transitionKitchen(order.id, { action: 'MARK_SERVED', expectedRevision: order.revision }, f.actor);
    expect((await adjustmentOrderSnapshot(prisma, order.id)).kitchenServedSnapshot).toEqual(baseline(f, 2));
  });

  it.each(['replace', 'waiter-sync'] as const)('%s versus serve at the same revision has one winner and cannot lose pending food', async path => {
    const f = await fixture(path === 'waiter-sync');
    await serve(f, f.order.revision);
    const served = await stored(f);
    const saved = await save(f, 3, served.revision);
    const before = await stored(f);
    const operations = await adjustmentOperationSnapshot(prisma);
    const results = await Promise.allSettled([
      path === 'replace' ? save(f, 4, saved.revision) : sync(f, 4, saved.revision),
      serve(f, saved.revision),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find(result => result.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ status: 409 });
    const current = await stored(f);
    expect(current.revision).toBe(before.revision + 1);
    if (results[0]!.status === 'fulfilled') {
      expect(current).toMatchObject({ status: 'OPEN', servedAt: null, kitchenServedSnapshot: baseline(f, 2) });
      expect(current.kitchenPendingSince).toEqual(before.kitchenPendingSince);
      await pending(f, 2);
      await expectFullQuantity(f, 4);
      expect(await prisma.auditLog.count({ where: { entityId: f.order.id, action: 'KITCHEN_TRANSITION' } })).toBe(1);
    } else {
      expect(current).toMatchObject({ status: 'SERVED', servedAt: expect.any(Date), kitchenServedSnapshot: baseline(f, 3) });
      expect(current.kitchenPendingSince).toBeNull();
      expect((await tv()).items).toHaveLength(0);
      await expectFullQuantity(f, 3);
      expect(await prisma.auditLog.count({ where: { entityId: f.order.id, action: 'KITCHEN_TRANSITION' } })).toBe(2);
    }
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
  });

  it('blocks an old serve revision after an addition; same-round serve retry is an exact no-op', async () => {
    const f = await fixture();
    await serve(f, f.order.revision);
    const served = await stored(f);
    const saved = await save(f, 3, served.revision);
    const before = await stored(f);
    await expect(serve(f, f.order.revision)).rejects.toMatchObject({ status: 409 });
    await expect(serve(f, served.revision)).rejects.toMatchObject({ status: 409 });
    expect(await stored(f)).toEqual(before);
    await pending(f, 1);
    await serve(f, saved.revision);
    const completed = await stored(f);
    const audits = await prisma.auditLog.count({ where: { entityId: f.order.id, action: 'KITCHEN_TRANSITION' } });
    await serve(f, saved.revision);
    expect(await stored(f)).toEqual(completed);
    expect(await prisma.auditLog.count({ where: { entityId: f.order.id, action: 'KITCHEN_TRANSITION' } })).toBe(audits);
  });

  it('accumulates additions while pending without changing the active round token or start time', async () => {
    const f = await fixture();
    await serve(f, f.order.revision);
    const served = await stored(f);
    const saved = await save(f, 3, served.revision);
    const first = await pending(f, 1);
    const added = await save(f, 4, saved.revision);
    const next = await pending(f, 2);
    expect(next.kitchenRoundId).toBe(first.kitchenRoundId);
    expect(next.kitchenPendingSince).toEqual(first.kitchenPendingSince);
    const beforeNoop = await stored(f);
    await save(f, 4, added.revision);
    expect(await stored(f)).toEqual(beforeNoop);
    expect((await pending(f, 2)).kitchenRoundId).toBe(first.kitchenRoundId);
    await expectFullQuantity(f, 4);
  });

  it('drink-only tickets and drink additions to served food create no food round', async () => {
    const f = await fixture();
    await serve(f, f.order.revision);
    const served = await stored(f);
    await orders.replaceItems(f.order.id, {
      items: [f.food, { ...f.drink, quantity: 3 }], expectedRevision: served.revision,
    }, f.actor);
    const current = await stored(f);
    expect(current.servedAt).toEqual(served.servedAt);
    expect(current.kitchenServedSnapshot).toEqual(served.kitchenServedSnapshot);
    expect(current.kitchenPendingSince).toBeNull();
    expect((await tv()).items).toHaveLength(0);
    const pos = await orders.findOne(f.order.id, f.actor.permissions);
    expect(Number(pos.items.find(item => item.productId === f.drink.productId)!.quantity)).toBe(3);

    const drinkOnly = await orders.create({ type: 'COUNTER', items: [f.drink] }, f.actor);
    expect(drinkOnly.kitchenServedSnapshot).toEqual({ version: 1, items: [] });
    await orders.replaceItems(drinkOnly.id, { items: [{ ...f.drink, quantity: 2 }], expectedRevision: drinkOnly.revision }, f.actor);
    expect((await adjustmentOrderSnapshot(prisma, drinkOnly.id)).kitchenPendingSince).toBeNull();
    expect((await tv()).items).toHaveLength(0);
    expect((await orders.findOne(drinkOnly.id, f.actor.permissions)).items).toHaveLength(1);
  });

  it('queue/POS reads and serving preserve line prices, items, stock, payments and cash', async () => {
    const f = await fixture();
    const before = await stored(f);
    const operations = await adjustmentOperationSnapshot(prisma);
    await pending(f, 2);
    await expectFullQuantity(f, 2);
    expect(await stored(f)).toEqual(before);
    await serve(f, before.revision);
    const after = await stored(f);
    expect(after.items).toEqual(before.items);
    expect(after.subtotal).toEqual(before.subtotal);
    expect(after.manualCharge).toEqual(before.manualCharge);
    expect(after.discount).toEqual(before.discount);
    expect(after.paidAt).toEqual(before.paidAt);
    await tv();
    await expectFullQuantity(f, 2);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
  });

  it.each(['reduce', 'remove'] as const)('permits audited %s of an already served line before payment', async change => {
    const f = await fixture();
    await serve(f, f.order.revision);
    const before = await stored(f);
    const operations = await adjustmentOperationSnapshot(prisma);
    const items = change === 'remove' ? [f.drink] : [{ ...f.food, quantity: 1 }, f.drink];
    const saved = await orders.replaceItems(f.order.id, { items, expectedRevision: before.revision }, f.actor);
    const after = await stored(f);
    expect(saved.id).toBe(f.order.id);
    expect(after.status).toBe('SERVED');
    expect(after.servedAt).toEqual(before.servedAt);
    expect(Number(after.subtotal)).toBe(change === 'remove' ? 15_000 : 35_000);
    expect(after.kitchenServedSnapshot).toEqual(change === 'remove' ? captureKitchenServedSnapshot([]) : baseline(f, 1));
    expect((await tv()).items).toHaveLength(0);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: {
      action: 'KITCHEN_SERVED_QUANTITY_CORRECTION', entityId: f.order.id, userId: f.actor.sub,
    } });
    expect(audit.oldValues).toMatchObject({ kitchenServedSnapshot: before.kitchenServedSnapshot });
    expect(audit.newValues).toMatchObject({ kitchenServedSnapshot: after.kitchenServedSnapshot,
      reductions: [{ productId: f.food.productId, served: '2', retained: change === 'remove' ? '0' : '1' }],
      inventoryDisposition: 'NOT_INFERRED' });
    await save(f, change === 'remove' ? 1 : 2, after.revision);
    await pending(f, 1);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
  });

  it('keeps a changed served preparation signature blocked without mutation', async () => {
    const f = await fixture();
    await serve(f, f.order.revision);
    const before = await stored(f);
    const operations = await adjustmentOperationSnapshot(prisma);
    await expect(orders.replaceItems(f.order.id, { items: [
      { ...f.food, quantity: 2, notes: 'Sin cebolla' }, f.drink,
    ], expectedRevision: before.revision }, f.actor))
      .rejects.toMatchObject({ status: 409, response: { code: 'KITCHEN_SERVED_SIGNATURE_CHANGE_REQUIRES_REVIEW' } });
    expect(await stored(f)).toEqual(before);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
  });

  it('charges the corrected total exactly once and still blocks edits of paid orders', async () => {
    const f = await fixture();
    await serve(f, f.order.revision);
    const served = await stored(f);
    const corrected = await save(f, 1, served.revision);
    expect(Number(corrected.subtotal)).toBe(35_000);
    const paid = await orders.checkout(f.order.id, {
      expectedRevision: corrected.revision, payments: [{ paymentMethodId: f.payment.id, amount: 35_000 }],
    }, f.actor.sub, f.actor.permissions);
    expect(paid.order.status).toBe('PAID');
    expect(await prisma.sale.count()).toBe(1);
    const after = await adjustmentOperationSnapshot(prisma);
    await expect(save(f, 2, paid.order.revision)).rejects.toThrow('Las comandas cerradas no se pueden modificar.');
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(after);
  });

  it('preserves stored notes/modifiers when normal save omits them, both in the delta and full POS ticket', async () => {
    const f = await fixture();
    const line = await prisma.orderTicketItem.findFirstOrThrow({ where: { orderTicketId: f.order.id, productId: f.food.productId } });
    const modifiers = [{ label: 'Sin cebolla' }];
    // Modifier snapshots originate upstream, not in the normal replace-items DTO.
    await prisma.orderTicketItem.update({ where: { id: line.id }, data: { notes: 'Bien cocida', modifiersSnapshot: modifiers } });
    await serve(f, f.order.revision);
    const served = await stored(f);
    expect(served.kitchenServedSnapshot).toEqual(baseline(f, 2, 'Bien cocida', modifiers));
    const saved = await save(f, 3, served.revision);
    expect((await pending(f, 1)).items[0]).toMatchObject({ notes: 'Bien cocida', modifiersSnapshot: modifiers });
    const pos = await expectFullQuantity(f, 3);
    expect(pos.items.find(item => item.productId === f.food.productId)).toMatchObject({ notes: 'Bien cocida', modifiersSnapshot: modifiers });
    await serve(f, saved.revision);
    expect((await stored(f)).kitchenServedSnapshot).toEqual(baseline(f, 3, 'Bien cocida', modifiers));
  });

  it.each(['replace', 'waiter-sync'] as const)('blocks %s additions to a legacy served ticket with a null baseline', async path => {
    const f = await fixture(path === 'waiter-sync');
    await prisma.orderTicket.update({ where: { id: f.order.id }, data: {
      status: 'SERVED', servedAt: new Date(), kitchenServedSnapshot: Prisma.DbNull,
    } });
    const before = await stored(f);
    const operations = await adjustmentOperationSnapshot(prisma);
    await expect(path === 'replace' ? save(f, 3, before.revision) : sync(f, 3, before.revision))
      .rejects.toMatchObject({ status: 409, response: { code: 'KITCHEN_SERVED_BASELINE_REQUIRED' } });
    expect(await stored(f)).toEqual(before);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
    expect((await tv()).items).toHaveLength(0);
  });

  it('serving a paid ticket and reopening retain its baseline; a later addition exposes only the new food', async () => {
    const f = await fixture();
    const paid = await orders.checkout(f.order.id, {
      payments: [{ paymentMethodId: f.payment.id, amount: 55_000 }],
    }, f.actor.sub, f.actor.permissions);
    const paidOperations = await adjustmentOperationSnapshot(prisma);
    await pending(f, 2);
    await serve(f, paid.order.revision);
    const served = await stored(f);
    expect(served).toMatchObject({ status: 'PAID', kitchenServedSnapshot: baseline(f, 2) });
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(paidOperations);
    expect((await tv()).items).toHaveLength(0);
    await orders.reopen(f.order.id, { reason: 'Isolated kitchen round baseline regression', expectedSaleId: paid.sale.id }, f.actor.sub, f.actor.permissions);
    const reopened = await stored(f);
    expect(reopened.status).toBe('OPEN');
    expect(reopened.kitchenServedSnapshot).toEqual(served.kitchenServedSnapshot);
    expect(reopened.servedAt).toEqual(served.servedAt);
    expect((await tv()).items).toHaveLength(0);
    await save(f, 3, reopened.revision);
    await pending(f, 1);
    await expectFullQuantity(f, 3);
  });
});
