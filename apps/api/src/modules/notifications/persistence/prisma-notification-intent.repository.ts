import { Injectable } from '@nestjs/common';
import { NotificationIntentStatus, Prisma, SofiaCommandStatus } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  type ClaimNotificationIntentInput,
  type CreateNotificationIntentInput,
  type NotificationIntentCreateClient,
  type DeferNotificationReconciliationInput,
  type MarkNotificationCommandPendingInput,
  type MarkNotificationDispatchedInput,
  type MarkNotificationFailureInput,
  type MarkNotificationPreDispatchFailureInput,
  type MarkNotificationSuppressedInput,
  type NotificationClaimCandidate,
  type NotificationClaimResult,
  type NotificationMaintenanceCandidate,
  type NotificationReconciliationCandidate,
  NotificationIntentRepository,
  type ReconcileNotificationIntentInput,
  type RenewNotificationIntentClaimInput,
  type SettleNotificationMaintenanceInput,
  type NotificationIntentVersionInput,
} from './notification-intent.repository';

const IDEMPOTENCY_CONFLICT = 'NOTIFICATION_INTENT_IDEMPOTENCY_CONFLICT';
const STALE_TRANSITION = 'STALE_NOTIFICATION_INTENT_VERSION';
const TRANSACTIONAL_COMMAND = 'WHATSAPP_SEND_TRANSACTIONAL';
const GROUP_AGGREGATE = 'CASH_CLOSE_GROUP';
const RUNNING = 'SOFIA_COMMAND_ALREADY_RUNNING';
const APPROVAL_STATUSES: SofiaCommandStatus[] = [SofiaCommandStatus.APPROVAL_REQUIRED, SofiaCommandStatus.APPROVED];
const evidenceInclude = {
  secureCommand: { select: { id: true, commandType: true, status: true, expiresAt: true,
    failureClass: true, version: true, claimedAt: true } },
  outboundMessage: { select: { id: true, secureCommandId: true, status: true,
    unknownResult: true, providerMessageId: true, sentAt: true } },
} as const;
type IntentEvidence = Prisma.NotificationIntentGetPayload<{ include: typeof evidenceInclude }>;

