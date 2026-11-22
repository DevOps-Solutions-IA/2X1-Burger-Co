/** Phase 4 acceptance: real PostgreSQL isolated clone, no production and no habitual dev writes.
 * Purchases, package conversions, direct-product safety, counting, adjustments,
 * recipe stock deductions, atomic rollback and historical integrity.
 */
import assert from 'node:assert/strict';
import { Prisma, PrismaClient } from '@prisma/client';
import { PurchasesService } from '../../apps/api/src/modules/purchases/purchases.service';
import { InventoryService } from '../../apps/api/src/modules/inventory/inventory.service';
import { AuditService } from '../../apps/api/src/modules/audit/audit.service';
import { AuditContextService } from '../../apps/api/src/modules/audit/audit-context.service';
import { consumeSaleItemStock, prelockSaleCartResources } from '../../apps/api/src/modules/sales/sale-stock-evidence';

const url=new URL(process.env.DATABASE_URL??'http://invalid');
if(url.hostname!=='127.0.0.1'||url.port!=='55488'||url.pathname!=='/phase4_stock_qa_test')
  throw Error('PHASE4_REFUSE: only disposable isolated phase4_stock_qa_test permitted');
const db=new PrismaClient();
const audit=new AuditService(db as never,new AuditContextService());
const purchases=new PurchasesService(db as never,audit);
const inventory=new InventoryService(db as never,audit);
const dec=(n:number|string)=>new Prisma.Decimal(n);
class Rollback extends Error {}
type Resource={id:string;code:string;currentStock:Prisma.Decimal};

