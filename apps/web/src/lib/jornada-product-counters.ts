import { commercialProductName, isApprovedCommercialSku } from './catalog-product-order';

type SoldProduct = {
  productName: string;
  productCode?: string | null;
  quantity: number | string;
};

/** Aggregate the full canonical sales projection, never the best-seller shortlist. */
export function jornadaProductCounters(products: readonly SoldProduct[]) {
  const families = [
    { label: '2X1', name: 'COMBO 2X1', code: 'HMB-HAMBURGUESA-2X1-003', aliases: ['COMBO2X1', 'HAMBURGUESA2X1', 'HAMB2X1'] },
    { label: 'Doble todo', name: 'DOBLE TODO', code: 'HMB-HAMBURGUESA-DOBLE-002', aliases: ['DOBLETODO', 'HAMBURGUESADOBLE', 'DOBLECARNE'] },
    { label: 'Sencilla', name: 'SENCILLA', code: 'HMB-HAMBURGUESA-SENCILLA-001', aliases: ['SENCILLA', 'HAMBURGUESASENCILLA', 'HAMBURGESASAENCILLA'] },
    { label: 'Maxy Family', name: 'MAXY FAMILY', code: 'CMB-COMBO-MAXY-FAMILY-007', aliases: ['MAXYFAMILY', 'MAXIFAMILY'] },
    { label: 'Combo 1', name: 'COMBO 1', code: 'CMB-COMBO-NO-1-004', aliases: ['COMBO1'] },
  ];
  const normalize = (value: string) => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
    .replace(/\u00d7/g, 'X').replace(/[^A-Z0-9]/g, '');
  const totals = new Map<string, number>();
  for (const row of products) {
    const rawCode = (row.productCode ?? '').trim().toUpperCase();
    const canonical = families.find(item => item.code === rawCode);
    // The five approved SKUs are independent commercial products. A variant
    // with another modern code must not be counted because of its display name.
    // Only historical/uncoded rows retain the exact legacy alias fallback.
    const name = commercialProductName({ name: row.productName, code: row.productCode ?? '' });
    const family = canonical ?? (isApprovedCommercialSku({ code: rawCode }) ? undefined
      : families.find(item => item.aliases.includes(normalize(name)) || item.aliases.includes(normalize(rawCode))));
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
