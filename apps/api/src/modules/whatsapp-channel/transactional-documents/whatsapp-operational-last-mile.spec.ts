import { createHash } from 'node:crypto';
import { deterministicNotificationHash } from '../../notifications/domain';
import { pickupCustomerMessage, deliveryOnTheWayMessage } from '../../orders/customer-notifications/customer-notification.copy';
import { WhatsappTransactionalDocumentService } from './whatsapp-transactional-document.service';

describe('last mile WhatsApp SERVIDA transport pilot fence', () => {
  const before = {
    enabled: process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED,
    start: process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT,
    hash: process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256,
  };
  const servedAt = new Date();
  const order = {
    id: 'order-test', type: 'TAKEAWAY', status: 'SERVED', revision: 4,
    servedAt, kitchenPendingSince: null,
    customerPhone: '3000001999', customerName: 'Carlos Pérez',
    assignedRiderId: null, deliveryDispatchedAt: null,
  };
  const factEnvelope = {
    usage: 'orderReady', orderRevision: 4, body: pickupCustomerMessage(order.customerName),
  };
  const intent = {
    id: 'notice-1', status: 'COMMAND_PENDING', channel: 'WHATSAPP', purpose: 'SERVICE',
    eventType: 'READY_FOR_PICKUP', policyOutcome: 'ALLOWED',
    aggregateType: 'ORDER_CUSTOMER_NOTIFICATION', aggregateId: order.id,
    aggregateVersion: 4, factEnvelope, factHash: deterministicNotificationHash(factEnvelope),
  };
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    orderTicket: { findUnique: jest.fn().mockImplementation(async () => order) },
    notificationIntent: { findUnique: jest.fn().mockImplementation(async () => intent) },
  };
  const service = new WhatsappTransactionalDocumentService({} as never, {} as never);
  const check = () => service.assertCurrentForIntent(intent as never, tx as never);

  beforeEach(() => {
    process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED = 'true';
    process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = new Date(servedAt.getTime() - 1000).toISOString();
    process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256 =
      createHash('sha256').update('573000001999').digest('hex');
  });
  afterAll(() => {
    for (const [key, value] of Object.entries({
      WHATSAPP_ORDER_EVENT_NOTICES_ENABLED: before.enabled,
      WHATSAPP_ORDER_NOTICES_STARTED_AT: before.start,
      WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256: before.hash,
    })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  it('rejects real sending when feature is disabled', async () => {
    process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED = 'false';
    await expect(check()).rejects.toThrow('NOTIFICATION_PILOT_SOURCE_NOT_CURRENT');
  });
  it('rejects a different pilot phone even if the stored source was approved', async () => {
    process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256 =
      createHash('sha256').update('573000002999').digest('hex');
    await expect(check()).rejects.toThrow('NOTIFICATION_PILOT_SOURCE_NOT_CURRENT');
  });
  it('rejects altered message body at last mile', async () => {
    const oldBody = intent.factEnvelope.body;
    const oldHash = intent.factHash;
    try {
      intent.factEnvelope.body = 'INVALID';
      intent.factHash = deterministicNotificationHash(intent.factEnvelope);
      await expect(check()).rejects.toThrow('NOTIFICATION_PILOT_SOURCE_NOT_CURRENT');
    } finally {
      intent.factEnvelope.body = oldBody;
      intent.factHash = oldHash;
    }
  });
  it('rejects stale kitchen events even if an outbound was formerly authorized', async () => {
    process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = new Date(servedAt.getTime() + 1000).toISOString();
    await expect(check()).rejects.toThrow('NOTIFICATION_PILOT_SOURCE_NOT_CURRENT');
  });
  it('reaches the existing recipient-verification fence only when pilot checks pass', async () => {
    await expect(check()).rejects.toThrow('NOTIFICATION_CANONICAL_RECIPIENT_STALE');
  });
  it('validates the SERVIDA delivery departure without pretending the rider workflow was changed', async () => {
    const originalOrder = { ...order };
    const originalIntent = { ...intent };
    try {
      Object.assign(order, { type: 'DELIVERY' });
      intent.eventType = 'IN_TRANSIT';
      intent.factEnvelope = { usage: 'deliveryDispatch', orderRevision: 4, body: deliveryOnTheWayMessage(order.customerName) };
      intent.factHash = deterministicNotificationHash(intent.factEnvelope);
      await expect(check()).rejects.toThrow('NOTIFICATION_CANONICAL_RECIPIENT_STALE');
      order.revision = 5;
      await expect(check()).rejects.toThrow('DELIVERY_KITCHEN_DEPARTURE_STALE');
      order.revision = 4;
      Object.assign(order, { deliveryWorkflowStatus: 'DELIVERED' });
      await expect(check()).rejects.toThrow('DELIVERY_KITCHEN_DEPARTURE_STALE');
    } finally {
      Reflect.deleteProperty(order, 'deliveryWorkflowStatus');
      Object.assign(order, originalOrder);
      Object.assign(intent, originalIntent);
    }
  });

});
