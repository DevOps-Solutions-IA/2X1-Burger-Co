import type { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { normalizeTransactionalPhone } from './whatsapp-transactional-document.service';

type Client = Pick<Prisma.TransactionClient, 'whatsappConversation' | 'whatsappInboundEvent'>;
export type TransactionalRecipient = Readonly<{
  allowed: true;
  conversationId: string;
  customerId: string | null;
  accountId: string;
  recipientIdentityHash: string;
  expectedConversationVersion: number;
}> | Readonly<{ allowed: false; reasonCode: string }>;

const ACCOUNT_SELECT = { id: true, provider: true, status: true } as const;
const CONVERSATION_SELECT = {
  id: true, phone: true, provider: true, customerId: true, handoffVersion: true,
  outboundMessages: { where: { accountId: { not: null } }, distinct: ['accountId'], take: 2,
    select: { account: { select: ACCOUNT_SELECT } } },
  messages: { where: { direction: 'INBOUND', providerMessageId: { not: null } },
    select: { provider: true, providerMessageId: true } },
} satisfies Prisma.WhatsappConversationSelect;

export async function resolveTransactionalRecipient(client: Client, input: Readonly<{
  conversationIds: readonly string[]; customerId: string | null; phone: string | null;
}>, allowUniquePhoneLookup = false, requireInboundEvidence = false): Promise<TransactionalRecipient> {
  const blocked = (reasonCode: string): TransactionalRecipient => ({ allowed: false, reasonCode });
  const ids = [...new Set(input.conversationIds.filter(Boolean))];
  if (ids.length > 1) return blocked('WHATSAPP_BINDING_AMBIGUOUS');
  const phone = normalizeTransactionalPhone(input.phone);
  if (!phone) return blocked('CUSTOMER_PHONE_REQUIRED');
  let conversation;
  if (ids.length === 1) {
    conversation = await client.whatsappConversation.findUnique({ where: { id: ids[0] }, select: CONVERSATION_SELECT });
  } else if (allowUniquePhoneLookup) {
    // Exact known representations only; no latest-account/phone heuristics.
    const candidates = await client.whatsappConversation.findMany({ where: {
      phone: { in: [...new Set([phone, `+${phone}`, phone.slice(2), input.phone!])] },
    }, take: 2, select: CONVERSATION_SELECT });
    if (candidates.length > 1) return blocked('WHATSAPP_BINDING_AMBIGUOUS');
    conversation = candidates[0];
  }
  if (!conversation) return blocked('WHATSAPP_CONVERSATION_REQUIRED');
  if (normalizeTransactionalPhone(conversation.phone) !== phone
    || (input.customerId !== null && input.customerId !== conversation.customerId)) {
    return blocked('WHATSAPP_RECIPIENT_BINDING_INVALID');
  }
  if (!['qr_gateway', 'hermes'].includes(conversation.provider)) return blocked('WHATSAPP_PROVIDER_UNAVAILABLE');
  const messageIds = conversation.messages.filter(message => message.provider === conversation.provider)
    .flatMap(message => message.providerMessageId ? [message.providerMessageId] : []);
  const inbound = messageIds.length ? await client.whatsappInboundEvent.findMany({ where: {
    provider: conversation.provider, phone: conversation.phone, providerMessageId: { in: messageIds },
    accountId: { not: null }, eventKind: 'INBOUND_MESSAGE', processedAt: { not: null },
  }, distinct: ['accountId'], take: 2, select: { account: { select: ACCOUNT_SELECT } } }) : [];
  if (requireInboundEvidence && (conversation.provider !== 'qr_gateway' || !inbound.some(row => row.account))) {
    return blocked('WHATSAPP_ACCOUNT_BINDING_REQUIRED');
  }
  const accounts = [...conversation.outboundMessages, ...inbound].flatMap(row => row.account ? [row.account] : []);
  const accountIds = [...new Set(accounts.map(account => account.id))];
  if (accountIds.length > 1) return blocked('WHATSAPP_ACCOUNT_BINDING_AMBIGUOUS');
  const account = accounts[0];
  if (!account || accounts.some(value => value.provider !== conversation.provider || value.status !== 'VERIFIED_RECEIVE_ONLY')) {
    return blocked('WHATSAPP_ACCOUNT_BINDING_REQUIRED');
  }
  if (!Number.isSafeInteger(conversation.handoffVersion) || conversation.handoffVersion < 0) {
    return blocked('WHATSAPP_CONVERSATION_VERSION_CONFLICT');
  }
  return { allowed: true, conversationId: conversation.id, customerId: conversation.customerId,
    accountId: account.id, expectedConversationVersion: conversation.handoffVersion,
    recipientIdentityHash: createHash('sha256').update(conversation.phone).digest('hex') };
}
