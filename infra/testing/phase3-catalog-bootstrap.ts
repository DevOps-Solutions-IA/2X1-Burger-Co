import assert from 'node:assert/strict';
import { PrismaClient, ProductBrand, ProductKind } from '@prisma/client';
import { AuditContextService } from '../../apps/api/src/modules/audit/audit-context.service';
import { AuditService } from '../../apps/api/src/modules/audit/audit.service';
import { ProductsService } from '../../apps/api/src/modules/products/products.service';
import { IngredientsService } from '../../apps/api/src/modules/ingredients/ingredients.service';
import { RecipesService } from '../../apps/api/src/modules/recipes/recipes.service';
import { PurchasesService } from '../../apps/api/src/modules/purchases/purchases.service';

const address = new URL(process.env.DATABASE_URL ?? 'http://invalid');
if (address.hostname !== '127.0.0.1' || address.port !== '55496' || address.pathname !== '/phase3_ui_preview_test')
  throw Error('SOLO BASE DE DEMOSTRACION FASE3 EN 127.0.0.1:55496');
const db = new PrismaClient();
const SKUS = {
  cheddar:'INS-CENTURION-CHEDDAR-2270G-160U',
  bacon:'INS-TOCINETA-AHUMADA-40U',
  meat:'INS-CARNE-HAMB-100G',
  bread:'INS-PAN-HAMB-1U',
  fries:'INS-PAPAS-GRAMO',
  portion:'PRD-PORCION-PAPAS-120G',
  zero:'PRD-COCA-ZERO-400ML',
  pepsi:'PRD-PEPSI-1500ML',
  combo1:'CMB-UNO-ZERO400',
  two:'CMB-DOS-POR-UNO',
  double:'CMB-DOBLE-TODO',
  maxy:'CMB-MAXY-FAMILY',
} as const;

