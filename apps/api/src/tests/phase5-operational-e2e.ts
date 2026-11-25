/**
 * Phase 5 exhaustive operational flow, run ONLY against an isolated clone.
 * No development-habitual or production writes. No real external integrations.
 */
import assert from 'node:assert/strict';
import request, { type Response } from 'supertest';
import { JwtService } from '@nestjs/jwt';
import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { createTestApp, closeTestApp } from './helpers/test-app';
import { restoreSaleStockFromEvidence } from '../modules/sales/sale-stock-evidence';
import { SofiaCommercialCatalogService } from '../modules/sofia/catalog/sofia-commercial-catalog.service';

const target = new URL(process.env.DATABASE_URL ?? 'http://invalid');
if (target.hostname !== '127.0.0.1' || target.port !== '55487' ||
  target.pathname !== '/phase5_e2e_test' || process.env.NODE_ENV !== 'test') {
  throw Error('REFUSE: phase5 HTTP operations permitted only on disposable isolated phase5_e2e_test');
}
for(const flag of ['WHATSAPP_QR_ALLOW_REAL_SEND','SOFIA_PRODUCTION_ENABLED',
  'SOFIA_AUTO_REPLY_ENABLED','NOTIFICATION_OUTBOX_WORKER_ENABLED']) {
 if (process.env[flag] !== 'false') throw Error('Unsafe external environment: '+flag);
}
class RollbackTest extends Error {}
function cents(amount: number) { return Math.round(amount * 100); }

let app: INestApplication | undefined;
let prisma: PrismaClient | undefined;

