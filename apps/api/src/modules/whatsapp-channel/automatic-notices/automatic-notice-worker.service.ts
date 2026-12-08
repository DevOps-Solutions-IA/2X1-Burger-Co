import { Injectable, Logger, OnApplicationShutdown, OnModuleInit, Optional } from '@nestjs/common';
import type { Prisma, WhatsappAutomaticNotice } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { deterministicNotificationHash } from '../../notifications/domain';
import { WHATSAPP_CHANNEL_POLICY_SETTING_KEY } from '../../whatsapp-control-plane/channel-policy/whatsapp-channel-policy.types';
import type { PrivateTransactionalDocument } from '../transactional-documents/whatsapp-transactional-document.service';
import { AUTOMATIC_NOTICE_LEASE_MS, AUTOMATIC_NOTICE_POLICY_KEY, NOTICE_CONTRACT, noticeEvent, noticeFacts, noticeHash,
  parentNoticeEvent, sha256, resolveAutomaticAuthorization, type AutomaticDispatchAuthority, type AutomaticDeployment, type AutomaticPolicy } from './automatic-notice.contract';
import { AutomaticNoticeService, noticeKey } from './automatic-notice.service';
import { AutomaticNoticeSourceService, NoticeSuppression } from './automatic-notice-source.service';

// Deployment-owned boundary. An implementation must reserve outside the database,
// atomically with epoch/quota checks, and fence the verified connection through I/O.
export abstract class AutomaticNoticeTransport {
  isEnabled?(): boolean;
  abstract deployment(): Promise<(AutomaticDeployment & {ready:boolean}) | null>;
  abstract dispatch(input: Readonly<{
    grant: AutomaticDispatchAuthority; key: string; attemptId: string; payloadHash: string; accountHash: string;
    accountVersion: number; target: { kind: 'CUSTOMER'; phone: string } |
      { kind: 'GROUP'; selection: { revision: number; groupHash: string; accountHash: string } };
    body: string; document: PrivateTransactionalDocument | null; expiresAt: Date;
    dailyLimit: number; perDestinationDailyLimit: number;
  }>, tx: Prisma.TransactionClient): Promise<
    { status: 'ACCEPTED'; providerMessageHash: string; acceptanceHash: string; acceptedAt?: Date } | { status: 'REJECTED_BEFORE_IO' } | { status: 'UNKNOWN' }>;
  abstract readDeliveryReceipt(input: Readonly<{
    accountHash: string; providerMessageHash: string; payloadHash: string;
  }>): Promise<{ hash: string; deliveredAt: Date } | null>;
}

