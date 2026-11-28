import { hash } from 'bcryptjs';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { closeTestApp, createTestApp } from '../../tests/helpers/test-app';
import { PrismaService } from '../../prisma/prisma.service';
import { DomainAvailabilityAdapter } from './product-availability.adapter';

describe('Papas a la francesa: 1 porción por venta (equivalente a 120 g), no combo',()=>{
  let app:INestApplication|undefined;
  let db:PrismaService;
  let token:string;
  let pay:string;
  const get=(path:string)=>request(app!.getHttpServer()).get(path).set('Authorization','Bearer '+token);
  const post=(path:string,body:object)=>request(app!.getHttpServer()).post(path).set('Authorization','Bearer '+token).send(body);

  beforeAll(async()=>{
    const url=new URL(process.env.DATABASE_URL??'http://invalid');
    if(process.env.POTATO_120G_TEST_CLONE!=='true' ||
      url.protocol!=='postgresql:' || url.hostname!=='127.0.0.1' ||
      url.pathname!=='/inventory_potato_portion_rehearsal_test' || !url.port)
      throw Error('POTATO_TEST_ISOLATED_CLONE_ONLY');
    ({app,prisma:db}=await createTestApp());
    const role=await db.role.findUniqueOrThrow({where:{name:'admin'}});
    await db.user.create({data:{
      email:'potato-120g-test@invalid.local',fullName:'Synthetic Potato Regression',
      passwordHash:await hash('Potato-120g-Synthetic-Test!',10),
      roles:{create:{roleId:role.id}},
    }});
    const auth=await request(app!.getHttpServer()).post('/auth/login')
      .set('X-Forwarded-For','10.52.0.8')
      .send({email:'potato-120g-test@invalid.local',password:'Potato-120g-Synthetic-Test!'});
    expect(auth.status).toBe(201);
    token=auth.body.accessToken as string;
    pay=(await db.paymentMethod.findUniqueOrThrow({where:{code:'cash'}})).id;
  },45000);
  afterAll(async()=>{await closeTestApp(app);},30000);

  it('has exactly one approved individual prepared potato product and one unit-based recipe, not bundle',async()=>{
    const product=await db.product.findUniqueOrThrow({where:{code:'ACO-PORCION-DE-PAPAS-A-LA-FRANCESA-011'}});
    expect(product.kind).toBe('PREPARED');
    expect(product.requiresBundle).toBe(false);
    expect(product.trackStock).toBe(false);
    const recipe=await db.recipe.findUniqueOrThrow({where:{productId:product.id},
      include:{items:{include:{ingredient:{include:{unit:true}}}}}});
    expect(recipe.isActive).toBe(true);
    expect(recipe.yieldQuantity.toNumber()).toBe(1);
    expect(recipe.items).toHaveLength(1);
    expect(recipe.items[0]!.quantity.toNumber()).toBe(1);
    expect(recipe.items[0]!.wastePercent.toNumber()).toBe(0);
    expect(recipe.items[0]!.ingredient.code).toBe('INS-PAPA-FRANCESA-PORCION');
    expect(recipe.items[0]!.ingredient.unit.code).toBe('unit');
    expect(recipe.items[0]!.ingredient.currentStock.toNumber()).toBeGreaterThanOrEqual(0);
    expect(await db.productBundleVersion.count({where:{productId:product.id,isActive:true}})).toBe(0);
    expect(await db.ingredient.count()).toBe(14);
    expect(await db.ingredient.count({where:{code:'INS-PAPAS-GRAMO'}})).toBe(0);
  });
  it('rejects sales at zero stock on the isolated clone',async()=>{
    const product=await db.product.findUniqueOrThrow({
      where:{code:'ACO-PORCION-DE-PAPAS-A-LA-FRANCESA-011'}
    });

    const potato=await db.ingredient.findUniqueOrThrow({
      where:{code:'INS-PAPA-FRANCESA-PORCION'}
    });

    const initial=potato.currentStock.toNumber();

    if(initial>0){
      const adjustment=await post('/inventory/adjustments',{
        ingredientId:potato.id,quantity:-initial,
        reason:'QA zero-stock verification',
        movementType:'ADJUSTMENT',
      });
      expect(adjustment.status).toBe(201);
    }

    try{
      const zero=await db.ingredient.findUniqueOrThrow({where:{id:potato.id}});
      expect(zero.currentStock.toNumber()).toBe(0);

      const available=await app!.get(DomainAvailabilityAdapter)
        .check({productId:product.id,quantity:1});

      expect(available.available).toBe(false);

      const before=await Promise.all([
        db.sale.count(),db.inventoryMovement.count(),db.cashMovement.count()
      ]);

      const invalid=await post('/sales',{
        channel:'MOSTRADOR',
        items:[{productId:product.id,quantity:1}],
        payments:[{paymentMethodId:pay,amount:product.salePrice.toNumber()}],
      });

      expect([400,409]).toContain(invalid.status);

      expect(await Promise.all([
        db.sale.count(),db.inventoryMovement.count(),db.cashMovement.count()
      ])).toEqual(before);

    }finally{
      if(initial>0){
        const restored=await post('/inventory/adjustments',{
          ingredientId:potato.id,quantity:initial,
          reason:'QA restore clone stock',
          movementType:'ADJUSTMENT',
        });
        expect(restored.status).toBe(201);
      }
    }
  });

  it('after synthetic stock count, selling 2 portions consumes exactly 2 units and rollback restores it once',async()=>{
    const product=await db.product.findUniqueOrThrow({where:{code:'ACO-PORCION-DE-PAPAS-A-LA-FRANCESA-011'}});
    const potato=await db.ingredient.findUniqueOrThrow({where:{code:'INS-PAPA-FRANCESA-PORCION'}});
    const initial=potato.currentStock.toNumber();
    const adjustment=await post('/inventory/adjustments',{
      ingredientId:potato.id,quantity:15,reason:'TEST_ONLY_SYNTHETIC_15_POTATO_PORTIONS',
      movementType:'ADJUSTMENT',
    });
    expect(adjustment.status).toBe(201);
    const available=await app!.get(DomainAvailabilityAdapter).check({productId:product.id,quantity:2});
    expect(available.available).toBe(true);
    const sale=await post('/sales',{channel:'MOSTRADOR',
      items:[{productId:product.id,quantity:2}],
      payments:[{paymentMethodId:pay,amount:product.salePrice.toNumber()*2}]});
    expect(sale.status).toBe(201);
    expect((await db.ingredient.findUniqueOrThrow({where:{id:potato.id}})).currentStock.toNumber()).toBe(initial+13);
    const debits=await db.saleInventoryDebit.findMany({where:{saleId:sale.body.id}});
    expect(debits).toHaveLength(1);
    expect(debits[0]!.ingredientId).toBe(potato.id);
    expect(debits[0]!.quantity.toNumber()).toBe(2);
    const reverted=await post('/sales/'+sale.body.id+'/convert-to-order',{
      type:'COUNTER',reason:'Synthetic potato portions inventory rollback',
    });
    expect(reverted.status).toBe(201);
    expect((await db.ingredient.findUniqueOrThrow({where:{id:potato.id}})).currentStock.toNumber()).toBe(initial+15);
    expect(await db.saleInventoryReversal.count({where:{debit:{saleId:sale.body.id}}})).toBe(1);
    const duplicate=await post('/sales/'+sale.body.id+'/convert-to-order',{
      type:'COUNTER',reason:'Do not reverse twice',
    });
    expect([400,409]).toContain(duplicate.status);
    expect((await db.ingredient.findUniqueOrThrow({
      where:{id:potato.id}
    })).currentStock.toNumber()).toBe(initial+15);
    console.log('POTATO_UNIT_PORTION_EXACT_DEBIT_AND_ROLLBACK_PASS');
  },60000);
  it('does not offer archived/direct duplicate potatoes as sellable bundle components',async()=>{
    const all=await get('/products');
    expect(all.status).toBe(200);
    const sellable=await get('/products/sellable');
    expect(sellable.status).toBe(200);
    const prep=sellable.body.filter((p:{code:string})=>
      p.code==='ACO-PORCION-DE-PAPAS-A-LA-FRANCESA-011');
    expect(prep).toHaveLength(1);
    expect(prep[0].kind).toBe('PREPARED');
    expect(all.body.filter((p:{code:string})=>
      p.code==='ACO-PORCION-DE-PAPAS-A-LA-FRANCESA-011')).toHaveLength(1);
    expect(sellable.body.some((p:{code:string})=>p.code.trim().toLowerCase()==='porción de papitas')).toBe(false);
  });
});
