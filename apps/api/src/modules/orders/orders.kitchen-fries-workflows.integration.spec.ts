import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ProductKind } from '@prisma/client';
import request from 'supertest';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import * as zod from 'zod';
import type { AuthUser } from '../../common/types/auth-user.type';
import { PrismaService } from '../../prisma/prisma.service';
import {
  adjustmentOperationSnapshot,
  adjustmentOrderSnapshot,
  createGlobalAdjustmentActor,
  createGlobalAdjustmentFixture,
  useGlobalAdjustmentTestDatabase as assertIsolatedWorkflowDatabase,
} from '../../tests/helpers/global-adjustment.fixture';
import { closeTestApp, createTestApp } from '../../tests/helpers/test-app';
import { resetDatabase } from '../../tests/helpers/test-data';
import { captureKitchenServedSnapshot } from './kitchen-preparation-progress';

// The final U+0020 is part of the owner's raw catalog identity. Never trim this fixture.
const RAW_FRIES_CODE = 'porción de papitas ';
const DATABASE_NAME = 'pos_global_adjustment_fries_codes_test';
type Fulfillment = 'COUNTER' | 'TAKEAWAY';
type SavedOrder = { id: string; number: string; revision: number; subtotal: string | number; status: string };
type WireRequest = (url: string, init: { method: string; body: string }) => Promise<unknown>;
type Draft = { order: SavedOrder | null; pendingItems: unknown; busy: boolean };
type VisibleOrder = {
  id: string; revision: number; status: string; type: string; kitchenRoundId?: string | null;
  items: Array<{ productId: string; quantity: number; notes: string | null;
    product: { name: string; code: string } }>;
};

// These are real web functions, transpiled only to cross the API/web TS boundary.
// The HTTP adapter below is real TestApp traffic, not a fake checkout or a second KDS engine.
function loadWeb(name: 'queue' | 'display' | 'money' | 'pos' | 'checkout', wireRequest?: WireRequest): Record<string, unknown> {
  const modules = {
    queue: 'features/kitchen/kitchen-queue.ts', display: 'features/kitchen/kitchen-display.ts',
    money: 'lib/money-format.ts', pos: 'features/pos/pos.helpers.ts',
    checkout: 'features/pos/hooks/usePosCheckoutOrchestrator.ts',
  };
  const file = path.resolve(__dirname, '../../../../web/src', modules[name]);
  // Paths come exclusively from the fixed module map above.
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  const compiled = transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  const localRequire = (dependency: string) => {
    if (dependency === 'zod') return zod;
    if (dependency === './kitchen-queue') return loadWeb('queue');
    if (dependency === '../../lib/money-format') return loadWeb('money');
    if (dependency === '../pos.helpers') return loadWeb('pos');
    if (dependency === '@tanstack/react-query') return { useMutation: (options: unknown) => options };
    if (dependency === '@/lib/api' && wireRequest) return { apiFetch: wireRequest };
    if (dependency === 'sonner') return { toast: { success: jest.fn(), error: jest.fn() } };
    throw new Error('Unexpected dependency in the fixed POS/KDS test module set');
  };
  new Function('require', 'exports', compiled)(localRequire, exports);
  return exports;
}
const ui = loadWeb('queue') as {
  parseCompleteKitchenSnapshot(value: unknown): unknown;
  selectKitchenPreparationOrders(value: unknown): VisibleOrder[];
};
const display = loadWeb('display') as { kitchenOrderBlocks(order: unknown): Array<{ kind: string; text: string }> };
const pos = loadWeb('pos') as { persistPosOrderDraft(options: {
  state: Draft; cart: unknown[]; metadata: object; request: WireRequest;
}): Promise<SavedOrder> };

function requireWorkflowDatabase() {
  if (process.env.NODE_ENV !== 'test' || !process.env.TEST_DATABASE_URL ||
      process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL) {
    throw new Error('Fries workflows require NODE_ENV=test and identical explicit DATABASE_URL/TEST_DATABASE_URL');
  }
  const url = new URL(process.env.TEST_DATABASE_URL);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.port !== '55469' ||
      decodeURIComponent(url.pathname.slice(1)) !== DATABASE_NAME || url.username !== 'ops_test') {
    throw new Error('Fries workflows are restricted to the authorized disposable fries_codes database on port 55469');
  }
  if (assertIsolatedWorkflowDatabase() !== DATABASE_NAME) throw new Error('Disposable database guard mismatch');
  return process.env.TEST_DATABASE_URL;
}

