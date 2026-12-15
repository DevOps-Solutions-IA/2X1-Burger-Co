import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InventoryMovementType, ProductBrand, ProductKind, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import type { AuditContext } from '../../common/types/audit-context.type';
import { toDecimal } from '../../common/utils/decimal.util';
import { resolveCatalogBrandSelection } from './catalog-brands.service';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';

// A65: same privilege tier that is already allowed to CREATE/UPDATE product cost data
// (see ProductsController's `@Roles('admin', 'inventory')` on POST/PATCH /products) is the
// only tier allowed to READ costPrice / recipe cost breakdown. Any other authenticated caller
// (cashier, supervisor, waiter, delivery) can still call GET /products and GET /products/:id —
// several legitimate frontend flows (POS product browser, etc.) depend on the route staying
// reachable to those roles — but the response is shaped to omit cost/margin fields for them.
const COST_VISIBILITY_PERMISSION = 'products.update';

function canViewCost(viewerPermissions: string[] | undefined) {
  return (viewerPermissions ?? []).includes(COST_VISIBILITY_PERMISSION);
}

type ProductWithRecipeCost = Prisma.ProductGetPayload<{
  include: {
    category: true;
    unit: true;
    recipes: {
      include: {
        items: {
          include: {
            ingredient: true;
          };
        };
      };
    };
  };
}>;

