/**
 * Actual delivery ticket -> POS checkout -> exact packaging debits -> reopen -> exact reversal.
 * Run ONLY in the isolated phase6_integration_test PostgreSQL.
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
const u=new URL(process.env.DATABASE_URL??'http://invalid');
if(u.hostname!=='127.0.0.1'||u.port!=='55487'||u.pathname!=='/phase6_integration_test'
  ||process.env.NODE_ENV!=='test')throw Error('REFUSE PHASE6 DELIVERY: isolated clone required');
for(const k of ['WHATSAPP_QR_ALLOW_REAL_SEND','SOFIA_PRODUCTION_ENABLED','SOFIA_AUTO_REPLY_ENABLED']){
 if(process.env[k]!=='false')throw Error('External integrations must be disabled');
}
let app:INestApplication|undefined;
async function main(){
 const context=await createTestApp();app=context.app;const db=context.prisma;
 const [identity]=await db.$queryRaw<Array<{database:string}>>`SELECT current_database() AS database`;
 assert.equal(identity?.database,'phase6_integration_test');
 const user=await db.user.findFirstOrThrow({where:{isActive:true,roles:{some:{role:{name:'admin'}}}}});
 const token=new JwtService().sign({sub:user.id,type:'access',sessionVersion:user.sessionVersion},
  {secret:process.env.JWT_ACCESS_SECRET!,expiresIn:'1h'});
 const api=request(app.getHttpServer());
 const post=async(path:string,body:Record<string,unknown>,expected=201)=>{
  const r=await api.post(path).set('Authorization','Bearer '+token).send(body);
  if(r.status!==expected)console.error(path,r.status,JSON.stringify(r.body).slice(0,1000));
  assert.equal(r.status,expected,path);return r.body;
 };
 const meat=await db.ingredient.findUniqueOrThrow({where:{code:'INS-CARNE-HAMB-100G'}});
 const pick=await db.ingredient.findUniqueOrThrow({where:{code:PICKS}});
 const wrap=await db.ingredient.findUniqueOrThrow({where:{code:WRAPS}});
 const maxy=await db.product.findUniqueOrThrow({where:{code:'CMB-MAXY-FAMILY'}});
 const pay=await db.paymentMethod.findFirstOrThrow({where:{code:'cash'}});
 const pickStart=Number(pick.currentStock),wrapStart=Number(wrap.currentStock),meatStart=Number(meat.currentStock);
 assert.ok(pickStart>=12&&wrapStart>=12&&meatStart>=12);
 const cash=await post('/cash-register/open',{openingAmount:20000,notes:'SOLO ENSAYO FASE6 DOMICILIO'});
 const unit=Number(maxy.salePrice);
 const order=await db.orderTicket.create({data:{
  number:'PHASE6-DOMI-'+Date.now(),type:'DELIVERY',status:'OPEN',
  createdById:user.id,cashSessionId:cash.id,
  customerName:'Persona ficticia de ensayo',deliveryReference:'Dirección ficticia solo prueba',
  deliveryPricingStatus:'LOCAL_FREE',deliveryRequiresManualQuote:false,
  deliveryFee:0,deliveryCalculationVersion:'phase6-isolated-test-quote',
  deliveryPricingBreakdown:{status:'LOCAL_FREE',calculationVersion:'phase6-isolated-test-quote',
   source:'ISOLATED_TEST_ONLY'},
  subtotal:unit,
  items:{create:{productId:maxy.id,quantity:1,unitPrice:unit,totalPrice:unit}},
 }});
 const charged=await post(`/orders/${order.id}/checkout`,{
  expectedRevision:order.revision,
  payments:[{paymentMethodId:pay.id,amount:unit,receivedAmount:unit,changeAmount:0}],
 });
 assert.equal(charged.order.status,'PAID');
 const sale=await db.sale.findUniqueOrThrow({where:{id:charged.sale.id}});
 assert.equal(sale.channel,'DOMICILIO');
 const debits=await db.saleInventoryDebit.findMany({where:{saleId:sale.id}});
 const quantity=(id:string)=>debits.filter(d=>d.ingredientId===id).reduce((sum,d)=>sum+Number(d.quantity),0);
 assert.equal(quantity(pick.id),6);
 assert.equal(quantity(wrap.id),6);
 assert.equal(Number((await db.ingredient.findUniqueOrThrow({where:{id:pick.id}})).currentStock),pickStart-6);
 assert.equal(Number((await db.ingredient.findUniqueOrThrow({where:{id:wrap.id}})).currentStock),wrapStart-6);
 console.log('PHASE6_REAL_DELIVERY_CHECKOUT_SIX_PICKS_SIX_WRAPPERS_PASS');
 const reopened=await post(`/orders/${order.id}/reopen`,{
  reason:'Devolucion de embalaje de ensayo para verificar Kardex',
  expectedSaleId:sale.id,
 });
 assert.equal(reopened.orderTicket.status,'OPEN');
 assert.equal(await db.saleInventoryReversal.count({where:{debit:{saleId:sale.id}}}),debits.length);
 assert.equal(Number((await db.ingredient.findUniqueOrThrow({where:{id:pick.id}})).currentStock),pickStart);
 assert.equal(Number((await db.ingredient.findUniqueOrThrow({where:{id:wrap.id}})).currentStock),wrapStart);
 const chargedAgain=await post(`/orders/${order.id}/checkout`,{
  payments:[{paymentMethodId:pay.id,amount:unit,receivedAmount:unit,changeAmount:0}],
 });
 assert.equal(chargedAgain.order.status,'PAID');
 assert.equal(Number((await db.ingredient.findUniqueOrThrow({where:{id:pick.id}})).currentStock),pickStart-6);
 assert.equal(Number((await db.ingredient.findUniqueOrThrow({where:{id:wrap.id}})).currentStock),wrapStart-6);
 const readiness=await api.get('/cash-register/close-checklist')
  .set('Authorization','Bearer '+token);
 assert.equal(readiness.status,200);
 assert.equal(readiness.body.canClose,true,JSON.stringify(readiness.body.blockers));
 assert.equal(Number(readiness.body.expectedAmount),20000+unit);
 const closed=await post('/cash-register/close',{actualAmount:20000+unit});
 assert.equal(closed.status,'CLOSED');
 assert.equal(Number(closed.difference),0);
 console.log('PHASE6_REAL_DELIVERY_REOPEN_REVERSAL_REPAY_CASH_ZERO_PASS',JSON.stringify({
  initialPickStock:pickStart,initialWrapStock:wrapStart,perMaxyPicks:6,perMaxyWraps:6,
  closingCash:20000+unit,closingDifference:0,onlyTestDatabase:true,
 }));
}
main().catch(e=>{console.error('PHASE6_DELIVERY_E2E_FAILED',e?.stack??e);process.exitCode=1;})
.finally(async()=>{if(app)await closeTestApp(app);});
