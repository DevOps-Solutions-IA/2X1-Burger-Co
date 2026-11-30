export type CountObservation = { value: string; expectedStock: number };
export function adjustmentDelta(value: string, movementType: string) {
  const quantity = Number(value);
  if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 9999999.999 ||
      Number(quantity.toFixed(3)) !== quantity) throw new Error('Cantidad inválida. Máximo tres decimales.');
  return ['WASTE', 'DAMAGE', 'INTERNAL_USE'].includes(movementType) ? -quantity : quantity;
}
export function stockCountPayload(item: { id: string; itemType: string; expectedStock: number }, observation?: CountObservation) {
  const raw = observation?.value ?? String(item.expectedStock);
  const countedStock = Number(raw);
  if (!raw.trim() || !Number.isFinite(countedStock) || countedStock < 0 ||
      countedStock > 9999999.999 || Number(countedStock.toFixed(3)) !== countedStock) {
    throw new Error('Conteo inválido. Verifica la cantidad física.');
  }
  return { itemType: item.itemType, itemId: item.id, countedStock,
    expectedStock: observation?.expectedStock ?? item.expectedStock };
}
