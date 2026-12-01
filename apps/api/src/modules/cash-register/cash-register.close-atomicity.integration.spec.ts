import { ConflictException, type INestApplication } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { closeTestApp, createTestApp } from '../../tests/helpers/test-app';
import { resetDatabase } from '../../tests/helpers/test-data';
import { createGlobalAdjustmentActor, createGlobalAdjustmentFixture, useGlobalAdjustmentTestDatabase }
  from '../../tests/helpers/global-adjustment.fixture';
import { AuditService } from '../audit/audit.service';
import { ReportsService } from '../reports/reports.service';
import { CashRegisterService } from './cash-register.service';

describe('cash close complete rollback and retry (isolated PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let cash: CashRegisterService;
  let reports: ReportsService;
  let audit: AuditService;

  beforeAll(async () => {
    const databaseName = useGlobalAdjustmentTestDatabase();
    const testApp = await createTestApp();
    app = testApp.app; prisma = testApp.prisma;
    cash = app.get(CashRegisterService); reports = app.get(ReportsService); audit = app.get(AuditService);
    const [database] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    if (database?.name !== databaseName) throw new Error('Disposable database identity mismatch.');
  });
  afterAll(async () => closeTestApp(app));
  beforeEach(async () => resetDatabase(prisma));
  afterEach(() => jest.restoreAllMocks());

  it('allows exactly one concurrent close of the same session and revokes operational sessions once', async () => {
    const f = await createGlobalAdjustmentFixture(prisma);
    const waiter = await createGlobalAdjustmentActor(prisma, 'waiter');
    const rider = await createGlobalAdjustmentActor(prisma, 'delivery');
    const ids = [waiter.sub, rider.sub];
    await prisma.refreshToken.createMany({ data: ids.map(userId => ({
      userId, tokenHash: `unused-concurrent-close-${userId}`, expiresAt: new Date(Date.now() + 60_000),
    })) });
    const usersBefore = await prisma.user.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' },
      select: { id: true, sessionVersion: true } });

    // Both real close calls must observe this OPEN session before either starts its write transaction.
    const findMany = prisma.cashSession.findMany.bind(prisma.cashSession);
    let arrivals = 0;
    let release!: () => void;
    const bothRead = new Promise<void>(resolve => { release = resolve; });
    jest.spyOn(prisma.cashSession, 'findMany').mockImplementation((async args => {
      const sessions = await findMany(args);
      if (args?.include?.movements && !args.include.openedBy) {
        expect(sessions).toHaveLength(1);
        expect(sessions[0]).toMatchObject({ id: f.cashSession.id });
        if (++arrivals === 2) release();
        await bothRead;
      }
      return sessions;
    }) as typeof prisma.cashSession.findMany);

    const results = await Promise.allSettled([
      cash.close({ actualAmount: 100_000 }, f.actor.sub),
      cash.close({ actualAmount: 100_000 }, f.actor.sub),
    ]);
    expect(arrivals).toBe(2);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter(result => result.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(ConflictException);
    const snapshotId = `cash-close-${f.cashSession.id}`;
    expect((await prisma.cashSession.findUniqueOrThrow({ where: { id: f.cashSession.id } })).status).toBe('CLOSED');
    expect(await prisma.cashMovement.count({ where: { cashSessionId: f.cashSession.id, type: 'CLOSING' } })).toBe(1);
    expect(await prisma.reportSnapshot.count()).toBe(1);
    expect(await prisma.reportSnapshot.findUnique({ where: { id: snapshotId } })).not.toBeNull();
    expect(await prisma.auditLog.count({ where: { entityId: f.cashSession.id, action: 'CLOSE' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { entityId: snapshotId, action: 'GENERATE' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { entityId: f.cashSession.id, action: 'FORCE_LOGOUT' } })).toBe(1);
    expect(await prisma.refreshToken.count({ where: { userId: { in: ids } } })).toBe(2);
    expect(await prisma.refreshToken.count({ where: { userId: { in: ids }, revokedAt: null } })).toBe(0);
    expect(await prisma.user.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' },
      select: { id: true, sessionVersion: true } })).toEqual(usersBefore.map(user => ({
      ...user, sessionVersion: user.sessionVersion + 1,
    })));
  });

  it.each(['snapshot-after-write', 'revocation-audit'] as const)(
    'rolls back closing, snapshot, tokens and session versions on %s, then retries once', async failure => {
      const f = await createGlobalAdjustmentFixture(prisma);
      const waiter = await createGlobalAdjustmentActor(prisma, 'waiter');
      const rider = await createGlobalAdjustmentActor(prisma, 'delivery');
      const ids = [waiter.sub, rider.sub];
      await prisma.refreshToken.createMany({ data: ids.map(userId => ({
        userId, tokenHash: `unused-close-atomicity-${userId}`, expiresAt: new Date(Date.now() + 60_000),
      })) });
      const usersBefore = await prisma.user.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' },
        select: { id: true, sessionVersion: true } });
      const tokensBefore = await prisma.refreshToken.findMany({ where: { userId: { in: ids } }, orderBy: { id: 'asc' } });
      if (failure === 'snapshot-after-write') {
        const capture = reports.captureDailyClosure.bind(reports);
        jest.spyOn(reports, 'captureDailyClosure').mockImplementationOnce(async (...args) => {
          await capture(...args);
          throw new Error('CLOSE_ATOMICITY_FAULT');
        });
      } else {
        const log = audit.log.bind(audit);
        jest.spyOn(audit, 'log').mockImplementation(async (input, client) => {
          if (input.action === 'FORCE_LOGOUT') throw new Error('CLOSE_ATOMICITY_FAULT');
          return log(input, client);
        });
      }
      await expect(cash.close({ actualAmount: 100_000, notes: 'Verbatim closing note' }, f.actor.sub))
        .rejects.toThrow('CLOSE_ATOMICITY_FAULT');
      expect(await prisma.cashSession.findUniqueOrThrow({ where: { id: f.cashSession.id } })).toEqual(f.cashSession);
      expect(await prisma.cashMovement.count({ where: { cashSessionId: f.cashSession.id } })).toBe(0);
      expect(await prisma.reportSnapshot.count()).toBe(0);
      expect(await prisma.auditLog.count({ where: { entityId: f.cashSession.id } })).toBe(0);
      expect(await prisma.user.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' },
        select: { id: true, sessionVersion: true } })).toEqual(usersBefore);
      expect(await prisma.refreshToken.findMany({ where: { userId: { in: ids } }, orderBy: { id: 'asc' } })).toEqual(tokensBefore);

      jest.restoreAllMocks();
      const closed = await cash.close({ actualAmount: 100_000, notes: 'Verbatim closing note' }, f.actor.sub);
      expect(closed.status).toBe('CLOSED');
      expect(await prisma.cashMovement.count({ where: { cashSessionId: f.cashSession.id, type: 'CLOSING' } })).toBe(1);
      expect(await prisma.reportSnapshot.count()).toBe(1);
      expect(await prisma.refreshToken.count({ where: { userId: { in: ids }, revokedAt: null } })).toBe(0);
      expect(await prisma.user.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' },
        select: { id: true, sessionVersion: true } })).toEqual(usersBefore.map(user => ({
        ...user, sessionVersion: user.sessionVersion + 1,
      })));
      expect(await prisma.auditLog.count({ where: { entityId: f.cashSession.id, action: 'CLOSE' } })).toBe(1);
      expect(await prisma.auditLog.count({ where: { entityId: f.cashSession.id, action: 'FORCE_LOGOUT' } })).toBe(1);
      expect(await prisma.auditLog.count({ where: { entityId: closed.dailyClosure.id, action: 'GENERATE' } })).toBe(1);
      const captured = await reports.getDailyClosure(closed.dailyClosure.id, f.actor.permissions);
      expect(captured.observations).toBe('Verbatim closing note');
      await reports.captureDailyClosure(f.cashSession.id, f.actor.sub, 'Must not replace the snapshot');
      expect(await prisma.reportSnapshot.count()).toBe(1);
      expect((await reports.getDailyClosure(closed.dailyClosure.id, f.actor.permissions)).observations)
        .toBe('Verbatim closing note');
    },
  );
});
