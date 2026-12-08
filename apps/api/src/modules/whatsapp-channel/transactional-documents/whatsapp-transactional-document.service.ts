import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Prisma, type NotificationIntent } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { deterministicNotificationHash } from '../../notifications/domain';
import { pickupCustomerMessage, deliveryOnTheWayMessage } from '../../orders/customer-notifications/customer-notification.copy';
import { allowsManualOrderConversationLookup, commercialOrderNoticeMode, isOperationalOrderNoticeRecipient } from '../../orders/customer-notifications/customer-notification.pilot-guard';
import { orderCreatedWithinNoticeRollout, orderNoticeRolloutAllows } from '../../orders/customer-notifications/customer-notification.rollout';
import { resolveReceiptOperator } from '../../orders/receipt-operator';
import { resolveTransactionalRecipient } from './transactional-recipient';

export type TransactionalDocumentSource = Readonly<{ kind: 'SALE' | 'DELIVERY_ORDER'; id: string; version: number }>;
export type CanonicalDocumentBinding = Readonly<{
  documentSource: TransactionalDocumentSource;
  documentBindingHash: string;
}>;
export type PrivateTransactionalDocument = Readonly<{ bytes: Buffer; fileName: string; sha256: string }>;
type DocumentReadClient = Pick<Prisma.TransactionClient, 'sale' | 'orderTicket' | 'auditLog'>;

const ITEM_SELECT = { id: true, quantity: true, unitPrice: true, totalPrice: true, notes: true,
  product: { select: { name: true } } } as const;
const CHECKOUT_SELECT = { paymentIntents: { select: { id: true, status: true } } } as const;
const STAFF_SELECT = { type: true, waiterNameSnapshot: true,
  assignedWaiter: { select: { fullName: true } }, createdBy: { select: { fullName: true } } } as const;
const SALE_SELECT = {
  id: true, number: true, status: true, channel: true, orderTicketId: true,
  subtotal: true, total: true, discount: true, tax: true, manualCharge: true, deliveryFee: true,
  soldAt: true, tableLabel: true, customerName: true, customerPhone: true, deliveryReference: true, notes: true,
  createdBy: { select: { fullName: true } },
  items: { orderBy: { id: 'asc' }, select: ITEM_SELECT },
  payments: { orderBy: { id: 'asc' }, select: { id: true, amount: true, receivedAmount: true,
    changeAmount: true, paymentIntentId: true, paymentMethod: { select: { name: true } },
    paymentIntent: { select: { id: true, status: true, amount: true, currency: true,
      checkout: { select: { orderTicketId: true } } } } } },
  orderTicket: { select: { ...STAFF_SELECT, status: true, orderCheckout: { select: CHECKOUT_SELECT } } },
} satisfies Prisma.SaleSelect;
const ORDER_SELECT = {
  ...STAFF_SELECT, id: true, number: true, status: true, subtotal: true, deliveryFee: true,
  manualCharge: true, discount: true, customerName: true, customerPhone: true, deliveryReference: true, notes: true,
  items: { orderBy: { id: 'asc' }, select: ITEM_SELECT },
  sale: { select: { id: true } }, orderCheckout: { select: CHECKOUT_SELECT },
  whatsappDeliveryOrder: { select: { paymentMethod: true } },
} satisfies Prisma.OrderTicketSelect;

export function transactionalUsage(eventType: string) {
  switch (eventType) {
    case 'SALE_RECEIPT': case 'INVOICE': return 'invoice';
    case 'PAYMENT_RECEIPT': return 'paymentReceipt';
    case 'READY_FOR_PICKUP': return 'orderReady';
    case 'IN_TRANSIT': return 'deliveryDispatch';
    case 'CASH_CLOSE': return 'cashClose';
    default: return null;
  }
}

export function normalizeTransactionalPhone(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string' || !raw.trim() || /[*xX]/.test(raw)) return null;
  let digits = raw.replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (/^3\d{9}$/.test(digits)) return `57${digits}`;
  return /^573\d{9}$/.test(digits) ? digits : null;
}

