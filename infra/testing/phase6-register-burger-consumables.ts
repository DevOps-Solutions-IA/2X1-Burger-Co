/**
 * Phase 6: registered owner-confirmed consumables, with zero invented opening stock.
 * No legacy product, recipe or sale is changed by this script.
 *
 * Allowed DBs: isolated phase6 clone or explicitly authorized habitual development.
 * Production, real payments and WhatsApp are not supported.
 */
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { AuditContextService } from '../../apps/api/src/modules/audit/audit-context.service';
import { AuditService } from '../../apps/api/src/modules/audit/audit.service';
import { IngredientsService } from '../../apps/api/src/modules/ingredients/ingredients.service';
import {
  BURGER_PICK_INGREDIENT_CODE,
  BURGER_TAKEAWAY_PACK_INGREDIENT_CODE,
} from '../../apps/api/src/modules/inventory/burger-consumables';

const target = new URL(process.env.DATABASE_URL ?? 'http://invalid');
const mode = process.env.PHASE6_CONSUMABLES_MODE;
const isolated = mode === 'rehearsal' && target.hostname === '127.0.0.1'
  && target.port === '55487' && target.pathname === '/phase6_integration_test';
const development = mode === 'authorized-development' && target.hostname === '127.0.0.1'
  && target.port === '55451' && target.pathname === '/inventory_local_kds_clean_test';
if (!isolated && !development) {
  throw Error('REFUSE: only explicitly authorized phase6 development or isolated rehearsal databases');
}
const db = new PrismaClient();
async function main(){
  const [identity] = await db.$queryRaw<Array<{name:string}>>`SELECT current_database() AS name`;
  assert.equal(identity?.name, isolated ? 'phase6_integration_test' : 'inventory_local_kds_clean_test');
  if (development) {
    assert.equal(await db.cashSession.count({where:{status:'OPEN'}}),0,
      'No consumable deployment while a habitual-development cash shift is open');
    assert.equal(await db.orderTicket.count({where:{
      status:{in:['OPEN','IN_PREPARATION','SERVED','PAYMENT_PENDING']},
    }}),0,'No consumable deployment while historic orders are active');
  }
  const legacy = await db.ingredient.findMany({where:{code:{in:[
    BURGER_PICK_INGREDIENT_CODE,BURGER_TAKEAWAY_PACK_INGREDIENT_CODE,
  ]}}});
  assert.equal(legacy.length,2,'Exactly two existing historical SKU rows required');
  const unit = await db.unit.findUniqueOrThrow({where:{code:'unit'}});
  const admin = await db.user.findUniqueOrThrow({where:{email:'andres@2x1burger.co'}});
  assert.ok(admin.isActive);
  const audit = new AuditService(db as never, new AuditContextService());
  const ingredients = new IngredientsService(db as never,audit);
  const picks = legacy.find(row=>row.code===BURGER_PICK_INGREDIENT_CODE)!;
  const wraps = legacy.find(row=>row.code===BURGER_TAKEAWAY_PACK_INGREDIENT_CODE)!;
  assert.ok(picks.isActive && wraps.isActive,'historical SKU must remain active');
  assert.ok(picks.unitId===unit.id && wraps.unitId===unit.id,'base unit must be each item');
  const beforeStock=new Map(legacy.map(row=>[row.code,row.currentStock.toString()]));
  const beforeMovementCount=await db.inventoryMovement.count();
  const beforeIngredientCount=await db.ingredient.count();
  assert.equal(await db.ingredientPackageConversion.count({where:{ingredientId:{in:[picks.id,wraps.id]}}}),0,
    'Refuse migration retry or incomplete conversions; restore backup first');
  await ingredients.update(picks.id,{
    name:'Palillos para hamburguesa — unidad',
    description:'1 palillo automático por hamburguesa, para mesa, mostrador, para llevar y domicilio. Paquete=100; caja=1000. El código histórico de palillos se conserva por Kardex.',
  },admin.id);
  await ingredients.update(wraps.id,{
    name:'Empaque hamburguesa para llevar — unidad',
    description:'1 empaque automático por hamburguesa para llevar o a domicilio. Mesa/mostrador no consume empaque. Paquete=100. Se conserva el SKU histórico y todos sus movimientos.',
  },admin.id);
  await ingredients.upsertPackageConversion(picks.id,'PACK100',
    {unitsPerPackage:100,isVerified:true},admin.id);
  await ingredients.upsertPackageConversion(picks.id,'CAJA1000',
    {unitsPerPackage:1000,isVerified:true},admin.id);
  await ingredients.upsertPackageConversion(wraps.id,'PACK100',
    {unitsPerPackage:100,isVerified:true},admin.id);
  const conversions=await db.ingredientPackageConversion.findMany({
    where:{ingredientId:{in:[picks.id,wraps.id]}},
  });
  assert.equal(conversions.length,3);
  for(const [ingredientId,code,units] of [
    [picks.id,'PACK100',100],
    [picks.id,'CAJA1000',1000],
    [wraps.id,'PACK100',100],
  ] as const){
    const found=conversions.find(row=>row.ingredientId===ingredientId&&row.presentationCode===code);
    assert.ok(found?.isVerified,code);
    assert.equal(found.unitsPerPackage.toNumber(),units);
  }
  assert.equal((await db.ingredient.findUniqueOrThrow({where:{id:picks.id}})).currentStock.toString(),
    beforeStock.get(BURGER_PICK_INGREDIENT_CODE));
  assert.equal((await db.ingredient.findUniqueOrThrow({where:{id:wraps.id}})).currentStock.toString(),
    beforeStock.get(BURGER_TAKEAWAY_PACK_INGREDIENT_CODE));
  assert.equal(await db.inventoryMovement.count(),beforeMovementCount,'Must not insert fictitious stock');
  assert.equal(await db.ingredient.count(),beforeIngredientCount,'No duplicate ingredient records');
  console.log('PHASE6_EXISTING_BURGER_SUPPLIES_CONFIGURED_WITHOUT_DUPLICATES',JSON.stringify({
    mode,existingIngredientsReused:2,pickPack100:100,pickBox1000:1000,wrapPack100:100,
    originalStockPreserved:true,originalKardexPreserved:true,existingRecipesUnmodified:true,
  }));
}
main().catch(e=>{console.error('PHASE6_SETUP_FAILED',e?.stack??e);process.exitCode=1;})
.finally(async()=>db.$disconnect());
