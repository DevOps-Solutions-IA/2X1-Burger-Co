import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

export const recoveryFinancialEvidenceSelect = {
  orderCheckout: { select: { status: true, paymentIntents: { select: { status: true } } } },
  whatsappDeliveryOrder: { select: { status: true, paymentStatus: true, onlinePaymentProvider: true, providerPaymentId: true } },
} satisfies Prisma.OrderTicketSelect;

type RecoveryEvidence = {
  orderCheckout?: { status: string; paymentIntents?: Array<{ status: string }> } | null;
  whatsappDeliveryOrder?: { status?: string; paymentStatus: string; onlinePaymentProvider?: string | null; providerPaymentId?: string | null } | null;
};

export function requireRecoveryReason(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length < 8) {
    throw new BadRequestException('El motivo de recuperacion debe tener al menos 8 caracteres.');
  }
  return value.trim();
}

// Call only after the shared OrderTicket FOR UPDATE lock. Audit history is append-only evidence.
export async function assertRecoverySaleCycle(
  tx: Prisma.TransactionClient, orderTicketId: string, activeSaleId: string, expectedSaleId: unknown,
) {
  if (expectedSaleId !== undefined) {
    if (typeof expectedSaleId !== 'string' || !expectedSaleId.trim() || expectedSaleId !== activeSaleId) {
      throw new ConflictException({ code: 'STALE_RECOVERY_SALE',
        message: 'STALE_RECOVERY_SALE: el cobro vinculado cambio. Recarga antes de recuperar.' });
    }
    return;
  }
  // Legacy clients remain compatible only for the first recovery; later cycles must be bound.
  // Missing/purged recovery history is not a valid basis for extending legacy compatibility.
  const recovered = await tx.auditLog.findFirst({
    where: { OR: [
      { module: 'orders', action: 'REOPEN', entityId: orderTicketId },
      { module: 'sales', action: 'REOPEN_CONVERTED_ORDER', OR: [
        { newValues: { path: ['orderTicketId'], equals: orderTicketId } },
        { oldValues: { path: ['orderTicketId'], equals: orderTicketId } },
      ] },
    ] }, select: { id: true },
  });
  if (recovered) {
    throw new ConflictException({ code: 'EXPECTED_SALE_ID_REQUIRED',
      message: 'EXPECTED_SALE_ID_REQUIRED: valida el cobro actual antes de otra recuperacion.' });
  }
}

export function assertRecoveryFinancialEvidence(evidence: RecoveryEvidence) {
  const uncertain = new Set(['UNKNOWN_RESULT', 'FINANCIAL_REVIEW_REQUIRED', 'MANUAL_REVIEW']);
  const checkout = evidence.orderCheckout;
  const whatsapp = evidence.whatsappDeliveryOrder;
  if (uncertain.has(checkout?.status ?? '') || checkout?.paymentIntents?.some(intent => uncertain.has(intent.status)) ||
    uncertain.has(whatsapp?.status ?? '') || uncertain.has(whatsapp?.paymentStatus ?? '')) {
    throw new ConflictException({ code: 'FINANCIAL_REVIEW_REQUIRED',
      message: 'FINANCIAL_REVIEW_REQUIRED: el pago requiere revision antes de recuperar la comanda.' });
  }
  // Manual POS reversal cannot silently invalidate another payment authority or refund a provider charge.
  if (checkout) {
    throw new ConflictException({ code: 'CANONICAL_PAYMENT_RECOVERY_REQUIRES_REVIEW',
      message: 'CANONICAL_PAYMENT_RECOVERY_REQUIRES_REVIEW: este pago vinculado requiere gestion financiera supervisada.' });
  }
  if (whatsapp?.providerPaymentId || (whatsapp?.onlinePaymentProvider && whatsapp.onlinePaymentProvider !== 'NONE')) {
    throw new ConflictException({ code: 'PROVIDER_PAYMENT_RECOVERY_REQUIRES_REVIEW',
      message: 'PROVIDER_PAYMENT_RECOVERY_REQUIRES_REVIEW: no se puede revertir un pago externo desde la recuperacion manual.' });
  }
}
