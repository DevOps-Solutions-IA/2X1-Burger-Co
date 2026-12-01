import type { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { closeTestApp, createTestApp } from '../../tests/helpers/test-app';
import { resetDatabase } from '../../tests/helpers/test-data';
import { adjustmentOperationSnapshot, createGlobalAdjustmentFixture, useGlobalAdjustmentTestDatabase }
  from '../../tests/helpers/global-adjustment.fixture';
import { SalesService } from '../sales/sales.service';
import { ReportsService } from './reports.service';

describe('cash closing report session identity across midnight (isolated PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let sales: SalesService;
  let reports: ReportsService;
  beforeAll(async () => {
    const databaseName = useGlobalAdjustmentTestDatabase();
    const testApp = await createTestApp();
    app = testApp.app; prisma = testApp.prisma;
    sales = app.get(SalesService); reports = app.get(ReportsService);
    const [database] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    if (database?.name !== databaseName) throw new Error('Disposable database identity mismatch.');
  });
  afterAll(async () => closeTestApp(app));
  beforeEach(async () => resetDatabase(prisma));

  it('includes the complete closing session, excludes an earlier session and keeps the stored notes', async () => {
    const f = await createGlobalAdjustmentFixture(prisma);
    const old = await sales.create({ items: [f.items[0]], payments: [{ paymentMethodId: f.payment.id, amount: 20000 }] },
      f.actor.sub, 'admin', f.actor.permissions);
    await prisma.sale.update({ where: { id: old.id }, data: { soldAt: new Date('2026-11-04T12:15:00Z') } });
    await prisma.cashSession.update({ where: { id: f.cashSession.id }, data: {
      status: 'CLOSED', openedAt: new Date('2026-11-04T12:00:00Z'), closedAt: new Date('2026-11-04T13:00:00Z'),
      closedById: f.actor.sub, closingAmount: 120000,
    } });
    const earlier = await reports.captureDailyClosure(f.cashSession.id, f.actor.sub);
    const earlierSnapshot = await prisma.reportSnapshot.findUniqueOrThrow({ where: { id: earlier.id } });
    const current = await prisma.cashSession.create({ data: { openedById: f.actor.sub,
      openingAmount: 0, openedAt: new Date('2026-11-04T23:55:00Z') } });
    const sale = await sales.create({ items: [f.items[1]], payments: [{ paymentMethodId: f.payment.id, amount: 15000 }] },
      f.actor.sub, 'admin', f.actor.permissions);
    await prisma.sale.update({ where: { id: sale.id }, data: { soldAt: new Date('2026-11-05T00:05:00Z') } });
    const notes = 'Cierre de prueba\nObservaciones conservadas al final';
    await prisma.cashSession.update({ where: { id: current.id }, data: { status: 'CLOSED',
      closedById: f.actor.sub, closedAt: new Date('2026-11-05T01:00:00Z'), closingAmount: 15000, notes } });
    const before = await adjustmentOperationSnapshot(prisma);
    const [report, concurrent] = await Promise.all([
      reports.captureDailyClosure(current.id, f.actor.sub), reports.captureDailyClosure(current.id, f.actor.sub),
    ]);
    expect(concurrent.id).toBe(report.id);
    expect(concurrent.sales).toEqual(report.sales);
    expect(report.sales.total).toBe(15000);
    expect(report.sales.count).toBe(1);
    expect(report.sales.details.map(item => item.id)).toEqual([sale.id]);
    expect(report.sales.byProduct.map(item => item.productId)).toEqual([f.products[1].id]);
    expect(report.cash.physical.expectedPhysicalCash).toBe(15000);
    expect(report.observations).toBe(notes);
    expect(report.id).not.toBe(earlier.id);
    expect(await prisma.reportSnapshot.findUniqueOrThrow({ where: { id: earlier.id } })).toEqual(earlierSnapshot);
    const replayed = await Promise.all([
      reports.captureDailyClosure(current.id, f.actor.sub), reports.captureDailyClosure(current.id, f.actor.sub),
    ]);
    expect(replayed.map(row => row.id)).toEqual([report.id, report.id]);
    expect(await prisma.reportSnapshot.count({ where: { type: 'DAILY_CLOSURE' } })).toBe(2);
    expect(await prisma.auditLog.count({ where: { action: 'GENERATE', entity: 'daily_closure', entityId: report.id } }))
      .toBe(1);
    const calendar = await reports.getDaily('2026-11-04', ['reports.read']);
    expect(calendar.sales.total).toBe(20000);
    expect(calendar.sales.count).toBe(1);
    const reopened = await reports.getDailyClosure(report.id, ['reports.read']);
    expect(reopened.sales.total).toBe(15000);
    expect(reopened.observations).toBe(notes);
    expect(reopened.metrics.costOfSales).toBe(0);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(before);
    const sameCommercialDay = await reports.getDailyClosures('2026-11-04', '2026-11-04', ['reports.read']);
    expect(sameCommercialDay.map(row => row.id).sort()).toEqual([earlier.id, report.id].sort());
    const nextDay = await reports.getDailyClosures('2026-11-05', '2026-11-05', ['reports.read']);
    expect(nextDay.map(row => row.id)).not.toContain(report.id);

  });

  it('includes evening Bogotá sessions stored on the next UTC date without modifying captures', async () => {
    const f = await createGlobalAdjustmentFixture(prisma);
    await prisma.cashSession.update({ where: { id: f.cashSession.id }, data: {
      status: 'CLOSED', openedAt: new Date('2026-12-01T00:15:00Z'), closedAt: new Date('2026-12-01T02:00:00Z'),
      closedById: f.actor.sub, closingAmount: 0,
    } });
    const capture = await reports.captureDailyClosure(f.cashSession.id, f.actor.sub);
    const before = await prisma.reportSnapshot.findUniqueOrThrow({ where: { id: capture.id } });
    expect(before.periodStart.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    const localDay = await reports.getDailyClosures('2026-11-30', '2026-11-30', ['reports.read']);
    expect(localDay).toHaveLength(1);
    expect(localDay[0]).toMatchObject({ id: capture.id, businessDate: '2026-11-30', journey: { currentSessionId: f.cashSession.id } });
    expect(await reports.getDailyClosures('2026-12-01', '2026-12-01', ['reports.read'])).toHaveLength(0);
    expect(await prisma.reportSnapshot.findUniqueOrThrow({ where: { id: capture.id } })).toEqual(before);
  });
});