export function canonicalTransactionalDocumentBody(kind: TransactionalDocumentSource['kind']): string {
  return kind === 'DELIVERY_ORDER' ? 'Adjuntamos la cuenta vigente de tu pedido. Esta cuenta no acredita pago.'
    : 'Adjuntamos el comprobante de tu compra con pago confirmado.';
}

@Injectable()
export class WhatsappTransactionalDocumentService {
  constructor(private readonly prisma: PrismaService, private readonly modules: ModuleRef) {}

  // Caller owns this transaction through provider I/O. NOWAIT never waits behind a
  // financial writer while the caller already holds command/approval/intent locks.
  async assertCurrentForIntent(intent: NotificationIntent, tx: Prisma.TransactionClient): Promise<void> {
    await this.lock(tx, Prisma.sql`SELECT id FROM notification_intents WHERE id = ${intent.id} FOR SHARE NOWAIT`);
    const stored = await tx.notificationIntent.findUnique({ where: { id: intent.id } });
    if (!stored || stored.status !== 'COMMAND_PENDING' || stored.policyOutcome !== 'ALLOWED'
      || stored.channel !== 'WHATSAPP' || stored.purpose !== 'SERVICE' || stored.eventType !== intent.eventType
      || (stored.expiresAt && stored.expiresAt.getTime() <= Date.now())
      || stored.factHash !== deterministicNotificationHash(stored.factEnvelope)
      || stored.factHash !== intent.factHash
      || deterministicNotificationHash(stored.factEnvelope) !== deterministicNotificationHash(intent.factEnvelope)) {
      throw new Error('DOCUMENT_INTENT_NOT_DISPATCHABLE');
    }
    const envelope = this.object(stored.factEnvelope);
    if (['READY_FOR_PICKUP', 'IN_TRANSIT'].includes(stored.eventType)) {
      await this.assertCurrentNotice(stored, envelope, tx);
      return;
    }
    if (!['SALE_RECEIPT', 'PAYMENT_RECEIPT', 'INVOICE'].includes(stored.eventType)) throw new Error('DOCUMENT_EVENT_UNSUPPORTED');
    const raw = this.object(envelope.documentSource);
    if ((raw.kind !== 'SALE' && raw.kind !== 'DELIVERY_ORDER') || typeof raw.id !== 'string'
      || !Number.isSafeInteger(raw.version) || Number(raw.version) < 1
      || stored.aggregateType !== 'TRANSACTIONAL_DOCUMENT' || stored.aggregateId !== raw.id
      || stored.aggregateVersion !== raw.version || envelope.usage !== transactionalUsage(stored.eventType)
      || (raw.kind === 'DELIVERY_ORDER' && stored.eventType !== 'INVOICE')) throw new Error('DOCUMENT_EVENT_SOURCE_INVALID');
    const source: TransactionalDocumentSource = { kind: raw.kind, id: raw.id, version: Number(raw.version) };
    this.assertId(source.id);
    await this.lockCanonicalSource(source, tx);
    const canonical = source.kind === 'SALE' ? await this.describeSale(source.id, tx) : await this.describeOrder(source.id, tx);
    this.assertBinding(canonical, envelope);
    const body = canonicalTransactionalDocumentBody(source.kind);
    if (envelope.body !== body || envelope.bodyHash !== createHash('sha256').update(body).digest('hex')) {
      throw new Error('DOCUMENT_CANONICAL_BODY_REQUIRED');
    }
  }

