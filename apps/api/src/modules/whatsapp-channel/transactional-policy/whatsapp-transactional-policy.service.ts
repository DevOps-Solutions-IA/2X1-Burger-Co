import { ForbiddenException, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { ModuleRef } from '@nestjs/core';
import { PrismaService } from '../../../prisma/prisma.service';
import { WhatsappConsentService } from '../../sofia/whatsapp/production/whatsapp-consent.service';
import { WhatsappChannelPolicyService } from '../../whatsapp-control-plane/channel-policy/whatsapp-channel-policy.service';
import { WhatsappControlPlaneService } from '../../whatsapp-control-plane/whatsapp-control-plane.service';
import { WhatsappTransactionalAuthorizationService, type TransactionalUsage } from '../transactional-authorization';
import { readWhatsappConsentDecision } from '../../sofia/whatsapp/production/whatsapp-consent-decision';
import { parseChannelPolicy } from '../../whatsapp-control-plane/channel-policy/whatsapp-channel-policy.types';
import { assertTransactionalChannelRequested } from '../transactional-send/transactional-send.gates';

export type WhatsappTransactionalPolicyInput = Readonly<{
  conversationId: string;
  customerId: string | null;
  usage: TransactionalUsage;
}>;

export type WhatsappTransactionalPolicyDecision = Readonly<{
  allowed: boolean;
  reasonCode: string;
  consentVersion: number | null;
  handoffVersion: number | null;
}>;

const USAGES: readonly string[] = ['invoice', 'paymentReceipt', 'orderReady', 'deliveryDispatch', 'cashClose'];
function permitsConversation(usage: TransactionalUsage, conversation: {
  status: string; humanStatus: string; assignedToUserId: string | null;
}) {
  const receipt = usage === 'invoice' || usage === 'paymentReceipt';
  return (['ACTIVE', 'SOFIA_PAUSED'].includes(conversation.status) || (receipt && conversation.status === 'RESOLVED'))
    && (['SOFIA_ACTIVE', 'SOFIA_PAUSED'].includes(conversation.humanStatus) || (receipt && conversation.humanStatus === 'RESOLVED'))
    && conversation.assignedToUserId === null;
}

@Injectable()
export class WhatsappTransactionalPolicyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly channel: WhatsappChannelPolicyService,
    private readonly controlPlane: WhatsappControlPlaneService,
    private readonly authorization: WhatsappTransactionalAuthorizationService,
    private readonly moduleRef: ModuleRef,
  ) {}

  /** Final fence held through provider I/O. NOWAIT makes conflicting administrative writes fail closed, not deadlock. */
  async assertExecutionState(input: WhatsappTransactionalPolicyInput & {
    consentVersion: number | null; handoffVersion: number | null;
  }, tx: Prisma.TransactionClient): Promise<void> {
    if (!USAGES.includes(input.usage)) throw new ForbiddenException('TRANSACTIONAL_USAGE_UNSUPPORTED');
    const settings = await tx.$queryRaw<Array<{ key: string }>>`
      SELECT key FROM settings WHERE key IN ('whatsapp.channel.v1', 'whatsapp.control-plane.v1')
      ORDER BY key FOR UPDATE NOWAIT`;
    if (settings.length !== 2) throw new ForbiddenException('TRANSACTIONAL_CONFIGURATION_REQUIRED');
    const row = await tx.setting.findUnique({ where: { key: 'whatsapp.channel.v1' }, select: { value: true } });
    const channel = parseChannelPolicy(row?.value);
    if (!channel?.enabled || channel.paused) throw new ForbiddenException('TRANSACTIONAL_CHANNEL_BLOCKED');
    await assertTransactionalChannelRequested(tx, input.usage);
    await tx.$queryRaw`SELECT id FROM whatsapp_conversations WHERE id = ${input.conversationId} FOR UPDATE NOWAIT`;
    const conversation = await tx.whatsappConversation.findUnique({ where: { id: input.conversationId },
      select: { customerId: true, status: true, humanStatus: true, assignedToUserId: true, handoffVersion: true } });
    if (!conversation || conversation.customerId !== input.customerId || conversation.handoffVersion !== input.handoffVersion
      || !permitsConversation(input.usage, conversation)) throw new ForbiddenException('TRANSACTIONAL_HANDOFF_CHANGED');
    if (input.customerId !== null) {
      // Parent UPDATE lock conflicts with the FK KEY SHARE of new consent/memory rows, including when none exist yet.
      const customer = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM crm_customers WHERE id = ${input.customerId} FOR UPDATE NOWAIT`;
      if (customer.length !== 1) throw new ForbiddenException('TRANSACTIONAL_CUSTOMER_REQUIRED');
      await tx.$queryRaw`SELECT id FROM crm_customer_consents WHERE customer_id = ${input.customerId}
        ORDER BY id FOR UPDATE NOWAIT`;
      await tx.$queryRaw`SELECT id FROM sofia_customer_memories WHERE customer_id = ${input.customerId} FOR UPDATE NOWAIT`;
    }
    const consent = await readWhatsappConsentDecision(tx, input.customerId, 'SERVICE');
    if (!consent.allowed || consent.version !== input.consentVersion) throw new ForbiddenException('TRANSACTIONAL_CONSENT_CHANGED');
  }

  async evaluate(input: WhatsappTransactionalPolicyInput,
    options: { skipAuthorization?: boolean } = {}): Promise<WhatsappTransactionalPolicyDecision> {
    let consentVersion: number | null = null;
    let handoffVersion: number | null = null;
    const decision = (allowed: boolean, reasonCode: string): WhatsappTransactionalPolicyDecision =>
      Object.freeze({ allowed, reasonCode, consentVersion, handoffVersion });

    try {
      if (!input || !USAGES.includes(input.usage)) return decision(false, 'TRANSACTIONAL_USAGE_UNSUPPORTED');
      if (typeof input.conversationId !== 'string' || !input.conversationId.trim()
        || (input.customerId !== null && (typeof input.customerId !== 'string' || !input.customerId.trim()))) {
        return decision(false, 'TRANSACTIONAL_IDENTITY_INVALID');
      }
      const channel = await this.channel.runtimeGate();
      if (channel.allowed !== true) return decision(false, channel.reason);
      const settings = await this.controlPlane.getSettings();
      if (settings.requested?.[input.usage] !== true) return decision(false, 'TRANSACTIONAL_USAGE_DISABLED');
      const authorization = options.skipAuthorization ? { allowed: true, blockers: [] as string[] }
        : await this.authorization.inspect(input.usage);
      if (authorization.allowed !== true || !Array.isArray(authorization.blockers) || authorization.blockers.length !== 0) {
        return decision(false, 'TRANSACTIONAL_AUTHORIZATION_BLOCKED');
      }

      const conversation = await this.prisma.whatsappConversation.findUnique({
        where: { id: input.conversationId },
        select: { customerId: true, status: true, humanStatus: true, assignedToUserId: true, handoffVersion: true },
      });
      if (!conversation) return decision(false, 'TRANSACTIONAL_CONVERSATION_NOT_FOUND');
      if (!Number.isSafeInteger(conversation.handoffVersion) || conversation.handoffVersion < 0) {
        return decision(false, 'TRANSACTIONAL_HANDOFF_VERSION_INVALID');
      }
      handoffVersion = conversation.handoffVersion;
      if (conversation.customerId !== input.customerId) return decision(false, 'TRANSACTIONAL_CUSTOMER_MISMATCH');
      // Agent pause is not a channel pause. Actual human takeover remains authoritative.
      if (!permitsConversation(input.usage, conversation)) {
        return decision(false, 'TRANSACTIONAL_HANDOFF_BLOCKED');
      }

      // Resolve the canonical policy lazily, without importing SofiaModule or duplicating consent semantics.
      const consentService = this.moduleRef.get(WhatsappConsentService, { strict: false });
      if (!consentService) return decision(false, 'TRANSACTIONAL_CONSENT_UNAVAILABLE');
      const consent = await consentService.evaluate(input.customerId, 'SERVICE');
      if (consent.purpose !== 'SERVICE' || (consent.version !== null
        && (!Number.isSafeInteger(consent.version) || consent.version < 0))) {
        return decision(false, 'TRANSACTIONAL_CONSENT_UNAVAILABLE');
      }
      consentVersion = consent.version;
      if (consent.allowed !== true) return decision(false, consent.reasonCode);
      return decision(true, 'TRANSACTIONAL_POLICY_ALLOWED');
    } catch {
      return decision(false, 'TRANSACTIONAL_POLICY_UNAVAILABLE');
    }
  }
}
