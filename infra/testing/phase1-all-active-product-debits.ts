/**
 * Phase 1: exhaustive sale stock engine regression for every ACTIVE product.
 * Every simulation is rolled back atomically. Does NOT use fake development
 * prices as correctness criteria. NEVER run outside disposable clone.
 */
import assert from 'node:assert/strict';
import { Prisma, PrismaClient, ProductKind } from '@prisma/client';
import { prelockSaleCartResources, consumeSaleItemStock } from
  '../../apps/api/src/modules/sales/sale-stock-evidence';

const u=new URL(process.env.DATABASE_URL??'http://invalid');
if(u.hostname!=='127.0.0.1'||u.port!=='55492'||u.pathname!=='/phase1_catalog_undo_test')
  throw Error('REFUSE - exhaustive stock tests run only on isolated clone');
const db=new PrismaClient();
const decimal=(value:string|number)=>new Prisma.Decimal(value);
class DeliberateRollback extends Error {}

// Compare the required consumption to the recipe/bundle rows independently.
async function main(){
 const admin=await db.user.findUniqueOrThrow({where:{email:'andres@2x1burger.co'}});
 const all=await db.product.findMany({where:{isActive:true},include:{
   recipes:{include:{items:{include:{ingredient:true}}}},
   bundleVersions:{where:{isActive:true},include:{components:{include:{product:true}}}},
 },orderBy:{code:'asc'}});
 const direct=all.filter(p=>p.kind===ProductKind.DIRECT_STOCK);
 const prepared=all.filter(p=>p.kind===ProductKind.PREPARED);
 assert.equal(all.length,27);
 assert.equal(direct.length,21);
 assert.equal(prepared.length,6);
 assert.ok(direct.every(p=>p.trackStock));
 assert.ok(prepared.every(p=>!p.trackStock));
 const before={
   productStocks:await db.product.findMany({select:{id:true,currentStock:true},orderBy:{id:'asc'}}),
   ingredientStocks:await db.ingredient.findMany({select:{id:true,currentStock:true},orderBy:{id:'asc'}}),
   movements:await db.inventoryMovement.count(),
   debits:await db.saleInventoryDebit.count(),
   sales:await db.sale.count(),
 };
 const results:Array<{code:string;kind:string;ingredients:string;bundle:string;movements:number}>=[];
 for(const product of all){
  // Verify empty stock rejects *every* sale, without inventing a purchase.
  await assert.rejects(async()=>db.$transaction(async tx=>{
   await prelockSaleCartResources(tx,[{productId:product.id,quantity:1}]);
   await consumeSaleItemStock(tx,product,decimal(1),admin.id,
     'phase1-rejection-only-'+product.id,'reject-'+product.id);
  }),/Stock insuficiente/);
  // Every transactional write below MUST be rolled back, including fixture stocks.
  await assert.rejects(async()=>db.$transaction(async tx=>{
   const quantities=new Map<string,Prisma.Decimal>();
   if(product.kind===ProductKind.DIRECT_STOCK){
     await tx.product.update({where:{id:product.id},data:{currentStock:3}});
     await prelockSaleCartResources(tx,[{productId:product.id,quantity:1}]);
     const output=await consumeSaleItemStock(tx,product,decimal(1),admin.id,
       'phase1-engine-test-only-'+product.id,'line-'+product.id);
     assert.equal(output.debits.length,1,'direct product must debit once '+product.code);
     const debit=output.debits[0]!;
     assert.equal(debit.productId,product.id);
     assert.equal(debit.quantity.toString(),'1');
     assert.equal((await tx.product.findUniqueOrThrow({where:{id:product.id}})).currentStock.toString(),'2');
     const movement=await tx.inventoryMovement.findUniqueOrThrow({where:{id:debit.inventoryMovementId}});
     assert.equal(movement.type,'SALE');
     assert.equal(movement.quantity.toString(),'-1');
     assert.equal(movement.balanceAfter.toString(),'2');
     assert.equal(movement.referenceType,'sale');
     results.push({code:product.code,kind:'DIRECT_STOCK',ingredients:'-',bundle:'-',
       movements:output.debits.length});
   }else{
     const recipe=product.recipes.filter(r=>r.isActive);
     assert.equal(recipe.length,1,'one active recipe '+product.code);
     assert.ok(recipe[0]!.items.length>0,'no ingredients for '+product.code);
     assert.ok(recipe[0]!.yieldQuantity.greaterThan(0));
     const bundle=product.bundleVersions;
     assert.ok(bundle.length<=1,'no duplicate bundle versions '+product.code);
     if(product.requiresBundle)assert.equal(bundle.length,1,'required bundle missing '+product.code);
     for(const line of recipe[0]!.items){
       assert.equal(line.ingredient.isActive,true,'inactive recipe ingredient '+product.code);
       const required=decimal(1).mul(line.quantity).div(recipe[0]!.yieldQuantity)
         .mul(decimal(1).add(line.wastePercent.div(100)))
         .toDecimalPlaces(3,Prisma.Decimal.ROUND_UP);
       quantities.set('ingredient:'+line.ingredientId,
          (quantities.get('ingredient:'+line.ingredientId)??decimal(0)).add(required));
       await tx.ingredient.update({where:{id:line.ingredientId},data:{currentStock:2000}});
     }
     for(const version of bundle)for(const child of version.components){
       assert.equal(child.product.isActive,true);
       assert.equal(child.product.kind,ProductKind.DIRECT_STOCK);
       assert.equal(child.product.trackStock,true);
       await tx.product.update({where:{id:child.productId},data:{currentStock:3}});
       quantities.set('product:'+child.productId,
         (quantities.get('product:'+child.productId)??decimal(0)).add(child.quantity));
     }
     await prelockSaleCartResources(tx,[{productId:product.id,quantity:1}]);
     const output=await consumeSaleItemStock(tx,product,decimal(1),admin.id,
       'phase1-engine-test-only-'+product.id,'line-'+product.id);
     assert.equal(output.debits.length,recipe[0]!.items.length+(bundle[0]?.components.length??0),
       'every ingredient and combo child should be debited exactly once '+product.code);
     const used=new Map<string,Prisma.Decimal>();
     for(const debit of output.debits){
       const key=debit.ingredientId?'ingredient:'+debit.ingredientId:'product:'+debit.productId;
       used.set(key,(used.get(key)??decimal(0)).add(debit.quantity));
       const movement=await tx.inventoryMovement.findUniqueOrThrow({
         where:{id:debit.inventoryMovementId},
       });
       assert.equal(movement.type,'SALE');
       assert.equal(movement.referenceType,'sale');
       assert.equal(movement.quantity.toString(),debit.quantity.neg().toString());
       const expectedStock=debit.ingredientId?decimal(2000).sub(debit.quantity):
         decimal(3).sub(debit.quantity);
       assert.equal(movement.balanceAfter.toString(),expectedStock.toString());
     }
     assert.deepEqual([...used.keys()].sort(),[...quantities.keys()].sort(),
       'resource identity not aligned with recipe '+product.code);
     for(const [key,qty] of quantities)
       assert.equal(used.get(key)?.toString(),qty.toString(),
         'resource quantity not aligned with recipe '+product.code+' / '+key);
     assert.equal(output.bundleVersionId,bundle[0]?.id??null);
     results.push({code:product.code,kind:'PREPARED',
       ingredients:recipe[0]!.items.map(i=>i.ingredient.code+':'+i.quantity).join(','),
       bundle:bundle.flatMap(v=>v.components.map(c=>c.product.code+':'+c.quantity)).join(',')||'-',
       movements:output.debits.length});
   }
   throw new DeliberateRollback();
  },{timeout:20000}),DeliberateRollback);
 }
 const after={
   productStocks:await db.product.findMany({select:{id:true,currentStock:true},orderBy:{id:'asc'}}),
   ingredientStocks:await db.ingredient.findMany({select:{id:true,currentStock:true},orderBy:{id:'asc'}}),
   movements:await db.inventoryMovement.count(),debits:await db.saleInventoryDebit.count(),
   sales:await db.sale.count(),
 };
 assert.deepEqual(JSON.parse(JSON.stringify(after)),JSON.parse(JSON.stringify(before)),
   'Testing must not change stocks or transaction history');
 for(const row of results)console.log('PRODUCT_STOCK_ENGINE_VALIDATED',JSON.stringify(row));
 console.log('ALL_27_ACTIVE_PRODUCTS_ZERO_STOCK_REJECTED_SUCCESSFULLY_PASS');
 console.log('ALL_27_ACTIVE_PRODUCTS_CORRECT_TRANSACTIONAL_STOCK_DEBIT_AND_ROLLBACK_PASS');
}
main().catch(e=>{console.error('ALL_PRODUCTS_STOCK_VALIDATION_FAILED',e);process.exitCode=1;})
 .finally(()=>db.$disconnect());
