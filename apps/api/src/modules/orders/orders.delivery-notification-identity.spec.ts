import 'reflect-metadata';
import { OrdersService } from './orders.service';
import { createHash } from 'node:crypto';

const previousEnabled = process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED;
const previousStart = process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT;
const previousRecipient = process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256;
beforeAll(() => {
  process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED = 'true';
  process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = new Date(Date.now() - 1000).toISOString();
  process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256 = createHash('sha256').update('573000001999').digest('hex');
});
afterAll(() => {
  if (previousEnabled === undefined) delete process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED;
  else process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED = previousEnabled;
  if (previousStart === undefined) delete process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT;
  else process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = previousStart;
  if (previousRecipient === undefined) delete process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256;
  else process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256 = previousRecipient;
});

function setup(existing: unknown) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    notificationIntent: { findUnique: jest.fn().mockResolvedValue(existing), findFirst: jest.fn().mockResolvedValue(null) },
    orderTicket: { findUnique: jest.fn().mockResolvedValue(null) },
    whatsappConversation: { findUnique: jest.fn() },
    whatsappInboundEvent: { findMany: jest.fn().mockResolvedValue([]) },
    whatsappProviderAccount: { findFirst: jest.fn(() => { throw new Error('GLOBAL_ACCOUNT_LOOKUP_FORBIDDEN'); }) },
  };
  const prisma = { $transaction: jest.fn().mockImplementation(async callback => callback(tx)) };
  const outbox = { enqueue: jest.fn().mockResolvedValue({ id: 'notification-1' }) };
  const service = new OrdersService(prisma as never, {} as never, {} as never, {} as never,
    {} as never, {} as never, {} as never, outbox as never);
  const run = (toStatus = 'IN_TRANSIT') => (service as unknown as { enqueueDeliveryWorkflowNotification(input: unknown): Promise<void> })
    .enqueueDeliveryWorkflowNotification({ event: { id: 'event-1', toStatus, version: 3, createdAt: new Date() },
      order: { id: 'order-1', number: 'DOM-1', customerName: 'Carlos Pérez' } });
  return { run, tx, outbox };
}

it('automatic producer reuses the canonical event intent even when manual suppression won first', async () => {
  const h = setup({ id: 'manual-first', status: 'SUPPRESSED', aggregateId: 'order-1', aggregateVersion: 3, eventType: 'IN_TRANSIT' });
  await h.run();
  expect(h.tx.$queryRaw).toHaveBeenCalledTimes(1);
  expect(h.outbox.enqueue).not.toHaveBeenCalled();
  expect(h.tx.orderTicket.findUnique).not.toHaveBeenCalled();
});

function bind(h: ReturnType<typeof setup>) {
  const order = { customerPhone: '3000001999', whatsappDeliveryOrder: { conversationId: 'conversation-1' },
    orderCheckout: { customerId: 'customer-1', sofiaDraft: { conversationId: 'conversation-1' } } };
  const account = { id: 'account-1', provider: 'qr_gateway', status: 'VERIFIED_RECEIVE_ONLY' };
  const conversation = { id: 'conversation-1', customerId: 'customer-1', phone: '573000001999',
    provider: 'qr_gateway', handoffVersion: 4, messages: [] as { provider: string; providerMessageId: string }[],
    outboundMessages: [{ account }] };
  h.tx.orderTicket.findUnique.mockResolvedValue(order);
  h.tx.whatsappConversation.findUnique.mockResolvedValue(conversation);
  return { order, account, conversation };
}

it('dispatch binds only the exact verified conversation account and carries usage in the same event identity', async () => {
  const h = setup(null); const b = bind(h); const before = JSON.stringify(b);
  await h.run();
  expect(h.outbox.enqueue).toHaveBeenCalledWith(expect.objectContaining({
    eventType: 'IN_TRANSIT', sourceEventId: 'event-1', aggregateVersion: 3, policyOutcome: 'ALLOWED',
    conversationId: 'conversation-1', customerId: 'customer-1', factEnvelope: expect.objectContaining({
      usage: 'deliveryDispatch', accountId: 'account-1', conversationId: 'conversation-1',
      expectedConversationVersion: 4, recipientIdentityHash: createHash('sha256').update(b.conversation.phone).digest('hex'),
    }),
  }), expect.any(Date), h.tx);
  expect(h.tx.whatsappProviderAccount.findFirst).not.toHaveBeenCalled();
  expect(h.outbox.enqueue.mock.calls[0]![0].factEnvelope.body)
    .toBe('¡Carlos! 🛵💨 Tu pedido va en camino. ¡Muy pronto estará contigo!');
  expect(JSON.stringify(b)).toBe(before);
});

