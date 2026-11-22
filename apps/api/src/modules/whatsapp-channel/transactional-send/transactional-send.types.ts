import { createHash } from 'node:crypto';

export type ApprovedWhatsappDocument = Readonly<{ bytes: Buffer; fileName: string; sha256: string }>;
export type ApprovedWhatsappSendInput = Readonly<{
  commandId: string;
  outboundMessageId: string;
  to: string;
  body: string;
  document?: ApprovedWhatsappDocument;
}>;
export type ApprovedWhatsappSendResult = Readonly<{
  code: 'WHATSAPP_SENT' | 'WHATSAPP_UNKNOWN_RESULT';
  providerMessageId: string | null;
  acceptedAt: Date | null;
  retryable: false;
  unknownResult: boolean;
}>;

export function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export function transactionalPayloadHash(binding: Readonly<{
  outboundMessageId: string;
  conversationId: string;
  recipientIdentityHash: string;
  purpose: string;
  bodyHash: string;
  accountId: string;
  notificationIntentId: string;
  notificationFactHash: string;
  usage: string;
}>): string {
  return sha256(JSON.stringify(Object.fromEntries(
    Object.entries(binding).sort(([left], [right]) => left.localeCompare(right)),
  )));
}
