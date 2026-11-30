import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InventoryMovementType, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { toDecimal } from '../../common/utils/decimal.util';
import { CreateIngredientDto } from './dto/create-ingredient.dto';
import { UpdateIngredientDto } from './dto/update-ingredient.dto';
import { UpsertPackageConversionDto } from './dto/upsert-package-conversion.dto';

// A67: not currently exploitable — `ingredients.read` (the permission gating findAll()/findOne()
// below) is only held by 'admin'/'inventory' per prisma/seed.ts, and both already hold
// 'products.update' too. This exists for defense-in-depth consistency with products.service.ts
// (A65), which explicitly treats ingredient `costPrice` as sensitive enough to strip when nested
// inside a product's recipe — so if `ingredients.read` is ever granted more broadly in the
// future, cost doesn't leak automatically. Same permission tier, reused rather than duplicated.
const COST_VISIBILITY_PERMISSION = 'products.update';

function canViewCost(viewerPermissions: string[] | undefined) {
  return (viewerPermissions ?? []).includes(COST_VISIBILITY_PERMISSION);
}

@Injectable()
export class IngredientsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async findPackageConversions(ingredientId: string) {
    const ingredient = await this.prisma.ingredient.findUnique({ where: { id: ingredientId }, select: { id: true } });
    if (!ingredient) throw new NotFoundException('No se encontró el insumo.');
    return this.prisma.ingredientPackageConversion.findMany({
      where: { ingredientId }, orderBy: { presentationCode: 'asc' },
    });
  }

  async upsertPackageConversion(ingredientId: string, presentationCode: string, dto: UpsertPackageConversionDto, actorId: string) {
    const code = presentationCode.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{2,40}$/.test(code)) {
      throw new BadRequestException('El código de presentación debe ser alfanumérico, guión o guión bajo.');
    }
    const unitsPerPackage = toDecimal(dto.unitsPerPackage);
    this.assertStockPrecision(unitsPerPackage);
    if (unitsPerPackage.lessThanOrEqualTo(0)) throw new BadRequestException('La equivalencia debe ser positiva.');
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe('SELECT id FROM ingredients WHERE id = $1 FOR UPDATE', ingredientId);
      const existingIngredient = await tx.ingredient.findUnique({ where: { id: ingredientId } });
      if (!existingIngredient) throw new NotFoundException('No se encontró el insumo.');
      const existing = await tx.ingredientPackageConversion.findUnique({
        where: { ingredientId_presentationCode: { ingredientId, presentationCode: code } },
      });
      const conversion = await tx.ingredientPackageConversion.upsert({
        where: { ingredientId_presentationCode: { ingredientId, presentationCode: code } },
        create: { ingredientId, presentationCode: code, unitsPerPackage, isVerified: dto.isVerified },
        update: { unitsPerPackage, isVerified: dto.isVerified },
      });
      await this.auditService.log({
        userId: actorId,
        action: existing ? 'UPDATE' : 'CREATE',
        module: 'ingredients',
        entity: 'ingredient_package_conversion',
        entityId: conversion.id,
        oldValues: existing ? { quantity: existing.unitsPerPackage.toString(), verified: existing.isVerified } : undefined,
        newValues: { ingredientId, presentationCode: code, quantity: unitsPerPackage.toString(), verified: dto.isVerified },
      }, tx);
      return conversion;
    });
  }

  async findAll(viewerPermissions?: string[]) {
    const ingredients = await this.prisma.ingredient.findMany({
      include: {
        unit: true,
      },
      orderBy: { name: 'asc' },
    });

    if (canViewCost(viewerPermissions)) {
      return ingredients;
    }

    return ingredients.map((ingredient) => this.stripCost(ingredient));
  }

  async findOne(id: string, viewerPermissions?: string[]) {
    const ingredient = await this.prisma.ingredient.findUnique({
      where: { id },
      include: {
        unit: true,
      },
    });

    if (!ingredient) {
      throw new NotFoundException('No se encontró el insumo.');
    }

    if (canViewCost(viewerPermissions)) {
      return ingredient;
    }

    return this.stripCost(ingredient);
  }

  async create(dto: CreateIngredientDto, actorId: string) {
    const openingStock = toDecimal(dto.currentStock ?? 0);
    this.assertStockPrecision(openingStock);
    this.assertStockThresholds(dto.stockMin != null ? toDecimal(dto.stockMin) : null, dto.stockMax != null ? toDecimal(dto.stockMax) : null);
    return this.prisma.$transaction(async (tx) => {
      const ingredient = await tx.ingredient.create({
        data: {
          code: dto.code,
          name: dto.name,
          unitId: dto.unitId,
          description: dto.description,
          costPrice: dto.costPrice != null ? toDecimal(dto.costPrice) : undefined,
          currentStock: openingStock,
          stockMin: dto.stockMin != null ? toDecimal(dto.stockMin) : undefined,
          stockMax: dto.stockMax != null ? toDecimal(dto.stockMax) : undefined,
          isActive: dto.isActive,
        },
        include: { unit: true },
      });
      if (openingStock.greaterThan(0)) {
        await tx.inventoryMovement.create({
          data: {
            ingredientId: ingredient.id,
            type: InventoryMovementType.INITIAL,
            quantity: openingStock,
            balanceAfter: openingStock,
            unitCost: ingredient.costPrice ?? undefined,
            referenceType: 'CATALOG_INITIAL_STOCK',
            performedById: actorId,
          },
        });
      }
      await this.auditService.log({
        userId: actorId,
        action: 'CREATE',
        module: 'ingredients',
        entity: 'ingredient',
        entityId: ingredient.id,
        newValues: dto,
      }, tx);
      return ingredient;
    });
  }

  async update(id: string, dto: UpdateIngredientDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe('SELECT id FROM ingredients WHERE id = $1 FOR UPDATE', id);
      const existing = await tx.ingredient.findUnique({ where: { id }, include: { unit: true } });
      if (!existing) throw new NotFoundException('No se encontró el insumo.');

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
      const stockMin = dto.stockMin != null ? toDecimal(dto.stockMin) : existing.stockMin;
      const stockMax = dto.stockMax != null ? toDecimal(dto.stockMax) : existing.stockMax;
      // Preserve unchanged legacy values, but reject newly introduced inverted bounds.
      if ((dto.stockMin != null && !stockMin?.eq(existing.stockMin ?? 0))
        || (dto.stockMax != null && !stockMax?.eq(existing.stockMax ?? 0))) {
        this.assertStockThresholds(stockMin, stockMax);
      }
      if (dto.unitId && dto.unitId !== existing.unitId) {
        const references = await tx.ingredient.findUnique({
          where: { id },
          select: {
            _count: { select: { recipeItems: true, purchaseItems: true, movements: true, stockCounts: true,
              packageConversions: true } },
          },
        });
        if (!existing.currentStock.isZero() || !references || Object.values(references._count).some((count) => count > 0)) {
          throw new BadRequestException('No se puede cambiar la unidad de un insumo con existencias, recetas o historial. Crea un SKU nuevo y usa movimientos auditados.');
        }
      }

      const ingredient = await tx.ingredient.update({
        where: { id },
        data: {
          code: dto.code,
          name: dto.name,
          unitId: dto.unitId,
          description: dto.description,
          costPrice: dto.costPrice != null ? toDecimal(dto.costPrice) : undefined,
          currentStock: nextStock,
          stockMin: dto.stockMin != null ? toDecimal(dto.stockMin) : undefined,
          stockMax: dto.stockMax != null ? toDecimal(dto.stockMax) : undefined,
          isActive: dto.isActive,
        },
        include: { unit: true },
      });
      const delta = nextStock.sub(existing.currentStock);
      if (!delta.isZero()) {
        await tx.inventoryMovement.create({
          data: {
            ingredientId: id,
            type: InventoryMovementType.ADJUSTMENT,
            quantity: delta,
            balanceAfter: nextStock,
            unitCost: ingredient.costPrice ?? undefined,
            referenceType: 'CATALOG_STOCK_EDIT',
            notes: 'Ajuste por edición de insumos; diferencia entre saldo anterior y nuevo.',
            performedById: actorId,
          },
        });
      }
      await this.auditService.log({
        userId: actorId,
        action: 'UPDATE',
        module: 'ingredients',
        entity: 'ingredient',
        entityId: id,
        oldValues: existing,
        newValues: dto,
      }, tx);
      return ingredient;
    });
  }

  private assertStockThresholds(min?: Prisma.Decimal | null, max?: Prisma.Decimal | null) {
    if (min && max?.gt(0) && min.gt(max)) {
      throw new BadRequestException('El stock mínimo no puede superar el stock máximo.');
    }
  }

  private assertStockPrecision(value: Prisma.Decimal) {
    if (!value.isFinite() || value.isNegative() || value.decimalPlaces() > 3 || value.greaterThan('9999999.999')) {
      throw new BadRequestException('El stock debe ser no negativo, máximo 3 decimales y estar dentro de la precisión de inventario.');
    }
  }

  async remove(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe('SELECT id FROM ingredients WHERE id = $1 FOR UPDATE', id);
      const existing = await tx.ingredient.findUnique({
        where: { id },
        include: { unit: true },
      });
      if (!existing) throw new NotFoundException('No se encontró el insumo.');

      const usage = await tx.ingredient.findUnique({
        where: { id },
        select: {
          _count: { select: {
            purchaseItems: true, recipeItems: true, movements: true, stockCounts: true,
            packageConversions: true,
          } },
        },
      });
      if (!existing.currentStock.isZero() || !usage || Object.values(usage._count).some((count) => count > 0)) {
        throw new BadRequestException('Este insumo tiene recetas o historial operativo y no se puede eliminar. Desactívalo en su lugar.');
      }
      await tx.ingredient.delete({ where: { id } });
      await this.auditService.log({
        userId: actorId,
        action: 'DELETE',
        module: 'ingredients',
        entity: 'ingredient',
        entityId: id,
        oldValues: existing,
      }, tx);
      return { success: true, id };
    });
  }

  private stripCost<T extends { costPrice: unknown }>(ingredient: T): Omit<T, 'costPrice'> {
    const { costPrice: _costPrice, ...rest } = ingredient;
    return rest;
  }
}
