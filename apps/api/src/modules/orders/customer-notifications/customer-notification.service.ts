import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import type { AuthUser } from '../../../common/types/auth-user.type';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditService } from '../../audit/audit.service';
import { NotificationOutboxService } from '../../notifications/notification-outbox.service';
import type { NotificationCommandBinding } from '../../notifications/notification-dispatch.ports';
import { WhatsappTransactionalPolicyService } from '../../whatsapp-channel/transactional-policy/whatsapp-transactional-policy.service';
import { resolveTransactionalRecipient } from '../../whatsapp-channel/transactional-documents/transactional-recipient';
import { normalizeTransactionalPhone } from '../../whatsapp-channel/transactional-documents/whatsapp-transactional-document.service';
import { CUSTOMER_NOTIFICATION_EVENTS, type CustomerNotificationEvent, type RequestCustomerNotificationDto } from './customer-notification.dto';
import { deliveryOnTheWayMessage, pickupCustomerMessage } from './customer-notification.copy';
import { orderCreatedWithinNoticeRollout, orderNoticeRolloutAllows } from './customer-notification.rollout';
import { allowsManualOrderConversationLookup, commercialOrderNoticeMode, isOperationalOrderNoticeRecipient } from './customer-notification.pilot-guard';

const TEMPLATE_VERSION = 'POS_SERVICE_V1';
const AGGREGATE_TYPE = 'ORDER_CUSTOMER_NOTIFICATION';
const TTL_MS = 15 * 60_000;
const ORDER_SELECT = {
  id: true, number: true, type: true, status: true, revision: true, createdAt: true, servedAt: true, kitchenPendingSince: true, customerPhone: true, customerName: true,
  assignedRiderId: true, deliveryDispatchedAt: true, deliveryWorkflowStatus: true, deliveryWorkflowVersion: true,
  whatsappDeliveryOrder: { select: { conversationId: true } },
  orderCheckout: { select: { customerId: true, sofiaDraft: { select: { conversationId: true } } } },
} satisfies Prisma.OrderTicketSelect;
type ReadClient = Pick<Prisma.TransactionClient,
  'orderTicket' | 'deliveryWorkflowEvent' | 'whatsappConversation' | 'whatsappInboundEvent' | 'notificationIntent'>;
type ExistingIntent = { id: string; status: string };
type Status = 'BLOCKED' | 'ALREADY_REQUESTED' | 'UNKNOWN_RESULT';
type FactBinding = Omit<NotificationCommandBinding, 'outboundMessageId' | 'purpose'>;

export interface CustomerNotificationReadiness {
  orderId: string;
  revision: number;
  eventType: CustomerNotificationEvent;
  body: string;
  recipientMasked: string | null;
  blockers: string[];
  status: Status | 'READY';
  sent: false;
}

export interface CustomerNotificationRequestResult {
  orderId: string;
  status: Status | 'APPROVAL_PENDING';
  sent: false;
  reasonCode: string;
  blockers: string[];
  notificationIntentId: string;
}

