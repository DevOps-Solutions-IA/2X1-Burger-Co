import 'reflect-metadata';
import { type ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA, HTTP_CODE_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { validateSync } from 'class-validator';
import type { AuthUser } from '../../../common/types/auth-user.type';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { createHash } from 'node:crypto';
import { CustomerNotificationController } from './customer-notification.controller';
import { RequestCustomerNotificationDto } from './customer-notification.dto';
import { CustomerNotificationService } from './customer-notification.service';

const actor: AuthUser = { sub: 'cashier-1', email: 'cashier@example.invalid', fullName: 'Cashier',
  sessionVersion: 0, roles: ['cashier'], permissions: ['orders.read', 'orders.update'] };
const command = { eventType: 'READY_FOR_PICKUP' as const, expectedRevision: 4, confirmed: true };

function setup() {
  const order = { id: 'order-1', number: 'CMD-42', type: 'TAKEAWAY', status: 'SERVED', revision: 4,
    createdAt: new Date(), servedAt: null as Date | null, kitchenPendingSince: null as Date | null,
    customerPhone: '3000001999', customerName: 'Carlos Pérez', assignedRiderId: null as string | null,
    deliveryDispatchedAt: null as Date | null, deliveryWorkflowStatus: null as string | null,
    deliveryWorkflowVersion: 0, whatsappDeliveryOrder: null as { conversationId: string } | null,
    orderCheckout: null as { customerId: string; sofiaDraft: { conversationId: string } } | null };
  const event = { id: 'event-1', orderTicketId: order.id, version: 3, toStatus: 'IN_TRANSIT', createdAt: new Date() };
  const conversation = { id: 'conversation-1', customerId: 'customer-1', phone: order.customerPhone,
    provider: 'qr_gateway', handoffVersion: 2, messages: [] as { provider: string; providerMessageId: string }[],
    outboundMessages: [{ account: { id: 'account-1', provider: 'qr_gateway', status: 'VERIFIED_RECEIVE_ONLY' } }] };
  let existing: ({ id: string; status: string } & Record<string, unknown>) | null = null;
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: order.id }]),
    orderTicket: { findUnique: jest.fn().mockImplementation(async () => order) },
    deliveryWorkflowEvent: { findUnique: jest.fn().mockImplementation(async () => event) },
    whatsappConversation: { findUnique: jest.fn().mockImplementation(async () => conversation),
      findMany: jest.fn().mockImplementation(async () => [conversation]) },
    whatsappInboundEvent: { findMany: jest.fn().mockResolvedValue([]) },
    notificationIntent: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockImplementation(async ({ where }) => {
        const key = where.aggregateType_sourceEventId_channel_purpose;
        return existing && ['aggregateType', 'sourceEventId', 'channel', 'purpose']
          .every(field => existing![field] === key[field]) ? existing : null;
      }),
    },
  };
  const prisma = { ...tx, $transaction: jest.fn().mockImplementation(async fn => fn(tx)) };
  const audit = { log: jest.fn().mockResolvedValue({ id: 'audit-1' }) };
  const outbox = { enqueue: jest.fn().mockImplementation(async (input: { policyOutcome: string }, _now?: Date, _client?: unknown) => {
    existing = { ...input, id: 'intent-1', status: input.policyOutcome === 'ALLOWED' ? 'PENDING' : 'SUPPRESSED' };
    return existing;
  }) };
  const runtime = { getState: jest.fn().mockResolvedValue({ effective: { realSendingEnabled: false },
    globalPaused: false, killSwitchActive: false }) };
  const policy = { evaluate: jest.fn().mockResolvedValue({ allowed: false, reasonCode: 'CHANNEL_DISABLED',
    consentVersion: null, handoffVersion: null }) };
  const commands = { definition: jest.fn(),
    receive: jest.fn(), execute: jest.fn() };
  const service = new CustomerNotificationService(prisma as never, audit as never, outbox as never,
    policy as never);
  function delivery() {
    Object.assign(order, { type: 'DELIVERY', assignedRiderId: 'rider-1', deliveryWorkflowStatus: 'IN_TRANSIT',
      deliveryWorkflowVersion: 3, deliveryDispatchedAt: new Date(), whatsappDeliveryOrder: { conversationId: conversation.id } });
  }
  function allowAll() {
    order.whatsappDeliveryOrder = { conversationId: conversation.id };
    runtime.getState.mockResolvedValue({ effective: { realSendingEnabled: true, productionEnabled: true },
      globalPaused: false, killSwitchActive: false } as never);
    policy.evaluate.mockResolvedValue({ allowed: true, reasonCode: 'TRANSACTIONAL_POLICY_ALLOWED',
      consentVersion: 2, handoffVersion: conversation.handoffVersion } as never);
  }
  return { service, prisma, tx, order, event, conversation, audit, outbox, runtime, policy, commands, delivery, allowAll };
}

