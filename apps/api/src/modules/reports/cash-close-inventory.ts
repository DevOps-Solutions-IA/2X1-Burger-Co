import { Prisma } from '@prisma/client';

export type ClosingStockRow = {
  openingBasis?: 'opening_snapshot' | 'prior_movement' | 'unavailable';
  name: string; code: string; unit: string; opening: number | null; entries: number;
  adjustments: number; consumed: number; waste: number; other: number;
  closing: number | null; counted: number | null; countDifference: number | null; countedAt: string | null;
};
export type ClosingDrinkRow = { name: string; code: string; quantity: number; directQuantity: number; bundleQuantity: number; total: number };
export type ClosingInventory = {
  version: 1; basis: 'recorded_movements'; start: string; end: string;
  main: ClosingStockRow[]; beverages: ClosingStockRow[]; natural: ClosingDrinkRow[];
};
type StockQueryRow = Omit<ClosingStockRow, 'opening' | 'entries' | 'adjustments' | 'consumed' | 'waste' | 'other' | 'closing' | 'counted' | 'countDifference' | 'countedAt'> & {
  kind: 'MAIN' | 'BEVERAGE'; opening: Prisma.Decimal | null; entries: Prisma.Decimal; adjustments: Prisma.Decimal;
  consumed: Prisma.Decimal; waste: Prisma.Decimal; other: Prisma.Decimal;
  closing: Prisma.Decimal | null; counted: Prisma.Decimal | null; countDifference: Prisma.Decimal | null; countedAt: Date | null;
};
type NaturalQueryRow = {name: string; code: string; quantity: Prisma.Decimal; directQuantity: Prisma.Decimal; bundleQuantity: Prisma.Decimal; total: Prisma.Decimal};
const n = (value: Prisma.Decimal | number | string | null) => value === null ? null : new Prisma.Decimal(value).toNumber();

export function shapeClosingInventory(start: Date, end: Date, stock: StockQueryRow[], natural: NaturalQueryRow[]): ClosingInventory {
  const rows = stock.map(({kind, ...r}) => ({kind, row: {
    name: r.name, code: r.code, unit: r.unit, openingBasis: r.openingBasis, opening: n(r.opening), entries: n(r.entries)!,
    adjustments: n(r.adjustments)!, consumed: n(r.consumed)!, waste: n(r.waste)!, other: n(r.other)!,
    closing: n(r.closing), counted: n(r.counted), countDifference: n(r.countDifference), countedAt: r.countedAt?.toISOString() ?? null,
  }}));
  return {version:1, basis:'recorded_movements', start:start.toISOString(), end:end.toISOString(),
    main:rows.filter(r=>r.kind==='MAIN').map(r=>r.row), beverages:rows.filter(r=>r.kind==='BEVERAGE').map(r=>r.row),
    natural:natural.map(r=>({name:r.name,code:r.code,quantity:n(r.quantity)!,directQuantity:n(r.directQuantity)!,bundleQuantity:n(r.bundleQuantity)!,total:n(r.total)!}))};
}

/** Actual recorded stock movements; session-linked net sale debits are not inferred from recipes.
 * Opening/closing balances and counts are distinct evidence; null is never converted to zero.
 * Categories and names are captured as of report generation. Prisma Date parameters
 * are timestamptz; stored timestamp columns are UTC without time zone. Compare in UTC. */
