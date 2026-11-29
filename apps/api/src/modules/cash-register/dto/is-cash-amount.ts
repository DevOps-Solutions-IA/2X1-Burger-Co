import { Prisma } from '@prisma/client';
import { ValidateBy } from 'class-validator';

// CashSession and CashMovement amounts use Decimal(12, 2).
const MAX_CASH_AMOUNT = 9_999_999_999.99;

export function IsCashAmount() {
  return ValidateBy({
    name: 'isCashAmount',
    validator: {
      validate: (value: unknown) =>
        typeof value === 'number' &&
        Number.isFinite(value) &&
        Math.abs(value) <= MAX_CASH_AMOUNT &&
        new Prisma.Decimal(value).decimalPlaces() <= 2,
      defaultMessage: () => '$property must fit Decimal(12, 2)',
    },
  });
}
