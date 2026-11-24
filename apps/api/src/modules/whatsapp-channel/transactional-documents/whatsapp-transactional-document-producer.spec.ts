import { WhatsappTransactionalDocumentProducer } from './whatsapp-transactional-document-producer.service';

function setup() {
  const order = { id: 'order-1', type: 'DELIVERY', status: 'OPEN', customerPhone: '3000001999', sale: null,
    whatsappDeliveryOrder: { conversationId: 'conv-1' }, orderCheckout: { customerId: 'customer-1', sofiaDraft: null } };
  const sale = { id: 'sale-1', customerPhone: order.customerPhone, orderTicket: order };
  const account = { id: 'account-1', provider: 'qr_gateway', status: 'VERIFIED_RECEIVE_ONLY' };
  const tx = { $queryRaw: jest.fn(), $executeRaw: jest.fn(), orderTicket: { findUnique: jest.fn().mockResolvedValue(order) },
    sale: { findUnique: jest.fn().mockResolvedValue(sale) }, notificationIntent: {
      findFirst: jest.fn().mockResolvedValue(null), findUnique: jest.fn().mockResolvedValue(null) },
    whatsappConversation: { findUnique: jest.fn().mockResolvedValue({ id: 'conv-1', phone: '3000001999',
      customerId: 'customer-1', provider: 'qr_gateway', handoffVersion: 2, messages: [], outboundMessages: [{ account }] }),
      findMany: jest.fn() }, whatsappInboundEvent: { findMany: jest.fn() } };
  const prisma = { $transaction: jest.fn().mockImplementation(async fn => fn(tx)) };
  const documents = { describeSale: jest.fn().mockResolvedValue({ documentSource: { kind: 'SALE', id: 'sale-1', version: 1 },
    documentBindingHash: 'a'.repeat(64) }), describeOrder: jest.fn().mockResolvedValue({
      documentSource: { kind: 'DELIVERY_ORDER', id: 'order-1', version: 3 }, documentBindingHash: 'b'.repeat(64) }) };
  const outbox = { enqueue: jest.fn().mockImplementation(async input => ({ id: 'intent-1', ...input,
    status: input.policyOutcome === 'ALLOWED' ? 'PENDING' : 'SUPPRESSED' })) };
  const audit = { log: jest.fn() };
  const policy = { evaluate: jest.fn().mockResolvedValue({ allowed: true, reasonCode: 'ALLOWED', consentVersion: 1, handoffVersion: 2 }) };
  const service = new WhatsappTransactionalDocumentProducer(prisma as never, audit as never, outbox as never,
    documents as never, policy as never);
  return { service, prisma, tx, documents, outbox, policy, audit, order, sale };
}

