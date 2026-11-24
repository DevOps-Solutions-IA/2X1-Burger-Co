import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CashMovementType, CashSessionStatus, InventoryMovementType, Prisma, ProductKind } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { toDecimal } from '../../common/utils/decimal.util';
import { requireOpenCashSession } from '../../common/utils/cash-session-lock.util';
import { CreatePurchaseDto } from './dto/create-purchase.dto';

@Injectable()
export class PurchasesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  // A69/A70 (CRITICAL, blind red-team finding): `createdBy: true` used to fetch and serialize the
  // FULL `User` row — including `passwordHash`/`accessCodeHash`/`sessionVersion` — into the JSON
  // response of `GET /purchases`, reachable by the `inventory` role (which does NOT hold
  // `products.update`, so this cross-role leak could expose an admin's password hash to an
  // inventory-only account). Shaped to the same `{ id, fullName, email }` tier used elsewhere in
  // this codebase for staff (email/password) creators — a purchase is only ever recorded by
  // admin/inventory/cashier/supervisor, never a PIN-login waiter/delivery user, so `accessName`
  // (unlike orders.service.ts's `orderInclude.createdBy`) is not relevant here. Unlike
  // sales/orders, `costPrice` on `items[].product`/`items[].ingredient` is intentionally left
  // untouched: a purchase order inherently deals with cost (that's the entire point of the
  // domain), so there is no equivalent finding to fix for that field in this file.
  findAll() {
    return this.prisma.purchase.findMany({
      include: {
        supplier: true,
        paymentMethod: true,
        cashSession: true,
        createdBy: {
          select: {
            id: true,
            fullName: true,
            email: true,
          },
        },
        items: {
          include: {
            ingredient: true,
            product: true,
          },
        },
      },
      orderBy: {
        purchasedAt: 'desc',
      },
    });
  }

  async findOne(id: string) {
    const purchase = await this.prisma.purchase.findUnique({
      where: { id },
      include: {
        supplier: true,
        paymentMethod: true,
        cashSession: true,
        createdBy: {
          select: {
            id: true,
            fullName: true,
            email: true,
          },
        },
        items: {
          include: {
            ingredient: true,
            product: true,
          },
        },
      },
    });

    if (!purchase) {
      throw new NotFoundException('No se encontró la compra.');
    }

    return purchase;
  }

  async create(dto: CreatePurchaseDto, actorId: string) {
    const number = `PUR-${Date.now()}-${randomUUID().slice(0, 8)}`;
    // Reserve the final purchase ID before writing its stock movements.
    const purchaseId = randomUUID();
    const purchasedAt = dto.purchasedAt ? new Date(dto.purchasedAt) : new Date();
    const tempProviderName = dto.tempProviderName?.trim();
    if (Boolean(dto.supplierId) === Boolean(tempProviderName)) {
      throw new BadRequestException('Selecciona un proveedor o ingresa uno no registrado, pero no ambos.');
    }
    if (tempProviderName && (tempProviderName.length < 2 || tempProviderName.length > 120)) {
      throw new BadRequestException('El nombre del proveedor no registrado debe tener de 2 a 120 caracteres.');
    }

    const [paymentMethod, currentSession] = await Promise.all([
      dto.paymentMethodId
        ? this.prisma.paymentMethod.findUnique({
            where: { id: dto.paymentMethodId },
          })
        : Promise.resolve(null),
      this.prisma.cashSession.findFirst({
        where: { status: CashSessionStatus.OPEN },
        orderBy: { openedAt: 'desc' },
      }),
    ]);

    if (dto.paymentMethodId && (!paymentMethod || !paymentMethod.isActive)) {
      throw new BadRequestException('El método de pago de la compra no existe o está inactivo.');
    }

    const purchase = await this.prisma.$transaction(async (tx) => {
      if (currentSession) await requireOpenCashSession(tx, currentSession.id);
      // A one-off supplier is an INACTIVE historical record: never appears in the
      // active supplier dropdown, while the purchase keeps an immutable FK.
      // Created inside this transaction so any invalid line rolls it back.
      const supplier = tempProviderName
        ? await tx.supplier.create({
            data: {
              name: tempProviderName,
              isActive: false,
              notes: 'Proveedor puntual creado para una única compra; se conserva como referencia histórica.',
            },
          })
        : await tx.supplier.findUnique({ where: { id: dto.supplierId! } });
      if (!supplier || (!tempProviderName && !supplier.isActive)) {
        throw new BadRequestException('El proveedor no existe o está inactivo.');
      }
      const lineItems: Prisma.PurchaseItemUncheckedCreateWithoutPurchaseInput[] = [];
      // Sequential inside transaction: duplicate lines on one SKU cannot race each other.
      for (const item of dto.items) {
          if ((item.ingredientId && item.productId) || (!item.ingredientId && !item.productId)) {
            throw new BadRequestException(
              'Cada línea de compra debe apuntar exactamente a un insumo o a un producto.',
            );
          }

          const quantity = toDecimal(item.quantity);
          const unitCost = toDecimal(item.unitCost);
          if (!quantity.isFinite() || !quantity.greaterThan(0) || quantity.decimalPlaces() > 3) {
            throw new BadRequestException('La cantidad de compra debe ser positiva y usar máximo tres decimales.');
          }
          if (item.presentationCode && !item.ingredientId) {
            throw new BadRequestException('Las presentaciones por paquete solo aplican a insumos configurados.');
          }
          const totalCost = quantity.mul(unitCost);

          if (item.ingredientId) {
            // BLOQUEO CONCURRENCIA: Bloquear insumo antes de leer/actualizar stock
            await tx.$queryRawUnsafe(`SELECT id FROM ingredients WHERE id = $1 FOR UPDATE`, item.ingredientId);

            const ingredient = await tx.ingredient.findUnique({
              where: { id: item.ingredientId },
            });

            if (!ingredient || !ingredient.isActive) {
              throw new BadRequestException('El insumo no existe o está inactivo; reactívalo antes de comprar.');
            }

            const presentationCode = item.presentationCode?.trim().toUpperCase() || null;
            const conversion = presentationCode ? await tx.ingredientPackageConversion.findUnique({
              where: { ingredientId_presentationCode: { ingredientId: item.ingredientId, presentationCode } },
            }) : null;
            if (presentationCode && (!conversion || !conversion.isVerified)) {
              throw new BadRequestException('La presentación de compra no existe o no tiene equivalencia verificada.');
            }
            const stockQuantity = quantity.mul(conversion?.unitsPerPackage ?? 1);
            if (!stockQuantity.isFinite() || stockQuantity.decimalPlaces() > 3 ||
                stockQuantity.greaterThan('9999999.999')) {
              throw new BadRequestException('La cantidad convertida excede la precisión del inventario.');
            }
            const stockUnitCost = conversion
              ? unitCost.div(conversion.unitsPerPackage).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
              : unitCost;
            const nextStock = ingredient.currentStock.add(stockQuantity);
            if (nextStock.greaterThan('9999999.999')) {
              throw new BadRequestException('La compra excedería la capacidad de stock del insumo.');
            }
            await tx.ingredient.update({
              where: { id: item.ingredientId },
              data: {
                currentStock: nextStock,
                costPrice: stockUnitCost,
              },
            });

            await tx.inventoryMovement.create({
              data: {
                ingredientId: item.ingredientId,
                type: InventoryMovementType.PURCHASE,
                quantity: stockQuantity,
                unitCost: stockUnitCost,
                balanceAfter: nextStock,
                referenceType: 'purchase',
                referenceId: purchaseId,
                notes: dto.notes,
                performedById: actorId,
                occurredAt: purchasedAt,
              },
            });

            lineItems.push({
              ingredientId: item.ingredientId,
              quantity,
              stockQuantity,
              presentationCode,
              unitCost,
              totalCost,
              expirationAt: item.expirationAt ? new Date(item.expirationAt) : undefined,
              lotNumber: item.lotNumber,
            });
            continue;
          }

          // BLOQUEO CONCURRENCIA: Bloquear producto antes de leer/actualizar stock
          await tx.$queryRawUnsafe(`SELECT id FROM products WHERE id = $1 FOR UPDATE`, item.productId);

          const product = await tx.product.findUnique({
            where: { id: item.productId },
          });

          if (!product || !product.isActive ||
              product.kind !== ProductKind.DIRECT_STOCK || !product.trackStock) {
            throw new BadRequestException(
              'Solo puedes comprar productos activos con inventario directo. Para combos y preparados compra sus insumos.',
            );
          }

          const nextStock = product.currentStock.add(quantity);
          if (nextStock.greaterThan('9999999.999')) {
            throw new BadRequestException('La compra excedería la capacidad de stock del producto.');
          }
          await tx.product.update({
            where: { id: item.productId },
            data: {
              currentStock: nextStock,
              costPrice: unitCost,
            },
          });

          await tx.inventoryMovement.create({
            data: {
              productId: item.productId,
              type: InventoryMovementType.PURCHASE,
              quantity,
              unitCost,
              balanceAfter: nextStock,
              referenceType: 'purchase',
              referenceId: purchaseId,
              notes: dto.notes,
              performedById: actorId,
              occurredAt: purchasedAt,
            },
          });

          lineItems.push({
            productId: item.productId,
            quantity,
            stockQuantity: quantity,
            unitCost,
            totalCost,
            expirationAt: item.expirationAt ? new Date(item.expirationAt) : undefined,
            lotNumber: item.lotNumber,
          });
      }

      const subtotal = lineItems.reduce(
        (acc, item) => acc.add(item.totalCost.toString()),
        new Prisma.Decimal(0),
      );

      const createdPurchase = await tx.purchase.create({
        data: {
          id: purchaseId,
          number,
          supplierId: supplier.id,
          paymentMethodId: dto.paymentMethodId,
          cashSessionId: currentSession?.id,
          invoiceNumber: dto.invoiceNumber,
          notes: dto.notes,
          purchasedAt,
          receivedAt: purchasedAt,
          createdById: actorId,
          subtotal,
          total: subtotal,
          items: {
            create: lineItems,
          },
        },
        include: {
          supplier: true,
          paymentMethod: true,
          cashSession: true,
          items: {
            include: {
              ingredient: true,
              product: true,
            },
          },
        },
      });

      if (currentSession && dto.paymentMethodId) {
        await tx.cashMovement.create({
          data: {
            cashSessionId: currentSession.id,
            type: CashMovementType.EXPENSE,
            amount: subtotal,
            description: `Compra ${createdPurchase.number}`,
            paymentMethodId: dto.paymentMethodId,
            referenceType: 'purchase',
            referenceId: createdPurchase.id,
            classification: 'Compra de inventario',
            createdById: actorId,
          },
        });
      }

      await this.auditService.log({
        userId: actorId,
        action: 'CREATE',
        module: 'purchases',
        entity: 'purchase',
        entityId: createdPurchase.id,
        before: { total: 0, received: false },
        after: {
          total: createdPurchase.total,
          received: true,
          itemCount: createdPurchase.items.length,
          oneOffSupplier: Boolean(tempProviderName),
        },
      }, tx);

      return createdPurchase;
    });

    return purchase;
  }
}
