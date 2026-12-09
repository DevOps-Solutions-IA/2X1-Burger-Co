/**
 * Phase 3 end-to-end acceptance on an isolated CLONE of the approved development catalog.
 * Never run on live development, main, production, or any non-_test database.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { hash } from 'bcryptjs';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { closeTestApp, createTestApp } from '../../tests/helpers/test-app';
import { PrismaService } from '../../prisma/prisma.service';
import { DomainAvailabilityAdapter } from './product-availability.adapter';

type Row = {
  sku:string;name:string;category:string;priceCop:number;
  active:boolean;kind:string;trackStock:boolean;requiresBundle:boolean;
};
const file=resolve(__dirname,
  '../../../../../docs/catalogo/catalogo-3301-aprobado-20261128.json');
const manifest=JSON.parse(readFileSync(file,'utf8')) as {
  products:Row[];
  ingredients:Array<{code:string;name:string;unit:string;active:boolean}>;
  recipes:Array<{productSku:string;active:boolean;yieldQuantity:number;
    items:Array<{ingredientCode:string;quantity:number;wastePercent:number}>|null}>;
};
const normalized=(v:string)=>v.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase().replace(/\s+/g,' ');

describe('Fase 3: POS caja cocina e inventario con 96 SKU comerciales',()=>{
  let app:INestApplication|undefined;
  let db:PrismaService;
  let token:string;
  let paymentId:string;
  const get=(path:string)=>request(app!.getHttpServer()).get(path).set('Authorization','Bearer '+token);
  const post=(path:string,body:object)=>request(app!.getHttpServer()).post(path).set('Authorization','Bearer '+token).send(body);

  beforeAll(async()=>{
    const url=new URL(process.env.DATABASE_URL??'http://invalid');
    if(process.env.PHASE3_APPROVED_CATALOG_REHEARSAL!=='true' ||
       url.hostname!=='127.0.0.1' || url.protocol!=='postgresql:' ||
       url.pathname!=='/inventory_approved_operations_phase3_test' ||
       !url.port || url.searchParams.has('host')) throw Error('PHASE3_CLONE_ONLY');
    ({app,prisma:db}=await createTestApp());
    const role=await db.role.findUniqueOrThrow({where:{name:'admin'}});
    await db.user.create({data:{
      email:'phase3-approved-operations@invalid.local',
      fullName:'Synthetic Phase 3 Operator',
      passwordHash:await hash('Phase3-Synthetic-Only-2026!',10),
      roles:{create:{roleId:role.id}},
    }});
    const auth=await request(app!.getHttpServer()).post('/auth/login')
      .set('X-Forwarded-For','10.36.0.1')
      .send({email:'phase3-approved-operations@invalid.local',
        password:'Phase3-Synthetic-Only-2026!'});
    expect(auth.status).toBe(201);
    token=auth.body.accessToken as string;
    expect(token).toBeTruthy();
    paymentId=(await db.paymentMethod.findUniqueOrThrow({where:{code:'cash'}})).id;
    expect(await db.cashSession.count({where:{status:'OPEN'}})).toBe(1);
  },45000);

  afterAll(async()=>{await closeTestApp(app);},30000);

  it('matches the owner-approved 3301 catalog and recipes',async()=>{
    const actual=await db.product.findMany({include:{category:true}});
    expect(actual).toHaveLength(109);
    expect(manifest.products).toHaveLength(109);

    const byCode=new Map(actual.map(x=>[x.code,x]));
    expect(byCode.size).toBe(109);

    for(const row of manifest.products){
      const product=byCode.get(row.sku);
      expect(product).toBeDefined();
      expect(product?.name).toBe(row.name);
      expect(product?.salePrice.toNumber()).toBe(Number(row.priceCop));
      expect(product?.category.name).toBe(row.category);
      expect(product?.kind).toBe(row.kind);
      expect(product?.isActive).toBe(row.active);
      expect(product?.trackStock).toBe(row.trackStock);
      expect(product?.requiresBundle).toBe(row.requiresBundle);
    }

    const active=await get('/products/sellable');
    expect(active.status).toBe(200);
    expect(active.body.map((x:{code:string})=>x.code).sort()).toEqual(
      manifest.products.filter(x=>x.active).map(x=>x.sku).sort());

    const all=await get('/products');
    expect(all.status).toBe(200);
    expect(all.body.map((x:{code:string})=>x.code).sort()).toEqual(
      manifest.products.map(x=>x.sku).sort());

    const ingredients=await db.ingredient.findMany({include:{unit:true}});
    expect(ingredients).toHaveLength(14);

    for(const expected of manifest.ingredients){
      const ingredient=ingredients.find(x=>x.code===expected.code);
      expect(ingredient).toBeDefined();
      expect(ingredient?.name).toBe(expected.name);
      expect(ingredient?.unit.code).toBe(expected.unit);
      expect(ingredient?.isActive).toBe(expected.active);
    }

    const recipes=await db.recipe.findMany({
      include:{product:true,items:{include:{ingredient:true}}}
    });

    // Match the owner-approved manifest exactly: no missing, extra or duplicate recipe SKU.
    const approvedRecipes = manifest.recipes.map(row => row.productSku).sort();
    expect(new Set(approvedRecipes).size).toBe(approvedRecipes.length);
    expect(recipes.map(row => row.product.code).sort()).toEqual(approvedRecipes);

    for(const expected of manifest.recipes){
      const recipe=recipes.find(x=>x.product.code===expected.productSku);
      expect(recipe).toBeDefined();
      expect(recipe?.isActive).toBe(expected.active);
      expect(recipe?.yieldQuantity.toNumber()).toBe(Number(expected.yieldQuantity));

      expect(recipe?.items.map(x=>({
        ingredientCode:x.ingredient.code,
        quantity:x.quantity.toNumber(),
        wastePercent:x.wastePercent.toNumber(),
      })).sort((a,b)=>a.ingredientCode.localeCompare(b.ingredientCode)))
      .toEqual((expected.items??[]).map(x=>({
        ingredientCode:x.ingredientCode,
        quantity:Number(x.quantity),
        wastePercent:Number(x.wastePercent),
      })).sort((a,b)=>a.ingredientCode.localeCompare(b.ingredientCode)));
    }

    const approvedActive=manifest.products.filter(x=>x.active);
    expect(approvedActive).toHaveLength(72);
    expect(new Set(approvedActive.map(x=>x.sku)).size).toBe(72);

    const expectedNames=approvedActive.map(x=>({
      code:x.sku,name:normalized(x.name)
    })).sort((a,b)=>a.code.localeCompare(b.code));

    const actualNames=actual.filter(x=>x.isActive).map(x=>({
      code:x.code,name:normalized(x.name)
    })).sort((a,b)=>a.code.localeCompare(b.code));

    expect(actualNames).toEqual(expectedNames);
  },30000);

  it('POS debit on Coca-Cola 400 ml, receipt and exactly-once recovery preserve commercial price',async()=>{
    const code='COC-COCA-COLA-ORIGINAL-400-ML-012';
    const item=await db.product.findUniqueOrThrow({where:{code}});
    expect(item.salePrice.toNumber()).toBe(5000);
    const stock=item.currentStock.toNumber();
    expect(stock).toBeGreaterThan(0);
    const sale=await post('/sales',{
      channel:'MOSTRADOR',items:[{productId:item.id,quantity:1}],
      payments:[{paymentMethodId:paymentId,amount:5000}],
    });
    expect(sale.status).toBe(201);
    expect((await db.product.findUniqueOrThrow({where:{code}})).currentStock.toNumber()).toBe(stock-1);
    const movements=await db.saleInventoryDebit.findMany({where:{saleId:sale.body.id}});
    expect(movements).toHaveLength(1);
    const pdf=await get('/sales/'+sale.body.id+'/receipt-pdf');
    expect(pdf.status).toBe(200);
    expect(Buffer.from(pdf.body).subarray(0,4).toString()).toBe('%PDF');
    const restored=await post('/sales/'+sale.body.id+'/convert-to-order',{
      type:'COUNTER',reason:'Synthetic Phase3 controlled recovery in isolated clone',
    });
    expect(restored.status).toBe(201);
    expect((await db.product.findUniqueOrThrow({where:{code}})).currentStock.toNumber()).toBe(stock);
    expect(await db.saleInventoryReversal.count({where:{debit:{saleId:sale.body.id}}})).toBe(1);
    const repeated=await post('/sales/'+sale.body.id+'/convert-to-order',{
      type:'COUNTER',reason:'Synthetic duplicate recovery must fail',
    });
    expect([400,409]).toContain(repeated.status);
    console.log('PHASE3_COMMERCIAL_POS_RECEIPT_RECOVERY_PASS');
  },45000);

  it('blocks a synthetic prepared product without recipe',async()=>{
    const reference=await db.product.findUniqueOrThrow({
      where:{code:'HMB-HAMBURGUESA-SENCILLA-001'}
    });

    const item=await db.product.create({data:{
      code:'QA-SYNTHETIC-NO-RECIPE',
      name:'QA Synthetic missing recipe',
      categoryId:reference.categoryId,
      unitId:reference.unitId,
      kind:'PREPARED',
      salePrice:15000,
      isActive:true,
      trackStock:false,
      requiresBundle:false,
    }});

    try{
      expect(await db.recipe.findUnique({where:{productId:item.id}})).toBeNull();

      const available=await app!.get(DomainAvailabilityAdapter)
        .check({productId:item.id,quantity:1});

      expect(available.available).toBe(false);
      expect(available.reasonCode).toBe('RECIPE_UNAVAILABLE');

      const before=await Promise.all([
        db.sale.count(),db.inventoryMovement.count(),db.cashMovement.count()
      ]);

      const denied=await post('/sales',{
        channel:'MOSTRADOR',
        items:[{productId:item.id,quantity:1}],
        payments:[{paymentMethodId:paymentId,amount:15000}],
      });

      expect([400,409]).toContain(denied.status);

      expect(await Promise.all([
        db.sale.count(),db.inventoryMovement.count(),db.cashMovement.count()
      ])).toEqual(before);

    }finally{
      await db.product.delete({where:{id:item.id}});
    }
  },30000);

  it('Sencilla consumes exactly five ingredients and conditional packaging',async()=>{
    const item=await db.product.findUniqueOrThrow({
      where:{code:'HMB-HAMBURGUESA-SENCILLA-001'}
    });

    expect(item.salePrice.toNumber()).toBe(15000);
    expect(item.isActive).toBe(true);

    const recipe=await db.recipe.findUniqueOrThrow({
      where:{productId:item.id},include:{items:{include:{ingredient:true}}}
    });

    expect(recipe.isActive).toBe(true);
    expect(recipe.yieldQuantity.toNumber()).toBe(1);

    const codes=[
      'INS-PAN-HAMB-1U',
      'INS-CARNE-HAMB-100G',
      'INS-CENTURION-CHEDDAR-2270G-160U',
      'INS-TOCINETA-AHUMADA-40U',
      'PALILLOS ',
    ];

    expect(recipe.items.map(x=>x.ingredient.code).sort()).toEqual([...codes].sort());

    expect(recipe.items.every(x=>
      x.quantity.toNumber()===1 &&
      x.wastePercent.toNumber()===0
    )).toBe(true);

    const supplies=await db.ingredient.findMany({
      where:{code:{in:[...codes,'CAJA-HAMB']}}
    });

    expect(supplies).toHaveLength(6);

    for(const supply of supplies){
      if(supply.currentStock.toNumber()<5){
        const adjustment=await post('/inventory/adjustments',{
          ingredientId:supply.id,quantity:10,
          reason:'QA synthetic stock',
          movementType:'ADJUSTMENT',
        });
        expect(adjustment.status).toBe(201);
      }
    }

    const setSupplyStock=async(code:string,target:number)=>{
      const current=await db.ingredient.findUniqueOrThrow({where:{code}});
      const difference=target-current.currentStock.toNumber();
      if(difference!==0){
        const adjustment=await post('/inventory/adjustments',{
          ingredientId:current.id,
          quantity:difference,
          reason:'QA exact consumable threshold on disposable clone',
          movementType:'ADJUSTMENT',
        });
        expect(adjustment.status).toBe(201);
      }
      const updated=await db.ingredient.findUniqueOrThrow({where:{code}});
      expect(updated.currentStock.toNumber()).toBe(target);
    };

    try{
      const availability=app!.get(DomainAvailabilityAdapter);

      await setSupplyStock('PALILLOS ',1);
      await setSupplyStock('CAJA-HAMB',0);

      expect((await availability.check({
        productId:item.id,quantity:1,channel:'MOSTRADOR'
      })).available).toBe(true);

      expect((await availability.check({
        productId:item.id,quantity:1,channel:'PARA_LLEVAR'
      })).available).toBe(false);

      const beforeDenied=await Promise.all([
        db.sale.count(),
        db.inventoryMovement.count(),
        db.cashMovement.count(),
      ]);

      const denied=await post('/sales',{
        channel:'PARA_LLEVAR',
        items:[{productId:item.id,quantity:1}],
        payments:[{paymentMethodId:paymentId,amount:15000}],
      });

      expect([400,409]).toContain(denied.status);

      expect(await Promise.all([
        db.sale.count(),
        db.inventoryMovement.count(),
        db.cashMovement.count(),
      ])).toEqual(beforeDenied);

      await setSupplyStock('CAJA-HAMB',1);

      expect((await availability.check({
        productId:item.id,quantity:1,channel:'PARA_LLEVAR'
      })).available).toBe(true);

      expect((await availability.check({
        productId:item.id,quantity:2,channel:'MOSTRADOR'
      })).available).toBe(false);

      for(const channel of ['MOSTRADOR','PARA_LLEVAR']){
        const balances=await db.ingredient.findMany({
          where:{id:{in:supplies.map(x=>x.id)}}
        });

        const sale=await post('/sales',{
          channel,items:[{productId:item.id,quantity:1}],
          payments:[{paymentMethodId:paymentId,amount:15000}],
        });

        expect(sale.status).toBe(201);

        const debits=await db.saleInventoryDebit.findMany({
          where:{saleId:sale.body.id}
        });

        expect(debits.length).toBe(channel==='PARA_LLEVAR'?6:5);

        for(const balance of balances){
          const expected=balance.code==='CAJA-HAMB'&&channel==='MOSTRADOR'?0:1;

          const deducted=debits.filter(x=>x.ingredientId===balance.id)
            .reduce((sum,x)=>sum+x.quantity.toNumber(),0);

          expect({code:balance.code,deducted}).toEqual({
            code:balance.code,deducted:expected
          });

          const current=await db.ingredient.findUniqueOrThrow({
            where:{id:balance.id}
          });

          expect(current.currentStock.toNumber()).toBe(
            balance.currentStock.toNumber()-expected);
        }

        const reversal=await post('/sales/'+sale.body.id+'/convert-to-order',{
          type:'COUNTER',reason:'QA exact Sencilla reversal',
        });

        expect(reversal.status).toBe(201);
        expect(await db.saleInventoryReversal.count({
          where:{debit:{saleId:sale.body.id}}
        })).toBe(debits.length);

        const replay=await post('/sales/'+sale.body.id+'/convert-to-order',{
          type:'COUNTER',reason:'QA duplicate reversal',
        });

        expect([400,409]).toContain(replay.status);

        for(const balance of balances){
          const current=await db.ingredient.findUniqueOrThrow({
            where:{id:balance.id}
          });
          expect(current.currentStock.toNumber()).toBe(
            balance.currentStock.toNumber());
        }
      }
    }finally{
      for(const supply of supplies){
        await setSupplyStock(
          supply.code,supply.currentStock.toNumber()
        );
      }
    }
  },60000);

  it('traces synthetic stock adjustment to real 2x1 recipe, kitchen, checkout and idempotent reversal',async()=>{
    const burger=await db.product.findUniqueOrThrow({where:{code:'HMB-HAMBURGUESA-2X1-003'}});
    const recipe=await db.recipe.findUniqueOrThrow({where:{productId:burger.id},include:{items:{include:{ingredient:true}}}});
    expect(recipe.items).toHaveLength(5);
    const pick=await db.ingredient.findUniqueOrThrow({
      where:{code:'PALILLOS '}
    });

    const wrap=await db.ingredient.findUniqueOrThrow({
      where:{code:'CAJA-HAMB'}
    });

    const resources=new Map(
      recipe.items.map(x=>[x.ingredientId,x.ingredient] as const)
    );

    resources.set(pick.id,pick);

    const previous=new Map(
      [...resources.values()].map(x=>[
        x.id,x.currentStock.toNumber()
      ])
    );

    for(const ingredient of resources.values()){
      const adjustment=await post('/inventory/adjustments',{
        ingredientId:ingredient.id,
        quantity:10,
        reason:'Independent synthetic 2x1 replenishment',
        movementType:'ADJUSTMENT',
      });

      expect(adjustment.status).toBe(201);
    }
    const availability=await app!.get(DomainAvailabilityAdapter)
      .check({productId:burger.id,quantity:1,channel:'MOSTRADOR'});

    expect(availability).toEqual(
      expect.objectContaining({available:true})
    );
    const order=await post('/orders',{
      type:'COUNTER',customerName:'Synthetic Phase3 KDS',
      items:[{productId:burger.id,quantity:1}],
    });
    expect(order.status).toBe(201);
    const queue=await get('/orders/kitchen/queue?view=tv&snapshot=complete&page=1&limit=100');
    expect(queue.status).toBe(200);
    expect(queue.body.items.some((x:{id:string})=>x.id===order.body.id)).toBe(true);
    const started=await post('/orders/'+order.body.id+'/kitchen-transition',{
      action:'START_PREPARATION',expectedRevision:order.body.revision,
    });
    expect(started.status).toBe(201);
    const ready=await post('/orders/'+order.body.id+'/kitchen-transition',{
      action:'MARK_READY',expectedRevision:started.body.revision,
    });
    expect(ready.status).toBe(201);
    const charged=await post('/orders/'+order.body.id+'/checkout',{
      expectedRevision:ready.body.revision,
      payments:[{paymentMethodId:paymentId,amount:burger.salePrice.toNumber()}],
    });
    expect(charged.status).toBe(201);
    const sale=await db.sale.findFirstOrThrow({where:{orderTicketId:order.body.id}});
    const debits=await db.saleInventoryDebit.findMany({where:{saleId:sale.id}});
    expect(debits.length).toBeGreaterThanOrEqual(4);

    expect(debits.filter(x=>x.ingredientId===pick.id)
      .reduce((sum,x)=>sum+x.quantity.toNumber(),0)).toBe(2);

    expect(debits.filter(x=>x.ingredientId===wrap.id)).toHaveLength(0);

    const picksAfterSale=await db.ingredient.findUniqueOrThrow({
      where:{id:pick.id}
    });

    expect(picksAfterSale.currentStock.toNumber()).toBe(
      previous.get(pick.id)!+10-2
    );
    const reopened=await post('/orders/'+order.body.id+'/reopen',{
      expectedSaleId:sale.id,reason:'Synthetic Phase3 stock reversal',
    });
    expect(reopened.status).toBe(201);
    expect(await db.saleInventoryReversal.count({where:{debit:{saleId:sale.id}}})).toBe(debits.length);
    for(const ingredient of resources.values()){
      const remaining=await db.ingredient.findUniqueOrThrow({
        where:{id:ingredient.id}
      });

      expect(remaining.currentStock.toNumber()).toBe(
        previous.get(ingredient.id)!+10
      );
    }
    const duplicate=await post('/orders/'+order.body.id+'/reopen',{
      expectedSaleId:sale.id,reason:'Synthetic replay',
    });
    expect([400,409]).toContain(duplicate.status);

    for(const ingredient of resources.values()){
      const remaining=await db.ingredient.findUniqueOrThrow({
        where:{id:ingredient.id}
      });

      expect(remaining.currentStock.toNumber()).toBe(
        previous.get(ingredient.id)!+10
      );
    }

    console.log('PHASE3_COMMERCIAL_2X1_KDS_CHECKOUT_ROLLBACK_PASS');
  },60000);

  it('serves reports and inventory using the approved commercial inventory context',async()=>{
    const paths=['/reports/daily','/reports/operational','/inventory/stock','/inventory/reorder-suggestions'];
    for(const path of paths){
      const response=await get(path);
      expect(response.status).toBe(200);
    }
    expect(await db.product.count({where:{isActive:true}})).toBe(72);
    expect(await db.ingredient.count()).toBe(14);
    const activeRows=await db.product.findMany({
      where:{isActive:true},select:{code:true,name:true}
    });

    expect(activeRows).toHaveLength(72);
    expect(new Set(activeRows.map(x=>x.code)).size).toBe(72);

    expect(activeRows.map(x=>({
      code:x.code,name:normalized(x.name)
    })).sort((a,b)=>a.code.localeCompare(b.code))).toEqual(
      manifest.products.filter(x=>x.active).map(x=>({
        code:x.sku,name:normalized(x.name)
      })).sort((a,b)=>a.code.localeCompare(b.code))
    );
    console.log('PHASE3_COMMERCIAL_OPERATIONS_REPORTING_PASS');
  },60000);
});
