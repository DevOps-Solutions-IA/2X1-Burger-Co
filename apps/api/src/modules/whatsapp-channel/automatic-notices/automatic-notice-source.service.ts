import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import { createHmac } from 'node:crypto';
import { deterministicNotificationHash } from '../../notifications/domain';
import { pickupCustomerMessage, deliveryOnTheWayMessage } from '../../orders/customer-notifications/customer-notification.copy';
import { resolveCrmHashSecrets } from '../../sofia/crm/crm-hash-secrets';
import { acquireCrmLogicalIdentityLock } from '../../sofia/crm/crm-advisory-lock';
import { WhatsappClosingGroupService } from '../whatsapp-closing-group.service';
import { CASH_CLOSE_GROUP_BODY, WhatsappCashCloseSourceService } from '../transactional-documents/whatsapp-cash-close-source.service';
import { canonicalTransactionalDocumentBody, normalizeTransactionalPhone, WhatsappTransactionalDocumentService } from '../transactional-documents/whatsapp-transactional-document.service';
import { resolveTransactionalRecipient } from '../transactional-documents/transactional-recipient';
import { noticeHash, sha256, parentNoticeEvent, type NoticeEvent, type NoticeFacts, type AutomaticPolicy } from './automatic-notice.contract';

type Context = Readonly<{ event: NoticeEvent; sourceId: string; sourceVersion: number; occurredAt: Date; actorId: string }>;
export class NoticeSuppression extends Error {}
function blocked(reason: string): never { throw new NoticeSuppression(reason); }

const orderSelect = {
  id: true, type: true, status: true, revision: true, servedAt: true, kitchenPendingSince: true,
  deliveryWorkflowStatus: true, customerPhone: true,
  orderCheckout: { select: { customerId: true } },
} satisfies Prisma.OrderTicketSelect;

@Injectable()
export class AutomaticNoticeSourceService {
  constructor(private readonly config: ConfigService,
    private readonly documents: WhatsappTransactionalDocumentService,
    private readonly closures: WhatsappCashCloseSourceService,
    private readonly groups: WhatsappClosingGroupService) {}

