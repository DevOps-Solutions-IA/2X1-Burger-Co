import { Prisma, SaleChannel } from '@prisma/client';

export const BURGER_BUN_INGREDIENT_CODE = 'INS-PAN-HAMB-1U';
// Reuse legacy SKUs verbatim to preserve existing stock/Kardex; PALILLOS has a trailing space.
export const BURGER_PICK_INGREDIENT_CODE = 'PALILLOS ';
export const BURGER_TAKEAWAY_PACK_INGREDIENT_CODE = 'CAJA-HAMB';

type BunRecipe = {
  yieldQuantity: Prisma.Decimal;
  items: Array<{ quantity: Prisma.Decimal; ingredient: { code: string } }>;
};

/** A palillo / takeout wrapper is used per complete hamburger, NOT per patty or per combo.
 * The bread usage is the authoritative hamburger count (Doble Todo: 2 patties, 1 bread,
 * 1 burger; 2x1: 2 breads; Maxy: 6 breads). Extra meat/fries/drinks have no bread.
 */
export function burgerCountFromRecipe(
  recipe: BunRecipe | null | undefined, soldQuantity: Prisma.Decimal,
): Prisma.Decimal {
  if (!recipe) return new Prisma.Decimal(0);
  const recipeYield = new Prisma.Decimal(recipe.yieldQuantity);
  if (!recipeYield.greaterThan(0)) return new Prisma.Decimal(0);
  const bread = recipe.items.find(item => item.ingredient.code === BURGER_BUN_INGREDIENT_CODE);
  if (!bread) return new Prisma.Decimal(0);
  const units = soldQuantity.mul(new Prisma.Decimal(bread.quantity)).div(recipeYield);
  if (!units.isFinite() || units.lessThanOrEqualTo(0) || units.greaterThan('9999999.999')) {
    throw new Error('Conteo de hamburguesas inválido para consumibles.');
  }
  // One physical pick/wrapper per burger, even on a fractional legacy sale.
  return units.toDecimalPlaces(0, Prisma.Decimal.ROUND_UP);
}

export function isTakeawayBurgerChannel(channel: SaleChannel | undefined): boolean {
  return channel === SaleChannel.PARA_LLEVAR || channel === SaleChannel.DOMICILIO;
}

export function burgerConsumableCodes(channel: SaleChannel | undefined): string[] {
  return isTakeawayBurgerChannel(channel)
    ? [BURGER_PICK_INGREDIENT_CODE, BURGER_TAKEAWAY_PACK_INGREDIENT_CODE]
    : [BURGER_PICK_INGREDIENT_CODE];
}


/**
 * Burger supplies are governed by the physical burger count.
 * Explicit legacy recipe rows must not duplicate automatic
 * deductions. Packaging remains conditional on fulfillment.
 */
export function isAutomaticBurgerConsumable(
  code: string, burgers: Prisma.Decimal,
): boolean {
  return burgers.greaterThan(0) && (
    code === BURGER_PICK_INGREDIENT_CODE ||
    code === BURGER_TAKEAWAY_PACK_INGREDIENT_CODE
  );
}
