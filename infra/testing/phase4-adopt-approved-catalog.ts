/**
 * Phase 4: adopt NEW owner-confirmed SKUs WITHOUT deleting historical products.
 * Allowed only on the explicitly approved local development database or its
 * isolated phase-4 rehearsal clone. NO production or external integrations.
 * All received stocks start at zero: purchases/stock takes must be audited.
 */
import assert from 'node:assert/strict';
import { PrismaClient, ProductBrand, ProductKind } from '@prisma/client';
import { AuditContextService } from '../../apps/api/src/modules/audit/audit-context.service';
import { AuditService } from '../../apps/api/src/modules/audit/audit.service';
import { ProductsService } from '../../apps/api/src/modules/products/products.service';
import { IngredientsService } from '../../apps/api/src/modules/ingredients/ingredients.service';
import { RecipesService } from '../../apps/api/src/modules/recipes/recipes.service';

const url = new URL(process.env.DATABASE_URL ?? 'http://invalid');
const mode = process.env.PHASE4_CATALOG_MODE;
if (!(
  (mode==='rehearsal' && url.hostname==='127.0.0.1' && url.port==='55495' && url.pathname==='/phase4_integration_test') ||
  (mode==='authorized-development' && url.hostname==='127.0.0.1' && url.port==='55451' && url.pathname==='/inventory_local_kds_clean_test')
)) {
  throw Error('REFUSE: explicit phase4 isolated-rehearsal or authorized-development DB required');
}
const db = new PrismaClient();
const codes = {
  cheddar:'INS-CENTURION-CHEDDAR-2270G-160U',
  bacon:'INS-TOCINETA-AHUMADA-40U',
  meat:'INS-CARNE-HAMB-100G',
  bun:'INS-PAN-HAMB-1U',
  fries:'INS-PAPAS-GRAMO',
  portion:'PRD-PORCION-PAPAS-120G',
  zero:'PRD-COCA-ZERO-400ML',
  pepsi:'PRD-PEPSI-1500ML',
  combo1:'CMB-UNO-ZERO400',
  combo2x1:'CMB-DOS-POR-UNO',
  double:'CMB-DOBLE-TODO',
  maxy:'CMB-MAXY-FAMILY',
} as const;

