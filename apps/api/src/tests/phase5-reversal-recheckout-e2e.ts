/** Phase 5: actual HTTP conversion, reversal, reopen and re-checkout.
 * Isolated phase5_reversal_test only; never real sales or production.
 */
import assert from 'node:assert/strict';
import request from 'supertest';
import { JwtService } from '@nestjs/jwt';
import type { INestApplication } from '@nestjs/common';
import { createTestApp,closeTestApp } from './helpers/test-app';

const u=new URL(process.env.DATABASE_URL??'http://invalid');
if(u.hostname!=='127.0.0.1'||u.port!=='55487'||u.pathname!=='/phase5_reversal_test'
 || process.env.NODE_ENV!=='test') throw Error('Refuse: only disposable phase5_reversal_test');
for(const k of ['WHATSAPP_QR_ALLOW_REAL_SEND','SOFIA_PRODUCTION_ENABLED','SOFIA_AUTO_REPLY_ENABLED']){
 if(process.env[k]!=='false')throw Error('Refuse: external effects enabled '+k);
}
let app:INestApplication|undefined;
async function main(){
 const context=await createTestApp();app=context.app;
 const db=context.prisma;
 const [identity]=await db.$queryRaw<Array<{database:string}>>`SELECT current_database() AS database`;
 assert.equal(identity?.database,'phase5_reversal_test');
 const user=await db.user.findFirstOrThrow({where:{isActive:true,roles:{some:{role:{name:'admin'}}}}});
 const bearer=new JwtService().sign({
  sub:user.id,type:'access',sessionVersion:user.sessionVersion,
 },{secret:process.env.JWT_ACCESS_SECRET!,expiresIn:'1h'});
 const api=request(app.getHttpServer());
 const post=async(url:string,data:Record<string,unknown>,expected=201)=>{
  const r=await api.post(url).set({Authorization:'Bearer '+bearer}).send(data);
  if(r.status!==expected)console.error('HTTP_FAIL',url,r.status,JSON.stringify(r.body).slice(0,900));
  assert.equal(r.status,expected,url);
  return r.body;
 };
 const get=async(url:string)=>{
  const r=await api.get(url).set({Authorization:'Bearer '+bearer});
  assert.equal(r.status,200,url);
  return r.body;
 };
 const before={sales:await db.sale.count(),orders:await db.orderTicket.count(),
  movements:await db.inventoryMovement.count()};
 const p=await db.product.findUniqueOrThrow({where:{code:'CMB-UNO-ZERO400'}});
 const ad=await db.product.findUniqueOrThrow({where:{code:'PRD-ADICION-CARNE-100G'}});
 const cash=await db.paymentMethod.findFirstOrThrow({where:{code:'cash'}});
 const meat=await db.ingredient.findUniqueOrThrow({where:{code:'INS-CARNE-HAMB-100G'}});
 const recipe=await db.recipe.findUniqueOrThrow({where:{productId:p.id},include:{items:true}});
 assert.equal(recipe.items.length,5);
 const papas=await db.ingredient.findUniqueOrThrow({where:{code:'INS-PAPAS-GRAMO'}});
 const lines:Array<{ingredientId?:string;productId?:string;quantity:number;unitCost:number}>=[];
 for(const item of recipe.items)lines.push({
  ingredientId:item.ingredientId,quantity:item.ingredientId===papas.id?1000:50,unitCost:1,
 });
 lines.push({productId:(await db.product.findUniqueOrThrow({where:{code:'PRD-COCA-ZERO-400ML'}})).id,quantity:8,unitCost:1});
 await post('/purchases',{
  tempProviderName:'INVENTARIO DE ENSAYO FASE5',
  notes:'SOLO CLON REVERSIONES, NO COMPRA REAL',
  items:lines,
 });
 const stocked=await db.ingredient.findUniqueOrThrow({where:{id:meat.id}});
 assert.equal(Number(stocked.currentStock),50);
 await post('/cash-register/open',{openingAmount:50000,notes:'FASE5 SOLO CLON'});
 const amount=Number(p.salePrice)+Number(ad.salePrice);
 const original=await post('/sales',{
  channel:'MOSTRADOR',notes:'ENSAYO REVERSION SOLO CLON',
  items:[{productId:p.id,quantity:1},{productId:ad.id,quantity:1}],
  payments:[{paymentMethodId:cash.id,amount,receivedAmount:amount,changeAmount:0}],
 });
 assert.equal(original.status,'PAID');
 assert.equal(await db.saleInventoryDebit.count({where:{saleId:original.id}}),7);
 assert.equal(Number((await db.ingredient.findUniqueOrThrow({where:{id:meat.id}})).currentStock),48);
 console.log('PHASE5_REVERSAL_SOURCE_SALE_7_DEBITS_PASS');

 const converted=await post(`/sales/${original.id}/convert-to-order`,{
  type:'COUNTER',reason:'Convertir esta venta de ensayo a comanda original',
 });
 assert.equal(converted.success,true);
 assert.equal((await db.sale.findUniqueOrThrow({where:{id:original.id}})).status,'CANCELLED');
 assert.equal(await db.saleInventoryReversal.count({where:{debit:{saleId:original.id}}}),7);
 assert.equal(Number((await db.ingredient.findUniqueOrThrow({where:{id:meat.id}})).currentStock),50);
 const orderId=converted.orderTicket.id;
 assert.equal((await db.orderTicket.findUniqueOrThrow({where:{id:orderId}})).status,'OPEN');
 console.log('PHASE5_CONVERT_SALE_TO_ORDER_RESTORES_7_DEBITS_AND_CASH_ADJUSTMENT_PASS');

 const order=await get(`/orders/${orderId}`);
 const served=await post(`/orders/${orderId}/kitchen-transition`,{
  action:'MARK_SERVED',expectedRevision:order.revision,
 });
 assert.equal(served.status,'SERVED');
 const paid=await post(`/orders/${orderId}/checkout`,{
  expectedRevision:served.revision,
  payments:[{paymentMethodId:cash.id,amount,receivedAmount:amount,changeAmount:0}],
 });
 assert.equal(paid.order.status,'PAID');
 assert.equal(await db.saleInventoryDebit.count({where:{saleId:paid.sale.id}}),7);
 assert.equal(Number((await db.ingredient.findUniqueOrThrow({where:{id:meat.id}})).currentStock),48);
 console.log('PHASE5_CONVERTED_ORDER_CHECKOUT_REDEBITS_STOCK_ONCE_PASS');

 const reopened=await post(`/orders/${orderId}/reopen`,{
  reason:'Prueba de devolucion a comanda con control de inventario',
  expectedSaleId:paid.sale.id,
 });
 assert.equal(reopened.orderTicket.status,'OPEN');
 assert.equal((await db.sale.findUniqueOrThrow({where:{id:paid.sale.id}})).status,'CANCELLED');
 assert.equal(await db.saleInventoryReversal.count({where:{debit:{saleId:paid.sale.id}}}),7);
 assert.equal(Number((await db.ingredient.findUniqueOrThrow({where:{id:meat.id}})).currentStock),50);
 const reversals=await db.saleInventoryReversal.count({where:{debit:{saleId:paid.sale.id}}});
 await post(`/orders/${orderId}/reopen`,{
  reason:'No debe duplicar esta segunda reversión del ensayo',
  expectedSaleId:paid.sale.id,
 },400);
 assert.equal(await db.saleInventoryReversal.count({where:{debit:{saleId:paid.sale.id}}}),reversals);
 console.log('PHASE5_PAID_ORDER_REOPEN_RESTORES_STOCK_AND_DUPLICATE_REOPEN_BLOCKED_PASS');

 const paidAgain=await post(`/orders/${orderId}/checkout`,{
  payments:[{paymentMethodId:cash.id,amount,receivedAmount:amount,changeAmount:0}],
 });
 assert.equal(paidAgain.order.status,'PAID');
 assert.equal(await db.saleInventoryDebit.count({where:{saleId:paidAgain.sale.id}}),7);
 assert.equal(Number((await db.ingredient.findUniqueOrThrow({where:{id:meat.id}})).currentStock),48);
 const closeInfo=await get(`/cash-register/close-checklist?actualAmount=${50000+amount}`);
 assert.equal(closeInfo.canClose,true,JSON.stringify(closeInfo.blockers));
 assert.equal(Number(closeInfo.expectedAmount),50000+amount);
 const closure=await post('/cash-register/close',{
  actualAmount:50000+amount,
  notes:'CIERRE SOLO CLON TRAS REVERSA Y RECOBRO',
 });
 assert.equal(closure.status,'CLOSED');
 assert.equal(Number(closure.difference),0);
 assert.equal(await db.sale.count(),before.sales+3);
 assert.equal(await db.orderTicket.count(),before.orders+1);
 console.log('PHASE5_CONVERSION_REOPEN_RECHECKOUT_AND_CASH_ZERO_DIFFERENCE_PASS',JSON.stringify({
  originalDebits:7,originalReversed:7,secondDebits:7,secondReversed:7,
  finalSaleDebits:7,expectedCash:50000+amount,
  closeDifference:0,onlyTestDbModified:true,
 }));
}
main().catch(e=>{console.error('PHASE5_REVERSAL_E2E_FAIL',e.stack??e);process.exitCode=1;})
.finally(async()=>{if(app)await closeTestApp(app);});
