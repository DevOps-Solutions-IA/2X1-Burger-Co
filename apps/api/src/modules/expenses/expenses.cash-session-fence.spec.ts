import { Prisma } from '@prisma/client';
import { AuditContextService } from '../audit/audit-context.service';
import { AuditService } from '../audit/audit.service';
import { ExpensesService } from './expenses.service';

type Row = Record<string, unknown>;

function harness() {
  let state = { expenses: [] as Row[], movements: [] as Row[], audits: [] as Row[] };
  let selected = true;
  let lockRows: Row[] = [{ id: 'cash', status: 'OPEN' }];
  let failure: 'lock' | 'movement' | 'audit' | undefined;
  const events: string[] = [];
  const rootWrites: string[] = [];
  const client = (read: () => typeof state, transactional: boolean) => {
    const event = (name: string, write = false) => {
      events.push(`${transactional ? 'tx' : 'root'}:${name}`);
      if (write && !transactional) rootWrites.push(name);
    };
    return {
      $queryRaw: async (sql: TemplateStringsArray, id: string) => {
        expect(transactional).toBe(true);
        expect(sql.join('?')).toMatch(/SELECT[\s\S]*FROM "cash_sessions"[\s\S]*FOR SHARE/);
        expect(id).toBe('cash');
        event('lock');
        if (failure === 'lock') throw new Error('lock read failed');
        return lockRows;
      },
      paymentMethod: { findUnique: async () => ({ id: 'cash-method', isActive: true }) },
      cashSession: { findFirst: async () => selected ? { id: 'cash', status: 'OPEN' } : null },
      expense: {
        findUnique: async () => read().expenses[0] ?? null,
        create: async ({ data }: { data: Row }) => {
          event('expense-create', true);
          const row = { id: 'expense', ...data };
          read().expenses.push(row);
          return row;
        },
        update: async ({ data }: { data: Row }) => {
          event('expense-update', true);
          const row = read().expenses[0]!;
          Object.assign(row, Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)));
          return row;
        },
      },
      cashMovement: {
        create: async ({ data }: { data: Row }) => {
          event('movement-create', true);
          if (failure === 'movement') throw new Error('movement failed');
          read().movements.push(data);
          return data;
        },
        updateMany: async ({ where, data }: { where: Row; data: Row }) => {
          event('movement-update', true);
          expect(where).toEqual({ cashSessionId: 'cash', referenceType: 'expense', referenceId: 'expense' });
          Object.assign(read().movements[0]!, data);
          return { count: 1 };
        },
      },
      auditLog: { create: async ({ data }: { data: Row }) => {
        event('audit', true);
        if (failure === 'audit') throw new Error('audit failed');
        read().audits.push(data);
        return { id: 'audit', ...data };
      } },
    };
  };
  let transactionClient: ReturnType<typeof client> | undefined;
  const prisma = {
    ...client(() => state, false),
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => {
      events.push('tx:begin');
      // This models only the commit boundary, not PostgreSQL lock scheduling.
      const draft = { expenses: state.expenses.map(row => ({ ...row })),
        movements: state.movements.map(row => ({ ...row })), audits: [...state.audits] };
      try {
        transactionClient = client(() => draft, true);
        const result = await work(transactionClient);
        state = draft;
        events.push('tx:commit');
        return result;
      } catch (error) {
        events.push('tx:rollback');
        throw error;
      }
    },
  };
  const audit = new AuditService(prisma as never, new AuditContextService());
  return { service: new ExpensesService(prisma as never, audit), audit,
    transactionClient: () => transactionClient, state: () => state, events, rootWrites,
    rows: (value: Row[]) => { lockRows = value; },
    fail: (value: typeof failure) => { failure = value; },
    noSession: () => { selected = false; },
    existing: (cashSessionId: string | null = 'cash') => {
      state.expenses.push({ id: 'expense', concept: 'Original', amount: new Prisma.Decimal(10),
        cashSessionId, cashSession: cashSessionId ? { id: cashSessionId, status: 'OPEN' } : null });
      if (cashSessionId) state.movements.push({ amount: new Prisma.Decimal(10) });
    },
  };
}

const dto = { concept: 'Fixture expense', classification: '  Fixture class  ',
  amount: 12.75, paymentMethodId: 'cash-method', spentAt: '2026-11-08T12:00:00Z' };

