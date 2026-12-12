/** Keep the editor, labels, filters and validator on one canonical brand list. */
export const productBrandOptions = [
  { value: 'HOUSE', label: 'Casa' },
  { value: 'COCA_COLA', label: 'Coca-Cola' },
  { value: 'POSTOBON', label: 'Postobón' },
  { value: 'HIT', label: 'Hit' },
  { value: 'OTHER', label: 'Otra' },
] as const;
export type CatalogProductBrand = typeof productBrandOptions[number]['value'];
export function isCatalogProductBrand(value: unknown): value is CatalogProductBrand {
  return productBrandOptions.some(option => option.value === value);
}
export function catalogProductBrandLabel(value: CatalogProductBrand): string {
  return productBrandOptions.find(option => option.value === value)?.label ?? 'Otra';
}


export type CatalogBrandRecord = {
  id: string; name: string; legacyBrand: CatalogProductBrand | null; isActive: boolean; revision: number;
};
export function productBrandIdentity(product: { brand: string; catalogBrandId?: string | null }) {
  return product.catalogBrandId ?? product.brand;
}
export function canSelectCatalogBrand(id: string, rows: readonly CatalogBrandRecord[], previous?: string) {
  return rows.some(row => row.id === id && (row.isActive || row.id === previous));
}
export function dynamicBrandLabel(id: string, rows: readonly CatalogBrandRecord[]) {
  return rows.find(row => row.id === id)?.name ?? (isCatalogProductBrand(id) ? catalogProductBrandLabel(id) : 'Marca registrada');
}
export function catalogBrandPayload(id: string, rows: readonly CatalogBrandRecord[]) {
  const row = rows.find(row => row.id === id);
  if (!row) throw new Error('Selecciona una marca válida.');
  return { brand: row.legacyBrand ?? 'OTHER', catalogBrandId: row.id };
}
