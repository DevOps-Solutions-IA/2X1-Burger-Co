import { assertRecoveryFinancialEvidence, assertRecoverySaleCycle, requireRecoveryReason } from './order-recovery.policy';
import type { Prisma } from '@prisma/client';

describe('Financial recovery policy is stronger than UI visibility', () => {
  it('permits an ordinary manual POS order without provider/canonical bindings', () => {
    expect(() => assertRecoveryFinancialEvidence({ orderCheckout: null, whatsappDeliveryOrder: null })).not.toThrow();
  });
  it('requires a meaningful trimmed reason in services, not only DTO/UI validation', () => {
    for (const reason of ['', '        ', ' abc ', undefined]) expect(() => requireRecoveryReason(reason)).toThrow();
    expect(requireRecoveryReason('  Correccion autorizada  ')).toBe('Correccion autorizada');
  });
  it.each(['UNKNOWN_RESULT', 'FINANCIAL_REVIEW_REQUIRED'])('blocks %s without an automatic financial retry', status => {
    expect(() => assertRecoveryFinancialEvidence({ orderCheckout: { status, paymentIntents: [] } })).toThrow('FINANCIAL_REVIEW_REQUIRED');
    expect(() => assertRecoveryFinancialEvidence({ orderCheckout: { status: 'PAID', paymentIntents: [{ status }] } })).toThrow('FINANCIAL_REVIEW_REQUIRED');
    expect(() => assertRecoveryFinancialEvidence({ whatsappDeliveryOrder: { status, paymentStatus: status } })).toThrow('FINANCIAL_REVIEW_REQUIRED');
  });
  it('does not reverse a canonical or provider-backed payment using a manual POS stock/cash undo', () => {
    expect(() => assertRecoveryFinancialEvidence({ orderCheckout: { status: 'PAID', paymentIntents: [{ status: 'SUCCEEDED' }] } }))
      .toThrow('CANONICAL_PAYMENT_RECOVERY_REQUIRES_REVIEW');
    expect(() => assertRecoveryFinancialEvidence({ whatsappDeliveryOrder: { status: 'CONFIRMED', paymentStatus: 'PAID', onlinePaymentProvider: 'BOLD', providerPaymentId: 'controlled-id' } }))
      .toThrow('PROVIDER_PAYMENT_RECOVERY_REQUIRES_REVIEW');
  });

  it('binds recovery to the active sale and rejects null/empty rather than treating them as legacy', async () => {
    const findFirst = jest.fn();
    const tx = { auditLog: { findFirst } } as unknown as Prisma.TransactionClient;
    await expect(assertRecoverySaleCycle(tx, 'order', 'sale-2', 'sale-2')).resolves.toBeUndefined();
    for (const expected of ['sale-1', '', '  ', null]) {
      await expect(assertRecoverySaleCycle(tx, 'order', 'sale-2', expected)).rejects.toMatchObject({ status: 409 });
    }
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('permits an unbound legacy first recovery only when durable history has no prior recovery', async () => {
    const findFirst = jest.fn().mockResolvedValue(null);
    const tx = { auditLog: { findFirst } } as unknown as Prisma.TransactionClient;
    await expect(assertRecoverySaleCycle(tx, 'order', 'sale-1', undefined)).resolves.toBeUndefined();
    findFirst.mockResolvedValue({ id: 'prior-recovery' });
    await expect(assertRecoverySaleCycle(tx, 'order', 'sale-2', undefined))
      .rejects.toThrow('EXPECTED_SALE_ID_REQUIRED');
    const query = JSON.stringify(findFirst.mock.calls[0]![0]);
    expect(query).toContain('REOPEN_CONVERTED_ORDER');
    expect(query).toContain('REOPEN');
    expect(query).toContain('orderTicketId');
  });
});