@Injectable()
export class CustomerNotificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly outbox: NotificationOutboxService,
    private readonly policy: WhatsappTransactionalPolicyService,
  ) {}

  async getReadiness(id: string, actor: AuthUser): Promise<CustomerNotificationReadiness> {
    this.assertActor(actor);
    return (await this.inspect(id, this.prisma)).view;
  }

  async request(id: string, dto: RequestCustomerNotificationDto, actor: AuthUser): Promise<CustomerNotificationRequestResult> {
    this.assertActor(actor);
    if (dto.confirmed !== true || !CUSTOMER_NOTIFICATION_EVENTS.includes(dto.eventType)
      || !Number.isInteger(dto.expectedRevision) || dto.expectedRevision < 0 || dto.expectedRevision > 2_147_483_647) {
      throw new BadRequestException({ code: 'CUSTOMER_NOTIFICATION_CONFIRMATION_REQUIRED' });
    }
    this.assertId(id);
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM order_tickets WHERE id = ${id} FOR UPDATE`;
      const context = await this.inspect(id, tx, dto);
      if (context.businessBlockers.length) {
        throw new ConflictException({ code: context.businessBlockers[0] });
      }
      const allowed = context.view.status === 'READY';
      if (allowed && !context.binding) throw new ConflictException({ code: 'WHATSAPP_BINDING_REQUIRED' });
      let intent = context.existing;
      let replayed = intent !== null;
      if (!intent) {
        // Enqueue for the existing approval pipeline only; never receive/execute/send here.
        try {
          intent = await this.outbox.enqueue({
            eventType: context.view.eventType,
            sourceEventId: context.sourceEventId,
            aggregateType: context.aggregateType,
            aggregateId: id,
            aggregateVersion: context.aggregateVersion,
            customerId: context.customerId,
            conversationId: context.conversationId,
            channel: 'WHATSAPP', purpose: 'SERVICE',
            factEnvelope: {
              eventType: context.view.eventType, orderRevision: context.view.revision,
              templateVersion: TEMPLATE_VERSION, body: context.view.body,
              usage: context.view.eventType === 'READY_FOR_PICKUP' ? 'orderReady' : 'deliveryDispatch',
              recipientIdentityHash: context.recipientIdentityHash, operatorConfirmed: true,
              requestedById: actor.sub,
              ...(context.binding ?? {}),
            },
            consentVersion: context.consentVersion, handoffVersion: context.handoffVersion,
            policyOutcome: allowed ? 'ALLOWED' : 'SUPPRESSED',
            policyReason: allowed ? null : context.view.blockers[0] ?? 'WHATSAPP_POLICY_UNAVAILABLE',
            expiresAt: new Date(Date.now() + TTL_MS),
          }, new Date(), tx);
        } catch (error) {
          if (!(error instanceof Error) || error.message !== 'NOTIFICATION_INTENT_IDEMPOTENCY_CONFLICT') throw error;
          // A peer producer may own different facts/policy for this same canonical event.
          const winner = await tx.notificationIntent.findUnique({ where: {
            aggregateType_sourceEventId_channel_purpose: {
              aggregateType: context.aggregateType, sourceEventId: context.sourceEventId,
              channel: 'WHATSAPP', purpose: 'SERVICE',
            },
          }, select: { id: true, status: true, eventType: true, aggregateType: true, aggregateId: true,
            aggregateVersion: true, sourceEventId: true, channel: true, purpose: true } });
          if (!winner || winner.aggregateType !== context.aggregateType
            || winner.aggregateId !== id || winner.aggregateVersion !== context.aggregateVersion
            || winner.sourceEventId !== context.sourceEventId || winner.eventType !== context.view.eventType
            || winner.channel !== 'WHATSAPP' || winner.purpose !== 'SERVICE') {
            throw new ConflictException({ code: 'CUSTOMER_NOTIFICATION_CANONICAL_CONFLICT' });
          }
          intent = winner;
          replayed = true;
        }
        if (!replayed && intent.status !== (allowed ? 'PENDING' : 'SUPPRESSED')) {
          throw new ConflictException({ code: 'CUSTOMER_NOTIFICATION_SUPPRESSION_NOT_CONFIRMED' });
        }
      }
      const status = replayed ? this.existingStatus(intent) : allowed ? 'APPROVAL_PENDING' : 'BLOCKED';
      const reasonCode = status === 'UNKNOWN_RESULT' ? 'NOTIFICATION_RECONCILIATION_REQUIRED'
        : status === 'ALREADY_REQUESTED' ? 'NOTIFICATION_ALREADY_REQUESTED'
          : status === 'APPROVAL_PENDING' ? 'NOTIFICATION_APPROVAL_REQUIRED'
            : context.view.blockers[0] ?? 'WHATSAPP_POLICY_UNAVAILABLE';
      const blockers = replayed ? [...new Set([...context.view.blockers, reasonCode])] : context.view.blockers;
      await this.audit.log({
        actorId: actor.sub, actorType: 'USER',
        action: status === 'APPROVAL_PENDING' ? 'ORDER_CUSTOMER_NOTIFICATION_REQUESTED' : 'ORDER_CUSTOMER_NOTIFICATION_BLOCKED',
        module: 'orders', entity: 'order_ticket', entityId: id,
        result: status === 'APPROVAL_PENDING' ? 'SUCCESS' : 'BLOCKED', reasonCode,
        idempotencyKey: context.sourceEventId,
        metadata: { eventType: context.view.eventType, revision: context.view.revision,
          notificationIntentId: intent.id, intentStatus: intent.status, templateVersion: TEMPLATE_VERSION,
          aggregateType: context.aggregateType, sourceEventId: context.sourceEventId,
          aggregateVersion: context.aggregateVersion, recipientMasked: context.view.recipientMasked, blockers },
      }, tx);
      return { orderId: id, status, sent: false, reasonCode, blockers,
        notificationIntentId: intent.id };
    });
  }

  /**
   * One authenticated kitchen gesture stages the pickup intent. Outbound
   * execution/approval remains independently gated; no send happens here.
   * Notification failures must never undo a successfully served order.
   */
  async onTakeawayServed(id: string, expectedRevision: number, actor: AuthUser, servedAt: Date): Promise<{
    status: 'DISABLED' | 'APPROVAL_PENDING' | 'ALREADY_REQUESTED' | 'BLOCKED' | 'UNKNOWN_RESULT' | 'NOT_REGISTERED';
    sent: false; reasonCode: string;
  }> {
    if (!orderNoticeRolloutAllows(servedAt)) {
      return { status: 'DISABLED', sent: false, reasonCode: 'WHATSAPP_ORDER_NOTICES_DISABLED' };
    }
    try {
      const result = await this.request(id, {
        eventType: 'READY_FOR_PICKUP', expectedRevision, confirmed: true,
      }, actor);
      return { status: result.status, sent: false, reasonCode: result.reasonCode };
    } catch {
      return { status: 'NOT_REGISTERED', sent: false, reasonCode: 'NOTIFICATION_REGISTRATION_UNCONFIRMED' };
    }
  }

  async onDeliveryServed(id: string, expectedRevision: number, actor: AuthUser, servedAt: Date) {
    if (!orderNoticeRolloutAllows(servedAt)) {
      return { status: 'DISABLED' as const, sent: false as const, reasonCode: 'WHATSAPP_ORDER_NOTICES_DISABLED' };
    }
    try {
      const result = await this.request(id, { eventType: 'IN_TRANSIT', expectedRevision, confirmed: true }, actor);
      return { status: result.status, sent: false as const, reasonCode: result.reasonCode };
    } catch {
      return { status: 'NOT_REGISTERED' as const, sent: false as const, reasonCode: 'NOTIFICATION_REGISTRATION_UNCONFIRMED' };
    }
  }

  private async inspect(id: string, client: ReadClient, command?: RequestCustomerNotificationDto) {
    this.assertId(id);
    const order = await client.orderTicket.findUnique({ where: { id }, select: ORDER_SELECT });
    if (!order) throw new NotFoundException({ code: 'ORDER_TICKET_NOT_FOUND' });
    const eventType: CustomerNotificationEvent = order.type === 'TAKEAWAY' ? 'READY_FOR_PICKUP' : 'IN_TRANSIT';
    if (!['TAKEAWAY', 'DELIVERY'].includes(order.type) || (command && command.eventType !== eventType)) {
      throw new BadRequestException({ code: 'CUSTOMER_NOTIFICATION_FULFILLMENT_UNSUPPORTED' });
    }
    if (command && command.expectedRevision !== order.revision) {
      throw new ConflictException({ code: 'STALE_ORDER_REVISION' });
    }
    const businessBlockers: string[] = [];
    if (order.status === 'CANCELLED') businessBlockers.push('ORDER_CANCELLED');
    if (order.type === 'TAKEAWAY' && (!(order.status === 'SERVED' || order.servedAt !== null)
      || order.kitchenPendingSince !== null)) {
      businessBlockers.push('ORDER_KITCHEN_NOT_READY');
    }
    const event = order.type === 'DELIVERY' && order.deliveryWorkflowStatus === 'IN_TRANSIT'
      ? await client.deliveryWorkflowEvent.findUnique({
        where: { orderTicketId_version: { orderTicketId: id, version: order.deliveryWorkflowVersion } },
        select: { id: true, orderTicketId: true, version: true, toStatus: true },
      }) : null;
    const workflowDispatch = Boolean(order.deliveryWorkflowStatus === 'IN_TRANSIT'
      && order.assignedRiderId && order.deliveryDispatchedAt && event
      && event.orderTicketId === id && event.version === order.deliveryWorkflowVersion && event.toStatus === 'IN_TRANSIT');
    // In the POS, SERVIDA is the operator's confirmation of departure from kitchen.
    // Do not fabricate rider assignment or overwrite the separate delivery workflow.
    const kitchenDispatch = order.type === 'DELIVERY' && order.servedAt !== null
      && order.kitchenPendingSince === null
      && !['IN_TRANSIT', 'DELIVERED', 'ISSUE'].includes(order.deliveryWorkflowStatus ?? '');
    if (order.type === 'DELIVERY' && !workflowDispatch && !kitchenDispatch) {
      businessBlockers.push('DELIVERY_IN_TRANSIT_EVIDENCE_REQUIRED');
    }

    const blockers = [...businessBlockers];
    if (commercialOrderNoticeMode() && !orderCreatedWithinNoticeRollout(order.createdAt)) blockers.push('WHATSAPP_ORDER_BEFORE_ROLLOUT');
    if (process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED === 'true'
      && !isOperationalOrderNoticeRecipient(order.customerPhone)) {
      blockers.push('WHATSAPP_PILOT_RECIPIENT_NOT_AUTHORIZED');
    }
    const conversationIds = [...new Set([order.whatsappDeliveryOrder?.conversationId,
      order.orderCheckout?.sofiaDraft?.conversationId].filter((value): value is string => Boolean(value)))];
    const manualLookup = conversationIds.length === 0 && allowsManualOrderConversationLookup(order);
    if (conversationIds.length !== 1 && !manualLookup) blockers.push(conversationIds.length ? 'WHATSAPP_BINDING_AMBIGUOUS' : 'WHATSAPP_CONVERSATION_REQUIRED');
    const recipient = normalizeTransactionalPhone(order.customerPhone);
    const identity = await resolveTransactionalRecipient(client, { conversationIds,
      phone: order.customerPhone, customerId: order.orderCheckout?.customerId ?? null }, manualLookup, manualLookup || commercialOrderNoticeMode());
    if (!identity.allowed) blockers.push(identity.reasonCode);
    let consentVersion: number | null = null;
    let handoffVersion: number | null = null;
    if (identity.allowed) {
      try {
        const decision = await this.policy.evaluate({ conversationId: identity.conversationId, customerId: identity.customerId,
          usage: eventType === 'READY_FOR_PICKUP' ? 'orderReady' : 'deliveryDispatch' });
        if (decision.allowed !== true) {
          blockers.push(decision.reasonCode);
        } else if (decision.handoffVersion !== identity.expectedConversationVersion
          || (decision.consentVersion !== null && (!Number.isSafeInteger(decision.consentVersion) || decision.consentVersion < 0))) {
          blockers.push('WHATSAPP_CONVERSATION_VERSION_CONFLICT');
        } else {
          consentVersion = decision.consentVersion;
          handoffVersion = decision.handoffVersion;
        }
      } catch {
        blockers.push('TRANSACTIONAL_POLICY_UNAVAILABLE');
      }
    }
    // The outbound handler verifies the hash of the exact persisted conversation identity.
    const recipientIdentityHash = identity.allowed ? identity.recipientIdentityHash : this.hash(recipient ?? 'UNBOUND');
    const manualEventId = `pos-notification:${this.hash(JSON.stringify([
      id, eventType, order.revision, event?.id ?? null, this.hash(recipient ?? 'UNBOUND'),
    ]))}`;
    const aggregateType = order.type === 'DELIVERY' && workflowDispatch ? 'DELIVERY_WORKFLOW_EVENT' : AGGREGATE_TYPE;
    const sourceEventId = order.type === 'DELIVERY' && workflowDispatch && event ? event.id : manualEventId;
    const aggregateVersion = order.type === 'DELIVERY' && workflowDispatch && event ? event.version : order.revision;
    const existingAuto = event ? await client.notificationIntent.findFirst({ where: {
      aggregateType: 'DELIVERY_WORKFLOW_EVENT', sourceEventId: event.id, channel: 'WHATSAPP', purpose: 'SERVICE',
    }, select: { id: true, status: true } }) : null;
    // A second kitchen round or technical revision must never send a second
    // "ready" WhatsApp for the same takeaway order. Even SUPPRESSED results
    // require explicit operator reconciliation rather than a blind retry.
    const priorPickup = order.type === 'TAKEAWAY' ? await client.notificationIntent.findFirst({ where: {
      aggregateType: AGGREGATE_TYPE, aggregateId: id, eventType: 'READY_FOR_PICKUP',
      channel: 'WHATSAPP', purpose: 'SERVICE',
    }, select: { id: true, status: true }, orderBy: { createdAt: 'asc' } }) : null;
    // A technical revision/recipient change cannot authorize retrying an unresolved send.
    const unresolved = await client.notificationIntent.findFirst({ where: {
      aggregateType: { in: [AGGREGATE_TYPE, 'DELIVERY_WORKFLOW_EVENT'] }, aggregateId: id, eventType,
      channel: 'WHATSAPP', purpose: 'SERVICE', status: 'UNKNOWN_RESULT',
    }, select: { id: true, status: true } });
    // One departure notice per order across kitchen and workflow producers.
    const priorDelivery = order.type === 'DELIVERY' ? await client.notificationIntent.findFirst({ where: {
      aggregateType: { in: [AGGREGATE_TYPE, 'DELIVERY_WORKFLOW_EVENT'] }, aggregateId: id, eventType: 'IN_TRANSIT',
      channel: 'WHATSAPP', purpose: 'SERVICE',
    }, select: { id: true, status: true }, orderBy: { createdAt: 'asc' } }) : null;
    const existing: ExistingIntent | null = (unresolved?.status === 'UNKNOWN_RESULT' ? unresolved : null)
      ?? existingAuto ?? priorPickup ?? priorDelivery ?? await client.notificationIntent.findUnique({ where: {
      aggregateType_sourceEventId_channel_purpose: {
        aggregateType, sourceEventId, channel: 'WHATSAPP', purpose: 'SERVICE',
      },
    }, select: { id: true, status: true } });
    if (existing) blockers.push(existing.status === 'UNKNOWN_RESULT'
      ? 'NOTIFICATION_RECONCILIATION_REQUIRED' : 'NOTIFICATION_ALREADY_REQUESTED');
    // One short message, no internal reference or unsanitized WhatsApp markup.
    const body = businessBlockers.length ? '' : eventType === 'READY_FOR_PICKUP'
      ? pickupCustomerMessage(order.customerName)
      : deliveryOnTheWayMessage(order.customerName);
    const binding: FactBinding | null = identity.allowed && handoffVersion !== null
      ? { conversationId: identity.conversationId, accountId: identity.accountId, recipientIdentityHash,
        bodyHash: this.hash(body), expectedConversationVersion: handoffVersion } : null;
    if (!binding && blockers.length === 0) blockers.push('WHATSAPP_BINDING_REQUIRED');
    const view: CustomerNotificationReadiness = {
      orderId: id, revision: order.revision, eventType, body,
      recipientMasked: recipient ? `***${recipient.slice(-4)}` : null,
      blockers: [...new Set(blockers)], status: existing ? this.existingStatus(existing) : blockers.length ? 'BLOCKED' : 'READY', sent: false,
    };
    return { view, businessBlockers, existing, sourceEventId, aggregateType, aggregateVersion,
      recipientIdentityHash, binding, consentVersion, handoffVersion,
      customerId: identity.allowed ? identity.customerId : null,
      conversationId: identity.allowed ? identity.conversationId : null };
  }

  private existingStatus(intent: ExistingIntent): Status {
    return intent.status === 'UNKNOWN_RESULT' ? 'UNKNOWN_RESULT' : 'ALREADY_REQUESTED';
  }

  private hash(value: string) {
    return createHash('sha256').update(value).digest('hex');
  }

  private assertId(id: string) {
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(id)) throw new BadRequestException({ code: 'INVALID_ORDER_ID' });
  }

  private assertActor(actor: AuthUser) {
    if (!actor?.roles.some(role => ['admin', 'cashier', 'supervisor'].includes(role))
      || !['orders.read', 'orders.update'].every(permission => actor.permissions.includes(permission))) {
      throw new ForbiddenException({ code: 'CUSTOMER_NOTIFICATION_FORBIDDEN' });
    }
  }
}