function liveApproval(now: Date): Prisma.NotificationIntentWhereInput {
  return {
    status: NotificationIntentStatus.COMMAND_PENDING,
    secureCommand: { is: { commandType: TRANSACTIONAL_COMMAND,
      status: { in: APPROVAL_STATUSES }, expiresAt: { gt: now },
      claimedAt: null,
      OR: [{ failureClass: null }, { failureClass: { not: 'UNKNOWN_RESULT' } }] } },
    outboundMessage: { is: { status: { in: ['APPROVAL_PENDING', 'QUEUED'] }, unknownResult: false,
      providerMessageId: null, sentAt: null } },
    AND: [
      { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      { OR: [{ lastErrorCode: null }, { lastErrorCode: { not: RUNNING } }] },
    ],
  };
}

@Injectable()
export class PrismaNotificationIntentRepository extends NotificationIntentRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async create(input: CreateNotificationIntentInput, client?: NotificationIntentCreateClient) {
    const database = client ?? this.prisma;
    const identity = {
      aggregateType: input.aggregateType,
      sourceEventId: input.sourceEventId,
      channel: input.channel,
      purpose: input.purpose,
    };
    const status = input.policyOutcome === 'SUPPRESSED'
      ? NotificationIntentStatus.SUPPRESSED
      : NotificationIntentStatus.PENDING;

    let intent;
    try {
      intent = await database.notificationIntent.upsert({
        where: { aggregateType_sourceEventId_channel_purpose: identity },
        create: {
          eventType: input.eventType,
          sourceEventId: input.sourceEventId,
          aggregateType: input.aggregateType,
          aggregateId: input.aggregateId,
          aggregateVersion: input.aggregateVersion,
          customerId: input.customerId,
          conversationId: input.conversationId,
          channel: input.channel,
          purpose: input.purpose,
          factEnvelope: input.factEnvelope,
          factHash: input.factHash,
          policyOutcome: input.policyOutcome,
          policyReason: input.policyReason,
          consentVersion: input.consentVersion,
          handoffVersion: input.handoffVersion,
          status,
          expiresAt: input.expiresAt,
          completedAt: status === NotificationIntentStatus.SUPPRESSED ? input.now : null,
        },
        update: {},
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
      intent = await database.notificationIntent.findUnique({
        where: { aggregateType_sourceEventId_channel_purpose: identity },
      });
      if (!intent) throw error;
    }

    const sameBinding =
      intent.eventType === input.eventType
      && intent.aggregateId === input.aggregateId
      && intent.aggregateVersion === input.aggregateVersion
      && intent.customerId === input.customerId
      && intent.conversationId === input.conversationId
      && intent.factHash === input.factHash
      && intent.policyOutcome === input.policyOutcome
      && intent.policyReason === input.policyReason
      && intent.consentVersion === input.consentVersion
      && intent.handoffVersion === input.handoffVersion;
    if (!sameBinding) throw new Error(IDEMPOTENCY_CONFLICT);
    return intent;
  }

  findById(notificationIntentId: string) {
    return this.prisma.notificationIntent.findUnique({ where: { id: notificationIntentId } });
  }

  findClaimCandidates(now: Date, limit: number, maxAttempts: number): Promise<readonly NotificationClaimCandidate[]> {
    return this.prisma.notificationIntent.findMany({
      where: {
        aggregateType: { not: GROUP_AGGREGATE },
        attempts: { lt: maxAttempts },
        AND: [
          { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
          { OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }] },
          {
            OR: [
              { status: NotificationIntentStatus.PENDING },
              {
                status: NotificationIntentStatus.CLAIMED,
                leaseExpiresAt: { lte: now },
              },
            ],
          },
        ],
      },
      select: { id: true, status: true },
      orderBy: [{ nextRetryAt: 'asc' }, { createdAt: 'asc' }],
      take: limit,
    });
  }

  findReconciliationCandidates(
    now: Date,
    limit: number,
    maxAttempts: number,
    includeUnknownResult: boolean,
  ): Promise<readonly NotificationReconciliationCandidate[]> {
    return this.prisma.notificationIntent.findMany({
      where: {
        aggregateType: { not: GROUP_AGGREGATE },
        OR: [
          {
            status: { in: [NotificationIntentStatus.COMMAND_PENDING, NotificationIntentStatus.DISPATCHED] },
            attempts: { lt: maxAttempts },
            OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }],
          },
          { ...liveApproval(now), attempts: { gte: maxAttempts },
            OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }] },
          ...(includeUnknownResult ? [{ status: NotificationIntentStatus.UNKNOWN_RESULT }] : []),
        ],
      },
      select: {
        id: true,
        status: true,
        version: true,
        attempts: true,
        secureCommandId: true,
        outboundMessageId: true,
      },
      orderBy: [{ nextRetryAt: 'asc' }, { updatedAt: 'asc' }],
      take: limit,
    }) as Promise<readonly NotificationReconciliationCandidate[]>;
  }

  findMaintenanceCandidates(
    now: Date,
    limit: number,
    maxAttempts: number,
  ): Promise<readonly NotificationMaintenanceCandidate[]> {
    return this.prisma.notificationIntent.findMany({
      where: {
        aggregateType: { not: GROUP_AGGREGATE },
        OR: [
          {
            status: { in: [NotificationIntentStatus.PENDING, NotificationIntentStatus.CLAIMED] },
            expiresAt: { lte: now },
          },
          { status: NotificationIntentStatus.PENDING, attempts: { gte: maxAttempts } },
          {
            status: NotificationIntentStatus.CLAIMED,
            attempts: { gte: maxAttempts },
            leaseExpiresAt: { lte: now },
          },
          {
            status: { in: [NotificationIntentStatus.COMMAND_PENDING, NotificationIntentStatus.DISPATCHED] },
            attempts: { gte: maxAttempts },
            NOT: liveApproval(now),
            OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }],
          },
          {
            status: NotificationIntentStatus.COMMAND_PENDING,
            secureCommand: { is: { commandType: TRANSACTIONAL_COMMAND, expiresAt: { lte: now } } },
          },
          {
            status: NotificationIntentStatus.COMMAND_PENDING,
            secureCommand: { is: { commandType: TRANSACTIONAL_COMMAND } },
            expiresAt: { lte: now },
          },
        ],
      },
      select: {
        id: true,
        status: true,
        version: true,
        attempts: true,
        expiresAt: true,
        leaseExpiresAt: true,
      },
      orderBy: [{ expiresAt: 'asc' }, { updatedAt: 'asc' }],
      take: limit,
    }) as Promise<readonly NotificationMaintenanceCandidate[]>;
  }

  async claim(input: ClaimNotificationIntentInput): Promise<NotificationClaimResult> {
    await this.prisma.notificationIntent.updateMany({
      where: {
        id: input.notificationIntentId,
        aggregateType: { not: GROUP_AGGREGATE },
        status: { in: [NotificationIntentStatus.PENDING, NotificationIntentStatus.CLAIMED] },
        expiresAt: { lte: input.now },
      },
      data: {
        status: NotificationIntentStatus.EXPIRED,
        completedAt: input.now,
        claimOwnerHash: null,
        leaseExpiresAt: null,
        version: { increment: 1 },
      },
    });

    const claimed = await this.prisma.notificationIntent.updateMany({
      where: {
        id: input.notificationIntentId,
        aggregateType: { not: GROUP_AGGREGATE },
        attempts: { lt: input.maxAttempts },
        AND: [
          { OR: [{ expiresAt: null }, { expiresAt: { gt: input.now } }] },
          { OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: input.now } }] },
          {
            OR: [
              { status: NotificationIntentStatus.PENDING },
              {
                status: NotificationIntentStatus.CLAIMED,
                leaseExpiresAt: { lte: input.now },
              },
            ],
          },
        ],
      },
      data: {
        status: NotificationIntentStatus.CLAIMED,
        claimOwnerHash: input.claimOwnerHash,
        leaseExpiresAt: input.leaseExpiresAt,
        nextRetryAt: null,
        lastErrorCode: null,
        attempts: { increment: 1 },
        version: { increment: 1 },
      },
    });
    const intent = await this.findById(input.notificationIntentId);
    if (!intent) return { state: 'NOT_FOUND', intent: null };
    if (intent.aggregateType === GROUP_AGGREGATE) return { state: 'NOT_CLAIMABLE', intent };
    if (claimed.count === 1) return { state: 'CLAIMED', intent };

    if (
      intent.attempts >= input.maxAttempts
      && (intent.status === NotificationIntentStatus.PENDING || intent.status === NotificationIntentStatus.CLAIMED)
    ) {
      const exhausted = await this.prisma.notificationIntent.updateMany({
        where: {
          id: intent.id,
          version: intent.version,
          OR: [
            { status: NotificationIntentStatus.PENDING },
            { status: NotificationIntentStatus.CLAIMED, leaseExpiresAt: { lte: input.now } },
          ],
        },
        data: {
          status: NotificationIntentStatus.FAILED,
          completedAt: input.now,
          claimOwnerHash: null,
          leaseExpiresAt: null,
          lastErrorCode: 'NOTIFICATION_ATTEMPTS_EXHAUSTED',
          version: { increment: 1 },
        },
      });
      if (exhausted.count === 1) {
        const finalIntent = await this.findById(intent.id);
        return { state: 'ATTEMPTS_EXHAUSTED', intent: finalIntent ?? intent };
      }
    }
    if (intent.status === NotificationIntentStatus.UNKNOWN_RESULT) return { state: 'UNKNOWN_RESULT', intent };
    if (intent.status === NotificationIntentStatus.EXPIRED) return { state: 'EXPIRED', intent };
    if (intent.status === NotificationIntentStatus.CLAIMED) return { state: 'ACTIVE', intent };
    return { state: 'NOT_CLAIMABLE', intent };
  }

  async renewClaim(input: RenewNotificationIntentClaimInput): Promise<boolean> {
    const renewed = await this.prisma.notificationIntent.updateMany({
      where: {
        id: input.notificationIntentId,
        version: input.expectedVersion,
        status: NotificationIntentStatus.CLAIMED,
        claimOwnerHash: input.claimOwnerHash,
        leaseExpiresAt: { gt: input.now },
      },
      data: { leaseExpiresAt: input.leaseExpiresAt },
    });
    return renewed.count === 1;
  }

  async markCommandPending(input: MarkNotificationCommandPendingInput) {
    return this.prisma.$transaction(async tx => {
      const intent = await this.transition(
        {
          id: input.notificationIntentId,
          version: input.expectedVersion,
          status: NotificationIntentStatus.CLAIMED,
          claimOwnerHash: input.claimOwnerHash,
          leaseExpiresAt: { gt: input.now },
        },
        {
          status: NotificationIntentStatus.COMMAND_PENDING,
          secureCommandId: input.secureCommandId,
          outboundMessageId: input.outboundMessageId,
          claimOwnerHash: null,
          leaseExpiresAt: null,
          version: { increment: 1 },
        },
        tx,
      );
      // The transactional handler resolves the outbound through SofiaCommand.whatsappOutboundMessage,
      // which is the back-relation of WhatsappOutboundMessage.secureCommandId. Bind it atomically with
      // the intent transition; a conflicting prior binding fails closed instead of sending unbound.
      const bound = await tx.whatsappOutboundMessage.updateMany({
        where: { id: input.outboundMessageId,
          OR: [{ secureCommandId: null }, { secureCommandId: input.secureCommandId }] },
        data: { secureCommandId: input.secureCommandId },
      });
      if (bound.count !== 1) throw new Error(STALE_TRANSITION);
      return intent;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async markSuppressed(input: MarkNotificationSuppressedInput) {
    return this.transition(
      {
        id: input.notificationIntentId,
        version: input.expectedVersion,
        status: NotificationIntentStatus.CLAIMED,
        claimOwnerHash: input.claimOwnerHash,
        leaseExpiresAt: { gt: input.now },
      },
      {
        status: NotificationIntentStatus.SUPPRESSED,
        policyOutcome: 'SUPPRESSED',
        policyReason: input.reasonCode,
        consentVersion: input.consentVersion,
        handoffVersion: input.handoffVersion,
        claimOwnerHash: null,
        leaseExpiresAt: null,
        completedAt: input.now,
        lastErrorCode: null,
        version: { increment: 1 },
      },
    );
  }

  async markDispatched(input: MarkNotificationDispatchedInput) {
    return this.transition(
      {
        id: input.notificationIntentId,
        version: input.expectedVersion,
        status: NotificationIntentStatus.COMMAND_PENDING,
      },
      {
        status: NotificationIntentStatus.DISPATCHED,
        outboundMessageId: input.outboundMessageId,
        version: { increment: 1 },
      },
    );
  }

  async markSucceeded(input: NotificationIntentVersionInput & Readonly<{ now: Date }>) {
    return this.transition(
      {
        id: input.notificationIntentId,
        version: input.expectedVersion,
        status: NotificationIntentStatus.DISPATCHED,
      },
      {
        status: NotificationIntentStatus.SUCCEEDED,
        completedAt: input.now,
        version: { increment: 1 },
      },
    );
  }

  markUnknownResult(input: MarkNotificationFailureInput) {
    return this.markPostDispatchTerminal(input, NotificationIntentStatus.UNKNOWN_RESULT);
  }

  markFailedAfterDispatch(input: MarkNotificationFailureInput) {
    return this.markPostDispatchTerminal(input, NotificationIntentStatus.FAILED);
  }

  async markPreDispatchFailure(input: MarkNotificationPreDispatchFailureInput) {
    const retry = await this.prisma.notificationIntent.updateMany({
      where: {
        id: input.notificationIntentId,
        version: input.expectedVersion,
        status: NotificationIntentStatus.CLAIMED,
        claimOwnerHash: input.claimOwnerHash,
        leaseExpiresAt: { gt: input.now },
        attempts: { lt: input.maxAttempts },
      },
      data: {
        status: NotificationIntentStatus.PENDING,
        claimOwnerHash: null,
        leaseExpiresAt: null,
        nextRetryAt: input.nextRetryAt,
        lastErrorCode: input.errorCode,
        version: { increment: 1 },
      },
    });
    if (retry.count === 1) return this.required(input.notificationIntentId);
    return this.transition(
      {
        id: input.notificationIntentId,
        version: input.expectedVersion,
        status: NotificationIntentStatus.CLAIMED,
        claimOwnerHash: input.claimOwnerHash,
        leaseExpiresAt: { gt: input.now },
      },
      {
        status: NotificationIntentStatus.FAILED,
        claimOwnerHash: null,
        leaseExpiresAt: null,
        completedAt: input.now,
        lastErrorCode: input.errorCode,
        version: { increment: 1 },
      },
    );
  }

  reconcile(input: ReconcileNotificationIntentInput) {
    const terminal = input.targetStatus === NotificationIntentStatus.SUCCEEDED
      || input.targetStatus === NotificationIntentStatus.FAILED
      || input.targetStatus === NotificationIntentStatus.UNKNOWN_RESULT;
    return this.transition(
      {
        id: input.notificationIntentId,
        version: input.expectedVersion,
        status: input.expectedStatus,
        secureCommandId: input.secureCommandId,
        ...(input.expectedStatus === NotificationIntentStatus.COMMAND_PENDING
          ? {}
          : { outboundMessageId: input.outboundMessageId }),
      },
      {
        status: input.targetStatus,
        ...(input.outboundMessageId === null ? {} : { outboundMessageId: input.outboundMessageId }),
        completedAt: terminal ? input.completedAt : null,
        nextRetryAt: input.nextRetryAt,
        lastErrorCode: input.errorCode,
        claimOwnerHash: null,
        leaseExpiresAt: null,
        ...(input.incrementAttempts ? { attempts: { increment: 1 } } : {}),
        version: { increment: 1 },
      },
    );
  }

  deferReconciliation(input: DeferNotificationReconciliationInput) {
    const where: Prisma.NotificationIntentWhereInput = {
      id: input.notificationIntentId,
      version: input.expectedVersion,
      status: input.expectedStatus,
      secureCommandId: input.secureCommandId,
      ...(input.expectedStatus === NotificationIntentStatus.COMMAND_PENDING
        ? {}
        : { outboundMessageId: input.outboundMessageId }),
    };
    const data: Prisma.NotificationIntentUncheckedUpdateManyInput = {
      nextRetryAt: input.nextRetryAt,
      attempts: { increment: 1 },
      version: { increment: 1 },
    };
    if (input.expectedStatus !== NotificationIntentStatus.COMMAND_PENDING) return this.transition(where, data);
    return this.prisma.$transaction(async (tx) => {
      const intent = await this.pendingEvidence(tx, input);
      const expired = await this.settleTransactionalExpiry(tx, intent, where, input.now);
      if (expired) return expired;
      if (this.isLiveApproval(intent, input.now) && input.errorCode !== RUNNING) {
        delete data.attempts;
      }
      if (intent.secureCommand?.commandType === TRANSACTIONAL_COMMAND) data.lastErrorCode = input.errorCode ?? null;
      return this.transition(where, data, tx);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }).catch(async (error: unknown) => {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2034') throw error;
      const current = await this.findById(input.notificationIntentId);
      if (!current || current.version !== input.expectedVersion || current.status !== input.expectedStatus
        || current.secureCommandId !== input.secureCommandId
        || (input.outboundMessageId !== null && current.outboundMessageId !== input.outboundMessageId)) {
        throw new Error(STALE_TRANSITION);
      }
      throw error;
    });
  }

  settleMaintenance(input: SettleNotificationMaintenanceInput) {
    const where: Prisma.NotificationIntentWhereInput = {
      id: input.notificationIntentId,
      version: input.expectedVersion,
      status: input.expectedStatus,
      ...(input.expectedStatus === NotificationIntentStatus.CLAIMED
        ? { leaseExpiresAt: { lte: input.now } }
        : {}),
    };
    const data: Prisma.NotificationIntentUncheckedUpdateManyInput = {
      status: input.targetStatus,
      completedAt: input.now,
      claimOwnerHash: null,
      leaseExpiresAt: null,
      nextRetryAt: null,
      lastErrorCode: input.errorCode,
      version: { increment: 1 },
    };
    if (input.expectedStatus !== NotificationIntentStatus.COMMAND_PENDING) return this.transition(where, data);
    return this.prisma.$transaction(async (tx) => {
      const intent = await tx.notificationIntent.findUnique({ where: { id: input.notificationIntentId }, include: evidenceInclude });
      if (!intent || intent.version !== input.expectedVersion || intent.status !== input.expectedStatus) throw new Error(STALE_TRANSITION);
      const boundWhere = { ...where, secureCommandId: intent.secureCommandId, outboundMessageId: intent.outboundMessageId };
      const expired = await this.settleTransactionalExpiry(tx, intent, boundWhere, input.now);
      if (expired) return expired;
      if (this.isLiveApproval(intent, input.now) && intent.lastErrorCode !== RUNNING) throw new Error(STALE_TRANSITION);
      return this.transition(boundWhere, data, tx);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  private async pendingEvidence(tx: Prisma.TransactionClient, input: DeferNotificationReconciliationInput) {
    const intent = await tx.notificationIntent.findUnique({ where: { id: input.notificationIntentId }, include: evidenceInclude });
    if (!intent || intent.version !== input.expectedVersion || intent.status !== input.expectedStatus
      || intent.secureCommandId !== input.secureCommandId
      || (input.outboundMessageId !== null && intent.outboundMessageId !== input.outboundMessageId)) {
      throw new Error(STALE_TRANSITION);
    }
    return intent;
  }

  private isLiveApproval(intent: IntentEvidence, now: Date) {
    const command = intent.secureCommand;
    return command?.commandType === TRANSACTIONAL_COMMAND && APPROVAL_STATUSES.includes(command.status)
      && command.expiresAt > now && (intent.expiresAt === null || intent.expiresAt > now)
      && this.hasPreIoEvidence(intent);
  }

  private hasPreIoEvidence(intent: IntentEvidence) {
    const command = intent.secureCommand;
    const outbound = intent.outboundMessage;
    return command !== null && command.failureClass !== 'UNKNOWN_RESULT' && command.claimedAt == null
      && outbound?.secureCommandId === command.id
      && !outbound.unknownResult && !outbound.providerMessageId && !outbound.sentAt
      && ['APPROVAL_PENDING', 'QUEUED'].includes(outbound.status);
  }

  private async settleTransactionalExpiry(
    tx: Prisma.TransactionClient, intent: IntentEvidence, where: Prisma.NotificationIntentWhereInput, now: Date,
  ) {
    const command = intent.secureCommand;
    if (command?.commandType !== TRANSACTIONAL_COMMAND
      || (command.expiresAt > now && (intent.expiresAt === null || intent.expiresAt > now))) return null;
    const notSent = [SofiaCommandStatus.RECEIVED, SofiaCommandStatus.VALIDATED,
      ...APPROVAL_STATUSES, SofiaCommandStatus.REJECTED, SofiaCommandStatus.EXPIRED].includes(command.status)
      && this.hasPreIoEvidence(intent);
    if (notSent && command.status !== SofiaCommandStatus.EXPIRED && command.status !== SofiaCommandStatus.REJECTED) {
      // Fence execution before recording a known non-send; a racing claim must abort this transaction.
      const expired = await tx.sofiaCommand.updateMany({
        where: { id: command.id, version: command.version, status: command.status },
        data: { status: SofiaCommandStatus.EXPIRED, completedAt: now, retryable: false,
          failureCode: 'NOTIFICATION_NOT_SENT_EXPIRED', version: { increment: 1 } },
      });
      if (expired.count !== 1) throw new Error(STALE_TRANSITION);
    }
    return this.transition(where, {
      status: notSent ? NotificationIntentStatus.FAILED : NotificationIntentStatus.UNKNOWN_RESULT,
      lastErrorCode: notSent ? 'NOTIFICATION_NOT_SENT_EXPIRED' : 'NOTIFICATION_RESULT_UNKNOWN',
      completedAt: now, nextRetryAt: null, claimOwnerHash: null, leaseExpiresAt: null, version: { increment: 1 },
    }, tx);
  }

  private async markPostDispatchTerminal(input: MarkNotificationFailureInput, status: NotificationIntentStatus) {
    return this.transition(
      {
        id: input.notificationIntentId,
        version: input.expectedVersion,
        status: { in: [NotificationIntentStatus.COMMAND_PENDING, NotificationIntentStatus.DISPATCHED] },
      },
      {
        status,
        completedAt: input.now,
        lastErrorCode: input.errorCode,
        nextRetryAt: null,
        claimOwnerHash: null,
        leaseExpiresAt: null,
        version: { increment: 1 },
      },
    );
  }

  private async transition(where: Prisma.NotificationIntentWhereInput, data: Prisma.NotificationIntentUncheckedUpdateManyInput,
    client: Pick<Prisma.TransactionClient, 'notificationIntent'> = this.prisma) {
    const id = typeof where.id === 'string' ? where.id : null;
    if (!id) throw new Error(STALE_TRANSITION);
    const updated = await client.notificationIntent.updateMany({ where, data });
    if (updated.count !== 1) throw new Error(STALE_TRANSITION);
    const intent = await client.notificationIntent.findUnique({ where: { id } });
    if (!intent) throw new Error('NOTIFICATION_INTENT_NOT_FOUND');
    return intent;
  }

  private async required(notificationIntentId: string) {
    const intent = await this.findById(notificationIntentId);
    if (!intent) throw new Error('NOTIFICATION_INTENT_NOT_FOUND');
    return intent;
  }
}
