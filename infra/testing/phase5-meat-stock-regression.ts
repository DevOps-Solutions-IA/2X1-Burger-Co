import assert from 'node:assert/strict';
import { Prisma, PrismaClient } from '@prisma/client';
import { prelockSaleCartResources, consumeSaleItemStock } from '../../apps/api/src/modules/sales/sale-stock-evidence';

const url = new URL(process.env.DATABASE_URL ?? 'http://invalid');
if (url.hostname!=='127.0.0.1'||url.port!=='55494'||url.pathname!=='/phase5_products_audit_test')
 throw Error('Only Phase5 cloned DB is authorized for inventory tests');
const db = new PrismaClient();
const d=(n:string|number)=>new Prisma.Decimal(n);
class IntentionalRollback extends Error {}
async function main(){
 const addition=await db.product.findUniqueOrThrow({where:{code:'PRD-ADICION-CARNE-100G'},
  include:{recipes:{include:{items:{include:{ingredient:true}}}}}});
 const combo=await db.product.findUniqueOrThrow({where:{code:'CMB-UNO-ZERO400'},
  include:{recipes:{include:{items:{include:{ingredient:true}}}}}});
 const admin=await db.user.findUniqueOrThrow({where:{email:'andres@2x1burger.co'}});
 const meat=await db.ingredient.findUniqueOrThrow({where:{code:'INS-CARNE-HAMB-100G'}});
 assert.equal(meat.currentStock.toString(),'0');
 assert.equal(addition.kind,'PREPARED');
 assert.equal(addition.recipes.length,1);
 assert.equal(addition.recipes[0]?.items.length,1);
 assert.equal(addition.recipes[0]?.items[0]?.ingredientId,meat.id);
 assert.equal(addition.recipes[0]?.items[0]?.quantity.toString(),'1');
 const baseline={
  movements:await db.inventoryMovement.count(),
  meat:meat.currentStock.toString(),
  newDebits:await db.saleInventoryDebit.count(),
  sales:await db.sale.count(),
 };
 await assert.rejects(async()=>{
  await db.$transaction(async tx=>{
   await prelockSaleCartResources(tx,[{productId:addition.id,quantity:1}]);
   await consumeSaleItemStock(tx,addition,d(1),admin.id,'phase5-fake-sale-rollback','phase5-fake-item');
  });
 }, /Stock insuficiente para el insumo/);
 assert.equal((await db.ingredient.findUniqueOrThrow({where:{id:meat.id}})).currentStock.toString(),'0');
 console.log('PHASE5_ADDITION_REJECTS_MISSING_STOCK_PASS');

 const stockFixtures=[
  ['INS-CARNE-HAMB-100G',3],['INS-PAN-HAMB-1U',3],
  ['INS-CENTURION-CHEDDAR-2270G-160U',3],['INS-TOCINETA-AHUMADA-40U',3],
  ['INS-PAPAS-GRAMO',240],
 ] as const;
 async function stage(tx:Prisma.TransactionClient,meatStock:number){
  for(const [code,quantity] of stockFixtures)
   await tx.ingredient.update({where:{code},data:{currentStock:code==='INS-CARNE-HAMB-100G'?meatStock:quantity}});
  await tx.product.update({where:{code:'PRD-COCA-ZERO-400ML'},data:{currentStock:2}});
 }
 await assert.rejects(async()=>{
  await db.$transaction(async tx=>{
   await stage(tx,3);
   await prelockSaleCartResources(tx,[{productId:combo.id,quantity:1},{productId:addition.id,quantity:1}]);
   const first=await consumeSaleItemStock(tx,combo,d(1),admin.id,'phase5-rollback-sale','combo-line');
   const second=await consumeSaleItemStock(tx,addition,d(1),admin.id,'phase5-rollback-sale','addition-line');
   assert.equal(first.debits.length,6);
   assert.equal(second.debits.length,1);
   const beef=[...first.debits,...second.debits].filter(entry=>entry.ingredientId===meat.id);
   assert.equal(beef.length,2);
   assert.equal(beef.reduce((sum,entry)=>sum+entry.quantity.toNumber(),0),2);
   assert.equal((await tx.ingredient.findUniqueOrThrow({where:{id:meat.id}})).currentStock.toString(),'1');
   assert.equal((await tx.ingredient.findUniqueOrThrow({where:{code:'INS-PAPAS-GRAMO'}})).currentStock.toString(),'120');
   assert.equal((await tx.product.findUniqueOrThrow({where:{code:'PRD-COCA-ZERO-400ML'}})).currentStock.toString(),'1');
   assert.equal(await tx.inventoryMovement.count({where:{referenceId:'phase5-rollback-sale'}}),7);
   throw new IntentionalRollback();
  });
 },IntentionalRollback);
 console.log('PHASE5_COMBO_PLUS_MEAT_DEBITS_TWO_BEEF_SEVEN_MOVEMENTS_PASS');
 await assert.rejects(async()=>{
  await db.$transaction(async tx=>{
   await stage(tx,1);
   await prelockSaleCartResources(tx,[{productId:combo.id,quantity:1},{productId:addition.id,quantity:1}]);
   await consumeSaleItemStock(tx,combo,d(1),admin.id,'phase5-oversell-sale','combo-line');
   await consumeSaleItemStock(tx,addition,d(1),admin.id,'phase5-oversell-sale','addition-line');
  });
 },/Stock insuficiente para el insumo/);
 assert.equal((await db.ingredient.findUniqueOrThrow({where:{id:meat.id}})).currentStock.toString(),baseline.meat);
 assert.equal(await db.inventoryMovement.count(),baseline.movements);
 assert.equal(await db.saleInventoryDebit.count(),baseline.newDebits);
 assert.equal(await db.sale.count(),baseline.sales);
 console.log('PHASE5_CART_OVERSALE_ROLLS_BACK_ALL_DEBITS_PASS');
 console.log('PHASE5_CLONE_DATABASE_UNCHANGED_AFTER_STOCK_EVIDENCE_TESTS');
}
main().catch(e=>{console.error('PHASE5_STOCK_REGRESSION_FAIL',e);process.exitCode=1;})
 .finally(()=>db.$disconnect());
