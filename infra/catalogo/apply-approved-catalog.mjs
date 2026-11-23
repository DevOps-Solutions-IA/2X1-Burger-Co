/**
 * Owner-approved commercial catalog adoption, isolated rehearsal and explicitly approved
 * LOCAL DEVELOPMENT only. Never production. Historical product rows are archived,
 * never deleted or reassigned to a different SKU. This script is intentionally NOT a seed.
 */
import { createHash } from 'node:crypto';
import { readFileSync, lstatSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const manifest = JSON.parse(readFileSync(resolve(root, 'docs/catalogo/catalogo-skus-aprobados.json'), 'utf8'));
const source = JSON.parse(readFileSync(resolve(root, 'docs/catalogo/catalogo-comercial-final-aprobado.json'), 'utf8'));
const mode = process.env.PHASE2_APPROVED_CATALOG_MODE;
const rawUrl = process.env.DATABASE_URL;
if (!rawUrl || !['rehearsal', 'authorized-development'].includes(mode)) throw Error('PHASE2_MODE_REQUIRED');
const url = new URL(rawUrl);
const localOnly = ['127.0.0.1', 'localhost'].includes(url.hostname)
  && /^postgres(?:ql)?:$/.test(url.protocol)
  && !url.searchParams.has('host') && !url.searchParams.has('sslmode');
const rehearsal = mode === 'rehearsal' && url.pathname === '/inventory_catalog_phase2_test';
const dev = mode === 'authorized-development' && url.hostname === '127.0.0.1'
  && url.port === '55451' && url.pathname === '/inventory_local_kds_clean_test'
  && process.env.PHASE2_APPLY_OWNER_APPROVED === '96-SKUS-20261122';
if (!localOnly || (!rehearsal && !dev)) throw Error('PHASE2_PRODUCTION_ISOLATION_GUARD');
if (dev) {
  const backup = process.env.PHASE2_VERIFIED_BACKUP_FILE;
  const expected = process.env.PHASE2_VERIFIED_BACKUP_SHA256;
  if (!backup || !backup.startsWith('/home/wundah/.local/share/2x1-backups/')
    || !/^[a-f0-9]{64}$/.test(expected ?? '')) throw Error('PHASE2_VERIFIED_BACKUP_REQUIRED');
  const stat = lstatSync(backup);
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0)
    throw Error('PHASE2_BACKUP_PERMISSIONS_INVALID');
  if (createHash('sha256').update(readFileSync(backup)).digest('hex') !== expected)
    throw Error('PHASE2_BACKUP_DIGEST_MISMATCH');
}
if (manifest.products.length !== 96 || source.products.length !== 96
  || source.authority.sha256 !== manifest.sourcePdfSha256
  || createHash('sha256').update(readFileSync(resolve(root,'docs/catalogo/catalogo-comercial-final-aprobado.json')))
      .digest('hex') !== manifest.sourceJsonSha256
  || manifest.products.some((p,i) => p.sourceRow !== i+1 || p.name !== source.products[i].name
    || p.priceCop !== source.products[i].priceCop || p.category !== source.products[i].category
    || p.status !== source.products[i].status || JSON.stringify(p.commercialStock) !== JSON.stringify(source.products[i].stock))
  || new Set(manifest.products.map(p=>p.sku)).size !== 96) throw Error('PHASE2_CATALOG_MANIFEST_INTEGRITY');
// Check database isolation and owner authorization before loading Prisma.
// This safety check also works on fresh CI runners with no generated Prisma client.
const prismaModule = await import('@prisma/client');
const { PrismaClient, Prisma } = prismaModule.default ?? prismaModule;
const prisma = new PrismaClient();
const codeSet = manifest.products.map(p=>p.sku);
const stockNumber = p => p.kind === 'DIRECT_STOCK' && p.commercialStock.state === 'recorded'
  ? p.commercialStock.quantity : 0;
const slug = value => 'com-' + value.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
  .replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
const details = p => [
  'Catálogo comercial definitivo aprobado 2026-11-22; SKU ' + p.sku + '.',
  p.kind === 'PREPARED' ? 'Preparado gestionado por receta; cantidad PDF informativa, no stock físico de producto.'
    : 'Stock directo controlado por movimientos de inventario.',
  'Estado inventario del catálogo: ' + p.commercialStock.state +
    (p.commercialStock.state === 'recorded' ? ' ('+p.commercialStock.quantity+').' : '.'),
  p.kind === 'PREPARED' && !p.recipeCopyFrom
    ? 'Receta pendiente de validación técnica, no asumir consumo de insumos.' : '',
].filter(Boolean).join(' ');