  async lockCanonicalSource(source: TransactionalDocumentSource, tx: Prisma.TransactionClient) {
    const saleId = source.kind === 'SALE' ? source.id : null;
    const initialSale = saleId ? await tx.sale.findUnique({ where: { id: saleId }, select: { orderTicketId: true } }) : null;
    const orderId = source.kind === 'DELIVERY_ORDER' ? source.id : initialSale?.orderTicketId ?? null;
    if (orderId) await this.lock(tx, Prisma.sql`SELECT id FROM order_tickets WHERE id = ${orderId} FOR UPDATE NOWAIT`);
    if (saleId) {
      await this.lock(tx, Prisma.sql`SELECT id FROM sales WHERE id = ${saleId} FOR UPDATE NOWAIT`);
      const lockedSale = await tx.sale.findUnique({ where: { id: saleId }, select: { orderTicketId: true } });
      if (!lockedSale || (lockedSale.orderTicketId ?? null) !== (initialSale?.orderTicketId ?? null)) {
        throw new Error('DOCUMENT_SOURCE_RELATION_CHANGED');
      }
      await this.lock(tx, Prisma.sql`SELECT id FROM sale_items WHERE "saleId" = ${saleId} ORDER BY id FOR UPDATE NOWAIT`);
      await this.lock(tx, Prisma.sql`SELECT id FROM sale_payments WHERE "saleId" = ${saleId} ORDER BY id FOR UPDATE NOWAIT`);
    }
    if (orderId) {
      await this.lock(tx, Prisma.sql`SELECT id FROM order_ticket_items WHERE "orderTicketId" = ${orderId} ORDER BY id FOR UPDATE NOWAIT`);
      await this.lock(tx, Prisma.sql`SELECT id FROM whatsapp_delivery_orders WHERE order_ticket_id = ${orderId} ORDER BY id FOR UPDATE NOWAIT`);
      await this.lock(tx, Prisma.sql`SELECT id FROM audit_logs WHERE module = 'orders' AND entity = 'order_ticket'
        AND "entityId" = ${orderId} AND action = 'DELIVERY_ORDER_UPDATED_RECEIPT_REFRESHED' ORDER BY id FOR SHARE NOWAIT`);
    }
    // Parent locks also fence new children through their foreign-key key-share locks.
    // Adjustments (manualCharge/discount/total) are scalars on the locked Sale/Order.
    await this.lock(tx, Prisma.sql`SELECT id FROM order_checkouts WHERE order_ticket_id = ${orderId}
      OR id IN (SELECT pi.checkout_id FROM payment_intents pi JOIN sale_payments sp ON sp.payment_intent_id = pi.id
        WHERE sp."saleId" = ${saleId}) ORDER BY id FOR UPDATE NOWAIT`);
    await this.lock(tx, Prisma.sql`SELECT id FROM payment_intents WHERE checkout_id IN
      (SELECT id FROM order_checkouts WHERE order_ticket_id = ${orderId})
      OR id IN (SELECT payment_intent_id FROM sale_payments WHERE "saleId" = ${saleId}) ORDER BY id FOR UPDATE NOWAIT`);
    await this.lock(tx, Prisma.sql`SELECT id FROM products WHERE id IN
      (SELECT "productId" FROM sale_items WHERE "saleId" = ${saleId})
      OR id IN (SELECT "productId" FROM order_ticket_items WHERE "orderTicketId" = ${orderId}) ORDER BY id FOR SHARE NOWAIT`);
    await this.lock(tx, Prisma.sql`SELECT id FROM payment_methods WHERE id IN
      (SELECT "paymentMethodId" FROM sale_payments WHERE "saleId" = ${saleId}) ORDER BY id FOR SHARE NOWAIT`);
    await this.lock(tx, Prisma.sql`SELECT id FROM users WHERE id IN
      (SELECT "createdById" FROM sales WHERE id = ${saleId})
      OR id IN (SELECT "createdById" FROM order_tickets WHERE id = ${orderId})
      OR id IN (SELECT assigned_waiter_id FROM order_tickets WHERE id = ${orderId}) ORDER BY id FOR SHARE NOWAIT`);
  }

