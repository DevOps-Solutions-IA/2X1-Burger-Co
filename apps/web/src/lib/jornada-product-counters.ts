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

type SoldProductDetail = SoldProduct & { productId: string };

function toMilliunits(value: number | string): number {
  if (typeof value === 'string' && !/^\d+(?:\.\d{1,3})?$/.test(value)) {
    throw new Error('Cantidad vendida inválida');
  }
  const quantity = Number(value);
  const scaled = quantity * 1000;
  const integer = Math.round(scaled);
  if (!Number.isFinite(quantity) || quantity < 0 || !Number.isSafeInteger(integer) ||
      Math.abs(scaled - integer) > 0.000001) {
    throw new Error('Cantidad vendida inválida');
  }
  return integer;
}

/** Paid sale rows are already grouped by immutable product ID on the server.
 * Keep every row, including beverages, additions, archived and future SKUs.
 * Reject inconsistent snapshots rather than silently inventing quantities.
 */
export function jornadaSoldProductCounters(products: readonly SoldProductDetail[], itemsSold: number | string) {
  const seen = new Set<string>();
  let sum = 0;
  const counters = products.map(row => {
    if (!row.productId.trim() || seen.has(row.productId)) throw new Error('Identidad de producto inválida');
    seen.add(row.productId);
    const units = toMilliunits(row.quantity);
    sum += units;
    if (!Number.isSafeInteger(sum)) throw new Error('Total de unidades inválido');
    return { id: row.productId, label: row.productName.trim(), code: row.productCode ?? '', qty: units / 1000 };
  });
  if (sum !== toMilliunits(itemsSold)) throw new Error('El detalle no coincide con el total de unidades');
  return { counters, itemsSold: sum / 1000 };
}
