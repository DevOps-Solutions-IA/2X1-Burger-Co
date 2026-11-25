/**
 * Phase 6 — real Nest HTTP + isolated clone; stop on any data/port mismatch.
 * Never run on habitual development / production. No external integrations.
 */
import assert from 'node:assert/strict';
import request from 'supertest';
import { JwtService } from '@nestjs/jwt';
import type { INestApplication } from '@nestjs/common';
import { createTestApp, closeTestApp } from './helpers/test-app';
import {
 BURGER_PICK_INGREDIENT_CODE as PICKS,
 BURGER_TAKEAWAY_PACK_INGREDIENT_CODE as WRAPS,
} from '../modules/inventory/burger-consumables';

const url=new URL(process.env.DATABASE_URL??'http://invalid');
if(url.hostname!=='127.0.0.1'||url.port!=='55487'||url.pathname!=='/phase6_integration_test'
  ||process.env.NODE_ENV!=='test')throw Error('REFUSE: phase6 isolated clone only');
for(const k of ['SOFIA_PRODUCTION_ENABLED','SOFIA_AUTO_REPLY_ENABLED','WHATSAPP_QR_ALLOW_REAL_SEND']){
 if(process.env[k]!=='false')throw Error('External provider must be disabled: '+k);
}
let app:INestApplication|undefined;
async function main(){
 const context=await createTestApp();app=context.app;
 const db=context.prisma;
 const [identity]=await db.$queryRaw<Array<{database:string}>>`SELECT current_database() AS database`;
 assert.equal(identity?.database,'phase6_integration_test');
 const admin=await db.user.findFirstOrThrow({where:{isActive:true,roles:{some:{role:{name:'admin'}}}}});
 const bearer=new JwtService().sign({sub:admin.id,type:'access',sessionVersion:admin.sessionVersion},
  {secret:process.env.JWT_ACCESS_SECRET!,expiresIn:'1h'});
 const api=request(app.getHttpServer());
 const post=async(path:string,body:Record<string,unknown>,expected=201)=>{
  const result=await api.post(path).set('Authorization','Bearer '+bearer).send(body);
  if(result.status!==expected)console.error('PHASE6_HTTP_FAILED',path,result.status,JSON.stringify(result.body).slice(0,1300));
  assert.equal(result.status,expected,path);
  return result.body;
 };
 const get=async(path:string)=>{
  const result=await api.get(path).set('Authorization','Bearer '+bearer);
  assert.equal(result.status,200,path);
  return result.body;
 };
 const first={
  sales:await db.sale.count(),orders:await db.orderTicket.count(),
  stockMovements:await db.inventoryMovement.count(),purchases:await db.purchase.count(),
 };
 assert.deepEqual(first,{sales:17,orders:62,stockMovements:220,purchases:0});
 const getI=(code:string)=>db.ingredient.findUniqueOrThrow({where:{code}});
 const names=['CMB-UNO-ZERO400','CMB-DOS-POR-UNO','CMB-DOBLE-TODO','CMB-MAXY-FAMILY',
  'PRD-COCA-ZERO-400ML','PRD-PEPSI-1500ML','PRD-ADICION-CARNE-100G','PRD-PORCION-PAPAS-120G'];
 const products=await db.product.findMany({where:{code:{in:names}}});
 assert.equal(products.length,names.length);
 const product=(code:string)=>products.find(p=>p.code===code)!;
 const codes=['INS-CARNE-HAMB-100G','INS-PAN-HAMB-1U','INS-CENTURION-CHEDDAR-2270G-160U',
  'INS-TOCINETA-AHUMADA-40U','INS-PAPAS-GRAMO',PICKS,WRAPS];
 const ingredients=await db.ingredient.findMany({where:{code:{in:codes}}});
 assert.equal(ingredients.length,7);
 const ingredient=(code:string)=>ingredients.find(p=>p.code===code)!;
 const pickBefore=await getI(PICKS);
 const wrapBefore=await getI(WRAPS);
 const initialPicks=Number(pickBefore.currentStock);
 const initialWraps=Number(wrapBefore.currentStock);
 assert.ok(initialPicks>=0 && initialWraps>=0);
 const conversions=await db.ingredientPackageConversion.findMany({where:{
  ingredientId:{in:[pickBefore.id,wrapBefore.id]},
 }});
 assert.equal(conversions.length,3);
 for(const [sku,presentation,units] of [
  [PICKS,'PACK100',100],[PICKS,'CAJA1000',1000],[WRAPS,'PACK100',100],
 ] as const){
  const row=conversions.find(c=>c.ingredientId===ingredient(sku).id&&c.presentationCode===presentation);
  assert.equal(Number(row?.unitsPerPackage),units);
  assert.equal(row?.isVerified,true);
 }
 const comboIds=['CMB-UNO-ZERO400','CMB-DOS-POR-UNO','CMB-DOBLE-TODO','CMB-MAXY-FAMILY'].map(code=>product(code).id);
 for(const channel of ['MESA','PARA_LLEVAR','DOMICILIO']){
  const availability=await post('/catalog/availability/individual',{productIds:comboIds,channel}) as Array<{available: boolean}>;
  assert.ok(availability.every((row)=>!row.available),channel);
 }
 console.log('PHASE6_ZERO_STOCK_SAFETY_AND_THREE_VERIFIED_PURCHASE_EQUIVALENCES_PASS');

 const purchase=await post('/purchases',{
  tempProviderName:'PROVEEDOR FICTICIO FASE6 SOLO CLON',
  notes:'COMPRA DE ENSAYO, NUNCA PRODUCCION',
  items:[
   ...[
    ['INS-CARNE-HAMB-100G',100],['INS-PAN-HAMB-1U',100],
    ['INS-CENTURION-CHEDDAR-2270G-160U',100],
    ['INS-TOCINETA-AHUMADA-40U',100],['INS-PAPAS-GRAMO',4000],
   ].map(([code,quantity])=>({ingredientId:ingredient(String(code)).id,quantity:Number(quantity),unitCost:1})),
   {productId:product('PRD-COCA-ZERO-400ML').id,quantity:10,unitCost:1},
   {productId:product('PRD-PEPSI-1500ML').id,quantity:10,unitCost:1},
   {ingredientId:ingredient(PICKS).id,presentationCode:'PACK100',quantity:1,unitCost:1000},
   {ingredientId:ingredient(PICKS).id,presentationCode:'CAJA1000',quantity:1,unitCost:10000},
   {ingredientId:ingredient(WRAPS).id,presentationCode:'PACK100',quantity:2,unitCost:1500},
  ],
 });
 assert.equal(purchase.items.length,10);
 assert.equal(Number((await getI(PICKS)).currentStock),initialPicks+1100);
 assert.equal(Number((await getI(WRAPS)).currentStock),initialWraps+200);
 assert.equal(await db.inventoryMovement.count({where:{type:'PURCHASE',referenceId:purchase.id}}),10);
 const buyRows=await db.purchaseItem.findMany({where:{purchaseId:purchase.id}});
 assert.equal(buyRows.find(p=>p.ingredientId===ingredient(PICKS).id&&p.presentationCode==='CAJA1000')?.stockQuantity?.toNumber(),1000);
 console.log('PHASE6_PURCHASE_PACKAGE100_BOX1000_WRAPPERS_PACK100_KARDEX_10_PASS');

 const available=await post('/catalog/availability/individual',{productIds:comboIds,channel:'PARA_LLEVAR'}) as Array<{available: boolean}>;
 assert.ok(available.every((row)=>row.available));
 const cash=await post('/cash-register/open',{openingAmount:50000,notes:'CAJA FICTICIA FASE6'});
 assert.equal(cash.status,'OPEN');
 const pay=await db.paymentMethod.findFirstOrThrow({where:{code:'cash'}});
 const charge=(a:number)=>[{paymentMethodId:pay.id,amount:a,receivedAmount:a,changeAmount:0}];
 const amount=(...codes:string[])=>codes.reduce((sum,code)=>sum+Number(product(code).salePrice),0);

 // Doble Todo = two patties but only ONE bread/burger: 1 palillo.
 // 2x1 = TWO breads/burgers: 2 palillos; both MESA no wrapper.
 const mesaValue=amount('CMB-DOS-POR-UNO','CMB-DOBLE-TODO');
 const mesa=await post('/sales',{channel:'MESA',items:[
  {productId:product('CMB-DOS-POR-UNO').id,quantity:1},
  {productId:product('CMB-DOBLE-TODO').id,quantity:1},
 ],payments:charge(mesaValue),notes:'FASE6 MESA NO ENVASE'});
 assert.equal(mesa.status,'PAID');
 assert.equal(Number((await getI(PICKS)).currentStock),initialPicks+1097);
 assert.equal(Number((await getI(WRAPS)).currentStock),initialWraps+200);
 const mesaDebits=await db.saleInventoryDebit.findMany({where:{saleId:mesa.id}});
 assert.equal(mesaDebits.filter(d=>d.ingredientId===ingredient(PICKS).id).reduce((a,b)=>a+Number(b.quantity),0),3);
 assert.equal(mesaDebits.filter(d=>d.ingredientId===ingredient(WRAPS).id).length,0);
 console.log('PHASE6_DOBLE_TODO_ONE_PICK_2X1_TWO_PICKS_MESA_NO_WRAP_PASS');

 // Wrapper fails closed without changing any sale, cash, ingredient or evidence.
 const currentWraps=(await getI(WRAPS)).currentStock;
 await db.ingredient.update({where:{id:ingredient(WRAPS).id},data:{currentStock:0}});
 const saleCountBefore=await db.sale.count();
 const meatBefore=(await getI('INS-CARNE-HAMB-100G')).currentStock;
 const pickCurrent=(await getI(PICKS)).currentStock;
 const outboundBlocked=await post('/catalog/availability',{channel:'PARA_LLEVAR',items:[
  {productId:product('CMB-MAXY-FAMILY').id,quantity:1},
 ]});
 assert.equal(outboundBlocked[0].available,false);
 assert.ok(outboundBlocked[0].missingNames.includes(ingredient(WRAPS).name));
 const stillMesa=await post('/catalog/availability/individual',{channel:'MESA',productIds:[
  product('CMB-MAXY-FAMILY').id,
 ]});
 assert.equal(stillMesa[0].available,true);
 const attempt=await post('/sales',{channel:'PARA_LLEVAR',items:[
  {productId:product('CMB-MAXY-FAMILY').id,quantity:1},
 ],payments:charge(Number(product('CMB-MAXY-FAMILY').salePrice))},400);
 assert.equal(attempt.statusCode,400);
 assert.equal(await db.sale.count(),saleCountBefore);
 assert.equal((await getI(PICKS)).currentStock.toString(),pickCurrent.toString());
 assert.equal((await getI('INS-CARNE-HAMB-100G')).currentStock.toString(),meatBefore.toString());
 await db.ingredient.update({where:{id:ingredient(WRAPS).id},data:{currentStock:currentWraps}});
 console.log('PHASE6_WRAPPER_STOCK_PRECHECK_MESA_UNAFFECTED_CHECKOUT_ATOMIC_ROLLBACK_PASS');

 // Maxy six burgers and Combo1 one burger. Neither extra meat nor fries
 // implies an extra hamburger, so no extra palillo/wrap.
 const outgoing=['CMB-MAXY-FAMILY','CMB-UNO-ZERO400','PRD-ADICION-CARNE-100G','PRD-PORCION-PAPAS-120G'];
 const outgoingValue=amount(...outgoing);
 const makeOutgoing=()=>outgoing.map(code=>({productId:product(code).id,quantity:1}));
 const takeaway=await post('/sales',{channel:'PARA_LLEVAR',items:makeOutgoing(),
  payments:charge(outgoingValue),notes:'VENTA PARA LLEVAR FICTICIA FASE6'});
 assert.equal(takeaway.status,'PAID');
 assert.equal(Number((await getI(PICKS)).currentStock),initialPicks+1090);
 assert.equal(Number((await getI(WRAPS)).currentStock),initialWraps+193);
 const debits=await db.saleInventoryDebit.findMany({where:{saleId:takeaway.id}});
 assert.equal(debits.filter(d=>d.ingredientId===ingredient(PICKS).id).reduce((a,b)=>a+Number(b.quantity),0),7);
 assert.equal(debits.filter(d=>d.ingredientId===ingredient(WRAPS).id).reduce((a,b)=>a+Number(b.quantity),0),7);
 assert.equal(debits.filter(d=>d.ingredientId===ingredient('INS-PAN-HAMB-1U').id).reduce((a,b)=>a+Number(b.quantity),0),7);
 console.log('PHASE6_MAXY6_COMBO1_1_ADDITIONS0_TAKEAWAY_7_PICKS_7_WRAPS_PASS');

 const conversion=await post(`/sales/${takeaway.id}/convert-to-order`,{
  type:'COUNTER',reason:'Correccion de orden solo en ensayo de fase seis',
 });
 assert.equal(conversion.success,true);
 assert.equal(await db.saleInventoryReversal.count({where:{debit:{saleId:takeaway.id}}}),debits.length);
 assert.equal(Number((await getI(PICKS)).currentStock),initialPicks+1097);
 assert.equal(Number((await getI(WRAPS)).currentStock),initialWraps+200);
 const orderId=conversion.orderTicket.id;
 const ticket=await get(`/orders/${orderId}`);
 const orderPaid=await post(`/orders/${orderId}/checkout`,{
  expectedRevision:ticket.revision,payments:charge(outgoingValue),
 });
 assert.equal(orderPaid.order.status,'PAID');
 // COUNTER on conversion intentionally has no delivery wrappers; physically
 // the order is now served at counter. Palillos still consumed exactly once.
 assert.equal(Number((await getI(PICKS)).currentStock),initialPicks+1090);
 assert.equal(Number((await getI(WRAPS)).currentStock),initialWraps+200);
 const reopened=await post(`/orders/${orderId}/reopen`,{
  reason:'Revisar devolucion palillos y empaques del pedido corregido',
  expectedSaleId:orderPaid.sale.id,
 });
 assert.equal(reopened.orderTicket.status,'OPEN');
 assert.equal(Number((await getI(PICKS)).currentStock),initialPicks+1097);
 assert.equal(Number((await getI(WRAPS)).currentStock),initialWraps+200);
 const second=await post(`/orders/${orderId}/checkout`,{
  payments:charge(outgoingValue),
 });
 assert.equal(second.order.status,'PAID');
 assert.equal(Number((await getI(PICKS)).currentStock),initialPicks+1090);
 assert.equal(Number((await getI(WRAPS)).currentStock),initialWraps+200);
 console.log('PHASE6_TAKEAWAY_TO_COUNTER_CONVERSION_RESTORES_WRAPS_REOPEN_PICKS_PASS');

 // Counter still needs palillo, never wrapper.
 const counterAmount=amount('CMB-UNO-ZERO400');
 const counter=await post('/sales',{channel:'MOSTRADOR',items:[{
  productId:product('CMB-UNO-ZERO400').id,quantity:1,
 }],payments:charge(counterAmount)});
 assert.equal(counter.status,'PAID');
 assert.equal(Number((await getI(PICKS)).currentStock),initialPicks+1089);
 assert.equal(Number((await getI(WRAPS)).currentStock),initialWraps+200);
 const expectedCash=50000+mesaValue+outgoingValue+counterAmount;
 const checklist=await get(`/cash-register/close-checklist?actualAmount=${expectedCash}`);
 assert.equal(checklist.canClose,true,JSON.stringify(checklist.blockers));
 assert.equal(Number(checklist.expectedAmount),expectedCash);
 const closure=await post('/cash-register/close',{actualAmount:expectedCash,notes:'CIERRE AISLADO FASE6'});
 assert.equal(closure.status,'CLOSED');
 assert.equal(Number(closure.difference),0);
 assert.equal(await db.sale.count(),first.sales+5);
 assert.equal(await db.orderTicket.count(),first.orders+1);
 assert.equal(await db.purchase.count(),first.purchases+1);
 console.log('PHASE6_CASH_CLOSE_ZERO_DIFFERENCE_AFTER_CONVERSION_RECHECKOUT_PASS',JSON.stringify({
  picksPurchased:1100,netPicksUsed:11,remainingPicks:initialPicks+1089,wrappersPurchased:200,
  remainingWrappers:initialWraps+200,convertedTakeawayWrappersRestored:7,receiptCash:expectedCash,
  cashDifference:0,realDevelopmentUnchanged:true,
 }));
}
main().catch(e=>{console.error('PHASE6_REAL_HTTP_E2E_FAILED',e?.stack??e);process.exitCode=1;})
.finally(async()=>{if(app)await closeTestApp(app);});