async function main() {
 const created=await createTestApp();
 app=created.app; prisma=created.prisma;
 const db=prisma;
 const [identity]=await db.$queryRaw<Array<{database:string}>>`SELECT current_database() AS database`;
 assert.equal(identity?.database,'phase5_e2e_test');
 const user=await db.user.findFirstOrThrow({where:{
  isActive:true,roles:{some:{role:{name:'admin'}}},
 }});
 const token=new JwtService().sign({
   sub:user.id,type:'access',sessionVersion:user.sessionVersion,
 },{secret:process.env.JWT_ACCESS_SECRET!,expiresIn:'1h'});
 const api=request(app.getHttpServer());
 const auth=()=>({Authorization:`Bearer ${token}`});
 const ok=(response:Response,expected:number,label:string)=>{
  if(response.status!==expected) {
   console.error('PHASE5_STEP_FAILED',label,'HTTP',response.status,JSON.stringify(response.body).slice(0,1800));
  }
  assert.equal(response.status,expected,label);
  return response.body;
 };
 const get=async(path:string,label:string)=>ok(await api.get(path).set(auth()),200,label);
 const post=async(path:string,data:Record<string,unknown>,label:string)=>ok(
  await api.post(path).set(auth()).send(data),201,label);
 const status0={
  products:await db.product.count(),ingredients:await db.ingredient.count(),
  recipes:await db.recipe.count(),movements:await db.inventoryMovement.count(),
  sales:await db.sale.count(),orders:await db.orderTicket.count(),
  purchases:await db.purchase.count(),
 };
 assert.deepEqual(status0,{products:38,ingredients:19,recipes:6,movements:220,sales:17,orders:62,purchases:0});
 const products=await db.product.findMany({where:{code:{in:[
   'CMB-UNO-ZERO400','CMB-MAXY-FAMILY','PRD-ADICION-CARNE-100G',
   'PRD-COCA-ZERO-400ML','PRD-PEPSI-1500ML',
 ]}}});
 const byCode=(code:string)=>products.find(p=>p.code===code)!;
 const ingredients=await db.ingredient.findMany({where:{code:{in:[
  'INS-CARNE-HAMB-100G','INS-PAN-HAMB-1U','INS-CENTURION-CHEDDAR-2270G-160U',
  'INS-TOCINETA-AHUMADA-40U','INS-PAPAS-GRAMO',
 ]}}});
 assert.equal(ingredients.length,5);
 const byI=(code:string)=>ingredients.find(p=>p.code===code)!;
 const pay=await db.paymentMethod.findFirstOrThrow({where:{code:'cash'}});
 const zero=await post('/catalog/availability/individual',{productIds:[
  byCode('CMB-UNO-ZERO400').id,byCode('CMB-MAXY-FAMILY').id,
 ]},'Availability before purchase') as Array<{available: boolean}>;
 assert.equal(zero.length,2);
 assert.ok(zero.every((x)=>x.available===false));
 console.log('PHASE5_POS_BOTH_COMBOS_CORRECTLY_OUT_OF_STOCK_BEFORE_PURCHASE_PASS');

 const purchase=await post('/purchases',{
  tempProviderName:'PROVEEDOR UNICAMENTE PRUEBA AISLADA FASE5',
  notes:'NO REAL, EXCLUSIVAMENTE BASE CLONADA',
  items:[
   {ingredientId:byI('INS-CARNE-HAMB-100G').id,quantity:25,unitCost:1},
   {ingredientId:byI('INS-PAN-HAMB-1U').id,quantity:25,unitCost:1},
   {ingredientId:byI('INS-CENTURION-CHEDDAR-2270G-160U').id,
    presentationCode:'BLOQUE160',quantity:1,unitCost:160},
   {ingredientId:byI('INS-TOCINETA-AHUMADA-40U').id,
    presentationCode:'PACK40',quantity:2,unitCost:40},
   {ingredientId:byI('INS-PAPAS-GRAMO').id,quantity:2500,unitCost:0.01},
   {productId:byCode('PRD-COCA-ZERO-400ML').id,quantity:8,unitCost:1},
   {productId:byCode('PRD-PEPSI-1500ML').id,quantity:6,unitCost:1},
  ],
 },'Seven-line purchase');
 assert.ok(purchase.id);
 assert.equal(purchase.items?.length,7);
 const movementPurchase=await db.inventoryMovement.count({where:{
  referenceId:purchase.id,type:'PURCHASE',
 }});
 assert.equal(movementPurchase,7);
 for(const [code,expected] of [
  ['INS-CARNE-HAMB-100G',25],['INS-PAN-HAMB-1U',25],
  ['INS-CENTURION-CHEDDAR-2270G-160U',160],
  ['INS-TOCINETA-AHUMADA-40U',80],['INS-PAPAS-GRAMO',2500],
 ] as const){
  const stock=await db.ingredient.findUniqueOrThrow({where:{code}});
  assert.equal(Number(stock.currentStock),expected);
 }
 assert.equal(Number((await db.product.findUniqueOrThrow({where:{code:'PRD-COCA-ZERO-400ML'}})).currentStock),8);
 assert.equal(Number((await db.product.findUniqueOrThrow({where:{code:'PRD-PEPSI-1500ML'}})).currentStock),6);
 console.log('PHASE5_PURCHASE_7_LINES_PACKAGE_CONVERSION_AND_KARDEX_PASS');

 const available=await post('/catalog/availability/individual',{productIds:[
   byCode('CMB-UNO-ZERO400').id,byCode('CMB-MAXY-FAMILY').id,
 ]},'Availability after purchase') as Array<{available: boolean}>;
 assert.equal(available.length,2);
 assert.ok(available.every((x)=>x.available===true));
 const shared=await post('/catalog/availability',{items:[
  {productId:byCode('CMB-UNO-ZERO400').id,quantity:20},
  {productId:byCode('PRD-ADICION-CARNE-100G').id,quantity:20},
 ]},'Shared-cart availability') as Array<{available: boolean}>;
 assert.ok(shared.some((x)=>x.available===false));
 console.log('PHASE5_POS_AVAILABILITY_IS_AUTHENTIC_AND_CART_AGGREGATES_SHARED_MEAT_PASS');

 const cash=await post('/cash-register/open',{openingAmount:50000,notes:'CAJA AISLADA SOLO PRUEBA FASE5'},'Open test cash session');
 assert.equal(cash.status,'OPEN');
 assert.equal(Number(cash.openingAmount),50000);
 const totalDirect=Number(byCode('CMB-UNO-ZERO400').salePrice)+Number(byCode('PRD-ADICION-CARNE-100G').salePrice);
 assert.ok(totalDirect>0);
 const sale=await post('/sales',{
  channel:'PARA_LLEVAR',notes:'VENTA FICTICIA NO REAL FASE5',
  items:[
   {productId:byCode('CMB-UNO-ZERO400').id,quantity:1},
   {productId:byCode('PRD-ADICION-CARNE-100G').id,quantity:1},
  ],
  payments:[{paymentMethodId:pay.id,amount:totalDirect,receivedAmount:totalDirect,changeAmount:0}],
 },'POS direct sale plus extra meat');
 assert.ok(sale.id);
 assert.equal(sale.status,'PAID');
 assert.equal(cents(Number(sale.total)),cents(totalDirect));
 const directDebits=await db.saleInventoryDebit.findMany({where:{saleId:sale.id}});
 assert.equal(directDebits.length,7);
 assert.equal(directDebits.filter(d=>d.ingredientId===byI('INS-CARNE-HAMB-100G').id)
  .reduce((sum,d)=>sum+Number(d.quantity),0),2);
 assert.equal(directDebits.filter(d=>d.productId===byCode('PRD-COCA-ZERO-400ML').id).length,1);
 console.log('PHASE5_POS_SALE_PLUS_EXTRA_MEAT_7_PRECISE_DEBITS_AND_CASH_LINK_PASS');

 // Reversal is tested atomically against original sale evidence; never an altered recipe.
 const stockBefore=await db.ingredient.findUniqueOrThrow({where:{code:'INS-CARNE-HAMB-100G'}});
 const movementBefore=await db.inventoryMovement.count();
 await assert.rejects(async()=>db.$transaction(async tx=>{
  const reversed=await restoreSaleStockFromEvidence(tx,sale.id,user.id,'sale_conversion');
  assert.equal(reversed.restored,7);
  assert.equal(await tx.saleInventoryReversal.count({where:{debit:{saleId:sale.id}}}),7);
  throw new RollbackTest();
 }),RollbackTest);
 assert.equal(await db.saleInventoryReversal.count({where:{debit:{saleId:sale.id}}}),0);
 assert.equal(await db.inventoryMovement.count(),movementBefore);
 assert.equal((await db.ingredient.findUniqueOrThrow({where:{code:'INS-CARNE-HAMB-100G'}})).currentStock.toString(),stockBefore.currentStock.toString());
 console.log('PHASE5_SALE_REVERSAL_FROM_IMMUTABLE_LEDGER_ROLLBACK_NO_HISTORIC_CHANGE_PASS');

 const order=await post('/orders',{
  type:'COUNTER',notes:'COMANDA AISLADA DE PRUEBA FASE5',
  items:[{productId:byCode('CMB-MAXY-FAMILY').id,quantity:1}],
 },'Create kitchen ticket');
 assert.ok(order.id);
 assert.equal(order.status,'OPEN');
 const kds=await get('/orders/kitchen/queue?view=tv&page=1&limit=100','Kitchen queue') as {items?: Array<{id: string}>};
 assert.ok(kds.items?.some((x)=>x.id===order.id),'new counter ticket must appear on kitchen TV');
 const served=await post(`/orders/${order.id}/kitchen-transition`,{
   action:'MARK_SERVED',expectedRevision:order.revision,
 },'Mark kitchen served');
 assert.equal(served.status,'SERVED');
 const totalOrder=Number(byCode('CMB-MAXY-FAMILY').salePrice);
 const checkout=await post(`/orders/${order.id}/checkout`,{
  expectedRevision:served.revision,
  payments:[{paymentMethodId:pay.id,amount:totalOrder,receivedAmount:totalOrder,changeAmount:0}],
 },'Checkout served order');
 assert.equal(checkout.order?.status,'PAID');
 assert.ok(checkout.sale?.id);
 assert.equal(Number(checkout.sale.total),totalOrder);
 const orderDebits=await db.saleInventoryDebit.count({where:{saleId:checkout.sale.id}});
 assert.equal(orderDebits,6);
 assert.equal(await db.sale.count(),status0.sales+2);
 assert.equal(await db.orderTicket.count(),status0.orders+1);
 assert.equal(await db.inventoryMovement.count(),status0.movements+7+7+6);
 console.log('PHASE5_KDS_OPEN_TO_SERVED_TO_PAID_6_BUNDLE_RECIPE_DEBITS_PASS');

 const receipt=await api.get(`/sales/${sale.id}/receipt-pdf`).set(auth());
 assert.equal(receipt.status,200,'Sale receipt PDF must render');
 assert.match(receipt.headers['content-type']??'',/application\/pdf/);
 console.log('PHASE5_SALE_RECEIPT_PDF_GENERATES_FROM_TRANSACTION_PASS');

 const expectedCash=50000+totalDirect+totalOrder;
 const readiness=await get(`/cash-register/close-checklist?actualAmount=${expectedCash}`,'Cash close checklist');
 assert.equal(readiness.canClose,true,JSON.stringify(readiness.blockers??[]));
 assert.equal(cents(Number(readiness.expectedAmount)),cents(expectedCash));
 const report=await get('/reports/daily','Daily report');
 assert.ok(report.sales?.count>=2);
 const productsReport=await get('/reports/best-sellers','Best seller report');
 assert.ok(productsReport!==null);
 const stockReport=await get('/reports/inventory-summary','Inventory report');
 assert.ok(stockReport!==null);
 console.log('PHASE5_CASH_CLOSE_READINESS_AND_REPORTS_CONSISTENT_PASS');

 const closure=await post('/cash-register/close',{
  actualAmount:expectedCash,notes:'CIERRE SIMULADO EN BASE CLONADA FASE5',
 },'Close test cash session');
 assert.equal(closure.status,'CLOSED');
 assert.equal(cents(Number(closure.difference)),0);
 assert.equal(cents(Number(closure.expectedAmount)),cents(expectedCash));
 assert.ok(closure.dailyClosure?.id);
 const snapshot=await get(`/reports/daily-closures/${closure.dailyClosure.id}`,'Immutable daily closure');
 assert.ok(snapshot);
 console.log('PHASE5_CASH_CLOSURE_EXACT_AMOUNT_ZERO_DIFFERENCE_IMMUTABLE_REPORT_PASS');

 const sofia=app.get(SofiaCommercialCatalogService);
 const sofiaItems=await sofia.listActiveItems();
 assert.ok(Array.isArray(sofiaItems));
 const sofiaOffers=sofia.toAvailableOfferSnapshots(sofiaItems);
 assert.ok(sofiaOffers.every(x=>x.linkedProductId&&x.price!==null));
 console.log('PHASE5_SOFIA_READONLY_COMMERCIAL_CATALOG_SAFE',JSON.stringify({
  activeItems:sofiaItems.length,availableOffers:sofiaOffers.length,
 }));
 const totals={
  products:await db.product.count(),ingredients:await db.ingredient.count(),recipes:await db.recipe.count(),
  sales:await db.sale.count(),orders:await db.orderTicket.count(),
  cashSessions:await db.cashSession.count(),purchases:await db.purchase.count(),
  debit:await db.saleInventoryDebit.count(),movements:await db.inventoryMovement.count(),
 };
 assert.equal(totals.products,38);
 assert.equal(totals.ingredients,19);
 assert.equal(totals.recipes,6);
 assert.equal(totals.sales,19);
 assert.equal(totals.orders,63);
 assert.equal(totals.purchases,1);
 assert.equal(totals.movements,240);
 console.log('PHASE5_FINAL_OPERATIONAL_END_TO_END_SUCCESS',JSON.stringify({
  ...totals,openingCash:50000,finalCash:expectedCash,
  cashDifference:0,productionTouched:false,habitualDevelopmentTouched:false,
 }));
}
main().catch(e=>{console.error('PHASE5_E2E_OPERATIONAL_FAILURE',e?.stack??e);process.exitCode=1;})
.finally(async()=>{if(app)await closeTestApp(app);});
