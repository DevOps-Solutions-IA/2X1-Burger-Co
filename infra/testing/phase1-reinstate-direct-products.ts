/** Reverses only the 19 reversible stock-zero suspensions from the
 * 2026-11-22 Phase 1 audit. Source metadata and exact SKU allow-list
 * ensure no other archival reason is silently overridden.
 * No mutations allowed on production. */
import assert from 'node:assert/strict';
import { PrismaClient, ProductKind } from '@prisma/client';
import { AuditService } from '../../apps/api/src/modules/audit/audit.service';
import { AuditContextService } from '../../apps/api/src/modules/audit/audit-context.service';

const u=new URL(process.env.DATABASE_URL??'http://invalid');
const mode=process.env.PHASE1_REINSTATE_MODE;
const clone=mode==='rehearsal' && u.hostname==='127.0.0.1'
  && u.port==='55492' && u.pathname==='/phase1_catalog_undo_test';
const dev=mode==='authorized-development' && u.hostname==='127.0.0.1'
  && u.port==='55451' && u.pathname==='/inventory_local_kds_clean_test';
if(!clone&&!dev)throw Error('REFUSE non-approved database for catalog reinstatement');
const KEEP=['PRD-COCA-ZERO-400ML','PRD-PEPSI-1500ML'];
const REINSTATE=[
  'ABLU-600','AIN-LIM-600','BRISA','BETRAÑA MICHELLADA ','Betraña',
  'CACA2.5','CC-ORG-1500','CC-ORG-400','CLUBCOL-269','COLAPOLA-330',
  'Coca-Cola','EGO-FRU-355','GATORADE ','HIT','OMNI-FXMAN-355',
  'OMNI-FXNAR-355','POKER-330','POSTOBON','SODA',
];
const PHASE='Fase 1 depuración 21 productos sin existencias';
assert.equal(new Set(REINSTATE).size,19);
const db=new PrismaClient();

async function run(){
 const actor=await db.user.findUniqueOrThrow({where:{email:'andres@2x1burger.co'}});
 assert.equal(actor.isActive,true);
 const audit=new AuditService(db as never,new AuditContextService());
 const original={
  products:await db.product.count(),ingredients:await db.ingredient.count(),
  movements:await db.inventoryMovement.count(),sales:await db.sale.count(),
  orders:await db.orderTicket.count(),purchases:await db.purchase.count(),
  debits:await db.saleInventoryDebit.count(),audits:await db.auditLog.count(),
 };
 const result=await db.$transaction(async(tx)=>{
  const oldAudit=await tx.auditLog.findMany({
    where:{module:'products',entity:'product',action:'UPDATE',entityId:{in:[]}},
  });
  assert.equal(oldAudit.length,0);
  const catalog=await tx.product.findMany({
    where:{code:{in:[...KEEP,...REINSTATE]}},
    include:{category:{select:{slug:true}},_count:{
      select:{recipes:true,purchaseItems:true,saleItems:true,orderItems:true,
        movements:true,stockCounts:true,bundleVersions:true,bundleChildComponents:true,
        saleInventoryDebits:true},
    }},
  });
  assert.equal(catalog.length,21,'complete exact scoped catalog expected');
  for(const code of KEEP){
   const p=catalog.find(p=>p.code===code)!;
   assert.equal(p.isActive,true,'combo drink must remain active');
   assert.ok(p._count.bundleChildComponents>0,'combo drink must retain bundle reference');
  }
  const audited=await tx.auditLog.findMany({
   where:{module:'products',action:'UPDATE',entity:'product',
     entityId:{in:catalog.map(p=>p.id)}},
   select:{entityId:true,newValues:true,oldValues:true},
  });
  const confirmed=audited.filter(event=>{
   const n=event.newValues as Record<string,unknown>|null;
   return typeof n?.phase==='string'&&n.phase.startsWith(PHASE)&&n.isActive===false;
  });
  assert.equal(confirmed.length,19,'prior phase audit events must exist exactly once');
  assert.equal(new Set(confirmed.map(v=>v.entityId)).size,19);
  for(const code of REINSTATE){
   const product=catalog.find(p=>p.code===code);
   assert.ok(product,'missing product '+code);
   assert.equal(product.isActive,false,'must be archived now: '+code);
   assert.equal(product.kind,ProductKind.DIRECT_STOCK);
   assert.equal(product.trackStock,true);
   assert.equal(product.currentStock.toString(),'0');
   assert.ok(['bebidas','aguas'].includes(product.category.slug));
   assert.ok(Object.values(product._count).every(n=>n===0),'linked/history item: '+code);
   assert.ok(confirmed.some(event=>event.entityId===product.id),'not archived by this phase: '+code);
  }
  for(const code of REINSTATE){
   const product=catalog.find(p=>p.code===code)!;
   await tx.$queryRawUnsafe('SELECT id FROM products WHERE id = $1 FOR UPDATE',product.id);
   const locked=await tx.product.findUniqueOrThrow({where:{id:product.id}});
   assert.equal(locked.isActive,false);
   assert.equal(locked.currentStock.toString(),'0');
   await tx.product.update({where:{id:product.id},data:{isActive:true}});
   await audit.log({
    userId:actor.id,module:'products',entity:'product',entityId:product.id,
    action:'UPDATE',oldValues:{code,isActive:false},
    newValues:{code,isActive:true,
      reason:'Corrección de criterio: inventario vacío en desarrollo NO implica discontinuar producto. Las existencias se conciliarán con producción; sin alterarlas ahora.',
      phase:'Fase 1 reversión solicitada por propietario (stock cero no bloquea catálogo)'},
   },tx);
  }
  return {reinstated:REINSTATE.length,kept:[...KEEP],mode};
 },{timeout:60000});
 const current={
  products:await db.product.count(),ingredients:await db.ingredient.count(),
  movements:await db.inventoryMovement.count(),sales:await db.sale.count(),
  orders:await db.orderTicket.count(),purchases:await db.purchase.count(),
  debits:await db.saleInventoryDebit.count(),audits:await db.auditLog.count(),
 };
 for(const key of ['products','ingredients','movements','sales','orders','purchases','debits'] as const){
  assert.equal(current[key],original[key],'forbidden historical change '+key);
 }
 assert.equal(current.audits-original.audits,19);
 assert.equal(await db.product.count({
   where:{code:{in:[...KEEP,...REINSTATE]},isActive:true},
 }),21);
 console.log('PHASE1_STOCK_ZERO_ARCHIVE_REVERSED_SUCCESSFULLY',JSON.stringify({
  ...result,zeroProductStocksAdded:0,historyPreserved:true,auditEvents:19,
 }));
}
run().catch(e=>{console.error('PHASE1_REINSTATE_FAILED',e);process.exitCode=1;})
  .finally(()=>db.$disconnect());
