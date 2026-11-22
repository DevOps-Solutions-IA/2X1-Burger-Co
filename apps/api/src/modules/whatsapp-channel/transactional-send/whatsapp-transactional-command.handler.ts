import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditService } from '../../audit/audit.service';
import { deterministicNotificationHash } from '../../notifications/domain';
import { UnknownCommandResultError } from '../../secure-command/secure-command.errors';
import type { CommandHandlerResult, CommandRecord } from '../../secure-command/secure-command.types';
import { SofiaWhatsappQrGatewayService } from '../../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service';
import { WhatsappTransactionalAuthorizationService, type TransactionalUsage } from '../transactional-authorization';
import { WhatsappTransactionalDocumentService } from '../transactional-documents/whatsapp-transactional-document.service';
import { WhatsappTransactionalPolicyService } from '../transactional-policy/whatsapp-transactional-policy.service';
import { assertTransactionalChannelRequested, TRANSACTIONAL_EVENT_USAGE } from './transactional-send.gates';
import { sha256, transactionalPayloadHash, type ApprovedWhatsappSendResult } from './transactional-send.types';

@Injectable()
export class WhatsappTransactionalCommandHandler {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly qr: SofiaWhatsappQrGatewayService,
    private readonly policy: WhatsappTransactionalPolicyService,
    private readonly authorization: WhatsappTransactionalAuthorizationService,
    private readonly documents: WhatsappTransactionalDocumentService,
  ) {}

  async execute(command: CommandRecord): Promise<CommandHandlerResult> {
    command = Object.freeze({ ...command });
    const initial = await this.validate(command);
    const document = await this.documents.generateForIntent(initial.intent);
    if (['invoice', 'paymentReceipt'].includes(initial.usage) && !document) this.block('WHATSAPP_DOCUMENT_NOT_PREPARED');
    const context = { commandId: command.id, outboundMessageId: initial.outbound.id, usage: initial.usage,
      accountId: initial.outbound.accountId!, recipientIdentityHash: initial.outbound.recipientIdentityHash!,
      bodyHash: sha256(initial.outbound.body), payloadHash: command.payloadHash, documentHash: document?.sha256 ?? null,
      executionVersion: command.version, claimOwnerHash: command.claimOwnerHash! };

    return this.authorization.runOnce(context, async permit => {
      // Re-read after rendering and external authorization: cancellation, revocation and handoff are authoritative.
      // The permit already reserved the external quota; the QR transaction-bound
      // policy.assertExecutionState is the final channel/handoff/consent fence.
      const current = await this.validate(command, { skipAuthorization: true });
      const result = await this.qr.sendApproved({ commandId: command.id, outboundMessageId: current.outbound.id,
        to: current.outbound.conversation.phone, body: current.outbound.body, ...(document ? { document } : {}) }, permit);
      try {
        await this.completeOutbound(command, current.outbound.id, result);
      } catch {
        // A provider acceptance without durable evidence must never become a retryable error.
        throw new UnknownCommandResultError('WHATSAPP_RESULT_PERSISTENCE_UNKNOWN');
      }
      if (result.unknownResult) throw new UnknownCommandResultError('WHATSAPP_UNKNOWN_RESULT');
      return { resultCode: result.code, payload: { outboundMessageId: current.outbound.id,
        notificationIntentId: current.intent.id, providerMessageId: result.providerMessageId,
        acceptedAt: result.acceptedAt?.toISOString() ?? null, unknownResult: false, retryable: false },
      domainReferenceIds: [current.outbound.id, current.intent.id] };
    });
  }

  private async validate(command: CommandRecord, options: { skipAuthorization?: boolean } = {}) {
    if (command.commandType !== 'WHATSAPP_SEND_TRANSACTIONAL' || !command.targetId) this.block('WHATSAPP_TRANSACTIONAL_COMMAND_INVALID');
    const stored = await this.prisma.sofiaCommand.findUnique({ where: { id: command.id }, include: {
      attempts: { orderBy: { attemptNumber: 'desc' }, take: 1, include: { approval: true } },
      notificationIntent: true,
      whatsappOutboundMessage: { include: { account: true, conversation: true } },
    } });
    const now = new Date();
    if (!stored || stored.commandType !== command.commandType || stored.status !== 'EXECUTING'
      || command.status !== 'EXECUTING' || stored.version !== command.version
      || !stored.claimOwnerHash || !/^[a-f0-9]{64}$/.test(stored.claimOwnerHash) || stored.claimOwnerHash !== command.claimOwnerHash
      || !stored.leaseExpiresAt || stored.leaseExpiresAt <= now || stored.expiresAt <= now
      || stored.targetId !== command.targetId || stored.targetType !== command.targetType
      || stored.payloadHash !== command.payloadHash || stored.expectedVersion !== command.expectedVersion
      || stored.source !== command.source || stored.actorId !== command.actorId
      || stored.policyHash !== command.policyHash || stored.releaseVersion !== command.releaseVersion) {
      this.block('WHATSAPP_TRANSACTIONAL_LEASE_INVALID');
    }
    const attempt = stored.attempts[0];
    const approval = attempt?.approval;
    if (!attempt || attempt.outcome !== 'CLAIMED' || attempt.finishedAt || attempt.leaseExpiresAt <= now
      || attempt.claimOwnerHash !== stored.claimOwnerHash || !approval || approval.status !== 'APPROVED'
      || approval.revokedAt || approval.expiresAt <= now || approval.grantedAt > now
      || approval.approverActorId === stored.actorId || approval.payloadHash !== stored.payloadHash
      || approval.expectedVersion !== stored.expectedVersion || approval.targetId !== stored.targetId
      || approval.targetType !== stored.targetType || approval.source !== stored.source) {
      this.block('WHATSAPP_TRANSACTIONAL_APPROVAL_INVALID');
    }
    const outbound = stored.whatsappOutboundMessage;
    const intent = stored.notificationIntent;
    if (!outbound || outbound.id !== stored.targetId || outbound.secureCommandId !== stored.id
      || !outbound.accountId || !outbound.recipientIdentityHash || outbound.purpose !== 'SERVICE'
      || outbound.provider !== 'qr_gateway' || outbound.account?.provider !== 'qr_gateway'
      || outbound.account.status !== 'VERIFIED_RECEIVE_ONLY' || outbound.mediaUrl
      || outbound.conversation.provider !== 'qr_gateway' || outbound.unknownResult || outbound.providerMessageId
      || outbound.sentAt || !['APPROVAL_PENDING', 'QUEUED'].includes(outbound.status)) {
      this.block('WHATSAPP_TRANSACTIONAL_OUTBOUND_INVALID');
    }
    if (!intent || intent.secureCommandId !== stored.id || intent.outboundMessageId !== outbound.id
      || intent.conversationId !== outbound.conversationId || intent.customerId !== outbound.conversation.customerId
      || intent.channel !== 'WHATSAPP' || intent.purpose !== 'SERVICE' || intent.status !== 'COMMAND_PENDING'
      || (intent.expiresAt && intent.expiresAt <= now)) this.block('WHATSAPP_TRANSACTIONAL_INTENT_INVALID');
    const facts = intent.factEnvelope;
    if (!facts || typeof facts !== 'object' || Array.isArray(facts)
      || deterministicNotificationHash(facts) !== intent.factHash) this.block('WHATSAPP_TRANSACTIONAL_FACTS_INVALID');
    const usage = TRANSACTIONAL_EVENT_USAGE[intent.eventType as keyof typeof TRANSACTIONAL_EVENT_USAGE];
    if (!usage || facts.usage !== usage || facts.conversationId !== outbound.conversationId
      || facts.accountId !== outbound.accountId || facts.recipientIdentityHash !== outbound.recipientIdentityHash
      || facts.body !== outbound.body || (facts.bodyHash !== undefined && facts.bodyHash !== sha256(outbound.body))
      || facts.expectedConversationVersion !== outbound.conversation.handoffVersion
      || stored.expectedVersion !== String(outbound.conversation.handoffVersion)
      || outbound.recipientIdentityHash !== sha256(outbound.conversation.phone)) this.block('WHATSAPP_TRANSACTIONAL_BINDING_INVALID');
    const hash = transactionalPayloadHash({ outboundMessageId: outbound.id, conversationId: outbound.conversationId,
      recipientIdentityHash: outbound.recipientIdentityHash, purpose: outbound.purpose, bodyHash: sha256(outbound.body),
      accountId: outbound.accountId, notificationIntentId: intent.id, notificationFactHash: intent.factHash, usage });
    if (hash !== stored.payloadHash) this.block('WHATSAPP_TRANSACTIONAL_PAYLOAD_INVALID');
    await assertTransactionalChannelRequested(this.prisma, usage);
    const decision = await this.policy.evaluate({ conversationId: outbound.conversationId,
      customerId: outbound.conversation.customerId, usage }, { skipAuthorization: options.skipAuthorization });
    if (!decision.allowed || decision.handoffVersion !== outbound.conversation.handoffVersion
      || (intent.handoffVersion !== null && intent.handoffVersion !== decision.handoffVersion)
      || (intent.consentVersion !== null && intent.consentVersion !== decision.consentVersion)) {
      this.block('WHATSAPP_TRANSACTIONAL_POLICY_BLOCKED');
    }
    return { outbound, intent, usage: usage as TransactionalUsage };
  }

  private async completeOutbound(command: CommandRecord, outboundMessageId: string, result: ApprovedWhatsappSendResult) {
    await this.prisma.$transaction(async tx => {
      const updated = await tx.whatsappOutboundMessage.updateMany({
        where: { id: outboundMessageId, secureCommandId: command.id, status: { in: ['APPROVAL_PENDING', 'QUEUED'] },
          unknownResult: false, providerMessageId: null, sentAt: null },
        data: { status: result.unknownResult ? 'UNKNOWN_RESULT' : 'SENT', providerMessageId: result.providerMessageId,
          unknownResult: result.unknownResult, sentAt: result.acceptedAt, nextRetryAt: null,
          lastError: result.unknownResult ? result.code : null, attempts: { increment: 1 },
          rawPayload: { code: result.code, acceptedAt: result.acceptedAt?.toISOString() ?? null, retryable: false } },
      });
      if (updated.count !== 1) throw new Error('WHATSAPP_RESULT_CONFLICT');
      await this.audit.log({ action: 'WHATSAPP_TRANSACTIONAL_RESULT', module: 'whatsapp-channel',
        entity: 'WhatsappOutboundMessage', entityId: outboundMessageId, actorId: command.actorId,
        actorType: command.actorType === 'SYSTEM' ? 'SYSTEM' : 'USER', result: result.unknownResult ? 'FAILED' : 'SUCCESS',
        reasonCode: result.code, source: command.source, correlationId: command.correlationId,
        metadata: { commandId: command.id, unknownResult: result.unknownResult, retryable: false } }, tx);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  private block(code: string): never { throw new ForbiddenException(code); }
}
