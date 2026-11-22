import { BadRequestException } from '@nestjs/common';
import { toDecimal } from '../../common/utils/decimal.util';

// The API accepts canonical pesos, never locale-formatted strings or implicit coercions.
export function normalizeExpenseAmount(value: unknown): number {
  if (typeof value === 'string' && /^(0|[1-9]\d*)(\.\d{1,2})?$/.test(value)) {
    value = Number(value);
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1 ||
      value > 9999999999.99 || toDecimal(value).decimalPlaces() > 2) {
    return NaN;
  }
  return value;
}

export function requireExpenseAmount(value: unknown) {
  const amount = normalizeExpenseAmount(value);
  if (!Number.isFinite(amount)) {
    throw new BadRequestException('Monto inválido: envía pesos COP numéricos, entre 1 y 9.999.999.999,99, con máximo dos decimales.');
  }
  return amount;
}
