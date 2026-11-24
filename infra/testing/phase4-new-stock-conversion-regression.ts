/** Phase 4: stock presentation conversions, purchases and ledger on throwaway PG only. */
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { PurchasesService } from '../../apps/api/src/modules/purchases/purchases.service';
import { AuditService } from '../../apps/api/src/modules/audit/audit.service';
import { AuditContextService } from '../../apps/api/src/modules/audit/audit-context.service';

const u=new URL(process.env.DATABASE_URL ?? 'http://invalid');
if(u.hostname!=='127.0.0.1'||u.port!=='55489'||u.pathname!=='/phase3_clean_recipe_test')
 throw Error('REFUSE: Phase 4 stock conversion regression only on isolated PostgreSQL');
const db=new PrismaClient();
async function run(){
 const user=await db.user.findUniqueOrThrow({where:{email:'andres@2x1burger.co'}});
 const cheddar=await db.ingredient.findUniqueOrThrow({where:{code:'INS-CENTURION-CHEDDAR-2270G-160U'}});
 const bacon=await db.ingredient.findUniqueOrThrow({where:{code:'INS-TOCINETA-AHUMADA-40U'}});
 const cola=await db.product.findUniqueOrThrow({where:{code:'PRD-COCA-ZERO-400ML'}});
 const pepsi=await db.product.findUniqueOrThrow({where:{code:'PRD-PEPSI-1500ML'}});
 assert.equal(cheddar.currentStock.toString(),'0');
 assert.equal(bacon.currentStock.toString(),'0');
 assert.equal(cola.currentStock.toString(),'0');
 assert.equal(pepsi.currentStock.toString(),'0');
 const before={
  sales:await db.sale.count(),orders:await db.orderTicket.count(),
  purchases:await db.purchase.count(), movements:await db.inventoryMovement.count(),
  recipe:await db.recipe.count(),
 };
 assert.equal(before.recipe,6);
 const service=new PurchasesService(db as never,
  new AuditService(db as never,new AuditContextService()));
 const purchase=await service.create({
  tempProviderName:'Proveedor ficticio de prueba Fase 4',
  notes:'SOLO ENSAYO CLONADO. No representa compra real.',
  items:[
   {ingredientId:cheddar.id,presentationCode:'BLOQUE160',quantity:1,unitCost:160000},
   {ingredientId:bacon.id,presentationCode:'PACK40',quantity:2,unitCost:80000},
   {productId:cola.id,quantity:3,unitCost:2000},
   {productId:pepsi.id,quantity:4,unitCost:4000},
  ],
 },user.id);
 assert.ok(purchase.id);
 const cheddarNow=await db.ingredient.findUniqueOrThrow({where:{id:cheddar.id}});
 const baconNow=await db.ingredient.findUniqueOrThrow({where:{id:bacon.id}});
 const colaNow=await db.product.findUniqueOrThrow({where:{id:cola.id}});
 const pepsiNow=await db.product.findUniqueOrThrow({where:{id:pepsi.id}});
 assert.equal(cheddarNow.currentStock.toString(),'160');
 assert.equal(baconNow.currentStock.toString(),'80');
 assert.equal(colaNow.currentStock.toString(),'3');
 assert.equal(pepsiNow.currentStock.toString(),'4');
 const lines=await db.purchaseItem.findMany({where:{purchaseId:purchase.id}});
 assert.equal(lines.length,4);
 const cheeseLine=lines.find(x=>x.ingredientId===cheddar.id)!;
 const baconLine=lines.find(x=>x.ingredientId===bacon.id)!;
 assert.equal(cheeseLine.presentationCode,'BLOQUE160');
 assert.equal(cheeseLine.stockQuantity?.toString(),'160');
 assert.equal(baconLine.presentationCode,'PACK40');
 assert.equal(baconLine.stockQuantity?.toString(),'80');
 const moves=await db.inventoryMovement.findMany({
  where:{referenceType:'purchase',referenceId:purchase.id},orderBy:{id:'asc'},
 });
 assert.equal(moves.length,4);
 assert.equal(moves.filter(x=>x.type==='PURCHASE').length,4);
 for(const move of moves) {
  assert.equal((!!move.ingredientId)!=(!!move.productId),true);
  assert.ok(move.quantity.greaterThan(0));
 }
 assert.equal(await db.purchase.count(),before.purchases+1);
 assert.equal(await db.inventoryMovement.count(),before.movements+4);
 assert.equal(await db.sale.count(),before.sales);
 assert.equal(await db.orderTicket.count(),before.orders);
 assert.equal(await db.recipe.count(),6);
 const confirmed=await db.ingredientPackageConversion.findMany({
  where:{ingredientId:{in:[cheddar.id,bacon.id]}},
 });
 assert.equal(confirmed.length,2);
 assert.ok(confirmed.every(x=>x.isVerified));
 console.log('PHASE4_NEW_STOCK_PACKAGE_PURCHASES_AND_LEDGER_ALL_PASS',JSON.stringify({
  purchasedCheddarBlocks:1,stockCheddarSlices:160,
  purchasedBaconPacks:2,stockBaconStrips:80,
  colaBottles:3,pepsiBottles:4,linkedKardexEntries:4,
  developmentUnchanged:true,
 }));
}
run().catch(e=>{console.error('PHASE4_CONVERSION_TEST_FAIL',e);process.exitCode=1;})
.finally(()=>db.$disconnect());
