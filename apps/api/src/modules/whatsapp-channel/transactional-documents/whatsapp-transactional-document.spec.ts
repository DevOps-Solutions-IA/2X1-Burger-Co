import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { canonicalTransactionalDocumentBody, WhatsappTransactionalDocumentService } from './whatsapp-transactional-document.service';
import { deterministicNotificationHash } from '../../notifications/domain';

function setup() {
  const sale = { id: 'sale-1', status: 'PAID', total: new Prisma.Decimal(20), number: 'SALE-1',
    payments: [{ id: 'payment-1', amount: new Prisma.Decimal(20), paymentIntentId: null, paymentIntent: null }],
    orderTicket: null };
  const order = { id: 'order-1', type: 'DELIVERY', status: 'OPEN', number: 'ORDER-1', subtotal: '20',
    sale: null, orderCheckout: null };
  const prisma = { sale: { findUnique: jest.fn().mockImplementation(async () => sale) },
    orderTicket: { findUnique: jest.fn().mockImplementation(async () => order) },
    auditLog: { count: jest.fn().mockResolvedValue(1) },
    notificationIntent: { findUnique: jest.fn() } };
  const renderer = { generateReceiptPdf: jest.fn().mockResolvedValue(Buffer.from('%PDF-test')),
    renderCanonicalDeliveryReceiptForIntent: jest.fn().mockResolvedValue(Buffer.from('%PDF-delivery')) };
  const modules = { get: jest.fn().mockReturnValue(renderer) };
  const service = new WhatsappTransactionalDocumentService(prisma as never, modules as never);
  async function intent(kind: 'SALE' | 'DELIVERY_ORDER' = 'SALE', eventType = 'SALE_RECEIPT') {
    const document = kind === 'SALE' ? await service.describeSale('sale-1') : await service.describeOrder('order-1');
    const body = canonicalTransactionalDocumentBody(kind);
    const value = { id: 'intent-1', status: 'COMMAND_PENDING', policyOutcome: 'ALLOWED', channel: 'WHATSAPP', purpose: 'SERVICE',
      eventType, aggregateType: 'TRANSACTIONAL_DOCUMENT', aggregateId: document.documentSource.id,
      aggregateVersion: document.documentSource.version,
      factEnvelope: { ...document, body, bodyHash: createHash('sha256').update(body).digest('hex'),
        usage: eventType === 'PAYMENT_RECEIPT' ? 'paymentReceipt' : 'invoice' }, factHash: '' };
    value.factHash = deterministicNotificationHash(value.factEnvelope);
    prisma.notificationIntent.findUnique.mockResolvedValue(value);
    return value as never;
  }
  return { service, sale, order, prisma, renderer, modules, intent };
}

function transaction(h: ReturnType<typeof setup>) {
  return { ...h.prisma, $queryRaw: jest.fn().mockImplementation(async (sql: { values: unknown[] }) => [{ id: sql.values[0] }]) };
}

