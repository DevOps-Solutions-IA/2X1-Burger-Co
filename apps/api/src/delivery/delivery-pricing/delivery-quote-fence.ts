import { UnprocessableEntityException } from '@nestjs/common';

export function assertExpectedDeliveryFee(expected: number | undefined, actual: number | null) {
  if (expected !== undefined && (!Number.isFinite(expected) || expected < 0 || actual !== expected)) {
    throw new UnprocessableEntityException({ code: 'DELIVERY_QUOTE_CHANGED',
      message: 'La tarifa cambió. Vuelve a calcular el domicilio y revisa el total antes de guardar.' });
  }
}
