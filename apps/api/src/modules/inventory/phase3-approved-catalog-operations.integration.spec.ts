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

type Row = {sku:string;name:string;category:string;priceCop:number;status:'active'|'inactive';kind:string};
const file=resolve(__dirname,'../../../../../docs/catalogo/catalogo-skus-aprobados.json');
const manifest=JSON.parse(readFileSync(file,'utf8')) as {products:Row[]};
const normalized=(v:string)=>v.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase().replace(/\s+/g,' ');
const activeNames=new Set(manifest.products.filter(p=>p.status==='active').map(p=>normalized(p.name)));
const ownerRetained=manifest.products.filter(p=>p.status==='active' || !activeNames.has(normalized(p.name)));
const ownerExcluded=new Set(manifest.products.filter(p=>p.status==='inactive' && activeNames.has(normalized(p.name))).map(p=>p.sku));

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

  it('exposes 68 unique active products, 21 inactive unique products and 14 referenced historical rows',async()=>{
    expect(manifest.products).toHaveLength(96);
    const approved=await db.product.findMany({where:{code:{in:manifest.products.map(x=>x.sku)}},include:{category:true}});
    expect(approved).toHaveLength(89);
    expect(ownerRetained).toHaveLength(89);
    expect(ownerExcluded.size).toBe(7);
    const byCode=new Map(approved.map(x=>[x.code,x]));
    for(const row of ownerRetained){
      const dbProduct=byCode.get(row.sku);
      expect(dbProduct?.name).toBe(row.name);
      expect(dbProduct?.salePrice.toNumber()).toBe(row.priceCop);
      expect(dbProduct?.category.name).toBe(row.category);
      expect(dbProduct?.isActive).toBe(row.status==='active');
    }
    const active=await get('/products/sellable');
    expect(active.status).toBe(200);
    expect(active.body).toHaveLength(68);
    expect(active.body.every((x:{code:string})=>byCode.has(x.code))).toBe(true);
    const all=await get('/products');
    expect(all.status).toBe(200);
    expect(all.body).toHaveLength(103);
    expect(approved.some(x=>ownerExcluded.has(x.code))).toBe(false);
    expect(await db.product.count({where:{code:{notIn:manifest.products.map(x=>x.sku)},isActive:true}})).toBe(0);
    expect(await db.ingredient.count()).toBe(7);
    const activeNamesFromDb=(await db.product.findMany({where:{isActive:true},select:{name:true}})).map(p=>normalized(p.name));
    expect(new Set(activeNamesFromDb).size).toBe(68);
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

  it('blocks missing prepared recipes without selling or creating any stock debits',async()=>{
    const item=await db.product.findUniqueOrThrow({where:{code:'HMB-HAMBURGUESA-SENCILLA-001'}});
    expect(await db.recipe.findUnique({where:{productId:item.id}})).toBeNull();
    const available=await app!.get(DomainAvailabilityAdapter).check({productId:item.id,quantity:1});
    expect(available.available).toBe(false);
    expect(available.reasonCode).toBe('RECIPE_UNAVAILABLE');
    const before=await Promise.all([db.sale.count(),db.inventoryMovement.count(),db.cashMovement.count()]);
    const denied=await post('/sales',{
      items:[{productId:item.id,quantity:1}],
      payments:[{paymentMethodId:paymentId,amount:item.salePrice.toNumber()}],
    });
    expect([400,409]).toContain(denied.status);
    const after=await Promise.all([db.sale.count(),db.inventoryMovement.count(),db.cashMovement.count()]);
    expect(after).toEqual(before);
    console.log('PHASE3_UNVERIFIED_PREPARED_RECIPE_BLOCKED_PASS');
  },30000);

  it('traces synthetic stock adjustment to real 2x1 recipe, kitchen, checkout and idempotent reversal',async()=>{
    const burger=await db.product.findUniqueOrThrow({where:{code:'HMB-HAMBURGUESA-2X1-003'}});
    const recipe=await db.recipe.findUniqueOrThrow({where:{productId:burger.id},include:{items:{include:{ingredient:true}}}});
    expect(recipe.items).toHaveLength(5);
    const previous=new Map(recipe.items.map(x=>[x.ingredientId,x.ingredient.currentStock.toNumber()]));
    for(const item of recipe.items){
      const adjustment=await post('/inventory/adjustments',{
        ingredientId:item.ingredientId,quantity:10,reason:'Synthetic Phase3 replenishment',
        movementType:'ADJUSTMENT',
      });
      expect(adjustment.status).toBe(201);
    }
    const availability=await app!.get(DomainAvailabilityAdapter).check({productId:burger.id,quantity:1});
    expect(availability.available).toBe(true);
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
    const reopened=await post('/orders/'+order.body.id+'/reopen',{
      expectedSaleId:sale.id,reason:'Synthetic Phase3 stock reversal',
    });
    expect(reopened.status).toBe(201);
    expect(await db.saleInventoryReversal.count({where:{debit:{saleId:sale.id}}})).toBe(debits.length);
    for(const item of recipe.items){
      const remaining=await db.ingredient.findUniqueOrThrow({where:{id:item.ingredientId}});
      expect(remaining.currentStock.toNumber()).toBe((previous.get(item.ingredientId)??0)+10);
    }
    const duplicate=await post('/orders/'+order.body.id+'/reopen',{
      expectedSaleId:sale.id,reason:'Synthetic replay',
    });
    expect([400,409]).toContain(duplicate.status);
    console.log('PHASE3_COMMERCIAL_2X1_KDS_CHECKOUT_ROLLBACK_PASS');
  },60000);

  it('serves reports and inventory using the approved commercial inventory context',async()=>{
    const paths=['/reports/daily','/reports/operational','/inventory/stock','/inventory/reorder-suggestions'];
    for(const path of paths){
      const response=await get(path);
      expect(response.status).toBe(200);
    }
    expect(await db.product.count({where:{isActive:true}})).toBe(68);
    expect(await db.ingredient.count()).toBe(7);
    const activeNamesFromDb=(await db.product.findMany({where:{isActive:true},select:{name:true}})).map(p=>normalized(p.name));
    expect(new Set(activeNamesFromDb).size).toBe(68);
    console.log('PHASE3_COMMERCIAL_OPERATIONS_REPORTING_PASS');
  },60000);
});
