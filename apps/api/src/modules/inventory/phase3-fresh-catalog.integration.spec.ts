import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { DomainAvailabilityAdapter } from './product-availability.adapter';
import { createTestApp, closeTestApp } from '../../tests/helpers/test-app';

const SKUS={
  cheddar:'INS-CENTURION-CHEDDAR-2270G-160U',
  bacon:'INS-TOCINETA-AHUMADA-40U',
  meat:'INS-CARNE-HAMB-100G',
  bread:'INS-PAN-HAMB-1U',
  fries:'INS-PAPAS-GRAMO',
  picks:'PALILLOS ',
  wraps:'CAJA-HAMB',
  portion:'PRD-PORCION-PAPAS-120G',
  zero:'PRD-COCA-ZERO-400ML',
  pepsi:'PRD-PEPSI-1500ML',
  combo1:'CMB-UNO-ZERO400',
  two:'CMB-DOS-POR-UNO',
  double:'CMB-DOBLE-TODO',
  maxy:'CMB-MAXY-FAMILY',
} as const;
type MapRow={code:string;id:string};
describe('Fase 3 end-to-end: catálogo nuevo, POS, cocina, caja, devolución',()=>{
 let app:INestApplication;
 let db:PrismaService;
 let token:string;
 let payId:string;
 let saleId:string;
 let orderId:string;
 let combo1Id:string;
 let maxyId:string;
 const products=new Map<string,string>();
 const ingredients=new Map<string,string>();
 const expectedAfterPos:Record<string,string>={
  [SKUS.cheddar]:'148',
  [SKUS.bacon]:'68',
  [SKUS.meat]:'108',
  [SKUS.bread]:'109',
  [SKUS.fries]:'3640',
  [SKUS.picks]:'989',
  [SKUS.wraps]:'100',
  [SKUS.zero]:'22',
  [SKUS.pepsi]:'19',
 };
 async function ingredientStock(code:string){
  return (await db.ingredient.findUniqueOrThrow({where:{code}})).currentStock.toString();
 }
 async function productStock(code:string){
  return (await db.product.findUniqueOrThrow({where:{code}})).currentStock.toString();
 }
 async function verifyStocks(expected:Record<string,string>){
  for(const [code,stock] of Object.entries(expected)){
   const actual=(code.startsWith('INS-')||code===SKUS.picks||code===SKUS.wraps)?await ingredientStock(code):await productStock(code);
   expect(actual).toBe(stock);
  }
 }
 function post(path:string,body:unknown){
  return request(app.getHttpServer()).post(path).set('Authorization','Bearer '+token).send(body as object);
 }
 function get(path:string){
  return request(app.getHttpServer()).get(path).set('Authorization','Bearer '+token);
 }
 beforeAll(async()=>{
  const address=new URL(process.env.DATABASE_URL??'http://invalid');
  if(address.hostname!=='127.0.0.1'||address.port!=='55496'||address.pathname!=='/phase3_acceptance_test'){
    throw Error('Fase3 regression may run only against a cloned phase3_acceptance_test database');
  }
  ({app,prisma:db}=await createTestApp());
  const who=await request(app.getHttpServer()).post('/auth/login').send({
   email:'demo.fase3@localhost.test',password:'Fase3Demo2026!Aa',
  });
  expect(who.status).toBe(201);
  token=who.body.accessToken;
  expect(token).toBeTruthy();
  const methods=await db.paymentMethod.findMany({where:{code:'cash'}});
  payId=methods[0]?.id??'';
  expect(payId).toBeTruthy();
 },30000);
 afterAll(async()=>closeTestApp(app));

 it('seeds 7 synthetic products and 7 ingredients including consumables; validated source and conversions',async()=>{
  const [allProducts,allIngredients]=await Promise.all([
   db.product.findMany(),db.ingredient.findMany(),
  ]);
  expect(allProducts).toHaveLength(7);
  expect(allIngredients).toHaveLength(7);
  for(const p of allProducts)products.set(p.code,p.id);
  for(const i of allIngredients)ingredients.set(i.code,i.id);
  for(const code of [SKUS.combo1,SKUS.two,SKUS.double,SKUS.maxy,SKUS.portion,SKUS.zero,SKUS.pepsi])
    expect(products.has(code)).toBe(true);
  for(const code of [SKUS.cheddar,SKUS.bacon,SKUS.meat,SKUS.bread,SKUS.fries,SKUS.picks,SKUS.wraps])
    expect(ingredients.has(code)).toBe(true);
  combo1Id=products.get(SKUS.combo1)!;
  maxyId=products.get(SKUS.maxy)!;
  const versions=await db.productBundleVersion.findMany({include:{components:true}});
  expect(versions).toHaveLength(2);
  for(const entry of versions)expect(entry.components).toHaveLength(1);
  expect(await db.recipe.count()).toBe(5);
  const conversions=await db.ingredientPackageConversion.findMany();
  expect(conversions).toHaveLength(5);
  for(const [code,presentation,quantity] of [
    [SKUS.picks,'PACK100',100],
    [SKUS.picks,'CAJA1000',1000],
    [SKUS.wraps,'PACK100',100],
  ] as const){
    const conversion=conversions.find(c=>
      c.ingredientId===ingredients.get(code)&&c.presentationCode===presentation);
    expect(conversion?.isVerified).toBe(true);
    expect(conversion?.unitsPerPackage.toNumber()).toBe(quantity);
  }
  expect(await ingredientStock(SKUS.picks)).toBe('1000');
  expect(await ingredientStock(SKUS.wraps)).toBe('100');
  expect(conversions.find(c=>c.ingredientId===ingredients.get(SKUS.cheddar))).toMatchObject({
   presentationCode:'BLOQUE160',isVerified:true,
  });
  expect(conversions.find(c=>c.ingredientId===ingredients.get(SKUS.cheddar))!.unitsPerPackage.toString()).toBe('160');
  expect(conversions.find(c=>c.ingredientId===ingredients.get(SKUS.bacon))!.unitsPerPackage.toString()).toBe('40');
  expect((await db.product.findUniqueOrThrow({where:{id:products.get(SKUS.zero)}})).name).toContain('400 ml');
  expect((await db.ingredient.findUniqueOrThrow({where:{id:ingredients.get(SKUS.cheddar)}})).description).toContain('516542');
  const initial=await Promise.all([ingredientStock(SKUS.cheddar),ingredientStock(SKUS.bacon),productStock(SKUS.zero),ingredientStock(SKUS.fries)]);
  expect(initial).toEqual(['160','80','24','4000']);
  console.log('PHASE3_VALIDATED_SKUS_SOURCE_EQUIVALENCES_AND_STOCK');
 });

 it('renders all fresh SKUs in real authenticated POS products/inventory/recipes APIs',async()=>{
  const result=await get('/products');
  expect(result.status).toBe(200);
  const codes=result.body.map((product:MapRow)=>product.code);
  for(const code of [SKUS.combo1,SKUS.two,SKUS.double,SKUS.maxy,SKUS.zero,SKUS.portion,SKUS.pepsi])
    expect(codes).toContain(code);
  const bundle=await get('/recipes/'+combo1Id+'/bundle');
  expect(bundle.status).toBe(200);
  expect(bundle.body.components.map((c:{productId:string})=>c.productId)).toEqual([
   products.get(SKUS.zero),
  ]);
  const comboRecipe=await db.recipe.findUniqueOrThrow({where:{productId:combo1Id},include:{items:true}});
  expect(comboRecipe.items.find(item=>item.ingredientId===ingredients.get(SKUS.fries))?.quantity.toString()).toBe('120');
  const portionRecipe=await db.recipe.findUniqueOrThrow({
    where:{productId:products.get(SKUS.portion)},include:{items:true},
  });
  expect(portionRecipe.items).toHaveLength(1);
  expect(portionRecipe.items[0]?.ingredientId).toBe(ingredients.get(SKUS.fries));
  expect(portionRecipe.items[0]?.quantity.toString()).toBe('120');
  const inventory=await get('/inventory/stock');
  expect(inventory.status).toBe(200);
  expect(inventory.body.items.some((r:MapRow)=>r.code===SKUS.zero)).toBe(true);
  const purchases=await get('/purchases');
  expect(purchases.status).toBe(200);
  expect(purchases.body).toHaveLength(1);
  expect(purchases.body[0].items).toHaveLength(9);
  console.log('PHASE3_AUTHENTICATED_CATALOG_INVENTORY_PURCHASE_READ_PASS');
 });

 it('opens cash through real controller without touching other DBs',async()=>{
  const opening=await post('/cash-register/open',{openingAmount:400000,notes:'Solo fase3 aceptación automatizada'});
  expect(opening.status).toBe(201);
  const session=await get('/cash-register/current');
  expect(session.status).toBe(200);
  expect(session.body).toBeTruthy();
  console.log('PHASE3_CASH_OPEN_API_PASS');
 });

 it('POS sale charges all four combos and debits only exact required resources once',async()=>{
  const items=[
   {productId:products.get(SKUS.combo1),quantity:2},
   {productId:products.get(SKUS.two),quantity:1},
   {productId:products.get(SKUS.double),quantity:1},
   {productId:products.get(SKUS.maxy),quantity:1},
  ];
  const created=await post('/sales',{channel:'MOSTRADOR',items,
   payments:[{paymentMethodId:payId,amount:203000}]});
  expect(created.status).toBe(201);
  saleId=created.body.id;
  expect(saleId).toBeTruthy();
  expect(Number(created.body.total)).toBe(203000);
  const lines=await db.saleItem.findMany({where:{saleId},include:{inventoryDebits:true}});
  expect(lines).toHaveLength(4);
  expect(lines.reduce((count,item)=>count+item.inventoryDebits.length,0)).toBe(24);
  const movements=await db.inventoryMovement.findMany({where:{referenceType:'sale',referenceId:saleId}});
  expect(movements).toHaveLength(24);
  await verifyStocks(expectedAfterPos);
  const evidence=await db.saleInventoryDebit.findMany({where:{saleId}});
  expect(evidence).toHaveLength(24);
  expect(evidence.filter(d=>d.ingredientId===ingredients.get(SKUS.picks))
    .reduce((sum,d)=>sum+d.quantity.toNumber(),0)).toBe(11);
  expect(evidence.filter(d=>d.ingredientId===ingredients.get(SKUS.wraps))).toHaveLength(0);
  expect(evidence.filter(d=>d.productId===products.get(SKUS.zero)).map(d=>d.quantity.toString())).toEqual(['2']);
  expect(evidence.filter(d=>d.ingredientId===ingredients.get(SKUS.fries)).map(d=>d.quantity.toString()).sort()).toEqual(['120','240']);
  const breakdown=await get('/cash-register/daily-summary');
  expect(breakdown.status).toBe(200);
  console.log('PHASE3_POS_FOUR_COMBOS_STOCK_24_EVIDENCE_CASH_REPORT_PASS');
 });

 it('order ticket appears in kitchen without charging or debiting stock before checkout',async()=>{
  const order=await post('/orders',{type:'COUNTER',
   notes:'Ensayo Fase 3, sin integración externa',
   items:[{productId:combo1Id,quantity:1},{productId:maxyId,quantity:1}]});
  expect(order.status).toBe(201);
  orderId=order.body.id;
  expect(orderId).toBeTruthy();
  await verifyStocks(expectedAfterPos);
  const queue=await get('/orders/kitchen/queue?view=tv&snapshot=complete&page=1&limit=100');
  expect(queue.status).toBe(200);
  expect(queue.body.items.some((entry:{id:string})=>entry.id===orderId)).toBe(true);
  const itemCodes=queue.body.items.find((entry:{id:string})=>entry.id===orderId)?.items
    .map((item:{product:{code:string}})=>item.product.code)??[];
  expect(itemCodes).toContain(SKUS.combo1);
  expect(itemCodes).toContain(SKUS.maxy);
  const kitchenItems=queue.body.items.find((entry:{id:string})=>entry.id===orderId)?.items??[];
  expect(kitchenItems.find((entry:{product:{code:string;name:string}})=>entry.product.code===SKUS.combo1)?.product.name).toMatch(/papas 120 g.*Zero 400 ml/);
  expect(kitchenItems.find((entry:{product:{code:string;name:string}})=>entry.product.code===SKUS.maxy)?.product.name).toMatch(/papas 120 g.*Pepsi/);
  console.log('PHASE3_KITCHEN_QUEUE_NEW_COMBOS_AND_THEIR_ACCOMPANIMENTS_VISIBLE_PASS');
 });

 it('kitchen transitions and checkout create exactly one linked sale and debit both combos',async()=>{
  const first=await get('/orders/'+orderId);
  expect(first.status).toBe(200);
  const start=await post('/orders/'+orderId+'/kitchen-transition',{action:'START_PREPARATION',
   expectedRevision:first.body.revision});
  expect(start.status).toBe(201);
  const ready=await post('/orders/'+orderId+'/kitchen-transition',{action:'MARK_READY',
   expectedRevision:start.body.revision});
  expect(ready.status).toBe(201);
  const afterKitchen=await get('/orders/'+orderId);
  expect(afterKitchen.status).toBe(200);
  const settled=await post('/orders/'+orderId+'/checkout',{
   expectedRevision:afterKitchen.body.revision,
   payments:[{paymentMethodId:payId,amount:109000}],
  });
  expect(settled.status).toBe(201);
  const orderSale=await db.sale.findFirstOrThrow({where:{orderTicketId:orderId}});
  expect(Number(orderSale.total)).toBe(109000);
  const debits=await db.saleInventoryDebit.findMany({where:{saleId:orderSale.id}});
  expect(debits).toHaveLength(14);
  expect(debits.filter(d=>d.ingredientId===ingredients.get(SKUS.picks))
    .reduce((sum,d)=>sum+d.quantity.toNumber(),0)).toBe(7);
  expect(debits.filter(d=>d.ingredientId===ingredients.get(SKUS.wraps))).toHaveLength(0);
  await verifyStocks({
   [SKUS.cheddar]:'141',[SKUS.bacon]:'61',[SKUS.meat]:'101',
   [SKUS.bread]:'102',[SKUS.fries]:'3400',
   [SKUS.picks]:'982',[SKUS.wraps]:'100',[SKUS.zero]:'21',[SKUS.pepsi]:'18',
  });
  const reopen=await post('/orders/'+orderId+'/reopen',{
   reason:'Reapertura automatizada por validación Fase 3',expectedSaleId:orderSale.id,
  });
  expect(reopen.status).toBe(201);
  await verifyStocks(expectedAfterPos);
  expect(await db.saleInventoryReversal.count({where:{debit:{saleId:orderSale.id}}})).toBe(14);
  const again=await post('/orders/'+orderId+'/reopen',{
   reason:'Reapertura repetida que no debe crear inventario',expectedSaleId:orderSale.id,
  });
  expect([400,409]).toContain(again.status);
  await verifyStocks(expectedAfterPos);
  console.log('PHASE3_KITCHEN_CHECKOUT_DEBIT_REOPEN_EXACT_STOCK_AND_IDEMPOTENCY_PASS');
 });

 it('SOFIA inventory resolver rejects aggregate carts even if individual combo lines appear affordable',async()=>{
  const availability=app.get(DomainAvailabilityAdapter);
  const first=await availability.check({productId:combo1Id,quantity:20});
  const second=await availability.check({productId:combo1Id,quantity:10});
  expect(first.available).toBe(true);
  expect(second.available).toBe(true);
  const aggregate=await availability.checkCart([
   {productId:combo1Id,quantity:20},
   {productId:combo1Id,quantity:10},
  ]);
  expect(aggregate).toHaveLength(2);
  expect(aggregate.every(entry=>entry.available===false)).toBe(true);
  expect(aggregate.some(entry=>entry.reasonCode==='BUNDLE_OR_PRODUCT_STOCK_INSUFFICIENT')).toBe(true);
  const zero=aggregate[0]!.missingIngredients.find(entry=>entry.ingredientId===products.get(SKUS.zero));
  expect(zero?.required).toBe(30);
  expect(zero?.available).toBe(22);
  console.log('PHASE3_SOFIA_AGGREGATE_ZERO400_CONSTRAINT_PASS');
 });

 it('POS sale larger than available Coca-Cola Zero stock aborts atomically without partial movements',async()=>{
  const salesBefore=await db.sale.count();
  const movementsBefore=await db.inventoryMovement.count();
  const inventoryBefore={
   [SKUS.cheddar]:await ingredientStock(SKUS.cheddar),
   [SKUS.bacon]:await ingredientStock(SKUS.bacon),
   [SKUS.meat]:await ingredientStock(SKUS.meat),
   [SKUS.bread]:await ingredientStock(SKUS.bread),
   [SKUS.fries]:await ingredientStock(SKUS.fries),
   [SKUS.picks]:await ingredientStock(SKUS.picks),
   [SKUS.wraps]:await ingredientStock(SKUS.wraps),
   [SKUS.zero]:await productStock(SKUS.zero),
   [SKUS.pepsi]:await productStock(SKUS.pepsi),
  };
  const failed=await post('/sales',{items:[{productId:combo1Id,quantity:23}],
   payments:[{paymentMethodId:payId,amount:23*24000}]});
  expect([400,409]).toContain(failed.status);
  expect(JSON.stringify(failed.body)).toMatch(/Stock insuficiente/i);
  expect(await db.sale.count()).toBe(salesBefore);
  expect(await db.inventoryMovement.count()).toBe(movementsBefore);
  await verifyStocks(inventoryBefore);
  console.log('PHASE3_NO_NEGATIVE_STOCK_OR_PARTIAL_DEBITS_PASS');
 });

 it('standalone 120g fries portion sells for a portion and consumes exactly 120g',async()=>{
  const rawBefore=await ingredientStock(SKUS.fries);
  expect(rawBefore).toBe('3640');
  const portion=await post('/sales',{channel:'MOSTRADOR',
   items:[{productId:products.get(SKUS.portion),quantity:1}],
   payments:[{paymentMethodId:payId,amount:6000}],
  });
  expect(portion.status).toBe(201);
  expect(Number(portion.body.total)).toBe(6000);
  expect(await ingredientStock(SKUS.fries)).toBe('3520');
  const portionDebits=await db.saleInventoryDebit.findMany({where:{saleId:portion.body.id}});
  expect(portionDebits).toHaveLength(1);
  expect(portionDebits[0]?.ingredientId).toBe(ingredients.get(SKUS.fries));
  expect(portionDebits[0]?.quantity.toString()).toBe('120');
  expect(await db.product.findUnique({where:{code:'PRD-PAPAS-GRAMO'}})).toBeNull();
  console.log('PHASE3_FRIES_SINGLE_PORTION_BILLS_ONCE_DEBITS_120_GRAMS_PASS');
 });
});
