/**
 * Rehearsal-only checks: archived catalog visibility, one reversible activation,
 * transaction-safe refusal of selling an out-of-stock bundle component.
 */
import assert from 'node:assert/strict';
import { Prisma, PrismaClient } from '@prisma/client';
import { ProductsService } from '../../apps/api/src/modules/products/products.service';
import { AuditService } from '../../apps/api/src/modules/audit/audit.service';
import { AuditContextService } from '../../apps/api/src/modules/audit/audit-context.service';
import { consumeSaleItemStock } from '../../apps/api/src/modules/sales/sale-stock-evidence';

const dbUrl=new URL(process.env.DATABASE_URL??'http://invalid');
if(dbUrl.hostname!=='127.0.0.1'||dbUrl.port!=='55493'||dbUrl.pathname!=='/phase1_direct_zero_audit_test')
 throw Error('Rehearsal test forbidden outside isolated PostgreSQL clone');
const db=new PrismaClient();

async function main(){
 const audit=new AuditService(db as never,new AuditContextService());
 const products=new ProductsService(db as never,audit);
 const admin=await db.user.findUniqueOrThrow({where:{email:'andres@2x1burger.co'}});
 const before={
  sales:await db.sale.count(),orders:await db.orderTicket.count(),
  movements:await db.inventoryMovement.count(),purchases:await db.purchase.count(),
  totalProducts:await db.product.count(),
 };
 const all=await products.findAll(['products.update']);
 const sellable=await products.findSellable();
 const archivedCodes=['ABLU-600','AIN-LIM-600','BRISA','BETRAÑA MICHELLADA ',
  'Betraña','CACA2.5','CC-ORG-1500','CC-ORG-400','CLUBCOL-269','COLAPOLA-330',
  'Coca-Cola','EGO-FRU-355','GATORADE ','HIT','OMNI-FXMAN-355',
  'OMNI-FXNAR-355','POKER-330','POSTOBON','SODA'];
 assert.equal(archivedCodes.length,19);
 for(const code of archivedCodes)
  assert.ok(all.some(p=>p.code===code&&!p.isActive),'archive must remain administrable: '+code);
 for(const code of ['PRD-COCA-ZERO-400ML','PRD-PEPSI-1500ML']) {
  assert.ok(sellable.some(p=>p.code===code),'combo component accidentally hidden');
  assert.ok(all.some(p=>p.code===code&&p.isActive),'protected SKU must remain active');
 }
 for(const code of ['BRISA','GATORADE ','HIT','CC-ORG-400','CACA2.5','SODA']) {
  assert.ok(all.some(p=>p.code===code&&!p.isActive),'archived SKU must remain administrable');
  assert.ok(!sellable.some(p=>p.code===code),'archived SKU must be absent from operational POS catalog');
 }
 assert.equal(all.find(p=>p.code==='BRISA')?.name,'Agua Maracuyá');
 assert.equal(all.find(p=>p.code==='GATORADE ')?.name,'Gatorade');
 assert.equal(all.find(p=>p.code==='HIT')?.name,'Hit');
 console.log('PHASE1_ADMIN_CATALOG_PRESERVES_19_ARCHIVED_AND_POS_EXCLUDES_THEM_PASS');

 // Reactivation is tested only in disposable clone and reverted immediately.
 const drink=await db.product.findUniqueOrThrow({where:{code:'ABLU-600'}});
 await products.update(drink.id,{isActive:true},admin.id);
 assert.ok((await products.findSellable()).some(p=>p.code==='ABLU-600'));
 await products.update(drink.id,{isActive:false},admin.id);
 assert.equal((await db.product.findUniqueOrThrow({where:{id:drink.id}})).isActive,false);
 console.log('PHASE1_ARCHIVED_PRODUCT_CAN_BE_REACTIVATED_THROUGH_EXISTING_SERVICE_PASS');

 const direct=await db.product.findUniqueOrThrow({where:{code:'PRD-COCA-ZERO-400ML'}});
 assert.equal(direct.currentStock.toString(),'0');
 await assert.rejects(async()=>{
  await db.$transaction(async tx=>{
    await consumeSaleItemStock(tx,direct,new Prisma.Decimal(1),admin.id,'invalid-sandbox-sale','invalid-sandbox-item');
  });
 },/Stock insuficiente/);
 assert.equal((await db.product.findUniqueOrThrow({where:{id:direct.id}})).currentStock.toString(),'0');
 assert.equal(await db.inventoryMovement.count(),before.movements);
 console.log('PHASE1_ZERO_STOCK_COMBO_DRINK_CANNOT_BE_SOLD_OR_DEBITED_PASS');

 for(const key of ['sales','orders','movements','purchases','totalProducts'] as const) {
  const mapped={
   sales:await db.sale.count(),orders:await db.orderTicket.count(),
   movements:await db.inventoryMovement.count(),purchases:await db.purchase.count(),
   totalProducts:await db.product.count(),
  };
  assert.equal(mapped[key],before[key],'protected transaction data changed: '+key);
 }
 assert.equal(await db.product.count({
  where:{kind:'DIRECT_STOCK',isActive:true,currentStock:0,trackStock:true}
 }),2);
 console.log('PHASE1_REHEARSAL_REGRESSION_NO_HISTORIC_CHANGES_PASS');
}
main().catch(error=>{console.error('PHASE1_REGRESSION_FAILED',error);process.exitCode=1;})
.finally(()=>db.$disconnect());
