\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '8s';
SET LOCAL statement_timeout = '120s';
SELECT pg_advisory_xact_lock(20261122, 1906);
LOCK TABLE ingredients, recipe_items, recipes, inventory_movements IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  candidate_codes text[] := ARRAY[
    'BATAVIA','BOLSAS','CARNE-100','CEBOLLA','LECHUGA','PAN-HAMB',
    'INS-PAPAS-GRAMO','QUESO-LONJA','SALSA-BASE','SERVILLETAS',
    'TOMATE','TOMATE MILANO','VASOS-PLASTICOS'
  ];
  canonical_codes text[] := ARRAY[
    'CAJA-HAMB','INS-CARNE-HAMB-100G','INS-CENTURION-CHEDDAR-2270G-160U',
    'INS-PAN-HAMB-1U','INS-TOCINETA-AHUMADA-40U','PALILLOS '
  ];
  counts record;
BEGIN
  IF current_database() NOT IN ('inventory_local_kds_clean_test','inventory_ingredient_cleanup_rehearsal_test')
    OR current_setting('application_name') <> 'approved-ingredient-cleanup-20261122' THEN
    RAISE EXCEPTION 'REFUSE_UNAPPROVED_TARGET';
  END IF;
  SELECT
    (SELECT count(*) FROM ingredients) AS total,
    (SELECT count(*) FROM ingredients WHERE code=ANY(candidate_codes)) AS removes,
    (SELECT count(*) FROM ingredients WHERE code=ANY(canonical_codes)) AS keeps,
    (SELECT count(*) FROM recipes) AS recipe_total,
    (SELECT count(*) FROM products) AS product_total,
    (SELECT count(*) FROM ingredients WHERE code = 'INS-CARNE-HAMB-100G' AND "isActive") AS live_meat
  INTO counts;
  IF counts.total<>19 OR counts.removes<>13 OR counts.keeps<>6 OR
     counts.recipe_total<>12 OR counts.product_total<>134 OR counts.live_meat<>1 THEN
    RAISE EXCEPTION 'BASELINE_MISMATCH %',row_to_json(counts);
  END IF;
  IF EXISTS (
    SELECT 1 FROM purchase_items WHERE "ingredientId" IN
      (SELECT id FROM ingredients WHERE code=ANY(candidate_codes))
  ) OR EXISTS (
    SELECT 1 FROM sale_inventory_debits WHERE "ingredientId" IN
      (SELECT id FROM ingredients WHERE code=ANY(candidate_codes))
  ) OR EXISTS (
    SELECT 1 FROM stock_count_items WHERE "ingredientId" IN
      (SELECT id FROM ingredients WHERE code=ANY(candidate_codes))
  ) OR EXISTS (
    SELECT 1 FROM ingredient_package_conversions WHERE "ingredientId" IN
      (SELECT id FROM ingredients WHERE code=ANY(candidate_codes))
  ) THEN
    RAISE EXCEPTION 'UNEXPECTED_REFERENCE_PROTECTION';
  END IF;
END $$;

-- Retain the existing internal PALILLOS-space code; the production API
-- currently depends on it. The display name remains professional and clean.

-- Preserve exact existing recipe quantities, reassign duplicated units to
-- the already established 100g meat / 1-unit bun / Centurion cheddar.
-- No stock is transferred or invented.
UPDATE recipe_items
SET "ingredientId"=(SELECT id FROM ingredients WHERE code='INS-CARNE-HAMB-100G')
WHERE "ingredientId"=(SELECT id FROM ingredients WHERE code='CARNE-100');

UPDATE recipe_items
SET "ingredientId"=(SELECT id FROM ingredients WHERE code='INS-PAN-HAMB-1U')
WHERE "ingredientId"=(SELECT id FROM ingredients WHERE code='PAN-HAMB');

-- In "Adición de Queso" both cheddar and QUESO-LONJA were linked; remove
-- the duplicate obsolete cheese rather than charge two slices.
DELETE FROM recipe_items
WHERE "ingredientId"=(SELECT id FROM ingredients WHERE code='QUESO-LONJA')
  AND "recipeId" IN (
    SELECT ri."recipeId" FROM recipe_items ri
    WHERE ri."ingredientId"=(SELECT id FROM ingredients
      WHERE code='INS-CENTURION-CHEDDAR-2270G-160U')
  );
