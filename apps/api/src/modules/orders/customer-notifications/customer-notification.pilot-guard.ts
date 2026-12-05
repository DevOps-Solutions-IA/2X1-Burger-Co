import { createHash, timingSafeEqual } from 'node:crypto';
import { orderCreatedWithinNoticeRollout, orderNoticeRolloutAllows } from './customer-notification.rollout';
import { normalizeTransactionalPhone } from '../../whatsapp-channel/transactional-documents/whatsapp-transactional-document.service';

/**
 * Explicit, immutable pilot destination fence.
 *
 * During the trial every operational notification must target exactly one
 * preapproved WhatsApp phone. Never derive authority from a customer's
 * free-text phone, a historical order or a room/group.
 *
 * The configured value is SHA-256(canonical E.164 phone without '+').
 * Missing/malformed/mismatched values fail closed, never trigger real sends.
 */
export function isApprovedOperationalTestRecipient(phone: string | null | undefined): boolean {
  const expected = process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256;
  if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) return false;
  // Reject JIDs, group suffixes, injected text and extension notation.
  if (typeof phone !== 'string' || !/^[+\d\s().-]+$/.test(phone)) return false;
  const normalized = normalizeTransactionalPhone(phone);
  if (!normalized) return false;
  const actual = createHash('sha256').update(normalized).digest();
  return timingSafeEqual(actual, Buffer.from(expected, 'hex'));
}

// Only fresh pilot orders may resolve a missing explicit commercial conversation
// link. Existing explicit bindings remain authoritative; never guess among matches.
export function allowsManualOrderConversationLookup(order: {
  createdAt: Date; customerPhone: string | null;
}): boolean {
  return order.createdAt instanceof Date
    && (commercialOrderNoticeMode() ? orderCreatedWithinNoticeRollout(order.createdAt) : orderNoticeRolloutAllows(order.createdAt))
    && isOperationalOrderNoticeRecipient(order.customerPhone);
}


/** Admission only; the signed account grant, command approval, canonical recipient and
 * consent are checked independently by the transaction-bound transport. */
export function commercialOrderNoticeMode(): boolean {
  return process.env.NODE_ENV === 'production'
    && process.env.WHATSAPP_TRANSACTIONAL_COMMERCIAL_ENABLED === 'true'
    && process.env.WHATSAPP_TRANSACTIONAL_LOCAL_CANARY_ENABLED !== 'true'
    && process.env.WHATSAPP_QR_ALLOW_REAL_SEND !== 'true';
}

export function isOperationalOrderNoticeRecipient(phone: string | null | undefined): boolean {
  if (!commercialOrderNoticeMode()) return isApprovedOperationalTestRecipient(phone);
  return typeof phone === 'string' && /^[+\d\s().-]+$/.test(phone)
    && Boolean(normalizeTransactionalPhone(phone));
}
