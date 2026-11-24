/** Phase 5: Sofia catalogue must use canonical SKUs and AUTHORITATIVE stock.
 * Runs only in isolated phase5_e2e_test; never sends messages or payments.
 */
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import type { INestApplication } from '@nestjs/common';
import { createTestApp,closeTestApp } from './helpers/test-app';
import { SofiaCommercialCatalogService } from '../modules/sofia/catalog/sofia-commercial-catalog.service';

const u=new URL(process.env.DATABASE_URL??'http://invalid');
if(u.hostname!=='127.0.0.1'||u.port!=='55487'||u.pathname!=='/phase5_e2e_test'
 || process.env.NODE_ENV!=='test')throw Error('REFUSE: only isolated phase5 DB');
for(const key of ['SOFIA_PRODUCTION_ENABLED','SOFIA_AUTO_REPLY_ENABLED','WHATSAPP_QR_ALLOW_REAL_SEND']) {
 if(process.env[key]!=='false')throw Error('OUTBOUND_DISABLED_REQUIRED: '+key);
}
let app:INestApplication|undefined;
async function main(){
 const context=await createTestApp();app=context.app;
 const db=context.prisma as PrismaClient;
 const [id]=await db.$queryRaw<Array<{database:string}>>`SELECT current_database() AS database`;
 assert.equal(id?.database,'phase5_e2e_test');
 const catalog=app.get(SofiaCommercialCatalogService);
 const items=await catalog.listActiveItems();
 const offers=catalog.toAvailableOfferSnapshots(items);
 const expectedOffers=[
  ['maxi-family','CMB-MAXY-FAMILY'],
  ['2x1-hamburguesas','CMB-DOS-POR-UNO'],
  ['doble-todo','CMB-DOBLE-TODO'],
 ];
 for(const [slug,code] of expectedOffers){
  const row=items.find(x=>x.slug===slug);
  const product=await db.product.findUniqueOrThrow({where:{code}});
  assert.ok(row,slug);
  assert.equal(row.linkedProductId,product.id);
  assert.equal(row.availability,'AVAILABLE',slug);
  assert.equal(row.purchasable,true);
  assert.equal(row.price,Number(product.salePrice));
  assert.equal(offers.find(x=>x.slug===slug)?.linkedProductId,product.id);
 }
 assert.equal(offers.length,3,'only three confirmed modern offers may be sold');
 for(const [slug,code] of [
  ['carne-extra','PRD-ADICION-CARNE-100G'],
  ['papitas-adicionales','PRD-PORCION-PAPAS-120G'],
 ]){
  const product=await db.product.findUniqueOrThrow({where:{code}});
  const row=items.find(x=>x.slug===slug);
  assert.equal(row?.linkedProductId,product.id);
  assert.equal(row?.purchasable,true);
  assert.equal(row?.price,Number(product.salePrice));
 }
 for(const slug of ['hamburguesa-sencilla','tocineta','queso']) {
  assert.equal(items.find(x=>x.slug===slug)?.purchasable,false,slug);
  assert.equal(items.find(x=>x.slug===slug)?.price,null,slug);
 }
 console.log('PHASE5_SOFIA_CANONICAL_PRODUCT_LINKS_3_OFFERS_2_ADDITIONS_VALID_PASS');

 const meat=await db.ingredient.findUniqueOrThrow({where:{code:'INS-CARNE-HAMB-100G'}});
 const before=meat.currentStock;
 await db.ingredient.update({where:{id:meat.id},data:{currentStock:0}});
 try{
  const depleted=await catalog.listActiveItems();
  assert.equal(catalog.toAvailableOfferSnapshots(depleted).length,0);
  for(const slug of expectedOffers.map(x=>x[0])) {
   const x=depleted.find(o=>o.slug===slug);
   assert.equal(x?.availability,'CONFIGURATION_ONLY');
   assert.equal(x?.availabilityReason,'STOCK_UNAVAILABLE');
   assert.equal(x?.price,null);
  }
  const reason=await catalog.explainOffer('maxi-family');
  assert.match(reason,/no hay inventario suficiente/);
 }finally{
  await db.ingredient.update({where:{id:meat.id},data:{currentStock:before}});
 }
 assert.equal((await db.ingredient.findUniqueOrThrow({where:{id:meat.id}})).currentStock.toString(),before.toString());
 console.log('PHASE5_SOFIA_FAILS_CLOSED_WHEN_ONE_SHARED_INGREDIENT_IS_EMPTY_PASS');

 const drink=await db.product.findUniqueOrThrow({where:{code:'PRD-COCA-ZERO-400ML'}});
 const old=drink.currentStock;
 await db.product.update({where:{id:drink.id},data:{currentStock:0}});
 try{
  const drinks=await catalog.listAvailableBeverages();
  assert.ok(!drinks.some(x=>x.id===drink.id),'zero-stock Coca Zero must not be recommended');
 }finally{
  await db.product.update({where:{id:drink.id},data:{currentStock:old}});
 }
 assert.ok((await catalog.listAvailableBeverages()).some(x=>x.id===drink.id));
 console.log('PHASE5_SOFIA_DRINKS_REQUIRE_ACTUAL_STOCK_AND_RECOVER_AFTER_RESTOCK_PASS');
 console.log('PHASE5_SOFIA_INVENTORY_CONTRACT_ALL_PASS',{
  verifiedOffers:offers.length,verifiedAdditions:2,unavailablePolicies:3,
  noRealWhatsapp:true,noExternalPayments:true,
 });
}
main().catch(e=>{console.error('PHASE5_SOFIA_INTEGRATION_FAILED',e.stack??e);process.exitCode=1;})
.finally(async()=>{if(app)await closeTestApp(app);});
