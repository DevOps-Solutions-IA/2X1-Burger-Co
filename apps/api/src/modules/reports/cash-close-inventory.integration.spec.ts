import { Prisma, ProductKind } from '@prisma/client';
import type { INestApplication } from '@nestjs/common';
import { createTestApp, closeTestApp } from '../../tests/helpers/test-app';
import { createGlobalAdjustmentFixture, useGlobalAdjustmentTestDatabase } from '../../tests/helpers/global-adjustment.fixture';
import type { PrismaService } from '../../prisma/prisma.service';
import { CashRegisterService } from '../cash-register/cash-register.service';
import { SalesService } from '../sales/sales.service';
import { ReportsService } from './reports.service';
import { readClosingInventory } from './cash-close-inventory';

describe('opening book inventory and immutable cash closure (real disposable PostgreSQL)', () => {
  let app: INestApplication;
  let db: PrismaService;
  beforeAll(async () => {
    const expected=useGlobalAdjustmentTestDatabase();
    if(expected!=='pos_global_adjustment_cash_inventory_test') throw new Error('Dedicated test database required');
    ({app,prisma:db}=await createTestApp());
    const [actual]=await db.$queryRaw<Array<{name:string}>>`SELECT current_database() AS name`;
    expect(actual?.name).toBe(expected);
    expect(await db.cashSession.count()).toBe(0);
  });
  afterAll(async()=>closeTestApp(app));
  it('captures opening, actual recipe debits, included bottled drinks, direct natural drinks and immutable closing evidence', async()=>{
    const f=await createGlobalAdjustmentFixture(db);
    await db.cashSession.update({where:{id:f.cashSession.id},data:{status:'CANCELLED'}});
    const unit=(await db.unit.findUniqueOrThrow({where:{code:'unit'}})).id;
    const category=await db.category.create({data:{name:'Gaseosas de prueba',slug:'com-gaseosas-y-refrescos'}});
    const naturalCategory=await db.category.create({data:{name:'Jugos de prueba',slug:'com-jugos-naturales-en-agua-16-oz'}});
    const ing=await Promise.all(['INS-CARNE-HAMB-100G','INS-PAN-HAMB-1U','INS-PAPA-FRANCESA-PORCION'].map((code,i)=>db.ingredient.create({
      data:{code,name:['Carne prueba','Pan prueba','Papas prueba'][i]!,unitId:unit,currentStock:100,costPrice:100}
    })));
    // Codes for automatic burger consumables are retained if a fixture needs them.
    for(const code of ['PALILLOS ','CAJA-HAMB']) await db.ingredient.create({data:{code,name:code,unitId:unit,currentStock:100,costPrice:1}});
    const drink=await db.product.create({data:{code:'BOTTLE-TEST',name:'Gaseosa prueba',categoryId:category.id,unitId:unit,kind:ProductKind.DIRECT_STOCK,currentStock:30,salePrice:1000}});
    const pulp=await db.ingredient.create({data:{code:'PULP-TEST',name:'Pulpa prueba',unitId:unit,currentStock:100}});
    const juice=await db.product.create({data:{code:'JUG-AGU-TEST',name:'Jugo natural prueba',categoryId:naturalCategory.id,unitId:unit,kind:ProductKind.PREPARED,trackStock:false,salePrice:1000,recipes:{create:{items:{create:[{ingredientId:pulp.id,quantity:1}]}}}}});
    const combo=await db.product.create({data:{code:'COMBO-TEST',name:'Combo prueba',categoryId:f.products[0].categoryId,unitId:unit,kind:ProductKind.PREPARED,trackStock:false,requiresBundle:true,salePrice:1000,recipes:{create:{items:{create:ing.map((r,i)=>({ingredientId:r.id,quantity:i===0?2:1}))}}}}});
    await db.productBundleVersion.create({data:{productId:combo.id,version:1,contentHash:'a'.repeat(64),components:{create:[{productId:drink.id,quantity:1}]}}});
    const cash=app.get(CashRegisterService);
    const session=await cash.open({openingAmount:1000},f.actor.sub);
    const opening=await db.reportSnapshot.findUniqueOrThrow({where:{id:'inventory-opening-'+session.id}});
    expect(opening.type).toBe('INVENTORY_OPENING');
    const sales=app.get(SalesService);
    await sales.create({items:[{productId:combo.id,quantity:2,unitPrice:1000},{productId:juice.id,quantity:3,unitPrice:1000}],
      payments:[{paymentMethodId:f.payment.id,amount:5000}]},f.actor.sub,'admin',f.actor.permissions);
    const close=await cash.close({actualAmount:6000},f.actor.sub);
    expect(close.status).toBe('CLOSED');
    const snap=await db.reportSnapshot.findUniqueOrThrow({where:{id:'cash-close-'+session.id}});
    const report=await app.get(ReportsService).getDailyClosure(snap.id,[]);
    const rows=report.closingInventory!;
    expect(rows.main.map(r=>[r.code,r.opening,r.openingBasis,r.consumed,r.closing])).toEqual(expect.arrayContaining([
      ['INS-CARNE-HAMB-100G',100,'opening_snapshot',4,96],
      ['INS-PAN-HAMB-1U',100,'opening_snapshot',2,98],
      ['INS-PAPA-FRANCESA-PORCION',100,'opening_snapshot',2,98],
    ]));
    expect(rows.beverages).toEqual(expect.arrayContaining([expect.objectContaining({code:'BOTTLE-TEST',opening:30,consumed:2,closing:28})]));
    expect(rows.natural).toEqual([expect.objectContaining({code:'JUG-AGU-TEST',quantity:3,directQuantity:3,bundleQuantity:0,total:3000})]);
    expect(report.cash.difference).toBe(0);
    const actual=await readClosingInventory(db,session.id,session.openedAt,close.closedAt!);
    expect(actual).toEqual(rows);
    // A later stock change may not rewrite either the opening or the stored close.
    await db.ingredient.update({where:{id:ing[0]!.id},data:{currentStock:new Prisma.Decimal(777)}});
    expect(await db.reportSnapshot.findUniqueOrThrow({where:{id:opening.id}})).toEqual(opening);
    expect(await db.reportSnapshot.findUniqueOrThrow({where:{id:snap.id}})).toEqual(snap);
    const pdf=await app.get(ReportsService).generateDailyClosurePdf(snap.id,[]);
    expect(pdf.subarray(0,5).toString()).toBe('%PDF-');
  });
});