async function main(){
 const admin=await db.user.findUniqueOrThrow({where:{email:'andres@2x1burger.co'}});
 const getI=(code:string)=>db.ingredient.findUniqueOrThrow({where:{code}});
 const getP=(code:string)=>db.product.findUniqueOrThrow({where:{code}});
 const before={
  products:await db.product.count(),ingredients:await db.ingredient.count(),
  recipes:await db.recipe.count(),recipeItems:await db.recipeItem.count(),
  sales:await db.sale.count(),orders:await db.orderTicket.count(),
  movements:await db.inventoryMovement.count(),debits:await db.saleInventoryDebit.count(),
  purchases:await db.purchase.count(),stockCounts:await db.stockCountSession.count(),
 };
 assert.equal(before.recipes,6);
 assert.equal(before.recipeItems,20);
 assert.equal(before.sales,17);
 assert.equal(before.movements,220);
 assert.equal(before.purchases,0);
 const codes=[
  'INS-CARNE-HAMB-100G','INS-PAN-HAMB-1U',
  'INS-CENTURION-CHEDDAR-2270G-160U','INS-TOCINETA-AHUMADA-40U',
  'INS-PAPAS-GRAMO',
 ];
 for(const code of codes)assert.equal((await getI(code)).currentStock.toString(),'0');
 for(const code of ['PRD-COCA-ZERO-400ML','PRD-PEPSI-1500ML'])
   assert.equal((await getP(code)).currentStock.toString(),'0');
 console.log('PHASE4_BASELINE_5_INGREDIENTS_2_DIRECT_DRINKS_6_MODERN_RECIPES_PASS');

 const zeroSnapshot=async()=>({
  purchases:await db.purchase.count(),movements:await db.inventoryMovement.count(),
  suppliers:await db.supplier.count(),preparedStock:(await getP('CMB-UNO-ZERO400')).currentStock.toString(),
  zeroStock:(await getP('PRD-COCA-ZERO-400ML')).currentStock.toString(),
 });
 async function rejectPurchase(items:any[],label:string) {
  const snapshot=await zeroSnapshot();
  await assert.rejects(()=>purchases.create({
   tempProviderName:'Proveedor falso descartable '+label,
   notes:'SIMULACION SOLO CLON FASE4',
   items,
  },admin.id), /Solo puedes comprar productos activos|no existe o está inactivo|no tiene equivalencia verificada|excedería la capacidad/);
  assert.deepEqual(await zeroSnapshot(),snapshot,'rejected purchase must be fully atomic: '+label);
  console.log('PHASE4_REJECTS_INVALID_PURCHASE_ATOMIC',label);
 }
 const combo=await getP('CMB-UNO-ZERO400');
 const inactive=await getP('PEPSI');
 assert.equal(combo.kind,'PREPARED');
 assert.equal(inactive.isActive,false);
 await rejectPurchase([{productId:combo.id,quantity:1,unitCost:3000}],'prepared-combo');
 await rejectPurchase([{productId:inactive.id,quantity:1,unitCost:1000}],'archived-direct');
 await rejectPurchase([
  {ingredientId:(await getI('INS-PAN-HAMB-1U')).id,quantity:3,unitCost:1},
  {productId:combo.id,quantity:1,unitCost:3000},
 ],'mixed-valid-then-invalid-full-rollback');
 await rejectPurchase([{ingredientId:(await getI('INS-CENTURION-CHEDDAR-2270G-160U')).id,
  quantity:1,presentationCode:'UNKNOWN_PACK',unitCost:500}],'unverified-package');
 console.log('PHASE4_INVALID_PREPARED_ARCHIVED_AND_UNVERIFIED_PURCHASES_FULL_ROLLBACK_PASS');

 const ingredientData=await Promise.all(codes.map(getI));
 const getId=(code:string)=>ingredientData.find(x=>x.code===code)!.id;
 const cola=await getP('PRD-COCA-ZERO-400ML');
 const pepsi=await getP('PRD-PEPSI-1500ML');
 const purchase=await purchases.create({
  tempProviderName:'Proveedor ficticio de ensayo exclusivo del clon',
  notes:'NO ES UNA COMPRA REAL; prueba sobre base aislada fase4',
  items:[
   {ingredientId:getId('INS-CARNE-HAMB-100G'),quantity:20,unitCost:300},
   {ingredientId:getId('INS-PAN-HAMB-1U'),quantity:20,unitCost:100},
   {ingredientId:getId('INS-CENTURION-CHEDDAR-2270G-160U'),presentationCode:'BLOQUE160',quantity:1,unitCost:1600},
   {ingredientId:getId('INS-TOCINETA-AHUMADA-40U'),presentationCode:'PACK40',quantity:2,unitCost:400},
   {ingredientId:getId('INS-PAPAS-GRAMO'),quantity:2000,unitCost:1},
   {productId:cola.id,quantity:5,unitCost:300},
   {productId:pepsi.id,quantity:4,unitCost:400},
  ],
 },admin.id);
 assert.ok(purchase.id);
 const expected:Record<string,string>={
  'INS-CARNE-HAMB-100G':'20','INS-PAN-HAMB-1U':'20',
  'INS-CENTURION-CHEDDAR-2270G-160U':'160','INS-TOCINETA-AHUMADA-40U':'80',
  'INS-PAPAS-GRAMO':'2000',
 };
 for(const [code,quantity] of Object.entries(expected))
  assert.equal((await getI(code)).currentStock.toString(),quantity,'incorrect purchase conversion for '+code);
 assert.equal((await getP('PRD-COCA-ZERO-400ML')).currentStock.toString(),'5');
 assert.equal((await getP('PRD-PEPSI-1500ML')).currentStock.toString(),'4');
 const purchaseLines=await db.purchaseItem.findMany({where:{purchaseId:purchase.id}});
 assert.equal(purchaseLines.length,7);
 const cheddar=purchaseLines.find(x=>x.ingredientId===getId('INS-CENTURION-CHEDDAR-2270G-160U'))!;
 const bacon=purchaseLines.find(x=>x.ingredientId===getId('INS-TOCINETA-AHUMADA-40U'))!;
 assert.equal(cheddar.presentationCode,'BLOQUE160');
 assert.equal(cheddar.stockQuantity.toString(),'160');
 assert.equal(bacon.presentationCode,'PACK40');
 assert.equal(bacon.stockQuantity.toString(),'80');
 const purchaseMovements=await db.inventoryMovement.findMany({
  where:{referenceId:purchase.id,referenceType:'purchase'},
 });
 assert.equal(purchaseMovements.length,7);
 assert.ok(purchaseMovements.every(x=>x.type==='PURCHASE'&&x.quantity.greaterThan(0)));
 assert.equal(await db.inventoryMovement.count(),before.movements+7);
 console.log('PHASE4_SEVEN_LINE_PURCHASE_CHEDDAR_160_BACON_80_GRAMS_AND_DRINKS_LEDGER_PASS');

 // No individual direct product may exceed its numeric stock bound.
 const oldPepsi=(await getP('PRD-PEPSI-1500ML')).currentStock;
 await db.product.update({where:{id:pepsi.id},data:{currentStock:dec('9999999.999')}});
 await rejectPurchase([{productId:pepsi.id,quantity:1,unitCost:1}],'direct-product-overflow');
 await db.product.update({where:{id:pepsi.id},data:{currentStock:oldPepsi}});
 console.log('PHASE4_DIRECT_PRODUCT_OVERFLOW_REJECTS_WITH_NO_PARTIAL_PURCHASE_PASS');

 // Physical inventory count cannot target a prepared combo, even through a forged request.
 const countBefore=await db.stockCountSession.count();
 const movementBefore=await db.inventoryMovement.count();
 await assert.rejects(()=>inventory.createStockCount({
  scope:'PRODUCTS',notes:'COMBO INVALIDO SOLO CLON',
  items:[{itemType:'PRODUCT',itemId:combo.id,countedStock:2,reason:'Ensayo'}],
 },admin.id), /Solo se cuentan productos activos con inventario directo/);
 assert.equal(await db.stockCountSession.count(),countBefore);
 assert.equal(await db.inventoryMovement.count(),movementBefore);
 assert.equal((await getP('CMB-UNO-ZERO400')).currentStock.toString(),'0');
 await assert.rejects(()=>inventory.createAdjustment({
  productId:combo.id,quantity:3,reason:'INVALIDO SOLO CLON',
 },admin.id),/Solo puedes ajustar productos activos con inventario directo/);
 assert.equal(await db.inventoryMovement.count(),movementBefore);
 console.log('PHASE4_PREPARED_COMBO_CANNOT_GAIN_FICTITIOUS_STOCK_FROM_ADJUSTMENTS_OR_COUNTS_PASS');

 const counted=await inventory.createStockCount({
  scope:'PRODUCTS',notes:'CONTEO FICTICIO EN BASE AISLADA',
  items:[{itemType:'PRODUCT',itemId:pepsi.id,countedStock:6,reason:'CONTEO SIMULADO'}],
 },admin.id);
 assert.ok(counted.id);
 assert.equal((await getP(pepsi.code)).currentStock.toString(),'6');
 const countedMovement=await db.inventoryMovement.findFirstOrThrow({
  where:{productId:pepsi.id,referenceType:'CONTEO_FISICO'},
  orderBy:{occurredAt:'desc'},
 });
 assert.equal(countedMovement.quantity.toString(),'2');
 assert.equal(countedMovement.balanceAfter.toString(),'6');
 const adjusted=await inventory.createAdjustment({
  ingredientId:getId('INS-CARNE-HAMB-100G'),quantity:-1,
  reason:'CORRECCION CLON SOLO ENSAYO',notes:'No es inventario real',
 },admin.id);
 assert.ok(adjusted.id);
 assert.equal((await getI('INS-CARNE-HAMB-100G')).currentStock.toString(),'19');
 assert.equal(adjusted.quantity.toString(),'-1');
 assert.equal(adjusted.balanceAfter.toString(),'19');
 console.log('PHASE4_REAL_PHYSICAL_COUNT_AND_AUDITED_ADJUSTMENT_ON_CLONE_PASS');

 const prepared=[
  'CMB-UNO-ZERO400','CMB-DOS-POR-UNO','CMB-DOBLE-TODO','CMB-MAXY-FAMILY',
  'PRD-ADICION-CARNE-100G','PRD-PORCION-PAPAS-120G',
 ];
 const recipes=await Promise.all(prepared.map(code=>db.product.findUniqueOrThrow({
  where:{code},include:{recipes:{include:{items:{include:{ingredient:true}}}}},
 })));
 const afterPurchaseStock={
  ingredients:await db.ingredient.findMany({select:{id:true,currentStock:true},orderBy:{id:'asc'}}),
  products:await db.product.findMany({select:{id:true,currentStock:true},orderBy:{id:'asc'}}),
 };
 const priorMovements=await db.inventoryMovement.count();
 await assert.rejects(async()=>db.$transaction(async tx=>{
  await prelockSaleCartResources(tx,recipes.map(x=>({productId:x.id,quantity:1})));
  const allDebits=[];
  for(const product of recipes){
   const output=await consumeSaleItemStock(tx,product,dec(1),admin.id,
    'phase4-all-six-rollback','line-'+product.code);
   allDebits.push(...output.debits);
   if(product.code==='CMB-UNO-ZERO400')assert.equal(output.debits.length,6);
   if(product.code==='CMB-MAXY-FAMILY')assert.equal(output.debits.length,6);
  }
  assert.equal(allDebits.length,22);
  const used=(code:string)=>allDebits.filter(d=>d.ingredientId===getId(code))
   .reduce((sum,d)=>sum.add(d.quantity),dec(0)).toString();
  assert.equal(used('INS-CARNE-HAMB-100G'),'12');
  assert.equal(used('INS-PAN-HAMB-1U'),'10');
  assert.equal(used('INS-CENTURION-CHEDDAR-2270G-160U'),'11');
  assert.equal(used('INS-TOCINETA-AHUMADA-40U'),'11');
  assert.equal(used('INS-PAPAS-GRAMO'),'360');
  assert.equal(allDebits.filter(d=>d.productId===cola.id).length,1);
  assert.equal(allDebits.filter(d=>d.productId===pepsi.id).length,1);
  assert.equal(await tx.inventoryMovement.count({
   where:{referenceId:'phase4-all-six-rollback'},
  }),22);
  throw new Rollback();
 },{timeout:30000}),Rollback);
 assert.equal(await db.inventoryMovement.count(),priorMovements);
 assert.deepEqual(JSON.parse(JSON.stringify({
  ingredients:await db.ingredient.findMany({select:{id:true,currentStock:true},orderBy:{id:'asc'}}),
  products:await db.product.findMany({select:{id:true,currentStock:true},orderBy:{id:'asc'}}),
 })),JSON.parse(JSON.stringify(afterPurchaseStock)));
 console.log('PHASE4_ALL_SIX_MODERN_RECIPES_COMBINED_22_DEBITS_EXACT_VALUES_FULL_ROLLBACK_PASS');

 // Combo + adición needs two units of beef. One unit cannot satisfy both.
 await assert.rejects(async()=>db.$transaction(async tx=>{
  const meatId=getId('INS-CARNE-HAMB-100G');
  await tx.ingredient.update({where:{id:meatId},data:{currentStock:1}});
  await prelockSaleCartResources(tx,[
   {productId:recipes[0]!.id,quantity:1},{productId:recipes[4]!.id,quantity:1},
  ]);
  await consumeSaleItemStock(tx,recipes[0]!,dec(1),admin.id,'phase4-oversell','line-combo');
  await consumeSaleItemStock(tx,recipes[4]!,dec(1),admin.id,'phase4-oversell','line-extra');
 }),/Stock insuficiente/);
 assert.equal(await db.inventoryMovement.count(),priorMovements);
 assert.equal((await getI('INS-CARNE-HAMB-100G')).currentStock.toString(),'19');
 console.log('PHASE4_SHARED_MEAT_OVERSALE_IS_ATOMIC_AND_NEVER_NEGATIVE_PASS');

 const after={
  products:await db.product.count(),ingredients:await db.ingredient.count(),
  recipes:await db.recipe.count(),recipeItems:await db.recipeItem.count(),
  sales:await db.sale.count(),orders:await db.orderTicket.count(),
  movements:await db.inventoryMovement.count(),debits:await db.saleInventoryDebit.count(),
  purchases:await db.purchase.count(),stockCounts:await db.stockCountSession.count(),
 };
 assert.equal(after.products,before.products);
 assert.equal(after.ingredients,before.ingredients);
 assert.equal(after.recipes,before.recipes);
 assert.equal(after.recipeItems,before.recipeItems);
 assert.equal(after.sales,before.sales);
 assert.equal(after.orders,before.orders);
 assert.equal(after.debits,before.debits);
 assert.equal(after.purchases,before.purchases+1);
 assert.equal(after.stockCounts,before.stockCounts+1);
 assert.equal(after.movements,before.movements+9,'seven purchases, one count, one adjustment');
 console.log('PHASE4_FINAL_ISOLATED_PG_ACCEPTANCE_PASS',JSON.stringify({
  purchasesAdded:1,countSessionsAdded:1,adjustmentsAdded:1,
  newLedgers:9,historicalSalesPreserved:before.sales,historicalOrdersPreserved:before.orders,
  sixModernRecipesTested:true,onlyCloneModified:true,
 }));
}
main().catch(e=>{console.error('PHASE4_ACCEPTANCE_FAILED',e);process.exitCode=1;})
.finally(()=>db.$disconnect());
