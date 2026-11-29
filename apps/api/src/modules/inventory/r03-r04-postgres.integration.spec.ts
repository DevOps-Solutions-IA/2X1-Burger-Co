import type { INestApplication } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { createTestApp, closeTestApp } from '../../tests/helpers/test-app';
import { resetDatabase } from '../../tests/helpers/test-data';
import {
  adjustmentOperationSnapshot,
  createGlobalAdjustmentFixture,
  useGlobalAdjustmentTestDatabase,
} from '../../tests/helpers/global-adjustment.fixture';
import { DomainAvailabilityAdapter } from './product-availability.adapter';
import { OrdersService } from '../orders/orders.service';
import { SalesService } from '../sales/sales.service';

describe('R03–R04 inventory evidence in isolated PostgreSQL', () => {
  let app: INestApplication | undefined;
  let db: PrismaService;
  let sales: SalesService;
  let orders: OrdersService;
  let availability: DomainAvailabilityAdapter;

  beforeAll(async () => {
    const name = useGlobalAdjustmentTestDatabase();
    if (!/^pos_global_adjustment_r03r04_(base|patched|review)_test$/.test(name)) {
      throw new Error('R03–R04 requires its own disposable database');
    }
    const testApp = await createTestApp();
    app = testApp.app;
    db = testApp.prisma;
    const [identity] = await db.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    expect(identity?.name).toBe(name);
    sales = app.get(SalesService);
    orders = app.get(OrdersService);
    availability = app.get(DomainAvailabilityAdapter);
  });
  beforeEach(async () => resetDatabase(db));
  afterAll(async () => closeTestApp(app));

  async function fixture(component: string, nullIngredient = false) {
    const f = await createGlobalAdjustmentFixture(db);
    const drink = f.products[0];
    const ingredient = await db.ingredient.create({ data: {
      code: 'QA-STARCH', name: 'Synthetic ingredient', unitId: drink.unitId,
      currentStock: 10, costPrice: nullIngredient ? null : 17,
    } });
    const combo = await db.product.create({ data: {
      code: 'QA-COMBO', name: 'Synthetic combo', unitId: drink.unitId, categoryId: drink.categoryId,
      kind: 'PREPARED', trackStock: false, requiresBundle: true, salePrice: 20_000,
    } });
    await db.recipe.create({ data: {
      productId: combo.id, yieldQuantity: 1,
      items: { create: { ingredientId: ingredient.id, quantity: 1 } },
    } });
    const version = await db.productBundleVersion.create({ data: {
      productId: combo.id, version: 1, contentHash: 'qa-original-bundle-v1',
      components: { create: { productId: drink.id, quantity: new Prisma.Decimal(component) } },
    } });
    return { ...f, drink, ingredient, combo, version };
  }

  async function snapshot() {
    return {
      operation: await adjustmentOperationSnapshot(db),
      orders: await db.orderTicket.findMany({ orderBy: { id: 'asc' }, include: { items: true } }),
      ingredients: await db.ingredient.findMany({ orderBy: { id: 'asc' } }),
      debits: await db.saleInventoryDebit.findMany({ orderBy: { id: 'asc' } }),
      reversals: await db.saleInventoryReversal.findMany({ orderBy: { id: 'asc' } }),
    };
  }

  it.each([false, true])('uses original movement costs and exact quantities on conversion (null cost=%s)', async (nullCost) => {
    const f = await fixture('0.1', nullCost);
    const sale = await sales.create({
      channel: 'MOSTRADOR', items: [{ productId: f.combo.id, quantity: 0.3, unitPrice: 20_000 }],
      payments: [{ paymentMethodId: f.payment.id, amount: 6_000 }],
    }, f.actor.sub, 'admin', f.actor.permissions);
    const original = await db.saleInventoryDebit.findMany({ where: { saleId: sale.id }, include: { movement: true } });
    expect(original).toHaveLength(2);
    expect(original.find(x => x.productId === f.drink.id)?.quantity.toString()).toBe('0.03');
    expect(original.find(x => x.ingredientId === f.ingredient.id)?.quantity.toString()).toBe('0.3');
    expect((await db.saleItem.findFirstOrThrow({ where: { saleId: sale.id } })).bundleVersionId).toBe(f.version.id);
    await db.product.update({ where: { id: f.drink.id }, data: { costPrice: 9000 } });
    await db.ingredient.update({ where: { id: f.ingredient.id }, data: { costPrice: 99 } });
    const converted = await sales.convertToOrder(sale.id, {
      type: 'COUNTER', reason: 'Validate exact original inventory evidence',
    }, f.actor.sub, f.actor.permissions);
    expect(converted.orderTicket.id).toBeTruthy();
    const after = await db.saleInventoryDebit.findMany({
      where: { saleId: sale.id }, include: { movement: true, reversal: { include: { movement: true } } },
    });
    expect(after).toHaveLength(2);
    for (const debit of after) {
      const reversal = debit.reversal?.movement;
      expect(reversal?.type).toBe('RETURN');
      expect(reversal?.unitCost?.toString() ?? null).toBe(debit.movement.unitCost?.toString() ?? null);
      expect(reversal?.quantity.toString()).toBe(debit.quantity.toString());
    }
    expect((await db.product.findUniqueOrThrow({ where: { id: f.drink.id } })).currentStock.toString()).toBe('20');
    expect((await db.ingredient.findUniqueOrThrow({ where: { id: f.ingredient.id } })).currentStock.toString()).toBe('10');
    expect(await db.saleInventoryReversal.count()).toBe(2);
  });

  it('blocks an unrepresentable component in availability and rolls back a mixed direct sale', async () => {
    const f = await fixture('0.001');
    const line = { productId: f.combo.id, quantity: 0.001, unitPrice: 20_000 };
    const result = await availability.check(line);
    expect(result).toMatchObject({ available: false, reasonCode: 'QUANTITY_INVALID' });
    const before = await snapshot();
    await expect(sales.create({
      channel: 'MOSTRADOR', items: [f.items[1], line],
      payments: [{ paymentMethodId: f.payment.id, amount: 15_020 }],
    }, f.actor.sub, 'admin', f.actor.permissions)).rejects.toMatchObject({ status: 400 });
    expect(await snapshot()).toEqual(before);
  });

  it('shares exact availability and stock consumption with real order checkout', async () => {
    const f = await fixture('0.1');
    const line = { productId: f.combo.id, quantity: 0.3, unitPrice: 20_000 };
    expect(await availability.check(line)).toMatchObject({ available: true, reasonCode: 'AVAILABLE' });
    const order = await orders.create({ type: 'COUNTER', items: [line] }, f.actor);
    const paid = await orders.checkout(order.id, { payments: [{ paymentMethodId: f.payment.id, amount: 6000 }] },
      f.actor.sub, f.actor.permissions);
    const debits = await db.saleInventoryDebit.findMany({ where: { saleId: paid.sale.id } });
    expect(debits.find(x => x.productId === f.drink.id)?.quantity.toString()).toBe('0.03');
    expect((await db.product.findUniqueOrThrow({ where: { id: f.drink.id } })).currentStock.toString()).toBe('19.97');
    expect((await db.saleItem.findFirstOrThrow({ where: { saleId: paid.sale.id } })).bundleVersionId).toBe(f.version.id);
  });

  it('reverts earlier stock writes on a competing stock shortage in a mixed sale', async () => {
    const f = await fixture('0.1');
    await db.product.update({ where: { id: f.drink.id }, data: { currentStock: new Prisma.Decimal('0.02') } });
    const line = { productId: f.combo.id, quantity: 0.3, unitPrice: 20_000 };
    expect(await availability.check(line)).toMatchObject({ available: false, reasonCode: 'BUNDLE_OR_PRODUCT_STOCK_INSUFFICIENT' });
    const before = await snapshot();
    await expect(sales.create({
      channel: 'MOSTRADOR', items: [f.items[1], line],
      payments: [{ paymentMethodId: f.payment.id, amount: 21_000 }],
    }, f.actor.sub, 'admin', f.actor.permissions)).rejects.toMatchObject({ status: 400 });
    expect(await snapshot()).toEqual(before);
  });
});