describe('Raw trailing-space fries: POS persistence -> checkout -> PostgreSQL -> KDS read-model', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let databaseUrl: string;
  let verified = false;

  async function verifyDatabase() {
    if (requireWorkflowDatabase() !== databaseUrl) throw new Error('Original workflow database identity changed');
    const [identity] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    if (identity?.name !== DATABASE_NAME) throw new Error('Connected workflow database identity mismatch');
  }
  beforeAll(async () => {
    databaseUrl = requireWorkflowDatabase();
    const context = await createTestApp();
    app = context.app;
    prisma = context.prisma;
    await verifyDatabase();
    verified = true;
  });
  afterAll(async () => closeTestApp(app));
  beforeEach(async () => {
    if (!verified) throw new Error('Workflow database guard has not completed');
    await verifyDatabase();
    await resetDatabase(prisma);
  });

  async function token(actor: AuthUser) {
    return app.get(JwtService).signAsync({ sub: actor.sub, sessionVersion: actor.sessionVersion, type: 'access' });
  }
  async function fixture() {
    // Synthetic prices are fixture inputs, not claims about the owner's current pricing.
    const data = await createGlobalAdjustmentFixture(prisma, [7000, 4000]);
    const additions = await prisma.category.create({ data: { name: 'Adiciones', slug: 'adiciones' } });
    const burgers = await prisma.category.create({ data: { name: 'Hamburguesas', slug: 'hamburguesas' } });
    const drinks = await prisma.category.create({ data: { name: 'Bebidas', slug: 'bebidas' } });
    const friesProduct = await prisma.product.update({ where: { id: data.products[0].id },
      data: { code: RAW_FRIES_CODE, name: RAW_FRIES_CODE, categoryId: additions.id } });
    const drinkProduct = await prisma.product.update({ where: { id: data.products[1].id },
      data: { code: 'PEPSI', name: 'Pepsi de fixture', categoryId: drinks.id } });
    const burgerProduct = await prisma.product.create({ data: {
      code: 'DOBLE CARNE', name: 'DOBLE TODO', kind: ProductKind.DIRECT_STOCK,
      unitId: friesProduct.unitId, categoryId: burgers.id, trackStock: true,
      salePrice: 20000, costPrice: 1000, currentStock: 20,
    } });
    expect(friesProduct.code).toBe(RAW_FRIES_CODE);
    expect(friesProduct.code.endsWith(' ')).toBe(true);
    expect(friesProduct.kind).toBe(ProductKind.DIRECT_STOCK);
    const fries = { ...data.items[0], quantity: 2, notes: 'Sin sal' };
    const drink = { ...data.items[1], notes: 'Sin papas' };
    const burger = { productId: burgerProduct.id, quantity: 1, unitPrice: 20000 };
    return { ...data, friesProduct, drinkProduct, burgerProduct, fries, drink, burger };
  }
  type Fixture = Awaited<ReturnType<typeof fixture>>;

  async function createFromPos(f: Fixture, type: Fulfillment, mixed: boolean) {
    const authorization = await token(f.actor);
    const calls: string[] = [];
    const wireRequest: WireRequest = async (url, init) => {
      calls.push(`${init.method} ${url}`);
      const http = request(app.getHttpServer());
      const operation = init.method === 'POST' ? http.post(url)
        : init.method === 'PATCH' ? http.patch(url) : init.method === 'PUT' ? http.put(url) : null;
      if (!operation) throw new Error('Unexpected POS request method');
      const response = await operation.set('Authorization', `Bearer ${authorization}`).send(JSON.parse(init.body));
      expect(response.status).toBeGreaterThanOrEqual(200);
      expect(response.status).toBeLessThan(300);
      return response.body;
    };
    const lines = mixed ? [f.fries, f.burger, f.drink] : [f.fries];
    const products = [f.friesProduct, f.burgerProduct, f.drinkProduct];
    const cart = lines.map(line => {
      const product = products.find(entry => entry.id === line.productId)!;
      return { productId: product.id, name: product.name, code: product.code, kind: product.kind,
        categoryName: product.id === f.friesProduct.id ? 'Adiciones' : 'Fixture',
        price: Number(product.salePrice), priceInput: String(product.salePrice), stock: Number(product.currentStock),
        quantity: line.quantity, usesCustomPrice: false, notes: 'notes' in line ? line.notes : null };
    });
    const state: Draft = { order: null, pendingItems: null, busy: false };
    const persistOrder = () => pos.persistPosOrderDraft({ state, cart, metadata: { type, notes: '' }, request: wireRequest });
    const order = await persistOrder();
    expect(calls).toEqual(['POST /orders']);
    expect(order.id).toBe(state.order?.id);
    return { order, persistOrder, wireRequest, calls };
  }

  async function queue(actor: AuthUser, preparation = true) {
    const response = await request(app.getHttpServer())
      .get(`/orders/kitchen/queue?view=tv&snapshot=complete&page=1&limit=100${preparation ? '&station=preparation' : ''}`)
      .set('Authorization', `Bearer ${await token(actor)}`);
    expect(response.status).toBe(200);
    expect(response.body.snapshotComplete).toBe(true);
    expect(response.body.total).toBe(response.body.items.length);
    const parsed = ui.parseCompleteKitchenSnapshot(response.body);
    return { raw: response.body, visible: ui.selectKitchenPreparationOrders(parsed) };
  }
  async function serve(id: string, revision: number, actor: AuthUser) {
    const response = await request(app.getHttpServer()).post(`/orders/${id}/kitchen-transition`)
      .set('Authorization', `Bearer ${await token(actor)}`)
      .send({ action: 'MARK_SERVED', expectedRevision: revision });
    expect(response.status).toBe(201);
    return response.body as { id: string; revision: number; status: string };
  }
  async function expectRawCodePreserved(f: Fixture) {
    const product = await prisma.product.findUniqueOrThrow({ where: { id: f.friesProduct.id } });
    expect(product.code).toBe(RAW_FRIES_CODE);
    expect(product.name).toBe(RAW_FRIES_CODE);
  }

  describe.each<Fulfillment>(['COUNTER', 'TAKEAWAY'])('%s', type => {
    it.each([false, true])('POS raw fries, mixed=%s: full ticket -> kitchen projection without money/stock writes', async mixed => {
      const f = await fixture();
      const flow = await createFromPos(f, type, mixed);
      const stored = await adjustmentOrderSnapshot(prisma, flow.order.id);
      expect(stored.kitchenServedSnapshot).toEqual(captureKitchenServedSnapshot([]));
      expect(stored.type).toBe(type);
      const operations = await adjustmentOperationSnapshot(prisma);
      const kitchen = await queue(f.actor);
      expect(kitchen.visible).toHaveLength(1);
      expect(kitchen.visible[0]).toMatchObject({ id: flow.order.id, type });
      const expectedFood = mixed ? [f.fries.productId, f.burger.productId] : [f.fries.productId];
      expect(kitchen.visible[0]!.items.map(item => item.productId).sort()).toEqual(expectedFood.sort());
      const fries = kitchen.visible[0]!.items.find(item => item.productId === f.fries.productId)!;
      expect(fries).toMatchObject({ quantity: 2, notes: 'Sin sal', product: { code: RAW_FRIES_CODE } });
      expect(display.kitchenOrderBlocks(kitchen.visible[0]).map(block => block.text)).toContain(`2 x ${RAW_FRIES_CODE}`);
      const full = await queue(f.actor, false);
      expect(full.raw.items[0].items).toHaveLength(mixed ? 3 : 1);
      expect(await adjustmentOrderSnapshot(prisma, flow.order.id)).toEqual(stored);
      expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
      await expectRawCodePreserved(f);
    });

    it.each([false, true])('POS checkout raw fries, mixed=%s: PAID -> queue -> SERVED preserves post-checkout finance', async mixed => {
      const f = await fixture();
      const flow = await createFromPos(f, type, mixed);
      const { usePosCheckoutOrchestrator } = loadWeb('checkout', flow.wireRequest) as {
        usePosCheckoutOrchestrator(params: Record<string, unknown>): {
          mutationFn(): Promise<{ order: SavedOrder; sale: { id: string; orderTicketId: string } }>;
        };
      };
      const amount = String(flow.order.subtotal);
      const checkout = usePosCheckoutOrchestrator({
        activeOrderId: flow.order.id, orderType: type, deliveryCanCheckout: false,
        persistOrder: flow.persistOrder, orderNotes: '',
        payments: [{ paymentMethodId: f.payment.id, amount, receivedAmount: amount }],
        paymentMethodMap: new Map([[f.payment.id, { code: 'cash' }]]),
        createReceiptData: jest.fn(), onReceiptReady: jest.fn(), resetWorkspace: jest.fn(),
        clearWorkspaceContext: jest.fn(), invalidateOperationalQueries: jest.fn(),
      });
      const paid = await checkout.mutationFn();
      expect(paid.order).toMatchObject({ id: flow.order.id, status: 'PAID' });
      expect(paid.sale.orderTicketId).toBe(flow.order.id);
      expect(flow.calls.at(-1)).toBe(`POST /orders/${flow.order.id}/checkout`);
      expect(flow.calls).not.toContain('POST /sales');
      // Checkout legitimately consumes stock/posts payment. KDS must not repeat those effects.
      const paidOperations = await adjustmentOperationSnapshot(prisma);
      const paidOrder = await adjustmentOrderSnapshot(prisma, flow.order.id);
      const kitchen = await queue(f.actor);
      expect(kitchen.visible).toHaveLength(1);
      expect(kitchen.visible[0]).toMatchObject({ id: flow.order.id, status: 'PAID', type });
      expect(kitchen.visible[0]!.items.find(item => item.productId === f.fries.productId)!.quantity).toBe(2);
      await serve(flow.order.id, paid.order.revision, f.actor);
      expect((await queue(f.actor)).visible).toEqual([]);
      const served = await adjustmentOrderSnapshot(prisma, flow.order.id);
      expect(served.status).toBe('PAID');
      expect(served.servedAt).toBeInstanceOf(Date);
      expect(served.items).toEqual(paidOrder.items);
      expect(served.subtotal).toEqual(paidOrder.subtotal);
      expect(served.paidAt).toEqual(paidOrder.paidAt);
      expect(await prisma.orderTicket.count()).toBe(1);
      expect(await prisma.sale.count()).toBe(1);
      expect(await adjustmentOperationSnapshot(prisma)).toEqual(paidOperations);
      await expectRawCodePreserved(f);
    });
  });

  it('assigned DINE_IN waiter sync: two served raw fries -> one new portion on the same ticket, retry is a no-op', async () => {
    const f = await fixture();
    const waiter = await createGlobalAdjustmentActor(prisma, 'waiter');
    const table = await prisma.diningTable.create({ data: { label: 'Fries workflow assigned table' } });
    await prisma.waiterTableAssignment.create({ data: { waiterId: waiter.sub, tableId: table.id } });
    const authorization = await token(waiter);
    const create = await request(app.getHttpServer()).post('/orders').set('Authorization', `Bearer ${authorization}`)
      .send({ type: 'DINE_IN', tableId: table.id, items: [f.fries, f.drink] });
    expect(create.status).toBe(201);
    const order = create.body as SavedOrder;
    const first = (await queue(f.actor)).visible[0]!;
    expect(first.id).toBe(order.id);
    await serve(order.id, order.revision, waiter);
    const served = await adjustmentOrderSnapshot(prisma, order.id);
    expect(served.kitchenServedSnapshot).toEqual(captureKitchenServedSnapshot([f.fries]));
    expect((await queue(f.actor)).visible).toEqual([]);
    const operations = await adjustmentOperationSnapshot(prisma);
    const payload = { orderId: order.id, tableId: table.id, status: 'OPEN', expectedRevision: served.revision,
      clientMutationId: randomUUID(), items: [{ ...f.fries, quantity: 3 }, f.drink] };
    const sync = await request(app.getHttpServer()).post('/orders/waiter-sync')
      .set('Authorization', `Bearer ${authorization}`).send(payload);
    expect(sync.status).toBe(201);
    expect(sync.body.id).toBe(order.id);
    const next = (await queue(f.actor)).visible[0]!;
    expect(next.items.map(item => [item.productId, item.quantity])).toEqual([[f.fries.productId, 1]]);
    expect(next.kitchenRoundId).not.toBe(first.kitchenRoundId);
    const persisted = await adjustmentOrderSnapshot(prisma, order.id);
    expect(persisted.kitchenServedSnapshot).toEqual(served.kitchenServedSnapshot);
    expect(Number(persisted.items.find(item => item.productId === f.fries.productId)!.quantity)).toBe(3);
    const retry = await request(app.getHttpServer()).post('/orders/waiter-sync')
      .set('Authorization', `Bearer ${authorization}`).send(payload);
    expect(retry.status).toBe(201);
    expect(await adjustmentOrderSnapshot(prisma, order.id)).toEqual(persisted);
    await serve(order.id, sync.body.revision, waiter);
    expect((await queue(f.actor)).visible).toEqual([]);
    expect((await adjustmentOrderSnapshot(prisma, order.id)).kitchenServedSnapshot)
      .toEqual(captureKitchenServedSnapshot([{ ...f.fries, quantity: 3 }]));
    expect(await prisma.orderTicket.count()).toBe(1);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
    await expectRawCodePreserved(f);
  });

  it('DELIVERY discriminator projection only: isolated persisted field, not Maps/pricing/checkout validation', async () => {
    const f = await fixture();
    const flow = await createFromPos(f, 'COUNTER', false);
    // Explicit projection-only fixture. No tariff, payment or provider readiness is fabricated.
    await prisma.orderTicket.update({ where: { id: flow.order.id }, data: { type: 'DELIVERY' } });
    const before = await adjustmentOrderSnapshot(prisma, flow.order.id);
    const operations = await adjustmentOperationSnapshot(prisma);
    const kitchen = await queue(f.actor);
    expect(kitchen.visible).toHaveLength(1);
    expect(kitchen.visible[0]).toMatchObject({ id: flow.order.id, type: 'DELIVERY' });
    expect(kitchen.visible[0]!.items[0]).toMatchObject({ quantity: 2, product: { code: RAW_FRIES_CODE } });
    expect(await adjustmentOrderSnapshot(prisma, flow.order.id)).toEqual(before);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
    await expectRawCodePreserved(f);
  });
});