async function main(){
  const audit = new AuditService(db as never,new AuditContextService());
  const ingredientService = new IngredientsService(db as never,audit);
  const productService = new ProductsService(db as never,audit);
  const recipeService = new RecipesService(db as never,audit);
  const purchaseService = new PurchasesService(db as never,audit);
  const actor=await db.user.findUniqueOrThrow({where:{email:'demo.fase3@localhost.test'}});
  const counts=await Promise.all([
    db.sale.count(),db.orderTicket.count(),db.purchase.count(),
    db.inventoryMovement.count(),db.saleInventoryDebit.count(),db.productBundleVersion.count(),
  ]);
  assert.deepEqual(counts,[0,0,0,0,0,0],'No limpiar catalogo con movimientos o historial');
  if(await db.product.count({where:{code:SKUS.combo1}}))
    throw Error('Catalogo nuevo ya existe. Prohibido volver a ejecutar.');
  // The seed is used only for accounts/settings; remove its fake SKU records
  // from the NEW/EMPTY test DB, not from any historical working database.
  await db.$transaction(async tx=>{
    await tx.recipe.deleteMany();
    await tx.product.deleteMany();
    await tx.ingredient.deleteMany();
  });
  assert.equal(await db.product.count(),0);
  assert.equal(await db.ingredient.count(),0);
  console.log('ONLY_EMPTY_PHASE3_SEED_SAMPLE_SKUS_DISCARDED');
  const unit=await db.unit.findUniqueOrThrow({where:{code:'unit'}});
  const gram=await db.unit.findUniqueOrThrow({where:{code:'gram'}});
  const burgers=await db.category.findUniqueOrThrow({where:{slug:'hamburguesas'}});
  const drinks=await db.category.findUniqueOrThrow({where:{slug:'bebidas'}});
  const additions=await db.category.findUniqueOrThrow({where:{slug:'adiciones'}});
  const cheddar=await ingredientService.create({
    code:SKUS.cheddar,name:'Centurion cheddar PriceSmart 2,27 kg — tajada (DEMO)',
    description:'PriceSmart ID 516542: 1 bloque de 2,27 kg = 160 tajadas, confirmado por el propietario.',
    unitId:unit.id,currentStock:0,stockMin:10,
  },actor.id);
  const bacon=await ingredientService.create({
    code:SKUS.bacon,name:'Tocineta ahumada por tira (DEMO)',
    description:'40 tiras por paquete, dato confirmado.',unitId:unit.id,currentStock:0,stockMin:8,
  },actor.id);
  const meat=await ingredientService.create({
    code:SKUS.meat,name:'Carne hamburguesa de 100 g por unidad (DEMO)',
    unitId:unit.id,currentStock:0,stockMin:12,
  },actor.id);
  const bread=await ingredientService.create({
    code:SKUS.bread,name:'Pan de hamburguesa por unidad (DEMO)',
    unitId:unit.id,currentStock:0,stockMin:12,
  },actor.id);
  await ingredientService.upsertPackageConversion(cheddar.id,'BLOQUE160',{unitsPerPackage:160,isVerified:true},actor.id);
  await ingredientService.upsertPackageConversion(bacon.id,'PACK40',{unitsPerPackage:40,isVerified:true},actor.id);
  const fries=await ingredientService.create({
    code:SKUS.fries,name:'Papas crudas en gramos (DEMO)',
    description:'Insumo de cocina: cada porción vendida o incluida en combo consume 120 gramos.',
    unitId:gram.id,currentStock:0,stockMin:360,
  },actor.id);
  const potatoPortion=await productService.create({
    code:SKUS.portion,name:'Porción de papas 120 g (DEMO)',
    description:'Producto vendible de 1 porción; su receta descuenta 120 gramos del insumo de papas.',
    categoryId:additions.id,unitId:unit.id,kind:ProductKind.PREPARED,
    trackStock:false,currentStock:0,salePrice:6000,
  },actor.id);
  await recipeService.upsert(potatoPortion.id,{
    name:'Porción de papas 120 g (DEMO)',yieldQuantity:1,
    items:[{ingredientId:fries.id,quantity:120}],
  },actor.id);
  const zero=await productService.create({
    code:SKUS.zero,name:'Coca-Cola Zero 400 ml (DEMO)',
    description:'Una botella de 400 ml en Combo 1. Presentación confirmada por el propietario.',
    categoryId:drinks.id,unitId:unit.id,kind:ProductKind.DIRECT_STOCK,
    brand:ProductBrand.COCA_COLA,trackStock:true,currentStock:0,salePrice:5500,
  },actor.id);
  const pepsi=await productService.create({
    code:SKUS.pepsi,name:'Pepsi 1,5 L (DEMO)',
    categoryId:drinks.id,unitId:unit.id,kind:ProductKind.DIRECT_STOCK,
    trackStock:true,currentStock:0,salePrice:7500,
  },actor.id);
  const supplier=await db.supplier.create({data:{
    name:'Proveedor de prueba Fase 3 (costos ilustrativos)',
    notes:'Los valores de este proveedor y las compras son costos de DEMOSTRACIÓN, NO precios reales.',
  }});

  const picks=await ingredientService.create({
    code:'PALILLOS ',name:'QA Palillos por unidad',
    unitId:unit.id,currentStock:0,stockMin:0,
  },actor.id);

  const wraps=await ingredientService.create({
    code:'CAJA-HAMB',name:'QA Empaque por unidad',
    unitId:unit.id,currentStock:0,stockMin:0,
  },actor.id);

  await ingredientService.upsertPackageConversion(
    picks.id,'PACK100',{unitsPerPackage:100,isVerified:true},actor.id);
  await ingredientService.upsertPackageConversion(
    picks.id,'CAJA1000',{unitsPerPackage:1000,isVerified:true},actor.id);
  await ingredientService.upsertPackageConversion(
    wraps.id,'PACK100',{unitsPerPackage:100,isVerified:true},actor.id);

  const purchase=await purchaseService.create({
    supplierId:supplier.id,
    notes:'DEMO - COSTOS FICTICIOS. Se validan 160 tajadas por bloque Centurion y 40 tiras por paquete de tocino.',
    items:[
      {ingredientId:cheddar.id,presentationCode:'BLOQUE160',quantity:1,unitCost:160000},
      {ingredientId:bacon.id,presentationCode:'PACK40',quantity:2,unitCost:90000},
      {ingredientId:meat.id,quantity:120,unitCost:2500},
      {ingredientId:bread.id,quantity:120,unitCost:1200},
      {ingredientId:fries.id,quantity:4000,unitCost:5},
      {productId:zero.id,quantity:24,unitCost:2000},
       {productId:pepsi.id,quantity:20,unitCost:3000},
      {ingredientId:picks.id,presentationCode:'CAJA1000',quantity:1,unitCost:1000},
      {ingredientId:wraps.id,presentationCode:'PACK100',quantity:1,unitCost:1000},
    ],
  },actor.id);
  const menu=[
    {code:SKUS.combo1,name:'COMBO 1 + papas 120 g + Zero 400 ml (DEMO)',meat:1,bread:1,cheese:1,bacon:1,
      price:24000,friesG:120,add:[{productId:zero.id,quantity:1}]},
    {code:SKUS.two,name:'COMBO 2X1 — dos hamburguesas (DEMO)',meat:2,bread:2,cheese:2,bacon:2,
      price:40000,friesG:0,add:[] as Array<{productId:string;quantity:number}>},
    {code:SKUS.double,name:'DOBLE TODO — dos carnes (DEMO)',meat:2,bread:1,cheese:2,bacon:2,
      price:30000,friesG:0,add:[] as Array<{productId:string;quantity:number}>},
    {code:SKUS.maxy,name:'MAXY FAMILY: 6 hamburguesas + papas 120 g + Pepsi 1,5 L (DEMO)',meat:6,bread:6,cheese:6,bacon:6,
      price:85000,friesG:120,add:[{productId:pepsi.id,quantity:1}]},
  ];
  for(const item of menu){
    const parent=await productService.create({
      code:item.code,name:item.name,categoryId:burgers.id,unitId:unit.id,
      kind:ProductKind.PREPARED,trackStock:false,currentStock:0,salePrice:item.price,
      description:'PRECIO SOLO DEMO, NO AUTORIZADO PARA EL NEGOCIO.',isActive:true,
    },actor.id);
    await recipeService.upsert(parent.id,{name:item.name,yieldQuantity:1,items:[
      {ingredientId:meat.id,quantity:item.meat},
      {ingredientId:bread.id,quantity:item.bread},
      {ingredientId:cheddar.id,quantity:item.cheese},
      {ingredientId:bacon.id,quantity:item.bacon},
      ...(item.friesG>0?[{ingredientId:fries.id,quantity:item.friesG}]:[]),
    ]},actor.id);
    if(item.add.length) await recipeService.upsertBundle(parent.id,{components:item.add},actor.id);
    console.log('NEW_COMBO',item.code,'meat',item.meat,'bacon',item.bacon,
      'cheddar',item.cheese,'bread',item.bread,'friesGram',item.friesG,
      'directBeverage',item.add.length);
  }
  assert.equal(await db.product.count(),7);
  assert.equal(await db.ingredient.count(),7);
  assert.equal(await db.recipe.count(),5);
  assert.equal(await db.productBundleVersion.count(),2);
  assert.equal(await db.ingredientPackageConversion.count(),5);
  assert.equal(purchase.items.length,9);
  assert.equal((await db.ingredient.findUniqueOrThrow({where:{id:cheddar.id}})).currentStock.toString(),'160');
  assert.equal((await db.ingredient.findUniqueOrThrow({where:{id:bacon.id}})).currentStock.toString(),'80');
  assert.equal((await db.product.findUniqueOrThrow({where:{id:zero.id}})).currentStock.toString(),'24');
  assert.equal((await db.ingredient.findUniqueOrThrow({where:{id:fries.id}})).currentStock.toString(),'4000');
  const verify=await db.ingredientPackageConversion.findFirstOrThrow({where:{ingredientId:cheddar.id}});
  assert.equal(verify.unitsPerPackage.toString(),'160');
  assert.equal(verify.isVerified,true);
  console.log('PHASE3_NEW_CATALOG_PASS products=7 ingredients=7 recipes=5 bundle_versions=2 conversions=5');
}
main().catch(e=>{console.error('PHASE3_NEW_CATALOG_FAIL',e);process.exitCode=1;})
  .finally(()=>db.$disconnect());
