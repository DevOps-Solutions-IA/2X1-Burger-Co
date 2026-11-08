import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  adjustmentOperationSnapshot,
  adjustmentOrderSnapshot,
  createGlobalAdjustmentFixture,
  useGlobalAdjustmentTestDatabase,
} from '../../tests/helpers/global-adjustment.fixture';
import { closeTestApp, createTestApp } from '../../tests/helpers/test-app';
import { resetDatabase } from '../../tests/helpers/test-data';
import { SalesService } from '../sales/sales.service';
import { OrdersService } from './orders.service';

// This suite resets its dedicated PG fixture database. Run serially, only after coordination.
describe('Paid-order recovery financial safety (real PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let orders: OrdersService;
  let sales: SalesService;
  let databaseVerified = false;

  beforeAll(async () => {
    const expectedDatabase = useGlobalAdjustmentTestDatabase();
    const testApp = await createTestApp();
    app = testApp.app;
    prisma = testApp.prisma;
    orders = app.get(OrdersService);
    sales = app.get(SalesService);
    const [database] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    if (database?.name !== expectedDatabase) throw new Error('Disposable recovery database identity mismatch.');
    databaseVerified = true;
  });

  afterAll(async () => closeTestApp(app));
  beforeEach(async () => {
    if (!databaseVerified) throw new Error('Recovery database identity has not been verified.');
    await resetDatabase(prisma);
  });

  async function ordinaryPaid(prices: [number, number] = [20_000, 15_000], total = 68_000) {
    const f = await createGlobalAdjustmentFixture(prisma, prices);
    const created = await orders.create({ type: 'COUNTER', items: f.items }, f.actor);
    await orders.replaceItems(created.id, {
      items: f.items, desiredTotal: total, expectedRevision: created.revision,
      adjustmentRequestId: randomUUID(),
    }, f.actor);
    const paid = await orders.checkout(created.id, {
      payments: [{ paymentMethodId: f.payment.id, amount: total }],
    }, f.actor.sub, f.actor.permissions);
    return { ...f, order: await adjustmentOrderSnapshot(prisma, created.id), paidSaleId: paid.sale.id, total };
  }

  async function standalonePaid() {
    const f = await createGlobalAdjustmentFixture(prisma);
    const sale = await sales.create({
      channel: 'MOSTRADOR', baseSubtotal: 68_000, items: f.items,
      payments: [{ paymentMethodId: f.payment.id, amount: 35_000 }],
    }, f.actor.sub, 'admin', f.actor.permissions);
    return { ...f, sale };
  }

  async function convertedPaid() {
    const f = await standalonePaid();
    const converted = await sales.convertToOrder(f.sale.id, {
      type: 'COUNTER', reason: 'Recovery fixture conversion before final checkout',
    }, f.actor.sub, f.actor.permissions);
    const editedItems = [{ ...f.items[0], quantity: 2 }, f.items[1]];
    await orders.replaceItems(converted.orderTicket.id, {
      items: editedItems, desiredTotal: 68_000, expectedRevision: converted.orderTicket.revision,
      adjustmentRequestId: randomUUID(),
    }, f.actor);
    const paid = await orders.checkout(converted.orderTicket.id, {
      payments: [{ paymentMethodId: f.payment.id, amount: 68_000 }],
    }, f.actor.sub, f.actor.permissions);
    return { ...f, order: await adjustmentOrderSnapshot(prisma, converted.orderTicket.id),
      paidSaleId: paid.sale.id, total: 68_000, sourceSaleId: f.sale.id };
  }

  type PaidFixture = Awaited<ReturnType<typeof ordinaryPaid>>;

  async function snapshot() {
    return {
      operations: await adjustmentOperationSnapshot(prisma),
      orders: await prisma.orderTicket.findMany({
        orderBy: { id: 'asc' }, include: { items: { orderBy: { id: 'asc' } } },
      }),
      conversions: await prisma.saleConversion.findMany({ orderBy: { id: 'asc' } }),
      checkouts: await prisma.orderCheckout.findMany({
        orderBy: { id: 'asc' }, include: { paymentIntents: { orderBy: { id: 'asc' } } },
      }),
      whatsappOrders: await prisma.whatsappDeliveryOrder.findMany({ orderBy: { id: 'asc' } }),
      successfulRecoveries: await prisma.auditLog.findMany({
        where: { action: { in: ['REOPEN', 'REOPEN_CONVERTED_ORDER', 'CONVERT_TO_ORDER'] }, result: 'SUCCESS' },
        orderBy: { id: 'asc' },
      }),
    };
  }

  async function expectReversal(f: PaidFixture, before: Awaited<ReturnType<typeof snapshot>>) {
    const after = await snapshot();
    expect(after.operations.movements).toHaveLength(before.operations.movements.length + 2);
    expect(after.operations.cashMovements).toHaveLength(before.operations.cashMovements.length + 1);
    expect(after.operations.payments).toEqual(before.operations.payments);
    expect(after.operations.sales).toHaveLength(before.operations.sales.length);
    for (const product of f.products) {
      const stored = await prisma.product.findUniqueOrThrow({ where: { id: product.id } });
      expect(Number(stored.currentStock)).toBe(20);
      expect(Number(stored.salePrice)).toBe(Number(product.salePrice));
    }
    const adjustments = await prisma.cashMovement.findMany({ where: {
      type: 'ADJUSTMENT', amount: -f.total,
      referenceType: { in: ['order_reopen', 'sale_reopen'] },
    } });
    expect(adjustments).toHaveLength(1);
    expect(Number((await prisma.cashMovement.aggregate({ _sum: { amount: true } }))._sum.amount)).toBe(0);
    expect(await prisma.sale.findUniqueOrThrow({ where: { id: f.paidSaleId } })).toMatchObject({
      status: 'CANCELLED', orderTicketId: null,
    });
    expect(after.successfulRecoveries).toHaveLength(before.successfulRecoveries.length + 1);
  }

  it.each([
    { prices: [20_000, 15_000] as [number, number], total: 68_000, manualCharge: 33_000, discount: 0 },
    { prices: [40_000, 28_000] as [number, number], total: 60_000, manualCharge: 0, discount: 8_000 },
  ])('ordinary paid reopen preserves prices and adjustment $manualCharge/$discount and can checkout again', async ({ prices, total, manualCharge, discount }) => {
    const f = await ordinaryPaid(prices, total);
    const before = await snapshot();
    const result = await orders.reopen(f.order.id, {
      reason: '  Reopen premature ordinary checkout safely  ',
    }, f.actor.sub, f.actor.permissions);
    expect(result.success).toBe(true);
    expect(result.orderTicket.id).toBe(f.order.id);
    const reopened = await adjustmentOrderSnapshot(prisma, f.order.id);
    expect(reopened.status).toBe('OPEN');
    expect(reopened.paidAt).toBeNull();
    expect(reopened.revision).toBe(f.order.revision + 1);
    expect(reopened.items).toEqual(f.order.items);
    expect([Number(reopened.subtotal), Number(reopened.manualCharge), Number(reopened.discount)])
      .toEqual([total, manualCharge, discount]);
    await expectReversal(f, before);
    const afterReopen = await snapshot();
    await expect(orders.reopen(f.order.id, {
      reason: 'Replay must not repeat an ordinary reversal',
    }, f.actor.sub, f.actor.permissions)).rejects.toMatchObject({ status: 400 });
    expect(await snapshot()).toEqual(afterReopen);
    const repaid = await orders.checkout(f.order.id, {
      payments: [{ paymentMethodId: f.payment.id, amount: total }],
    }, f.actor.sub, f.actor.permissions);
    expect([Number(repaid.sale.total), Number(repaid.sale.manualCharge), Number(repaid.sale.discount)])
      .toEqual([total, manualCharge, discount]);
    expect(Number((await prisma.cashMovement.aggregate({ _sum: { amount: true } }))._sum.amount)).toBe(total);
    expect((await prisma.product.findMany()).map((product) => Number(product.currentStock))).toEqual([19, 19]);
  });

  it('ordinary stale expectedSaleId from prior paid cycle rejects without any mutation', async () => {
    const f = await ordinaryPaid();
    const requestForS1 = {
      reason: 'Recover only the first ordinary payment cycle',
      expectedSaleId: f.paidSaleId,
    };
    await orders.reopen(f.order.id, requestForS1, f.actor.sub, f.actor.permissions);
    const repaid = await orders.checkout(f.order.id, {
      payments: [{ paymentMethodId: f.payment.id, amount: 68_000 }],
    }, f.actor.sub, f.actor.permissions);
    expect(repaid.sale.id).not.toBe(f.paidSaleId);
    expect(repaid.order.status).toBe('PAID');
    expect(repaid.sale.orderTicketId).toBe(f.order.id);
    expect(Number(repaid.sale.total)).toBe(68_000);
    const before = await snapshot();

    const outcome = await orders.reopen(f.order.id, requestForS1, f.actor.sub, f.actor.permissions)
      .then(() => ({ status: 'fulfilled' }), (error: { status?: number }) => ({
        status: 'rejected', httpStatus: error.status,
      }));

    expect(outcome).toEqual({ status: 'rejected', httpStatus: 409 });
    expect(await snapshot()).toEqual(before);
    expect(await prisma.sale.findUniqueOrThrow({ where: { id: repaid.sale.id } })).toMatchObject({
      status: 'PAID', orderTicketId: f.order.id,
    });
  });

  it('converted stale expectedSaleId from prior paid cycle rejects without any mutation', async () => {
    const f = await convertedPaid();
    const requestForS1 = {
      reason: 'Restore only the first converted final payment cycle',
      expectedSaleId: f.paidSaleId,
    };
    await sales.reopenConvertedOrder(f.sourceSaleId, requestForS1, f.actor.sub, f.actor.permissions);
    const repaid = await orders.checkout(f.order.id, {
      payments: [{ paymentMethodId: f.payment.id, amount: 35_000 }],
    }, f.actor.sub, f.actor.permissions);
    expect(repaid.sale.id).not.toBe(f.paidSaleId);
    expect(repaid.order.status).toBe('PAID');
    expect(repaid.sale.orderTicketId).toBe(f.order.id);
    expect(Number(repaid.sale.total)).toBe(35_000);
    const before = await snapshot();

    const outcome = await sales.reopenConvertedOrder(f.sourceSaleId, requestForS1, f.actor.sub, f.actor.permissions)
      .then(() => ({ status: 'fulfilled' }), (error: { status?: number }) => ({
        status: 'rejected', httpStatus: error.status,
      }));

    expect(outcome).toEqual({ status: 'rejected', httpStatus: 409 });
    expect(await snapshot()).toEqual(before);
    expect(await prisma.sale.findUniqueOrThrow({ where: { id: repaid.sale.id } })).toMatchObject({
      status: 'PAID', orderTicketId: f.order.id,
    });
  });

  type RecoveryRoute = 'ordinary' | 'converted';
  type RecoveryRequest = Parameters<OrdersService['reopen']>[1];

  function reopenVia(route: RecoveryRoute, f: Awaited<ReturnType<typeof convertedPaid>>, dto: RecoveryRequest) {
    return route === 'ordinary'
      ? orders.reopen(f.order.id, dto, f.actor.sub, f.actor.permissions)
      : sales.reopenConvertedOrder(f.sourceSaleId, dto, f.actor.sub, f.actor.permissions);
  }

  async function expectIdentityRejection(action: () => Promise<unknown>, code?: string) {
    const before = await snapshot();
    const outcome = await action().then(() => ({ status: 'fulfilled' }),
      (error: { status?: number; response?: { code?: string } }) => ({
        status: 'rejected', httpStatus: error.status, code: error.response?.code,
      }));
    expect(outcome).toMatchObject({ status: 'rejected', httpStatus: 409, ...(code ? { code } : {}) });
    expect(await snapshot()).toEqual(before);
  }

  it.each([
    { route: 'ordinary' as const, expectedSaleId: null },
    { route: 'ordinary' as const, expectedSaleId: '' },
    { route: 'ordinary' as const, expectedSaleId: '   ' },
    { route: 'converted' as const, expectedSaleId: null },
    { route: 'converted' as const, expectedSaleId: '' },
    { route: 'converted' as const, expectedSaleId: '   ' },
  ])('recovery cycle binding rejects explicit $expectedSaleId identity on first $route recovery', async ({ route, expectedSaleId }) => {
    const f = await convertedPaid();
    // Exercise malformed runtime input at the service boundary, including null accepted by IsOptional.
    const dto = { reason: 'Present identity must exactly match the current sale', expectedSaleId } as RecoveryRequest;
    await expectIdentityRejection(() => reopenVia(route, f, dto));
  });

  it('recovery cycle binding requires missing identity after prior ordinary recovery without conversion history', async () => {
    const f = await ordinaryPaid();
    await orders.reopen(f.order.id, { reason: 'First legacy ordinary recovery remains supported' }, f.actor.sub, f.actor.permissions);
    expect(await prisma.auditLog.count({ where: {
      action: 'REOPEN', entity: 'order_ticket', entityId: f.order.id, result: 'SUCCESS',
    } })).toBe(1);
    const repaid = await orders.checkout(f.order.id, {
      payments: [{ paymentMethodId: f.payment.id, amount: 68_000 }],
    }, f.actor.sub, f.actor.permissions);
    expect(repaid.sale.id).not.toBe(f.paidSaleId);
    await expectIdentityRejection(() => orders.reopen(f.order.id, {
      reason: 'Missing identity cannot recover a later ordinary cycle',
    }, f.actor.sub, f.actor.permissions), 'EXPECTED_SALE_ID_REQUIRED');
  });

  it.each([
    { first: 'ordinary' as const, second: 'ordinary' as const },
    { first: 'ordinary' as const, second: 'converted' as const },
    { first: 'converted' as const, second: 'ordinary' as const },
    { first: 'converted' as const, second: 'converted' as const },
  ])('recovery cycle binding requires missing identity after $first -> $second history', async ({ first, second }) => {
    const f = await convertedPaid();
    await reopenVia(first, f, { reason: 'First legacy recovery establishes durable atomic history' });
    const history = await prisma.auditLog.count({ where: first === 'ordinary' ? {
      action: 'REOPEN', entity: 'order_ticket', entityId: f.order.id, result: 'SUCCESS',
    } : {
      action: 'REOPEN_CONVERTED_ORDER', module: 'sales', entityId: f.sourceSaleId,
      newValues: { path: ['orderTicketId'], equals: f.order.id }, result: 'SUCCESS',
    } });
    expect(history).toBe(1);
    const repaid = await orders.checkout(f.order.id, {
      payments: [{ paymentMethodId: f.payment.id, amount: first === 'ordinary' ? 68_000 : 35_000 }],
    }, f.actor.sub, f.actor.permissions);
    expect(repaid.sale.id).not.toBe(f.paidSaleId);
    await expectIdentityRejection(() => reopenVia(second, f, {
      reason: 'Prior recovery through either endpoint requires explicit identity',
    }), 'EXPECTED_SALE_ID_REQUIRED');
  });

  it.each([
    { first: 'ordinary' as const, second: 'converted' as const },
    { first: 'converted' as const, second: 'ordinary' as const },
  ])('recovery cycle binding permits matching S2 identity after $first -> $second history', async ({ first, second }) => {
    const f = await convertedPaid();
    await reopenVia(first, f, { reason: 'Establish a first supervised legacy recovery cycle' });
    const repaid = await orders.checkout(f.order.id, {
      payments: [{ paymentMethodId: f.payment.id, amount: first === 'ordinary' ? 68_000 : 35_000 }],
    }, f.actor.sub, f.actor.permissions);
    expect(repaid.sale.id).not.toBe(f.paidSaleId);
    const before = await snapshot();
    const beforeOrder = await adjustmentOrderSnapshot(prisma, f.order.id);
    const result = await reopenVia(second, f, {
      reason: 'Explicit current sale authorizes a new supervised recovery', expectedSaleId: repaid.sale.id,
    });
    expect(result.success).toBe(true);
    expect(result.orderTicket.id).toBe(f.order.id);
    const after = await snapshot();
    expect(after.operations.payments).toEqual(before.operations.payments);
    expect(after.operations.sales).toHaveLength(before.operations.sales.length);
    expect(after.operations.movements).toHaveLength(before.operations.movements.length + 2);
    expect(after.operations.cashMovements).toHaveLength(before.operations.cashMovements.length + 1);
    expect(after.successfulRecoveries).toHaveLength(before.successfulRecoveries.length + 1);
    const reopened = await adjustmentOrderSnapshot(prisma, f.order.id);
    expect(reopened.status).toBe('OPEN');
    expect(reopened.revision).toBe(beforeOrder.revision + 1);
    expect(Number(reopened.subtotal)).toBe(35_000);
    expect(await prisma.sale.findUniqueOrThrow({ where: { id: repaid.sale.id } })).toMatchObject({
      status: 'CANCELLED', orderTicketId: null,
    });
    expect(after.operations.products.map((product) => Number(product.currentStock))).toEqual([20, 20]);
    expect(Number((await prisma.cashMovement.aggregate({ _sum: { amount: true } }))._sum.amount)).toBe(0);
  });

  const financialCases = [
    { name: 'canonical UNKNOWN_RESULT intent behind a newer failed attempt', kind: 'unknown', code: 'FINANCIAL_REVIEW_REQUIRED' },
    { name: 'canonical FINANCIAL_REVIEW_REQUIRED intent', kind: 'intent-review', code: 'FINANCIAL_REVIEW_REQUIRED' },
    { name: 'canonical checkout FINANCIAL_REVIEW_REQUIRED', kind: 'checkout-review', code: 'FINANCIAL_REVIEW_REQUIRED' },
    { name: 'canonical SUCCEEDED binding', kind: 'canonical-paid', code: 'CANONICAL_PAYMENT_RECOVERY_REQUIRES_REVIEW' },
    { name: 'WhatsApp MANUAL_REVIEW', kind: 'whatsapp-review', code: 'FINANCIAL_REVIEW_REQUIRED' },
    { name: 'legacy WhatsApp provider UNKNOWN_RESULT', kind: 'whatsapp-unknown', code: 'PROVIDER_PAYMENT_RECOVERY_REQUIRES_REVIEW' },
    { name: 'legacy WhatsApp external provider without provider ID', kind: 'whatsapp-provider', code: 'PROVIDER_PAYMENT_RECOVERY_REQUIRES_REVIEW' },
    { name: 'legacy WhatsApp provider ID without provider name', kind: 'whatsapp-provider-id', code: 'PROVIDER_PAYMENT_RECOVERY_REQUIRES_REVIEW' },
  ] as const;

  async function attachEvidence(f: PaidFixture, kind: typeof financialCases[number]['kind']) {
    if (kind.startsWith('whatsapp-')) {
      // UNKNOWN_RESULT is a providerStatus string, not a value of the WhatsApp paymentStatus enum.
      await prisma.whatsappDeliveryOrder.create({ data: {
        orderTicketId: f.order.id, itemsSnapshot: f.items, subtotal: f.total, total: f.total,
        paymentStatus: kind === 'whatsapp-review' ? 'MANUAL_REVIEW'
          : kind === 'whatsapp-unknown' ? 'PENDING_ONLINE_PAYMENT' : 'PAID',
        providerStatus: kind === 'whatsapp-unknown' ? 'UNKNOWN_RESULT' : null,
        onlinePaymentProvider: ['whatsapp-unknown', 'whatsapp-provider'].includes(kind) ? 'BOLD' : null,
        providerPaymentId: kind === 'whatsapp-provider-id' ? `fixture-${randomUUID()}` : null,
      } });
      return;
    }
    await prisma.orderCheckout.create({ data: {
      source: 'POS', sourceReference: f.order.id, idempotencyKey: randomUUID(),
      orderTicketId: f.order.id, itemsSnapshot: f.items, subtotal: f.total, total: f.total,
      fulfillment: 'COUNTER', paymentPreference: 'ONLINE',
      status: kind === 'checkout-review' ? 'FINANCIAL_REVIEW_REQUIRED' : 'PAYMENT_VERIFIED',
      paymentIntents: { create: kind === 'checkout-review' ? [] : [{
        attemptNumber: 1, idempotencyKey: randomUUID(), provider: 'BOLD', amount: f.total,
        status: kind === 'unknown' ? 'UNKNOWN_RESULT'
          : kind === 'intent-review' ? 'FINANCIAL_REVIEW_REQUIRED' : 'SUCCEEDED',
      }, ...(kind === 'unknown' ? [{
        attemptNumber: 2, idempotencyKey: randomUUID(), provider: 'BOLD' as const,
        amount: f.total, status: 'FAILED' as const,
      }] : [])] },
    } });
  }

  describe.each(['ordinary', 'converted'] as const)('%s financial authority', (route) => {
    it.each(financialCases)('blocks $name without stock, cash, payment or commercial changes', async ({ kind, code }) => {
      const f = route === 'ordinary' ? await ordinaryPaid() : await convertedPaid();
      await attachEvidence(f, kind);
      const before = await snapshot();
      const attempt = route === 'ordinary'
        ? orders.reopen(f.order.id, { reason: 'Financial review must precede any reversal' }, f.actor.sub, f.actor.permissions)
        : sales.reopenConvertedOrder((f as Awaited<ReturnType<typeof convertedPaid>>).sourceSaleId,
          { reason: 'Financial review must precede any restoration' }, f.actor.sub, f.actor.permissions);
      await expect(attempt).rejects.toMatchObject({ status: 409, response: { code } });
      expect(await snapshot()).toEqual(before);
    });
  });

  it('converted recovery restores original quantities and legacy total, and replay reverses nothing', async () => {
    const f = await convertedPaid();
    expect(Number(f.order.manualCharge)).toBe(13_000);
    const sourceBefore = await prisma.sale.findUniqueOrThrow({ where: { id: f.sourceSaleId } });
    const before = await snapshot();
    await sales.reopenConvertedOrder(f.sourceSaleId, {
      reason: 'Restore the original sale rather than the edited final bill',
    }, f.actor.sub, f.actor.permissions);
    const restored = await adjustmentOrderSnapshot(prisma, f.order.id);
    expect(restored.status).toBe('OPEN');
    expect(restored.revision).toBe(f.order.revision + 1);
    expect([Number(restored.subtotal), Number(restored.manualCharge), Number(restored.discount)]).toEqual([35_000, 0, 0]);
    expect(restored.items.map((item) => ({ productId: item.productId, quantity: Number(item.quantity),
      unitPrice: Number(item.unitPrice), totalPrice: Number(item.totalPrice) })))
      .toEqual(expect.arrayContaining(f.items.map((item) => ({ ...item, totalPrice: item.unitPrice }))));
    expect(restored.items).toHaveLength(2);
    expect(await prisma.sale.findUniqueOrThrow({ where: { id: f.sourceSaleId } })).toEqual(sourceBefore);
    await expectReversal(f, before);
    const after = await snapshot();
    await expect(sales.reopenConvertedOrder(f.sourceSaleId, {
      reason: 'Repeated restoration cannot refund the same payment again',
    }, f.actor.sub, f.actor.permissions)).rejects.toMatchObject({ status: 400 });
    expect(await snapshot()).toEqual(after);
  });

  it('ordinary reopen of a converted final receipt preserves the edited bill instead of restoring its source', async () => {
    const f = await convertedPaid();
    const before = await snapshot();
    await orders.reopen(f.order.id, { reason: 'Preserve the current converted final receipt' }, f.actor.sub, f.actor.permissions);
    const reopened = await adjustmentOrderSnapshot(prisma, f.order.id);
    expect(reopened.items).toEqual(f.order.items);
    expect([Number(reopened.subtotal), Number(reopened.manualCharge), Number(reopened.discount)]).toEqual([68_000, 13_000, 0]);
    await expectReversal(f, before);
  });

  async function competeOnRow(table: 'sales' | 'order_tickets', id: string, actions: Array<() => Promise<unknown>>) {
    let release!: () => void;
    let acquired!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    const locked = new Promise<void>((resolve) => { acquired = resolve; });
    const holder = prisma.$transaction(async (tx) => {
      if (table === 'sales') await tx.$queryRaw`SELECT id FROM sales WHERE id = ${id} FOR UPDATE`;
      else await tx.$queryRaw`SELECT id FROM order_tickets WHERE id = ${id} FOR UPDATE`;
      acquired();
      await released;
    }, { timeout: 10_000 });
    await Promise.race([locked, holder]);
    const attempts = Promise.allSettled(actions.map((action) => action()));
    let queued = 0;
    try {
      const deadline = Date.now() + 2_000;
      do {
        const [row] = await prisma.$queryRaw<Array<{ count: bigint }>>`
          SELECT count(*) AS count FROM pg_stat_activity
          WHERE datname = current_database() AND pid <> pg_backend_pid()
            AND wait_event_type = 'Lock' AND query ILIKE '%FOR UPDATE%'
            AND query ILIKE ${`%${table}%`}
        `;
        queued = Number(row?.count ?? 0);
        if (queued >= 2) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      } while (Date.now() < deadline);
    } finally {
      release();
      await Promise.allSettled([holder, attempts]);
    }
    await holder;
    const results = await attempts;
    expect(queued).toBe(2);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    expect(rejected).toHaveLength(1);
    // A normal domain rejection, never a leaked unique violation/deadlock or partial reversal.
    expect(rejected[0]!.reason).toMatchObject({ status: 400 });
  }

  it('concurrent converted restorations serialize before reversing the final sale exactly once', async () => {
    const f = await convertedPaid();
    const before = await snapshot();
    const restore = () => sales.reopenConvertedOrder(f.sourceSaleId, {
      reason: 'Concurrent converted recovery must reverse once',
    }, f.actor.sub, f.actor.permissions);
    await competeOnRow('order_tickets', f.order.id, [restore, restore]);
    const restored = await adjustmentOrderSnapshot(prisma, f.order.id);
    expect(restored.status).toBe('OPEN');
    expect(restored.revision).toBe(f.order.revision + 1);
    expect(Number(restored.subtotal)).toBe(35_000);
    await expectReversal(f, before);
  });

  it('concurrent direct-sale conversions lock the sale before reading and create one order and one reversal', async () => {
    const f = await standalonePaid();
    const before = await snapshot();
    const convert = () => sales.convertToOrder(f.sale.id, {
      type: 'COUNTER', reason: 'Concurrent legacy conversion must reverse once',
    }, f.actor.sub, f.actor.permissions);
    await competeOnRow('sales', f.sale.id, [convert, convert]);
    const after = await snapshot();
    expect(after.orders).toHaveLength(1);
    expect(after.conversions).toHaveLength(1);
    expect(after.conversions[0]).toMatchObject({ saleId: f.sale.id, orderTicketId: after.orders[0]!.id });
    expect(after.orders[0]!.status).toBe('OPEN');
    expect(Number(after.orders[0]!.subtotal)).toBe(35_000);
    expect(after.operations.movements).toHaveLength(before.operations.movements.length + 2);
    expect(after.operations.cashMovements).toHaveLength(before.operations.cashMovements.length + 1);
    expect(after.operations.payments).toEqual(before.operations.payments);
    expect(after.operations.sales).toHaveLength(1);
    expect(after.operations.sales[0]!.status).toBe('CANCELLED');
    expect(after.operations.products.map((product) => Number(product.currentStock))).toEqual([20, 20]);
    expect(Number((await prisma.cashMovement.aggregate({ _sum: { amount: true } }))._sum.amount)).toBe(0);
    expect(after.successfulRecoveries).toHaveLength(before.successfulRecoveries.length + 1);
    await expect(convert()).rejects.toMatchObject({ status: 400 });
    expect(await snapshot()).toEqual(after);
  });

  it.each(['ordinary', 'converted', 'convert'] as const)('%s rejects an eight-space reason without any reversal', async (route) => {
    if (route === 'convert') {
      const f = await standalonePaid();
      const before = await snapshot();
      await expect(sales.convertToOrder(f.sale.id, { type: 'COUNTER', reason: '        ' },
        f.actor.sub, f.actor.permissions)).rejects.toMatchObject({ status: 400 });
      expect(await snapshot()).toEqual(before);
      return;
    }
    const f = route === 'ordinary' ? await ordinaryPaid() : await convertedPaid();
    const before = await snapshot();
    const attempt = route === 'ordinary'
      ? orders.reopen(f.order.id, { reason: '        ' }, f.actor.sub, f.actor.permissions)
      : sales.reopenConvertedOrder((f as Awaited<ReturnType<typeof convertedPaid>>).sourceSaleId,
        { reason: '        ' }, f.actor.sub, f.actor.permissions);
    await expect(attempt).rejects.toMatchObject({ status: 400 });
    expect(await snapshot()).toEqual(before);
  });
});