  async read(context: Context, policy: AutomaticPolicy, tx: Prisma.TransactionClient, lock = false) {
    const { sourceId, sourceVersion, occurredAt } = context;
    const event = parentNoticeEvent(context.event);
    if (lock) await tx.$queryRaw`SELECT id FROM whatsapp_provider_accounts WHERE id = ${policy.accountId} FOR SHARE NOWAIT`;
    const account = await tx.whatsappProviderAccount.findUnique({ where: { id: policy.accountId } });
    if (!account || account.provider !== 'qr_gateway' || account.status !== 'VERIFIED_RECEIVE_ONLY'
      || !account.lastVerifiedAt || !noticeHash.safeParse(account.externalAccountHash).success) {
      blocked('VERIFIED_ACCOUNT_REQUIRED');
    }
    const base = { accountHash: account.externalAccountHash, accountVersion: account.configurationVersion };
    if (event === 'CASH_CLOSED') {
      const binding = await this.closures.describe(sourceId, tx);
      if (binding.closedAt !== occurredAt.toISOString() || binding.snapshotId !== `cash-close-${sourceId}`) blocked('SOURCE_CHANGED');
      if (lock) await this.closures.assertCurrent(binding, tx);
      if (lock) await tx.$queryRaw`SELECT key FROM settings WHERE key = 'WHATSAPP_CLOSING_GROUP_SELECTION_V1' FOR SHARE NOWAIT`;
      const selection = await this.groups.selectionForCashClose(tx);
      if (!selection || selection.accountHash !== base.accountHash) blocked('VERIFIED_GROUP_REQUIRED');
      return { facts: { ...base, sourceHash: binding.snapshotHash, destination: { kind: 'GROUP', selection } } satisfies NoticeFacts,
        body: CASH_CLOSE_GROUP_BODY, target: { kind: 'GROUP' as const, selection },
        render: () => this.closures.render(binding) };
    }
    if (event === 'PURCHASE' || event === 'PAYMENT') {
      if (lock) await this.documents.lockCanonicalSource({ kind: 'SALE', id: sourceId, version: 1 }, tx);
      const sale = await tx.sale.findUnique({ where: { id: sourceId }, select: {
        soldAt: true, customerPhone: true, orderTicket: { select: orderSelect },
      } });
      if (!sale || sale.soldAt.getTime() !== occurredAt.getTime() || sourceVersion !== 1) blocked('SOURCE_CHANGED');
      if (sale.customerPhone && sale.orderTicket?.customerPhone
        && normalizeTransactionalPhone(sale.customerPhone) !== normalizeTransactionalPhone(sale.orderTicket.customerPhone)) {
        blocked('CUSTOMER_IDENTITY_AMBIGUOUS');
      }
      const binding = await this.documents.describeSale(sourceId, tx);
      const recipient = await this.recipient(sale.customerPhone ?? sale.orderTicket?.customerPhone,
        sale.orderTicket?.orderCheckout?.customerId, policy, tx, lock);
      return { facts: { ...base, sourceHash: binding.documentBindingHash, destination: recipient.evidence } satisfies NoticeFacts,
        body: event === 'PURCHASE' ? canonicalTransactionalDocumentBody('SALE') : 'Confirmamos que recibimos el pago de tu compra.',
        target: { kind: 'CUSTOMER' as const, phone: recipient.phone },
        render: event === 'PURCHASE' ? () => this.documents.renderCanonicalDocument(binding) : null };
    }
    if (lock) await tx.$queryRaw`SELECT id FROM order_tickets WHERE id = ${sourceId} FOR UPDATE NOWAIT`;
    const order = await tx.orderTicket.findUnique({ where: { id: sourceId }, select: orderSelect });
    const takeaway = event === 'TAKEAWAY_SERVED';
    const reminder = context.event !== event;
    if (!order?.servedAt || !(takeaway ? ['TAKEAWAY', 'COUNTER'].includes(order.type) : order.type === 'DELIVERY') || order.status === 'CANCELLED'
      || order.kitchenPendingSince !== null || order.revision < sourceVersion || (!reminder && order.servedAt.getTime() !== occurredAt.getTime())
      || (!takeaway && order.deliveryWorkflowStatus === 'DELIVERED') || (reminder && takeaway && order.status === 'PAID')) {
      blocked('SOURCE_CHANGED');
    }
    const evidence = await tx.auditLog.findMany({ where: {
      entity: 'order_ticket', entityId: order.id, module: 'orders', action: 'KITCHEN_TRANSITION', result: 'SUCCESS',
      ...(!reminder ? { actorId: context.actorId } : {}),
      AND: [
        { newValues: { path: ['revision'], equals: sourceVersion } },
        { newValues: { path: ['servedAt'], equals: order.servedAt.toISOString() } },
        { OR: [{ newValues: { path: ['action'], equals: 'MARK_SERVED' } },
          { newValues: { path: ['action'], equals: 'MARK_READY' } }] },
      ],
    }, select: { id: true }, take: 2 });
    if (evidence.length !== 1) blocked('KITCHEN_EVIDENCE_REQUIRED');
    const recipient = await this.recipient(order.customerPhone, order.orderCheckout?.customerId, policy, tx, lock);
    const body = reminder
      ? takeaway ? 'Recordatorio: tu pedido sigue listo para recoger.' : 'Recordatorio: tu pedido va en camino.'
      : takeaway ? pickupCustomerMessage() : deliveryOnTheWayMessage();
    return { facts: { ...base, sourceHash: deterministicNotificationHash({
      event, orderId: order.id, kitchenAuditId: evidence[0]!.id, servedAt: order.servedAt.toISOString(), sourceVersion,
    }), destination: recipient.evidence } satisfies NoticeFacts,
      body,
      target: { kind: 'CUSTOMER' as const, phone: recipient.phone }, render: null };
  }

