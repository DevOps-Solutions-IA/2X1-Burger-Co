/**
 * Owner-authorized development product deduplication.
 * The PDF/96-row source remains immutable; 7 redundant inactive commercial rows
 * are excluded by this later owner instruction, and 24 unreferenced old dev products
 * are deleted. 14 historical product rows linked to sales, orders or recipes stay
 * in the DB (hidden from the commercial UI), to preserve referential integrity.
 *
 * This is NOT a seed and NEVER targets production.
 */
import { PrismaClient, Prisma } from '@prisma/client';
import { readFileSync, lstatSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

const root=resolve(import.meta.dirname,'../..');
const source=JSON.parse(readFileSync(resolve(root,'docs/catalogo/catalogo-skus-aprobados.json'),'utf8'));
const input=process.env.DATABASE_URL;
const mode=process.env.PRODUCT_DEDUP_MODE;
if(!input || !['rehearsal','owner-approved-development'].includes(mode))throw Error('PRODUCT_DEDUP_MODE_REQUIRED');
const url=new URL(input);
if(url.protocol!=='postgresql:' || url.hostname!=='127.0.0.1' || url.searchParams.has('host')
  || url.searchParams.has('sslmode'))throw Error('PRODUCT_DEDUP_LOCAL_ONLY');
const rehearsal=mode==='rehearsal' && url.pathname==='/inventory_product_dedup_rehearsal_test';
const development=mode==='owner-approved-development'
  && url.port==='55451' && url.pathname==='/inventory_local_kds_clean_test'
  && process.env.PRODUCT_DEDUP_APPROVAL==='REMOVE_UNREFERENCED_AND_7_DUPLICATES';
if(!rehearsal&&!development)throw Error('PRODUCT_DEDUP_DATABASE_DENIED');
if(development){
  const backup=process.env.PRODUCT_DEDUP_BACKUP_FILE;
  const digest=process.env.PRODUCT_DEDUP_BACKUP_SHA256;
  if(!backup?.startsWith('/home/wundah/.local/share/2x1-backups/')
    || !/^[a-f0-9]{64}$/.test(digest??''))throw Error('PRODUCT_DEDUP_BACKUP_REQUIRED');
  const stat=lstatSync(backup);
  if(!stat.isFile() || stat.isSymbolicLink() || (stat.mode&0o077)!==0
    || createHash('sha256').update(readFileSync(backup)).digest('hex')!==digest)
    throw Error('PRODUCT_DEDUP_BACKUP_INVALID');
}
if(source.products.length!==96 ||
  source.products.filter(x=>x.status==='active').length!==68 ||
  source.products.filter(x=>x.status==='inactive').length!==28)throw Error('APPROVED_MANIFEST_CHANGED');

const canonical=new Set(source.products.map(x=>x.sku));
const norm=x=>x.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase().replace(/\s+/g,' ');
const active=new Map(source.products.filter(x=>x.status==='active').map(x=>[norm(x.name),x.sku]));
const approvedDuplicates=source.products.filter(x=>x.status==='inactive'&&active.has(norm(x.name)))
  .map(x=>({remove:x.sku,keep:active.get(norm(x.name))}));
if(approvedDuplicates.length!==7) throw Error('EXPECTED_SEVEN_EXACT_CATALOG_DUPLICATES');
const dupCodes=new Set(approvedDuplicates.map(x=>x.remove));
const db=new PrismaClient();
const refProps=['saleItems','orderItems','purchaseItems','recipes','bundleVersions',
  'bundleChildComponents','saleInventoryDebits','stockCounts'];
try {
  const result=await db.$transaction(async tx=>{
    await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(20261122, 20261123)');
    await tx.$executeRawUnsafe('LOCK TABLE products, inventory_movements IN SHARE ROW EXCLUSIVE MODE');
    const rows=await tx.product.findMany({select:{
      id:true,code:true,name:true,isActive:true,currentStock:true,
      _count:{select:{
        saleItems:true,orderItems:true,purchaseItems:true,recipes:true,
        bundleVersions:true,bundleChildComponents:true,saleInventoryDebits:true,
        stockCounts:true,movements:true,
      }},
    }});
    const [ingredientCount,activeProducts,sales,orders]=await Promise.all([
      tx.ingredient.count(),tx.product.count({where:{isActive:true}}),
      tx.sale.count(),tx.orderTicket.count(),
    ]);
    const catalogPresent=rows.filter(x=>canonical.has(x.code));
    const old=rows.filter(x=>!canonical.has(x.code));
    if(ingredientCount!==6 || activeProducts!==68 || sales<17 || orders<63)
      throw Error('PRODUCT_DEDUP_UNEXPECTED_LIVE_BASELINE');
    if(rows.length===103 && catalogPresent.length===89 && old.length===14 &&
      !catalogPresent.some(x=>dupCodes.has(x.code))){
      const prior=await tx.auditLog.count({where:{action:'OWNER_APPROVED_PRODUCT_DEDUP_20261122'}});
      if(prior!==1)throw Error('PRODUCT_DEDUP_AUDIT_MISSING');
      return {replay:true,commercial:89,historical:14,active:68,deleted:0};
    }
    if(rows.length!==134 || catalogPresent.length!==96 || old.length!==38)
      throw Error('PRODUCT_DEDUP_UNEXPECTED_PRODUCT_COUNT');
    for(const item of approvedDuplicates){
      const removing=rows.find(p=>p.code===item.remove);
      const keeping=rows.find(p=>p.code===item.keep);
      if(!removing || !keeping || removing.isActive || !keeping.isActive ||
        norm(removing.name)!==norm(keeping.name))throw Error('PRODUCT_DEDUP_IDENTITY_MISMATCH_'+item.remove);
    }
    const removals=[];
    const retained=[];
    for(const p of rows){
      if(p.isActive)continue;
      const isDup=dupCodes.has(p.code);
      const isOld=!canonical.has(p.code);
      if(!isDup&&!isOld)continue;
      const refs=refProps.reduce((sum,key)=>sum+p._count[key],0);
      if(refs>0){
        if(isDup)throw Error('PRODUCT_DEDUP_DUPLICATE_HAS_LIVE_REFERENCES_'+p.code);
        retained.push({code:p.code,references:refs});
        continue;
      }
      removals.push({id:p.id,code:p.code,name:p.name,
        isCommercialDuplicate:isDup,movements:p._count.movements,
        currentStock:p.currentStock.toString()});
    }
    const removedDup=removals.filter(x=>x.isCommercialDuplicate).length;
    const removedOld=removals.length-removedDup;
    if(removedDup!==7 || removedOld!==24 || retained.length!==14)
      throw Error('PRODUCT_DEDUP_CANDIDATE_COUNT_CHANGED '+JSON.stringify({
        removedDup,removedOld,retained:retained.length
      }));
    const ids=removals.map(x=>x.id);
    const movementDeletion=await tx.inventoryMovement.deleteMany({where:{productId:{in:ids}}});
    const removed=await tx.product.deleteMany({where:{id:{in:ids},isActive:false}});
    if(removed.count!==31)throw Error('PRODUCT_DEDUP_DELETE_CONFLICT');
    const remaining=await tx.product.findMany({select:{code:true,name:true,isActive:true}});
    if(remaining.length!==103
      || remaining.filter(x=>x.isActive).length!==68
      || remaining.filter(x=>canonical.has(x.code)).length!==89
      || remaining.filter(x=>!canonical.has(x.code)).length!==14
      || remaining.some(x=>dupCodes.has(x.code)))
      throw Error('PRODUCT_DEDUP_POSTCONDITION_FAILED');
    await tx.auditLog.create({data:{
      action:'OWNER_APPROVED_PRODUCT_DEDUP_20261122',module:'catalog',
      entity:'development_catalog',entityId:'inventory_local_kds_clean_test',
      actorType:'SYSTEM',source:'owner-approved-product-dedup',
      environment:'local-development-only',
      reasonCode:'OWNER_EXPLICIT_REMOVE_DUPLICATES',
      newValues:{
        before:134,after:103,commercial:89,active:68,
        inactiveUniqueCommercial:21,referencedHistorical:14,
        removedCommercialDuplicateCodes:approvedDuplicates,
        removedOldCount:removedOld,
        removedInventoryMovements:movementDeletion.count,
      },
      metadata:{productionModified:false,removedOldCodes:removals.filter(x=>!x.isCommercialDuplicate).map(x=>x.code),
        referencedLegacyRetained:retained,backupSha256:process.env.PRODUCT_DEDUP_BACKUP_SHA256??'REHEARSAL'},
    }});
    return {replay:false,before:134,after:remaining.length,active:68,
      commercial:89,historical:14,deleted:removed.count,
      removedCommercialDuplicates:removedDup,removedUnreferencedLegacy:removedOld,
      removedMovements:movementDeletion.count,
      preservedReferencedHistorical:retained,canonicalDuplicateMappings:approvedDuplicates};
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,maxWait:15000,timeout:120000});
  console.log('OWNER_PRODUCT_DEDUP_SUCCESS',JSON.stringify(result));
}catch(e){
  console.error('OWNER_PRODUCT_DEDUP_REJECTED',e instanceof Error?e.message:'UNKNOWN');
  process.exitCode=1;
}finally{await db.$disconnect();}