async function main(){
 const audit=new AuditService(db as never,new AuditContextService());
 const ingredients=new IngredientsService(db as never,audit);
 const products=new ProductsService(db as never,audit);
 const recipes=new RecipesService(db as never,audit);
 const admin=await db.user.findUniqueOrThrow({where:{email:'andres@2x1burger.co'}});
 assert.equal(admin.isActive,true,'active local admin required');
 if(mode==='authorized-development'){
   assert.equal(await db.cashSession.count({where:{status:'OPEN'}}),0,
     'Legacy cash must be closed in habitual development');
   assert.equal(await db.orderTicket.count({where:{
     status:{in:['OPEN','IN_PREPARATION','SERVED','PAYMENT_PENDING']},
   }}),0,'Legacy active orders must be resolved');
 }
 const [existsProducts,existsIngredients]=await Promise.all([
  db.product.count({where:{code:{in:Object.values(codes)}}}),
  db.ingredient.count({where:{code:{in:Object.values(codes)}}}),
 ]);
 assert.equal(existsProducts+existsIngredients,0,'Refusing partial duplicate deployment of new SKUs');
 const findPrice=async (code:string)=>{
  const p=await db.product.findUniqueOrThrow({where:{code}});
  const value=p.salePrice.toNumber();
  assert.ok(Number.isFinite(value)&&value>0,'Legacy catalog price must exist and be positive: '+code);
  return value;
 };
 const prices={
  combo1:await findPrice('COMBO-1'),
  combo2x1:await findPrice('HAMB-2X1'),
  double:await findPrice('DOBLE CARNE '),
  maxy:await findPrice('MAXY'),
  portion:await findPrice('porción de papitas '),
  zero:await findPrice('CC-ORG-400'),
  pepsi:await findPrice('PEPSI'),
 };
 console.log('PRICE_ORIGIN_EXISTING_DEVELOPMENT_CATALOG',JSON.stringify(prices));
 const unit=await db.unit.findUniqueOrThrow({where:{code:'unit'}});
 const gram=await db.unit.findUniqueOrThrow({where:{code:'gram'}});
 const burgers=await db.category.findUniqueOrThrow({where:{slug:'hamburguesas'}});
 const drinks=await db.category.findUniqueOrThrow({where:{slug:'bebidas'}});
 const additions=await db.category.findUniqueOrThrow({where:{slug:'adiciones'}});
 const cheddar=await ingredients.create({
  code:codes.cheddar,name:'Centurion cheddar PriceSmart 2,27 kg — tajada',
  description:'PriceSmart 516542. Bloque 2,27 kg, 160 tajadas confirmadas por propietario. Inventario nuevo inicia en cero.',
  unitId:unit.id,currentStock:0,stockMin:10,
 },admin.id);
 const bacon=await ingredients.create({
  code:codes.bacon,name:'Tocineta ahumada por tira',
  description:'Un paquete = 40 tiras, confirmado. Stock nuevo cero.',
  unitId:unit.id,currentStock:0,stockMin:10,
 },admin.id);
 const meat=await ingredients.create({
  code:codes.meat,name:'Carne hamburguesa nominal 100 g — unidad',unitId:unit.id,
  currentStock:0,stockMin:10,
 },admin.id);
 const bun=await ingredients.create({
  code:codes.bun,name:'Pan de hamburguesa — unidad',unitId:unit.id,
  currentStock:0,stockMin:10,
 },admin.id);
 const fries=await ingredients.create({
  code:codes.fries,name:'Papas crudas — gramos',unitId:gram.id,
  description:'Una porción o acompañamiento de combo consume 120 g. Medir merma según producción.',
  currentStock:0,stockMin:360,
 },admin.id);
 await ingredients.upsertPackageConversion(cheddar.id,'BLOQUE160',
  {unitsPerPackage:160,isVerified:true},admin.id);
 await ingredients.upsertPackageConversion(bacon.id,'PACK40',
  {unitsPerPackage:40,isVerified:true},admin.id);
 const portion=await products.create({
  code:codes.portion,name:'Porción de papas 120 g',
  categoryId:additions.id,unitId:unit.id,kind:ProductKind.PREPARED,
  trackStock:false,currentStock:0,salePrice:prices.portion,
  description:'Una porción vendida equivale a 120 g de papas crudas del nuevo SKU. Precio heredado del catálogo local, pendiente de aprobación comercial.',
 },admin.id);
 await recipes.upsert(portion.id,{name:'Porción de papas 120 g',yieldQuantity:1,
  items:[{ingredientId:fries.id,quantity:120}]},admin.id);
 const zero=await products.create({
  code:codes.zero,name:'Coca-Cola Zero 400 ml',
  categoryId:drinks.id,unitId:unit.id,kind:ProductKind.DIRECT_STOCK,
  brand:ProductBrand.COCA_COLA,trackStock:true,currentStock:0,salePrice:prices.zero,
  description:'Presentación confirmada para Combo 1. Precio provisional tomado de Coca-Cola Original 400 ml, revisar antes de ventas reales.',
 },admin.id);
 const pepsi=await products.create({
  code:codes.pepsi,name:'Pepsi 1,5 L',
  categoryId:drinks.id,unitId:unit.id,kind:ProductKind.DIRECT_STOCK,
  trackStock:true,currentStock:0,salePrice:prices.pepsi,
  description:'Componente de MAXY FAMILY. Precio inicial heredado de Pepsi 1,5 L; stock nuevo cero.',
 },admin.id);
 const specs=[
  {code:codes.combo1,name:'COMBO 1 + papas 120 g + Zero 400 ml',meat:1,bun:1,cheese:1,bacon:1,friesG:120,
   price:prices.combo1,components:[{productId:zero.id,quantity:1}]},
  {code:codes.combo2x1,name:'COMBO 2X1 — dos hamburguesas',meat:2,bun:2,cheese:2,bacon:2,friesG:0,
   price:prices.combo2x1,components:[] as Array<{productId:string;quantity:number}>},
  {code:codes.double,name:'DOBLE TODO — doble carne, queso y tocineta',meat:2,bun:1,cheese:2,bacon:2,friesG:0,
   price:prices.double,components:[] as Array<{productId:string;quantity:number}>},
  {code:codes.maxy,name:'MAXY FAMILY — 6 hamburguesas + papas 120 g + Pepsi 1,5 L',
   meat:6,bun:6,cheese:6,bacon:6,friesG:120,price:prices.maxy,
   components:[{productId:pepsi.id,quantity:1}]},
 ];
 for(const item of specs){
  const product=await products.create({
   code:item.code,name:item.name,categoryId:burgers.id,unitId:unit.id,
   kind:ProductKind.PREPARED,trackStock:false,currentStock:0,
   salePrice:item.price,isActive:true,
   description:'Nueva receta oficial en el entorno de desarrollo. Precio inicial tomado del catálogo histórico local; revisar para producción.',
  },admin.id);
  await recipes.upsert(product.id,{name:item.name,yieldQuantity:1,items:[
   {ingredientId:meat.id,quantity:item.meat},
   {ingredientId:bun.id,quantity:item.bun},
   {ingredientId:cheddar.id,quantity:item.cheese},
   {ingredientId:bacon.id,quantity:item.bacon},
   ...(item.friesG>0?[{ingredientId:fries.id,quantity:item.friesG}]:[]),
  ]},admin.id);
  if(item.components.length){
   await recipes.upsertBundle(product.id,{components:item.components},admin.id);
  }
 }
 // Archive ONLY obsolete known prepared/potato/Pepsi SKUs. Never delete rows,
 // old sales, orders, inventory movements or supplier history.
 const archiveCodes=[
  'COMBO-1','DOBLE CARNE ','HAMB-2X1','HAMB-2X1💈',
  'HAMBURGESA SAENCILLA','MAXY','MAXY-FAMILY',
  'porción de papitas ','PAPA FRANCESA','PEPSI',
 ];
 for(const code of archiveCodes){
  const prior=await db.product.findUnique({where:{code}});
  assert.ok(prior,'Expected legacy SKU missing: '+code);
  if(prior.isActive){
   await products.update(prior.id,{isActive:false},admin.id);
  }
 }
 for(const code of [...Object.values(codes)]){
  const item=code.startsWith('INS-')
    ? await db.ingredient.findUniqueOrThrow({where:{code}})
    : await db.product.findUniqueOrThrow({where:{code}});
  assert.equal(item.currentStock.toString(),'0','No initial stock may be invented: '+code);
 }
 assert.equal(await db.ingredientPackageConversion.count({
  where:{ingredientId:{in:[cheddar.id,bacon.id]}},
 }),2);
 assert.equal(await db.recipe.count({
  where:{product:{code:{in:[codes.portion,codes.combo1,codes.combo2x1,codes.double,codes.maxy]}}},
 }),5);
 assert.equal(await db.productBundleVersion.count({
  where:{product:{code:{in:[codes.combo1,codes.maxy]}}},
 }),2);
 console.log('PHASE4_APPROVED_CATALOG_CREATED_AND_LEGACY_SKUS_ARCHIVED',JSON.stringify({
  mode,newProducts:7,newIngredients:5,newRecipes:5,newBundles:2,conversionCheddar:160,
  conversionBacon:40,cocaZeroMl:400,potatoPortionGrams:120,
  legacyArchivedCodes:archiveCodes.length,allNewStocksZero:true,
 }));
}
main().catch(e=>{console.error('PHASE4_CATALOG_IMPORT_FAILURE',e);process.exitCode=1;})
.finally(async()=>db.$disconnect());
