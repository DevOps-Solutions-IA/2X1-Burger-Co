/** Pure POS stock-advice helpers; the API checkout remains authoritative. */
export type PosAvailability = {
  productId: string;
  available: boolean;
  reasonCode: string;
  missingNames: string[];
};

export type PosCartQuantity = {
  productId: string;
  quantity: number;
};

export function toAvailabilityLines(items: PosCartQuantity[]): PosCartQuantity[] {
  return items.map(item => ({ productId: item.productId, quantity: item.quantity }));
}

export function stockAvailabilityMessage(result: PosAvailability): string {
  const missing = result.missingNames.filter(name => name.trim().length > 0);
  const names = missing.slice(0, 3).join(', ');
  switch(result.reasonCode) {
    case 'INGREDIENT_STOCK_INSUFFICIENT':
      return names ? 'No hay suficientes insumos: ' + names : 'No hay suficientes insumos para esta receta.';
    case 'DIRECT_STOCK_INSUFFICIENT':
    case 'BUNDLE_OR_PRODUCT_STOCK_INSUFFICIENT':
      return names ? 'Stock insuficiente: ' + names : 'Faltan bebidas u otros productos del combo.';
    case 'PRODUCT_INACTIVE':
      return 'Este producto ya no está activo.';
    case 'RECIPE_UNAVAILABLE':
      return 'Este producto no tiene una receta activa y completa.';
    case 'BUNDLE_UNAVAILABLE':
      return 'Falta configurar el acompañamiento o bebida del combo.';
    case 'BUNDLE_COMPONENT_INVALID':
      return 'Hay un componente del combo desactivado o mal configurado.';
    case 'QUANTITY_INVALID':
      return 'La cantidad solicitada no es válida.';
    default:
      return 'No es posible vender este producto con el inventario actual.';
  }
}

export function firstStockBlocker(items: PosAvailability[]): PosAvailability | null {
  return items.find(item => !item.available) ?? null;
}
