import { commercialProductName } from './catalog-product-order';

type SoldProduct = {
  productName: string;
  productCode?: string | null;
  quantity: number | string;
};

/** Aggregate the full canonical sales projection, never the best-seller shortlist. */
export function jornadaProductCounters(products: readonly SoldProduct[]) {
  const families = [
    { label: '2X1', name: 'COMBO 2X1' },
    { label: 'Doble todo', name: 'DOBLE TODO' },
    { label: 'Sencilla', name: 'SENCILLA' },
    { label: 'Maxy Family', name: 'MAXY FAMILY' },
    { label: 'Combo 1', name: 'COMBO 1' },
  ];
  const totals = new Map<string, number>();
  for (const row of products) {
    const name = commercialProductName({ name: row.productName, code: row.productCode ?? '' });
    const normalized = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    const code = (row.productCode ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      .toUpperCase().replace(/[^A-Z0-9]/g, '');
    const family = families.find(item => item.name.replace(/[^A-Z0-9]/g, '') === normalized)
      ?? ([normalized, code].some(key => ['SENCILLA', 'HAMBURGUESASENCILLA', 'HAMBURGESASAENCILLA'].includes(key))
        ? families[2] : undefined);
    const quantity = Number(row.quantity);
    if (family && Number.isFinite(quantity) && quantity >= 0) {
      totals.set(family.name, (totals.get(family.name) ?? 0) + quantity);
    }
  }
  return families.map(({ label, name }) => ({ label, qty: totals.get(name) ?? 0 }));
}