  private async assertCurrentNotice(intent: NotificationIntent, envelope: Record<string, unknown>, tx: Prisma.TransactionClient) {
    this.assertId(intent.aggregateId);
    await this.lock(tx, Prisma.sql`SELECT id FROM order_tickets WHERE id = ${intent.aggregateId} FOR UPDATE NOWAIT`);
    const order = await tx.orderTicket.findUnique({ where: { id: intent.aggregateId }, select: {
      id: true, type: true, status: true, revision: true, createdAt: true, servedAt: true, kitchenPendingSince: true,
      customerPhone: true, customerName: true, assignedRiderId: true, deliveryDispatchedAt: true, deliveryWorkflowStatus: true, deliveryWorkflowVersion: true,
      whatsappDeliveryOrder: { select: { conversationId: true } },
      orderCheckout: { select: { customerId: true, sofiaDraft: { select: { conversationId: true } } } },
    } });
    if (!order || order.status === 'CANCELLED' || envelope.usage !== transactionalUsage(intent.eventType)) {
      throw new Error('NOTIFICATION_CANONICAL_STATE_STALE');
    }
    // Last-mile recipient and time fencing: an old preapproved command must
    // never bypass the one-phone pilot or send stale "ready/on the way" messages.
    const kitchenDeparture = intent.eventType === 'IN_TRANSIT' && intent.aggregateType === 'ORDER_CUSTOMER_NOTIFICATION';
    if (!isOperationalOrderNoticeRecipient(order.customerPhone)
      || (commercialOrderNoticeMode() && !orderCreatedWithinNoticeRollout(order.createdAt))
      || !orderNoticeRolloutAllows(intent.eventType === 'READY_FOR_PICKUP'
        || kitchenDeparture ? order.servedAt ?? new Date(0) : order.deliveryDispatchedAt ?? new Date(0))
      || envelope.body !== (intent.eventType === 'READY_FOR_PICKUP'
        ? pickupCustomerMessage(order.customerName) : deliveryOnTheWayMessage(order.customerName))) {
      throw new Error('NOTIFICATION_PILOT_SOURCE_NOT_CURRENT');
    }
    if (intent.eventType === 'READY_FOR_PICKUP') {
      if (intent.aggregateType !== 'ORDER_CUSTOMER_NOTIFICATION' || order.type !== 'TAKEAWAY'
        || !(order.status === 'SERVED' || order.servedAt !== null) || order.kitchenPendingSince !== null
        || order.revision !== intent.aggregateVersion || envelope.orderRevision !== order.revision) {
        throw new Error('ORDER_KITCHEN_NOT_READY');
      }
    } else if (kitchenDeparture) {
      if (order.type !== 'DELIVERY' || !order.servedAt || order.kitchenPendingSince !== null
        || ['DELIVERED', 'ISSUE'].includes(order.deliveryWorkflowStatus ?? '')
        || order.revision !== intent.aggregateVersion || envelope.orderRevision !== order.revision) {
        throw new Error('DELIVERY_KITCHEN_DEPARTURE_STALE');
      }
    } else {
      await this.lock(tx, Prisma.sql`SELECT id FROM delivery_workflow_events WHERE order_ticket_id = ${order.id}
        AND version = ${order.deliveryWorkflowVersion} FOR SHARE NOWAIT`);
      const event = await tx.deliveryWorkflowEvent.findUnique({ where: {
        orderTicketId_version: { orderTicketId: order.id, version: order.deliveryWorkflowVersion },
      }, select: { id: true, orderTicketId: true, version: true, toStatus: true } });
      if (intent.aggregateType !== 'DELIVERY_WORKFLOW_EVENT' || order.type !== 'DELIVERY'
        || order.deliveryWorkflowStatus !== 'IN_TRANSIT' || !order.assignedRiderId || !order.deliveryDispatchedAt
        || !event || event.id !== intent.sourceEventId || event.orderTicketId !== order.id || event.toStatus !== 'IN_TRANSIT'
        || event.version !== intent.aggregateVersion || event.version !== order.deliveryWorkflowVersion) {
        throw new Error('DELIVERY_IN_TRANSIT_EVIDENCE_REQUIRED');
      }
    }
    const conversationIds = [order.whatsappDeliveryOrder?.conversationId, order.orderCheckout?.sofiaDraft?.conversationId]
      .filter((id): id is string => Boolean(id));
    const manualLookup = conversationIds.length === 0 && allowsManualOrderConversationLookup(order);
    const recipient = await resolveTransactionalRecipient(tx, {
      conversationIds, customerId: order.orderCheckout?.customerId ?? null, phone: order.customerPhone,
    }, manualLookup, manualLookup || commercialOrderNoticeMode());
    if (!recipient.allowed || recipient.conversationId !== intent.conversationId || recipient.customerId !== intent.customerId
      || recipient.conversationId !== envelope.conversationId || recipient.accountId !== envelope.accountId
      || recipient.recipientIdentityHash !== envelope.recipientIdentityHash
      || recipient.expectedConversationVersion !== envelope.expectedConversationVersion) {
      throw new Error('NOTIFICATION_CANONICAL_RECIPIENT_STALE');
    }
  }

