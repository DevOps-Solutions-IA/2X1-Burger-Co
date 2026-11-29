import { Prisma } from '@prisma/client';

// Direct components must fit the inventory Decimal(10,3) exactly.
// Recipe yield/waste and physical consumable rounding have separate rules.
export function exactBundleComponentQuantity(
  sold: Prisma.Decimal, component: Prisma.Decimal,
): Prisma.Decimal | null {
  const representable = (value: Prisma.Decimal) =>
    value.isFinite() && value.gt(0) && value.lte('9999999.999') && value.decimalPlaces() <= 3;
  if (!representable(sold) || !representable(component)) return null;
  const exact = sold.mul(component);
  return representable(exact) ? exact : null;
}
