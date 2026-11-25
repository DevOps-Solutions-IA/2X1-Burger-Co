import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ProductKind, Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { toDecimal } from '../../common/utils/decimal.util';
import { UpsertRecipeDto } from './dto/upsert-recipe.dto';
import { UpsertProductBundleDto } from './dto/upsert-product-bundle.dto';

@Injectable()
export class RecipesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async archiveBundle(productId: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe('SELECT id FROM products WHERE id = $1 FOR UPDATE', productId);
      const active = await tx.productBundleVersion.findFirst({ where: { productId, isActive: true } });
      if (!active) throw new NotFoundException('El combo no tiene una composición adicional activa.');
      await tx.productBundleVersion.update({ where: { id: active.id }, data: { isActive: false } });
      await this.auditService.log({
        userId: actorId, action: 'ARCHIVE', module: 'recipes',
        entity: 'product_bundle_version', entityId: active.id,
        oldValues: { isActive: true, version: active.version },
        newValues: { isActive: false },
      }, tx);
      return { success: true, productId, versionId: active.id };
    });
  }

  /** Immutable history: editing a composition creates a new version. */
  async findActiveBundle(productId: string) {
    return this.prisma.productBundleVersion.findFirst({
      where: { productId, isActive: true },
      include: { components: { include: { product: { include: { unit: true } } } } },
    });
  }

  async upsertBundle(productId: string, dto: UpsertProductBundleDto, actorId: string) {
    const ids = dto.components.map((component) => component.productId);
    if (!ids.length || new Set(ids).size !== ids.length || ids.includes(productId)) {
      throw new BadRequestException('Los componentes del combo deben ser únicos, sin incluir al propio combo.');
    }
    const canonical = dto.components.map((entry) => ({
      productId: entry.productId,
      quantity: new Prisma.Decimal(entry.quantity),
    }));
    if (canonical.some((entry) =>
      !entry.quantity.isFinite() || !entry.quantity.greaterThan(0) || entry.quantity.decimalPlaces() > 3
    )) throw new BadRequestException('Las cantidades deben ser positivas y tener máximo 3 decimales.');
    canonical.sort((a,b) => a.productId.localeCompare(b.productId));
    const signature = createHash('sha256').update(JSON.stringify(canonical.map((entry) => ({
      productId: entry.productId,
      quantity: entry.quantity.toString(),
    })))).digest('hex');

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe('SELECT id FROM products WHERE id = $1 FOR UPDATE', productId);
      const parent = await tx.product.findUnique({ where: { id: productId } });
      if (!parent || parent.kind !== ProductKind.PREPARED) {
        throw new BadRequestException('El combo debe ser un producto preparado existente.');
      }
      const children = await tx.product.findMany({
        where: { id: { in: ids } },
        select: { id: true, kind: true, isActive: true, trackStock: true },
      });
      if (children.length !== ids.length || children.some((child) =>
        !child.isActive || child.kind !== ProductKind.DIRECT_STOCK || !child.trackStock
      )) throw new BadRequestException('Los componentes deben existir y manejar stock directo activo; no se admiten combos anidados.');

      const latest = await tx.productBundleVersion.findFirst({
        where: { productId }, orderBy: { version: 'desc' },
      });
      if (latest?.isActive && latest.contentHash === signature) {
        return tx.productBundleVersion.findUniqueOrThrow({
          where: { id: latest.id }, include: { components: { include: { product: true } } },
        });
      }
      await tx.productBundleVersion.updateMany({ where: { productId, isActive: true }, data: { isActive: false } });
      // Once a product has a bundle, checkout must never silently omit it.
      await tx.product.update({ where: { id: productId }, data: { requiresBundle: true } });
      const version = await tx.productBundleVersion.create({
        data: {
          productId, version: (latest?.version ?? 0) + 1,
          isActive: true, createdById: actorId, contentHash: signature,
          components: { create: canonical },
        },
        include: { components: { include: { product: true } } },
      });
      await this.auditService.log({
        userId: actorId, action: 'BUNDLE_VERSION_CREATED', module: 'recipes',
        entity: 'product_bundle_version', entityId: version.id,
        newValues: { productId, version: version.version,
          components: canonical.map(({productId,quantity}) => ({productId,quantity:quantity.toString()})) },
      }, tx);
      return version;
    });
  }

  async findByProduct(productId: string) {
    return this.prisma.recipe.findUnique({
      where: { productId },
      include: {
        items: {
          include: {
            ingredient: {
              include: {
                unit: true,
              },
            },
          },
          orderBy: {
            createdAt: 'asc',
          },
        },
      },
    });
  }

  /** Only first-time creation: never replace an existing (including archived) recipe. */
  async create(productId: string, dto: UpsertRecipeDto, actorId: string) {
    return this.upsert(productId, dto, actorId, true);
  }

  async upsert(productId: string, dto: UpsertRecipeDto, actorId: string, createOnly = false) {
    const product = await this.prisma.product.findUnique({ where: { id: productId } });

    if (!product) {
      throw new BadRequestException('No se encontró el producto.');
    }

    if (product.kind !== ProductKind.PREPARED) {
      throw new BadRequestException('Solo los productos preparados pueden tener receta.');
    }

    const ingredientIds = dto.items.map((item) => item.ingredientId);
    if (new Set(ingredientIds).size !== ingredientIds.length) {
      throw new BadRequestException('La receta no puede tener insumos duplicados.');
    }

    const ingredientsCount = await this.prisma.ingredient.count({
      where: {
        id: {
          in: ingredientIds,
        },
      },
    });

    if (ingredientsCount !== ingredientIds.length) {
      throw new BadRequestException('No se encontraron uno o más insumos de la receta.');
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe('SELECT id FROM products WHERE id = $1 FOR UPDATE', productId);
      const existing = await tx.recipe.findUnique({ where: { productId } });
      // The product row lock serializes concurrent first-time creators and
      // editors. A second create MUST NOT overwrite the winning composition.
      if (createOnly && existing) {
        throw new ConflictException('Este producto ya tiene receta. Usa Editar receta; no se sobrescribió ningún insumo.');
      }

      if (existing) {
        await tx.recipeItem.deleteMany({ where: { recipeId: existing.id } });
      }

      const recipe = await tx.recipe.upsert({
        where: { productId },
        update: {
          isActive: true,
          name: dto.name ?? product.name,
          instructions: dto.instructions,
          yieldQuantity: dto.yieldQuantity != null ? toDecimal(dto.yieldQuantity) : undefined,
          items: {
            create: dto.items.map((item) => ({
              ingredientId: item.ingredientId,
              quantity: toDecimal(item.quantity),
              wastePercent: toDecimal(item.wastePercent ?? 0),
              notes: item.notes,
            })),
          },
        },
        create: {
          productId,
          name: dto.name ?? product.name,
          instructions: dto.instructions,
          yieldQuantity: toDecimal(dto.yieldQuantity ?? 1),
          items: {
            create: dto.items.map((item) => ({
              ingredientId: item.ingredientId,
              quantity: toDecimal(item.quantity),
              wastePercent: toDecimal(item.wastePercent ?? 0),
              notes: item.notes,
            })),
          },
        },
        include: {
          items: {
            include: {
              ingredient: true,
            },
          },
        },
      });

      await this.auditService.log({
        userId: actorId,
        action: createOnly ? 'CREATE' : 'UPSERT',
        module: 'recipes',
        entity: 'recipe',
        entityId: recipe.id,
        oldValues: existing ? { isActive: existing.isActive } : undefined,
        newValues: { ...dto, isActive: true },
      }, tx);
      return recipe;
    });
  }

  /**
   * Hard-delete is for unused development recipes only. Preserve the product,
   * and never discard recipe evidence when commercial lines reference it.
   * The product row lock serializes this decision with canonical checkout.
   */
  async removePermanently(productId: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe('SELECT id FROM products WHERE id = $1 FOR UPDATE', productId);
      const existing = await tx.recipe.findUnique({
        where: { productId },
        include: { items: true },
      });
      if (!existing) throw new NotFoundException('No se encontró la receta.');

      const product = await tx.product.findUnique({
        where: { id: productId },
        select: { _count: { select: { saleItems: true, orderItems: true } } },
      });
      if (!product) throw new NotFoundException('No se encontró el producto de la receta.');
      if (product._count.saleItems > 0 || product._count.orderItems > 0) {
        throw new BadRequestException(
          'La receta tiene ventas o comandas asociadas. No se puede eliminar definitivamente; archívala para conservar el historial.',
        );
      }

      // RecipeItem -> Recipe has ON DELETE CASCADE; Ingredient and Product survive.
      await tx.recipe.delete({ where: { id: existing.id } });
      await this.auditService.log({
        userId: actorId,
        action: 'DELETE',
        module: 'recipes',
        entity: 'recipe',
        entityId: existing.id,
        oldValues: {
          productId,
          name: existing.name,
          yieldQuantity: existing.yieldQuantity,
          isActive: existing.isActive,
          items: existing.items.map((item) => ({
            ingredientId: item.ingredientId,
            quantity: item.quantity,
            wastePercent: item.wastePercent,
          })),
        },
        newValues: { deleted: true },
      }, tx);
      return { success: true, productId, recipeId: existing.id };
    });
  }

  async archive(productId: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      // Same lock/order as checkout: retain items for stock consumption and historical reversals.
      await tx.$queryRawUnsafe('SELECT id FROM products WHERE id = $1 FOR UPDATE', productId);
      const existing = await tx.recipe.findUnique({ where: { productId } });
      if (!existing) throw new NotFoundException('No se encontró la receta.');
      if (!existing.isActive) return existing;

      const recipe = await tx.recipe.update({ where: { id: existing.id }, data: { isActive: false } });
      await this.auditService.log({
        userId: actorId,
        action: 'ARCHIVE',
        module: 'recipes',
        entity: 'recipe',
        entityId: existing.id,
        oldValues: { isActive: true },
        newValues: { isActive: false },
      }, tx);
      return recipe;
    });
  }
}
