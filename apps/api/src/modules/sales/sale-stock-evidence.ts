import { BadRequestException, ConflictException } from '@nestjs/common';
import { InventoryMovementType, Prisma, ProductKind, SaleChannel } from '@prisma/client';
import { exactBundleComponentQuantity } from '../inventory/bundle-component-quantity';
import { burgerConsumableCodes, burgerCountFromRecipe, isAutomaticBurgerConsumable } from '../inventory/burger-consumables';

type ProductWithRecipe = Prisma.ProductGetPayload<{
  include: { recipes: { include: { items: { include: { ingredient: true } } } } };
}>;
export type SaleStockDebit = {
  saleItemId: string;
  inventoryMovementId: string;
  productId?: string;
  ingredientId?: string;
  quantity: Prisma.Decimal;
};
type StockRequirement = {
  resource: 'product' | 'ingredient';
  id: string;
  quantity: Prisma.Decimal;
};

/**
 * Cart-wide deterministic locks: parent products, bundle children and ingredients
 * are discovered before any stock is consumed. Lock the complete union in one
 * global order to prevent reversed-cart ordering from causing lost updates.
 */
export async function prelockSaleCartResources(
  tx: Prisma.TransactionClient,
  lines: Array<{ productId: string; quantity: number }>,
  channel?: SaleChannel,
): Promise<void> {
  const parentIds = [...new Set(lines.map((line) => line.productId))].sort();
  if (!parentIds.length) throw new BadRequestException('La venta no contiene productos.');
  const include = {
    recipes: { include: { items: { select: {
      ingredientId: true, quantity: true, ingredient: { select: { code: true } },
    } } } },
    bundleVersions: { where: { isActive: true }, include: { components: { select: { productId: true } } } },
  } as const;
  const before = await tx.product.findMany({
    where: { id: { in: parentIds } }, include,
  });
  if (before.length !== parentIds.length) throw new BadRequestException('Uno de los productos no existe.');
  const allProducts = new Set(parentIds);
  const allIngredients = new Set<string>();
  const signature = (entries: typeof before) => entries.map((product) => ({
    id: product.id,
    recipe: product.recipes.map((recipe) => ({
      id: recipe.id,
      active: recipe.isActive,
      items: recipe.items.map((item) => ({
        id: item.ingredientId, quantity: item.quantity.toString(), code: item.ingredient.code,
      })).sort((a,b) => a.id.localeCompare(b.id)),
    })).sort((a,b) => a.id.localeCompare(b.id)),
    bundles: product.bundleVersions.map((bundle) => ({
      id: bundle.id, children: bundle.components.map((entry) => entry.productId).sort(),
    })).sort((a,b) => a.id.localeCompare(b.id)),
  })).sort((a,b) => a.id.localeCompare(b.id));
  let includesBurgers = false;
  for (const product of before) {
    for (const bundle of product.bundleVersions) for (const child of bundle.components) allProducts.add(child.productId);
    for (const recipe of product.recipes) if (recipe.isActive) {
      for (const item of recipe.items) allIngredients.add(item.ingredientId);
      if (burgerCountFromRecipe(recipe, new Prisma.Decimal(1)).greaterThan(0)) includesBurgers = true;
    }
  }
  if (includesBurgers) {
    const codes = burgerConsumableCodes(channel);
    const supplies = await tx.ingredient.findMany({ where: { code: { in: codes } },
      select: { id: true, code: true, isActive: true } });
    if (supplies.length !== codes.length || supplies.some(supply => !supply.isActive)) {
      throw new BadRequestException('Faltan palillos o empaques activos en el inventario de hamburguesas.');
    }
    for (const supply of supplies) allIngredients.add(supply.id);
  }
  for (const productId of [...allProducts].sort()) {
    await tx.$queryRawUnsafe('SELECT id FROM products WHERE id = $1 FOR UPDATE', productId);
  }
  for (const ingredientId of [...allIngredients].sort()) {
    await tx.$queryRawUnsafe('SELECT id FROM ingredients WHERE id = $1 FOR UPDATE', ingredientId);
  }
  const after = await tx.product.findMany({ where: { id: { in: parentIds } }, include });
  if (JSON.stringify(signature(before)) !== JSON.stringify(signature(after))) {
    throw new ConflictException('La receta o composición cambió durante la venta; vuelve a intentar.');
  }
}

