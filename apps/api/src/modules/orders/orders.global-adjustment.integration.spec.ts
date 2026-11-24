import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { OrderTicketStatus, OrderTicketType } from '@prisma/client';
import request from 'supertest';
import type { AuthUser } from '../../common/types/auth-user.type';
import { PrismaService } from '../../prisma/prisma.service';
import { closeTestApp, createTestApp } from '../../tests/helpers/test-app';
import { resetDatabase } from '../../tests/helpers/test-data';
import { SalesService } from '../sales/sales.service';
import {
  adjustmentOperationSnapshot,
  adjustmentOrderSnapshot,
  createGlobalAdjustmentActor,
  createGlobalAdjustmentFixture,
  useGlobalAdjustmentTestDatabase,
} from '../../tests/helpers/global-adjustment.fixture';
import { OrdersService } from './orders.service';

describe('Orders global adjustment (real PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let orders: OrdersService;
  let sales: SalesService;
  let databaseName: string;

  beforeAll(async () => {
    databaseName = useGlobalAdjustmentTestDatabase();
    const testApp = await createTestApp();
    app = testApp.app;
    prisma = testApp.prisma;
    orders = app.get(OrdersService);
    sales = app.get(SalesService);
    const [database] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    if (database?.name !== databaseName) throw new Error('Disposable test database identity mismatch.');
  });

  afterAll(async () => closeTestApp(app));
  beforeEach(async () => resetDatabase(prisma));

  async function fixture(prices?: [number, number]) {
    const data = await createGlobalAdjustmentFixture(prisma, prices);
    const order = await orders.create({ type: 'COUNTER', items: data.items }, data.actor);
    return { ...data, order };
  }

  type Fixture = Awaited<ReturnType<typeof fixture>>;

  async function historicalLineFixture() {
    const f = await fixture();
    const line = await prisma.orderTicketItem.findFirstOrThrow({
      where: { orderTicketId: f.order.id, productId: f.products[0].id },
    });
    await prisma.orderTicketItem.update({ where: { id: line.id }, data: { totalPrice: 19_999.99 } });
    await prisma.orderTicket.update({ where: { id: f.order.id }, data: { subtotal: 34_999.99 } });
    return f;
  }

  async function canonicalPosFixture() {
    const f = await fixture();
    const canonical = await prisma.orderCheckout.create({ data: {
      source: 'POS', sourceReference: f.order.id, idempotencyKey: randomUUID(),
      orderTicketId: f.order.id, itemsSnapshot: f.items,
      subtotal: 35_000, total: 35_000, fulfillment: 'COUNTER', paymentPreference: 'PAY_AT_PICKUP',
    } });
    return { ...f, canonical };
  }

  async function frozenDeliveryFixture(pricingStatus: 'AUTO_PRICED' | 'LOCAL_FREE', canonical = false) {
    const f = await fixture();
    const customer = await prisma.deliveryCustomer.create({ data: {
      phone: '573000000000', fullName: 'Isolated frozen-quote fixture',
      defaultAddress: 'Fixture Avenue 10', defaultReference: 'Fixture Avenue 10',
    } });
    const fee = pricingStatus === 'LOCAL_FREE' ? 0 : 5_000;
    await prisma.orderTicket.update({ where: { id: f.order.id }, data: {
      type: OrderTicketType.DELIVERY, customerName: customer.fullName,
      customerPhone: customer.phone, deliveryCustomerId: customer.id,
      deliveryReference: 'Fixture Avenue 10', deliveryAddressNormalized: 'fixture avenue 10',
      deliveryLatitude: 4.65, deliveryLongitude: -74.05, deliveryDistanceKm: 1.25,
      deliveryZoneLabel: 'Frozen fixture zone', deliveryFee: fee, deliveryFeeSuggested: fee,
      deliveryPricingStatus: pricingStatus, deliveryPricingConfidence: 'HIGH',
      deliveryPricingBreakdown: { source: 'isolated-frozen-quote', fee, quotedAt: '2026-10-01T12:00:00.000Z' },
      deliveryCalculationVersion: 'historical-frozen-quote-v1', deliveryRequiresManualQuote: false,
      deliveryRouteProvider: 'historical-route-fixture', deliveryWeatherProvider: 'historical-weather-fixture',
      deliveryGeocodingProvider: 'historical-geocoding-fixture', deliveryEstimatedMinutes: 12,
      subtotal: 35_000 + fee,
    } });
    const boundCheckout = canonical ? await prisma.orderCheckout.create({ data: {
      source: 'POS', sourceReference: f.order.id, idempotencyKey: randomUUID(),
      orderTicketId: f.order.id, itemsSnapshot: f.items, subtotal: 35_000,
      deliveryFee: fee, total: 35_000 + fee, fulfillment: 'DELIVERY', paymentPreference: 'CASH_ON_DELIVERY',
    } }) : null;
    return { ...f, boundCheckout };
  }

  async function assignFixtureToWaiter(f: Fixture) {
    const waiter = await createGlobalAdjustmentActor(prisma, 'waiter');
    const table = await prisma.diningTable.create({ data: { label: 'Snapshot-preserving waiter fixture' } });
    await prisma.waiterTableAssignment.create({ data: { waiterId: waiter.sub, tableId: table.id } });
    await prisma.orderTicket.update({ where: { id: f.order.id }, data: {
      type: OrderTicketType.DINE_IN, tableId: table.id, assignedWaiterId: waiter.sub,
    } });
    return waiter;
  }

  function adjustment(f: Fixture, desiredTotal: number | null, expectedRevision = f.order.revision) {
    return { items: f.items, desiredTotal, expectedRevision, adjustmentRequestId: randomUUID() };
  }

  async function putItems(id: string, body: object, actor: AuthUser) {
    const token = await app.get(JwtService).signAsync({
      sub: actor.sub, sessionVersion: actor.sessionVersion, type: 'access',
    });
    return request(app.getHttpServer()).put(`/orders/${id}/items`)
      .set('Authorization', `Bearer ${token}`).send(body);
  }

  async function patchOrder(id: string, body: object, actor: AuthUser) {
    const token = await app.get(JwtService).signAsync({
      sub: actor.sub, sessionVersion: actor.sessionVersion, type: 'access',
    });
    return request(app.getHttpServer()).patch(`/orders/${id}`)
      .set('Authorization', `Bearer ${token}`).send(body);
  }

  function expectMoney(
    value: { subtotal: unknown; manualCharge: unknown; discount: unknown },
    subtotal: number, manualCharge: number, discount: number,
  ) {
    expect({ subtotal: Number(value.subtotal), manualCharge: Number(value.manualCharge), discount: Number(value.discount) })
      .toEqual({ subtotal, manualCharge, discount });
  }

  function expectPrices(
    items: Array<{ productId: string; quantity: unknown; unitPrice: unknown; totalPrice: unknown }>,
    f: Fixture,
    prices: [number, number] = [20_000, 15_000],
  ) {
    expect(items).toHaveLength(2);
    expect(items.map((item) => ({
      productId: item.productId, quantity: Number(item.quantity),
      unitPrice: Number(item.unitPrice), totalPrice: Number(item.totalPrice),
    }))).toEqual(expect.arrayContaining([
      { productId: f.products[0].id, quantity: 1, unitPrice: prices[0], totalPrice: prices[0] },
      { productId: f.products[1].id, quantity: 1, unitPrice: prices[1], totalPrice: prices[1] },
    ]));
  }

  async function checkout(f: Fixture, total: number) {
    return orders.checkout(f.order.id, {
      payments: [{ paymentMethodId: f.payment.id, amount: total }],
    }, f.actor.sub, f.actor.permissions);
  }

  it('persists 35,000 -> 68,000 despite identical items, reloads it and charges only at checkout', async () => {
    const f = await fixture();
    const operations = await adjustmentOperationSnapshot(prisma);
    const response = await putItems(f.order.id, adjustment(f, 68_000), f.actor);
    expect(response.status).toBe(200);
    expectMoney(response.body, 68_000, 33_000, 0);
    expectPrices(response.body.items, f);
    const stored = await adjustmentOrderSnapshot(prisma, f.order.id);
    expectMoney(stored, 68_000, 33_000, 0);
    expect(stored.revision).toBe(f.order.revision + 1);
    expectPrices(stored.items, f);
    expectMoney(await orders.findOne(f.order.id, f.actor.permissions), 68_000, 33_000, 0);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);

    const paid = await checkout(f, 68_000);
    const sale = await sales.findOne(paid.sale.id, f.actor.permissions);
    expectMoney(sale, 68_000, 33_000, 0);
    expect(Number(sale.total)).toBe(68_000);
    expectPrices(sale.items, f);
    expect(paid.order.status).toBe(OrderTicketStatus.PAID);
    expect(await prisma.sale.count({ where: { orderTicketId: f.order.id } })).toBe(1);
    const products = await prisma.product.findMany();
    expect(products.map((product) => Number(product.currentStock))).toEqual([19, 19]);
    const movements = await prisma.inventoryMovement.findMany();
    expect(movements).toHaveLength(2);
    expect(movements.map((movement) => Number(movement.quantity))).toEqual([-1, -1]);
    const cash = await prisma.cashMovement.findMany({ where: { referenceId: sale.id } });
    expect(cash).toHaveLength(1);
    expect(Number(cash[0]!.amount)).toBe(68_000);
    expect(sale.payments).toHaveLength(1);
    expect(Number(sale.payments[0]!.amount)).toBe(68_000);
  });

  it('persists 68,000 -> 60,000 as an 8,000 discount without discounting item snapshots', async () => {
    const f = await fixture([40_000, 28_000]);
    await orders.replaceItems(f.order.id, adjustment(f, 60_000), f.actor);
    const stored = await adjustmentOrderSnapshot(prisma, f.order.id);
    expectMoney(stored, 60_000, 0, 8_000);
    expectPrices(stored.items, f, [40_000, 28_000]);
    const paid = await checkout(f, 60_000);
    const sale = await sales.findOne(paid.sale.id, f.actor.permissions);
    expectMoney(sale, 68_000, 0, 8_000);
    expect(Number(sale.total)).toBe(60_000);
    expectPrices(sale.items, f, [40_000, 28_000]);
    expect(Number(sale.payments[0]!.amount)).toBe(60_000);
  });

  it('replaces an earlier surcharge from the original item total rather than the prior final total', async () => {
    const f = await fixture();
    const raised = await orders.replaceItems(f.order.id, adjustment(f, 68_000), f.actor);
    await orders.replaceItems(f.order.id, adjustment(f, 60_000, raised.revision), f.actor);
    const stored = await adjustmentOrderSnapshot(prisma, f.order.id);
    expectMoney(stored, 60_000, 25_000, 0);
    expectPrices(stored.items, f);
  });

  it('preserves item row identities and timestamps on an adjustment-only save without reauditing custom prices', async () => {
    const f = await fixture();
    const items = [{ ...f.items[0], unitPrice: 19_000 }, f.items[1]];
    const customized = await orders.replaceItems(f.order.id, { items }, f.actor);
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const overrides = await prisma.auditLog.findMany({
      where: { entityId: f.order.id, action: 'ORDER_ITEM_PRICE_OVERRIDDEN' }, orderBy: { id: 'asc' },
    });
    expect(overrides).toHaveLength(1);
    await orders.replaceItems(f.order.id, {
      ...adjustment(f, 68_000, customized.revision), items,
    }, f.actor);
    const stored = await adjustmentOrderSnapshot(prisma, f.order.id);
    expectMoney(stored, 68_000, 34_000, 0);
    expect(stored.items).toEqual(before.items);
    expect(await prisma.auditLog.findMany({
      where: { entityId: f.order.id, action: 'ORDER_ITEM_PRICE_OVERRIDDEN' }, orderBy: { id: 'asc' },
    })).toEqual(overrides);
  });

  it('treats unchanged historical items as a no-op even when a persisted line differs by one cent from quantity times price', async () => {
    const f = await historicalLineFixture();
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    await orders.replaceItems(f.order.id, { items: f.items }, f.actor);
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
    expect(await prisma.auditLog.count({
      where: { entityId: f.order.id, action: 'UPDATE_ITEMS', result: 'NO_OP' },
    })).toBe(1);
    expect(await prisma.sale.count()).toBe(0);
    expect(await prisma.inventoryMovement.count()).toBe(0);
  });

  it('preserves historical one-cent line drift into an adjusted sale without rewriting prices or losing the final payment total', async () => {
    const f = await historicalLineFixture();
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    await orders.replaceItems(f.order.id, adjustment(f, 68_000), f.actor);
    const stored = await adjustmentOrderSnapshot(prisma, f.order.id);
    expectMoney(stored, 68_000, 33_000.01, 0);
    expect(stored.items).toEqual(before.items);
    const paid = await checkout(f, 68_000);
    const sale = await sales.findOne(paid.sale.id, f.actor.permissions);
    expectMoney(sale, 68_000, 33_000.01, 0);
    expect(Number(sale.total)).toBe(68_000);
    const oldLine = sale.items.find((item) => item.productId === f.products[0].id)!;
    expect(Number(oldLine.quantity)).toBe(1);
    expect(Number(oldLine.unitPrice)).toBe(20_000);
    expect(Number(oldLine.totalPrice)).toBe(19_999.99);
    const otherLine = sale.items.find((item) => item.productId === f.products[1].id)!;
    expect(Number(otherLine.unitPrice)).toBe(15_000);
    expect(Number(otherLine.totalPrice)).toBe(15_000);
    expect(Number(sale.payments[0]!.amount)).toBe(68_000);
    expect((await adjustmentOrderSnapshot(prisma, f.order.id)).items).toEqual(before.items);
    expect(Number((await prisma.cashMovement.aggregate({ _sum: { amount: true } }))._sum.amount)).toBe(68_000);
    expect(await prisma.inventoryMovement.count()).toBe(2);
  });

  it.each([false, true])('rejects explicit zero desired total before persisting or clearing an existing charge (charged=%s)', async (charged) => {
    const f = await fixture();
    if (charged) await orders.replaceItems(f.order.id, adjustment(f, 68_000), f.actor);
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const operations = await adjustmentOperationSnapshot(prisma);
    const audits = await prisma.auditLog.findMany({ where: { entityId: f.order.id }, orderBy: { id: 'asc' } });
    const response = await putItems(f.order.id, adjustment(f, 0, before.revision), f.actor);
    expect(response.status).toBe(400);
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
    expect(await prisma.auditLog.findMany({ where: { entityId: f.order.id }, orderBy: { id: 'asc' } })).toEqual(audits);
  });

  it.each([
    { prices: [20_000, 15_000] as [number, number], desired: 68_000, base: 35_000 },
    { prices: [40_000, 28_000] as [number, number], desired: 60_000, base: 68_000 },
  ])('explicit null clears a charge or discount and restores $base', async ({ prices, desired, base }) => {
    const f = await fixture(prices);
    const changed = await orders.replaceItems(f.order.id, adjustment(f, desired), f.actor);
    const response = await putItems(f.order.id, adjustment(f, null, changed.revision), f.actor);
    expect(response.status).toBe(200);
    const stored = await adjustmentOrderSnapshot(prisma, f.order.id);
    expectMoney(stored, base, 0, 0);
    expect(stored.revision).toBe(changed.revision + 1);
    expectPrices(stored.items, f, prices);
    const paid = await checkout(f, base);
    expectMoney(paid.sale, base, 0, 0);
    expect(Number(paid.sale.total)).toBe(base);
  });

  it('preserves a charge when desiredTotal is omitted during an item edit', async () => {
    const f = await fixture();
    const changed = await orders.replaceItems(f.order.id, adjustment(f, 68_000), f.actor);
    const items = [{ ...f.items[0], quantity: 2 }, f.items[1]];
    await orders.replaceItems(f.order.id, { items, expectedRevision: changed.revision }, f.actor);
    const stored = await adjustmentOrderSnapshot(prisma, f.order.id);
    expectMoney(stored, 88_000, 33_000, 0);
    expect(Number(stored.items.find((item) => item.productId === f.products[0].id)?.unitPrice)).toBe(20_000);
    const paid = await checkout(f, 88_000);
    expect(Number(paid.sale.total)).toBe(88_000);
    expect(Number((await prisma.product.findUniqueOrThrow({ where: { id: f.products[0].id } })).currentStock)).toBe(18);
  });

  it('preserves a discount after item removal instead of silently clearing it', async () => {
    const f = await fixture([40_000, 28_000]);
    const changed = await orders.replaceItems(f.order.id, adjustment(f, 60_000), f.actor);
    await orders.replaceItems(f.order.id, { items: [f.items[0]], expectedRevision: changed.revision }, f.actor);
    const stored = await adjustmentOrderSnapshot(prisma, f.order.id);
    expectMoney(stored, 32_000, 0, 8_000);
    expect(stored.items).toHaveLength(1);
    expect(Number(stored.items[0]!.unitPrice)).toBe(40_000);
    const paid = await checkout(f, 32_000);
    expectMoney(paid.sale, 40_000, 0, 8_000);
    expect(Number(paid.sale.total)).toBe(32_000);
    expect(Number((await prisma.product.findUniqueOrThrow({ where: { id: f.products[1].id } })).currentStock)).toBe(20);
  });

  it('rolls back item removal when a retained discount would produce a negative total', async () => {
    const f = await fixture([40_000, 28_000]);
    const changed = await orders.replaceItems(f.order.id, adjustment(f, 1_000), f.actor);
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    await expect(orders.replaceItems(f.order.id, {
      items: [f.items[1]], expectedRevision: changed.revision,
    }, f.actor)).rejects.toMatchObject({ status: 400 });
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
  });

  it.each(['replaceItems', 'syncWaiterOrder'])('rejects zero-total item removal through %s with the retained discount and all persisted state unchanged', async (path) => {
    const f = await fixture([40_000, 28_000]);
    await orders.replaceItems(f.order.id, adjustment(f, 28_000), f.actor);
    const waiter = await assignFixtureToWaiter(f);
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    expectMoney(before, 28_000, 0, 40_000);
    const operations = await adjustmentOperationSnapshot(prisma);
    const tables = await prisma.diningTable.findMany({ orderBy: { id: 'asc' } });
    const audits = await prisma.auditLog.findMany({ where: { entityId: f.order.id }, orderBy: { id: 'asc' } });
    const clientMutationId = randomUUID();
    const attempt = path === 'replaceItems'
      ? orders.replaceItems(f.order.id, { items: [f.items[0]], expectedRevision: before.revision }, waiter)
      : orders.syncWaiterOrder({
        orderId: f.order.id, tableId: before.tableId!, items: [f.items[0]],
        expectedRevision: before.revision, clientMutationId,
      }, waiter);
    await expect(attempt).rejects.toMatchObject({ status: 400 });
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
    expect(await prisma.diningTable.findMany({ orderBy: { id: 'asc' } })).toEqual(tables);
    expect(await prisma.auditLog.findMany({ where: { entityId: f.order.id }, orderBy: { id: 'asc' } })).toEqual(audits);
    expect(await prisma.waiterOrderSyncReceipt.count({ where: { clientMutationId } })).toBe(0);
  });

  it.each([
    { prices: [20_000, 15_000] as [number, number], desired: 68_000, charge: 33_000, discount: 0 },
    { prices: [40_000, 28_000] as [number, number], desired: 60_000, charge: 0, discount: 8_000 },
  ])('metadata-only update retains the explicit adjustment for $desired', async ({ prices, desired, charge, discount }) => {
    const f = await fixture(prices);
    const changed = await orders.replaceItems(f.order.id, adjustment(f, desired), f.actor);
    await orders.update(f.order.id, { notes: 'Metadata edit must retain financial truth.' }, f.actor);
    const stored = await adjustmentOrderSnapshot(prisma, f.order.id);
    expect(stored.notes).toBe('Metadata edit must retain financial truth.');
    expectMoney(stored, desired, charge, discount);
    expect(stored.revision).toBeGreaterThan(changed.revision);
    expectPrices(stored.items, f, prices);
    expect(Number((await checkout(f, desired)).sale.total)).toBe(desired);
  });

  it('does not silently repair a legacy one-cent bill discrepancy during a metadata-only edit', async () => {
    const f = await fixture();
    await prisma.orderTicket.update({ where: { id: f.order.id }, data: { subtotal: 34_999.99 } });
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const operations = await adjustmentOperationSnapshot(prisma);
    await orders.update(f.order.id, { notes: 'Preserve the historical financial snapshot.' }, f.actor);
    const stored = await adjustmentOrderSnapshot(prisma, f.order.id);
    expect(stored.notes).toBe('Preserve the historical financial snapshot.');
    expectMoney(stored, 34_999.99, 0, 0);
    expect(stored.revision).toBe(before.revision + 1);
    expect(stored.items).toEqual(before.items);
    expectPrices(stored.items, f);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
  });

  it.each([
    { pricingStatus: 'AUTO_PRICED' as const, canonical: false },
    { pricingStatus: 'LOCAL_FREE' as const, canonical: false },
    { pricingStatus: 'AUTO_PRICED' as const, canonical: true },
    { pricingStatus: 'LOCAL_FREE' as const, canonical: true },
  ])('preserves the entire frozen $pricingStatus delivery quote on a notes-only edit (canonical=$canonical)', async ({ pricingStatus, canonical }) => {
    const f = await frozenDeliveryFixture(pricingStatus, canonical);
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const operations = await adjustmentOperationSnapshot(prisma);
    const pricingAudits = await prisma.deliveryPricingAudit.findMany({ orderBy: { id: 'asc' } });
    const providerUsage = await prisma.deliveryProviderUsage.findMany({ orderBy: { id: 'asc' } });
    await orders.update(f.order.id, { notes: 'Notes only, not a new delivery quote.' }, f.actor);
    const stored = await adjustmentOrderSnapshot(prisma, f.order.id);
    expect(stored).toEqual({
      ...before, notes: 'Notes only, not a new delivery quote.',
      revision: before.revision + 1, updatedAt: expect.any(Date),
    });
    expect(await prisma.deliveryPricingAudit.findMany({ orderBy: { id: 'asc' } })).toEqual(pricingAudits);
    expect(await prisma.deliveryProviderUsage.findMany({ orderBy: { id: 'asc' } })).toEqual(providerUsage);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
    if (f.boundCheckout) {
      expect(await prisma.orderCheckout.findUniqueOrThrow({ where: { id: f.boundCheckout.id } })).toEqual(f.boundCheckout);
    }
  });

  it.each([
    { pricingStatus: 'AUTO_PRICED' as const, canonical: false, reference: 'FIXTURE AVENUE 10' },
    { pricingStatus: 'LOCAL_FREE' as const, canonical: false, reference: 'FIXTURE AVENUE 10' },
    { pricingStatus: 'AUTO_PRICED' as const, canonical: true, reference: '  FIXTURE AVENUE # 10  ' },
    { pricingStatus: 'LOCAL_FREE' as const, canonical: true, reference: '  FIXTURE AVENUE # 10  ' },
  ])('normalizes an equivalent reference twice before classifying a frozen $pricingStatus quote (canonical=$canonical)', async ({ pricingStatus, canonical, reference }) => {
    const f = await frozenDeliveryFixture(pricingStatus, canonical);
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const operations = await adjustmentOperationSnapshot(prisma);
    const pricingAudits = await prisma.deliveryPricingAudit.findMany({ orderBy: { id: 'asc' } });
    const providerUsage = await prisma.deliveryProviderUsage.findMany({ orderBy: { id: 'asc' } });
    await orders.update(f.order.id, { deliveryReference: reference }, f.actor);
    const stored = await adjustmentOrderSnapshot(prisma, f.order.id);
    expect(stored).toEqual({
      ...before, deliveryReference: reference.trim(), deliveryAddressNormalized: expect.any(String),
      revision: before.revision + 1, updatedAt: expect.any(Date),
    });
    expect(stored.deliveryAddressNormalized?.replace(/\s+/g, ' ').trim()).toBe('fixture avenue 10');
    expect(await prisma.deliveryPricingAudit.findMany({ orderBy: { id: 'asc' } })).toEqual(pricingAudits);
    expect(await prisma.deliveryProviderUsage.findMany({ orderBy: { id: 'asc' } })).toEqual(providerUsage);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
    if (f.boundCheckout) {
      expect(await prisma.orderCheckout.findUniqueOrThrow({ where: { id: f.boundCheckout.id } })).toEqual(f.boundCheckout);
    }
  });

  it.each([
    { field: 'destination', patch: { deliveryReference: 'Different Fixture Avenue 99' } },
    { field: 'coordinates', patch: { deliveryLatitude: 4.7, deliveryLongitude: -74.1 } },
    { field: 'customer phone', patch: { customerPhone: '573000000001' } },
  ])('rejects canonical delivery $field changes without altering its frozen quote or commercial binding', async ({ patch }) => {
    const f = await frozenDeliveryFixture('AUTO_PRICED', true);
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const operations = await adjustmentOperationSnapshot(prisma);
    const pricingAudits = await prisma.deliveryPricingAudit.findMany({ orderBy: { id: 'asc' } });
    await expect(orders.update(f.order.id, { ...patch, notes: 'Must not persist.' }, f.actor)).rejects.toMatchObject({
      status: 409, response: { code: 'CANONICAL_CHECKOUT_COMMERCIAL_CHANGE_BLOCKED' },
    });
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
    expect(await prisma.orderCheckout.findUniqueOrThrow({ where: { orderTicketId: f.order.id } })).toEqual(f.boundCheckout);
    expect(await prisma.deliveryPricingAudit.findMany({ orderBy: { id: 'asc' } })).toEqual(pricingAudits);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
  });

  it.each([
    { total: 34_999.99, tender: 34_999.99 },
    { total: 34_999.99, tender: 35_000 },
    { total: 35_000.01, tender: 35_000.01 },
  ])('blocks checkout of an unreconciled persisted bill ($total, tender=$tender) without silently repairing a cent', async ({ total, tender }) => {
    const f = await fixture();
    await prisma.orderTicket.update({ where: { id: f.order.id }, data: { subtotal: total } });
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const operations = await adjustmentOperationSnapshot(prisma);
    const audits = await prisma.auditLog.findMany({ where: { entityId: f.order.id }, orderBy: { id: 'asc' } });
    await expect(checkout(f, tender)).rejects.toMatchObject({
      status: 409, response: { code: 'FINANCIAL_REVIEW_REQUIRED' },
    });
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
    expect(await prisma.auditLog.findMany({ where: { entityId: f.order.id }, orderBy: { id: 'asc' } })).toEqual(audits);
  });

  it.each([
    { field: 'charge', patch: { manualCharge: 33_000.01 } },
    { field: 'discount', patch: { manualCharge: 0, discount: 0.01 } },
    { field: 'delivery fee', patch: { deliveryFee: 0.01 } },
  ])('reconciles persisted $field as well as line totals before any checkout side effect', async ({ patch }) => {
    const f = await fixture();
    await orders.replaceItems(f.order.id, adjustment(f, 68_000), f.actor);
    await prisma.orderTicket.update({ where: { id: f.order.id }, data: patch });
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const operations = await adjustmentOperationSnapshot(prisma);
    await expect(checkout(f, 68_000)).rejects.toMatchObject({
      status: 409, response: { code: 'FINANCIAL_REVIEW_REQUIRED' },
    });
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
  });

  it('preserves cents in the adjustment, persisted order and checkout payment', async () => {
    const f = await fixture();
    const response = await putItems(f.order.id, adjustment(f, 68_000.25), f.actor);
    expect(response.status).toBe(200);
    expectMoney(await adjustmentOrderSnapshot(prisma, f.order.id), 68_000.25, 33_000.25, 0);
    const paid = await checkout(f, 68_000.25);
    expectMoney(paid.sale, 68_000.25, 33_000.25, 0);
    expect(Number(paid.sale.total)).toBe(68_000.25);
    expect(Number(paid.sale.payments[0]!.amount)).toBe(68_000.25);
  });

  it('uses persisted cent-rounded line totals for fractional quantities through checkout', async () => {
    const f = await fixture([10.01, 15_000]);
    const items = [{ ...f.items[0], quantity: 0.333 }, f.items[1]];
    await orders.replaceItems(f.order.id, { ...adjustment(f, 15_010), items }, f.actor);
    const stored = await adjustmentOrderSnapshot(prisma, f.order.id);
    expectMoney(stored, 15_010, 6.67, 0);
    const line = stored.items.find((item) => item.productId === f.products[0].id)!;
    expect(Number(line.quantity)).toBe(0.333);
    expect(Number(line.unitPrice)).toBe(10.01);
    expect(Number(line.totalPrice)).toBe(3.33);
    const paid = await checkout(f, 15_010);
    expectMoney(paid.sale, 15_010, 6.67, 0);
    expect(Number(paid.sale.total)).toBe(15_010);
    const saleLine = paid.sale.items.find((item) => item.productId === f.products[0].id)!;
    expect(Number(saleLine.unitPrice)).toBe(10.01);
    expect(Number(saleLine.totalPrice)).toBe(3.33);
    expect(Number((await prisma.product.findUniqueOrThrow({ where: { id: f.products[0].id } })).currentStock)).toBe(19.667);
  });

  it.each([
    { desired: 68_000, charge: 28_000, discount: 0, saleSubtotal: 68_000 },
    { desired: 30_000, charge: 0, discount: 10_000, saleSubtotal: 40_000 },
  ])('includes the frozen delivery fee exactly once when adjusting to $desired', async ({ desired, charge, discount, saleSubtotal }) => {
    const f = await fixture();
    await prisma.orderTicket.update({
      where: { id: f.order.id },
      data: {
        type: OrderTicketType.DELIVERY, subtotal: 40_000, deliveryFee: 5_000,
        deliveryPricingStatus: 'AUTO_PRICED', deliveryCalculationVersion: 'frozen-fixture-v1',
        deliveryPricingBreakdown: { source: 'isolated-test-fixture', frozenFee: 5_000 },
        deliveryRequiresManualQuote: false,
      },
    });
    await orders.replaceItems(f.order.id, adjustment(f, desired), f.actor);
    const stored = await adjustmentOrderSnapshot(prisma, f.order.id);
    expectMoney(stored, desired, charge, discount);
    expect(Number(stored.deliveryFee)).toBe(5_000);
    expect(stored.deliveryCalculationVersion).toBe('frozen-fixture-v1');
    expect(stored.deliveryPricingBreakdown).toEqual({ source: 'isolated-test-fixture', frozenFee: 5_000 });
    expectPrices(stored.items, f);
    const paid = await checkout(f, desired);
    expectMoney(paid.sale, saleSubtotal, charge, discount);
    expect(Number(paid.sale.deliveryFee)).toBe(5_000);
    expect(Number(paid.sale.total)).toBe(desired);
    expectPrices(paid.sale.items, f);
  });

  it.each(['admin', 'cashier', 'supervisor'])('allows an authenticated %s to explicitly adjust a total', async (role) => {
    const f = await fixture();
    const actor = role === 'admin' ? f.actor : await createGlobalAdjustmentActor(prisma, role);
    const response = await putItems(f.order.id, adjustment(f, 68_000), actor);
    expect(response.status).toBe(200);
    expectMoney(await adjustmentOrderSnapshot(prisma, f.order.id), 68_000, 33_000, 0);
  });

  it.each([68_000, null])('blocks waiter adjustment or clearing (%s), even on their own assigned table', async (desired) => {
    const f = await fixture();
    const waiter = await createGlobalAdjustmentActor(prisma, 'waiter');
    const table = await prisma.diningTable.create({ data: { label: 'Assigned adjustment fixture' } });
    await prisma.waiterTableAssignment.create({ data: { waiterId: waiter.sub, tableId: table.id } });
    await prisma.orderTicket.update({ where: { id: f.order.id }, data: {
      type: OrderTicketType.DINE_IN, tableId: table.id, assignedWaiterId: waiter.sub,
      ...(desired === null ? { subtotal: 68_000, manualCharge: 33_000 } : {}),
    } });
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const response = await putItems(f.order.id, adjustment(f, desired), waiter);
    expect(response.status).toBe(403);
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
  });

  it.each([undefined, 1, 99_999])('ignores waiter price %s on an existing customized historical line and preserves its exact server snapshot', async (providedPrice) => {
    const f = await fixture();
    const customizedItems = [{ ...f.items[0], unitPrice: 19_000 }, f.items[1]];
    await orders.replaceItems(f.order.id, { items: customizedItems }, f.actor);
    const customizedLine = await prisma.orderTicketItem.findFirstOrThrow({
      where: { orderTicketId: f.order.id, productId: f.products[0].id },
    });
    await prisma.orderTicketItem.update({ where: { id: customizedLine.id }, data: { totalPrice: 18_999.99 } });
    await prisma.orderTicket.update({ where: { id: f.order.id }, data: { subtotal: 33_999.99 } });
    const waiter = await assignFixtureToWaiter(f);
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const operations = await adjustmentOperationSnapshot(prisma);
    const overrides = await prisma.auditLog.findMany({
      where: { entityId: f.order.id, action: 'ORDER_ITEM_PRICE_OVERRIDDEN' }, orderBy: { id: 'asc' },
    });
    const response = await putItems(f.order.id, {
      items: [
        { productId: f.products[0].id, quantity: 1, unitPrice: providedPrice },
        { productId: f.products[1].id, quantity: 1, unitPrice: providedPrice },
      ], expectedRevision: before.revision,
    }, waiter);
    expect(response.status).toBe(200);
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
    expectMoney(response.body, 33_999.99, 0, 0);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
    expect(await prisma.auditLog.findMany({
      where: { entityId: f.order.id, action: 'ORDER_ITEM_PRICE_OVERRIDDEN' }, orderBy: { id: 'asc' },
    })).toEqual(overrides);
  });

  it('uses server-approved prices for existing waiter lines and catalog price only for a newly added product', async () => {
    const f = await fixture();
    await orders.replaceItems(f.order.id, { items: [{ ...f.items[0], unitPrice: 19_000 }] }, f.actor);
    const waiter = await assignFixtureToWaiter(f);
    await prisma.product.update({ where: { id: f.products[0].id }, data: { salePrice: 25_000 } });
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const operations = await adjustmentOperationSnapshot(prisma);
    await orders.replaceItems(f.order.id, {
      items: [
        { productId: f.products[0].id, quantity: 2, unitPrice: 1 },
        { productId: f.products[1].id, quantity: 1, unitPrice: 1 },
      ], expectedRevision: before.revision,
    }, waiter);
    const stored = await adjustmentOrderSnapshot(prisma, f.order.id);
    expectMoney(stored, 53_000, 0, 0);
    expect(stored.items.map((item) => ({
      productId: item.productId, quantity: Number(item.quantity),
      unitPrice: Number(item.unitPrice), totalPrice: Number(item.totalPrice),
    }))).toEqual(expect.arrayContaining([
      { productId: f.products[0].id, quantity: 2, unitPrice: 19_000, totalPrice: 38_000 },
      { productId: f.products[1].id, quantity: 1, unitPrice: 15_000, totalPrice: 15_000 },
    ]));
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
    const paid = await checkout(f, 53_000);
    expect(Number(paid.sale.total)).toBe(53_000);
    expect(paid.sale.items.map((item) => Number(item.unitPrice)).sort((a, b) => a - b)).toEqual([15_000, 19_000]);
  });

  it('preserves a historical server-line snapshot and the discrepant header subtotal on an unchanged waiter sync', async () => {
    const f = await historicalLineFixture();
    await prisma.orderTicket.update({ where: { id: f.order.id }, data: { subtotal: 34_999.98 } });
    const waiter = await assignFixtureToWaiter(f);
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const operations = await adjustmentOperationSnapshot(prisma);
    const clientMutationId = randomUUID();
    const synced = await orders.syncWaiterOrder({
      orderId: f.order.id, tableId: before.tableId!, expectedRevision: before.revision, clientMutationId,
      items: f.items.map((item) => ({ ...item, unitPrice: 1 })),
    }, waiter);
    expectMoney(synced, 34_999.98, 0, 0);
    const stored = await adjustmentOrderSnapshot(prisma, f.order.id);
    expectMoney(stored, 34_999.98, 0, 0);
    expect(stored.revision).toBe(before.revision + 1);
    expect(stored.items.map((item) => ({
      productId: item.productId, quantity: Number(item.quantity),
      unitPrice: Number(item.unitPrice), totalPrice: Number(item.totalPrice),
    }))).toEqual(expect.arrayContaining([
      { productId: f.products[0].id, quantity: 1, unitPrice: 20_000, totalPrice: 19_999.99 },
      { productId: f.products[1].id, quantity: 1, unitPrice: 15_000, totalPrice: 15_000 },
    ]));
    expect(stored.items).toHaveLength(2);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
    expect(await prisma.waiterOrderSyncReceipt.findUniqueOrThrow({ where: { clientMutationId } }))
      .toMatchObject({ orderTicketId: f.order.id, userId: waiter.sub });
  });

  it.each([
    { expectedRevision: undefined, adjustmentRequestId: 'missing-revision' },
    { expectedRevision: 0, adjustmentRequestId: undefined },
    { expectedRevision: 0, adjustmentRequestId: '   ' },
  ])('requires both a revision and a nonempty operation identity: %j', async (fields) => {
    const f = await fixture();
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const response = await putItems(f.order.id, { ...adjustment(f, 68_000), ...fields }, f.actor);
    expect(response.status).toBe(400);
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
  });

  it.each([-1, 68_000.001, 10_000_000_000])('rejects invalid desired total %s at the actual HTTP boundary', async (desired) => {
    const f = await fixture();
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const response = await putItems(f.order.id, adjustment(f, desired), f.actor);
    expect(response.status).toBe(400);
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
  });

  it.each([
    { field: 'unitPrice', patch: { unitPrice: 20_000.001 } },
    { field: 'quantity', patch: { quantity: 1.0001 } },
  ])('rejects overprecision $field before an adjusted save can round or mutate persisted items', async ({ patch }) => {
    const f = await fixture();
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const operations = await adjustmentOperationSnapshot(prisma);
    await expect(orders.replaceItems(f.order.id, {
      ...adjustment(f, 68_000), items: [{ ...f.items[0], ...patch }, f.items[1]],
    }, f.actor)).rejects.toMatchObject({ status: 400 });
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
    expect(await prisma.auditLog.count({ where: { entityId: f.order.id, action: 'UPDATE_ITEMS' } })).toBe(0);
  });

  it.each([OrderTicketStatus.PAID, OrderTicketStatus.CANCELLED])('rejects adjustment on a %s order without mutation', async (status) => {
    const f = await fixture();
    await prisma.orderTicket.update({ where: { id: f.order.id }, data: { status } });
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    await expect(orders.replaceItems(f.order.id, adjustment(f, 68_000), f.actor)).rejects.toMatchObject({ status: 400 });
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
  });

  it('rejects commercial changes to a canonical-checkout-bound order and preserves its financial snapshot', async () => {
    const f = await canonicalPosFixture();
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const operations = await adjustmentOperationSnapshot(prisma);
    await expect(orders.replaceItems(f.order.id, adjustment(f, 68_000), f.actor)).rejects.toMatchObject({
      status: 409, response: { code: 'CANONICAL_CHECKOUT_COMMERCIAL_CHANGE_BLOCKED' },
    });
    const response = await putItems(f.order.id, { items: f.items, expectedRevision: before.revision }, f.actor);
    expect(response.status).toBe(200);
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
    expect(await prisma.orderCheckout.findUniqueOrThrow({ where: { id: f.canonical.id } })).toEqual(f.canonical);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
    expect(await prisma.auditLog.count({ where: { entityId: f.order.id, action: 'UPDATE_ITEMS', result: 'NO_OP' } })).toBe(1);
  });

  it.each([null, ''])('accepts canonical POS nullable metadata echo %s without changing financial truth or its checkout binding', async (empty) => {
    const f = await canonicalPosFixture();
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const operations = await adjustmentOperationSnapshot(prisma);
    const response = await patchOrder(f.order.id, {
      customerName: empty, customerPhone: empty, deliveryReference: empty,
      tableId: empty, notes: empty, expectedRevision: before.revision,
    }, f.actor);
    expect(response.status).toBe(200);
    const stored = await adjustmentOrderSnapshot(prisma, f.order.id);
    expect(stored).toEqual({ ...before, revision: before.revision + 1, updatedAt: expect.any(Date) });
    expect(await prisma.orderCheckout.findUniqueOrThrow({ where: { id: f.canonical.id } })).toEqual(f.canonical);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
  });

  it.each([
    { label: 'same items', findByTable: false, unavailableProduct: false },
    { label: 'unavailable product', findByTable: false, unavailableProduct: true },
    { label: 'table lookup', findByTable: true, unavailableProduct: false },
  ])('blocks canonical waiter sync before building $label or changing fulfillment', async ({ findByTable, unavailableProduct }) => {
    const f = await canonicalPosFixture();
    const table = await prisma.diningTable.create({ data: { label: 'Canonical sync destination' } });
    if (findByTable) {
      await prisma.orderTicket.update({ where: { id: f.order.id }, data: { type: 'DINE_IN', tableId: table.id } });
      await prisma.orderCheckout.update({ where: { id: f.canonical.id }, data: { fulfillment: 'DINE_IN' } });
    }
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const canonical = await prisma.orderCheckout.findUniqueOrThrow({ where: { id: f.canonical.id } });
    const operations = await adjustmentOperationSnapshot(prisma);
    const tables = await prisma.diningTable.findMany({ orderBy: { id: 'asc' } });
    const clientMutationId = randomUUID();
    await expect(orders.syncWaiterOrder({
      orderId: findByTable ? undefined : f.order.id, tableId: table.id,
      items: unavailableProduct ? [{ productId: 'unavailable-fixture-product', quantity: 1 }] : f.items,
      clientMutationId, expectedRevision: before.revision,
    }, f.actor)).rejects.toMatchObject({
      status: 409, response: { code: 'CANONICAL_CHECKOUT_COMMERCIAL_CHANGE_BLOCKED' },
    });
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
    expect(await prisma.orderCheckout.findUniqueOrThrow({ where: { id: canonical.id } })).toEqual(canonical);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
    expect(await prisma.diningTable.findMany({ orderBy: { id: 'asc' } })).toEqual(tables);
    expect(await prisma.waiterOrderSyncReceipt.count({ where: { clientMutationId } })).toBe(0);
  });

  it.each([
    { status: 'FINANCIAL_REVIEW_REQUIRED' as const, total: 35_000 },
    { status: 'CANCELLED' as const, total: 35_000 },
    { status: 'EXPIRED' as const, total: 35_000 },
    { status: 'CONFIRMED' as const, total: 35_000.01 },
  ])('blocks checkout against canonical $status or total mismatch $total before cash, stock or sale effects', async ({ status, total }) => {
    const f = await canonicalPosFixture();
    await prisma.orderCheckout.update({ where: { id: f.canonical.id }, data: { status, total } });
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const canonical = await prisma.orderCheckout.findUniqueOrThrow({ where: { id: f.canonical.id } });
    const operations = await adjustmentOperationSnapshot(prisma);
    await expect(checkout(f, 35_000)).rejects.toMatchObject({
      status: 409, response: { code: 'CANONICAL_CHECKOUT_COMMERCIAL_CHANGE_BLOCKED' },
    });
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
    expect(await prisma.orderCheckout.findUniqueOrThrow({ where: { id: canonical.id } })).toEqual(canonical);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
  });

  it.each([68_000, null])('blocks explicit adjustment or clearing (%s) on a WhatsApp-bound commercial snapshot', async (desired) => {
    const f = await fixture();
    if (desired === null) {
      await prisma.orderTicket.update({ where: { id: f.order.id }, data: { subtotal: 68_000, manualCharge: 33_000 } });
    }
    const whatsapp = await prisma.whatsappDeliveryOrder.create({ data: {
      orderTicketId: f.order.id, itemsSnapshot: f.items, subtotal: 35_000, total: desired === null ? 68_000 : 35_000,
    } });
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    await expect(orders.replaceItems(f.order.id, adjustment(f, desired), f.actor)).rejects.toMatchObject({
      status: 409, response: { code: 'WHATSAPP_COMMERCIAL_SNAPSHOT_CHANGE_BLOCKED' },
    });
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
    expect(await prisma.whatsappDeliveryOrder.findUniqueOrThrow({ where: { id: whatsapp.id } })).toEqual(whatsapp);
  });

  it('replays an identical request without changing revision, items, audit or operations', async () => {
    const f = await fixture();
    const payload = adjustment(f, 68_000);
    await orders.replaceItems(f.order.id, payload, f.actor);
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const audits = await prisma.auditLog.findMany({ where: { entityId: f.order.id }, orderBy: { id: 'asc' } });
    const operations = await adjustmentOperationSnapshot(prisma);
    const replay = await orders.replaceItems(f.order.id, payload, f.actor);
    expectMoney(replay, 68_000, 33_000, 0);
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
    expect(await prisma.auditLog.findMany({ where: { entityId: f.order.id }, orderBy: { id: 'asc' } })).toEqual(audits);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
  });

  it.each(['total', 'items'])('rejects reuse of an adjustment identity with a different %s payload', async (change) => {
    const f = await fixture();
    const payload = adjustment(f, 68_000);
    await orders.replaceItems(f.order.id, payload, f.actor);
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const changed = change === 'total'
      ? { ...payload, desiredTotal: 60_000 }
      : { ...payload, items: [{ ...f.items[0], quantity: 2 }, f.items[1]] };
    await expect(orders.replaceItems(f.order.id, changed, f.actor)).rejects.toMatchObject({ status: 409 });
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
  });

  it('rejects a fresh operation identity using a stale revision', async () => {
    const f = await fixture();
    await orders.replaceItems(f.order.id, adjustment(f, 68_000), f.actor);
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    await expect(orders.replaceItems(f.order.id, adjustment(f, 60_000), f.actor)).rejects.toMatchObject({ status: 409 });
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
  });

  it('records an explicit unchanged-total request once and prevents that identity being repurposed', async () => {
    const f = await fixture();
    const payload = adjustment(f, 35_000);
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    await orders.replaceItems(f.order.id, payload, f.actor);
    await orders.replaceItems(f.order.id, payload, f.actor);
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
    expect(await prisma.auditLog.count({ where: { entityId: f.order.id, action: 'UPDATE_ITEMS', result: 'NO_OP' } })).toBe(1);
    await expect(orders.replaceItems(f.order.id, { ...payload, desiredTotal: 68_000 }, f.actor))
      .rejects.toMatchObject({ status: 409 });
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
  });

  it('keeps distinct maximum-length operation identities independent instead of truncating their suffixes', async () => {
    const f = await fixture();
    const first = { ...adjustment(f, 68_000), adjustmentRequestId: `${'x'.repeat(127)}a` };
    const raised = await putItems(f.order.id, first, f.actor);
    expect(raised.status).toBe(200);
    const second = {
      ...adjustment(f, 60_000, raised.body.revision as number),
      adjustmentRequestId: `${'x'.repeat(127)}b`,
    };
    const changed = await putItems(f.order.id, second, f.actor);
    expect(changed.status).toBe(200);
    expectMoney(await adjustmentOrderSnapshot(prisma, f.order.id), 60_000, 25_000, 0);
    const audits = await prisma.auditLog.findMany({ where: { entityId: f.order.id, action: 'UPDATE_ITEMS' } });
    expect(audits).toHaveLength(2);
    expect(new Set(audits.map((audit) => audit.idempotencyKey)).size).toBe(2);
  });

  it('allows exactly one concurrent different-key adjustment at the same revision', async () => {
    const f = await fixture();
    const payloads = [adjustment(f, 68_000), adjustment(f, 60_000)];
    const results = await Promise.allSettled(payloads.map((payload) => orders.replaceItems(f.order.id, payload, f.actor)));
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const loser = results.find((result) => result.status === 'rejected') as PromiseRejectedResult;
    expect(loser.reason).toMatchObject({ status: 409 });
    const winnerIndex = results.findIndex((result) => result.status === 'fulfilled');
    const stored = await adjustmentOrderSnapshot(prisma, f.order.id);
    expectMoney(stored, winnerIndex === 0 ? 68_000 : 60_000, winnerIndex === 0 ? 33_000 : 25_000, 0);
    expect(stored.revision).toBe(f.order.revision + 1);
    expectPrices(stored.items, f);
    expect(await prisma.auditLog.count({ where: { entityId: f.order.id, action: 'UPDATE_ITEMS', result: 'SUCCESS' } })).toBe(1);
    expect(await prisma.sale.count()).toBe(0);
    expect(await prisma.inventoryMovement.count()).toBe(0);
    expect(await prisma.cashMovement.count()).toBe(0);
  });

  it('coalesces concurrent identical operation identities into one persisted change and audit', async () => {
    const f = await fixture();
    const payload = adjustment(f, 68_000);
    const results = await Promise.all([
      orders.replaceItems(f.order.id, payload, f.actor), orders.replaceItems(f.order.id, payload, f.actor),
    ]);
    for (const result of results) expectMoney(result, 68_000, 33_000, 0);
    const stored = await adjustmentOrderSnapshot(prisma, f.order.id);
    expect(stored.revision).toBe(f.order.revision + 1);
    expect(await prisma.auditLog.count({ where: { entityId: f.order.id, action: 'UPDATE_ITEMS', result: 'SUCCESS' } })).toBe(1);
  });

  it('checks out an adjusted order only once under concurrent attempts', async () => {
    const f = await fixture();
    await orders.replaceItems(f.order.id, adjustment(f, 68_000), f.actor);
    const results = await Promise.allSettled([checkout(f, 68_000), checkout(f, 68_000)]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const loser = results.find((result) => result.status === 'rejected') as PromiseRejectedResult;
    expect(loser.reason).toMatchObject({ status: 400 });
    expect(await prisma.sale.count({ where: { orderTicketId: f.order.id } })).toBe(1);
    expect(await prisma.inventoryMovement.count()).toBe(2);
    expect(await prisma.cashMovement.count()).toBe(1);
    expect(await prisma.salePayment.count()).toBe(1);
    expect((await prisma.product.findMany()).map((product) => Number(product.currentStock))).toEqual([19, 19]);
  });

  it('accepts checkout expectedRevision over HTTP and rejects a stale revision even when the amount still matches', async () => {
    const f = await fixture();
    const adjusted = await orders.replaceItems(f.order.id, adjustment(f, 68_000), f.actor);
    await orders.update(f.order.id, { notes: 'Same amount, newer persisted order revision.' }, f.actor);
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const operations = await adjustmentOperationSnapshot(prisma);
    const token = await app.get(JwtService).signAsync({
      sub: f.actor.sub, sessionVersion: f.actor.sessionVersion, type: 'access',
    });
    const stale = await request(app.getHttpServer()).post(`/orders/${f.order.id}/checkout`)
      .set('Authorization', `Bearer ${token}`).send({
        expectedRevision: adjusted.revision,
        payments: [{ paymentMethodId: f.payment.id, amount: 68_000 }],
      });
    expect(stale.status).toBe(409);
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
    const accepted = await request(app.getHttpServer()).post(`/orders/${f.order.id}/checkout`)
      .set('Authorization', `Bearer ${token}`).send({
        expectedRevision: before.revision,
        payments: [{ paymentMethodId: f.payment.id, amount: 68_000 }],
      });
    expect(accepted.status).toBe(201);
    expect(accepted.body.order.status).toBe('PAID');
    expectMoney(accepted.body.sale, 68_000, 33_000, 0);
    expect(Number(accepted.body.sale.total)).toBe(68_000);
    expect(await prisma.sale.count()).toBe(1);
    expect(await prisma.salePayment.count()).toBe(1);
    expect(await prisma.cashMovement.count()).toBe(1);
    expect(await prisma.inventoryMovement.count()).toBe(2);
  });

  it('serializes adjustment against checkout so a stale payment cannot close a newer total', async () => {
    const f = await fixture();
    const raised = await orders.replaceItems(f.order.id, adjustment(f, 68_000), f.actor);
    const results = await Promise.allSettled([
      orders.replaceItems(f.order.id, adjustment(f, 60_000, raised.revision), f.actor),
      checkout(f, 68_000),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const stored = await adjustmentOrderSnapshot(prisma, f.order.id);
    if (results[0].status === 'fulfilled') {
      expect(stored.status).toBe(OrderTicketStatus.OPEN);
      expectMoney(stored, 60_000, 25_000, 0);
      expect(await prisma.sale.count()).toBe(0);
      expect(await prisma.inventoryMovement.count()).toBe(0);
      expect(await prisma.cashMovement.count()).toBe(0);
      expect((await prisma.product.findMany()).map((product) => Number(product.currentStock))).toEqual([20, 20]);
    } else {
      expect(stored.status).toBe(OrderTicketStatus.PAID);
      expectMoney(stored, 68_000, 33_000, 0);
      const sale = await prisma.sale.findUniqueOrThrow({ where: { orderTicketId: stored.id } });
      expect(Number(sale.total)).toBe(68_000);
      expect(Number(sale.manualCharge)).toBe(33_000);
      expect(await prisma.inventoryMovement.count()).toBe(2);
      expect(await prisma.cashMovement.count()).toBe(1);
      expect((await prisma.product.findMany()).map((product) => Number(product.currentStock))).toEqual([19, 19]);
    }
    expectPrices(stored.items, f);
  });

  it('records the before/after revision, amounts, actor and request identity transactionally', async () => {
    const f = await fixture();
    const payload = adjustment(f, 68_000);
    await orders.replaceItems(f.order.id, payload, f.actor);
    const audits = await prisma.auditLog.findMany({
      where: { entityId: f.order.id, action: 'UPDATE_ITEMS', result: 'SUCCESS' },
    });
    expect(audits).toHaveLength(1);
    const audit = audits[0]!;
    expect(audit.userId).toBe(f.actor.sub);
    expect(audit.actorId).toBe(f.actor.sub);
    expect(audit.idempotencyKey).toEqual(expect.stringMatching(/^order-adjustment:.+/));
    expect(audit.metadata).toMatchObject({ payloadHash: expect.stringMatching(/^[a-f0-9]{64}$/), revision: f.order.revision + 1 });
    expect(audit.before).toMatchObject({ revision: f.order.revision });
    expect(audit.after).toMatchObject({ revision: f.order.revision + 1 });
    expectMoney(audit.before as unknown as Parameters<typeof expectMoney>[0], 35_000, 0, 0);
    expectMoney(audit.after as unknown as Parameters<typeof expectMoney>[0], 68_000, 33_000, 0);
    expect(await prisma.auditLog.count({ where: { entityId: f.order.id, action: 'ORDER_ITEM_PRICE_OVERRIDDEN' } })).toBe(0);
  });

  it('rolls back order, items and revision if the persisted adjustment audit fails', async () => {
    const f = await fixture();
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const operations = await adjustmentOperationSnapshot(prisma);
    const payload = { ...adjustment(f, 68_000), items: [{ ...f.items[0], quantity: 2 }, f.items[1]] };
    await prisma.$executeRawUnsafe(`
      CREATE FUNCTION pos_adjustment_reject_audit() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'UPDATE_ITEMS' AND NEW.module = 'orders' THEN
          RAISE EXCEPTION 'POS_ADJUSTMENT_AUDIT_FAULT';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    try {
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER pos_adjustment_reject_audit_trigger BEFORE INSERT ON audit_logs
        FOR EACH ROW EXECUTE FUNCTION pos_adjustment_reject_audit()
      `);
      await expect(orders.replaceItems(f.order.id, payload, f.actor)).rejects.toThrow('POS_ADJUSTMENT_AUDIT_FAULT');
      expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
      expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
      expect(await prisma.auditLog.count({ where: { entityId: f.order.id, action: 'UPDATE_ITEMS' } })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS pos_adjustment_reject_audit_trigger ON audit_logs');
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS pos_adjustment_reject_audit()');
    }
    await orders.replaceItems(f.order.id, payload, f.actor);
    expectMoney(await adjustmentOrderSnapshot(prisma, f.order.id), 68_000, 13_000, 0);
  });

  it('keeps legacy saves without adjustment fields and their existing no-op revision semantics', async () => {
    const f = await fixture();
    const before = await adjustmentOrderSnapshot(prisma, f.order.id);
    const response = await putItems(f.order.id, { items: f.items }, f.actor);
    expect(response.status).toBe(200);
    expect(await adjustmentOrderSnapshot(prisma, f.order.id)).toEqual(before);
    await orders.replaceItems(f.order.id, { items: [{ ...f.items[0], quantity: 2 }, f.items[1]] }, f.actor);
    expectMoney(await adjustmentOrderSnapshot(prisma, f.order.id), 55_000, 0, 0);
    expect(Number((await checkout(f, 55_000)).sale.total)).toBe(55_000);
  });

  it.each([
    { prices: [20_000, 15_000] as [number, number], desired: 68_000, charge: 33_000, discount: 0 },
    { prices: [40_000, 28_000] as [number, number], desired: 60_000, charge: 0, discount: 8_000 },
  ])('retains the adjustment through paid-order reopen and a second checkout for $desired', async ({ prices, desired, charge, discount }) => {
    const f = await fixture(prices);
    await orders.replaceItems(f.order.id, adjustment(f, desired), f.actor);
    const paid = await checkout(f, desired);
    await orders.reopen(f.order.id, { reason: 'Isolated adjustment integration reopen' }, f.actor.sub, f.actor.permissions);
    const reopened = await adjustmentOrderSnapshot(prisma, f.order.id);
    expect(reopened.status).toBe(OrderTicketStatus.OPEN);
    expectMoney(reopened, desired, charge, discount);
    expectPrices(reopened.items, f, prices);
    expect((await prisma.product.findMany()).map((product) => Number(product.currentStock))).toEqual([20, 20]);
    expect(Number((await prisma.cashMovement.aggregate({ _sum: { amount: true } }))._sum.amount)).toBe(0);
    await orders.replaceItems(f.order.id, { items: f.items, expectedRevision: reopened.revision }, f.actor);
    const repaid = await checkout(f, desired);
    expect(Number(repaid.sale.total)).toBe(desired);
    expect(Number(repaid.sale.manualCharge)).toBe(charge);
    expect(Number(repaid.sale.discount)).toBe(discount);
    expectPrices(repaid.sale.items, f, prices);
    expect(await prisma.sale.count()).toBe(2);
    const historical = await prisma.sale.findUniqueOrThrow({ where: { id: paid.sale.id } });
    expect(historical.status).toBe('CANCELLED');
    expect(Number(historical.total)).toBe(desired);
    expect(Number(historical.manualCharge)).toBe(charge);
    expect(Number(historical.discount)).toBe(discount);
    expect(Number((await prisma.cashMovement.aggregate({ _sum: { amount: true } }))._sum.amount)).toBe(desired);
    expect((await prisma.product.findMany()).map((product) => Number(product.currentStock))).toEqual([19, 19]);
  });
});