describe('transactional document producers (no database)', () => {
  it('enqueues canonical Sale receipt facts and audit in one transaction, without rendering/sending', async () => {
    const h = setup();
    expect(await h.service.enqueueSaleReceipt('sale-1', 'actor-1')).toMatchObject({
      status: 'APPROVAL_PENDING', notificationIntentId: 'intent-1', sent: false });
    expect(h.outbox.enqueue).toHaveBeenCalledWith(expect.objectContaining({ eventType: 'SALE_RECEIPT',
      aggregateType: 'TRANSACTIONAL_DOCUMENT', aggregateId: 'sale-1', aggregateVersion: 1,
      policyOutcome: 'ALLOWED', factEnvelope: expect.objectContaining({ usage: 'invoice',
        documentSource: { kind: 'SALE', id: 'sale-1', version: 1 }, documentBindingHash: 'a'.repeat(64),
        accountId: 'account-1', expectedConversationVersion: 2 }) }), expect.any(Date), h.tx);
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'actor-1',
      action: 'WHATSAPP_DOCUMENT_REQUESTED' }), h.tx);
  });
  it('enqueues unpaid Delivery account using commercial version only', async () => {
    const h = setup(); await h.service.enqueueOrderReceipt('order-1', 'actor-1');
    expect(h.outbox.enqueue).toHaveBeenCalledWith(expect.objectContaining({ eventType: 'INVOICE', aggregateVersion: 3,
      factEnvelope: expect.objectContaining({ documentSource: { kind: 'DELIVERY_ORDER', id: 'order-1', version: 3 } }) }),
    expect.any(Date), h.tx);
  });
  it('uses the caller transaction atomically without opening a nested transaction', async () => {
    const h = setup();
    await h.service.enqueueSaleReceipt('sale-1', 'actor-1', h.tx as never);
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
    expect(h.documents.describeSale).toHaveBeenCalledWith('sale-1', h.tx);
    expect(h.outbox.enqueue).toHaveBeenCalledWith(expect.any(Object), expect.any(Date), h.tx);
    expect(h.audit.log).toHaveBeenCalledWith(expect.any(Object), h.tx);
  });
  it('produces PAYMENT_RECEIPT under separate paymentReceipt usage within caller transaction', async () => {
    const h = setup();
    await h.service.enqueuePaymentReceipt('sale-1', 'actor-1', h.tx as never);
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
    expect(h.policy.evaluate).toHaveBeenCalledWith({ conversationId: 'conv-1', customerId: 'customer-1', usage: 'paymentReceipt' });
    expect(h.outbox.enqueue).toHaveBeenCalledWith(expect.objectContaining({ eventType: 'PAYMENT_RECEIPT',
      factEnvelope: expect.objectContaining({ usage: 'paymentReceipt' }) }), expect.any(Date), h.tx);
  });
  it('accepts explicit cashier phone only for phone-less Sale with unique verified conversation, without mutating history', async () => {
    const h = setup(); Object.assign(h.sale, { customerPhone: null, orderTicket: null });
    const conversation = await h.tx.whatsappConversation.findUnique();
    h.tx.whatsappConversation.findUnique.mockClear();
    h.tx.whatsappConversation.findMany.mockResolvedValue([conversation]);
    const before = JSON.stringify(h.sale);
    expect(await h.service.enqueueSaleReceipt('sale-1', 'actor-1', undefined, { recipientPhone: '3000001999' }))
      .toMatchObject({ status: 'APPROVAL_PENDING', sent: false });
    expect(h.tx.whatsappConversation.findMany).toHaveBeenCalled();
    expect(h.policy.evaluate).toHaveBeenCalled();
    expect(JSON.stringify(h.sale)).toBe(before);
    expect(JSON.stringify(h.outbox.enqueue.mock.calls)).not.toContain('3000001999');
  });
  it('blocks explicit phone different from stored Sale phone before enqueueing', async () => {
    const h = setup();
    expect(await h.service.enqueueSaleReceipt('sale-1', 'actor-1', undefined, { recipientPhone: '3000002999' }))
      .toMatchObject({ status: 'BLOCKED', reasonCode: 'DOCUMENT_RECIPIENT_OVERRIDE_MISMATCH', sent: false });
    expect(h.outbox.enqueue).not.toHaveBeenCalled(); expect(h.policy.evaluate).not.toHaveBeenCalled();
    expect(h.audit.log).toHaveBeenCalled();
  });
  it('accepts equivalent normalized phone but never bypasses canonical account binding', async () => {
    const h = setup();
    const conversation = await h.tx.whatsappConversation.findUnique(); conversation.outboundMessages = [];
    expect(await h.service.enqueueSaleReceipt('sale-1', 'actor-1', undefined, { recipientPhone: '+573000001999' }))
      .toMatchObject({ status: 'BLOCKED', reasonCode: 'WHATSAPP_ACCOUNT_BINDING_REQUIRED', sent: false });
    expect(h.policy.evaluate).not.toHaveBeenCalled();
  });
  it('resolves paid order through its canonical Sale, not order status alone', async () => {
    const h = setup(); Object.assign(h.order, { status: 'PAID', sale: { id: 'sale-1' } });
    await h.service.enqueueOrderReceipt('order-1', 'actor-1');
    expect(h.documents.describeSale).toHaveBeenCalledWith('sale-1', h.tx);
    expect(h.documents.describeOrder).not.toHaveBeenCalled();
  });
  it('blocks missing financial evidence with sanitized audit and no fake intent', async () => {
    const h = setup(); h.documents.describeSale.mockRejectedValue(new Error('SALE_CONFIRMED_PAYMENT_REQUIRED'));
    expect(await h.service.enqueueSaleReceipt('sale-1', 'actor-1')).toMatchObject({ status: 'BLOCKED',
      reasonCode: 'SALE_CONFIRMED_PAYMENT_REQUIRED', notificationIntentId: null, sent: false });
    expect(h.outbox.enqueue).not.toHaveBeenCalled(); expect(h.audit.log).toHaveBeenCalled();
  });
  it('never retries UNKNOWN_RESULT even at a newer commercial version', async () => {
    const h = setup(); h.tx.notificationIntent.findFirst.mockResolvedValue({ id: 'unknown-1', status: 'UNKNOWN_RESULT' });
    expect(await h.service.enqueueOrderReceipt('order-1', 'actor-1')).toMatchObject({
      status: 'UNKNOWN_RESULT', notificationIntentId: 'unknown-1', sent: false });
    expect(h.outbox.enqueue).not.toHaveBeenCalled();
  });
  it('checks UNKNOWN_RESULT across canonical order and Sale, not only the new receipt ID', async () => {
    const h = setup();
    await h.service.enqueueSaleReceipt('sale-1', 'actor-1');
    expect(h.tx.notificationIntent.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      aggregateId: { in: ['sale-1', 'order-1'] }, status: 'UNKNOWN_RESULT',
    }) }));
  });
  it('suppresses conflicting stored Sale/order phone identities without calling policy', async () => {
    const h = setup(); h.order.customerPhone = '3000002999';
    expect(await h.service.enqueueSaleReceipt('sale-1', 'actor-1')).toMatchObject({ status: 'BLOCKED',
      reasonCode: 'WHATSAPP_RECIPIENT_BINDING_INVALID', sent: false });
    expect(h.policy.evaluate).not.toHaveBeenCalled();
  });
  it('persists SUPPRESSED on denied policy and never invents consent versions', async () => {
    const h = setup(); h.policy.evaluate.mockResolvedValue({ allowed: false, reasonCode: 'CHANNEL_PAUSED',
      consentVersion: null, handoffVersion: null } as never);
    expect(await h.service.enqueueSaleReceipt('sale-1', 'actor-1')).toMatchObject({ status: 'BLOCKED', sent: false });
    expect(h.outbox.enqueue).toHaveBeenCalledWith(expect.objectContaining({ policyOutcome: 'SUPPRESSED',
      policyReason: 'CHANNEL_PAUSED', consentVersion: null, handoffVersion: null }), expect.any(Date), h.tx);
  });
  it('does not enqueue again for an already requested canonical document', async () => {
    const h = setup(); h.tx.notificationIntent.findUnique.mockResolvedValue({ id: 'existing-1', status: 'PENDING' });
    expect(await h.service.enqueueSaleReceipt('sale-1', 'actor-1')).toMatchObject({ status: 'ALREADY_REQUESTED', sent: false });
    expect(h.outbox.enqueue).not.toHaveBeenCalled();
  });
  it.each(['PENDING', 'SUPPRESSED', 'SUCCEEDED', 'UNKNOWN_RESULT'])('does not send duplicate paid PDF across invoice/paymentReceipt usages (%s)', async status => {
    const h = setup();
    h.tx.notificationIntent.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'other-usage-1', status });
    expect(await h.service.enqueueSaleReceipt('sale-1', 'actor-1')).toMatchObject({
      status: status === 'UNKNOWN_RESULT' ? 'UNKNOWN_RESULT' : 'ALREADY_REQUESTED',
      notificationIntentId: 'other-usage-1', sent: false });
    expect(h.tx.notificationIntent.findFirst).toHaveBeenNthCalledWith(2, expect.objectContaining({ where: {
      aggregateType: 'TRANSACTIONAL_DOCUMENT', aggregateId: 'sale-1', aggregateVersion: 1,
      eventType: { in: ['SALE_RECEIPT', 'PAYMENT_RECEIPT'] }, channel: 'WHATSAPP', purpose: 'SERVICE',
    } }));
    expect(h.outbox.enqueue).not.toHaveBeenCalled(); expect(h.audit.log).toHaveBeenCalled();
  });
  it('blocks cash close precisely because no verified group authority is available', async () => {
    const h = setup(); expect(await h.service.enqueueCashClose('session-1', 'actor-1')).toMatchObject({
      status: 'BLOCKED', reasonCode: 'CASH_CLOSE_VERIFIED_GROUP_AUTHORITY_UNAVAILABLE', sent: false });
    expect(h.outbox.enqueue).not.toHaveBeenCalled(); expect(h.audit.log).toHaveBeenCalled();
  });
  it('propagates audit failure so the intent transaction cannot silently succeed', async () => {
    const h = setup(); h.audit.log.mockRejectedValue(new Error('audit-unavailable'));
    await expect(h.service.enqueueSaleReceipt('sale-1', 'actor-1')).rejects.toThrow('audit-unavailable');
  });
});
