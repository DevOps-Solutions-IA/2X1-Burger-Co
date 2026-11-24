\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout='8s';
SET LOCAL statement_timeout='70s';
SELECT pg_advisory_xact_lock(20261123,121);
LOCK TABLE ingredients, recipes, recipe_items, inventory_movements IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE potato record; r record; p record;
BEGIN
 IF current_database() NOT IN ('inventory_local_kds_clean_test','inventory_potato_portion_rehearsal_test')
  OR current_setting('application_name')<>'owner-potato-portion-unit-20261123'
 THEN RAISE EXCEPTION 'POTATO_PORTION_TARGET_DENIED'; END IF;
 IF (SELECT count(*) FROM products)<>103 OR
    (SELECT count(*) FROM products WHERE "isActive")<>68 OR
    (SELECT count(*) FROM ingredients)<>7
 THEN RAISE EXCEPTION 'POTATO_PORTION_BASELINE_CHANGED'; END IF;
 SELECT * INTO p FROM products WHERE code='ACO-PORCION-DE-PAPAS-A-LA-FRANCESA-011';
 IF p.id IS NULL OR p.kind::text<>'PREPARED' OR NOT p."isActive"
 OR p."requiresBundle" OR p."trackStock"
 THEN RAISE EXCEPTION 'POTATO_PRODUCT_MUST_BE_INDIVIDUAL_PREPARED'; END IF;
 SELECT * INTO r FROM recipes WHERE "productId"=p.id;
 IF r.id IS NULL OR NOT r."isActive" OR r."yieldQuantity"<>1 OR
 (SELECT count(*) FROM recipe_items WHERE "recipeId"=r.id)<>1
 THEN RAISE EXCEPTION 'POTATO_RECIPE_CONCURRENTLY_CHANGED'; END IF;
 SELECT * INTO potato FROM ingredients WHERE code IN
 ('INS-PAPA-FRANCESA-G','INS-PAPA-FRANCESA-PORCION');
 IF NOT FOUND OR
 (SELECT count(*) FROM ingredients WHERE code IN
 ('INS-PAPA-FRANCESA-G','INS-PAPA-FRANCESA-PORCION'))<>1 OR NOT potato."isActive"
 THEN RAISE EXCEPTION 'POTATO_INGREDIENT_IDENTITY_UNEXPECTED'; END IF;
 IF EXISTS(SELECT 1 FROM sale_inventory_debits WHERE "ingredientId"=potato.id)
 OR EXISTS(SELECT 1 FROM purchase_items WHERE "ingredientId"=potato.id)
 OR EXISTS(SELECT 1 FROM stock_count_items WHERE "ingredientId"=potato.id)
 OR EXISTS(SELECT 1 FROM ingredient_package_conversions WHERE "ingredientId"=potato.id)
 THEN RAISE EXCEPTION 'POTATO_REFERENCES_REQUIRE_MANUAL_RECONCILIATION'; END IF;
 IF potato.code='INS-PAPA-FRANCESA-G' THEN
   IF potato."unitId"<>(SELECT id FROM units WHERE code='gram') OR
     potato."currentStock"<>100 OR
     (SELECT count(*) FROM inventory_movements WHERE "ingredientId"=potato.id)<>1 OR
     (SELECT sum(quantity) FROM inventory_movements WHERE "ingredientId"=potato.id)<>100 OR
     (SELECT count(*) FROM recipe_items WHERE "recipeId"=r.id AND
       "ingredientId"=potato.id AND quantity=120 AND "wastePercent"=0)<>1
   THEN RAISE EXCEPTION 'POTATO_GRAM_BASELINE_CHANGED'; END IF;
 ELSE
   IF potato."unitId"<>(SELECT id FROM units WHERE code='unit') OR
    (SELECT count(*) FROM recipe_items WHERE "recipeId"=r.id AND
      "ingredientId"=potato.id AND quantity=1 AND "wastePercent"=0)<>1 OR
    NOT EXISTS(SELECT 1 FROM audit_logs WHERE id='dev-potato-portions-20261123')
   THEN RAISE EXCEPTION 'POTATO_ALREADY_MIGRATED_BUT_INVALID'; END IF;
 END IF;
END $$;

-- One and only one gram-to-portions conversion. The 100 grams entered in
-- development cannot be mistaken for 100 finished portions. Offset that gram
-- movement while its unit is still grams; keep both movements for audit.
INSERT INTO inventory_movements(
 id,"ingredientId",type,quantity,"balanceAfter","referenceType",
 "referenceId",notes,"occurredAt","createdAt"
)
SELECT 'dev-potato-grams-reset-20261123',i.id,'ADJUSTMENT',-100,0,
 'UNIT_MIGRATION','dev-potato-portions-20261123',
 'Reversión de 100 g de prueba antes de migrar a inventario de porciones. No equivale a 100 porciones.',
 now(),now()
