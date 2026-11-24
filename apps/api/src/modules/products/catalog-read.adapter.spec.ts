import { Prisma } from '@prisma/client';
import type { CatalogProductDto, CatalogReadService } from '../../application/contracts/sofia-domain-contracts';
import { ProductsCatalogReadAdapter } from './catalog-read.adapter';

function product(overrides: Partial<ReturnType<typeof baseProduct>> = {}) {
  return { ...baseProduct(), ...overrides };
}

function baseProduct() {
  return {
    id: 'product-2x1',
    code: 'HAMB-2X1',
    name: 'COMBO 2X1',
    description: 'Persisted description',
    imageUrl: '/uploads/2x1.webp',
    kind: 'PREPARED' as const,
    salePrice: new Prisma.Decimal('23750.50'),
    isActive: true,
    trackStock: true,
    updatedAt: new Date('2026-11-01T00:00:00.000Z'),
    category: { id: 'combos', name: 'Combos', slug: 'combos' },
    costPrice: new Prisma.Decimal(7000),
    recipes: [{ items: [{ ingredient: { costPrice: 1000 } }] }],
  };
}

function setup(rows = [product()], categoryActive = true) {
  const products = {
    // Model findSellable's active-only contract without connecting to a database.
    findSellable: jest.fn(async () => rows.filter((row) => row.isActive)),
    findOne: jest.fn(),
  };
  const categories = { findAll: jest.fn().mockResolvedValue([{ id: 'combos', isActive: categoryActive }]) };
  const adapter: CatalogReadService = new ProductsCatalogReadAdapter(products as never, categories as never);
  return { adapter, products };
}

describe('ProductsCatalogReadAdapter exact commercial name compatibility', () => {
  it.each(['Hamburguesa 2x1', 'COMBO 2X1'])(
    'resolves %s to the unchanged canonical DTO before and after rename',
    async (name) => {
      for (const storedName of ['Hamburguesa 2x1', 'COMBO 2X1']) {
        const { adapter, products } = setup([product({ name: storedName })]);
        const canonical = await adapter.findActive({ code: 'HAMB-2X1' });

        await expect(adapter.findActive({ name })).resolves.toEqual(canonical);
        expect(canonical).toMatchObject({
          id: 'product-2x1', code: 'HAMB-2X1', name: storedName, persistedPrice: 23750.5,
        });
        expect(products.findOne).not.toHaveBeenCalled();
      }
    },
  );

  it('keeps the existing trim and case normalization, without fuzzy matching', async () => {
    const { adapter } = setup();
    await expect(adapter.findActive({ name: '  HAMBURGUESA 2X1  ' })).resolves.toMatchObject({ id: 'product-2x1' });
  });

  it.each(['Hamburguesa 2x1', 'COMBO 2X1'])('prefers an existing raw name over the alias code for %s', async (name) => {
    const { adapter } = setup([
      product({ name: 'Another name' }),
      product({ id: 'raw-name-product', code: 'OTHER', name, salePrice: new Prisma.Decimal(12345) }),
    ]);
    await expect(adapter.findActive({ name })).resolves.toMatchObject({ id: 'raw-name-product', name, persistedPrice: 12345 });
  });

  it('preserves direct code matching before considering compatibility', async () => {
    const { adapter } = setup([
      product(),
      product({ id: 'explicit-code-product', code: 'EXPLICIT', name: 'Another name' }),
    ]);
    await expect(adapter.findActive({ code: ' explicit ', name: 'Hamburguesa 2x1' }))
      .resolves.toMatchObject({ id: 'explicit-code-product' });
  });

  it.each([
    'Unknown', 'Hamburguesa2x1', 'Hamburguesa 2x1 extra', 'COMBO2X1', 'COMBO 2X',
    'HAMB-2X1', 'DOBLE TODO', 'DOBLE CARNE', 'toString', 'constructor', '',
  ])('does not invent a match for the unlisted name %j', async (name) => {
    const { adapter } = setup();
    await expect(adapter.findActive({ name })).resolves.toBeNull();
  });

  it.each(['Hamburguesa 2x1', 'COMBO 2X1'])('does not substitute the emoji code for %s', async (name) => {
    const { adapter } = setup([product({ code: 'HAMB-2X1\u{1f488}', name: 'Another name' })]);
    await expect(adapter.findActive({ name })).resolves.toBeNull();
  });

  it('selects the stable code even when the emoji variant appears first', async () => {
    const { adapter } = setup([
      product({ id: 'emoji-product', code: 'HAMB-2X1\u{1f488}' }),
      product(),
    ]);
    await expect(adapter.findActive({ name: 'Hamburguesa 2x1' })).resolves.toMatchObject({ id: 'product-2x1' });
  });

  it.each(['Hamburguesa 2x1', 'COMBO 2X1'])('does not resurrect an inactive stable code for %s', async (name) => {
    const { adapter, products } = setup([
      product({ name: 'Another name', isActive: false }),
      product({ id: 'emoji-product', code: 'HAMB-2X1\u{1f488}', name: 'Another name' }),
    ]);
    await expect(adapter.findActive({ name })).resolves.toBeNull();
    expect(products.findOne).not.toHaveBeenCalled();
  });

  it('does not bypass inactive category filtering', async () => {
    const { adapter } = setup([product()], false);
    await expect(adapter.findActive({ name: 'Hamburguesa 2x1' })).resolves.toBeNull();
  });

  it('returns null when the stable product is absent or no selector is given', async () => {
    const { adapter } = setup([]);
    await expect(adapter.findActive({ name: 'Hamburguesa 2x1' })).resolves.toBeNull();
    await expect(adapter.findActive({})).resolves.toBeNull();
  });

  it('exposes only the catalog contract, never costs or recipes', async () => {
    const { adapter } = setup();
    const expected: CatalogProductDto = {
      id: 'product-2x1',
      code: 'HAMB-2X1',
      name: 'COMBO 2X1',
      description: 'Persisted description',
      imageUrl: '/uploads/2x1.webp',
      category: { id: 'combos', name: 'Combos', slug: 'combos' },
      kind: 'PREPARED',
      persistedPrice: 23750.5,
      active: true,
      trackStock: true,
      updatedAt: '2026-11-01T00:00:00.000Z',
    };
    await expect(adapter.findActive({ name: 'Hamburguesa 2x1' })).resolves.toEqual(expected);
  });

  it('preserves a persisted zero price instead of inventing a commercial price', async () => {
    const { adapter } = setup([product({ salePrice: new Prisma.Decimal(0) })]);
    await expect(adapter.findActive({ name: 'Hamburguesa 2x1' })).resolves.toMatchObject({ persistedPrice: 0 });
  });
});
