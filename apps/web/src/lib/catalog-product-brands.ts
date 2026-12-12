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