/** Called inside the existing SaleService transaction. No nested transaction or writes outside it. */
export async function consumeSaleItemStock(
  tx: Prisma.TransactionClient,
  product: ProductWithRecipe,
  soldQuantity: Prisma.Decimal,
  actorId: string,
  saleId: string,
  saleItemId: string,
  channel?: SaleChannel,
): Promise<{ estimatedCost: Prisma.Decimal; bundleVersionId: string | null; debits: SaleStockDebit[] }> {
  const requirements: StockRequirement[] = [];
  let bundleVersionId: string | null = null;
  if (product.kind === ProductKind.DIRECT_STOCK) {
    if (!product.trackStock) {
      throw new BadRequestException(`El producto ${product.name} no maneja stock directo correctamente.`);
    }
    requirements.push({ resource: 'product', id: product.id, quantity: soldQuantity });
  } else {
    const recipe = product.recipes.find((entry) => entry.isActive);
    if (!recipe || !recipe.items.length || recipe.yieldQuantity.lessThanOrEqualTo(0)) {
      throw new BadRequestException(`El producto preparado ${product.name} no tiene una receta activa completa.`);
    }
    const burgers = burgerCountFromRecipe(recipe, soldQuantity);
    for (const item of recipe.items) {
      if (isAutomaticBurgerConsumable(item.ingredient.code, burgers)) continue;
      const exact = soldQuantity.mul(item.quantity).div(recipe.yieldQuantity)
        .mul(new Prisma.Decimal(1).add(item.wastePercent.div(100)));
      requirements.push({
        resource: 'ingredient',
        id: item.ingredientId,
        // Explicit conservative rounding to avoid DECIMAL(10,3) truncating consumption.
        quantity: exact.toDecimalPlaces(3, Prisma.Decimal.ROUND_UP),
      });
    }
    // Phase 6 — non-food supplies use the hamburger/bun count, not the number
    // of combos or meat patties. They are always recorded as immutable sale debits.
    if (burgers.greaterThan(0)) {
      const codes = burgerConsumableCodes(channel);
      const supplies = await tx.ingredient.findMany({ where: { code: { in: codes } } });
      if (supplies.length !== codes.length || supplies.some(supply => !supply.isActive)) {
        throw new BadRequestException('Faltan palillos o empaques activos en el inventario de hamburguesas.');
      }
      for (const code of codes) {
        const supply = supplies.find(item => item.code === code)!;
        requirements.push({ resource: 'ingredient', id: supply.id, quantity: burgers });
      }
    }
    const version = await tx.productBundleVersion.findFirst({
      where: { productId: product.id, isActive: true },
      include: { components: { include: { product: true } } },
    });
    if (product.requiresBundle && !version) {
      throw new BadRequestException('El producto preparado requiere componentes de combo activos antes de venderse.');
    }
    if (version) {
      if (!version.components.length) {
        throw new BadRequestException('La composición del combo no tiene productos directos.');
      }
      bundleVersionId = version.id;
      for (const component of version.components) {
        if (
          !component.product.isActive ||
          component.product.kind !== ProductKind.DIRECT_STOCK ||
          !component.product.trackStock
        ) {
          throw new BadRequestException(`Componente del combo inválido: ${component.product.name}.`);
        }
        const exact = exactBundleComponentQuantity(soldQuantity, component.quantity);
        if (!exact) throw new BadRequestException('La cantidad del componente del combo no se puede representar exactamente en inventario.');
        requirements.push({ resource: 'product', id: component.productId, quantity: exact });
      }
    }
  }

  const debits: SaleStockDebit[] = [];
  let estimatedCost = new Prisma.Decimal(0);
  // Physical rows were prelocked for the whole cart in canonical order.
  requirements.sort((a,b) => a.resource.localeCompare(b.resource) || a.id.localeCompare(b.id));
  for (const required of requirements) {
    if (!required.quantity.isFinite() || required.quantity.lessThanOrEqualTo(0) ||
      required.quantity.greaterThan('9999999.999')) {
      throw new BadRequestException('Cantidad de inventario fuera de los límites aceptados.');
    }

    if (required.resource === 'product') {
      await tx.$queryRawUnsafe('SELECT id FROM products WHERE id = $1 FOR UPDATE', required.id);
      const current = await tx.product.findUnique({ where: { id: required.id } });
      if (!current || !current.isActive || current.kind !== ProductKind.DIRECT_STOCK || !current.trackStock) {
        throw new BadRequestException('Producto de stock directo no disponible.');
      }
      if (current.currentStock.lessThan(required.quantity)) {
        throw new BadRequestException(`Stock insuficiente para ${current.name}.`);
      }
      const balanceAfter = current.currentStock.sub(required.quantity);
      await tx.product.update({ where: { id: required.id }, data: { currentStock: balanceAfter } });
      const movement = await tx.inventoryMovement.create({ data: {
        productId: required.id, type: InventoryMovementType.SALE,
        quantity: required.quantity.neg(), unitCost: current.costPrice ?? undefined,
        balanceAfter, performedById: actorId, referenceType: 'sale', referenceId: saleId,
      } });
      estimatedCost = estimatedCost.add((current.costPrice ?? new Prisma.Decimal(0)).mul(required.quantity));
      debits.push({ saleItemId, inventoryMovementId: movement.id, productId: required.id, quantity: required.quantity });
    } else {
      await tx.$queryRawUnsafe('SELECT id FROM ingredients WHERE id = $1 FOR UPDATE', required.id);
      const current = await tx.ingredient.findUnique({ where: { id: required.id } });
      if (!current || !current.isActive) throw new BadRequestException('Insumo de la receta no disponible o inactivo.');
      if (current.currentStock.lessThan(required.quantity)) {
        throw new BadRequestException(`Stock insuficiente para el insumo ${current.name}.`);
      }
      const balanceAfter = current.currentStock.sub(required.quantity);
      await tx.ingredient.update({ where: { id: required.id }, data: { currentStock: balanceAfter } });
      const movement = await tx.inventoryMovement.create({ data: {
        ingredientId: required.id, type: InventoryMovementType.SALE,
        quantity: required.quantity.neg(), unitCost: current.costPrice ?? undefined,
        balanceAfter, performedById: actorId, referenceType: 'sale', referenceId: saleId,
      } });
      estimatedCost = estimatedCost.add((current.costPrice ?? new Prisma.Decimal(0)).mul(required.quantity));
      debits.push({ saleItemId, inventoryMovementId: movement.id, ingredientId: required.id, quantity: required.quantity });
    }
  }
  return { estimatedCost, bundleVersionId, debits };
}

