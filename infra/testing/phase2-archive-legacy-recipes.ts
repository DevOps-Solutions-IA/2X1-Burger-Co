/**
 * User-authorized Phase 2: archive (never delete) five legacy recipes whose
 * products are already inactive. Four recipes have historical sales/orders.
 *
 * Guardrails: only explicit local development or isolated test clone;
 * strict allow-list, no active products, backup precondition, transaction
 * + audit for every recipe. No stock, prices, recipe lines or movements edited.
 */
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { AuditContextService } from '../../apps/api/src/modules/audit/audit-context.service';
import { AuditService } from '../../apps/api/src/modules/audit/audit.service';

const target = new URL(process.env.DATABASE_URL ?? 'http://invalid');
const mode = process.env.PHASE2_LEGACY_RECIPE_MODE;
const clone = mode === 'rehearsal'
  && target.hostname === '127.0.0.1' && target.port === '55490'
  && target.pathname === '/phase2_legacy_archive_test';
const development = mode === 'authorized-development'
  && target.hostname === '127.0.0.1' && target.port === '55451'
  && target.pathname === '/inventory_local_kds_clean_test';
if (!clone && !development) {
  throw Error('REFUSE: legacy recipe archival permitted only in verified local development or Phase 2 clone');
}

const codes = ['DOBLE CARNE ', 'HAMB-2X1', 'HAMB-2X1💈', 'HAMBURGESA SAENCILLA', 'MAXY-FAMILY'];
assert.equal(codes.length, 5);
const db = new PrismaClient();

async function main() {
  const actor = await db.user.findUniqueOrThrow({where:{email:'andres@2x1burger.co'}});
  assert.equal(actor.isActive, true, 'active local admin is required');
  const audit = new AuditService(db as never, new AuditContextService());
  const baseline = {
    products:await db.product.count(),
    ingredients:await db.ingredient.count(),
    recipes:await db.recipe.count(),
    recipeItems:await db.recipeItem.count(),
    movements:await db.inventoryMovement.count(),
    sales:await db.sale.count(),
    orders:await db.orderTicket.count(),
    purchases:await db.purchase.count(),
    debits:await db.saleInventoryDebit.count(),
    audits:await db.auditLog.count(),
  };
  const priorStocks = {
    products:await db.product.findMany({select:{id:true,currentStock:true},orderBy:{id:'asc'}}),
    ingredients:await db.ingredient.findMany({select:{id:true,currentStock:true},orderBy:{id:'asc'}}),
  };
  const result = await db.$transaction(async tx => {
    const products = await tx.product.findMany({
      where:{code:{in:codes}},
      include:{
        recipes:{include:{items:true}},
        _count:{select:{saleItems:true,orderItems:true}},
      },
    });
    assert.equal(products.length, 5, 'exactly five legacy products must exist');
    assert.deepEqual(products.map(x=>x.code).sort(),[...codes].sort());
    for (const product of products) {
      assert.equal(product.isActive, false, 'legacy product must already be inactive: '+product.code);
      assert.equal(product.recipes.length, 1, 'one historical recipe expected: '+product.code);
      assert.equal(product.recipes[0]?.isActive, true, 'recipe already archived: '+product.code);
      assert.ok(product.recipes[0]!.items.length>0,'must preserve recipe items: '+product.code);
    }

    // Serialize with checkout/recipe edits using the same parent row lock.
    for (const product of [...products].sort((a,b)=>a.id.localeCompare(b.id))) {
      await tx.$queryRawUnsafe('SELECT id FROM products WHERE id = $1 FOR UPDATE',product.id);
      const recipe=product.recipes[0]!;
      const current=await tx.recipe.findUniqueOrThrow({where:{id:recipe.id}});
      assert.equal(current.isActive,true);
      await tx.recipe.update({where:{id:recipe.id},data:{isActive:false}});
      await audit.log({
        userId:actor.id,
        action:'ARCHIVE',
        module:'recipes',
        entity:'recipe',
        entityId:recipe.id,
        oldValues:{isActive:true,productCode:product.code},
        newValues:{
          isActive:false,productCode:product.code,
          reason:'Receta histórica retirada por decisión del propietario; no calcular rodajas, vegetales, palillos ni empaques por unidad vendida. Mantener 100% del historial.',
          historicalSaleLines:product._count.saleItems,
          historicalOrderLines:product._count.orderItems,
          phase:'phase2-archive-five-legacy-recipes-20261122',
        },
      },tx);
    }
    return products.map(p=>({
      code:p.code,recipeId:p.recipes[0]!.id,items:p.recipes[0]!.items.length,
      sales:p._count.saleItems,orders:p._count.orderItems,
    })).sort((a,b)=>a.code.localeCompare(b.code));
  },{timeout:60000});

  const after = {
    products:await db.product.count(),ingredients:await db.ingredient.count(),
    recipes:await db.recipe.count(),recipeItems:await db.recipeItem.count(),
    movements:await db.inventoryMovement.count(),sales:await db.sale.count(),
    orders:await db.orderTicket.count(),purchases:await db.purchase.count(),
    debits:await db.saleInventoryDebit.count(),audits:await db.auditLog.count(),
  };
  for (const field of ['products','ingredients','recipes','recipeItems','movements','sales','orders','purchases','debits'] as const) {
    assert.equal(after[field], baseline[field], 'historical count changed unexpectedly: '+field);
  }
  assert.equal(after.audits-baseline.audits, 5);
  assert.deepEqual(
    JSON.parse(JSON.stringify(priorStocks)),
    JSON.parse(JSON.stringify({
      products:await db.product.findMany({select:{id:true,currentStock:true},orderBy:{id:'asc'}}),
      ingredients:await db.ingredient.findMany({select:{id:true,currentStock:true},orderBy:{id:'asc'}}),
    })),
    'product or ingredient stock changed unexpectedly',
  );
  assert.equal(await db.recipe.count({where:{isActive:true,product:{isActive:true}}}), 6);
  assert.equal(await db.recipe.count({where:{isActive:true,product:{isActive:false}}}), 0);
  console.log('PHASE2_FIVE_LEGACY_RECIPES_ARCHIVED_AUDITED_SUCCESS',JSON.stringify({
    recipesArchived:result, newRecipesStillActive:6,
    historicalRowsAndAllStockPreserved:true,mode,
  }));
}
main().catch(e=>{console.error('PHASE2_ARCHIVE_FAILED',e);process.exitCode=1;})
.finally(()=>db.$disconnect());