describe('Customer notification previews and suppressed manual requests (no database)', () => {
  it('blocks TAKEAWAY OPEN without claiming ready or performing writes', async () => {
    const h = setup(); h.order.status = 'OPEN';
    const result = await h.service.getReadiness(h.order.id, actor);
    expect(result).toMatchObject({ orderId: h.order.id, revision: 4, eventType: 'READY_FOR_PICKUP',
      status: 'BLOCKED', sent: false, recipientMasked: '***1999' });
    expect(result.body).toBe('');
    expect(result.blockers).toContain('ORDER_KITCHEN_NOT_READY');
    expect(JSON.stringify(result)).not.toContain(h.order.customerPhone);
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
    expect(h.outbox.enqueue).not.toHaveBeenCalled();
    expect(h.tx.whatsappConversation.findUnique).not.toHaveBeenCalled();
  });

  it('records only SUPPRESSED with a 15-minute TTL and audits the requesting actor', async () => {
    const h = setup(); const before = JSON.stringify(h.order); const started = Date.now();
    await expect(h.service.request(h.order.id, command, actor)).resolves.toMatchObject({
      orderId: h.order.id, status: 'BLOCKED', sent: false, notificationIntentId: 'intent-1',
    });
    const input = h.outbox.enqueue.mock.calls[0]![0];
    expect(input).toMatchObject({ policyOutcome: 'SUPPRESSED', channel: 'WHATSAPP', purpose: 'SERVICE',
      aggregateVersion: 4, eventType: 'READY_FOR_PICKUP' });
    expect(input.expiresAt.getTime()).toBeGreaterThanOrEqual(started + 15 * 60_000);
    expect(input.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 15 * 60_000);
    expect(JSON.stringify(input)).not.toContain(h.order.customerPhone);
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ actorId: actor.sub,
      result: 'BLOCKED', action: 'ORDER_CUSTOMER_NOTIFICATION_BLOCKED' }), h.tx);
    expect(h.tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(h.outbox.enqueue).toHaveBeenCalledWith(expect.any(Object), expect.any(Date), h.tx);
    expect(JSON.stringify(h.order)).toBe(before);
  });

  it.each([false, undefined, 'true'])('requires explicit boolean confirmation: %p', async confirmed => {
    const h = setup();
    await expect(h.service.request(h.order.id, { ...command, confirmed } as never, actor))
      .rejects.toMatchObject({ status: 400 });
    expect(h.outbox.enqueue).not.toHaveBeenCalled();
  });

  it('rejects stale revision under the order lock without persisting any intent', async () => {
    const h = setup();
    await expect(h.service.request(h.order.id, { ...command, expectedRevision: 3 }, actor))
      .rejects.toMatchObject({ status: 409, response: { code: 'STALE_ORDER_REVISION' } });
    expect(h.outbox.enqueue).not.toHaveBeenCalled();
  });

  it('returns the existing suppressed request across operators instead of creating another intent', async () => {
    const h = setup();
    await h.service.request(h.order.id, command, actor);
    await expect(h.service.request(h.order.id, command, { ...actor, sub: 'supervisor-2', roles: ['supervisor'] }))
      .resolves.toMatchObject({ status: 'ALREADY_REQUESTED', sent: false, notificationIntentId: 'intent-1' });
    expect(h.outbox.enqueue).toHaveBeenCalledTimes(1);
  });

  it('requires a matching persisted IN_TRANSIT event and never turns DELIVERED into en-camino', async () => {
    const h = setup(); h.delivery();
    expect(await h.service.getReadiness(h.order.id, actor)).toMatchObject({ eventType: 'IN_TRANSIT',
      body: expect.stringContaining('va en camino'), status: 'BLOCKED', sent: false });
    h.order.deliveryWorkflowStatus = 'DELIVERED';
    await expect(h.service.request(h.order.id, { ...command, eventType: 'IN_TRANSIT' }, actor))
      .rejects.toMatchObject({ status: 409 });
    expect(h.outbox.enqueue).not.toHaveBeenCalled();
  });

  it('blocks forged or absent workflow evidence', async () => {
    const h = setup(); h.delivery(); h.event.toStatus = 'ASSIGNED';
    await expect(h.service.request(h.order.id, { ...command, eventType: 'IN_TRANSIT' }, actor))
      .rejects.toMatchObject({ status: 409 });
    expect(h.outbox.enqueue).not.toHaveBeenCalled();
  });

  it.each(['PENDING', 'SUCCEEDED', 'SUPPRESSED', 'UNKNOWN_RESULT'])('respects existing automatic delivery notification %s', async status => {
    const h = setup(); h.delivery();
    h.tx.notificationIntent.findFirst.mockResolvedValue({ id: 'automatic-intent', status } as never);
    await expect(h.service.request(h.order.id, { ...command, eventType: 'IN_TRANSIT' }, actor))
      .resolves.toMatchObject({ status: status === 'UNKNOWN_RESULT' ? 'UNKNOWN_RESULT' : 'ALREADY_REQUESTED',
        sent: false, notificationIntentId: 'automatic-intent' });
    expect(h.outbox.enqueue).not.toHaveBeenCalled();
    expect(h.tx.notificationIntent.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: {
      aggregateType: 'DELIVERY_WORKFLOW_EVENT', sourceEventId: h.event.id, channel: 'WHATSAPP', purpose: 'SERVICE',
    } }));
  });

  it('uses the exact automatic delivery event identity, not the technical order revision', async () => {
    const h = setup(); h.delivery(); h.order.revision = 19;
    await h.service.request(h.order.id, { ...command, eventType: 'IN_TRANSIT', expectedRevision: 19 }, actor);
    expect(h.outbox.enqueue.mock.calls[0]![0]).toMatchObject({
      aggregateType: 'DELIVERY_WORKFLOW_EVENT', sourceEventId: h.event.id,
      aggregateId: h.order.id, aggregateVersion: h.event.version,
      eventType: 'IN_TRANSIT', channel: 'WHATSAPP', purpose: 'SERVICE',
    });
    // An automatic producer's canonical lookup now finds this same manual row.
    await expect(h.tx.notificationIntent.findUnique({ where: { aggregateType_sourceEventId_channel_purpose: {
      aggregateType: 'DELIVERY_WORKFLOW_EVENT', sourceEventId: h.event.id, channel: 'WHATSAPP', purpose: 'SERVICE',
    } } })).resolves.toMatchObject({ id: 'intent-1', aggregateVersion: 3 });
  });

  it('reuses a canonical manual delivery request after a technical revision or recipient change', async () => {
    const h = setup(); h.delivery();
    await h.service.request(h.order.id, { ...command, eventType: 'IN_TRANSIT' }, actor);
    h.order.revision = 5; h.order.customerPhone = '3000002999'; h.conversation.phone = h.order.customerPhone;
    await expect(h.service.request(h.order.id, { ...command, eventType: 'IN_TRANSIT', expectedRevision: 5 }, actor))
      .resolves.toMatchObject({ status: 'ALREADY_REQUESTED', notificationIntentId: 'intent-1', sent: false });
    expect(h.outbox.enqueue).toHaveBeenCalledTimes(1);
  });

  it.each(['PENDING', 'SUPPRESSED', 'UNKNOWN_RESULT'])('re-reads a canonical %s winner after a fact/policy upsert conflict', async status => {
    const h = setup(); h.delivery();
    h.tx.notificationIntent.findUnique.mockResolvedValueOnce(null).mockResolvedValue({
      id: 'race-winner', status, eventType: 'IN_TRANSIT', aggregateType: 'DELIVERY_WORKFLOW_EVENT',
      aggregateId: h.order.id, aggregateVersion: h.event.version, sourceEventId: h.event.id,
      channel: 'WHATSAPP', purpose: 'SERVICE',
    });
    h.outbox.enqueue.mockRejectedValue(new Error('NOTIFICATION_INTENT_IDEMPOTENCY_CONFLICT'));
    await expect(h.service.request(h.order.id, { ...command, eventType: 'IN_TRANSIT' }, actor))
      .resolves.toMatchObject({ notificationIntentId: 'race-winner', sent: false,
        status: status === 'UNKNOWN_RESULT' ? 'UNKNOWN_RESULT' : 'ALREADY_REQUESTED' });
    expect(h.outbox.enqueue).toHaveBeenCalledTimes(1);
    expect(h.commands.execute).not.toHaveBeenCalled();
  });

  it.each([
    { aggregateId: 'another-order' }, { aggregateType: 'OTHER_AGGREGATE' }, { sourceEventId: 'another-event' },
    { aggregateVersion: 99 }, { eventType: 'DELIVERED' }, { channel: 'SMS' }, { purpose: 'MARKETING' },
  ])('rejects a canonical winner with mismatched source binding %j', async patch => {
    const h = setup(); h.delivery();
    h.tx.notificationIntent.findUnique.mockResolvedValueOnce(null).mockResolvedValue({
      id: 'wrong-row', status: 'PENDING', eventType: 'IN_TRANSIT', aggregateType: 'DELIVERY_WORKFLOW_EVENT',
      aggregateId: h.order.id, aggregateVersion: h.event.version, sourceEventId: h.event.id,
      channel: 'WHATSAPP', purpose: 'SERVICE', ...patch,
    });
    h.outbox.enqueue.mockRejectedValue(new Error('NOTIFICATION_INTENT_IDEMPOTENCY_CONFLICT'));
    await expect(h.service.request(h.order.id, { ...command, eventType: 'IN_TRANSIT' }, actor))
      .rejects.toMatchObject({ status: 409 });
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it('does not manufacture a replay when the conflicting canonical winner cannot be found', async () => {
    const h = setup(); h.delivery();
    h.outbox.enqueue.mockRejectedValue(new Error('NOTIFICATION_INTENT_IDEMPOTENCY_CONFLICT'));
    await expect(h.service.request(h.order.id, { ...command, eventType: 'IN_TRANSIT' }, actor))
      .rejects.toMatchObject({ status: 409 });
    expect(h.outbox.enqueue).toHaveBeenCalledTimes(1);
  });

  it('does not classify arbitrary enqueue failures as idempotent replay', async () => {
    const h = setup(); const failure = new Error('dependency unavailable');
    h.outbox.enqueue.mockRejectedValue(failure);
    await expect(h.service.request(h.order.id, command, actor)).rejects.toBe(failure);
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it('blocks a stale handoff version even when transactional policy otherwise allows', async () => {
    const h = setup(); h.delivery();
    h.runtime.getState.mockResolvedValue({ effective: { realSendingEnabled: true }, globalPaused: false, killSwitchActive: false });
    h.policy.evaluate.mockResolvedValue({ allowed: true, reasonCode: 'ALLOWED', consentVersion: 2, handoffVersion: 3 } as never);
    await expect(h.service.request(h.order.id, { ...command, eventType: 'IN_TRANSIT' }, actor))
      .resolves.toMatchObject({ status: 'BLOCKED', sent: false });
    expect(h.outbox.enqueue.mock.calls[0]![0].policyOutcome).toBe('SUPPRESSED');
    expect(h.commands.definition).not.toHaveBeenCalled();
  });

  it('honors policy revocation and redacts arbitrary dependency errors', async () => {
    const h = setup(); h.delivery();
    h.policy.evaluate.mockResolvedValue({ allowed: false, reasonCode: 'CUSTOMER_OPTED_OUT', consentVersion: 2, handoffVersion: 2 } as never);
    expect(await h.service.getReadiness(h.order.id, actor)).toHaveProperty('blockers', expect.arrayContaining(['CUSTOMER_OPTED_OUT']));
    h.policy.evaluate.mockRejectedValue(new Error('private-provider-secret'));
    expect(JSON.stringify(await h.service.getReadiness(h.order.id, actor))).not.toContain('private-provider-secret');
  });

  it.each(['COUNTER', 'DINE_IN'])('rejects unsupported %s instead of producing a pickup notice', async type => {
    const h = setup(); h.order.type = type;
    await expect(h.service.getReadiness(h.order.id, actor)).rejects.toMatchObject({ status: 400 });
  });

  it('rejects a missing order', async () => {
    const h = setup(); h.tx.orderTicket.findUnique.mockResolvedValue(null as never);
    await expect(h.service.getReadiness(h.order.id, actor)).rejects.toMatchObject({ status: 404 });
  });

  it('does not accept an unprepared takeaway as ready to collect', async () => {
    const h = setup(); h.order.status = 'OPEN'; h.order.servedAt = null;
    await expect(h.service.request(h.order.id, command, actor)).rejects.toMatchObject({ status: 409 });
    expect(h.outbox.enqueue).not.toHaveBeenCalled();
  });
  it.each([
    ['SERVED', false, false, true], ['SERVED', true, false, true],
    ['PAID', true, false, true], ['PAYMENT_PENDING', true, false, true],
    ['OPEN', false, false, false], ['IN_PREPARATION', false, false, false],
    ['PAID', false, false, false], ['SERVED', true, true, false], ['PAID', true, true, false],
  ] as const)('uses kitchen completion independently of payment: %s served=%s pending=%s ready=%s', async (status, served, pending, ready) => {
    const h = setup(); h.allowAll(); h.order.status = status;
    h.order.servedAt = served ? new Date() : null; h.order.kitchenPendingSince = pending ? new Date() : null;
    expect(await h.service.getReadiness(h.order.id, actor)).toMatchObject({ status: ready ? 'READY' : 'BLOCKED', sent: false });
  });

  it('does not retry an unresolved earlier notification after a technical revision changes', async () => {
    const h = setup();
    h.tx.notificationIntent.findFirst.mockResolvedValue({ id: 'older-unknown', status: 'UNKNOWN_RESULT' } as never);
    await expect(h.service.request(h.order.id, command, actor)).resolves.toMatchObject({
      status: 'UNKNOWN_RESULT', sent: false, notificationIntentId: 'older-unknown',
    });
    expect(h.outbox.enqueue).not.toHaveBeenCalled();
  });

  it('does not infer a conversation from the order phone and does not leak bindings', async () => {
    const h = setup();
    const preview = await h.service.getReadiness(h.order.id, actor);
    expect(h.tx.whatsappConversation.findUnique).not.toHaveBeenCalled();
    expect(preview.blockers).toContain('WHATSAPP_CONVERSATION_REQUIRED');
    h.delivery();
    const bound = await h.service.getReadiness(h.order.id, actor);
    expect(h.tx.whatsappConversation.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: h.conversation.id },
    }));
    expect(h.policy.evaluate).toHaveBeenCalledWith({ conversationId: h.conversation.id,
      customerId: h.conversation.customerId, usage: 'deliveryDispatch' });
    for (const privateValue of [h.order.customerPhone, h.conversation.id, h.conversation.customerId, 'account-1']) {
      expect(JSON.stringify(bound)).not.toContain(privateValue);
    }
  });

  it('does not choose between conflicting persisted conversation links', async () => {
    const h = setup(); h.delivery();
    h.order.orderCheckout = { customerId: h.conversation.customerId, sofiaDraft: { conversationId: 'other-conversation' } };
    expect((await h.service.getReadiness(h.order.id, actor)).blockers).toContain('WHATSAPP_BINDING_AMBIGUOUS');
    expect(h.tx.whatsappConversation.findUnique).not.toHaveBeenCalled();
    expect(h.policy.evaluate).not.toHaveBeenCalled();
  });

  it('requires persisted account evidence rather than selecting an account by provider', async () => {
    const h = setup(); h.delivery(); h.conversation.outboundMessages = [];
    expect((await h.service.getReadiness(h.order.id, actor)).blockers).toContain('WHATSAPP_ACCOUNT_BINDING_REQUIRED');
    h.conversation.outboundMessages = [1, 2].map(index => ({ account: { id: `account-${index}`,
      provider: 'qr_gateway', status: 'VERIFIED_RECEIVE_ONLY' } }));
    expect((await h.service.getReadiness(h.order.id, actor)).blockers).toContain('WHATSAPP_ACCOUNT_BINDING_AMBIGUOUS');
  });

  it('blocks changed customer/recipient bindings without searching for a replacement', async () => {
    const h = setup(); h.delivery(); h.conversation.phone = '3000002999';
    expect((await h.service.getReadiness(h.order.id, actor)).blockers).toContain('WHATSAPP_RECIPIENT_BINDING_INVALID');
    expect(h.policy.evaluate).not.toHaveBeenCalled();
  });

  it('does not mistake a new customer phone for the same logical recipient', async () => {
    const h = setup();
    await h.service.request(h.order.id, command, actor);
    const original = h.outbox.enqueue.mock.calls[0]![0].sourceEventId;
    h.order.customerPhone = '3000002999';
    h.tx.notificationIntent.findUnique.mockResolvedValue(null);
    await h.service.request(h.order.id, command, actor);
    expect(h.outbox.enqueue.mock.calls[1]![0].sourceEventId).not.toBe(original);
  });

  it('prepares a named clean pickup message and never treats readiness as a sent message', async () => {
    const h = setup(); h.allowAll();
    const ready = await h.service.getReadiness(h.order.id, actor);
    expect(ready.body).toBe('¡Carlos! 🍔✨ Tu pedido ya está listo para recoger. ¡Te esperamos!');
    expect(ready.sent).toBe(false);
    expect(h.commands.execute).not.toHaveBeenCalled();
  });

  it('stages an intent on SERVIDA only with explicit order-notices flag and never sends', async () => {
    const h = setup(); h.allowAll();
    const old = process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED;
    const oldStartedAt = process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT;
    const oldRecipient = process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256;
    const servedAt = new Date();
    try {
      process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = new Date(servedAt.getTime() - 1000).toISOString();
      process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256 = createHash('sha256').update('573000001999').digest('hex');
      delete process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED;
      expect(await h.service.onTakeawayServed(h.order.id, 4, actor, servedAt)).toEqual({
        status: 'DISABLED', sent: false, reasonCode: 'WHATSAPP_ORDER_NOTICES_DISABLED',
      });
      expect(h.outbox.enqueue).not.toHaveBeenCalled();
      process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED = 'true';
      expect(await h.service.onTakeawayServed(h.order.id, 4, actor, servedAt)).toMatchObject({
        status: 'APPROVAL_PENDING', sent: false,
      });
      expect(h.outbox.enqueue).toHaveBeenCalledTimes(1);
      expect(h.commands.execute).not.toHaveBeenCalled();
      expect(await h.service.onTakeawayServed(h.order.id, 4, actor, servedAt)).toMatchObject({
        status: 'ALREADY_REQUESTED', sent: false,
      });
      expect(h.outbox.enqueue).toHaveBeenCalledTimes(1);
    } finally {
      if (old === undefined) delete process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED;
      else process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED = old;
      if (oldStartedAt === undefined) delete process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT;
      else process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = oldStartedAt;
      if (oldRecipient === undefined) delete process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256;
      else process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256 = oldRecipient;
    }
  });

  it('never queues a second pickup notice after a technical revision or later kitchen round', async () => {
    const h = setup(); h.allowAll();
    const first = await h.service.request(h.order.id, command, actor);
    expect(first.status).toBe('APPROVAL_PENDING');
    h.order.revision = 6;
    h.tx.notificationIntent.findFirst.mockImplementation(async ({ where }) => where?.eventType === 'READY_FOR_PICKUP'
      ? { id: 'intent-1', status: 'PENDING' } : null);
    const second = await h.service.request(h.order.id, {
      ...command, expectedRevision: 6,
    }, actor);
    expect(second).toMatchObject({ status: 'ALREADY_REQUESTED', sent: false });
    expect(h.outbox.enqueue).toHaveBeenCalledTimes(1);
  });

  it('never aborts a served kitchen operation because WhatsApp enqueue fails', async () => {
    const h = setup(); h.allowAll();
    h.outbox.enqueue.mockRejectedValue(new Error('Provider not reachable and private data'));
    const old = process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED;
    const oldStartedAt = process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT;
    const oldRecipient = process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256;
    try {
      process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED = 'true';
      process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = new Date(Date.now() - 1000).toISOString();
      process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256 = createHash('sha256').update('573000001999').digest('hex');
      const status = await h.service.onTakeawayServed(h.order.id, 4, actor, new Date());
      expect(status).toEqual({
        status: 'NOT_REGISTERED', sent: false, reasonCode: 'NOTIFICATION_REGISTRATION_UNCONFIRMED',
      });
      expect(JSON.stringify(status)).not.toContain('private data');
    } finally {
      if (old === undefined) delete process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED;
      else process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED = old;
      if (oldStartedAt === undefined) delete process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT;
      else process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = oldStartedAt;
      if (oldRecipient === undefined) delete process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256;
      else process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256 = oldRecipient;
    }
  });

  it('allows the POS departure fact after SERVIDA without fabricating a rider event', async () => {
    const h = setup(); h.order.type = 'DELIVERY'; h.order.servedAt = new Date();
    const view = await h.service.getReadiness(h.order.id, actor);
    expect(view.body).toContain('va en camino');
    expect(view.blockers).not.toContain('DELIVERY_IN_TRANSIT_EVIDENCE_REQUIRED');
    await h.service.request(h.order.id, { ...command, eventType: 'IN_TRANSIT' }, actor);
    expect(h.outbox.enqueue.mock.calls[0]![0]).toMatchObject({
      eventType: 'IN_TRANSIT', aggregateType: 'ORDER_CUSTOMER_NOTIFICATION', aggregateVersion: 4,
      factEnvelope: expect.objectContaining({ usage: 'deliveryDispatch', orderRevision: 4 }),
    });
    expect(h.order.assignedRiderId).toBeNull();
    h.delivery();
    h.tx.notificationIntent.findFirst.mockImplementation(async ({ where }) =>
      where?.eventType === 'IN_TRANSIT' && !where?.status ? { id: 'intent-1', status: 'SUPPRESSED' } : null);
    await expect(h.service.request(h.order.id, { ...command, eventType: 'IN_TRANSIT' }, actor))
      .resolves.toMatchObject({ status: 'ALREADY_REQUESTED', sent: false });
    expect(h.outbox.enqueue).toHaveBeenCalledTimes(1);
  });

  it.each(['DELIVERED', 'ISSUE', 'IN_TRANSIT'])('rejects SERVIDA as a substitute for incompatible workflow %s', async status => {
    const h = setup(); h.order.type = 'DELIVERY'; h.order.servedAt = new Date();
    h.order.deliveryWorkflowStatus = status;
    expect((await h.service.getReadiness(h.order.id, actor)).blockers)
      .toContain('DELIVERY_IN_TRANSIT_EVIDENCE_REQUIRED');
    expect(h.outbox.enqueue).not.toHaveBeenCalled();
  });

  it('automatically registers a departure notice only when the rollout is enabled', async () => {
    const h = setup(); h.order.type = 'DELIVERY'; h.order.servedAt = new Date();
    const previous = process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED;
    const start = process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT;
    try {
      process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED = 'false';
      expect(await h.service.onDeliveryServed(h.order.id, 4, actor, h.order.servedAt)).toMatchObject({ status: 'DISABLED' });
      expect(h.outbox.enqueue).not.toHaveBeenCalled();
      process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED = 'true';
      process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = new Date(h.order.servedAt.getTime() - 1000).toISOString();
      expect(await h.service.onDeliveryServed(h.order.id, 4, actor, h.order.servedAt)).toMatchObject({ status: 'BLOCKED', sent: false });
      expect(h.outbox.enqueue).toHaveBeenCalledTimes(1);
    } finally {
      if (previous === undefined) delete process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED;
      else process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED = previous;
      if (start === undefined) delete process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT;
      else process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = start;
    }
  });

  it('returns no factual en-camino body for delivery before persisted dispatch', async () => {
    const h = setup(); h.delivery(); h.order.deliveryWorkflowStatus = 'ASSIGNED';
    expect(await h.service.getReadiness(h.order.id, actor)).toMatchObject({ body: '', status: 'BLOCKED',
      blockers: expect.arrayContaining(['DELIVERY_IN_TRANSIT_EVIDENCE_REQUIRED']) });
  });

  it('fails closed for missing workflow evidence and cancellation', async () => {
    const h = setup(); h.delivery(); h.tx.deliveryWorkflowEvent.findUnique.mockResolvedValue(null as never);
    await expect(h.service.request(h.order.id, { ...command, eventType: 'IN_TRANSIT' }, actor))
      .rejects.toMatchObject({ status: 409 });
    h.order.status = 'CANCELLED';
    expect((await h.service.getReadiness(h.order.id, actor)).blockers).toContain('ORDER_CANCELLED');
    expect(h.outbox.enqueue).not.toHaveBeenCalled();
  });

  it('reports transactional policy dependency failures without exposing their error contents', async () => {
    const h = setup(); h.delivery(); h.policy.evaluate.mockRejectedValue(new Error('private-runtime-value'));
    const preview = await h.service.getReadiness(h.order.id, actor);
    expect(preview.blockers).toContain('TRANSACTIONAL_POLICY_UNAVAILABLE');
    expect(JSON.stringify(preview)).not.toContain('private-runtime-value');
  });

  it('refuses to acknowledge an outbox response that is not terminal suppression', async () => {
    const h = setup(); h.outbox.enqueue.mockResolvedValue({ id: 'wrong-intent', status: 'PENDING' });
    await expect(h.service.request(h.order.id, command, actor)).rejects.toMatchObject({ status: 409,
      response: { code: 'CUSTOMER_NOTIFICATION_SUPPRESSION_NOT_CONFIRMED' } });
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it.each([false, true])('propagates actor-audit failure with the same enqueue transaction (allowed=%s)', async allowed => {
    const h = setup(); if (allowed) h.allowAll();
    h.audit.log.mockRejectedValue(new Error('audit unavailable'));
    await expect(h.service.request(h.order.id, command, actor)).rejects.toThrow('audit unavailable');
    expect(h.outbox.enqueue).toHaveBeenCalledWith(expect.objectContaining({ policyOutcome: allowed ? 'ALLOWED' : 'SUPPRESSED',
      factEnvelope: expect.objectContaining({ requestedById: actor.sub }) }), expect.any(Date), h.tx);
  });

  it('returns READY only for verified gates without mutating anything', async () => {
    const h = setup(); h.allowAll();
    await expect(h.service.getReadiness(h.order.id, actor)).resolves.toMatchObject({
      status: 'READY', sent: false, blockers: [], body: expect.stringContaining('listo para recoger'),
    });
    expect(h.outbox.enqueue).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
    expect(h.commands.receive).not.toHaveBeenCalled();
    expect(h.commands.execute).not.toHaveBeenCalled();
  });

  it('enqueues verified ALLOWED facts only for external approval and never executes', async () => {
    const h = setup(); h.allowAll();
    await expect(h.service.request(h.order.id, command, actor)).resolves.toMatchObject({
      status: 'APPROVAL_PENDING', sent: false, notificationIntentId: 'intent-1', blockers: [],
    });
    const input = h.outbox.enqueue.mock.calls[0]![0] as unknown as { factEnvelope: { body: string; bodyHash: string } };
    expect(input).toMatchObject({ policyOutcome: 'ALLOWED', policyReason: null, consentVersion: 2, handoffVersion: 2,
      factEnvelope: { requestedById: actor.sub, conversationId: h.conversation.id, accountId: 'account-1',
        expectedConversationVersion: 2,
        recipientIdentityHash: createHash('sha256').update(h.conversation.phone).digest('hex'),
      } });
    expect(input.factEnvelope.bodyHash).toBe(createHash('sha256').update(input.factEnvelope.body).digest('hex'));
    expect(h.commands.receive).not.toHaveBeenCalled();
    expect(h.commands.execute).not.toHaveBeenCalled();
  });

  it.each(['CHANNEL_DISABLED', 'CHANNEL_PAUSED', 'TRANSACTIONAL_USAGE_DISABLED',
    'TRANSACTIONAL_AUTHORIZATION_BLOCKED', 'TRANSACTIONAL_HANDOFF_BLOCKED'])('cannot enqueue ALLOWED under policy %s', async reasonCode => {
    const h = setup(); h.allowAll();
    h.policy.evaluate.mockResolvedValue({ allowed: false, reasonCode, consentVersion: null, handoffVersion: null });
    await expect(h.service.request(h.order.id, command, actor)).resolves.toMatchObject({ status: 'BLOCKED', sent: false,
      blockers: expect.arrayContaining([reasonCode]) });
    expect(h.outbox.enqueue.mock.calls[0]![0].policyOutcome).toBe('SUPPRESSED');
  });

  it('does not require Sofia runtime when canonical transactional authority allows a request', async () => {
    const h = setup(); h.allowAll();
    h.runtime.getState.mockResolvedValue({ effective: { realSendingEnabled: false, productionEnabled: false },
      globalPaused: false, killSwitchActive: false } as never);
    await expect(h.service.request(h.order.id, command, { ...actor, roles: ['admin'] }))
      .resolves.toMatchObject({ status: 'APPROVAL_PENDING', sent: false });
    expect(h.outbox.enqueue.mock.calls[0]![0].policyOutcome).toBe('ALLOWED');
    expect(h.runtime.getState).not.toHaveBeenCalled();
  });

  it('fails closed when transactional policy cannot be read', async () => {
    const h = setup(); h.allowAll(); h.policy.evaluate.mockRejectedValue(new Error('private-policy-value'));
    const result = await h.service.getReadiness(h.order.id, actor);
    expect(result.status).toBe('BLOCKED');
    expect(result.blockers).toContain('TRANSACTIONAL_POLICY_UNAVAILABLE');
    expect(JSON.stringify(result)).not.toContain('private-policy-value');
  });
});

describe('Customer notification DTO and RBAC', () => {
  it.each([{ confirmed: false }, { confirmed: 'true' }, { expectedRevision: -1 }, { expectedRevision: '4' },
    { expectedRevision: 1.5 }, { eventType: 'DELIVERED' }])('rejects invalid command %j', patch => {
    expect(validateSync(Object.assign(new RequestCustomerNotificationDto(), command, patch)).length).toBeGreaterThan(0);
  });
  it('accepts the explicit minimal command', () => {
    expect(validateSync(Object.assign(new RequestCustomerNotificationDto(), command))).toHaveLength(0);
  });
  it('exposes exactly the agreed routes and delegates without bypassing guards', async () => {
    const service = { getReadiness: jest.fn().mockResolvedValue({ sent: false }),
      request: jest.fn().mockResolvedValue({ status: 'BLOCKED', sent: false }) };
    const controller = new CustomerNotificationController(service as never);
    expect(Reflect.getMetadata(PATH_METADATA, CustomerNotificationController)).toBe('orders');
    expect(Reflect.getMetadata(GUARDS_METADATA, CustomerNotificationController)).toEqual([JwtAuthGuard, RolesGuard]);
    expect(Reflect.getMetadata(PATH_METADATA, controller.readiness)).toBe(':id/customer-notification-readiness');
    expect(Reflect.getMetadata(PATH_METADATA, controller.request)).toBe(':id/customer-notifications');
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, controller.request)).toBe(200);
    await controller.readiness('order-1', actor);
    await controller.request('order-1', command, actor);
    expect(service.getReadiness).toHaveBeenCalledWith('order-1', actor);
    expect(service.request).toHaveBeenCalledWith('order-1', command, actor);
  });

  it('rejects unauthorized direct service calls before reading any order', async () => {
    const h = setup(); const unauthorized = { ...actor, roles: ['waiter'] };
    await expect(h.service.getReadiness(h.order.id, unauthorized)).rejects.toMatchObject({ status: 403 });
    await expect(h.service.request(h.order.id, command, unauthorized)).rejects.toMatchObject({ status: 403 });
    expect(h.tx.orderTicket.findUnique).not.toHaveBeenCalled();
    expect(h.outbox.enqueue).not.toHaveBeenCalled();
  });
  it.each([
    ['admin', ['orders.read', 'orders.update'], true], ['cashier', ['orders.read', 'orders.update'], true],
    ['supervisor', ['orders.read', 'orders.update'], true], ['cashier', ['orders.read'], false],
    ['cashier', ['orders.update'], false], ['waiter', ['orders.read', 'orders.update'], false],
    ['delivery', ['orders.read', 'orders.update'], false],
  ] as const)('enforces guard for %s %j', async (role, permissions, allowed) => {
    const guard = new RolesGuard(new Reflector(), { log: jest.fn() } as never, { setActor: jest.fn() } as never);
    for (const handler of [CustomerNotificationController.prototype.readiness, CustomerNotificationController.prototype.request]) {
      const context = { getHandler: () => handler, getClass: () => CustomerNotificationController,
        switchToHttp: () => ({ getRequest: () => ({ user: { ...actor, roles: [role], permissions: [...permissions] } }) }),
      } as unknown as ExecutionContext;
      if (allowed) await expect(guard.canActivate(context)).resolves.toBe(true);
      else await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 403 });
    }
  });
});

