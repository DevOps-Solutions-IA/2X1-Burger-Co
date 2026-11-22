import {
  Prisma,
  SofiaCatalogItemStatus,
  SofiaCatalogItemType,
  SofiaCatalogPriceSource,
} from '@prisma/client';
import { SofiaCommercialCatalogService } from './sofia-commercial-catalog.service';
import {
  SofiaCommercialCatalogItemSnapshot,
} from './sofia-commercial-catalog.types';

function catalogRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'catalog-item-1',
    slug: 'maxi-family',
    name: 'Maxi Family',
    type: SofiaCatalogItemType.OFFER,
    status: SofiaCatalogItemStatus.ACTIVE,
    linkedProductId: null,
    linkedProductName: null,
    priceSource: SofiaCatalogPriceSource.NONE,
    manualPrice: null,
    imageUrl: '/uploads/sofia-offers/maxi-family.webp',
    shortDescription: '6 burgers + 1 porción personal de papitas + 1 Pepsi 1.5 L',
    compositionJson: {
      requiredCopy: '6 burgers + 1 porción personal de papitas + 1 Pepsi 1.5 L',
      items: ['6 burgers', '1 porción personal de papitas', '1 Pepsi 1.5 L'],
    },
    aliasesJson: ['maxi family'],
    upsellRulesJson: [],
    prohibitedClaimsJson: ['papas familiares'],
    sortOrder: 1,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

function snapshot(overrides: Partial<SofiaCommercialCatalogItemSnapshot> = {}): SofiaCommercialCatalogItemSnapshot {
  return {
    id: 'catalog-item-1',
    slug: 'maxi-family',
    name: 'Maxi Family',
    type: SofiaCatalogItemType.OFFER,
    linkedProductId: null,
    linkedProductName: null,
    availability: 'CONFIGURATION_ONLY',
    availabilityReason: 'PRODUCT_LINK_MISSING',
    purchasable: false,
    price: null,
    priceSource: 'NONE',
    imageUrl: '/uploads/sofia-offers/maxi-family.webp',
    shortDescription: '6 burgers + 1 porción personal de papitas + 1 Pepsi 1.5 L',
    composition: {
      requiredCopy: '6 burgers + 1 porción personal de papitas + 1 Pepsi 1.5 L',
      items: ['6 burgers', '1 porción personal de papitas', '1 Pepsi 1.5 L'],
    },
    aliases: ['maxi family'],
    upsellRules: [],
    prohibitedClaims: ['papas familiares'],
    sortOrder: 1,
    ...overrides,
  };
}