FROM ingredients i WHERE i.code='INS-PAPA-FRANCESA-G';

UPDATE ingredients
SET code='INS-PAPA-FRANCESA-PORCION',name='Porción de Papas a la Francesa — unidad',
    description='Cada unidad de inventario equivale a UNA porción preparada de 120 gramos de papa. Conteo de porciones enteras, no gramos.',
    "unitId"=(SELECT id FROM units WHERE code='unit'),
    "currentStock"=0,"stockMin"=0,"stockMax"=NULL,"updatedAt"=now()
WHERE code='INS-PAPA-FRANCESA-G';

UPDATE recipe_items
SET quantity=1,notes='1 porción por producto vendido (equivalente a 120 g de papa)'
WHERE "recipeId"=(SELECT r.id FROM recipes r JOIN products p
  ON p.id=r."productId" WHERE p.code='ACO-PORCION-DE-PAPAS-A-LA-FRANCESA-011')
 AND "ingredientId"=(SELECT id FROM ingredients WHERE code='INS-PAPA-FRANCESA-PORCION')
 AND quantity=120;

UPDATE recipes SET instructions=
 'Porción individual de 120 g de papas a la francesa. Inventario se cuenta por porciones: una venta descuenta 1 unidad; dos ventas descuentan 2 unidades. No es un combo.',
 "updatedAt"=now()
WHERE "productId"=(SELECT id FROM products
 WHERE code='ACO-PORCION-DE-PAPAS-A-LA-FRANCESA-011')
 AND instructions NOT LIKE '%Inventario se cuenta por porciones%';

INSERT INTO audit_logs(id,action,module,entity,"entityId","oldValues","newValues",
  "createdAt",event_version,event_timestamp,actor_type,result,reason_code,
  metadata,source,environment_name)
VALUES('dev-potato-portions-20261123','OWNER_POTATO_PORTIONS_UNIT_CORRECTION',
  'inventory','ingredient','dev-potato-120g-ingredient-20261123',
  '{"unit":"gram","currentStock":100,"recipeQuantity":120}'::jsonb,
  '{"unit":"unit","currentStock":0,"recipeQuantity":1,"gramsPerPortion":120}'::jsonb,
  now(),1,now(),'SYSTEM','SUCCESS','OWNER_APPROVED_UNIT_BASED_PORTION_COUNT',
  '{"historical100GramsPreservedInAdjustment":true,"noFabricatedPortions":true,"sofiaDisabled":true}'::jsonb,
  'owner-clarification-20261123','local-development-only')
ON CONFLICT(id) DO NOTHING;

DO $$
DECLARE potato_id text;
BEGIN
 SELECT id INTO potato_id FROM ingredients WHERE code='INS-PAPA-FRANCESA-PORCION';
 IF potato_id IS NULL OR
 (SELECT count(*) FROM ingredients)<>7 OR
 (SELECT count(*) FROM ingredients WHERE code IN
 ('INS-PAPA-FRANCESA-G','INS-PAPAS-GRAMO'))<>0 OR
 (SELECT count(*) FROM recipe_items ri JOIN recipes r ON r.id=ri."recipeId"
  JOIN products p ON p.id=r."productId" WHERE
  p.code='ACO-PORCION-DE-PAPAS-A-LA-FRANCESA-011' AND
  ri."ingredientId"=potato_id AND ri.quantity=1 AND ri."wastePercent"=0)<>1 OR
 (SELECT count(*) FROM audit_logs WHERE id='dev-potato-portions-20261123')<>1 OR
 (SELECT count(*) FROM inventory_movements WHERE
  id='dev-potato-grams-reset-20261123' AND quantity=-100)<>1
 THEN RAISE EXCEPTION 'POTATO_PORTION_POSTCONDITION_FAILED'; END IF;
END $$;
SELECT i.code,i.name,i."currentStock",u.code AS unit,ri.quantity AS qty_per_sale,
 r."yieldQuantity" AS recipe_yield,p."requiresBundle"
FROM ingredients i JOIN units u ON u.id=i."unitId"
 JOIN recipe_items ri ON ri."ingredientId"=i.id
 JOIN recipes r ON r.id=ri."recipeId"
 JOIN products p ON p.id=r."productId"
 WHERE p.code='ACO-PORCION-DE-PAPAS-A-LA-FRANCESA-011';
COMMIT;