  private async recipient(raw: string | null | undefined, expectedCustomerId: string | null | undefined,
    policy: AutomaticPolicy, tx: Prisma.TransactionClient, lock: boolean): Promise<{ phone: string; evidence: Extract<NoticeFacts['destination'], { kind: 'CUSTOMER' }> }> {
    const phone = raw && /^[+0-9() .-]+$/.test(raw) ? normalizeTransactionalPhone(raw) : null;
    if (!phone) blocked('CUSTOMER_PHONE_REQUIRED');
    const secrets = resolveCrmHashSecrets(this.config);
    if (lock) await acquireCrmLogicalIdentityLock(tx, 'customer-phone', [phone.slice(2)]);
    const hashes = secrets.map(secret => createHmac('sha256', secret).update(`PHONE:${phone.slice(2)}`).digest('hex'));
    const matches = await tx.customerIdentity.findMany({ where: { type: 'PHONE', valueHash: { in: hashes } },
      include: { customer: { select: { status: true } } }, orderBy: { id: 'asc' } });
    const identity = matches.find(match => match.valueHash === hashes[0]) ?? matches[0];
    if (policy.customerMode === 'COMMERCIAL_CONTEXT') {
      if (matches.some(match => match.customerId !== identity?.customerId)
        || (expectedCustomerId && identity && expectedCustomerId !== identity.customerId)) blocked('CUSTOMER_IDENTITY_AMBIGUOUS');
      const context = await resolveTransactionalRecipient(tx, {
        conversationIds: [], customerId: expectedCustomerId ?? null, phone,
      }, true, true);
      if (!context.allowed) blocked(context.reasonCode);
      if (context.accountId !== policy.accountId
        || (identity && context.customerId && identity.customerId !== context.customerId)) blocked('CUSTOMER_IDENTITY_AMBIGUOUS');
      const customerId = context.customerId ?? identity?.customerId ?? expectedCustomerId ?? null;
      if (lock) {
        await tx.$queryRaw`SELECT id FROM whatsapp_conversations WHERE id = ${context.conversationId} FOR UPDATE NOWAIT`;
        if (customerId) {
          await tx.$queryRaw`SELECT id FROM crm_customers WHERE id = ${customerId} FOR UPDATE NOWAIT`;
          await tx.$queryRaw`SELECT id FROM crm_customer_consents WHERE customer_id = ${customerId} FOR SHARE NOWAIT`;
        }
        await tx.$queryRaw`SELECT id FROM sofia_customer_memories WHERE phone_normalized = ${phone.slice(2)} OR phone_normalized = ${phone} FOR SHARE NOWAIT`;
        return this.recipient(phone, expectedCustomerId, policy, tx, false);
      }
      // Absence of an opt-in is not a refusal. Respect actual opt-outs,
      // without requiring a CRM customer record or writing consent.
      const memory = await tx.sofiaCustomerMemory.findFirst({ where: {
        OR: [{ phoneNormalized: { in: [phone, phone.slice(2)] } }, ...(customerId ? [{ customerId }] : [])],
        consentState: 'OPTED_OUT',
      }, select: { id: true } });
      const latest = customerId ? await tx.customerConsent.findFirst({ where: {
        customerId, purpose: 'SERVICE', channel: 'WHATSAPP',
      }, orderBy: { version: 'desc' } }) : null;
      if (memory || latest?.status === 'REVOKED' || latest?.revokedAt) blocked('CUSTOMER_OPTED_OUT');
      return { phone, evidence: { kind: 'CUSTOMER', basis: 'INBOUND_SERVICE_CONTEXT',
        recipientHash: sha256(phone), conversationId: context.conversationId, customerId } };
    }

    if (!identity) blocked('CUSTOMER_IDENTITY_NOT_REGISTERED');
    if (matches.some(match => match.customerId !== identity.customerId)
      || (expectedCustomerId && expectedCustomerId !== identity.customerId)) blocked('CUSTOMER_IDENTITY_AMBIGUOUS');
    if (identity.customer.status !== 'ACTIVE') blocked('CUSTOMER_INACTIVE');
    if (policy.customerMode === 'ALLOWLIST' && !policy.allowedCustomerIds.includes(identity.customerId)) blocked('CUSTOMER_NOT_IN_SELECTED_LIST');
    if (lock) {
      await tx.$queryRaw`SELECT id FROM crm_customers WHERE id = ${identity.customerId} FOR UPDATE NOWAIT`;
      await tx.$queryRaw`SELECT id FROM crm_customer_identities WHERE id = ${identity.id} FOR SHARE NOWAIT`;
      await tx.$queryRaw`SELECT id FROM crm_customer_consents WHERE customer_id = ${identity.customerId} FOR SHARE NOWAIT`;
      return this.recipient(phone, expectedCustomerId, policy, tx, false);
    }
    const consent = await tx.customerConsent.findFirst({ where: { customerId: identity.customerId,
      purpose: 'SERVICE', channel: 'WHATSAPP' }, orderBy: { version: 'desc' } });
    if (consent?.status !== 'GRANTED' || !consent.grantedAt || consent.grantedAt > new Date() || consent.revokedAt
      || !noticeHash.safeParse(consent.evidenceHash).success) blocked('SERVICE_CONSENT_REQUIRED');
    return { phone, evidence: { kind: 'CUSTOMER' as const, customerId: identity.customerId, identityId: identity.id,
      identityHash: identity.valueHash, consentVersion: consent.version, consentEvidence: consent.evidenceHash } };
  }
}
