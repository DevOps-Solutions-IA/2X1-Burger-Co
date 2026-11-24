/** Pure, reproducible input validation; browser events never mutate valid numeric values. */
export type PurchaseItemState = {
  targetType: 'ingredient' | 'product';
  targetId: string;
  quantity: string;
  unitCost: string;
  presentationCode: string;
};

export type PurchaseLineErrors = {
  targetId?: string;
  quantity?: string;
  unitCost?: string;
};

export function createEmptyLine(): PurchaseItemState {
  return { targetType: 'ingredient', targetId: '', quantity: '1', unitCost: '', presentationCode: '' };
}

export function getPurchaseLineErrors(item: PurchaseItemState): PurchaseLineErrors {
  const errors: PurchaseLineErrors = {};
  if (!item.targetId) errors.targetId = 'Selecciona el ítem de la línea.';
  const quantity = Number(item.quantity);
  if (!/^\d+(?:\.\d{1,3})?$/.test(item.quantity.trim())
    || !Number.isFinite(quantity) || quantity <= 0 || quantity > 9_999_999.999) {
    errors.quantity = 'Cantidad mayor a cero, máximo 3 decimales.';
  }
  const unitCost = Number(item.unitCost);
  if (!/^\d+(?:\.\d{1,2})?$/.test(item.unitCost.trim())
    || !Number.isFinite(unitCost) || unitCost <= 0 || unitCost > 99_999_999.99) {
    errors.unitCost = 'Costo positivo, máximo 2 decimales.';
  }
  return errors;
}

export function isPurchaseSupplierReady(useTempProvider: boolean, supplierId: string, temporaryName: string) {
  const oneOffName = temporaryName.trim();
  return useTempProvider ? oneOffName.length >= 2 && oneOffName.length <= 120 : Boolean(supplierId);
}
