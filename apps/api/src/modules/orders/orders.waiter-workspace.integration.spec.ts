import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  adjustmentOperationSnapshot,
  adjustmentOrderSnapshot,
  createGlobalAdjustmentActor,
  createGlobalAdjustmentFixture,
  useGlobalAdjustmentTestDatabase as assertIsolatedAdjustmentDatabase,
} from '../../tests/helpers/global-adjustment.fixture';
import { closeTestApp, createTestApp } from '../../tests/helpers/test-app';
import { resetDatabase } from '../../tests/helpers/test-data';
import type { SyncWaiterOrderDto } from './dto/sync-waiter-order.dto';
import { OrdersService } from './orders.service';

type WorkspaceSync = SyncWaiterOrderDto;

describe('Waiter workspace cash binding (isolated PG41)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let orders: OrdersService;
  let databaseName: string;
  let databaseVerified = false;

  async function verifyDatabase() {
    if (assertIsolatedAdjustmentDatabase() !== databaseName) {
      throw new Error('Waiter workspace requires the original ephemeral database.');
    }
    const [database] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    if (database?.name !== databaseName) throw new Error('Ephemeral waiter database identity mismatch.');
  }

  beforeAll(async () => {
    databaseName = assertIsolatedAdjustmentDatabase();
    const context = await createTestApp();
    app = context.app;
    prisma = context.prisma;
    orders = app.get(OrdersService);
    await verifyDatabase();
    databaseVerified = true;
  });
  afterAll(async () => closeTestApp(app));
  beforeEach(async () => {
    if (!databaseVerified) throw new Error('Ephemeral database guard has not completed.');
    await verifyDatabase();
    await resetDatabase(prisma);
  });

  async function fixture() {
    const data = await createGlobalAdjustmentFixture(prisma);
    const waiter = await createGlobalAdjustmentActor(prisma, 'waiter');
    const table = await prisma.diningTable.create({ data: { label: 'Bound waiter workspace' } });
    await prisma.waiterTableAssignment.create({ data: { waiterId: waiter.sub, tableId: table.id } });
    const payload: WorkspaceSync = {
      tableId: table.id, status: 'OPEN', items: data.items,
      expectedCashSessionId: data.cashSession.id, clientMutationId: randomUUID(),
    };
    return { ...data, waiter, table, payload };
  }

  type Fixture = Awaited<ReturnType<typeof fixture>>;

  async function rollover(f: Fixture) {
    // Fixture-only cash lifecycle: no close service, sale, payment or provider call.
    await prisma.cashSession.update({ where: { id: f.cashSession.id }, data: { status: 'CLOSED', closedAt: new Date() } });
    return prisma.cashSession.create({ data: { openedById: f.actor.sub, openingAmount: 100_000 } });
  }

  async function workspaceSnapshot() {
    return {
      operations: await adjustmentOperationSnapshot(prisma),
      tickets: await prisma.orderTicket.findMany({ orderBy: { id: 'asc' }, include: { items: { orderBy: { id: 'asc' } } } }),
      receipts: await prisma.waiterOrderSyncReceipt.findMany({ orderBy: { id: 'asc' } }),
      tables: await prisma.diningTable.findMany({ orderBy: { id: 'asc' } }),
      audits: await prisma.auditLog.findMany({ orderBy: { id: 'asc' } }),
      alerts: await prisma.operationalAlert.findMany({ orderBy: { id: 'asc' } }),
    };
  }

  const cashChanged = { status: 409, response: { code: 'WAITER_CASH_SESSION_CHANGED' } };

  it('creates two independent takeaway tickets without occupying a table; retries exactly once', async () => {
    const f = await fixture();
    const { tableId: _tableId, ...base } = f.payload;
    const payload: WorkspaceSync = { ...base, type: 'TAKEAWAY', customerName: 'Cliente de prueba', customerPhone: '573001234567', notes: 'Sin cebolla' };
    const beforeTable = await prisma.diningTable.findUniqueOrThrow({ where: { id: f.table.id } });
    await expect(orders.syncWaiterOrder({ ...payload, customerName: '   ' }, f.waiter)).rejects.toMatchObject({ status: 400 });
    for (const customerPhone of [undefined, '', '123', '+1 300 123 4567', 'abc3001234567']) {
      await expect(orders.syncWaiterOrder({ ...payload, customerPhone }, f.waiter)).rejects.toMatchObject({ status: 400 });
    }
    expect(await prisma.orderTicket.count()).toBe(0);
    const first = await orders.syncWaiterOrder(payload, f.waiter);
    expect(first).toMatchObject({ type: 'TAKEAWAY', tableId: null, assignedWaiterId: f.waiter.sub,
      cashSessionId: f.cashSession.id, status: 'OPEN', customerName: 'Cliente de prueba', customerPhone: '573001234567', notes: 'Sin cebolla' });
    expect(first.number).toMatch(/^MOSTRADOR-\d+$/);
    expect(first.items.every(item => !('costPrice' in item.product))).toBe(true);
    expect((await orders.syncWaiterOrder(payload, f.waiter)).id).toBe(first.id);
    const second = await orders.syncWaiterOrder({ ...payload, clientMutationId: randomUUID() }, f.waiter);
    expect(second.id).not.toBe(first.id);
    expect(await prisma.orderTicket.count()).toBe(2);
    expect(await prisma.diningTable.findUniqueOrThrow({ where: { id: f.table.id } })).toEqual(beforeTable);
    expect(await prisma.waiterOrderSyncReceipt.count()).toBe(2);
    const other = await createGlobalAdjustmentActor(prisma, 'waiter');
    await expect(orders.syncWaiterOrder(payload, other)).rejects.toMatchObject({ status: 409 });
    await expect(orders.syncWaiterOrder({ ...payload, tableId: f.table.id }, f.waiter)).rejects.toMatchObject({ status: 400 });
    await expect(orders.syncWaiterOrder({ ...payload, orderId: first.id }, f.waiter)).rejects.toMatchObject({ status: 400 });
    await expect(orders.syncWaiterOrder({ ...payload, clientMutationId: randomUUID(), expectedCashSessionId: randomUUID() }, f.waiter)).rejects.toMatchObject(cashChanged);
    await expect(orders.syncWaiterOrder({ ...payload, clientMutationId: randomUUID(), status: 'SERVED' }, f.waiter)).rejects.toMatchObject({ status: 400 });
    expect(await prisma.orderTicket.count()).toBe(2);
  });

  it.each(['COUNTER', 'TAKEAWAY'] as const)('never converts a noncanonical %s ticket into a table workspace', async (type) => {
    const f = await fixture();
    const ticket = type === 'COUNTER'
      ? await orders.create({ type: 'COUNTER', items: f.items }, f.actor)
      : await orders.syncWaiterOrder({
          type: 'TAKEAWAY', customerName: 'Cliente de prueba', customerPhone: '573001234567', items: f.items,
          expectedCashSessionId: f.cashSession.id, clientMutationId: randomUUID(),
        }, f.waiter);
    const before = await workspaceSnapshot();
    for (const expectedCashSessionId of [undefined, f.cashSession.id]) {
      const clientMutationId = randomUUID();
      await expect(orders.syncWaiterOrder({
        tableId: f.table.id, orderId: ticket.id, expectedRevision: ticket.revision,
        expectedCashSessionId, items: [{ productId: randomUUID(), quantity: 1 }], clientMutationId,
      }, f.waiter)).rejects.toMatchObject({
        status: 409, response: { code: 'WAITER_TABLE_WORKSPACE_CHANGED' },
      });
      expect(await workspaceSnapshot()).toEqual(before);
      expect(await prisma.waiterOrderSyncReceipt.count({ where: { clientMutationId } })).toBe(0);
    }
  });

  it('rejects a wrong expected cash before item validation and leaves no writes', async () => {
    const f = await fixture();
    const before = await workspaceSnapshot();
    await expect(orders.syncWaiterOrder({
      ...f.payload, expectedCashSessionId: randomUUID(), items: [{ productId: randomUUID(), quantity: 1 }],
    } as WorkspaceSync, f.waiter)).rejects.toMatchObject(cashChanged);
    expect(await workspaceSnapshot()).toEqual(before);
  });

  it('writes into the expected OPEN cash once, replays without mutation and retains old-client optional compatibility', async () => {
    const f = await fixture();
    const operations = await adjustmentOperationSnapshot(prisma);
    const created = await orders.syncWaiterOrder(f.payload, f.waiter);
    expect(created).toMatchObject({ type: 'DINE_IN', tableId: f.table.id, cashSessionId: f.cashSession.id, assignedWaiterId: f.waiter.sub });
    expect(created.kitchenServedSnapshot).toEqual({ version: 1, items: [] });
    expect(created.items).toHaveLength(2);
    expect(created.items.every(item => !('costPrice' in item.product))).toBe(true);
    const beforeReplay = await workspaceSnapshot();
    const replayed = await orders.syncWaiterOrder(f.payload, f.waiter);
    expect(replayed.id).toBe(created.id);
    expect(await workspaceSnapshot()).toEqual(beforeReplay);
    expect(await prisma.waiterOrderSyncReceipt.count({ where: { clientMutationId: f.payload.clientMutationId } })).toBe(1);
    expect(await prisma.orderTicket.count()).toBe(1);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);

    const table = await prisma.diningTable.create({ data: { label: 'Legacy optional workspace' } });
    await prisma.waiterTableAssignment.create({ data: { waiterId: f.waiter.sub, tableId: table.id } });
    const { expectedCashSessionId: omitted, ...legacy } = f.payload;
    expect(omitted).toBe(f.cashSession.id);
    const compatible = await orders.syncWaiterOrder({ ...legacy, tableId: table.id, clientMutationId: randomUUID() }, f.waiter);
    expect(compatible.cashSessionId).toBe(f.cashSession.id);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
  });

  it('rejects a fresh stale C1 intent after C1 closes and C2 opens without creating a ticket or receipt', async () => {
    const f = await fixture();
    const next = await rollover(f);
    expect(next.id).not.toBe(f.cashSession.id);
    const before = await workspaceSnapshot();
    await expect(orders.syncWaiterOrder(f.payload, f.waiter)).rejects.toMatchObject(cashChanged);
    expect(await workspaceSnapshot()).toEqual(before);
    expect(await prisma.orderTicket.count()).toBe(0);
    expect(await prisma.waiterOrderSyncReceipt.count()).toBe(0);
  });

  it('rejects an explicit existing C1 order when expected/current cash is C2 without rebinding its historical ticket', async () => {
    const f = await fixture();
    const original = await orders.create({ type: 'DINE_IN', tableId: f.table.id, items: f.items }, f.waiter);
    const next = await rollover(f);
    const historical = await adjustmentOrderSnapshot(prisma, original.id);
    const before = await workspaceSnapshot();
    const payload: WorkspaceSync = {
      ...f.payload, orderId: original.id, expectedRevision: original.revision, expectedCashSessionId: next.id,
      items: [{ ...f.items[0], quantity: 2 }, f.items[1]],
    };
    await expect(orders.syncWaiterOrder(payload, f.waiter)).rejects.toMatchObject(cashChanged);
    expect(await adjustmentOrderSnapshot(prisma, original.id)).toEqual(historical);
    expect(await workspaceSnapshot()).toEqual(before);
  });

  it.each(['actor', 'cash', 'table', 'order'] as const)('rejects a cached mutation with the wrong %s binding without returning private ticket data', async binding => {
    const f = await fixture();
    const created = await orders.syncWaiterOrder(f.payload, f.waiter);
    let actor = f.waiter;
    const payload: WorkspaceSync = { ...f.payload };
    if (binding === 'actor') {
      actor = await createGlobalAdjustmentActor(prisma, 'waiter');
      await prisma.waiterTableAssignment.create({ data: { waiterId: actor.sub, tableId: f.table.id } });
    } else if (binding === 'cash') {
      payload.expectedCashSessionId = randomUUID();
    } else if (binding === 'table') {
      const table = await prisma.diningTable.create({ data: { label: 'Different cached workspace' } });
      await prisma.waiterTableAssignment.create({ data: { waiterId: actor.sub, tableId: table.id } });
      payload.tableId = table.id;
    } else {
      const table = await prisma.diningTable.create({ data: { label: 'Different cached order' } });
      await prisma.waiterTableAssignment.create({ data: { waiterId: actor.sub, tableId: table.id } });
      const other = await orders.create({ type: 'DINE_IN', tableId: table.id, items: f.items }, actor);
      payload.orderId = other.id;
      // Retain the original table: only the explicit order binding is wrong.
    }
    const before = await workspaceSnapshot();
    await expect(orders.syncWaiterOrder(payload, actor)).rejects.toMatchObject({ status: 409 });
    expect(await workspaceSnapshot()).toEqual(before);
    expect(await prisma.waiterOrderSyncReceipt.findUniqueOrThrow({ where: { clientMutationId: payload.clientMutationId } }))
      .toMatchObject({ userId: f.waiter.sub, orderTicketId: created.id });
  });

  it('replays the original accepted intent across a cash change without recreating or rebinding it into C2', async () => {
    const f = await fixture();
    const created = await orders.syncWaiterOrder(f.payload, f.waiter);
    await rollover(f);
    const before = await workspaceSnapshot();
    const replayed = await orders.syncWaiterOrder(f.payload, f.waiter);
    expect(replayed).toMatchObject({ id: created.id, cashSessionId: f.cashSession.id, tableId: f.table.id });
    expect(await workspaceSnapshot()).toEqual(before);
    expect(await prisma.orderTicket.count()).toBe(1);
    expect(await prisma.waiterOrderSyncReceipt.count()).toBe(1);
  });

  it('waits on the cash SHARE lock before writing and rejects when the already-held close commits', async () => {
    const f = await fixture();
    const before = await workspaceSnapshot();
    let releaseClose!: () => void;
    let reportLocked!: (pid: number) => void;
    let reportLockFailure!: (reason: unknown) => void;
    const release = new Promise<void>(resolve => { releaseClose = resolve; });
    const locked = new Promise<number>((resolve, reject) => { reportLocked = resolve; reportLockFailure = reject; });
    function settle<T>(promise: Promise<T>) {
      return promise.then(value => ({ status: 'fulfilled' as const, value }), reason => ({ status: 'rejected' as const, reason }));
    }
    const closing = settle(prisma.$transaction(async tx => {
      const [backend] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      await tx.$queryRaw`SELECT id FROM cash_sessions WHERE id = ${f.cashSession.id} FOR UPDATE`;
      await tx.cashSession.update({ where: { id: f.cashSession.id }, data: { status: 'CLOSED', closedAt: new Date() } });
      reportLocked(backend!.pid);
      await release;
    }, { maxWait: 5_000, timeout: 15_000 }));
    void closing.then(result => { if (result.status === 'rejected') reportLockFailure(result.reason); });

    let syncSettled = false;
    const startSync = () => settle(orders.syncWaiterOrder(f.payload, f.waiter)).finally(() => { syncSettled = true; });
    let syncing: ReturnType<typeof startSync> | undefined;
    try {
      const holderPid = await locked;
      syncing = startSync();
      const deadline = Date.now() + 3_000;
      let blockedQuery: string | undefined;
      // Observe a real wait, not a timing guess or a mocked Prisma transaction.
      while (Date.now() < deadline && !syncSettled) {
        const blocked = await prisma.$queryRaw<Array<{ query: string }>>`
          SELECT query FROM pg_stat_activity
          WHERE datname = current_database() AND ${holderPid} = ANY(pg_blocking_pids(pid))
        `;
        blockedQuery = blocked.find(row => /cash_sessions/i.test(row.query))?.query;
        if (blockedQuery) break;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      expect(blockedQuery).toEqual(expect.stringMatching(/\bFOR\s+SHARE\b/i));
      expect(syncSettled).toBe(false);
      expect(await prisma.orderTicket.count()).toBe(0);
      expect(await prisma.waiterOrderSyncReceipt.count()).toBe(0);
    } finally {
      releaseClose();
      await closing;
      if (syncing) await syncing;
    }
    expect(await closing).toMatchObject({ status: 'fulfilled' });
    expect(await syncing!).toMatchObject({ status: 'rejected', reason: cashChanged });
    expect(await prisma.cashSession.findUniqueOrThrow({ where: { id: f.cashSession.id } })).toMatchObject({ status: 'CLOSED' });
    const after = await workspaceSnapshot();
    // Only the fixture's intentional cash close may differ, never an order/financial write.
    expect({ ...after, operations: { ...after.operations, cashSessions: before.operations.cashSessions } }).toEqual(before);
  }, 20_000);

  it('concurrent fresh workspace intents cannot create two active tickets on the same table', async () => {
    const f = await fixture();
    const before = await adjustmentOperationSnapshot(prisma);
    const results = await Promise.allSettled([f.payload, { ...f.payload, clientMutationId: randomUUID() }]
      .map(payload => orders.syncWaiterOrder(payload, f.waiter)));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
    expect(await prisma.orderTicket.count({ where: { tableId: f.table.id } })).toBe(1);
    expect(await prisma.waiterOrderSyncReceipt.count()).toBe(1);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(before);
  });

  it('a new workspace intent cannot overwrite an existing order it never loaded', async () => {
    const f = await fixture();
    await orders.syncWaiterOrder(f.payload, f.waiter);
    const before = await workspaceSnapshot();
    await expect(orders.syncWaiterOrder({ ...f.payload, clientMutationId: randomUUID(),
      items: [{ ...f.items[0], quantity: 7 }] }, f.waiter)).rejects.toMatchObject({ status: 409,
      response: { code: 'WAITER_TABLE_WORKSPACE_CHANGED' } });
    expect(await workspaceSnapshot()).toEqual(before);
  });

  it('a missing explicit order ID cannot retarget the active ticket of that table', async () => {
    const f = await fixture();
    const order = await orders.syncWaiterOrder(f.payload, f.waiter);
    const before = await workspaceSnapshot();
    await expect(orders.syncWaiterOrder({ ...f.payload, orderId: randomUUID(), expectedRevision: order.revision,
      clientMutationId: randomUUID(), items: [{ ...f.items[0], quantity: 7 }] }, f.waiter))
      .rejects.toMatchObject({ status: 404, response: { code: 'WAITER_ORDER_NOT_FOUND' } });
    expect(await workspaceSnapshot()).toEqual(before);
  });

  it('an explicit workspace cannot silently move its order to another table', async () => {
    const f = await fixture();
    const order = await orders.syncWaiterOrder(f.payload, f.waiter);
    const other = await prisma.diningTable.create({ data: { label: 'Different table' } });
    await prisma.waiterTableAssignment.create({ data: { waiterId: f.waiter.sub, tableId: other.id } });
    const before = await workspaceSnapshot();
    await expect(orders.syncWaiterOrder({ ...f.payload, orderId: order.id, tableId: other.id,
      expectedRevision: order.revision, clientMutationId: randomUUID() }, f.waiter))
      .rejects.toMatchObject({ status: 409, response: { code: 'WAITER_TABLE_WORKSPACE_CHANGED' } });
    expect(await workspaceSnapshot()).toEqual(before);
  });
});
