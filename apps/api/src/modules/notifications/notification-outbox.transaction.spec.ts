import 'reflect-metadata';
import { NotificationOutboxService } from './notification-outbox.service';
import { PrismaNotificationIntentRepository } from './persistence/prisma-notification-intent.repository';

it('shares the request transaction with the intent repository and outbox audit', async () => {
  const transaction = { notificationIntent: {}, auditLog: {} };
  const repository = { create: jest.fn().mockResolvedValue({ id: 'notification-1', status: 'SUPPRESSED', policyReason: 'OFF' }) };
  const audit = { log: jest.fn().mockResolvedValue({ id: 'audit-1' }) };
  const service = new NotificationOutboxService(repository as never, audit as never);
  await service.enqueue({ eventType: 'READY_FOR_PICKUP', sourceEventId: 'event-1',
    aggregateType: 'ORDER_CUSTOMER_NOTIFICATION', aggregateId: 'order-1', aggregateVersion: 1,
    channel: 'WHATSAPP', purpose: 'SERVICE', factEnvelope: { body: 'Test' }, policyOutcome: 'SUPPRESSED', policyReason: 'OFF',
  }, new Date(), transaction as never);
  expect(repository.create).toHaveBeenCalledWith(expect.objectContaining({ aggregateId: 'order-1' }), transaction);
  expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'NOTIFICATION_INTENT_SUPPRESSED_AT_ENQUEUE' }), transaction);
});

it('the durable repository writes only through the supplied transaction, not its global connection', async () => {
  const input = { eventType: 'READY_FOR_PICKUP', sourceEventId: 'event-1', aggregateType: 'ORDER_CUSTOMER_NOTIFICATION',
    aggregateId: 'order-1', aggregateVersion: 1, customerId: null, conversationId: null,
    channel: 'WHATSAPP' as const, purpose: 'SERVICE' as const, factEnvelope: { body: 'Test' }, factHash: 'a'.repeat(64),
    policyOutcome: 'SUPPRESSED' as const, policyReason: 'OFF', consentVersion: null, handoffVersion: null,
    expiresAt: null, now: new Date() };
  const global = { notificationIntent: { upsert: jest.fn() } };
  const transaction = { notificationIntent: { upsert: jest.fn().mockResolvedValue({ ...input, id: 'notification-1', status: 'SUPPRESSED' }) } };
  const repository = new PrismaNotificationIntentRepository(global as never);
  await repository.create(input, transaction as never);
  expect(transaction.notificationIntent.upsert).toHaveBeenCalledTimes(1);
  expect(global.notificationIntent.upsert).not.toHaveBeenCalled();
});
