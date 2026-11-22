import { Prisma } from '@prisma/client';
import { AuditContextService } from '../audit/audit-context.service';
import { AuditService } from '../audit/audit.service';
import { PurchasesService } from './purchases.service';

type Row = Record<string, unknown>;

function harness() {
  let state = { stock: new Prisma.Decimal(10), cost: new Prisma.Decimal(1),
    purchases: [] as Row[], inventory: [] as Row[], movements: [] as Row[], audits: [] as Row[] };
  let selected = true;
  let lockRows: Row[] = [{ id: 'cash', status: 'OPEN' }];
  let failure: 'lock' | 'audit' | undefined;
  const events: string[] = [];
  const client = (read: () => typeof state, transactional: boolean) => {
    const event = (name: string) => {
      expect(transactional).toBe(true);
      events.push(name);
    };
    const stock = {
      findUnique: async () => ({ id: 'item', currentStock: read().stock, costPrice: read().cost,
        isActive: true, kind: 'DIRECT_STOCK', trackStock: true }),
      update: async ({ data }: { data: { currentStock: Prisma.Decimal; costPrice: Prisma.Decimal } }) => {
        event('stock-write');
        read().stock = data.currentStock;
        read().cost = data.costPrice;
      },
    };
    return {
      supplier: { findUnique: async () => ({ id: 'supplier', isActive: true }) },
      paymentMethod: { findUnique: async () => ({ id: 'cash-method', isActive: true }) },
      cashSession: { findFirst: async () => selected ? { id: 'cash', status: 'OPEN' } : null },
      $queryRaw: async (sql: TemplateStringsArray, id: string) => {
        event('cash-lock');
        expect(sql.join('?')).toMatch(/SELECT[\s\S]*FROM "cash_sessions"[\s\S]*FOR SHARE/);
        expect(id).toBe('cash');
        if (failure === 'lock') throw new Error('lock read failed');
        return lockRows;
      },
      $queryRawUnsafe: async (sql: string, id: string) => {
        event('stock-lock');
        expect(sql).toMatch(/^SELECT id FROM (ingredients|products) WHERE id = \$1 FOR UPDATE$/);
        expect(id).toBe('item');
        return [{ id }];
      },
      ingredient: stock, product: stock,
      inventoryMovement: { create: async ({ data }: { data: Row }) => {
        event('inventory-write'); read().inventory.push(data); return data;
      } },
      purchase: { create: async ({ data }: { data: Row & { items: { create: Row[] } } }) => {
        event('purchase-write');
        const row = { id: 'purchase', ...data, items: data.items.create };
        read().purchases.push(row);
        return row;
      } },
      cashMovement: { create: async ({ data }: { data: Row }) => {
        event('movement-write'); read().movements.push(data); return data;
      } },
      auditLog: { create: async ({ data }: { data: Row }) => {
        event('audit');
        if (failure === 'audit') throw new Error('audit failed');
        read().audits.push(data);
        return { id: 'audit', ...data };
      } },
    };
  };
  const prisma = {
    ...client(() => state, false),
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => {
      events.push('begin');
      const draft = { ...state, purchases: [...state.purchases], inventory: [...state.inventory],
        movements: [...state.movements], audits: [...state.audits] };
      const result = await work(client(() => draft, true));
      state = draft;
      events.push('commit');
      return result;
    },
  };
  return { service: new PurchasesService(prisma as never, new AuditService(prisma as never, new AuditContextService())),
    state: () => state, events, rows: (value: Row[]) => { lockRows = value; },
    fail: (value: typeof failure) => { failure = value; }, noSession: () => { selected = false; } };
}

const dto = { supplierId: 'supplier', paymentMethodId: 'cash-method', notes: 'Fixture purchase',
  purchasedAt: '2026-11-08T12:00:00Z', invoiceNumber: 'fixture-invoice',
  items: [{ ingredientId: 'item', quantity: 2, unitCost: 2.25, lotNumber: 'fixture-lot' }] };

describe('Purchases optional cash-session write fence (no DB)', () => {
  it.each([{ rows: [] }, { rows: [{ id: 'cash', status: 'CLOSED' }] },
    { rows: [{ id: 'other', status: 'OPEN' }] }])(
    'rejects stale selected-session evidence before any stock or financial write: %j', async ({ rows }) => {
      const h = harness();
      const before = JSON.stringify(h.state());
      h.rows(rows);
      await expect(h.service.create(dto, 'actor')).rejects.toMatchObject({ response: { code: 'CASH_SESSION_NOT_OPEN' } });
      expect(JSON.stringify(h.state())).toBe(before);
      expect(h.events).toEqual(['begin', 'cash-lock']);
    },
  );

  it('fences a linked purchase even when there is no payment method and no ledger movement', async () => {
    const h = harness();
    h.rows([{ id: 'cash', status: 'CLOSED' }]);
    await expect(h.service.create({ ...dto, paymentMethodId: undefined }, 'actor'))
      .rejects.toMatchObject({ response: { code: 'CASH_SESSION_NOT_OPEN' } });
    expect(h.state().purchases).toEqual([]);
    expect(h.events).toEqual(['begin', 'cash-lock']);
  });

  it('propagates a failed cash lock read before stock locks or writes', async () => {
    const h = harness();
    const before = JSON.stringify(h.state());
    h.fail('lock');
    await expect(h.service.create(dto, 'actor')).rejects.toThrow('lock read failed');
    expect(JSON.stringify(h.state())).toBe(before);
    expect(h.events).toEqual(['begin', 'cash-lock']);
  });

  it.each(['ingredientId', 'productId'] as const)('locks cash before stock and preserves %s purchase semantics', async kind => {
    const h = harness();
    const purchase = await h.service.create({ ...dto, items: [{ [kind]: 'item', quantity: 2,
      unitCost: 2.25, lotNumber: 'fixture-lot' }] }, 'actor');
    expect(h.events).toEqual(['begin', 'cash-lock', 'stock-lock', 'stock-write', 'inventory-write',
      'purchase-write', 'movement-write', 'audit', 'commit']);
    expect(Number(purchase.total)).toBe(4.5);
    expect(Number(purchase.subtotal)).toBe(4.5);
    expect(Number(h.state().stock)).toBe(12);
    expect(Number(h.state().cost)).toBe(2.25);
    expect(purchase.items[0]).toMatchObject({ [kind]: 'item', lotNumber: 'fixture-lot' });
    expect(Number(h.state().movements[0]!.amount)).toBe(4.5);
    expect(h.state().audits).toHaveLength(1);
  });

  it('preserves optional no-session purchase receipt without a cash lock or movement', async () => {
    const h = harness();
    h.noSession();
    await h.service.create(dto, 'actor');
    expect(Number(h.state().stock)).toBe(12);
    expect(h.state().purchases).toHaveLength(1);
    expect(h.state().movements).toEqual([]);
    expect(h.state().audits).toHaveLength(1);
    expect(h.events).not.toContain('cash-lock');
  });

  it('preserves rollback of stock, purchase and movement when the audit fails', async () => {
    const h = harness();
    const before = JSON.stringify(h.state());
    h.fail('audit');
    await expect(h.service.create(dto, 'actor')).rejects.toThrow('audit failed');
    expect(JSON.stringify(h.state())).toBe(before);
  });
});
