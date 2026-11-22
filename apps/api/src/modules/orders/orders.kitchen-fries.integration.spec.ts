import type { INestApplication } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ProductKind } from '@prisma/client';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import * as zod from 'zod';
import { PrismaService } from '../../prisma/prisma.service';
import {
  adjustmentOperationSnapshot,
  adjustmentOrderSnapshot,
  createGlobalAdjustmentFixture,
  useGlobalAdjustmentTestDatabase as assertIsolatedAdjustmentDatabase,
} from '../../tests/helpers/global-adjustment.fixture';
import { closeTestApp, createTestApp } from '../../tests/helpers/test-app';
import { resetDatabase } from '../../tests/helpers/test-data';
import { OrdersService } from './orders.service';
import { captureKitchenServedSnapshot } from './kitchen-preparation-progress';

// Run the real UI parsing/filtering/display functions on serialized API responses.
// No second eligibility engine: this loader only removes TS syntax for the test.
function loadKitchenUi(name: string): Record<string, unknown> {
  if (!['kitchen-queue', 'kitchen-display'].includes(name)) throw new Error('Unexpected kitchen UI module');
  const file = path.resolve(__dirname, '../../../../web/src/features/kitchen', `${name}.ts`);
  // Only the two fixed, local kitchen module names above are accepted.
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  const compiled = transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  const localRequire = (dependency: string) => {
    if (dependency === './kitchen-queue') return loadKitchenUi('kitchen-queue');
    if (dependency === 'zod') return zod;
    throw new Error('Unexpected kitchen UI dependency');
  };
  new Function('require', 'exports', compiled)(localRequire, exports);
  return exports;
}
type VisibleKitchenOrder = { id: string; items: Array<{ productId: string; quantity: number }> };
const kitchenUi = loadKitchenUi('kitchen-queue') as {
  parseCompleteKitchenSnapshot(payload: unknown): unknown;
  selectKitchenPreparationOrders(payload: unknown): VisibleKitchenOrder[];
};
const kitchenDisplay = loadKitchenUi('kitchen-display') as {
  kitchenOrderBlocks(order: VisibleKitchenOrder | undefined): Array<{ text: string }>;
};
function visibleKitchen(queue: unknown): VisibleKitchenOrder[] {
  return kitchenUi.selectKitchenPreparationOrders(kitchenUi.parseCompleteKitchenSnapshot(JSON.parse(JSON.stringify(queue))));
}