  private async lock(tx: Prisma.TransactionClient, query: Prisma.Sql) {
    try { await tx.$queryRaw(query); }
    catch { throw new Error('DOCUMENT_SOURCE_LOCK_UNAVAILABLE'); }
  }

  async describeSale(id: string, client: DocumentReadClient = this.prisma): Promise<CanonicalDocumentBinding> {
    this.assertId(id);
    const sale = await client.sale.findUnique({ where: { id }, select: SALE_SELECT });
    if (!sale) throw new Error('DOCUMENT_SALE_NOT_FOUND');
    if (sale.status !== 'PAID' || sale.orderTicket?.status === 'CANCELLED'
      || sale.payments.length === 0 || !new Prisma.Decimal(sale.total).gt(0)
      || !sale.payments.reduce((sum, payment) => sum.add(payment.amount), new Prisma.Decimal(0)).equals(sale.total)
      || sale.payments.some(payment => !new Prisma.Decimal(payment.amount).gt(0)
        || (payment.paymentIntentId !== null && (!payment.paymentIntent
          || payment.paymentIntent.id !== payment.paymentIntentId || payment.paymentIntent.status !== 'SUCCEEDED'
          || payment.paymentIntent.currency !== 'COP' || !payment.paymentIntent.amount.equals(payment.amount)
          || !sale.orderTicketId || payment.paymentIntent.checkout.orderTicketId !== sale.orderTicketId)))
      || sale.orderTicket?.orderCheckout?.paymentIntents.some(payment =>
        ['UNKNOWN_RESULT', 'FINANCIAL_REVIEW_REQUIRED'].includes(payment.status))) {
      throw new Error('SALE_CONFIRMED_PAYMENT_REQUIRED');
    }
    const { orderTicket, createdBy, ...commercial } = sale;
    return this.binding({ kind: 'SALE', id, version: 1 }, { ...commercial, operator: resolveReceiptOperator(orderTicket, createdBy) });
  }

  async describeOrder(id: string, client: DocumentReadClient = this.prisma): Promise<CanonicalDocumentBinding> {
    this.assertId(id);
    const order = await client.orderTicket.findUnique({ where: { id }, select: ORDER_SELECT });
    if (!order) throw new Error('DOCUMENT_ORDER_NOT_FOUND');
    // A delivery account is not proof of payment; paid orders must resolve through Sale.
    if (order.type !== 'DELIVERY' || order.status === 'CANCELLED' || order.status === 'PAID' || order.sale) {
      throw new Error('DELIVERY_CURRENT_UNPAID_ACCOUNT_REQUIRED');
    }
    if (order.orderCheckout?.paymentIntents.some(payment =>
      ['UNKNOWN_RESULT', 'FINANCIAL_REVIEW_REQUIRED'].includes(payment.status))) {
      throw new Error('PAYMENT_RECONCILIATION_REQUIRED');
    }
    const version = 1 + await client.auditLog.count({ where: { module: 'orders', entity: 'order_ticket',
      entityId: id, action: 'DELIVERY_ORDER_UPDATED_RECEIPT_REFRESHED' } });
    const { orderCheckout: _checkout, status: _status, sale: _sale, ...commercial } = order;
    return this.binding({ kind: 'DELIVERY_ORDER', id, version }, commercial);
  }

