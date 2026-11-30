import { OrderTicketType } from '@prisma/client';
import type { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { closeTestApp, createTestApp } from '../../tests/helpers/test-app';
import { resetDatabase } from '../../tests/helpers/test-data';
import { adjustmentOperationSnapshot, createGlobalAdjustmentFixture, useGlobalAdjustmentTestDatabase } from '../../tests/helpers/global-adjustment.fixture';
import { SalesService } from './sales.service';
import { restoreSaleStockFromEvidence } from './sale-stock-evidence';
import { ProductsService } from '../products/products.service';
import { DomainAvailabilityAdapter } from '../inventory/product-availability.adapter';
import { CashReconciliationService } from '../cash-register/cash-reconciliation.service';

describe('R07 recovered historical financial scenarios (isolated PostgreSQL)',()=>{
 let app:INestApplication;
 let prisma:PrismaService;
 let sales:SalesService;
 beforeAll(async()=>{
  const name=useGlobalAdjustmentTestDatabase();
  if(name!=='pos_global_adjustment_r07_combined_test') throw new Error('Dedicated QA database required');
  const testApp=await createTestApp();
  app=testApp.app;prisma=testApp.prisma;sales=app.get(SalesService);
  const [identity]=await prisma.$queryRaw<Array<{name:string}>>`SELECT current_database() AS name`;
  expect(identity?.name).toBe(name);
 });
 beforeEach(async()=>resetDatabase(prisma));
 afterAll(async()=>closeTestApp(app));
  it('links the exact decimal stock debit to the sale and restores it once after a recipe edit', async () => {
    const f = await createGlobalAdjustmentFixture(prisma);
    const product = f.products[0];
    await prisma.product.update({ where: { id: product.id }, data: { kind: 'PREPARED', trackStock: false } });
    const meat = await prisma.ingredient.create({ data: {
      code: 'SALE-MEAT', name: 'Fixture meat', unitId: product.unitId, currentStock: '10.001',
    } });
    await prisma.recipe.create({ data: {
      productId: product.id, yieldQuantity: 2, items: { create: { ingredientId: meat.id, quantity: '0.005' } },
    } });

    const sale = await sales.create({
      channel: 'MOSTRADOR', items: [f.items[0]!],
      payments: [{ paymentMethodId: f.payment.id, amount: 20_000 }],
    }, f.actor.sub, 'admin', f.actor.permissions);
    const debit = await prisma.inventoryMovement.findFirstOrThrow({
      where: { referenceType: 'sale', referenceId: sale.id, ingredientId: meat.id },
    });
    expect(debit.quantity.toString()).toBe('-0.003');
    expect(debit.balanceAfter?.toString()).toBe('9.998');
    await prisma.recipeItem.updateMany({ where: { ingredientId: meat.id }, data: { quantity: 4 } });
    const results = await Promise.allSettled([1, 2].map(() => prisma.$transaction(tx =>
      restoreSaleStockFromEvidence(tx, sale.id, f.actor.sub, 'sale_conversion'))));
    expect(results).toEqual(expect.arrayContaining([
      {status:'fulfilled',value:{replayed:false,restored:1}},
      {status:'fulfilled',value:{replayed:true,restored:0}},
    ]));
    expect(await prisma.saleInventoryReversal.count({where:{debit:{saleId:sale.id}}})).toBe(1);
    expect((await prisma.ingredient.findUniqueOrThrow({ where: { id: meat.id } })).currentStock.toString()).toBe('10.001');
    expect(await prisma.inventoryMovement.count({ where: { referenceId: sale.id, type: 'RETURN' } })).toBe(1);
  });

  it('keeps prepared products visible in administration and prevents invalid checkout', async () => {
    const f = await createGlobalAdjustmentFixture(prisma);
    const product = f.products[0];
    const products = app.get(ProductsService);
    await prisma.product.update({ where: { id: product.id }, data: { kind: 'PREPARED', trackStock: false } });
    const availability=app.get(DomainAvailabilityAdapter);
    const command={channel:'MOSTRADOR' as const,items:[f.items[0]!],payments:[{paymentMethodId:f.payment.id,amount:20_000}]};
    expect((await availability.check({productId:product.id,quantity:1})).available).toBe(false);
    const before=await adjustmentOperationSnapshot(prisma);
    await expect(sales.create(command,f.actor.sub,'admin',f.actor.permissions)).rejects.toBeDefined();
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(before);
    expect((await products.findOne(product.id)).id).toBe(product.id);
    const ingredient = await prisma.ingredient.create({ data: {
      code: 'READY-RECIPE', name: 'Recipe ingredient', unitId: product.unitId, currentStock:10,
    } });
    await prisma.recipe.create({ data: {
      productId: product.id, items: { create: { ingredientId: ingredient.id, quantity: 1 } },
    } });
    expect((await availability.check({productId:product.id,quantity:1})).available).toBe(true);
    await prisma.ingredient.update({ where: { id: ingredient.id }, data: { isActive: false } });
    expect((await availability.check({productId:product.id,quantity:1})).available).toBe(false);
    const inactive=await adjustmentOperationSnapshot(prisma);
    await expect(sales.create(command,f.actor.sub,'admin',f.actor.permissions)).rejects.toBeDefined();
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(inactive);
  });

  it('reconciles manual outflow and allocates the delivery cent once across split methods', async () => {
    const f = await createGlobalAdjustmentFixture(prisma, [0.50, 0.50]);
    const nequi = await prisma.paymentMethod.create({ data: { name: 'Fixture noncash', code: 'nequi' } });
    const sale = await sales.create({
      channel: 'MOSTRADOR', items: f.items,
      payments: [{ paymentMethodId: f.payment.id, amount: 0.50 }, { paymentMethodId: nequi.id, amount: 0.50 }],
    }, f.actor.sub);
    await prisma.sale.update({ where: { id: sale.id }, data: { channel: 'DOMICILIO', deliveryFee: '0.01' } });
    await prisma.cashMovement.create({ data: {
      cashSessionId: f.cashSession.id, type: 'OTHER_EXPENSE', amount: '5.01', paymentMethodId: f.payment.id,
    } });
    const service = app.get(CashReconciliationService);
    const period = await service.buildForPeriod(new Date(0), new Date(Date.now() + 60_000));
    const session = await service.buildForSession(f.cashSession.id);
    for (const result of [period, session]) {
      expect(result.totalExpenses).toBe(5.01);
      expect(result.delivery.totalFee).toBe(0.01);
      expect(result.delivery.feeByMethod).toMatchObject({ cash: 0.01, nequi: 0 });
    }
    expect(period.openingCash).toBe(0);
  });

  it('rejects a new conversion of an inactive product with no financial or inventory changes', async () => {
    const f=await createGlobalAdjustmentFixture(prisma);
    const sale=await sales.create({channel:'MOSTRADOR',items:[f.items[0]!],payments:[{paymentMethodId:f.payment.id,amount:20_000}]},f.actor.sub,'admin',f.actor.permissions);
    await prisma.product.update({where:{id:f.products[0].id},data:{isActive:false}});
    const before=await adjustmentOperationSnapshot(prisma);
    const orders=await prisma.orderTicket.count();
    const reversals=await prisma.saleInventoryReversal.count();
    await expect(sales.convertToOrder(sale.id,{type:OrderTicketType.COUNTER,reason:'QA inactive product'},f.actor.sub)).rejects.toMatchObject({status:400});
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(before);
    expect(await prisma.orderTicket.count()).toBe(orders);
    expect(await prisma.saleInventoryReversal.count()).toBe(reversals);
  });

  it('requires immutable debit evidence before converting an old paid sale', async () => {
    const f=await createGlobalAdjustmentFixture(prisma);
    const sale=await sales.create({channel:'MOSTRADOR',items:[f.items[0]!],payments:[{paymentMethodId:f.payment.id,amount:20_000}]},f.actor.sub,'admin',f.actor.permissions);
    // Only this disposable fixture models a pre-ledger historical sale.
    await prisma.saleInventoryDebit.deleteMany({where:{saleId:sale.id}});
    const before=await adjustmentOperationSnapshot(prisma);
    const orders=await prisma.orderTicket.count();
    await expect(sales.convertToOrder(sale.id,{type:OrderTicketType.COUNTER,reason:'QA legacy sale'},f.actor.sub)).rejects.toMatchObject({status:409});
    expect(await adjustmentOperationSnapshot(prisma)).toEqual(before);
    expect(await prisma.orderTicket.count()).toBe(orders);
    expect(await prisma.saleInventoryReversal.count()).toBe(0);
  });

});