try {
  const before = await Promise.all([
    prisma.ingredient.count(), prisma.product.count(), prisma.recipe.count(),
    prisma.inventoryMovement.count(), prisma.product.count({where:{isActive:true}}),
  ]);
  if (dev && before[0] !== 19 && before[1] === 38) throw Error('PHASE2_INGREDIENT_BASELINE_MISMATCH');
  const existing = await prisma.product.findMany({where:{code:{in:codeSet}},
    select:{code:true,name:true,salePrice:true,isActive:true,kind:true,category:{select:{name:true}}}});
  if (existing.length !== 0 && existing.length !== 96) throw Error('PHASE2_PARTIAL_ADOPTION_DETECTED');
  if (existing.length === 96) {
    for (const p of manifest.products) {
      const actual = existing.find(x=>x.code===p.sku);
      if (!actual || actual.name!==p.name || actual.salePrice.toNumber()!==p.priceCop
        || actual.isActive !== (p.status==='active') || actual.kind !== p.kind
        || actual.category.name !== p.category) throw Error('PHASE2_REPLAY_DRIFT_REVIEW_REQUIRED');
    }
    console.log('PHASE2_ALREADY_APPLIED',JSON.stringify({
      targetDatabase:url.pathname.slice(1),products:96,
      active:68,inactive:28,ingredients:before[0],noMutations:true,
    }));
    process.exitCode=0;
  } else {
    const summary = await prisma.$transaction(async tx => {
      await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(20261122, 96)');
      if (await tx.product.count({where:{code:{in:codeSet}}}) !== 0)
        throw Error('PHASE2_CONCURRENT_ADOPTION_REJECTED');
      const unit = await tx.unit.findUnique({where:{code:'unit'}});
      if (!unit) throw Error('PHASE2_UNIT_MISSING');
      const categories = new Map();
      for (const p of manifest.products) {
        if (categories.has(p.category)) continue;
        const category = await tx.category.upsert({
          where:{name:p.category}, update:{isActive:true},
          create:{name:p.category, slug:slug(p.category)},
        });
        categories.set(p.category,category.id);
      }
      // Do not delete/change codes, quantities, recipes or historical sale relations.
      const archived = await tx.product.updateMany({
        where:{code:{notIn:codeSet},isActive:true},data:{isActive:false},
      });
      const created = [];
      for (const p of manifest.products) {
        const stock = stockNumber(p);
        if (!Number.isSafeInteger(stock) || stock < 0) throw Error('PHASE2_STOCK_SHAPE_INVALID');
        const row = await tx.product.create({data:{
          code:p.sku,name:p.name,description:details(p),categoryId:categories.get(p.category),
          unitId:unit.id,kind:p.kind,brand:p.brand,salePrice:p.priceCop,costPrice:null,
          trackStock:p.kind==='DIRECT_STOCK',requiresBundle:false,currentStock:stock,
          isActive:p.status==='active',
        }});
        created.push(row);
        if (p.kind==='DIRECT_STOCK' && stock > 0) {
          await tx.inventoryMovement.create({data:{
            productId:row.id,type:'INITIAL',quantity:stock,balanceAfter:stock,
            referenceType:'APPROVED_COMMERCIAL_CATALOG',
            referenceId:manifest.sourcePdfSha256,
            notes:'Stock autorizado en catálogo comercial, fila '+p.sourceRow+'. No transferir saldo histórico.',
          }});
        }
        if (p.recipeCopyFrom) {
          const existingRecipe = await tx.product.findUnique({
            where:{code:p.recipeCopyFrom},select:{recipes:{include:{items:true}}},
          });
          const recipe=existingRecipe?.recipes?.[0];
          if (!recipe?.isActive || !recipe.items.length) throw Error('PHASE2_VERIFIED_RECIPE_NOT_FOUND_'+p.sku);
          await tx.recipe.create({data:{
            productId:row.id,name:p.name,isActive:true,yieldQuantity:recipe.yieldQuantity,
            items:{create:recipe.items.map(item=>({
              ingredientId:item.ingredientId,quantity:item.quantity,wastePercent:item.wastePercent,notes:item.notes,
            }))},
          }});
        }
      }
      await tx.auditLog.create({data:{
        action:'APPROVED_COMMERCIAL_CATALOG_ADOPTED',module:'catalog',
        entity:'commercial_catalog',entityId:manifest.sourcePdfSha256,
        actorType:'SYSTEM',source:'approved-catalog-phase2',environment:'local-development-only',
        reasonCode:'OWNER_APPROVED_20261122',
        newValues:{sourcePdfSha256:manifest.sourcePdfSha256,rows:96,active:68,inactive:28,
          archivedLegacyRows:archived.count,skuList:created.map(x=>x.code)},
        metadata:{noProductionWrites:true,recipeSourcesCopied:manifest.products.filter(p=>p.recipeCopyFrom).length,
          preparedSnapshotsPreservedInManifest:true},
      }});
      return {productsCreated:created.length,archivedLegacyRows:archived.count,
        direct:manifest.products.filter(p=>p.kind==='DIRECT_STOCK').length,
        prepared:manifest.products.filter(p=>p.kind==='PREPARED').length,
        recipeCopies:manifest.products.filter(p=>p.recipeCopyFrom).length};
    },{maxWait:15000,timeout:180000,isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
    const after = await Promise.all([
      prisma.ingredient.count(), prisma.product.count(), prisma.recipe.count(),
      prisma.inventoryMovement.count(), prisma.product.count({where:{isActive:true}}),
      prisma.product.count({where:{code:{in:codeSet}}}),
    ]);
    if (after[0] !== before[0] || after[5] !== 96 || after[4] !== 68)
      throw Error('PHASE2_POST_COMMIT_VALIDATION_FAILED');
    console.log('PHASE2_ADOPTION_SUCCEEDED',JSON.stringify({
      targetDatabase:url.pathname.slice(1), before: {ingredients:before[0],products:before[1],recipes:before[2],
        movements:before[3],active:before[4]},
      after: {ingredients:after[0],products:after[1],recipes:after[2],
        movements:after[3],active:after[4]},...summary,
      productionModified:false,
    }));
  }
} catch (error) {
  console.error('PHASE2_ADOPTION_REJECTED',error instanceof Error?error.message:'UNKNOWN_ERROR');
  process.exitCode=1;
} finally {
  await prisma.$disconnect();
}
