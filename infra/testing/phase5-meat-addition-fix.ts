/** Phase 5: migrate the never-used direct-stock 'Adición de carne' to PREPARED.
 * All writes are forbidden outside the explicitly named isolated audit clone.
 * Historical orders, sales, inventory movements and cash must remain untouched.
 */
import assert from 'node:assert/strict';
import { PrismaClient, ProductBrand, ProductKind } from '@prisma/client';
import { AuditContextService } from '../../apps/api/src/modules/audit/audit-context.service';
import { AuditService } from '../../apps/api/src/modules/audit/audit.service';

const url=new URL(process.env.DATABASE_URL??'http://invalid');
const mode=process.env.PHASE5_MEAT_ADOPTION_MODE;
const isolated=mode==='isolated' && url.hostname==='127.0.0.1'
  && url.port==='55494' && url.pathname==='/phase5_products_audit_test';
const development=mode==='authorized-development' && url.hostname==='127.0.0.1'
  && url.port==='55451' && url.pathname==='/inventory_local_kds_clean_test';
if(!isolated&&!development)
  throw Error('REFUSE: isolated Phase5 clone or explicitly authorized local development only');
const db=new PrismaClient();
const NEW='PRD-ADICION-CARNE-100G';
const OLD='ADICIÓN DE CARNE ';

async function main(){
 const admin=await db.user.findUniqueOrThrow({where:{email:'andres@2x1burger.co'}});
 assert.equal(admin.isActive,true);
 const audit=new AuditService(db as never,new AuditContextService());
 const out=await db.$transaction(async tx=>{
  const old=await tx.product.findUniqueOrThrow({where:{code:OLD},include:{
   _count:{select:{saleItems:true,orderItems:true,purchaseItems:true,
    movements:true,stockCounts:true,bundleVersions:true,bundleChildComponents:true}},
  }});
  assert.equal(old.kind,ProductKind.DIRECT_STOCK);
  assert.equal(old.currentStock.toString(),'0');
  assert.ok(Object.values(old._count).every(n=>n===0),'Must not migrate a used product');
  if(await tx.product.findUnique({where:{code:NEW}}))
    throw Error('New SKU already exists: refusing repeated migration');
  const meat=await tx.ingredient.findUniqueOrThrow({where:{code:'INS-CARNE-HAMB-100G'}});
  assert.equal(meat.isActive,true);
  const unit=await tx.unit.findUniqueOrThrow({where:{code:'unit'}});
  const additions=await tx.category.findUniqueOrThrow({where:{slug:'adiciones'}});
  const product=await tx.product.create({
   data:{
    code:NEW,name:'Adición de carne 100 g',
    description:'Producto preparado: 1 carne de hamburguesa de 100 g. Precio solo de prueba; configurar antes de producción.',
    categoryId:additions.id,unitId:unit.id,kind:ProductKind.PREPARED,
    brand:ProductBrand.HOUSE,trackStock:false,currentStock:0,
    salePrice:old.salePrice, isActive:true,
   },
  });
  const recipe=await tx.recipe.create({data:{
   productId:product.id,
   name:'Adición de carne 100 g',
   yieldQuantity:1,
   isActive:true,
   items:{create:[{ingredientId:meat.id,quantity:1,wastePercent:0}]},
  }});
  const retired=await tx.product.update({where:{id:old.id},data:{isActive:false}});
  await audit.log({userId:admin.id,action:'CREATE',module:'products',
   entity:'product',entityId:product.id,
   newValues:{code:NEW,kind:ProductKind.PREPARED,legacySku:OLD,source:'phase5-audit',
    initialStock:'0',ingredientCode:meat.code,quantity:1,
    priceIsDemo:true}},tx);
  await audit.log({userId:admin.id,action:'CREATE',module:'recipes',
   entity:'recipe',entityId:recipe.id,
   newValues:{productId:product.id,ingredientId:meat.id,quantity:1}},tx);
  await audit.log({userId:admin.id,action:'UPDATE',module:'products',
   entity:'product',entityId:retired.id,
   oldValues:{isActive:old.isActive},newValues:{isActive:false,
    reason:'Reemplazado por producto PREPARED con receta y SKU nuevo. Sin borrar historial.'}},tx);
  return {product,recipe,old:retired};
 });
 const current=await db.product.findUniqueOrThrow({where:{code:NEW},include:{recipes:{include:{items:true}}}});
 assert.equal(current.kind,ProductKind.PREPARED);
 assert.equal(current.trackStock,false);
 assert.equal(current.recipes.length,1);
 assert.equal(current.recipes[0]?.items[0]?.quantity.toString(),'1');
 assert.equal(current.recipes[0]?.items[0]?.ingredientId,
  (await db.ingredient.findUniqueOrThrow({where:{code:'INS-CARNE-HAMB-100G'}})).id);
 assert.equal((await db.product.findUniqueOrThrow({where:{code:OLD}})).isActive,false);
 console.log('PHASE5_MEAT_ADDITION_NEW_SKU_RECIPE_ARCHIVE_AUDIT_PASS',{
  newCode:out.product.code,priceForDemoOnly:out.product.salePrice.toString(),
  initialStock:out.product.currentStock.toString(),ingredientQuantity:1,
 });
}
main().catch(e=>{console.error('PHASE5_MEAT_ADDITION_ERROR',e);process.exitCode=1;})
 .finally(()=>db.$disconnect());
