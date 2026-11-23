import { PrismaClient } from '@prisma/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const manifest=JSON.parse(readFileSync(resolve(import.meta.dirname,'../../docs/catalogo/catalogo-skus-aprobados.json'),'utf8'));
const raw=process.env.DATABASE_URL;
if(!raw) throw Error('PHASE2_VERIFY_DATABASE_URL_REQUIRED');
const url=new URL(raw);
if (!['127.0.0.1','localhost'].includes(url.hostname) || !url.pathname.endsWith('_test')
  || !['postgresql:','postgres:'].includes(url.protocol)) throw Error('PHASE2_VERIFY_LOCAL_TEST_DATABASE_ONLY');
const db=new PrismaClient();
const mismatch=[];
try {
  const list=await db.product.findMany({where:{code:{in:manifest.products.map(x=>x.sku)}},
    include:{category:true,recipes:{include:{items:true}}}});
  if(list.length!==96) mismatch.push('EXPECTED_96_COMMERCIAL_PRODUCTS');
  const lookup=new Map(list.map(x=>[x.code,x]));
  for(const record of manifest.products){
    const actual=lookup.get(record.sku);
    if(!actual){mismatch.push('MISSING_SKU_'+record.sku);continue;}
    if(actual.name!==record.name || actual.category.name!==record.category ||
      actual.salePrice.toNumber()!==record.priceCop ||
      actual.kind!==record.kind || actual.brand!==record.brand ||
      actual.isActive!==(record.status==='active')) mismatch.push('METADATA_MISMATCH_'+record.sku);
    const expectedStock=record.kind==='DIRECT_STOCK' && record.commercialStock.state==='recorded'
      ? record.commercialStock.quantity : 0;
    if(actual.currentStock.toNumber()!==expectedStock ||
      actual.trackStock!==(record.kind==='DIRECT_STOCK')) mismatch.push('STOCK_MISMATCH_'+record.sku);
    const stockNote='Estado inventario del catálogo: '+record.commercialStock.state+
      (record.commercialStock.state==='recorded'?' ('+record.commercialStock.quantity+').':'.');
    if(!actual.description?.includes(stockNote)) mismatch.push('SOURCE_STOCK_DOCUMENTATION_MISSING_'+record.sku);
    const recipe=actual.recipes.filter(x=>x.isActive);
    if(record.recipeCopyFrom && (recipe.length!==1 || !recipe[0].items.length))
      mismatch.push('VERIFIED_RECIPE_COPY_MISSING_'+record.sku);
    if(!record.recipeCopyFrom && recipe.length) mismatch.push('UNAPPROVED_RECIPE_CREATED_'+record.sku);
  }
  const [ingredients, legacy, audit, movements, active] = await Promise.all([
    db.ingredient.count(),db.product.count({where:{code:{notIn:manifest.products.map(x=>x.sku)}}}),
    db.auditLog.count({where:{action:'APPROVED_COMMERCIAL_CATALOG_ADOPTED',entityId:manifest.sourcePdfSha256}}),
    db.inventoryMovement.count({where:{referenceType:'APPROVED_COMMERCIAL_CATALOG',
      referenceId:manifest.sourcePdfSha256}}),
    db.product.count({where:{isActive:true}}),
  ]);
  const extraActive=await db.product.count({where:{code:{notIn:manifest.products.map(x=>x.sku)},isActive:true}});
  if(url.pathname==='/inventory_local_kds_clean_test' && ingredients!==19) mismatch.push('INGREDIENTS_NOT_PRESERVED');
  if(url.pathname==='/inventory_local_kds_clean_test' && legacy!==38) mismatch.push('LEGACY_PRODUCTS_NOT_PRESERVED');
  if(active!==68 || extraActive!==0) mismatch.push('UNEXPECTED_SELLABLE_ROWS');
  if(audit!==1) mismatch.push('AUDIT_RECORD_MISSING_OR_DUPLICATED');
  const expectedMovements=manifest.products.filter(x=>x.kind==='DIRECT_STOCK'
    && x.commercialStock.state==='recorded' && x.commercialStock.quantity>0).length;
  if(movements!==expectedMovements) mismatch.push('PHYSICAL_STOCK_MOVEMENTS_MISMATCH');
  const summary={target:url.pathname.slice(1),skuValidated:list.length,active,legacyArchived:legacy,
    ingredientsPreserved:ingredients,stockMovements:movements,preparedRequiringOwnerRecipe:
      manifest.products.filter(x=>x.kind==='PREPARED'&&!x.recipeCopyFrom).length,issues:mismatch};
  if(mismatch.length) throw Error('PHASE2_VERIFY_FAILED '+JSON.stringify(summary));
  console.log('PHASE2_VERIFY_PASS',JSON.stringify(summary));
} finally {await db.$disconnect();}
