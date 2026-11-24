import { Prisma } from '@prisma/client';

export type ReportProductRow = {
  productId?: string;
  productCode?: string;
  productName: string;
  presentation?: string | null;
  categoryName?: string | null;
  quantity: number;
  total: number;
};

type ComboLabel = 'COMBO 2X1' | 'DOBLE TODO' | 'MAXY FAMILY' | 'COMBO 1';
const families: ComboLabel[] = ['COMBO 2X1', 'DOBLE TODO', 'MAXY FAMILY', 'COMBO 1'];
const aliases = new Map<string, ComboLabel>([
  ['COMBO2X1', 'COMBO 2X1'], ['HAMB2X1', 'COMBO 2X1'], ['HAMBURGUESA2X1', 'COMBO 2X1'],
  ['DOBLETODO', 'DOBLE TODO'], ['DOBLECARNE', 'DOBLE TODO'], ['HAMBURGUESADOBLE', 'DOBLE TODO'],
  ['MAXYFAMILY', 'MAXY FAMILY'], ['MAXIFAMILY', 'MAXY FAMILY'], ['COMBO1', 'COMBO 1'],
]);

function family(value: string | undefined) {
  return aliases.get((value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().replace(/[^A-Z0-9]/g, ''));
}

/** Full byProduct input only: no rankings, catalog inference, recipe expansion or revenue allocation. */
export function summarizeReportProducts(byProduct: readonly ReportProductRow[]): {
  combos: { label: ComboLabel; quantity: number | null }[];
  products: ReportProductRow[];
} {
  const totals = new Map<ComboLabel, Prisma.Decimal | null>(families.map(label => [label, new Prisma.Decimal(0)]));
  const products = byProduct.map(row => {
    const label = family(row.productCode) ?? family(row.productName);
    if (label) {
      const current = totals.get(label)!;
      totals.set(label, current !== null && Number.isFinite(row.quantity) ? current.add(row.quantity) : null);
    }
    // Whitelist report fields: full live payloads may also carry privileged costs.
    return {
      ...(row.productId !== undefined ? { productId: row.productId } : {}),
      ...(row.productCode !== undefined ? { productCode: row.productCode } : {}),
      productName: label ?? row.productName,
      ...(row.presentation !== undefined ? { presentation: row.presentation } : {}),
      ...(row.categoryName !== undefined ? { categoryName: row.categoryName } : {}),
      quantity: row.quantity,
      total: row.total,
    };
  });
  return { combos: families.map(label => ({ label, quantity: totals.get(label)?.toNumber() ?? null })), products };
}