// Exact catalog codes/categories read from inventory_local_kds_clean_test (read-only).
// Fixtures below are created only in the explicitly guarded disposable database.
describe.each([
  { code: 'PAPA FRANCESA', name: 'papa francesa', categorySlug: 'hamburguesas' },
  { code: 'porción de papitas', name: 'porción de papitas', categorySlug: 'adiciones' },
  { code: 'porción de papitas ', name: 'porción de papitas ', categorySlug: 'adiciones' },
  { code: '  PORCION\tDE   PAPITAS\u00a0', name: 'porción de papitas', categorySlug: 'adiciones' },
  { code: 'porcio\u0301n de pa\u0301pitas', name: 'porción de papitas', categorySlug: 'adiciones' },
])('Kitchen DIRECT_STOCK $code in $categorySlug (real isolated PostgreSQL)', (catalogFries) => {
  let app: INestApplication;
  let prisma: PrismaService;
  let orders: OrdersService;
  let databaseName: string;
  let databaseVerified = false;

  async function verifyDatabase() {
    if (assertIsolatedAdjustmentDatabase() !== databaseName) {
      throw new Error('Kitchen fries require the original ephemeral test database.');
    }
    const [database] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    if (database?.name !== databaseName) throw new Error('Ephemeral kitchen fries database identity mismatch.');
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
    const foodCategory = await prisma.category.create({ data: { name: catalogFries.categorySlug, slug: catalogFries.categorySlug } });
    const drinkCategory = await prisma.category.create({ data: { name: 'Bebidas', slug: 'bebidas' } });
    const fries = await prisma.product.update({
      where: { id: data.products[0].id },
      data: { code: catalogFries.code, name: catalogFries.name, categoryId: foodCategory.id },
      include: { category: true },
    });
    const drink = await prisma.product.update({
      where: { id: data.products[1].id }, data: { categoryId: drinkCategory.id },
    });
    expect(fries.kind).toBe(ProductKind.DIRECT_STOCK);
    expect(fries.code).toBe(catalogFries.code);
    expect(fries.category.slug).toBe(catalogFries.categorySlug);
    expect(drink.kind).toBe(ProductKind.DIRECT_STOCK);
    return { ...data, fries: { ...data.items[0], quantity: 2, notes: 'Sin sal' }, drink: data.items[1] };
  }

  async function tv() {
    const queue = await orders.listKitchenQueue({
      view: 'tv', station: 'preparation', snapshot: 'complete', page: 1, limit: 100,
    });
    if (!('snapshotComplete' in queue)) throw new Error('Complete preparation TV snapshot required.');
    expect(queue.snapshotComplete).toBe(true);
    return queue;
  }

  it('projects a fries-only ticket despite DIRECT_STOCK kind, preserving quantity and instructions', async () => {
    const f = await fixture();
    const order = await orders.create({ type: 'COUNTER', items: [f.fries] }, f.actor);
    const line = await prisma.orderTicketItem.findFirstOrThrow({
      where: { orderTicketId: order.id, productId: f.fries.productId },
    });
    // Emulate a persisted upstream modifier snapshot, not an eligibility mock.
    await prisma.orderTicketItem.update({
      where: { id: line.id }, data: { modifiersSnapshot: [{ label: 'Salsa aparte' }] },
    });
    const before = await adjustmentOrderSnapshot(prisma, order.id);
    const operations = await adjustmentOperationSnapshot(prisma);
    const queue = await tv();
    expect(queue.total).toBe(1);
    expect(queue.items).toHaveLength(1);
    expect(queue.items[0]).toMatchObject({ id: order.id, revision: order.revision, servedAt: null });
    expect(queue.items[0]!.items).toHaveLength(1);
    expect(queue.items[0]!.items[0]).toMatchObject({
      id: line.id, productId: f.fries.productId, product: { code: catalogFries.code },
      notes: 'Sin sal', modifiersSnapshot: [{ label: 'Salsa aparte' }],
    });
    expect(Number(queue.items[0]!.items[0]!.quantity)).toBe(2);
    const visible = visibleKitchen(queue);
    expect(visible).toHaveLength(1);
    expect(kitchenDisplay.kitchenOrderBlocks!(visible[0]).map((block: { text: string }) => block.text))
      .toEqual([`2 x ${catalogFries.name}`, 'Salsa aparte', 'Nota de producto: Sin sal']);
    expect(await adjustmentOrderSnapshot(prisma, order.id)).toEqual(before);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
  });

  it('excludes beverages and drink-only tickets from preparation without removing them from the POS ticket', async () => {
    const f = await fixture();
    const mixed = await orders.create({ type: 'COUNTER', items: [f.fries, f.drink] }, f.actor);
    const drinkOnly = await orders.create({ type: 'COUNTER', items: [f.drink] }, f.actor);
    const operations = await adjustmentOperationSnapshot(prisma);
    const queue = await tv();
    expect(queue.total).toBe(1);
    expect(queue.items.map(ticket => ticket.id)).toEqual([mixed.id]);
    expect(queue.items[0]!.items.map(item => item.productId)).toEqual([f.fries.productId]);
    expect(visibleKitchen(queue).map(ticket => ticket.id)).toEqual([mixed.id]);
    const pos = await orders.findOne(mixed.id, f.actor.permissions);
    expect(pos.items.map(item => item.productId).sort()).toEqual([f.fries.productId, f.drink.productId].sort());
    expect((await orders.findOne(drinkOnly.id, f.actor.permissions)).items).toHaveLength(1);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
  });

  it.each(['bebidas', 'aguas'])('preserves legacy PREPARED %s baselines while projecting only incremental fries without replay or blocking', async slug => {
    const f = await fixture();
    const category = await prisma.category.upsert({
      where: { slug }, update: {}, create: { slug, name: slug },
    });
    const beverage = await prisma.product.update({
      where: { id: f.drink.productId },
      data: { kind: ProductKind.PREPARED, categoryId: category.id },
      include: { category: true },
    });
    expect(beverage.kind).toBe(ProductKind.PREPARED);
    expect(beverage.category.slug).toBe(slug);
    const drink = { ...f.drink, notes: 'Sin papas' };
    const mixed = await orders.create({ type: 'COUNTER', items: [f.fries, drink] }, f.actor);
    const drinkOnly = await orders.create({ type: 'COUNTER', items: [drink] }, f.actor);
    const operations = await adjustmentOperationSnapshot(prisma);
    const queue = await tv();
    // Legacy PREPARED drinks must remain in the baseline universe before UI filtering.
    expect(queue.total).toBe(2);
    expect(queue.items.map(ticket => ticket.id).sort()).toEqual([mixed.id, drinkOnly.id].sort());
    const firstRound = queue.items.find(ticket => ticket.id === mixed.id)!;
    expect(firstRound.items.map(item => item.productId).sort()).toEqual([f.fries.productId, drink.productId].sort());
    expect(firstRound.items.find(item => item.productId === drink.productId)!.product.category?.slug).toBe(slug);
    expect(queue.items.find(ticket => ticket.id === drinkOnly.id)!.items.map(item => item.productId)).toEqual([drink.productId]);
    expect(visibleKitchen(queue).map(ticket => ticket.id)).toEqual([mixed.id]);
    expect(visibleKitchen(queue)[0]!.items.map(item => item.productId)).toEqual([f.fries.productId]);
    expect((await orders.findOne(drinkOnly.id, f.actor.permissions)).items).toHaveLength(1);

    await orders.transitionKitchen(mixed.id, { action: 'MARK_SERVED', expectedRevision: mixed.revision }, f.actor);
    const served = await adjustmentOrderSnapshot(prisma, mixed.id);
    // This is the mixed baseline already produced by the original predicate.
    // Dropping its served drink preparation key would cause KITCHEN_SERVED_QUANTITY_PROTECTED.
    expect(served.kitchenServedSnapshot).toEqual(captureKitchenServedSnapshot([f.fries, drink]));
    const saved = await orders.replaceItems(mixed.id, {
      items: [{ ...f.fries, quantity: 3 }, drink], expectedRevision: served.revision,
    }, f.actor);
    const current = await adjustmentOrderSnapshot(prisma, mixed.id);
    expect(current.servedAt).toBeNull();
    expect(current.kitchenServedSnapshot).toEqual(served.kitchenServedSnapshot);
    expect(current.kitchenPendingSince).toBeInstanceOf(Date);
    const next = await tv();
    expect(next.total).toBe(2);
    const nextRound = next.items.find(ticket => ticket.id === mixed.id)!;
    expect(nextRound).toMatchObject({ id: mixed.id, revision: saved.revision, servedAt: null });
    expect(nextRound.preparationBlocked).toBeUndefined();
    expect(nextRound.kitchenRoundId).not.toBe(firstRound.kitchenRoundId);
    expect(nextRound.items).toHaveLength(1);
    expect(nextRound.items[0]).toMatchObject({ productId: f.fries.productId, notes: 'Sin sal' });
    expect(Number(nextRound.items[0]!.quantity)).toBe(1);
    expect(visibleKitchen(next)[0]!.items.map(item => [item.productId, item.quantity])).toEqual([[f.fries.productId, 1]]);
    expect(next.items.find(ticket => ticket.id === drinkOnly.id)!.items.map(item => item.productId)).toEqual([drink.productId]);
    await orders.transitionKitchen(mixed.id, { action: 'MARK_SERVED', expectedRevision: saved.revision }, f.actor);
    expect((await tv()).items.map(ticket => ticket.id)).toEqual([drinkOnly.id]);
    expect((await adjustmentOrderSnapshot(prisma, mixed.id)).kitchenServedSnapshot)
      .toEqual(captureKitchenServedSnapshot([{ ...f.fries, quantity: 3 }, drink]));
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
  });

  it('SERVIDA then adding fries projects only the incremental portion and preserves notes, modifiers and financial state', async () => {
    const f = await fixture();
    const order = await orders.create({ type: 'COUNTER', items: [f.fries, f.drink] }, f.actor);
    const line = await prisma.orderTicketItem.findFirstOrThrow({
      where: { orderTicketId: order.id, productId: f.fries.productId },
    });
    const modifiers = [{ label: 'Salsa aparte' }];
    await prisma.orderTicketItem.update({ where: { id: line.id }, data: { modifiersSnapshot: modifiers } });
    const operations = await adjustmentOperationSnapshot(prisma);
    const firstRound = (await tv()).items[0]!;
    await orders.transitionKitchen(order.id, { action: 'MARK_SERVED', expectedRevision: order.revision }, f.actor);
    const served = await adjustmentOrderSnapshot(prisma, order.id);
    expect(served.status).toBe('SERVED');
    expect(served.servedAt).toBeInstanceOf(Date);
    expect(served.kitchenPendingSince).toBeNull();
    expect((await tv()).items).toHaveLength(0);

    const saved = await orders.replaceItems(order.id, {
      items: [{ ...f.fries, quantity: 3 }, { ...f.drink, quantity: 3 }], expectedRevision: served.revision,
    }, f.actor);
    const queue = await tv();
    expect(queue.total).toBe(1);
    expect(queue.items).toHaveLength(1);
    const nextRound = queue.items[0]!;
    expect(nextRound).toMatchObject({ id: order.id, number: order.number, revision: saved.revision, servedAt: null });
    expect(nextRound.openedAt).toEqual(firstRound.openedAt);
    expect(nextRound.kitchenRoundId).not.toBe(firstRound.kitchenRoundId);
    expect(nextRound.items).toHaveLength(1);
    expect(nextRound.items[0]).toMatchObject({
      productId: f.fries.productId, notes: 'Sin sal', modifiersSnapshot: modifiers,
      product: { code: catalogFries.code },
    });
    expect(Number(nextRound.items[0]!.quantity)).toBe(1);
    expect(visibleKitchen(queue)[0]!.items.map(item => [item.productId, item.quantity])).toEqual([[f.fries.productId, 1]]);
    const pending = await adjustmentOrderSnapshot(prisma, order.id);
    expect(pending.kitchenServedSnapshot).toEqual(served.kitchenServedSnapshot);
    const pos = await orders.findOne(order.id, f.actor.permissions);
    expect(Number(pos.items.find(item => item.productId === f.fries.productId)!.quantity)).toBe(3);
    expect(Number(pos.items.find(item => item.productId === f.drink.productId)!.quantity)).toBe(3);

    await orders.transitionKitchen(order.id, { action: 'MARK_SERVED', expectedRevision: saved.revision }, f.actor);
    expect((await tv()).items).toHaveLength(0);
    expect(await prisma.orderTicket.count()).toBe(1);
    expect(await prisma.auditLog.count({ where: { entityId: order.id, action: 'KITCHEN_TRANSITION' } })).toBe(2);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
  });

  it('does not broaden all adiciones or infer fries from a product name or note', async () => {
    const f = await fixture();
    const category = await prisma.category.upsert({ where: { slug: 'adiciones' },
      update: {}, create: { slug: 'adiciones', name: 'Adiciones' } });
    const unrelated = await prisma.product.update({ where: { id: f.drink.productId },
      data: { code: 'NOT-FRIES-TEST', name: 'Producto con papitas en el nombre', categoryId: category.id } });
    const ticket = await orders.create({ type: 'COUNTER', items: [{ ...f.drink, notes: 'Papas' }] }, f.actor);
    expect(unrelated.kind).toBe(ProductKind.DIRECT_STOCK);
    expect((await tv()).items).toHaveLength(0);
    expect((await orders.findOne(ticket.id, f.actor.permissions)).items).toHaveLength(1);
  });

  it('a fully served pre-fix ticket does not replay an omitted fries line when only one portion is added', async () => {
    const f = await fixture();
    const ticket = await orders.create({ type: 'COUNTER', items: [f.fries, f.drink] }, f.actor);
    await orders.transitionKitchen(ticket.id, { action: 'MARK_SERVED', expectedRevision: ticket.revision }, f.actor);
    const served = await adjustmentOrderSnapshot(prisma, ticket.id);
    // Only adiciones was outside the pre-fix predicate; francesa already had served evidence.
    const preFixBaseline = captureKitchenServedSnapshot(catalogFries.categorySlug === 'adiciones' ? [] : [f.fries]);
    await prisma.orderTicket.update({ where: { id: ticket.id }, data: { kitchenServedSnapshot: preFixBaseline } });
    expect((await tv()).items).toHaveLength(0);
    expect((await adjustmentOrderSnapshot(prisma, ticket.id)).kitchenServedSnapshot).toEqual(preFixBaseline);
    const operations = await adjustmentOperationSnapshot(prisma);
    await orders.replaceItems(ticket.id, { items: [{ ...f.fries, quantity: 3 }, f.drink], expectedRevision: served.revision }, f.actor);
    const queue = await tv();
    expect(queue.items).toHaveLength(1);
    expect(Number(queue.items[0]!.items[0]!.quantity)).toBe(1);
    expect(visibleKitchen(queue)[0]!.items[0]!.quantity).toBe(1);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
  });

  it('does not infer a served fries baseline from the previous quantities of a pending round', async () => {
    const f = await fixture();
    const ticket = await orders.create({ type: 'COUNTER', items: [f.fries, f.drink] }, f.actor);
    const before = await adjustmentOrderSnapshot(prisma, ticket.id);
    expect(before.servedAt).toBeNull();
    expect(before.kitchenServedSnapshot).toEqual(captureKitchenServedSnapshot([]));
    const operations = await adjustmentOperationSnapshot(prisma);
    await orders.replaceItems(ticket.id, { items: [{ ...f.fries, quantity: 3 }, f.drink], expectedRevision: ticket.revision }, f.actor);
    const queue = await tv();
    expect(Number(queue.items[0]!.items[0]!.quantity)).toBe(3);
    expect(visibleKitchen(queue)[0]!.items[0]!.quantity).toBe(3);
    const after = await adjustmentOrderSnapshot(prisma, ticket.id);
    expect(after.kitchenServedSnapshot).toEqual(before.kitchenServedSnapshot);
    expect(after.kitchenPendingSince).toEqual(before.kitchenPendingSince ?? before.openedAt);
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(operations);
  });
});