  async generateForIntent(intent: NotificationIntent): Promise<PrivateTransactionalDocument | null> {
    if (['READY_FOR_PICKUP', 'IN_TRANSIT'].includes(intent.eventType)) return null;
    if (!['INVOICE', 'SALE_RECEIPT', 'PAYMENT_RECEIPT', 'CASH_CLOSE'].includes(intent.eventType)) {
      throw new Error('DOCUMENT_EVENT_UNSUPPORTED');
    }
    if (intent.eventType === 'CASH_CLOSE') throw new Error('CASH_CLOSE_VERIFIED_GROUP_AUTHORITY_UNAVAILABLE');
    const stored = await this.prisma.notificationIntent.findUnique({ where: { id: intent.id } });
    if (!stored || ['UNKNOWN_RESULT', 'SUPPRESSED', 'EXPIRED', 'FAILED', 'SUCCEEDED'].includes(stored.status)
      || stored.channel !== 'WHATSAPP' || stored.purpose !== 'SERVICE' || stored.policyOutcome !== 'ALLOWED'
      || stored.eventType !== intent.eventType || stored.aggregateType !== 'TRANSACTIONAL_DOCUMENT'
      || (stored.expiresAt && stored.expiresAt.getTime() <= Date.now())
      || stored.factHash !== deterministicNotificationHash(stored.factEnvelope)
      || deterministicNotificationHash(stored.factEnvelope) !== deterministicNotificationHash(intent.factEnvelope)) {
      throw new Error('DOCUMENT_INTENT_NOT_DISPATCHABLE');
    }
    const envelope = this.object(stored.factEnvelope);
    const source = this.object(envelope.documentSource);
    if (!['SALE', 'DELIVERY_ORDER'].includes(String(source.kind)) || typeof source.id !== 'string'
      || !Number.isSafeInteger(source.version) || Number(source.version) < 1
      || stored.aggregateId !== source.id || stored.aggregateVersion !== source.version
      || envelope.usage !== transactionalUsage(stored.eventType)
      || (source.kind === 'DELIVERY_ORDER' && stored.eventType !== 'INVOICE')) {
      throw new Error('DOCUMENT_EVENT_SOURCE_INVALID');
    }
    const canonical = async () => source.kind === 'SALE'
      ? this.describeSale(source.id as string) : this.describeOrder(source.id as string);
    const before = await canonical();
    this.assertBinding(before, envelope);
    const body = canonicalTransactionalDocumentBody(before.documentSource.kind);
    if (envelope.body !== body || envelope.bodyHash !== createHash('sha256').update(body).digest('hex')) {
      throw new Error('DOCUMENT_CANONICAL_BODY_REQUIRED');
    }
    return this.renderCanonicalDocument(before);
  }

  async renderCanonicalDocument(binding: CanonicalDocumentBinding): Promise<PrivateTransactionalDocument> {
    const source = binding.documentSource;
    const canonical = () => source.kind === 'SALE' ? this.describeSale(source.id) : this.describeOrder(source.id);
    this.assertBinding(await canonical(), binding);
    // Dynamic imports + ModuleRef avoid constructor/module cycles with the financial authorities.
    const bytes = source.kind === 'SALE'
      ? await this.modules.get((await import('../../sales/sales.service')).SalesService, { strict: false }).generateReceiptPdf(source.id)
      : await this.modules.get((await import('../../orders/orders.service')).OrdersService, { strict: false }).renderCanonicalDeliveryReceiptForIntent(source.id);
    this.assertBinding(await canonical(), binding);
    if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.subarray(0, 5).toString() !== '%PDF-') {
      throw new Error('DOCUMENT_RENDER_RESULT_INVALID');
    }
    return { bytes, fileName: `${source.kind === 'SALE' ? 'sale' : 'delivery'}-${source.id}-v${source.version}.pdf`,
      sha256: createHash('sha256').update(bytes).digest('hex') };
  }

  private binding(documentSource: TransactionalDocumentSource, snapshot: unknown): CanonicalDocumentBinding {
    return { documentSource, documentBindingHash: deterministicNotificationHash(
      JSON.parse(JSON.stringify({ schemaVersion: 1, documentSource, snapshot }))) };
  }

  private assertBinding(canonical: CanonicalDocumentBinding, envelope: Record<string, unknown>) {
    if (canonical.documentBindingHash !== envelope.documentBindingHash
      || deterministicNotificationHash(canonical.documentSource) !== deterministicNotificationHash(envelope.documentSource)) {
      throw new Error('DOCUMENT_CANONICAL_BINDING_STALE');
    }
  }

  private object(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('DOCUMENT_BINDING_REQUIRED');
    return value as Record<string, unknown>;
  }

  private assertId(id: string) {
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(id)) throw new Error('DOCUMENT_SOURCE_ID_INVALID');
  }
}
