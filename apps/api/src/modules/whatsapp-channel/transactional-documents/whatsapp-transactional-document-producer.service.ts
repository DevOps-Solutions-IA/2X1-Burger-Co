import { Injectable, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditService } from '../../audit/audit.service';
import { NotificationOutboxService } from '../../notifications/notification-outbox.service';
import { WhatsappTransactionalPolicyService } from '../transactional-policy/whatsapp-transactional-policy.service';
import { resolveTransactionalRecipient } from './transactional-recipient';
import { canonicalTransactionalDocumentBody, normalizeTransactionalPhone, transactionalUsage, WhatsappTransactionalDocumentService, type CanonicalDocumentBinding } from './whatsapp-transactional-document.service';

const ORDER_IDENTITY = { id: true, status: true, customerPhone: true, sale: { select: { id: true } },
  whatsappDeliveryOrder: { select: { conversationId: true } },
  orderCheckout: { select: { customerId: true, sofiaDraft: { select: { conversationId: true } } } },
} satisfies Prisma.OrderTicketSelect;
type ResultStatus = 'BLOCKED' | 'APPROVAL_PENDING' | 'ALREADY_REQUESTED' | 'UNKNOWN_RESULT';
export type TransactionalDocumentRequestResult = Readonly<{
  status: ResultStatus; reasonCode: string; notificationIntentId: string | null; sent: false;
}>;
export type SaleReceiptRecipientOptions = Readonly<{ recipientPhone?: string }>;
type Event = 'SALE_RECEIPT' | 'INVOICE' | 'PAYMENT_RECEIPT';
const CANONICAL_ERRORS = new Set(['DOCUMENT_SALE_NOT_FOUND', 'DOCUMENT_ORDER_NOT_FOUND', 'SALE_CONFIRMED_PAYMENT_REQUIRED',
  'DELIVERY_CURRENT_UNPAID_ACCOUNT_REQUIRED', 'PAYMENT_RECONCILIATION_REQUIRED']);

