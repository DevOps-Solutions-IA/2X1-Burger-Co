import type { INestApplication } from '@nestjs/common';
import { HttpException } from '@nestjs/common';
import { SaleStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { closeTestApp, createTestApp } from '../../tests/helpers/test-app';
import { resetDatabase } from '../../tests/helpers/test-data';
import {
  adjustmentOperationSnapshot,
  adjustmentOrderSnapshot,
  createGlobalAdjustmentFixture,
  useGlobalAdjustmentTestDatabase,
} from '../../tests/helpers/global-adjustment.fixture';
import { OrdersService } from '../orders/orders.service';
import { SalesService } from './sales.service';

describe('Sales legacy discount compatibility (real PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let sales: SalesService;
  let orders: OrdersService;

  beforeAll(async () => {
    const databaseName = useGlobalAdjustmentTestDatabase();
    const testApp = await createTestApp();
    app = testApp.app;
    prisma = testApp.prisma;
    sales = app.get(SalesService);
    orders = app.get(OrdersService);
    const [database] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    if (database?.name !== databaseName) throw new Error('Disposable test database identity mismatch.');
  });

  afterAll(async () => closeTestApp(app));
  beforeEach(async () => resetDatabase(prisma));

  async function legacySale() {
    const f = await createGlobalAdjustmentFixture(prisma);
    const sale = await sales.create({
      baseSubtotal: 68_000, channel: 'MOSTRADOR', items: f.items,
      payments: [{ paymentMethodId: f.payment.id, amount: 35_000 }],
    }, f.actor.sub, 'admin', f.actor.permissions);
    return { ...f, sale };
  }

  it('retains direct-sale baseSubtotal semantics instead of applying a descriptive discount twice', async () => {
    const f = await legacySale();
    const stored = await sales.findOne(f.sale.id, f.actor.permissions);
    expect(Number(stored.subtotal)).toBe(68_000);
    expect(Number(stored.discount)).toBe(33_000);
    expect(Number(stored.manualCharge)).toBe(0);
    expect(Number(stored.total)).toBe(35_000);
    expect(stored.items.map((item) => Number(item.unitPrice)).sort((a, b) => a - b)).toEqual([15_000, 20_000]);
    expect(stored.items.map((item) => Number(item.totalPrice)).sort((a, b) => a - b)).toEqual([15_000, 20_000]);
    expect(Number(stored.payments[0]!.amount)).toBe(35_000);
    const cash = await prisma.cashMovement.findMany({ where: { referenceId: stored.id } });
    expect(cash).toHaveLength(1);
    expect(Number(cash[0]!.amount)).toBe(35_000);
    expect((await prisma.product.findMany()).map((product) => Number(product.currentStock))).toEqual([19, 19]);
  });

  it('keeps unadjusted direct sales at their item total with zero adjustment defaults', async () => {
    const f = await createGlobalAdjustmentFixture(prisma);
    const sale = await sales.create({
      channel: 'MOSTRADOR', items: f.items,
      payments: [{ paymentMethodId: f.payment.id, amount: 35_000 }],
    }, f.actor.sub, 'admin', f.actor.permissions);
    expect(Number(sale.subtotal)).toBe(35_000);
    expect(Number(sale.total)).toBe(35_000);
    expect(Number(sale.manualCharge)).toBe(0);
    expect(Number(sale.discount)).toBe(0);
  });

  it('adds mixed cent payments as decimal money rather than rejecting 0.10 + 0.20 for float drift', async () => {
    const f = await createGlobalAdjustmentFixture(prisma, [0.10, 0.20]);
    const nequi = await prisma.paymentMethod.create({ data: { name: 'Fixture noncash', code: 'nequi' } });
    const created = await sales.create({
      channel: 'MOSTRADOR', items: f.items,
      payments: [
        { paymentMethodId: f.payment.id, amount: 0.10 },
        { paymentMethodId: nequi.id, amount: 0.20 },
      ],
    }, f.actor.sub, 'admin', f.actor.permissions);
    const sale = await sales.findOne(created.id, f.actor.permissions);
    expect(Number(sale.subtotal)).toBe(0.30);
    expect(Number(sale.total)).toBe(0.30);
    expect(Number(sale.manualCharge)).toBe(0);
    expect(Number(sale.discount)).toBe(0);
    expect(sale.payments.map((payment) => Number(payment.amount)).sort((a, b) => a - b)).toEqual([0.10, 0.20]);
    const cash = await prisma.cashMovement.aggregate({ where: { referenceId: sale.id }, _sum: { amount: true } });
    expect(Number(cash._sum.amount)).toBe(0.30);
    expect(await prisma.cashMovement.count({ where: { referenceId: sale.id } })).toBe(2);
    expect((await prisma.product.findMany()).map((product) => Number(product.currentStock))).toEqual([19, 19]);
  });

  it('rejects two half-cent payments instead of persisting 0.02 in payments against a 0.01 sale', async () => {
    const f = await createGlobalAdjustmentFixture(prisma, [0.01, 0]);
    const nequi = await prisma.paymentMethod.create({ data: { name: 'Fixture noncash', code: 'nequi' } });
    const before = await adjustmentOperationSnapshot(prisma);
    await expect(sales.create({
      channel: 'MOSTRADOR', items: f.items,
      payments: [
        { paymentMethodId: f.payment.id, amount: 0.005 },
        { paymentMethodId: nequi.id, amount: 0.005 },
      ],
    }, f.actor.sub, 'admin', f.actor.permissions)).rejects.toMatchObject({ status: 400 });
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(before);
  });

  it.each([
    { field: 'unitPrice', patch: { unitPrice: 20_000.001 }, paymentTotal: 35_000 },
    { field: 'quantity', patch: { quantity: 1.0001 }, paymentTotal: 35_002 },
  ])('rejects overprecision sale $field without rounding a snapshot or consuming inventory', async ({ patch, paymentTotal }) => {
    const f = await createGlobalAdjustmentFixture(prisma);
    const before = await adjustmentOperationSnapshot(prisma);
    await expect(sales.create({
      channel: 'MOSTRADOR', items: [{ ...f.items[0], ...patch }, f.items[1]],
      payments: [{ paymentMethodId: f.payment.id, amount: paymentTotal }],
    }, f.actor.sub, 'admin', f.actor.permissions)).rejects.toMatchObject({ status: 400 });
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(before);
  });

  it.each([
    { field: 'baseSubtotal', baseSubtotal: 68_000.001 },
    { field: 'deliveryFee', deliveryFee: 0.001 },
  ])('rejects overprecision $field without financial side effects', async ({ field: _field, ...amount }) => {
    const f = await createGlobalAdjustmentFixture(prisma);
    const before = await adjustmentOperationSnapshot(prisma);
    await expect(sales.create({
      ...amount, channel: 'MOSTRADOR', items: f.items,
      payments: [{ paymentMethodId: f.payment.id, amount: 35_000 }],
    }, f.actor.sub, 'admin', f.actor.permissions)).rejects.toMatchObject({ status: 400 });
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(before);
  });

  it('rejects overprecision cash received rather than rounding away the received/change trace', async () => {
    const f = await createGlobalAdjustmentFixture(prisma);
    const before = await adjustmentOperationSnapshot(prisma);
    await expect(sales.create({
      channel: 'MOSTRADOR', items: f.items,
      payments: [{ paymentMethodId: f.payment.id, amount: 35_000, receivedAmount: 35_000.001 }],
    }, f.actor.sub, 'admin', f.actor.permissions)).rejects.toMatchObject({ status: 400 });
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(before);
  });

  it('rejects a zero applied payment even when other payments cover the sale total', async () => {
    const f = await createGlobalAdjustmentFixture(prisma);
    const before = await adjustmentOperationSnapshot(prisma);
    await expect(sales.create({
      channel: 'MOSTRADOR', items: f.items,
      payments: [
        { paymentMethodId: f.payment.id, amount: 0 },
        { paymentMethodId: f.payment.id, amount: 35_000 },
      ],
    }, f.actor.sub, 'admin', f.actor.permissions)).rejects.toMatchObject({ status: 400 });
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(before);
  });

  it('rejects a legacy base subtotal below the actual item total and rolls back stock and cash', async () => {
    const f = await createGlobalAdjustmentFixture(prisma);
    await expect(sales.create({
      baseSubtotal: 30_000, channel: 'MOSTRADOR', items: f.items,
      payments: [{ paymentMethodId: f.payment.id, amount: 35_000 }],
    }, f.actor.sub, 'admin', f.actor.permissions)).rejects.toMatchObject({ status: 400 });
    expect(await prisma.sale.count()).toBe(0);
    expect(await prisma.inventoryMovement.count()).toBe(0);
    expect(await prisma.cashMovement.count()).toBe(0);
    expect((await prisma.product.findMany()).map((product) => Number(product.currentStock))).toEqual([20, 20]);
  });

  it('converts a legacy discounted sale without turning its descriptive discount into a second deduction', async () => {
    const f = await legacySale();
    const converted = await sales.convertToOrder(f.sale.id, {
      type: 'COUNTER', reason: 'Legacy adjustment integration conversion',
    }, f.actor.sub, f.actor.permissions);
    const order = await adjustmentOrderSnapshot(prisma, converted.orderTicket.id);
    expect(Number(order.subtotal)).toBe(35_000);
    expect(Number(order.manualCharge)).toBe(0);
    expect(Number(order.discount)).toBe(0);
    expect(order.items.map((item) => Number(item.unitPrice)).sort((a, b) => a - b)).toEqual([15_000, 20_000]);
    expect((await prisma.product.findMany()).map((product) => Number(product.currentStock))).toEqual([20, 20]);

    await orders.replaceItems(order.id, { items: f.items, expectedRevision: order.revision }, f.actor);
    expect(Number((await adjustmentOrderSnapshot(prisma, order.id)).subtotal)).toBe(35_000);
    const paid = await orders.checkout(order.id, {
      payments: [{ paymentMethodId: f.payment.id, amount: 35_000 }],
    }, f.actor.sub, f.actor.permissions);
    expect(Number(paid.sale.subtotal)).toBe(35_000);
    expect(Number(paid.sale.total)).toBe(35_000);
    expect(Number(paid.sale.manualCharge)).toBe(0);
    expect(Number(paid.sale.discount)).toBe(0);
    expect(paid.sale.items.map((item) => Number(item.unitPrice)).sort((a, b) => a - b)).toEqual([15_000, 20_000]);

    const historical = await prisma.sale.findUniqueOrThrow({ where: { id: f.sale.id } });
    expect(historical.status).toBe(SaleStatus.CANCELLED);
    expect(Number(historical.subtotal)).toBe(68_000);
    expect(Number(historical.discount)).toBe(33_000);
    expect(Number(historical.total)).toBe(35_000);
    const cash = await prisma.cashMovement.aggregate({ _sum: { amount: true } });
    expect(Number(cash._sum.amount)).toBe(35_000);
    expect((await prisma.product.findMany()).map((product) => Number(product.currentStock))).toEqual([19, 19]);
    expect(await prisma.saleConversion.count({ where: { saleId: f.sale.id, orderTicketId: order.id } })).toBe(1);
  });

  it('restores the legacy source total when reopening a converted order after an explicit later surcharge', async () => {
    const f = await legacySale();
    const converted = await sales.convertToOrder(f.sale.id, {
      type: 'COUNTER', reason: 'Legacy conversion before supervised correction',
    }, f.actor.sub, f.actor.permissions);
    const order = await adjustmentOrderSnapshot(prisma, converted.orderTicket.id);
    await orders.replaceItems(order.id, {
      items: f.items, desiredTotal: 68_000, expectedRevision: order.revision,
      adjustmentRequestId: 'converted-order-explicit-surcharge',
    }, f.actor);
    const paid = await orders.checkout(order.id, {
      payments: [{ paymentMethodId: f.payment.id, amount: 68_000 }],
    }, f.actor.sub, f.actor.permissions);
    expect(Number(paid.sale.manualCharge)).toBe(33_000);
    await sales.reopenConvertedOrder(f.sale.id, {
      reason: 'Restore original legacy sale snapshot safely',
    }, f.actor.sub, f.actor.permissions);
    const reopened = await adjustmentOrderSnapshot(prisma, order.id);
    expect(reopened.status).toBe('OPEN');
    expect(Number(reopened.subtotal)).toBe(35_000);
    expect(Number(reopened.manualCharge)).toBe(0);
    expect(Number(reopened.discount)).toBe(0);
    expect(reopened.items.map((item) => Number(item.unitPrice)).sort((a, b) => a - b)).toEqual([15_000, 20_000]);
    expect((await prisma.product.findMany()).map((product) => Number(product.currentStock))).toEqual([20, 20]);
    expect(Number((await prisma.cashMovement.aggregate({ _sum: { amount: true } }))._sum.amount)).toBe(0);
    const repaid = await orders.checkout(order.id, {
      payments: [{ paymentMethodId: f.payment.id, amount: 35_000 }],
    }, f.actor.sub, f.actor.permissions);
    expect(Number(repaid.sale.total)).toBe(35_000);
    expect(Number(repaid.sale.manualCharge)).toBe(0);
    expect(Number(repaid.sale.discount)).toBe(0);
    expect(Number((await prisma.cashMovement.aggregate({ _sum: { amount: true } }))._sum.amount)).toBe(35_000);
  });

  it.each([false, true])('serializes ordinary and converted reopen on the same order with exactly one reversal (convertedFirst=%s)', async (convertedFirst) => {
    const f = await legacySale();
    const converted = await sales.convertToOrder(f.sale.id, {
      type: 'COUNTER', reason: 'Prepare competing reopen endpoint integration',
    }, f.actor.sub, f.actor.permissions);
    const order = await adjustmentOrderSnapshot(prisma, converted.orderTicket.id);
    await orders.replaceItems(order.id, {
      items: f.items, desiredTotal: 68_000, expectedRevision: order.revision,
      adjustmentRequestId: 'shared-order-reopen-race',
    }, f.actor);
    const paid = await orders.checkout(order.id, {
      payments: [{ paymentMethodId: f.payment.id, amount: 68_000 }],
    }, f.actor.sub, f.actor.permissions);
    const before = await adjustmentOrderSnapshot(prisma, order.id);
    const movementCount = await prisma.inventoryMovement.count();
    const cashCount = await prisma.cashMovement.count();
    let releaseLock!: () => void;
    let notifyLocked!: () => void;
    const released = new Promise<void>((resolve) => { releaseLock = resolve; });
    const locked = new Promise<void>((resolve) => { notifyLocked = resolve; });
    // A real row-lock barrier makes both endpoints queue before either can reverse the sale.
    const holding = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM order_tickets WHERE id = ${order.id} FOR UPDATE`;
      notifyLocked();
      await released;
    }, { timeout: 10_000 });
    await Promise.race([locked, holding]);
    const actions = [
      () => orders.reopen(order.id, { reason: 'Ordinary endpoint competing reopen' }, f.actor.sub, f.actor.permissions),
      () => sales.reopenConvertedOrder(f.sale.id, { reason: 'Converted endpoint competing reopen' }, f.actor.sub, f.actor.permissions),
    ];
    if (convertedFirst) actions.reverse();
    const attempts = Promise.allSettled(actions.map((action) => action()));
    let waiting = 0;
    let waitingEvidence: Array<{ waitEvent: string | null; rowLock: boolean; blockingBackends: number[] }> = [];
    try {
      const deadline = Date.now() + 2_000;
      do {
        const [row] = await prisma.$queryRaw<Array<{
          count: bigint;
          evidence: typeof waitingEvidence | null;
        }>>`
          SELECT count(*) AS count,
            json_agg(json_build_object(
              'waitEvent', wait_event,
              'rowLock', query ILIKE '%FOR UPDATE%',
              'blockingBackends', pg_blocking_pids(pid)
            )) AS evidence
          FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND query ILIKE '%order_tickets%' AND pid <> pg_backend_pid()
        `;
        waiting = Number(row?.count ?? 0);
        waitingEvidence = row?.evidence ?? [];
        if (waiting >= 2) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      } while (Date.now() < deadline);
    } finally {
      releaseLock();
      await holding;
    }
    const results = await attempts;
    if (waiting !== 2) {
      console.warn('Cross-reopen barrier diagnostics (no SQL or customer data)', {
        convertedFirst, waiting, waitingEvidence,
        outcomes: results.map((result, index) => ({
          endpoint: index === (convertedFirst ? 0 : 1) ? 'converted' : 'ordinary',
          outcome: result.status,
          ...(result.status === 'rejected' ? {
            status: result.reason instanceof HttpException ? result.reason.getStatus() : null,
            errorType: result.reason instanceof Error ? result.reason.name : 'Unknown',
          } : {}),
        })),
      });
    }
    expect(waiting).toBe(2);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const loser = results.find((result) => result.status === 'rejected') as PromiseRejectedResult;
    expect(loser.reason).toMatchObject({ status: 400 });
    const ordinaryWon = results[convertedFirst ? 1 : 0]?.status === 'fulfilled';
    const reopened = await adjustmentOrderSnapshot(prisma, order.id);
    expect(reopened.status).toBe('OPEN');
    expect(reopened.revision).toBe(before.revision + 1);
    expect(Number(reopened.subtotal)).toBe(ordinaryWon ? 68_000 : 35_000);
    expect(Number(reopened.manualCharge)).toBe(ordinaryWon ? 33_000 : 0);
    expect(Number(reopened.discount)).toBe(0);
    expect(reopened.items.map((item) => Number(item.unitPrice)).sort((a, b) => a - b)).toEqual([15_000, 20_000]);
    expect(await prisma.inventoryMovement.count()).toBe(movementCount + 2);
    expect(await prisma.cashMovement.count()).toBe(cashCount + 1);
    const reversal = await prisma.cashMovement.findMany({ where: { type: 'ADJUSTMENT', amount: -68_000 } });
    expect(reversal).toHaveLength(1);
    expect(Number((await prisma.cashMovement.aggregate({ _sum: { amount: true } }))._sum.amount)).toBe(0);
    expect((await prisma.product.findMany()).map((product) => Number(product.currentStock))).toEqual([20, 20]);
    expect(await prisma.sale.count()).toBe(2);
    expect(await prisma.salePayment.count()).toBe(2);
    expect(await prisma.sale.findUniqueOrThrow({ where: { id: paid.sale.id } })).toMatchObject({
      status: SaleStatus.CANCELLED, orderTicketId: null,
    });
    expect(await prisma.auditLog.count({ where: {
      action: { in: ['REOPEN', 'REOPEN_CONVERTED_ORDER'] }, result: 'SUCCESS',
    } })).toBe(1);
  });
});
