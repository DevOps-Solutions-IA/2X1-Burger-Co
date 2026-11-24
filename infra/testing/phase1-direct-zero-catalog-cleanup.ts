/**
 * Phase 1 (November 2026): reversible catalog tidy-up for out-of-stock direct products.
 * Development-only; NEVER run against production.
 *
 * Before running: verify backup, restore it in a disposable DB, validate 21 items,
 * and verify 19 items have zero stock and no product relations/history.
 * The two new active combo drink SKUs MUST remain active. No prices, quantities,
 * identities, history or inventory movements are modified.
 */
import assert from 'node:assert/strict';
import { PrismaClient, ProductKind } from '@prisma/client';
import { AuditContextService } from '../../apps/api/src/modules/audit/audit-context.service';
import { AuditService } from '../../apps/api/src/modules/audit/audit.service';

const u = new URL(process.env.DATABASE_URL ?? 'http://invalid');
const mode = process.env.PHASE1_ZERO_DIRECT_MODE;
const clone = mode === 'rehearsal' && u.hostname === '127.0.0.1'
  && u.port === '55493' && u.pathname === '/phase1_direct_zero_audit_test';
const dev = mode === 'authorized-development' && u.hostname === '127.0.0.1'
  && u.port === '55451' && u.pathname === '/inventory_local_kds_clean_test';
if (!clone && !dev) {
  throw Error('REFUSE: only the approved Phase 1 clone or habitual development DB');
}

const KEEP = ['PRD-COCA-ZERO-400ML','PRD-PEPSI-1500ML'] as const;
const ARCHIVE = [
  'ABLU-600',
  'AIN-LIM-600',
  'BRISA',
  'BETRAÑA MICHELLADA ',
  'Betraña',
  'CACA2.5',
  'CC-ORG-1500',
  'CC-ORG-400',
  'CLUBCOL-269',
  'COLAPOLA-330',
  'Coca-Cola',
  'EGO-FRU-355',
  'GATORADE ',
  'HIT',
  'OMNI-FXMAN-355',
  'OMNI-FXNAR-355',
  'POKER-330',
  'POSTOBON',
  'SODA',
] as const;
assert.equal(ARCHIVE.length,19);
assert.equal(new Set([...ARCHIVE,...KEEP]).size,21);

const db = new PrismaClient();

async function run() {
  const audit = new AuditService(db as never,new AuditContextService());
  const admin = await db.user.findUniqueOrThrow({where:{email:'andres@2x1burger.co'}});
  assert.equal(admin.isActive,true,'active development admin required');

  const original = {
    products:await db.product.count(),
    sales:await db.sale.count(),
    orders:await db.orderTicket.count(),
    movements:await db.inventoryMovement.count(),
    debits:await db.saleInventoryDebit.count(),
    purchases:await db.purchase.count(),
    audit:await db.auditLog.count(),
  };

  const namesAdjusted:string[]=[];
  const result = await db.$transaction(async tx => {
    const matched = await tx.product.findMany({
      where:{kind:ProductKind.DIRECT_STOCK,isActive:true,currentStock:0,trackStock:true},
      include:{
        category:{select:{slug:true}},
        _count:{select:{
          recipes:true,purchaseItems:true,saleItems:true,orderItems:true,
          movements:true,stockCounts:true,bundleVersions:true,
          bundleChildComponents:true,saleInventoryDebits:true,
        }},
      },
    });
    assert.equal(matched.length,21,'exactly 21 zero-stock active direct products expected');
    assert.deepEqual(matched.map(p=>p.code).sort(),[...KEEP,...ARCHIVE].sort(),
      'no unexpected catalog SKU may be modified or silently skipped');

    for (const code of KEEP) {
      const row=matched.find(p=>p.code===code)!;
      assert.equal(row.kind,ProductKind.DIRECT_STOCK);
      assert.equal(row.isActive,true);
      assert.equal(row.currentStock.toString(),'0');
      assert.ok(row._count.bundleChildComponents>=1,'protected drink must still belong to a bundle');
    }

    const untouched = matched.filter(p=>!KEEP.includes(p.code as (typeof KEEP)[number]));
    assert.equal(untouched.length,19);
    for (const row of untouched) {
      assert.ok(['aguas','bebidas'].includes(row.category.slug),'only legacy drinks/waters can be suspended');
      assert.equal(row.currentStock.toString(),'0');
      assert.equal(row.trackStock,true);
      assert.ok(Object.values(row._count).every(count=>count===0),
        'references/history present: refusing reversible archive of '+row.code);
    }

    for (const code of ARCHIVE) {
      const row=untouched.find(p=>p.code===code)!;
      await tx.$queryRawUnsafe('SELECT id FROM products WHERE id = $1 FOR UPDATE',row.id);
      const locked=await tx.product.findUniqueOrThrow({where:{id:row.id}});
      assert.equal(locked.isActive,true);
      assert.equal(locked.currentStock.toString(),'0');
      const displayName=locked.name.trim();
      const update: { isActive: boolean; name?: string } = { isActive: false };
      if (displayName!==locked.name) {
        update.name=displayName;
        namesAdjusted.push(code);
      }
      await tx.product.update({where:{id:row.id},data:update});
      await audit.log({
        userId:admin.id,action:'UPDATE',module:'products',entity:'product',
        entityId:row.id,
        oldValues:{code:row.code,name:row.name,isActive:true},
        newValues:{
          code:row.code,name:displayName,isActive:false,
          reason:'Stock directo cero, sin venta, pedido, compra, movimiento, conteo ni bundle. Suspensión temporal reversible; reactivar tras confirmar surtido/recepción.',
          phase:'Fase 1 depuración 21 productos sin existencias (19 suspendidos, 2 protegidos)',
          priceUntouched:true,stockUntouched:true,
        },
      },tx);
    }
    return {candidates:matched.length,archived:ARCHIVE.length,kept:[...KEEP]};
  },{timeout:60000});

  const after = {
    products:await db.product.count(),
    sales:await db.sale.count(),
    orders:await db.orderTicket.count(),
    movements:await db.inventoryMovement.count(),
    debits:await db.saleInventoryDebit.count(),
    purchases:await db.purchase.count(),
    audit:await db.auditLog.count(),
  };
  for(const k of ['products','sales','orders','movements','debits','purchases'] as const)
    assert.equal(after[k],original[k],'unexpected change in '+k);
  assert.equal(after.audit-original.audit,19,'one audit event per deactivation');
  assert.equal(await db.product.count({where:{code:{in:[...KEEP]},isActive:true}}),2);
  assert.equal(await db.product.count({where:{code:{in:[...ARCHIVE]},isActive:false}}),19);
  assert.equal(await db.product.count({
    where:{kind:ProductKind.DIRECT_STOCK,isActive:true,currentStock:0,trackStock:true},
  }),2);
  for(const code of [...KEEP,...ARCHIVE]) {
    const row=await db.product.findUniqueOrThrow({where:{code}});
    assert.equal(row.currentStock.toString(),'0');
  }
  console.log('PHASE1_ZERO_DIRECT_REVERSIBLE_CATALOG_AUDIT_PASS',
    JSON.stringify({...result,namesAdjusted,historicalCountsPreserved:true,
      auditEvents:19,allStocksZeroUnchanged:true,
      newActiveZeroDirectCount:2,mode}));
}
run().catch(e=>{console.error('PHASE1_ZERO_DIRECT_FAIL',e);process.exitCode=1;})
 .finally(()=>db.$disconnect());
