import { ConflictException, type INestApplication } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { requireOpenCashSession } from '../../common/utils/cash-session-lock.util';
import { closeTestApp, createTestApp } from '../../tests/helpers/test-app';
import { resetDatabase } from '../../tests/helpers/test-data';
import { createGlobalAdjustmentActor, useGlobalAdjustmentTestDatabase }
  from '../../tests/helpers/global-adjustment.fixture';
import { CashRegisterService } from './cash-register.service';

describe('manual movement fences a stale OPEN read after cash close (guarded isolated PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let cash: CashRegisterService;
  let databaseVerified = false;

  beforeAll(async () => {
    const databaseName = useGlobalAdjustmentTestDatabase();
    const testApp = await createTestApp();
    app = testApp.app; prisma = testApp.prisma;
    cash = app.get(CashRegisterService);
    const [database] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    if (database?.name !== databaseName) throw new Error('Cash-race database identity mismatch.');
    databaseVerified = true;
  });
  afterAll(async () => closeTestApp(app));
  beforeEach(async () => {
    if (!databaseVerified) throw new Error('Fixture reset requires verified isolated database identity.');
    await resetDatabase(prisma);
  });
  afterEach(() => jest.restoreAllMocks());

  it('waits for a writer holding FOR SHARE and includes its committed income in closing and snapshot', async () => {
    expect(await prisma.cashSession.count({ where: { status: 'OPEN' } })).toBe(0);
    const actor = await createGlobalAdjustmentActor(prisma);
    const session = await prisma.cashSession.create({ data: { openedById: actor.sub, openingAmount: 100_000 } });
    let locked!: (pid: number) => void;
    let commitWriter!: () => void;
    const writerLocked = new Promise<number>(resolve => { locked = resolve; });
    const allowCommit = new Promise<void>(resolve => { commitWriter = resolve; });
    const writer = prisma.$transaction(async tx => {
      await requireOpenCashSession(tx, session.id);
      const [connection] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      locked(connection!.pid);
      await allowCommit;
      return tx.cashMovement.create({ data: {
        cashSessionId: session.id, type: 'OTHER_INCOME', amount: 7,
        classification: 'Writer-first isolated fixture', createdById: actor.sub,
      } });
    }, { timeout: 15_000 }).then(
      value => ({ status: 'fulfilled' as const, value }),
      reason => ({ status: 'rejected' as const, reason }),
    );
    const writerPid = await Promise.race([
      writerLocked,
      writer.then(() => { throw new Error('Writer completed before the shared-lock barrier.'); }),
    ]);
    let closeSettled = false;
    const closing = cash.close({ actualAmount: 100_007 }, actor.sub).then(
      value => { closeSettled = true; return { status: 'fulfilled' as const, value }; },
      reason => { closeSettled = true; return { status: 'rejected' as const, reason }; },
    );
    let blockedByWriter = false;
    try {
      const deadline = Date.now() + 3_000;
      while (!closeSettled && Date.now() < deadline) {
        // Observe PostgreSQL's actual lock graph, not timing or an assumed scheduling delay.
        const blocked = await prisma.$queryRaw<Array<{ pid: number }>>`
          SELECT pid FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND ${writerPid} = ANY(pg_blocking_pids(pid)) AND query LIKE '%FOR UPDATE%'
        `;
        if (blocked.length) { blockedByWriter = true; break; }
      }
    } finally {
      commitWriter();
    }
    const [written, closed] = await Promise.all([writer, closing]);
    expect(blockedByWriter).toBe(true);
    expect(written.status).toBe('fulfilled');
    expect(closed.status).toBe('fulfilled');
    if (closed.status !== 'fulfilled') throw closed.reason;
    const stored = await prisma.cashSession.findUniqueOrThrow({ where: { id: session.id } });
    expect(stored.status).toBe('CLOSED');
    expect(Number(stored.expectedAmount)).toBe(100_007);
    expect(Number(stored.closingAmount)).toBe(100_007);
    expect(Number(stored.difference)).toBe(0);
    const incomes = await prisma.cashMovement.findMany({ where: { cashSessionId: session.id, type: 'OTHER_INCOME' } });
    expect(incomes).toHaveLength(1);
    expect(Number(incomes[0]!.amount)).toBe(7);
    expect(await prisma.cashMovement.count({ where: { cashSessionId: session.id, type: 'CLOSING' } })).toBe(1);
    const snapshot = await prisma.reportSnapshot.findUniqueOrThrow({ where: { id: closed.value.dailyClosure.id } });
    expect(snapshot.payload).toMatchObject({ sales: { total: 0 }, cash: {
      expectedAmount: 100_007, actualAmount: 100_007, difference: 0,
      physical: { openingCash: 100_000, expectedPhysicalCash: 100_007 },
      reconciliation: { manualCash: { otherIncome: 7 } },
    } });
    expect(await prisma.auditLog.count({ where: { entityId: session.id, action: 'CLOSE' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { entityId: snapshot.id, action: 'GENERATE' } })).toBe(1);
  });

  it('rejects a paused manual writer after closing commits, preserving the frozen financial snapshot', async () => {
    expect(await prisma.cashSession.count({ where: { status: 'OPEN' } })).toBe(0);
    const actor = await createGlobalAdjustmentActor(prisma);
    const session = await prisma.cashSession.create({ data: { openedById: actor.sub, openingAmount: 100_000 } });
    let observed!: () => void;
    let resume!: () => void;
    const readObserved = new Promise<void>(resolve => { observed = resolve; });
    const resumeWriter = new Promise<void>(resolve => { resume = resolve; });
    const findMany = prisma.cashSession.findMany.bind(prisma.cashSession);
    jest.spyOn(prisma.cashSession, 'findMany').mockImplementationOnce((async args => {
      const open = await findMany(args);
      expect(open).toHaveLength(1);
      expect(open[0]).toMatchObject({ id: session.id, status: 'OPEN' });
      observed();
      await resumeWriter;
      return open;
    }) as typeof prisma.cashSession.findMany);

    // Attach rejection handling immediately; the writer remains paused before opening its transaction.
    const pending = cash.createManualMovement({
      type: 'OTHER_INCOME', amount: 25, classification: 'Cash-race isolated fixture',
    }, actor.sub).then(
      value => ({ status: 'fulfilled' as const, value }),
      reason => ({ status: 'rejected' as const, reason }),
    );
    let snapshotBefore: Awaited<ReturnType<typeof prisma.reportSnapshot.findUniqueOrThrow>>;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        readObserved,
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(() => reject(new Error('Manual writer did not reach the read barrier.')), 10_000);
        }),
      ]);
      const closed = await cash.close({ actualAmount: 100_000, notes: 'Frozen before late manual write' }, actor.sub);
      expect(closed.status).toBe('CLOSED');
      expect((await prisma.cashSession.findUniqueOrThrow({ where: { id: session.id } })).status).toBe('CLOSED');
      snapshotBefore = await prisma.reportSnapshot.findUniqueOrThrow({ where: { id: closed.dailyClosure.id } });
    } finally {
      if (timeout) clearTimeout(timeout);
      resume();
    }
    const outcome = await pending;
    expect(outcome.status).toBe('rejected');
    if (outcome.status !== 'rejected') throw new Error('Late manual movement was accepted after cash closing.');
    expect(outcome.reason).toBeInstanceOf(ConflictException);
    expect(await prisma.cashMovement.count({ where: { cashSessionId: session.id, type: 'OTHER_INCOME' } })).toBe(0);
    expect(await prisma.cashMovement.count({ where: { cashSessionId: session.id, type: 'CLOSING' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { userId: actor.sub, action: 'CREATE_MANUAL_MOVEMENT' } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { entityId: session.id, action: 'CLOSE' } })).toBe(1);
    expect(await prisma.reportSnapshot.findUniqueOrThrow({ where: { id: snapshotBefore!.id } })).toEqual(snapshotBefore!);
    const frozen = snapshotBefore!.payload as { cash: { expectedAmount: number; actualAmount: number; totalRevenue: number } };
    expect(frozen.cash).toMatchObject({ expectedAmount: 100_000, actualAmount: 100_000, totalRevenue: 0 });
  });
});