export async function readClosingInventory(db: Pick<Prisma.TransactionClient,'$queryRaw'>, sessionId: string, start: Date, end: Date): Promise<ClosingInventory> {
  const stock = await db.$queryRaw<StockQueryRow[]>`
WITH relevant AS (
 SELECT 'MAIN' AS kind, 'I' AS entity, i.id, i.name, i.code, u.code AS unit
 FROM ingredients i JOIN units u ON u.id=i."unitId"
 WHERE i.code IN ('CARNE-100','PAN-HAMB','PAPA-PORCION','INS-CARNE-HAMB-100G','INS-PAN-HAMB-1U','INS-PAPA-FRANCESA-PORCION')
 UNION ALL
 SELECT 'BEVERAGE','P',p.id,p.name,p.code,u.code FROM products p JOIN categories c ON c.id=p."categoryId" JOIN units u ON u.id=p."unitId"
 WHERE p."trackStock" AND (c.slug IN ('bebidas','aguas','com-coca-cola','com-quatro','com-sprite','com-sodas-saborizadas','com-jugos-y-bebidas')
 OR c.slug ~ '^com-(aguas-|bebidas-|cervezas-|gaseosas-|otras-gaseosas-|jugos-envasados-|postobon-)')
 AND (p."isActive" OR EXISTS(SELECT 1 FROM inventory_movements m WHERE m."productId"=p.id AND m."occurredAt" BETWEEN (${start}::timestamptz AT TIME ZONE 'UTC') AND (${end}::timestamptz AT TIME ZONE 'UTC')))
), movements AS (
 SELECT r.id AS entity_id,r.entity,m.* FROM relevant r JOIN inventory_movements m
 ON (r.entity='I' AND m."ingredientId"=r.id) OR (r.entity='P' AND m."productId"=r.id)
 WHERE m."occurredAt" <= (${end}::timestamptz AT TIME ZONE 'UTC')
), net_debits AS (
 SELECT COALESCE(d."ingredientId",d."productId") AS id, CASE WHEN d."ingredientId" IS NOT NULL THEN 'I' ELSE 'P' END AS entity, SUM(d.quantity) consumed
 FROM sale_inventory_debits d JOIN sales s ON s.id=d."saleId"
 LEFT JOIN sale_inventory_reversals rev ON rev."debitId"=d.id AND rev."createdAt"<=(${end}::timestamptz AT TIME ZONE 'UTC')
 WHERE s."cashSessionId"=${sessionId} AND s.status='PAID' AND d."occurredAt" <= (${end}::timestamptz AT TIME ZONE 'UTC')
 AND rev.id IS NULL GROUP BY 1,2
)
SELECT r.kind,r.name,r.code,r.unit,COALESCE(os.balance,b."balanceAfter") opening,CASE WHEN e."occurredAt" >= (${start}::timestamptz AT TIME ZONE 'UTC') THEN e."balanceAfter" ELSE COALESCE(os.balance,e."balanceAfter") END closing,
 CASE WHEN os.balance IS NOT NULL THEN 'opening_snapshot' WHEN b."balanceAfter" IS NOT NULL THEN 'prior_movement' ELSE 'unavailable' END "openingBasis",
 COALESCE(a.entries,0) entries,COALESCE(a.adjustments,0) adjustments,COALESCE(a.waste,0) waste,COALESCE(a.other,0) other,
 COALESCE(d.consumed,0) consumed,k."countedStock" counted,k.difference "countDifference",k."completedAt" "countedAt"
FROM relevant r
LEFT JOIN LATERAL (
 SELECT (j->>'balance')::numeric AS balance FROM reports_snapshots snap
 CROSS JOIN LATERAL jsonb_array_elements(snap.payload->'items') j
 WHERE snap.id='inventory-opening-' || ${sessionId} AND snap.type='INVENTORY_OPENING'
 AND snap."periodStart"=(${start}::timestamptz AT TIME ZONE 'UTC') AND snap.payload->>'sessionId'=${sessionId}
 AND j->>'id'=r.id AND j->>'entity'=r.entity AND j->>'unit'=r.unit
 LIMIT 1
) os ON TRUE
LEFT JOIN net_debits d ON d.id=r.id AND d.entity=r.entity
LEFT JOIN LATERAL (SELECT m."balanceAfter" FROM movements m WHERE m.entity_id=r.id AND m.entity=r.entity AND m."occurredAt"<(${start}::timestamptz AT TIME ZONE 'UTC')
 ORDER BY m."occurredAt" DESC,m."createdAt" DESC,m.id DESC LIMIT 1) b ON TRUE
LEFT JOIN LATERAL (SELECT m."balanceAfter",m."occurredAt" FROM movements m WHERE m.entity_id=r.id AND m.entity=r.entity
 ORDER BY m."occurredAt" DESC,m."createdAt" DESC,m.id DESC LIMIT 1) e ON TRUE
LEFT JOIN LATERAL (SELECT
 SUM(m.quantity) FILTER(WHERE m.type IN ('INITIAL','PURCHASE','RETURN')) entries,
 SUM(m.quantity) FILTER(WHERE m.type='ADJUSTMENT') adjustments,
 -SUM(m.quantity) FILTER(WHERE m.type IN ('WASTE','DAMAGE')) waste,
 SUM(m.quantity) FILTER(WHERE m.type='INTERNAL_USE') other
 FROM movements m WHERE m.entity_id=r.id AND m.entity=r.entity AND m."occurredAt" >= (${start}::timestamptz AT TIME ZONE 'UTC')) a ON TRUE
LEFT JOIN LATERAL (SELECT ci."countedStock",ci.difference,cs."completedAt" FROM stock_count_items ci
 JOIN stock_count_sessions cs ON cs.id=ci."sessionId"
 WHERE ((r.entity='I' AND ci."ingredientId"=r.id) OR (r.entity='P' AND ci."productId"=r.id))
 AND cs.status='COMPLETED' AND cs."completedAt" BETWEEN (${start}::timestamptz AT TIME ZONE 'UTC') AND (${end}::timestamptz AT TIME ZONE 'UTC')
 ORDER BY cs."completedAt" DESC,ci.id DESC LIMIT 1) k ON TRUE
WHERE r.kind='MAIN' OR d.consumed IS NOT NULL OR a.entries IS NOT NULL OR a.adjustments IS NOT NULL OR a.waste IS NOT NULL OR k."completedAt" IS NOT NULL OR os.balance IS NOT NULL OR b."balanceAfter" IS NOT NULL
ORDER BY r.kind DESC,r.name,r.code
`;
  const natural = await db.$queryRaw<NaturalQueryRow[]>`
WITH paid_items AS (
 SELECT si.* FROM sale_items si JOIN sales s ON s.id=si."saleId"
 WHERE s."cashSessionId"=${sessionId} AND s.status='PAID' AND s."soldAt" <= (${end}::timestamptz AT TIME ZONE 'UTC')
), drink_lines AS (
 SELECT si."productId" id,si.quantity direct,0::numeric bundled,si."totalPrice" total FROM paid_items si
 UNION ALL
 SELECT bc."productId",0::numeric,si.quantity*bc.quantity,0::numeric FROM paid_items si
 JOIN product_bundle_components bc ON bc."bundleVersionId"=si."bundleVersionId"
)
SELECT p.name,p.code,SUM(d.direct+d.bundled) quantity,SUM(d.direct) "directQuantity",
 SUM(d.bundled) "bundleQuantity",SUM(d.total) total FROM drink_lines d
 JOIN products p ON p.id=d.id JOIN categories c ON c.id=p."categoryId"
 WHERE c.slug IN ('com-jugos-naturales-en-agua-16-oz','com-jugos-naturales-en-leche-16-oz','com-limonadas-naturales')
 OR (c.slug='com-jugos-y-bebidas' AND p.code LIKE 'BAT-PUL-%')
 GROUP BY p.id,p.name,p.code ORDER BY p.name,p.code
`;
  return shapeClosingInventory(start,end,stock,natural);
}

/** Capture book stock as the cash session opens. This is not a physical count.
 * Written in the same transaction as opening/reopening and never updated. */
export async function captureCashOpeningInventory(db: Prisma.TransactionClient, session: {id:string;openedAt:Date}, actorId: string) {
  const items = await db.$queryRaw<Array<{ id:string;entity:string;code:string;unit:string;balance:Prisma.Decimal }>>`
 SELECT i.id,'I' AS entity,i.code,u.code AS unit,i."currentStock" AS balance FROM ingredients i JOIN units u ON u.id=i."unitId" WHERE i."isActive"
 UNION ALL SELECT p.id,'P',p.code,u.code,p."currentStock" FROM products p JOIN units u ON u.id=p."unitId" WHERE p."isActive" AND p."trackStock"
 ORDER BY entity,id
 `;
  await db.reportSnapshot.create({data:{id:'inventory-opening-'+session.id,name:'Inventario de apertura',type:'INVENTORY_OPENING',
    periodStart:session.openedAt,periodEnd:session.openedAt,generatedById:actorId,
    payload:{version:1,sessionId:session.id,capturedAt:session.openedAt.toISOString(),items:items.map(r=>({...r,balance:r.balance.toString()}))}}});
}
