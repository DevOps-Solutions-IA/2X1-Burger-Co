import { Prisma } from '@prisma/client';
import type { ModuleRef } from '@nestjs/core';
import type { PrismaService } from '../../../prisma/prisma.service';
import { WhatsappCashCloseSourceService } from './whatsapp-cash-close-source.service';
import { createHash } from 'node:crypto';

const closedAt = new Date('2026-12-06T15:00:00.000Z');
const session = { id: 'session-1', status: 'CLOSED', closedAt, closingAmount: new Prisma.Decimal(110),
  expectedAmount: new Prisma.Decimal(100), difference: new Prisma.Decimal(10) };
const snapshot = { id: 'cash-close-session-1', type: 'DAILY_CLOSURE', createdAt: new Date(closedAt.getTime()+100),
  payload: { journey: { status: 'CERRADA', currentSessionId: session.id, closedAt: closedAt.toISOString() }, sales: { total: 110 } } };

describe('Canonical cash closure source (fixture only)', () => {
  const findSession = jest.fn();
  const findSnapshots = jest.fn();
  const query = jest.fn();
  const renderPdf = jest.fn();
  const db = { cashSession: { findUnique: findSession }, reportSnapshot: { findMany: findSnapshots }, $queryRaw: query };
  const service = new WhatsappCashCloseSourceService(db as unknown as PrismaService,
    { get: () => ({ generateDailyClosurePdf: renderPdf }) } as unknown as ModuleRef);
  beforeEach(() => {
    jest.resetAllMocks();
    findSession.mockResolvedValue(session);
    findSnapshots.mockResolvedValue([snapshot]);
    query.mockResolvedValue([]);
    renderPdf.mockResolvedValue(Buffer.from('%PDF-fixture'));
  });
  it('binds the exact closed session and immutable report, with stable source hash', async () => {
    const a = await service.describe(session.id);
    expect(a).toEqual(await service.describe(session.id));
    expect(a.snapshotId).toBe(snapshot.id);
    expect(a.snapshotHash).toMatch(/^[a-f0-9]{64}$/);
    expect(Object.isFrozen(a)).toBe(true);
    await service.assertCurrent(a, db as unknown as Prisma.TransactionClient);
    expect(query).toHaveBeenCalledTimes(2);
  });
  it.each([{ status: 'OPEN' }, { closedAt: null }, { closingAmount: null }, { difference: new Prisma.Decimal(99) }])('rejects unclosed or unreconciled cash: %j', async (change) => {
    findSession.mockResolvedValue({ ...session, ...change });
    await expect(service.describe(session.id)).rejects.toThrow('CASH_CLOSE_FINANCIAL_SOURCE_REQUIRED');
    expect(findSnapshots).not.toHaveBeenCalled();
  });
  it.each([{rows: []}, {rows: [snapshot,snapshot]}, {rows: [{...snapshot,id:'old-calendar-snapshot'}]}, {rows: [{...snapshot,createdAt:new Date(closedAt.getTime()-1)}]}])('rejects missing, ambiguous or noncanonical snapshot', async ({rows}) => {
    findSnapshots.mockResolvedValue(rows);
    await expect(service.describe(session.id)).rejects.toThrow('CASH_CLOSE_SNAPSHOT_AUTHORITY_REQUIRED');
  });
  it('rejects snapshot with inconsistent journey close time', async () => {
    findSnapshots.mockResolvedValue([{ ...snapshot, payload: { ...snapshot.payload, journey: { ...snapshot.payload.journey, closedAt: null } } }]);
    await expect(service.describe(session.id)).rejects.toThrow('CASH_CLOSE_SNAPSHOT_BINDING_INVALID');
  });
  it('renders through the official report with no cost-view rights and hashes the exact bytes', async () => {
    const bound = await service.describe(session.id);
    const pdf = await service.render(bound);
    expect(renderPdf).toHaveBeenCalledWith(snapshot.id, []);
    expect(pdf.sha256).toBe(createHash('sha256').update(pdf.bytes).digest('hex'));
    expect(pdf.fileName).toBe('cierre-session-1.pdf');
  });
  it('rejects modified financial facts before rendering', async () => {
    const bound = await service.describe(session.id);
    findSnapshots.mockResolvedValue([{ ...snapshot, payload: { ...snapshot.payload, sales: {total: 900} } }]);
    await expect(service.render(bound)).rejects.toThrow('CASH_CLOSE_SOURCE_STALE');
    expect(renderPdf).not.toHaveBeenCalled();
  });
  it('rejects changed snapshot during rendering and invalid bytes', async () => {
    const bound = await service.describe(session.id);
    findSnapshots.mockResolvedValueOnce([snapshot]).mockResolvedValueOnce([{ ...snapshot, payload: { ...snapshot.payload, sales: { total: 900 } } }]);
    await expect(service.render(bound)).rejects.toThrow('CASH_CLOSE_SOURCE_STALE');
    renderPdf.mockResolvedValue(Buffer.from('not-pdf'));
    await expect(service.render(bound)).rejects.toThrow('CASH_CLOSE_PDF_INVALID');
  });
});
