import { BadRequestException } from '@nestjs/common';

const retiredClassifications = new Set(['mantenimiento', 'bolsas', 'servilletas', 'gas']);

function categoryKey(value: string) {
  return value.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

export function requireAvailableExpenseCategory(category: string, previousCategory?: string | null) {
  const key = categoryKey(category);
  // Legacy values may be retained, but never introduced on a new expense or recategorization.
  if (retiredClassifications.has(key) && key !== categoryKey(previousCategory ?? '')) {
    throw new BadRequestException('La clasificación está retirada para nuevos gastos. Selecciona otra categoría.');
  }
}