describe('fresh POS pilot orders bind only an exact verified inbound conversation', () => {
  const keys = ['WHATSAPP_ORDER_EVENT_NOTICES_ENABLED', 'WHATSAPP_ORDER_NOTICES_STARTED_AT', 'WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256'] as const;
  const old = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  beforeEach(() => {
    process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED = 'true';
    process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = new Date(Date.now() - 60_000).toISOString();
    process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256 = createHash('sha256').update('573000001999').digest('hex');
  });
  afterEach(() => { for (const k of keys) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } });
  function manual() {
    const h = setup(); h.allowAll(); h.order.whatsappDeliveryOrder = null;
    h.order.servedAt = new Date();
    h.conversation.messages = [{ provider: 'qr_gateway', providerMessageId: 'inbound-1' }];
    h.tx.whatsappInboundEvent.findMany.mockResolvedValue(h.conversation.outboundMessages);
    return h;
  }
  it.each(['TAKEAWAY', 'DELIVERY'])('binds a fresh manual %s order and persists exact identity in its intent', async type => {
    const h = manual(); h.order.type = type;
    const eventType = type === 'TAKEAWAY' ? 'READY_FOR_PICKUP' : 'IN_TRANSIT';
    expect(await h.service.getReadiness(h.order.id, actor)).toMatchObject({status:'READY'});
    await expect(h.service.request(h.order.id, {...command, eventType} as never, actor)).resolves.toMatchObject({status:'APPROVAL_PENDING', sent:false});
    expect(h.outbox.enqueue).toHaveBeenCalledWith(expect.objectContaining({
      conversationId: h.conversation.id, customerId: h.conversation.customerId,
      factEnvelope: expect.objectContaining({ accountId:'account-1', conversationId:h.conversation.id,
        expectedConversationVersion: h.conversation.handoffVersion }),
    }), expect.any(Date), h.tx);
  });
  it('does not look up historical orders or another phone', async () => {
    const h = manual(); h.order.createdAt = new Date(Date.now()-3600_000);
    expect(await h.service.getReadiness(h.order.id, actor)).toMatchObject({status:'BLOCKED'});
    h.order.createdAt = new Date(); h.order.customerPhone = '3000002999';
    expect(await h.service.getReadiness(h.order.id, actor)).toMatchObject({status:'BLOCKED'});
    expect(h.tx.whatsappConversation.findMany).not.toHaveBeenCalled();
  });
  it('blocks ambiguity and outbound-only evidence', async () => {
    const h = manual();
    h.tx.whatsappConversation.findMany.mockResolvedValueOnce([h.conversation, {...h.conversation,id:'other'}]);
    expect(await h.service.getReadiness(h.order.id, actor)).toMatchObject({status:'BLOCKED', blockers:expect.arrayContaining(['WHATSAPP_BINDING_AMBIGUOUS'])});
    h.tx.whatsappInboundEvent.findMany.mockResolvedValue([]);
    expect(await h.service.getReadiness(h.order.id, actor)).toMatchObject({status:'BLOCKED',blockers:expect.arrayContaining(['WHATSAPP_ACCOUNT_BINDING_REQUIRED'])});
  });
});
