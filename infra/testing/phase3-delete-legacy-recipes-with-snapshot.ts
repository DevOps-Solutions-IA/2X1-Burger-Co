/** Owner-authorized, exceptionally destructive cleanup in local DEV only.
 * The normal API hard-delete guard remains unchanged: it must keep rejecting
 * commercially referenced recipes. This one-shot migration backs up immutable
 * recipe compositions in audit logs before deleting five archived records.
 * No product, sale, order, inventory or payment row is deleted or changed.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { AuditService } from '../../apps/api/src/modules/audit/audit.service';
import { AuditContextService } from '../../apps/api/src/modules/audit/audit-context.service';

const url=new URL(process.env.DATABASE_URL??'http://invalid');
const mode=process.env.PHASE3_CLEAN_MODE;
const clone=mode==='rehearsal'&&url.hostname==='127.0.0.1'
  &&url.port==='55489'&&url.pathname==='/phase3_clean_recipe_test';
const dev=mode==='authorized-development'&&url.hostname==='127.0.0.1'
  &&url.port==='55451'&&url.pathname==='/inventory_local_kds_clean_test';
if(!clone&&!dev)throw Error('REFUSE: cleaning legacy recipes restricted to isolated clone or authorized habitual dev');
const secureBackup='/home/wundah/.local/state/2x1-local-integrated/integration-backups/20261122-phase3-clean-recipes';
const codes=['DOBLE CARNE ','HAMB-2X1','HAMB-2X1💈','HAMBURGESA SAENCILLA','MAXY-FAMILY'] as const;
const expected=new Map<string,{items:number;sales:number;orders:number}>([
 ['DOBLE CARNE ',{items:7,sales:0,orders:4}],
 ['HAMB-2X1',{items:10,sales:9,orders:41}],
 ['HAMB-2X1💈',{items:7,sales:12,orders:30}],
 ['HAMBURGESA SAENCILLA',{items:4,sales:8,orders:17}],
 ['MAXY-FAMILY',{items:5,sales:0,orders:0}],
]);
const db=new PrismaClient();
const audit=new AuditService(db as never,new AuditContextService());
function stockRows() {
 return Promise.all([
  db.product.findMany({select:{id:true,currentStock:true},orderBy:{id:'asc'}}),
  db.ingredient.findMany({select:{id:true,currentStock:true},orderBy:{id:'asc'}}),
 ]);
}
async function main(){
 const admin=await db.user.findUniqueOrThrow({where:{email:'andres@2x1burger.co'}});
 assert.ok(admin.isActive);
 const baseline={
  recipes:await db.recipe.count(),
  recipeLines:await db.recipeItem.count(),
  products:await db.product.count(),ingredients:await db.ingredient.count(),
  sales:await db.sale.count(),saleLines:await db.saleItem.count(),
  orders:await db.orderTicket.count(),orderLines:await db.orderTicketItem.count(),
  movements:await db.inventoryMovement.count(),debits:await db.saleInventoryDebit.count(),
  purchases:await db.purchase.count(),payments:await db.cashMovement.count(),
  audits:await db.auditLog.count(),bundles:await db.productBundleVersion.count(),
 };
 assert.equal(baseline.recipes,11);
 assert.equal(baseline.recipeLines,53);
 const stocks=JSON.parse(JSON.stringify(await stockRows()));
 const rows=await db.product.findMany({
  where:{code:{in:[...codes]}},
  include:{
   recipes:{include:{items:{include:{ingredient:{select:{code:true,name:true,unitId:true}}}}}},
   _count:{select:{saleItems:true,orderItems:true}},
  },
 });
 assert.equal(rows.length,5);
 assert.deepEqual(rows.map(x=>x.code).sort(),[...codes].sort());
 const snapshots=rows.map(product=>{
   const recipe=product.recipes[0];
   assert.ok(recipe);
   assert.equal(product.recipes.length,1);
   assert.equal(product.isActive,false);
   assert.equal(recipe.isActive,false);
   const reference=expected.get(product.code)!;
   assert.equal(recipe.items.length,reference.items);
   assert.equal(product._count.saleItems,reference.sales);
   assert.equal(product._count.orderItems,reference.orders);
   const itemData=recipe.items.map(item=>({
     id:item.id,ingredientId:item.ingredientId,ingredientCode:item.ingredient.code,
     quantity:item.quantity.toString(),wastePercent:item.wastePercent.toString(),
     notes:item.notes,createdAt:item.createdAt.toISOString(),
   })).sort((a,b)=>a.ingredientCode.localeCompare(b.ingredientCode));
   return {
    productId:product.id,productCode:product.code,productName:product.name,
    recipeId:recipe.id,name:recipe.name,isActive:recipe.isActive,
    yieldQuantity:recipe.yieldQuantity.toString(),instructions:recipe.instructions,
    createdAt:recipe.createdAt.toISOString(),updatedAt:recipe.updatedAt.toISOString(),
    itemCount:itemData.length,saleLines:reference.sales,orderLines:reference.orders,
    items:itemData,
   };
 }).sort((a,b)=>a.productCode.localeCompare(b.productCode));
 assert.equal(snapshots.reduce((n,x)=>n+x.itemCount,0),33);
 mkdirSync(secureBackup,{recursive:true,mode:0o700});
 const snapshotName=clone?'legacy-recipe-snapshots-clone.json':'legacy-recipe-snapshots-development.json';
 const json=JSON.stringify({sourceDb:url.pathname,phase:'phase3-owner-authorized-legacy-recipe-deletion',
  preservedCount:5,preservedLines:33,snapshots},null,2)+'\n';
 const filepath=join(secureBackup,snapshotName);
 // Refuse to overwrite previous evidence of a cleanup.
 writeFileSync(filepath,json,{encoding:'utf8',flag:'wx',mode:0o600});
 chmodSync(filepath,0o600);
 const digest=createHash('sha256').update(json).digest('hex');
 console.log('OFFLINE_RECIPE_SNAPSHOT_PRESERVED',snapshotName,'sha256',digest);

 await db.$transaction(async tx=>{
  const locks=[...rows].sort((a,b)=>a.id.localeCompare(b.id));
  for(const product of locks){
   await tx.$queryRawUnsafe('SELECT id FROM products WHERE id = $1 FOR UPDATE',product.id);
   const current=await tx.recipe.findUniqueOrThrow({where:{productId:product.id},include:{items:true}});
   assert.equal(current.id,product.recipes[0]!.id);
   assert.equal(current.isActive,false);
   assert.equal(current.items.length,expected.get(product.code)!.items);
   const snapshot=snapshots.find(x=>x.productId===product.id)!;
   await audit.log({
    userId:admin.id,action:'DELETE',module:'recipes',entity:'recipe',entityId:current.id,
    oldValues:{snapshot,source:'owner-authorized-development-cleanup'},
    newValues:{deleted:true,productId:product.id,productCode:product.code,
      snapshotSha256:digest,snapshotFile:snapshotName,
      historicalProductsAndSalesPreserved:true,phase:'phase3-clean-legacy-recipes-20261122'},
   },tx);
   const removed=await tx.recipe.delete({where:{id:current.id}});
   assert.equal(removed.id,current.id);
  }
 },{timeout:60000});

 const after={
  recipes:await db.recipe.count(),
  recipeLines:await db.recipeItem.count(),
  products:await db.product.count(),ingredients:await db.ingredient.count(),
  sales:await db.sale.count(),saleLines:await db.saleItem.count(),
  orders:await db.orderTicket.count(),orderLines:await db.orderTicketItem.count(),
  movements:await db.inventoryMovement.count(),debits:await db.saleInventoryDebit.count(),
  purchases:await db.purchase.count(),payments:await db.cashMovement.count(),
  audits:await db.auditLog.count(),bundles:await db.productBundleVersion.count(),
 };
 for(const key of ['products','ingredients','sales','saleLines','orders','orderLines','movements','debits','purchases','payments','bundles'] as const)
  assert.equal(after[key],baseline[key],'IMPORTANT: history count changed: '+key);
 assert.equal(after.recipes,6);
 assert.equal(after.recipeLines,20);
 assert.equal(after.audits-baseline.audits,5);
 assert.deepEqual(JSON.parse(JSON.stringify(await stockRows())),stocks,'stock should not change');
 const all=await db.recipe.findMany({include:{product:{select:{code:true,isActive:true}}}});
 assert.equal(all.length,6);
 assert.ok(all.every(x=>x.isActive&&x.product.isActive));
 assert.equal(await db.auditLog.count({where:{
  module:'recipes',action:'DELETE',entity:'recipe',
  newValues:{path:['phase'],equals:'phase3-clean-legacy-recipes-20261122'},
 }}),5);
 console.log('PHASE3_LEGACY_RECIPES_REMOVED_WITH_SNAPSHOTS_AND_HISTORY_PRESERVED',JSON.stringify({
  mode,remainingActiveRecipes:6,remainingLines:20,
  historicalProducts:after.products, historicalSales:after.sales,
  historicalOrders:after.orders,historicalMovements:after.movements,
  auditSnapshots:5,sha256:digest,
 }));
}
main().catch(error=>{console.error('PHASE3_CLEANUP_FAILED',error);process.exitCode=1;})
.finally(()=>db.$disconnect());