@Injectable()
export class WhatsappTransactionalDocumentProducer {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService,
    private readonly outbox: NotificationOutboxService, private readonly documents: WhatsappTransactionalDocumentService,
    private readonly policy: WhatsappTransactionalPolicyService, @Optional() private readonly moduleRef?: ModuleRef) {}

  enqueueSaleReceipt(saleId: string, actorId: string, client?: Prisma.TransactionClient,
    options?: SaleReceiptRecipientOptions): Promise<TransactionalDocumentRequestResult> {
    return this.enqueue('SALE', saleId, actorId, 'SALE_RECEIPT', client, options);
  }

  enqueuePaymentReceipt(saleId: string, actorId: string, client?: Prisma.TransactionClient): Promise<TransactionalDocumentRequestResult> {
    return this.enqueue('SALE', saleId, actorId, 'PAYMENT_RECEIPT', client);
  }

  enqueueOrderReceipt(orderId: string, actorId: string, client?: Prisma.TransactionClient): Promise<TransactionalDocumentRequestResult> {
    return this.enqueue('DELIVERY_ORDER', orderId, actorId, 'INVOICE', client);
  }

  async enqueueCashClose(cashSessionId: string, actorId: string): Promise<TransactionalDocumentRequestResult> {
    this.assertIds(cashSessionId, actorId);
    if (this.moduleRef) {
      try {
        const { WhatsappCashCloseGroupService } = await import('../transactional-send/whatsapp-cash-close-group.service');
        const group = this.moduleRef.get(WhatsappCashCloseGroupService, {strict:false});
        return await group.enqueue(cashSessionId,actorId);
      } catch { /* Preserve financial closure and fail closed on missing notification authority. */ }
    }
    const result = this.result('BLOCKED', 'CASH_CLOSE_VERIFIED_GROUP_AUTHORITY_UNAVAILABLE');
    await this.record(result, cashSessionId, actorId);
    return result;
  }

  private async enqueue(kind: 'SALE' | 'DELIVERY_ORDER', id: string, actorId: string, eventType: Event,
    client?: Prisma.TransactionClient, options?: SaleReceiptRecipientOptions): Promise<TransactionalDocumentRequestResult> {
    this.assertIds(id, actorId);
    const work = async (tx: Prisma.TransactionClient): Promise<TransactionalDocumentRequestResult> => {
      // Serializes repeated requests independently of financial hooks; no financial writes.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`wa-document:${kind}:${id}`}, 0))`;
      const requestedOrder = kind === 'DELIVERY_ORDER'
        ? await tx.orderTicket.findUnique({ where: { id }, select: ORDER_IDENTITY }) : null;
      const saleId = kind === 'SALE' ? id : requestedOrder?.sale?.id;
      if (saleId && kind === 'DELIVERY_ORDER') {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`wa-document:SALE:${saleId}`}, 0))`;
        eventType = 'SALE_RECEIPT';
      }
      const sale = saleId ? await tx.sale.findUnique({ where: { id: saleId }, select: {
        id: true, customerPhone: true, orderTicket: { select: ORDER_IDENTITY },
      } }) : null;
      const explicitPhone = options?.recipientPhone === undefined ? null : normalizeTransactionalPhone(options.recipientPhone);
      if (options?.recipientPhone !== undefined && (!explicitPhone
        || (sale?.customerPhone && normalizeTransactionalPhone(sale.customerPhone) !== explicitPhone))) {
        const result = this.result('BLOCKED', explicitPhone ? 'DOCUMENT_RECIPIENT_OVERRIDE_MISMATCH' : 'CUSTOMER_PHONE_REQUIRED');
        await this.record(result, id, actorId, tx);
        return result;
      }
      let document: CanonicalDocumentBinding;
      try {
        if (saleId && !sale) throw new Error('DOCUMENT_SALE_NOT_FOUND');
        if (kind === 'DELIVERY_ORDER' && !requestedOrder) throw new Error('DOCUMENT_ORDER_NOT_FOUND');
        document = saleId ? await this.documents.describeSale(saleId, tx) : await this.documents.describeOrder(id, tx);
      } catch (error) {
        const reason = error instanceof Error && CANONICAL_ERRORS.has(error.message) ? error.message : 'DOCUMENT_CANONICAL_UNAVAILABLE';
        const result = this.result('BLOCKED', reason);
        await this.record(result, id, actorId, tx);
        return result;
      }
      const source = document.documentSource;
      const order = sale?.orderTicket ?? requestedOrder;
      const unknown = await tx.notificationIntent.findFirst({ where: {
        aggregateType: 'TRANSACTIONAL_DOCUMENT', aggregateId: { in: [...new Set([source.id, order?.id]
          .filter((value): value is string => Boolean(value)))] },
        channel: 'WHATSAPP', purpose: 'SERVICE', status: 'UNKNOWN_RESULT',
      }, select: { id: true, status: true } });
      const sourceEventId = `wa-document:${source.kind}:${source.id}:v${source.version}:${eventType}`;
      // Both usages carry the same paid PDF: requesting another usage is not a retry authority.
      const paidReceipt = !unknown && source.kind === 'SALE' ? await tx.notificationIntent.findFirst({ where: {
        aggregateType: 'TRANSACTIONAL_DOCUMENT', aggregateId: source.id, aggregateVersion: source.version,
        eventType: { in: ['SALE_RECEIPT', 'PAYMENT_RECEIPT'] }, channel: 'WHATSAPP', purpose: 'SERVICE',
      }, select: { id: true, status: true } }) : null;
      const existing = unknown ?? paidReceipt ?? await tx.notificationIntent.findUnique({ where: {
        aggregateType_sourceEventId_channel_purpose: { aggregateType: 'TRANSACTIONAL_DOCUMENT', sourceEventId,
          channel: 'WHATSAPP', purpose: 'SERVICE' },
      }, select: { id: true, status: true } });
      if (existing) {
        const result = this.result(existing.status === 'UNKNOWN_RESULT' ? 'UNKNOWN_RESULT' : 'ALREADY_REQUESTED',
          existing.status === 'UNKNOWN_RESULT' ? 'NOTIFICATION_RECONCILIATION_REQUIRED' : 'NOTIFICATION_ALREADY_REQUESTED', existing.id);
        await this.record(result, id, actorId, tx);
        return result;
      }
      const targetPhone = sale?.customerPhone ?? explicitPhone ?? order?.customerPhone ?? null;
      const contradictoryPhone = targetPhone && order?.customerPhone
        && normalizeTransactionalPhone(targetPhone) !== normalizeTransactionalPhone(order.customerPhone);
      const recipient = contradictoryPhone ? { allowed: false as const, reasonCode: 'WHATSAPP_RECIPIENT_BINDING_INVALID' }
        : await resolveTransactionalRecipient(tx, {
        conversationIds: [order?.whatsappDeliveryOrder?.conversationId, order?.orderCheckout?.sofiaDraft?.conversationId]
          .filter((value): value is string => Boolean(value)),
        phone: targetPhone, customerId: order?.orderCheckout?.customerId ?? null,
      }, true);
      const usage = transactionalUsage(eventType)!;
      let decision: { allowed: boolean; reasonCode: string; consentVersion: number | null; handoffVersion: number | null } = {
        allowed: false, reasonCode: recipient.allowed ? 'TRANSACTIONAL_POLICY_UNAVAILABLE' : recipient.reasonCode,
        consentVersion: null, handoffVersion: null,
      };
      if (recipient.allowed) {
        try {
          decision = await this.policy.evaluate({ conversationId: recipient.conversationId, customerId: recipient.customerId, usage });
        } catch { /* Dependency failure remains blocked with no private error details. */ }
        if (decision.allowed && (decision.handoffVersion !== recipient.expectedConversationVersion
          || (decision.consentVersion !== null && (!Number.isSafeInteger(decision.consentVersion) || decision.consentVersion < 0)))) {
          decision = { allowed: false, reasonCode: 'WHATSAPP_CONVERSATION_VERSION_CONFLICT', consentVersion: null, handoffVersion: null };
        }
      }
      const body = canonicalTransactionalDocumentBody(source.kind);
      const intent = await this.outbox.enqueue({ eventType, sourceEventId, aggregateType: 'TRANSACTIONAL_DOCUMENT',
        aggregateId: source.id, aggregateVersion: source.version,
        customerId: recipient.allowed ? recipient.customerId : null, conversationId: recipient.allowed ? recipient.conversationId : null,
        channel: 'WHATSAPP', purpose: 'SERVICE', policyOutcome: decision.allowed ? 'ALLOWED' : 'SUPPRESSED',
        policyReason: decision.allowed ? null : decision.reasonCode, consentVersion: decision.consentVersion,
        handoffVersion: decision.handoffVersion, expiresAt: new Date(Date.now() + 15 * 60_000),
        factEnvelope: { ...document, usage, body, bodyHash: createHash('sha256').update(body).digest('hex'),
          templateVersion: 'CANONICAL_DOCUMENT_V1', requestedById: actorId,
          ...(recipient.allowed ? { conversationId: recipient.conversationId, accountId: recipient.accountId,
            recipientIdentityHash: recipient.recipientIdentityHash, expectedConversationVersion: recipient.expectedConversationVersion } : {}) },
      }, new Date(), tx);
      if (intent.status !== (decision.allowed ? 'PENDING' : 'SUPPRESSED')) throw new Error('DOCUMENT_INTENT_STATE_CONFLICT');
      const result = this.result(decision.allowed ? 'APPROVAL_PENDING' : 'BLOCKED',
        decision.allowed ? 'NOTIFICATION_APPROVAL_REQUIRED' : decision.reasonCode, intent.id);
      await this.record(result, id, actorId, tx);
      return result;
    };
    return client ? work(client) : this.prisma.$transaction(work);
  }

  private result(status: ResultStatus, reasonCode: string, notificationIntentId: string | null = null): TransactionalDocumentRequestResult {
    return { status, reasonCode, notificationIntentId, sent: false };
  }

  private record(result: TransactionalDocumentRequestResult, entityId: string, actorId: string, tx?: Prisma.TransactionClient) {
    const event = { actorId, actorType: 'USER' as const, action: result.status === 'APPROVAL_PENDING'
      ? 'WHATSAPP_DOCUMENT_REQUESTED' : 'WHATSAPP_DOCUMENT_BLOCKED', module: 'whatsapp-channel',
    entity: 'transactional_document', entityId, result: result.status === 'APPROVAL_PENDING' ? 'SUCCESS' as const : 'BLOCKED' as const,
    reasonCode: result.reasonCode, metadata: { status: result.status, notificationIntentId: result.notificationIntentId, sent: false } };
    return tx ? this.audit.log(event, tx) : this.audit.log(event);
  }

  private assertIds(id: string, actorId: string) {
    if (![id, actorId].every(value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value))) {
      throw new Error('DOCUMENT_REQUEST_ID_INVALID');
    }
  }
}
