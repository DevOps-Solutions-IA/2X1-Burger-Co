import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { AuditContextService } from '../../apps/api/src/modules/audit/audit-context.service';
import { AuditService } from '../../apps/api/src/modules/audit/audit.service';

const url=new URL(process.env.DATABASE_URL??'http://invalid');
if(url.hostname!=='127.0.0.1'||url.port!=='55496'||url.pathname!=='/phase3_ui_preview_test')
  throw Error('ONLY_ISOLATED_PHASE3_DEMO_DB_ALLOWED');
const db=new PrismaClient();
async function main(){
 const actor=await db.user.findUniqueOrThrow({where:{email:'demo.fase3@localhost.test'}});
 const audit=new AuditService(db as never,new AuditContextService());
 const targets=[
  {code:'CMB-UNO-ZERO400',name:'COMBO 1 + papas 120 g + Zero 400 ml (DEMO)'},
  {code:'CMB-MAXY-FAMILY',name:'MAXY FAMILY: 6 hamburguesas + papas 120 g + Pepsi 1,5 L (DEMO)'},
 ];
 await db.$transaction(async tx=>{
  for(const target of targets){
   const product=await tx.product.findUniqueOrThrow({where:{code:target.code}});
   assert.equal(product.kind,'PREPARED');
   if(product.name===target.name)continue;
   await tx.product.update({where:{id:product.id},data:{name:target.name}});
   await tx.recipe.update({where:{productId:product.id},data:{name:target.name}});
   await audit.log({
     userId:actor.id,action:'UPDATE',module:'products',entity:'product',entityId:product.id,
     oldValues:{name:product.name},newValues:{name:target.name},
   },tx);
   console.log('KITCHEN_COMBO_LABEL_UPDATED',target.code,target.name);
  }
 });
 console.log('PHASE3_KITCHEN_COMBO_LABELS_SHOW_DIRECT_COMPONENTS');
}
main().catch(e=>{console.error('PHASE3_LABELS_FAILED',e);process.exitCode=1;})
  .finally(()=>db.$disconnect());
