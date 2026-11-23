\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout='8s';
SET LOCAL statement_timeout='60s';
SELECT pg_advisory_xact_lock(20261123,120);
LOCK TABLE ingredients, recipes, recipe_items IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE p record; r record;
BEGIN
 IF current_database() NOT IN ('inventory_local_kds_clean_test','inventory_potato_120g_rehearsal_test')
 OR current_setting('application_name')<>'approved-potato-120g-20261123' THEN
   RAISE EXCEPTION 'POTATO_FIX_TARGET_DENIED';
 END IF;
 IF (SELECT count(*) FROM products)<>103 OR
    (SELECT count(*) FROM products WHERE "isActive")<>68 OR
    (SELECT count(*) FROM ingredients) NOT IN (6,7) THEN
   RAISE EXCEPTION 'POTATO_FIX_UNEXPECTED_BASELINE';
 END IF;
 SELECT id,kind,"isActive","requiresBundle","trackStock",name INTO p
 FROM products WHERE code='ACO-PORCION-DE-PAPAS-A-LA-FRANCESA-011';
 IF p.id IS NULL OR p.kind::text<>'PREPARED' OR NOT p."isActive"
    OR p."requiresBundle" OR p."trackStock" THEN
   RAISE EXCEPTION 'POTATO_PRODUCT_NOT_INDIVIDUAL_PREPARED';
 END IF;
 IF EXISTS(SELECT 1 FROM ingredients WHERE code='INS-PAPAS-GRAMO') THEN
   RAISE EXCEPTION 'OBSOLETE_POTATO_INGREDIENT_REAPPEARED';
 END IF;
 IF EXISTS(SELECT 1 FROM ingredients WHERE code='INS-PAPA-FRANCESA-G'
      AND ("unitId"<>(SELECT id FROM units WHERE code='gram')
        OR "currentStock"<>0 OR NOT "isActive")) THEN
   RAISE EXCEPTION 'POTATO_INGREDIENT_MUTATED_UNEXPECTEDLY';
 END IF;
 SELECT id,"isActive","yieldQuantity" INTO r FROM recipes WHERE "productId"=p.id;
 IF r.id IS NULL OR (SELECT count(*) FROM recipe_items WHERE "recipeId"=r.id) NOT IN (0,1) THEN
   RAISE EXCEPTION 'POTATO_RECIPE_MISSING_OR_HAS_OTHER_INGREDIENTS';
 END IF;
 IF EXISTS(SELECT 1 FROM recipe_items WHERE "recipeId"=r.id
   AND ("ingredientId"<>(SELECT id FROM ingredients WHERE code='INS-PAPA-FRANCESA-G')
      OR quantity<>120 OR "wastePercent"<>0)) THEN
   RAISE EXCEPTION 'POTATO_RECIPE_CONCURRENTLY_CHANGED';
 END IF;
END $$;
INSERT INTO ingredients(id,code,name,description,"unitId","currentStock","isActive","createdAt","updatedAt")
SELECT 'dev-potato-120g-ingredient-20261123','INS-PAPA-FRANCESA-G',
       'Papa para papas a la francesa — gramos',
       'Insumo de papa cruda medido en gramos; cada porción de papas a la francesa consume 120 g exactos. Stock inicial 0 g pendiente de conteo físico.',
       id,0,true,now(),now()
FROM units WHERE code='gram'
ON CONFLICT(code) DO NOTHING;
UPDATE recipes SET "isActive"=true,"yieldQuantity"=1,
  "name"='Porción de Papas a la Francesa (120 g)',
  "instructions"='Porcionar 120 g de papa para cada venta. El insumo se descuenta del inventario en gramos; no es un combo.',
  "updatedAt"=now()
WHERE "productId"=(SELECT id FROM products WHERE code='ACO-PORCION-DE-PAPAS-A-LA-FRANCESA-011');
INSERT INTO recipe_items(id,"recipeId","ingredientId",quantity,"wastePercent",notes,"createdAt")
SELECT 'dev-potato-120g-recipe-line-20261123',r.id,i.id,120,0,
  '120 gramos exactos por unidad vendida',now()
FROM recipes r JOIN ingredients i ON i.code='INS-PAPA-FRANCESA-G'
JOIN products p ON p.id=r."productId" AND p.code='ACO-PORCION-DE-PAPAS-A-LA-FRANCESA-011'
ON CONFLICT ("recipeId","ingredientId") DO NOTHING;
DO $$
DECLARE n integer; ingredient_id text;
BEGIN
 SELECT id INTO ingredient_id FROM ingredients WHERE code='INS-PAPA-FRANCESA-G';
 IF (SELECT count(*) FROM ingredients)<>7 OR
    (SELECT count(*) FROM recipes WHERE "isActive" AND "productId"=
      (SELECT id FROM products WHERE code='ACO-PORCION-DE-PAPAS-A-LA-FRANCESA-011'))<>1 OR
    (SELECT count(*) FROM recipe_items ri JOIN recipes r ON r.id=ri."recipeId"
      JOIN products p ON p.id=r."productId"
      WHERE p.code='ACO-PORCION-DE-PAPAS-A-LA-FRANCESA-011'
        AND ri."ingredientId"=ingredient_id AND ri.quantity=120
        AND ri."wastePercent"=0)<>1 OR
    (SELECT count(*) FROM recipe_items ri JOIN recipes r ON r.id=ri."recipeId"
      JOIN products p ON p.id=r."productId"
      WHERE p.code='ACO-PORCION-DE-PAPAS-A-LA-FRANCESA-011')<>1 OR
    (SELECT "currentStock" FROM ingredients WHERE id=ingredient_id)<>0 OR
    (SELECT count(*) FROM products WHERE "isActive")<>68
 THEN RAISE EXCEPTION 'POTATO_FIX_POSTCONDITION_FAILED'; END IF;
END $$;
INSERT INTO audit_logs(id,action,module,entity,"entityId","oldValues","newValues",
  "createdAt",event_version,event_timestamp,actor_type,result,reason_code,
  metadata,source,environment_name)
VALUES ('dev-potato-120g-fix-20261123','OWNER_POTATO_120G_RECIPE_CORRECTION',
  'recipes','product','ACO-PORCION-DE-PAPAS-A-LA-FRANCESA-011',
  '{"recipeActive":false,"potatoIngredientPresent":false}'::jsonb,
  '{"recipeActive":true,"ingredientCode":"INS-PAPA-FRANCESA-G","gramsPerPortion":120,"currentStockGrams":0,"requiresBundle":false}'::jsonb,
  now(),1,now(),'SYSTEM','SUCCESS','OWNER_CLARIFIED_120_GRAMS_PER_PORTION',
  '{"source":"existing recipe before cleanup","stockNotInvented":true,"sofiaDisabled":true}'::jsonb,
  'owner-clarification-20261123','local-development-only')
ON CONFLICT(id) DO NOTHING;
SELECT p.code,p.name,p.kind,p."requiresBundle",r."isActive",r."yieldQuantity",
  ri.quantity,ri."wastePercent",i.code,i."currentStock",u.code AS unit
FROM products p JOIN recipes r ON r."productId"=p.id
JOIN recipe_items ri ON ri."recipeId"=r.id
JOIN ingredients i ON i.id=ri."ingredientId" JOIN units u ON u.id=i."unitId"
WHERE p.code='ACO-PORCION-DE-PAPAS-A-LA-FRANCESA-011';
COMMIT;
