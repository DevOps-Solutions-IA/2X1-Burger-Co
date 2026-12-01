import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { ReportsService } from '../reports/reports.service';
import { CashReconciliationService } from './cash-reconciliation.service';
import { CashRegisterService } from './cash-register.service';

type Failure = 'snapshot' | 'revocation' | 'CLOSE' | 'GENERATE' | 'FORCE_LOGOUT';

// Models transaction commit/rollback only; PostgreSQL concurrency is tested separately.
function harness() {
  const initial = {
    session: { id: 'cash', status: 'OPEN', openedAt: new Date('2026-11-08T12:00:00Z'),
      closedAt: null as Date | null, openingAmount: new Prisma.Decimal(10),
      closingAmount: null as Prisma.Decimal | null, expectedAmount: null as Prisma.Decimal | null,
      difference: null as Prisma.Decimal | null, notes: 'Opening note',
      openedBy: { id: 'admin', fullName: 'Operator', email: 'operator@example.test' }, closedBy: null },
    movements: [] as unknown[], snapshots: [] as Array<{ id: string; type: string; payload: unknown }>,
    users: [{ id: 'waiter', sessionVersion: 1 }, { id: 'rider', sessionVersion: 2 }],
    revoked: false, audits: [] as Array<{ action: string }>,
  };
  type State = typeof initial;
  let committed = initial;
  let failure: Failure | undefined;
  let transactions = 0;
  let inTransaction = false;
  const rootReadsInsideTransaction: string[] = [];
  const client = (state: () => State, transactional: boolean) => {
    const read = (name: string) => {
      if (!transactional && inTransaction) rootReadsInsideTransaction.push(name);
      return state();
    };
    const session = () => ({ ...read('session').session, movements: state().movements });
    return {
      $queryRaw: async () => [],
      cashSession: {
        findFirst: async () => state().session.status === 'OPEN' ? session() : null,
        findUnique: async () => session(), findUniqueOrThrow: async () => session(),
        // Match OPEN-only queries, but retain closed sessions for immutable report capture.
        findMany: async (args?: { where?: { status?: string } }) =>
          args?.where?.status === 'OPEN' && state().session.status !== 'OPEN' ? [] : [session()],
        updateMany: async ({ data }: { data: object }) => {
          if (state().session.status !== 'OPEN') return { count: 0 };
          Object.assign(state().session, data);
          return { count: 1 };
        },
      },
      cashMovement: { create: async ({ data }: { data: unknown }) => { state().movements.push(data); return data; } },
      sale: { findMany: async () => { read('sales'); return []; }, count: async () => 0 },
      expense: { findMany: async () => { read('expenses'); return []; } },
      purchase: { findMany: async () => { read('purchases'); return []; } },
      paymentMethod: { findMany: async () => { read('methods'); return []; } },
      setting: { findMany: async () => { read('settings'); return []; } },
      product: { findMany: async () => { read('products'); return []; } },
      ingredient: { findMany: async () => { read('ingredients'); return []; } },
      purchaseItem: { findMany: async () => { read('purchaseItems'); return []; } },
      reportSnapshot: {
        findFirst: async () => read('snapshots').snapshots[0] ?? null,
        createMany: async ({ data }: { data: State['snapshots'] }) => {
          if (failure === 'snapshot') throw new Error('fault:snapshot');
          if (state().snapshots.length) return { count: 0 };
          state().snapshots.push(...data);
          return { count: data.length };
        },
        findUniqueOrThrow: async () => state().snapshots[0],
      },
      user: {
        findMany: async () => read('users').users,
        update: async ({ where }: { where: { id: string } }) => {
          const user = state().users.find(user => user.id === where.id)!;
          user.sessionVersion++;
          return user;
        },
      },
      refreshToken: { updateMany: async () => {
        if (failure === 'revocation') throw new Error('fault:revocation');
        state().revoked = true;
        return { count: 2 };
      } },
      auditLog: { create: async ({ data }: { data: { action: string } }) => {
        if (failure === data.action) throw new Error(`fault:${data.action}`);
        state().audits.push(data);
        return { id: `audit-${state().audits.length}`, ...data };
      } },
    };
  };
  const prisma = {
    ...client(() => committed, false),
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => {
      transactions++;
      const draft = { ...committed, session: { ...committed.session }, movements: [...committed.movements],
        snapshots: [...committed.snapshots], users: committed.users.map(user => ({ ...user })), audits: [...committed.audits] };
      inTransaction = true;
      try {
        const result = await work(client(() => draft, true));
        committed = draft;
        return result;
      } finally { inTransaction = false; }
    },
  };
  const audit = new AuditService(prisma as never, { current: () => undefined } as never);
  const reconciliation = new CashReconciliationService(prisma as never);
  const reports = new ReportsService(prisma as never, audit, reconciliation);
  const cash = new CashRegisterService(prisma as never, audit, reports, reconciliation);
  jest.spyOn(cash, 'getCloseReadiness').mockResolvedValue({ canClose: true } as never);
  return { cash, reports, state: () => committed, fail: (value?: Failure) => { failure = value; },
    rootReadsInsideTransaction, transactions: () => transactions };
}

describe('cash close shares one transaction with report and operational-session revocation (no DB)', () => {
  it.each<Failure>(['snapshot', 'revocation', 'CLOSE', 'GENERATE', 'FORCE_LOGOUT'])(
    'rolls back every consequence on %s failure and completes exactly once on retry', async failure => {
      const h = harness();
      h.fail(failure);
      await expect(h.cash.close({ actualAmount: 10, notes: 'Exact closing note' }, 'admin'))
        .rejects.toThrow(`fault:${failure}`);
      expect(h.state()).toMatchObject({ session: { status: 'OPEN', notes: 'Opening note' },
        movements: [], snapshots: [], revoked: false, audits: [],
        users: [{ sessionVersion: 1 }, { sessionVersion: 2 }] });
      h.fail();
      const closed = await h.cash.close({ actualAmount: 10, notes: 'Exact closing note' }, 'admin');
      expect(closed.dailyClosure.id).toBe('cash-close-cash');
      expect(h.state()).toMatchObject({ session: { status: 'CLOSED', notes: 'Exact closing note' },
        revoked: true, users: [{ sessionVersion: 2 }, { sessionVersion: 3 }] });
      expect(h.state().snapshots).toHaveLength(1);
      expect(h.state().movements).toHaveLength(1);
      expect(h.state().audits.map(audit => audit.action)).toEqual(['CLOSE', 'GENERATE', 'FORCE_LOGOUT']);
      expect(h.state().snapshots[0]!.payload).toMatchObject({
        observations: 'Exact closing note', journey: { status: 'CERRADA', currentSessionId: 'cash' },
        cash: { actualAmount: 10, expectedAmount: 10, difference: 0 },
      });
      expect(h.rootReadsInsideTransaction).toEqual([]);
    },
  );

  it('commits once without nested transactions and preserves the immutable snapshot on capture replay', async () => {
    const h = harness();
    await h.cash.close({ actualAmount: 10 }, 'admin');
    expect(h.transactions()).toBe(1);
    expect(h.rootReadsInsideTransaction).toEqual([]);
    const before = JSON.stringify(h.state());
    const replay = await h.reports.captureDailyClosure('cash', 'admin', 'Must not replace the note');
    expect(replay.id).toBe('cash-close-cash');
    expect(JSON.stringify(h.state())).toBe(before);
  });
});