it('uses a persisted inbound account association when no prior outbound account exists', async () => {
  const h = setup(null); const b = bind(h); b.conversation.outboundMessages = [];
  b.conversation.messages.push({ provider: 'qr_gateway', providerMessageId: 'inbound-1' });
  h.tx.whatsappInboundEvent.findMany.mockResolvedValue([{ account: b.account }]);
  await h.run();
  expect(h.outbox.enqueue).toHaveBeenCalledWith(expect.objectContaining({ policyOutcome: 'ALLOWED',
    factEnvelope: expect.objectContaining({ accountId: 'account-1', usage: 'deliveryDispatch' }) }), expect.any(Date), h.tx);
  expect(h.tx.whatsappProviderAccount.findFirst).not.toHaveBeenCalled();
});

it.each(['conflicting-links', 'recipient-mismatch', 'customer-mismatch', 'unverified-account', 'missing-account', 'ambiguous-account'])(
  'suppresses dispatch instead of guessing canonical binding: %s', async scenario => {
  const h = setup(null); const b = bind(h);
  if (scenario === 'conflicting-links') b.order.orderCheckout.sofiaDraft.conversationId = 'another-conversation';
  if (scenario === 'recipient-mismatch') b.conversation.phone = '573000002999';
  if (scenario === 'customer-mismatch') b.conversation.customerId = 'another-customer';
  if (scenario === 'unverified-account') b.account.status = 'DISABLED';
  if (scenario === 'missing-account') b.conversation.outboundMessages = [];
  if (scenario === 'ambiguous-account') b.conversation.outboundMessages.push({ account: { ...b.account, id: 'another-account' } });
  await h.run();
  expect(h.outbox.enqueue).toHaveBeenCalledWith(expect.objectContaining({ policyOutcome: 'SUPPRESSED',
    factEnvelope: expect.objectContaining({ notificationBindingAvailable: false, usage: 'deliveryDispatch' }) }), expect.any(Date), h.tx);
  expect(h.tx.whatsappProviderAccount.findFirst).not.toHaveBeenCalled();
});

it.each(['ASSIGNED', 'DELIVERED', 'ISSUE'])(
  'does not issue unrelated automated WhatsApp notifications when workflow becomes %s', async status => {
  const h = setup(null); bind(h);
  await h.run(status);
  expect(h.outbox.enqueue).not.toHaveBeenCalled();
  expect(h.tx.whatsappProviderAccount.findFirst).not.toHaveBeenCalled();
});

it('does not create outbound delivery intents without a verified test recipient phone', async () => {
  const h = setup(null);
  await h.run();
  expect(h.outbox.enqueue).not.toHaveBeenCalled();
  expect(h.tx.whatsappProviderAccount.findFirst).not.toHaveBeenCalled();
});

it('an existing event intent with a mismatched aggregate cannot be silently accepted', async () => {
  const h = setup({ id: 'conflict', aggregateId: 'another-order', aggregateVersion: 3, eventType: 'IN_TRANSIT' });
  await expect(h.run()).rejects.toMatchObject({ status: 409 });
  expect(h.outbox.enqueue).not.toHaveBeenCalled();
});

it('does not replay an old IN_TRANSIT event after rollout or with missing explicit launch', async () => {
  const oldDate = process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT;
  const h = setup(null); bind(h);
  try {
    process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = new Date(Date.now() + 60_000).toISOString();
    await h.run();
    expect(h.outbox.enqueue).not.toHaveBeenCalled();
    expect(h.tx.$queryRaw).not.toHaveBeenCalled();
    delete process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT;
    await h.run();
    expect(h.outbox.enqueue).not.toHaveBeenCalled();
  } finally {
    if (oldDate === undefined) delete process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT;
    else process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = oldDate;
  }
});

it('a prior SERVIDA departure notice prevents a second notice at workflow dispatch', async () => {
  const h = setup(null); bind(h);
  h.tx.notificationIntent.findFirst.mockResolvedValue({ id: 'kitchen-notice' } as never);
  await h.run();
  expect(h.outbox.enqueue).not.toHaveBeenCalled();
  expect(h.tx.orderTicket.findUnique).not.toHaveBeenCalled();
});
