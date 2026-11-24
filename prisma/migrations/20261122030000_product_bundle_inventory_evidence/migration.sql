-- AlterTable
ALTER TABLE "products" ADD COLUMN     "requiresBundle" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "purchase_items" ADD COLUMN     "presentationCode" TEXT,
ADD COLUMN     "stockQuantity" DECIMAL(10,3);

-- AlterTable
ALTER TABLE "sale_items" ADD COLUMN     "bundleVersionId" TEXT;

-- CreateTable
CREATE TABLE "product_bundle_versions" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "contentHash" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_bundle_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_bundle_components" (
    "id" TEXT NOT NULL,
    "bundleVersionId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "quantity" DECIMAL(10,3) NOT NULL,

    CONSTRAINT "product_bundle_components_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_inventory_debits" (
    "id" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "saleItemId" TEXT NOT NULL,
    "inventoryMovementId" TEXT NOT NULL,
    "ingredientId" TEXT,
    "productId" TEXT,
    "quantity" DECIMAL(10,3) NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sale_inventory_debits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_inventory_reversals" (
    "id" TEXT NOT NULL,
    "debitId" TEXT NOT NULL,
    "inventoryMovementId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "actorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sale_inventory_reversals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ingredient_package_conversions" (
    "id" TEXT NOT NULL,
    "ingredientId" TEXT NOT NULL,
    "presentationCode" TEXT NOT NULL,
    "unitsPerPackage" DECIMAL(10,3) NOT NULL,
    "isVerified" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ingredient_package_conversions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "product_bundle_versions_productId_isActive_idx" ON "product_bundle_versions"("productId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "product_bundle_versions_productId_version_key" ON "product_bundle_versions"("productId", "version");

-- CreateIndex
CREATE INDEX "product_bundle_components_productId_idx" ON "product_bundle_components"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "product_bundle_components_bundleVersionId_productId_key" ON "product_bundle_components"("bundleVersionId", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "sale_inventory_debits_inventoryMovementId_key" ON "sale_inventory_debits"("inventoryMovementId");

-- CreateIndex
CREATE INDEX "sale_inventory_debits_saleId_idx" ON "sale_inventory_debits"("saleId");

-- CreateIndex
CREATE INDEX "sale_inventory_debits_saleItemId_idx" ON "sale_inventory_debits"("saleItemId");

-- CreateIndex
CREATE INDEX "sale_inventory_debits_ingredientId_idx" ON "sale_inventory_debits"("ingredientId");

-- CreateIndex
CREATE INDEX "sale_inventory_debits_productId_idx" ON "sale_inventory_debits"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "sale_inventory_reversals_debitId_key" ON "sale_inventory_reversals"("debitId");

-- CreateIndex
CREATE UNIQUE INDEX "sale_inventory_reversals_inventoryMovementId_key" ON "sale_inventory_reversals"("inventoryMovementId");

-- CreateIndex
CREATE UNIQUE INDEX "ingredient_package_conversions_ingredientId_presentationCod_key" ON "ingredient_package_conversions"("ingredientId", "presentationCode");

-- CreateIndex
CREATE INDEX "sale_items_bundleVersionId_idx" ON "sale_items"("bundleVersionId");

-- AddForeignKey
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_bundleVersionId_fkey" FOREIGN KEY ("bundleVersionId") REFERENCES "product_bundle_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_bundle_versions" ADD CONSTRAINT "product_bundle_versions_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_bundle_components" ADD CONSTRAINT "product_bundle_components_bundleVersionId_fkey" FOREIGN KEY ("bundleVersionId") REFERENCES "product_bundle_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_bundle_components" ADD CONSTRAINT "product_bundle_components_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_inventory_debits" ADD CONSTRAINT "sale_inventory_debits_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_inventory_debits" ADD CONSTRAINT "sale_inventory_debits_saleItemId_fkey" FOREIGN KEY ("saleItemId") REFERENCES "sale_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_inventory_debits" ADD CONSTRAINT "sale_inventory_debits_inventoryMovementId_fkey" FOREIGN KEY ("inventoryMovementId") REFERENCES "inventory_movements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_inventory_debits" ADD CONSTRAINT "sale_inventory_debits_ingredientId_fkey" FOREIGN KEY ("ingredientId") REFERENCES "ingredients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_inventory_debits" ADD CONSTRAINT "sale_inventory_debits_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_inventory_reversals" ADD CONSTRAINT "sale_inventory_reversals_debitId_fkey" FOREIGN KEY ("debitId") REFERENCES "sale_inventory_debits"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_inventory_reversals" ADD CONSTRAINT "sale_inventory_reversals_inventoryMovementId_fkey" FOREIGN KEY ("inventoryMovementId") REFERENCES "inventory_movements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingredient_package_conversions" ADD CONSTRAINT "ingredient_package_conversions_ingredientId_fkey" FOREIGN KEY ("ingredientId") REFERENCES "ingredients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "product_bundle_versions" ADD CONSTRAINT "bundle_version_positive" CHECK ("version" > 0);
ALTER TABLE "product_bundle_components" ADD CONSTRAINT "bundle_component_positive" CHECK ("quantity" > 0);
ALTER TABLE "sale_inventory_debits" ADD CONSTRAINT "sale_debit_positive" CHECK ("quantity" > 0);
ALTER TABLE "sale_inventory_debits" ADD CONSTRAINT "sale_debit_one_resource" CHECK (
  ("ingredientId" IS NOT NULL AND "productId" IS NULL) OR
  ("ingredientId" IS NULL AND "productId" IS NOT NULL)
);
ALTER TABLE "ingredient_package_conversions" ADD CONSTRAINT "package_quantity_positive" CHECK ("unitsPerPackage" > 0);
CREATE UNIQUE INDEX "product_bundle_one_active_version" ON "product_bundle_versions" ("productId") WHERE "isActive" = true;
