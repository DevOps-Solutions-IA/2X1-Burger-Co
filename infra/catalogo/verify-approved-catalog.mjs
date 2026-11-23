import { PrismaClient } from '@prisma/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const manifest=JSON.parse(readFileSync(resolve(import.meta.dirname,'../../docs/catalogo/catalogo-skus-aprobados.json'),'utf8'));
const raw=process.env.DATABASE_URL;
if(!raw) throw Error('PHASE2_VERIFY_DATABASE_URL_REQUIRED');
const url=new URL(raw);
if (!['127.0.0.1','localhost'].includes(url.hostname) || !url.pathname.endsWith('_test')
  || !['postgresql:','postgres:'].includes(url.protocol)) throw Error('PHASE2_VERIFY_LOCAL_TEST_DATABASE_ONLY');
const normalized = value => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase().replace(/\s+/g, ' ');
const activeNames = new Set(manifest.products.filter(x=>x.status==='active').map(x=>normalized(x.name)));
const ownerRemovedDuplicates = new Set(manifest.products.filter(x=>x.status==='inactive' && activeNames.has(normalized(x.name))).map(x=>x.sku));
if(ownerRemovedDuplicates.size!==7) throw Error('DEDUPLICATION_MANIFEST_DRIFT');
const commercial = manifest.products.filter(x=>!ownerRemovedDuplicates.has(x.sku));
const db=new PrismaClient();
const mismatch=[];
try {
  const list=await db.product.findMany({where:{code:{in:manifest.products.map(x=>x.sku)}},
    include:{category:true,recipes:{include:{items:{include:{ingredient:true}}}}}});
  if(list.length!==89) mismatch.push('EXPECTED_89_UNIQUE_COMMERCIAL_PRODUCTS');
  const lookup=new Map(list.map(x=>[x.code,x]));
  for(const record of commercial){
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
    if(record.sku==='ACO-PORCION-DE-PAPAS-A-LA-FRANCESA-011'){
      const row=recipe[0];
      if(!row || row.yieldQuantity.toNumber()!==1 || row.items.length!==1 ||
         row.items[0]?.quantity.toNumber()!==1 ||
         row.items[0]?.ingredient.code!=='INS-PAPA-FRANCESA-PORCION' ||
         row.items[0]?.wastePercent.toNumber()!==0)
        mismatch.push('POTATO_120G_RECIPE_INVALID');
    }
    // Additional recipes may have been entered by the owner in development after
    // catalog adoption. Validate their integrity instead of rejecting user data.
    if(record.kind!=='PREPARED' && recipe.length) mismatch.push('RECIPE_ON_DIRECT_STOCK_'+record.sku);
  }
  const [ingredients, legacy, audit, movements, active] = await Promise.all([
    db.ingredient.count(),db.product.count({where:{code:{notIn:manifest.products.map(x=>x.sku)}}}),
    db.auditLog.count({where:{action:'APPROVED_COMMERCIAL_CATALOG_ADOPTED',entityId:manifest.sourcePdfSha256}}),
    db.inventoryMovement.count({where:{referenceType:'APPROVED_COMMERCIAL_CATALOG',
      referenceId:manifest.sourcePdfSha256}}),
    db.product.count({where:{isActive:true}}),
  ]);
  const extraActive=await db.product.count({where:{code:{notIn:manifest.products.map(x=>x.sku)},isActive:true}});
  if(url.pathname==='/inventory_local_kds_clean_test'){
    if(ingredients!==7) mismatch.push('POTATO_ONE_CANONICAL_INGREDIENT_MISSING');
    const potato=await db.ingredient.findUnique({where:{code:'INS-PAPA-FRANCESA-PORCION'},include:{unit:true}});
    if(!potato || !potato.isActive || potato.unit.code!=='unit' ||
       potato.currentStock.lessThan(0))
      mismatch.push('POTATO_PORTIONS_STOCK_NEEDS_PHYSICAL_COUNT_OR_INVALID');
  }
  if(url.pathname==='/inventory_local_kds_clean_test' && legacy!==14) mismatch.push('REFERENCED_LEGACY_PRODUCTS_DRIFT');
  if(active!==68 || extraActive!==0) mismatch.push('UNEXPECTED_SELLABLE_ROWS');
  if(audit!==1) mismatch.push('CATALOG_ADOPTION_AUDIT_MISSING_OR_DUPLICATED');
  if(url.pathname==='/inventory_local_kds_clean_test') {
    const dedupAudit=await db.auditLog.count({where:{action:'OWNER_APPROVED_PRODUCT_DEDUP_20261122'}});
    if(dedupAudit!==1) mismatch.push('PRODUCT_DEDUP_AUDIT_MISSING_OR_DUPLICATED');
  }
  if(list.some(x=>ownerRemovedDuplicates.has(x.code))) mismatch.push('REMOVED_DUPLICATE_SKU_REAPPEARED');
  const expectedMovements=commercial.filter(x=>x.kind==='DIRECT_STOCK'
    && x.commercialStock.state==='recorded' && x.commercialStock.quantity>0).length;
  if(movements!==expectedMovements) mismatch.push('PHYSICAL_STOCK_MOVEMENTS_MISMATCH');
  const summary={target:url.pathname.slice(1),skuValidated:list.length,sourceRows:manifest.products.length,
    ownerExcludedDuplicates:ownerRemovedDuplicates.size,active,legacyArchived:legacy,
    ingredientsPreserved:ingredients,stockMovements:movements,preparedRequiringOwnerRecipe:
      manifest.products.filter(x=>x.kind==='PREPARED'&&!x.recipeCopyFrom).length,issues:mismatch};
  if(mismatch.length) throw Error('PHASE2_VERIFY_FAILED '+JSON.stringify(summary));
  console.log('PHASE2_VERIFY_PASS',JSON.stringify(summary));
} finally {await db.$disconnect();}