@Injectable()
export class AutomaticNoticeWorker implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(AutomaticNoticeWorker.name);
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private activeDrain?: Promise<void>;

  constructor(private readonly prisma: PrismaService, private readonly notices: AutomaticNoticeService,
    private readonly sources: AutomaticNoticeSourceService, @Optional() private readonly transport?: AutomaticNoticeTransport) {}

  onModuleInit() { if (this.transport && this.transport.isEnabled?.() !== false) this.schedule(0); }
  onApplicationShutdown() { this.stopped = true; clearTimeout(this.timer); }

  private schedule(delay: number) {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      void this.drain().catch(() => this.logger.error('FC05_NOTICE_WORKER_FAILED')).finally(() => this.schedule(500));
    }, delay);
    this.timer.unref();
  }

  drain(): Promise<void> {
    // Independent notices can fence the same source order (e.g. SERVIDA and its
    // sale PDF). Join the existing batch instead of competing for its NOWAIT locks.
    return this.activeDrain ??= Promise.resolve().then(() => this.drainBatch()).finally(() => {
      this.activeDrain = undefined;
    });
  }

  private async drainBatch() {
    if (!this.transport) return;
    const now = new Date();
    const rows = await this.prisma.whatsappAutomaticNotice.findMany({ where: { OR: [
      { status: 'PENDING', nextCheckAt: { lte: now } },
      { status: 'IN_FLIGHT', leaseUntil: { lte: now } },
      { status: 'ACCEPTED', nextCheckAt: { lte: now } },
    ] }, orderBy: { nextCheckAt: 'asc' }, take: 25 });
    const immediate = rows.filter(row => row.event !== 'PAYMENT' || row.status !== 'PENDING');
    const payments = rows.filter(row => row.event === 'PAYMENT' && row.status === 'PENDING');
    const advance = (row: WhatsappAutomaticNotice) =>
      this.advance(row).catch(() => this.logger.error('FC05_NOTICE_ADVANCE_FAILED'));
    // The QR ownership lock covers provider I/O. Avoid competing transactions on one session.
    for (const row of immediate) await advance(row);
    for (const row of payments) await advance(row);
  }

  private async advance(row: WhatsappAutomaticNotice) {
    const now = new Date();
    if (row.status === 'IN_FLIGHT') {
      await this.prisma.$transaction(tx => this.transition(tx, row, 'UNKNOWN', 'ATTEMPT_LEASE_EXPIRED'));
      return;
    }
    const facts = noticeFacts.safeParse(row.facts);
    if (!facts.success || deterministicNotificationHash(facts.data) !== row.factsHash) {
      if (row.status === 'PENDING') await this.prisma.$transaction(tx => this.transition(tx, row, 'ERROR', 'FACTS_INVALID'));
      return;
    }
    if (row.status === 'ACCEPTED') {
      await this.reconcile(row, facts.data.accountHash);
      return;
    }
    const event = noticeEvent.safeParse(row.event);
    if (!event.success || noticeKey(event.data, row.sourceId) !== row.key) {
      await this.prisma.$transaction(tx => this.transition(tx, row, 'ERROR', 'EVENT_INVALID'));
      return;
    }
    if (row.expiresAt <= now) {
      await this.prisma.$transaction(tx => this.transition(tx, row, 'EXPIRED', 'NOTICE_EXPIRED'));
      return;
    }
    if (event.data === 'PAYMENT') {
      const purchase = await this.prisma.whatsappAutomaticNotice.findUnique({
        where: { key: noticeKey('PURCHASE', row.sourceId) }, select: { status: true },
      });
      // Both notices can be selected. The shared sale fence must not suppress
      // one due to the other concurrently rendering or dispatching its content.
      if (purchase && ['PENDING', 'IN_FLIGHT'].includes(purchase.status)) return;
    }
    const policy = await this.notices.policy(this.prisma);
    if (!policy || !this.matchesPolicy(row, policy) || !(await this.notices.channelEnabled(this.prisma))) {
      await this.prisma.$transaction(tx => this.transition(tx, row, 'SUPPRESSED', 'POLICY_CHANGED'));
      return;
    }
    const groupHash = facts.data.destination.kind === 'GROUP' ? facts.data.destination.selection.groupHash : undefined;
    const deployment = await this.transport!.deployment();
    const grant = deployment && resolveAutomaticAuthorization(deployment,
      { policy, accountHash: facts.data.accountHash, occurredAt: row.occurredAt, groupHash }, now);
    if (!grant) {
      await this.prisma.$transaction(tx => this.transition(tx, row, 'SUPPRESSED', 'DEPLOYMENT_AUTHORIZATION_REQUIRED'));
      return;
    }
    if (!deployment?.ready) {
      await this.defer(row, 2000, 'CHANNEL_UNAVAILABLE');
      return;
    }

    const context = { ...row, event: event.data };
    let prepared;
    let document;
    try {
      prepared = await this.prisma.$transaction(tx => this.sources.read(context, policy, tx));
      if (deterministicNotificationHash(prepared.facts) !== row.factsHash) throw new NoticeSuppression('SOURCE_OR_RECIPIENT_CHANGED');
      document = prepared.render ? await prepared.render() : null;
      if (document && (document.sha256 !== sha256(document.bytes) || document.bytes.length > 10 * 1024 * 1024
        || !/^[A-Za-z0-9._-]{1,120}\.pdf$/.test(document.fileName)
        || !document.bytes.subarray(0, 5).equals(Buffer.from('%PDF-')))) {
        throw new NoticeSuppression('DOCUMENT_INVALID');
      }
    } catch (error) {
      await this.prisma.$transaction(tx => this.transition(tx, row, 'SUPPRESSED',
        error instanceof NoticeSuppression ? error.message : 'SOURCE_UNAVAILABLE'));
      return;
    }
    const documentHash = document?.sha256 ?? null;
    const hashPayload = (body: string) => deterministicNotificationHash({
      contract: NOTICE_CONTRACT, key: row.key, factsHash: row.factsHash, policyHash: row.policyHash,
      authorizationId: grant.authorizationId, bodyHash: sha256(body), documentHash,
    });
    const payloadHash = hashPayload(prepared.body);
    const attemptId = randomUUID();
    const leaseUntil = new Date(Math.min(Date.now() + AUTOMATIC_NOTICE_LEASE_MS, row.expiresAt.getTime()));
    if (leaseUntil <= new Date()) return;
    const quotaAccountHash = facts.data.accountHash;
    const quotaRecipientHash = deterministicNotificationHash(facts.data.destination.kind === 'GROUP'
      ? { groupHash: facts.data.destination.selection.groupHash } : 'recipientHash' in facts.data.destination
        ? { recipientHash: facts.data.destination.recipientHash } : { customerId: facts.data.destination.customerId });
    const quotaDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Bogota', dateStyle: 'short' }).format(new Date());
    const claimed = await this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`fc05-quota:${quotaAccountHash}:${quotaDay}`}, 0))`;
      const bucket = { quotaAccountHash, quotaDay };
      const total = await tx.whatsappAutomaticNotice.count({ where: bucket });
      const destinationTotal = await tx.whatsappAutomaticNotice.count({ where: { ...bucket, quotaRecipientHash } });
      if (total >= policy.dailyLimit || destinationTotal >= policy.perDestinationDailyLimit) {
        await this.transition(tx, row, 'SUPPRESSED', 'DAILY_QUOTA_EXHAUSTED');
        return false;
      }
      if (leaseUntil <= new Date()) return false;
      return this.transition(tx, row, 'IN_FLIGHT', null, { attemptId, leaseUntil, nextCheckAt: leaseUntil,
        authorizationId: grant.authorizationId, documentHash, payloadHash, quotaAccountHash, quotaRecipientHash, quotaDay,
      });
    });
    if (!claimed) return;
    const attempt = { ...row, status: 'IN_FLIGHT', attemptId };
    let dispatched = false;
    try {
      await this.prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT key FROM whatsapp_automatic_notices WHERE key = ${row.key} FOR UPDATE NOWAIT`;
        const current = await tx.whatsappAutomaticNotice.findUnique({ where: { key: row.key } });
        if (current?.status !== 'IN_FLIGHT' || current.attemptId !== attemptId || current.payloadHash !== payloadHash
          || current.documentHash !== documentHash || current.authorizationId !== grant.authorizationId) return;
        await tx.$queryRaw`SELECT key FROM settings WHERE key IN (${AUTOMATIC_NOTICE_POLICY_KEY}, ${WHATSAPP_CHANNEL_POLICY_SETTING_KEY}) ORDER BY key FOR SHARE NOWAIT`;
        const finalPolicy = await this.notices.policy(tx);
        if (!finalPolicy || !this.matchesPolicy(row, finalPolicy) || !(await this.notices.channelEnabled(tx))) {
          await this.transition(tx, attempt, 'SUPPRESSED', 'POLICY_CHANGED');
          return;
        }
        const preparedFinal = await this.sources.read(context, finalPolicy, tx, true);
        const finalDeployment = await this.transport!.deployment();
        const finalGrant = finalDeployment && resolveAutomaticAuthorization(finalDeployment,
          { policy: finalPolicy, accountHash: facts.data.accountHash, occurredAt: row.occurredAt, groupHash });
        if (!finalDeployment?.ready || !finalGrant || deterministicNotificationHash(finalGrant) !== deterministicNotificationHash(grant)
          || deterministicNotificationHash(preparedFinal.facts) !== row.factsHash || hashPayload(preparedFinal.body) !== payloadHash
          || leaseUntil <= new Date()) {
          await this.transition(tx, attempt, 'SUPPRESSED', 'FINAL_FENCE_CHANGED');
          return;
        }
        dispatched = true;
        const result = await this.transport!.dispatch({
          grant: finalGrant, key: row.key, attemptId, payloadHash, accountHash: facts.data.accountHash,
          accountVersion: facts.data.accountVersion, target: preparedFinal.target, body: preparedFinal.body,
          document, expiresAt: leaseUntil, dailyLimit: finalPolicy.dailyLimit,
          perDestinationDailyLimit: finalPolicy.perDestinationDailyLimit,
        }, tx);
        if (result.status === 'ACCEPTED' && noticeHash.safeParse(result.providerMessageHash).success
          && noticeHash.safeParse(result.acceptanceHash).success) {
          await this.transition(tx, attempt, 'ACCEPTED', null, { providerMessageHash: result.providerMessageHash,
            acceptanceHash: result.acceptanceHash, acceptedAt: result.acceptedAt ?? new Date(), nextCheckAt: new Date() });
        } else if (result.status === 'REJECTED_BEFORE_IO') {
          await this.transition(tx, attempt, 'ERROR', 'DISPATCH_PRECONDITION_FAILED');
        } else {
          await this.transition(tx, attempt, 'UNKNOWN', 'PROVIDER_RESULT_UNKNOWN');
        }
      }, { timeout: AUTOMATIC_NOTICE_LEASE_MS });
    } catch {
      await this.prisma.$transaction(tx => this.transition(tx, attempt,
        dispatched ? 'UNKNOWN' : 'ERROR', dispatched ? 'PROVIDER_RESULT_UNKNOWN' : 'FINAL_FENCE_UNAVAILABLE'));
    }
  }

  private matchesPolicy(row: WhatsappAutomaticNotice, policy: AutomaticPolicy) {
    const event = noticeEvent.parse(row.event);
    return !policy.paused && policy.enabled[parentNoticeEvent(event)] && deterministicNotificationHash(policy) === row.policyHash
      && (event === parentNoticeEvent(event) || policy.remindersEnabled);
  }

  private async reconcile(row: WhatsappAutomaticNotice, accountHash: string) {
    if (!row.providerMessageHash || !row.payloadHash || !row.acceptedAt) return;
    const evidence = await this.transport!.readDeliveryReceipt({ accountHash, providerMessageHash: row.providerMessageHash,
      payloadHash: row.payloadHash });
    const now = new Date();
    if (!evidence || !noticeHash.safeParse(evidence.hash).success || !Number.isFinite(evidence.deliveredAt.getTime())
      || evidence.deliveredAt < row.acceptedAt || evidence.deliveredAt > now) {
      await this.defer(row, 30_000, null);
      return;
    }
    await this.prisma.$transaction(tx => this.transition(tx, row, 'DELIVERED', null,
      { receiptHash: evidence.hash, deliveredAt: evidence.deliveredAt }));
  }

  private async defer(row: WhatsappAutomaticNotice, delayMs: number, reason: string | null) {
    await this.prisma.whatsappAutomaticNotice.updateMany({
      where: { key: row.key, status: row.status, nextCheckAt: row.nextCheckAt },
      data: { nextCheckAt: new Date(Date.now() + delayMs), reason },
    });
  }

  private async transition(tx: Prisma.TransactionClient, row: Pick<WhatsappAutomaticNotice, 'key' | 'status' | 'attemptId'>,
    status: string, reason: string | null, data: Prisma.WhatsappAutomaticNoticeUpdateManyMutationInput = {}) {
    const changed = await tx.whatsappAutomaticNotice.updateMany({
      where: { key: row.key, status: row.status, attemptId: row.attemptId }, data: { ...data, status, reason },
    });
    if (!changed.count) return false;
    await tx.whatsappAutomaticNoticeTransition.create({ data: { noticeKey: row.key, status, reason } });
    return true;
  }
}