UPDATE recipe_items
SET "ingredientId"=(SELECT id FROM ingredients WHERE code='INS-CENTURION-CHEDDAR-2270G-160U')
WHERE "ingredientId"=(SELECT id FROM ingredients WHERE code='QUESO-LONJA');

-- Owner explicitly excludes raw potato grams. Recipes referencing potato
-- must be archived BEFORE their ingredient line is removed to avoid false
-- recipe completeness and any incorrect checkout.
UPDATE recipes
SET "isActive"=false,"updatedAt"=now()
WHERE id IN (
  SELECT "recipeId" FROM recipe_items
  WHERE "ingredientId"=(SELECT id FROM ingredients WHERE code='INS-PAPAS-GRAMO')
);
DELETE FROM recipe_items
WHERE "ingredientId"=(SELECT id FROM ingredients WHERE code='INS-PAPAS-GRAMO');

-- Remove inventory ledgers referencing discarded development-only ingredients
-- only after a validated pg_dump backup. Source product, sale and cash records
-- and all retained ingredient ledgers are left untouched.
DELETE FROM inventory_movements
WHERE "ingredientId" IN (
  SELECT id FROM ingredients WHERE code IN (
    'BATAVIA','BOLSAS','CARNE-100','CEBOLLA','LECHUGA','PAN-HAMB',
    'INS-PAPAS-GRAMO','QUESO-LONJA','SALSA-BASE','SERVILLETAS',
    'TOMATE','TOMATE MILANO','VASOS-PLASTICOS'
  )
);
DELETE FROM ingredients
WHERE code IN (
  'BATAVIA','BOLSAS','CARNE-100','CEBOLLA','LECHUGA','PAN-HAMB',
  'INS-PAPAS-GRAMO','QUESO-LONJA','SALSA-BASE','SERVILLETAS',
  'TOMATE','TOMATE MILANO','VASOS-PLASTICOS'
);

DO $$
BEGIN
  IF (SELECT count(*) FROM ingredients) <> 6
    OR (SELECT count(*) FROM ingredients WHERE "isActive") <> 6
    OR (SELECT count(*) FROM recipes) <> 12
    OR (SELECT count(*) FROM recipe_items) <> 28
    OR (SELECT count(*) FROM products) <> 134
    OR EXISTS (SELECT 1 FROM recipes r JOIN recipe_items ri ON ri."recipeId"=r.id
      JOIN ingredients i ON i.id=ri."ingredientId" WHERE NOT i."isActive")
    OR EXISTS (SELECT 1 FROM recipes r WHERE r."isActive" AND NOT EXISTS(
      SELECT 1 FROM recipe_items ri WHERE ri."recipeId"=r.id))
    OR EXISTS(SELECT 1 FROM recipe_items ri
      JOIN ingredients i ON i.id=ri."ingredientId" WHERE i.code='INS-PAPAS-GRAMO')
    OR (SELECT count(*) FROM recipes WHERE "isActive") <> 8 THEN
    RAISE EXCEPTION 'POST_CLEANUP_VALIDATION_FAILED';
  END IF;
END $$;

INSERT INTO audit_logs(
  id,action,module,entity,"entityId","oldValues","newValues",
  "createdAt",event_version,event_timestamp,actor_type,result,reason_code,
  metadata,source,environment_name
) VALUES (
  'dev-ingredient-cleanup-20261122',
  'OWNER_APPROVED_INGREDIENT_CLEANUP','ingredients','development_catalog',
  'inventory_local_kds_clean_test',
  '{"ingredients":19,"recipes":12}'::jsonb,
  '{"ingredients":6,"recipeCount":12,"activeRecipes":8,"deletedIngredientCount":13,"productCount":134}'::jsonb,
  now(),1,now(),'SYSTEM','SUCCESS','OWNER_EXPLICIT_DELETE_DUPLICATES_20261122',
  '{"backupRequired":true,"scope":"local-development-only","noStockTransfer":true,"archivePotatoRecipes":true}'::jsonb,
  'owner-approved-cleanup','local-development-only'
);
SELECT code,name,"isActive","currentStock" FROM ingredients ORDER BY code;
SELECT p.code,r."isActive",count(ri.id) AS items
  FROM recipes r JOIN products p ON p.id=r."productId"
  LEFT JOIN recipe_items ri ON ri."recipeId"=r.id
  GROUP BY p.code,r."isActive" ORDER BY p.code;
COMMIT;
