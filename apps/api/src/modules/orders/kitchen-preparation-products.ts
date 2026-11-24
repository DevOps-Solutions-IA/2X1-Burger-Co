import { ProductKind, type Prisma } from '@prisma/client';

const FRIES_CODES = new Set(['porcion de papitas', 'papa francesa']);

export function isKitchenFriesCode(code: unknown): boolean {
  if (typeof code !== 'string') return false;
  return FRIES_CODES.has(code.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .trim().replace(/\s+/g, ' ').toLowerCase());
}

const LEGACY_PREPARATION_PRODUCTS: Prisma.ProductWhereInput = {
  OR: [
    { kind: ProductKind.PREPARED },
    { category: { slug: 'hamburguesas' } },
    { code: { in: ['porción de papitas', 'PAPA FRANCESA'] } },
  ],
};

/** Preserve catalog identity and stock classification; normalization is read-only. */
export async function resolveKitchenPreparationProducts(
  client: Pick<Prisma.TransactionClient, 'product'>,
): Promise<Prisma.ProductWhereInput> {
  // Read only identity fields: SQL substring filters would miss decomposed/accented codes.
  // Eligibility still requires a complete normalized match, never a fuzzy name search.
  const candidates = await client.product.findMany({
    select: { id: true, code: true },
  });
  const ids = [...new Set(candidates.filter(product => isKitchenFriesCode(product.code))
    .map(product => product.id))].sort();
  if (!ids.length) return LEGACY_PREPARATION_PRODUCTS;
  return { OR: [...(LEGACY_PREPARATION_PRODUCTS.OR ?? []), { id: { in: ids } }] };
}
