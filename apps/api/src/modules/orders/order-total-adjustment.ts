import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export type OrderTotalAdjustment = {
  manualCharge: Prisma.Decimal;
  discount: Prisma.Decimal;
};

const MAX_MONEY = new Prisma.Decimal('9999999999.99');

export function assertMoney(value: Prisma.Decimal) {
  if (!value.isFinite() || value.lessThan(0) || value.greaterThan(MAX_MONEY) || value.decimalPlaces() > 2) {
    throw new BadRequestException('El importe debe ser positivo o cero, con un máximo de dos decimales.');
  }
}

export function calculateOrderTotal(
  productsSubtotal: Prisma.Decimal,
  deliveryFee: Prisma.Decimal,
  adjustment: OrderTotalAdjustment,
): Prisma.Decimal {
  assertMoney(productsSubtotal);
  assertMoney(deliveryFee);
  assertMoney(adjustment.manualCharge);
  assertMoney(adjustment.discount);
  if (adjustment.manualCharge.greaterThan(0) && adjustment.discount.greaterThan(0)) {
    throw new BadRequestException('El ajuste no puede ser cargo y descuento simultáneamente.');
  }
  const total = productsSubtotal.add(deliveryFee).add(adjustment.manualCharge).sub(adjustment.discount);
  assertMoney(total);
  return total;
}

export function resolveDesiredOrderTotal(
  productsSubtotal: Prisma.Decimal,
  deliveryFee: Prisma.Decimal,
  desiredTotal: number | null,
): OrderTotalAdjustment {
  const base = productsSubtotal.add(deliveryFee);
  const desired = desiredTotal === null ? base : new Prisma.Decimal(desiredTotal);
  assertMoney(desired);
  if (desiredTotal !== null && !desired.greaterThan(0)) {
    throw new BadRequestException('El total final debe ser mayor a cero. Para quitar el ajuste, limpia el campo.');
  }
  const difference = desired.sub(base);
  const adjustment = {
    manualCharge: Prisma.Decimal.max(difference, 0),
    discount: Prisma.Decimal.max(difference.neg(), 0),
  };
  calculateOrderTotal(productsSubtotal, deliveryFee, adjustment);
  return adjustment;
}
