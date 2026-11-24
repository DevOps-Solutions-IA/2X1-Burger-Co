import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../../../../prisma/prisma.service';
import { AuditService } from '../../../audit/audit.service';
import {
  assertVerifiedLocalCanaryGrant, localCanaryGrantHash, type VerifiedLocalCanaryGrant,
} from './local-canary-grant';

export type LocalCanaryTemplateId = 'PICKUP_READY_TEST' | 'DELIVERY_DISPATCHED_TEST';
export type LocalCanaryOutcome = 'SENT' | 'REJECTED' | 'UNKNOWN_RESULT';
export type LocalCanaryReceipt = Readonly<{
  idempotencyKey: string; attemptId: string; canaryId: string; templateId: LocalCanaryTemplateId;
}>;
export type LocalCanarySettlement = LocalCanaryReceipt & Readonly<{
  result: LocalCanaryOutcome; settledAfterExpiry: boolean;
}>;
export type LocalCanaryStatus = Readonly<{
  canaryId: string; reserved: number; sent: number; rejected: number; unknown: number;
  unsettled: number; remaining: number; closed: boolean;
  reason: 'REVOKED' | 'UNKNOWN_RESULT' | 'UNSETTLED' | 'EXPIRED' | 'NOT_ACTIVE' | 'EXHAUSTED' | null;
}>;

const MODULE = 'local_wa_canary';
const ENTITY = 'local_canary';
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_DURATION_MS = 15 * 60 * 1000;
const rowSelect = {
  action: true, metadata: true, actorId: true, createdAt: true, idempotencyKey: true,
} satisfies Prisma.AuditLogSelect;
type LedgerRow = Prisma.AuditLogGetPayload<{ select: typeof rowSelect }>;
type Opening = {
  grantHash: string; operatorId: string; issuedAt: number; notBefore: number; expiresAt: number;
};
type SettlementEvidence = LocalCanarySettlement & { providerMessageIdHash: string | null };
type Ledger = {
  opening: Opening | null; revoked: boolean;
  reserved: Map<string, LocalCanaryReceipt>; settled: Map<string, SettlementEvidence>;
};

function block(code: string): never { throw new ConflictException(`LOCAL_CANARY_${code}`); }
function isTemplate(value: unknown): value is LocalCanaryTemplateId {
  return value === 'PICKUP_READY_TEST' || value === 'DELIVERY_DISPATCHED_TEST';
}
function isOutcome(value: unknown): value is LocalCanaryOutcome {
  return value === 'SENT' || value === 'REJECTED' || value === 'UNKNOWN_RESULT';
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return block('LEDGER_CORRUPT');
  return value as Record<string, unknown>;
}
function dateValue(value: unknown): number {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return block('LEDGER_CORRUPT');
  return Date.parse(value);
}
function identity(canaryId: string, templateId: LocalCanaryTemplateId): LocalCanaryReceipt {
  const digest = createHash('sha256').update(JSON.stringify(['local-wa-canary:v1', canaryId, templateId])).digest('hex');
  return Object.freeze({ canaryId, templateId, idempotencyKey: `local-wa-canary:${digest}`, attemptId: `local-wa-canary-attempt:${digest}` });
}

