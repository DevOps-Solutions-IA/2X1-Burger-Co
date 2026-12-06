import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { deterministicNotificationHash } from '../../notifications/domain';

const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const HASH = /^[a-f0-9]{64}$/;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
export const CASH_CLOSE_GROUP_BODY = 'Adjuntamos el informe del cierre de caja confirmado.';
export type CashCloseSourceBinding = Readonly<{
  cashSessionId: string; snapshotId: string; snapshotHash: string; closedAt: string;
}>;
type SourceClient = Pick<Prisma.TransactionClient, 'cashSession' | 'reportSnapshot'>;

/** Read-only authority. No group selection, command approval or transport is granted by this service. */
@Injectable()
export class WhatsappCashCloseSourceService {
  constructor(private readonly prisma: PrismaService, private readonly modules: ModuleRef) {}

  async describe(cashSessionId: string, client: SourceClient = this.prisma): Promise<CashCloseSourceBinding> {
    if (!ID.test(cashSessionId)) throw new Error('CASH_CLOSE_SOURCE_INVALID');
    const session = await client.cashSession.findUnique({ where: { id: cashSessionId }, select: {
      id: true, status: true, closedAt: true, closingAmount: true, expectedAmount: true, difference: true,
    } });
    if (!session || session.id !== cashSessionId || session.status !== 'CLOSED' || !session.closedAt
      || session.closingAmount === null || session.expectedAmount === null || session.difference === null
      || !session.closingAmount.sub(session.expectedAmount).equals(session.difference)) {
      throw new Error('CASH_CLOSE_FINANCIAL_SOURCE_REQUIRED');
    }
    const snapshotId = `cash-close-${cashSessionId}`;
    const rows = await client.reportSnapshot.findMany({ where: { type: 'DAILY_CLOSURE',
      payload: { path: ['journey', 'currentSessionId'], equals: cashSessionId } }, take: 2,
      select: { id: true, type: true, payload: true, createdAt: true } });
    const snapshot = rows[0];
    if (rows.length !== 1 || !snapshot || snapshot.id !== snapshotId || snapshot.type !== 'DAILY_CLOSURE'
      || snapshot.createdAt < session.closedAt) throw new Error('CASH_CLOSE_SNAPSHOT_AUTHORITY_REQUIRED');
    const payload = snapshot.payload;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('CASH_CLOSE_SNAPSHOT_INVALID');
    const journey = payload.journey;
    if (!journey || typeof journey !== 'object' || Array.isArray(journey) || journey.status !== 'CERRADA'
      || journey.currentSessionId !== cashSessionId || journey.closedAt !== session.closedAt.toISOString()) {
      throw new Error('CASH_CLOSE_SNAPSHOT_BINDING_INVALID');
    }
    const closedAt = session.closedAt.toISOString();
    return Object.freeze({ cashSessionId, snapshotId, closedAt, snapshotHash: deterministicNotificationHash({
      schemaVersion: 1, cashSessionId, snapshotId, closedAt, snapshot: payload,
      closingAmount: session.closingAmount.toString(), expectedAmount: session.expectedAmount.toString(),
      difference: session.difference.toString(),
    }) });
  }

  /** Final source fence for a caller holding its transaction through I/O. */
  async assertCurrent(binding: CashCloseSourceBinding, tx: Prisma.TransactionClient): Promise<void> {
    this.validateBinding(binding);
    await tx.$queryRaw`SELECT id FROM cash_sessions WHERE id = ${binding.cashSessionId} FOR SHARE NOWAIT`;
    await tx.$queryRaw`SELECT id FROM reports_snapshots WHERE id = ${binding.snapshotId} FOR SHARE NOWAIT`;
    this.assertSame(binding, await this.describe(binding.cashSessionId, tx));
  }

  async render(binding: CashCloseSourceBinding): Promise<Readonly<{ bytes: Buffer; fileName: string; sha256: string }>> {
    this.validateBinding(binding);
    this.assertSame(binding, await this.describe(binding.cashSessionId));
    const { ReportsService } = await import('../../reports/reports.service');
    // Group members are not automatically entitled to product cost/margin figures.
    // The canonical renderer receives an explicit empty permission list, never admin rights.
    const bytes = await this.modules.get(ReportsService, { strict: false }).generateDailyClosurePdf(binding.snapshotId, []);
    this.assertSame(binding, await this.describe(binding.cashSessionId));
    if (!Buffer.isBuffer(bytes) || bytes.length < 5 || bytes.length > MAX_PDF_BYTES || bytes.subarray(0, 5).toString() !== '%PDF-') {
      throw new Error('CASH_CLOSE_PDF_INVALID');
    }
    const owned = Buffer.from(bytes);
    return Object.freeze({ bytes: owned, fileName: `cierre-${binding.cashSessionId}.pdf`,
      sha256: createHash('sha256').update(owned).digest('hex') });
  }

  private validateBinding(binding: CashCloseSourceBinding) {
    if (!binding || !ID.test(binding.cashSessionId) || binding.snapshotId !== `cash-close-${binding.cashSessionId}`
      || !HASH.test(binding.snapshotHash) || typeof binding.closedAt !== 'string') throw new Error('CASH_CLOSE_SOURCE_INVALID');
  }

  private assertSame(expected: CashCloseSourceBinding, actual: CashCloseSourceBinding) {
    if (expected.cashSessionId !== actual.cashSessionId || expected.snapshotId !== actual.snapshotId
      || expected.snapshotHash !== actual.snapshotHash || expected.closedAt !== actual.closedAt) throw new Error('CASH_CLOSE_SOURCE_STALE');
  }
}
