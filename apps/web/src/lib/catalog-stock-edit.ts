/** Unchanged stock must never be submitted as an adjustment. */
export function catalogStockEditFields(next: number, observed: number | string) {
  const previous = Number(observed);
  if (next === previous) return { currentStock: undefined, expectedCurrentStock: undefined };
  return { currentStock: next, expectedCurrentStock: previous };
}
