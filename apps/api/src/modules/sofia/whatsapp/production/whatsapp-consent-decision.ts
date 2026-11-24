import { CustomerConsentStatus, SofiaMemoryConsentState, type Prisma } from '@prisma/client';
import type { ConsentDecision } from './whatsapp-production.types';

/** Canonical consent decision; accepts the send fence's transaction without a parallel policy. */
export async function readWhatsappConsentDecision(
  client: Pick<Prisma.TransactionClient, 'customerConsent' | 'sofiaCustomerMemory'>,
  customerId: string | null, purpose: 'SERVICE' | 'MARKETING',
): Promise<ConsentDecision> {
  const evaluatedAt = new Date();
  if (!customerId) {
    return { allowed: purpose === 'SERVICE', purpose, version: null,
      reasonCode: purpose === 'SERVICE' ? 'SERVICE_CONTEXT_ALLOWED' : 'MARKETING_CONSENT_REQUIRED', evaluatedAt };
  }
  const [latest, memory] = await Promise.all([
    client.customerConsent.findFirst({ where: { customerId, purpose, channel: 'WHATSAPP' },
      orderBy: [{ version: 'desc' }, { createdAt: 'desc' }] }),
    client.sofiaCustomerMemory.findUnique({ where: { customerId }, select: { consentState: true } }),
  ]);
  if (memory?.consentState === SofiaMemoryConsentState.OPTED_OUT) {
    return { allowed: false, purpose, version: latest?.version ?? null, reasonCode: 'CUSTOMER_OPTED_OUT', evaluatedAt };
  }
  if (latest?.status === CustomerConsentStatus.REVOKED) {
    return { allowed: false, purpose, version: latest.version, reasonCode: 'CONSENT_REVOKED', evaluatedAt };
  }
  if (latest?.status === CustomerConsentStatus.GRANTED) {
    return { allowed: true, purpose, version: latest.version, reasonCode: 'CONSENT_GRANTED', evaluatedAt };
  }
  return { allowed: purpose === 'SERVICE', purpose, version: null,
    reasonCode: purpose === 'SERVICE' ? 'SERVICE_CONTEXT_ALLOWED' : 'MARKETING_CONSENT_REQUIRED', evaluatedAt };
}
