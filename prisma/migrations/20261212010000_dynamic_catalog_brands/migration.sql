-- Additive compatibility migration. Existing product rows remain unchanged.
CREATE TABLE "catalog_brands" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "normalizedName" TEXT NOT NULL,
  "legacyBrand" "ProductBrand",
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "revision" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "catalog_brands_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "catalog_brands_normalizedName_key" ON "catalog_brands"("normalizedName");
CREATE UNIQUE INDEX "catalog_brands_legacyBrand_key" ON "catalog_brands"("legacyBrand");
INSERT INTO "catalog_brands" ("id","name","normalizedName","legacyBrand","updatedAt") VALUES
('HOUSE','Casa','casa','HOUSE',CURRENT_TIMESTAMP),
('COCA_COLA','Coca-Cola','coca cola','COCA_COLA',CURRENT_TIMESTAMP),
('POSTOBON','Postobón','postobon','POSTOBON',CURRENT_TIMESTAMP),
('HIT','Hit','hit','HIT',CURRENT_TIMESTAMP),
('OTHER','Otra','otra','OTHER',CURRENT_TIMESTAMP);
ALTER TABLE "products" ADD COLUMN "catalogBrandId" TEXT;
CREATE INDEX "products_catalogBrandId_idx" ON "products"("catalogBrandId");
ALTER TABLE "products" ADD CONSTRAINT "products_catalogBrandId_fkey"
  FOREIGN KEY ("catalogBrandId") REFERENCES "catalog_brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