@Injectable()
export class LocalCanaryLedgerService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async claim(grant: VerifiedLocalCanaryGrant, templateId: LocalCanaryTemplateId, now = new Date()): Promise<LocalCanaryReceipt> {
    assertVerifiedLocalCanaryGrant(grant, now);
    if (!isTemplate(templateId)) block('TEMPLATE_INVALID');
    const grantHash = localCanaryGrantHash(grant);
    const canaryId = grant.payload.canaryId;
    return this.transaction(canaryId, async (tx, ledger, at) => {
      // Lock acquisition may outlive the grant; caller-supplied time cannot extend it.
      assertVerifiedLocalCanaryGrant(grant, at);
      this.assertBinding(ledger, grantHash);
      const state = this.summary(canaryId, ledger, grant, at);
      if (state.closed) block(state.reason ?? 'CLOSED');
      const receipt = identity(canaryId, templateId);
      if (ledger.reserved.has(receipt.attemptId)) block('TEMPLATE_ALREADY_RESERVED');
      await this.open(tx, ledger, grant, grantHash);
      await this.append(tx, canaryId, grant.payload.operatorId, 'ATTEMPT_RESERVED', {
        version: 1, grantHash, ...receipt,
      }, receipt.idempotencyKey);
      return receipt;
    });
  }

  async settle(receipt: LocalCanaryReceipt, result: LocalCanaryOutcome, providerMessageId?: string): Promise<LocalCanarySettlement> {
    const checked = this.receipt(receipt);
    if (!isOutcome(result)) block('OUTCOME_INVALID');
    if (providerMessageId !== undefined && (typeof providerMessageId !== 'string' || !providerMessageId.trim() || providerMessageId.length > 2048)) {
      block('PROVIDER_REFERENCE_INVALID');
    }
    const providerMessageIdHash = providerMessageId === undefined ? null : createHash('sha256').update(providerMessageId).digest('hex');
    return this.transaction(checked.canaryId, async (tx, ledger, at) => {
      const opening = ledger.opening;
      const reserved = ledger.reserved.get(checked.attemptId);
      if (!opening || !reserved || reserved.idempotencyKey !== checked.idempotencyKey) block('RECEIPT_NOT_RESERVED');
      const previous = ledger.settled.get(checked.attemptId);
      if (previous) {
        if (previous.result !== result || previous.providerMessageIdHash !== providerMessageIdHash) block('SETTLEMENT_CONFLICT');
        return Object.freeze({ ...checked, result, settledAfterExpiry: previous.settledAfterExpiry });
      }
      // This records evidence only: expiry/revocation never authorize a new send.
      const settledAfterExpiry = at.getTime() >= opening.expiresAt;
      await this.append(tx, checked.canaryId, opening.operatorId, 'ATTEMPT_SETTLED', {
        version: 1, grantHash: opening.grantHash, ...checked, result, providerMessageIdHash, settledAfterExpiry,
      }, checked.idempotencyKey);
      return Object.freeze({ ...checked, result, settledAfterExpiry });
    });
  }

  async revoke(grant: VerifiedLocalCanaryGrant): Promise<LocalCanaryStatus> {
    // Hashing checks verifier provenance even after TTL, without reviving send authority.
    const grantHash = localCanaryGrantHash(grant);
    return this.transaction(grant.payload.canaryId, async (tx, ledger, at) => {
      this.assertBinding(ledger, grantHash);
      await this.open(tx, ledger, grant, grantHash);
      if (!ledger.revoked) {
        await this.append(tx, grant.payload.canaryId, grant.payload.operatorId, 'REVOKED', { version: 1, grantHash });
        ledger.revoked = true;
      }
      return this.summary(grant.payload.canaryId, ledger, grant, at);
    });
  }

  async status(grant: VerifiedLocalCanaryGrant): Promise<LocalCanaryStatus> {
    const grantHash = localCanaryGrantHash(grant);
    return this.transaction(grant.payload.canaryId, async (_tx, ledger, at) => {
      this.assertBinding(ledger, grantHash);
      return this.summary(grant.payload.canaryId, ledger, grant, at);
    });
  }

  private async transaction<T>(canaryId: string, work: (tx: Prisma.TransactionClient, ledger: Ledger, at: Date) => Promise<T>): Promise<T> {
    if (!ID.test(canaryId)) block('IDENTITY_INVALID');
    return this.prisma.$transaction(async (tx) => {
      // executeRaw avoids Prisma's unsupported deserialization of PostgreSQL void.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`local-wa-canary:${canaryId}`}))`;
      const rows = await tx.auditLog.findMany({
        where: { module: MODULE, entity: ENTITY, entityId: canaryId }, select: rowSelect,
      });
      const at = new Date();
      if (!Number.isFinite(at.getTime())) block('CLOCK_INVALID');
      for (const row of rows) {
        if (Object.prototype.toString.call(row.createdAt) !== '[object Date]' || !Number.isFinite(row.createdAt.getTime())) block('LEDGER_CORRUPT');
        if (row.createdAt.getTime() > at.getTime()) block('CLOCK_ROLLBACK');
      }
      return work(tx, this.decode(canaryId, rows), at);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  private receipt(value: unknown): LocalCanaryReceipt {
    const input = record(value);
    if (typeof input.canaryId !== 'string' || !ID.test(input.canaryId) || !isTemplate(input.templateId)) block('RECEIPT_INVALID');
    const expected = identity(input.canaryId, input.templateId);
    if (input.idempotencyKey !== expected.idempotencyKey || input.attemptId !== expected.attemptId) block('RECEIPT_INVALID');
    return expected;
  }

  private decode(canaryId: string, rows: LedgerRow[]): Ledger {
    const ledger: Ledger = { opening: null, revoked: false, reserved: new Map(), settled: new Map() };
    if (!rows.length) return ledger;
    const openings = rows.filter((row) => row.action === 'OPENED');
    if (openings.length !== 1) block('LEDGER_CORRUPT');
    const opened = openings[0]!;
    const data = record(opened.metadata);
    if (data.version !== 1 || typeof data.grantHash !== 'string' || !HASH.test(data.grantHash) ||
        typeof data.operatorId !== 'string' || !ID.test(data.operatorId) || data.operatorId !== opened.actorId || data.maxMessages !== 2) {
      block('LEDGER_CORRUPT');
    }
    const opening = {
      grantHash: data.grantHash, operatorId: data.operatorId,
      issuedAt: dateValue(data.issuedAt), notBefore: dateValue(data.notBefore), expiresAt: dateValue(data.expiresAt),
    };
    if (opening.expiresAt <= opening.notBefore || opening.notBefore < opening.issuedAt ||
        opening.expiresAt - opening.issuedAt > MAX_DURATION_MS) block('LEDGER_CORRUPT');
    ledger.opening = opening;
    for (const row of rows) {
      const meta = record(row.metadata);
      if (meta.version !== 1 || meta.grantHash !== opening.grantHash || row.actorId !== opening.operatorId || row.createdAt < opened.createdAt) block('LEDGER_CORRUPT');
      if (row.action === 'OPENED') continue;
      if (row.action === 'REVOKED') {
        if (ledger.revoked) block('LEDGER_CORRUPT');
        ledger.revoked = true;
        continue;
      }
      if (row.action !== 'ATTEMPT_RESERVED' && row.action !== 'ATTEMPT_SETTLED') block('LEDGER_CORRUPT');
      const receipt = this.receipt(meta);
      if (receipt.canaryId !== canaryId || row.idempotencyKey !== receipt.idempotencyKey) block('LEDGER_CORRUPT');
      if (row.action === 'ATTEMPT_RESERVED') {
        if (ledger.reserved.has(receipt.attemptId)) block('LEDGER_CORRUPT');
        ledger.reserved.set(receipt.attemptId, receipt);
      } else {
        if (ledger.settled.has(receipt.attemptId) || !isOutcome(meta.result) || typeof meta.settledAfterExpiry !== 'boolean' ||
            (meta.providerMessageIdHash !== null && (typeof meta.providerMessageIdHash !== 'string' || !HASH.test(meta.providerMessageIdHash)))) block('LEDGER_CORRUPT');
        ledger.settled.set(receipt.attemptId, { ...receipt, result: meta.result, settledAfterExpiry: meta.settledAfterExpiry, providerMessageIdHash: meta.providerMessageIdHash });
      }
    }
    if (ledger.reserved.size > 2 || [...ledger.settled.keys()].some((id) => !ledger.reserved.has(id))) block('LEDGER_CORRUPT');
    return ledger;
  }

  private assertBinding(ledger: Ledger, grantHash: string): void {
    if (ledger.opening && ledger.opening.grantHash !== grantHash) block('GRANT_MISMATCH');
  }

  private async open(tx: Prisma.TransactionClient, ledger: Ledger, grant: VerifiedLocalCanaryGrant, grantHash: string): Promise<void> {
    if (ledger.opening) return;
    const payload = grant.payload;
    await this.append(tx, payload.canaryId, payload.operatorId, 'OPENED', {
      version: 1, grantHash, operatorId: payload.operatorId, maxMessages: 2,
      issuedAt: payload.issuedAt, notBefore: payload.notBefore, expiresAt: payload.expiresAt,
      recipientIdentityHash: payload.recipientIdentityHash,
    });
    ledger.opening = { grantHash, operatorId: payload.operatorId, issuedAt: Date.parse(payload.issuedAt),
      notBefore: Date.parse(payload.notBefore), expiresAt: Date.parse(payload.expiresAt) };
  }

  private summary(canaryId: string, ledger: Ledger, grant: VerifiedLocalCanaryGrant, at: Date): LocalCanaryStatus {
    const outcomes = [...ledger.settled.values()];
    const reserved = ledger.reserved.size;
    const sent = outcomes.filter((item) => item.result === 'SENT').length;
    const rejected = outcomes.filter((item) => item.result === 'REJECTED').length;
    const unknown = outcomes.filter((item) => item.result === 'UNKNOWN_RESULT').length;
    const unsettled = reserved - outcomes.length;
    const expiresAt = ledger.opening?.expiresAt ?? Date.parse(grant.payload.expiresAt);
    const notBefore = ledger.opening?.notBefore ?? Date.parse(grant.payload.notBefore);
    const reason = ledger.revoked ? 'REVOKED' : unknown ? 'UNKNOWN_RESULT' : at.getTime() >= expiresAt ? 'EXPIRED'
      : at.getTime() < notBefore ? 'NOT_ACTIVE' : unsettled ? 'UNSETTLED' : reserved >= 2 ? 'EXHAUSTED' : null;
    return Object.freeze({ canaryId, reserved, sent, rejected, unknown, unsettled,
      remaining: reason ? 0 : 2 - reserved, closed: reason !== null, reason });
  }

  private async append(tx: Prisma.TransactionClient, canaryId: string, operatorId: string, action: string,
    metadata: unknown, idempotencyKey?: string): Promise<void> {
    await this.audit.log({ actorId: operatorId, userId: operatorId, actorType: 'USER',
      module: MODULE, entity: ENTITY, entityId: canaryId, action, metadata, idempotencyKey,
      source: 'local_canary', environment: 'local', result: 'SUCCESS',
    }, tx);
  }
}
