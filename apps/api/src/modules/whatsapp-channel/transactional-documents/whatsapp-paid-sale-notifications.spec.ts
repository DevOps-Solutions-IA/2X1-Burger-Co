import { ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { WHATSAPP_CONTROL_PLANE_SETTING_KEY } from '../../whatsapp-control-plane/whatsapp-control-plane.types';
import { WhatsappPaidSaleNotifications } from './whatsapp-paid-sale-notifications';
import { WhatsappTransactionalDocumentProducer } from './whatsapp-transactional-document-producer.service';

const disabled = {
  invoice: false, paymentReceipt: false, orderReady: false,
  deliveryDispatch: false, cashClose: false, sofia: false,
};
const settings = (requested = disabled) => ({ schemaVersion: 1, revision: 7, requested });

function setup(value: unknown = settings()) {
  const tx = { setting: { findUnique: jest.fn().mockResolvedValue({ value }) } };
  const producer = { enqueueSaleReceipt: jest.fn().mockResolvedValue({ sent: false }),
    enqueuePaymentReceipt: jest.fn().mockResolvedValue({ sent: false }) };
  const hook = new WhatsappPaidSaleNotifications(producer as never);
  const enqueue = () => hook.enqueue('sale-1', 'cashier-1', tx as never);
  return { tx, producer, hook, enqueue };
}

describe('WhatsappPaidSaleNotifications (mock persistence, no DB or transport)', () => {
  it('does nothing when no transactional document was requested', async () => {
    const h = setup();
    await expect(h.enqueue()).resolves.toBeUndefined();
    expect(h.producer.enqueueSaleReceipt).not.toHaveBeenCalled();
    expect(h.producer.enqueuePaymentReceipt).not.toHaveBeenCalled();
    expect(h.tx.setting.findUnique).toHaveBeenCalledWith({
      where: { key: WHATSAPP_CONTROL_PLANE_SETTING_KEY }, select: { value: true },
    });
  });

  it('does nothing when the control-plane setting is absent', async () => {
    const h = setup();
    h.tx.setting.findUnique.mockResolvedValue(null);
    await expect(h.enqueue()).resolves.toBeUndefined();
    expect(h.producer.enqueueSaleReceipt).not.toHaveBeenCalled();
    expect(h.producer.enqueuePaymentReceipt).not.toHaveBeenCalled();
  });

  it.each([
    { invoice: true, paymentReceipt: false, want: 'invoice' },
    { invoice: false, paymentReceipt: true, want: 'paymentReceipt' },
    { invoice: true, paymentReceipt: true, want: 'paymentReceipt' },
  ])('enqueues one paid document for invoice=$invoice/paymentReceipt=$paymentReceipt', async test => {
    const h = setup(settings({ ...disabled, invoice: test.invoice, paymentReceipt: test.paymentReceipt }));
    await h.enqueue();
    const selected = test.want === 'invoice' ? h.producer.enqueueSaleReceipt : h.producer.enqueuePaymentReceipt;
    const other = test.want === 'invoice' ? h.producer.enqueuePaymentReceipt : h.producer.enqueueSaleReceipt;
    expect(selected).toHaveBeenCalledTimes(1);
    expect(selected).toHaveBeenCalledWith('sale-1', 'cashier-1', h.tx);
    expect(selected.mock.calls[0]?.[2]).toBe(h.tx);
    expect(other).not.toHaveBeenCalled();
  });

  it('does not turn unrelated requested capabilities into a paid-sale notification', async () => {
    const h = setup(settings({ ...disabled, sofia: true, cashClose: true, orderReady: true, deliveryDispatch: true }));
    await h.enqueue();
    expect(h.producer.enqueueSaleReceipt).not.toHaveBeenCalled();
    expect(h.producer.enqueuePaymentReceipt).not.toHaveBeenCalled();
  });

  it.each([
    null, 'not-json', {},
    { ...settings(), schemaVersion: 2 },
    { ...settings(), revision: -1 },
    { ...settings(), revision: 1.5 },
    { ...settings(), revision: Number.MAX_SAFE_INTEGER + 1 },
    { ...settings(), requested: { ...disabled, invoice: 'true' } },
    { ...settings(), requested: { invoice: true } },
    { ...settings(), requested: { ...disabled, unexpected: true } },
    { ...settings(), unexpected: true },
  ])('throws fail-closed on corrupt configuration %#', async value => {
    const h = setup(value);
    await expect(h.enqueue()).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(h.enqueue()).rejects.toThrow('WHATSAPP_REQUESTED_CONFIGURATION_UNAVAILABLE');
    expect(h.producer.enqueueSaleReceipt).not.toHaveBeenCalled();
    expect(h.producer.enqueuePaymentReceipt).not.toHaveBeenCalled();
  });

  it('propagates the setting read failure before invoking a producer', async () => {
    const h = setup(settings({ ...disabled, invoice: true }));
    const error = new Error('setting-read-failed');
    h.tx.setting.findUnique.mockRejectedValue(error);
    await expect(h.enqueue()).rejects.toBe(error);
    expect(h.producer.enqueueSaleReceipt).not.toHaveBeenCalled();
    expect(h.producer.enqueuePaymentReceipt).not.toHaveBeenCalled();
  });

  it('awaits the producer inside the caller transaction and propagates failure without invoice fallback', async () => {
    const h = setup(settings({ ...disabled, invoice: true, paymentReceipt: true }));
    let reject!: (error: Error) => void;
    h.producer.enqueuePaymentReceipt.mockReturnValue(new Promise((_resolve, rejectPromise) => { reject = rejectPromise; }));
    let completed = false;
    const result = h.enqueue().finally(() => { completed = true; });
    await Promise.resolve();
    expect(h.producer.enqueuePaymentReceipt).toHaveBeenCalledWith('sale-1', 'cashier-1', h.tx);
    expect(completed).toBe(false);
    const error = new Error('intent-transaction-failed');
    reject(error);
    await expect(result).rejects.toBe(error);
    expect(h.producer.enqueueSaleReceipt).not.toHaveBeenCalled();
  });

  it.each([
    { invoice: true, paymentReceipt: false, eventType: 'SALE_RECEIPT', usage: 'invoice' },
    { invoice: true, paymentReceipt: true, eventType: 'PAYMENT_RECEIPT', usage: 'paymentReceipt' },
  ])('passes the same transaction through the real producer to canonical $eventType facts without Sofia', async test => {
    const phone = '3000001999';
    const canonical = { documentSource: { kind: 'SALE', id: 'sale-1', version: 1 }, documentBindingHash: 'a'.repeat(64) };
    const tx = {
      setting: { findUnique: jest.fn().mockResolvedValue({ value: settings({ ...disabled,
        invoice: test.invoice, paymentReceipt: test.paymentReceipt }) }) },
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      sale: { findUnique: jest.fn().mockResolvedValue({ id: 'sale-1', customerPhone: phone, orderTicket: null }) },
      notificationIntent: { findFirst: jest.fn().mockResolvedValue(null), findUnique: jest.fn().mockResolvedValue(null) },
      whatsappConversation: { findMany: jest.fn().mockResolvedValue([{ id: 'conversation-1', phone,
        customerId: 'customer-1', provider: 'qr_gateway', handoffVersion: 2, messages: [],
        outboundMessages: [{ account: { id: 'account-1', provider: 'qr_gateway', status: 'VERIFIED_RECEIVE_ONLY' } }],
      }]) },
    };
    const prisma = { $transaction: jest.fn() };
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    const documents = { describeSale: jest.fn().mockResolvedValue(canonical),
      generateForIntent: jest.fn(() => { throw new Error('rendering-forbidden'); }) };
    const policy = { evaluate: jest.fn().mockResolvedValue({ allowed: true, reasonCode: 'ALLOWED', consentVersion: null, handoffVersion: 2 }) };
    const outbox = { enqueue: jest.fn().mockResolvedValue({ id: 'intent-1', status: 'PENDING' }) };
    const producer = new WhatsappTransactionalDocumentProducer(prisma as never, audit as never, outbox as never,
      documents as never, policy as never);
    await new WhatsappPaidSaleNotifications(producer).enqueue('sale-1', 'cashier-1', tx as never);

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(documents.generateForIntent).not.toHaveBeenCalled();
    expect(documents.describeSale).toHaveBeenCalledWith('sale-1', tx);
    expect(outbox.enqueue).toHaveBeenCalledTimes(1);
    const [input, now, client] = outbox.enqueue.mock.calls[0]!;
    const body = 'Adjuntamos el comprobante de tu compra con pago confirmado.';
    expect(input).toEqual({
      eventType: test.eventType, sourceEventId: `wa-document:SALE:sale-1:v1:${test.eventType}`,
      aggregateType: 'TRANSACTIONAL_DOCUMENT', aggregateId: 'sale-1', aggregateVersion: 1,
      customerId: 'customer-1', conversationId: 'conversation-1', channel: 'WHATSAPP', purpose: 'SERVICE',
      policyOutcome: 'ALLOWED', policyReason: null, consentVersion: null, handoffVersion: 2,
      expiresAt: expect.any(Date), factEnvelope: {
        documentSource: { kind: 'SALE', id: 'sale-1', version: 1 }, documentBindingHash: 'a'.repeat(64),
        usage: test.usage, body, bodyHash: createHash('sha256').update(body).digest('hex'),
        templateVersion: 'CANONICAL_DOCUMENT_V1', requestedById: 'cashier-1', conversationId: 'conversation-1',
        accountId: 'account-1', recipientIdentityHash: createHash('sha256').update(phone).digest('hex'), expectedConversationVersion: 2,
      },
    });
    expect(now).toBeInstanceOf(Date);
    expect(client).toBe(tx);
    expect(JSON.stringify(input)).not.toMatch(/sofia|draft|systemPrompt/i);
    expect(JSON.stringify(input)).not.toContain(phone);
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({
      action: 'WHATSAPP_DOCUMENT_REQUESTED', metadata: { status: 'APPROVAL_PENDING', notificationIntentId: 'intent-1', sent: false },
    }), tx);
  });
});
