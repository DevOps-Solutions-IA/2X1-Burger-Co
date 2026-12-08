import { ConflictException, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { deterministicNotificationHash } from '../../notifications/domain';
import { parseChannelPolicy, WHATSAPP_CHANNEL_POLICY_SETTING_KEY } from '../../whatsapp-control-plane/channel-policy/whatsapp-channel-policy.types';
import { AUTOMATIC_NOTICE_POLICY_KEY, AUTOMATIC_NOTICE_TTL_MS, automaticPolicy, noticeId,
  parentNoticeEvent, type AutomaticPolicy, type NoticeEvent, type NoticeFacts } from './automatic-notice.contract';
import { AutomaticNoticeSourceService, NoticeSuppression } from './automatic-notice-source.service';

const REMINDER_COOLDOWN_MS = 5 * 60_000;
export const noticeKey = (event: NoticeEvent, sourceId: string) => `fc05:${event}:${sourceId}`;
const legacyEvents = {
  PURCHASE: ['SALE_RECEIPT', 'INVOICE', 'PAYMENT_RECEIPT'],
  PAYMENT: ['SALE_RECEIPT', 'INVOICE', 'PAYMENT_RECEIPT'],
  TAKEAWAY_SERVED: ['READY_FOR_PICKUP'],
  DELIVERY_KITCHEN_EXIT: ['IN_TRANSIT'],
  CASH_CLOSED: ['CASH_CLOSE'],
};
const safeFields = {
  key: true, sourceId: true, event: true, status: true, reason: true, occurredAt: true, acceptedAt: true, deliveredAt: true,
} satisfies Prisma.WhatsappAutomaticNoticeSelect;
type Capture = {
  event: NoticeEvent; sourceId: string; sourceVersion: number; occurredAt: Date; actorId: string;
};

@Injectable()
export class AutomaticNoticeService {
  private readonly logger = new Logger(AutomaticNoticeService.name);

  constructor(private readonly prisma: PrismaService, private readonly source: AutomaticNoticeSourceService) {}

  async policy(tx: Pick<Prisma.TransactionClient, 'setting'>): Promise<AutomaticPolicy | null> {
    const row = await tx.setting.findUnique({ where: { key: AUTOMATIC_NOTICE_POLICY_KEY } });
    const parsed = automaticPolicy.safeParse(row?.value);
    if (!parsed.success || row?.isPublic) return null;
    // Old normal-operation policy is read as order-phone routing. The historical
    // stored policy is retained; signed canary grants cannot authorize this mode.
    return parsed.data.customerMode === 'VERIFIED_CONSENT'
      ? { ...parsed.data, customerMode: 'COMMERCIAL_CONTEXT' }
      : parsed.data;
  }

  async channelEnabled(tx: Pick<Prisma.TransactionClient, 'setting'>): Promise<boolean> {
    const row = await tx.setting.findUnique({ where: { key: WHATSAPP_CHANNEL_POLICY_SETTING_KEY } });
    const channel = parseChannelPolicy(row?.value);
    return Boolean(channel?.enabled && !channel.paused && !row?.isPublic);
  }

  async list() {
    return this.prisma.whatsappAutomaticNotice.findMany({ orderBy: { createdAt: 'desc' }, take: 100, select: safeFields });
  }

  async captureSale(tx: Prisma.TransactionClient, saleId: string, actorId: string) {
    return this.captureSafely(tx, async policy => {
      const sale = await tx.sale.findUniqueOrThrow({ where: { id: saleId }, select: { soldAt: true, orderTicketId: true } });
      const context = { sourceId: saleId, sourceVersion: 1, occurredAt: sale.soldAt, actorId };
      const purchase = await this.capture(tx, policy, { ...context, event: 'PURCHASE' }, sale.orderTicketId);
      const payment = await this.capture(tx, policy, { ...context, event: 'PAYMENT' }, sale.orderTicketId);
      return [purchase, payment].filter(Boolean);
    });
  }

  async captureServed(tx: Prisma.TransactionClient, order: { id: string; revision: number; servedAt: Date | null; type: string }, actorId: string) {
    if (!order.servedAt || !['TAKEAWAY', 'COUNTER', 'DELIVERY'].includes(order.type)) return null;
    const occurredAt = order.servedAt;
    const event = order.type === 'DELIVERY' ? 'DELIVERY_KITCHEN_EXIT' : 'TAKEAWAY_SERVED';
    return this.captureSafely(tx, policy => this.capture(tx, policy, {
      event, sourceId: order.id, sourceVersion: order.revision, occurredAt, actorId,
    }));
  }

  async captureClosure(tx: Prisma.TransactionClient, session: { id: string; closedAt: Date | null }, actorId: string) {
    if (!session.closedAt) return null;
    const occurredAt = session.closedAt;
    return this.captureSafely(tx, policy => this.capture(tx, policy, {
      event: 'CASH_CLOSED', sourceId: session.id, sourceVersion: 1, occurredAt, actorId,
    }));
  }

  async saleHistory(saleId: string) {
    return this.prisma.whatsappAutomaticNotice.findMany({ where: { sourceId: saleId,
      event: { in: ['PURCHASE', 'PAYMENT'] },
    }, select: safeFields, orderBy: { event: 'asc' } });
  }

  async orderHistory(orderId: string) {
    return this.prisma.whatsappAutomaticNotice.findMany({ where: { sourceId: orderId,
      event: { in: ['TAKEAWAY_SERVED', 'DELIVERY_KITCHEN_EXIT', 'TAKEAWAY_REMINDER', 'DELIVERY_REMINDER'] },
    }, select: safeFields, orderBy: { createdAt: 'desc' } });
  }

  async reminder(orderId: string, actorId: string) {
    noticeId.parse(orderId);
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM order_tickets WHERE id = ${orderId} FOR UPDATE`;
      const policy = await this.policy(tx);
      if (!policy?.remindersEnabled || policy.paused) throw new ConflictException('REMINDER_DISABLED');
      const originals = await tx.whatsappAutomaticNotice.findMany({ where: {
        sourceId: orderId, event: { in: ['TAKEAWAY_SERVED', 'DELIVERY_KITCHEN_EXIT'] },
      }, take: 2 });
      const original = originals[0];
      const now = new Date();
      if (originals.length !== 1 || !original || !['ACCEPTED', 'DELIVERED'].includes(original.status) || !original.acceptedAt
        || now.getTime() < original.acceptedAt.getTime() + REMINDER_COOLDOWN_MS
        || now.getTime() >= original.expiresAt.getTime()) throw new ConflictException('REMINDER_NOT_ELIGIBLE');
      const event = original.event === 'TAKEAWAY_SERVED' ? 'TAKEAWAY_REMINDER' : 'DELIVERY_REMINDER';
      const request = await this.capture(tx, policy, { event, sourceId: orderId, sourceVersion: original.sourceVersion,
        occurredAt: now, actorId }, null, original.factsHash);
      if (!request) throw new ConflictException('REMINDER_NOT_ELIGIBLE');
      return request;
    });
  }

  private async captureSafely<T>(tx: Prisma.TransactionClient, work: (policy: AutomaticPolicy) => Promise<T>) {
    // Fixed savepoint name with no caller interpolation. A provider is never reached from this transaction.
    await tx.$executeRaw`SAVEPOINT fc05_notice_capture`;
    try {
      const policy = await this.policy(tx);
      const result = policy ? await work(policy) : null;
      await tx.$executeRaw`RELEASE SAVEPOINT fc05_notice_capture`;
      return result;
    } catch {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT fc05_notice_capture`;
      await tx.$executeRaw`RELEASE SAVEPOINT fc05_notice_capture`;
      this.logger.error('FC05_NOTICE_CAPTURE_FAILED');
      return { status: 'ERROR' as const, reason: 'NOTICE_CAPTURE_FAILED' };
    }
  }

  private async capture(tx: Prisma.TransactionClient, policy: AutomaticPolicy, context: Capture,
    alternateSourceId?: string | null, expectedFactsHash?: string | null) {
    const event = parentNoticeEvent(context.event);
    if (!policy.enabled[event]) return null;
    const key = noticeKey(context.event, context.sourceId);
    const existing = await tx.whatsappAutomaticNotice.findUnique({ where: { key }, select: safeFields });
    if (existing) return existing;
    const now = new Date();
    const expiresAt = new Date(context.occurredAt.getTime() + AUTOMATIC_NOTICE_TTL_MS);
    let reason: string | null = null;
    let facts: NoticeFacts | undefined;
    const historical = await tx.notificationIntent.findFirst({ where: {
      aggregateId: { in: alternateSourceId ? [context.sourceId, alternateSourceId] : [context.sourceId] },
      eventType: { in: legacyEvents[event] }, channel: 'WHATSAPP', purpose: 'SERVICE',
    }, select: { id: true } });
    if (historical) reason = 'HISTORICAL_NOTICE_EXISTS';
    else if (expiresAt <= now || context.occurredAt > now) reason = 'SOURCE_EVENT_EXPIRED';
    else if (policy.paused || !(await this.channelEnabled(tx))) reason = 'CHANNEL_PAUSED';
    else {
      try {
        facts = (await this.source.read(context, policy, tx)).facts;
        if (expectedFactsHash !== undefined && expectedFactsHash !== deterministicNotificationHash(facts)) {
          facts = undefined;
          reason = 'REMINDER_BINDING_CHANGED';
        }
      } catch (error) {
        reason = error instanceof NoticeSuppression ? error.message : 'CANONICAL_SOURCE_UNAVAILABLE';
      }
    }
    const status = reason ? 'SUPPRESSED' : 'PENDING';
    const inserted = await tx.whatsappAutomaticNotice.createMany({ skipDuplicates: true, data: {
      ...context, key, policyHash: deterministicNotificationHash(policy), status, reason, expiresAt,
      nextCheckAt: now, ...(facts ? { facts, factsHash: deterministicNotificationHash(facts) } : {}),
    } });
    if (inserted.count) await tx.whatsappAutomaticNoticeTransition.create({ data: { noticeKey: key, status, reason } });
    return tx.whatsappAutomaticNotice.findUniqueOrThrow({ where: { key }, select: safeFields });
  }
}