describe('SofiaCommercialCatalogService availability truth', () => {
  const prisma = {
    sofiaCommercialCatalogItem: {
      upsert: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
    },
    product: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
    },
  };

  let service: SofiaCommercialCatalogService;
  const availability = {
    check: jest.fn(async () => ({ available: true, reasonCode: 'AVAILABLE' })),
  };
  const catalogRead = {
    listActive: jest.fn(async () => {
      const product = await prisma.product.findUnique();
      if (!product || !product.isActive) return [];
      return [{
        ...product,
        persistedPrice: Number(product.salePrice),
        category: product.category ?? null,
      }];
    }),
    getActiveById: jest.fn(),
    findActive: jest.fn(async ({ name, code }: { name?: string; code?: string }) => {
      const product = await prisma.product.findFirst({ where: { ...(name ? { name } : {}), ...(code ? { code } : {}) } });
      return product && product.isActive
        ? { ...product, persistedPrice: Number(product.salePrice), category: product.category ?? null }
        : null;
    }),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.sofiaCommercialCatalogItem.upsert.mockImplementation(({ create }: { create: unknown }) => create);
    prisma.product.findFirst.mockResolvedValue(null);
    availability.check.mockResolvedValue({available: true,reasonCode: 'AVAILABLE'});
    service = new SofiaCommercialCatalogService(prisma as never, catalogRead as never, availability as never);
  });

  it('keeps an unlinked Maxi Family as policy-only with exact copy and no price', async () => {
    prisma.sofiaCommercialCatalogItem.findUnique.mockResolvedValue(catalogRow());

    const item = await service.findBySlug('maxi-family');
    const explanation = await service.explainOffer('maxi-family');

    expect(item).toMatchObject({
      availability: 'CONFIGURATION_ONLY',
      availabilityReason: 'PRODUCT_LINK_MISSING',
      purchasable: false,
      price: null,
      priceSource: 'NONE',
    });
    expect(explanation).toContain('6 burgers + 1 porción personal de papitas + 1 Pepsi 1.5 L');
    expect(explanation).toContain('todavía no está disponible para comprar');
  });

  it('marks only a linked active product with a positive persisted price as available', async () => {
    prisma.sofiaCommercialCatalogItem.findUnique.mockResolvedValue(
      catalogRow({
        slug: '2x1-hamburguesas',
        name: '2x1 Hamburguesas',
        linkedProductId: 'product-2x1',
        linkedProductName: 'Hamburguesa 2x1',
        priceSource: SofiaCatalogPriceSource.PRODUCT,
      }),
    );
    prisma.product.findUnique.mockResolvedValue({
      id: 'product-2x1',
      name: 'Hamburguesa 2x1',
      isActive: true,
      salePrice: new Prisma.Decimal(20000),
    });

    await expect(service.findBySlug('2x1-hamburguesas')).resolves.toMatchObject({
      availability: 'AVAILABLE',
      availabilityReason: 'ACTIVE_PRODUCT_WITH_PERSISTED_PRICE',
      purchasable: true,
      linkedProductId: 'product-2x1',
      price: 20000,
      priceSource: 'PRODUCT',
    });
  });

  it.each([
    [{ id: 'product-2x1', name: 'Hamburguesa 2x1', isActive: false, salePrice: new Prisma.Decimal(20000) }, 'LINKED_PRODUCT_NOT_FOUND'],
    [{ id: 'product-2x1', name: 'Hamburguesa 2x1', isActive: true, salePrice: new Prisma.Decimal(0) }, 'PERSISTED_PRICE_NOT_POSITIVE'],
    [null, 'LINKED_PRODUCT_NOT_FOUND'],
  ])('fails closed when the linked product is not commercially valid', async (product, reason) => {
    prisma.sofiaCommercialCatalogItem.findUnique.mockResolvedValue(
      catalogRow({ linkedProductId: 'product-2x1', linkedProductName: 'Hamburguesa 2x1' }),
    );
    prisma.product.findUnique.mockResolvedValue(product);

    await expect(service.findBySlug('maxi-family')).resolves.toMatchObject({
      availability: 'CONFIGURATION_ONLY',
      availabilityReason: reason,
      purchasable: false,
      price: null,
      priceSource: 'NONE',
    });
  });

  it('links confirmed offers and additions to canonical SKUs and keeps unfinished items policy-only', async () => {
    await service.ensureSeedCatalog();
    const calls=prisma.sofiaCommercialCatalogItem.upsert.mock.calls.map(([call]) => call);
    const codeLookups = catalogRead.findActive.mock.calls.map(([args]) => args.code).filter(Boolean);
    expect(codeLookups).toEqual(expect.arrayContaining([
      'CMB-MAXY-FAMILY','CMB-DOS-POR-UNO','CMB-DOBLE-TODO',
      'PRD-ADICION-CARNE-100G','PRD-PORCION-PAPAS-120G',
    ]));
    expect(codeLookups).toHaveLength(5);
    for(const slug of ['hamburguesa-sencilla','tocineta','queso']) {
      const item=calls.find(call=>call.where.slug===slug);
      expect(item).toBeDefined();
      expect(item?.update).not.toHaveProperty('linkedProductId');
      expect(item?.update).not.toHaveProperty('linkedProductName');
      expect(item?.update).not.toHaveProperty('priceSource');
    }
  });

  it('blocks a linked offer when inventory fails, and explains why without inventing a price', async () => {
    prisma.sofiaCommercialCatalogItem.findUnique.mockResolvedValue(
      catalogRow({
        linkedProductId:'product-2x1',linkedProductName:'COMBO 2X1 — dos hamburguesas',
        priceSource:SofiaCatalogPriceSource.PRODUCT,
      }),
    );
    prisma.product.findUnique.mockResolvedValue({
      id:'product-2x1',name:'COMBO 2X1 — dos hamburguesas',isActive:true,
      salePrice:new Prisma.Decimal(20000),
    });
    availability.check.mockResolvedValueOnce({available:false,reasonCode:'INGREDIENT_STOCK_INSUFFICIENT'});
    await expect(service.findBySlug('maxi-family')).resolves.toMatchObject({
      availability:'CONFIGURATION_ONLY',availabilityReason:'STOCK_UNAVAILABLE',
      purchasable:false,price:null,priceSource:'NONE',
    });
    availability.check.mockRejectedValueOnce(new Error('availability server offline'));
    await expect(service.findBySlug('maxi-family')).resolves.toMatchObject({
      availabilityReason:'STOCK_UNAVAILABLE',purchasable:false,price:null,
    });
    availability.check.mockResolvedValueOnce({available:false,reasonCode:'INGREDIENT_STOCK_INSUFFICIENT'});
    await expect(service.explainOffer('maxi-family')).resolves.toContain('no hay inventario suficiente');
  });
});

describe('SofiaCommercialCatalogService.toAvailableOfferSnapshots', () => {
  it('excludes configuration-only entries and additions from the AI offer snapshot', () => {
    const service = new SofiaCommercialCatalogService({} as never, {} as never, {} as never);
    const available = snapshot({
      id: 'catalog-item-2',
      slug: '2x1-hamburguesas',
      name: '2x1 Hamburguesas',
      linkedProductId: 'product-2x1',
      linkedProductName: 'Hamburguesa 2x1',
      availability: 'AVAILABLE',
      availabilityReason: 'ACTIVE_PRODUCT_WITH_PERSISTED_PRICE',
      purchasable: true,
      price: 20000,
      priceSource: 'PRODUCT',
    });
    const addition = snapshot({
      id: 'catalog-item-3',
      slug: 'papitas-adicionales',
      name: 'Papitas adicionales',
      type: SofiaCatalogItemType.ADDITION,
      linkedProductId: 'product-fries',
      availability: 'AVAILABLE',
      availabilityReason: 'ACTIVE_PRODUCT_WITH_PERSISTED_PRICE',
      purchasable: true,
      price: 5000,
      priceSource: 'PRODUCT',
    });

    expect(service.toAvailableOfferSnapshots([snapshot(), available, addition])).toEqual([
      expect.objectContaining({
        slug: '2x1-hamburguesas',
        linkedProductId: 'product-2x1',
        price: 20000,
      }),
    ]);
  });
});
