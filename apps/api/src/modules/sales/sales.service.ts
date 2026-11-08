import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import QRCode from 'qrcode';
import {
  CashMovementType,
  CashSessionStatus,
  DiningTableStatus,
  InventoryMovementType,
  OrderTicketType,
  ProductKind,
  Prisma,
  SaleChannel,
  SaleStatus,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { toDecimal, toNumber } from '../../common/utils/decimal.util';
import { requireOpenCashSession } from '../../common/utils/cash-session-lock.util';
import { formatReceiptNumber } from '../../common/utils/receipt-number.util';
import { ConvertSaleToOrderDto } from './dto/convert-sale-to-order.dto';
import { CreateSaleDto } from './dto/create-sale.dto';
import { ReopenConvertedSaleDto } from './dto/reopen-converted-sale.dto';
import { assertMoney, calculateOrderTotal } from '../orders/order-total-adjustment';
import { renderSaleReceiptPdf } from '../orders/delivery-receipt.renderer';
import { resolveReceiptBusinessProfile } from '../orders/receipt-business-profile';
import { getSaleReceiptFinancials } from './sale-receipt.financials';
import { resolveReceiptOperator } from '../orders/receipt-operator';
import { assertRecoveryFinancialEvidence, assertRecoverySaleCycle, recoveryFinancialEvidenceSelect, requireRecoveryReason } from '../orders/order-recovery.policy';
import { captureKitchenServedSnapshot, pendingKitchenPreparation } from '../orders/kitchen-preparation-progress';
import { resolveThermalPrinterSettings } from '../settings/thermal-printer-settings';

// A69: same privilege tier that products.service.ts's COST_VISIBILITY_PERMISSION (A65) and
// reports.service.ts's identically-named gate (A67) already use — cost/margin data is the same
// underlying sensitive resource no matter which module surfaces it, so this reuses the permission
// rather than inventing a parallel one. `sales.read` (held by cashier/supervisor) must stay
// reachable for the receipt/history UI, but `items[].product.costPrice` is stripped unless the
// caller also holds `products.update` (admin/inventory).
const COST_VISIBILITY_PERMISSION = 'products.update';

function canViewCost(viewerPermissions: string[] | undefined) {
  return (viewerPermissions ?? []).includes(COST_VISIBILITY_PERMISSION);
}

@Injectable()
export class SalesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  // A69/A70 (CRITICAL, blind red-team finding): `createdBy: true` used to fetch and serialize the
  // FULL `User` row — including `passwordHash`/`accessCodeHash`/`sessionVersion` — into the JSON
  // response of `GET /sales`, reachable by any `cashier`. Shaped to the same
  // `{ id, fullName, email }` tier the codebase already uses for staff (email/password) creators
  // elsewhere (see `CashRegisterService.history()`'s `openedBy`/`closedBy`/`reopenedBy` `select`,
  // and `InventoryService.findMovements()`'s `performedBy` `select`) — `accessName` is the
  // PIN-login field for waiter/delivery, not relevant to who can create a sale (admin/cashier/
  // supervisor). The frontend (`apps/web`) never reads anything off `sale.createdBy` besides
  // `.fullName`, so this is not a breaking shape change.
  async findAll(viewerPermissions?: string[]) {
    const sales = await this.prisma.sale.findMany({
      include: {
        orderTicket: {
          include: {
            table: true,
          },
        },
        items: {
          include: {
            product: true,
          },
        },
        payments: {
          include: {
            paymentMethod: true,
          },
        },
        conversion: {
          include: {
            orderTicket: true,
          },
        },
        createdBy: {
          select: {
            id: true,
            fullName: true,
            email: true,
          },
        },
      },
      orderBy: { soldAt: 'desc' },
    });

    if (canViewCost(viewerPermissions)) {
      return sales;
    }

    return sales.map((sale) => this.stripSaleCost(sale));
  }

  async findOne(id: string, viewerPermissions?: string[]) {
    const sale = await this.prisma.sale.findUnique({
      where: { id },
      include: {
        orderTicket: {
          include: {
            table: true,
          },
        },
        items: {
          include: {
            product: true,
          },
        },
        payments: {
          include: {
            paymentMethod: true,
          },
        },
        conversion: {
          include: {
            orderTicket: true,
          },
        },
      },
    });

    if (!sale) {
      throw new NotFoundException('No se encontró la venta.');
    }

    return canViewCost(viewerPermissions) ? sale : this.stripSaleCost(sale);
  }

  // A69: mirror products.service.ts's stripProductCost() — strip the raw `costPrice` scalar from
  // every nested `items[].product` so a cashier viewing a receipt/sale list cannot read supplier
  // cost. `findOne()` never fetched `createdBy` in the first place (no credential exposure there),
  // so this helper only needs to handle the cost leak.
  private stripSaleCost<T extends { items: Array<{ product: { costPrice: unknown } }> }>(sale: T) {
    return {
      ...sale,
      items: sale.items.map((item) => {
        const { costPrice: _costPrice, ...productRest } = item.product;
        return { ...item, product: productRest };
      }),
    };
  }

  // A73/A74: public wrapper around canViewCost()/stripSaleCost() so callers OUTSIDE this module —
  // specifically OrdersService.checkout(), which embeds a raw `Sale` (created via
  // `createInTransaction()` below) directly inside its own HTTP response — can reuse the exact
  // same cost-visibility gate this module already enforces on findAll()/findOne()/create(),
  // instead of duplicating (and risking drifting from) the stripping logic in orders.service.ts.
  stripSaleCostForViewer<T extends { items: Array<{ product: { costPrice: unknown } }> }>(
    sale: T,
    viewerPermissions: string[] | undefined,
  ) {
    return canViewCost(viewerPermissions) ? sale : this.stripSaleCost(sale);
  }

  async convertToOrder(id: string, dto: ConvertSaleToOrderDto, actorId: string, viewerPermissions?: string[]) {
    const reason = requireRecoveryReason(dto.reason);
    const type = dto.type as OrderTicketType;

    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM sales WHERE id = ${id} FOR UPDATE`;
      const sale = await tx.sale.findUnique({
        where: { id },
        include: {
          conversion: true,
          cashSession: true,
          items: {
            include: {
              product: {
                include: {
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
              },
            },
          },
          payments: {
            include: {
              paymentMethod: true,
            },
          },
        },
      });

      if (!sale) {
        throw new NotFoundException('No se encontró la venta.');
      }

      if (sale.status !== SaleStatus.PAID) {
        throw new BadRequestException('Solo una venta pagada activa se puede pasar a comanda.');
      }

      if (sale.orderTicketId || sale.conversion) {
        throw new ConflictException('Esta venta ya está asociada o convertida a una comanda.');
      }

      if (!sale.cashSession || sale.cashSession.status !== CashSessionStatus.OPEN) {
        throw new BadRequestException('Solo puedes convertir ventas de una caja que sigue abierta.');
      }
      await requireOpenCashSession(tx, sale.cashSessionId!);

      const table = await this.resolveTableForConvertedOrder(tx, dto.tableId, type);
      const orderItems = sale.items.map((item) => ({
        productId: item.productId,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        totalPrice: item.totalPrice,
        notes: item.notes ?? undefined,
      }));

      if (!orderItems.length) {
        throw new BadRequestException('La venta no tiene productos para pasar a comanda.');
      }

      await this.restoreSaleStockForConversion(tx, sale.items, actorId, id);

      await tx.sale.update({
        where: { id },
        data: {
          status: SaleStatus.CANCELLED,
          notes: [sale.notes, `Convertida a comanda: ${reason}`].filter(Boolean).join('\n'),
        },
      });

      await Promise.all(
        sale.payments.map((payment) =>
          tx.cashMovement.create({
            data: {
              cashSessionId: sale.cashSessionId!,
              type: CashMovementType.ADJUSTMENT,
              amount: toDecimal(payment.amount).neg(),
              paymentMethodId: payment.paymentMethodId,
              description: `Reversa por conversión de ${formatReceiptNumber(sale.number)} a comanda`,
              referenceType: 'sale_conversion',
              referenceId: sale.id,
              classification: 'Conversión venta a comanda',
              createdById: actorId,
            },
          }),
        ),
      );

      const order = await tx.orderTicket.create({
        data: {
          kitchenServedSnapshot: captureKitchenServedSnapshot([]),
          number: await this.generateOrderNumber(tx, type),
          type,
          status: 'OPEN',
          tableId: table?.id,
          customerName: dto.customerName?.trim() || sale.customerName || null,
          customerPhone: dto.customerPhone?.trim() || null,
          deliveryReference: dto.deliveryReference?.trim() || sale.deliveryReference || null,
          notes: [dto.notes?.trim(), `Origen: ${formatReceiptNumber(sale.number)}`].filter(Boolean).join('\n') || sale.notes,
          subtotal: sale.total,
          ...this.adjustmentForReopenedSale(sale),
          deliveryFee: sale.deliveryFee,
          cashSessionId: sale.cashSessionId!,
          createdById: actorId,
          items: {
            create: orderItems,
          },
        },
        include: {
          table: true,
          items: {
            include: {
              product: {
                include: {
                  category: true,
                },
              },
            },
          },
        },
      });

      if (table) {
        await tx.diningTable.update({
          where: { id: table.id },
          data: { status: DiningTableStatus.OCCUPIED },
        });
      }

      const conversion = await tx.saleConversion.create({
        data: {
          saleId: sale.id,
          orderTicketId: order.id,
          reason,
          convertedById: actorId,
        },
      });

      await this.auditService.log(
        {
          userId: actorId,
          action: 'CONVERT_TO_ORDER',
          module: 'sales',
          entity: 'sale',
          entityId: id,
          oldValues: {
            status: sale.status,
            total: sale.total,
            cashSessionId: sale.cashSessionId,
          },
          newValues: {
            orderTicketId: order.id,
            orderNumber: order.number,
            reason,
          },
        },
        tx,
      );

      return { sale, order, conversion };
    });

    // A73/A74 (CRITICAL — exhaustive sweep finding, same class as the audited create()/
    // OrdersService.create()/update() leak): POST /sales/:id/convert-to-order returned the newly
    // created `OrderTicket` with a raw, unshaped `include: { product: { include: { category: true
    // } } }` — including `items[].product.costPrice` — to any caller holding the route's
    // `@Roles('admin', 'cashier', 'supervisor')`, none of whom besides admin hold
    // `products.update`. Reuses `stripSaleCost()`'s generic `{ items: [{ product: { costPrice }
    // }] }` shape gate (the check is structural, not sale-specific) exactly like every other cost
    // gate in this codebase — same permission tier as findAll()/findOne()/create() (A69/A73).
    return {
      success: true,
      saleId: id,
      orderTicket: canViewCost(viewerPermissions) ? result.order : this.stripSaleCost(result.order),
      conversionId: result.conversion.id,
    };
  }

  async create(dto: CreateSaleDto, actorId: string, actorRole?: string, viewerPermissions?: string[]) {
    const session = await this.getOpenCashSession();
    const sale = await this.prisma.$transaction(async (tx) => {
      const created = await this.createInTransaction(tx, dto, actorId, session.id, { actorRole });
      await this.auditService.log({
        userId: actorId,
        action: 'CREATE',
        module: 'sales',
        entity: 'sale',
        entityId: created.id,
        before: { status: null, total: 0 },
        after: { status: created.status, total: created.total, cashSessionId: created.cashSessionId },
      }, tx);
      return created;
    });

    // A73 (CRITICAL, blind red-team finding, live PoC-confirmed): POST /sales returned the raw
    // `createInTransaction()` sale — including `items[].product.costPrice` via its unshaped
    // `include: { product: true }` — to any caller holding the route's `@Roles('admin', 'cashier',
    // 'supervisor')`, none of whom besides admin hold `products.update`. Same gate as
    // findAll()/findOne() (A69).
    return this.stripSaleCostForViewer(sale, viewerPermissions);
  }

  async generateReceiptPdf(id: string) {
    const sale = await this.prisma.sale.findUnique({
      where: { id },
      include: {
        orderTicket: {
          include: {
            table: true,
            assignedWaiter: { select: { fullName: true } },
            createdBy: { select: { fullName: true } },
          },
        },
        createdBy: { select: { fullName: true } },
        items: {
          include: {
            product: true,
          },
        },
        payments: {
          include: {
            paymentMethod: true,
          },
        },
      },
    });

    if (!sale) {
      throw new NotFoundException('No se encontró la venta.');
    }

    const settings = await this.prisma.setting.findMany({
      where: {
        key: {
          in: ['business.profile', 'pos.defaults', 'printing.thermal'],
        },
      },
    });

    const settingsMap = new Map(settings.map((item) => [item.key, item.value as Record<string, unknown>]));
    const businessProfile = settingsMap.get('business.profile') ?? {};
    const posDefaults = settingsMap.get('pos.defaults') ?? {};

    const profile = resolveReceiptBusinessProfile(businessProfile);
    const footer = typeof posDefaults.receiptFooter === 'string' ? posDefaults.receiptFooter.trim() : '';
    const whatsappUrl = this.buildWhatsAppUrl(profile.phone);
    const qrBuffer = whatsappUrl ? await QRCode.toBuffer(whatsappUrl, {
      margin: 1, width: 180, color: { dark: '#000000', light: '#ffffff' },
    }) : null;
    const financials = getSaleReceiptFinancials(sale);
    return renderSaleReceiptPdf({
      paperWidthMm: resolveThermalPrinterSettings(settingsMap.get('printing.thermal')).paperWidthMm,
      businessName: profile.name, businessAddress: profile.address, businessPhone: profile.phone,
      businessTaxId: profile.taxId, businessEmail: profile.email,
      receiptFooter: footer || 'Gracias por tu compra', qrBuffer,
      documentNumber: formatReceiptNumber(sale.number), generatedAt: sale.soldAt,
      operator: resolveReceiptOperator(sale.orderTicket, sale.createdBy),
      channelLabel: this.getSaleChannelLabel(sale.channel), saleStatus: sale.status,
      referenceLabel: sale.tableLabel ?? (sale.channel === SaleChannel.DOMICILIO ? null : sale.deliveryReference),
      customerName: sale.customerName, customerPhone: sale.customerPhone,
      deliveryReference: sale.channel === SaleChannel.DOMICILIO ? sale.deliveryReference : null,
      notes: sale.notes,
      items: sale.items.map(item => ({
        name: item.product.name, quantity: Number(item.quantity), unitPrice: Number(item.unitPrice),
        totalPrice: Number(item.totalPrice), notes: item.notes,
      })),
      ...financials,
      itemsSubtotal: financials.productsSubtotal,
      payments: sale.payments.map(payment => ({
        name: payment.paymentMethod.name, amount: Number(payment.amount),
        receivedAmount: payment.receivedAmount == null ? null : Number(payment.receivedAmount),
        changeAmount: payment.changeAmount == null ? null : Number(payment.changeAmount),
      })),
    });
  }

  async createInTransaction(
    tx: Prisma.TransactionClient,
    dto: CreateSaleDto,
    actorId: string,
    cashSessionId: string,
    options?: {
      orderTicketId?: string;
      paymentIntentId?: string;
      actorRole?: string;
      orderAdjustment?: { manualCharge: Prisma.Decimal; discount: Prisma.Decimal };
      orderItemTotals?: Prisma.Decimal[];
    },
  ) {
    await requireOpenCashSession(tx, cashSessionId);
    if (options?.orderItemTotals && (!options.orderTicketId || options.orderItemTotals.length !== dto.items.length)) {
      throw new ConflictException('El snapshot de productos no coincide con la comanda.');
    }
    const paymentMethodIds = [...new Set(dto.payments.map((payment) => payment.paymentMethodId))];
    const paymentMethods = await tx.paymentMethod.findMany({
      where: {
        id: {
          in: paymentMethodIds,
        },
      },
    });

    if (paymentMethods.length !== paymentMethodIds.length) {
      throw new BadRequestException('Uno de los métodos de pago no existe.');
    }

    const paymentMethodMap = new Map(paymentMethods.map((paymentMethod) => [paymentMethod.id, paymentMethod]));
    const normalizedPayments = dto.payments.map((payment) => {
      const paymentMethod = paymentMethodMap.get(payment.paymentMethodId);
      if (!paymentMethod) {
        throw new BadRequestException('Uno de los métodos de pago no existe.');
      }

      const appliedAmount = toDecimal(payment.amount);
      const rawReceivedAmount =
        payment.receivedAmount != null ? toDecimal(payment.receivedAmount) : null;
      const rawChangeAmount =
        payment.changeAmount != null ? toDecimal(payment.changeAmount) : null;
      assertMoney(appliedAmount);
      if (!appliedAmount.greaterThan(0)) throw new BadRequestException('El pago debe ser mayor a cero.');
      if (rawReceivedAmount != null) assertMoney(rawReceivedAmount);
      if (rawChangeAmount != null) assertMoney(rawChangeAmount);

      if (paymentMethod.code !== 'cash') {
        if (rawReceivedAmount != null || rawChangeAmount != null) {
          throw new BadRequestException(
            `Solo los pagos en efectivo permiten registrar efectivo recibido y cambio.`,
          );
        }

        return {
          paymentMethodId: payment.paymentMethodId,
          amount: appliedAmount,
          receivedAmount: null,
          changeAmount: null,
        };
      }

      const receivedAmount = rawReceivedAmount ?? appliedAmount;
      if (receivedAmount.lessThan(appliedAmount)) {
        throw new BadRequestException('El efectivo recibido no puede ser menor al monto aplicado.');
      }

      const expectedChange = receivedAmount.sub(appliedAmount);
      if (rawChangeAmount != null && !rawChangeAmount.equals(expectedChange)) {
        throw new BadRequestException('El cambio debe coincidir con el efectivo recibido menos el total aplicado.');
      }

      return {
        paymentMethodId: payment.paymentMethodId,
        amount: appliedAmount,
        receivedAmount,
        changeAmount: rawChangeAmount ?? expectedChange,
      };
    });

    const paymentTotal = normalizedPayments.reduce((acc, payment) => acc.add(payment.amount), new Prisma.Decimal(0));
    const saleNumber = `SAL-${Date.now()}`;
    const itemsData: Array<{
      productId: string;
      quantity: Prisma.Decimal;
      unitPrice: Prisma.Decimal;
      totalPrice: Prisma.Decimal;
      estimatedCost: Prisma.Decimal;
      notes?: string;
    }> = [];

    let itemsSubtotal = new Prisma.Decimal(0);
    const priceOverrides: Array<{
      productId: string;
      productName: string;
      catalogUnitPrice: number;
      overriddenUnitPrice: number;
    }> = [];

    for (const [itemIndex, item] of dto.items.entries()) {
      // BLOQUEO CONCURRENCIA: Bloquear fila del producto antes de leer
      await tx.$queryRawUnsafe(`SELECT id FROM products WHERE id = $1 FOR UPDATE`, item.productId);

      const product = await tx.product.findUnique({
        where: { id: item.productId },
        include: {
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

      if (!product || !product.isActive) {
        throw new BadRequestException('Uno de los productos no está disponible.');
      }

      const quantity = toDecimal(item.quantity);
      const catalogUnitPrice = toDecimal(product.salePrice);
      const unitPrice = item.unitPrice != null ? toDecimal(item.unitPrice) : catalogUnitPrice;
      assertMoney(unitPrice);
      if (!quantity.isFinite() || !quantity.greaterThan(0) || quantity.decimalPlaces() > 3) {
        throw new BadRequestException('La cantidad debe ser positiva y tener como máximo tres decimales.');
      }
      // Checkout carries the locked bill's persisted line snapshots, never reconstructed prices.
      const totalPrice = options?.orderItemTotals?.[itemIndex]
        ?? quantity.mul(unitPrice).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
      let estimatedCost = new Prisma.Decimal(0);

      // SOFIA Round 5 / A58 CLOSURE (MEDIUM, A56 blind red-team finding) — mirrors the
      // ORDER_ITEM_PRICE_OVERRIDDEN audit pattern already enforced on the sibling `/orders` path
      // (`OrdersService.buildOrderItems`/`auditItemPriceOverrides`, orders.service.ts). Every role
      // reachable on `POST /sales` (admin/cashier/supervisor) is already authorized to override an
      // item's price, so this does NOT gate or block the override — it only ensures it is never
      // silent. Collected here and written to AuditLog once the sale row exists (see
      // `auditSaleItemPriceOverrides` below), inside the same transaction.
      if (item.unitPrice != null && !unitPrice.equals(catalogUnitPrice)) {
        priceOverrides.push({
          productId: product.id,
          productName: product.name,
          catalogUnitPrice: toNumber(catalogUnitPrice),
          overriddenUnitPrice: toNumber(unitPrice),
        });
      }

      if (product.kind === ProductKind.DIRECT_STOCK) {
        if (!product.trackStock) {
          throw new BadRequestException(`El producto ${product.name} está mal configurado: el stock directo está deshabilitado.`);
        }

        // BLOQUEO CONCURRENCIA: Re-bloquear fila del producto antes de validar stock actualizado
        await tx.$queryRawUnsafe(`SELECT id FROM products WHERE id = $1 FOR UPDATE`, product.id);
        const refreshedProduct = await tx.product.findUnique({ where: { id: product.id } });
        if (!refreshedProduct) {
          throw new BadRequestException(`El producto ${product.name} ya no está disponible.`);
        }

        if (refreshedProduct.currentStock.lessThan(quantity)) {
          throw new BadRequestException(`Stock insuficiente para ${product.name}.`);
        }

        const nextStock = refreshedProduct.currentStock.sub(quantity);
        await tx.product.update({
          where: { id: product.id },
          data: { currentStock: nextStock },
        });

        await tx.inventoryMovement.create({
          data: {
            productId: product.id,
            type: InventoryMovementType.SALE,
            quantity: quantity.neg(),
            unitCost: refreshedProduct.costPrice ?? undefined,
            balanceAfter: nextStock,
            performedById: actorId,
            referenceType: 'sale',
          },
        });

        estimatedCost = (refreshedProduct.costPrice ?? new Prisma.Decimal(0)).mul(quantity);
      } else {
        const recipe = product.recipes[0];
        if (!recipe || recipe.items.length === 0) {
          throw new BadRequestException(`El producto preparado ${product.name} no tiene una receta activa.`);
        }

        for (const recipeItem of recipe.items) {
          const requiredQuantity = quantity
            .mul(recipeItem.quantity)
            .div(recipe.yieldQuantity)
            .mul(new Prisma.Decimal(1).add(recipeItem.wastePercent.div(100)));

          // BLOQUEO CONCURRENCIA: Bloquear insumo antes de leer/actualizar stock
          await tx.$queryRawUnsafe(`SELECT id FROM ingredients WHERE id = $1 FOR UPDATE`, recipeItem.ingredientId);
          const refreshedIngredient = await tx.ingredient.findUnique({ where: { id: recipeItem.ingredientId } });
          if (!refreshedIngredient) {
            throw new BadRequestException(`El insumo ${recipeItem.ingredient.name} ya no está disponible.`);
          }

          if (refreshedIngredient.currentStock.lessThan(requiredQuantity)) {
            throw new BadRequestException(
              `Stock insuficiente del insumo ${refreshedIngredient.name}.`,
            );
          }

          const nextStock = refreshedIngredient.currentStock.sub(requiredQuantity);
          await tx.ingredient.update({
            where: { id: recipeItem.ingredientId },
            data: { currentStock: nextStock },
          });

          await tx.inventoryMovement.create({
            data: {
              ingredientId: recipeItem.ingredientId,
              type: InventoryMovementType.SALE,
              quantity: requiredQuantity.neg(),
              unitCost: refreshedIngredient.costPrice ?? undefined,
              balanceAfter: nextStock,
              performedById: actorId,
              referenceType: 'sale',
            },
          });

          estimatedCost = estimatedCost.add(
            (refreshedIngredient.costPrice ?? new Prisma.Decimal(0)).mul(requiredQuantity),
          );
        }
      }

      itemsSubtotal = itemsSubtotal.add(totalPrice);
      itemsData.push({
        productId: item.productId,
        quantity,
        unitPrice,
        totalPrice,
        estimatedCost,
        notes: item.notes,
      });
    }

    const saleChannel = (dto.channel as SaleChannel | undefined) ?? SaleChannel.MOSTRADOR;

    if (saleChannel === SaleChannel.DOMICILIO && !options?.orderTicketId) {
      throw new BadRequestException(
        'Las ventas de domicilio deben cerrarse desde una comanda con tarifa automática válida.',
      );
    }

    const deliveryFee = dto.deliveryFee != null ? toDecimal(dto.deliveryFee) : new Prisma.Decimal(0);
    assertMoney(deliveryFee);
    const manualCharge = options?.orderAdjustment?.manualCharge ?? new Prisma.Decimal(0);
    const explicitDiscount = options?.orderAdjustment?.discount ?? new Prisma.Decimal(0);
    const hasOrderAdjustment = manualCharge.greaterThan(0) || explicitDiscount.greaterThan(0);
    const adjustedSubtotal = hasOrderAdjustment
      ? calculateOrderTotal(itemsSubtotal, deliveryFee, { manualCharge, discount: explicitDiscount })
      : itemsSubtotal.add(deliveryFee);
    // Direct/legacy sales retain their pre-existing baseSubtotal discount contract.
    const baseSubtotal = hasOrderAdjustment
      ? itemsSubtotal.add(deliveryFee).add(manualCharge)
      : dto.baseSubtotal != null ? toDecimal(dto.baseSubtotal) : adjustedSubtotal;
    assertMoney(baseSubtotal);

    if (baseSubtotal.lessThan(adjustedSubtotal)) {
      throw new BadRequestException('El subtotal base no puede ser menor al total final de la venta.');
    }

    const discount = baseSubtotal.sub(adjustedSubtotal);

    if (!adjustedSubtotal.equals(toDecimal(paymentTotal))) {
      throw new BadRequestException('El total de pagos debe coincidir con el total de la venta.');
    }

    if (options?.paymentIntentId) {
      if (normalizedPayments.length !== 1 || !options.orderTicketId) {
        throw new ConflictException({ code: 'CANONICAL_PAYMENT_BINDING_INVALID' });
      }
      const paymentIntent = await tx.paymentIntent.findUnique({
        where: { id: options.paymentIntentId },
        include: { checkout: true },
      });
      if (
        !paymentIntent ||
        paymentIntent.status !== 'SUCCEEDED' ||
        paymentIntent.currency !== 'COP' ||
        !paymentIntent.amount.equals(adjustedSubtotal) ||
        paymentIntent.checkout.orderTicketId !== options.orderTicketId
      ) {
        throw new ConflictException({ code: 'CANONICAL_PAYMENT_BINDING_INVALID' });
      }
    }

    const createdSale = await tx.sale.create({
      data: {
        number: saleNumber,
        status: SaleStatus.PAID,
        channel: saleChannel,
        tableLabel: dto.tableLabel,
        deliveryReference: dto.deliveryReference,
        customerName: dto.customerName,
        customerPhone: dto.customerPhone,
        deliveryFee,
        deliveryFeeSuggested: dto.deliveryFeeSuggested != null ? toDecimal(dto.deliveryFeeSuggested) : null,
        deliveryFeeEdited: dto.deliveryFeeEdited ?? false,
        deliveryFeeEditReason: dto.deliveryFeeEditReason?.trim() || null,
        deliveryDistanceKm: dto.deliveryDistanceKm != null ? toDecimal(dto.deliveryDistanceKm) : null,
        deliveryZoneLabel: dto.deliveryZoneLabel,
        deliveryPricingBreakdown: dto.deliveryPricingBreakdown as Prisma.InputJsonValue,
        deliveryCalculationVersion: dto.deliveryCalculationVersion,
        subtotal: baseSubtotal,
        manualCharge,
        discount,
        total: adjustedSubtotal,
        notes: dto.notes,
        createdById: actorId,
        cashSessionId,
        orderTicketId: options?.orderTicketId,
        items: {
          create: itemsData,
        },
        payments: {
          create: normalizedPayments.map((payment) => ({
            paymentMethodId: payment.paymentMethodId,
            paymentIntentId: options?.paymentIntentId,
            amount: payment.amount,
            receivedAmount: payment.receivedAmount,
            changeAmount: payment.changeAmount,
          })),
        },
      },
      include: {
        orderTicket: {
          include: {
            table: true,
          },
        },
        items: {
          include: { product: true },
        },
        payments: {
          include: { paymentMethod: true },
        },
      },
    });

    await this.auditSaleItemPriceOverrides(tx, actorId, options?.actorRole, createdSale.id, priceOverrides);
    if (hasOrderAdjustment) {
      await this.auditService.log({
        userId: actorId,
        actorRole: options?.actorRole,
        action: 'SALE_GLOBAL_ADJUSTMENT_APPLIED',
        module: 'sales',
        entity: 'sale',
        entityId: createdSale.id,
        newValues: {
          orderTicketId: options?.orderTicketId,
          productsSubtotal: toNumber(itemsSubtotal),
          deliveryFee: toNumber(deliveryFee),
          manualCharge: toNumber(manualCharge),
          discount: toNumber(discount),
          total: toNumber(adjustedSubtotal),
        },
      }, tx);
    }
    await this.auditSaleDiscountIfDiverged(
      tx,
      actorId,
      options?.actorRole,
      createdSale.id,
      adjustedSubtotal,
      baseSubtotal,
      discount,
    );

    await Promise.all(
      normalizedPayments.map((payment) =>
        tx.cashMovement.create({
          data: {
            cashSessionId,
            type: CashMovementType.SALE,
            amount: payment.amount,
            paymentMethodId: payment.paymentMethodId,
            description: `Sale ${saleNumber}`,
            referenceType: 'sale',
            referenceId: createdSale.id,
            createdById: actorId,
          },
        }),
      ),
    );

    await this.auditService.log(
      {
        userId: actorId,
        action: 'INVENTORY_SALE_CONSUMPTION',
        module: 'inventory',
        entity: 'sale',
        entityId: createdSale.id,
        before: { stockImpact: 'pending_sale_consumption' },
        after: {
          stockImpact: 'applied',
          itemCount: itemsData.length,
          totalProductQuantity: itemsData.reduce((sum, item) => sum.add(item.quantity), new Prisma.Decimal(0)),
        },
        metadata: { transactional: true, source: options?.orderTicketId ? 'order_checkout' : 'pos_sale' },
      },
      tx,
    );

    return createdSale;
  }

  /**
   * SOFIA Round 5 / A58 CLOSURE (MEDIUM, A56 blind red-team finding) — writes one `AuditLog` row
   * per manual item-price override on `/sales`, mirroring `OrdersService.auditItemPriceOverrides`
   * (`ORDER_ITEM_PRICE_OVERRIDDEN`, orders.service.ts) exactly in spirit: same generic
   * `AuditService`/`AuditLog` mechanism, no new column, no new migration. Every role reachable on
   * `POST /sales` (admin/cashier/supervisor) already legitimately holds price-override authority —
   * this does not gate or block the override, it only ensures it is never silent. No-op when there
   * are no overrides.
   */
  private async auditSaleItemPriceOverrides(
    tx: Prisma.TransactionClient,
    actorId: string,
    actorRole: string | undefined,
    saleId: string,
    overrides: Array<{
      productId: string;
      productName: string;
      catalogUnitPrice: number;
      overriddenUnitPrice: number;
    }>,
  ) {
    for (const override of overrides) {
      await this.auditService.log(
        {
          userId: actorId,
          actorRole,
          action: 'SALE_ITEM_PRICE_OVERRIDDEN',
          module: 'sales',
          entity: 'sale_item',
          entityId: saleId,
          newValues: {
            productId: override.productId,
            productName: override.productName,
            catalogUnitPrice: override.catalogUnitPrice,
            overriddenUnitPrice: override.overriddenUnitPrice,
          },
        },
        tx,
      );
    }
  }

  /**
   * SOFIA Round 5 / A58 CLOSURE (MEDIUM, A56 blind red-team finding) — `CreateSaleDto.baseSubtotal`
   * is a client-supplied number; when it diverges upward from the server-computed
   * `itemsSubtotal + deliveryFee`, the difference is persisted as `Sale.discount`. Before this fix
   * nothing recorded who authorized that divergence or why. Mirrors the same generic
   * `AuditService`/`AuditLog` mechanism used for `SALE_ITEM_PRICE_OVERRIDDEN` above and for
   * `ORDER_ITEM_PRICE_OVERRIDDEN` on the sibling `/orders` path — no new column, no new migration.
   * A no-op when `baseSubtotal` matches the computed subtotal (the normal, non-discounted case).
   */
  private async auditSaleDiscountIfDiverged(
    tx: Prisma.TransactionClient,
    actorId: string,
    actorRole: string | undefined,
    saleId: string,
    computedSubtotal: Prisma.Decimal,
    submittedBaseSubtotal: Prisma.Decimal,
    discount: Prisma.Decimal,
  ) {
    if (!discount.greaterThan(0)) {
      return;
    }

    await this.auditService.log(
      {
        userId: actorId,
        actorRole,
        action: 'SALE_DISCOUNT_APPLIED',
        module: 'sales',
        entity: 'sale',
        entityId: saleId,
        newValues: {
          computedSubtotal: toNumber(computedSubtotal),
          submittedBaseSubtotal: toNumber(submittedBaseSubtotal),
          discountAmount: toNumber(discount),
        },
      },
      tx,
    );
  }

  async reopenConvertedOrder(id: string, dto: ReopenConvertedSaleDto, actorId: string, viewerPermissions?: string[]) {
    const reason = requireRecoveryReason(dto.reason);

    const result = await this.prisma.$transaction(async (tx) => {
      const conversion = await tx.saleConversion.findUnique({ where: { saleId: id }, select: { orderTicketId: true } });
      if (!conversion) throw new BadRequestException('Esta venta no fue pasada a una comanda.');
      // Both reopen endpoints and checkout serialize on the same order, before reading evidence.
      await tx.$queryRawUnsafe('SELECT id FROM order_tickets WHERE id = $1 FOR UPDATE', conversion.orderTicketId);

      const sourceSale = await tx.sale.findUnique({
        where: { id },
        include: {
          cashSession: true,
          conversion: {
            include: {
              orderTicket: {
                include: {
                  table: true,
                  sale: {
                    include: {
                      items: {
                        include: {
                          product: {
                            include: {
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
                          },
                        },
                      },
                      payments: true,
                    },
                  },
                },
              },
            },
          },
          items: {
            include: {
              product: {
                include: {
                  category: true,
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
              },
            },
          },
        },
      });

      if (!sourceSale) {
        throw new NotFoundException('No se encontró la venta.');
      }

      if (!sourceSale.conversion) {
        throw new BadRequestException('Esta venta no fue pasada a una comanda.');
      }

      if (!sourceSale.cashSession || sourceSale.cashSession.status !== CashSessionStatus.OPEN) {
        throw new BadRequestException('Solo puedes reabrir la comanda si la caja original sigue abierta.');
      }
      await requireOpenCashSession(tx, sourceSale.cashSessionId!);

      const order = sourceSale.conversion.orderTicket;
      if (order.cashSessionId !== sourceSale.cashSessionId) {
        await requireOpenCashSession(tx, order.cashSessionId!);
      }
      const evidence = await tx.orderTicket.findUniqueOrThrow({
        where: { id: order.id }, select: recoveryFinancialEvidenceSelect,
      });
      assertRecoveryFinancialEvidence(evidence);
      if (order.status !== 'PAID') {
        throw new BadRequestException('La comanda vinculada aún no está cerrada para reabrirse desde esta venta.');
      }

      if (!order.sale || order.sale.status !== SaleStatus.PAID) {
        throw new BadRequestException('La comanda no tiene una venta final activa para revertir.');
      }
      await assertRecoverySaleCycle(tx, order.id, order.sale.id, dto.expectedSaleId);

      if (order.type === OrderTicketType.DINE_IN && order.tableId) {
        await this.resolveTableForConvertedOrder(tx, order.tableId, order.type);
      }

      // Reopening a financial snapshot must never invalidate quantities already served.
      if (order.kitchenServedSnapshot != null) {
        pendingKitchenPreparation(sourceSale.items, order.kitchenServedSnapshot);
      }

      await this.restoreSaleStockForConversion(tx, order.sale.items, actorId, order.sale.id);

      await Promise.all(
        order.sale.payments.map((payment) =>
          tx.cashMovement.create({
            data: {
              cashSessionId: order.cashSessionId,
              type: CashMovementType.ADJUSTMENT,
              amount: toDecimal(payment.amount).neg(),
              paymentMethodId: payment.paymentMethodId,
              description: `Reversa por reapertura desde ${formatReceiptNumber(sourceSale.number)}`,
              referenceType: 'sale_reopen',
              referenceId: sourceSale.id,
              classification: 'Reapertura desde venta convertida',
              createdById: actorId,
            },
          }),
        ),
      );

      await tx.sale.update({
        where: { id: order.sale.id },
        data: {
          status: SaleStatus.CANCELLED,
          orderTicketId: null,
          notes: [order.sale.notes, `Reapertura desde ${formatReceiptNumber(sourceSale.number)}: ${reason}`]
            .filter(Boolean)
            .join('\n'),
        },
      });

      const restoredItems = sourceSale.items.map((item) => ({
        orderTicketId: order.id,
        productId: item.productId,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        totalPrice: item.totalPrice,
        notes: item.notes,
      }));

      await tx.orderTicketItem.deleteMany({
        where: { orderTicketId: order.id },
      });

      await tx.orderTicketItem.createMany({
        data: restoredItems,
      });

      const reopenedOrder = await tx.orderTicket.update({
        where: { id: order.id },
        data: {
          status: 'OPEN',
          paidAt: null,
          cancelledAt: null,
          customerName: sourceSale.customerName ?? order.customerName,
          deliveryReference: sourceSale.deliveryReference ?? order.deliveryReference,
          notes: [order.notes, `Restaurada desde ${formatReceiptNumber(sourceSale.number)}: ${reason}`]
            .filter(Boolean)
            .join('\n'),
          subtotal: sourceSale.total,
          ...this.adjustmentForReopenedSale(sourceSale),
          deliveryFee: sourceSale.deliveryFee,
          revision: {
            increment: 1,
          },
        },
        include: {
          table: true,
          items: {
            include: {
              product: {
                include: {
                  category: true,
                },
              },
            },
          },
        },
      });

      if (order.tableId) {
        await tx.diningTable.update({
          where: { id: order.tableId },
          data: { status: DiningTableStatus.OCCUPIED },
        });
      }

      await this.auditService.log(
        {
          userId: actorId,
          action: 'REOPEN_CONVERTED_ORDER',
          module: 'sales',
          entity: 'sale',
          entityId: id,
          oldValues: {
            saleStatus: sourceSale.status,
            orderTicketId: sourceSale.conversion?.orderTicketId,
          },
          newValues: {
            orderTicketId: reopenedOrder.id,
            orderNumber: reopenedOrder.number,
            restoredFromSale: sourceSale.number,
            reason,
          },
        },
        tx,
      );

      return { sourceSale, order: reopenedOrder };
    });

    // A73/A74 (CRITICAL — exhaustive sweep finding, same class as the audited create()/
    // OrdersService.create()/update() leak): POST /sales/:id/reopen-converted-order returned the
    // restored `OrderTicket` with a raw, unshaped `include: { product: { include: { category: true
    // } } }` — including `items[].product.costPrice` — to any caller holding the route's
    // `@Roles('admin', 'cashier', 'supervisor')`, none of whom besides admin hold
    // `products.update`. Same gate as convertToOrder()/findAll()/findOne() (A69/A73).
    return {
      success: true,
      orderTicket: canViewCost(viewerPermissions) ? result.order : this.stripSaleCost(result.order),
    };
  }

  private async getOpenCashSession() {
    const session = await this.prisma.cashSession.findFirst({
      where: { status: CashSessionStatus.OPEN },
      orderBy: { openedAt: 'desc' },
    });

    if (!session) {
      throw new BadRequestException('Debes tener una caja abierta antes de registrar ventas.');
    }

    return session;
  }

  private buildWhatsAppUrl(phone: string | null) {
    if (!phone) {
      return null;
    }

    const digits = phone.replace(/\D/g, '');
    if (!digits) {
      return null;
    }

    if (digits.length === 10) {
      return `https://wa.me/57${digits}`;
    }

    return `https://wa.me/${digits}`;
  }

  private getSaleChannelLabel(channel: SaleChannel) {
    switch (channel) {
      case SaleChannel.MESA:
        return 'Mesa';
      case SaleChannel.DOMICILIO:
        return 'Domicilio';
      case SaleChannel.PARA_LLEVAR:
      case SaleChannel.MOSTRADOR:
      default:
        return 'Mostrador';
    }
  }

  private async resolveTableForConvertedOrder(
    tx: Prisma.TransactionClient,
    tableId: string | null | undefined,
    type: OrderTicketType,
  ) {
    if (type !== OrderTicketType.DINE_IN) {
      if (tableId) {
        throw new BadRequestException('Solo una comanda de mesa puede tener mesa asignada.');
      }

      return null;
    }

    if (!tableId) {
      throw new BadRequestException('Selecciona una mesa para pasar la venta a comanda.');
    }

    const table = await tx.diningTable.findUnique({
      where: { id: tableId },
      include: {
        orderTickets: {
          where: {
            status: {
              in: [
                'OPEN',
                'IN_PREPARATION',
                'SERVED',
                'PAYMENT_PENDING',
              ],
            },
          },
          take: 1,
        },
      },
    });

    if (!table || !table.isActive) {
      throw new NotFoundException('La mesa seleccionada no está disponible.');
    }

    if (table.status === DiningTableStatus.OUT_OF_SERVICE) {
      throw new BadRequestException('La mesa seleccionada está fuera de servicio.');
    }

    if (table.orderTickets.length) {
      throw new BadRequestException('La mesa seleccionada ya tiene una comanda activa.');
    }

    return table;
  }

  private async restoreSaleStockForConversion(
    tx: Prisma.TransactionClient,
    items: Array<{
      quantity: Prisma.Decimal;
      product: Prisma.ProductGetPayload<{
        include: {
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
    }>,
    actorId: string,
    saleId: string,
  ) {
    for (const item of items) {
      const product = item.product;

      if (!product.isActive) {
        throw new BadRequestException(`El producto ${product.name} ya no está activo y no se puede pasar a comanda.`);
      }

      if (product.kind === ProductKind.DIRECT_STOCK) {
        // BLOQUEO CONCURRENCIA: Bloquear producto antes de restaurar stock
        await tx.$queryRawUnsafe(`SELECT id FROM products WHERE id = $1 FOR UPDATE`, product.id);
        const refreshedProduct = await tx.product.findUnique({ where: { id: product.id } });
        if (!refreshedProduct) {
          throw new BadRequestException(`El producto ${product.name} ya no está disponible.`);
        }

        const nextStock = refreshedProduct.currentStock.add(item.quantity);
        await tx.product.update({
          where: { id: product.id },
          data: { currentStock: nextStock },
        });
        await tx.inventoryMovement.create({
          data: {
            productId: product.id,
            type: InventoryMovementType.RETURN,
            quantity: item.quantity,
            unitCost: refreshedProduct.costPrice ?? undefined,
            balanceAfter: nextStock,
            performedById: actorId,
            referenceType: 'sale_conversion',
            referenceId: saleId,
            notes: 'Reversa de stock por venta directa pasada a comanda.',
          },
        });
        continue;
      }

      const recipe = product.recipes[0];
      if (!recipe || !recipe.items.length) {
        throw new BadRequestException(`El producto preparado ${product.name} no tiene receta activa para revertir stock.`);
      }

      for (const recipeItem of recipe.items) {
        // BLOQUEO CONCURRENCIA: Bloquear insumo antes de restaurar stock
        await tx.$queryRawUnsafe(`SELECT id FROM ingredients WHERE id = $1 FOR UPDATE`, recipeItem.ingredientId);
        const refreshedIngredient = await tx.ingredient.findUnique({ where: { id: recipeItem.ingredientId } });
        if (!refreshedIngredient) {
          throw new BadRequestException(`El insumo ${recipeItem.ingredient.name} ya no está disponible.`);
        }

        const restoredQuantity = item.quantity
          .mul(recipeItem.quantity)
          .div(recipe.yieldQuantity)
          .mul(new Prisma.Decimal(1).add(recipeItem.wastePercent.div(100)));
        const nextStock = refreshedIngredient.currentStock.add(restoredQuantity);

        await tx.ingredient.update({
          where: { id: recipeItem.ingredientId },
          data: { currentStock: nextStock },
        });
        await tx.inventoryMovement.create({
          data: {
            ingredientId: recipeItem.ingredientId,
            type: InventoryMovementType.RETURN,
            quantity: restoredQuantity,
            unitCost: refreshedIngredient.costPrice ?? undefined,
            balanceAfter: nextStock,
            performedById: actorId,
            referenceType: 'sale_conversion',
            referenceId: saleId,
            notes: `Reversa de receta por ${product.name} pasado a comanda.`,
          },
        });
      }
    }

    await this.auditService.log(
      {
        userId: actorId,
        action: 'INVENTORY_RETURN_FOR_SALE_CONVERSION',
        module: 'inventory',
        entity: 'sale',
        entityId: saleId,
        before: { stockImpact: 'consumed' },
        after: {
          stockImpact: 'restored',
          itemCount: items.length,
          totalProductQuantity: items.reduce((sum, item) => sum.add(item.quantity), new Prisma.Decimal(0)),
        },
        metadata: { transactional: true, source: 'sale_conversion' },
      },
      tx,
    );
  }

  private adjustmentForReopenedSale(sale: {
    subtotal: Prisma.Decimal;
    total: Prisma.Decimal;
    deliveryFee: Prisma.Decimal;
    manualCharge: Prisma.Decimal;
    discount: Prisma.Decimal;
    items: Array<{ totalPrice: Prisma.Decimal }>;
  }) {
    const products = sale.items.reduce((sum, item) => sum.add(item.totalPrice), new Prisma.Decimal(0));
    const manualCharge = sale.manualCharge ?? new Prisma.Decimal(0);
    const base = products.add(sale.deliveryFee).add(manualCharge);
    // Legacy discounts describe a higher reference base, not a second deduction from items.
    if (!sale.subtotal.equals(base)) {
      if (manualCharge.greaterThan(0)) {
        throw new ConflictException('El desglose financiero de la venta requiere revisión.');
      }
      return { manualCharge, discount: new Prisma.Decimal(0) };
    }
    const adjustment = { manualCharge, discount: sale.discount };
    if (!calculateOrderTotal(products, sale.deliveryFee, adjustment).equals(sale.total)) {
      throw new ConflictException('El total de la venta no coincide con su desglose.');
    }
    return adjustment;
  }

  private async generateOrderNumber(
    tx: Prisma.TransactionClient,
    type: OrderTicketType,
  ): Promise<string> {
    const prefix = this.getOrderPrefix(type);
    const knownPrefixes = ['MOSTRADOR-', 'MESA-', 'DOMICILIO-', 'LLEVAR-'];

    await tx.$executeRaw`SELECT pg_advisory_xact_lock(20260331)`;

    const existingNumbers = await tx.orderTicket.findMany({
      where: {
        OR: knownPrefixes.map((knownPrefix) => ({
          number: {
            startsWith: knownPrefix,
          },
        })),
      },
      select: {
        number: true,
      },
    });

    const lastSequence = existingNumbers.reduce((highest, order) => {
      const currentSequence = Number.parseInt(order.number.split('-').pop() ?? '0', 10) || 0;
      return Math.max(highest, currentSequence);
    }, 0);

    return `${prefix}-${String(lastSequence + 1).padStart(3, '0')}`;
  }

  private getOrderPrefix(type: OrderTicketType): string {
    switch (type) {
      case OrderTicketType.DINE_IN:
        return 'MESA';
      case OrderTicketType.DELIVERY:
        return 'DOMICILIO';
      case OrderTicketType.COUNTER:
      default:
        return 'MOSTRADOR';
    }
  }
}
