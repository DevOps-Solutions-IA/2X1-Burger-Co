import { z } from 'zod';
import type { NotificationIntent } from '@prisma/client';
import { deterministicNotificationHash } from '../../notifications/domain';
import { CASH_CLOSE_GROUP_BODY } from '../transactional-documents/whatsapp-cash-close-source.service';

export const CASH_CLOSE_GROUP_AGGREGATE = 'CASH_CLOSE_GROUP';
export const CASH_CLOSE_GROUP_TARGET = 'WhatsappCashCloseIntent';
export const CASH_CLOSE_GROUP_SCOPE = 'whatsapp_transactional:cashClose';
const opaqueId = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const cashCloseGroupFactsSchema = z.strictObject({
  schemaVersion: z.literal(1), usage: z.literal('cashClose'),
  source: z.strictObject({ cashSessionId: opaqueId, snapshotId: opaqueId,
    snapshotHash: hash, closedAt: z.iso.datetime() }),
  selection: z.strictObject({ revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), groupHash: hash, accountHash: hash }),
  accountId: opaqueId, body: z.literal(CASH_CLOSE_GROUP_BODY),
});
export type CashCloseGroupFacts = z.infer<typeof cashCloseGroupFactsSchema>;
export function cashCloseGroupFacts(intent: NotificationIntent): CashCloseGroupFacts {
  if (intent.aggregateType !== CASH_CLOSE_GROUP_AGGREGATE || intent.eventType !== 'CASH_CLOSE'
    || intent.channel !== 'WHATSAPP' || intent.purpose !== 'SERVICE' || intent.policyOutcome !== 'ALLOWED'
    || intent.customerId !== null || intent.conversationId !== null || intent.outboundMessageId !== null
    || intent.consentVersion !== null || intent.handoffVersion !== null || !intent.expiresAt
    || deterministicNotificationHash(intent.factEnvelope) !== intent.factHash) throw Error('CASH_CLOSE_GROUP_INTENT_INVALID');
  const facts = cashCloseGroupFactsSchema.parse(intent.factEnvelope);
  if (intent.aggregateId !== facts.source.cashSessionId || intent.aggregateVersion !== facts.selection.revision
    || intent.sourceEventId !== `cash-close:${facts.source.cashSessionId}`
    || facts.source.snapshotId !== `cash-close-${facts.source.cashSessionId}`) throw Error('CASH_CLOSE_GROUP_INTENT_BINDING_INVALID');
  return facts;
}
export function cashCloseGroupCommandPayload(intent: NotificationIntent) {
  const facts = cashCloseGroupFacts(intent);
  return { intentId: intent.id, factHash: intent.factHash, groupHash: facts.selection.groupHash,
    accountId: facts.accountId, sourceHash: facts.source.snapshotHash, usage: facts.usage };
}