@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async findAll(viewerPermissions?: string[]) {
    // The inventory administrator must see archived products from EVERY category,
    // including inactive drinks and water.  Sellable/POS flows use findSellable()
    // (isActive=true) instead of hiding history in this catalog read.
    const products = await this.prisma.product.findMany({
      include: {
        category: true,
        unit: true,
      },
      orderBy: {
        name: 'asc',
      },
    });

    if (canViewCost(viewerPermissions)) {
      return products;
    }

    return products.map((product) => this.stripProductCost(product));
  }

  // Only ordinal popularity is exposed to the authenticated waiter catalog.
  private waiterRankCache: { expiresAt: number; ranks: Map<string, number> } | undefined;
  private waiterRankPending: Promise<Map<string, number>> | undefined;

  private waiterPopularityRanks(now = Date.now()): Promise<Map<string, number>> {
    // First commercial day ends at midnight in Colombia (UTC-05).
    if (now < Date.parse('2026-12-16T05:00:00Z')) return Promise.resolve(new Map());
    if (this.waiterRankCache && now < this.waiterRankCache.expiresAt) return Promise.resolve(this.waiterRankCache.ranks);
    if (this.waiterRankPending) return this.waiterRankPending;
    const fallback = this.waiterRankCache?.ranks ?? new Map<string, number>();
    this.waiterRankPending = (async () => {
      try {
        const rows = await this.prisma.saleItem.groupBy({
          by: ['productId'],
          where: { sale: { status: 'PAID', soldAt: { gte: new Date(now - 7 * 86400000), lte: new Date(now) } }, product: { isActive: true } },
          _sum: { quantity: true }, orderBy: [{ _sum: { quantity: 'desc' } }, { productId: 'asc' }],
        });
        const ranks = new Map<string, number>();
        let previous: Prisma.Decimal | undefined;
        let rank = 0;
        for (const row of rows) {
          const units = row._sum.quantity;
          if (!units || !units.gt(0)) continue;
          if (!previous || !units.eq(previous)) rank++;
          ranks.set(row.productId, rank);
          previous = units;
        }
        this.waiterRankCache = { expiresAt: now + 900000, ranks };
        return ranks;
      } catch {
        // The catalog remains usable during a transient ranking failure.
        this.waiterRankCache = { expiresAt: now + 60000, ranks: fallback };
        return fallback;
      }
    })().finally(() => { this.waiterRankPending = undefined; });
    return this.waiterRankPending;
  }

  async findSellable(brand?: string, waiterRank = false) {
    const normalizedBrand =
      brand && Object.values(ProductBrand).includes(brand as ProductBrand)
        ? (brand as ProductBrand)
        : undefined;

    const products = await this.prisma.product.findMany({
      where: {
        isActive: true,
        ...(normalizedBrand ? { brand: normalizedBrand, catalogBrandId: null } : brand ? { catalogBrandId: brand } : {}),
      },
      select: {
        id: true,
        code: true,
        name: true,
        description: true,
        imageUrl: true,
        isActive: true,
        kind: true,
        brand: true,
        catalogBrandId: true,
        salePrice: true,
        currentStock: true,
        stockMin: true,
        trackStock: true,
        updatedAt: true,
        category: {
          select: {
            id: true,
            name: true,
            slug: true,
          },
        },
      },
      orderBy: [{ kind: 'asc' }, { name: 'asc' }],
    });
    if (!waiterRank) return products;
    const ranks = await this.waiterPopularityRanks();
    return products.map(product => ({ ...product, waiterPopularityRank: ranks.get(product.id) ?? null }));
  }

  async findOne(id: string, viewerPermissions?: string[]) {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: {
        category: true,
        unit: true,
        recipes: {
          include: {
            items: {
              include: {
                ingredient: true,
              },
            },
          },
        },
      },
    });

    if (!product) {
      throw new NotFoundException('No se encontró el producto.');
    }

    if (canViewCost(viewerPermissions)) {
      return product;
    }

    return this.stripProductAndRecipeCost(product);
  }

  async create(dto: CreateProductDto, actorId: string, auditContext?: AuditContext) {
    this.assertStockShape(dto.kind, dto.trackStock, dto.currentStock);
    if (dto.kind !== ProductKind.PREPARED && dto.requiresBundle) {
      throw new BadRequestException('Solo los productos preparados pueden requerir componentes de combo.');
    }
    const openingStock = toDecimal(dto.currentStock ?? 0);
    this.assertStockPrecision(openingStock);

    return this.prisma.$transaction(async (tx) => {
      const product = await tx.product.create({
        data: { ...this.toCreateInput(dto), ...(dto.catalogBrandId !== undefined ? await resolveCatalogBrandSelection(tx, dto.catalogBrandId) : {}) },
        include: { category: true, unit: true },
      });
      if (openingStock.greaterThan(0)) {
        await tx.inventoryMovement.create({
          data: {
            productId: product.id,
            type: InventoryMovementType.INITIAL,
            quantity: openingStock,
            balanceAfter: openingStock,
            unitCost: product.costPrice ?? undefined,
            referenceType: 'CATALOG_INITIAL_STOCK',
            performedById: actorId,
          },
        });
      }
      await this.auditService.log({
        userId: actorId,
        action: 'CREATE',
        module: this.resolveAuditModule(auditContext),
        entity: 'product',
        entityId: product.id,
        newValues: this.attachAuditMetadata(dto, auditContext),
      }, tx);
      return product;
    });
  }

  async update(id: string, dto: UpdateProductDto, actorId: string, auditContext?: AuditContext) {
    // Lock the exact resource before checking stock/identity and before writing
    // the audited movement, so concurrent sales cannot lose catalog adjustments.
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe('SELECT id FROM products WHERE id = $1 FOR UPDATE', id);
      const existing = await tx.product.findUnique({
        where: { id },
        include: {
          category: true,
          unit: true,
          recipes: { include: { items: { include: { ingredient: true } } } },
        },
      });
      if (!existing) throw new NotFoundException('No se encontró el producto.');
      this.assertStockShape(dto.kind ?? existing.kind, dto.trackStock ?? existing.trackStock, dto.currentStock);
      if ((dto.kind ?? existing.kind) !== ProductKind.PREPARED && (dto.requiresBundle ?? existing.requiresBundle)) {
        throw new BadRequestException('Solo los productos preparados pueden requerir componentes de combo.');
      }

      if (dto.requiresBundle === false && existing.requiresBundle) {
        const priorVersions = await tx.productBundleVersion.count({ where: { productId: id } });
        if (priorVersions > 0) {
          throw new BadRequestException('No se puede quitar la obligación de componentes de un combo con versiones históricas.');
        }
      }
      const nextStock = dto.currentStock != null ? toDecimal(dto.currentStock) : existing.currentStock;
      this.assertStockPrecision(nextStock);
      // A changed absolute balance must be based on the balance the operator saw.
      if (dto.expectedCurrentStock != null) {
        const expected = toDecimal(dto.expectedCurrentStock);
        this.assertStockPrecision(expected);
        if (!expected.eq(existing.currentStock)) {
          throw new ConflictException('El stock cambió desde que abriste el formulario. Recarga antes de ajustar.');
        }
      } else if (dto.currentStock != null && !nextStock.eq(existing.currentStock)) {
        throw new ConflictException('Para ajustar el stock indica el saldo anterior verificado o utiliza Inventario.');
      }
      if ((dto.unitId && dto.unitId !== existing.unitId) || (dto.kind && dto.kind !== existing.kind)) {
        const references = await tx.product.findUnique({
          where: { id },
          select: {
            _count: { select: { recipes: true, purchaseItems: true, saleItems: true, orderItems: true, movements: true, stockCounts: true,
              bundleVersions: true, bundleChildComponents: true } },
          },
        });
        if (!existing.currentStock.isZero() || !references || Object.values(references._count).some((count) => count > 0)) {
          throw new BadRequestException('No se puede cambiar la unidad o tipo de un producto con stock o historial. Crea otro SKU y concilia por movimientos.');
        }
      }

      const product = await tx.product.update({
        where: { id },
        data: { ...this.toUpdateInput(dto),
          ...(dto.catalogBrandId !== undefined ? await resolveCatalogBrandSelection(tx, dto.catalogBrandId, existing) :
            dto.brand !== undefined && dto.brand !== existing.brand ? { catalogBrandId: null } : {}),
        },
        include: { category: true, unit: true },
      });
      const delta = nextStock.sub(existing.currentStock);
      if (!delta.isZero()) {
        await tx.inventoryMovement.create({
          data: {
            productId: id,
            type: InventoryMovementType.ADJUSTMENT,
            quantity: delta,
            balanceAfter: nextStock,
            unitCost: product.costPrice ?? undefined,
            referenceType: 'CATALOG_STOCK_EDIT',
            notes: 'Ajuste por edición de catálogo; diferencia entre saldo anterior y nuevo.',
            performedById: actorId,
          },
        });
      }
      await this.auditService.log({
        userId: actorId,
        action: 'UPDATE',
        module: this.resolveAuditModule(auditContext),
        entity: 'product',
        entityId: id,
        oldValues: this.attachAuditMetadata(existing, auditContext),
        newValues: this.attachAuditMetadata(dto, auditContext),
      }, tx);
      return product;
    });
  }

  async remove(id: string, actorId: string, auditContext?: AuditContext) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe('SELECT id FROM products WHERE id = $1 FOR UPDATE', id);
      const existing = await tx.product.findUnique({
        where: { id },
        include: {
          category: true, unit: true,
          recipes: { include: { items: { include: { ingredient: true } } } },
        },
      });
      if (!existing) throw new NotFoundException('No se encontró el producto.');

      const usage = await tx.product.findUnique({
        where: { id },
        select: {
          _count: { select: {
            recipes: true, purchaseItems: true, saleItems: true,
            orderItems: true, movements: true, stockCounts: true,
            bundleVersions: true, bundleChildComponents: true,
          } },
        },
      });
      if (!existing.currentStock.isZero() || !usage || Object.values(usage._count).some((count) => count > 0)) {
        throw new BadRequestException('Este producto tiene historial operativo o receta y no se puede eliminar. Desactívalo en su lugar.');
      }
      await tx.product.delete({ where: { id } });
      await this.auditService.log({
        userId: actorId,
        action: 'DELETE',
        module: this.resolveAuditModule(auditContext),
        entity: 'product',
        entityId: id,
        oldValues: this.attachAuditMetadata(existing, auditContext),
      }, tx);
      return { success: true, id };
    });
  }

  private assertStockPrecision(value: Prisma.Decimal) {
    if (!value.isFinite() || value.isNegative() || value.decimalPlaces() > 3 || value.greaterThan('9999999.999')) {
      throw new BadRequestException('El stock debe ser no negativo, máximo 3 decimales y estar dentro de la precisión de inventario.');
    }
  }

  private assertStockShape(kind: ProductKind, trackStock: boolean | undefined, currentStock: number | undefined) {
    if (kind === ProductKind.PREPARED && currentStock && currentStock > 0) {
      throw new BadRequestException('Los productos preparados no deben manejar stock directo.');
    }

    if (kind === ProductKind.PREPARED && trackStock === true) {
      throw new BadRequestException('Los productos preparados deben descontar por receta y no por stock directo.');
    }
  }

  private toCreateInput(dto: CreateProductDto): Prisma.ProductUncheckedCreateInput {
    return {
      code: dto.code,
      name: dto.name,
      description: dto.description,
      imageUrl: dto.imageUrl,
      categoryId: dto.categoryId,
      unitId: dto.unitId,
      kind: dto.kind,
      brand: dto.brand ?? this.resolveDefaultBrand(dto.kind),
      salePrice: toDecimal(dto.salePrice),
      costPrice: dto.costPrice != null ? toDecimal(dto.costPrice) : undefined,
      trackStock: dto.trackStock ?? (dto.kind ? dto.kind === ProductKind.DIRECT_STOCK : undefined),
      requiresBundle: dto.requiresBundle ?? false,
      currentStock:
        dto.currentStock != null
          ? toDecimal(dto.currentStock)
          : dto.kind === ProductKind.PREPARED
            ? toDecimal(0)
            : undefined,
      stockMin: dto.stockMin != null ? toDecimal(dto.stockMin) : undefined,
      isActive: dto.isActive,
    };
  }

  private toUpdateInput(dto: UpdateProductDto): Prisma.ProductUncheckedUpdateInput {
    return {
      code: dto.code,
      name: dto.name,
      description: dto.description,
      imageUrl: dto.imageUrl,
      categoryId: dto.categoryId,
      unitId: dto.unitId,
      kind: dto.kind,
      brand: dto.brand,
      salePrice: dto.salePrice != null ? toDecimal(dto.salePrice) : undefined,
      costPrice: dto.costPrice != null ? toDecimal(dto.costPrice) : undefined,
      trackStock: dto.trackStock,
      requiresBundle: dto.requiresBundle,
      currentStock: dto.currentStock != null ? toDecimal(dto.currentStock) : undefined,
      stockMin: dto.stockMin != null ? toDecimal(dto.stockMin) : undefined,
      isActive: dto.isActive,
    };
  }

  // A65: strip costPrice from a product payload for viewers without cost visibility.
  // Generic over the exact include shape so it works for both the plain
  // (category + unit) findAll() result and the richer findOne() result below.
  private stripProductCost<T extends { costPrice: unknown }>(product: T): Omit<T, 'costPrice'> {
    const { costPrice: _costPrice, ...rest } = product;
    return rest;
  }

  // A65: strip costPrice from the product itself AND from every ingredient nested inside its
  // recipe (recipes[].items[].ingredient.costPrice) — findOne()'s full recipe cost breakdown is
  // exactly what the red-team finding flagged as leaking the product's margin structure.
  private stripProductAndRecipeCost(product: ProductWithRecipeCost) {
    const { costPrice: _costPrice, recipes, ...rest } = product;

    return {
      ...rest,
      recipes: recipes.map((recipe) => {
        const { items, ...recipeRest } = recipe;
        return {
          ...recipeRest,
          items: items.map((item) => {
            const { ingredient, ...itemRest } = item;
            const { costPrice: _ingredientCostPrice, ...ingredientRest } = ingredient;
            return {
              ...itemRest,
              ingredient: ingredientRest,
            };
          }),
        };
      }),
    };
  }

  private resolveDefaultBrand(kind: ProductKind) {
    return kind === ProductKind.PREPARED ? ProductBrand.HOUSE : ProductBrand.OTHER;
  }

  private resolveAuditModule(auditContext?: AuditContext) {
    return auditContext?.source === 'catalog_sync' ? 'catalog_sync' : 'products';
  }

  private attachAuditMetadata<T>(payload: T, auditContext?: AuditContext) {
    if (!auditContext?.source && !auditContext?.reason) {
      return payload as object | undefined;
    }

    return {
      ...(payload as Record<string, unknown>),
      _audit: {
        source: auditContext.source ?? null,
        reason: auditContext.reason ?? null,
      },
    };
  }
}
