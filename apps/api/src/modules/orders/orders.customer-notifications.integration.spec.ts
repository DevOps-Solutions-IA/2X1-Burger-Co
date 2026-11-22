import { randomUUID, createHash } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { adjustmentOperationSnapshot, createGlobalAdjustmentActor, createGlobalAdjustmentFixture, useGlobalAdjustmentTestDatabase } from '../../tests/helpers/global-adjustment.fixture';
import { closeTestApp, createTestApp } from '../../tests/helpers/test-app';
import { resetDatabase } from '../../tests/helpers/test-data';
import { NotificationOutboxService } from '../notifications/notification-outbox.service';
import { WhatsappTransactionalPolicyService } from '../whatsapp-channel/transactional-policy/whatsapp-transactional-policy.service';
import { CustomerNotificationService } from './customer-notifications/customer-notification.service';
import { OrdersService } from './orders.service';

describe('POS customer notification atomicity and event identity (isolated PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let orders: OrdersService;
  let notices: CustomerNotificationService;
  beforeAll(async () => {
    const expected = useGlobalAdjustmentTestDatabase();
    const context = await createTestApp();
    app = context.app; prisma = context.prisma;
    const [identity] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    if (identity?.name !== expected) throw new Error('Disposable notification test DB required');
    orders = app.get(OrdersService); notices = app.get(CustomerNotificationService);
  });
  afterAll(async () => closeTestApp(app));
  beforeEach(async () => resetDatabase(prisma));

  async function pickup() {
    const f = await createGlobalAdjustmentFixture(prisma);
    const created = await orders.create({ type: 'TAKEAWAY', customerPhone: '3000000000', items: f.items }, f.actor);
    const order = await orders.transitionKitchen(created.id,
      { action: 'MARK_SERVED', expectedRevision: created.revision }, f.actor);
    return { ...f, order, command: { eventType: 'READY_FOR_PICKUP' as const, expectedRevision: order.revision, confirmed: true } };
  }

  async function delivery() {
    const f = await pickup();
    const rider = await createGlobalAdjustmentActor(prisma, 'delivery');
    const order = await prisma.orderTicket.update({ where: { id: f.order.id }, data: {
      type: 'DELIVERY', status: 'SERVED', servedAt: new Date(), assignedRiderId: rider.sub,
      deliveryWorkflowStatus: 'IN_TRANSIT', deliveryWorkflowVersion: 1, deliveryDispatchedAt: new Date(),
    } });
    const event = await prisma.deliveryWorkflowEvent.create({ data: {
      orderTicketId: order.id, version: 1, idempotencyKey: randomUUID(), fromStatus: 'ASSIGNED', toStatus: 'IN_TRANSIT',
      actorId: f.actor.sub, reasonCode: 'ISOLATED_NOTIFICATION_TEST',
    } });
    const automatic = async () => {
      const previous = process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED;
      const previousStart = process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT;
      const previousRecipient = process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256;
      try {
        process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED = 'true';
        process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = new Date(Date.now() - 1000).toISOString();
        process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256 =
          createHash('sha256').update('573000000000').digest('hex');
        await (orders as unknown as {
          enqueueDeliveryWorkflowNotification(input: unknown): Promise<void>;
        }).enqueueDeliveryWorkflowNotification({ order, event });
      } finally {
        if (previous === undefined) delete process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED;
        else process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED = previous;
        if (previousStart === undefined) delete process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT;
        else process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = previousStart;
        if (previousRecipient === undefined) delete process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256;
        else process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256 = previousRecipient;
      }
    };
    return { ...f, order, event, automatic,
      command: { eventType: 'IN_TRANSIT' as const, expectedRevision: order.revision, confirmed: true } };
  }

  it('rolls back both intent and outbox audit when the request audit fails', async () => {
    const f = await pickup();
    const before = await adjustmentOperationSnapshot(prisma);
    const audits = await prisma.auditLog.count();
    const failing = new CustomerNotificationService(prisma,
      { log: jest.fn().mockRejectedValue(new Error('ISOLATED_AUDIT_FAILURE')) } as never,
      app.get(NotificationOutboxService), app.get(WhatsappTransactionalPolicyService));
    await expect(failing.request(f.order.id, f.command, f.actor)).rejects.toThrow('ISOLATED_AUDIT_FAILURE');
    expect(await prisma.notificationIntent.count()).toBe(0);
    expect(await prisma.auditLog.count()).toBe(audits);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(before);
  });

  it.each(['manual-first', 'automatic-first', 'concurrent'] as const)(
    '%s records only one canonical delivery-event intent and never sends', async mode => {
      const f = await delivery();
      const before = await adjustmentOperationSnapshot(prisma);
      if (mode === 'manual-first') {
        await notices.request(f.order.id, f.command, f.actor); await f.automatic();
      } else if (mode === 'automatic-first') {
        await f.automatic(); await notices.request(f.order.id, f.command, f.actor);
      } else {
        await Promise.all([notices.request(f.order.id, f.command, f.actor), f.automatic()]);
      }
      const intents = await prisma.notificationIntent.findMany();
      expect(intents).toHaveLength(1);
      expect(intents[0]).toMatchObject({ sourceEventId: f.event.id, aggregateType: 'DELIVERY_WORKFLOW_EVENT',
        aggregateId: f.order.id, aggregateVersion: 1, status: 'SUPPRESSED' });
      expect(await prisma.whatsappOutboundMessage.count()).toBe(0);
      expect(await adjustmentOperationSnapshot(prisma)).toEqual(before);
    },
  );

  it('a later order revision cannot retry a financial/provider UNKNOWN_RESULT', async () => {
    const f = await pickup();
    const first = await notices.request(f.order.id, f.command, f.actor);
    await prisma.notificationIntent.update({ where: { id: first.notificationIntentId }, data: { status: 'UNKNOWN_RESULT' } });
    await prisma.orderTicket.update({ where: { id: f.order.id }, data: { revision: { increment: 1 } } });
    const result = await notices.request(f.order.id, { ...f.command, expectedRevision: f.order.revision + 1 }, f.actor);
    expect(result.status).toBe('UNKNOWN_RESULT');
    expect(result.sent).toBe(false);
    expect(await prisma.notificationIntent.count()).toBe(1);
    expect(await prisma.whatsappOutboundMessage.count()).toBe(0);
  });
});
