type CatalogProduct = {
  name: string;
  code: string;
  id: string;
};

function normalizeCatalogKey(value: string): string {
  return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/\u00d7/g, 'x').replace(/[^a-z0-9]/g, '');
}

// Exact normalized aliases avoid treating Combo 10 or an add-on as Combo 1.
const presentationAliases = [
  ['combo2x1', 'hamb2x1', 'hamburguesa2x1'],
  // Existing doubles share display priority only, not recipe/content equivalence.
  ['dobletodo', 'hamburguesadoble', 'doblecarne'],
  ['maxyfamily', 'maxifamily'],
  ['combo1'],
  ['sencilla', 'hamburguesasencilla', 'hamburgesasaencilla'],
] as const;

function presentationRank(product: Pick<CatalogProduct, 'name' | 'code'>): number {
  for (const value of [product.name, product.code]) {
    const key = normalizeCatalogKey(value);
    const rank = presentationAliases.findIndex(aliases => aliases.some(alias => alias === key));
    if (rank !== -1) return rank;
  }
  return presentationAliases.length;
}

export function isApprovedCommercialSku(product: Pick<CatalogProduct, 'code'>): boolean {
  return /^[A-Z][A-Z0-9]{2}-[A-Z0-9-]+-\d{3}$/.test(product.code);
}

/** Catalog membership follows persisted API rows, never an approved-SKU regex.
 * Formatting/sort priorities may depend on the commercial catalog, visibility may not.
 */
export function filterVisibleCatalogProducts<T extends CatalogProduct & {
  kind: string; brand: string; catalogBrandId?: string | null; isActive: boolean; category: { name: string };
}>(
  products: readonly T[],
  filters: { search: string; kind: string; brand: string; status: 'ALL' | 'ACTIVE' | 'INACTIVE' },
  matches: (values: string[], search: string) => boolean,
): T[] {
  return sortCatalogProducts(products.filter((product) =>
    matches([product.name, commercialProductName(product), product.code, product.category.name, product.kind], filters.search) &&
    (filters.kind === 'ALL' || product.kind === filters.kind) &&
    (filters.brand === 'ALL' || (product.catalogBrandId ?? product.brand) === filters.brand) &&
    (filters.status === 'ALL' || (filters.status === 'ACTIVE' ? product.isActive : !product.isActive)),
  ));
}

export function commercialProductName(product: Pick<CatalogProduct, 'name' | 'code'>): string {
  // Approved commercial SKUs always display the owner's exact professional names.
  // Historical alias labels are only for older development-era identifiers.
  if (isApprovedCommercialSku(product)) return product.name;
  const labels = ['COMBO 2X1', 'DOBLE TODO', 'MAXY FAMILY', 'COMBO 1'];
  return labels[presentationRank(product)] ?? product.name;
}

function compareKey(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Presentation only: preserve objects, filter membership and the caller's array. */
export function sortCatalogProducts<T extends CatalogProduct>(products: readonly T[]): T[] {
  return products.map((product, index) => ({
    product,
    index,
    rank: presentationRank(product),
    name: normalizeCatalogKey(product.name),
    code: normalizeCatalogKey(product.code),
  })).sort((left, right) =>
    left.rank - right.rank ||
    compareKey(left.name, right.name) ||
    compareKey(left.code, right.code) ||
    compareKey(left.product.id, right.product.id) ||
    left.index - right.index,
  ).map(({ product }) => product);
}
