import { isApprovedCommercialSku } from './catalog-product-order';

export type BundleEligibleProduct = {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  kind: 'PREPARED' | 'DIRECT_STOCK';
  trackStock: boolean;
};

export function uniqueActiveBundleProducts<T extends BundleEligibleProduct>(
  products: readonly T[],
): T[] {
  const names = new Set<string>();
  return products.filter((item) => {
    if (!item.isActive || !item.trackStock || item.kind !== 'DIRECT_STOCK'
        || !isApprovedCommercialSku(item)) return false;
    const name = item.name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      .trim().toLocaleLowerCase('es-CO').replace(/\s+/g, ' ');
    if (names.has(name)) return false;
    names.add(name);
    return true;
  });
}