describe('private canonical transactional documents (no database)', () => {
  it('returns null for non-document notifications without resolving renderers', async () => {
    const h = setup();
    expect(await h.service.generateForIntent({ eventType: 'READY_FOR_PICKUP' } as never)).toBeNull();
    expect(h.modules.get).not.toHaveBeenCalled();
  });
  it.each(['SALE_RECEIPT', 'INVOICE', 'PAYMENT_RECEIPT'])('renders %s from confirmed canonical Sale', async event => {
    const h = setup(); const input = await h.intent('SALE', event);
    const result = await h.service.generateForIntent(input);
    expect(result).toEqual({ bytes: Buffer.from('%PDF-test'), fileName: 'sale-sale-1-v1.pdf',
      sha256: createHash('sha256').update('%PDF-test').digest('hex') });
    expect(h.renderer.generateReceiptPdf).toHaveBeenCalledWith('sale-1');
  });
  it.each(['PENDING', 'CANCELLED', 'REFUNDED'])('never claims payment for sale %s', async status => {
    const h = setup(); h.sale.status = status;
    await expect(h.service.describeSale('sale-1')).rejects.toThrow('SALE_CONFIRMED_PAYMENT_REQUIRED');
  });
  it('requires actual balanced SalePayments, not a PAID field alone', async () => {
    const h = setup(); h.sale.payments = [];
    await expect(h.service.describeSale('sale-1')).rejects.toThrow('SALE_CONFIRMED_PAYMENT_REQUIRED');
  });
  it.each(['UNKNOWN_RESULT', 'FINANCIAL_REVIEW_REQUIRED', 'PENDING'])('blocks non-confirmed provider evidence %s', async status => {
    const h = setup(); Object.assign(h.sale.payments[0]!, { paymentIntentId: 'pi-1',
      paymentIntent: { id: 'pi-1', status, amount: new Prisma.Decimal(20), currency: 'COP' } });
    await expect(h.service.describeSale('sale-1')).rejects.toThrow('SALE_CONFIRMED_PAYMENT_REQUIRED');
  });
  it('uses commercial delivery version and blocks PAYMENT_RECEIPT for unpaid account', async () => {
    const h = setup(); const input = await h.intent('DELIVERY_ORDER', 'INVOICE');
    expect(await h.service.generateForIntent(input)).toMatchObject({ fileName: 'delivery-order-1-v2.pdf' });
    expect(h.renderer.renderCanonicalDeliveryReceiptForIntent).toHaveBeenCalledWith('order-1');
    const payment = await h.intent('DELIVERY_ORDER', 'PAYMENT_RECEIPT');
    await expect(h.service.generateForIntent(payment)).rejects.toThrow('DOCUMENT_EVENT_SOURCE_INVALID');
  });
  it('blocks stale commercial state before calling any renderer', async () => {
    const h = setup(); const input = await h.intent('DELIVERY_ORDER', 'INVOICE');
    h.prisma.auditLog.count.mockResolvedValue(2);
    await expect(h.service.generateForIntent(input)).rejects.toThrow('DOCUMENT_CANONICAL_BINDING_STALE');
    expect(h.modules.get).not.toHaveBeenCalled();
  });
  it('blocks concurrent commercial changes while rendering', async () => {
    const h = setup(); const input = await h.intent();
    h.renderer.generateReceiptPdf.mockImplementation(async () => { h.sale.number = 'changed'; return Buffer.from('%PDF-test'); });
    await expect(h.service.generateForIntent(input)).rejects.toThrow('DOCUMENT_CANONICAL_BINDING_STALE');
  });
  it('blocks unknown send outcomes and forged client facts', async () => {
    const h = setup(); const input = await h.intent();
    h.prisma.notificationIntent.findUnique.mockResolvedValue({ ...(input as object), status: 'UNKNOWN_RESULT' });
    await expect(h.service.generateForIntent(input)).rejects.toThrow('DOCUMENT_INTENT_NOT_DISPATCHABLE');
    h.prisma.notificationIntent.findUnique.mockResolvedValue(null);
    await expect(h.service.generateForIntent(input)).rejects.toThrow('DOCUMENT_INTENT_NOT_DISPATCHABLE');
    expect(h.modules.get).not.toHaveBeenCalled();
  });
  it('rejects unrecognized document event types rather than falling through to generic text', async () => {
    const h = setup();
    await expect(h.service.generateForIntent({ eventType: 'CLIENT_PAID' } as never)).rejects.toThrow('DOCUMENT_EVENT_UNSUPPORTED');
  });
  it('rejects free-form paid claims for an unpaid canonical account', async () => {
    const h = setup(); const input = await h.intent('DELIVERY_ORDER', 'INVOICE') as unknown as {
      factEnvelope: { body: string; bodyHash: string }; factHash: string };
    input.factEnvelope.body = 'Paid in full';
    input.factEnvelope.bodyHash = createHash('sha256').update(input.factEnvelope.body).digest('hex');
    input.factHash = deterministicNotificationHash(input.factEnvelope);
    await expect(h.service.generateForIntent(input as never)).rejects.toThrow('DOCUMENT_CANONICAL_BODY_REQUIRED');
    expect(h.modules.get).not.toHaveBeenCalled();
  });
  it('rejects tampering with a persisted fact envelope hash', async () => {
    const h = setup(); const input = await h.intent();
    Object.assign(input as object, { factHash: 'c'.repeat(64) });
    await expect(h.service.generateForIntent(input)).rejects.toThrow('DOCUMENT_INTENT_NOT_DISPATCHABLE');
  });
  it('revalidates the rendered source under caller locks and never opens its own transaction', async () => {
    const h = setup(); const input = await h.intent();
    await h.service.generateForIntent(input);
    const tx = transaction(h);
    await expect(h.service.assertCurrentForIntent(input, tx as never)).resolves.toBeUndefined();
    const sql = tx.$queryRaw.mock.calls.map(([query]) => query.strings.join('?')).join('\n');
    expect(sql).toContain('FROM sales'); expect(sql).toContain('FROM sale_payments');
    expect(sql).toContain('FROM sale_items'); expect(sql).toContain('FROM payment_intents');
    expect(sql).toContain('NOWAIT');
  });
  it('blocks an edit committed after rendering but before the source lock/preIO assertion', async () => {
    const h = setup(); const input = await h.intent('DELIVERY_ORDER', 'INVOICE');
    await h.service.generateForIntent(input);
    h.order.subtotal = '25';
    await expect(h.service.assertCurrentForIntent(input, transaction(h) as never)).rejects.toThrow('DOCUMENT_CANONICAL_BINDING_STALE');
  });
  it('uses transaction reads, not root Prisma reads, for the final canonical snapshot', async () => {
    const h = setup(); const input = await h.intent(); const tx = transaction(h);
    tx.sale = { findUnique: jest.fn().mockResolvedValue({ ...h.sale, status: 'CANCELLED' }) };
    await expect(h.service.assertCurrentForIntent(input, tx as never)).rejects.toThrow('SALE_CONFIRMED_PAYMENT_REQUIRED');
  });
  it('fails closed without waiting when a source row is locked by a financial mutation', async () => {
    const h = setup(); const input = await h.intent(); const tx = transaction(h);
    tx.$queryRaw.mockRejectedValue({ code: 'P2010', meta: { code: '55P03' } });
    await expect(h.service.assertCurrentForIntent(input, tx as never)).rejects.toThrow('DOCUMENT_SOURCE_LOCK_UNAVAILABLE');
  });
});