/** Revert the original debit ledger, never today's recipe or today's bundle version. */
export async function restoreSaleStockFromEvidence(
  tx: Prisma.TransactionClient,
  saleId: string,
  actorId: string,
  reason: 'sale_conversion' | 'order_reopen',
): Promise<{ replayed: boolean; restored: number }> {
  // Used by both conversion paths; serialize repeats even for a sale with zero existing debits.
  await tx.$queryRawUnsafe('SELECT id FROM sales WHERE id = $1 FOR UPDATE', saleId);
  const debits = await tx.saleInventoryDebit.findMany({
    where: { saleId },
    include: { reversal: true, movement: { select: { unitCost: true } } },
    orderBy: { id: 'asc' },
  });
  if (!debits.length) {
    // Existing historic sales never had immutable evidence. Do not invent it from current recipes.
    throw new ConflictException('La venta histórica no tiene evidencia de consumos; requiere conciliación manual antes de revertir.');
  }
  if (debits.every((entry) => entry.reversal)) return { replayed: true, restored: 0 };
  if (debits.some((entry) => entry.reversal)) {
    throw new ConflictException('Evidencia de reversión incompleta; se requiere conciliación.');
  }

  const sorted = [...debits].sort((a,b) => {
    const keyA = (a.productId ? 'product:' : 'ingredient:') + (a.productId ?? a.ingredientId);
    const keyB = (b.productId ? 'product:' : 'ingredient:') + (b.productId ?? b.ingredientId);
    return keyA.localeCompare(keyB) || a.id.localeCompare(b.id);
  });

  for (const debit of sorted) {
    if (debit.productId) {
      await tx.$queryRawUnsafe('SELECT id FROM products WHERE id = $1 FOR UPDATE', debit.productId);
      const stock = await tx.product.findUnique({ where: { id: debit.productId } });
      if (!stock) throw new ConflictException('El producto del consumo histórico ya no está disponible.');
      const balanceAfter = stock.currentStock.add(debit.quantity);
      if (balanceAfter.greaterThan('9999999.999')) throw new ConflictException('Desbordamiento de stock al revertir.');
      await tx.product.update({ where: { id: stock.id }, data: { currentStock: balanceAfter } });
      const movement = await tx.inventoryMovement.create({ data: {
        productId: stock.id, type: InventoryMovementType.RETURN, quantity: debit.quantity,
        unitCost: debit.movement.unitCost ?? undefined, balanceAfter, performedById: actorId,
        referenceType: reason, referenceId: saleId, notes: 'Reversión de débito original registrado',
      } });
      await tx.saleInventoryReversal.create({ data: {
        debitId: debit.id, inventoryMovementId: movement.id, reason, actorId,
      } });
    } else if (debit.ingredientId) {
      await tx.$queryRawUnsafe('SELECT id FROM ingredients WHERE id = $1 FOR UPDATE', debit.ingredientId);
      const stock = await tx.ingredient.findUnique({ where: { id: debit.ingredientId } });
      if (!stock) throw new ConflictException('El insumo del consumo histórico ya no está disponible.');
      const balanceAfter = stock.currentStock.add(debit.quantity);
      if (balanceAfter.greaterThan('9999999.999')) throw new ConflictException('Desbordamiento de stock al revertir.');
      await tx.ingredient.update({ where: { id: stock.id }, data: { currentStock: balanceAfter } });
      const movement = await tx.inventoryMovement.create({ data: {
        ingredientId: stock.id, type: InventoryMovementType.RETURN, quantity: debit.quantity,
        unitCost: debit.movement.unitCost ?? undefined, balanceAfter, performedById: actorId,
        referenceType: reason, referenceId: saleId, notes: 'Reversión de débito original registrado',
      } });
      await tx.saleInventoryReversal.create({ data: {
        debitId: debit.id, inventoryMovementId: movement.id, reason, actorId,
      } });
    } else {
      throw new ConflictException('Consumo histórico inválido: recurso no identificado.');
    }
  }
  return { replayed: false, restored: sorted.length };
}
