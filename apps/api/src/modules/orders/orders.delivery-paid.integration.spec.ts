import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { closeTestApp, createTestApp } from '../../tests/helpers/test-app';
import { resetDatabase } from '../../tests/helpers/test-data';
import { adjustmentOperationSnapshot, createGlobalAdjustmentActor, createGlobalAdjustmentFixture,
  useGlobalAdjustmentTestDatabase } from '../../tests/helpers/global-adjustment.fixture';
import { OrdersService } from './orders.service';

describe('prepaid delivery through the original order authority (isolated PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let orders: OrdersService;
  beforeAll(async () => {
    const databaseName = useGlobalAdjustmentTestDatabase();
    const testApp = await createTestApp();
    app = testApp.app;
    prisma = testApp.prisma;
    orders = app.get(OrdersService);
    const [database] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    if (database?.name !== databaseName) throw new Error('Disposable database identity mismatch.');
  });
  afterAll(async () => closeTestApp(app));
  beforeEach(async () => resetDatabase(prisma));

  async function fixture(prepaid = true) {
    const f = await createGlobalAdjustmentFixture(prisma);
    const rider = await createGlobalAdjustmentActor(prisma, 'delivery');
    const ticket = await prisma.orderTicket.create({ data: {
      number: `PREPAID-${randomUUID()}`, type: 'DELIVERY', cashSessionId: f.cashSession.id,
      status: prepaid ? 'OPEN' : 'PAYMENT_PENDING',
      createdById: f.actor.sub, deliveryWorkflowStatus: 'PENDING_ASSIGNMENT',
      customerName: 'Isolated recipient', customerPhone: '3000000000', deliveryReference: 'Isolated fixture address',
      deliveryFee: 5000, subtotal: 40000,
      deliveryPricingStatus: 'AUTO_PRICED', deliveryCalculationVersion: 'isolated-fixture-v1',
      deliveryPricingBreakdown: { source: 'isolated-paid-delivery-fixture', finalFee: 5000 },
      items: { create: f.products.map(product => ({ productId: product.id, quantity: 1,
        unitPrice: product.salePrice, totalPrice: product.salePrice, notes: 'Fixture item note' })) },
    } });
    const paid = prepaid ? await orders.checkout(ticket.id,
      { payments: [{ paymentMethodId: f.payment.id, amount: 40000 }] }, f.actor.sub, f.actor.permissions) : null;
    return { ...f, rider, paid, ticket };
  }

  it.each([true, false])('serves then delivers with prepaid=%s without changing payments, cash or stock', async prepaid => {
    const f = await fixture(prepaid);
    const financial = await adjustmentOperationSnapshot(prisma);
    const active = await orders.findDeliveryActive(f.rider);
    expect(active.map(order => order.id)).toContain(f.ticket.id);
    expect(active.find(order => order.id === f.ticket.id)?.items[0]?.notes).toBe('Fixture item note');

    await orders.assignDeliveryRider(f.ticket.id, { riderId: f.rider.sub }, f.actor);
    await expect(orders.updateDeliveryWorkflow(f.ticket.id, { workflowStatus: 'IN_TRANSIT' }, f.rider))
      .rejects.toMatchObject({ status: 409, response: { code: 'ORDER_NOT_READY' } });
    const beforeServe = await prisma.orderTicket.findUniqueOrThrow({ where: { id: f.ticket.id } });
    await orders.transitionKitchen(f.ticket.id, { action: 'MARK_SERVED', expectedRevision: beforeServe.revision }, f.actor);
    await orders.updateDeliveryWorkflow(f.ticket.id, { workflowStatus: 'IN_TRANSIT' }, f.rider);
    await orders.updateDeliveryWorkflow(f.ticket.id, { workflowStatus: 'DELIVERED' }, f.rider);
    const delivered = await prisma.orderTicket.findUniqueOrThrow({ where: { id: f.ticket.id } });
    expect(delivered.status).toBe(prepaid ? 'PAID' : 'PAYMENT_PENDING');
    expect(delivered.deliveryWorkflowStatus).toBe('DELIVERED');
    expect(delivered.deliveryWorkflowVersion).toBe(3);
    expect(delivered.servedAt).not.toBeNull();
    expect((await orders.findDeliveryActive(f.rider)).map(order => order.id)).not.toContain(f.ticket.id);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(financial);
    const eventCount = await prisma.deliveryWorkflowEvent.count({ where: { orderTicketId: f.ticket.id } });
    await orders.updateDeliveryWorkflow(f.ticket.id, { workflowStatus: 'DELIVERED' }, f.rider);
    expect(await prisma.deliveryWorkflowEvent.count({ where: { orderTicketId: f.ticket.id } })).toBe(eventCount);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(financial);
  });

  it('retains cancellation and rider ownership guards for paid tickets', async () => {
    const f = await fixture();
    await orders.assignDeliveryRider(f.ticket.id, { riderId: f.rider.sub }, f.actor);
    const stranger = await createGlobalAdjustmentActor(prisma, 'delivery');
    await expect(orders.updateDeliveryWorkflow(f.ticket.id, { workflowStatus: 'IN_TRANSIT' }, stranger))
      .rejects.toMatchObject({ status: 409 });
    await prisma.orderTicket.update({ where: { id: f.ticket.id }, data: { status: 'CANCELLED' } });
    const financial = await adjustmentOperationSnapshot(prisma);
    await expect(orders.updateDeliveryWorkflow(f.ticket.id, { workflowStatus: 'IN_TRANSIT' }, f.rider))
      .rejects.toMatchObject({ status: 400 });
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(financial);
  });
});