describe('Expenses cash-session write fence and create atomicity (no DB)', () => {
  it.each([{ rows: [] }, { rows: [{ id: 'cash', status: 'CLOSED' }] },
    { rows: [{ id: 'other', status: 'OPEN' }] }])(
    'rejects stale selected-session evidence before creating an expense: %j', async ({ rows }) => {
      const h = harness();
      h.rows(rows);
      await expect(h.service.create(dto, 'actor')).rejects.toMatchObject({ response: { code: 'CASH_SESSION_NOT_OPEN' } });
      expect(h.state()).toEqual({ expenses: [], movements: [], audits: [] });
      expect(h.events).toEqual(['tx:begin', 'tx:lock', 'tx:rollback']);
      expect(h.rootWrites).toEqual([]);
    },
  );

  it('propagates lock DB errors without falling back to the pre-transaction OPEN read', async () => {
    const h = harness();
    h.fail('lock');
    await expect(h.service.create(dto, 'actor')).rejects.toThrow('lock read failed');
    expect(h.state()).toEqual({ expenses: [], movements: [], audits: [] });
    expect(h.rootWrites).toEqual([]);
  });

  it.each(['movement', 'audit'] as const)('rolls back expense, movement and audit on %s failure', async failure => {
    const h = harness();
    h.fail(failure);
    await expect(h.service.create(dto, 'actor')).rejects.toThrow(`${failure} failed`);
    expect(h.state()).toEqual({ expenses: [], movements: [], audits: [] });
    expect(h.rootWrites).toEqual([]);
  });

  it('locks before both writes and audits in the same transaction without changing expense values', async () => {
    const h = harness();
    const expense = await h.service.create(dto, 'actor');
    expect(expense).toMatchObject({ concept: dto.concept, classification: 'Fixture class', cashSessionId: 'cash',
      spentAt: new Date(dto.spentAt), paymentMethodId: 'cash-method', createdById: 'actor' });
    expect(Number(expense.amount)).toBe(12.75);
    expect(Number(h.state().movements[0]!.amount)).toBe(12.75);
    expect(h.state().audits).toHaveLength(1);
    expect(h.events).toEqual(['tx:begin', 'tx:lock', 'tx:expense-create', 'tx:movement-create', 'tx:audit', 'tx:commit']);
    expect(h.rootWrites).toEqual([]);
  });

  it('preserves optional no-session expense creation without a lock or cash movement', async () => {
    const h = harness();
    h.noSession();
    await h.service.create(dto, 'actor');
    expect(h.state().expenses).toHaveLength(1);
    expect(h.state().movements).toEqual([]);
    expect(h.state().audits).toHaveLength(1);
    expect(h.events).not.toContain('tx:lock');
    expect(h.rootWrites).toEqual([]);
  });

  it.each([{ amount: 20.25 }, { description: 'Metadata only' }])(
    'rejects updates to a session closed after the initial expense read: %j', async update => {
      const h = harness();
      h.existing();
      const before = JSON.stringify(h.state());
      h.rows([{ id: 'cash', status: 'CLOSED' }]);
      await expect(h.service.update('expense', update, 'actor'))
        .rejects.toMatchObject({ response: { code: 'CASH_SESSION_NOT_OPEN' } });
      expect(JSON.stringify(h.state())).toBe(before);
      expect(h.events).toEqual(['tx:begin', 'tx:lock', 'tx:rollback']);
    },
  );

  it('locks updates before mutation and preserves the linked ledger amount sync', async () => {
    const h = harness();
    h.existing();
    const auditLog = jest.spyOn(h.audit, 'log');
    const updated = await h.service.update('expense', { amount: 20.25 }, 'actor');
    expect(Number(updated.amount)).toBe(20.25);
    expect(Number(h.state().movements[0]!.amount)).toBe(20.25);
    expect(h.events.slice(0, 4)).toEqual(['tx:begin', 'tx:lock', 'tx:expense-update', 'tx:movement-update']);
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'actor', action: 'UPDATE', oldValues: expect.objectContaining({ concept: 'Original' }),
      newValues: { amount: 20.25 },
    }), h.transactionClient());
    expect(h.rootWrites).toEqual([]);
  });

  it.each(['cash', null])('rolls back the update and linked movement if audit fails (session %s)', async sessionId => {
    const h = harness();
    h.existing(sessionId);
    const before = JSON.stringify(h.state());
    const auditLog = jest.spyOn(h.audit, 'log');
    h.fail('audit');
    await expect(h.service.update('expense', { amount: 20.25 }, 'actor')).rejects.toThrow('audit failed');
    expect(JSON.stringify(h.state())).toBe(before);
    expect(h.rootWrites).toEqual([]);
    expect(h.events).toEqual(['tx:begin', ...(sessionId ? ['tx:lock'] : []), 'tx:expense-update',
      ...(sessionId ? ['tx:movement-update'] : []), 'tx:audit', 'tx:rollback']);
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'actor', action: 'UPDATE', oldValues: expect.objectContaining({ concept: 'Original' }),
      newValues: { amount: 20.25 },
    }), h.transactionClient());
  });

  it('preserves unlinked expense updates without locking or creating a ledger row', async () => {
    const h = harness();
    h.existing(null);
    const updated = await h.service.update('expense', { amount: 20.25 }, 'actor');
    expect(Number(updated.amount)).toBe(20.25);
    expect(h.state().movements).toEqual([]);
    expect(h.events).not.toContain('tx:lock');
  });
});
